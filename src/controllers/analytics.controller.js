const analyticsService = require('../services/analytics.service');
const { parsePaginationParams } = require('../utils/pagination');

async function getDashboardAnalytics(req, res, next) {
  try {
    const data = await analyticsService.getDashboardAnalytics(req.user.id);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function getSalesLedger(req, res, next) {
  try {
    const playersPaging = parsePaginationParams({
      page: req.query.playersPage ?? req.query.page,
      limit: req.query.playersLimit ?? req.query.limit
    });
    const itemsPaging = parsePaginationParams({
      page: req.query.itemsPage ?? req.query.page,
      limit: req.query.itemsLimit ?? req.query.limit
    });

    const data = await analyticsService.getSalesLedger(req.user.id, {
      playersPage: playersPaging.page,
      playersLimit: playersPaging.limit,
      playerSearch: req.query.playerSearch || '',
      itemsPage: itemsPaging.page,
      itemsLimit: itemsPaging.limit,
      itemSearch: req.query.itemSearch || ''
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function getSalesLedgerPlayerTrades(req, res, next) {
  try {
    const { page, limit } = parsePaginationParams(req.query);
    const data = await analyticsService.getPlayerTrades(req.user.id, req.params.playerKey, {
      page,
      limit
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getDashboardAnalytics,
  getSalesLedger,
  getSalesLedgerPlayerTrades
};
