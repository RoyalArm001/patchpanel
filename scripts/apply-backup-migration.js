'use strict';
const envConfig = require('../src/server/env-config');
const { createPool } = require('../src/server/mysql-store');
const { BACKUP_LOCK_NAME, captureAutomaticBackup } = require('../src/server/cloud-backups');
const { runMigrations } = require('./db');

async function verify(pool) {
  const [tables] = await pool.query(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = DATABASE()
       AND table_name IN ('automatic_backups', 'automatic_backup_projects', 'active_pin_sessions', 'audit_log')`
  );
  if (tables.length < 4) {
    throw new Error('Backup/audit tables verification failed; run npm run db:migrate first');
  }

  const a = await pool.getConnection();
  let b;
  let acquiredA = false;
  try {
    b = await pool.getConnection();
    const [resA] = await a.query('SELECT GET_LOCK(?, 0) AS acquired', [BACKUP_LOCK_NAME]);
    acquiredA = Number(resA[0]?.acquired) === 1;
    const [resB] = await b.query('SELECT GET_LOCK(?, 0) AS acquired', [BACKUP_LOCK_NAME]);
    const acquiredB = Number(resB[0]?.acquired) === 1;
    if (!acquiredA || acquiredB) {
      throw new Error('Advisory lock contention check failed');
    }
  } finally {
    if (acquiredA) await a.query('SELECT RELEASE_LOCK(?)', [BACKUP_LOCK_NAME]).catch(() => {});
    a.release();
    b?.release();
  }

  return { tables: true, advisoryLock: true };
}

async function apply(pool) {
  await runMigrations(pool);
  await captureAutomaticBackup(pool);
  return verify(pool);
}

async function e2e(pool, env = process.env) {
  if (!env.CLOUD_VERIFY_URL || !env.CLOUD_VERIFY_COOKIE) {
    throw new Error('Set CLOUD_VERIFY_URL and CLOUD_VERIFY_COOKIE for authenticated API verification');
  }
  const base = new URL(env.CLOUD_VERIFY_URL);
  if (base.protocol !== 'https:' || base.username || base.password) {
    throw new Error('CLOUD_VERIFY_URL must be an HTTPS origin');
  }
  const id = await captureAutomaticBackup(pool);
  if (!id || typeof id === 'object') throw new Error('Snapshot capture is busy; retry later');
  const get = async route => {
    const url = new URL(route, base);
    url.searchParams.set('company', env.CLOUD_VERIFY_COMPANY || 'default');
    if (env.CLOUD_VERIFY_SPACE === 'account') url.searchParams.set('space', 'account');
    const response = await fetch(url, {
      headers: { Cookie: env.CLOUD_VERIFY_COOKIE },
      redirect: 'error',
      signal: AbortSignal.timeout(30000)
    });
    if (!response.ok) throw new Error(`API ${route} returned ${response.status}`);
    return response.json();
  };
  const status = await get('/api/backup/status');
  const list = await get('/api/backup/list');
  if (!status.enabled || !status.healthy) throw new Error('MySQL backup status is not healthy');
  if (!Array.isArray(list) || !list.some(row => String(row.id) === String(id))) {
    throw new Error('New snapshot is missing from authenticated list');
  }
  return { snapshotCreated: true, statusHealthy: true, snapshotListed: true };
}

async function main() {
  envConfig.loadDefaultEnv();
  const pool = createPool();
  try {
    const result = process.argv.includes('--verify-only') ? await verify(pool) : await apply(pool);
    if (process.argv.includes('--e2e')) Object.assign(result, await e2e(pool));
    console.log(JSON.stringify({ verifiedAt: new Date().toISOString(), ...result }));
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error('Backup verification failed:', error.code || error.message);
    process.exitCode = 1;
  });
}

module.exports = { apply, verify, e2e };
