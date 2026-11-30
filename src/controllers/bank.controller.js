const bankService = require('../services/bank.service');

async function getActiveInvestment(req, res, next) {
  try {
    const data = await bankService.getActiveInvestment(req.user.id);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function getHistory(req, res, next) {
  try {
    const limit = parseInt(req.query.limit, 10) || 20;
    const data = await bankService.getHistory(req.user.id, limit);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getActiveInvestment,
  getHistory
};
