const db = require('../config/db');
const { getItemInfo } = require('../config/tornItemsCatalog');
const { extractTradeEvents } = require('../utils/tradeParser');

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

    // Build chronological 7-day UTC window ending today
    const nowDate = new Date(nowSec * 1000);
    const todayUtcMidnightMs = Date.UTC(
      nowDate.getUTCFullYear(),
      nowDate.getUTCMonth(),
      nowDate.getUTCDate()
    );
    const sevenDaysStartSec = Math.floor((todayUtcMidnightMs - 6 * 86400 * 1000) / 1000);

    const dailyMap = new Map();
    for (let i = 6; i >= 0; i--) {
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

    // Fetch all market/bazaar sell logs and completed trade logs in the 7-day UTC window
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
      [userId, sevenDaysStartSec - 60]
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
      if (!ts || isNaN(ts) || ts < sevenDaysStartSec) continue;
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
      if (tradeEvent.type !== 'sale' || tradeEvent.timestamp < sevenDaysStartSec) continue;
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

    const last7Days = Array.from(dailyMap.values()).map((d) => ({
      ...d,
      revenue: round2(d.revenue),
      cogs: round2(d.cogs),
      fees: round2(d.fees),
      earnings: round2(d.earnings)
    }));

    const last7Summary = last7Days.reduce(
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
        best_day: null
      }
    );
    last7Summary.total_earnings = round2(last7Summary.total_earnings);
    last7Summary.total_revenue = round2(last7Summary.total_revenue);

    return {
      today_sales: {
        date_tct: todayStr,
        summary: todaySummary,
        items: todayItems
      },
      last_7_days: {
        summary: last7Summary,
        days: last7Days
      }
    };
  }
}

module.exports = AnalyticsService;
