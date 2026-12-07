const addictionRepo = require('../repositories/addiction.repository');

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

function calcDrugAp(baseAp, mitigationPct) {
  if (!baseAp || baseAp <= 0) return 0;
  return Math.max(1, Math.floor(baseAp * (1 - mitigationPct / 100)));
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

function simulateTimeline(logs, nowSec, mitigationPct, snapToAnchors = true) {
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
      payload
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

    const { code, payload, title, ts, log_id } = item;
    const drugMeta = DRUG_BASE_AP[code];

    if (drugMeta) {
      const apGain = calcDrugAp(drugMeta.baseAp, mitigationPct);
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
        detail: `Base +${drugMeta.baseAp} AP`,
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
    } else if (title.toLowerCase().includes('rehab')) {
      const prevAp = ap;
      // If Torn rehab log appears, approximate drop or mark rehab event
      const reduced = parseInt(payload.addiction_reduced || 0, 10);
      ap = reduced > 0 ? Math.max(0, ap - reduced) : 0;
      events.push({
        id: log_id,
        timestamp: ts,
        type: 'rehab',
        label: 'Switzerland Rehab',
        detail: title,
        ap_delta: -(prevAp - ap),
        ap_after: ap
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
  // Evaluate standard 5% increments (and 2% merit increments) preferring 0% on ties
  const candidates = [0, 2, 4, 6, 8, 10, 12, 14, 15, 16, 18, 20, 22, 24, 25, 26, 28, 30, 32, 34, 35, 36, 38, 40, 42, 44, 45, 46, 48, 50];
  for (const pct of candidates) {
    const sim = simulateTimeline(logs, nowSec, pct, false);
    if (sim.anchorCount > 0 && sim.anchorError < bestErr) {
      bestErr = sim.anchorError;
      bestPct = pct;
      if (bestErr === 0) break;
    }
  }
  return { bestPct, bestErr };
}

class AddictionService {
  static async getOverview(userId) {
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

    if (customPct !== null && !isNaN(customPct)) {
      effectiveMitigationPct = customPct;
      calibrationSource = 'manual';
    } else if (factionPct + meritPct > 0) {
      effectiveMitigationPct = Math.min(50, factionPct + meritPct);
      calibrationSource = 'live_perks';
    } else if (hasAnchors) {
      const { bestPct } = calibrateMitigationFromAnchors(logs, nowSec);
      effectiveMitigationPct = bestPct;
      calibrationSource = 'anchor_calibrated';
    }

    const sim = simulateTimeline(logs, nowSec, effectiveMitigationPct, true);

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
        xanax: calcDrugAp(35, effectiveMitigationPct),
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
      stats: sim.stats,
      daily_series: dailySeries,
      events: sim.events.slice(0, 60)
    };
  }

  static async updateMitigationSetting(userId, customPct) {
    await addictionRepo.setCustomMitigation(userId, customPct);
    return await this.getOverview(userId);
  }
}

module.exports = AddictionService;
