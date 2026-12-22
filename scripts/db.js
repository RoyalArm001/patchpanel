'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomBytes } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const D = require('../src/shared/domain');
const envConfig = require('../src/server/env-config');
const { createPool, openMysqlStore, parseJson, extractMeta, isMissingTableError } = require('../src/server/mysql-store');
const { captureAutomaticBackup } = require('../src/server/cloud-backups');

const MIGRATIONS = [
  [1, '001-initial-schema.sql'],
  [2, '002-users-and-personal.sql'],
  [3, '003-live-shares-backups-audit.sql']
];

function splitSqlStatements(sql) {
  const statements = [];
  let current = '';
  let quote = null;
  let escaped = false;
  const lines = sql.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!quote && trimmed.startsWith('--')) continue;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (escaped) {
        current += ch;
        escaped = false;
        continue;
      }
      if (quote && ch === '\\') {
        current += ch;
        escaped = true;
        continue;
      }
      if (quote) {
        current += ch;
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === "'" || ch === '"' || ch === '`') {
        quote = ch;
        current += ch;
        continue;
      }
      if (ch === ';') {
        if (current.trim()) statements.push(current.trim());
        current = '';
        continue;
      }
      current += ch;
    }
    current += '\n';
  }
  if (current.trim()) statements.push(current.trim());
  return statements;
}

async function runMigrations(pool, migrationsDir = path.join(__dirname, '../migrations')) {
  let appliedVersion = 0;
  try {
    const [rows] = await pool.query('SELECT MAX(version) AS version FROM schema_migrations');
    appliedVersion = Number(rows[0]?.version || 0);
  } catch (error) {
    if (!isMissingTableError(error)) throw error;
  }

  const maxKnown = MIGRATIONS[MIGRATIONS.length - 1][0];
  if (appliedVersion > maxKnown) {
    throw new Error(`Database schema version (${appliedVersion}) is newer than supported (${maxKnown})`);
  }

  const appliedNow = [];
  for (const [version, filename] of MIGRATIONS) {
    if (appliedVersion >= version) continue;
    const sql = fs.readFileSync(path.join(migrationsDir, filename), 'utf8');
    const statements = splitSqlStatements(sql);
    for (const stmt of statements) {
      await pool.query(stmt);
    }
    await pool.query('INSERT IGNORE INTO schema_migrations(version, name) VALUES(?, ?)', [version, filename]);
    appliedNow.push(filename);
  }
  return { currentVersion: maxKnown, applied: appliedNow };
}

async function initializeDatabase(pool, env = process.env) {
  const normalized = envConfig.normalizeEnv(env);
  const secret =
    normalized.SESSION_SECRET && normalized.SESSION_SECRET.length >= 32
      ? normalized.SESSION_SECRET
      : randomBytes(32).toString('hex');
  await pool.query('INSERT IGNORE INTO pin_session_config(singleton, secret) VALUES(1, ?)', [secret]);

  const [existing] = await pool.query('SELECT COUNT(*) AS count FROM companies');
  if (Number(existing[0]?.count || 0) === 0) {
    const empty = D.empty();
    const meta = extractMeta(empty);
    await pool.query(
      'INSERT INTO companies(id, revision, company_name, company_name_key, floor_count, body) VALUES(?, 0, ?, ?, ?, ?)',
      ['default', meta.companyName, meta.companyNameKey, meta.floorCount, JSON.stringify(empty)]
    );
    return { initializedCompany: true };
  }
  return { initializedCompany: false };
}

async function importArchive(pool, archive, { maxBytes = 16 * 1024 * 1024 } = {}) {
  if (
    archive.format !== 'ditaknet-rackmap-cloud' ||
    archive.version !== 1 ||
    !Array.isArray(archive.companies) ||
    !Array.isArray(archive.history)
  ) {
    throw new Error('Invalid archive format');
  }
  const ids = new Set();
  for (const x of archive.companies) {
    D.validate(x.body);
    if (Buffer.byteLength(JSON.stringify(x.body)) > maxBytes - 2048) {
      throw new Error('Company exceeds configured size limit; reduce photos before import');
    }
    if (typeof x.id !== 'string' || !/^[\w-]{1,80}$/.test(x.id) || ids.has(x.id) || !Number.isInteger(x.revision) || x.revision < 0) {
      throw new Error('Invalid company entry in archive');
    }
    ids.add(x.id);
  }
  for (const x of archive.history) {
    D.validate(x.body);
    if (!ids.has(x.company_id) || !Number.isInteger(x.revision) || x.revision < 0 || !Number.isFinite(Date.parse(x.saved_at))) {
      throw new Error('Invalid history entry in archive');
    }
  }

  const conn = await pool.getConnection();
  let inserted = 0;
  try {
    await conn.beginTransaction();
    for (const x of archive.companies) {
      const [rows] = await conn.query('SELECT revision, body FROM companies WHERE id = ? FOR UPDATE', [x.id]);
      if (rows.length) {
        const same = Number(rows[0].revision) === x.revision && isDeepStrictEqual(parseJson(rows[0].body), x.body);
        if (!same) throw new Error(`Destination contains different data for company "${x.id}"; import rolled back`);
      } else {
        const meta = extractMeta(x.body);
        await conn.query(
          'INSERT INTO companies(id, revision, company_name, company_name_key, floor_count, body) VALUES(?, ?, ?, ?, ?, ?)',
          [x.id, x.revision, meta.companyName, meta.companyNameKey, meta.floorCount, JSON.stringify(x.body)]
        );
        inserted++;
      }
    }

    for (const x of archive.history) {
      const [rows] = await conn.query(
        'SELECT body FROM company_history WHERE company_id = ? AND revision = ? LIMIT 1',
        [x.company_id, x.revision]
      );
      if (rows.length) {
        if (!isDeepStrictEqual(parseJson(rows[0].body), x.body)) {
          throw new Error(`Destination history differs for "${x.company_id}" rev ${x.revision}; import rolled back`);
        }
      } else {
        await conn.query(
          'INSERT INTO company_history(company_id, revision, saved_at, body) VALUES(?, ?, ?, ?)',
          [x.company_id, x.revision, new Date(x.saved_at), JSON.stringify(x.body)]
        );
      }
    }

    // Verify stored JSON before committing: no silent partial migration.
    for (const x of archive.companies) {
      const [rows] = await conn.query('SELECT revision, body FROM companies WHERE id = ? LIMIT 1', [x.id]);
      if (Number(rows[0].revision) !== x.revision || !isDeepStrictEqual(parseJson(rows[0].body), x.body)) {
        throw new Error('Post-import verification failed');
      }
    }

    await conn.commit();
    return inserted;
  } catch (error) {
    await conn.rollback().catch(() => {});
    throw error;
  } finally {
    conn.release();
  }
}

function sqliteArchive(filename) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.resolve(filename), { readOnly: true });
  try {
    db.exec('BEGIN');
    if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') {
      throw new Error('Source SQLite integrity check failed');
    }
    const companies = db
      .prepare('SELECT id,revision,body FROM companies ORDER BY id')
      .all()
      .map(x => ({ ...x, body: JSON.parse(x.body) }));
    const history = db
      .prepare('SELECT company_id,revision,saved_at,body FROM company_history ORDER BY company_id,revision')
      .all()
      .map(x => ({ ...x, body: JSON.parse(x.body) }));
    db.exec('COMMIT');
    return {
      format: 'ditaknet-rackmap-cloud',
      version: 1,
      exportedAt: new Date().toISOString(),
      companies,
      history
    };
  } finally {
    db.close();
  }
}

async function main() {
  envConfig.loadDefaultEnv();
  const [command, file] = process.argv.slice(2);
  const pool = createPool();
  try {
    if (command === 'migrate') {
      const res = await runMigrations(pool);
      console.log(
        `MySQL schema ready (version ${res.currentVersion}). Applied: ${res.applied.length ? res.applied.join(', ') : 'none (up to date)'}.`
      );
    } else if (command === 'init') {
      const res = await initializeDatabase(pool);
      console.log(res.initializedCompany ? 'Initialized empty default company and session config.' : 'Database already initialized.');
    } else if (command === 'backup-capture') {
      const id = await captureAutomaticBackup(pool);
      console.log(id ? `Automatic MySQL backup captured: #${id}` : 'Backup skipped (another capture holds the lock).');
    } else if (command === 'import-sqlite' || command === 'restore') {
      if (!file) throw new Error('Source file required');
      const archive = command === 'import-sqlite' ? sqliteArchive(file) : JSON.parse(fs.readFileSync(file, 'utf8'));
      const backupDir =
        process.env.RACKMAP_CLOUD_BACKUP_DIR || path.join(os.homedir(), '.patchpanel', 'backups');
      fs.mkdirSync(backupDir, { recursive: true });
      const snapshot = path.join(backupDir, 'before-mysql-import-' + Date.now() + '.json');
      fs.writeFileSync(snapshot, JSON.stringify(archive), { flag: 'wx', mode: 0o600 });
      const n = await importArchive(pool, archive);
      console.log(`Import verified. New companies: ${n}. Source snapshot: ${snapshot}`);
    } else if (command === 'export') {
      if (!file) throw new Error('Output file required');
      const data = await openMysqlStore({ pool }).backup();
      fs.writeFileSync(path.resolve(file), JSON.stringify(data), { flag: 'wx', mode: 0o600 });
      console.log('MySQL archive exported to ' + path.resolve(file));
    } else {
      throw new Error('Commands: migrate | init | backup-capture | import-sqlite FILE | restore FILE | export FILE');
    }
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch(e => {
    console.error('Database operation failed:', e.code || e.message);
    process.exitCode = 1;
  });
}

module.exports = {
  MIGRATIONS,
  splitSqlStatements,
  runMigrations,
  initializeDatabase,
  importArchive,
  sqliteArchive
};
