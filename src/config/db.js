const { Pool } = require('pg');
const env = require('./env');

const isProduction = env.NODE_ENV === 'production';

// Configuration for pg Pool with SSL support for managed cloud databases (like Prisma Postgres / Neon / Render)
const pool = new Pool({
  connectionString: env.DATABASE_URL,
  ssl: {
    rejectUnauthorized: false
  },
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});

pool.on('error', (err) => {
  console.error('Unexpected error on idle PostgreSQL client', err);
});

module.exports = {
  query: (text, params) => pool.query(text, params),
  pool
};
