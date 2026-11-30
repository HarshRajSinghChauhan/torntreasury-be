const muggingsRepo = require('../repositories/muggings.repository');

class MuggingsService {
  static async getMuggingsOverview({ userId, limit = 50, isIncoming = null }) {
    const list = await muggingsRepo.getMuggings({ userId, limit, isIncoming });
    const summary = await muggingsRepo.getMuggingsSummary(userId);

    return {
      summary,
      casualties: list
    };
  }
}

module.exports = MuggingsService;
