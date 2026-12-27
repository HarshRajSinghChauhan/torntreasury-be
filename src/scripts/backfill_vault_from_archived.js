const db = require('../config/db');
const vaultRepo = require('../repositories/vault.repository');
const { parseVaultLogEntry } = require('../utils/vaultLogParser');

/**
 * Idempotently backfills missing `faction_vault_logs` rows (including code 6795
 * Organized Crime payouts) from `archived_logs` for all users (or a given email).
 */
async function run() {
  const emailArg = process.argv[2] ? String(process.argv[2]).trim() : null;
  const usersRes = emailArg
    ? await db.query('SELECT id, email FROM users WHERE LOWER(email) = LOWER($1)', [emailArg])
    : await db.query('SELECT id, email FROM users');

  for (const user of usersRes.rows) {
    const logsRes = await db.query(
      `SELECT log_id, timestamp, log_code, title, data_payload
       FROM archived_logs
       WHERE user_id = $1
         AND (
           log_code IN (6726, 6736, 6738, 6795)
           OR LOWER(title) LIKE '%faction deposit%'
           OR LOWER(title) LIKE '%faction withdraw%'
           OR LOWER(title) LIKE '%faction give money receive%'
           OR LOWER(title) LIKE '%faction money balance change receive%'
           OR LOWER(title) LIKE '%faction payout money balance receive%'
         )
       ORDER BY timestamp ASC, id ASC`,
      [user.id]
    );

    const parsed = [];
    const existingRes = await db.query(
      `SELECT log_id, timestamp, action_type, amount FROM faction_vault_logs WHERE user_id = $1`,
      [user.id]
    );
    const existingIds = new Set(existingRes.rows.map((r) => String(r.log_id)));
    const existingSignatures = new Map();
    for (const r of existingRes.rows) {
      const sig = `${r.timestamp}|${r.action_type}|${parseFloat(r.amount)}`;
      existingSignatures.set(sig, (existingSignatures.get(sig) || 0) + 1);
    }

    const candidateSigCounts = new Map();
    for (const row of logsRes.rows) {
      const ev = parseVaultLogEntry({
        logId: row.log_id,
        timestamp: row.timestamp,
        logCode: row.log_code,
        title: row.title,
        data: row.data_payload
      });
      if (!ev) continue;
      if (existingIds.has(ev.log_id)) continue;

      const sig = `${ev.timestamp}|${ev.action_type}|${parseFloat(ev.amount)}`;
      const seenCandidateCount = (candidateSigCounts.get(sig) || 0) + 1;
      candidateSigCounts.set(sig, seenCandidateCount);
      if ((existingSignatures.get(sig) || 0) >= seenCandidateCount) continue;

      parsed.push(ev);
    }

    const inserted = await vaultRepo.insertVaultLogsBatch(user.id, parsed);
    const summary = await vaultRepo.getVaultSummary(user.id);
    console.log(JSON.stringify({
      email: user.email,
      archived_candidates: logsRes.rows.length,
      parsed_vault_events: parsed.length,
      vault_logs_inserted: inserted,
      vault_summary: summary
    }, null, 2));
  }

  await db.pool.end();
}

if (require.main === module) {
  run().catch(async (err) => {
    console.error('Vault backfill failed:', err);
    await db.pool.end();
    process.exit(1);
  });
}

module.exports = { run };
