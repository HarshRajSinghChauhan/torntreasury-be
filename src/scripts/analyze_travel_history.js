const fs = require('fs');
const path = require('path');
const { getItemInfo } = require('../config/tornItemsCatalog');

const LOGS_DIR = path.join(__dirname, '..', '..', 'data', 'logs');

const files = [
  '2026-11-23.json',
  '2026-11-24.json',
  '2026-11-25.json',
  '2026-11-26.json',
  '2026-11-27.json',
  '2026-11-28.json',
  '2026-11-29.json',
  '2026-11-30.json'
];

const allLogs = [];
for (const file of files) {
  const filePath = path.join(LOGS_DIR, file);
  if (fs.existsSync(filePath)) {
    const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    allLogs.push(...data);
  }
}

// Sort chronologically
allLogs.sort((a, b) => a.timestamp - b.timestamp);

console.log(`Analyzing ${allLogs.length} total logs from Nov 23 to Nov 30...`);

// Data structures for tracking
const flightLogs = [];
const itemPurchases = [];
const itemSales = [];
const marketAdds = [];
const bazaarAdds = [];
const vaultTransactions = [];
const muggings = [];

// Distinct items bought & sold map
const itemLedger = {};

function getLedgerEntry(itemId) {
  if (!itemLedger[itemId]) {
    const info = getItemInfo(itemId);
    itemLedger[itemId] = {
      id: itemId,
      name: info.name,
      country: info.country,
      boughtQty: 0,
      totalBuyCost: 0,
      soldQty: 0,
      totalRevenue: 0,
      totalFees: 0,
      purchasesList: [],
      salesList: []
    };
  }
  return itemLedger[itemId];
}

for (const log of allLogs) {
  const title = (log.title || '').toLowerCase();
  const cat = (log.category || '').toLowerCase();
  const data = log.data || {};
  const dateStr = new Date(log.timestamp * 1000).toISOString().replace('T', ' ').substring(0, 19) + ' TCT';

  // 1. Travel / Flight logs
  if (cat.includes('travel') || title.includes('travel') || title.includes('flight') || title.includes('airstrip')) {
    flightLogs.push({
      log_id: log.log_id,
      timestamp: log.timestamp,
      date: dateStr,
      log_code: log.log_code,
      title: log.title,
      data: data
    });
  }

  // 2. Item Purchases Abroad or in Shops
  if (title.includes('abroad buy') || title.includes('shop buy')) {
    const itemId = parseInt(data.item, 10) || 0;
    const qty = parseInt(data.quantity, 10) || 0;
    const costTotal = parseFloat(data.cost_total || (data.cost_each ? data.cost_each * qty : 0)) || 0;
    const costEach = parseFloat(data.cost_each || (qty > 0 ? costTotal / qty : 0));
    const info = getItemInfo(itemId);

    if (itemId > 0 && qty > 0) {
      itemPurchases.push({
        date: dateStr,
        timestamp: log.timestamp,
        itemId,
        itemName: info.name,
        country: info.country,
        qty,
        costEach,
        costTotal,
        area: data.area
      });

      const entry = getLedgerEntry(itemId);
      entry.boughtQty += qty;
      entry.totalBuyCost += costTotal;
      entry.purchasesList.push({ date: dateStr, qty, costEach, costTotal });
    }
  }

  // 3. Item Sales (Market or Bazaar)
  if (title.includes('market sell') || title.includes('bazaar sell')) {
    const items = data.items || [];
    const costTotal = parseFloat(data.cost_total) || 0;
    const fee = parseFloat(data.fee) || 0;

    for (const it of items) {
      const itemId = parseInt(it.id, 10) || 0;
      const qty = parseInt(it.qty, 10) || 0;
      const info = getItemInfo(itemId);

      if (itemId > 0 && qty > 0) {
        itemSales.push({
          date: dateStr,
          timestamp: log.timestamp,
          itemId,
          itemName: info.name,
          qty,
          costTotal,
          costEach: costTotal / qty,
          fee,
          buyer: data.buyer
        });

        const entry = getLedgerEntry(itemId);
        entry.soldQty += qty;
        entry.totalRevenue += costTotal;
        entry.totalFees += fee;
        entry.salesList.push({ date: dateStr, qty, costTotal, fee, buyer: data.buyer });
      }
    }
  }

  // 4. Market / Bazaar Listings
  if (title.includes('market add') || title.includes('bazaar add')) {
    marketAdds.push({
      date: dateStr,
      title: log.title,
      data: data
    });
  }

  // 5. Vault Logs
  if (cat.includes('faction') && (title.includes('deposit') || title.includes('withdraw') || title.includes('give money'))) {
    vaultTransactions.push({
      date: dateStr,
      title: log.title,
      amount: data.money_deposited || data.money_withdrawn || data.money_given || data.amount || 0
    });
  }

  // 6. Muggings
  if (title.includes('mug receive') || log.log_code === 8156) {
    muggings.push({
      date: dateStr,
      type: 'INCOMING (lost money)',
      amount: data.money_mugged || data.amount || 0,
      attacker: data.attacker
    });
  } else if ((title.includes('attack mug') && !title.includes('receive')) || log.log_code === 8155) {
    muggings.push({
      date: dateStr,
      type: 'OUTGOING (won money)',
      amount: data.money_mugged || data.amount || 0,
      defender: data.defender
    });
  }
}

console.log('\n======================================================');
console.log('✈️ FLIGHT & TRAVEL LOGS ANALYSIS');
console.log('======================================================');
console.log(`Total flight/travel-related logs: ${flightLogs.length}`);
flightLogs.forEach(f => {
  console.log(`- [${f.date}] (Code ${f.log_code}) ${f.title} -> ${JSON.stringify(f.data)}`);
});

console.log('\n======================================================');
console.log('🛍️ ITEM PURCHASES (ABROAD / SHOP)');
console.log('======================================================');
console.log(`Total purchase events: ${itemPurchases.length}`);
itemPurchases.forEach(p => {
  console.log(`- [${p.date}] ${p.itemName} (ID ${p.itemId}) from ${p.country}: ${p.qty} pcs @ $${p.costEach.toLocaleString()} ea = $${p.costTotal.toLocaleString()}`);
});

console.log('\n======================================================');
console.log('💰 ITEM SALES (MARKET / BAZAAR)');
console.log('======================================================');
console.log(`Total sale events: ${itemSales.length}`);
itemSales.forEach(s => {
  console.log(`- [${s.date}] Sold ${s.qty} pcs of ${s.itemName} (ID ${s.itemId}) for $${s.costTotal.toLocaleString()} (Fee: $${s.fee.toLocaleString()}, Buyer: ${s.buyer})`);
});

console.log('\n======================================================');
console.log('📊 ACCUMULATED ITEM COGS SUMMARY');
console.log('======================================================');
const summaryTable = Object.values(itemLedger).map(item => {
  const avgBuy = item.boughtQty > 0 ? Math.round(item.totalBuyCost / item.boughtQty) : 0;
  const avgSell = item.soldQty > 0 ? Math.round(item.totalRevenue / item.soldQty) : 0;
  const cogs = Math.min(item.soldQty, item.boughtQty) * avgBuy;
  const profit = item.totalRevenue - cogs - item.totalFees;
  const inStock = Math.max(0, item.boughtQty - item.soldQty);
  return {
    'Item Name': item.name,
    'Origin': item.country,
    'Bought (Qty)': item.boughtQty,
    'Avg Buy': `$${avgBuy.toLocaleString()}`,
    'Total Cost': `$${item.totalBuyCost.toLocaleString()}`,
    'Sold (Qty)': item.soldQty,
    'Avg Sell': `$${avgSell.toLocaleString()}`,
    'Total Rev': `$${item.totalRevenue.toLocaleString()}`,
    'Fees': `$${item.totalFees.toLocaleString()}`,
    'Realized Profit': `+$${profit.toLocaleString()}`,
    'In-Stock': inStock
  };
});
console.table(summaryTable);

// Save report to disk as JSON
const reportPath = path.join(LOGS_DIR, 'comprehensive_analysis_report.json');
fs.writeFileSync(reportPath, JSON.stringify({
  flightLogs,
  itemPurchases,
  itemSales,
  summaryTable,
  vaultTransactions,
  muggings
}, null, 2), 'utf8');

console.log(`\nDetailed report written to: ${reportPath}`);
process.exit(0);
