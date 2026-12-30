const db = require('../config/db');
const usersRepo = require('../repositories/users.repository');
const itemMarketRepo = require('../repositories/itemMarket.repository');
const ItemMarketService = require('../services/itemMarket.service');

function parseArg(name, fallback) {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  if (!hit) return fallback;
  return hit.slice(prefix.length);
}

function hasFlag(name) {
  return process.argv.includes(`--${name}`);
}

function formatUtcDate(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function flushBatch(rows) {
  if (!rows.length) return 0;

  const itemIds = [];
  const priceDates = [];
  const marketValues = [];

  for (const r of rows) {
    itemIds.push(r.item_id);
    priceDates.push(r.price_date);
    marketValues.push(r.market_value);
  }

  const res = await db.query(
    `INSERT INTO torn_item_price_history (item_id, price_date, market_value)
     SELECT * FROM UNNEST($1::int[], $2::date[], $3::bigint[])
     ON CONFLICT (item_id, price_date) DO NOTHING`,
    [itemIds, priceDates, marketValues]
  );
  return res.rowCount || 0;
}

async function fetchItemHistoryWithBackoff(itemId, apiKey) {
  const url = `https://api.torn.com/v2/market/${itemId}/itemhistory?key=${apiKey}`;

  for (let attempt = 1; attempt <= 2; attempt++) {
    const res = await fetch(url, { headers: { 'User-Agent': 'TornTreasury/1.0' } });
    const rlRemainingHeader = res.headers.get('x-ratelimit-remaining');
    const rlRemaining = rlRemainingHeader !== null ? parseInt(rlRemainingHeader, 10) : null;

    if (res.status === 429) {
      if (attempt === 1) {
        console.warn(`⚠️ HTTP 429 on item #${itemId}; backing off 15s...`);
        await sleep(15000);
        continue;
      }
      return { entries: [], rlRemaining, error: 'HTTP 429' };
    }

    const json = await res.json().catch(() => null);
    if (!json) {
      return { entries: [], rlRemaining, error: `Invalid JSON (HTTP ${res.status})` };
    }

    if (json.error) {
      const code = parseInt(json.error.code, 10);
      if (code === 5 && attempt === 1) {
        console.warn(`⚠️ Torn rate limit (code 5) on item #${itemId}; backing off 15s...`);
        await sleep(15000);
        continue;
      }
      return { entries: [], rlRemaining, error: `Torn error ${code}: ${json.error.error}` };
    }

    const entries = Array.isArray(json.itemhistory) ? json.itemhistory : [];
    return { entries, rlRemaining, error: null };
  }

  return { entries: [], rlRemaining: null, error: 'Exhausted retries' };
}

async function main() {
  const days = Math.max(1, Math.min(365, parseInt(parseArg('days', '30'), 10) || 30));
  const delayMs = Math.max(1000, parseInt(parseArg('delay-ms', '1350'), 10) || 1350);
  const batchItems = Math.max(10, Math.min(100, parseInt(parseArg('batch', '50'), 10) || 50));
  const dryRun = hasFlag('dry-run');
  const onlyMissing = hasFlag('only-missing');

  await itemMarketRepo.ensureItemMarketTables();

  const users = await usersRepo.getAllUsersWithTornKeys();
  if (!users.length) {
    throw new Error('No user with a configured Torn API key found.');
  }
  const apiKey = users[0].apiKey;

  const targetDateStr = ItemMarketService.getTargetMvDate();
  const targetDateMs = Date.parse(`${targetDateStr}T00:00:00Z`);
  // Inclusive window of `days` calendar days ending on targetDateStr
  const cutoffDateStr = formatUtcDate(targetDateMs - (days - 1) * 86400 * 1000);

  let itemsRes;
  if (onlyMissing) {
    itemsRes = await db.query(
      `SELECT c.item_id, c.name
       FROM torn_item_catalog c
       LEFT JOIN (
         SELECT item_id, COUNT(*)::int AS cnt
         FROM torn_item_price_history
         WHERE price_date >= $1::date AND price_date <= $2::date
         GROUP BY item_id
       ) h ON h.item_id = c.item_id
       WHERE c.market_value > 0
         AND COALESCE(h.cnt, 0) < $3
       ORDER BY c.item_id ASC`,
      [cutoffDateStr, targetDateStr, Math.min(days, 25)]
    );
  } else {
    itemsRes = await db.query(
      `SELECT item_id, name
       FROM torn_item_catalog
       WHERE market_value > 0
       ORDER BY item_id ASC`
    );
  }

  const items = itemsRes.rows;
  console.log(
    `🚀 Starting MV history backfill: ${items.length} items, window ${cutoffDateStr} → ${targetDateStr} (${days} days), ` +
    `delay ${delayMs}ms (~${Math.round(60000 / delayMs)} calls/min), batch=${batchItems} items/UNNEST${dryRun ? ' [DRY RUN]' : ''}`
  );

  if (items.length === 0) {
    console.log('✅ Nothing to backfill.');
    return;
  }

  const startedAt = Date.now();
  let pendingRows = [];
  let totalCandidateRows = 0;
  let totalInsertedRows = 0;
  let flushOps = 0;
  let errorCount = 0;
  let emptyCount = 0;

  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx];
    const itemId = parseInt(item.item_id, 10);

    const { entries, rlRemaining, error } = await fetchItemHistoryWithBackoff(itemId, apiKey);

    if (error) {
      errorCount++;
      console.warn(`⚠️ [${idx + 1}/${items.length}] #${itemId} (${item.name}): ${error}`);
    } else if (entries.length === 0) {
      emptyCount++;
    } else {
      const seenDates = new Set();
      for (const e of entries) {
        const tsSec = parseInt(e?.timestamp, 10);
        const price = Math.round(Number(e?.price) || 0);
        if (!Number.isFinite(tsSec) || price <= 0) continue;

        // Torn publishes day D's MV from day (D - 1)'s sales at 00:00 TCT.
        // Verified on Xanax #206: Dec 27 sales (866821) == Dec 28 MV (866821).
        const mvDateStr = formatUtcDate((tsSec + 86400) * 1000);
        if (mvDateStr < cutoffDateStr || mvDateStr > targetDateStr) continue;
        if (seenDates.has(mvDateStr)) continue;
        seenDates.add(mvDateStr);

        pendingRows.push({
          item_id: itemId,
          price_date: mvDateStr,
          market_value: price
        });
        totalCandidateRows++;
      }
    }

    const isBatchBoundary = (idx + 1) % batchItems === 0 || idx === items.length - 1;
    if (isBatchBoundary) {
      if (!dryRun && pendingRows.length > 0) {
        const inserted = await flushBatch(pendingRows);
        totalInsertedRows += inserted;
        flushOps++;
      }
      pendingRows = [];

      const elapsedSec = (Date.now() - startedAt) / 1000;
      const rate = (idx + 1) / Math.max(1, elapsedSec);
      const remainingItems = items.length - (idx + 1);
      const etaMin = (remainingItems / Math.max(0.01, rate) / 60).toFixed(1);

      console.log(
        `📦 [${idx + 1}/${items.length}] candidate=${totalCandidateRows} inserted=${totalInsertedRows} ` +
        `ops=${flushOps} empty=${emptyCount} errors=${errorCount} rl_rem=${rlRemaining ?? '?'} eta=${etaMin}m`
      );
    }

    if (idx < items.length - 1) {
      let waitMs = delayMs;
      // Leave generous headroom for normal 15-min auto-syncs & UI usage
      if (rlRemaining !== null && rlRemaining < 45) {
        waitMs = Math.max(waitMs, 6000);
      }
      await sleep(waitMs);
    }
  }

  const totalMin = ((Date.now() - startedAt) / 60000).toFixed(1);
  console.log(
    `✅ Backfill finished in ${totalMin}m: items=${items.length}, candidateRows=${totalCandidateRows}, ` +
    `insertedRows=${totalInsertedRows}, dbOps=${flushOps}, empty=${emptyCount}, errors=${errorCount}`
  );
}

main()
  .catch((err) => {
    console.error('❌ Backfill failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.pool.end().catch(() => {});
  });
