const express = require('express');
const router = express.Router();
const muggingsController = require('../controllers/muggings.controller');

router.get('/', muggingsController.getMuggings);

module.exports = router;
