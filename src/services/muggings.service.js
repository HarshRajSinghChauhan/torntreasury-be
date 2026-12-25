const muggingsRepo = require('../repositories/muggings.repository');
const { DEFAULT_LIMIT } = require('../utils/pagination');

class MuggingsService {
  static async getMuggingsOverview({ userId, page = 1, limit = DEFAULT_LIMIT, isIncoming = null }) {
    const [{ rows: list, pagination }, summary] = await Promise.all([
      muggingsRepo.getMuggings({ userId, page, limit, isIncoming }),
      muggingsRepo.getMuggingsSummary(userId)
    ]);

    return {
      summary,
      casualties: list,
      pagination
    };
  }
}

module.exports = MuggingsService;
