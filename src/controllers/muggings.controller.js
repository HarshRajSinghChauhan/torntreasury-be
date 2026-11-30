const muggingsService = require('../services/muggings.service');

async function getMuggings(req, res, next) {
  try {
    const limit = parseInt(req.query.limit, 10) || 50;
    let isIncoming = null;
    if (req.query.is_incoming === 'true') isIncoming = true;
    if (req.query.is_incoming === 'false') isIncoming = false;

    const data = await muggingsService.getMuggingsOverview({ userId: req.user.id, limit, isIncoming });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getMuggings
};
