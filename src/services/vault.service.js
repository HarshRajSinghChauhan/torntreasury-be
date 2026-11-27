const vaultRepo = require('../repositories/vault.repository');

class VaultService {
  static async getVaultOverview(options = {}) {
    const logs = await vaultRepo.getVaultLogs(options);
    const summary = await vaultRepo.getVaultSummary();

    return {
      summary,
      transactions: logs
    };
  }
}

module.exports = VaultService;
