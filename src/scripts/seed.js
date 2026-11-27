const db = require('../config/db');

async function seedData() {
  console.log('🌱 Seeding sample Torn City financial data...');
  const now = Math.floor(Date.now() / 1000);
  const oneDay = 86400;

  try {
    // 1. Clear existing seed data or insert if empty
    const checkSnapshots = await db.query('SELECT COUNT(*) FROM asset_snapshots');
    if (parseInt(checkSnapshots.rows[0].count, 10) === 0) {
      console.log('Inserting asset snapshots...');
      const snapshots = [
        {
          timestamp: now - oneDay * 7,
          pocket_money: 12500000.00,
          city_bank: 2000000000.00,
          cayman_bank: 450000000.00,
          faction_vault: 120000000.00,
          points_value: 45000000.00,
          casino_chips: 5000000.00,
          stock_value: 380000000.00,
          total_net_worth: 3012500000.00
        },
        {
          timestamp: now - oneDay * 3,
          pocket_money: 8200000.00,
          city_bank: 2000000000.00,
          cayman_bank: 480000000.00,
          faction_vault: 145000000.00,
          points_value: 46500000.00,
          casino_chips: 4500000.00,
          stock_value: 395000000.00,
          total_net_worth: 3079200000.00
        },
        {
          timestamp: now,
          pocket_money: 18450250.00,
          city_bank: 2000000000.00,
          cayman_bank: 520000000.00,
          faction_vault: 160000000.00,
          points_value: 48000000.00,
          casino_chips: 7500000.00,
          stock_value: 410000000.00,
          total_net_worth: 3163950250.00
        }
      ];

      for (const s of snapshots) {
        await db.query(
          `INSERT INTO asset_snapshots (timestamp, pocket_money, city_bank, cayman_bank, faction_vault, points_value, casino_chips, stock_value, total_net_worth)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [s.timestamp, s.pocket_money, s.city_bank, s.cayman_bank, s.faction_vault, s.points_value, s.casino_chips, s.stock_value, s.total_net_worth]
        );
      }
    }

    // 2. Bank Investments
    const checkBank = await db.query('SELECT COUNT(*) FROM bank_investments');
    if (parseInt(checkBank.rows[0].count, 10) === 0) {
      console.log('Inserting bank investment...');
      const started = now - (oneDay * 45); // started 45 days ago
      const duration = 90; // 3 months
      const maturity = started + (oneDay * duration);
      const principal = 2000000000.00; // 2 Billion Max Bank
      const interestRate = 18.25; // 18.25% for 3 months with 10/10 merits
      const expectedProfit = principal * (interestRate / 100);

      await db.query(
        `INSERT INTO bank_investments (started_timestamp, maturity_timestamp, duration_days, principal, interest_rate, expected_profit, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'active')`,
        [started, maturity, duration, principal, interestRate, expectedProfit]
      );
    }

    // 3. Mugging Casualties
    const checkMuggings = await db.query('SELECT COUNT(*) FROM muggings');
    if (parseInt(checkMuggings.rows[0].count, 10) === 0) {
      console.log('Inserting sample muggings...');
      const muggings = [
        {
          log_id: 'mug_inc_001',
          timestamp: now - 3600 * 4,
          is_incoming: true,
          target_id: 1984210,
          target_name: 'ViperX',
          amount: 2450000.00,
          is_stealth: false
        },
        {
          log_id: 'mug_inc_002',
          timestamp: now - 3600 * 28,
          is_incoming: true,
          target_id: 2481023,
          target_name: 'ShadowGhost',
          amount: 5120000.00,
          is_stealth: true
        },
        {
          log_id: 'mug_out_001',
          timestamp: now - 3600 * 12,
          is_incoming: false,
          target_id: 3109281,
          target_name: 'CarelessTrader',
          amount: 14850000.00,
          is_stealth: false
        },
        {
          log_id: 'mug_out_002',
          timestamp: now - 3600 * 50,
          is_incoming: false,
          target_id: 2894101,
          target_name: 'OverseasMule',
          amount: 8200000.00,
          is_stealth: true
        }
      ];

      for (const m of muggings) {
        await db.query(
          `INSERT INTO muggings (log_id, timestamp, is_incoming, target_id, target_name, amount, is_stealth)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (log_id) DO NOTHING`,
          [m.log_id, m.timestamp, m.is_incoming, m.target_id, m.target_name, m.amount, m.is_stealth]
        );
      }
    }

    // 4. Faction Vault Logs
    const checkVault = await db.query('SELECT COUNT(*) FROM faction_vault_logs');
    if (parseInt(checkVault.rows[0].count, 10) === 0) {
      console.log('Inserting sample vault transactions...');
      const vaultLogs = [
        { log_id: 'vault_01', timestamp: now - 3600 * 48, action_type: 'deposit', amount: 50000000.00, balance_after: 110000000.00 },
        { log_id: 'vault_02', timestamp: now - 3600 * 24, action_type: 'deposit', amount: 35000000.00, balance_after: 145000000.00 },
        { log_id: 'vault_03', timestamp: now - 3600 * 6, action_type: 'deposit', amount: 15000000.00, balance_after: 160000000.00 }
      ];

      for (const v of vaultLogs) {
        await db.query(
          `INSERT INTO faction_vault_logs (log_id, timestamp, action_type, amount, balance_after)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (log_id) DO NOTHING`,
          [v.log_id, v.timestamp, v.action_type, v.amount, v.balance_after]
        );
      }
    }

    // 5. Itemized Inventory & COGS
    const checkInventory = await db.query('SELECT COUNT(*) FROM inventory_items');
    if (parseInt(checkInventory.rows[0].count, 10) === 0) {
      console.log('Inserting inventory items for COGS...');
      const items = [
        { item_id: 258, item_name: 'Chamois Plushie', country: 'Switzerland', qty_bought: 500, total_buy_cost: 200000.00, qty_sold: 450, total_revenue: 3825000.00, fees_paid: 11475.00 },
        { item_id: 260, item_name: 'Jaguar Plushie', country: 'Mexico', qty_bought: 600, total_buy_cost: 6000000.00, qty_sold: 520, total_revenue: 9360000.00, fees_paid: 28080.00 },
        { item_id: 261, item_name: 'Kitsune Plushie', country: 'Japan', qty_bought: 400, total_buy_cost: 5600000.00, qty_sold: 380, total_revenue: 9120000.00, fees_paid: 27360.00 },
        { item_id: 264, item_name: 'Red Fox Plushie', country: 'United Kingdom', qty_bought: 750, total_buy_cost: 750000.00, qty_sold: 700, total_revenue: 35000000.00, fees_paid: 105000.00 },
        { item_id: 384, item_name: 'Camel Plushie', country: 'United Arab Emirates', qty_bought: 350, total_buy_cost: 4900000.00, qty_sold: 300, total_revenue: 8100000.00, fees_paid: 24300.00 },
        { item_id: 263, item_name: 'Monkey Plushie', country: 'Argentina', qty_bought: 450, total_buy_cost: 180000.00, qty_sold: 400, total_revenue: 19200000.00, fees_paid: 57600.00 },
        { item_id: 206, item_name: 'Xanax', country: 'South Africa', qty_bought: 250, total_buy_cost: 207500000.00, qty_sold: 210, total_revenue: 178500000.00, fees_paid: 535500.00 },
        { item_id: 274, item_name: 'Ceibo Flower', country: 'Argentina', qty_bought: 600, total_buy_cost: 3000000.00, qty_sold: 500, total_revenue: 5500000.00, fees_paid: 16500.00 }
      ];

      for (const item of items) {
        await db.query(
          `INSERT INTO inventory_items (item_id, item_name, country, qty_bought, total_buy_cost, qty_sold, total_revenue, fees_paid)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (item_name) DO UPDATE SET
             qty_bought = EXCLUDED.qty_bought,
             total_buy_cost = EXCLUDED.total_buy_cost,
             qty_sold = EXCLUDED.qty_sold,
             total_revenue = EXCLUDED.total_revenue,
             fees_paid = EXCLUDED.fees_paid,
             updated_at = CURRENT_TIMESTAMP`,
          [item.item_id, item.item_name, item.country, item.qty_bought, item.total_buy_cost, item.qty_sold, item.total_revenue, item.fees_paid]
        );
      }
    }

    // 6. Archived logs
    const checkLogs = await db.query('SELECT COUNT(*) FROM archived_logs');
    if (parseInt(checkLogs.rows[0].count, 10) === 0) {
      console.log('Inserting sample financial activity logs...');
      const logs = [
        {
          log_id: 'log_001',
          timestamp: now - 1800,
          log_code: 4810,
          category: 'Bazaar',
          title: 'Sold 10x Xanax for $8,500,000 on your bazaar',
          data_payload: { buyer_id: 2901923, item: 'Xanax', qty: 10, price_each: 850000 }
        },
        {
          log_id: 'log_002',
          timestamp: now - 3600 * 2,
          log_code: 3720,
          category: 'Travel',
          title: 'Purchased 29x Chamois Plushie in Switzerland for $11,600',
          data_payload: { country: 'Switzerland', item: 'Chamois Plushie', qty: 29, cost: 11600 }
        },
        {
          log_id: 'log_003',
          timestamp: now - 3600 * 4,
          log_code: 8150,
          category: 'Attack',
          title: 'Lost $2,450,000 to mugger ViperX',
          data_payload: { attacker_id: 1984210, attacker_name: 'ViperX', stolen: 2450000 }
        },
        {
          log_id: 'log_004',
          timestamp: now - 3600 * 6,
          log_code: 5210,
          category: 'Vault',
          title: 'Deposited $15,000,000 into faction vault',
          data_payload: { faction_id: 9812, amount: 15000000 }
        },
        {
          log_id: 'log_005',
          timestamp: now - 3600 * 12,
          log_code: 8151,
          category: 'Attack',
          title: 'Mugged CarelessTrader for $14,850,000',
          data_payload: { defender_id: 3109281, defender_name: 'CarelessTrader', stolen: 14850000 }
        }
      ];

      for (const log of logs) {
        await db.query(
          `INSERT INTO archived_logs (log_id, timestamp, log_code, category, title, data_payload)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (log_id) DO NOTHING`,
          [log.log_id, log.timestamp, log.log_code, log.category, log.title, JSON.stringify(log.data_payload)]
        );
      }
    }

    console.log('✅ Seeding completed successfully!');
  } catch (err) {
    console.error('❌ Seeding failed:', err);
  } finally {
    await db.pool.end();
  }
}

if (require.main === module) {
  seedData();
}

module.exports = seedData;
