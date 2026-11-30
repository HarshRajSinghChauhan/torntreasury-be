const express = require('express');
const router = express.Router();
const caymanController = require('../controllers/cayman.controller');

router.get('/', caymanController.getCayman);

module.exports = router;
