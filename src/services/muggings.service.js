const muggingsRepo = require('../repositories/muggings.repository');

class MuggingsService {
  static async getMuggingsOverview(options = {}) {
    const list = await muggingsRepo.getMuggings(options);
    const summary = await muggingsRepo.getMuggingsSummary();

    return {
      summary,
      casualties: list
    };
  }
}

module.exports = MuggingsService;
