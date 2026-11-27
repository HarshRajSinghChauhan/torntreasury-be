const bankRepo = require('../repositories/bank.repository');

class BankService {
  static async getActiveInvestment() {
    const inv = await bankRepo.getActiveInvestment();
    if (!inv) return null;

    const now = Math.floor(Date.now() / 1000);
    const started = parseInt(inv.started_timestamp, 10);
    const maturity = parseInt(inv.maturity_timestamp, 10);
    const durationSec = Math.max(1, maturity - started);
    const elapsedSec = Math.max(0, Math.min(now - started, durationSec));
    const remainingSec = Math.max(0, maturity - now);

    const principal = parseFloat(inv.principal);
    const expectedProfit = parseFloat(inv.expected_profit);
    const interestRate = parseFloat(inv.interest_rate);

    // Dynamic accrued profit calculation to the current second
    const progressRatio = elapsedSec / durationSec;
    const accruedProfit = expectedProfit * progressRatio;
    const progressPercent = Math.min(100, Math.max(0, progressRatio * 100));

    // Remaining human readable format
    const days = Math.floor(remainingSec / 86400);
    const hours = Math.floor((remainingSec % 86400) / 3600);
    const minutes = Math.floor((remainingSec % 3600) / 60);

    return {
      ...inv,
      principal,
      expected_profit: expectedProfit,
      interest_rate: interestRate,
      accrued_profit: Math.round(accruedProfit * 100) / 100,
      total_at_maturity: principal + expectedProfit,
      current_estimated_total: principal + accruedProfit,
      progress_percent: parseFloat(progressPercent.toFixed(2)),
      remaining_seconds: remainingSec,
      remaining_formatted: `${days}d ${hours}h ${minutes}m`,
      is_matured: remainingSec === 0
    };
  }

  static async getHistory(limit = 20) {
    return await bankRepo.getInvestmentHistory(limit);
  }
}

module.exports = BankService;
