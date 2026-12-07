const addictionService = require('../services/addiction.service');

async function getAddictionOverview(req, res, next) {
  try {
    const data = await addictionService.getOverview(req.user.id);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function updateMitigation(req, res, next) {
  try {
    const { custom_mitigation_pct } = req.body;
    const data = await addictionService.updateMitigationSetting(req.user.id, custom_mitigation_pct);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getAddictionOverview,
  updateMitigation
};
