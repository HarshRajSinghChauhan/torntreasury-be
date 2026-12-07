const express = require('express');
const router = express.Router();
const addictionController = require('../controllers/addiction.controller');

router.get('/', addictionController.getAddictionOverview);
router.patch('/settings', addictionController.updateMitigation);

module.exports = router;
