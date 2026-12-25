const vaultRepo = require('../repositories/vault.repository');
const { DEFAULT_LIMIT } = require('../utils/pagination');

class VaultService {
  static async getVaultOverview({ userId, page = 1, limit = DEFAULT_LIMIT }) {
    const [{ rows: logs, pagination }, summary] = await Promise.all([
      vaultRepo.getVaultLogs({ userId, page, limit }),
      vaultRepo.getVaultSummary(userId)
    ]);

    return {
      summary,
      transactions: logs,
      pagination
    };
  }
}

module.exports = VaultService;
