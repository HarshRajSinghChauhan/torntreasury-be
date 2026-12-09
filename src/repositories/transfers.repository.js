const db = require('../config/db');

let tablesEnsuredPromise = null;

/**
 * Ensures transfer comment and player cache tables exist even before manual migration runs.
 */
async function ensureTransferTables() {
  if (!tablesEnsuredPromise) {
    tablesEnsuredPromise = (async () => {
      await db.query(`
        CREATE TABLE IF NOT EXISTS player_transfer_comments (
          id SERIAL PRIMARY KEY,
          user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          log_id VARCHAR(64) NOT NULL,
          comment TEXT NOT NULL DEFAULT '',
          updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT player_transfer_comments_user_log_unique UNIQUE (user_id, log_id)
        );
        CREATE INDEX IF NOT EXISTS idx_player_transfer_comments_user ON player_transfer_comments(user_id);

        CREATE TABLE IF NOT EXISTS torn_player_cache (
          player_id INT PRIMARY KEY,
          player_name VARCHAR(100) NOT NULL,
          updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
        );
      `);
    })().catch((err) => {
      tablesEnsuredPromise = null;
      throw err;
    });
  }
  return tablesEnsuredPromise;
}

/**
 * Fetches all direct non-trade player-to-player money transfer logs (4800 / 4810)
 * joined with any saved UI comments.
 */
async function getPlayerTransferLogs(userId) {
  await ensureTransferTables();

  const res = await db.query(
    `SELECT
       al.log_id,
       al.timestamp,
       al.log_code,
       al.category,
       al.title,
       al.data_payload,
       ptc.comment,
       ptc.updated_at AS comment_updated_at
     FROM archived_logs al
     LEFT JOIN player_transfer_comments ptc
       ON ptc.user_id = al.user_id AND ptc.log_id = al.log_id
     WHERE al.user_id = $1
       AND (
         al.log_code IN (4800, 4810)
         OR LOWER(al.category) = 'money sending'
         OR LOWER(al.title) IN ('money send', 'money receive')
       )
     ORDER BY al.timestamp DESC, al.id DESC`,
    [userId]
  );

  return res.rows;
}

/**
 * Resolves known player names from torn_player_cache and existing war_hits records.
 */
async function getKnownPlayerNames(userId, playerIds) {
  await ensureTransferTables();
  const ids = Array.from(new Set((playerIds || []).map((id) => parseInt(id, 10)).filter((id) => id > 0)));
  const nameMap = new Map();
  if (ids.length === 0) return nameMap;

  const [cacheRes, warRes] = await Promise.all([
    db.query(
      `SELECT player_id, player_name FROM torn_player_cache WHERE player_id = ANY($1::int[])`,
      [ids]
    ),
    db.query(
      `SELECT attacker_id AS pid, attacker_name AS pname
       FROM war_hits
       WHERE user_id = $1 AND attacker_id = ANY($2::int[]) AND attacker_name IS NOT NULL AND attacker_name <> ''
       UNION
       SELECT defender_id AS pid, defender_name AS pname
       FROM war_hits
       WHERE user_id = $1 AND defender_id = ANY($2::int[]) AND defender_name IS NOT NULL AND defender_name <> ''`,
      [userId, ids]
    ).catch(() => ({ rows: [] }))
  ]);

  for (const row of warRes.rows) {
    const pid = parseInt(row.pid, 10);
    if (pid > 0 && row.pname && !nameMap.has(pid)) {
      nameMap.set(pid, row.pname);
    }
  }

  for (const row of cacheRes.rows) {
    const pid = parseInt(row.player_id, 10);
    if (pid > 0 && row.player_name) {
      nameMap.set(pid, row.player_name);
    }
  }

  return nameMap;
}

/**
 * Returns player IDs from direct transfer logs that are not yet cached in torn_player_cache.
 */
async function getUncachedTransferPlayerIds(userId, limit = 15) {
  await ensureTransferTables();
  const res = await db.query(
    `SELECT DISTINCT pid FROM (
       SELECT NULLIF((data_payload->>'receiver')::int, 0) AS pid
       FROM archived_logs
       WHERE user_id = $1 AND (log_code = 4800 OR LOWER(title) = 'money send')
       UNION
       SELECT NULLIF((data_payload->>'sender')::int, 0) AS pid
       FROM archived_logs
       WHERE user_id = $1 AND (log_code = 4810 OR LOWER(title) = 'money receive')
     ) sub
     WHERE pid IS NOT NULL
       AND pid > 0
       AND NOT EXISTS (
         SELECT 1 FROM torn_player_cache tpc WHERE tpc.player_id = sub.pid
       )
     LIMIT $2`,
    [userId, limit]
  );

  return res.rows.map((r) => parseInt(r.pid, 10)).filter((id) => id > 0);
}

/**
 * Upserts resolved Torn player names into torn_player_cache.
 */
async function upsertPlayerNames(players) {
  await ensureTransferTables();
  if (!players || players.length === 0) return 0;

  const valid = players.filter((p) => parseInt(p.player_id, 10) > 0 && p.player_name);
  if (valid.length === 0) return 0;

  const res = await db.query(
    `INSERT INTO torn_player_cache (player_id, player_name, updated_at)
     SELECT pid, pname, CURRENT_TIMESTAMP
     FROM UNNEST($1::int[], $2::varchar[]) AS t(pid, pname)
     ON CONFLICT (player_id) DO UPDATE SET
       player_name = EXCLUDED.player_name,
       updated_at = CURRENT_TIMESTAMP`,
    [
      valid.map((p) => parseInt(p.player_id, 10)),
      valid.map((p) => String(p.player_name).slice(0, 100))
    ]
  );

  return res.rowCount || 0;
}

/**
 * Verifies the log exists for the user and saves or clears its user comment.
 */
async function upsertTransferComment(userId, logId, comment) {
  await ensureTransferTables();

  const logCheck = await db.query(
    `SELECT log_id FROM archived_logs WHERE user_id = $1 AND log_id = $2 LIMIT 1`,
    [userId, logId]
  );
  if (logCheck.rows.length === 0) {
    const err = new Error('Transfer log not found for this account.');
    err.statusCode = 404;
    throw err;
  }

  const normalized = String(comment || '').trim().slice(0, 500);
  if (!normalized) {
    await db.query(
      `DELETE FROM player_transfer_comments WHERE user_id = $1 AND log_id = $2`,
      [userId, logId]
    );
    return {
      log_id: logId,
      comment: '',
      updated_at: null
    };
  }

  const res = await db.query(
    `INSERT INTO player_transfer_comments (user_id, log_id, comment, updated_at)
     VALUES ($1, $2, $3, CURRENT_TIMESTAMP)
     ON CONFLICT (user_id, log_id) DO UPDATE SET
       comment = EXCLUDED.comment,
       updated_at = CURRENT_TIMESTAMP
     RETURNING log_id, comment, updated_at`,
    [userId, logId, normalized]
  );

  return res.rows[0];
}

module.exports = {
  getPlayerTransferLogs,
  getKnownPlayerNames,
  getUncachedTransferPlayerIds,
  upsertPlayerNames,
  upsertTransferComment
};
