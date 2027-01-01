const propertiesRepo = require('../repositories/properties.repository');
const { resolvePropertyName } = require('../config/tornPropertiesCatalog');
const { paginateArray, DEFAULT_LIMIT } = require('../utils/pagination');

function gcd(a, b) {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x;
}

/**
 * Infers the likely daily upkeep rate from a list of full-day upkeep charges on a property.
 */
function inferDailyRateFromLogs(upkeepLogs) {
  if (!upkeepLogs || upkeepLogs.length === 0) return null;

  // Consider full-clearance or clean multiples (ignore tiny remainders from partial payments)
  const sortedAsc = [...upkeepLogs].sort((a, b) => a.timestamp - b.timestamp);
  const cleanIncrements = [];
  let prevRemaining = 0;

  for (const log of sortedAsc) {
    const added = Math.max(0, log.upkeep_due - prevRemaining);
    if (added > 0) {
      cleanIncrements.push(added);
    }
    prevRemaining = log.remaining_after;
  }

  if (cleanIncrements.length === 0) return null;
  if (cleanIncrements.length === 1) return cleanIncrements[0];

  const common = cleanIncrements.reduce((acc, val) => gcd(acc, val));
  const minInc = Math.min(...cleanIncrements);
  // Only trust GCD if it cleanly divides into reasonable multi-day multiples (<= 14 days of min)
  if (common > 0 && minInc / common <= 14) {
    return common;
  }
  return minInc;
}

/**
 * Separates Duke loan principal and unpaid interest/fees from Torn's combined `networth.unpaidfees`.
 * Torn bundles property upkeep and unpaid Duke loan fees into one integer, so we derive unpaid
 * loan interest from archived `Loan` logs (`fee_balance`) capped at the live `unpaidfees` total.
 */
function deriveLoanState({ userState = null, loanLogs = [], rawLiveUnpaidFees = null } = {}) {
  const sortedLogs = Array.isArray(loanLogs)
    ? [...loanLogs].sort((a, b) => {
        const tsDiff = (parseInt(b.timestamp, 10) || 0) - (parseInt(a.timestamp, 10) || 0);
        if (tsDiff !== 0) return tsDiff;
        const codeDiff = (parseInt(b.log_code, 10) || 0) - (parseInt(a.log_code, 10) || 0);
        if (codeDiff !== 0) return codeDiff;
        return 0;
      })
    : [];

  let logLoanPrincipal = null;
  let lastLoanEventAt = null;
  let lastLoanEventTitle = null;

  let logFeeBalance = null;
  let lastFeeEventAt = null;
  let lastFeeEventTitle = null;
  let lastFeeEventAmount = 0;

  for (const row of sortedLogs) {
    const data = row?.data_payload || {};
    const ts = parseInt(row?.timestamp, 10) || 0;

    if (
      logLoanPrincipal === null &&
      data.loan_balance !== undefined &&
      data.loan_balance !== null
    ) {
      logLoanPrincipal = Math.max(0, parseFloat(data.loan_balance) || 0);
      lastLoanEventAt = ts || null;
      lastLoanEventTitle = row?.title || null;
    }

    if (
      logFeeBalance === null &&
      data.fee_balance !== undefined &&
      data.fee_balance !== null
    ) {
      logFeeBalance = Math.max(0, parseFloat(data.fee_balance) || 0);
      lastFeeEventAt = ts || null;
      lastFeeEventTitle = row?.title || null;
      const rawAmt = data.fee_applied ?? data.fee_paid ?? 0;
      lastFeeEventAmount = Math.max(0, parseFloat(rawAmt) || 0);
    }

    if (logLoanPrincipal !== null && logFeeBalance !== null) break;
  }

  const hasLiveLoanBalance = userState?.loan_balance !== undefined && userState?.loan_balance !== null;
  const principal = hasLiveLoanBalance
    ? Math.max(0, parseFloat(userState.loan_balance) || 0)
    : (logLoanPrincipal ?? 0);
  const source = hasLiveLoanBalance
    ? 'live'
    : (logLoanPrincipal !== null || logFeeBalance !== null ? 'logs' : null);

  const rawFeeBalance = logFeeBalance !== null ? logFeeBalance : 0;
  const unpaidInterest = rawLiveUnpaidFees !== null
    ? Math.min(rawFeeBalance, Math.max(0, rawLiveUnpaidFees))
    : rawFeeBalance;

  const propertyUnpaidFees = rawLiveUnpaidFees !== null
    ? Math.max(0, rawLiveUnpaidFees - unpaidInterest)
    : null;

  return {
    loan: {
      has_active_loan: principal > 0 || unpaidInterest > 0,
      principal,
      unpaid_interest: unpaidInterest,
      total_owed: principal + unpaidInterest,
      last_loan_event_at: lastLoanEventAt,
      last_loan_title: lastLoanEventTitle,
      last_fee_event_at: lastFeeEventAt,
      last_fee_title: lastFeeEventTitle,
      last_fee_amount: lastFeeEventAmount,
      source
    },
    propertyUnpaidFees
  };
}

class PropertiesService {
  static async getPropertiesOverview(userId, { page = 1, limit = DEFAULT_LIMIT, view = 'overview', filter = 'all', search = '' } = {}) {
    const [catalogMap, userState, rawLogs, loanLogs] = await Promise.all([
      propertiesRepo.getPropertyCatalogMap(),
      propertiesRepo.getUserPropertiesState(userId),
      propertiesRepo.getPropertyLogs(userId),
      propertiesRepo.getLoanLogs(userId)
    ]);

    const liveProperties = Array.isArray(userState?.properties_payload)
      ? userState.properties_payload.map((p) => ({
          ...p,
          property_name: resolvePropertyName(p.property_type, catalogMap, p.property_name)
        }))
      : [];

    const liveByPropertyId = new Map();
    for (const lp of liveProperties) {
      if (lp.property_id) liveByPropertyId.set(lp.property_id, lp);
    }

    const resolveLogPropertyName = (propType, propId) => {
      if (propId && userState?.active_property_id === propId && userState?.active_property_name) {
        return userState.active_property_name;
      }
      const liveMatch = propId ? liveByPropertyId.get(propId) : null;
      if (liveMatch?.property_name) return liveMatch.property_name;
      return resolvePropertyName(propType, catalogMap);
    };

    const parsedLogs = [];
    const upkeepLogs = [];
    const breakdownMap = new Map();

    for (const row of rawLogs) {
      const data = row.data_payload || {};
      const logCode = parseInt(row.log_code, 10) || 0;
      const titleLower = String(row.title || '').toLowerCase();
      const timestamp = parseInt(row.timestamp, 10) || 0;
      const propertyType = parseInt(data.property, 10) || 0;
      const propertyId = parseInt(data.property_id, 10) || 0;
      const propertyName = resolveLogPropertyName(propertyType, propertyId);
      const ownership = data.ownership || null;

      const isUpkeep = logCode === 5920 || titleLower.includes('property upkeep');
      const isMove = logCode === 5910 || titleLower.includes('property move');

      const upkeepDue = isUpkeep ? (parseFloat(data.upkeep_due) || 0) : 0;
      const upkeepPaid = isUpkeep ? (parseFloat(data.upkeep_paid) || 0) : 0;
      const remainingAfter = isUpkeep ? Math.max(0, upkeepDue - upkeepPaid) : 0;
      const isPartial = isUpkeep && upkeepPaid < upkeepDue;

      const entry = {
        log_id: row.log_id,
        timestamp,
        log_code: logCode,
        title: row.title || '',
        event_type: isUpkeep ? 'upkeep' : (isMove ? 'move' : 'rental'),
        property_type: propertyType,
        property_id: propertyId,
        property_name: propertyName,
        ownership,
        upkeep_due: upkeepDue,
        upkeep_paid: upkeepPaid,
        remaining_after: remainingAfter,
        is_partial: isPartial,
        happy: data.happy !== undefined ? (parseInt(data.happy, 10) || 0) : null,
        days: data.days !== undefined ? (parseInt(data.days, 10) || 0) : null,
        rent: data.rent !== undefined ? (parseFloat(data.rent) || 0) : null
      };

      parsedLogs.push(entry);

      if (isUpkeep) {
        upkeepLogs.push(entry);
        const groupKey = propertyId > 0 ? `pid_${propertyId}` : `ptype_${propertyType}`;
        if (!breakdownMap.has(groupKey)) {
          breakdownMap.set(groupKey, {
            key: groupKey,
            property_id: propertyId || null,
            property_type: propertyType || null,
            property_name: propertyName,
            ownership: ownership || 'owned',
            payment_count: 0,
            total_paid: 0,
            last_paid_at: 0,
            last_paid_amount: 0,
            last_due_amount: 0,
            last_remaining_balance: 0,
            _upkeep_entries: []
          });
        }
        const grp = breakdownMap.get(groupKey);
        grp.payment_count += 1;
        grp.total_paid += upkeepPaid;
        grp._upkeep_entries.push(entry);
        if (timestamp >= grp.last_paid_at) {
          grp.last_paid_at = timestamp;
          grp.last_paid_amount = upkeepPaid;
          grp.last_due_amount = upkeepDue;
          grp.last_remaining_balance = remainingAfter;
          if (ownership) grp.ownership = ownership;
        }
      }
    }

    // Determine current active property (live state first, fallback to latest move/upkeep log)
    const latestMoveOrUpkeep = parsedLogs.find((l) => l.event_type === 'move' || l.event_type === 'upkeep') || null;
    const activePropertyId = userState?.active_property_id || latestMoveOrUpkeep?.property_id || null;
    const matchedLiveActive = (activePropertyId && liveByPropertyId.get(activePropertyId)) || null;
    const matchingActiveLogs = upkeepLogs.filter((l) =>
      activePropertyId ? l.property_id === activePropertyId : true
    );
    const latestActiveUpkeep = matchingActiveLogs[0] || upkeepLogs[0] || null;
    const latestActiveMove = parsedLogs.find(
      (l) => l.event_type === 'move' && (!activePropertyId || l.property_id === activePropertyId)
    ) || null;

    const activePropertyType = matchedLiveActive?.property_type
      || latestActiveUpkeep?.property_type
      || latestActiveMove?.property_type
      || null;
    const activePropertyName = userState?.active_property_name
      || matchedLiveActive?.property_name
      || (activePropertyType ? resolvePropertyName(activePropertyType, catalogMap) : null);

    const liveDailyTotal = matchedLiveActive ? (parseFloat(matchedLiveActive.total_daily_upkeep) || 0) : 0;
    const inferredDailyRate = inferDailyRateFromLogs(matchingActiveLogs);
    const dailyRate = liveDailyTotal > 0 ? liveDailyTotal : inferredDailyRate;
    const rateSource = liveDailyTotal > 0 ? 'live' : (inferredDailyRate ? 'inferred_from_logs' : null);

    const activeProperty = (activePropertyId || activePropertyName)
      ? {
          property_id: activePropertyId,
          property_type: activePropertyType,
          property_name: activePropertyName || 'Unknown Property',
          ownership: latestActiveMove?.ownership || latestActiveUpkeep?.ownership || (matchedLiveActive?.rented ? 'rented' : null),
          happy: matchedLiveActive?.happy || latestActiveMove?.happy || null,
          daily_upkeep: matchedLiveActive?.upkeep ?? null,
          daily_staff_cost: matchedLiveActive?.staff_cost ?? null,
          total_daily_upkeep: dailyRate,
          rate_source: rateSource,
          status: matchedLiveActive?.status || null,
          rented: matchedLiveActive?.rented || null,
          staff: matchedLiveActive?.staff || null,
          modifications: matchedLiveActive?.modifications || null,
          users_living: matchedLiveActive?.users_living || null
        }
      : null;

    const propertyBreakdown = Array.from(breakdownMap.values())
      .map(({ _upkeep_entries, ...grp }) => {
        const liveMatch = grp.property_id ? liveByPropertyId.get(grp.property_id) : null;
        const liveRate = liveMatch ? (parseFloat(liveMatch.total_daily_upkeep) || 0) : 0;
        const groupRate = liveRate > 0 ? liveRate : inferDailyRateFromLogs(_upkeep_entries);
        return {
          ...grp,
          is_active: Boolean(activePropertyId && grp.property_id === activePropertyId),
          daily_rate: groupRate,
          rate_source: liveRate > 0 ? 'live' : (groupRate ? 'inferred_from_logs' : null)
        };
      })
      .sort((a, b) => b.total_paid - a.total_paid);

    const totalUpkeepPaid = upkeepLogs.reduce((sum, l) => sum + l.upkeep_paid, 0);
    const latestUpkeep = upkeepLogs[0] || null;
    const rawLiveUnpaidFees = userState ? (parseFloat(userState.unpaid_fees) || 0) : null;
    const { loan, propertyUnpaidFees } = deriveLoanState({
      userState,
      loanLogs,
      rawLiveUnpaidFees
    });
    const liveUnpaidFees = propertyUnpaidFees;

    // Estimate days and accrued upkeep since the last payment on the active property
    const nowSec = Math.floor(Date.now() / 1000);
    const daysSinceLastPayment = latestUpkeep
      ? Math.max(0, Math.floor((nowSec - latestUpkeep.timestamp) / 86400))
      : null;

    const isSpouseRented = Boolean(
      activeProperty?.ownership && activeProperty.ownership.toLowerCase().includes('spouse')
    );
    const activeReferenceUpkeep = latestActiveUpkeep || latestUpkeep;
    const estimatedAccruedDays = activeReferenceUpkeep
      ? Math.max(0, Math.floor(nowSec / 86400) - Math.floor(activeReferenceUpkeep.timestamp / 86400))
      : null;
    const activeRemaining = activeReferenceUpkeep?.remaining_after ?? 0;
    const estimatedAccruedUpkeep = (estimatedAccruedDays !== null && dailyRate)
      ? activeRemaining + (estimatedAccruedDays * dailyRate)
      : null;

    const activeView = view === 'logs' ? 'logs' : 'overview';
    const activeFilter = String(filter || 'all').toLowerCase();
    const q = String(search || '').trim().toLowerCase();

    const filteredLogs = parsedLogs.filter((entry) => {
      if (activeFilter === 'upkeep' && entry.event_type !== 'upkeep') return false;
      if (activeFilter === 'other' && entry.event_type === 'upkeep') return false;
      if (!q) return true;
      return (
        (entry.property_name || '').toLowerCase().includes(q) ||
        (entry.title || '').toLowerCase().includes(q) ||
        (entry.ownership || '').toLowerCase().includes(q) ||
        String(entry.property_id || '').includes(q) ||
        String(entry.property_type || '').includes(q)
      );
    });

    const filteredLogTotalPaid = filteredLogs.reduce((sum, l) => sum + (l.upkeep_paid || 0), 0);
    const pagedOverview = activeView === 'overview'
      ? paginateArray(propertyBreakdown, page, limit)
      : { items: [], pagination: null };
    const pagedLogs = activeView === 'logs'
      ? paginateArray(filteredLogs, page, limit)
      : { items: [], pagination: null };

    return {
      summary: {
        total_upkeep_paid: totalUpkeepPaid,
        payment_count: upkeepLogs.length,
        properties_count: propertyBreakdown.length,
        live_unpaid_fees: liveUnpaidFees,
        raw_unpaid_fees: rawLiveUnpaidFees,
        property_unpaid_fees: propertyUnpaidFees,
        is_spouse_rented: isSpouseRented,
        estimated_accrued_days: estimatedAccruedDays,
        estimated_accrued_upkeep: estimatedAccruedUpkeep,
        last_paid_at: latestUpkeep?.timestamp || null,
        last_paid_amount: latestUpkeep?.upkeep_paid ?? 0,
        last_due_at_payment: latestUpkeep?.upkeep_due ?? 0,
        last_remaining_balance: latestUpkeep?.remaining_after ?? 0,
        daily_rate: dailyRate,
        rate_source: rateSource,
        days_since_last_payment: daysSinceLastPayment,
        synced_at: userState?.updated_at || null
      },
      loan,
      active_property: activeProperty,
      properties: liveProperties,
      counts: {
        breakdown: propertyBreakdown.length,
        logs: parsedLogs.length
      },
      view: activeView,
      filtered_total_paid: filteredLogTotalPaid,
      property_breakdown: pagedOverview.items,
      logs: pagedLogs.items,
      pagination: activeView === 'logs' ? pagedLogs.pagination : pagedOverview.pagination
    };
  }
}

PropertiesService.deriveLoanState = deriveLoanState;

module.exports = PropertiesService;
