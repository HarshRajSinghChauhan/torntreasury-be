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

function appendApiKey(rawUrl, apiKey) {
  const sep = rawUrl.includes('?') ? '&' : '?';
  return `${rawUrl}${sep}key=${encodeURIComponent(apiKey)}`;
}

async function fetchHistoryPageWithBackoff(pageUrl, itemId, apiKey) {
  const url = pageUrl.includes('key=') ? pageUrl : appendApiKey(pageUrl, apiKey);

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
      return { entries: [], prevUrl: null, rlRemaining, error: 'HTTP 429' };
    }

    const json = await res.json().catch(() => null);
    if (!json) {
      return { entries: [], prevUrl: null, rlRemaining, error: `Invalid JSON (HTTP ${res.status})` };
    }

    if (json.error) {
      const code = parseInt(json.error.code, 10);
      if (code === 5 && attempt === 1) {
        console.warn(`⚠️ Torn rate limit (code 5) on item #${itemId}; backing off 15s...`);
        await sleep(15000);
        continue;
      }
      return { entries: [], prevUrl: null, rlRemaining, error: `Torn error ${code}: ${json.error.error}` };
    }

    const entries = Array.isArray(json.itemhistory) ? json.itemhistory : [];
    const prevUrl = json._metadata?.links?.prev || null;
    return { entries, prevUrl, rlRemaining, error: null };
  }

  return { entries: [], prevUrl: null, rlRemaining: null, error: 'Exhausted retries' };
}

async function main() {
  const days = Math.max(1, Math.min(730, parseInt(parseArg('days', '30'), 10) || 30));
  const delayMs = Math.max(700, parseInt(parseArg('delay-ms', '1350'), 10) || 1350);
  const batchItems = Math.max(10, Math.min(100, parseInt(parseArg('batch', '25'), 10) || 25));
  const minValue = Math.max(0, parseInt(parseArg('min-value', '0'), 10) || 0);
  const itemIdsArg = parseArg('item-ids', '');
  const dryRun = hasFlag('dry-run');
  const onlyMissing = hasFlag('only-missing');
  const heldOnly = hasFlag('held-only');
  const maxPages = Math.ceil(days / 90) + 2;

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
  const minRequiredRows = days <= 35 ? Math.min(days, 25) : Math.floor(days * 0.85);

  const explicitIds = itemIdsArg
    ? itemIdsArg.split(',').map((s) => parseInt(s.trim(), 10)).filter((n) => Number.isFinite(n) && n > 0)
    : [];

  let itemsRes;
  if (explicitIds.length > 0) {
    itemsRes = await db.query(
      `SELECT c.item_id, c.name, c.market_value,
              TO_CHAR(h.min_date, 'YYYY-MM-DD') AS existing_min_date,
              COALESCE(h.cnt, 0)::int AS existing_cnt
       FROM torn_item_catalog c
       LEFT JOIN (
         SELECT item_id, MIN(price_date) AS min_date, COUNT(*)::int AS cnt
         FROM torn_item_price_history
         WHERE price_date >= $1::date AND price_date <= $2::date
         GROUP BY item_id
       ) h ON h.item_id = c.item_id
       WHERE c.item_id = ANY($3::int[])
       ORDER BY c.market_value DESC, c.item_id ASC`,
      [cutoffDateStr, targetDateStr, explicitIds]
    );
  } else if (heldOnly) {
    itemsRes = await db.query(
      `WITH held AS (
         SELECT (elem->>'item_id')::int AS item_id, MAX((elem->>'qty')::int) AS qty
         FROM user_inventory_snapshots s, jsonb_array_elements(s.items_payload) elem
         WHERE (elem->>'qty')::int > 0
         GROUP BY (elem->>'item_id')::int
       )
       SELECT c.item_id, c.name, (held.qty * c.market_value)::bigint AS held_value,
              TO_CHAR(h.min_date, 'YYYY-MM-DD') AS existing_min_date,
              COALESCE(h.cnt, 0)::int AS existing_cnt
       FROM held
       JOIN torn_item_catalog c ON c.item_id = held.item_id
       LEFT JOIN (
         SELECT item_id, MIN(price_date) AS min_date, COUNT(*)::int AS cnt
         FROM torn_item_price_history
         WHERE price_date >= $1::date AND price_date <= $2::date
         GROUP BY item_id
       ) h ON h.item_id = c.item_id
       WHERE c.market_value > 0
         AND (held.qty * c.market_value) >= $3
         AND ($4::boolean = FALSE OR COALESCE(h.cnt, 0) < $5)
       ORDER BY held_value DESC, c.item_id ASC`,
      [cutoffDateStr, targetDateStr, minValue, onlyMissing, minRequiredRows]
    );
  } else {
    itemsRes = await db.query(
      `SELECT c.item_id, c.name,
              TO_CHAR(h.min_date, 'YYYY-MM-DD') AS existing_min_date,
              COALESCE(h.cnt, 0)::int AS existing_cnt
       FROM torn_item_catalog c
       LEFT JOIN (
         SELECT item_id, MIN(price_date) AS min_date, COUNT(*)::int AS cnt
         FROM torn_item_price_history
         WHERE price_date >= $1::date AND price_date <= $2::date
         GROUP BY item_id
       ) h ON h.item_id = c.item_id
       WHERE c.market_value > 0
         AND ($3::boolean = FALSE OR COALESCE(h.cnt, 0) < $4)
       ORDER BY c.item_id ASC`,
      [cutoffDateStr, targetDateStr, onlyMissing, minRequiredRows]
    );
  }

  const items = itemsRes.rows;
  console.log(
    `🚀 Starting MV history backfill: ${items.length} items, window ${cutoffDateStr} → ${targetDateStr} (${days} days), ` +
    `delay=${delayMs}ms (~${Math.round(60000 / delayMs)} calls/min), batch=${batchItems} items/UNNEST, maxPages=${maxPages}` +
    `${heldOnly ? ' [HELD ONLY]' : ''}${minValue > 0 ? ` [MIN $${minValue}]` : ''}${onlyMissing ? ' [ONLY MISSING]' : ''}${dryRun ? ' [DRY RUN]' : ''}`
  );

  if (items.length === 0) {
    console.log('✅ Nothing to backfill.');
    return;
  }

  const startedAt = Date.now();
  let pendingRows = [];
  let totalCandidateRows = 0;
  let totalInsertedRows = 0;
  let totalApiCalls = 0;
  let flushOps = 0;
  let errorCount = 0;
  let emptyCount = 0;

  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx];
    const itemId = parseInt(item.item_id, 10);
    const seenDates = new Set();

    // If recent window is already in DB, jump straight before existing_min_date to skip redundant pages.
    let nextUrl = `https://api.torn.com/v2/market/${itemId}/itemhistory`;
    if (item.existing_min_date && item.existing_cnt >= 25 && item.existing_min_date > cutoffDateStr) {
      const toSec = Math.floor(Date.parse(`${item.existing_min_date}T00:00:00Z`) / 1000);
      if (Number.isFinite(toSec) && toSec > 0) {
        nextUrl = `https://api.torn.com/v2/market/${itemId}/itemhistory?to=${toSec}`;
      }
    }

    let itemGotAny = false;
    let itemFailed = false;
    let lastRlRemaining = null;

    for (let page = 0; page < maxPages && nextUrl; page++) {
      const { entries, prevUrl, rlRemaining, error } = await fetchHistoryPageWithBackoff(nextUrl, itemId, apiKey);
      totalApiCalls++;
      lastRlRemaining = rlRemaining;

      if (error) {
        errorCount++;
        itemFailed = true;
        console.warn(`⚠️ [${idx + 1}/${items.length}] #${itemId} (${item.name}) p${page + 1}: ${error}`);
        break;
      }

      if (entries.length === 0) {
        break;
      }

      let oldestDateInPage = null;
      let addedNewOnPage = false;

      for (const e of entries) {
        const tsSec = parseInt(e?.timestamp, 10);
        const price = Math.round(Number(e?.price) || 0);
        if (!Number.isFinite(tsSec)) continue;

        // Torn publishes day D's MV from day (D - 1)'s sales at 00:00 TCT.
        // Verified on Xanax #206: Dec 27 sales (866821) == Dec 28 MV (866821).
        const mvDateStr = formatUtcDate((tsSec + 86400) * 1000);
        if (!oldestDateInPage || mvDateStr < oldestDateInPage) oldestDateInPage = mvDateStr;

        if (price <= 0) continue;
        if (mvDateStr < cutoffDateStr || mvDateStr > targetDateStr) continue;
        if (seenDates.has(mvDateStr)) continue;

        seenDates.add(mvDateStr);
        itemGotAny = true;
        addedNewOnPage = true;
        pendingRows.push({
          item_id: itemId,
          price_date: mvDateStr,
          market_value: price
        });
        totalCandidateRows++;
      }

      const reachedCutoff = oldestDateInPage && oldestDateInPage <= cutoffDateStr;
      if (reachedCutoff || !prevUrl || (!addedNewOnPage && page > 0)) {
        nextUrl = null;
      } else {
        nextUrl = prevUrl;
      }

      const hasMoreWork = Boolean(nextUrl) || idx < items.length - 1;
      if (hasMoreWork) {
        let waitMs = delayMs;
        if (rlRemaining !== null && rlRemaining < 45) {
          waitMs = Math.max(waitMs, 6000);
        }
        await sleep(waitMs);
      }
    }

    if (!itemFailed && !itemGotAny) {
      emptyCount++;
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
        `📦 [${idx + 1}/${items.length}] calls=${totalApiCalls} candidate=${totalCandidateRows} inserted=${totalInsertedRows} ` +
        `ops=${flushOps} empty=${emptyCount} errors=${errorCount} rl_rem=${lastRlRemaining ?? '?'} eta=${etaMin}m`
      );
    }
  }

  const totalMin = ((Date.now() - startedAt) / 60000).toFixed(1);
  console.log(
    `✅ Backfill finished in ${totalMin}m: items=${items.length}, apiCalls=${totalApiCalls}, ` +
    `candidateRows=${totalCandidateRows}, insertedRows=${totalInsertedRows}, dbOps=${flushOps}, empty=${emptyCount}, errors=${errorCount}`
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
