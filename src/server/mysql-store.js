'use strict';
const mysql = require('mysql2/promise');
const D = require('../shared/domain');
const { normalizeEnv } = require('./env-config');

function parseJson(value) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return JSON.parse(value);
  if (Buffer.isBuffer(value)) return JSON.parse(value.toString('utf8'));
  return value;
}

function companyNameKey(name) {
  const clean = typeof name === 'string' ? name.trim().toLowerCase() : '';
  return clean ? clean.slice(0, 191) : null;
}

function extractMeta(state) {
  const companyName = typeof state?.company === 'string' ? state.company.trim().slice(0, 255) : '';
  const floorCount = Array.isArray(state?.floors) ? state.floors.length : 0;
  return {
    companyName,
    companyNameKey: companyNameKey(companyName),
    floorCount
  };
}

function createPool(sourceEnv = process.env) {
  const env = normalizeEnv(sourceEnv);
  if (!env.DB_NAME) throw new Error('DB_NAME is required for MySQL storage');
  if (!env.DB_USER) throw new Error('DB_USER is required for MySQL storage');
  const poolLimit = Math.max(1, Math.min(50, Number(env.DB_POOL_LIMIT) || 10));
  const config = {
    database: env.DB_NAME,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    waitForConnections: true,
    connectionLimit: poolLimit,
    maxIdle: Math.min(poolLimit, 10),
    idleTimeout: 60000,
    queueLimit: 0,
    enableKeepAlive: true,
    keepAliveInitialDelay: 10000,
    charset: 'utf8mb4',
    timezone: 'Z',
    multipleStatements: false
  };
  if (env.DB_SOCKET_PATH) {
    config.socketPath = env.DB_SOCKET_PATH;
  } else {
    config.host = env.DB_HOST || 'localhost';
    config.port = Number(env.DB_PORT) || 3306;
  }
  if (env.DB_SSL === 'true' || env.DB_SSL === '1') {
    config.ssl = { rejectUnauthorized: true };
  }
  return mysql.createPool(config);
}

function isMissingTableError(error) {
  return error?.code === 'ER_NO_SUCH_TABLE' || error?.errno === 1146;
}

function openMysqlStore(options = {}) {
  const env = normalizeEnv(options.env || process.env);
  const pool = options.pool || createPool(env);
  const dbName = env.DB_NAME || 'mdvovqwqjkwglcdq_PhachPanel';

  const read = async id => {
    const [rows] = await pool.query('SELECT revision, body FROM companies WHERE id = ? LIMIT 1', [id]);
    return rows[0] ? { revision: Number(rows[0].revision), state: parseJson(rows[0].body), companyId: id } : null;
  };

  return {
    cloud: true,
    engine: 'mysql',
    pool,
    read,
    directory: 'MySQL',
    database: `MySQL · ${dbName}`,
    backups: 'Վերջին 50 փոփոխությունները, 72 ժամվա ավտոմատ պատճեններ և JSON արտահանում',

    async ping() {
      await pool.query('SELECT 1 AS ok');
      let schemaVersion = 0;
      try {
        const [rows] = await pool.query('SELECT MAX(version) AS version FROM schema_migrations');
        schemaVersion = Number(rows[0]?.version || 0);
      } catch (error) {
        if (!isMissingTableError(error)) throw error;
      }
      return { ok: true, schemaVersion };
    },

    transfer: request => require('./project-transfer').transferMysql(pool, null, request),
    remove: (id, revision, name) => require('./project-delete').removeMysql(pool, null, id, revision, name),

    async list() {
      const [rows] = await pool.query(
        'SELECT id, revision, company_name AS name, floor_count AS count FROM companies ORDER BY created_at, id'
      );
      return rows.map(x => ({
        id: x.id,
        revision: Number(x.revision),
        name: x.name,
        floorCount: Number(x.count)
      }));
    },

    async create(id, state) {
      D.validate(state);
      const meta = extractMeta(state);
      await pool.query(
        'INSERT INTO companies(id, revision, company_name, company_name_key, floor_count, body) VALUES(?, 0, ?, ?, ?, ?)',
        [id, meta.companyName, meta.companyNameKey, meta.floorCount, JSON.stringify(state)]
      );
    },

    async save(id, state, revision) {
      D.validate(state);
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        const [rows] = await conn.query('SELECT revision, body FROM companies WHERE id = ? FOR UPDATE', [id]);
        const current = rows[0];
        if (!current) throw new Error('Company not found');
        const currentRev = Number(current.revision);
        const currentBody = parseJson(current.body);
        let merged = false;
        let expectedRev = revision;

        if (currentRev !== revision) {
          const [baseRows] = await conn.query(
            'SELECT body FROM company_history WHERE company_id = ? AND revision = ? LIMIT 1',
            [id, revision]
          );
          try {
            if (!baseRows[0]) throw new Error('Missing base');
            state = require('../shared/merge-state').merge(parseJson(baseRows[0].body), state, currentBody);
            D.validate(state);
            merged = true;
            expectedRev = currentRev;
          } catch {
            await conn.rollback();
            return { conflict: true, revision: currentRev };
          }
        }

        const meta = extractMeta(state);
        await conn.query(
          'INSERT INTO company_history(company_id, revision, body) VALUES(?, ?, ?) ON DUPLICATE KEY UPDATE body = VALUES(body), saved_at = CURRENT_TIMESTAMP(3)',
          [id, expectedRev, JSON.stringify(currentBody)]
        );
        await conn.query('DELETE FROM company_history WHERE company_id = ? AND revision < ?', [id, expectedRev - 49]);
        await conn.query(
          'UPDATE companies SET revision = ?, company_name = ?, company_name_key = ?, floor_count = ?, body = ? WHERE id = ?',
          [expectedRev + 1, meta.companyName, meta.companyNameKey, meta.floorCount, JSON.stringify(state), id]
        );
        await conn.commit();
        return { revision: expectedRev + 1, ...(merged ? { state } : {}) };
      } catch (error) {
        await conn.rollback().catch(() => {});
        throw error;
      } finally {
        conn.release();
      }
    },

    async history(id) {
      const [rows] = await pool.query(
        'SELECT revision, saved_at FROM company_history WHERE company_id = ? ORDER BY revision DESC',
        [id]
      );
      return rows.map(x => ({ revision: Number(x.revision), saved_at: x.saved_at }));
    },

    async version(id, revision) {
      const [rows] = await pool.query(
        'SELECT body FROM company_history WHERE company_id = ? AND revision = ? LIMIT 1',
        [id, revision]
      );
      return rows[0] ? { state: parseJson(rows[0].body) } : null;
    },

    async backup() {
      const conn = await pool.getConnection();
      try {
        await conn.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
        await conn.query('START TRANSACTION READ ONLY');
        const [companiesRaw] = await conn.query('SELECT id, revision, body FROM companies ORDER BY id');
        const [historyRaw] = await conn.query(
          'SELECT company_id, revision, saved_at, body FROM company_history ORDER BY company_id, revision'
        );
        await conn.commit();
        return {
          format: 'ditaknet-rackmap-cloud',
          version: 1,
          engine: 'mysql',
          exportedAt: new Date().toISOString(),
          companies: companiesRaw.map(r => ({ id: r.id, revision: Number(r.revision), body: parseJson(r.body) })),
          history: historyRaw.map(r => ({
            company_id: r.company_id,
            revision: Number(r.revision),
            saved_at: r.saved_at instanceof Date ? r.saved_at.toISOString() : String(r.saved_at),
            body: parseJson(r.body)
          }))
        };
      } catch (error) {
        await conn.rollback().catch(() => {});
        throw error;
      } finally {
        conn.release();
      }
    },

    async pinAttempt(key) {
      await pool.query('DELETE FROM pin_attempts WHERE started_at < DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 15 MINUTE)');
      await pool.query(
        'INSERT INTO pin_attempts(attempt_key, attempts, started_at) VALUES(?, 1, UTC_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE attempts = attempts + 1',
        [key]
      );
      const [rows] = await pool.query('SELECT attempts FROM pin_attempts WHERE attempt_key = ? LIMIT 1', [key]);
      return Number(rows[0]?.attempts || 1);
    },

    async pinReset(key) {
      await pool.query('DELETE FROM pin_attempts WHERE attempt_key = ?', [key]);
    },

    async pinEnabled() {
      try {
        const [rows] = await pool.query(
          'SELECT (EXISTS(SELECT 1 FROM pin_keys WHERE enabled = 1) AND EXISTS(SELECT 1 FROM pin_session_config)) AS enabled'
        );
        return Boolean(Number(rows[0]?.enabled));
      } catch (error) {
        if (isMissingTableError(error)) return false;
        throw error;
      }
    },

    async pinConfiguration() {
      try {
        const [rows] = await pool.query(
          'SELECT c.secret, k.id, k.pin_hash FROM pin_session_config c CROSS JOIN pin_keys k WHERE k.enabled = 1'
        );
        if (!rows.length) return null;
        return {
          RACKMAP_SESSION_SECRET: rows[0].secret,
          RACKMAP_PIN_HASHES: JSON.stringify(Object.fromEntries(rows.map(row => [row.id, row.pin_hash])))
        };
      } catch (error) {
        if (isMissingTableError(error)) return null;
        throw error;
      }
    },

    async pinRole(id) {
      const [rows] = await pool.query('SELECT role FROM pin_keys WHERE id = ? AND enabled = 1 LIMIT 1', [id]);
      return rows[0]?.role || 'user';
    },

    async pinUsers() {
      const [keys] = await pool.query(
        'SELECT id, label, role, enabled, created_at, updated_at FROM pin_keys ORDER BY (role = \'admin\') DESC, created_at ASC'
      );
      const [accessRows] = await pool.query('SELECT pin_id, company_id FROM pin_company_access');
      const byPin = new Map();
      for (const row of accessRows) {
        if (!byPin.has(row.pin_id)) byPin.set(row.pin_id, []);
        byPin.get(row.pin_id).push(row.company_id);
      }
      return keys.map(k => ({
        id: k.id,
        label: k.label,
        role: k.role,
        enabled: Boolean(k.enabled),
        created_at: k.created_at,
        updated_at: k.updated_at,
        company_ids: byPin.get(k.id) || [],
        companyIds: byPin.get(k.id) || []
      }));
    },

    async pinCreate(id, label, pinHash, role = 'user') {
      const safeRole = role === 'admin' ? 'admin' : 'user';
      await pool.query('INSERT INTO pin_keys(id, label, pin_hash, role, enabled) VALUES(?, ?, ?, ?, 1)', [
        id,
        label,
        pinHash,
        safeRole
      ]);
    },

    async pinUpdate(id, label, enabled, pinHash) {
      const [result] = await pool.query(
        `UPDATE pin_keys
         SET label = ?,
             enabled = CASE WHEN role = 'admin' THEN 1 ELSE ? END,
             pin_hash = COALESCE(?, pin_hash),
             updated_at = CURRENT_TIMESTAMP(3)
         WHERE id = ?`,
        [label, enabled ? 1 : 0, pinHash, id]
      );
      return { rows: result.affectedRows > 0 ? [{ id }] : [] };
    },

    async pinDelete(id) {
      const [result] = await pool.query("DELETE FROM pin_keys WHERE id = ? AND role <> 'admin'", [id]);
      return { rows: result.affectedRows > 0 ? [{ id }] : [] };
    },

    async pinAccess(id) {
      const [keyRows] = await pool.query('SELECT role FROM pin_keys WHERE id = ? LIMIT 1', [id]);
      if (!keyRows[0]) return null;
      const [accessRows] = await pool.query('SELECT company_id FROM pin_company_access WHERE pin_id = ?', [id]);
      return {
        role: keyRows[0].role,
        ids: accessRows.map(r => r.company_id)
      };
    },

    async pinSetAccess(id, ids) {
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        await conn.query('DELETE FROM pin_company_access WHERE pin_id = ?', [id]);
        for (const companyId of ids) {
          await conn.query('INSERT IGNORE INTO pin_company_access(pin_id, company_id) VALUES(?, ?)', [id, companyId]);
        }
        await conn.commit();
      } catch (error) {
        await conn.rollback().catch(() => {});
        throw error;
      } finally {
        conn.release();
      }
    },

    async usersList() {
      const [rows] = await pool.query(
        'SELECT id, email, username, full_name, phone, role, team_access, is_active, created_at, updated_at, last_login_at FROM users ORDER BY created_at DESC'
      );
      return rows.map(r => ({
        ...r,
        team_access: Boolean(r.team_access),
        is_active: Boolean(r.is_active)
      }));
    },

    async userUpdate(id, { role, teamAccess, isActive, fullName, phone, passwordHash }) {
      const fields = [];
      const args = [];
      if (role && ['admin', 'editor', 'viewer', 'personal'].includes(role)) {
        fields.push('role = ?');
        args.push(role);
      }
      if (typeof teamAccess === 'boolean') {
        fields.push('team_access = ?');
        args.push(teamAccess ? 1 : 0);
      }
      if (typeof isActive === 'boolean') {
        fields.push('is_active = ?');
        args.push(isActive ? 1 : 0);
      }
      if (typeof fullName === 'string') {
        fields.push('full_name = ?');
        args.push(fullName.trim().slice(0, 200));
      }
      if (typeof phone === 'string') {
        fields.push('phone = ?');
        args.push(phone.trim().slice(0, 60));
      }
      if (typeof passwordHash === 'string' && passwordHash) {
        fields.push('password_hash = ?');
        args.push(passwordHash);
      }
      if (!fields.length) return { updated: false };
      args.push(id);
      const [result] = await pool.query(`UPDATE users SET ${fields.join(', ')} WHERE id = ?`, args);
      if (isActive === false) {
        await pool.query('DELETE FROM user_sessions WHERE user_id = ?', [id]).catch(() => {});
      }
      return { updated: result.affectedRows > 0 };
    },

    close: () => pool.end()
  };
}

module.exports = {
  createPool,
  openMysqlStore,
  openCloudStore: openMysqlStore,
  parseJson,
  companyNameKey,
  extractMeta,
  isMissingTableError
};
