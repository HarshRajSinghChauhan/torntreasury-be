const crypto = require('crypto');
const db = require('../config/db');
const { encryptSecret, decryptSecret, maskApiKey } = require('../utils/crypto');

const USER_CACHE_TTL_MS = 60 * 1000;
const userByIdCache = new Map();

function invalidateUserCache(userId) {
  if (userId) userByIdCache.delete(userId);
}

async function findByEmail(email) {
  const res = await db.query(
    `SELECT * FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1`,
    [String(email).trim()]
  );
  return res.rows[0] || null;
}

async function findById(id) {
  const cached = userByIdCache.get(id);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.row;
  }

  const res = await db.query(
    `SELECT id, email, role, torn_api_key, last_synced_at, created_at, updated_at FROM users WHERE id = $1 LIMIT 1`,
    [id]
  );
  const row = res.rows[0] || null;
  if (row) {
    userByIdCache.set(id, { row, expiresAt: Date.now() + USER_CACHE_TTL_MS });
  }
  return row;
}

async function createUser({ email, passwordHash, tornApiKey = null, role = 'user' }) {
  const id = crypto.randomUUID();
  const encryptedKey = tornApiKey ? encryptSecret(tornApiKey.trim()) : null;

  const res = await db.query(
    `INSERT INTO users (id, email, password_hash, torn_api_key, role)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, email, role, torn_api_key, last_synced_at, created_at, updated_at`,
    [id, String(email).trim().toLowerCase(), passwordHash, encryptedKey, role]
  );
  return res.rows[0];
}

async function updateTornApiKey(userId, plainApiKey) {
  const encryptedKey = plainApiKey ? encryptSecret(plainApiKey.trim()) : null;
  const res = await db.query(
    `UPDATE users SET torn_api_key = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2
     RETURNING id, email, role, torn_api_key, last_synced_at, created_at, updated_at`,
    [encryptedKey, userId]
  );
  invalidateUserCache(userId);
  return res.rows[0] || null;
}

async function getDecryptedTornApiKey(userId) {
  const res = await db.query(
    `SELECT torn_api_key FROM users WHERE id = $1 LIMIT 1`,
    [userId]
  );
  const raw = res.rows[0]?.torn_api_key;
  return raw ? decryptSecret(raw) : '';
}

async function getAllUsersWithTornKeys() {
  const res = await db.query(
    `SELECT id, email, torn_api_key, last_synced_at FROM users WHERE torn_api_key IS NOT NULL AND torn_api_key <> ''`
  );
  return res.rows.map((u) => ({
    id: u.id,
    email: u.email,
    apiKey: decryptSecret(u.torn_api_key),
    last_synced_at: u.last_synced_at
  })).filter((u) => u.apiKey && u.apiKey.length >= 10);
}

async function updateLastSyncedAt(userId, timestamp) {
  await db.query(
    `UPDATE users SET last_synced_at = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
    [timestamp, userId]
  );
  invalidateUserCache(userId);
}

function sanitizeUser(userRow) {
  if (!userRow) return null;
  const plainKey = userRow.torn_api_key ? decryptSecret(userRow.torn_api_key) : '';
  const isConfigured = Boolean(
    plainKey &&
    plainKey !== 'DEMO_KEY_REPLACE_WITH_YOUR_KEY' &&
    plainKey !== 'YOUR_TORN_FULL_ACCESS_KEY'
  );
  return {
    id: userRow.id,
    email: userRow.email,
    role: userRow.role,
    is_configured: isConfigured,
    masked_key: isConfigured ? maskApiKey(plainKey) : null,
    last_synced_at: userRow.last_synced_at || null,
    created_at: userRow.created_at
  };
}

module.exports = {
  findByEmail,
  findById,
  createUser,
  updateTornApiKey,
  getDecryptedTornApiKey,
  getAllUsersWithTornKeys,
  updateLastSyncedAt,
  sanitizeUser
};
