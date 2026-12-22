'use strict';
const D = require('../shared/domain');
const { randomInt, randomBytes, createHash } = require('node:crypto');
const { hashPin, verifyPin, createPinAuth } = require('./pin-auth');
const { parseJson, extractMeta } = require('./mysql-store');
const { getClientIp, isSecureRequest, normalizeEnv } = require('./env-config');

// A separate set of tables keeps personal records out of team lists and exports.
function accountStore(pool, userId) {
  if (!userId) throw new Error('Account identity required');
  return {
    cloud: true,
    engine: 'mysql',
    pool,
    directory: 'My Patch',
    database: 'Personal MySQL workspace',
    backups: 'JSON',
    transfer: request => require('./project-transfer').transferMysql(pool, userId, request),
    remove: (id, revision, name) => require('./project-delete').removeMysql(pool, userId, id, revision, name),

    async list() {
      const [rows] = await pool.query(
        'SELECT id, revision, company_name AS name, floor_count AS floorCount FROM personal_companies WHERE user_id = ? ORDER BY created_at, id',
        [userId]
      );
      return rows.map(r => ({
        id: r.id,
        revision: Number(r.revision),
        name: r.name,
        floorCount: Number(r.floorCount)
      }));
    },

    async read(id) {
      const [rows] = await pool.query(
        'SELECT revision, body FROM personal_companies WHERE user_id = ? AND id = ? LIMIT 1',
        [userId, id]
      );
      return rows[0] ? { revision: Number(rows[0].revision), state: parseJson(rows[0].body), companyId: id } : null;
    },

    async create(id, state) {
      D.validate(state);
      const meta = extractMeta(state);
      await pool.query(
        'INSERT INTO personal_companies(user_id, id, revision, company_name, company_name_key, floor_count, body) VALUES(?, ?, 0, ?, ?, ?, ?)',
        [userId, id, meta.companyName, meta.companyNameKey, meta.floorCount, JSON.stringify(state)]
      );
    },

    async save(id, state, revision) {
      D.validate(state);
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        const [rows] = await conn.query(
          'SELECT revision, body FROM personal_companies WHERE user_id = ? AND id = ? FOR UPDATE',
          [userId, id]
        );
        const current = rows[0];
        if (!current) throw new Error('Company not found');
        const currentRev = Number(current.revision);
        const currentBody = parseJson(current.body);
        let merged = false;
        let expectedRev = revision;

        if (currentRev !== revision) {
          const [baseRows] = await conn.query(
            'SELECT body FROM personal_history WHERE user_id = ? AND company_id = ? AND revision = ? LIMIT 1',
            [userId, id, revision]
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
          'INSERT INTO personal_history(user_id, company_id, revision, body) VALUES(?, ?, ?, ?) ON DUPLICATE KEY UPDATE body = VALUES(body), saved_at = CURRENT_TIMESTAMP(3)',
          [userId, id, expectedRev, JSON.stringify(currentBody)]
        );
        await conn.query(
          'DELETE FROM personal_history WHERE user_id = ? AND company_id = ? AND revision < ?',
          [userId, id, expectedRev - 49]
        );
        await conn.query(
          'UPDATE personal_companies SET company_name = ?, company_name_key = ?, floor_count = ?, body = ?, revision = ? WHERE user_id = ? AND id = ?',
          [meta.companyName, meta.companyNameKey, meta.floorCount, JSON.stringify(state), expectedRev + 1, userId, id]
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
        'SELECT revision, saved_at FROM personal_history WHERE user_id = ? AND company_id = ? ORDER BY revision DESC',
        [userId, id]
      );
      return rows.map(r => ({ revision: Number(r.revision), saved_at: r.saved_at }));
    },

    async version(id, revision) {
      const [rows] = await pool.query(
        'SELECT body FROM personal_history WHERE user_id = ? AND company_id = ? AND revision = ? LIMIT 1',
        [userId, id, revision]
      );
      return rows[0] ? { state: parseJson(rows[0].body) } : null;
    },

    async backup() {
      const conn = await pool.getConnection();
      try {
        await conn.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
        await conn.query('START TRANSACTION READ ONLY');
        const [companiesRaw] = await conn.query(
          'SELECT id, revision, body FROM personal_companies WHERE user_id = ? ORDER BY id',
          [userId]
        );
        const [historyRaw] = await conn.query(
          'SELECT company_id, revision, saved_at, body FROM personal_history WHERE user_id = ? ORDER BY company_id, revision',
          [userId]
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
    }
  };
}

function createAccounts(store, options = {}) {
  const pool = store.pool;
  const env = normalizeEnv(options.env || process.env);
  const cookieName = 'mypatch_recovery';

  const getSessionSecret = async () => {
    const [rows] = await pool.query('SELECT secret FROM pin_session_config WHERE singleton = 1 LIMIT 1');
    if (rows[0]?.secret) return rows[0].secret;
    if (env.SESSION_SECRET && env.SESSION_SECRET.length >= 32) return env.SESSION_SECRET;
    return null;
  };

  const configure = async (row, req) => {
    if (!row) return null;
    const secret = await getSessionSecret();
    if (!secret) return null;
    return createPinAuth(store, {
      cookieName,
      secure: options.secure ?? isSecureRequest(req, env),
      env: {
        ...env,
        SESSION_SECRET: secret,
        RACKMAP_SESSION_SECRET: secret,
        RACKMAP_PIN_HASHES: JSON.stringify({ [row.user_id]: row.pin_hash })
      }
    });
  };

  return {
    async provision(user, rotate = false) {
      if (!rotate) {
        const [existing] = await pool.query('SELECT 1 FROM personal_accounts WHERE user_id = ? LIMIT 1', [user.id]);
        if (existing.length) return null;
      }
      const fallbackSecret = env.SESSION_SECRET && env.SESSION_SECRET.length >= 32
        ? env.SESSION_SECRET
        : randomBytes(32).toString('hex');
      await pool.query('INSERT IGNORE INTO pin_session_config(singleton, secret) VALUES(1, ?)', [fallbackSecret]);

      const pin = String(randomInt(100000000000, 1000000000000));
      const hash = await hashPin(pin);
      const fullName = String(user.full_name || user.fullName || '').trim().slice(0, 200);
      const phone = String(user.phone || '').trim().slice(0, 60);
      const username = String(user.username || '').trim().slice(0, 80);
      const usernameKey = username ? username.toLowerCase() : null;
      const email = String(user.email || '').trim().toLowerCase().slice(0, 191);

      let updated = false;
      if (rotate) {
        const [res] = await pool.query(
          'UPDATE personal_accounts SET pin_hash = ?, email = ?, full_name = ?, phone = ?, username = ?, username_key = ? WHERE user_id = ?',
          [hash, email, fullName, phone, username, usernameKey, user.id]
        );
        updated = res.affectedRows > 0;
      } else {
        const [res] = await pool.query(
          'INSERT IGNORE INTO personal_accounts(user_id, email, pin_hash, full_name, phone, username, username_key) VALUES(?, ?, ?, ?, ?, ?, ?)',
          [user.id, email, hash, fullName, phone, username, usernameKey]
        );
        updated = res.affectedRows > 0;
      }

      const empty = D.empty();
      const meta = extractMeta(empty);
      await pool.query(
        'INSERT IGNORE INTO personal_companies(user_id, id, revision, company_name, company_name_key, floor_count, body) VALUES(?, ?, 0, ?, ?, ?, ?)',
        [user.id, 'default', meta.companyName, meta.companyNameKey, meta.floorCount, JSON.stringify(empty)]
      );
      return updated ? pin : null;
    },

    async emailForLogin(identifier) {
      if (typeof identifier !== 'string' || !identifier.trim()) return null;
      const clean = identifier.trim().toLowerCase();
      const [userRows] = await pool.query(
        'SELECT email FROM users WHERE email = ? OR username = ? LIMIT 1',
        [clean, clean]
      );
      if (userRows[0]?.email) return userRows[0].email;
      const [rows] = await pool.query(
        'SELECT email FROM personal_accounts WHERE email = ? OR username_key = ? LIMIT 1',
        [clean, clean]
      );
      return rows[0]?.email || null;
    },

    async login(req, res, email, pin) {
      const ip = getClientIp(req, env);
      const key = createHash('sha256').update('personal-recovery:' + ip).digest('hex');
      if ((await store.pinAttempt(key)) > 5) return { limited: true };
      if (typeof pin !== 'string' || !/^\d{8,12}$/.test(pin)) return null;

      let rows;
      if (typeof email === 'string' && email.trim()) {
        const clean = email.trim().toLowerCase();
        [rows] = await pool.query(
          'SELECT user_id, pin_hash FROM personal_accounts WHERE email = ? OR username_key = ?',
          [clean, clean]
        );
      } else {
        [rows] = await pool.query('SELECT user_id, pin_hash FROM personal_accounts');
      }

      let row = null;
      for (const candidate of rows) {
        if (await verifyPin(pin, candidate.pin_hash)) {
          row = candidate;
          break;
        }
      }
      const auth = await configure(row, req);
      const result = await auth?.login(req, res, pin);
      if (result && !result.limited) {
        await store.pinReset(key);
        return { ...result, method: 'recovery' };
      }
      return result || null;
    },

    async authenticate(req, res) {
      const token = (req.headers.cookie || '')
        .split(';')
        .map(s => s.trim())
        .find(s => s.startsWith(cookieName + '='))
        ?.slice(cookieName.length + 1);
      if (!token || token.length > 500) return null;
      let id;
      try {
        id = JSON.parse(Buffer.from(token.split('.')[0], 'base64url')).id;
      } catch {
        return null;
      }
      if (typeof id !== 'string' || id.length > 64) return null;
      const [rows] = await pool.query('SELECT user_id, pin_hash FROM personal_accounts WHERE user_id = ? LIMIT 1', [id]);
      const user = await (await configure(rows[0], req))?.authenticate(req, res);
      return user ? { ...user, method: 'recovery' } : null;
    },

    clear(res, req) {
      const current = res.getHeader('Set-Cookie') || [];
      const list = Array.isArray(current) ? current : [current];
      const secure = options.secure ?? isSecureRequest(req, env);
      res.setHeader('Set-Cookie', [
        ...list,
        `${cookieName}=; Path=/api; HttpOnly; ${secure ? 'Secure; ' : ''}SameSite=Strict; Max-Age=0`
      ]);
    },

    scope: userId => accountStore(pool, userId)
  };
}

module.exports = { accountStore, createAccounts };
