const express = require('express');
const router = express.Router();
const syncController = require('../controllers/sync.controller');

router.post('/', syncController.triggerSync);
// Also allow GET on /api/sync so simple uptime pingers / monitors can wake it up
router.get('/', syncController.triggerSync);

module.exports = router;
