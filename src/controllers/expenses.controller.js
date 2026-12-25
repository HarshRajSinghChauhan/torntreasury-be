const expensesService = require('../services/expenses.service');
const { parsePaginationParams } = require('../utils/pagination');

async function getExpenses(req, res, next) {
  try {
    const { page, limit } = parsePaginationParams(req.query);
    const view = req.query.view === 'transactions' ? 'transactions' : 'grouped';
    const channel = req.query.channel || 'all';
    const search = req.query.search || '';

    const data = await expensesService.getExpensesOverview(req.user.id, {
      page,
      limit,
      view,
      channel,
      search
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getExpenses
};
