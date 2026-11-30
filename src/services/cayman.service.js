const caymanRepo = require('../repositories/cayman.repository');

class CaymanService {
  static async getCaymanOverview({ userId, limit = 50 }) {
    await caymanRepo.backfillFromArchivedLogs(userId);
    const logs = await caymanRepo.getCaymanLogs({ userId, limit });
    const summary = await caymanRepo.getCaymanSummary(userId);

    return {
      summary,
      transactions: logs
    };
  }
}

module.exports = CaymanService;
