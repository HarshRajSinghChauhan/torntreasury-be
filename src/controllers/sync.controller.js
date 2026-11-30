const syncService = require('../services/sync.service');
const tornApiService = require('../services/tornApi.service');

async function triggerSync(req, res, next) {
  try {
    // If called via authenticated user JWT, sync only that user; if cron secret, sync all active users
    if (req.user && req.user.id) {
      const result = await syncService.syncUser(req.user.id);
      const rateLimit = tornApiService.getRateLimitStatus(req.user.id);
      return res.json({
        success: true,
        data: {
          ...result,
          rate_limit: rateLimit
        }
      });
    }

    const batchResult = await syncService.syncAll();
    return res.json({
      success: true,
      data: batchResult
    });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  triggerSync
};
