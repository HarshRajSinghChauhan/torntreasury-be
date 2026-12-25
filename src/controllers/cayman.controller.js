const caymanService = require('../services/cayman.service');
const { parsePaginationParams } = require('../utils/pagination');

async function getCayman(req, res, next) {
  try {
    const { page, limit } = parsePaginationParams(req.query);
    const data = await caymanService.getCaymanOverview({ userId: req.user.id, page, limit });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getCayman
};
