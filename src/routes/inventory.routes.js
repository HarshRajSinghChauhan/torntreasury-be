const express = require('express');
const router = express.Router();
const itemMarketController = require('../controllers/itemMarket.controller');

router.get('/', itemMarketController.getInventory);
router.post('/refresh', itemMarketController.refreshInventory);
router.put('/locks/:itemId', itemMarketController.updateItemLock);
router.put('/settings', itemMarketController.updateSettings);
router.get('/catalog/:itemId/history', itemMarketController.getItemHistory);

module.exports = router;
