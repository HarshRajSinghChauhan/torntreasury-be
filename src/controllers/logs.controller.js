const logsRepo = require('../repositories/logs.repository');

async function getLogs(req, res, next) {
  try {
    const limit = parseInt(req.query.limit, 10) || 50;
    const offset = parseInt(req.query.offset, 10) || 0;
    const category = req.query.category || null;

    const data = await logsRepo.getArchivedLogs({ userId: req.user.id, limit, category, offset });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getLogs
};
