'use strict';
const { randomBytes, randomUUID, scrypt, timingSafeEqual, createHash } = require('node:crypto');
const { promisify } = require('node:util');
const { getClientIp, isSecureRequest, normalizeEnv } = require('./env-config');

const scryptAsync = promisify(scrypt);
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 64;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const DUMMY_HASH = 'scrypt$16384$8$1$' + '0'.repeat(32) + '$' + '0'.repeat(128);

async function hashPassword(password, { minLength = 12 } = {}) {
  if (typeof password !== 'string' || password.length < minLength || password.length > 1024) {
    throw new Error(`Password must be between ${minLength} and 1024 characters`);
  }
  const salt = randomBytes(16).toString('hex');
  const derived = await scryptAsync(password, salt, KEY_LEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: 64 * 1024 * 1024
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt}$${derived.toString('hex')}`;
}

async function verifyPassword(password, stored) {
  if (typeof password !== 'string' || password.length > 1024 || typeof stored !== 'string') {
    return false;
  }
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const salt = parts[4];
  const digest = parts[5];
  if (!Number.isInteger(N) || N < 1024 || N > 131072 || !Number.isInteger(r) || r < 1 || !Number.isInteger(p) || p < 1) {
    return false;
  }
  if (!/^[a-f0-9]{32,64}$/.test(salt) || !/^[a-f0-9]{64,256}$/.test(digest)) {
    return false;
  }
  const expected = Buffer.from(digest, 'hex');
  const actual = await scryptAsync(password, salt, expected.length, {
    N,
    r,
    p,
    maxmem: 128 * 1024 * 1024
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function sha256(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

function parseCookies(req) {
  const out = {};
  const header = req?.headers?.cookie || '';
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = val;
  }
  return out;
}

function appendCookie(res, cookieValue) {
  const prev = res.getHeader?.('Set-Cookie');
  const list = Array.isArray(prev) ? prev : prev ? [prev] : [];
  res.setHeader('Set-Cookie', [...list, cookieValue]);
}

function normalizeUsername(username) {
  if (typeof username !== 'string') return null;
  const clean = username.trim().toLowerCase();
  if (!clean) return null;
  if (!/^[a-z0-9._-]{3,40}$/.test(clean)) return false;
  return clean;
}

function normalizeEmail(email) {
  if (typeof email !== 'string') return '';
  const clean = email.trim().toLowerCase();
  if (!clean || clean.length > 191 || !/^\S+@\S+\.\S+$/.test(clean)) return '';
  return clean;
}

function toPublicUser(row) {
  return {
    id: row.id,
    email: row.email,
    username: row.username || '',
    full_name: row.full_name || '',
    phone: row.phone || '',
    role: row.role || 'personal',
    team_access: Boolean(row.team_access),
    method: 'account'
  };
}

function createUserAuth(store, options = {}) {
  const pool = store?.pool;
  if (!pool) throw new Error('MySQL pool is required for user authentication');
  const env = normalizeEnv(options.env || process.env);
  const namespace = options.namespace === 'personal' ? 'personal' : 'team';
  const cookiePrefix = options.cookiePrefix || (namespace === 'personal' ? 'mypatch' : 'rackmap');
  const cookieName = `${cookiePrefix}_session`;
  const sessionTtlMs = options.sessionTtlMs || SESSION_TTL_MS;
  const now = options.now || (() => Date.now());
  const allowedIds = new Set(
    String(env.RACKMAP_ALLOWED_USER_IDS || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
  );

  const permitted = user => {
    if (!user || !user.is_active) return false;
    if (namespace === 'personal') return true;
    return Boolean(user.team_access) || ['admin', 'editor', 'viewer'].includes(user.role) || allowedIds.has(user.id);
  };

  function setSessionCookie(req, res, token) {
    const secure = options.secure ?? isSecureRequest(req, env);
    const maxAge = Math.floor(sessionTtlMs / 1000);
    const expires = new Date(now() + sessionTtlMs).toUTCString();
    appendCookie(
      res,
      `${cookieName}=${token}; Path=/api; HttpOnly; ${secure ? 'Secure; ' : ''}SameSite=Lax; Max-Age=${maxAge}; Expires=${expires}`
    );
  }

  function clearCookie(res, req) {
    const secure = options.secure ?? isSecureRequest(req, env);
    const expires = new Date(0).toUTCString();
    appendCookie(
      res,
      `${cookieName}=; Path=/api; HttpOnly; ${secure ? 'Secure; ' : ''}SameSite=Lax; Max-Age=0; Expires=${expires}`
    );
  }

  async function issueSession(req, res, userId) {
    const token = randomBytes(32).toString('hex');
    const tokenHash = sha256(token);
    const id = 'sess-' + randomUUID();
    const expiresAt = new Date(now() + sessionTtlMs);
    const ip = getClientIp(req, env);
    const ua = String(req?.headers?.['user-agent'] || '').slice(0, 255);
    await pool.query(
      'INSERT INTO user_sessions(id, user_id, namespace, token_hash, ip, user_agent, expires_at) VALUES(?, ?, ?, ?, ?, ?, ?)',
      [id, userId, namespace, tokenHash, ip, ua, expiresAt]
    );
    await pool.query('DELETE FROM user_sessions WHERE expires_at < ?', [new Date(now())]).catch(() => {});
    setSessionCookie(req, res, token);
    return token;
  }

  function extractToken(req) {
    const authHeader = req?.headers?.authorization;
    if (typeof authHeader === 'string' && /^Bearer /i.test(authHeader)) {
      return authHeader.replace(/^Bearer /i, '').trim();
    }
    return parseCookies(req)[cookieName] || '';
  }

  async function authenticate(req, res) {
    const token = extractToken(req);
    if (!token || token.length < 32 || token.length > 256) return null;
    const tokenHash = sha256(token);
    const [rows] = await pool.query(
      `SELECT s.id AS session_id, s.expires_at, u.id, u.email, u.username, u.full_name, u.phone, u.role, u.team_access, u.is_active
       FROM user_sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.namespace = ? AND s.expires_at > ?
       LIMIT 1`,
      [tokenHash, namespace, new Date(now())]
    );
    const row = rows[0];
    if (!row || !permitted(row)) return null;
    const expMs = new Date(row.expires_at).getTime();
    if (res && !res.headersSent && expMs - now() < sessionTtlMs - 24 * 60 * 60 * 1000) {
      const nextExp = new Date(now() + sessionTtlMs);
      await pool.query('UPDATE user_sessions SET expires_at = ?, last_seen_at = ? WHERE id = ?', [
        nextExp,
        new Date(now()),
        row.session_id
      ]).catch(() => {});
      setSessionCookie(req, res, token);
    }
    return { ...toPublicUser(row), session_id: row.session_id };
  }

  async function signup(res, emailInput, password, profile = {}, req = null) {
    const email = normalizeEmail(emailInput);
    if (!email || typeof password !== 'string' || password.length < 12 || password.length > 1024) {
      return false;
    }
    const username = normalizeUsername(profile.username);
    if (username === false) return false;
    const fullName = String(profile.fullName || profile.full_name || '').trim().slice(0, 200);
    const phone = String(profile.phone || '').trim().slice(0, 60);

    const [existing] = await pool.query(
      'SELECT id FROM users WHERE email = ? OR (? IS NOT NULL AND username = ?) LIMIT 1',
      [email, username, username]
    );
    if (existing.length > 0) return false;

    const id = randomUUID();
    const passwordHash = await hashPassword(password);
    try {
      await pool.query(
        `INSERT INTO users(id, email, username, password_hash, full_name, phone, role, team_access, is_active, email_verified)
         VALUES(?, ?, ?, ?, ?, ?, 'personal', 0, 1, 1)`,
        [id, email, username, passwordHash, fullName, phone]
      );
    } catch (error) {
      if (error.code === 'ER_DUP_ENTRY') return false;
      throw error;
    }

    await issueSession(req, res, id);
    return {
      user: {
        id,
        email,
        username: username || '',
        full_name: fullName,
        phone,
        role: 'personal',
        team_access: false,
        method: 'account'
      }
    };
  }

  async function login(res, identifierInput, password, req = null) {
    if (typeof identifierInput !== 'string' || typeof password !== 'string' || identifierInput.length > 320 || password.length > 1024) {
      return false;
    }
    const identifier = identifierInput.trim().toLowerCase();
    if (!identifier) return false;

    const [rows] = await pool.query(
      `SELECT id, email, username, password_hash, full_name, phone, role, team_access, is_active
       FROM users
       WHERE email = ? OR username = ?
       LIMIT 1`,
      [identifier, identifier]
    );
    const row = rows[0];
    if (!row) {
      await verifyPassword(password, DUMMY_HASH);
      return false;
    }
    const valid = await verifyPassword(password, row.password_hash);
    if (!valid || !permitted(row)) return false;

    await pool.query('UPDATE users SET last_login_at = ? WHERE id = ?', [new Date(now()), row.id]).catch(() => {});
    await issueSession(req, res, row.id);
    return toPublicUser(row);
  }

  async function logout(req, res) {
    const token = extractToken(req);
    if (token) {
      await pool.query('DELETE FROM user_sessions WHERE token_hash = ? AND namespace = ?', [sha256(token), namespace]).catch(() => {});
    }
    clearCookie(res, req);
  }

  async function changePassword(userId, currentPassword, newPassword) {
    const [rows] = await pool.query('SELECT password_hash FROM users WHERE id = ? AND is_active = 1 LIMIT 1', [userId]);
    if (!rows[0]) return { ok: false, error: 'User not found' };
    if (!(await verifyPassword(currentPassword, rows[0].password_hash))) {
      return { ok: false, error: 'Current password is incorrect' };
    }
    const nextHash = await hashPassword(newPassword);
    await pool.query('UPDATE users SET password_hash = ? WHERE id = ?', [nextHash, userId]);
    return { ok: true };
  }

  return {
    authenticate,
    signup,
    login,
    logout,
    changePassword,
    clear: (res, req) => clearCookie(res, req)
  };
}

module.exports = {
  hashPassword,
  verifyPassword,
  createUserAuth,
  normalizeEmail,
  normalizeUsername
};
