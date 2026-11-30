const wealthService = require('../services/wealth.service');

async function getOverview(req, res, next) {
  try {
    const data = await wealthService.getOverview(req.user.id);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function getHistory(req, res, next) {
  try {
    const limit = parseInt(req.query.limit, 10) || 30;
    const data = await wealthService.getHistory(req.user.id, limit);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getOverview,
  getHistory
};
