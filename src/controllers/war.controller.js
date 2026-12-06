const warService = require('../services/war.service');

async function getWarOverview(req, res, next) {
  try {
    const warId = req.query.warId ? parseInt(req.query.warId, 10) : null;
    const data = await warService.getWarOverview(req.user.id, warId);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getWarOverview
};
