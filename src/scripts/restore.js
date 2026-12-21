const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const db = require('../config/db');

const SERIAL_TABLES = [
  'asset_snapshots',
  'bank_investments',
  'muggings',
  'faction_vault_logs',
  'archived_logs',
  'inventory_items',
  'cayman_logs',
  'ranked_wars',
  'war_hits',
  'player_transfer_comments',
  'user_budget_items'
];

async function runRestore() {
  const args = process.argv.slice(2);
  const fileArg = args.find((a) => !a.startsWith('--'));
  const isConfirmed = args.includes('--confirm');

  if (!fileArg) {
    console.error('Usage: npm run restore -- <path-to-backup.json.gz> [--confirm]');
    console.error('Without --confirm, runs a non-destructive validation + transactional rollback dry-run.');
    process.exit(1);
  }

  const filePath = path.resolve(process.cwd(), fileArg);
  if (!fs.existsSync(filePath)) {
    console.error(`❌ Backup file not found: ${filePath}`);
    process.exit(1);
  }

  const rawBuf = fs.readFileSync(filePath);
  const jsonStr = filePath.endsWith('.gz') ? zlib.gunzipSync(rawBuf).toString('utf8') : rawBuf.toString('utf8');
  const backup = JSON.parse(jsonStr);

  if (backup.format !== 'torntreasury-pg-backup-v1' || !Array.isArray(backup.table_order)) {
    throw new Error('Invalid TornTreasury backup format');
  }

  console.log(`📦 Loaded backup (${backup.created_at}) with tables:`, backup.counts);
  console.log(isConfirmed
    ? '⚠️  LIVE RESTORE MODE (--confirm): replacing all table data inside a single transaction...'
    : '🧪 DRY-RUN MODE (no --confirm): validating restore inside a rolled-back transaction...');

  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');

    // Clear tables in reverse FK dependency order
    const reverseOrder = [...backup.table_order].reverse();
    await client.query(`TRUNCATE TABLE ${reverseOrder.join(', ')} RESTART IDENTITY CASCADE`);

    const restoredCounts = {};
    for (const tbl of backup.table_order) {
      const rows = backup.tables[tbl] || [];
      if (rows.length > 0) {
        await client.query(
          `INSERT INTO ${tbl} SELECT * FROM jsonb_populate_recordset(NULL::${tbl}, $1::jsonb)`,
          [JSON.stringify(rows)]
        );
      }
      if (SERIAL_TABLES.includes(tbl)) {
        await client.query(
          `SELECT setval(pg_get_serial_sequence($1, 'id'), COALESCE((SELECT MAX(id) FROM ${tbl}), 1), (SELECT COUNT(*) > 0 FROM ${tbl}))`,
          [tbl]
        );
      }

      const cntRes = await client.query(`SELECT COUNT(*) FROM ${tbl}`);
      restoredCounts[tbl] = parseInt(cntRes.rows[0].count, 10);
      if (restoredCounts[tbl] !== rows.length) {
        throw new Error(`Row count mismatch after restore on ${tbl}: expected=${rows.length}, actual=${restoredCounts[tbl]}`);
      }
    }

    if (isConfirmed) {
      await client.query('COMMIT');
      console.log('✅ Restore committed cleanly! Verified row counts:', restoredCounts);
    } else {
      await client.query('ROLLBACK');
      console.log('✅ Dry-run restore passed 100% (rolled back safely). Verified counts:', restoredCounts);
      console.log('   Run again with --confirm to apply to the database.');
    }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('❌ Restore failed (rolled back cleanly):', err);
    process.exitCode = 1;
  } finally {
    client.release();
    await db.pool.end();
  }
}

runRestore();
