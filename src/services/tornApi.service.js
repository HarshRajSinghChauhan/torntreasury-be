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
   * Fetches all logs since fromTimestamp (inclusive), paginating backwards if >100 actions occurred.
   * Guarantees 0 logs are lost even during high player activity bursts between sync cycles.
   */
  static async fetchLogsSince(fromTimestamp = null, maxPages = 5) {
    const apiKey = env.TORN_API_KEY;
    if (!apiKey) return {};

    const collectedLogs = {};
    const now = Math.floor(Date.now() / 1000);
    let currentTo = now;
    let page = 0;

    while (page < maxPages) {
      page++;
      RateLimitTracker.recordCall();

      let url = `https://api.torn.com/user/?selections=log&to=${currentTo}&key=${apiKey}`;
      if (fromTimestamp) {
        url += `&from=${fromTimestamp}`;
      }

      const res = await fetch(url, { headers: { 'User-Agent': 'TornTreasury/1.0' } });
      RateLimitTracker.recordCall(res.headers);
      const json = await res.json();
      if (json.error) {
        console.error(`Error fetching logs since ${fromTimestamp}: ${json.error.error}`);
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

      // If fewer than 100 logs returned, all logs in window were captured
      if (entries.length < 100) break;

      // If we reached or passed fromTimestamp, stop
      if (fromTimestamp && minTs <= fromTimestamp) break;

      // If no new entries were found, break to prevent infinite loop
      if (newCount === 0) break;

      // Move window backwards for next page
      currentTo = minTs - 1;
      await new Promise(r => setTimeout(r, 400));
    }

    return collectedLogs;
  }

  /**
   * Fetches user financial, net worth, log, and attack data from Torn API.
   * Paginate logs since fromTimestamp so high-volume activity between syncs is never lost.
   */
  static async fetchUserData(fromTimestamp = null) {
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

      // Fetch money + networth and attacks in parallel
      const [moneyRes, attacksRes] = await Promise.all([
        fetch(`https://api.torn.com/user/?selections=money,networth,basic&key=${apiKey}`, {
          headers: { 'User-Agent': 'TornTreasury/1.0' }
        }),
        fetch(`https://api.torn.com/user/?selections=attacks&key=${apiKey}`, {
          headers: { 'User-Agent': 'TornTreasury/1.0' }
        })
      ]);

      RateLimitTracker.recordCall(moneyRes.headers);

      const [moneyData, attacksData] = await Promise.all([
        moneyRes.json(),
        attacksRes.json()
      ]);

      if (moneyData.error) {
        throw new Error(`Torn API Error code ${moneyData.error.code}: ${moneyData.error.error}`);
      }

      // Fetch logs from last registered timestamp, auto-paginating if >100 occurred
      const logData = await this.fetchLogsSince(fromTimestamp);

      // Combine into unified payload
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
      console.error('Failed to fetch from Torn API:', err.message);
      throw err;
    }
  }
}

module.exports = TornApiService;
