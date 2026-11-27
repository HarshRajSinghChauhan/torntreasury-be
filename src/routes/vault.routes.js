const express = require('express');
const router = express.Router();
const vaultController = require('../controllers/vault.controller');

router.get('/', vaultController.getVault);
router.post('/balance', vaultController.setBalance);

module.exports = router;
