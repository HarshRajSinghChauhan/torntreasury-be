const bankRepo = require('../repositories/bank.repository');

class BankService {
  static async getActiveInvestment(userId) {
    const inv = await bankRepo.getActiveInvestment(userId);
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

    const progressRatio = elapsedSec / durationSec;
    const accruedProfit = expectedProfit * progressRatio;
    const progressPercent = Math.min(100, Math.max(0, progressRatio * 100));

    const days = Math.floor(remainingSec / 86400);
    const hours = Math.floor((remainingSec % 86400) / 3600);
    const minutes = Math.floor((remainingSec % 3600) / 60);

    const totalAtMaturity = Math.round((principal + expectedProfit) * 100) / 100;
    const currentEstimatedTotal = Math.round((principal + accruedProfit) * 100) / 100;

    return {
      ...inv,
      principal,
      expected_profit: expectedProfit,
      interest_rate: interestRate,
      accrued_profit: Math.round(accruedProfit * 100) / 100,
      total_at_maturity: totalAtMaturity,
      current_estimated_total: currentEstimatedTotal,
      progress_percent: parseFloat(progressPercent.toFixed(2)),
      remaining_seconds: remainingSec,
      remaining_formatted: `${days}d ${hours}h ${minutes}m`,
      is_matured: remainingSec === 0
    };
  }

  /**
   * Reconciles Torn City Bank live state against exact Bank invest (5450) / withdraw (5451) logs.
   * Torn's city_bank.amount & networth.bank return the matured payout (worth), not the deposited principal.
   */
  static async reconcileInvestmentFromSync(userId, cityBankAmount, cityBankTimeLeft, now, { logsChanged = false } = {}) {
    const existingActive = await bankRepo.getActiveInvestment(userId);

    if (!cityBankAmount || cityBankAmount <= 0) {
      if (existingActive) {
        await bankRepo.closeActiveInvestments(userId, now);
      }
      return null;
    }

    const estimatedMaturity = now + cityBankTimeLeft;

    // Fast path: if existing active record already matches live Torn state and no new logs arrived, skip extra queries/writes
    if (existingActive && !logsChanged) {
      const existingMaturity = parseInt(existingActive.maturity_timestamp, 10);
      const existingWorth = parseFloat(existingActive.principal) + parseFloat(existingActive.expected_profit);
      const worthMatches = Math.abs(Math.round(existingWorth) - Math.round(cityBankAmount)) <= 5;
      const maturityMatches = Math.abs(existingMaturity - estimatedMaturity) <= 180 ||
        (cityBankTimeLeft === 0 && existingMaturity <= now + 60);

      if (worthMatches && maturityMatches) {
        return existingActive;
      }
    }

    const bankLogs = await bankRepo.getRecentBankLogs(userId);
    const latestInvestLog = bankLogs.find((r) => parseInt(r.log_code, 10) === 5450);
    const latestWithdrawLog = bankLogs.find((r) => parseInt(r.log_code, 10) === 5451);

    if (latestInvestLog) {
      const investTs = parseInt(latestInvestLog.timestamp, 10);
      const withdrawAfterInvest = latestWithdrawLog && parseInt(latestWithdrawLog.timestamp, 10) > investTs;
      const data = typeof latestInvestLog.data_payload === 'string'
        ? JSON.parse(latestInvestLog.data_payload)
        : (latestInvestLog.data_payload || {});

      const loggedPrincipal = parseFloat(data.amount || 0);
      const loggedWorth = parseFloat(data.worth || 0);
      const loggedPercent = parseFloat(data.percent || 0);
      const durationSec = parseInt(data.duration, 10) || 604800;
      const maturityTs = investTs + durationSec;

      const worthMatches = loggedWorth > 0 && Math.abs(Math.round(loggedWorth) - Math.round(cityBankAmount)) <= 5;
      const maturityMatches = Math.abs(maturityTs - estimatedMaturity) <= 180;

      if (!withdrawAfterInvest && loggedPrincipal > 0 && (worthMatches || maturityMatches)) {
        const durationDays = Math.max(1, Math.round(durationSec / 86400));
        const payout = cityBankAmount > loggedPrincipal ? cityBankAmount : Math.round(loggedWorth);
        const expectedProfit = Math.max(0, Math.round((payout - loggedPrincipal) * 100) / 100);
        const interestRate = loggedPercent > 0
          ? loggedPercent
          : Math.round(((expectedProfit / loggedPrincipal) * 100) * 1000) / 1000;

        if (
          existingActive &&
          parseInt(existingActive.started_timestamp, 10) === investTs &&
          parseInt(existingActive.maturity_timestamp, 10) === maturityTs &&
          parseFloat(existingActive.principal) === loggedPrincipal &&
          parseFloat(existingActive.expected_profit) === expectedProfit
        ) {
          return existingActive;
        }

        return await bankRepo.saveBankInvestment(userId, {
          started_timestamp: investTs,
          maturity_timestamp: maturityTs,
          duration_days: durationDays,
          principal: loggedPrincipal,
          interest_rate: interestRate,
          expected_profit: expectedProfit,
          status: 'active',
          now
        });
      }
    }

    // Fallback when no matching 5450 Bank invest log is archived: treat cityBankAmount as matured worth
    if (existingActive) {
      const existingMaturity = parseInt(existingActive.maturity_timestamp, 10);
      const existingWorth = parseFloat(existingActive.principal) + parseFloat(existingActive.expected_profit);
      const sameTerm = Math.abs(existingMaturity - estimatedMaturity) <= 300 ||
        (cityBankTimeLeft === 0 && Math.abs(Math.round(existingWorth) - Math.round(cityBankAmount)) <= 5);

      if (sameTerm) {
        if (Math.abs(existingMaturity - estimatedMaturity) <= 180 || cityBankTimeLeft === 0) {
          return existingActive;
        }
        return await bankRepo.saveBankInvestment(userId, {
          started_timestamp: parseInt(existingActive.started_timestamp, 10),
          maturity_timestamp: estimatedMaturity,
          duration_days: parseInt(existingActive.duration_days, 10),
          principal: parseFloat(existingActive.principal),
          interest_rate: parseFloat(existingActive.interest_rate),
          expected_profit: parseFloat(existingActive.expected_profit),
          status: 'active',
          now
        });
      }
    }

    const durationDays = cityBankTimeLeft > 30 * 86400 ? 90 : (cityBankTimeLeft > 14 * 86400 ? 30 : (cityBankTimeLeft > 7 * 86400 ? 14 : 7));
    const interestRate = durationDays >= 90 ? 18.25 : (durationDays >= 30 ? 6.5 : (durationDays >= 14 ? 2.5 : 1.2));
    const principal = Math.round(cityBankAmount / (1 + interestRate / 100));
    const expectedProfit = Math.max(0, cityBankAmount - principal);

    return await bankRepo.saveBankInvestment(userId, {
      started_timestamp: estimatedMaturity - (durationDays * 86400),
      maturity_timestamp: estimatedMaturity,
      duration_days: durationDays,
      principal,
      interest_rate: interestRate,
      expected_profit: expectedProfit,
      status: 'active',
      now
    });
  }

  static async getHistory(userId, page = 1, limit = 10) {
    return await bankRepo.getInvestmentHistoryPaginated(userId, page, limit);
  }
}

module.exports = BankService;
