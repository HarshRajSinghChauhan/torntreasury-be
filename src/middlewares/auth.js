const jwt = require('jsonwebtoken');
const env = require('../config/env');
const usersRepo = require('../repositories/users.repository');

function extractBearerToken(req) {
  const authHeader = req.headers.authorization || req.headers.Authorization || '';
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  return null;
}

/**
 * Strict JWT authorization middleware for all multi-user user-scoped endpoints.
 * Verifies Bearer JWT token and loads authenticated user onto req.user.
 */
async function requireAuth(req, res, next) {
  if (req.method === 'OPTIONS') {
    return next();
  }

  const token = extractBearerToken(req);
  if (!token) {
    return res.status(401).json({
      success: false,
      error: 'Unauthorized: Missing Bearer authentication token'
    });
  }

  try {
    const decoded = jwt.verify(token, env.JWT_SECRET);
    const userRow = await usersRepo.findById(decoded.userId);

    if (!userRow) {
      return res.status(401).json({
        success: false,
        error: 'Unauthorized: User account not found'
      });
    }

    req.user = usersRepo.sanitizeUser(userRow);
    next();
  } catch (err) {
    return res.status(401).json({
      success: false,
      error: err.name === 'TokenExpiredError'
        ? 'Unauthorized: Session expired, please log in again'
        : 'Unauthorized: Invalid authentication token'
    });
  }
}

/**
 * Authorization middleware for /api/sync.
 * Allows either an authenticated user JWT (syncs that user) OR x-api-secret (for automated Render cron batch sync).
 */
async function requireSyncAuth(req, res, next) {
  if (req.method === 'OPTIONS') {
    return next();
  }

  const token = extractBearerToken(req);
  if (token) {
    return requireAuth(req, res, next);
  }

  const clientSecret = req.headers['x-api-secret'] || req.query.secret;
  if (clientSecret && clientSecret === env.APP_SECRET) {
    req.isCronSync = true;
    return next();
  }

  return res.status(401).json({
    success: false,
    error: 'Unauthorized: Valid Bearer token or cron secret required'
  });
}

module.exports = requireAuth;
module.exports.requireAuth = requireAuth;
module.exports.requireSyncAuth = requireSyncAuth;
