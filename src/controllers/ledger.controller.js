const cogsService = require('../services/cogs.service');
const { parsePaginationParams } = require('../utils/pagination');

async function getLedger(req, res, next) {
  try {
    const { page, limit } = parsePaginationParams(req.query);
    const category = req.query.category || 'all';
    const search = req.query.search || '';

    const data = await cogsService.getLedgerOverview(req.user.id, {
      page,
      limit,
      category,
      search
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getLedger
};
