const bankService = require('../services/bank.service');
const { parsePaginationParams } = require('../utils/pagination');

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
    const { page, limit } = parsePaginationParams(req.query);
    const data = await bankService.getHistory(req.user.id, page, limit);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getActiveInvestment,
  getHistory
};
