require('dotenv').config();

const env = {
  PORT: process.env.PORT || 5000,
  DATABASE_URL: process.env.DATABASE_URL,
  TORN_API_KEY: process.env.TORN_API_KEY || '',
  APP_SECRET: process.env.APP_SECRET || 'torntreasury_secret_key_2025',
  JWT_SECRET: process.env.JWT_SECRET || process.env.APP_SECRET || 'torntreasury_jwt_secret_2026',
  JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN || '7d',
  FRONTEND_URL: process.env.FRONTEND_URL || 'http://localhost:3000',
  NODE_ENV: process.env.NODE_ENV || 'development',
  AUTO_SYNC_MINUTES: parseInt(process.env.AUTO_SYNC_MINUTES, 10) || 15
};

if (!env.DATABASE_URL) {
  console.warn('⚠️ Warning: DATABASE_URL is not defined in environment variables.');
}

module.exports = env;
