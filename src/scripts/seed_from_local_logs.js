const fs = require('fs');
const path = require('path');
const db = require('../config/db');
const logsRepo = require('../repositories/logs.repository');
const inventoryRepo = require('../repositories/inventory.repository');
const vaultRepo = require('../repositories/vault.repository');
const muggingsRepo = require('../repositories/muggings.repository');

const LOGS_DIR = path.join(__dirname, '..', '..', 'data', 'logs');

const files = [
  '2026-11-23.json',
  '2026-11-24.json',
  '2026-11-25.json',
  '2026-11-26.json',
  '2026-11-27.json',
  '2026-11-28.json',
  '2026-11-29.json',
  '2026-11-30.json'
];

async function run() {
  const allLogs = [];
  for (const f of files) {
    const filePath = path.join(LOGS_DIR, f);
    if (fs.existsSync(filePath)) {
      const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      allLogs.push(...data);
    }
  }

  console.log(`Loaded ${allLogs.length} logs from local storage.`);

  const archivedLogsToInsert = [];
  const vaultLogsToInsert = [];
  const muggingsToInsert = [];

  for (const log of allLogs) {
    archivedLogsToInsert.push({
      log_id: log.log_id,
      timestamp: log.timestamp,
      log_code: log.log_code || 0,
      category: log.category || 'General',
      title: log.title || '',
      data_payload: log.data || {}
    });

    const titleLower = (log.title || '').toLowerCase();
    const logCode = parseInt(log.log_code, 10);
    const entryData = log.data || {};

    // Vault deposits / withdrawals
    if (logCode === 6726 || titleLower.includes('faction deposit')) {
      const amount = parseFloat(entryData.money_deposited || entryData.money || entryData.amount || 0);
      if (amount > 0) {
        vaultLogsToInsert.push({
          log_id: `vault_${log.log_id}`,
          timestamp: log.timestamp,
          action_type: 'deposit',
          amount: amount,
          balance_after: null
        });
      }
    } else if (logCode === 6727 || logCode === 6736 || titleLower.includes('faction withdraw') || titleLower.includes('faction give money receive')) {
      const amount = parseFloat(entryData.money_withdrawn || entryData.money_given || entryData.money || entryData.amount || 0);
      if (amount > 0) {
        vaultLogsToInsert.push({
          log_id: `vault_${log.log_id}`,
          timestamp: log.timestamp,
          action_type: 'withdrawal',
          amount: amount,
          balance_after: null
        });
      }
    }

    // Muggings
    if (logCode === 8156 || titleLower.includes('mug receive')) {
      const stolen = parseFloat(entryData.money_mugged || entryData.amount || 0);
      if (stolen > 0) {
        muggingsToInsert.push({
          log_id: `log_mug_${log.log_id}`,
          timestamp: log.timestamp,
          is_incoming: true,
          target_id: entryData.attacker || null,
          target_name: entryData.anonymous ? 'Stealthed Mugger' : (entryData.attacker ? `Player [${entryData.attacker}]` : 'Anonymous Mugger'),
          amount: stolen,
          is_stealth: Boolean(entryData.anonymous)
        });
      }
    }
  }

  const targetEmail = process.argv[2] || 'harshraj.singhchauhan567@gmail.com';
  const userRes = await db.query('SELECT id FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1', [targetEmail]);
  if (userRes.rows.length === 0) {
    throw new Error(`User not found for email: ${targetEmail}`);
  }
  const userId = userRes.rows[0].id;

  console.log(`Inserting ${archivedLogsToInsert.length} archived logs for user ${userId}...`);
  const insertedArchived = await logsRepo.insertArchivedLogsBatch(userId, archivedLogsToInsert);
  console.log(`Inserted ${insertedArchived} new archived logs into database.`);

  if (vaultLogsToInsert.length > 0) {
    const insertedVault = await vaultRepo.insertVaultLogsBatch(userId, vaultLogsToInsert);
    console.log(`Inserted ${insertedVault} new vault logs into database.`);
  }

  if (muggingsToInsert.length > 0) {
    const insertedMugs = await muggingsRepo.insertMuggingsBatch(userId, muggingsToInsert);
    console.log(`Inserted ${insertedMugs} new muggings into database.`);
  }

  console.log('Rebuilding inventory ledger from all archived logs...');
  const itemCount = await inventoryRepo.rebuildInventoryFromArchivedLogs(userId);
  console.log(`Successfully rebuilt ${itemCount} items in database inventory ledger.`);

  process.exit(0);
}

run().catch(err => {
  console.error('Error seeding logs to database:', err);
  process.exit(1);
});
