const express = require('express');
const router = express.Router();

const wealthRoutes = require('./wealth.routes');
const bankRoutes = require('./bank.routes');
const muggingsRoutes = require('./muggings.routes');
const ledgerRoutes = require('./ledger.routes');
const vaultRoutes = require('./vault.routes');
const caymanRoutes = require('./cayman.routes');
const analyticsRoutes = require('./analytics.routes');
const syncRoutes = require('./sync.routes');
const logsRoutes = require('./logs.routes');
const settingsRoutes = require('./settings.routes');

router.use('/wealth', wealthRoutes);
router.use('/bank', bankRoutes);
router.use('/muggings', muggingsRoutes);
router.use('/ledger', ledgerRoutes);
router.use('/vault', vaultRoutes);
router.use('/cayman', caymanRoutes);
router.use('/analytics', analyticsRoutes);
router.use('/sync', syncRoutes);
router.use('/logs', logsRoutes);
router.use('/settings', settingsRoutes);

module.exports = router;
