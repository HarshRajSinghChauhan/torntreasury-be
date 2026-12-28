const addictionRepo = require('../repositories/addiction.repository');
const { paginateArray, DEFAULT_LIMIT } = require('../utils/pagination');

const DRUG_BASE_AP = {
  2200: { name: 'Cannabis', baseAp: 1, isOd: false },
  2210: { name: 'Ecstasy', baseAp: 20, isOd: false },
  2211: { name: 'Ecstasy (OD)', baseAp: 20, isOd: true },
  2220: { name: 'Ketamine', baseAp: 8, isOd: false },
  2221: { name: 'Ketamine (OD)', baseAp: 40, isOd: true },
  2230: { name: 'LSD', baseAp: 21, isOd: false },
  2231: { name: 'LSD (OD)', baseAp: 60, isOd: true },
  2240: { name: 'Opium', baseAp: 10, isOd: false },
  2241: { name: 'Opium (OD)', baseAp: 30, isOd: true },
  2250: { name: 'PCP', baseAp: 26, isOd: false },
  2251: { name: 'PCP (OD)', baseAp: 75, isOd: true },
  2260: { name: 'Shrooms', baseAp: 3, isOd: false },
  2261: { name: 'Shrooms (OD)', baseAp: 15, isOd: true },
  2270: { name: 'Speed', baseAp: 12, isOd: false },
  2271: { name: 'Speed (OD)', baseAp: 35, isOd: true },
  2280: { name: 'Vicodin', baseAp: 6, isOd: false },
  2281: { name: 'Vicodin (OD)', baseAp: 25, isOd: true },
  2290: { name: 'Xanax', baseAp: 35, isOd: false },
  2291: { name: 'Xanax (OD)', baseAp: 100, isOd: true }
};

const DAILY_DECAY_AP = 20;
const DECAY_UTC_HOUR = 3;
const DECAY_UTC_MINUTE = 30;
const REHAB_BASE_COST = 250000;
const REHAB_BASE_COST_PER_AP = 2857;
const REHAB_DECAY_PER_SESSION = 12.85;

function calcDrugAp(baseAp, mitigationPct) {
  if (!baseAp || baseAp <= 0) return 0;
  return Math.max(1, Math.round(baseAp * (1 - mitigationPct / 100)));
}

function calcRehabSessionAp(lifetimeRehabIndex, baseCostPerAp = REHAB_BASE_COST_PER_AP, startIndex = 0) {
  const offset = baseCostPerAp === REHAB_BASE_COST_PER_AP
    ? Math.max(0, lifetimeRehabIndex)
    : Math.max(0, lifetimeRehabIndex - startIndex);
  const costPerAp = baseCostPerAp + REHAB_DECAY_PER_SESSION * offset;
  return Math.max(1, Math.round(REHAB_BASE_COST / costPerAp));
}

function calibrateRehabCapacityFromEvents(events) {
  // Use the most recent partial rehab (< 100%) to measure real AP cleared per session
  // (100% rehabs are capped by remaining AP and don't reveal full session capacity).
  for (const ev of events) {
    if (
      ev.type === 'rehab' &&
      ev.rehab_times > 0 &&
      ev.ap_delta < 0 &&
      ev.pct_reduced !== null &&
      ev.pct_reduced > 0 &&
      ev.pct_reduced < 99.9
    ) {
      const avgApPerSession = Math.abs(ev.ap_delta) / ev.rehab_times;
      if (avgApPerSession >= 1 && avgApPerSession <= 120) {
        return {
          sessionAp: Math.max(1, Math.round(avgApPerSession)),
          baseCostPerAp: REHAB_BASE_COST / avgApPerSession
        };
      }
    }
  }
  return null;
}

function inferLifetimeRehabs(state, events) {
  const syncedRehabs = parseInt(state?.lifetime_rehabs || 0, 10) || 0;
  const calibrated = calibrateRehabCapacityFromEvents(events);
  if (calibrated) {
    return {
      lifetimeRehabs: syncedRehabs,
      source: 'log_calibrated',
      baseCostPerAp: calibrated.baseCostPerAp
    };
  }

  if (syncedRehabs > 0) {
    return { lifetimeRehabs: syncedRehabs, source: 'personalstats', baseCostPerAp: REHAB_BASE_COST_PER_AP };
  }

  // Fallback calibration from synced 6005 rehab logs when personalstats hasn't synced yet
  for (const ev of events) {
    if (ev.type === 'rehab' && ev.rehab_times > 0 && ev.ap_delta < 0) {
      const avgApPerSession = Math.abs(ev.ap_delta) / ev.rehab_times;
      if (avgApPerSession > 0) {
        const estimatedCostPerAp = REHAB_BASE_COST / avgApPerSession;
        const estRehabs = Math.max(0, Math.round((estimatedCostPerAp - REHAB_BASE_COST_PER_AP) / REHAB_DECAY_PER_SESSION));
        return { lifetimeRehabs: estRehabs, source: 'log_calibrated', baseCostPerAp: REHAB_BASE_COST_PER_AP };
      }
    }
  }

  return { lifetimeRehabs: 0, source: 'default_estimate', baseCostPerAp: REHAB_BASE_COST_PER_AP };
}

function simulateRehabPlan(startAp, startLifetimeRehabs, sessionCost, thresholdAp = 100, baseCostPerAp = REHAB_BASE_COST_PER_AP) {
  const ap0 = Math.max(0, Math.round(startAp));
  const steps = [];
  let rem = ap0;
  let totalCost = 0;

  for (let session = 1; session <= 250 && rem > 0; session++) {
    const idx = startLifetimeRehabs + session - 1;
    const capacity = calcRehabSessionAp(idx, baseCostPerAp, startLifetimeRehabs);
    const removed = Math.min(rem, capacity);
    rem = Math.max(0, rem - removed);
    totalCost += sessionCost;
    steps.push({
      session,
      ap_removed: removed,
      session_capacity: capacity,
      ap_after: rem,
      total_cost: totalCost
    });
  }

  const pickPlan = (predicate) => {
    if (ap0 === 0) {
      return { sessions: 0, ap_after: 0, total_cost: 0 };
    }
    const found = steps.find(predicate) || steps[steps.length - 1];
    return found
      ? { sessions: found.session, ap_after: found.ap_after, total_cost: found.total_cost }
      : { sessions: 0, ap_after: ap0, total_cost: 0 };
  };

  return {
    start_ap: ap0,
    next_session_ap: calcRehabSessionAp(startLifetimeRehabs, baseCostPerAp, startLifetimeRehabs),
    session_cost: sessionCost,
    smart_clear: ap0 <= DAILY_DECAY_AP
      ? { sessions: 0, ap_after: ap0, total_cost: 0 }
      : pickPlan((s) => s.ap_after <= DAILY_DECAY_AP),
    below_threshold: ap0 < thresholdAp
      ? { sessions: 0, ap_after: ap0, total_cost: 0 }
      : pickPlan((s) => s.ap_after < thresholdAp),
    full_clear: pickPlan((s) => s.ap_after === 0),
    steps: steps.slice(0, 12)
  };
}

function projectXanaxScenario({
  currentAp,
  nowSec,
  nextDecayTs,
  xanaxTakenToday,
  xanaxAp,
  targetPerDay,
  lifetimeRehabs,
  sessionCost,
  thresholdAp,
  dailyJpSpend = 0,
  rehabBaseCostPerAp = REHAB_BASE_COST_PER_AP
}) {
  const remainingToday = Math.max(0, targetPerDay - xanaxTakenToday);
  const nowDate = new Date(nowSec * 1000);
  const todayUtcEndSec = Math.floor(
    Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), nowDate.getUTCDate(), 23, 59, 59) / 1000
  );
  const decayPendingToday = nextDecayTs <= todayUtcEndSec;

  const netDailyAp = targetPerDay * xanaxAp - DAILY_DECAY_AP - dailyJpSpend;

  // Simulate Day 0 (rest of today) + Days 1..60
  let ap = currentAp;
  let totalDosesPlanned = 0;
  let thresholdHit = null;
  const horizon7ApAfter = [];

  const evalStep = (dayOffset, dosesAdded, decayApplied) => {
    if (decayApplied) {
      ap = Math.max(0, ap - DAILY_DECAY_AP - dailyJpSpend);
    }
    if (dosesAdded > 0) {
      ap += dosesAdded * xanaxAp;
      totalDosesPlanned += dosesAdded;
    }
    const dayDate = new Date((nowSec + dayOffset * 86400) * 1000).toISOString().slice(0, 10);
    if (dayOffset <= 7) {
      horizon7ApAfter.push({ day: dayOffset, date: dayDate, ap });
    }
    if (!thresholdHit && ap >= thresholdAp) {
      thresholdHit = {
        days_until: dayOffset,
        date: dayDate,
        projected_ap: ap,
        doses_remaining_from_now: totalDosesPlanned,
        rehab: simulateRehabPlan(ap, lifetimeRehabs, sessionCost, thresholdAp, rehabBaseCostPerAp)
      };
    }
  };

  // Day 0: only remaining Xanax for today + today's 03:30 decay if not yet passed
  evalStep(0, remainingToday, decayPendingToday);

  for (let d = 1; d <= 60; d++) {
    evalStep(d, targetPerDay, true);
  }

  const day7Entry = horizon7ApAfter[horizon7ApAfter.length - 1] || { ap };

  return {
    xan_per_day: targetPerDay,
    xan_taken_today: xanaxTakenToday,
    xan_remaining_today: remainingToday,
    daily_drug_ap: targetPerDay * xanaxAp,
    net_daily_ap: netDailyAp,
    sustainable: netDailyAp <= 0 && currentAp < thresholdAp,
    already_at_or_above_threshold: currentAp >= thresholdAp,
    next_rehab: thresholdHit,
    day_7: {
      projected_ap: day7Entry.ap,
      rehab: simulateRehabPlan(day7Entry.ap, lifetimeRehabs, sessionCost, thresholdAp, rehabBaseCostPerAp)
    }
  };
}

function getDailyDecayTicks(startSec, endSec) {
  const ticks = [];
  const startDate = new Date(startSec * 1000);
  let cursorMs = Date.UTC(
    startDate.getUTCFullYear(),
    startDate.getUTCMonth(),
    startDate.getUTCDate(),
    DECAY_UTC_HOUR,
    DECAY_UTC_MINUTE,
    0
  );
  if (Math.floor(cursorMs / 1000) <= startSec) {
    cursorMs += 86400 * 1000;
  }
  while (Math.floor(cursorMs / 1000) <= endSec) {
    ticks.push(Math.floor(cursorMs / 1000));
    cursorMs += 86400 * 1000;
  }
  return ticks;
}

function getNextDecayTimestamp(nowSec) {
  const d = new Date(nowSec * 1000);
  let nextMs = Date.UTC(
    d.getUTCFullYear(),
    d.getUTCMonth(),
    d.getUTCDate(),
    DECAY_UTC_HOUR,
    DECAY_UTC_MINUTE,
    0
  );
  if (Math.floor(nextMs / 1000) <= nowSec) {
    nextMs += 86400 * 1000;
  }
  return Math.floor(nextMs / 1000);
}

function simulateTimeline(logs, nowSec, mitigationPct, snapToAnchors = true, forceOverrideMitigation = false) {
  if (!logs || logs.length === 0) {
    return {
      currentAp: 0,
      anchorError: 0,
      anchorCount: 0,
      exactMatches: 0,
      lastAnchor: null,
      events: [],
      dailyEndMap: new Map(),
      stats: {
        xanax: 0,
        ecstasy: 0,
        cannabis: 0,
        overdoses: 0,
        other: 0,
        total_jp_used: 0,
        total_ap_gained: 0,
        total_ap_reduced_jp: 0
      }
    };
  }

  const firstTs = parseInt(logs[0].timestamp, 10);
  const decayTicks = getDailyDecayTicks(firstTs, nowSec);

  const timeline = [];
  for (const ts of decayTicks) {
    timeline.push({ ts, kind: 'decay' });
  }
  for (const r of logs) {
    const payload = typeof r.data_payload === 'string'
      ? JSON.parse(r.data_payload)
      : (r.data_payload || {});
    timeline.push({
      ts: parseInt(r.timestamp, 10),
      kind: 'log',
      log_id: r.log_id,
      code: parseInt(r.log_code, 10),
      title: r.title || '',
      payload,
      applied_mitigation_pct: r.applied_mitigation_pct !== null && r.applied_mitigation_pct !== undefined
        ? parseFloat(r.applied_mitigation_pct)
        : null
    });
  }
  timeline.sort((a, b) => a.ts - b.ts);

  let ap = 0;
  let anchorError = 0;
  let anchorCount = 0;
  let exactMatches = 0;
  let lastAnchor = null;

  const events = [];
  const dailyEndMap = new Map();
  const stats = {
    xanax: 0,
    ecstasy: 0,
    cannabis: 0,
    overdoses: 0,
    other: 0,
    total_jp_used: 0,
    total_ap_gained: 0,
    total_ap_reduced_jp: 0
  };

  const recordDay = (ts, currentAp, deltaDrugAp = 0, deltaJp = 0) => {
    const dayStr = new Date(ts * 1000).toISOString().slice(0, 10);
    const prev = dailyEndMap.get(dayStr) || { date: dayStr, end_ap: currentAp, ap_gained: 0, jp_used: 0 };
    prev.end_ap = currentAp;
    prev.ap_gained += deltaDrugAp;
    prev.jp_used += deltaJp;
    dailyEndMap.set(dayStr, prev);
  };

  for (const item of timeline) {
    if (item.kind === 'decay') {
      const before = ap;
      ap = Math.max(0, ap - DAILY_DECAY_AP);
      const removed = before - ap;
      if (removed > 0) {
        events.push({
          id: `decay_${item.ts}`,
          timestamp: item.ts,
          type: 'decay',
          label: 'Natural Daily Decay',
          detail: '03:30 TCT tick',
          ap_delta: -removed,
          ap_after: ap
        });
      }
      recordDay(item.ts, ap, 0, 0);
      continue;
    }

    const { code, payload, title, ts, log_id, applied_mitigation_pct } = item;
    const drugMeta = DRUG_BASE_AP[code];

    if (drugMeta) {
      // Torn's payload.faction only indicates armory withdrawal vs personal inventory,
      // not faction membership. Use each log's stored applied_mitigation_pct snapshot.
      let logMitigationPct = mitigationPct;
      if (!forceOverrideMitigation && applied_mitigation_pct !== null && !isNaN(applied_mitigation_pct)) {
        logMitigationPct = applied_mitigation_pct;
      }

      const apGain = calcDrugAp(drugMeta.baseAp, logMitigationPct);
      ap += apGain;
      stats.total_ap_gained += apGain;

      if (code === 2290 || code === 2291) stats.xanax += 1;
      else if (code === 2210 || code === 2211) stats.ecstasy += 1;
      else if (code === 2200) stats.cannabis += 1;
      else stats.other += 1;
      if (drugMeta.isOd) stats.overdoses += 1;

      events.push({
        id: log_id,
        timestamp: ts,
        type: drugMeta.isOd ? 'overdose' : 'drug',
        label: drugMeta.name,
        detail: logMitigationPct > 0
          ? `Base +${drugMeta.baseAp} AP (-${logMitigationPct}% perk)`
          : `Base +${drugMeta.baseAp} AP (0% perk)`,
        ap_delta: apGain,
        ap_after: ap
      });
      recordDay(ts, ap, apGain, 0);
    } else if (code === 6504) {
      const jpUsed = parseInt(payload.job_points_used, 10) || 0;
      const newAddiction = payload.new_addiction !== undefined ? parseInt(payload.new_addiction, 10) : null;
      const simulatedBeforeSnap = Math.max(0, ap - jpUsed);

      if (newAddiction !== null && !isNaN(newAddiction)) {
        anchorCount++;
        const diff = Math.abs(simulatedBeforeSnap - newAddiction);
        anchorError += diff;
        if (diff === 0) exactMatches++;
        lastAnchor = {
          timestamp: ts,
          new_addiction: newAddiction,
          job_points_used: jpUsed,
          job_points_remaining: parseInt(payload.job_points, 10) || 0,
          exact_match: diff === 0
        };
        ap = snapToAnchors ? newAddiction : simulatedBeforeSnap;
      } else {
        ap = simulatedBeforeSnap;
      }

      stats.total_jp_used += jpUsed;
      stats.total_ap_reduced_jp += jpUsed;

      events.push({
        id: log_id,
        timestamp: ts,
        type: 'jp_reduction',
        label: 'Company Special (-AP)',
        detail: `${jpUsed} JP spent`,
        ap_delta: -jpUsed,
        ap_after: ap,
        is_anchor: newAddiction !== null
      });
      recordDay(ts, ap, 0, jpUsed);
    } else if (code === 6005 || title.toLowerCase().includes('rehab')) {
      const prevAp = ap;
      const pctReduced = parseFloat(payload.addiction);
      const reducedAbs = parseInt(payload.addiction_reduced || 0, 10);

      if (!isNaN(pctReduced) && pctReduced > 0) {
        const clampedPct = Math.min(100, pctReduced);
        ap = clampedPct >= 100 ? 0 : Math.max(0, Math.round(prevAp * (1 - clampedPct / 100)));
      } else if (reducedAbs > 0) {
        ap = Math.max(0, prevAp - reducedAbs);
      } else {
        ap = 0;
      }

      const rehabTimes = parseInt(payload.rehab_times || 0, 10);
      const rehabCost = parseInt(payload.cost || 0, 10);
      const detailParts = [];
      if (rehabTimes > 0) detailParts.push(`${rehabTimes} session${rehabTimes === 1 ? '' : 's'}`);
      if (!isNaN(pctReduced) && pctReduced > 0) detailParts.push(`-${pctReduced}% AP`);
      else if (reducedAbs > 0) detailParts.push(`-${reducedAbs} AP`);

      events.push({
        id: log_id,
        timestamp: ts,
        type: 'rehab',
        label: 'Switzerland Rehab',
        detail: detailParts.length > 0 ? detailParts.join(' • ') : title,
        ap_delta: -(prevAp - ap),
        ap_after: ap,
        rehab_times: rehabTimes,
        pct_reduced: !isNaN(pctReduced) ? pctReduced : null,
        cost: rehabCost
      });
      recordDay(ts, ap, 0, 0);
    }
  }

  return {
    currentAp: ap,
    anchorError,
    anchorCount,
    exactMatches,
    lastAnchor,
    events: events.reverse(),
    dailyEndMap,
    stats
  };
}

function calibrateMitigationFromAnchors(logs, nowSec) {
  let bestPct = 0;
  let bestErr = Infinity;
  for (let pct = 0; pct <= 50; pct++) {
    const sim = simulateTimeline(logs, nowSec, pct, false, true);
    if (sim.anchorCount > 0 && sim.anchorError < bestErr) {
      bestErr = sim.anchorError;
      bestPct = pct;
      if (bestErr === 0) break;
    }
  }
  return { bestPct, bestErr };
}

class AddictionService {
  static async getOverview(userId, { page = 1, limit = DEFAULT_LIMIT, filter = 'all' } = {}) {
    const nowSec = Math.floor(Date.now() / 1000);
    const [state, logs] = await Promise.all([
      addictionRepo.getAddictionState(userId),
      addictionRepo.getAddictionLogs(userId)
    ]);

    const factionPct = parseFloat(state?.faction_toleration_pct || 0);
    const meritPct = parseFloat(state?.merit_mitigation_pct || 0);
    const customPct = state?.custom_mitigation_pct !== null && state?.custom_mitigation_pct !== undefined
      ? parseFloat(state.custom_mitigation_pct)
      : null;

    let effectiveMitigationPct = 0;
    let calibrationSource = 'base';

    const hasAnchors = logs.some((l) => parseInt(l.log_code, 10) === 6504);

    const hasSyncedPerks = Boolean(
      state && (
        factionPct > 0 ||
        meritPct > 0 ||
        parseFloat(state.rehab_cost_discount_pct || 0) > 0 ||
        (state.company_name && state.company_name.length > 0) ||
        (parseInt(state.company_type, 10) || 0) > 0 ||
        (parseInt(state.lifetime_rehabs, 10) || 0) > 0 ||
        (parseInt(state.company_job_points, 10) || 0) > 0
      )
    );

    if (customPct !== null && !isNaN(customPct)) {
      effectiveMitigationPct = customPct;
      calibrationSource = 'manual';
    } else if (hasSyncedPerks) {
      // Only faction drug addiction gain reduction lowers AP gained per drug (merits only reduce penalties)
      effectiveMitigationPct = Math.min(50, Math.max(0, factionPct));
      calibrationSource = 'live_perks';
    } else if (hasAnchors) {
      const { bestPct } = calibrateMitigationFromAnchors(logs, nowSec);
      effectiveMitigationPct = bestPct;
      calibrationSource = 'anchor_calibrated';
    }

    const sim = simulateTimeline(logs, nowSec, effectiveMitigationPct, true, customPct !== null && !isNaN(customPct));

    // Build chronological 14-day daily chart series ending today
    const nowDate = new Date(nowSec * 1000);
    const todayUtcMs = Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), nowDate.getUTCDate());
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    // Fill forward end_ap across days without events
    const sortedRecordedDays = Array.from(sim.dailyEndMap.keys()).sort();
    let carryAp = 0;
    const fourteenDaysAgoStr = new Date(todayUtcMs - 13 * 86400 * 1000).toISOString().slice(0, 10);
    for (const d of sortedRecordedDays) {
      if (d < fourteenDaysAgoStr) {
        carryAp = sim.dailyEndMap.get(d).end_ap;
      }
    }

    const dailySeries = [];
    for (let i = 13; i >= 0; i--) {
      const dayMs = todayUtcMs - i * 86400 * 1000;
      const dt = new Date(dayMs);
      const dateStr = dt.toISOString().slice(0, 10);
      const rec = sim.dailyEndMap.get(dateStr);
      if (rec) {
        carryAp = rec.end_ap;
      }
      dailySeries.push({
        date: dateStr,
        label: `${months[dt.getUTCMonth()]} ${dt.getUTCDate()}`,
        end_ap: carryAp,
        ap_gained: rec ? rec.ap_gained : 0,
        jp_used: rec ? rec.jp_used : 0
      });
    }

    // 7-day average AP intake from drugs
    const last7DaysCutoff = nowSec - 7 * 86400;
    let last7DrugAp = 0;
    for (const ev of sim.events) {
      if ((ev.type === 'drug' || ev.type === 'overdose') && ev.timestamp >= last7DaysCutoff) {
        last7DrugAp += ev.ap_delta;
      }
    }
    const avgDailyApGain7d = Math.round((last7DrugAp / 7) * 10) / 10;
    const netDailyApAfterDecay = Math.round((avgDailyApGain7d - DAILY_DECAY_AP) * 10) / 10;

    const nextDecayTs = getNextDecayTimestamp(nowSec);
    const jpAvailable = parseInt(state?.company_job_points || 0, 10);
    const companyName = state?.company_name || '';
    const companyType = parseInt(state?.company_type || 0, 10);
    const supportsJpReduction =
      companyType === 3 ||
      /flower\s*shop|cruise\s*line|nightclub/i.test(companyName) ||
      hasAnchors;

    // Today's (UTC/TCT) Xanax and Ecstasy intake from logs
    const todayUtcStr = nowDate.toISOString().slice(0, 10);
    const last7DaysStartStr = new Date(todayUtcMs - 6 * 86400 * 1000).toISOString().slice(0, 10);
    let xanaxTakenToday = 0;
    let ecstasyTakenToday = 0;
    let xanaxLast7dCount = 0;
    let lastRehabEvent = null;

    for (const ev of sim.events) {
      if (!lastRehabEvent && ev.type === 'rehab') {
        lastRehabEvent = {
          timestamp: ev.timestamp,
          rehab_times: ev.rehab_times || 0,
          pct_reduced: ev.pct_reduced,
          ap_cleared: Math.abs(ev.ap_delta || 0),
          cost: ev.cost || 0
        };
      }
      if (ev.type === 'drug' || ev.type === 'overdose') {
        const evDayStr = new Date(ev.timestamp * 1000).toISOString().slice(0, 10);
        const isXanax = ev.label.startsWith('Xanax');
        const isEcstasy = ev.label.startsWith('Ecstasy');
        if (evDayStr === todayUtcStr) {
          if (isXanax) xanaxTakenToday += 1;
          if (isEcstasy) ecstasyTakenToday += 1;
        }
        if (evDayStr >= last7DaysStartStr && isXanax) {
          xanaxLast7dCount += 1;
        }
      }
    }

    const xanaxApRate = calcDrugAp(35, effectiveMitigationPct);
    const plannedXanPerDay = Math.min(3, Math.max(1, parseInt(state?.planned_xan_per_day, 10) || 2));
    const rehabThresholdAp = Math.min(300, Math.max(20, parseInt(state?.rehab_threshold_ap, 10) || 100));
    const rehabCostDiscountPct = parseFloat(state?.rehab_cost_discount_pct || 0);
    const sessionCost = Math.round(REHAB_BASE_COST * (1 - Math.min(20, Math.max(0, rehabCostDiscountPct)) / 100));
    const { lifetimeRehabs, source: rehabCountSource, baseCostPerAp: rehabBaseCostPerAp } = inferLifetimeRehabs(state, sim.events);

    const rehabNow = simulateRehabPlan(sim.currentAp, lifetimeRehabs, sessionCost, rehabThresholdAp, rehabBaseCostPerAp);
    const scenarioOptions = [1, 2, 3].map((n) =>
      projectXanaxScenario({
        currentAp: sim.currentAp,
        nowSec,
        nextDecayTs,
        xanaxTakenToday,
        xanaxAp: xanaxApRate,
        targetPerDay: n,
        lifetimeRehabs,
        sessionCost,
        thresholdAp: rehabThresholdAp,
        rehabBaseCostPerAp
      })
    );
    const activeScenario = scenarioOptions.find((s) => s.xan_per_day === plannedXanPerDay) || scenarioOptions[1];

    const activeFilter = String(filter || 'all').toLowerCase();
    const eventCounts = {
      all: sim.events.length,
      drugs: 0,
      reduction: 0,
      decay: 0
    };
    const filteredEvents = [];
    for (const ev of sim.events) {
      if (ev.type === 'drug' || ev.type === 'overdose') eventCounts.drugs += 1;
      if (ev.type === 'jp_reduction' || ev.type === 'rehab') eventCounts.reduction += 1;
      if (ev.type === 'decay') eventCounts.decay += 1;

      if (activeFilter === 'drugs' && ev.type !== 'drug' && ev.type !== 'overdose') continue;
      if (activeFilter === 'reduction' && ev.type !== 'jp_reduction' && ev.type !== 'rehab') continue;
      if (activeFilter === 'decay' && ev.type !== 'decay') continue;
      filteredEvents.push(ev);
    }
    const pagedEvents = paginateArray(filteredEvents, page, limit);

    return {
      current_ap: sim.currentAp,
      effective_mitigation_pct: effectiveMitigationPct,
      calibration_source: calibrationSource,
      custom_mitigation_pct: customPct,
      faction_toleration_pct: factionPct,
      merit_mitigation_pct: meritPct,
      anchor_accuracy: {
        anchors_checked: sim.anchorCount,
        exact_matches: sim.exactMatches
      },
      last_anchor: sim.lastAnchor,
      drug_rates: {
        xanax: xanaxApRate,
        ecstasy: calcDrugAp(20, effectiveMitigationPct),
        cannabis: calcDrugAp(1, effectiveMitigationPct),
        daily_decay: DAILY_DECAY_AP,
        ap_per_jp: 1
      },
      next_decay: {
        timestamp: nextDecayTs,
        seconds_until: Math.max(0, nextDecayTs - nowSec),
        amount: DAILY_DECAY_AP,
        projected_ap_after: Math.max(0, sim.currentAp - DAILY_DECAY_AP)
      },
      company: {
        name: companyName || (hasAnchors ? 'Addiction Reduction Company' : 'Not detected'),
        type: companyType,
        job_points: jpAvailable,
        supports_jp_reduction: supportsJpReduction
      },
      jp_planner: {
        jp_available: jpAvailable,
        ap_after_all_jp: Math.max(0, sim.currentAp - jpAvailable),
        ap_after_all_jp_and_decay: Math.max(0, sim.currentAp - jpAvailable - DAILY_DECAY_AP),
        jp_to_clear_all: sim.currentAp,
        jp_to_below_100: Math.max(0, sim.currentAp - 99),
        jp_to_below_50: Math.max(0, sim.currentAp - 49),
        avg_daily_ap_gain_7d: avgDailyApGain7d,
        net_daily_ap_after_decay: netDailyApAfterDecay,
        recommended_daily_jp: Math.max(0, Math.ceil(avgDailyApGain7d - DAILY_DECAY_AP))
      },
      rehab_planner: {
        planned_xan_per_day: plannedXanPerDay,
        rehab_threshold_ap: rehabThresholdAp,
        today_tct_date: todayUtcStr,
        xanax_taken_today: xanaxTakenToday,
        ecstasy_taken_today: ecstasyTakenToday,
        xanax_remaining_today: Math.max(0, plannedXanPerDay - xanaxTakenToday),
        avg_daily_xanax_7d: Math.round((xanaxLast7dCount / 7) * 10) / 10,
        lifetime_rehabs: lifetimeRehabs,
        rehab_count_source: rehabCountSource,
        rehab_cost_discount_pct: rehabCostDiscountPct,
        session_cost: sessionCost,
        ap_per_session: rehabNow.next_session_ap,
        last_rehab: lastRehabEvent,
        now: rehabNow,
        active_plan: activeScenario,
        scenarios: scenarioOptions
      },
      stats: sim.stats,
      daily_series: dailySeries,
      event_counts: eventCounts,
      events: pagedEvents.items,
      pagination: pagedEvents.pagination
    };
  }

  static async updateSettings(userId, settings) {
    await addictionRepo.updateAddictionSettings(userId, settings);
    return await this.getOverview(userId);
  }

  static async updateMitigationSetting(userId, customPct) {
    return await this.updateSettings(userId, { custom_mitigation_pct: customPct });
  }
}

module.exports = AddictionService;
