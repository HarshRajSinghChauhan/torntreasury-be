const express = require('express');
const router = express.Router();
const warController = require('../controllers/war.controller');

router.get('/', warController.getWarOverview);

module.exports = router;
