const express = require('express');
const router = express.Router();
const budgetController = require('../controllers/budget.controller');

router.get('/', budgetController.getOverview);
router.put('/settings', budgetController.updateSettings);
router.post('/items', budgetController.addItem);
router.put('/items/:id', budgetController.updateItem);
router.delete('/items/:id', budgetController.deleteItem);
router.post('/refresh-rates', budgetController.refreshRates);

module.exports = router;
