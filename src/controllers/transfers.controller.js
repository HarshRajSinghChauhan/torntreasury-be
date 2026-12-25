const transfersService = require('../services/transfers.service');
const { parsePaginationParams } = require('../utils/pagination');

async function getTransfers(req, res, next) {
  try {
    const { page, limit } = parsePaginationParams(req.query);
    const view = req.query.view === 'players' ? 'players' : 'transfers';
    const filter = req.query.filter || 'all';
    const playerKey = req.query.playerKey || null;
    const search = req.query.search || '';

    const data = await transfersService.getTransfersOverview(req.user.id, {
      page,
      limit,
      view,
      filter,
      playerKey,
      search
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function updateTransferComment(req, res, next) {
  try {
    const { logId } = req.params;
    const { comment = '' } = req.body || {};
    const data = await transfersService.updateComment(req.user.id, logId, comment);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getTransfers,
  updateTransferComment
};
