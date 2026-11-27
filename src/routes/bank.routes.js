const express = require('express');
const router = express.Router();
const bankController = require('../controllers/bank.controller');

router.get('/active', bankController.getActiveInvestment);
router.get('/history', bankController.getHistory);

module.exports = router;
