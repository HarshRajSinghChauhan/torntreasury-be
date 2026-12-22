const express = require('express');
const router = express.Router();
const analyticsController = require('../controllers/analytics.controller');

router.get('/dashboard', analyticsController.getDashboardAnalytics);
router.get('/sales-ledger', analyticsController.getSalesLedger);

module.exports = router;
