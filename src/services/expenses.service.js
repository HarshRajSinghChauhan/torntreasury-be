const db = require('../config/db');
const { getItemInfo } = require('../config/tornItemsCatalog');
const { resolvePropertyName } = require('../config/tornPropertiesCatalog');
const propertiesRepo = require('../repositories/properties.repository');
const { extractTradeEvents } = require('../utils/tradeParser');
const { paginateArray, DEFAULT_LIMIT } = require('../utils/pagination');

const SHOP_NAMES = {
  101: 'Super Store',
  102: 'Cyber Force',
  103: "Bits 'n' Bobs",
  104: "Big Al's Gun Shop",
  105: 'Jewelry Store',
  106: 'Pharmacy',
  107: 'Sweet Shop',
  108: 'Docks',
  109: 'Post Office',
  110: 'Print Store'
};

function toUtcDateStr(unixSec) {
  return new Date(unixSec * 1000).toISOString().slice(0, 10);
}

class ExpensesService {
  /**
   * Parses all purchase & spending logs from archived_logs into structured expense records.
   */
  static async getExpensesOverview(userId, { page = 1, limit = DEFAULT_LIMIT, view = 'grouped', channel = 'all', search = '' } = {}) {
    const [res, propertyCatalog] = await Promise.all([
      db.query(`
        SELECT log_id, timestamp, log_code, category, title, data_payload
        FROM archived_logs
        WHERE user_id = $1
          AND (
            log_code IN (4201, 1112, 1225, 4200, 4500, 5010, 5920, 6001, 5320, 5970, 4440, 4441, 4444, 4445)
            OR LOWER(category) = 'trades'
            OR LOWER(title) LIKE '%abroad buy%'
            OR LOWER(title) LIKE '%market buy%'
            OR LOWER(title) LIKE '%bazaar buy%'
            OR LOWER(title) LIKE '%shop buy%'
            OR LOWER(title) LIKE '%ammo buy%'
            OR LOWER(title) LIKE '%points market buy%'
            OR LOWER(title) LIKE '%property upkeep%'
            OR LOWER(title) LIKE '%travel fee%'
            OR LOWER(title) LIKE '%gym purchase%'
            OR LOWER(title) LIKE '%church donate%'
          )
        ORDER BY timestamp DESC
      `, [userId]),
      propertiesRepo.getPropertyCatalogMap().catch(() => ({}))
    ]);

    const transactions = [];
    const itemMap = new Map();
    const dailyMap = new Map();

    const channelTotals = {
      travel: { key: 'travel', label: 'Travel Abroad', spent: 0, count: 0, qty: 0 },
      market: { key: 'market', label: 'Item Market', spent: 0, count: 0, qty: 0 },
      npc: { key: 'npc', label: 'NPC Shops', spent: 0, count: 0, qty: 0 },
      points: { key: 'points', label: 'Points Market', spent: 0, count: 0, qty: 0 },
      trade: { key: 'trade', label: 'Trades', spent: 0, count: 0, qty: 0 },
      operating: { key: 'operating', label: 'Upkeep & Tickets', spent: 0, count: 0, qty: 0 }
    };

    const recordExpense = ({
      log_id,
      timestamp,
      channel,
      item_id,
      item_name,
      item_type,
      source,
      country,
      quantity,
      cost_each,
      cost_total,
      is_item_purchase
    }) => {
      if (!cost_total || cost_total <= 0) return;

      const ch = channelTotals[channel];
      const channelLabel = ch ? ch.label : 'Other';

      transactions.push({
        id: `${log_id}_${item_id || item_name}`,
        log_id,
        timestamp: parseInt(timestamp, 10),
        channel,
        channel_label: channelLabel,
        item_id: item_id || 0,
        item_name,
        item_type: item_type || 'Other',
        source,
        country: country || 'Torn City',
        quantity: quantity || 1,
        cost_each: Math.round((cost_each || cost_total) * 100) / 100,
        cost_total: Math.round(cost_total * 100) / 100,
        is_item_purchase
      });

      if (ch) {
        ch.spent += cost_total;
        ch.count += 1;
        ch.qty += is_item_purchase ? (quantity || 0) : 0;
      }

      // Daily aggregation
      const dateStr = toUtcDateStr(parseInt(timestamp, 10));
      if (!dailyMap.has(dateStr)) {
        dailyMap.set(dateStr, {
          date: dateStr,
          travel: 0,
          market: 0,
          npc: 0,
          points: 0,
          trade: 0,
          operating: 0,
          total: 0,
          count: 0
        });
      }
      const dayBucket = dailyMap.get(dateStr);
      if (dayBucket[channel] !== undefined) {
        dayBucket[channel] += cost_total;
      }
      dayBucket.total += cost_total;
      dayBucket.count += 1;

      // Per-item purchase breakdown (all item/points/operating entries grouped cleanly)
      const aggKey = `${channel}::${item_name}`;
      if (!itemMap.has(aggKey)) {
        itemMap.set(aggKey, {
          key: aggKey,
          item_id: item_id || 0,
          item_name,
          item_type: item_type || 'Other',
          channel,
          channel_label: channelLabel,
          source,
          country: country || 'Torn City',
          is_item_purchase,
          total_qty: 0,
          total_spent: 0,
          tx_count: 0,
          min_price: Infinity,
          max_price: 0,
          last_timestamp: 0
        });
      }
      const agg = itemMap.get(aggKey);
      const unitPrice = cost_each || (quantity > 0 ? cost_total / quantity : cost_total);
      agg.total_qty += quantity || 1;
      agg.total_spent += cost_total;
      agg.tx_count += 1;
      if (unitPrice < agg.min_price) agg.min_price = unitPrice;
      if (unitPrice > agg.max_price) agg.max_price = unitPrice;
      if (parseInt(timestamp, 10) > agg.last_timestamp) {
        agg.last_timestamp = parseInt(timestamp, 10);
      }
    };

    for (const row of res.rows) {
      const logCode = parseInt(row.log_code, 10);
      const titleLower = (row.title || '').toLowerCase();
      const data = typeof row.data_payload === 'string'
        ? JSON.parse(row.data_payload)
        : (row.data_payload || {});

      // 1. Travel Abroad Buy (4201)
      if (logCode === 4201 || titleLower.includes('abroad buy')) {
        const itemId = parseInt(data.item, 10) || 0;
        const qty = parseInt(data.quantity, 10) || 0;
        const costTotal = parseFloat(data.cost_total || (data.cost_each ? data.cost_each * qty : 0)) || 0;
        const costEach = parseFloat(data.cost_each || (qty > 0 ? costTotal / qty : 0)) || 0;
        const info = getItemInfo(itemId, data.area);

        recordExpense({
          log_id: row.log_id,
          timestamp: row.timestamp,
          channel: 'travel',
          item_id: itemId,
          item_name: info.name,
          item_type: info.type,
          source: info.country,
          country: info.country,
          quantity: qty,
          cost_each: costEach,
          cost_total: costTotal,
          is_item_purchase: true
        });
        continue;
      }

      // 2. Points Market Buy (5010) - check before Item Market so "points market buy" doesn't match generic "market buy"
      if (logCode === 5010 || titleLower.includes('points market buy')) {
        const qty = parseInt(data.quantity, 10) || 0;
        const costTotal = parseFloat(data.cost_total || (data.cost_each ? data.cost_each * qty : 0)) || 0;
        const costEach = parseFloat(data.cost_each || (qty > 0 ? costTotal / qty : 0)) || 0;
        const source = data.seller ? `Points Market · Seller [${data.seller}]` : 'Points Market';

        recordExpense({
          log_id: row.log_id,
          timestamp: row.timestamp,
          channel: 'points',
          item_id: 0,
          item_name: 'Torn Points',
          item_type: 'Currency',
          source,
          country: 'Torn City',
          quantity: qty,
          cost_each: costEach,
          cost_total: costTotal,
          is_item_purchase: true
        });
        continue;
      }

      // 3. Item Market / Bazaar Buy (1112, 1225)
      if (logCode === 1112 || logCode === 1225 || titleLower.includes('item market buy') || titleLower.includes('bazaar buy')) {
        const items = Array.isArray(data.items) ? data.items : [];
        const totalCost = parseFloat(data.cost_total) || 0;
        const totalQty = items.reduce((sum, it) => sum + (parseInt(it.qty, 10) || 0), 0);
        const isBazaar = logCode === 1225 || titleLower.includes('bazaar buy');
        const sellerLabel = data.anonymous
          ? 'Anonymous Seller'
          : (data.seller ? `Seller [${data.seller}]` : 'Market Seller');
        const sourceLabel = isBazaar ? `Bazaar · ${sellerLabel}` : `Item Market · ${sellerLabel}`;

        if (items.length > 0 && totalQty > 0) {
          for (const it of items) {
            const itemId = parseInt(it.id, 10) || 0;
            const qty = parseInt(it.qty, 10) || 0;
            if (itemId <= 0 || qty <= 0) continue;

            const shareCost = items.length === 1
              ? totalCost
              : totalCost * (qty / totalQty);
            const eachCost = parseFloat(it.cost_each || data.cost_each || (qty > 0 ? shareCost / qty : 0)) || 0;
            const info = getItemInfo(itemId);

            recordExpense({
              log_id: row.log_id,
              timestamp: row.timestamp,
              channel: 'market',
              item_id: itemId,
              item_name: info.name,
              item_type: info.type,
              source: sourceLabel,
              country: 'Torn City',
              quantity: qty,
              cost_each: eachCost,
              cost_total: shareCost,
              is_item_purchase: true
            });
          }
        }
        continue;
      }

      // 3. NPC Shop Buy (4200)
      if (logCode === 4200 || titleLower.includes('shop buy')) {
        const itemId = parseInt(data.item, 10) || 0;
        const qty = parseInt(data.quantity, 10) || 0;
        const costTotal = parseFloat(data.cost_total || (data.cost_each ? data.cost_each * qty : 0)) || 0;
        const costEach = parseFloat(data.cost_each || (qty > 0 ? costTotal / qty : 0)) || 0;
        const info = getItemInfo(itemId);
        const shopName = SHOP_NAMES[data.area] || (data.area ? `City Shop #${data.area}` : 'City Shop');

        recordExpense({
          log_id: row.log_id,
          timestamp: row.timestamp,
          channel: 'npc',
          item_id: itemId,
          item_name: info.name,
          item_type: info.type,
          source: shopName,
          country: 'Torn City',
          quantity: qty,
          cost_each: costEach,
          cost_total: costTotal,
          is_item_purchase: true
        });
        continue;
      }

      // 4. NPC Ammo Shop Buy (4500)
      if (logCode === 4500 || titleLower.includes('ammo buy')) {
        const qty = parseInt(data.quantity, 10) || 0;
        const costTotal = parseFloat(data.value || data.cost_total || 0) || 0;
        const costEach = qty > 0 ? costTotal / qty : 0;

        recordExpense({
          log_id: row.log_id,
          timestamp: row.timestamp,
          channel: 'npc',
          item_id: 0,
          item_name: `Ammunition Rounds (Type #${data.ammo || '?'})`,
          item_type: 'Ammo',
          source: "Big Al's Gun Shop",
          country: 'Torn City',
          quantity: qty,
          cost_each: costEach,
          cost_total: costTotal,
          is_item_purchase: true
        });
        continue;
      }

      // 6. Property Upkeep (5920)
      if (logCode === 5920 || titleLower.includes('property upkeep')) {
        const amount = parseFloat(data.upkeep_paid || data.upkeep_due || 0) || 0;
        const ownership = data.ownership ? ` (${data.ownership})` : '';
        const propName = resolvePropertyName(data.property, propertyCatalog);

        recordExpense({
          log_id: row.log_id,
          timestamp: row.timestamp,
          channel: 'operating',
          item_id: 0,
          item_name: 'Property Upkeep',
          item_type: 'Upkeep',
          source: `${propName}${ownership}`,
          country: 'Torn City',
          quantity: 1,
          cost_each: amount,
          cost_total: amount,
          is_item_purchase: false
        });
        continue;
      }

      // 7. Travel Fee / Flight Ticket (6001)
      if (logCode === 6001 || titleLower.includes('travel fee')) {
        const amount = parseFloat(data.cost || 0) || 0;

        recordExpense({
          log_id: row.log_id,
          timestamp: row.timestamp,
          channel: 'operating',
          item_id: 0,
          item_name: 'Standard Flight Ticket',
          item_type: 'Travel Ticket',
          source: 'Torn Travel Agency',
          country: 'Torn City',
          quantity: 1,
          cost_each: amount,
          cost_total: amount,
          is_item_purchase: false
        });
        continue;
      }

      // 8. Gym Unlock / Purchase (5320)
      if (logCode === 5320 || titleLower.includes('gym purchase')) {
        const amount = parseFloat(data.cost || 0) || 0;

        recordExpense({
          log_id: row.log_id,
          timestamp: row.timestamp,
          channel: 'operating',
          item_id: 0,
          item_name: `Gym Membership #${data.gym || '?'}`,
          item_type: 'Gym',
          source: 'Torn City Gym',
          country: 'Torn City',
          quantity: 1,
          cost_each: amount,
          cost_total: amount,
          is_item_purchase: false
        });
        continue;
      }

      // 9. Church Donation (5970)
      if (logCode === 5970 || titleLower.includes('church donate')) {
        const amount = parseFloat(data.donated || 0) || 0;

        recordExpense({
          log_id: row.log_id,
          timestamp: row.timestamp,
          channel: 'operating',
          item_id: 0,
          item_name: 'Church Donation',
          item_type: 'Donation',
          source: 'Torn City Church',
          country: 'Torn City',
          quantity: 1,
          cost_each: amount,
          cost_total: amount,
          is_item_purchase: false
        });
      }
    }

    // 10. Completed Trade Purchases (items incoming + money outgoing)
    for (const tradeEvent of extractTradeEvents(res.rows)) {
      if (tradeEvent.type !== 'purchase') continue;
      for (const it of tradeEvent.items) {
        const info = getItemInfo(it.itemId);
        const unitCost = it.qty > 0 ? it.amount / it.qty : it.amount;
        recordExpense({
          log_id: `trade_${tradeEvent.tradeId}`,
          timestamp: tradeEvent.timestamp,
          channel: 'trade',
          item_id: it.itemId,
          item_name: info.name,
          item_type: info.type,
          source: tradeEvent.counterpartyId
            ? `Trade #${tradeEvent.tradeId} (Player [${tradeEvent.counterpartyId}])`
            : `Trade #${tradeEvent.tradeId}`,
          country: info.country || 'Torn City',
          quantity: it.qty,
          cost_each: unitCost,
          cost_total: it.amount,
          is_item_purchase: true
        });
      }
    }

    transactions.sort((a, b) => b.timestamp - a.timestamp);

    const round2 = (v) => Math.round(v * 100) / 100;

    const totalSpent = Object.values(channelTotals).reduce((s, c) => s + c.spent, 0);
    const itemsSpent =
      channelTotals.travel.spent +
      channelTotals.market.spent +
      channelTotals.npc.spent +
      channelTotals.points.spent +
      channelTotals.trade.spent;
    const totalItemsBought =
      channelTotals.travel.qty +
      channelTotals.market.qty +
      channelTotals.npc.qty +
      channelTotals.points.qty +
      channelTotals.trade.qty;

    const byChannel = Object.values(channelTotals).map((c) => ({
      ...c,
      spent: round2(c.spent),
      share_pct: totalSpent > 0 ? parseFloat(((c.spent / totalSpent) * 100).toFixed(1)) : 0
    }));

    const itemBreakdown = Array.from(itemMap.values())
      .map((it) => ({
        ...it,
        total_spent: round2(it.total_spent),
        avg_price: it.total_qty > 0 ? round2(it.total_spent / it.total_qty) : 0,
        min_price: it.min_price === Infinity ? 0 : round2(it.min_price),
        max_price: round2(it.max_price)
      }))
      .sort((a, b) => b.total_spent - a.total_spent);

    const dailyExpenses = Array.from(dailyMap.values())
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((d) => ({
        ...d,
        travel: round2(d.travel),
        market: round2(d.market),
        npc: round2(d.npc),
        points: round2(d.points),
        trade: round2(d.trade),
        operating: round2(d.operating),
        total: round2(d.total)
      }));

    const activeView = view === 'transactions' ? 'transactions' : 'grouped';
    const activeChannel = String(channel || 'all').toLowerCase();
    const q = String(search || '').trim().toLowerCase();

    const sourceList = activeView === 'grouped' ? itemBreakdown : transactions;
    const filteredList = sourceList.filter((row) => {
      if (activeChannel !== 'all' && row.channel !== activeChannel) return false;
      if (!q) return true;
      return (
        (row.item_name || '').toLowerCase().includes(q) ||
        (row.source || '').toLowerCase().includes(q) ||
        (row.country || '').toLowerCase().includes(q) ||
        (row.channel_label || '').toLowerCase().includes(q)
      );
    });

    const filteredTotal = filteredList.reduce(
      (sum, row) => sum + (row.total_spent ?? row.cost_total ?? 0),
      0
    );
    const paged = paginateArray(filteredList, page, limit);

    return {
      summary: {
        total_spent: round2(totalSpent),
        items_spent: round2(itemsSpent),
        travel_abroad_spent: round2(channelTotals.travel.spent),
        market_bazaar_spent: round2(channelTotals.market.spent),
        npc_shop_spent: round2(channelTotals.npc.spent),
        points_market_spent: round2(channelTotals.points.spent),
        trade_spent: round2(channelTotals.trade.spent),
        operating_spent: round2(channelTotals.operating.spent),
        total_items_bought: totalItemsBought,
        transaction_count: transactions.length
      },
      by_channel: byChannel,
      counts: {
        grouped: itemBreakdown.length,
        transactions: transactions.length
      },
      view: activeView,
      filtered_total: round2(filteredTotal),
      items: paged.items,
      pagination: paged.pagination
    };
  }
}

module.exports = ExpensesService;
