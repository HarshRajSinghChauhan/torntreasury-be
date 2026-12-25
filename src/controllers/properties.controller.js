const propertiesService = require('../services/properties.service');
const { parsePaginationParams } = require('../utils/pagination');

async function getPropertiesOverview(req, res, next) {
  try {
    const { page, limit } = parsePaginationParams(req.query);
    const view = req.query.view === 'logs' ? 'logs' : 'overview';
    const filter = req.query.filter || 'all';
    const search = req.query.search || '';

    const data = await propertiesService.getPropertiesOverview(req.user.id, {
      page,
      limit,
      view,
      filter,
      search
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getPropertiesOverview
};
