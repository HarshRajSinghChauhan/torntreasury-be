const db = require('../config/db');
const { getItemInfo } = require('../config/tornItemsCatalog');
const { extractTradeEvents } = require('../utils/tradeParser');
const transfersRepo = require('../repositories/transfers.repository');
const { paginateArray, DEFAULT_LIMIT } = require('../utils/pagination');

function toUtcDateStr(unixSec) {
  return new Date(unixSec * 1000).toISOString().slice(0, 10);
}

function formatDayLabel(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return {
    label: `${months[dt.getUTCMonth()]} ${dt.getUTCDate()}`,
    weekday: weekdays[dt.getUTCDay()]
  };
}

class AnalyticsService {
  static async getDashboardAnalytics(userId) {
    const nowSec = Math.floor(Date.now() / 1000);
    const todayStr = toUtcDateStr(nowSec);

    // Build chronological 30-day UTC window ending today (last_7_days is sliced from the tail)
    const nowDate = new Date(nowSec * 1000);
    const todayUtcMidnightMs = Date.UTC(
      nowDate.getUTCFullYear(),
      nowDate.getUTCMonth(),
      nowDate.getUTCDate()
    );
    const thirtyDaysStartSec = Math.floor((todayUtcMidnightMs - 29 * 86400 * 1000) / 1000);

    const dailyMap = new Map();
    for (let i = 29; i >= 0; i--) {
      const dayMs = todayUtcMidnightMs - i * 86400 * 1000;
      const dateStr = new Date(dayMs).toISOString().slice(0, 10);
      const { label, weekday } = formatDayLabel(dateStr);
      dailyMap.set(dateStr, {
        date: dateStr,
        label,
        weekday,
        qty_sold: 0,
        transactions: 0,
        revenue: 0,
        cogs: 0,
        fees: 0,
        earnings: 0
      });
    }

    // Load average buy cost per item from inventory_items for COGS calculation
    const invRes = await db.query(
      `SELECT item_id, item_name, qty_bought, total_buy_cost FROM inventory_items WHERE user_id = $1`,
      [userId]
    );
    const avgCostById = new Map();
    const avgCostByName = new Map();
    for (const row of invRes.rows) {
      const qb = parseInt(row.qty_bought, 10) || 0;
      const tbc = parseFloat(row.total_buy_cost) || 0;
      const avg = qb > 0 ? tbc / qb : 0;
      if (row.item_id) avgCostById.set(parseInt(row.item_id, 10), avg);
      if (row.item_name) avgCostByName.set(row.item_name, avg);
    }

    // Fetch all market/bazaar sell logs and completed trade logs in the 30-day UTC window
    const logsRes = await db.query(
      `SELECT log_id, timestamp, log_code, category, title, data_payload
       FROM archived_logs
       WHERE user_id = $1
         AND timestamp >= $2
         AND (
           LOWER(title) LIKE '%market sell%'
           OR LOWER(title) LIKE '%bazaar sell%'
           OR log_code IN (4440, 4441, 4444, 4445)
           OR LOWER(category) = 'trades'
         )
       ORDER BY timestamp ASC`,
      [userId, thirtyDaysStartSec - 60]
    );

    const todayItemsMap = new Map();

    const recordSaleLine = (dayStr, dayBucket, { itemId, qty, rev, fee }) => {
      const info = getItemInfo(itemId);
      const avgBuyCost = avgCostById.get(itemId) ?? avgCostByName.get(info.name) ?? 0;
      const cogs = qty * avgBuyCost;
      const profit = rev - cogs - fee;

      dayBucket.qty_sold += qty;
      dayBucket.revenue += rev;
      dayBucket.cogs += cogs;
      dayBucket.fees += fee;
      dayBucket.earnings += profit;

      if (dayStr === todayStr) {
        if (!todayItemsMap.has(info.name)) {
          todayItemsMap.set(info.name, {
            item_id: itemId,
            item_name: info.name,
            qty_sold: 0,
            revenue: 0,
            cogs: 0,
            fees: 0,
            profit: 0
          });
        }
        const todayItem = todayItemsMap.get(info.name);
        todayItem.qty_sold += qty;
        todayItem.revenue += rev;
        todayItem.cogs += cogs;
        todayItem.fees += fee;
        todayItem.profit += profit;
      }
    };

    for (const row of logsRes.rows) {
      const titleLower = (row.title || '').toLowerCase();
      if (!titleLower.includes('market sell') && !titleLower.includes('bazaar sell')) continue;

      const ts = parseInt(row.timestamp, 10);
      if (!ts || isNaN(ts) || ts < thirtyDaysStartSec) continue;
      const dayStr = toUtcDateStr(ts);
      const dayBucket = dailyMap.get(dayStr);
      if (!dayBucket) continue;

      const payload = typeof row.data_payload === 'string'
        ? JSON.parse(row.data_payload)
        : (row.data_payload || {});
      const items = Array.isArray(payload.items) ? payload.items : [];
      const totalCost = parseFloat(payload.cost_total) || 0;
      const totalFee = parseFloat(payload.fee) || 0;

      if (items.length === 0 || totalCost <= 0) continue;

      const totalQtyInLog = items.reduce((sum, it) => sum + (parseInt(it.qty, 10) || 0), 0);
      if (totalQtyInLog <= 0) continue;

      dayBucket.transactions += 1;

      for (const it of items) {
        const itemId = parseInt(it.id, 10) || 0;
        const qty = parseInt(it.qty, 10) || 0;
        if (itemId <= 0 || qty <= 0) continue;

        const share = qty / totalQtyInLog;
        recordSaleLine(dayStr, dayBucket, {
          itemId,
          qty,
          rev: totalCost * share,
          fee: totalFee * share
        });
      }
    }

    for (const tradeEvent of extractTradeEvents(logsRes.rows, avgCostById)) {
      if (tradeEvent.type !== 'sale' || tradeEvent.timestamp < thirtyDaysStartSec) continue;
      const dayStr = toUtcDateStr(tradeEvent.timestamp);
      const dayBucket = dailyMap.get(dayStr);
      if (!dayBucket) continue;

      dayBucket.transactions += 1;
      for (const it of tradeEvent.items) {
        recordSaleLine(dayStr, dayBucket, {
          itemId: it.itemId,
          qty: it.qty,
          rev: it.amount,
          fee: 0
        });
      }
    }

    const round2 = (v) => Math.round(v * 100) / 100;

    const todayItems = Array.from(todayItemsMap.values())
      .map((item) => ({
        ...item,
        revenue: round2(item.revenue),
        cogs: round2(item.cogs),
        fees: round2(item.fees),
        profit: round2(item.profit)
      }))
      .sort((a, b) => b.profit - a.profit || b.revenue - a.revenue);

    const todaySummary = todayItems.reduce(
      (acc, item) => {
        acc.total_qty_sold += item.qty_sold;
        acc.total_revenue += item.revenue;
        acc.total_cogs += item.cogs;
        acc.total_fees += item.fees;
        acc.total_profit += item.profit;
        return acc;
      },
      {
        total_qty_sold: 0,
        total_revenue: 0,
        total_cogs: 0,
        total_fees: 0,
        total_profit: 0,
        unique_items: todayItems.length
      }
    );
    todaySummary.total_revenue = round2(todaySummary.total_revenue);
    todaySummary.total_cogs = round2(todaySummary.total_cogs);
    todaySummary.total_fees = round2(todaySummary.total_fees);
    todaySummary.total_profit = round2(todaySummary.total_profit);

    const last30Days = Array.from(dailyMap.values()).map((d) => ({
      ...d,
      revenue: round2(d.revenue),
      cogs: round2(d.cogs),
      fees: round2(d.fees),
      earnings: round2(d.earnings)
    }));
    const last7Days = last30Days.slice(-7);

    const summarizeSeries = (series) => {
      const summary = series.reduce(
        (acc, d) => {
          acc.total_earnings += d.earnings;
          acc.total_revenue += d.revenue;
          acc.total_qty_sold += d.qty_sold;
          acc.total_transactions += d.transactions;
          if (!acc.best_day || d.earnings > acc.best_day.earnings) {
            acc.best_day = { date: d.date, label: d.label, earnings: d.earnings };
          }
          return acc;
        },
        {
          total_earnings: 0,
          total_revenue: 0,
          total_qty_sold: 0,
          total_transactions: 0,
          avg_daily_earnings: 0,
          avg_daily_revenue: 0,
          best_day: null
        }
      );
      summary.total_earnings = round2(summary.total_earnings);
      summary.total_revenue = round2(summary.total_revenue);
      const divisor = Math.max(1, series.length);
      summary.avg_daily_earnings = round2(summary.total_earnings / divisor);
      summary.avg_daily_revenue = round2(summary.total_revenue / divisor);
      return summary;
    };

    const last7Summary = summarizeSeries(last7Days);
    const last30Summary = summarizeSeries(last30Days);

    return {
      today_sales: {
        date_tct: todayStr,
        summary: todaySummary,
        items: todayItems
      },
      last_7_days: {
        summary: last7Summary,
        days: last7Days
      },
      last_30_days: {
        summary: last30Summary,
        days: last30Days
      }
    };
  }

  /**
   * Builds raw Trade & Item Market sales datasets for a user.
   */
  static async _computeSalesLedgerData(userId) {
    const nowSec = Math.floor(Date.now() / 1000);
    const nowDate = new Date(nowSec * 1000);
    const todayUtcMidnightMs = Date.UTC(
      nowDate.getUTCFullYear(),
      nowDate.getUTCMonth(),
      nowDate.getUTCDate()
    );
    const thirtyDaysStartSec = Math.floor((todayUtcMidnightMs - 29 * 86400 * 1000) / 1000);
    const sevenDaysStartSec = Math.floor((todayUtcMidnightMs - 6 * 86400 * 1000) / 1000);

    const buildDailyBuckets = (daysCount) => {
      const map = new Map();
      for (let i = daysCount - 1; i >= 0; i--) {
        const dayMs = todayUtcMidnightMs - i * 86400 * 1000;
        const dateStr = new Date(dayMs).toISOString().slice(0, 10);
        const { label, weekday } = formatDayLabel(dateStr);
        map.set(dateStr, {
          date: dateStr,
          label,
          weekday,
          transactions: 0,
          qty_sold: 0,
          revenue: 0,
          cogs: 0,
          fees: 0,
          profit: 0
        });
      }
      return map;
    };

    const round2 = (v) => Math.round(v * 100) / 100;

    // Load average buy cost per item from inventory_items for COGS calculation
    const invRes = await db.query(
      `SELECT item_id, item_name, qty_bought, total_buy_cost FROM inventory_items WHERE user_id = $1`,
      [userId]
    );
    const avgCostById = new Map();
    const avgCostByName = new Map();
    for (const row of invRes.rows) {
      const qb = parseInt(row.qty_bought, 10) || 0;
      const tbc = parseFloat(row.total_buy_cost) || 0;
      const avg = qb > 0 ? tbc / qb : 0;
      if (row.item_id) avgCostById.set(parseInt(row.item_id, 10), avg);
      if (row.item_name) avgCostByName.set(row.item_name, avg);
    }

    // Fetch all historical market sell & trade logs for this user
    const logsRes = await db.query(
      `SELECT log_id, timestamp, log_code, category, title, data_payload
       FROM archived_logs
       WHERE user_id = $1
         AND (
           LOWER(title) LIKE '%market sell%'
           OR log_code IN (4440, 4441, 4444, 4445)
           OR LOWER(category) = 'trades'
         )
       ORDER BY timestamp ASC`,
      [userId]
    );

    // ---- 1. TRADE SALES ----
    const tradeDaily30 = buildDailyBuckets(30);
    const tradeDaily7 = buildDailyBuckets(7);
    const tradeEvents = extractTradeEvents(logsRes.rows, avgCostById).filter(
      (ev) => ev.type === 'sale'
    );

    const counterpartyIds = Array.from(
      new Set(tradeEvents.map((ev) => ev.counterpartyId).filter((id) => Number.isInteger(id) && id > 0))
    );
    const playerNameMap = await transfersRepo.getKnownPlayerNames(userId, counterpartyIds);

    const playersMap = new Map();
    const tradeSummary = {
      total_revenue: 0,
      total_cogs: 0,
      total_profit: 0,
      total_trades: 0,
      total_qty_sold: 0,
      unique_players: 0
    };

    for (const ev of tradeEvents) {
      let tradeRev = 0;
      let tradeCogs = 0;
      let tradeQty = 0;
      const itemLines = [];

      for (const it of ev.items) {
        const info = getItemInfo(it.itemId);
        const avgBuyCost = avgCostById.get(it.itemId) ?? avgCostByName.get(info.name) ?? 0;
        const cogs = it.qty * avgBuyCost;
        const rev = it.amount;
        const profit = rev - cogs;

        tradeRev += rev;
        tradeCogs += cogs;
        tradeQty += it.qty;
        itemLines.push({
          item_id: it.itemId,
          item_name: info.name,
          qty: it.qty,
          revenue: round2(rev),
          cogs: round2(cogs),
          profit: round2(profit)
        });
      }

      const tradeProfit = tradeRev - tradeCogs;
      tradeSummary.total_revenue += tradeRev;
      tradeSummary.total_cogs += tradeCogs;
      tradeSummary.total_profit += tradeProfit;
      tradeSummary.total_trades += 1;
      tradeSummary.total_qty_sold += tradeQty;

      const ts = parseInt(ev.timestamp, 10) || 0;
      const dayStr = ts > 0 ? toUtcDateStr(ts) : null;
      if (dayStr) {
        if (ts >= thirtyDaysStartSec && tradeDaily30.has(dayStr)) {
          const b = tradeDaily30.get(dayStr);
          b.transactions += 1;
          b.qty_sold += tradeQty;
          b.revenue += tradeRev;
          b.cogs += tradeCogs;
          b.profit += tradeProfit;
        }
        if (ts >= sevenDaysStartSec && tradeDaily7.has(dayStr)) {
          const b = tradeDaily7.get(dayStr);
          b.transactions += 1;
          b.qty_sold += tradeQty;
          b.revenue += tradeRev;
          b.cogs += tradeCogs;
          b.profit += tradeProfit;
        }
      }

      const pid = ev.counterpartyId && ev.counterpartyId > 0 ? ev.counterpartyId : null;
      const pKey = pid ? String(pid) : 'unknown';
      const pName = pid ? (playerNameMap.get(pid) || `Player [${pid}]`) : 'Unknown Player';

      if (!playersMap.has(pKey)) {
        playersMap.set(pKey, {
          player_key: pKey,
          player_id: pid,
          player_name: pName,
          trade_count: 0,
          qty_sold: 0,
          total_revenue: 0,
          total_cogs: 0,
          total_profit: 0,
          last_timestamp: 0,
          trades: []
        });
      }

      const playerAgg = playersMap.get(pKey);
      playerAgg.trade_count += 1;
      playerAgg.qty_sold += tradeQty;
      playerAgg.total_revenue += tradeRev;
      playerAgg.total_cogs += tradeCogs;
      playerAgg.total_profit += tradeProfit;
      if (ts > playerAgg.last_timestamp) playerAgg.last_timestamp = ts;

      playerAgg.trades.push({
        trade_id: ev.tradeId,
        log_id: ev.logId,
        timestamp: ts,
        qty_sold: tradeQty,
        revenue: round2(tradeRev),
        cogs: round2(tradeCogs),
        profit: round2(tradeProfit),
        items: itemLines
      });
    }

    const players = Array.from(playersMap.values())
      .map((p) => ({
        ...p,
        total_revenue: round2(p.total_revenue),
        total_cogs: round2(p.total_cogs),
        total_profit: round2(p.total_profit),
        trades: p.trades.sort((a, b) => b.timestamp - a.timestamp)
      }))
      .sort((a, b) => b.total_profit - a.total_profit || b.total_revenue - a.total_revenue);

    tradeSummary.total_revenue = round2(tradeSummary.total_revenue);
    tradeSummary.total_cogs = round2(tradeSummary.total_cogs);
    tradeSummary.total_profit = round2(tradeSummary.total_profit);
    tradeSummary.unique_players = players.length;

    // ---- 2. ITEM MARKET SALES ----
    const marketDaily30 = buildDailyBuckets(30);
    const marketDaily7 = buildDailyBuckets(7);
    const marketItemsMap = new Map();
    const marketSummary = {
      total_revenue: 0,
      total_cogs: 0,
      total_fees: 0,
      total_profit: 0,
      total_orders: 0,
      total_qty_sold: 0
    };

    for (const row of logsRes.rows) {
      const titleLower = (row.title || '').toLowerCase();
      if (!titleLower.includes('market sell')) continue;

      const ts = parseInt(row.timestamp, 10) || 0;
      const payload = typeof row.data_payload === 'string'
        ? JSON.parse(row.data_payload)
        : (row.data_payload || {});
      const items = Array.isArray(payload.items) ? payload.items : [];
      const totalCost = parseFloat(payload.cost_total) || 0;
      const totalFee = parseFloat(payload.fee) || 0;
      if (items.length === 0 || totalCost <= 0) continue;

      const totalQtyInLog = items.reduce((sum, it) => sum + (parseInt(it.qty, 10) || 0), 0);
      if (totalQtyInLog <= 0) continue;

      let orderRev = 0;
      let orderCogs = 0;
      let orderFees = 0;
      let orderQty = 0;

      for (const it of items) {
        const itemId = parseInt(it.id, 10) || 0;
        const qty = parseInt(it.qty, 10) || 0;
        if (itemId <= 0 || qty <= 0) continue;

        const share = qty / totalQtyInLog;
        const rev = totalCost * share;
        const fee = totalFee * share;
        const info = getItemInfo(itemId);
        const avgBuyCost = avgCostById.get(itemId) ?? avgCostByName.get(info.name) ?? 0;
        const cogs = qty * avgBuyCost;
        const profit = rev - cogs - fee;

        orderRev += rev;
        orderCogs += cogs;
        orderFees += fee;
        orderQty += qty;

        if (!marketItemsMap.has(info.name)) {
          marketItemsMap.set(info.name, {
            item_id: itemId,
            item_name: info.name,
            qty_sold: 0,
            orders: 0,
            revenue: 0,
            cogs: 0,
            fees: 0,
            profit: 0
          });
        }
        const mItem = marketItemsMap.get(info.name);
        mItem.qty_sold += qty;
        mItem.orders += 1;
        mItem.revenue += rev;
        mItem.cogs += cogs;
        mItem.fees += fee;
        mItem.profit += profit;
      }

      const orderProfit = orderRev - orderCogs - orderFees;
      marketSummary.total_revenue += orderRev;
      marketSummary.total_cogs += orderCogs;
      marketSummary.total_fees += orderFees;
      marketSummary.total_profit += orderProfit;
      marketSummary.total_orders += 1;
      marketSummary.total_qty_sold += orderQty;

      const dayStr = ts > 0 ? toUtcDateStr(ts) : null;
      if (dayStr) {
        if (ts >= thirtyDaysStartSec && marketDaily30.has(dayStr)) {
          const b = marketDaily30.get(dayStr);
          b.transactions += 1;
          b.qty_sold += orderQty;
          b.revenue += orderRev;
          b.cogs += orderCogs;
          b.fees += orderFees;
          b.profit += orderProfit;
        }
        if (ts >= sevenDaysStartSec && marketDaily7.has(dayStr)) {
          const b = marketDaily7.get(dayStr);
          b.transactions += 1;
          b.qty_sold += orderQty;
          b.revenue += orderRev;
          b.cogs += orderCogs;
          b.fees += orderFees;
          b.profit += orderProfit;
        }
      }
    }

    marketSummary.total_revenue = round2(marketSummary.total_revenue);
    marketSummary.total_cogs = round2(marketSummary.total_cogs);
    marketSummary.total_fees = round2(marketSummary.total_fees);
    marketSummary.total_profit = round2(marketSummary.total_profit);

    const marketItems = Array.from(marketItemsMap.values())
      .map((it) => ({
        ...it,
        revenue: round2(it.revenue),
        cogs: round2(it.cogs),
        fees: round2(it.fees),
        profit: round2(it.profit)
      }))
      .sort((a, b) => b.profit - a.profit || b.revenue - a.revenue);

    const formatSeries = (map) =>
      Array.from(map.values()).map((d) => ({
        ...d,
        revenue: round2(d.revenue),
        cogs: round2(d.cogs),
        fees: round2(d.fees),
        profit: round2(d.profit)
      }));

    return {
      trade: {
        summary: tradeSummary,
        series_30d: formatSeries(tradeDaily30),
        series_7d: formatSeries(tradeDaily7),
        players
      },
      item_market: {
        summary: marketSummary,
        series_30d: formatSeries(marketDaily30),
        series_7d: formatSeries(marketDaily7),
        items: marketItems
      }
    };
  }

  static async getSalesLedger(
    userId,
    {
      playersPage = 1,
      playersLimit = DEFAULT_LIMIT,
      playerSearch = '',
      itemsPage = 1,
      itemsLimit = DEFAULT_LIMIT,
      itemSearch = ''
    } = {}
  ) {
    const raw = await this._computeSalesLedgerData(userId);
    const pQuery = String(playerSearch || '').trim().toLowerCase();
    const iQuery = String(itemSearch || '').trim().toLowerCase();

    const filteredPlayers = raw.trade.players
      .filter((p) => {
        if (!pQuery) return true;
        return (
          (p.player_name || '').toLowerCase().includes(pQuery) ||
          String(p.player_id || '').includes(pQuery)
        );
      })
      .map(({ trades: _omitTrades, ...summaryRow }) => summaryRow);

    const filteredItems = raw.item_market.items.filter((it) => {
      if (!iQuery) return true;
      return (it.item_name || '').toLowerCase().includes(iQuery);
    });

    const pagedPlayers = paginateArray(filteredPlayers, playersPage, playersLimit);
    const pagedItems = paginateArray(filteredItems, itemsPage, itemsLimit);

    return {
      trade: {
        summary: raw.trade.summary,
        series_30d: raw.trade.series_30d,
        series_7d: raw.trade.series_7d,
        players: pagedPlayers.items,
        players_pagination: pagedPlayers.pagination
      },
      item_market: {
        summary: raw.item_market.summary,
        series_30d: raw.item_market.series_30d,
        series_7d: raw.item_market.series_7d,
        items: pagedItems.items,
        items_pagination: pagedItems.pagination
      }
    };
  }

  static async getPlayerTrades(userId, playerKey, { page = 1, limit = DEFAULT_LIMIT } = {}) {
    const raw = await this._computeSalesLedgerData(userId);
    const targetKey = String(playerKey || '').trim();
    const found = raw.trade.players.find((p) => p.player_key === targetKey);

    if (!found) {
      return {
        player: null,
        trades: [],
        pagination: paginateArray([], page, limit).pagination
      };
    }

    const { trades, ...playerSummary } = found;
    const paged = paginateArray(trades, page, limit);

    return {
      player: playerSummary,
      trades: paged.items,
      pagination: paged.pagination
    };
  }
}

module.exports = AnalyticsService;
