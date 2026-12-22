'use strict';
/**
 * Patch Panel Deployment Doctor
 *
 * Verifies Node.js runtime, .env configuration, resolved package assets,
 * MySQL connectivity, schema migrations, admin/PIN setup, and local HTTP boot.
 */
const fs = require('node:fs');
const path = require('node:path');
const envConfig = require('../src/server/env-config');
const { createPool, isMissingTableError } = require('../src/server/mysql-store');
const { startServer } = require('../new-start');

async function runDoctor() {
  envConfig.loadDefaultEnv();
  const env = envConfig.normalizeEnv();
  const report = {
    nodeVersion: process.version,
    nodeMajorOk: Number(process.versions.node.split('.')[0]) >= 24,
    appUrl: env.APP_URL,
    envFilePresent: fs.existsSync(path.resolve(__dirname, '../.env')),
    missingEnv: envConfig.publicConfig(env).missing,
    publicFilesCount: 0,
    mysqlConnected: false,
    mysqlVersion: null,
    databaseName: null,
    schemaVersion: 0,
    companiesCount: 0,
    usersCount: 0,
    activePinsCount: 0,
    httpHealthOk: false,
    httpIndexOk: false
  };

  // 1. Check public files (including CloudLinux nodevenv resolved packages)
  const { publicFiles } = require('../src/server/public-files');
  const missingFiles = Object.entries(publicFiles)
    .filter(([, filePath]) => !fs.existsSync(filePath))
    .map(([url]) => url);
  report.publicFilesCount = Object.keys(publicFiles).length;
  if (missingFiles.length) {
    report.missingPublicFiles = missingFiles.slice(0, 10);
  }

  // 2. Check MySQL connection & tables
  if (envConfig.isMysqlConfigured(env)) {
    const pool = createPool(env);
    try {
      const [verRows] = await pool.query('SELECT VERSION() AS version, DATABASE() AS db');
      report.mysqlConnected = true;
      report.mysqlVersion = verRows[0]?.version || null;
      report.databaseName = verRows[0]?.db || null;

      try {
        const [migRows] = await pool.query('SELECT MAX(version) AS version FROM schema_migrations');
        report.schemaVersion = Number(migRows[0]?.version || 0);
      } catch (e) {
        if (!isMissingTableError(e)) throw e;
      }

      if (report.schemaVersion >= 1) {
        const [cRows] = await pool.query('SELECT COUNT(*) AS n FROM companies');
        const [pRows] = await pool.query('SELECT COUNT(*) AS n FROM pin_keys WHERE enabled = 1');
        report.companiesCount = Number(cRows[0]?.n || 0);
        report.activePinsCount = Number(pRows[0]?.n || 0);
      }
      if (report.schemaVersion >= 2) {
        const [uRows] = await pool.query('SELECT COUNT(*) AS n FROM users WHERE is_active = 1');
        report.usersCount = Number(uRows[0]?.n || 0);
      }
    } catch (error) {
      report.mysqlError = error.code || error.message;
    } finally {
      await pool.end().catch(() => {});
    }
  }

  // 3. Boot new-start.js on an ephemeral local port and verify HTTP /api/health & /
  const server = startServer({
    port: 0,
    host: '127.0.0.1',
    noSignals: true,
    enableBackupTimer: false,
    env
  });
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const base = 'http://127.0.0.1:' + server.address().port;
    const healthRes = await fetch(base + '/api/health', { signal: AbortSignal.timeout(10000) });
    const healthJson = await healthRes.json();
    report.httpHealthStatus = healthRes.status;
    report.httpHealthOk = healthRes.status === 200 && healthJson.status === 'ok';

    const indexRes = await fetch(base + '/', { signal: AbortSignal.timeout(10000) });
    report.httpIndexOk = indexRes.status === 200;
  } finally {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  }

  const allOk =
    report.nodeMajorOk &&
    report.missingEnv.length === 0 &&
    !report.missingPublicFiles &&
    report.mysqlConnected &&
    report.schemaVersion >= 3 &&
    report.httpHealthOk &&
    report.httpIndexOk;

  console.log(JSON.stringify({ ok: allOk, ...report }, null, 2));
  if (!allOk) process.exitCode = 1;
}

if (require.main === module) {
  runDoctor().catch(error => {
    console.error('Doctor failed:', error.code || error.message);
    process.exitCode = 1;
  });
}

module.exports = { runDoctor };
