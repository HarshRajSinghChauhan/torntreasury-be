const inventoryRepo = require('../repositories/inventory.repository');
const { paginateArray, DEFAULT_LIMIT } = require('../utils/pagination');

const FLOWER_KEYWORDS = [
  'flower', 'heather', 'violet', 'blossom', 'peony', 'edelweiss',
  'orchid', 'rose', 'dahlia', 'crocus', 'tribulus'
];

function matchesLedgerCategory(itemName, category) {
  const name = (itemName || '').toLowerCase();
  if (category === 'plushies') return name.includes('plushie');
  if (category === 'flowers') return FLOWER_KEYWORDS.some((kw) => name.includes(kw));
  if (category === 'drugs') return name.includes('xanax') || name.includes('drug') || name.includes('vicodin');
  return true;
}

class CogsService {
  static async getLedgerOverview(userId, { page = 1, limit = DEFAULT_LIMIT, category = 'all', search = '' } = {}) {
    const rawItems = await inventoryRepo.getAllInventoryItems(userId);

    let totalCogs = 0;
    let totalRevenue = 0;
    let totalRealizedProfit = 0;
    let totalInStockValuation = 0;
    let totalFeesPaid = 0;

    const categoryCounts = {
      all: 0,
      plushies: 0,
      flowers: 0,
      drugs: 0
    };

    const items = rawItems.map(item => {
      const qtyBought = parseInt(item.qty_bought, 10) || 0;
      const totalBuyCost = parseFloat(item.total_buy_cost) || 0;
      const qtySold = parseInt(item.qty_sold, 10) || 0;
      const totalRev = parseFloat(item.total_revenue) || 0;
      const fees = parseFloat(item.fees_paid) || 0;

      const avgBuyCost = qtyBought > 0 ? (totalBuyCost / qtyBought) : 0;
      const avgSellPrice = qtySold > 0 ? (totalRev / qtySold) : 0;

      // Realized COGS accounting formula
      const unitsWithCost = Math.min(qtySold, qtyBought);
      const cogs = unitsWithCost * avgBuyCost;
      const realizedProfit = totalRev - cogs - fees;
      const roiPercent = cogs > 0 ? ((realizedProfit / cogs) * 100) : 0;

      // In-stock valuation (unsold items counted as assets, not losses)
      const inStockQty = Math.max(0, qtyBought - qtySold);
      const inStockValuation = inStockQty * avgBuyCost;

      totalCogs += cogs;
      totalRevenue += totalRev;
      totalRealizedProfit += realizedProfit;
      totalInStockValuation += inStockValuation;
      totalFeesPaid += fees;

      categoryCounts.all += 1;
      if (matchesLedgerCategory(item.item_name, 'plushies')) categoryCounts.plushies += 1;
      if (matchesLedgerCategory(item.item_name, 'flowers')) categoryCounts.flowers += 1;
      if (matchesLedgerCategory(item.item_name, 'drugs')) categoryCounts.drugs += 1;

      return {
        id: item.id,
        item_id: item.item_id,
        item_name: item.item_name,
        country: item.country,
        qty_bought: qtyBought,
        total_buy_cost: totalBuyCost,
        avg_buy_cost: Math.round(avgBuyCost * 100) / 100,
        qty_sold: qtySold,
        total_revenue: totalRev,
        avg_sell_price: Math.round(avgSellPrice * 100) / 100,
        fees_paid: fees,
        cogs: Math.round(cogs * 100) / 100,
        realized_profit: Math.round(realizedProfit * 100) / 100,
        roi_percent: parseFloat(roiPercent.toFixed(2)),
        in_stock_qty: inStockQty,
        in_stock_valuation: Math.round(inStockValuation * 100) / 100,
        updated_at: item.updated_at
      };
    });

    const overallRoi = totalCogs > 0 ? ((totalRealizedProfit / totalCogs) * 100) : 0;

    const cleanCat = String(category || 'all').toLowerCase();
    const cleanSearch = String(search || '').trim().toLowerCase();

    const filteredItems = items.filter((item) => {
      if (cleanCat !== 'all' && !matchesLedgerCategory(item.item_name, cleanCat)) return false;
      if (!cleanSearch) return true;
      return (
        (item.item_name || '').toLowerCase().includes(cleanSearch) ||
        (item.country || '').toLowerCase().includes(cleanSearch)
      );
    });

    const paged = paginateArray(filteredItems, page, limit);

    return {
      summary: {
        total_revenue: Math.round(totalRevenue * 100) / 100,
        total_cogs: Math.round(totalCogs * 100) / 100,
        total_realized_profit: Math.round(totalRealizedProfit * 100) / 100,
        total_in_stock_valuation: Math.round(totalInStockValuation * 100) / 100,
        total_fees_paid: Math.round(totalFeesPaid * 100) / 100,
        overall_roi: parseFloat(overallRoi.toFixed(2)),
        item_count: items.length
      },
      category_counts: categoryCounts,
      items: paged.items,
      pagination: paged.pagination
    };
  }
}

module.exports = CogsService;
