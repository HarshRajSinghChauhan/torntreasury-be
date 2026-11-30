const caymanService = require('../services/cayman.service');

async function getCayman(req, res, next) {
  try {
    const limit = parseInt(req.query.limit, 10) || 50;
    const data = await caymanService.getCaymanOverview({ userId: req.user.id, limit });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getCayman
};
