const logsRepo = require('../repositories/logs.repository');
const { parsePaginationParams } = require('../utils/pagination');

async function getLogs(req, res, next) {
  try {
    const { page, limit, offset } = parsePaginationParams(req.query);
    const category = req.query.category || null;
    const search = req.query.search || null;

    const data = await logsRepo.getArchivedLogs({
      userId: req.user.id,
      page,
      limit,
      offset,
      category,
      search
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getLogs
};
