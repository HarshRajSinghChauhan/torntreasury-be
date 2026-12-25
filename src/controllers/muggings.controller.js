const muggingsService = require('../services/muggings.service');
const { parsePaginationParams } = require('../utils/pagination');

async function getMuggings(req, res, next) {
  try {
    const { page, limit } = parsePaginationParams(req.query);
    let isIncoming = null;
    if (req.query.filter === 'incoming' || req.query.is_incoming === 'true') isIncoming = true;
    if (req.query.filter === 'outgoing' || req.query.is_incoming === 'false') isIncoming = false;

    const data = await muggingsService.getMuggingsOverview({
      userId: req.user.id,
      page,
      limit,
      isIncoming
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getMuggings
};
