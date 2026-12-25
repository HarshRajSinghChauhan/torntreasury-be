const caymanRepo = require('../repositories/cayman.repository');
const { DEFAULT_LIMIT } = require('../utils/pagination');

class CaymanService {
  static async getCaymanOverview({ userId, page = 1, limit = DEFAULT_LIMIT }) {
    await caymanRepo.backfillFromArchivedLogs(userId);
    const [{ rows: logs, pagination }, summary] = await Promise.all([
      caymanRepo.getCaymanLogs({ userId, page, limit }),
      caymanRepo.getCaymanSummary(userId)
    ]);

    return {
      summary,
      transactions: logs,
      pagination
    };
  }
}

module.exports = CaymanService;
