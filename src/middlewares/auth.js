const env = require('../config/env');

/**
 * Personal security middleware.
 * Enforces authentication via the 'x-api-secret' HTTP header.
 */
function authMiddleware(req, res, next) {
  // Allow health endpoint and preflight CORS requests without auth
  if (req.path === '/health' || req.method === 'OPTIONS') {
    return next();
  }

  const clientSecret = req.headers['x-api-secret'] || req.query.secret;

  if (!clientSecret || clientSecret !== env.APP_SECRET) {
    return res.status(401).json({
      success: false,
      error: 'Unauthorized: Invalid or missing x-api-secret header'
    });
  }

  next();
}

module.exports = authMiddleware;
