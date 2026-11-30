const express = require('express');
const router = express.Router();
const authController = require('../controllers/auth.controller');
const { requireAuth } = require('../middlewares/auth');

// Public auth endpoints
router.post('/signup', authController.signup);
router.post('/login', authController.login);

// Protected account endpoints
router.get('/me', requireAuth, authController.me);
router.put('/torn-key', requireAuth, authController.updateTornKey);
router.post('/torn-key', requireAuth, authController.updateTornKey);

module.exports = router;
