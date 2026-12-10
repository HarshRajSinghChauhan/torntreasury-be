const express = require('express');
const router = express.Router();
const transfersController = require('../controllers/transfers.controller');

router.get('/', transfersController.getTransfers);
router.put('/:logId/comment', transfersController.updateTransferComment);

module.exports = router;
