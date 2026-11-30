/**
 * Tracks Torn API rate limit per user (rolling 60-second window, max 100 requests per key).
 */
class RateLimitTracker {
  static userBuckets = new Map();

  static getBucket(scope = 'global') {
    const key = scope || 'global';
    if (!this.userBuckets.has(key)) {
      this.userBuckets.set(key, {
        calls: [],
        lastHeaderLimit: 100,
        lastHeaderRemaining: null
      });
    }
    return this.userBuckets.get(key);
  }

  static recordCall(headers = null, scope = 'global') {
    const bucket = this.getBucket(scope);
    const now = Date.now();
    bucket.calls.push(now);
    this.cleanOldCalls(bucket);

    if (headers) {
      const limit = headers.get ? headers.get('x-ratelimit-limit') : headers['x-ratelimit-limit'];
      const remaining = headers.get ? headers.get('x-ratelimit-remaining') : headers['x-ratelimit-remaining'];
      if (limit) bucket.lastHeaderLimit = parseInt(limit, 10);
      if (remaining !== undefined && remaining !== null) {
        bucket.lastHeaderRemaining = parseInt(remaining, 10);
      }
    }
  }

  static cleanOldCalls(bucket) {
    const oneMinuteAgo = Date.now() - 60000;
    bucket.calls = bucket.calls.filter(t => t > oneMinuteAgo);
  }

  static getStatus(scope = 'global') {
    const bucket = this.getBucket(scope);
    this.cleanOldCalls(bucket);
    const used = bucket.calls.length;
    const limit = bucket.lastHeaderLimit || 100;
    const remaining = bucket.lastHeaderRemaining !== null
      ? Math.min(bucket.lastHeaderRemaining, Math.max(0, limit - used))
      : Math.max(0, limit - used);

    const oldest = bucket.calls[0] || null;
    const resetInSeconds = oldest ? Math.max(1, Math.ceil((oldest + 60000 - Date.now()) / 1000)) : 0;

    return {
      used,
      limit,
      remaining,
      reset_in_seconds: resetInSeconds
    };
  }
}

class TornApiService {
  static getRateLimitStatus(userId = 'global') {
    return RateLimitTracker.getStatus(userId);
  }

  static recordApiCall(headers = null, userId = 'global') {
    RateLimitTracker.recordCall(headers, userId);
  }

  /**
   * Fetches all logs since fromTimestamp (inclusive), paginating backwards if >100 actions occurred.
   */
  static async fetchLogsSince(apiKey, fromTimestamp = null, userId = 'global', maxPages = 5) {
    if (!apiKey) return {};

    const collectedLogs = {};
    const now = Math.floor(Date.now() / 1000);
    let currentTo = now;
    let page = 0;

    while (page < maxPages) {
      page++;
      RateLimitTracker.recordCall(null, userId);

      let url = `https://api.torn.com/user/?selections=log&to=${currentTo}&key=${apiKey}`;
      if (fromTimestamp) {
        url += `&from=${fromTimestamp}`;
      }

      const res = await fetch(url, { headers: { 'User-Agent': 'TornTreasury/1.0' } });
      RateLimitTracker.recordCall(res.headers, userId);
      const json = await res.json();
      if (json.error) {
        console.error(`Error fetching logs since ${fromTimestamp} for user ${userId}: ${json.error.error}`);
        break;
      }

      const logs = json.log || {};
      const entries = Object.entries(logs);
      if (entries.length === 0) break;

      let minTs = Infinity;
      let newCount = 0;

      for (const [id, entry] of entries) {
        if (!collectedLogs[id]) {
          collectedLogs[id] = entry;
          newCount++;
        }
        if (entry.timestamp < minTs) minTs = entry.timestamp;
      }

      if (entries.length < 100) break;
      if (fromTimestamp && minTs <= fromTimestamp) break;
      if (newCount === 0) break;

      currentTo = minTs - 1;
      await new Promise(r => setTimeout(r, 400));
    }

    return collectedLogs;
  }

  /**
   * Fetches user financial, net worth, log, and attack data from Torn API using the user's API key.
   */
  static async fetchUserData(apiKey, fromTimestamp = null, userId = 'global') {
    if (!apiKey || apiKey === 'DEMO_KEY_REPLACE_WITH_YOUR_KEY' || apiKey === 'YOUR_TORN_FULL_ACCESS_KEY') {
      return {
        isMock: true,
        message: 'No active Torn API Key configured for this account.',
        data: null
      };
    }

    try {
      RateLimitTracker.recordCall(null, userId);
      RateLimitTracker.recordCall(null, userId);

      const [moneyRes, attacksRes] = await Promise.all([
        fetch(`https://api.torn.com/user/?selections=money,networth,basic&key=${apiKey}`, {
          headers: { 'User-Agent': 'TornTreasury/1.0' }
        }),
        fetch(`https://api.torn.com/user/?selections=attacks&key=${apiKey}`, {
          headers: { 'User-Agent': 'TornTreasury/1.0' }
        })
      ]);

      RateLimitTracker.recordCall(moneyRes.headers, userId);

      const [moneyData, attacksData] = await Promise.all([
        moneyRes.json(),
        attacksRes.json()
      ]);

      if (moneyData.error) {
        throw new Error(`Torn API Error code ${moneyData.error.code}: ${moneyData.error.error}`);
      }

      const logData = await this.fetchLogsSince(apiKey, fromTimestamp, userId);

      const combined = {
        ...moneyData,
        attacks: attacksData.attacks || {},
        log: logData || {},
        player_id: moneyData.player_id
      };

      return {
        isMock: false,
        data: combined
      };
    } catch (err) {
      console.error(`Failed to fetch from Torn API for user ${userId}:`, err.message);
      throw err;
    }
  }
}

module.exports = TornApiService;
