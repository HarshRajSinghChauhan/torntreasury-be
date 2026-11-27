const express = require('express');
const router = express.Router();
const wealthController = require('../controllers/wealth.controller');

router.get('/overview', wealthController.getOverview);
router.get('/history', wealthController.getHistory);

module.exports = router;
