const express = require('express');
const router = express.Router();
const analyticsController = require('../controllers/analytics.controller');

router.get('/dashboard', analyticsController.getDashboardAnalytics);
router.get('/sales-ledger', analyticsController.getSalesLedger);
router.get('/sales-ledger/players/:playerKey/trades', analyticsController.getSalesLedgerPlayerTrades);

module.exports = router;
