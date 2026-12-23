'use strict';
const fs = require('node:fs');
const path = require('node:path');

function loadEnvFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return false;
  if (typeof process.loadEnvFile === 'function') {
    try {
      process.loadEnvFile(filePath);
      return true;
    } catch {
      // Fall back to line parser below if file has syntax quirks.
    }
  }
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!key || process.env[key] !== undefined) continue;
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
  return true;
}

function normalizeEnv(source = process.env) {
  const env = { ...source };
  const trim = key => (typeof source[key] === 'string' ? source[key].trim() : '');
  env.NODE_ENV = trim('NODE_ENV') || 'development';
  env.APP_URL = trim('APP_URL') || trim('RACKMAP_PUBLIC_URL') || 'https://patchpanel.smarttechllc.am';
  env.DB_HOST = trim('DB_HOST') || 'localhost';
  env.DB_PORT = trim('DB_PORT') || '3306';
  env.DB_NAME = trim('DB_NAME');
  env.DB_USER = trim('DB_USER');
  env.DB_PASSWORD = typeof source.DB_PASSWORD === 'string' ? source.DB_PASSWORD : '';
  env.DB_SOCKET_PATH = trim('DB_SOCKET_PATH');
  env.DB_SSL = trim('DB_SSL');
  env.DB_POOL_LIMIT = trim('DB_POOL_LIMIT') || '10';
  env.SESSION_SECRET = trim('SESSION_SECRET') || trim('RACKMAP_SESSION_SECRET');
  if (env.SESSION_SECRET && !env.RACKMAP_SESSION_SECRET) {
    env.RACKMAP_SESSION_SECRET = env.SESSION_SECRET;
  }
  env.TRUST_PROXY = trim('TRUST_PROXY') || 'true';
  env.MAX_STATE_BYTES = trim('MAX_STATE_BYTES') || String(16 * 1024 * 1024);
  env.HEALTH_TOKEN = trim('HEALTH_TOKEN');
  env.DEPLOY_WEBHOOK_SECRET = trim('DEPLOY_WEBHOOK_SECRET');
  env.DEPLOY_BRANCH = trim('DEPLOY_BRANCH') || 'main';
  const rawBase = trim('APP_BASE_PATH') || trim('PASSENGER_BASE_URI');
  env.APP_BASE_PATH =
    rawBase && rawBase !== '/' ? '/' + rawBase.replace(/^\/+|\/+$/g, '') : '';
  return env;
}

function isMysqlConfigured(source = process.env) {
  const env = normalizeEnv(source);
  return Boolean(env.DB_NAME && env.DB_USER && (env.DB_HOST || env.DB_SOCKET_PATH));
}

function isCloudStorage(source = process.env) {
  const env = normalizeEnv(source);
  if (env.RACKMAP_STORAGE === 'sqlite') return false;
  if (env.RACKMAP_STORAGE === 'mysql') return true;
  if (env.NODE_ENV === 'production') return true;
  return isMysqlConfigured(env);
}

function getClientIp(req, source = process.env) {
  const env = normalizeEnv(source);
  if (env.TRUST_PROXY !== 'false') {
    const xff = req?.headers?.['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
      const first = xff.split(',')[0].trim();
      if (first) return first.slice(0, 100);
    }
    const realIp = req?.headers?.['x-real-ip'];
    if (typeof realIp === 'string' && realIp.trim()) {
      return realIp.trim().slice(0, 100);
    }
  }
  return String(req?.socket?.remoteAddress || 'unknown').slice(0, 100);
}

function isSecureRequest(req, source = process.env) {
  const env = normalizeEnv(source);
  const proto = String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (proto === 'https') return true;
  if (req?.socket?.encrypted) return true;
  if (env.NODE_ENV === 'production' && env.APP_URL.startsWith('https://')) return true;
  return false;
}

function allowedOrigins(req, source = process.env) {
  const env = normalizeEnv(source);
  const origins = new Set();
  const host = req?.headers?.host;
  if (host) {
    origins.add(`http://${host}`);
    origins.add(`https://${host}`);
  }
  try {
    origins.add(new URL(env.APP_URL).origin);
  } catch {
    // Ignore invalid APP_URL
  }
  return origins;
}

function publicConfig(source = process.env) {
  const env = normalizeEnv(source);
  const missing = [];
  if (!env.DB_HOST && !env.DB_SOCKET_PATH) missing.push('DB_HOST');
  if (!env.DB_NAME) missing.push('DB_NAME');
  if (!env.DB_USER) missing.push('DB_USER');
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) missing.push('SESSION_SECRET');
  const maxStateBytes = Math.max(1024 * 1024, Math.min(24 * 1024 * 1024, Number(env.MAX_STATE_BYTES) || 16 * 1024 * 1024));
  return {
    cloud: true,
    storage: 'mysql',
    authRequired: true,
    pinEnabled: !!env.RACKMAP_PIN_HASH || !!env.RACKMAP_PIN_HASHES,
    accountEnabled: missing.length === 0,
    personalAccountEnabled: missing.length === 0,
    maxStateBytes,
    setupRequired: missing.length > 0,
    missing
  };
}

function loadDefaultEnv(baseDir = path.resolve(__dirname, '../..')) {
  loadEnvFile(path.join(baseDir, '.env'));
}

module.exports = {
  loadEnvFile,
  loadDefaultEnv,
  normalizeEnv,
  isMysqlConfigured,
  isCloudStorage,
  getClientIp,
  isSecureRequest,
  allowedOrigins,
  publicConfig
};
