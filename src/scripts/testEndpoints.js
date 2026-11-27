const app = require('../../server');
const http = require('http');

async function testBackend() {
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(5099, resolve));
  console.log('Test server listening on port 5099');

  const secret = 'torntreasury_secret_key_2025';

  async function check(name, path, headers = {}) {
    try {
      const res = await fetch(`http://localhost:5099${path}`, { headers });
      const body = await res.json();
      console.log(`[${res.status}] ${name}:`, body.success !== undefined ? (body.success ? 'SUCCESS' : 'FAILED: ' + body.error) : body.status);
      return { status: res.status, body };
    } catch (e) {
      console.error(`ERROR on ${name}:`, e.message);
    }
  }

  // 1. Health check (no auth needed)
  await check('Healthcheck', '/health');

  // 2. Unauthenticated check (must fail with 401)
  await check('Wealth Overview (No Auth)', '/api/wealth/overview');

  // 3. Authenticated checks
  const authHeaders = { 'x-api-secret': secret };
  await check('Wealth Overview (Auth)', '/api/wealth/overview', authHeaders);
  await check('Active Bank Investment', '/api/bank/active', authHeaders);
  await check('Muggings Overview', '/api/muggings', authHeaders);
  await check('COGS Ledger', '/api/ledger', authHeaders);
  await check('Faction Vault', '/api/vault', authHeaders);
  await check('Activity Logs', '/api/logs', authHeaders);
  await check('Sync Trigger', '/api/sync', { ...authHeaders, 'method': 'POST' });

  server.close();
  console.log('Testing finished. Closed test server.');
  process.exit(0);
}

testBackend();
