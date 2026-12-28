const express = require('express');
const router = express.Router();
const { requireAuth, requireSyncAuth } = require('../middlewares/auth');

const authRoutes = require('./auth.routes');
const wealthRoutes = require('./wealth.routes');
const bankRoutes = require('./bank.routes');
const muggingsRoutes = require('./muggings.routes');
const ledgerRoutes = require('./ledger.routes');
const vaultRoutes = require('./vault.routes');
const caymanRoutes = require('./cayman.routes');
const analyticsRoutes = require('./analytics.routes');
const expensesRoutes = require('./expenses.routes');
const warRoutes = require('./war.routes');
const addictionRoutes = require('./addiction.routes');
const transfersRoutes = require('./transfers.routes');
const syncRoutes = require('./sync.routes');
const logsRoutes = require('./logs.routes');
const settingsRoutes = require('./settings.routes');
const propertiesRoutes = require('./properties.routes');
const budgetRoutes = require('./budget.routes');
const inventoryRoutes = require('./inventory.routes');

// Public + authenticated account routes
router.use('/auth', authRoutes);

// Sync route supports either user JWT or cron x-api-secret
router.use('/sync', requireSyncAuth, syncRoutes);

// Strictly protected multi-user endpoints (JWT Authorization required)
router.use('/wealth', requireAuth, wealthRoutes);
router.use('/bank', requireAuth, bankRoutes);
router.use('/muggings', requireAuth, muggingsRoutes);
router.use('/ledger', requireAuth, ledgerRoutes);
router.use('/vault', requireAuth, vaultRoutes);
router.use('/cayman', requireAuth, caymanRoutes);
router.use('/analytics', requireAuth, analyticsRoutes);
router.use('/expenses', requireAuth, expensesRoutes);
router.use('/war', requireAuth, warRoutes);
router.use('/addiction', requireAuth, addictionRoutes);
router.use('/transfers', requireAuth, transfersRoutes);
router.use('/logs', requireAuth, logsRoutes);
router.use('/settings', requireAuth, settingsRoutes);
router.use('/properties', requireAuth, propertiesRoutes);
router.use('/budget', requireAuth, budgetRoutes);
router.use('/inventory', requireAuth, inventoryRoutes);

module.exports = router;
