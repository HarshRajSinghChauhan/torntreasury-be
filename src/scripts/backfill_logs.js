const db = require('../config/db');
const usersRepo = require('../repositories/users.repository');
const logsRepo = require('../repositories/logs.repository');
const muggingsRepo = require('../repositories/muggings.repository');
const vaultRepo = require('../repositories/vault.repository');
const caymanRepo = require('../repositories/cayman.repository');
const inventoryRepo = require('../repositories/inventory.repository');

const REQUEST_DELAY_MS = 950; // ~63 req/min max, safely below Torn's 100/min limit

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseDerivedEvents(rawLogsMap) {
  const archivedLogsToInsert = [];
  const muggingsToInsert = [];
  const vaultLogsToInsert = [];
  const caymanLogsToInsert = [];

  for (const [logId, entry] of Object.entries(rawLogsMap)) {
    archivedLogsToInsert.push({
      log_id: String(logId),
      timestamp: entry.timestamp,
      log_code: entry.log || 0,
      category: entry.category || 'General',
      title: entry.title || '',
      data_payload: entry.data || {}
    });

    const logCode = parseInt(entry.log, 10);
    const titleLower = (entry.title || '').toLowerCase();

    if (logCode === 8156 || titleLower.includes('mug receive')) {
      const stolenAmount = parseFloat(entry.data?.money_mugged || entry.data?.amount || 0);
      const attackerId = entry.data?.attacker && entry.data?.attacker !== 0 ? parseInt(entry.data.attacker, 10) : null;
      const isStealth = Boolean(entry.data?.anonymous);
      const attackerName = isStealth
        ? 'Stealthed Mugger'
        : (attackerId ? `Player [${attackerId}]` : 'Anonymous Mugger');

      if (stolenAmount > 0) {
        muggingsToInsert.push({
          log_id: `log_mug_${logId}`,
          timestamp: entry.timestamp,
          is_incoming: true,
          target_id: attackerId,
          target_name: attackerName,
          amount: stolenAmount,
          is_stealth: isStealth
        });
      }
    }

    if (logCode === 8155 || (titleLower.includes('attack mug') && !titleLower.includes('receive'))) {
      const wonAmount = parseFloat(entry.data?.money_mugged || entry.data?.amount || 0);
      const defenderId = entry.data?.defender && entry.data?.defender !== 0 ? parseInt(entry.data.defender, 10) : null;
      const defenderName = defenderId ? `Player [${defenderId}]` : 'Victim';

      if (wonAmount > 0) {
        muggingsToInsert.push({
          log_id: `log_mug_${logId}`,
          timestamp: entry.timestamp,
          is_incoming: false,
          target_id: defenderId,
          target_name: defenderName,
          amount: wonAmount,
          is_stealth: false
        });
      }
    }

    if (logCode === 6726 || titleLower.includes('faction deposit')) {
      const amount = parseFloat(entry.data?.money_deposited || entry.data?.money || entry.data?.amount || 0);
      if (amount > 0) {
        vaultLogsToInsert.push({
          log_id: `vault_${logId}`,
          timestamp: entry.timestamp,
          action_type: 'deposit',
          amount,
          balance_after: null
        });
      }
    } else if (logCode === 6727 || titleLower.includes('faction withdraw')) {
      const amount = parseFloat(entry.data?.money_withdrawn || entry.data?.money || entry.data?.amount || 0);
      if (amount > 0) {
        vaultLogsToInsert.push({
          log_id: `vault_${logId}`,
          timestamp: entry.timestamp,
          action_type: 'withdrawal',
          amount,
          balance_after: null
        });
      }
    } else if (logCode === 6736 || titleLower.includes('faction give money receive')) {
      const amount = parseFloat(entry.data?.money_given || entry.data?.money || entry.data?.amount || 0);
      if (amount > 0) {
        vaultLogsToInsert.push({
          log_id: `vault_${logId}`,
          timestamp: entry.timestamp,
          action_type: 'withdrawal',
          amount,
          balance_after: null
        });
      }
    } else if (logCode === 6738 || titleLower.includes('faction money balance change receive')) {
      const balBefore = parseFloat(entry.data?.balance_before || 0);
      const balAfter = parseFloat(entry.data?.balance_after || 0);
      const diff = balAfter - balBefore;
      if (diff > 0) {
        vaultLogsToInsert.push({
          log_id: `vault_${logId}`,
          timestamp: entry.timestamp,
          action_type: 'deposit',
          amount: diff,
          balance_after: balAfter
        });
      } else if (diff < 0) {
        vaultLogsToInsert.push({
          log_id: `vault_${logId}`,
          timestamp: entry.timestamp,
          action_type: 'withdrawal',
          amount: Math.abs(diff),
          balance_after: balAfter
        });
      }
    }

    if (logCode === 6010 || titleLower.includes('offshore bank deposit')) {
      const amount = parseFloat(entry.data?.deposited || entry.data?.money_deposited || entry.data?.amount || entry.data?.money || 0);
      const balanceAfter = entry.data?.balance !== undefined ? parseFloat(entry.data.balance) : null;
      if (amount > 0) {
        caymanLogsToInsert.push({
          log_id: `cayman_${logId}`,
          timestamp: entry.timestamp,
          action_type: 'deposit',
          amount,
          balance_after: balanceAfter
        });
      }
    } else if (logCode === 6011 || titleLower.includes('offshore bank withdraw')) {
      const amount = parseFloat(entry.data?.withdrawn || entry.data?.money_withdrawn || entry.data?.amount || entry.data?.money || 0);
      const balanceAfter = entry.data?.balance !== undefined ? parseFloat(entry.data.balance) : null;
      if (amount > 0) {
        caymanLogsToInsert.push({
          log_id: `cayman_${logId}`,
          timestamp: entry.timestamp,
          action_type: 'withdrawal',
          amount,
          balance_after: balanceAfter
        });
      }
    }
  }

  return {
    archivedLogsToInsert,
    muggingsToInsert,
    vaultLogsToInsert,
    caymanLogsToInsert
  };
}

async function fetchWindowLogs(apiKey, fromSec, toSec, maxPages = 80) {
  const collected = {};
  let currentTo = toSec;
  let page = 0;

  while (page < maxPages && currentTo >= fromSec) {
    page++;
    const url = `https://api.torn.com/user/?selections=log&from=${fromSec}&to=${currentTo}&key=${apiKey}`;
    const res = await fetch(url, { headers: { 'User-Agent': 'TornTreasury/1.0' } });
    const remaining = res.headers.get('x-ratelimit-remaining');
    const json = await res.json();

    if (json.error) {
      if (json.error.code === 5) {
        console.warn(`Rate limit hit on page ${page}. Sleeping 20s before retry...`);
        page--;
        await sleep(20000);
        continue;
      }
      throw new Error(`Torn API Error ${json.error.code}: ${json.error.error}`);
    }

    const batch = json.log || {};
    const entries = Object.entries(batch);
    if (entries.length === 0) break;

    let minTs = Infinity;
    let newCount = 0;

    for (const [id, entry] of entries) {
      if (!collected[id]) {
        collected[id] = entry;
        newCount++;
      }
      const ts = parseInt(entry.timestamp, 10) || 0;
      if (ts > 0 && ts < minTs) minTs = ts;
    }

    const oldestIso = minTs < Infinity ? new Date(minTs * 1000).toISOString().replace('T', ' ').slice(0, 19) : 'N/A';
    console.log(`Page ${page}: ${entries.length} entries (${newCount} new), oldest: ${oldestIso} TCT, remaining_hdr: ${remaining}`);

    if (entries.length < 80) break;
    if (minTs <= fromSec || newCount === 0 || minTs === Infinity) break;

    currentTo = minTs - 1;

    if (remaining !== null && parseInt(remaining, 10) < 25) {
      console.log(`Low rate-limit remaining (${remaining}). Pausing 15s...`);
      await sleep(15000);
    } else {
      await sleep(REQUEST_DELAY_MS);
    }
  }

  return { collected, pagesUsed: page };
}

async function run() {
  const fromArg = process.argv.find((a) => a.startsWith('--from='))?.split('=')[1] || '2026-11-05T00:00:00Z';
  const toArg = process.argv.find((a) => a.startsWith('--to='))?.split('=')[1] || '2026-11-23T03:00:00Z';

  const fromSec = Math.floor(new Date(fromArg).getTime() / 1000);
  const toSec = Math.floor(new Date(toArg).getTime() / 1000);

  const users = await usersRepo.getAllUsersWithTornKeys();
  if (users.length === 0) {
    throw new Error('No users with a configured Torn API key found.');
  }

  for (const user of users) {
    console.log(`Backfilling logs for ${user.email} (${user.id}) from ${fromArg} to ${toArg}...`);
    const { collected, pagesUsed } = await fetchWindowLogs(user.apiKey, fromSec, toSec);
    const totalFetched = Object.keys(collected).length;

    const {
      archivedLogsToInsert,
      muggingsToInsert,
      vaultLogsToInsert,
      caymanLogsToInsert
    } = parseDerivedEvents(collected);

    const archivedAdded = await logsRepo.insertArchivedLogsBatch(user.id, archivedLogsToInsert);
    const muggingsAdded = await muggingsRepo.insertMuggingsBatch(user.id, muggingsToInsert);
    const vaultAdded = await vaultRepo.insertVaultLogsBatch(user.id, vaultLogsToInsert);
    const caymanAdded = await caymanRepo.insertCaymanLogsBatch(user.id, caymanLogsToInsert);
    const inventoryCount = await inventoryRepo.rebuildInventoryFromArchivedLogs(user.id);

    console.log(JSON.stringify({
      user: user.email,
      pages_used: pagesUsed,
      total_fetched: totalFetched,
      archived_added: archivedAdded,
      muggings_added: muggingsAdded,
      vault_added: vaultAdded,
      cayman_added: caymanAdded,
      inventory_items_rebuilt: inventoryCount
    }, null, 2));
  }

  await db.pool.end();
}

run().catch(async (err) => {
  console.error('Backfill failed:', err);
  await db.pool.end();
  process.exit(1);
});
