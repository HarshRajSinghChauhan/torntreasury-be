const syncService = require('../services/sync.service');
const tornApiService = require('../services/tornApi.service');

async function triggerSync(req, res, next) {
  try {
    const result = await syncService.syncAll();
    const rateLimit = tornApiService.getRateLimitStatus();
    res.json({
      success: true,
      data: {
        ...result,
        rate_limit: rateLimit
      }
    });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  triggerSync
};
