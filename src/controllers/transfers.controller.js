const transfersService = require('../services/transfers.service');

async function getTransfers(req, res, next) {
  try {
    const data = await transfersService.getTransfersOverview(req.user.id);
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
