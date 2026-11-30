const cogsService = require('../services/cogs.service');

async function getLedger(req, res, next) {
  try {
    const data = await cogsService.getLedgerOverview(req.user.id);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getLedger
};
