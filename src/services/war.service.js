const warRepo = require('../repositories/war.repository');
const { paginateArray, DEFAULT_LIMIT } = require('../utils/pagination');

const NON_WIN_RESULTS = new Set(['Lost', 'Assist', 'Escape', 'Timeout', 'Stalemate', 'Special']);

function formatWarMeta(w) {
  const startTs = parseInt(w.start_timestamp, 10) || 0;
  const endTs = parseInt(w.end_timestamp, 10) || 0;
  const winnerId = parseInt(w.winner_faction_id, 10) || 0;
  const userFid = parseInt(w.user_faction_id, 10) || 0;

  let outcome = 'live';
  if (endTs > 0) {
    if (winnerId && winnerId === userFid) outcome = 'won';
    else if (winnerId && winnerId !== userFid) outcome = 'lost';
    else outcome = 'ended';
  }

  const insideRespect = Math.round((parseFloat(w.inside_respect) || 0) * 100) / 100;
  const outsideRespect = Math.round((parseFloat(w.outside_respect) || 0) * 100) / 100;

  return {
    war_id: w.war_id,
    user_faction_id: userFid,
    user_faction_name: w.user_faction_name,
    enemy_faction_id: parseInt(w.enemy_faction_id, 10) || 0,
    enemy_faction_name: w.enemy_faction_name,
    user_score: w.user_score,
    enemy_score: w.enemy_score,
    user_chain: w.user_chain,
    enemy_chain: w.enemy_chain,
    target_score: w.target_score,
    start_timestamp: startTs,
    end_timestamp: endTs,
    winner_faction_id: winnerId,
    is_active: endTs === 0,
    outcome,
    inside_hits: parseInt(w.inside_hits, 10) || 0,
    inside_respect: insideRespect,
    outside_hits: parseInt(w.outside_hits, 10) || 0,
    outside_respect: outsideRespect,
    war_attempts: parseInt(w.war_attempts, 10) || 0,
    incoming_hits: parseInt(w.incoming_hits, 10) || 0,
    total_respect: Math.round((insideRespect + outsideRespect) * 100) / 100
  };
}

class WarService {
  static async getWarOverview(
    userId,
    requestedWarId = null,
    {
      page = 1,
      limit = DEFAULT_LIMIT,
      view = 'hits',
      filter = 'all',
      search = '',
      warsPage = 1,
      warsLimit = DEFAULT_LIMIT
    } = {}
  ) {
    const rawWars = await warRepo.getRankedWarsWithSummary(userId);
    const wars = rawWars.map(formatWarMeta);

    const selectedWar =
      (requestedWarId ? wars.find((w) => w.war_id === requestedWarId) : null) ||
      wars.find((w) => w.is_active) ||
      wars[0] ||
      null;

    const rawHits = selectedWar
      ? await warRepo.getWarHitsInRange(userId, selectedWar.start_timestamp, selectedWar.end_timestamp)
      : [];

    const round2 = (v) => Math.round((v || 0) * 100) / 100;

    const hits = [];
    const targetMap = new Map();

    let insideCount = 0;
    let insideRespect = 0;
    let insideFfSum = 0;

    let outsideCount = 0;
    let outsideRespect = 0;
    let outsideFfSum = 0;

    let warAttemptsCount = 0;
    let incomingCount = 0;
    let incomingLossRespect = 0;
    let maxChain = 0;

    for (const row of rawHits) {
      const respectGain = parseFloat(row.respect_gain) || 0;
      const respectLoss = parseFloat(row.respect_loss) || 0;
      const fairFight = parseFloat(row.fair_fight) || 1;
      const chain = parseInt(row.chain, 10) || 0;
      const tsEnded = parseInt(row.timestamp_ended, 10) || 0;
      const tsStarted = parseInt(row.timestamp_started, 10) || tsEnded;
      const defFid = parseInt(row.defender_faction_id, 10) || 0;
      const isEnemyTarget = Boolean(selectedWar && selectedWar.enemy_faction_id && defFid === selectedWar.enemy_faction_id);

      let category;
      if (!row.is_outgoing) {
        category = 'incoming';
        incomingCount += 1;
        incomingLossRespect += respectLoss;
      } else if (row.is_ranked_war) {
        category = 'inside';
        insideCount += 1;
        insideRespect += respectGain;
        insideFfSum += fairFight;
      } else if (isEnemyTarget && NON_WIN_RESULTS.has(row.result)) {
        category = 'war_attempt';
        warAttemptsCount += 1;
      } else {
        category = 'outside';
        outsideCount += 1;
        outsideRespect += respectGain;
        outsideFfSum += fairFight;
      }

      if (row.is_outgoing && chain > maxChain) {
        maxChain = chain;
      }

      const normalized = {
        attack_id: String(row.attack_id),
        attack_code: row.attack_code || '',
        timestamp_started: tsStarted,
        timestamp_ended: tsEnded,
        is_outgoing: Boolean(row.is_outgoing),
        category,
        attacker_id: row.attacker_id,
        attacker_name: row.attacker_name || (row.is_stealth ? 'Stealthed' : 'Unknown'),
        attacker_faction_id: row.attacker_faction_id || 0,
        attacker_faction_name: row.attacker_faction_name || '',
        defender_id: row.defender_id,
        defender_name: row.defender_name || 'Unknown',
        defender_faction_id: defFid,
        defender_faction_name: row.defender_faction_name || '',
        result: row.result,
        is_ranked_war: Boolean(row.is_ranked_war),
        is_raid: Boolean(row.is_raid),
        is_stealth: Boolean(row.is_stealth),
        chain,
        respect_gain: round2(respectGain),
        respect_loss: round2(respectLoss),
        fair_fight: round2(fairFight),
        war_modifier: round2(parseFloat(row.war_modifier) || 1),
        retaliation_modifier: round2(parseFloat(row.retaliation_modifier) || 1),
        group_modifier: round2(parseFloat(row.group_modifier) || 1),
        overseas_modifier: round2(parseFloat(row.overseas_modifier) || 1),
        chain_bonus_modifier: round2(parseFloat(row.chain_bonus_modifier) || 1)
      };

      hits.push(normalized);

      if (row.is_outgoing && row.defender_id) {
        const key = `${category === 'war_attempt' ? 'inside' : category}::${row.defender_id}`;
        if (!targetMap.has(key)) {
          targetMap.set(key, {
            key,
            defender_id: row.defender_id,
            defender_name: normalized.defender_name,
            defender_faction_id: defFid,
            defender_faction_name: normalized.defender_faction_name,
            scope: category === 'outside' ? 'outside' : 'inside',
            wins: 0,
            attempts: 0,
            respect: 0,
            ff_sum: 0,
            last_hit: 0
          });
        }
        const agg = targetMap.get(key);
        if (category === 'war_attempt') {
          agg.attempts += 1;
        } else {
          agg.wins += 1;
          agg.respect += respectGain;
          agg.ff_sum += fairFight;
        }
        if (tsEnded > agg.last_hit) agg.last_hit = tsEnded;
      }
    }

    const totalOutgoing = insideCount + outsideCount + warAttemptsCount;
    const totalRespect = round2(insideRespect + outsideRespect);
    const estimatedEnergy = totalOutgoing * 25;

    const byTarget = Array.from(targetMap.values())
      .map((t) => ({
        ...t,
        respect: round2(t.respect),
        avg_ff: t.wins > 0 ? round2(t.ff_sum / t.wins) : 0
      }))
      .sort((a, b) => b.respect - a.respect || b.wins - a.wins);

    const activeView = view === 'targets' ? 'targets' : 'hits';
    const activeFilter = String(filter || 'all').toLowerCase();
    const q = String(search || '').trim().toLowerCase();

    const filteredHits = hits.filter((h) => {
      if (activeFilter !== 'all' && h.category !== activeFilter) return false;
      if (!q) return true;
      return (
        (h.defender_name || '').toLowerCase().includes(q) ||
        (h.attacker_name || '').toLowerCase().includes(q) ||
        (h.defender_faction_name || '').toLowerCase().includes(q) ||
        (h.attacker_faction_name || '').toLowerCase().includes(q) ||
        (h.result || '').toLowerCase().includes(q) ||
        String(h.defender_id || '').includes(q)
      );
    });

    const filteredTargets = byTarget.filter((t) => {
      if (activeFilter === 'inside' && t.scope !== 'inside') return false;
      if (activeFilter === 'outside' && t.scope !== 'outside') return false;
      if (activeFilter === 'war_attempt' && (t.scope !== 'inside' || t.attempts === 0)) return false;
      if (activeFilter === 'incoming') return false;
      if (!q) return true;
      return (
        (t.defender_name || '').toLowerCase().includes(q) ||
        (t.defender_faction_name || '').toLowerCase().includes(q) ||
        String(t.defender_id || '').includes(q)
      );
    });

    const pagedWars = paginateArray(wars, warsPage, warsLimit);
    const pagedList = paginateArray(activeView === 'targets' ? filteredTargets : filteredHits, page, limit);

    return {
      wars: pagedWars.items,
      wars_pagination: pagedWars.pagination,
      selected_war: selectedWar,
      summary: {
        inside_hits: insideCount,
        inside_respect: round2(insideRespect),
        inside_avg_ff: insideCount > 0 ? round2(insideFfSum / insideCount) : 0,
        inside_avg_respect: insideCount > 0 ? round2(insideRespect / insideCount) : 0,
        outside_hits: outsideCount,
        outside_respect: round2(outsideRespect),
        outside_avg_ff: outsideCount > 0 ? round2(outsideFfSum / outsideCount) : 0,
        outside_avg_respect: outsideCount > 0 ? round2(outsideRespect / outsideCount) : 0,
        war_attempts: warAttemptsCount,
        incoming_hits: incomingCount,
        incoming_respect_lost: round2(incomingLossRespect),
        total_outgoing_hits: totalOutgoing,
        total_respect_gained: totalRespect,
        estimated_energy_used: estimatedEnergy,
        respect_per_25e: totalOutgoing > 0 ? round2(totalRespect / totalOutgoing) : 0,
        max_chain: maxChain
      },
      counts: {
        hits: hits.length,
        targets: byTarget.length,
        wars: wars.length
      },
      view: activeView,
      by_target: activeView === 'targets' ? pagedList.items : [],
      hits: activeView === 'hits' ? pagedList.items : [],
      items: pagedList.items,
      pagination: pagedList.pagination
    };
  }
}

module.exports = WarService;
