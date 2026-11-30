const caymanRepo = require('../repositories/cayman.repository');

class CaymanService {
  static async getCaymanOverview(options = {}) {
    await caymanRepo.backfillFromArchivedLogs();
    const logs = await caymanRepo.getCaymanLogs(options);
    const summary = await caymanRepo.getCaymanSummary();

    return {
      summary,
      transactions: logs
    };
  }
}

module.exports = CaymanService;
