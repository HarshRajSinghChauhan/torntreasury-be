const analyticsService = require('../services/analytics.service');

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
    const data = await analyticsService.getSalesLedger(req.user.id);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getDashboardAnalytics,
  getSalesLedger
};
