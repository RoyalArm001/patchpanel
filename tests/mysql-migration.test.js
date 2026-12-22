'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const D = require('../src/shared/domain');
const envConfig = require('../src/server/env-config');
const passwordAuth = require('../src/server/password-auth');
const mysqlStore = require('../src/server/mysql-store');
const { hashPin } = require('../src/server/pin-auth');
const dbScript = require('../scripts/db');
const pgImport = require('../scripts/import-postgres');
const { createApp } = require('../src/server/server');
const { startServer } = require('../new-start');

test('MySQL migrations are valid InnoDB utf8mb4 SQL without PostgreSQL-only constructs', () => {
  const dir = path.join(__dirname, '../migrations');
  const seenTables = new Set();
  for (const [, file] of dbScript.MIGRATIONS) {
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    assert.ok(!/CREATE\s+SCHEMA/i.test(sql), `${file} must not create a schema on cPanel`);
    assert.ok(!/\bjsonb\b/i.test(sql), `${file} must not use PostgreSQL jsonb`);
    assert.ok(!/\bpg_cron\b/i.test(sql), `${file} must not require pg_cron`);
    assert.ok(!/\bROW LEVEL SECURITY\b/i.test(sql), `${file} must not use PostgreSQL RLS`);
    const stmts = dbScript.splitSqlStatements(sql);
    assert.ok(stmts.length >= 3, `${file} should contain multiple CREATE TABLE statements`);
    for (const stmt of stmts) {
      assert.match(stmt, /^CREATE TABLE IF NOT EXISTS\s+([a-z_]+)/i);
      assert.match(stmt, /ENGINE=InnoDB/i);
      assert.match(stmt, /utf8mb4/i);
      const match = stmt.match(/^CREATE TABLE IF NOT EXISTS\s+([a-z_]+)/i);
      seenTables.add(match[1]);
    }
  }
  for (const required of [
    'schema_migrations',
    'companies',
    'company_history',
    'pin_session_config',
    'pin_keys',
    'pin_company_access',
    'pin_attempts',
    'active_pin_sessions',
    'users',
    'user_sessions',
    'personal_accounts',
    'personal_companies',
    'personal_history',
    'live_presence',
    'view_links',
    'automatic_backups',
    'automatic_backup_projects',
    'audit_log'
  ]) {
    assert.ok(seenTables.has(required), `Missing required MySQL table: ${required}`);
  }
});

test('migration runner applies only unapplied migrations and skips already applied versions', async () => {
  const executed = [];
  let currentVersion = 0;
  const mockPool = {
    async query(sql, params) {
      if (sql.includes('SELECT MAX(version)')) {
        if (currentVersion === 0) {
          const err = new Error("Table 'schema_migrations' doesn't exist");
          err.code = 'ER_NO_SUCH_TABLE';
          throw err;
        }
        return [[{ version: currentVersion }]];
      }
      if (sql.includes('INSERT IGNORE INTO schema_migrations')) {
        currentVersion = params[0];
        executed.push({ version: params[0], name: params[1] });
        return [{ affectedRows: 1 }];
      }
      return [[]];
    }
  };

  const first = await dbScript.runMigrations(mockPool);
  assert.equal(first.currentVersion, 3);
  assert.equal(first.applied.length, 3);
  assert.equal(executed.length, 3);

  const second = await dbScript.runMigrations(mockPool);
  assert.equal(second.applied.length, 0);
});

test('scrypt password hashing verifies valid passwords and rejects wrong or malformed values', async () => {
  const hash = await passwordAuth.hashPassword('StrongPass!2026');
  assert.match(hash, /^scrypt\$16384\$8\$1\$[a-f0-9]{32}\$[a-f0-9]{128}$/);
  assert.equal(await passwordAuth.verifyPassword('StrongPass!2026', hash), true);
  assert.equal(await passwordAuth.verifyPassword('WrongPass!2026', hash), false);
  assert.equal(await passwordAuth.verifyPassword('StrongPass!2026', 'invalid-hash'), false);
  await assert.rejects(passwordAuth.hashPassword('short'), /between 12 and 1024/);
});

test('independent user authentication supports signup, login, sessions, role enforcement and logout', async () => {
  const users = new Map();
  const sessions = new Map();
  const mockPool = {
    async query(sql, params = []) {
      if (sql.includes('SELECT id FROM users WHERE email = ?')) {
        const match = [...users.values()].find(u => u.email === params[0] || (params[1] && u.username === params[2]));
        return [match ? [{ id: match.id }] : []];
      }
      if (sql.startsWith('INSERT INTO users')) {
        const [id, email, username, password_hash, full_name, phone] = params;
        users.set(id, { id, email, username, password_hash, full_name, phone, role: 'personal', team_access: 0, is_active: 1 });
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('INSERT INTO user_sessions')) {
        const [id, user_id, namespace, token_hash, ip, user_agent, expires_at] = params;
        sessions.set(token_hash, { id, user_id, namespace, token_hash, ip, user_agent, expires_at });
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('DELETE FROM user_sessions WHERE expires_at')) return [{ affectedRows: 0 }];
      if (sql.startsWith('DELETE FROM user_sessions WHERE token_hash')) {
        sessions.delete(params[0]);
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('FROM user_sessions s')) {
        const s = sessions.get(params[0]);
        if (!s || s.namespace !== params[1] || new Date(s.expires_at) <= params[2]) return [[]];
        const u = users.get(s.user_id);
        return [u ? [{ session_id: s.id, expires_at: s.expires_at, ...u }] : []];
      }
      if (sql.includes('FROM users') && sql.includes('WHERE email = ? OR username = ?')) {
        const u = [...users.values()].find(x => x.email === params[0] || x.username === params[1]);
        return [u ? [u] : []];
      }
      if (sql.startsWith('UPDATE users SET last_login_at')) return [{ affectedRows: 1 }];
      if (sql.includes('SELECT password_hash FROM users')) {
        const u = users.get(params[0]);
        return [u ? [{ password_hash: u.password_hash }] : []];
      }
      if (sql.startsWith('UPDATE users SET password_hash')) {
        const u = users.get(params[1]);
        if (u) u.password_hash = params[0];
        return [{ affectedRows: 1 }];
      }
      return [[]];
    }
  };

  const makeRes = () => ({ headers: {}, setHeader(k, v) { this.headers[k] = v; }, getHeader(k) { return this.headers[k]; } });
  const personalAuth = passwordAuth.createUserAuth({ pool: mockPool }, { namespace: 'personal', cookiePrefix: 'mypatch', secure: false });
  const teamAuth = passwordAuth.createUserAuth({ pool: mockPool }, { namespace: 'team', cookiePrefix: 'rackmap', secure: false });

  // Signup creates personal user and sets session cookie
  const resSignup = makeRes();
  const created = await personalAuth.signup(resSignup, 'Alice@Example.com', 'SuperSecretPassword123', {
    fullName: 'Alice Admin',
    username: 'alice_net',
    phone: '+374000000'
  });
  assert.ok(created?.user?.id);
  const cookieHeader = resSignup.headers['Set-Cookie'].at(-1).split(';')[0];
  assert.ok(cookieHeader.startsWith('mypatch_session='));

  // Session authenticates in personal namespace but NOT in team namespace
  const authed = await personalAuth.authenticate({ headers: { cookie: cookieHeader } }, makeRes());
  assert.equal(authed.email, 'alice@example.com');
  assert.equal(await teamAuth.authenticate({ headers: { cookie: cookieHeader } }, makeRes()), null);

  // Team login denied while role=personal and team_access=0
  assert.equal(await teamAuth.login(makeRes(), 'alice_net', 'SuperSecretPassword123'), false);

  // Grant team editor access and verify team login works by username
  users.get(created.user.id).role = 'editor';
  users.get(created.user.id).team_access = 1;
  const resTeam = makeRes();
  const teamUser = await teamAuth.login(resTeam, 'alice_net', 'SuperSecretPassword123');
  assert.equal(teamUser.role, 'editor');
  const teamCookie = resTeam.headers['Set-Cookie'].at(-1).split(';')[0];
  assert.ok(teamCookie.startsWith('rackmap_session='));
  assert.equal((await teamAuth.authenticate({ headers: { cookie: teamCookie } }, makeRes())).id, created.user.id);

  // Logout revokes server session
  await teamAuth.logout({ headers: { cookie: teamCookie } }, makeRes());
  assert.equal(await teamAuth.authenticate({ headers: { cookie: teamCookie } }, makeRes()), null);

  // Password change works
  const changed = await personalAuth.changePassword(created.user.id, 'SuperSecretPassword123', 'UpdatedSecretPassword456');
  assert.equal(changed.ok, true);
  assert.equal(await personalAuth.login(makeRes(), 'alice@example.com', 'SuperSecretPassword123'), false);
  assert.ok(await personalAuth.login(makeRes(), 'alice@example.com', 'UpdatedSecretPassword456'));
});

test('PostgreSQL-to-MySQL import validates bundles, supports dry-run, imports atomically and rolls back conflicts', async () => {
  const companyA = { ...D.empty(), company: 'Branch Office' };
  const companyRev0 = { ...D.empty(), company: 'Branch Office Old' };
  const pinHash = await hashPin('1234567890');
  const bundle = {
    format: 'patchpanel-pg-export',
    version: 1,
    companies: [{ id: 'branch-1', revision: 1, body: companyA }],
    history: [{ company_id: 'branch-1', revision: 0, saved_at: '2026-01-01T00:00:00.000Z', body: companyRev0 }],
    pin_session_config: [{ singleton: true, secret: 'x'.repeat(64) }],
    pin_keys: [{ id: 'pin-admin', label: 'Main Admin', pin_hash: pinHash, role: 'admin', enabled: true }],
    pin_company_access: [{ pin_id: 'pin-admin', company_id: 'branch-1' }],
    personal_accounts: [{ user_id: 'u1', email: 'u1@example.com', pin_hash: pinHash, full_name: 'User One', username: 'u1' }],
    personal_companies: [{ user_id: 'u1', id: 'default', revision: 0, body: { ...D.empty(), company: 'My Home Lab' } }],
    personal_history: [],
    view_links: [{ token: 'a'.repeat(64), scope: 'team', company_id: 'branch-1', title: 'Map', created_at: Date.now(), expires_at: Date.now() + 86400000, pdf_base64: Buffer.from('%PDF-1.4').toString('base64') }],
    audit_log: [{ space: 'shared', owner: '', actor: 'pin:pin-admin', ip: '127.0.0.1', action: 'company.create', target: 'branch-1' }]
  };

  // Dry run touches no connections
  const dryResult = await pgImport.importPostgresBundleToMysql({ getConnection: () => { throw new Error('must not connect'); } }, bundle, { dryRun: true });
  assert.equal(dryResult.dryRun, true);
  assert.equal(dryResult.validated.companies, 1);
  assert.equal(dryResult.validated.pinKeys, 1);

  // Full transactional import into mock MySQL state
  const storedCompanies = new Map();
  let committed = false;
  let rolledBack = false;
  const conn = {
    async beginTransaction() {},
    async commit() { committed = true; },
    async rollback() { rolledBack = true; },
    release() {},
    async query(sql, params) {
      if (sql.startsWith('SELECT revision, body FROM companies')) {
        const row = storedCompanies.get(params[0]);
        return [row ? [row] : []];
      }
      if (sql.startsWith('INSERT INTO companies')) {
        storedCompanies.set(params[0], { revision: params[1], body: params[5] });
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('SELECT body FROM company_history') || sql.startsWith('SELECT revision, body FROM personal_companies') || sql.startsWith('SELECT body FROM personal_history')) {
        return [[]];
      }
      return [{ affectedRows: 1 }];
    }
  };

  const imported = await pgImport.importPostgresBundleToMysql({ getConnection: async () => conn }, bundle);
  assert.equal(committed, true);
  assert.equal(rolledBack, false);
  assert.equal(imported.inserted.companies, 1);
  assert.equal(imported.inserted.history, 1);
  assert.equal(imported.inserted.pinKeys, 1);
  assert.equal(imported.inserted.personalAccounts, 1);
  assert.equal(imported.inserted.viewLinks, 1);

  // Replacing untouched empty default placeholder succeeds cleanly
  storedCompanies.set('default', { revision: 0, body: JSON.stringify(D.empty()) });
  const defaultBundle = {
    format: 'patchpanel-pg-export',
    version: 1,
    companies: [{ id: 'default', revision: 2, body: { ...D.empty(), company: 'Imported HQ' } }],
    history: []
  };
  const updateConn = {
    ...conn,
    async query(sql, params) {
      if (sql.startsWith('UPDATE companies SET')) {
        storedCompanies.set(params[5], { revision: params[0], body: params[4] });
        return [{ affectedRows: 1 }];
      }
      return conn.query(sql, params);
    }
  };
  const replaced = await pgImport.importPostgresBundleToMysql({ getConnection: async () => updateConn }, defaultBundle);
  assert.equal(replaced.inserted.companiesReplacedEmpty, 1);

  // Conflict on non-empty company rolls back cleanly
  storedCompanies.set('branch-1', { revision: 99, body: JSON.stringify({ ...D.empty(), company: 'Different' }) });
  committed = false;
  rolledBack = false;
  await assert.rejects(pgImport.importPostgresBundleToMysql({ getConnection: async () => conn }, bundle), /Conflict/);
  assert.equal(rolledBack, true);
  assert.equal(committed, false);
});

test('secure /api/health endpoint reports ok, 503 on DB outage, hides secrets and honors HEALTH_TOKEN', async t => {
  let dbHealthy = true;
  const mockStore = {
    engine: 'mysql',
    ping: async () => {
      if (!dbHealthy) throw new Error('ECONNREFUSED secret_db_pass');
      return { ok: true, schemaVersion: 3 };
    },
    list: async () => [],
    close() {}
  };
  const server = createApp({
    cloud: true,
    store: mockStore,
    enableBackupTimer: false,
    env: { ...process.env, NODE_ENV: 'production', HEALTH_TOKEN: 'super-secret-health-token-123456', DB_PASSWORD: 'NEVER_EXPOSE_THIS_PASSWORD' }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(r => server.close(r));
  });
  const base = 'http://127.0.0.1:' + server.address().port;

  const okRes = await fetch(base + '/api/health');
  assert.equal(okRes.status, 200);
  const okBody = await okRes.json();
  assert.equal(okBody.status, 'ok');
  assert.equal(okBody.storage, 'mysql');
  assert.equal(okBody.schemaVersion, 3);
  assert.equal(okBody.memoryMB, undefined);
  assert.ok(!JSON.stringify(okBody).includes('NEVER_EXPOSE'));

  const detailRes = await fetch(base + '/api/health', {
    headers: { Authorization: 'Bearer super-secret-health-token-123456' }
  });
  assert.equal(detailRes.status, 200);
  const detailBody = await detailRes.json();
  assert.equal(typeof detailBody.memoryMB, 'number');
  assert.equal(detailBody.nodeVersion, process.version);

  dbHealthy = false;
  const downRes = await fetch(base + '/api/health');
  assert.equal(downRes.status, 503);
  const downText = await downRes.text();
  assert.ok(downText.includes('"degraded"'));
  assert.ok(!downText.includes('secret_db_pass'));
});

test('viewer role is strictly read-only on team mutations and new-start.js boots cleanly', async t => {
  const store = {
    engine: 'mysql',
    ping: async () => ({ ok: true, schemaVersion: 3 }),
    list: async () => [{ id: 'default', revision: 0, name: 'HQ', floorCount: 1 }],
    read: async () => ({ revision: 0, state: { ...D.empty(), company: 'HQ' }, companyId: 'default' }),
    create: async () => { throw new Error('viewer must not create'); },
    close() {}
  };
  const server = startServer({
    listen: false,
    noSignals: true,
    cloud: true,
    store,
    enableBackupTimer: false,
    auth: {
      authenticate: async () => ({ id: randomUUID(), email: 'viewer@example.com', role: 'viewer', team_access: true, method: 'account' }),
      clear() {}
    }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(r => server.close(r));
  });
  const base = 'http://127.0.0.1:' + server.address().port;

  const getCompanies = await fetch(base + '/api/companies');
  assert.equal(getCompanies.status, 200);

  const createAttempt = await fetch(base + '/api/companies', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Unauthorized', floorCount: 1 })
  });
  assert.equal(createAttempt.status, 403);
});

test('env-config validates required production MySQL variables and respects APP_URL', () => {
  const missing = envConfig.publicConfig({ NODE_ENV: 'production' });
  assert.equal(missing.setupRequired, true);
  assert.ok(missing.missing.includes('DB_NAME'));
  assert.ok(missing.missing.includes('DB_USER'));
  assert.ok(missing.missing.includes('SESSION_SECRET'));

  const ready = envConfig.publicConfig({
    NODE_ENV: 'production',
    APP_URL: 'https://phachpanel.smarttechllc.am',
    DB_HOST: 'localhost',
    DB_PORT: '3306',
    DB_NAME: 'mdvovqwqjkwglcdq_PhachPanel',
    DB_USER: 'patch_user',
    DB_PASSWORD: 'test-only-value',
    SESSION_SECRET: 'a'.repeat(48)
  });
  assert.equal(ready.setupRequired, false);
  assert.equal(ready.storage, 'mysql');
  assert.equal(ready.accountEnabled, true);
  assert.equal(ready.personalAccountEnabled, true);
});

test('new-start.js boots gracefully on Passenger even before .env DB credentials are configured', async t => {
  const server = startServer({
    listen: false,
    noSignals: true,
    cloud: true,
    enableBackupTimer: false,
    env: { NODE_ENV: 'production', APP_URL: 'https://phachpanel.smarttechllc.am' }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(r => server.close(r));
  });
  const base = 'http://127.0.0.1:' + server.address().port;

  const healthRes = await fetch(base + '/api/health');
  assert.equal(healthRes.status, 503);
  const health = await healthRes.json();
  assert.equal(health.database, 'not_configured');
  assert.ok(Array.isArray(health.missing) && health.missing.includes('DB_NAME'));

  const cfgRes = await fetch(base + '/api/config');
  assert.equal(cfgRes.status, 200);
  const cfg = await cfgRes.json();
  assert.equal(cfg.setupRequired, true);

  const indexRes = await fetch(base + '/');
  assert.equal(indexRes.status, 200);
});

test('public-files resolves pdfkit, pdfjs-dist and exceljs via Node module resolution', () => {
  const { publicFiles } = require('../src/server/public-files');
  for (const key of ['/pdfkit.js', '/pdfjs/pdf.mjs', '/pdfjs/pdf.worker.mjs', '/exceljs.min.js', '/index.html']) {
    assert.ok(publicFiles[key] && fs.existsSync(publicFiles[key]), `Missing public file for ${key}`);
  }
});

test('Supabase SQL dump parser handles INSERT rows, escaped quotes, UTF-8 JSON, timestamps and auth.users', async () => {
  const os = require('node:os');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'patchpanel-sql-import-'));
  try {
    const companyState = {
      ...D.empty(),
      company: "Սմարթ Թեք 'HQ' (Երևան)",
      floors: [
        {
          id: 'fl-1',
          name: '1-ին հարկ',
          racks: []
        }
      ]
    };
    const jsonEscaped = JSON.stringify(companyState).replace(/'/g, "''");
    const pinHash = await hashPin('1234567890');

    fs.writeFileSync(
      path.join(tmpDir, 'companies_rows.sql'),
      `INSERT INTO rackmap.companies (id, revision, body, created_at) VALUES ('default', 4, '${jsonEscaped}'::jsonb, '2026-10-12 17:46:19.319+00');`
    );
    fs.writeFileSync(
      path.join(tmpDir, 'company_history_rows.sql'),
      `INSERT INTO "rackmap"."company_history" ("company_id", "revision", "saved_at", "body") VALUES ('default', 3, '2026-10-12 05:57:08.17+00', '${jsonEscaped}'), ('deleted-co', 1, '2026-10-11 00:00:00+00', '${jsonEscaped}');`
    );
    fs.writeFileSync(
      path.join(tmpDir, 'pin_keys_rows.sql'),
      `INSERT INTO rackmap.pin_keys (id, label, pin_hash, enabled, created_at, role, updated_at) VALUES ('pin-admin-1', 'Admin PIN', '${pinHash}', true, '2026-09-16 19:58:07.133675+00', 'admin', '2026-11-16 09:31:30.552569+00');`
    );
    fs.writeFileSync(
      path.join(tmpDir, 'pin_company_access_rows.sql'),
      `INSERT INTO rackmap.pin_company_access (pin_id, company_id) VALUES ('pin-admin-1', 'default'), ('pin-admin-1', 'deleted-co');`
    );
    fs.writeFileSync(
      path.join(tmpDir, 'audit_log_rows.sql'),
      `INSERT INTO rackmap.audit_log (id, created_at, space, owner, actor, ip, action, target) VALUES (1, '2026-10-10 16:33:01.007+00', 'shared', '', 'pin:pin-admin-1', '127.0.0.1', 'project.move', 'a -> b, (c)');`
    );
    fs.writeFileSync(
      path.join(tmpDir, 'users_rows.sql'),
      `INSERT INTO auth.users (id, email, encrypted_password, raw_user_meta_data, created_at, phone, deleted_at) VALUES ('0675eed9-b77d-4fb1-ab27-ca9be995bfe5', 'User@Example.com', '$2a$10$legacybcryptplaceholder', '{"username":"netadmin","full_name":"Net Admin","phone":"+374000001"}', '2026-09-10 04:21:28.972744+00', null, null);`
    );
    fs.writeFileSync(
      path.join(tmpDir, 'schema_version_rows.sql'),
      `INSERT INTO rackmap.schema_version (version) VALUES (1), (2);`
    );
    fs.writeFileSync(
      path.join(tmpDir, 'live_presence_rows.sql'),
      `INSERT INTO rackmap.live_presence (scope, actor_id, client_id) VALUES ('shared', 'a', 'b');`
    );

    const { bundle, loadedFiles, ignoredFiles } = pgImport.readFromSqlDir(tmpDir);
    assert.equal(bundle.companies.length, 1);
    assert.equal(bundle.companies[0].body.company, "Սմարթ Թեք 'HQ' (Երևան)");
    assert.equal(bundle.history.length, 2);
    assert.equal(bundle.pin_keys.length, 1);
    assert.equal(bundle.pin_keys[0].enabled, true);
    assert.equal(bundle.audit_log.length, 1);
    assert.equal(bundle.audit_log[0].target, 'a -> b, (c)');
    assert.equal(bundle.users.length, 1);
    assert.equal(bundle.users[0].email, 'user@example.com');
    assert.equal(bundle.users[0].username, 'netadmin');
    assert.equal(bundle.users[0].full_name, 'Net Admin');
    assert.ok(bundle.users[0].password_hash.startsWith('locked$'));
    assert.equal(loadedFiles.length, 6);
    assert.equal(ignoredFiles.length, 2);

    const ts = pgImport.parsePgTimestamp('2026-09-16 19:58:07.133675+00');
    assert.equal(ts.toISOString(), '2026-09-16T19:58:07.133Z');

    const summary = pgImport.validateBundle(bundle);
    assert.equal(summary.companies, 1);
    assert.equal(summary.history, 1);
    assert.ok(summary.warnings.some(w => w.includes('orphan company_history')));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
