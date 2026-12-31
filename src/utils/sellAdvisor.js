const VALID_BANK_TERMS = new Set(['auto', '1w', '2w', '1m', '2m', '3m']);
const VALID_TARGET_ANCHORS = new Set(['30d_median', 'pre_dip_15_30d', '30d_high']);
const VALID_SELL_CHANNELS = new Set(['trade', 'market']);

const DEFAULT_SELL_ADVISOR_PREFS = {
  bank_term: 'auto',
  target_anchor: '30d_median',
  default_recovery_weeks: 8,
  sell_channel: 'trade',
  item_overrides: {}
};

function roundMoney(num) {
  return Math.round(Number(num) || 0);
}

function round1(num) {
  return Math.round((Number(num) || 0) * 10) / 10;
}

function round4(num) {
  return Math.round((Number(num) || 0) * 10000) / 10000;
}

function sanitizeSellAdvisorPrefs(raw = {}, existing = DEFAULT_SELL_ADVISOR_PREFS) {
  const base = existing && typeof existing === 'object' ? existing : DEFAULT_SELL_ADVISOR_PREFS;
  const src = raw && typeof raw === 'object' ? raw : {};

  const bank_term = src.bank_term !== undefined && VALID_BANK_TERMS.has(src.bank_term)
    ? src.bank_term
    : (VALID_BANK_TERMS.has(base.bank_term) ? base.bank_term : DEFAULT_SELL_ADVISOR_PREFS.bank_term);

  const target_anchor = src.target_anchor !== undefined && VALID_TARGET_ANCHORS.has(src.target_anchor)
    ? src.target_anchor
    : (VALID_TARGET_ANCHORS.has(base.target_anchor) ? base.target_anchor : DEFAULT_SELL_ADVISOR_PREFS.target_anchor);

  let default_recovery_weeks = Number(base.default_recovery_weeks ?? DEFAULT_SELL_ADVISOR_PREFS.default_recovery_weeks);
  if (!Number.isFinite(default_recovery_weeks) || default_recovery_weeks <= 0) {
    default_recovery_weeks = DEFAULT_SELL_ADVISOR_PREFS.default_recovery_weeks;
  }
  if (src.default_recovery_weeks !== undefined) {
    const parsed = Number(src.default_recovery_weeks);
    if (Number.isFinite(parsed) && parsed > 0) {
      default_recovery_weeks = Math.min(104, Math.max(0.5, round1(parsed)));
    }
  }

  const sell_channel = src.sell_channel !== undefined && VALID_SELL_CHANNELS.has(src.sell_channel)
    ? src.sell_channel
    : (VALID_SELL_CHANNELS.has(base.sell_channel) ? base.sell_channel : DEFAULT_SELL_ADVISOR_PREFS.sell_channel);

  let item_overrides = (base.item_overrides && typeof base.item_overrides === 'object')
    ? { ...base.item_overrides }
    : {};

  if (src.item_overrides !== undefined && src.item_overrides && typeof src.item_overrides === 'object') {
    const cleaned = {};
    for (const [idStr, ov] of Object.entries(src.item_overrides)) {
      const pid = parseInt(idStr, 10);
      if (!Number.isFinite(pid) || pid <= 0 || !ov || typeof ov !== 'object') continue;
      const entry = {};

      if (ov.target_price !== undefined && ov.target_price !== null && ov.target_price !== '') {
        const tp = Number(ov.target_price);
        if (Number.isFinite(tp) && tp > 0) {
          entry.target_price = Math.round(tp);
        }
      }

      if (ov.recovery_weeks !== undefined && ov.recovery_weeks !== null && ov.recovery_weeks !== '') {
        const rw = Number(ov.recovery_weeks);
        if (Number.isFinite(rw) && rw > 0) {
          entry.recovery_weeks = Math.min(104, Math.max(0.5, round1(rw)));
        }
      }

      if (Object.keys(entry).length > 0) {
        cleaned[String(pid)] = entry;
      }
    }
    item_overrides = cleaned;
  }

  return {
    bank_term,
    target_anchor,
    default_recovery_weeks,
    sell_channel,
    item_overrides
  };
}

function resolveSelectedTerm(bankContext, requestedTerm = 'auto') {
  const terms = bankContext?.terms || {};
  const candidates = [
    requestedTerm && requestedTerm !== 'auto' ? requestedTerm : null,
    bankContext?.preferred_term && bankContext.preferred_term !== 'auto' ? bankContext.preferred_term : null,
    bankContext?.active_term_key || null,
    '1w'
  ].filter(Boolean);

  for (const key of candidates) {
    if (terms[key]) {
      return { key, ...terms[key] };
    }
  }

  const firstKey = Object.keys(terms)[0];
  if (firstKey) return { key: firstKey, ...terms[firstKey] };

  return {
    key: '1w',
    label: '1 Week',
    short_label: '1w',
    days: 7,
    base_apr_pct: 0,
    effective_apr_pct: 0,
    term_rate_pct: 0,
    weekly_rate_pct: 0,
    source: 'default_estimate'
  };
}

function resolveTargetPrice(item, targetAnchor, override = null) {
  if (override?.target_price && Number(override.target_price) > 0) {
    return {
      target_mv: Math.round(Number(override.target_price)),
      target_source: 'custom'
    };
  }

  const med30 = Number(item?.mv_30d_median) || 0;
  const high30 = Number(item?.mv_30d_high) || 0;
  const preDip = Number(item?.mv_pre_dip_median) || 0;
  const current = Math.max(0, roundMoney(item?.market_value));

  const order = targetAnchor === '30d_high'
    ? [['30d_high', high30], ['30d_median', med30], ['pre_dip_15_30d', preDip]]
    : targetAnchor === 'pre_dip_15_30d'
      ? [['pre_dip_15_30d', preDip], ['30d_median', med30], ['30d_high', high30]]
      : [['30d_median', med30], ['pre_dip_15_30d', preDip], ['30d_high', high30]];

  for (const [source, val] of order) {
    if (val > 0) {
      return {
        target_mv: Math.round(val),
        target_source: source
      };
    }
  }

  return {
    target_mv: current,
    target_source: 'current_mv'
  };
}

function computeCappedBankFuture(principal, headroom, weeklyRate, earningWeeks) {
  if (principal <= 0) return 0;
  if (earningWeeks <= 0 || weeklyRate <= 0 || headroom <= 0) return principal;
  const eligible = Math.min(principal, headroom);
  const overflow = Math.max(0, principal - headroom);
  return eligible * (1 + weeklyRate * earningWeeks) + overflow;
}

/**
 * Evaluates Sell Now & Bank vs Hold using exact rollover-aware simple interest:
 * - D = weeks until current bank investment matures (0 if matured / none)
 * - T = expected recovery weeks for the item
 * - r = weekly effective bank rate for selected term (decimal)
 * - If T <= D -> Hold (unless price is already at or above target)
 * - Else Sell only if now * (1 + r * (T - D)) > target (respecting $2B / $3B bank cap)
 */
function evaluateSellVsHold({
  item,
  bankContext,
  prefs = DEFAULT_SELL_ADVISOR_PREFS,
  defaultTradePct = 98,
  marketFeePct = 5,
  categoryTradePcts = {}
}) {
  const safePrefs = sanitizeSellAdvisorPrefs(prefs, DEFAULT_SELL_ADVISOR_PREFS);
  const override = safePrefs.item_overrides?.[String(item.item_id)] || null;
  const selectedTerm = resolveSelectedTerm(bankContext, safePrefs.bank_term);

  const maturityWeeksD = Math.max(0, Number(bankContext?.weeks_until_maturity) || 0);
  const recoveryWeeksT = override?.recovery_weeks > 0
    ? Number(override.recovery_weeks)
    : safePrefs.default_recovery_weeks;
  const recoverySource = override?.recovery_weeks > 0 ? 'custom' : 'default';

  const weeklyRatePct = Math.max(0, Number(selectedTerm?.weekly_rate_pct) || 0);
  const weeklyRate = weeklyRatePct / 100;
  const bankHeadroom = Number.isFinite(Number(bankContext?.bank_headroom))
    ? Math.max(0, Number(bankContext.bank_headroom))
    : Number.POSITIVE_INFINITY;
  const isAtBankCap = Boolean(bankContext?.is_at_bank_cap || bankHeadroom <= 0);

  const { target_mv, target_source } = resolveTargetPrice(item, safePrefs.target_anchor, override);
  const currentMv = Math.max(0, roundMoney(item.market_value));
  const sellableQty = Math.max(0, parseInt(item.sellable_qty, 10) || 0);
  const historyDays = Math.max(0, parseInt(item.mv_history_days, 10) || 0);
  const limitedHistory = historyDays < 20;

  // Apply the user's chosen net cash channel (same factor on both sides preserves decision parity while reporting real cash)
  let netFactor = 0.98;
  let appliedChannelPct = 98;
  if (safePrefs.sell_channel === 'market') {
    const fee = Number(marketFeePct) === 15 ? 15 : 5;
    appliedChannelPct = 100 - fee;
    netFactor = appliedChannelPct / 100;
  } else {
    const hasCat = categoryTradePcts && Object.prototype.hasOwnProperty.call(categoryTradePcts, item.category);
    const pct = hasCat ? Number(categoryTradePcts[item.category]) : Number(defaultTradePct);
    appliedChannelPct = Number.isFinite(pct) && pct > 0 ? pct : 98;
    netFactor = appliedChannelPct / 100;
  }

  const netNowUnit = currentMv * netFactor;
  const netTargetUnit = target_mv * netFactor;
  const netNowTotal = netNowUnit * sellableQty;
  const netTargetTotal = netTargetUnit * sellableQty;
  const upsidePct = currentMv > 0 ? round1(((target_mv - currentMv) / currentMv) * 100) : null;

  if (!item.is_tradeable || sellableQty <= 0 || currentMv <= 0) {
    return {
      verdict: 'na',
      reason: !item.is_tradeable ? 'Untradeable' : (currentMv <= 0 ? '$0 MV' : 'Fully locked'),
      reason_code: 'not_sellable',
      term_key: selectedTerm.key,
      weekly_rate_pct: round4(weeklyRatePct),
      maturity_weeks: round4(maturityWeeksD),
      recovery_weeks: round1(recoveryWeeksT),
      recovery_source: recoverySource,
      earning_weeks: 0,
      target_mv,
      target_source,
      current_mv: currentMv,
      upside_pct: upsidePct,
      net_channel: safePrefs.sell_channel,
      applied_channel_pct: appliedChannelPct,
      net_now_total: roundMoney(netNowTotal),
      net_target_total: roundMoney(netTargetTotal),
      bank_value_total: roundMoney(netNowTotal),
      bank_interest_total: 0,
      sell_advantage_total: 0,
      hold_advantage_total: 0,
      break_even_weeks: null,
      limited_history: limitedHistory,
      cap_limited: false
    };
  }

  const earningWeeks = Math.max(0, recoveryWeeksT - maturityWeeksD);
  const capLimited = netNowTotal > bankHeadroom;
  const eligibleShare = netNowTotal > 0 ? Math.min(1, bankHeadroom / netNowTotal) : 0;

  let verdict;
  let reason;
  let reasonCode;
  let bankValueTotal;
  let breakEvenWeeks = null;

  if (target_mv <= currentMv) {
    // Price is already at or above target — waiting has no expected recovery upside
    bankValueTotal = computeCappedBankFuture(netNowTotal, bankHeadroom, weeklyRate, earningWeeks);
    verdict = 'sell';
    reason = target_mv < currentMv ? 'Above target' : 'At target';
    reasonCode = target_mv < currentMv ? 'above_target' : 'at_target';
    breakEvenWeeks = 0;
  } else {
    const effRate = weeklyRate * eligibleShare;
    breakEvenWeeks = effRate > 0
      ? round1(maturityWeeksD + ((target_mv / currentMv) - 1) / effRate)
      : null;

    if (isAtBankCap) {
      bankValueTotal = netNowTotal;
      verdict = 'hold';
      reason = 'At bank cap';
      reasonCode = 'at_bank_cap';
    } else if (recoveryWeeksT <= maturityWeeksD) {
      bankValueTotal = netNowTotal;
      verdict = 'hold';
      reason = 'Recovers before maturity';
      reasonCode = 'before_maturity';
    } else {
      bankValueTotal = computeCappedBankFuture(netNowTotal, bankHeadroom, weeklyRate, earningWeeks);
      if (bankValueTotal > netTargetTotal) {
        verdict = 'sell';
        reason = 'Bank beats recovery';
        reasonCode = 'bank_wins';
      } else {
        verdict = 'hold';
        reason = capLimited ? 'Cap limits bank gain' : 'Recovery beats bank';
        reasonCode = capLimited ? 'cap_limited_hold' : 'recovery_wins';
      }
    }
  }

  const roundedBankTotal = roundMoney(bankValueTotal);
  const roundedNowTotal = roundMoney(netNowTotal);
  const roundedTargetTotal = roundMoney(netTargetTotal);
  const sellAdvantage = roundedBankTotal - roundedTargetTotal;
  const holdAdvantage = roundedTargetTotal - roundedBankTotal;
  const bankInterestTotal = Math.max(0, roundedBankTotal - roundedNowTotal);

  return {
    verdict,
    reason,
    reason_code: reasonCode,
    term_key: selectedTerm.key,
    weekly_rate_pct: round4(weeklyRatePct),
    maturity_weeks: round4(maturityWeeksD),
    recovery_weeks: round1(recoveryWeeksT),
    recovery_source: recoverySource,
    earning_weeks: round4(earningWeeks),
    target_mv,
    target_source,
    current_mv: currentMv,
    upside_pct: upsidePct,
    net_channel: safePrefs.sell_channel,
    applied_channel_pct: appliedChannelPct,
    net_now_total: roundedNowTotal,
    net_target_total: roundedTargetTotal,
    bank_value_total: roundedBankTotal,
    bank_interest_total: bankInterestTotal,
    sell_advantage_total: sellAdvantage,
    hold_advantage_total: holdAdvantage,
    break_even_weeks: breakEvenWeeks,
    limited_history: limitedHistory,
    cap_limited: capLimited && target_mv > currentMv
  };
}

module.exports = {
  DEFAULT_SELL_ADVISOR_PREFS,
  VALID_BANK_TERMS,
  VALID_TARGET_ANCHORS,
  VALID_SELL_CHANNELS,
  sanitizeSellAdvisorPrefs,
  resolveSelectedTerm,
  resolveTargetPrice,
  evaluateSellVsHold
};
