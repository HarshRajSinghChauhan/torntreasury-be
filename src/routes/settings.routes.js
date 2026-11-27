const express = require('express');
const router = express.Router();
const settingsController = require('../controllers/settings.controller');

router.get('/key-status', settingsController.getKeyStatus);
router.get('/rate-limit', settingsController.getRateLimit);
router.post('/key', settingsController.updateKey);
router.post('/clear-demo', settingsController.clearDemo);

module.exports = router;
