const fs = require('fs');
const path = require('path');
const env = require('../config/env');
const db = require('../config/db');
const syncService = require('../services/sync.service');
const tornApiService = require('../services/tornApi.service');

class SettingsController {
  /**
   * Get status of the Torn API Key configuration & current rate limit.
   */
  static async getKeyStatus(req, res, next) {
    try {
      const isConfigured = Boolean(
        env.TORN_API_KEY &&
        env.TORN_API_KEY !== 'DEMO_KEY_REPLACE_WITH_YOUR_KEY' &&
        env.TORN_API_KEY !== 'YOUR_TORN_FULL_ACCESS_KEY'
      );

      const maskedKey = isConfigured
        ? `${env.TORN_API_KEY.slice(0, 4)}••••••••${env.TORN_API_KEY.slice(-4)}`
        : null;

      const rateLimit = tornApiService.getRateLimitStatus();

      res.json({
        success: true,
        data: {
          is_configured: isConfigured,
          mode: isConfigured ? 'live' : 'demo',
          masked_key: maskedKey,
          rate_limit: rateLimit
        }
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * Get current rate limit stats (calls in last 60 seconds).
   */
  static async getRateLimit(req, res, next) {
    try {
      const rateLimit = tornApiService.getRateLimitStatus();
      res.json({
        success: true,
        data: rateLimit
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * Update the Torn API Key.
   * Validates key against Torn API and persists to .env file if available.
   */
  static async updateKey(req, res, next) {
    try {
      const { apiKey, clearDemo } = req.body;

      if (!apiKey || typeof apiKey !== 'string' || apiKey.trim().length < 10) {
        return res.status(400).json({
          success: false,
          error: 'Please provide a valid Torn API Key (at least 16 alphanumeric characters).'
        });
      }

      const cleanKey = apiKey.trim();

      // Test the key against Torn API
      tornApiService.recordApiCall();
      const testUrl = `https://api.torn.com/key/?selections=info&key=${cleanKey}`;
      const tornRes = await fetch(testUrl, {
        headers: { 'User-Agent': 'TornTreasury/1.0' }
      });

      if (!tornRes.ok) {
        return res.status(400).json({
          success: false,
          error: `Torn API returned HTTP status ${tornRes.status}. Please check your key.`
        });
      }

      const tornJson = await tornRes.json();
      if (tornJson.error) {
        return res.status(400).json({
          success: false,
          error: `Torn API Error: ${tornJson.error.error} (Code ${tornJson.error.code})`
        });
      }

      // Update runtime environment
      env.TORN_API_KEY = cleanKey;
      process.env.TORN_API_KEY = cleanKey;

      // Persist to .env file if it exists locally
      const envPath = path.resolve(__dirname, '../../.env');
      if (fs.existsSync(envPath)) {
        let envContent = fs.readFileSync(envPath, 'utf8');
        if (envContent.includes('TORN_API_KEY=')) {
          envContent = envContent.replace(/TORN_API_KEY=.*/g, `TORN_API_KEY=${cleanKey}`);
        } else {
          envContent += `\nTORN_API_KEY=${cleanKey}\n`;
        }
        fs.writeFileSync(envPath, envContent, 'utf8');
      }

      // If user requested to clear sample demo data
      if (clearDemo) {
        await SettingsController.clearDemoDataInternal();
      }

      // Trigger immediate initial live sync
      const syncResult = await syncService.syncAll();

      res.json({
        success: true,
        data: {
          message: 'Torn API Key validated and updated successfully!',
          key_info: tornJson,
          sync_result: syncResult,
          rate_limit: tornApiService.getRateLimitStatus()
        }
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * Internal helper to wipe sample demo rows.
   */
  static async clearDemoDataInternal() {
    console.log('🧹 Clearing initial seed/demo data from tables...');
    await db.query(`DELETE FROM muggings WHERE log_id LIKE 'mug_%'`);
    await db.query(`DELETE FROM faction_vault_logs WHERE log_id LIKE 'vault_%'`);
    await db.query(`DELETE FROM archived_logs WHERE log_id LIKE 'log_%'`);
    await db.query(`DELETE FROM asset_snapshots WHERE id IN (SELECT id FROM asset_snapshots ORDER BY timestamp ASC LIMIT 3)`);
    await db.query(`TRUNCATE TABLE inventory_items RESTART IDENTITY CASCADE`);
    await db.query(`DELETE FROM bank_investments WHERE principal = 2000000000 AND interest_rate = 18.25`);
  }

  /**
   * Clear sample demo data endpoint.
   */
  static async clearDemo(req, res, next) {
    try {
      await SettingsController.clearDemoDataInternal();
      const syncResult = await syncService.syncAll();
      res.json({
        success: true,
        data: {
          message: 'Sample demo data cleared successfully.',
          sync_result: syncResult,
          rate_limit: tornApiService.getRateLimitStatus()
        }
      });
    } catch (err) {
      next(err);
    }
  }
}

module.exports = SettingsController;
