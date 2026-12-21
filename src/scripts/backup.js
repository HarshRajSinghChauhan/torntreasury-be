const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const db = require('../config/db');

const BACKUP_TABLES = [
  'users',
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
  'torn_player_cache',
  'torn_property_catalog',
  'user_properties_state',
  'user_budget_settings',
  'user_budget_items'
];

const TABLE_ORDER_BY = {
  users: 'created_at ASC, id ASC',
  torn_player_cache: 'player_id ASC',
  torn_property_catalog: 'property_type ASC',
  user_properties_state: 'user_id ASC',
  user_budget_settings: 'user_id ASC'
};

async function runBackup() {
  const customOut = process.argv[2];
  const now = new Date();
  const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const defaultDir = path.resolve(__dirname, '../../backups');
  const outPath = customOut
    ? path.resolve(process.cwd(), customOut)
    : path.join(defaultDir, `torntreasury_backup_${stamp}.json.gz`);

  fs.mkdirSync(path.dirname(outPath), { recursive: true });

  console.log('💾 Starting atomic read-only database backup...');
  const client = await db.pool.connect();

  try {
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');

    const tables = {};
    const counts = {};

    for (const tbl of BACKUP_TABLES) {
      const orderCol = TABLE_ORDER_BY[tbl] || 'id ASC';
      const res = await client.query(`SELECT * FROM ${tbl} ORDER BY ${orderCol}`);
      tables[tbl] = res.rows;
      counts[tbl] = res.rows.length;
    }

    await client.query('COMMIT');

    const payload = {
      format: 'torntreasury-pg-backup-v1',
      created_at: now.toISOString(),
      table_order: BACKUP_TABLES,
      counts,
      tables
    };

    const compressed = zlib.gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'), { level: 9 });
    fs.writeFileSync(outPath, compressed);

    // Verify integrity and exact row count parity from the written file
    const verified = JSON.parse(zlib.gunzipSync(fs.readFileSync(outPath)).toString('utf8'));
    for (const tbl of BACKUP_TABLES) {
      const writtenLen = Array.isArray(verified.tables?.[tbl]) ? verified.tables[tbl].length : -1;
      if (writtenLen !== counts[tbl]) {
        throw new Error(`Verification mismatch for ${tbl}: db=${counts[tbl]}, file=${writtenLen}`);
      }
    }

    const sizeKb = (compressed.length / 1024).toFixed(1);
    console.log('📊 Backed up row counts (100% verified):', counts);
    console.log(`✅ Backup saved: ${outPath} (${sizeKb} KB compressed)`);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('❌ Backup failed:', err);
    process.exitCode = 1;
  } finally {
    client.release();
    await db.pool.end();
  }
}

runBackup();
