const db = require('../config/db');

async function getLatestHitTimestamp(userId) {
  const result = await db.query(
    `SELECT timestamp_ended FROM war_hits WHERE user_id = $1 ORDER BY timestamp_ended DESC LIMIT 1`,
    [userId]
  );
  return result.rows[0]?.timestamp_ended ? parseInt(result.rows[0].timestamp_ended, 10) : null;
}

async function insertWarHitsBatch(userId, hitsList) {
  if (!hitsList || hitsList.length === 0) return 0;

  const res = await db.query(
    `INSERT INTO war_hits (
       user_id, attack_id, attack_code, timestamp_started, timestamp_ended, is_outgoing,
       attacker_id, attacker_name, attacker_faction_id, attacker_faction_name,
       defender_id, defender_name, defender_faction_id, defender_faction_name,
       result, is_ranked_war, is_raid, is_stealth, chain, respect_gain, respect_loss,
       fair_fight, war_modifier, retaliation_modifier, group_modifier, overseas_modifier, chain_bonus_modifier
     )
     SELECT
       $1, *
     FROM UNNEST(
       $2::bigint[], $3::varchar[], $4::bigint[], $5::bigint[], $6::boolean[],
       $7::int[], $8::varchar[], $9::int[], $10::varchar[],
       $11::int[], $12::varchar[], $13::int[], $14::varchar[],
       $15::varchar[], $16::boolean[], $17::boolean[], $18::boolean[], $19::int[], $20::numeric[], $21::numeric[],
       $22::numeric[], $23::numeric[], $24::numeric[], $25::numeric[], $26::numeric[], $27::numeric[]
     )
     ON CONFLICT (user_id, attack_id) DO NOTHING`,
    [
      userId,
      hitsList.map((h) => parseInt(h.attack_id, 10)),
      hitsList.map((h) => String(h.attack_code || '')),
      hitsList.map((h) => parseInt(h.timestamp_started, 10) || 0),
      hitsList.map((h) => parseInt(h.timestamp_ended, 10) || 0),
      hitsList.map((h) => Boolean(h.is_outgoing)),
      hitsList.map((h) => (h.attacker_id ? parseInt(h.attacker_id, 10) : null)),
      hitsList.map((h) => String(h.attacker_name || '')),
      hitsList.map((h) => (h.attacker_faction_id ? parseInt(h.attacker_faction_id, 10) : 0)),
      hitsList.map((h) => String(h.attacker_faction_name || '')),
      hitsList.map((h) => (h.defender_id ? parseInt(h.defender_id, 10) : null)),
      hitsList.map((h) => String(h.defender_name || '')),
      hitsList.map((h) => (h.defender_faction_id ? parseInt(h.defender_faction_id, 10) : 0)),
      hitsList.map((h) => String(h.defender_faction_name || '')),
      hitsList.map((h) => String(h.result || 'Attacked')),
      hitsList.map((h) => Boolean(h.is_ranked_war)),
      hitsList.map((h) => Boolean(h.is_raid)),
      hitsList.map((h) => Boolean(h.is_stealth)),
      hitsList.map((h) => parseInt(h.chain, 10) || 0),
      hitsList.map((h) => parseFloat(h.respect_gain) || 0),
      hitsList.map((h) => parseFloat(h.respect_loss) || 0),
      hitsList.map((h) => parseFloat(h.fair_fight) || 1),
      hitsList.map((h) => parseFloat(h.war_modifier) || 1),
      hitsList.map((h) => parseFloat(h.retaliation_modifier) || 1),
      hitsList.map((h) => parseFloat(h.group_modifier) || 1),
      hitsList.map((h) => parseFloat(h.overseas_modifier) || 1),
      hitsList.map((h) => parseFloat(h.chain_bonus_modifier) || 1)
    ]
  );

  return res.rowCount || 0;
}

async function upsertRankedWarsBatch(userId, warsList) {
  if (!warsList || warsList.length === 0) return 0;

  const res = await db.query(
    `INSERT INTO ranked_wars (
       user_id, war_id, user_faction_id, user_faction_name, enemy_faction_id, enemy_faction_name,
       user_score, enemy_score, user_chain, enemy_chain, target_score,
       start_timestamp, end_timestamp, winner_faction_id, updated_at
     )
     SELECT $1, *, CURRENT_TIMESTAMP
     FROM UNNEST(
       $2::int[], $3::int[], $4::varchar[], $5::int[], $6::varchar[],
       $7::int[], $8::int[], $9::int[], $10::int[], $11::int[],
       $12::bigint[], $13::bigint[], $14::int[]
     )
     ON CONFLICT (user_id, war_id) DO UPDATE SET
       user_faction_id = EXCLUDED.user_faction_id,
       user_faction_name = EXCLUDED.user_faction_name,
       enemy_faction_id = EXCLUDED.enemy_faction_id,
       enemy_faction_name = EXCLUDED.enemy_faction_name,
       user_score = EXCLUDED.user_score,
       enemy_score = EXCLUDED.enemy_score,
       user_chain = EXCLUDED.user_chain,
       enemy_chain = EXCLUDED.enemy_chain,
       target_score = EXCLUDED.target_score,
       start_timestamp = EXCLUDED.start_timestamp,
       end_timestamp = EXCLUDED.end_timestamp,
       winner_faction_id = EXCLUDED.winner_faction_id,
       updated_at = CURRENT_TIMESTAMP
     WHERE
       ranked_wars.user_score IS DISTINCT FROM EXCLUDED.user_score
       OR ranked_wars.enemy_score IS DISTINCT FROM EXCLUDED.enemy_score
       OR ranked_wars.user_chain IS DISTINCT FROM EXCLUDED.user_chain
       OR ranked_wars.enemy_chain IS DISTINCT FROM EXCLUDED.enemy_chain
       OR ranked_wars.end_timestamp IS DISTINCT FROM EXCLUDED.end_timestamp
       OR ranked_wars.winner_faction_id IS DISTINCT FROM EXCLUDED.winner_faction_id`,
    [
      userId,
      warsList.map((w) => parseInt(w.war_id, 10)),
      warsList.map((w) => (w.user_faction_id ? parseInt(w.user_faction_id, 10) : null)),
      warsList.map((w) => String(w.user_faction_name || '')),
      warsList.map((w) => (w.enemy_faction_id ? parseInt(w.enemy_faction_id, 10) : null)),
      warsList.map((w) => String(w.enemy_faction_name || '')),
      warsList.map((w) => parseInt(w.user_score, 10) || 0),
      warsList.map((w) => parseInt(w.enemy_score, 10) || 0),
      warsList.map((w) => parseInt(w.user_chain, 10) || 0),
      warsList.map((w) => parseInt(w.enemy_chain, 10) || 0),
      warsList.map((w) => parseInt(w.target_score, 10) || 0),
      warsList.map((w) => parseInt(w.start_timestamp, 10) || 0),
      warsList.map((w) => parseInt(w.end_timestamp, 10) || 0),
      warsList.map((w) => parseInt(w.winner_faction_id, 10) || 0)
    ]
  );

  return res.rowCount || 0;
}

async function getRankedWarsWithSummary(userId) {
  const res = await db.query(
    `SELECT
       w.*,
       COUNT(h.id) FILTER (WHERE h.is_outgoing AND h.is_ranked_war) AS inside_hits,
       COALESCE(SUM(h.respect_gain) FILTER (WHERE h.is_outgoing AND h.is_ranked_war), 0) AS inside_respect,
       COUNT(h.id) FILTER (
         WHERE h.is_outgoing
           AND NOT h.is_ranked_war
           AND h.defender_faction_id = w.enemy_faction_id
           AND h.result IN ('Lost', 'Assist', 'Escape', 'Timeout', 'Stalemate', 'Special')
       ) AS war_attempts,
       COUNT(h.id) FILTER (
         WHERE h.is_outgoing
           AND NOT h.is_ranked_war
           AND NOT (
             h.defender_faction_id = w.enemy_faction_id
             AND h.result IN ('Lost', 'Assist', 'Escape', 'Timeout', 'Stalemate', 'Special')
           )
       ) AS outside_hits,
       COALESCE(SUM(h.respect_gain) FILTER (
         WHERE h.is_outgoing
           AND NOT h.is_ranked_war
           AND NOT (
             h.defender_faction_id = w.enemy_faction_id
             AND h.result IN ('Lost', 'Assist', 'Escape', 'Timeout', 'Stalemate', 'Special')
           )
       ), 0) AS outside_respect,
       COUNT(h.id) FILTER (WHERE NOT h.is_outgoing) AS incoming_hits
     FROM ranked_wars w
     LEFT JOIN war_hits h
       ON h.user_id = w.user_id
       AND h.timestamp_ended >= w.start_timestamp
       AND (w.end_timestamp = 0 OR h.timestamp_ended <= w.end_timestamp)
     WHERE w.user_id = $1
     GROUP BY w.id
     HAVING w.end_timestamp = 0 OR COUNT(h.id) FILTER (WHERE h.is_outgoing) > 0
     ORDER BY w.start_timestamp DESC`,
    [userId]
  );
  return res.rows;
}

async function getWarHitsInRange(userId, startTs = 0, endTs = 0) {
  const res = await db.query(
    `SELECT * FROM war_hits
     WHERE user_id = $1
       AND timestamp_ended >= $2
       AND ($3::bigint = 0 OR timestamp_ended <= $3::bigint)
     ORDER BY timestamp_ended DESC, attack_id DESC`,
    [userId, startTs, endTs]
  );
  return res.rows;
}

module.exports = {
  getLatestHitTimestamp,
  insertWarHitsBatch,
  upsertRankedWarsBatch,
  getRankedWarsWithSummary,
  getWarHitsInRange
};
