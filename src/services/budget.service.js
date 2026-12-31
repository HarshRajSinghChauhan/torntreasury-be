const budgetRepo = require('../repositories/budget.repository');
const bankService = require('./bank.service');
const bankRepo = require('../repositories/bank.repository');
const vaultRepo = require('../repositories/vault.repository');
const wealthRepo = require('../repositories/wealth.repository');
const usersRepo = require('../repositories/users.repository');
const tornApiService = require('./tornApi.service');
const { getItemInfo } = require('../config/tornItemsCatalog');
const { extractTradeEvents } = require('../utils/tradeParser');

const WEEK_SEC = 7 * 86400;
const DAY_SEC = 86400;
const ROLLOVER_GRACE_SEC = 36 * 3600;
const DEFAULT_BANK_CAP = 2000000000;
const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// Authoritative Torn City log 6000 `destination` IDs (2, 6, 8, 9, 10, 11, 12 verified directly against synced logs)
const TRAVEL_DESTINATIONS = [
  { id: 11, name: 'United Arab Emirates', short_name: 'UAE' },
  { id: 6, name: 'China', short_name: 'China' },
  { id: 10, name: 'United Kingdom', short_name: 'UK' },
  { id: 12, name: 'Cayman Islands', short_name: 'Cayman' },
  { id: 8, name: 'Switzerland', short_name: 'Switzerland' },
  { id: 9, name: 'Canada', short_name: 'Canada' },
  { id: 2, name: 'Mexico', short_name: 'Mexico' },
  { id: 3, name: 'Hawaii', short_name: 'Hawaii' },
  { id: 7, name: 'Argentina', short_name: 'Argentina' },
  { id: 5, name: 'Japan', short_name: 'Japan' },
  { id: 4, name: 'South Africa', short_name: 'South Africa' }
];
const TRAVEL_DEST_MAP = new Map(TRAVEL_DESTINATIONS.map((d) => [d.id, d]));

function extractOutboundFlights(rawLogs) {
  const flights = [];
  for (const row of rawLogs) {
    if (parseInt(row.log_code, 10) !== 6000) continue;
    const ts = parseInt(row.timestamp, 10) || 0;
    if (ts <= 0) continue;
    const data = typeof row.data_payload === 'string'
      ? JSON.parse(row.data_payload)
      : (row.data_payload || {});
    const origin = parseInt(data.origin, 10) || 0;
    const destination = parseInt(data.destination, 10) || 0;
    // Count outbound trips from Torn City (1) only so round-trips aren't double-counted
    if (origin === 1 && destination > 1) {
      const destMeta = TRAVEL_DEST_MAP.get(destination);
      flights.push({
        timestamp: ts,
        country_id: destination,
        country_name: destMeta ? destMeta.name : `Country #${destination}`,
        short_name: destMeta ? destMeta.short_name : `#${destination}`
      });
    }
  }
  return flights;
}

const BANK_TERMS = [
  { key: '1w', label: '1 Week', short_label: '1w', days: 7 },
  { key: '2w', label: '2 Weeks', short_label: '2w', days: 14 },
  { key: '1m', label: '1 Month', short_label: '1m', days: 30 },
  { key: '2m', label: '2 Months', short_label: '2m', days: 60 },
  { key: '3m', label: '3 Months', short_label: '3m', days: 90 }
];

const FALLBACK_TERM_RATES = {
  '1w': 1.2,
  '2w': 2.5,
  '1m': 6.5,
  '2m': 13.0,
  '3m': 18.25
};

const QUICK_PRESET_ITEMS = [
  { key: 'xanax', label: 'Xanax', category: 'drug', item_id: 206, default_qty: 14 },
  { key: 'ecstasy', label: 'Ecstasy', category: 'drug', item_id: 197, default_qty: 2 },
  { key: 'candies', label: 'Candies (All)', category: 'candy', item_id: null, default_qty: 21, default_unit_price: 50000 },
  { key: 'beer', label: 'Bottle of Beer', category: 'alcohol', item_id: 180, default_qty: 24 },
  { key: 'rehab', label: 'Rehab', category: 'operating', item_id: null, default_qty: 1, default_unit_price: 250000 },
  { key: 'upkeep', label: 'Property Upkeep', category: 'operating', item_id: null, default_qty: 1, default_unit_price: 100000 },
  { key: 'tickets', label: 'Flight Tickets', category: 'operating', item_id: null, default_qty: 14, default_unit_price: 10000 }
];

const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const round4 = (v) => Math.round((Number(v) || 0) * 10000) / 10000;

function formatShortDate(unixSec) {
  const dt = new Date(unixSec * 1000);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[dt.getUTCMonth()]} ${dt.getUTCDate()}`;
}

function getWeekStartSecEndingOn(unixSec, weekEndDay = 0) {
  const safeEnd = ((parseInt(weekEndDay, 10) || 0) % 7 + 7) % 7;
  const weekStartDay = (safeEnd + 1) % 7; // e.g. end=Fri(5) -> start=Sat(6); end=Sun(0) -> start=Mon(1)
  const dt = new Date(unixSec * 1000);
  const dayOfWeek = dt.getUTCDay();
  const diffToStart = (dayOfWeek - weekStartDay + 7) % 7;
  const utcMidnightMs = Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate());
  return Math.floor(utcMidnightMs / 1000) - diffToStart * DAY_SEC;
}

function durationDaysToTermKey(durationDays) {
  const d = parseInt(durationDays, 10) || 7;
  if (d >= 75) return '3m';
  if (d >= 45) return '2m';
  if (d >= 21) return '1m';
  if (d >= 10) return '2w';
  return '1w';
}

/**
 * Builds 8 chronological auto-renewing weekly windows ending with the current active week.
 * Supports custom fixed week-end weekday (0=Sun..6=Sat TCT) with auto-detection from active bank maturity day.
 */
function buildWeeklyWindows(nowSec, cycleMode, activeBank, preferredWeekEndDay = null, count = 8) {
  let effectiveMode = cycleMode === 'bank_cycle' ? 'bank_cycle' : 'calendar_week';
  const detectedBankEndDay = activeBank?.maturity_timestamp
    ? new Date(parseInt(activeBank.maturity_timestamp, 10) * 1000).getUTCDay()
    : null;
  const effectiveWeekEndDay = (preferredWeekEndDay !== null && preferredWeekEndDay !== undefined)
    ? ((parseInt(preferredWeekEndDay, 10) || 0) % 7 + 7) % 7
    : (detectedBankEndDay !== null ? detectedBankEndDay : 0);

  let currentStartSec;
  let currentEndSec;

  if (effectiveMode === 'bank_cycle' && activeBank && activeBank.started_timestamp) {
    const started = parseInt(activeBank.started_timestamp, 10);
    const elapsedWeeks = Math.max(0, Math.floor((nowSec - started) / WEEK_SEC));
    currentStartSec = started + elapsedWeeks * WEEK_SEC;
    currentEndSec = currentStartSec + WEEK_SEC;
  } else {
    effectiveMode = 'calendar_week';
    currentStartSec = getWeekStartSecEndingOn(nowSec, effectiveWeekEndDay);
    currentEndSec = currentStartSec + WEEK_SEC;
  }

  const windows = [];
  for (let i = count - 1; i >= 0; i--) {
    const startTs = currentStartSec - i * WEEK_SEC;
    const endTs = startTs + WEEK_SEC;
    const endDisplayTs = endTs - 1;
    windows.push({
      index: count - 1 - i,
      key: `w_${startTs}`,
      start_ts: startTs,
      end_ts: endTs,
      label: `${formatShortDate(startTs)} – ${formatShortDate(endDisplayTs)}`,
      short_label: formatShortDate(startTs),
      is_current: i === 0
    });
  }

  const weekEndDrift = (
    effectiveMode === 'calendar_week' &&
    preferredWeekEndDay !== null &&
    preferredWeekEndDay !== undefined &&
    detectedBankEndDay !== null &&
    detectedBankEndDay !== effectiveWeekEndDay
  )
    ? {
        current_day: effectiveWeekEndDay,
        current_label: WEEKDAY_NAMES[effectiveWeekEndDay],
        detected_day: detectedBankEndDay,
        detected_label: WEEKDAY_NAMES[detectedBankEndDay]
      }
    : null;

  return {
    effective_cycle_mode: effectiveMode,
    effective_week_end_day: effectiveWeekEndDay,
    effective_week_end_label: WEEKDAY_NAMES[effectiveWeekEndDay],
    effective_week_start_label: WEEKDAY_NAMES[(effectiveWeekEndDay + 1) % 7],
    detected_bank_end_day: detectedBankEndDay,
    detected_bank_end_label: detectedBankEndDay !== null ? WEEKDAY_NAMES[detectedBankEndDay] : null,
    week_end_day_source: preferredWeekEndDay !== null && preferredWeekEndDay !== undefined
      ? 'manual'
      : (detectedBankEndDay !== null ? 'auto_bank' : 'default_sunday'),
    week_end_drift: weekEndDrift,
    current_start_ts: currentStartSec,
    current_end_ts: currentEndSec,
    windows
  };
}

/**
 * Parses archived_logs into normalized cash income and expense events.
 */
function parseFinancialEvents(rawLogs) {
  const incomeEvents = [];
  const expenseEvents = [];

  for (const row of rawLogs) {
    const ts = parseInt(row.timestamp, 10) || 0;
    if (ts <= 0) continue;

    const logCode = parseInt(row.log_code, 10) || 0;
    const titleLower = String(row.title || '').toLowerCase();
    const data = typeof row.data_payload === 'string'
      ? JSON.parse(row.data_payload)
      : (row.data_payload || {});

    // ---- INCOME ----
    // 1. Item Market / Bazaar Sell (1113)
    if (logCode === 1113 || titleLower.includes('market sell') || titleLower.includes('bazaar sell')) {
      const items = Array.isArray(data.items) ? data.items : [];
      const gross = parseFloat(data.cost_total) || 0;
      const fee = parseFloat(data.fee) || 0;
      const netTotal = Math.max(0, gross - fee);
      const totalQty = items.reduce((s, it) => s + (parseInt(it.qty, 10) || 0), 0);

      if (items.length > 0 && totalQty > 0 && netTotal > 0) {
        for (const it of items) {
          const itemId = parseInt(it.id, 10) || 0;
          const qty = parseInt(it.qty, 10) || 0;
          if (itemId <= 0 || qty <= 0) continue;
          const share = items.length === 1 ? 1 : qty / totalQty;
          const info = getItemInfo(itemId);
          const isTravelItem = info.type === 'Flower' || info.type === 'Plushie';
          incomeEvents.push({
            timestamp: ts,
            bucket: isTravelItem ? 'travel_sales' : 'other_sales',
            item_id: itemId,
            item_name: info.name,
            item_type: info.type,
            qty,
            amount: netTotal * share
          });
        }
      }
      continue;
    }

    // 2. NPC Shop Sell (4210)
    if (logCode === 4210 || titleLower.includes('shop sell')) {
      const itemId = parseInt(data.item, 10) || 0;
      const qty = parseInt(data.quantity, 10) || 0;
      const val = parseFloat(data.total_value || (data.value_each ? data.value_each * qty : 0)) || 0;
      if (val > 0) {
        const info = getItemInfo(itemId);
        const isTravelItem = info.type === 'Flower' || info.type === 'Plushie';
        incomeEvents.push({
          timestamp: ts,
          bucket: isTravelItem ? 'travel_sales' : 'other_sales',
          item_id: itemId,
          item_name: info.name,
          item_type: info.type,
          qty: qty || 1,
          amount: val
        });
      }
      continue;
    }

    // 3. Job / Company Pay (6220, 6221)
    if (logCode === 6220 || logCode === 6221) {
      const pay = parseFloat(data.pay || data.wage || data.money || 0) || 0;
      if (pay > 0) {
        incomeEvents.push({
          timestamp: ts,
          bucket: 'job_crimes',
          item_id: 0,
          item_name: logCode === 6221 ? 'Company Pay' : 'Job Pay',
          item_type: 'Income',
          qty: 1,
          amount: pay
        });
      }
      continue;
    }

    // 4. Crime Success Money Gain (9015)
    if (logCode === 9015) {
      const gained = parseFloat(data.money_gained || data.money || 0) || 0;
      if (gained > 0) {
        incomeEvents.push({
          timestamp: ts,
          bucket: 'job_crimes',
          item_id: 0,
          item_name: 'Crimes',
          item_type: 'Income',
          qty: 1,
          amount: gained
        });
      }
      continue;
    }

    // 5. Faction Payout Money Balance Receive (6795)
    if (logCode === 6795) {
      const delta = data.balance_change !== undefined
        ? parseFloat(data.balance_change)
        : ((parseFloat(data.balance_after) || 0) - (parseFloat(data.balance_before) || 0));
      if (delta > 0) {
        incomeEvents.push({
          timestamp: ts,
          bucket: 'job_crimes',
          item_id: 0,
          item_name: data.scenario ? `OC: ${data.scenario}` : 'Faction Payout',
          item_type: 'Income',
          qty: 1,
          amount: delta
        });
      }
      continue;
    }

    // 6. Attack Mug Win (8155)
    if (logCode === 8155 || (titleLower.includes('attack mug') && !titleLower.includes('receive'))) {
      const mugged = parseFloat(data.money_mugged || data.amount || 0) || 0;
      if (mugged > 0) {
        incomeEvents.push({
          timestamp: ts,
          bucket: 'job_crimes',
          item_id: 0,
          item_name: 'Mugging Gain',
          item_type: 'Income',
          qty: 1,
          amount: mugged
        });
      }
      continue;
    }

    // ---- EXPENSES ----
    // 1. Travel Abroad Buy (4201)
    if (logCode === 4201 || titleLower.includes('abroad buy')) {
      const itemId = parseInt(data.item, 10) || 0;
      const qty = parseInt(data.quantity, 10) || 0;
      const costTotal = parseFloat(data.cost_total || (data.cost_each ? data.cost_each * qty : 0)) || 0;
      if (costTotal > 0) {
        const info = getItemInfo(itemId, data.area);
        expenseEvents.push({
          timestamp: ts,
          bucket: 'travel_abroad',
          category: 'travel',
          item_id: itemId,
          item_name: info.name,
          item_type: info.type,
          qty: qty || 1,
          unit_cost: qty > 0 ? costTotal / qty : costTotal,
          amount: costTotal,
          is_travel_stock: info.type === 'Flower' || info.type === 'Plushie'
        });
      }
      continue;
    }

    // 2. Points Market Buy (5010)
    if (logCode === 5010 || titleLower.includes('points market buy')) {
      const qty = parseInt(data.quantity, 10) || 0;
      const costTotal = parseFloat(data.cost_total || (data.cost_each ? data.cost_each * qty : 0)) || 0;
      if (costTotal > 0) {
        expenseEvents.push({
          timestamp: ts,
          bucket: 'other_items',
          category: 'item',
          item_id: 0,
          item_name: 'Torn Points',
          item_type: 'Currency',
          qty: qty || 1,
          unit_cost: qty > 0 ? costTotal / qty : costTotal,
          amount: costTotal,
          is_travel_stock: false
        });
      }
      continue;
    }

    // 3. Item Market / Bazaar Buy (1112, 1225)
    if (logCode === 1112 || logCode === 1225 || titleLower.includes('item market buy') || titleLower.includes('bazaar buy')) {
      const items = Array.isArray(data.items) ? data.items : [];
      const totalCost = parseFloat(data.cost_total) || 0;
      const totalQty = items.reduce((s, it) => s + (parseInt(it.qty, 10) || 0), 0);

      if (items.length > 0 && totalQty > 0 && totalCost > 0) {
        for (const it of items) {
          const itemId = parseInt(it.id, 10) || 0;
          const qty = parseInt(it.qty, 10) || 0;
          if (itemId <= 0 || qty <= 0) continue;
          const shareCost = items.length === 1 ? totalCost : totalCost * (qty / totalQty);
          const info = getItemInfo(itemId);
          const { bucket, category } = classifyPurchaseType(info.type);
          expenseEvents.push({
            timestamp: ts,
            bucket,
            category,
            item_id: itemId,
            item_name: info.name,
            item_type: info.type,
            qty,
            unit_cost: qty > 0 ? shareCost / qty : shareCost,
            amount: shareCost,
            is_travel_stock: false
          });
        }
      }
      continue;
    }

    // 4. NPC Shop Buy (4200)
    if (logCode === 4200 || titleLower.includes('shop buy')) {
      const itemId = parseInt(data.item, 10) || 0;
      const qty = parseInt(data.quantity, 10) || 0;
      const costTotal = parseFloat(data.cost_total || (data.cost_each ? data.cost_each * qty : 0)) || 0;
      if (costTotal > 0) {
        const info = getItemInfo(itemId);
        const { bucket, category } = classifyPurchaseType(info.type);
        expenseEvents.push({
          timestamp: ts,
          bucket,
          category,
          item_id: itemId,
          item_name: info.name,
          item_type: info.type,
          qty: qty || 1,
          unit_cost: qty > 0 ? costTotal / qty : costTotal,
          amount: costTotal,
          is_travel_stock: false
        });
      }
      continue;
    }

    // 5. Ammo Shop Buy (4500)
    if (logCode === 4500 || titleLower.includes('ammo buy')) {
      const qty = parseInt(data.quantity, 10) || 0;
      const costTotal = parseFloat(data.value || data.cost_total || 0) || 0;
      if (costTotal > 0) {
        expenseEvents.push({
          timestamp: ts,
          bucket: 'other_items',
          category: 'item',
          item_id: 0,
          item_name: `Ammunition #${data.ammo || '?'}`,
          item_type: 'Ammo',
          qty: qty || 1,
          unit_cost: qty > 0 ? costTotal / qty : costTotal,
          amount: costTotal,
          is_travel_stock: false
        });
      }
      continue;
    }

    // 6. Operating Costs (Upkeep 5920, Flight Tickets 6001, Rehab 6005, Gym 5320, Church 5970, Mug loss 8156)
    if (logCode === 5920 || titleLower.includes('property upkeep')) {
      const amt = parseFloat(data.upkeep_paid || 0) || 0;
      if (amt > 0) {
        expenseEvents.push({
          timestamp: ts,
          bucket: 'operating',
          category: 'operating',
          item_id: 0,
          item_name: 'Property Upkeep',
          item_type: 'Upkeep',
          qty: 1,
          unit_cost: amt,
          amount: amt,
          is_travel_stock: false
        });
      }
      continue;
    }
    if (logCode === 6001 || titleLower.includes('travel fee')) {
      const amt = parseFloat(data.cost || 0) || 0;
      if (amt > 0) {
        expenseEvents.push({
          timestamp: ts,
          bucket: 'operating',
          category: 'operating',
          item_id: 0,
          item_name: 'Flight Tickets',
          item_type: 'Travel Ticket',
          qty: 1,
          unit_cost: amt,
          amount: amt,
          is_travel_stock: false
        });
      }
      continue;
    }
    if (logCode === 6005 || titleLower.includes('rehab')) {
      const amt = parseFloat(data.cost || 0) || 0;
      if (amt > 0) {
        const times = parseInt(data.rehab_times, 10) || 1;
        expenseEvents.push({
          timestamp: ts,
          bucket: 'operating',
          category: 'operating',
          item_id: 0,
          item_name: 'Rehab',
          item_type: 'Rehab',
          qty: times,
          unit_cost: amt / times,
          amount: amt,
          is_travel_stock: false
        });
      }
      continue;
    }
    if (logCode === 5320 || titleLower.includes('gym purchase')) {
      const amt = parseFloat(data.cost || 0) || 0;
      if (amt > 0) {
        expenseEvents.push({
          timestamp: ts,
          bucket: 'operating',
          category: 'operating',
          item_id: 0,
          item_name: `Gym Membership #${data.gym || '?'}`,
          item_type: 'Gym',
          qty: 1,
          unit_cost: amt,
          amount: amt,
          is_travel_stock: false
        });
      }
      continue;
    }
    if (logCode === 5970 || titleLower.includes('church donate')) {
      const amt = parseFloat(data.donated || 0) || 0;
      if (amt > 0) {
        expenseEvents.push({
          timestamp: ts,
          bucket: 'operating',
          category: 'operating',
          item_id: 0,
          item_name: 'Church Donation',
          item_type: 'Donation',
          qty: 1,
          unit_cost: amt,
          amount: amt,
          is_travel_stock: false
        });
      }
      continue;
    }
    if (logCode === 8156 || titleLower.includes('mug receive')) {
      const amt = parseFloat(data.money_mugged || data.amount || 0) || 0;
      if (amt > 0) {
        expenseEvents.push({
          timestamp: ts,
          bucket: 'operating',
          category: 'operating',
          item_id: 0,
          item_name: 'Mugging Loss',
          item_type: 'Loss',
          qty: 1,
          unit_cost: amt,
          amount: amt,
          is_travel_stock: false
        });
      }
    }
  }

  // Completed Trades (sales & purchases)
  for (const tradeEvent of extractTradeEvents(rawLogs)) {
    if (tradeEvent.type === 'sale') {
      for (const it of tradeEvent.items) {
        const info = getItemInfo(it.itemId);
        const isTravelItem = info.type === 'Flower' || info.type === 'Plushie';
        incomeEvents.push({
          timestamp: tradeEvent.timestamp,
          bucket: isTravelItem ? 'travel_sales' : 'other_sales',
          item_id: it.itemId,
          item_name: info.name,
          item_type: info.type,
          qty: it.qty,
          amount: it.amount
        });
      }
    } else if (tradeEvent.type === 'purchase') {
      for (const it of tradeEvent.items) {
        const info = getItemInfo(it.itemId);
        const { bucket, category } = classifyPurchaseType(info.type);
        expenseEvents.push({
          timestamp: tradeEvent.timestamp,
          bucket,
          category,
          item_id: it.itemId,
          item_name: info.name,
          item_type: info.type,
          qty: it.qty,
          unit_cost: it.qty > 0 ? it.amount / it.qty : it.amount,
          amount: it.amount,
          is_travel_stock: false
        });
      }
    }
  }

  return { incomeEvents, expenseEvents };
}

function classifyPurchaseType(itemType) {
  if (itemType === 'Drug') return { bucket: 'drugs', category: 'drug' };
  if (itemType === 'Candy') return { bucket: 'candies', category: 'candy' };
  if (itemType === 'Alcohol') return { bucket: 'other_items', category: 'alcohol' };
  if (itemType === 'Medical') return { bucket: 'other_items', category: 'medical' };
  return { bucket: 'other_items', category: 'item' };
}

/**
 * Extracts realized Bank INTEREST PROFIT (never principal!) from matured/withdrawn investments.
 */
function extractBankInterestEvents(bankHistory, rawLogs, nowSec) {
  const interestEvents = [];
  const usedWithdrawIds = new Set();

  // Extract 5451 withdraw logs sorted chronologically
  const withdraws = rawLogs
    .filter((r) => parseInt(r.log_code, 10) === 5451)
    .map((r) => {
      const data = typeof r.data_payload === 'string' ? JSON.parse(r.data_payload) : (r.data_payload || {});
      return {
        log_id: r.log_id,
        timestamp: parseInt(r.timestamp, 10) || 0,
        amount: parseFloat(data.amount || 0) || 0
      };
    })
    .sort((a, b) => a.timestamp - b.timestamp);

  const sortedInvestments = [...bankHistory].sort(
    (a, b) => (parseInt(a.started_timestamp, 10) || 0) - (parseInt(b.started_timestamp, 10) || 0)
  );

  for (const inv of sortedInvestments) {
    const started = parseInt(inv.started_timestamp, 10) || 0;
    const maturity = parseInt(inv.maturity_timestamp, 10) || 0;
    const principal = parseFloat(inv.principal) || 0;
    const expectedProfit = parseFloat(inv.expected_profit) || 0;
    if (principal <= 0 || expectedProfit <= 0) continue;

    // Look for a matching withdrawal after start (within 10 days after maturity or before maturity)
    const matchedWithdraw = withdraws.find(
      (w) => !usedWithdrawIds.has(w.log_id) && w.timestamp > started
    );

    if (matchedWithdraw) {
      usedWithdrawIds.add(matchedWithdraw.log_id);
      const realized = Math.max(0, matchedWithdraw.amount - principal);
      if (realized > 0) {
        interestEvents.push({
          timestamp: matchedWithdraw.timestamp,
          bucket: 'bank_interest',
          item_id: 0,
          item_name: 'Bank Interest Profit',
          item_type: 'Interest',
          qty: 1,
          amount: realized
        });
      }
    } else if (maturity <= nowSec) {
      // Matured and awaiting withdrawal/rollover: count expected interest profit on maturity date
      interestEvents.push({
        timestamp: maturity,
        bucket: 'bank_interest',
        item_id: 0,
        item_name: 'Bank Interest Profit',
        item_type: 'Interest',
        qty: 1,
        amount: expectedProfit
      });
    }
  }

  return interestEvents;
}

/**
 * Extracts strictly verified bank rollover top-ups from Torn log 5450 (Bank invest) vs 5451 (Bank withdraw) / matured worth.
 * Attributes late restarts within ±36h of maturity back to the week that matured (never phantom/assumed amounts).
 */
function extractVerifiedBankRollovers(bankHistory, rawLogs) {
  const withdraws = rawLogs
    .filter((r) => parseInt(r.log_code, 10) === 5451)
    .map((r) => {
      const data = typeof r.data_payload === 'string' ? JSON.parse(r.data_payload) : (r.data_payload || {});
      return {
        log_id: r.log_id,
        timestamp: parseInt(r.timestamp, 10) || 0,
        amount: parseFloat(data.amount || 0) || 0
      };
    })
    .filter((w) => w.timestamp > 0 && w.amount > 0)
    .sort((a, b) => a.timestamp - b.timestamp);

  const invests = rawLogs
    .filter((r) => parseInt(r.log_code, 10) === 5450)
    .map((r) => {
      const data = typeof r.data_payload === 'string' ? JSON.parse(r.data_payload) : (r.data_payload || {});
      return {
        log_id: r.log_id,
        timestamp: parseInt(r.timestamp, 10) || 0,
        new_principal: parseFloat(data.amount || 0) || 0,
        worth: parseFloat(data.worth || 0) || 0,
        duration_sec: parseInt(data.duration, 10) || WEEK_SEC
      };
    })
    .filter((inv) => inv.timestamp > 0 && inv.new_principal > 0)
    .sort((a, b) => a.timestamp - b.timestamp);

  const sortedHistory = [...bankHistory]
    .map((b) => ({
      started_ts: parseInt(b.started_timestamp, 10) || 0,
      maturity_ts: parseInt(b.maturity_timestamp, 10) || 0,
      principal: parseFloat(b.principal) || 0,
      expected_profit: parseFloat(b.expected_profit) || 0
    }))
    .filter((b) => b.started_ts > 0 && b.principal > 0)
    .sort((a, b) => a.started_ts - b.started_ts);

  const usedWithdrawIds = new Set();
  const rollovers = [];

  for (const inv of invests) {
    // Match closest preceding withdrawal within 7 days before this invest
    let matchedWithdraw = null;
    for (let i = withdraws.length - 1; i >= 0; i--) {
      const w = withdraws[i];
      if (usedWithdrawIds.has(w.log_id)) continue;
      if (w.timestamp <= inv.timestamp && (inv.timestamp - w.timestamp) <= 7 * DAY_SEC) {
        matchedWithdraw = w;
        break;
      }
    }
    if (matchedWithdraw) usedWithdrawIds.add(matchedWithdraw.log_id);

    // Match closest preceding investment record
    let prevInv = null;
    for (let i = sortedHistory.length - 1; i >= 0; i--) {
      if (sortedHistory[i].started_ts < inv.timestamp - 60) {
        prevInv = sortedHistory[i];
        break;
      }
    }

    const prevMaturedWorth = matchedWithdraw
      ? matchedWithdraw.amount
      : (prevInv ? (prevInv.principal + prevInv.expected_profit) : 0);
    const prevMaturityTs = prevInv ? prevInv.maturity_ts : (matchedWithdraw ? matchedWithdraw.timestamp : null);
    const isInitialDeposit = prevMaturedWorth <= 0;
    const verifiedTopup = round2(inv.new_principal - prevMaturedWorth);
    const hoursAfterMaturity = prevMaturityTs
      ? round2((inv.timestamp - prevMaturityTs) / 3600)
      : 0;

    // Apply ±36h grace window so sleeping past midnight credits the matured week
    const attributionTs = (prevMaturityTs && Math.abs(inv.timestamp - prevMaturityTs) <= ROLLOVER_GRACE_SEC)
      ? prevMaturityTs
      : inv.timestamp;

    rollovers.push({
      log_id: inv.log_id,
      invest_ts: inv.timestamp,
      attribution_ts: attributionTs,
      prev_maturity_ts: prevMaturityTs,
      prev_matured_worth: round2(prevMaturedWorth),
      new_principal: round2(inv.new_principal),
      verified_topup: verifiedTopup,
      hours_after_maturity: hoursAfterMaturity,
      is_initial_deposit: isInitialDeposit
    });
  }

  return rollovers;
}

/**
 * Computes auto-adjusted Torn Bank interest rate table matching Bank & Vault + live Torn rates.
 */
function resolveBankRateTable({ settings, activeBank, bankHistory }) {
  const baseRates = (settings?.bank_base_rates && typeof settings.bank_base_rates === 'object')
    ? settings.bank_base_rates
    : {};
  const bankMerits = Math.min(10, Math.max(0, parseInt(settings?.bank_merits || 0, 10) || 0));
  const hasTciStock = Boolean(settings?.has_tci_stock);
  const bankCap = Math.max(DEFAULT_BANK_CAP, parseFloat(settings?.bank_cap || DEFAULT_BANK_CAP) || DEFAULT_BANK_CAP);
  const meritMultiplier = 1 + 0.05 * bankMerits;
  const tciMultiplier = hasTciStock ? 1.10 : 1.00;

  const hasLiveBase = BANK_TERMS.some((t) => parseFloat(baseRates[t.key]) > 0);
  const latestHistorical = !activeBank && Array.isArray(bankHistory) && bankHistory.length > 0
    ? bankHistory[0]
    : null;
  const refInv = activeBank || latestHistorical;
  const refDays = refInv ? Math.max(1, parseInt(refInv.duration_days, 10) || 7) : 7;
  const refTermRatePct = refInv ? (parseFloat(refInv.interest_rate) || 0) : 0;
  const refTermKey = durationDaysToTermKey(refDays);
  const impliedAprFromInv = refTermRatePct > 0 ? (refTermRatePct / refDays) * 365 : 0;

  let primarySource = 'default_estimate';
  if (hasLiveBase) primarySource = 'live_torn_api';
  else if (activeBank && refTermRatePct > 0) primarySource = 'bank_vault_active';
  else if (latestHistorical && refTermRatePct > 0) primarySource = 'bank_vault_history';

  const terms = {};
  for (const t of BANK_TERMS) {
    const liveBaseApr = parseFloat(baseRates[t.key]);
    if (liveBaseApr > 0) {
      const effectiveAprPct = liveBaseApr * meritMultiplier * tciMultiplier;
      const termRatePct = effectiveAprPct * (t.days / 365);
      terms[t.key] = {
        ...t,
        base_apr_pct: round4(liveBaseApr),
        effective_apr_pct: round4(effectiveAprPct),
        term_rate_pct: round4(termRatePct),
        source: 'live_torn_api'
      };
    } else if (refTermRatePct > 0 && impliedAprFromInv > 0) {
      const termRatePct = (t.key === refTermKey)
        ? refTermRatePct
        : impliedAprFromInv * (t.days / 365);
      const effectiveAprPct = termRatePct * (365 / t.days);
      terms[t.key] = {
        ...t,
        base_apr_pct: round4(effectiveAprPct / (meritMultiplier * tciMultiplier)),
        effective_apr_pct: round4(effectiveAprPct),
        term_rate_pct: round4(termRatePct),
        source: primarySource
      };
    } else {
      const termRatePct = FALLBACK_TERM_RATES[t.key] || 1.2;
      const effectiveAprPct = termRatePct * (365 / t.days);
      terms[t.key] = {
        ...t,
        base_apr_pct: round4(effectiveAprPct),
        effective_apr_pct: round4(effectiveAprPct),
        term_rate_pct: round4(termRatePct),
        source: 'default_estimate'
      };
    }
  }

  return {
    primary_source: primarySource,
    active_term_key: refTermKey,
    bank_merits: bankMerits,
    merit_multiplier: round4(meritMultiplier),
    has_tci_stock: hasTciStock,
    tci_multiplier: round4(tciMultiplier),
    bank_cap: bankCap,
    rates_updated_at: settings?.bank_rates_updated_at || null,
    terms
  };
}

/**
 * Simulates exact compounding rollovers across a 90-day horizon, honoring active bank maturity and $2B/$3B cap.
 */
function simulateBankCompounding({
  nowSec,
  activeBank,
  latestCityBankBalance,
  termDays,
  rolloverTermRatePct,
  weeklyContribution,
  bankCap,
  horizonDays = 90
}) {
  const horizonEndTs = nowSec + horizonDays * DAY_SEC;
  const rolloverRate = Math.max(0, rolloverTermRatePct) / 100;
  const contributionPerRollover = Math.max(0, weeklyContribution) * (termDays / 7);

  let currentBankBalance = 0;
  let initialPrincipal = 0;
  let firstMaturityTs = nowSec + termDays * DAY_SEC;
  let firstMaturityPayout = 0;

  if (activeBank) {
    initialPrincipal = parseFloat(activeBank.principal) || 0;
    const totalAtMaturity = parseFloat(activeBank.total_at_maturity) || (initialPrincipal + (parseFloat(activeBank.expected_profit) || 0));
    const currentEstimated = parseFloat(activeBank.current_estimated_total) || initialPrincipal;
    const maturityTs = parseInt(activeBank.maturity_timestamp, 10) || (nowSec + termDays * DAY_SEC);

    currentBankBalance = currentEstimated;
    firstMaturityTs = Math.max(nowSec, maturityTs);
    firstMaturityPayout = totalAtMaturity;
  } else {
    initialPrincipal = Math.max(0, parseFloat(latestCityBankBalance) || 0);
    currentBankBalance = initialPrincipal;
    firstMaturityTs = nowSec + termDays * DAY_SEC;
    firstMaturityPayout = Math.min(bankCap, currentBankBalance) * (1 + rolloverRate);
  }

  let bankPrincipal = Math.min(bankCap, currentBankBalance);
  let overflowCash = Math.max(0, currentBankBalance - bankCap);
  let cumulativeInterest = 0;
  let cumulativeContributions = 0;
  let capHitAtTs = bankPrincipal >= bankCap && bankCap > 0 ? nowSec : null;

  const schedule = [];
  const anchors = [
    {
      timestamp: nowSec,
      bank_balance: round2(bankPrincipal),
      overflow_cash: round2(overflowCash),
      total_balance: round2(bankPrincipal + overflowCash),
      cumulative_interest: round2(cumulativeInterest),
      cumulative_contributions: 0,
      rollover_index: 0
    }
  ];

  let cycleStartTs = nowSec;
  let cycleEndTs = firstMaturityTs;
  let isFirstCycle = true;
  let cycleIdx = 0;

  // Iterate rollovers up to and slightly past horizonEndTs so day 90 is cleanly interpolated
  while (cycleIdx < 30 && cycleStartTs < horizonEndTs) {
    cycleIdx += 1;
    let openingBank;
    let interestEarned;
    let effectiveRateUsed;
    let grossMaturedBank;

    if (isFirstCycle && activeBank) {
      openingBank = initialPrincipal;
      const lockedProfit = Math.max(0, firstMaturityPayout - initialPrincipal);
      const remainingProfit = Math.max(0, firstMaturityPayout - currentBankBalance);
      interestEarned = remainingProfit;
      grossMaturedBank = firstMaturityPayout;
      effectiveRateUsed = parseFloat(activeBank.interest_rate) || rolloverTermRatePct;
      // Only add remaining accrued-to-maturity profit to cumulativeInterest
      cumulativeInterest += remainingProfit;
      // Record displayed total interest for the full cycle in the table
      const nextRaw = grossMaturedBank + contributionPerRollover;
      const newBank = Math.min(bankCap, nextRaw);
      const addedOverflow = Math.max(0, nextRaw - bankCap);
      overflowCash += addedOverflow;
      cumulativeContributions += contributionPerRollover;

      if (capHitAtTs === null && newBank >= bankCap && bankCap > 0) {
        capHitAtTs = cycleEndTs;
      }

      schedule.push({
        cycle: cycleIdx,
        start_ts: parseInt(activeBank.started_timestamp, 10) || cycleStartTs,
        maturity_ts: cycleEndTs,
        date_label: formatShortDate(cycleEndTs),
        opening_principal: round2(openingBank),
        rate_pct: round4(effectiveRateUsed),
        interest_earned: round2(lockedProfit),
        contribution_added: round2(contributionPerRollover),
        closing_bank: round2(newBank),
        overflow_cash: round2(overflowCash),
        total_balance: round2(newBank + overflowCash),
        is_active_cycle: true
      });

      bankPrincipal = newBank;
      isFirstCycle = false;
    } else {
      openingBank = bankPrincipal;
      interestEarned = openingBank * rolloverRate;
      grossMaturedBank = openingBank + interestEarned;
      effectiveRateUsed = rolloverTermRatePct;
      cumulativeInterest += interestEarned;

      const nextRaw = grossMaturedBank + contributionPerRollover;
      const newBank = Math.min(bankCap, nextRaw);
      const addedOverflow = Math.max(0, nextRaw - bankCap);
      overflowCash += addedOverflow;
      cumulativeContributions += contributionPerRollover;

      if (capHitAtTs === null && newBank >= bankCap && bankCap > 0) {
        capHitAtTs = cycleEndTs;
      }

      schedule.push({
        cycle: cycleIdx,
        start_ts: cycleStartTs,
        maturity_ts: cycleEndTs,
        date_label: formatShortDate(cycleEndTs),
        opening_principal: round2(openingBank),
        rate_pct: round4(effectiveRateUsed),
        interest_earned: round2(interestEarned),
        contribution_added: round2(contributionPerRollover),
        closing_bank: round2(newBank),
        overflow_cash: round2(overflowCash),
        total_balance: round2(newBank + overflowCash),
        is_active_cycle: false
      });

      bankPrincipal = newBank;
    }

    anchors.push({
      timestamp: cycleEndTs,
      bank_balance: round2(bankPrincipal),
      overflow_cash: round2(overflowCash),
      total_balance: round2(bankPrincipal + overflowCash),
      cumulative_interest: round2(cumulativeInterest),
      cumulative_contributions: round2(cumulativeContributions),
      rollover_index: cycleIdx
    });

    cycleStartTs = cycleEndTs;
    cycleEndTs = cycleStartTs + termDays * DAY_SEC;
    if (cycleStartTs > horizonEndTs + termDays * DAY_SEC) break;
  }

  // Build smooth daily points at day 0, 3, 6, ..., 90 (always including exact day 30, 60, 90)
  const sampleAtTs = (targetTs) => {
    if (anchors.length === 1 || targetTs <= anchors[0].timestamp) return anchors[0];
    for (let i = 0; i < anchors.length - 1; i++) {
      const a = anchors[i];
      const b = anchors[i + 1];
      if (targetTs >= a.timestamp && targetTs <= b.timestamp) {
        const span = Math.max(1, b.timestamp - a.timestamp);
        const ratio = Math.min(1, Math.max(0, (targetTs - a.timestamp) / span));
        // Interest accrues smoothly; exact bank balance at maturity hits b exactly
        const bankVal = a.bank_balance + (b.bank_balance - a.bank_balance) * ratio;
        const overflowVal = a.overflow_cash + (b.overflow_cash - a.overflow_cash) * ratio;
        const intVal = a.cumulative_interest + (b.cumulative_interest - a.cumulative_interest) * ratio;
        const contribVal = a.cumulative_contributions + (b.cumulative_contributions - a.cumulative_contributions) * ratio;
        return {
          timestamp: targetTs,
          bank_balance: round2(bankVal),
          overflow_cash: round2(overflowVal),
          total_balance: round2(bankVal + overflowVal),
          cumulative_interest: round2(intVal),
          cumulative_contributions: round2(contribVal),
          rollover_index: b.rollover_index
        };
      }
    }
    return anchors[anchors.length - 1];
  };

  const dailySeries = [];
  for (let d = 0; d <= horizonDays; d += 3) {
    const ts = nowSec + d * DAY_SEC;
    const pt = sampleAtTs(ts);
    dailySeries.push({
      day: d,
      label: d === 0 ? 'Today' : formatShortDate(ts),
      ...pt
    });
  }

  const m30 = sampleAtTs(nowSec + 30 * DAY_SEC);
  const m60 = sampleAtTs(nowSec + 60 * DAY_SEC);
  const m90 = sampleAtTs(nowSec + 90 * DAY_SEC);
  const startTotal = anchors[0].total_balance;

  return {
    starting_balance: round2(startTotal),
    cap_hit_ts: capHitAtTs,
    milestones: {
      month_1: {
        day: 30,
        date_label: formatShortDate(nowSec + 30 * DAY_SEC),
        bank_balance: m30.bank_balance,
        overflow_cash: m30.overflow_cash,
        total_balance: m30.total_balance,
        profit_earned: round2(m30.cumulative_interest),
        contributions_added: round2(m30.cumulative_contributions),
        net_growth: round2(m30.total_balance - startTotal)
      },
      month_2: {
        day: 60,
        date_label: formatShortDate(nowSec + 60 * DAY_SEC),
        bank_balance: m60.bank_balance,
        overflow_cash: m60.overflow_cash,
        total_balance: m60.total_balance,
        profit_earned: round2(m60.cumulative_interest),
        contributions_added: round2(m60.cumulative_contributions),
        net_growth: round2(m60.total_balance - startTotal)
      },
      month_3: {
        day: 90,
        date_label: formatShortDate(nowSec + 90 * DAY_SEC),
        bank_balance: m90.bank_balance,
        overflow_cash: m90.overflow_cash,
        total_balance: m90.total_balance,
        profit_earned: round2(m90.cumulative_interest),
        contributions_added: round2(m90.cumulative_contributions),
        net_growth: round2(m90.total_balance - startTotal)
      }
    },
    series: dailySeries,
    rollover_schedule: schedule
  };
}

/**
 * Compresses historical asset_snapshots into a clean daily bank balance curve.
 */
function buildBankHistorySeries(snapshots, nowSec) {
  if (!Array.isArray(snapshots) || snapshots.length === 0) return [];
  const byDay = new Map();
  for (const row of snapshots) {
    const ts = parseInt(row.timestamp, 10) || 0;
    const bal = Math.max(0, parseFloat(row.city_bank) || 0);
    if (ts <= 0) continue;
    const dayKey = new Date(ts * 1000).toISOString().slice(0, 10);
    const prev = byDay.get(dayKey);
    // Keep the end-of-day (or highest positive) balance so transient mid-rollover $0 withdrawals don't create false cliffs
    if (!prev || (bal > 0 && ts >= prev.lastPositiveTs) || (prev.bank_balance === 0 && bal > 0)) {
      byDay.set(dayKey, {
        date: dayKey,
        timestamp: ts,
        lastPositiveTs: bal > 0 ? ts : (prev?.lastPositiveTs || 0),
        bank_balance: bal > 0 ? bal : (prev?.bank_balance || 0),
        label: formatShortDate(ts)
      });
    }
  }
  const result = Array.from(byDay.values())
    .filter((pt) => pt.timestamp <= nowSec)
    .sort((a, b) => a.timestamp - b.timestamp)
    .map((pt) => ({
      date: pt.date,
      timestamp: pt.timestamp,
      label: pt.label,
      bank_balance: round2(pt.bank_balance)
    }));
  // Limit to last 45 daily points for visual clarity
  return result.slice(-45);
}

/**
 * Estimates suggested unit prices for budget quick-add presets using user's history first, then Torn catalog.
 */
function buildItemPresets(expenseEvents) {
  const recentPricesById = new Map();
  const recentPricesByCat = new Map();

  for (const ev of expenseEvents) {
    if (ev.qty > 0 && ev.unit_cost > 0) {
      if (ev.item_id > 0) {
        const prev = recentPricesById.get(ev.item_id) || { spent: 0, qty: 0 };
        prev.spent += ev.amount;
        prev.qty += ev.qty;
        recentPricesById.set(ev.item_id, prev);
      }
      const prevCat = recentPricesByCat.get(ev.category) || { spent: 0, qty: 0 };
      prevCat.spent += ev.amount;
      prevCat.qty += ev.qty;
      recentPricesByCat.set(ev.category, prevCat);
    }
  }

  return QUICK_PRESET_ITEMS.map((preset) => {
    let unitPrice = preset.default_unit_price || 0;
    let source = 'default';

    if (preset.item_id && recentPricesById.has(preset.item_id)) {
      const p = recentPricesById.get(preset.item_id);
      unitPrice = Math.round(p.spent / Math.max(1, p.qty));
      source = 'your_history';
    } else if (preset.item_id) {
      const info = getItemInfo(preset.item_id);
      if (info.market_value > 0) {
        unitPrice = info.market_value;
        source = 'market_value';
      }
    } else if (preset.category === 'candy' && recentPricesByCat.has('candy')) {
      const p = recentPricesByCat.get('candy');
      unitPrice = Math.round(p.spent / Math.max(1, p.qty));
      source = 'your_history';
    }

    return {
      key: preset.key,
      label: preset.label,
      category: preset.category,
      item_id: preset.item_id,
      planned_qty: preset.default_qty,
      unit_price: unitPrice,
      weekly_budget: unitPrice * preset.default_qty,
      price_source: source
    };
  });
}

class BudgetService {
  static async getOverview(userId) {
    const nowSec = Math.floor(Date.now() / 1000);

    const [settingsRow, budgetItemsRaw, activeBank, bankHistory, latestWealth, vaultSummary] = await Promise.all([
      budgetRepo.getSettings(userId),
      budgetRepo.getBudgetItems(userId),
      bankService.getActiveInvestment(userId),
      bankRepo.getInvestmentHistory(userId, 25),
      wealthRepo.getLatestSnapshot(userId),
      vaultRepo.getVaultSummary(userId).catch(() => ({ current_balance: 0 }))
    ]);

    const travelAccountingMode = settingsRow?.travel_accounting_mode === 'gross' ? 'gross' : 'net_profit';
    const rawWeekEndDay = (settingsRow?.week_end_day !== null && settingsRow?.week_end_day !== undefined)
      ? parseInt(settingsRow.week_end_day, 10)
      : null;
    const rawFlightsCountryId = (settingsRow?.flights_goal_country_id !== null && settingsRow?.flights_goal_country_id !== undefined)
      ? parseInt(settingsRow.flights_goal_country_id, 10)
      : null;

    const settings = {
      weekly_savings_goal: parseFloat(settingsRow?.weekly_savings_goal ?? 5000000) || 0,
      weekly_income_goal: parseFloat(settingsRow?.weekly_income_goal ?? 0) || 0,
      weekly_expense_budget: parseFloat(settingsRow?.weekly_expense_budget ?? 0) || 0,
      vault_emergency_target: parseFloat(settingsRow?.vault_emergency_target ?? 0) || 0,
      travel_accounting_mode: travelAccountingMode,
      week_end_day: (rawWeekEndDay !== null && !isNaN(rawWeekEndDay) && rawWeekEndDay >= 0 && rawWeekEndDay <= 6)
        ? rawWeekEndDay
        : null,
      weekly_flights_goal: Math.max(0, parseInt(settingsRow?.weekly_flights_goal || 0, 10) || 0),
      flights_goal_country_id: (rawFlightsCountryId !== null && TRAVEL_DEST_MAP.has(rawFlightsCountryId))
        ? rawFlightsCountryId
        : null,
      planned_travel_stock_cost: Math.max(0, parseFloat(settingsRow?.planned_travel_stock_cost ?? 0) || 0),
      auto_renew: settingsRow ? Boolean(settingsRow.auto_renew) : true,
      cycle_mode: settingsRow?.cycle_mode || 'calendar_week',
      include_travel_costs_in_expense: travelAccountingMode === 'gross',
      bank_term_preference: settingsRow?.bank_term_preference || 'auto',
      weekly_reinvest_override:
        settingsRow?.weekly_reinvest_override !== null && settingsRow?.weekly_reinvest_override !== undefined
          ? parseFloat(settingsRow.weekly_reinvest_override)
          : null
    };

    const windowInfo = buildWeeklyWindows(nowSec, settings.cycle_mode, activeBank, settings.week_end_day, 8);
    // Fetch slightly earlier logs so prior 5451 withdraw / 5450 rollover pairs always match cleanly
    const earliestTs = windowInfo.windows[0].start_ts - 14 * DAY_SEC;

    const [rawLogs, bankSnapshots, vaultLogs] = await Promise.all([
      budgetRepo.getBudgetLogsSince(userId, earliestTs),
      budgetRepo.getBankSnapshotHistory(userId, nowSec - 60 * DAY_SEC),
      budgetRepo.getVaultLogsSince(userId, earliestTs).catch(() => [])
    ]);

    const { incomeEvents, expenseEvents } = parseFinancialEvents(rawLogs);
    const bankInterestEvents = extractBankInterestEvents(bankHistory, rawLogs, nowSec);
    const verifiedRollovers = extractVerifiedBankRollovers(bankHistory, rawLogs);
    const outboundFlights = extractOutboundFlights(rawLogs);
    const allIncomeEvents = [...incomeEvents, ...bankInterestEvents];

    // Live Faction Vault balance (matches sync.service.js priority)
    const snapshotVault = parseFloat(latestWealth?.faction_vault || 0) || 0;
    const summaryVault = parseFloat(vaultSummary?.current_balance || 0) || 0;
    const vaultCurrentBalance = round2(snapshotVault > 0 ? snapshotVault : summaryVault);

    // Pre-compute planned weekly item budget total so the waterfall plan is known before building weekly checklists
    const plannedItemsSum = round2(
      budgetItemsRaw.reduce((sum, row) => sum + (parseFloat(row.weekly_budget) || 0), 0)
    );
    const isNetTravelMode = settings.travel_accounting_mode === 'net_profit';
    const effectiveExpenseBudget = settings.weekly_expense_budget > 0
      ? round2(settings.weekly_expense_budget)
      : round2(plannedItemsSum + (isNetTravelMode ? 0 : settings.planned_travel_stock_cost));
    const effectiveIncomeGoal = settings.weekly_income_goal > 0
      ? round2(settings.weekly_income_goal)
      : round2(effectiveExpenseBudget + settings.weekly_savings_goal);

    const plannedRemaining = round2(effectiveIncomeGoal - effectiveExpenseBudget);
    const vaultTarget = round2(settings.vault_emergency_target);
    const vaultShortfall = round2(Math.max(0, vaultTarget - vaultCurrentBalance));
    const plannedToVault = round2(Math.min(Math.max(0, plannedRemaining), vaultShortfall));
    const plannedToBank = round2(Math.max(0, plannedRemaining - plannedToVault));

    const waterfallPlan = {
      income_goal: effectiveIncomeGoal,
      income_goal_is_derived: settings.weekly_income_goal <= 0,
      expense_budget: effectiveExpenseBudget,
      expense_budget_is_auto: settings.weekly_expense_budget <= 0,
      planned_remaining: plannedRemaining,
      vault_target: vaultTarget,
      vault_current: vaultCurrentBalance,
      vault_shortfall: vaultShortfall,
      planned_to_vault: plannedToVault,
      planned_to_bank: plannedToBank,
      is_over_budgeted: plannedRemaining < 0,
      over_budget_amount: round2(Math.max(0, -plannedRemaining))
    };

    // Aggregate each week window
    const weeks = windowInfo.windows.map((w) => {
      const wIncome = allIncomeEvents.filter((e) => e.timestamp >= w.start_ts && e.timestamp < w.end_ts);
      const wExpenses = expenseEvents.filter((e) => e.timestamp >= w.start_ts && e.timestamp < w.end_ts);
      const wFlights = outboundFlights.filter((f) => f.timestamp >= w.start_ts && f.timestamp < w.end_ts);
      const wRollovers = verifiedRollovers.filter((r) => r.attribution_ts >= w.start_ts && r.attribution_ts < w.end_ts);

      // Aggregate outbound flights by country
      const flightCountryMap = new Map();
      for (const f of wFlights) {
        const prev = flightCountryMap.get(f.country_id) || {
          country_id: f.country_id,
          country_name: f.country_name,
          short_name: f.short_name,
          count: 0
        };
        prev.count += 1;
        flightCountryMap.set(f.country_id, prev);
      }
      const flightsByCountry = Array.from(flightCountryMap.values()).sort((a, b) => b.count - a.count);
      const targetCountryId = settings.flights_goal_country_id;
      const targetCountryMeta = targetCountryId ? TRAVEL_DEST_MAP.get(targetCountryId) : null;
      const flightsGoalTarget = settings.weekly_flights_goal;
      const flightsGoalCompleted = targetCountryId
        ? (flightCountryMap.get(targetCountryId)?.count || 0)
        : wFlights.length;
      const flightsGoalRemaining = Math.max(0, flightsGoalTarget - flightsGoalCompleted);
      const flightsGoalPassed = flightsGoalTarget > 0 ? flightsGoalCompleted >= flightsGoalTarget : true;
      const wVaultLogs = vaultLogs.filter((v) => {
        const ts = parseInt(v.timestamp, 10) || 0;
        return ts >= w.start_ts && ts < w.end_ts;
      });

      const incomeBreakdown = {
        travel_sales: 0,
        other_sales: 0,
        bank_interest: 0,
        job_crimes: 0
      };
      for (const e of wIncome) {
        if (incomeBreakdown[e.bucket] !== undefined) incomeBreakdown[e.bucket] += e.amount;
      }

      const expenseBreakdown = {
        drugs: 0,
        candies: 0,
        travel_abroad: 0,
        other_items: 0,
        operating: 0
      };
      let travelStockBuyCost = 0;
      for (const e of wExpenses) {
        if (expenseBreakdown[e.bucket] !== undefined) expenseBreakdown[e.bucket] += e.amount;
        if (e.is_travel_stock) travelStockBuyCost += e.amount;
      }

      const travelProfit = incomeBreakdown.travel_sales - travelStockBuyCost;
      const totalIncomeGross = Object.values(incomeBreakdown).reduce((s, v) => s + v, 0);
      const totalExpenseAll = Object.values(expenseBreakdown).reduce((s, v) => s + v, 0);

      // Option A ('net_profit'): net Flower/Plushie abroad buy costs against travel sales (abroad drugs remain in Expense!)
      // Option B ('gross'): keep all travel buys inside Expense
      const totalIncomeCounted = isNetTravelMode
        ? (travelProfit + incomeBreakdown.other_sales + incomeBreakdown.bank_interest + incomeBreakdown.job_crimes)
        : totalIncomeGross;
      const totalExpenseCounted = isNetTravelMode
        ? (totalExpenseAll - travelStockBuyCost)
        : totalExpenseAll;

      // Mathematically identical net_saved in both Option A and Option B!
      const netSaved = totalIncomeCounted - totalExpenseCounted;

      // Vault net cash flow during this week
      let vaultDeposited = 0;
      let vaultWithdrawn = 0;
      for (const vl of wVaultLogs) {
        const amt = parseFloat(vl.amount) || 0;
        if (vl.action_type === 'deposit') vaultDeposited += amt;
        else if (vl.action_type === 'withdrawal') vaultWithdrawn += amt;
      }
      const vaultNetFlow = round2(vaultDeposited - vaultWithdrawn);

      // Verified Bank Rollover for this week (strictly from real Torn 5450/5451 logs — never phantom!)
      const rolloverVerified = wRollovers.length > 0;
      const verifiedBankTopup = rolloverVerified
        ? round2(wRollovers.reduce((s, r) => s + r.verified_topup, 0))
        : null;
      const latestRollover = rolloverVerified ? wRollovers[wRollovers.length - 1] : null;
      const keptOutsideBank = rolloverVerified
        ? round2(Math.max(0, netSaved - Math.max(0, verifiedBankTopup)))
        : null;
      const extraFromPriorCash = rolloverVerified
        ? round2(Math.max(0, verifiedBankTopup - Math.max(0, netSaved)))
        : null;

      // 4-part auto-verification checklist
      const incomePassed = effectiveIncomeGoal > 0 ? totalIncomeCounted >= effectiveIncomeGoal : totalIncomeCounted >= 0;
      const expensePassed = effectiveExpenseBudget > 0 ? totalExpenseCounted <= effectiveExpenseBudget : true;
      const vaultPassed = vaultCurrentBalance >= vaultTarget;
      const bankPassed = rolloverVerified ? verifiedBankTopup >= plannedToBank : false;
      const bankStatus = rolloverVerified
        ? (bankPassed ? 'verified_met' : 'verified_short')
        : 'pending';

      const checksPassed =
        (incomePassed ? 1 : 0) +
        (expensePassed ? 1 : 0) +
        (vaultPassed ? 1 : 0) +
        (bankPassed ? 1 : 0);

      // Keep overall goal_achieved aligned with the 4-part plan:
      // - If rollover is verified, all 4 checks must pass (strict verified truth!)
      // - If still mid-week (no rollover yet), check income & expense & vault are on track vs legacy savings goal
      const savingsGoalCheck = plannedToBank > 0 ? netSaved >= (plannedToBank + plannedToVault) : (netSaved >= settings.weekly_savings_goal);
      const goalAchieved = rolloverVerified
        ? (incomePassed && expensePassed && bankPassed)
        : (incomePassed && expensePassed && savingsGoalCheck);
      const goalTarget = plannedRemaining > 0 ? plannedRemaining : settings.weekly_savings_goal;
      const progressPct = goalTarget > 0 ? Math.round((netSaved / goalTarget) * 1000) / 10 : 100;

      // Top expense items within this week for click-to-inspect
      const itemMap = new Map();
      for (const e of wExpenses) {
        if (isNetTravelMode && e.is_travel_stock) continue;
        const key = `${e.bucket}::${e.item_name}`;
        const prev = itemMap.get(key) || {
          item_name: e.item_name,
          category: e.category,
          bucket: e.bucket,
          qty: 0,
          spent: 0
        };
        prev.qty += e.qty;
        prev.spent += e.amount;
        itemMap.set(key, prev);
      }

      return {
        ...w,
        income: {
          travel_sales: round2(isNetTravelMode ? travelProfit : incomeBreakdown.travel_sales),
          travel_sales_gross: round2(incomeBreakdown.travel_sales),
          travel_stock_buy_cost: round2(travelStockBuyCost),
          travel_profit: round2(travelProfit),
          other_sales: round2(incomeBreakdown.other_sales),
          bank_interest: round2(incomeBreakdown.bank_interest),
          job_crimes: round2(incomeBreakdown.job_crimes),
          total_gross: round2(totalIncomeGross),
          total: round2(totalIncomeCounted)
        },
        expense: {
          drugs: round2(expenseBreakdown.drugs),
          candies: round2(expenseBreakdown.candies),
          travel_abroad: round2(expenseBreakdown.travel_abroad),
          travel_stock_buy_cost: round2(travelStockBuyCost),
          other_items: round2(expenseBreakdown.other_items),
          operating: round2(expenseBreakdown.operating),
          total_all: round2(totalExpenseAll),
          total: round2(totalExpenseCounted)
        },
        net_saved: round2(netSaved),
        vault_flow: {
          deposited: round2(vaultDeposited),
          withdrawn: round2(vaultWithdrawn),
          net: vaultNetFlow
        },
        flights: {
          total_flights: wFlights.length,
          by_country: flightsByCountry,
          goal_country_id: targetCountryId,
          goal_country_name: targetCountryMeta ? targetCountryMeta.name : 'All Countries',
          goal_country_short: targetCountryMeta ? targetCountryMeta.short_name : 'All',
          goal_target: flightsGoalTarget,
          goal_completed: flightsGoalCompleted,
          goal_remaining: flightsGoalRemaining,
          goal_passed: flightsGoalPassed,
          progress_pct: flightsGoalTarget > 0 ? round2((flightsGoalCompleted / flightsGoalTarget) * 100) : 0
        },
        bank_verification: {
          rollover_verified: rolloverVerified,
          rollover_count: wRollovers.length,
          verified_topup: verifiedBankTopup,
          planned_topup: plannedToBank,
          kept_outside_bank: keptOutsideBank,
          extra_from_prior_cash: extraFromPriorCash,
          new_principal: latestRollover ? latestRollover.new_principal : null,
          prev_matured_worth: latestRollover ? latestRollover.prev_matured_worth : null,
          invest_ts: latestRollover ? latestRollover.invest_ts : null,
          hours_after_maturity: latestRollover ? latestRollover.hours_after_maturity : null,
          is_initial_deposit: latestRollover ? latestRollover.is_initial_deposit : false,
          status: bankStatus
        },
        verification: {
          income: {
            actual: round2(totalIncomeCounted),
            target: effectiveIncomeGoal,
            passed: incomePassed,
            remaining: round2(Math.max(0, effectiveIncomeGoal - totalIncomeCounted))
          },
          expense: {
            actual: round2(totalExpenseCounted),
            budget: effectiveExpenseBudget,
            passed: expensePassed,
            remaining: round2(effectiveExpenseBudget - totalExpenseCounted)
          },
          vault: {
            current: vaultCurrentBalance,
            target: vaultTarget,
            shortfall: vaultShortfall,
            net_flow: vaultNetFlow,
            passed: vaultPassed
          },
          bank: {
            verified_topup: verifiedBankTopup,
            planned: plannedToBank,
            rollover_verified: rolloverVerified,
            passed: bankPassed,
            status: bankStatus,
            kept_outside_bank: keptOutsideBank,
            extra_from_prior_cash: extraFromPriorCash,
            hours_after_maturity: latestRollover ? latestRollover.hours_after_maturity : null
          },
          checks_passed: checksPassed,
          total_checks: 4
        },
        goal_target: round2(goalTarget),
        goal_achieved: goalAchieved,
        goal_progress_pct: progressPct,
        goal_remaining: round2(Math.max(0, effectiveIncomeGoal - totalIncomeCounted)),
        goal_surplus: round2(Math.max(0, totalIncomeCounted - effectiveIncomeGoal)),
        top_expenses: Array.from(itemMap.values())
          .sort((a, b) => b.spent - a.spent)
          .slice(0, 6)
          .map((x) => ({ ...x, spent: round2(x.spent) }))
      };
    });

    const currentWeek = weeks[weeks.length - 1];
    const completedWeeks = weeks.slice(0, -1).reverse(); // newest completed first

    // Calculate consecutive achieved goal streak (including current week if already achieved)
    let streak = currentWeek.goal_achieved ? 1 : 0;
    for (const cw of completedWeeks) {
      if (cw.goal_achieved) streak += 1;
      else break;
    }

    // 4-week rolling average net saved (completed weeks with activity, fallback to current)
    const activeRecentWeeks = completedWeeks.slice(0, 4).filter((w) => w.income.total > 0 || w.expense.total > 0);
    const avgWeeklySaved4w = activeRecentWeeks.length > 0
      ? round2(activeRecentWeeks.reduce((s, w) => s + w.net_saved, 0) / activeRecentWeeks.length)
      : round2(Math.max(0, currentWeek.net_saved));

    // Current week pace telemetry (based on Income Goal remaining!)
    const elapsedSec = Math.max(1, Math.min(WEEK_SEC, nowSec - windowInfo.current_start_ts));
    const remainingSec = Math.max(0, windowInfo.current_end_ts - nowSec);
    const daysElapsed = Math.max(1, Math.ceil(elapsedSec / DAY_SEC));
    const daysRemaining = Math.max(0, remainingSec / DAY_SEC);
    const neededPerDay = daysRemaining > 0.1
      ? round2(currentWeek.verification.income.remaining / daysRemaining)
      : round2(currentWeek.verification.income.remaining);
    const flightsNeededPerDay = daysRemaining > 0.1
      ? Math.round((currentWeek.flights.goal_remaining / daysRemaining) * 10) / 10
      : currentWeek.flights.goal_remaining;

    // Unsold Travel Stock estimate for the current week (flowers & plushies bought this week minus sold this week)
    const currentWeekStart = windowInfo.current_start_ts;
    const currentWeekEnd = windowInfo.current_end_ts;
    const travelStockMap = new Map();
    for (const e of expenseEvents) {
      if (e.timestamp >= currentWeekStart && e.timestamp < currentWeekEnd && e.is_travel_stock && e.item_id > 0) {
        const entry = travelStockMap.get(e.item_id) || {
          item_id: e.item_id,
          item_name: e.item_name,
          bought_qty: 0,
          bought_cost: 0,
          sold_qty: 0
        };
        entry.bought_qty += e.qty;
        entry.bought_cost += e.amount;
        travelStockMap.set(e.item_id, entry);
      }
    }
    for (const e of allIncomeEvents) {
      if (e.timestamp >= currentWeekStart && e.timestamp < currentWeekEnd && e.bucket === 'travel_sales' && e.item_id > 0) {
        const entry = travelStockMap.get(e.item_id);
        if (entry) entry.sold_qty += e.qty;
      }
    }

    const unsoldTravelItems = [];
    let unsoldTravelQty = 0;
    let unsoldTravelEstValue = 0;
    for (const entry of travelStockMap.values()) {
      const unsoldQty = Math.max(0, entry.bought_qty - entry.sold_qty);
      if (unsoldQty <= 0) continue;
      const info = getItemInfo(entry.item_id);
      const avgBuy = entry.bought_qty > 0 ? entry.bought_cost / entry.bought_qty : 0;
      const unitMarket = info.market_value > 0 ? info.market_value : avgBuy;
      const estValue = unsoldQty * unitMarket;
      unsoldTravelQty += unsoldQty;
      unsoldTravelEstValue += estValue;
      unsoldTravelItems.push({
        item_id: entry.item_id,
        item_name: entry.item_name,
        unsold_qty: unsoldQty,
        est_unit_value: round2(unitMarket),
        est_total_value: round2(estValue)
      });
    }
    unsoldTravelItems.sort((a, b) => b.est_total_value - a.est_total_value);

    // Match user's recurring weekly budget items against current week's counted expenses (no double counting!)
    const currentExpensesAll = expenseEvents.filter(
      (e) => e.timestamp >= currentWeekStart && e.timestamp < currentWeekEnd &&
        (!isNetTravelMode || !e.is_travel_stock)
    );
    const claimedExpenseIdx = new Set();

    const itemMatchesExpense = (bItem, exp, strictItemIdOnly) => {
      if (strictItemIdOnly) {
        return Boolean(bItem.item_id && exp.item_id === bItem.item_id);
      }
      if (bItem.item_id) return false;
      const labelLower = String(bItem.label || '').toLowerCase().trim();
      const expNameLower = String(exp.item_name || '').toLowerCase();

      // Match specific operating names if label mentions upkeep/rehab/flight/ticket
      if (bItem.category === 'operating') {
        if (labelLower.includes('upkeep') && expNameLower.includes('upkeep')) return true;
        if (labelLower.includes('rehab') && expNameLower.includes('rehab')) return true;
        if ((labelLower.includes('flight') || labelLower.includes('ticket')) && expNameLower.includes('flight')) return true;
        if (labelLower === 'operating' || labelLower === 'all operating') return exp.bucket === 'operating';
        return exp.bucket === 'operating' && expNameLower.includes(labelLower);
      }

      if (bItem.category === 'candy') return exp.category === 'candy';
      if (bItem.category === 'drug') return exp.category === 'drug';
      if (bItem.category === 'alcohol') return exp.category === 'alcohol';
      if (bItem.category === 'medical') return exp.category === 'medical';
      if (bItem.category === 'travel') return exp.bucket === 'travel_abroad';

      return Boolean(labelLower && expNameLower.includes(labelLower));
    };

    const budgetItemStates = budgetItemsRaw.map((row) => ({
      id: row.id,
      label: row.label,
      category: row.category,
      item_id: row.item_id ? parseInt(row.item_id, 10) : null,
      planned_qty: parseInt(row.planned_qty, 10) || 1,
      unit_price: parseFloat(row.unit_price) || 0,
      weekly_budget: parseFloat(row.weekly_budget) || 0,
      sort_order: row.sort_order || 0,
      actual_qty: 0,
      actual_spent: 0
    }));

    // Pass 1: exact item_id matches
    for (const bi of budgetItemStates) {
      if (!bi.item_id) continue;
      currentExpensesAll.forEach((exp, idx) => {
        if (claimedExpenseIdx.has(idx)) return;
        if (itemMatchesExpense(bi, exp, true)) {
          bi.actual_qty += exp.qty;
          bi.actual_spent += exp.amount;
          claimedExpenseIdx.add(idx);
        }
      });
    }

    // Pass 2: category / keyword matches
    for (const bi of budgetItemStates) {
      if (bi.item_id) continue;
      currentExpensesAll.forEach((exp, idx) => {
        if (claimedExpenseIdx.has(idx)) return;
        if (itemMatchesExpense(bi, exp, false)) {
          bi.actual_qty += exp.qty;
          bi.actual_spent += exp.amount;
          claimedExpenseIdx.add(idx);
        }
      });
    }

    const enrichedBudgetItems = budgetItemStates.map((bi) => {
      const actualSpent = round2(bi.actual_spent);
      const weeklyBudget = round2(bi.weekly_budget);
      const percentUsed = weeklyBudget > 0 ? Math.round((actualSpent / weeklyBudget) * 1000) / 10 : 0;
      let status = 'on_track';
      if (weeklyBudget > 0 && actualSpent > weeklyBudget) status = 'over_budget';
      else if (weeklyBudget > 0 && percentUsed >= 80) status = 'near_limit';

      return {
        ...bi,
        unit_price: round2(bi.unit_price),
        weekly_budget: weeklyBudget,
        actual_spent: actualSpent,
        remaining_budget: round2(weeklyBudget - actualSpent),
        percent_used: percentUsed,
        status
      };
    });

    const totalPlannedBudget = round2(enrichedBudgetItems.reduce((s, bi) => s + bi.weekly_budget, 0));
    const totalMatchedSpent = round2(enrichedBudgetItems.reduce((s, bi) => s + bi.actual_spent, 0));
    const unbudgetedSpent = round2(
      currentExpensesAll.reduce((s, exp, idx) => claimedExpenseIdx.has(idx) ? s : s + exp.amount, 0)
    );
    const effectiveExpenseCap = settings.weekly_expense_budget > 0
      ? settings.weekly_expense_budget
      : totalPlannedBudget;

    // ---- BANK COMPOUNDING TELEMETRY ----
    const rateInfo = resolveBankRateTable({ settings: settingsRow, activeBank, bankHistory });
    const preferredTermKey = settings.bank_term_preference !== 'auto' && rateInfo.terms[settings.bank_term_preference]
      ? settings.bank_term_preference
      : rateInfo.active_term_key;
    const activeTermObj = rateInfo.terms[preferredTermKey] || rateInfo.terms['1w'];

    const latestCityBankBalance = parseFloat(latestWealth?.city_bank || 0) || 0;
    const defaultWeeklyReinvest = settings.weekly_reinvest_override !== null
      ? settings.weekly_reinvest_override
      : plannedToBank;

    const interestOnlySim = simulateBankCompounding({
      nowSec,
      activeBank,
      latestCityBankBalance,
      termDays: activeTermObj.days,
      rolloverTermRatePct: activeTermObj.term_rate_pct,
      weeklyContribution: 0,
      bankCap: rateInfo.bank_cap,
      horizonDays: 90
    });

    const withReinvestSim = simulateBankCompounding({
      nowSec,
      activeBank,
      latestCityBankBalance,
      termDays: activeTermObj.days,
      rolloverTermRatePct: activeTermObj.term_rate_pct,
      weeklyContribution: defaultWeeklyReinvest,
      bankCap: rateInfo.bank_cap,
      horizonDays: 90
    });

    const historySeries = buildBankHistorySeries(bankSnapshots, nowSec);
    // Ensure today's exact live point is anchored cleanly if snapshots exist
    const currentDisplayBank = activeBank
      ? round2(activeBank.current_estimated_total)
      : round2(latestCityBankBalance);

    const presets = buildItemPresets(expenseEvents);

    return {
      generated_at: nowSec,
      settings,
      waterfall: waterfallPlan,
      cycle: {
        requested_mode: settings.cycle_mode,
        effective_mode: windowInfo.effective_cycle_mode,
        effective_week_end_day: windowInfo.effective_week_end_day,
        effective_week_end_label: windowInfo.effective_week_end_label,
        effective_week_start_label: windowInfo.effective_week_start_label,
        detected_bank_end_day: windowInfo.detected_bank_end_day,
        detected_bank_end_label: windowInfo.detected_bank_end_label,
        week_end_day_source: windowInfo.week_end_day_source,
        week_end_drift: windowInfo.week_end_drift,
        auto_renew: settings.auto_renew,
        start_ts: windowInfo.current_start_ts,
        end_ts: windowInfo.current_end_ts,
        label: currentWeek.label,
        elapsed_seconds: elapsedSec,
        remaining_seconds: remainingSec,
        progress_pct: round2((elapsedSec / WEEK_SEC) * 100),
        days_elapsed: daysElapsed,
        days_remaining: round2(daysRemaining),
        needed_per_day: neededPerDay,
        streak_weeks: streak,
        avg_weekly_saved_4w: avgWeeklySaved4w
      },
      current_week: {
        ...currentWeek,
        flights: {
          ...currentWeek.flights,
          needed_per_day: flightsNeededPerDay
        },
        planned_items_total: totalPlannedBudget,
        matched_spent: totalMatchedSpent,
        unbudgeted_spent: unbudgetedSpent,
        effective_expense_cap: round2(effectiveExpenseCap),
        expense_cap_remaining: round2(effectiveExpenseCap - currentWeek.expense.total),
        unsold_travel_stock: {
          total_qty: unsoldTravelQty,
          estimated_value: round2(unsoldTravelEstValue),
          items: unsoldTravelItems.slice(0, 8)
        }
      },
      flights_destinations: TRAVEL_DESTINATIONS,
      weeks,
      budget_items: enrichedBudgetItems,
      presets,
      compounding: {
        current_bank_balance: currentDisplayBank,
        active_investment: activeBank
          ? {
              principal: activeBank.principal,
              expected_profit: activeBank.expected_profit,
              accrued_profit: activeBank.accrued_profit,
              interest_rate: activeBank.interest_rate,
              duration_days: activeBank.duration_days,
              started_timestamp: parseInt(activeBank.started_timestamp, 10),
              maturity_timestamp: parseInt(activeBank.maturity_timestamp, 10),
              total_at_maturity: activeBank.total_at_maturity,
              current_estimated_total: activeBank.current_estimated_total,
              remaining_seconds: activeBank.remaining_seconds,
              is_matured: activeBank.is_matured
            }
          : null,
        selected_term_key: preferredTermKey,
        rate_info: rateInfo,
        default_weekly_reinvest: round2(defaultWeeklyReinvest),
        history_series: historySeries,
        interest_only: interestOnlySim,
        with_reinvestment: withReinvestSim
      }
    };
  }

  static async updateSettings(userId, patch) {
    await budgetRepo.upsertSettings(userId, patch);
    return await this.getOverview(userId);
  }

  static async addItem(userId, item) {
    await budgetRepo.createBudgetItem(userId, item);
    return await this.getOverview(userId);
  }

  static async updateItem(userId, id, patch) {
    const updated = await budgetRepo.updateBudgetItem(userId, id, patch);
    if (!updated) {
      const err = new Error('Budget item not found');
      err.status = 404;
      throw err;
    }
    return await this.getOverview(userId);
  }

  static async deleteItem(userId, id) {
    const deleted = await budgetRepo.deleteBudgetItem(userId, id);
    if (!deleted) {
      const err = new Error('Budget item not found');
      err.status = 404;
      throw err;
    }
    return await this.getOverview(userId);
  }

  static async refreshBankRates(userId) {
    const apiKey = await usersRepo.getDecryptedTornApiKey(userId);
    if (!apiKey || apiKey === 'DEMO_KEY_REPLACE_WITH_YOUR_KEY' || apiKey === 'YOUR_TORN_FULL_ACCESS_KEY') {
      return {
        refreshed: false,
        message: 'No Torn API key configured — using active Bank & Vault investment rates.',
        overview: await this.getOverview(userId)
      };
    }

    const rl = tornApiService.getRateLimitStatus(userId);
    if (rl.remaining <= 10) {
      return {
        refreshed: false,
        message: 'API rate limit is low — try again in a few seconds.',
        overview: await this.getOverview(userId)
      };
    }

    const [bankBaseRates, hasTciStock, bankMerits] = await Promise.all([
      tornApiService.fetchBankRates(apiKey, userId).catch(() => null),
      tornApiService.fetchUserTciStatus(apiKey, userId).catch(() => null),
      tornApiService.fetchUserBankMerits(apiKey, userId).catch(() => null)
    ]);

    if (bankBaseRates || bankMerits !== null || hasTciStock !== null) {
      await budgetRepo.upsertBankRateMeta(userId, {
        bank_base_rates: bankBaseRates,
        bank_merits: bankMerits !== null ? bankMerits : undefined,
        has_tci_stock: hasTciStock,
        rates_refreshed: Boolean(bankBaseRates)
      });
    }

    return {
      refreshed: Boolean(bankBaseRates),
      message: bankBaseRates
        ? 'Live Torn City bank interest rates updated!'
        : 'Could not reach Torn bank rates endpoint — keeping Bank & Vault synced rates.',
      overview: await this.getOverview(userId)
    };
  }
}

BudgetService.resolveBankRateTable = resolveBankRateTable;

module.exports = BudgetService;
