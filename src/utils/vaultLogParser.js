function parsePayload(raw) {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw);
    } catch {
      return {};
    }
  }
  return raw;
}

function parseOptionalNumber(val) {
  if (val === undefined || val === null || val === '') return null;
  const num = parseFloat(val);
  return Number.isFinite(num) ? num : null;
}

function parseBalanceDeltaVaultEvent(normalizedLogId, ts, data) {
  const balAfter = parseOptionalNumber(data.balance_after);
  const balBefore = parseOptionalNumber(data.balance_before);
  const explicitDelta = parseOptionalNumber(data.balance_change);

  const diff = explicitDelta !== null
    ? explicitDelta
    : (balAfter !== null && balBefore !== null ? balAfter - balBefore : 0);

  if (!Number.isFinite(diff) || diff === 0) return null;

  return {
    log_id: normalizedLogId,
    timestamp: ts,
    action_type: diff > 0 ? 'deposit' : 'withdrawal',
    amount: Math.abs(diff),
    balance_after: balAfter
  };
}

/**
 * Parses a single Torn log entry (raw API entry or archived_logs row) into a
 * normalized `faction_vault_logs` record, or returns null if unrelated.
 */
function parseVaultLogEntry({ logId, timestamp, logCode, title, data }) {
  const rawId = String(logId || '').replace(/^vault_/, '');
  if (!rawId) return null;

  const ts = parseInt(timestamp, 10) || 0;
  const code = parseInt(logCode, 10) || 0;
  const titleLower = String(title || '').toLowerCase();
  const payload = parsePayload(data);
  const normalizedLogId = `vault_${rawId}`;

  // 6726: Faction deposit money (exclude 6727 "Faction deposit points")
  if (code === 6726 || (titleLower.includes('faction deposit') && !titleLower.includes('point'))) {
    const amount = parseFloat(payload.money_deposited ?? payload.money ?? payload.amount ?? 0) || 0;
    if (amount <= 0) return null;
    return {
      log_id: normalizedLogId,
      timestamp: ts,
      action_type: 'deposit',
      amount,
      balance_after: null
    };
  }

  // Legacy faction cash withdrawal title match (do not match 6727, which is Faction deposit points)
  if (titleLower.includes('faction withdraw')) {
    const amount = parseFloat(payload.money_withdrawn ?? payload.money ?? payload.amount ?? 0) || 0;
    if (amount <= 0) return null;
    return {
      log_id: normalizedLogId,
      timestamp: ts,
      action_type: 'withdrawal',
      amount,
      balance_after: null
    };
  }

  // 6736: Faction give money receive (payout from player's faction vault share)
  if (code === 6736 || titleLower.includes('faction give money receive')) {
    const amount = parseFloat(payload.money_given ?? payload.money ?? payload.amount ?? 0) || 0;
    if (amount <= 0) return null;
    return {
      log_id: normalizedLogId,
      timestamp: ts,
      action_type: 'withdrawal',
      amount,
      balance_after: null
    };
  }

  // 6738: Faction money balance change receive
  // 6795: Faction payout money balance receive (Organized Crime payout credited to faction vault share)
  if (
    code === 6738 ||
    code === 6795 ||
    titleLower.includes('faction money balance change receive') ||
    titleLower.includes('faction payout money balance receive')
  ) {
    return parseBalanceDeltaVaultEvent(normalizedLogId, ts, payload);
  }

  return null;
}

module.exports = {
  parseVaultLogEntry
};
