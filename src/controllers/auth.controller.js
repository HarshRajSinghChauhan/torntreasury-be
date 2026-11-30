const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const env = require('../config/env');
const db = require('../config/db');
const usersRepo = require('../repositories/users.repository');
const syncService = require('../services/sync.service');
const tornApiService = require('../services/tornApi.service');

const BCRYPT_ROUNDS = 10;

function signAuthToken(user) {
  return jwt.sign(
    {
      userId: user.id,
      email: user.email,
      role: user.role
    },
    env.JWT_SECRET,
    { expiresIn: env.JWT_EXPIRES_IN }
  );
}

async function validateTornKeyRemote(cleanKey, userId = 'global') {
  tornApiService.recordApiCall(null, userId);
  const testUrl = `https://api.torn.com/key/?selections=info&key=${cleanKey}`;
  const tornRes = await fetch(testUrl, {
    headers: { 'User-Agent': 'TornTreasury/1.0' }
  });

  if (!tornRes.ok) {
    throw new Error(`Torn API returned HTTP status ${tornRes.status}. Please check your key.`);
  }

  const tornJson = await tornRes.json();
  if (tornJson.error) {
    throw new Error(`Torn API Error: ${tornJson.error.error} (Code ${tornJson.error.code})`);
  }

  return tornJson;
}

class AuthController {
  /**
   * POST /api/auth/signup
   */
  static async signup(req, res, next) {
    try {
      const { email, password, tornApiKey } = req.body;

      if (!email || typeof email !== 'string' || !email.includes('@')) {
        return res.status(400).json({
          success: false,
          error: 'Please provide a valid email address.'
        });
      }

      if (!password || typeof password !== 'string' || password.length < 6) {
        return res.status(400).json({
          success: false,
          error: 'Password must be at least 6 characters long.'
        });
      }

      const existing = await usersRepo.findByEmail(email);
      if (existing) {
        return res.status(409).json({
          success: false,
          error: 'An account with this email already exists.'
        });
      }

      let cleanKey = null;
      if (tornApiKey && typeof tornApiKey === 'string' && tornApiKey.trim().length > 0) {
        cleanKey = tornApiKey.trim();
        if (cleanKey.length < 10) {
          return res.status(400).json({
            success: false,
            error: 'Provided Torn API Key appears invalid.'
          });
        }
        try {
          await validateTornKeyRemote(cleanKey);
        } catch (keyErr) {
          return res.status(400).json({
            success: false,
            error: keyErr.message
          });
        }
      }

      const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
      const userRow = await usersRepo.createUser({
        email,
        passwordHash,
        tornApiKey: cleanKey,
        role: 'user'
      });

      let syncResult = null;
      if (cleanKey) {
        try {
          syncResult = await syncService.syncUser(userRow.id);
        } catch (syncErr) {
          console.error(`Initial signup sync error for ${userRow.email}:`, syncErr.message);
        }
      }

      const token = signAuthToken(userRow);
      const sanitizedUser = usersRepo.sanitizeUser(userRow);

      res.status(201).json({
        success: true,
        data: {
          token,
          user: sanitizedUser,
          sync_result: syncResult
        }
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * POST /api/auth/login
   */
  static async login(req, res, next) {
    try {
      const { email, password } = req.body;

      if (!email || !password) {
        return res.status(400).json({
          success: false,
          error: 'Email and password are required.'
        });
      }

      const userRow = await usersRepo.findByEmail(email);
      if (!userRow) {
        return res.status(401).json({
          success: false,
          error: 'Invalid email or password.'
        });
      }

      const isMatch = await bcrypt.compare(password, userRow.password_hash);
      if (!isMatch) {
        return res.status(401).json({
          success: false,
          error: 'Invalid email or password.'
        });
      }

      const token = signAuthToken(userRow);
      const sanitizedUser = usersRepo.sanitizeUser(userRow);

      res.json({
        success: true,
        data: {
          token,
          user: sanitizedUser
        }
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * GET /api/auth/me (protected)
   */
  static async me(req, res, next) {
    try {
      res.json({
        success: true,
        data: {
          user: req.user,
          rate_limit: tornApiService.getRateLimitStatus(req.user.id)
        }
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * PUT/POST /api/auth/torn-key (protected)
   * Validates, encrypts, and updates/replaces the authenticated user's Torn API Key.
   */
  static async updateTornKey(req, res, next) {
    try {
      const { apiKey, tornApiKey, clearDemo } = req.body;
      const candidateKey = apiKey || tornApiKey;

      if (!candidateKey || typeof candidateKey !== 'string' || candidateKey.trim().length < 10) {
        return res.status(400).json({
          success: false,
          error: 'Please provide a valid Torn API Key (at least 10 characters).'
        });
      }

      const cleanKey = candidateKey.trim();

      let keyInfo;
      try {
        keyInfo = await validateTornKeyRemote(cleanKey, req.user.id);
      } catch (keyErr) {
        return res.status(400).json({
          success: false,
          error: keyErr.message
        });
      }

      const updatedUserRow = await usersRepo.updateTornApiKey(req.user.id, cleanKey);

      if (clearDemo) {
        await db.query(`DELETE FROM muggings WHERE user_id = $1 AND log_id LIKE 'mug_%'`, [req.user.id]);
        await db.query(`DELETE FROM faction_vault_logs WHERE user_id = $1 AND log_id LIKE 'vault_%'`, [req.user.id]);
        await db.query(`DELETE FROM archived_logs WHERE user_id = $1 AND log_id LIKE 'log_%'`, [req.user.id]);
        await db.query(`DELETE FROM inventory_items WHERE user_id = $1`, [req.user.id]);
      }

      const syncResult = await syncService.syncUser(req.user.id);
      const sanitizedUser = usersRepo.sanitizeUser(updatedUserRow);

      res.json({
        success: true,
        data: {
          message: 'Torn API Key updated and validated successfully!',
          user: sanitizedUser,
          key_info: keyInfo,
          sync_result: syncResult,
          rate_limit: tornApiService.getRateLimitStatus(req.user.id)
        }
      });
    } catch (err) {
      next(err);
    }
  }
}

module.exports = AuthController;
