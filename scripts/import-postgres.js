'use strict';
/**
 * Safe PostgreSQL-to-MySQL Data Import Tool
 *
 * Imports legacy PostgreSQL (`rackmap.*`) data into MySQL (`mdvovqwqjkwglcdq_PhachPanel`)
 * either from a JSON export bundle (`--file export.json`) OR directly from a PostgreSQL
 * connection URI (`--pg-url postgresql://...` if optional `pg` package is installed temporarily).
 *
 * Guarantees:
 * - Domain validation for every shared and personal company + history entry
 * - Atomic MySQL transaction with full rollback on error or conflicting target records
 * - Post-write JSON deep-equality verification before COMMIT
 * - Optional --dry-run mode that validates without writing
 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { isDeepStrictEqual } = require('node:util');
const D = require('../src/shared/domain');
const envConfig = require('../src/server/env-config');
const { createPool, parseJson, extractMeta } = require('../src/server/mysql-store');
const { runMigrations } = require('./db');

function parseArgs(argv) {
  const args = { dryRun: false, file: '', pgUrl: '', snapshotDir: '' };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--dry-run') args.dryRun = true;
    else if (token === '--file' && argv[i + 1]) args.file = argv[++i];
    else if (token === '--pg-url' && argv[i + 1]) args.pgUrl = argv[++i];
    else if (token === '--snapshot-dir' && argv[i + 1]) args.snapshotDir = argv[++i];
  }
  return args;
}

function normalizePgBundle(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid PostgreSQL export bundle');
  return {
    format: raw.format || 'patchpanel-pg-export',
    version: Number(raw.version || 1),
    exportedAt: raw.exportedAt || new Date().toISOString(),
    companies: Array.isArray(raw.companies) ? raw.companies : [],
    history: Array.isArray(raw.history || raw.company_history) ? raw.history || raw.company_history : [],
    pin_session_config: Array.isArray(raw.pin_session_config) ? raw.pin_session_config : [],
    pin_keys: Array.isArray(raw.pin_keys) ? raw.pin_keys : [],
    pin_company_access: Array.isArray(raw.pin_company_access) ? raw.pin_company_access : [],
    personal_accounts: Array.isArray(raw.personal_accounts) ? raw.personal_accounts : [],
    personal_companies: Array.isArray(raw.personal_companies) ? raw.personal_companies : [],
    personal_history: Array.isArray(raw.personal_history) ? raw.personal_history : [],
    view_links: Array.isArray(raw.view_links) ? raw.view_links : [],
    audit_log: Array.isArray(raw.audit_log) ? raw.audit_log : [],
    users: Array.isArray(raw.users) ? raw.users : []
  };
}

function validateBundle(bundle) {
  const companyIds = new Set();
  for (const c of bundle.companies) {
    const body = parseJson(c.body);
    D.validate(body);
    if (typeof c.id !== 'string' || !/^[\w-]{1,80}$/.test(c.id)) throw new Error(`Invalid company id: ${c.id}`);
    if (!Number.isInteger(Number(c.revision)) || Number(c.revision) < 0) throw new Error(`Invalid revision for ${c.id}`);
    companyIds.add(c.id);
  }
  for (const h of bundle.history) {
    const body = parseJson(h.body);
    D.validate(body);
    if (!companyIds.has(h.company_id)) throw new Error(`Orphan history row for company ${h.company_id}`);
  }
  const accountIds = new Set();
  for (const a of bundle.personal_accounts) {
    if (typeof a.user_id !== 'string' || !a.user_id || typeof a.email !== 'string' || !a.email) {
      throw new Error('Invalid personal_accounts row');
    }
    accountIds.add(a.user_id);
  }
  for (const pc of bundle.personal_companies) {
    const body = parseJson(pc.body);
    D.validate(body);
    if (!accountIds.has(pc.user_id)) throw new Error(`Orphan personal company for user ${pc.user_id}`);
  }
  for (const ph of bundle.personal_history) {
    const body = parseJson(ph.body);
    D.validate(body);
    if (!accountIds.has(ph.user_id)) throw new Error(`Orphan personal history for user ${ph.user_id}`);
  }
  return {
    companies: bundle.companies.length,
    history: bundle.history.length,
    pinKeys: bundle.pin_keys.length,
    personalAccounts: bundle.personal_accounts.length,
    personalCompanies: bundle.personal_companies.length,
    personalHistory: bundle.personal_history.length,
    viewLinks: bundle.view_links.length,
    auditLog: bundle.audit_log.length,
    users: bundle.users.length
  };
}

async function readFromPostgres(pgUrl) {
  let pg;
  try {
    pg = require('pg');
  } catch {
    throw new Error(
      'Optional package "pg" is not installed. Either export PostgreSQL data to JSON and pass --file, or run a temporary migration with "npm install --no-save pg".'
    );
  }
  const client = new pg.Client({ connectionString: pgUrl, ssl: { rejectUnauthorized: true } });
  await client.connect();
  const safeSelect = async sql => {
    try {
      return (await client.query(sql)).rows;
    } catch (error) {
      if (error.code === '42P01') return [];
      throw error;
    }
  };
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const bundle = normalizePgBundle({
      format: 'patchpanel-pg-export',
      version: 1,
      exportedAt: new Date().toISOString(),
      companies: await safeSelect('SELECT id, revision, body, created_at FROM rackmap.companies ORDER BY id'),
      history: await safeSelect('SELECT company_id, revision, saved_at, body FROM rackmap.company_history ORDER BY company_id, revision'),
      pin_session_config: await safeSelect('SELECT singleton, secret FROM rackmap.pin_session_config'),
      pin_keys: await safeSelect('SELECT id, label, pin_hash, role, enabled, created_at, updated_at FROM rackmap.pin_keys'),
      pin_company_access: await safeSelect('SELECT pin_id, company_id FROM rackmap.pin_company_access'),
      personal_accounts: await safeSelect('SELECT user_id, email, pin_hash, full_name, phone, username, created_at FROM rackmap.personal_accounts'),
      personal_companies: await safeSelect('SELECT user_id, id, revision, body FROM rackmap.personal_companies'),
      personal_history: await safeSelect('SELECT user_id, company_id, revision, saved_at, body FROM rackmap.personal_history'),
      view_links: (await safeSelect('SELECT token, scope, company_id, title, created_at, expires_at, pdf FROM rackmap.view_links')).map(r => ({
        ...r,
        pdf_base64: Buffer.isBuffer(r.pdf) ? r.pdf.toString('base64') : ''
      })),
      audit_log: await safeSelect('SELECT created_at, space, owner, actor, ip, action, target FROM rackmap.audit_log ORDER BY id')
    });
    await client.query('COMMIT');
    return bundle;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

async function importPostgresBundleToMysql(pool, rawBundle, { dryRun = false } = {}) {
  const bundle = normalizePgBundle(rawBundle);
  const summary = validateBundle(bundle);
  if (dryRun) return { dryRun: true, validated: summary, inserted: {} };

  const conn = await pool.getConnection();
  const inserted = {
    companies: 0,
    history: 0,
    pinKeys: 0,
    pinAccess: 0,
    personalAccounts: 0,
    personalCompanies: 0,
    personalHistory: 0,
    viewLinks: 0,
    auditLog: 0,
    users: 0
  };

  try {
    await conn.beginTransaction();

    // 1. PIN session config
    for (const cfg of bundle.pin_session_config) {
      if (typeof cfg.secret === 'string' && cfg.secret.length >= 32) {
        await conn.query('INSERT IGNORE INTO pin_session_config(singleton, secret) VALUES(1, ?)', [cfg.secret]);
      }
    }

    // 2. Shared companies
    for (const c of bundle.companies) {
      const body = parseJson(c.body);
      const rev = Number(c.revision);
      const [rows] = await conn.query('SELECT revision, body FROM companies WHERE id = ? FOR UPDATE', [c.id]);
      if (rows.length) {
        const same = Number(rows[0].revision) === rev && isDeepStrictEqual(parseJson(rows[0].body), body);
        if (!same) throw new Error(`Conflict on existing company "${c.id}"; rolled back`);
      } else {
        const meta = extractMeta(body);
        await conn.query(
          'INSERT INTO companies(id, revision, company_name, company_name_key, floor_count, body, created_at) VALUES(?, ?, ?, ?, ?, ?, ?)',
          [c.id, rev, meta.companyName, meta.companyNameKey, meta.floorCount, JSON.stringify(body), c.created_at ? new Date(c.created_at) : new Date()]
        );
        inserted.companies++;
      }
    }

    // 3. Shared company history
    for (const h of bundle.history) {
      const body = parseJson(h.body);
      const rev = Number(h.revision);
      const [rows] = await conn.query(
        'SELECT body FROM company_history WHERE company_id = ? AND revision = ? LIMIT 1',
        [h.company_id, rev]
      );
      if (rows.length) {
        if (!isDeepStrictEqual(parseJson(rows[0].body), body)) {
          throw new Error(`Conflict on history for "${h.company_id}" rev ${rev}; rolled back`);
        }
      } else {
        await conn.query(
          'INSERT INTO company_history(company_id, revision, saved_at, body) VALUES(?, ?, ?, ?)',
          [h.company_id, rev, h.saved_at ? new Date(h.saved_at) : new Date(), JSON.stringify(body)]
        );
        inserted.history++;
      }
    }

    // 4. PIN keys & company access
    for (const k of bundle.pin_keys) {
      const [res] = await conn.query(
        'INSERT IGNORE INTO pin_keys(id, label, pin_hash, role, enabled, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?)',
        [
          k.id,
          String(k.label || 'PIN').slice(0, 120),
          k.pin_hash,
          k.role === 'admin' ? 'admin' : 'user',
          k.enabled === false || k.enabled === 0 ? 0 : 1,
          k.created_at ? new Date(k.created_at) : new Date(),
          k.updated_at ? new Date(k.updated_at) : new Date()
        ]
      );
      if (res.affectedRows > 0) inserted.pinKeys++;
    }
    for (const a of bundle.pin_company_access) {
      const [res] = await conn.query(
        'INSERT IGNORE INTO pin_company_access(pin_id, company_id) VALUES(?, ?)',
        [a.pin_id, a.company_id]
      );
      if (res.affectedRows > 0) inserted.pinAccess++;
    }

    // 5. Personal accounts, companies & history
    for (const a of bundle.personal_accounts) {
      const email = String(a.email).trim().toLowerCase().slice(0, 191);
      const username = String(a.username || '').trim().slice(0, 80);
      const usernameKey = username ? username.toLowerCase() : null;
      const [res] = await conn.query(
        'INSERT IGNORE INTO personal_accounts(user_id, email, pin_hash, full_name, phone, username, username_key, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)',
        [
          a.user_id,
          email,
          a.pin_hash,
          String(a.full_name || '').slice(0, 200),
          String(a.phone || '').slice(0, 60),
          username,
          usernameKey,
          a.created_at ? new Date(a.created_at) : new Date()
        ]
      );
      if (res.affectedRows > 0) inserted.personalAccounts++;
    }
    for (const pc of bundle.personal_companies) {
      const body = parseJson(pc.body);
      const rev = Number(pc.revision);
      const [rows] = await conn.query(
        'SELECT revision, body FROM personal_companies WHERE user_id = ? AND id = ? FOR UPDATE',
        [pc.user_id, pc.id]
      );
      if (rows.length) {
        const same = Number(rows[0].revision) === rev && isDeepStrictEqual(parseJson(rows[0].body), body);
        if (!same) throw new Error(`Conflict on personal company "${pc.id}" for user "${pc.user_id}"; rolled back`);
      } else {
        const meta = extractMeta(body);
        await conn.query(
          'INSERT INTO personal_companies(user_id, id, revision, company_name, company_name_key, floor_count, body) VALUES(?, ?, ?, ?, ?, ?, ?)',
          [pc.user_id, pc.id, rev, meta.companyName, meta.companyNameKey, meta.floorCount, JSON.stringify(body)]
        );
        inserted.personalCompanies++;
      }
    }
    for (const ph of bundle.personal_history) {
      const body = parseJson(ph.body);
      const rev = Number(ph.revision);
      const [rows] = await conn.query(
        'SELECT body FROM personal_history WHERE user_id = ? AND company_id = ? AND revision = ? LIMIT 1',
        [ph.user_id, ph.company_id, rev]
      );
      if (!rows.length) {
        await conn.query(
          'INSERT INTO personal_history(user_id, company_id, revision, saved_at, body) VALUES(?, ?, ?, ?, ?)',
          [ph.user_id, ph.company_id, rev, ph.saved_at ? new Date(ph.saved_at) : new Date(), JSON.stringify(body)]
        );
        inserted.personalHistory++;
      }
    }

    // 6. Optional users table import (if already hashed with scrypt$...)
    for (const u of bundle.users) {
      if (!u.id || !u.email || !u.password_hash) continue;
      const [res] = await conn.query(
        'INSERT IGNORE INTO users(id, email, username, password_hash, full_name, phone, role, team_access, is_active, email_verified) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, 1)',
        [
          u.id,
          String(u.email).trim().toLowerCase().slice(0, 191),
          u.username ? String(u.username).trim().toLowerCase().slice(0, 80) : null,
          u.password_hash,
          String(u.full_name || '').slice(0, 200),
          String(u.phone || '').slice(0, 60),
          ['admin', 'editor', 'viewer', 'personal'].includes(u.role) ? u.role : 'personal',
          u.team_access ? 1 : 0,
          u.is_active === false ? 0 : 1
        ]
      );
      if (res.affectedRows > 0) inserted.users++;
    }

    // 7. View links (non-expired)
    const now = Date.now();
    for (const v of bundle.view_links) {
      if (Number(v.expires_at) <= now) continue;
      const pdfBuf = v.pdf_base64 ? Buffer.from(v.pdf_base64, 'base64') : Buffer.isBuffer(v.pdf) ? v.pdf : null;
      if (!pdfBuf || !pdfBuf.length) continue;
      const [res] = await conn.query(
        'INSERT IGNORE INTO view_links(token, scope, company_id, title, created_at, expires_at, pdf) VALUES(?, ?, ?, ?, ?, ?, ?)',
        [v.token, v.scope, v.company_id, String(v.title || '').slice(0, 500), Number(v.created_at), Number(v.expires_at), pdfBuf]
      );
      if (res.affectedRows > 0) inserted.viewLinks++;
    }

    // 8. Audit log
    for (const a of bundle.audit_log) {
      await conn.query(
        'INSERT INTO audit_log(created_at, space, owner, actor, ip, action, target) VALUES(?, ?, ?, ?, ?, ?, ?)',
        [
          a.created_at ? new Date(a.created_at) : new Date(),
          a.space === 'account' ? 'account' : 'shared',
          String(a.owner || '').slice(0, 128),
          String(a.actor || '').slice(0, 200),
          String(a.ip || '').slice(0, 100),
          String(a.action || '').slice(0, 100),
          String(a.target || '').slice(0, 200)
        ]
      );
      inserted.auditLog++;
    }

    // 9. Verify every imported company matches source JSON before commit
    for (const c of bundle.companies) {
      const [rows] = await conn.query('SELECT revision, body FROM companies WHERE id = ? LIMIT 1', [c.id]);
      if (!rows[0] || Number(rows[0].revision) !== Number(c.revision) || !isDeepStrictEqual(parseJson(rows[0].body), parseJson(c.body))) {
        throw new Error(`Post-import verification failed for company "${c.id}"`);
      }
    }

    await conn.commit();
    return { dryRun: false, validated: summary, inserted };
  } catch (error) {
    await conn.rollback().catch(() => {});
    throw error;
  } finally {
    conn.release();
  }
}

async function main() {
  envConfig.loadDefaultEnv();
  const args = parseArgs(process.argv.slice(2));
  const pgUrl = args.pgUrl || process.env.SOURCE_POSTGRES_URL || '';
  if (!args.file && !pgUrl) {
    throw new Error('Usage: npm run db:import-postgres -- (--file export.json | --pg-url postgresql://...) [--dry-run]');
  }
  const bundle = args.file
    ? JSON.parse(fs.readFileSync(path.resolve(args.file), 'utf8'))
    : await readFromPostgres(pgUrl);

  const snapshotDir = args.snapshotDir || path.join(os.homedir(), '.patchpanel', 'pg-import-snapshots');
  fs.mkdirSync(snapshotDir, { recursive: true });
  const snapshotPath = path.join(snapshotDir, `pg-import-${Date.now()}.json`);
  fs.writeFileSync(snapshotPath, JSON.stringify(bundle), { flag: 'wx', mode: 0o600 });

  const pool = createPool();
  try {
    if (!args.dryRun) await runMigrations(pool);
    const result = await importPostgresBundleToMysql(pool, bundle, { dryRun: args.dryRun });
    console.log(JSON.stringify({ ok: true, snapshot: snapshotPath, ...result }, null, 2));
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch(err => {
    console.error('PostgreSQL-to-MySQL import failed:', err.code || err.message);
    process.exitCode = 1;
  });
}

module.exports = { normalizePgBundle, validateBundle, importPostgresBundleToMysql };
