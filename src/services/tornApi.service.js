const env = require('../config/env');

/**
 * Tracks Torn API rate limit (rolling 60-second window, max 100 requests).
 */
class RateLimitTracker {
  static calls = []; // timestamps in milliseconds
  static lastHeaderLimit = 100;
  static lastHeaderRemaining = null;

  static recordCall(headers = null) {
    const now = Date.now();
    this.calls.push(now);
    this.cleanOldCalls();

    if (headers) {
      const limit = headers.get ? headers.get('x-ratelimit-limit') : headers['x-ratelimit-limit'];
      const remaining = headers.get ? headers.get('x-ratelimit-remaining') : headers['x-ratelimit-remaining'];
      if (limit) this.lastHeaderLimit = parseInt(limit, 10);
      if (remaining) this.lastHeaderRemaining = parseInt(remaining, 10);
    }
  }

  static cleanOldCalls() {
    const oneMinuteAgo = Date.now() - 60000;
    this.calls = this.calls.filter(t => t > oneMinuteAgo);
  }

  static getStatus() {
    this.cleanOldCalls();
    const used = this.calls.length;
    const limit = this.lastHeaderLimit || 100;
    const remaining = this.lastHeaderRemaining !== null
      ? Math.min(this.lastHeaderRemaining, Math.max(0, limit - used))
      : Math.max(0, limit - used);

    const oldest = this.calls[0] || null;
    const resetInSeconds = oldest ? Math.max(1, Math.ceil((oldest + 60000 - Date.now()) / 1000)) : 0;

    return {
      used,
      limit,
      remaining,
      reset_in_seconds: resetInSeconds
    };
  }
}

/**
 * Service to interact with the official Torn City API.
 */
class TornApiService {
  static getRateLimitStatus() {
    return RateLimitTracker.getStatus();
  }

  static recordApiCall(headers = null) {
    RateLimitTracker.recordCall(headers);
  }

  /**
   * Fetches user financial, net worth, log, and attack data from Torn API.
   * Split into clean parallel queries so payloads don't get truncated.
   */
  static async fetchUserData() {
    const apiKey = env.TORN_API_KEY;

    if (!apiKey || apiKey === 'DEMO_KEY_REPLACE_WITH_YOUR_KEY' || apiKey === 'YOUR_TORN_FULL_ACCESS_KEY') {
      RateLimitTracker.recordCall();
      return {
        isMock: true,
        message: 'No active Torn API Key configured in backend .env. Operating in demo/mock mode.',
        data: null
      };
    }

    try {
      RateLimitTracker.recordCall();
      RateLimitTracker.recordCall();
      RateLimitTracker.recordCall();

      // Fetch money + networth, attacks, and log in parallel
      const [moneyRes, attacksRes, logRes] = await Promise.all([
        fetch(`https://api.torn.com/user/?selections=money,networth,basic&key=${apiKey}`, {
          headers: { 'User-Agent': 'TornTreasury/1.0' }
        }),
        fetch(`https://api.torn.com/user/?selections=attacks&key=${apiKey}`, {
          headers: { 'User-Agent': 'TornTreasury/1.0' }
        }),
        fetch(`https://api.torn.com/user/?selections=log&key=${apiKey}`, {
          headers: { 'User-Agent': 'TornTreasury/1.0' }
        })
      ]);

      RateLimitTracker.recordCall(moneyRes.headers);

      const [moneyData, attacksData, logData] = await Promise.all([
        moneyRes.json(),
        attacksRes.json(),
        logRes.json()
      ]);

      if (moneyData.error) {
        throw new Error(`Torn API Error code ${moneyData.error.code}: ${moneyData.error.error}`);
      }

      // Combine into unified payload
      const combined = {
        ...moneyData,
        attacks: attacksData.attacks || {},
        log: logData.log || {},
        player_id: moneyData.player_id
      };

      return {
        isMock: false,
        data: combined
      };
    } catch (err) {
      console.error('Failed to fetch from Torn API:', err.message);
      throw err;
    }
  }
}

module.exports = TornApiService;
