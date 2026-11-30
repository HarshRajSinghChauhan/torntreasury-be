const crypto = require('crypto');
const env = require('../config/env');

// Derive a consistent 32-byte key from JWT_SECRET/APP_SECRET for encrypting per-user Torn API keys at rest
const KEY_MATERIAL = crypto
  .createHash('sha256')
  .update(String(env.JWT_SECRET || env.APP_SECRET))
  .digest();

const ALGO = 'aes-256-gcm';

function encryptSecret(plainText) {
  if (!plainText) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGO, KEY_MATERIAL, iv);
  let encrypted = cipher.update(String(plainText), 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const tag = cipher.getAuthTag().toString('hex');
  return `enc:${iv.toString('hex')}:${tag}:${encrypted}`;
}

function decryptSecret(storedText) {
  if (!storedText) return '';
  if (!storedText.startsWith('enc:')) {
    return storedText;
  }
  const parts = storedText.split(':');
  if (parts.length !== 4) return '';
  const [, ivHex, tagHex, encHex] = parts;
  const decipher = crypto.createDecipheriv(ALGO, KEY_MATERIAL, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  let decrypted = decipher.update(encHex, 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

function maskApiKey(plainKey) {
  if (!plainKey || plainKey.length < 8) return null;
  return `${plainKey.slice(0, 4)}••••••••${plainKey.slice(-4)}`;
}

module.exports = {
  encryptSecret,
  decryptSecret,
  maskApiKey
};
