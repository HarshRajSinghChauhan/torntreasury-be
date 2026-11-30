const expensesService = require('../services/expenses.service');

async function getExpenses(req, res, next) {
  try {
    const data = await expensesService.getExpensesOverview(req.user.id);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getExpenses
};
