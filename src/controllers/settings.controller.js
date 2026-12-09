const db = require('../config/db');
const syncService = require('../services/sync.service');
const tornApiService = require('../services/tornApi.service');
const authController = require('./auth.controller');

class SettingsController {
  /**
   * Get status of the authenticated user's Torn API Key configuration & rate limit.
   */
  static async getKeyStatus(req, res, next) {
    try {
      const user = req.user;
      const rateLimit = tornApiService.getRateLimitStatus(user.id);

      res.json({
        success: true,
        data: {
          is_configured: user.is_configured,
          mode: user.is_configured ? 'live' : 'unconfigured',
          masked_key: user.masked_key,
          rate_limit: rateLimit
        }
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * Get current rate limit stats for the authenticated user.
   */
  static async getRateLimit(req, res, next) {
    try {
      const rateLimit = tornApiService.getRateLimitStatus(req.user.id);
      res.json({
        success: true,
        data: rateLimit
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * Delegate key update/replace to AuthController.updateTornKey for the logged-in user.
   */
  static async updateKey(req, res, next) {
    return authController.updateTornKey(req, res, next);
  }

  /**
   * Clear sample demo rows strictly for the authenticated user.
   */
  static async clearDemo(req, res, next) {
    try {
      const userId = req.user.id;
      await db.query(`DELETE FROM muggings WHERE user_id = $1 AND log_id LIKE 'mug_%'`, [userId]);
      await db.query(`DELETE FROM faction_vault_logs WHERE user_id = $1 AND log_id LIKE 'vault_%'`, [userId]);
      await db.query(`DELETE FROM archived_logs WHERE user_id = $1 AND log_id LIKE 'log_%'`, [userId]);
      await db.query(`DELETE FROM player_transfer_comments WHERE user_id = $1 AND log_id LIKE 'log_%'`, [userId]).catch(() => {});
      await db.query(`DELETE FROM inventory_items WHERE user_id = $1`, [userId]);

      const syncResult = await syncService.syncUser(userId);
      res.json({
        success: true,
        data: {
          message: 'Sample demo data cleared successfully for your account.',
          sync_result: syncResult,
          rate_limit: tornApiService.getRateLimitStatus(userId)
        }
      });
    } catch (err) {
      next(err);
    }
  }
}

module.exports = SettingsController;
