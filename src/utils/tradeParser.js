const { getItemInfo } = require('../config/tornItemsCatalog');

const TRADE_SETTLEMENT_CODES = new Set([4440, 4441, 4444, 4445]);

function isTradeSettlementRow(row) {
  const code = parseInt(row.log_code, 10);
  if (TRADE_SETTLEMENT_CODES.has(code)) return true;
  const titleLower = (row.title || '').toLowerCase();
  return (
    titleLower.includes('trade money incoming') ||
    titleLower.includes('trade money outgoing') ||
    titleLower.includes('trade items incoming') ||
    titleLower.includes('trade items outgoing')
  );
}

function extractTradeKey(row, data) {
  if (data.parsed_trade_id !== undefined && data.parsed_trade_id !== null && data.parsed_trade_id !== '') {
    return String(data.parsed_trade_id);
  }
  const match = String(data.trade_id || '').match(/ID=(\d+)/i);
  if (match) return match[1];
  return `ts_${row.timestamp}_u_${data.user || '0'}`;
}

function mergeItemsIntoMap(targetMap, rawItems) {
  if (!Array.isArray(rawItems)) return;
  for (const it of rawItems) {
    const id = parseInt(it.id, 10) || 0;
    const qty = parseInt(it.qty, 10) || 0;
    if (id > 0 && qty > 0) {
      targetMap.set(id, (targetMap.get(id) || 0) + qty);
    }
  }
}

function allocateCashAcrossItems(items, totalCash, avgCostById = null) {
  if (!items.length || totalCash <= 0) return [];
  if (items.length === 1) {
    return [{ itemId: items[0].id, qty: items[0].qty, amount: totalCash }];
  }

  const weighted = items.map((it) => {
    const info = getItemInfo(it.id);
    const unitEstimate = info.market_value || (avgCostById ? avgCostById.get(it.id) : 0) || 0;
    return {
      ...it,
      weight: it.qty * unitEstimate
    };
  });

  const totalWeight = weighted.reduce((sum, w) => sum + w.weight, 0);
  const totalQty = weighted.reduce((sum, w) => sum + w.qty, 0);

  return weighted.map((w) => {
    const share = totalWeight > 0
      ? w.weight / totalWeight
      : (totalQty > 0 ? w.qty / totalQty : 1 / weighted.length);
    return {
      itemId: w.id,
      qty: w.qty,
      amount: totalCash * share
    };
  });
}

/**
 * Groups Torn completed trade transfer logs (4440, 4441, 4444, 4445) by trade ID
 * and emits normalized 'sale' (items out + cash in) and 'purchase' (items in + cash out) events.
 */
function extractTradeEvents(rows, avgCostById = null) {
  const tradesByKey = new Map();

  for (const row of rows) {
    if (!isTradeSettlementRow(row)) continue;

    const data = typeof row.data_payload === 'string'
      ? JSON.parse(row.data_payload)
      : (row.data_payload || {});
    const tradeKey = extractTradeKey(row, data);

    if (!tradesByKey.has(tradeKey)) {
      tradesByKey.set(tradeKey, {
        tradeId: tradeKey,
        timestamp: 0,
        counterpartyId: null,
        logId: row.log_id || `trade_${tradeKey}`,
        moneyIn: 0,
        moneyOut: 0,
        itemsInMap: new Map(),
        itemsOutMap: new Map()
      });
    }

    const trade = tradesByKey.get(tradeKey);
    const ts = parseInt(row.timestamp, 10) || 0;
    if (ts > trade.timestamp) trade.timestamp = ts;
    if (!trade.counterpartyId && data.user) {
      trade.counterpartyId = parseInt(data.user, 10) || null;
    }

    const code = parseInt(row.log_code, 10);
    const titleLower = (row.title || '').toLowerCase();

    if (code === 4441 || titleLower.includes('trade money incoming')) {
      trade.moneyIn += parseFloat(data.money || 0) || 0;
    } else if (code === 4440 || titleLower.includes('trade money outgoing')) {
      trade.moneyOut += parseFloat(data.money || 0) || 0;
    } else if (code === 4444 || titleLower.includes('trade items incoming')) {
      mergeItemsIntoMap(trade.itemsInMap, data.items);
    } else if (code === 4445 || titleLower.includes('trade items outgoing')) {
      mergeItemsIntoMap(trade.itemsOutMap, data.items);
    }
  }

  const events = [];

  for (const trade of tradesByKey.values()) {
    const itemsOut = Array.from(trade.itemsOutMap.entries()).map(([id, qty]) => ({ id, qty }));
    const itemsIn = Array.from(trade.itemsInMap.entries()).map(([id, qty]) => ({ id, qty }));

    if (itemsOut.length > 0 && itemsIn.length === 0 && trade.moneyIn > trade.moneyOut) {
      const totalAmount = trade.moneyIn - trade.moneyOut;
      const allocated = allocateCashAcrossItems(itemsOut, totalAmount, avgCostById);
      const totalQty = itemsOut.reduce((s, it) => s + it.qty, 0);
      events.push({
        type: 'sale',
        tradeId: trade.tradeId,
        logId: trade.logId,
        timestamp: trade.timestamp,
        counterpartyId: trade.counterpartyId,
        totalAmount,
        totalQty,
        fee: 0,
        items: allocated
      });
    } else if (itemsIn.length > 0 && itemsOut.length === 0 && trade.moneyOut > trade.moneyIn) {
      const totalAmount = trade.moneyOut - trade.moneyIn;
      const allocated = allocateCashAcrossItems(itemsIn, totalAmount, avgCostById);
      const totalQty = itemsIn.reduce((s, it) => s + it.qty, 0);
      events.push({
        type: 'purchase',
        tradeId: trade.tradeId,
        logId: trade.logId,
        timestamp: trade.timestamp,
        counterpartyId: trade.counterpartyId,
        totalAmount,
        totalQty,
        fee: 0,
        items: allocated
      });
    }
  }

  events.sort((a, b) => a.timestamp - b.timestamp);
  return events;
}

module.exports = {
  extractTradeEvents,
  isTradeSettlementRow
};
