const vaultRepo = require('../repositories/vault.repository');

class VaultService {
  static async getVaultOverview({ userId, limit = 50 }) {
    const logs = await vaultRepo.getVaultLogs({ userId, limit });
    const summary = await vaultRepo.getVaultSummary(userId);

    return {
      summary,
      transactions: logs
    };
  }
}

module.exports = VaultService;
