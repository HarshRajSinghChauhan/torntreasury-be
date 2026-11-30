const analyticsService = require('../services/analytics.service');

async function getDashboardAnalytics(req, res, next) {
  try {
    const data = await analyticsService.getDashboardAnalytics();
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getDashboardAnalytics
};
