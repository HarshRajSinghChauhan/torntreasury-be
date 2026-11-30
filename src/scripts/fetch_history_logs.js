const fs = require('fs');
const path = require('path');
const https = require('https');
const env = require('../config/env');

const OUTPUT_DIR = path.join(__dirname, '..', '..', 'data', 'logs');
if (!fs.existsSync(OUTPUT_DIR)) {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
}

// Ensure 750ms between requests (<80 req/min, safely below 100 limit)
const REQUEST_DELAY_MS = 750;

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function fetchLogsPage(from, to) {
  return new Promise((resolve, reject) => {
    const url = `https://api.torn.com/user/?selections=log&from=${from}&to=${to}&key=${env.TORN_API_KEY}`;

    const req = https.get(url, (res) => {
      let data = '';
      const remaining = res.headers['x-ratelimit-remaining'];
      const limit = res.headers['x-ratelimit-limit'];

      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          if (json.error) {
            reject(new Error(`Torn API Error ${json.error.code}: ${json.error.error}`));
          } else {
            resolve({
              logs: json.log || {},
              remaining: remaining ? parseInt(remaining, 10) : null,
              limit: limit ? parseInt(limit, 10) : 100
            });
          }
        } catch (e) {
          reject(e);
        }
      });
    });

    req.on('error', reject);
    req.setTimeout(15000, () => {
      req.destroy();
      reject(new Error('Torn API request timed out'));
    });
  });
}

/**
 * Fetches all logs for a single UTC calendar day without missing any entries.
 */
async function fetchDayLogs(dateStr) {
  const startOfDay = Math.floor(new Date(`${dateStr}T00:00:00Z`).getTime() / 1000);
  const now = Math.floor(Date.now() / 1000);
  const endOfDay = Math.min(now, Math.floor(new Date(`${dateStr}T23:59:59Z`).getTime() / 1000));

  console.log(`\n📅 Starting log fetch for ${dateStr} (Unix ${startOfDay} to ${endOfDay})...`);

  const dayLogsMap = new Map();
  let currentTo = endOfDay;
  let pageCount = 0;
  let emptyPagesInRow = 0;

  while (currentTo >= startOfDay && emptyPagesInRow < 3) {
    pageCount++;
    console.log(`   [${dateStr}] Page ${pageCount} querying from ${startOfDay} to ${currentTo}...`);

    let res;
    try {
      res = await fetchLogsPage(startOfDay, currentTo);
    } catch (err) {
      console.error(`   ⚠️ Error on page ${pageCount}: ${err.message}. Waiting 3s before retry...`);
      await sleep(3000);
      continue;
    }

    const entries = Object.entries(res.logs);
    if (entries.length === 0) {
      console.log(`   [${dateStr}] No more logs returned for this window.`);
      break;
    }

    let newEntriesThisPage = 0;
    let minTimestampThisPage = Infinity;

    for (const [logId, entry] of entries) {
      if (!dayLogsMap.has(logId)) {
        dayLogsMap.set(logId, {
          log_id: logId,
          timestamp: entry.timestamp,
          log_code: entry.log,
          title: entry.title,
          category: entry.category,
          data: entry.data
        });
        newEntriesThisPage++;
      }
      if (entry.timestamp < minTimestampThisPage) {
        minTimestampThisPage = entry.timestamp;
      }
    }

    console.log(`   [${dateStr}] Page ${pageCount}: received ${entries.length} logs (${newEntriesThisPage} new). Oldest timestamp: ${new Date(minTimestampThisPage * 1000).toISOString()}`);

    // If rate limit remaining is low, back off
    if (res.remaining !== null && res.remaining < 25) {
      console.log(`   ⏳ Rate limit buffer low (${res.remaining} remaining). Pausing for 5s...`);
      await sleep(5000);
    } else {
      await sleep(REQUEST_DELAY_MS);
    }

    // Check if we reached the start of the day or if page had fewer than 100 items
    if (entries.length < 100) {
      console.log(`   [${dateStr}] Page had fewer than 100 items (${entries.length}). All logs for day retrieved.`);
      break;
    }

    if (minTimestampThisPage <= startOfDay) {
      console.log(`   [${dateStr}] Reached start of day timestamp.`);
      break;
    }

    if (newEntriesThisPage === 0) {
      emptyPagesInRow++;
      currentTo = minTimestampThisPage - 1;
    } else {
      emptyPagesInRow = 0;
      currentTo = minTimestampThisPage - 1;
    }
  }

  // Convert to array and sort chronologically (oldest to newest)
  const sortedLogs = Array.from(dayLogsMap.values()).sort((a, b) => a.timestamp - b.timestamp);

  const filePath = path.join(OUTPUT_DIR, `${dateStr}.json`);
  fs.writeFileSync(filePath, JSON.stringify(sortedLogs, null, 2), 'utf8');

  console.log(`✅ Saved ${sortedLogs.length} logs for ${dateStr} into ${filePath}`);
  return sortedLogs;
}

async function run() {
  const days = [
    '2026-11-23',
    '2026-11-24',
    '2026-11-25',
    '2026-11-26',
    '2026-11-27',
    '2026-11-28',
    '2026-11-29',
    '2026-11-30'
  ];

  console.log(`🚀 Starting full log ingestion for ${days.length} days (${days[0]} to ${days[days.length - 1]})...`);
  console.log(`📂 Destination: ${OUTPUT_DIR}`);

  const allLogs = [];

  for (const day of days) {
    const dayLogs = await fetchDayLogs(day);
    allLogs.push(...dayLogs);
  }

  console.log(`\n🎉 Total logs collected across all days: ${allLogs.length}`);

  // Filter for travel, trade, market, bazaar, flight, vault, and mugging logs
  const travelAndTradeLogs = allLogs.filter(log => {
    const title = (log.title || '').toLowerCase();
    const cat = (log.category || '').toLowerCase();
    return (
      cat.includes('travel') ||
      cat.includes('market') ||
      cat.includes('bazaar') ||
      cat.includes('faction') ||
      title.includes('travel') ||
      title.includes('flight') ||
      title.includes('abroad') ||
      title.includes('buy') ||
      title.includes('sell') ||
      title.includes('market') ||
      title.includes('bazaar') ||
      title.includes('mug') ||
      title.includes('vault')
    );
  });

  const filteredPath = path.join(OUTPUT_DIR, 'travel_and_trade_summary.json');
  fs.writeFileSync(filteredPath, JSON.stringify(travelAndTradeLogs, null, 2), 'utf8');
  console.log(`💾 Saved ${travelAndTradeLogs.length} travel and trade logs into ${filteredPath}`);

  process.exit(0);
}

run().catch(err => {
  console.error('Fatal error running log ingestion:', err);
  process.exit(1);
});
