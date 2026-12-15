const propertiesService = require('../services/properties.service');

async function getPropertiesOverview(req, res, next) {
  try {
    const data = await propertiesService.getPropertiesOverview(req.user.id);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getPropertiesOverview
};
