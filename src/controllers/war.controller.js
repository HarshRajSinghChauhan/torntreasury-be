const warService = require('../services/war.service');
const { parsePaginationParams } = require('../utils/pagination');

async function getWarOverview(req, res, next) {
  try {
    const warId = req.query.warId ? parseInt(req.query.warId, 10) : null;
    const { page, limit } = parsePaginationParams(req.query);
    const { page: warsPage, limit: warsLimit } = parsePaginationParams({
      page: req.query.warsPage,
      limit: req.query.warsLimit
    });
    const view = req.query.view === 'targets' ? 'targets' : 'hits';
    const filter = req.query.filter || 'all';
    const search = req.query.search || '';

    const data = await warService.getWarOverview(req.user.id, warId, {
      page,
      limit,
      view,
      filter,
      search,
      warsPage,
      warsLimit
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getWarOverview
};
