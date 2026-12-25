const addictionService = require('../services/addiction.service');
const { parsePaginationParams } = require('../utils/pagination');

async function getAddictionOverview(req, res, next) {
  try {
    const { page, limit } = parsePaginationParams(req.query);
    const filter = req.query.filter || 'all';

    const data = await addictionService.getOverview(req.user.id, { page, limit, filter });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function updateMitigation(req, res, next) {
  try {
    const {
      custom_mitigation_pct,
      planned_xan_per_day,
      rehab_threshold_ap
    } = req.body;
    const data = await addictionService.updateSettings(req.user.id, {
      custom_mitigation_pct,
      planned_xan_per_day,
      rehab_threshold_ap
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getAddictionOverview,
  updateMitigation
};
