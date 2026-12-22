'use strict';
/**
 * Safe PostgreSQL-to-MySQL Data Import & Export Tool
 *
 * Supports:
 *   1. Full JSON archive export from PostgreSQL (`--pg-url ... --export-only --out backup.json`)
 *   2. Direct import from Supabase Table Editor SQL dumps (`--sql-dir <directory>`)
 *   3. Dry-run validation (`--dry-run`)
 *   4. Atomic MySQL import from JSON archive (`--file backup.json`), SQL dir (`--sql-dir`), or live PostgreSQL (`--pg-url ...`)
 *
 * Guarantees:
 * - Domain validation for every shared and personal company + structural verification of history entries
 * - Atomic MySQL transaction with full rollback on error or conflicting non-empty target records
 * - Automatically replaces untouched empty `default` placeholder created by `db:init`
 * - Links imported `personal_accounts` to `users` (preserving `user_id` and 12-digit recovery PINs)
 * - Idempotent re-runs across companies, history, PINs, access rules, users and audit log
 * - Post-write JSON deep-equality verification before COMMIT
 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const readline = require('node:readline');
const { randomBytes } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const D = require('../src/shared/domain');
const envConfig = require('../src/server/env-config');
const { createPool, parseJson, extractMeta } = require('../src/server/mysql-store');
const { runMigrations } = require('./db');

const IGNORED_SQL_TABLES = new Set([
  'schema_version',
  'schema_migrations',
  'active_pin_sessions',
  'live_presence',
  'pin_attempts',
  'automatic_backups',
  'automatic_backup_projects'
]);

function parseArgs(argv) {
  const args = {
    dryRun: false,
    exportOnly: false,
    pgNoVerify: false,
    noSnapshot: false,
    file: '',
    sqlDir: '',
    pgDump: '',
    out: '',
    pgUrl: '',
    pgCa: '',
    snapshotDir: ''
  };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--dry-run') args.dryRun = true;
    else if (token === '--export-only') args.exportOnly = true;
    else if (token === '--pg-no-verify') args.pgNoVerify = true;
    else if (token === '--no-snapshot') args.noSnapshot = true;
    else if (token === '--file' && argv[i + 1]) args.file = argv[++i];
    else if (token === '--sql-dir' && argv[i + 1]) args.sqlDir = argv[++i];
    else if (token === '--pg-dump' && argv[i + 1]) args.pgDump = argv[++i];
    else if (token === '--out' && argv[i + 1]) args.out = argv[++i];
    else if (token === '--pg-url' && argv[i + 1]) args.pgUrl = argv[++i];
    else if (token === '--pg-ca' && argv[i + 1]) args.pgCa = argv[++i];
    else if (token === '--snapshot-dir' && argv[i + 1]) args.snapshotDir = argv[++i];
  }
  return args;
}

function parsePgTimestamp(value, fallback = null) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? (fallback || new Date()) : value;
  if (typeof value === 'number' && Number.isFinite(value)) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? (fallback || new Date()) : d;
  }
  if (typeof value !== 'string') return fallback || new Date();
  const trimmed = value.trim();
  if (!trimmed) return fallback || new Date();
  // Normalize PostgreSQL timestamptz strings such as:
  //   "2026-09-16 19:58:07.133675+00" -> "2026-09-16T19:58:07.133Z"
  //   "2026-10-12 05:57:08.17+04"     -> "2026-10-12T05:57:08.170+04:00"
  const m = trimmed.match(
    /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}(?::?\d{2})?)?$/i
  );
  if (m) {
    const frac = m[3] ? '.' + m[3].slice(0, 3).padEnd(3, '0') : '';
    let tz = m[4] || 'Z';
    if (/^[+-]\d{2}$/.test(tz)) tz = tz === '+00' || tz === '-00' ? 'Z' : `${tz}:00`;
    else if (/^[+-]\d{4}$/.test(tz)) tz = `${tz.slice(0, 3)}:${tz.slice(3)}`;
    else if (tz === '+00:00' || tz === '-00:00' || tz === 'z') tz = 'Z';
    const d = new Date(`${m[1]}T${m[2]}${frac}${tz}`);
    if (!Number.isNaN(d.getTime())) return d;
  }
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? (fallback || new Date()) : parsed;
}

function isEmptyPlaceholderCompany(row) {
  if (!row) return false;
  if (Number(row.revision) !== 0) return false;
  const body = parseJson(row.body);
  return (
    typeof body === 'object' &&
    body !== null &&
    String(body.company || '').trim() === '' &&
    Array.isArray(body.floors) &&
    body.floors.length === 0
  );
}

/**
 * Character-level PostgreSQL INSERT statement parser for Supabase `*_rows.sql` exports.
 * Handles arbitrarily large single-quoted JSON strings, `''` escapes, `E'...'` escape
 * strings, `$tag$...$tag$` dollar-quoted strings, quoted/unquoted identifiers, booleans,
 * NULLs, numbers, PostgreSQL `::type` casts, SQL comments and multi-row / multi-statement files.
 */
function parsePgInsertSql(rawSql) {
  const sql = typeof rawSql === 'string' && rawSql.charCodeAt(0) === 0xfeff ? rawSql.slice(1) : String(rawSql || '');
  const len = sql.length;
  let pos = 0;

  const skipWsAndComments = () => {
    while (pos < len) {
      const ch = sql.charCodeAt(pos);
      if (ch === 32 || ch === 9 || ch === 10 || ch === 13) {
        pos++;
      } else if (ch === 45 && sql.charCodeAt(pos + 1) === 45) {
        // -- line comment
        pos += 2;
        while (pos < len && sql.charCodeAt(pos) !== 10) pos++;
      } else if (ch === 47 && sql.charCodeAt(pos + 1) === 42) {
        // /* block comment */
        pos += 2;
        while (pos < len && !(sql.charCodeAt(pos) === 42 && sql.charCodeAt(pos + 1) === 47)) pos++;
        pos = Math.min(len, pos + 2);
      } else {
        break;
      }
    }
  };

  const matchKeyword = kw => {
    skipWsAndComments();
    if (sql.slice(pos, pos + kw.length).toUpperCase() !== kw) return false;
    const next = sql.charCodeAt(pos + kw.length);
    if (
      (next >= 65 && next <= 90) ||
      (next >= 97 && next <= 122) ||
      (next >= 48 && next <= 57) ||
      next === 95
    ) {
      return false;
    }
    pos += kw.length;
    return true;
  };

  const readIdent = () => {
    skipWsAndComments();
    if (pos >= len) return '';
    if (sql.charCodeAt(pos) === 34) {
      // Double-quoted identifier
      pos++;
      const chunks = [];
      let segStart = pos;
      while (pos < len) {
        if (sql.charCodeAt(pos) === 34) {
          if (sql.charCodeAt(pos + 1) === 34) {
            chunks.push(sql.slice(segStart, pos + 1));
            pos += 2;
            segStart = pos;
          } else {
            chunks.push(sql.slice(segStart, pos));
            pos++;
            return chunks.length === 1 ? chunks[0] : chunks.join('');
          }
        } else {
          pos++;
        }
      }
      throw new Error('Unterminated double-quoted identifier in SQL dump');
    }
    const start = pos;
    while (pos < len) {
      const ch = sql.charCodeAt(pos);
      if (
        (ch >= 65 && ch <= 90) ||
        (ch >= 97 && ch <= 122) ||
        (ch >= 48 && ch <= 57) ||
        ch === 95 ||
        ch === 36
      ) {
        pos++;
      } else {
        break;
      }
    }
    return sql.slice(start, pos);
  };

  const readSingleQuoted = isEscape => {
    pos++; // consume opening '
    const chunks = [];
    let segStart = pos;
    while (pos < len) {
      const ch = sql.charCodeAt(pos);
      if (ch === 39) {
        if (sql.charCodeAt(pos + 1) === 39) {
          chunks.push(sql.slice(segStart, pos + 1));
          pos += 2;
          segStart = pos;
        } else {
          chunks.push(sql.slice(segStart, pos));
          pos++;
          return chunks.length === 1 ? chunks[0] : chunks.join('');
        }
      } else if (isEscape && ch === 92) {
        chunks.push(sql.slice(segStart, pos));
        pos++;
        if (pos >= len) throw new Error('Unterminated escape sequence in SQL dump');
        const esc = sql[pos++];
        if (esc === 'n') chunks.push('\n');
        else if (esc === 'r') chunks.push('\r');
        else if (esc === 't') chunks.push('\t');
        else if (esc === 'b') chunks.push('\b');
        else if (esc === 'f') chunks.push('\f');
        else if (esc === '\\' || esc === "'" || esc === '"') chunks.push(esc);
        else if (esc === 'x' && /^[0-9a-fA-F]{2}/.test(sql.slice(pos, pos + 2))) {
          chunks.push(String.fromCharCode(parseInt(sql.slice(pos, pos + 2), 16)));
          pos += 2;
        } else if (esc === 'u' && /^[0-9a-fA-F]{4}/.test(sql.slice(pos, pos + 4))) {
          chunks.push(String.fromCharCode(parseInt(sql.slice(pos, pos + 4), 16)));
          pos += 4;
        } else {
          chunks.push(esc);
        }
        segStart = pos;
      } else {
        pos++;
      }
    }
    throw new Error('Unterminated single-quoted string literal in SQL dump');
  };

  const readDollarQuoted = () => {
    const tagEnd = sql.indexOf('$', pos + 1);
    if (tagEnd === -1) throw new Error('Unterminated dollar-quote tag in SQL dump');
    const tag = sql.slice(pos, tagEnd + 1);
    pos = tagEnd + 1;
    const closeIdx = sql.indexOf(tag, pos);
    if (closeIdx === -1) throw new Error(`Unterminated dollar-quoted string (${tag}) in SQL dump`);
    const content = sql.slice(pos, closeIdx);
    pos = closeIdx + tag.length;
    return content;
  };

  const skipOptionalTypeCast = () => {
    skipWsAndComments();
    while (sql.charCodeAt(pos) === 58 && sql.charCodeAt(pos + 1) === 58) {
      pos += 2;
      let parenDepth = 0;
      while (pos < len) {
        const ch = sql.charCodeAt(pos);
        if (ch === 40) {
          parenDepth++;
          pos++;
        } else if (ch === 41) {
          if (parenDepth === 0) break;
          parenDepth--;
          pos++;
        } else if (ch === 44 && parenDepth === 0) {
          break;
        } else if (ch === 58 && sql.charCodeAt(pos + 1) === 58 && parenDepth === 0) {
          break;
        } else {
          pos++;
        }
      }
      skipWsAndComments();
    }
  };

  const readValue = () => {
    skipWsAndComments();
    if (pos >= len) throw new Error('Unexpected end of SQL dump while reading value');
    const ch = sql.charCodeAt(pos);
    let val;
    if (ch === 39) {
      val = readSingleQuoted(false);
    } else if ((ch === 69 || ch === 101) && sql.charCodeAt(pos + 1) === 39) {
      pos++;
      val = readSingleQuoted(true);
    } else if (ch === 36) {
      val = readDollarQuoted();
    } else {
      const start = pos;
      while (pos < len) {
        const c = sql.charCodeAt(pos);
        if (c === 44 || c === 41 || c === 32 || c === 9 || c === 10 || c === 13) break;
        if (c === 58 && sql.charCodeAt(pos + 1) === 58) break;
        pos++;
      }
      const token = sql.slice(start, pos);
      const lower = token.toLowerCase();
      if (lower === 'null') val = null;
      else if (lower === 'true') val = true;
      else if (lower === 'false') val = false;
      else if (/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(token)) val = Number(token);
      else val = token;
    }
    skipOptionalTypeCast();
    return val;
  };

  let schema = null;
  let table = null;
  let columns = [];
  const rows = [];

  while (pos < len) {
    skipWsAndComments();
    if (pos >= len) break;
    if (sql.charCodeAt(pos) === 59) {
      pos++;
      continue;
    }
    if (!matchKeyword('INSERT')) {
      // Skip non-INSERT statements cleanly (e.g., SET, SELECT setval, comments)
      while (pos < len && sql.charCodeAt(pos) !== 59) {
        if (sql.charCodeAt(pos) === 39) readSingleQuoted(false);
        else pos++;
      }
      if (pos < len) pos++;
      continue;
    }
    if (!matchKeyword('INTO')) throw new Error('Expected INTO after INSERT in SQL dump');

    const firstIdent = readIdent();
    skipWsAndComments();
    let stmtSchema = null;
    let stmtTable = firstIdent;
    if (sql.charCodeAt(pos) === 46) {
      pos++;
      stmtSchema = firstIdent;
      stmtTable = readIdent();
    }
    if (!table) {
      schema = stmtSchema;
      table = stmtTable;
    }

    skipWsAndComments();
    if (sql.charCodeAt(pos) !== 40) throw new Error(`Expected column list "(" for table ${stmtTable}`);
    pos++;
    const stmtCols = [];
    while (pos < len) {
      const col = readIdent();
      if (!col) throw new Error(`Invalid column name in INSERT INTO ${stmtTable}`);
      stmtCols.push(col);
      skipWsAndComments();
      if (sql.charCodeAt(pos) === 44) {
        pos++;
      } else if (sql.charCodeAt(pos) === 41) {
        pos++;
        break;
      } else {
        throw new Error(`Expected "," or ")" in column list for ${stmtTable}`);
      }
    }
    if (!columns.length) columns = stmtCols;

    if (!matchKeyword('VALUES')) throw new Error(`Expected VALUES in INSERT INTO ${stmtTable}`);

    while (pos < len) {
      skipWsAndComments();
      if (sql.charCodeAt(pos) !== 40) throw new Error(`Expected "(" starting value tuple for ${stmtTable}`);
      pos++;
      const row = {};
      for (let c = 0; c < stmtCols.length; c++) {
        row[stmtCols[c]] = readValue();
        skipWsAndComments();
        if (c < stmtCols.length - 1) {
          if (sql.charCodeAt(pos) !== 44) {
            throw new Error(`Expected "," after column "${stmtCols[c]}" in ${stmtTable}`);
          }
          pos++;
        }
      }
      skipWsAndComments();
      if (sql.charCodeAt(pos) !== 41) throw new Error(`Expected ")" ending value tuple for ${stmtTable}`);
      pos++;
      rows.push(row);

      skipWsAndComments();
      if (sql.charCodeAt(pos) === 44) {
        pos++;
        continue;
      }
      // End of VALUES list (either `;`, EOF, or `ON CONFLICT ...;`)
      while (pos < len && sql.charCodeAt(pos) !== 59) {
        if (sql.charCodeAt(pos) === 39) readSingleQuoted(false);
        else pos++;
      }
      if (pos < len && sql.charCodeAt(pos) === 59) pos++;
      break;
    }
  }

  return { schema, table, columns, rows };
}

function decodePgByteaBase64(value) {
  if (Buffer.isBuffer(value)) return value.toString('base64');
  if (typeof value !== 'string' || !value) return '';
  if (value.startsWith('\\x') || value.startsWith('\\X')) {
    return Buffer.from(value.slice(2), 'hex').toString('base64');
  }
  return value;
}

function mapSupabaseAuthUserRow(row) {
  if (!row || !row.id || !row.email || row.deleted_at) return null;
  let meta = {};
  if (row.raw_user_meta_data) {
    try {
      meta = typeof row.raw_user_meta_data === 'string'
        ? JSON.parse(row.raw_user_meta_data)
        : row.raw_user_meta_data;
    } catch {
      meta = {};
    }
  }
  const isNativeScrypt = typeof row.password_hash === 'string' && row.password_hash.startsWith('scrypt$');
  const passwordHash = isNativeScrypt
    ? row.password_hash
    : 'locked$' + randomBytes(24).toString('hex');
  return {
    id: String(row.id),
    email: String(row.email).trim().toLowerCase(),
    username: String(row.username || meta.username || '').trim() || null,
    password_hash: passwordHash,
    full_name: String(row.full_name || meta.full_name || '').trim(),
    phone: String(row.phone || meta.phone || '').trim(),
    role: ['admin', 'editor', 'viewer', 'personal'].includes(row.role) ? row.role : 'personal',
    team_access: Boolean(row.team_access),
    is_active: row.is_active === false || row.is_active === 0 ? false : true,
    created_at: row.created_at || null
  };
}

function inferTableFromFilename(fileName) {
  const base = path.basename(fileName, '.sql').toLowerCase();
  return base.endsWith('_rows') ? base.slice(0, -5) : base;
}

function readFromSqlDir(dirPath) {
  const resolved = path.resolve(dirPath);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error(`SQL directory not found: ${resolved}`);
  }
  const sqlFiles = fs
    .readdirSync(resolved)
    .filter(f => f.toLowerCase().endsWith('.sql'))
    .sort();
  if (!sqlFiles.length) {
    throw new Error(`No .sql files found in ${resolved}`);
  }

  const raw = {
    format: 'patchpanel-pg-export',
    version: 1,
    exportedAt: new Date().toISOString(),
    companies: [],
    history: [],
    pin_session_config: [],
    pin_keys: [],
    pin_company_access: [],
    personal_accounts: [],
    personal_companies: [],
    personal_history: [],
    view_links: [],
    audit_log: [],
    users: []
  };

  const loadedFiles = [];
  const ignoredFiles = [];

  for (const fileName of sqlFiles) {
    const fullPath = path.join(resolved, fileName);
    const content = fs.readFileSync(fullPath, 'utf8');
    const parsed = parsePgInsertSql(content);
    const tableName = (parsed.table || inferTableFromFilename(fileName)).toLowerCase();

    if (IGNORED_SQL_TABLES.has(tableName)) {
      ignoredFiles.push({ file: fileName, table: tableName, rows: parsed.rows.length, reason: 'ephemeral-or-pg-only' });
      continue;
    }

    if (tableName === 'companies') {
      for (const r of parsed.rows) {
        raw.companies.push({
          id: r.id,
          revision: Number(r.revision || 0),
          body: parseJson(r.body),
          created_at: r.created_at || null
        });
      }
      loadedFiles.push({ file: fileName, table: 'companies', rows: parsed.rows.length });
    } else if (tableName === 'company_history') {
      for (const r of parsed.rows) {
        raw.history.push({
          company_id: r.company_id,
          revision: Number(r.revision || 0),
          saved_at: r.saved_at || null,
          body: parseJson(r.body)
        });
      }
      loadedFiles.push({ file: fileName, table: 'company_history', rows: parsed.rows.length });
    } else if (tableName === 'pin_session_config') {
      for (const r of parsed.rows) raw.pin_session_config.push(r);
      loadedFiles.push({ file: fileName, table: 'pin_session_config', rows: parsed.rows.length });
    } else if (tableName === 'pin_keys') {
      for (const r of parsed.rows) raw.pin_keys.push(r);
      loadedFiles.push({ file: fileName, table: 'pin_keys', rows: parsed.rows.length });
    } else if (tableName === 'pin_company_access') {
      for (const r of parsed.rows) raw.pin_company_access.push(r);
      loadedFiles.push({ file: fileName, table: 'pin_company_access', rows: parsed.rows.length });
    } else if (tableName === 'personal_accounts') {
      for (const r of parsed.rows) raw.personal_accounts.push(r);
      loadedFiles.push({ file: fileName, table: 'personal_accounts', rows: parsed.rows.length });
    } else if (tableName === 'personal_companies') {
      for (const r of parsed.rows) {
        raw.personal_companies.push({
          user_id: r.user_id,
          id: r.id,
          revision: Number(r.revision || 0),
          body: parseJson(r.body)
        });
      }
      loadedFiles.push({ file: fileName, table: 'personal_companies', rows: parsed.rows.length });
    } else if (tableName === 'personal_history') {
      for (const r of parsed.rows) {
        raw.personal_history.push({
          user_id: r.user_id,
          company_id: r.company_id,
          revision: Number(r.revision || 0),
          saved_at: r.saved_at || null,
          body: parseJson(r.body)
        });
      }
      loadedFiles.push({ file: fileName, table: 'personal_history', rows: parsed.rows.length });
    } else if (tableName === 'view_links') {
      for (const r of parsed.rows) {
        raw.view_links.push({
          token: r.token,
          scope: r.scope,
          company_id: r.company_id,
          title: r.title,
          created_at: Number(r.created_at),
          expires_at: Number(r.expires_at),
          pdf_base64: r.pdf_base64 || decodePgByteaBase64(r.pdf)
        });
      }
      loadedFiles.push({ file: fileName, table: 'view_links', rows: parsed.rows.length });
    } else if (tableName === 'audit_log') {
      for (const r of parsed.rows) {
        raw.audit_log.push({
          created_at: r.created_at || null,
          space: r.space,
          owner: r.owner,
          actor: r.actor,
          ip: r.ip,
          action: r.action,
          target: r.target
        });
      }
      loadedFiles.push({ file: fileName, table: 'audit_log', rows: parsed.rows.length });
    } else if (tableName === 'users') {
      for (const r of parsed.rows) {
        const mapped = mapSupabaseAuthUserRow(r);
        if (mapped) raw.users.push(mapped);
      }
      loadedFiles.push({ file: fileName, table: 'users', rows: raw.users.length });
    } else {
      ignoredFiles.push({ file: fileName, table: tableName, rows: parsed.rows.length, reason: 'unrecognized-table' });
    }
  }

  return { bundle: normalizePgBundle(raw), loadedFiles, ignoredFiles };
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
  const warnings = [];
  for (const c of bundle.companies) {
    const body = parseJson(c.body);
    D.validate(body);
    if (typeof c.id !== 'string' || !/^[\w-]{1,80}$/.test(c.id)) throw new Error(`Invalid company id: ${c.id}`);
    if (!Number.isInteger(Number(c.revision)) || Number(c.revision) < 0) throw new Error(`Invalid revision for ${c.id}`);
    companyIds.add(c.id);
  }
  let validHistory = 0;
  let orphanHistory = 0;
  for (const h of bundle.history) {
    const body = parseJson(h.body);
    if (!body || typeof body !== 'object' || !Array.isArray(body.floors)) {
      throw new Error(`Invalid JSON body in history for company ${h.company_id} rev ${h.revision}`);
    }
    if (!companyIds.has(h.company_id)) {
      orphanHistory++;
      continue;
    }
    try {
      D.validate(body);
    } catch (err) {
      warnings.push(`Legacy history revision ${h.company_id}@${h.revision}: ${err.message}`);
    }
    validHistory++;
  }
  if (orphanHistory > 0) {
    warnings.push(`Skipped ${orphanHistory} orphan company_history row(s) referencing deleted companies`);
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
    if (!body || typeof body !== 'object' || !Array.isArray(body.floors)) {
      throw new Error(`Invalid JSON body in personal history for user ${ph.user_id}`);
    }
    if (!accountIds.has(ph.user_id)) throw new Error(`Orphan personal history for user ${ph.user_id}`);
  }
  return {
    companies: bundle.companies.length,
    history: validHistory,
    pinKeys: bundle.pin_keys.length,
    pinAccess: bundle.pin_company_access.length,
    personalAccounts: bundle.personal_accounts.length,
    personalCompanies: bundle.personal_companies.length,
    personalHistory: bundle.personal_history.length,
    viewLinks: bundle.view_links.length,
    auditLog: bundle.audit_log.length,
    users: bundle.users.length,
    warnings
  };
}

async function readFromPostgres(pgUrl, { pgCa = '', pgNoVerify = false } = {}) {
  let pg;
  try {
    pg = require('pg');
  } catch {
    throw new Error(
      'Optional package "pg" is not installed. Run a temporary migration with "npm install --no-save pg", export/import, then "npm uninstall pg".'
    );
  }
  const parsed = new URL(pgUrl);
  for (const param of ['sslmode', 'sslcert', 'sslkey', 'sslrootcert', 'pgbouncer', 'supa']) {
    parsed.searchParams.delete(param);
  }
  const ssl = pgNoVerify
    ? { rejectUnauthorized: false }
    : pgCa
      ? { rejectUnauthorized: true, ca: fs.readFileSync(path.resolve(pgCa), 'utf8') }
      : { rejectUnauthorized: true };

  const client = new pg.Client({ connectionString: parsed.toString(), ssl });
  await client.connect();
  const safeSelect = async sql => {
    try {
      return (await client.query(sql)).rows;
    } catch (error) {
      if (error.code === '42P01' || error.code === '42501') return [];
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
        token: r.token,
        scope: r.scope,
        company_id: r.company_id,
        title: r.title,
        created_at: Number(r.created_at),
        expires_at: Number(r.expires_at),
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
    companiesReplacedEmpty: 0,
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

    // 1. PIN session config (preserve existing secret if present; otherwise import)
    for (const cfg of bundle.pin_session_config) {
      if (typeof cfg.secret === 'string' && cfg.secret.length >= 32) {
        await conn.query('INSERT IGNORE INTO pin_session_config(singleton, secret) VALUES(1, ?)', [cfg.secret]);
      }
    }

    // 2. Shared companies (safely replace untouched empty default placeholder from db:init)
    const knownCompanyIds = new Set();
    for (const c of bundle.companies) {
      const body = parseJson(c.body);
      const rev = Number(c.revision);
      const [rows] = await conn.query('SELECT revision, body FROM companies WHERE id = ? FOR UPDATE', [c.id]);
      if (rows.length) {
        const same = Number(rows[0].revision) === rev && isDeepStrictEqual(parseJson(rows[0].body), body);
        if (same) {
          knownCompanyIds.add(c.id);
          continue;
        }
        if (c.id === 'default' && isEmptyPlaceholderCompany(rows[0])) {
          const meta = extractMeta(body);
          await conn.query(
            'UPDATE companies SET revision = ?, company_name = ?, company_name_key = ?, floor_count = ?, body = ? WHERE id = ?',
            [rev, meta.companyName, meta.companyNameKey, meta.floorCount, JSON.stringify(body), c.id]
          );
          inserted.companiesReplacedEmpty++;
          knownCompanyIds.add(c.id);
        } else {
          throw new Error(`Conflict on existing company "${c.id}"; rolled back`);
        }
      } else {
        const meta = extractMeta(body);
        await conn.query(
          'INSERT INTO companies(id, revision, company_name, company_name_key, floor_count, body, created_at) VALUES(?, ?, ?, ?, ?, ?, ?)',
          [c.id, rev, meta.companyName, meta.companyNameKey, meta.floorCount, JSON.stringify(body), parsePgTimestamp(c.created_at)]
        );
        inserted.companies++;
        knownCompanyIds.add(c.id);
      }
    }

    // 3. Shared company history (skip orphan rows referencing deleted companies)
    for (const h of bundle.history) {
      if (!knownCompanyIds.has(h.company_id)) continue;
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
          [h.company_id, rev, parsePgTimestamp(h.saved_at), JSON.stringify(body)]
        );
        inserted.history++;
      }
    }

    // 4. PIN keys & company access
    const knownPinIds = new Set();
    for (const k of bundle.pin_keys) {
      knownPinIds.add(k.id);
      const [res] = await conn.query(
        'INSERT IGNORE INTO pin_keys(id, label, pin_hash, role, enabled, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?)',
        [
          k.id,
          String(k.label || 'PIN').slice(0, 120),
          k.pin_hash,
          k.role === 'admin' ? 'admin' : 'user',
          k.enabled === false || k.enabled === 0 ? 0 : 1,
          parsePgTimestamp(k.created_at),
          parsePgTimestamp(k.updated_at)
        ]
      );
      if (res.affectedRows > 0) inserted.pinKeys++;
    }
    for (const a of bundle.pin_company_access) {
      if (bundle.pin_keys.length > 0 && !knownPinIds.has(a.pin_id)) continue;
      if (bundle.companies.length > 0 && !knownCompanyIds.has(a.company_id)) continue;
      const [res] = await conn.query(
        'INSERT IGNORE INTO pin_company_access(pin_id, company_id) VALUES(?, ?)',
        [a.pin_id, a.company_id]
      );
      if (res.affectedRows > 0) inserted.pinAccess++;
    }

    // 5. Personal accounts (also create matching locked users record preserving user_id for password reset)
    for (const a of bundle.personal_accounts) {
      const email = String(a.email).trim().toLowerCase().slice(0, 191);
      const username = String(a.username || '').trim().slice(0, 80);
      const usernameKey = username ? username.toLowerCase() : null;
      const createdAt = parsePgTimestamp(a.created_at);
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
          createdAt
        ]
      );
      if (res.affectedRows > 0) inserted.personalAccounts++;

      // Ensure matching user row exists so `npm run user:passwd -- --email ...` can unlock password login
      // for the exact same personal workspace while 12-digit recovery PIN works immediately.
      const lockedHash = 'locked$' + randomBytes(24).toString('hex');
      const [uRes] = await conn.query(
        'INSERT IGNORE INTO users(id, email, username, password_hash, full_name, phone, role, team_access, is_active, email_verified, created_at) VALUES(?, ?, ?, ?, ?, ?, \'personal\', 0, 1, 1, ?)',
        [
          a.user_id,
          email,
          usernameKey,
          lockedHash,
          String(a.full_name || '').slice(0, 200),
          String(a.phone || '').slice(0, 60),
          createdAt
        ]
      );
      if (uRes.affectedRows > 0) inserted.users++;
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
          [ph.user_id, ph.company_id, rev, parsePgTimestamp(ph.saved_at), JSON.stringify(body)]
        );
        inserted.personalHistory++;
      }
    }

    // 6. Optional users table import (scrypt$ or locked$ from Supabase auth.users)
    for (const u of bundle.users) {
      if (!u.id || !u.email || !u.password_hash) continue;
      const [res] = await conn.query(
        'INSERT IGNORE INTO users(id, email, username, password_hash, full_name, phone, role, team_access, is_active, email_verified, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)',
        [
          u.id,
          String(u.email).trim().toLowerCase().slice(0, 191),
          u.username ? String(u.username).trim().toLowerCase().slice(0, 80) : null,
          u.password_hash,
          String(u.full_name || '').slice(0, 200),
          String(u.phone || '').slice(0, 60),
          ['admin', 'editor', 'viewer', 'personal'].includes(u.role) ? u.role : 'personal',
          u.team_access ? 1 : 0,
          u.is_active === false ? 0 : 1,
          parsePgTimestamp(u.created_at)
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

    // 8. Audit log (deduplicated against existing rows so re-runs stay idempotent)
    if (bundle.audit_log.length) {
      const existingKeys = new Set();
      const [existingAudit] = await conn.query('SELECT created_at, space, actor, action, target FROM audit_log');
      if (Array.isArray(existingAudit)) {
        for (const r of existingAudit) {
          const ts = parsePgTimestamp(r.created_at).getTime();
          existingKeys.add(`${ts}|${r.space}|${r.actor}|${r.action}|${r.target}`);
        }
      }
      for (const a of bundle.audit_log) {
        const createdAt = parsePgTimestamp(a.created_at);
        const space = a.space === 'account' ? 'account' : 'shared';
        const owner = String(a.owner || '').slice(0, 128);
        const actor = String(a.actor || '').slice(0, 200);
        const ip = String(a.ip || '').slice(0, 100);
        const action = String(a.action || '').slice(0, 100);
        const target = String(a.target || '').slice(0, 200);
        const key = `${createdAt.getTime()}|${space}|${actor}|${action}|${target}`;
        if (existingKeys.has(key)) continue;
        existingKeys.add(key);
        await conn.query(
          'INSERT INTO audit_log(created_at, space, owner, actor, ip, action, target) VALUES(?, ?, ?, ?, ?, ?, ?)',
          [createdAt, space, owner, actor, ip, action, target]
        );
        inserted.auditLog++;
      }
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

function decodePgCopyField(raw) {
  if (raw === '\\N') return null;
  if (!raw.includes('\\')) return raw;
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch !== '\\' || i + 1 >= raw.length) {
      out += ch;
      continue;
    }
    const next = raw[++i];
    if (next === 'n') out += '\n';
    else if (next === 'r') out += '\r';
    else if (next === 't') out += '\t';
    else if (next === 'b') out += '\b';
    else if (next === 'f') out += '\f';
    else if (next === 'v') out += '\v';
    else if (next === '\\') out += '\\';
    else if (next === 'x' && /^[0-9a-fA-F]{2}/.test(raw.slice(i + 1, i + 3))) {
      out += String.fromCharCode(parseInt(raw.slice(i + 1, i + 3), 16));
      i += 2;
    } else if (/^[0-7]/.test(next)) {
      let oct = next;
      if (i + 1 < raw.length && /^[0-7]/.test(raw[i + 1])) oct += raw[++i];
      if (i + 1 < raw.length && /^[0-7]/.test(raw[i + 1])) oct += raw[++i];
      out += String.fromCharCode(parseInt(oct, 8));
    } else {
      out += next;
    }
  }
  return out;
}

function parsePgCopyHeader(line) {
  const m = line.match(/^COPY\s+(?:(?:"([^"]+)"|([a-zA-Z0-9_$]+))\.)?(?:"([^"]+)"|([a-zA-Z0-9_$]+))\s*\(([^)]+)\)\s+FROM\s+stdin;\s*$/i);
  if (!m) return null;
  const schema = (m[1] || m[2] || 'public').toLowerCase();
  const table = (m[3] || m[4] || '').toLowerCase();
  const columns = m[5]
    .split(',')
    .map(c => c.trim().replace(/^"(.*)"$/, '$1').replace(/""/g, '"'));
  return { schema, table, columns };
}

/**
 * Streams a PostgreSQL `pg_dump` data file (`COPY ... FROM stdin;`) line-by-line
 * without buffering large history tables (e.g. 125+ MB) in memory.
 */
async function streamPgCopyDump(filePath, onRow) {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    throw new Error(`PostgreSQL dump file not found: ${resolved}`);
  }
  const input = fs.createReadStream(resolved, { encoding: 'utf8', highWaterMark: 256 * 1024 });
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  let active = null;
  try {
    for await (const line of rl) {
      if (!active) {
        if (line.startsWith('COPY ') || line.startsWith('copy ')) {
          active = parsePgCopyHeader(line);
        }
        continue;
      }
      if (line === '\\.') {
        active = null;
        continue;
      }
      const parts = line.split('\t');
      const row = {};
      for (let i = 0; i < active.columns.length; i++) {
        row[active.columns[i]] = i < parts.length ? decodePgCopyField(parts[i]) : null;
      }
      await onRow(active.schema, active.table, row, Buffer.byteLength(line, 'utf8'));
    }
  } finally {
    rl.close();
    input.destroy();
  }
}

async function importPgDumpStreamToMysql(pool, dumpFilePath, { dryRun = false } = {}) {
  const validated = {
    companies: 0,
    history: 0,
    pinKeys: 0,
    pinAccess: 0,
    personalAccounts: 0,
    personalCompanies: 0,
    personalHistory: 0,
    viewLinks: 0,
    auditLog: 0,
    users: 0,
    warnings: []
  };
  const ignoredTables = {};
  const knownCompanyIds = new Set();
  const knownPinIds = new Set();
  const knownAccountIds = new Set();
  let maxRowBytes = 0;

  const isTargetSchema = (schema, table) =>
    schema === 'rackmap' || (schema === 'auth' && table === 'users') || schema === 'public';

  if (dryRun) {
    let orphanHistory = 0;
    // Pass 1: validate core tables & collect parent IDs
    await streamPgCopyDump(dumpFilePath, async (schema, table, row, bytes) => {
      if (!isTargetSchema(schema, table) || IGNORED_SQL_TABLES.has(table)) {
        const key = `${schema}.${table}`;
        ignoredTables[key] = (ignoredTables[key] || 0) + 1;
        return;
      }
      if (bytes > maxRowBytes) maxRowBytes = bytes;
      if (table === 'companies') {
        const body = parseJson(row.body);
        D.validate(body);
        if (typeof row.id !== 'string' || !/^[\w-]{1,80}$/.test(row.id)) throw new Error(`Invalid company id: ${row.id}`);
        if (!Number.isInteger(Number(row.revision)) || Number(row.revision) < 0) throw new Error(`Invalid revision for ${row.id}`);
        knownCompanyIds.add(row.id);
        validated.companies++;
      } else if (table === 'pin_keys') {
        knownPinIds.add(row.id);
        validated.pinKeys++;
      } else if (table === 'personal_accounts') {
        if (!row.user_id || !row.email) throw new Error('Invalid personal_accounts row');
        knownAccountIds.add(row.user_id);
        validated.personalAccounts++;
      } else if (table === 'personal_companies') {
        const body = parseJson(row.body);
        D.validate(body);
        validated.personalCompanies++;
      } else if (table === 'view_links') {
        validated.viewLinks++;
      } else if (table === 'audit_log') {
        validated.auditLog++;
      } else if (table === 'users') {
        if (mapSupabaseAuthUserRow(row)) validated.users++;
      }
    });
    // Pass 2: validate dependent tables (company_history, personal_history, pin_company_access)
    await streamPgCopyDump(dumpFilePath, async (schema, table, row, bytes) => {
      if (!isTargetSchema(schema, table)) return;
      if (bytes > maxRowBytes) maxRowBytes = bytes;
      if (table === 'company_history') {
        const body = parseJson(row.body);
        if (!body || typeof body !== 'object' || !Array.isArray(body.floors)) {
          throw new Error(`Invalid JSON body in company_history for ${row.company_id}@${row.revision}`);
        }
        if (!knownCompanyIds.has(row.company_id)) {
          orphanHistory++;
          return;
        }
        try {
          D.validate(body);
        } catch (err) {
          validated.warnings.push(`Legacy history revision ${row.company_id}@${row.revision}: ${err.message}`);
        }
        validated.history++;
      } else if (table === 'personal_history') {
        const body = parseJson(row.body);
        if (!body || typeof body !== 'object' || !Array.isArray(body.floors)) {
          throw new Error(`Invalid JSON body in personal_history for ${row.user_id}`);
        }
        if (knownAccountIds.has(row.user_id)) validated.personalHistory++;
      } else if (table === 'pin_company_access') {
        if (knownPinIds.has(row.pin_id) && knownCompanyIds.has(row.company_id)) {
          validated.pinAccess++;
        }
      }
    });
    if (orphanHistory > 0) {
      validated.warnings.push(`Skipped ${orphanHistory} orphan company_history row(s) referencing deleted companies`);
    }
    return { dryRun: true, validated, maxRowBytes, ignoredTables, inserted: {} };
  }

  // Real streaming import into MySQL:
  // Pass 1 runs core tables atomically inside a transaction with post-write JSON verification.
  // Pass 2 streams dependent history/access rows individually so 125+ MB history never blows LVE RAM or InnoDB log size.
  const inserted = {
    companies: 0,
    companiesReplacedEmpty: 0,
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

  const importedCompanySnapshots = [];
  const conn = await pool.getConnection();
  try {
    // Check MySQL max_allowed_packet if available
    let maxAllowedPacket = 0;
    try {
      const [pktRows] = await conn.query("SHOW VARIABLES LIKE 'max_allowed_packet'");
      if (Array.isArray(pktRows) && pktRows[0]?.Value) {
        maxAllowedPacket = Number(pktRows[0].Value) || 0;
      }
    } catch {
      maxAllowedPacket = 0;
    }

    await conn.beginTransaction();

    const existingAuditKeys = new Set();
    const [existingAudit] = await conn.query('SELECT created_at, space, actor, action, target FROM audit_log');
    if (Array.isArray(existingAudit)) {
      for (const r of existingAudit) {
        const ts = parsePgTimestamp(r.created_at).getTime();
        existingAuditKeys.add(`${ts}|${r.space}|${r.actor}|${r.action}|${r.target}`);
      }
    }

    const now = Date.now();
    await streamPgCopyDump(dumpFilePath, async (schema, table, row, bytes) => {
      if (!isTargetSchema(schema, table) || IGNORED_SQL_TABLES.has(table)) {
        const key = `${schema}.${table}`;
        ignoredTables[key] = (ignoredTables[key] || 0) + 1;
        return;
      }
      if (bytes > maxRowBytes) maxRowBytes = bytes;
      if (maxAllowedPacket > 0 && bytes > maxAllowedPacket * 0.9) {
        throw new Error(
          `Row in ${schema}.${table} (${bytes} bytes) exceeds MySQL max_allowed_packet (${maxAllowedPacket} bytes)`
        );
      }

      if (table === 'pin_session_config') {
        if (typeof row.secret === 'string' && row.secret.length >= 32) {
          await conn.query('INSERT IGNORE INTO pin_session_config(singleton, secret) VALUES(1, ?)', [row.secret]);
        }
      } else if (table === 'companies') {
        const body = parseJson(row.body);
        D.validate(body);
        const rev = Number(row.revision);
        const [rows] = await conn.query('SELECT revision, body FROM companies WHERE id = ? FOR UPDATE', [row.id]);
        if (rows.length) {
          const same = Number(rows[0].revision) === rev && isDeepStrictEqual(parseJson(rows[0].body), body);
          if (!same) {
            if (row.id === 'default' && isEmptyPlaceholderCompany(rows[0])) {
              const meta = extractMeta(body);
              await conn.query(
                'UPDATE companies SET revision = ?, company_name = ?, company_name_key = ?, floor_count = ?, body = ? WHERE id = ?',
                [rev, meta.companyName, meta.companyNameKey, meta.floorCount, JSON.stringify(body), row.id]
              );
              inserted.companiesReplacedEmpty++;
            } else {
              throw new Error(`Conflict on existing company "${row.id}"; rolled back`);
            }
          }
        } else {
          const meta = extractMeta(body);
          await conn.query(
            'INSERT INTO companies(id, revision, company_name, company_name_key, floor_count, body, created_at) VALUES(?, ?, ?, ?, ?, ?, ?)',
            [row.id, rev, meta.companyName, meta.companyNameKey, meta.floorCount, JSON.stringify(body), parsePgTimestamp(row.created_at)]
          );
          inserted.companies++;
        }
        knownCompanyIds.add(row.id);
        importedCompanySnapshots.push({ id: row.id, revision: rev, body });
        validated.companies++;
      } else if (table === 'pin_keys') {
        knownPinIds.add(row.id);
        const enabled = row.enabled === 'f' || row.enabled === false || row.enabled === 'false' || row.enabled === 0 ? 0 : 1;
        const [res] = await conn.query(
          'INSERT IGNORE INTO pin_keys(id, label, pin_hash, role, enabled, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?)',
          [
            row.id,
            String(row.label || 'PIN').slice(0, 120),
            row.pin_hash,
            row.role === 'admin' ? 'admin' : 'user',
            enabled,
            parsePgTimestamp(row.created_at),
            parsePgTimestamp(row.updated_at)
          ]
        );
        if (res.affectedRows > 0) inserted.pinKeys++;
        validated.pinKeys++;
      } else if (table === 'personal_accounts') {
        const email = String(row.email).trim().toLowerCase().slice(0, 191);
        const username = String(row.username || '').trim().slice(0, 80);
        const usernameKey = username ? username.toLowerCase() : null;
        const createdAt = parsePgTimestamp(row.created_at);
        const [res] = await conn.query(
          'INSERT IGNORE INTO personal_accounts(user_id, email, pin_hash, full_name, phone, username, username_key, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)',
          [row.user_id, email, row.pin_hash, String(row.full_name || '').slice(0, 200), String(row.phone || '').slice(0, 60), username, usernameKey, createdAt]
        );
        if (res.affectedRows > 0) inserted.personalAccounts++;
        const lockedHash = 'locked$' + randomBytes(24).toString('hex');
        const [uRes] = await conn.query(
          "INSERT IGNORE INTO users(id, email, username, password_hash, full_name, phone, role, team_access, is_active, email_verified, created_at) VALUES(?, ?, ?, ?, ?, ?, 'personal', 0, 1, 1, ?)",
          [row.user_id, email, usernameKey, lockedHash, String(row.full_name || '').slice(0, 200), String(row.phone || '').slice(0, 60), createdAt]
        );
        if (uRes.affectedRows > 0) inserted.users++;
        knownAccountIds.add(row.user_id);
        validated.personalAccounts++;
      } else if (table === 'personal_companies') {
        const body = parseJson(row.body);
        D.validate(body);
        const rev = Number(row.revision);
        const [rows] = await conn.query(
          'SELECT revision, body FROM personal_companies WHERE user_id = ? AND id = ? FOR UPDATE',
          [row.user_id, row.id]
        );
        if (rows.length) {
          if (Number(rows[0].revision) !== rev || !isDeepStrictEqual(parseJson(rows[0].body), body)) {
            throw new Error(`Conflict on personal company "${row.id}" for user "${row.user_id}"; rolled back`);
          }
        } else {
          const meta = extractMeta(body);
          await conn.query(
            'INSERT INTO personal_companies(user_id, id, revision, company_name, company_name_key, floor_count, body) VALUES(?, ?, ?, ?, ?, ?, ?)',
            [row.user_id, row.id, rev, meta.companyName, meta.companyNameKey, meta.floorCount, JSON.stringify(body)]
          );
          inserted.personalCompanies++;
        }
        validated.personalCompanies++;
      } else if (table === 'users') {
        const u = mapSupabaseAuthUserRow(row);
        if (u) {
          const [res] = await conn.query(
            'INSERT IGNORE INTO users(id, email, username, password_hash, full_name, phone, role, team_access, is_active, email_verified, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)',
            [
              u.id,
              u.email.slice(0, 191),
              u.username ? u.username.toLowerCase().slice(0, 80) : null,
              u.password_hash,
              u.full_name.slice(0, 200),
              u.phone.slice(0, 60),
              u.role,
              u.team_access ? 1 : 0,
              u.is_active ? 1 : 0,
              parsePgTimestamp(u.created_at)
            ]
          );
          if (res.affectedRows > 0) inserted.users++;
          validated.users++;
        }
      } else if (table === 'view_links') {
        validated.viewLinks++;
        if (Number(row.expires_at) > now) {
          const b64 = row.pdf_base64 || decodePgByteaBase64(row.pdf);
          const pdfBuf = b64 ? Buffer.from(b64, 'base64') : null;
          if (pdfBuf && pdfBuf.length) {
            const [res] = await conn.query(
              'INSERT IGNORE INTO view_links(token, scope, company_id, title, created_at, expires_at, pdf) VALUES(?, ?, ?, ?, ?, ?, ?)',
              [row.token, row.scope, row.company_id, String(row.title || '').slice(0, 500), Number(row.created_at), Number(row.expires_at), pdfBuf]
            );
            if (res.affectedRows > 0) inserted.viewLinks++;
          }
        }
      } else if (table === 'audit_log') {
        validated.auditLog++;
        const createdAt = parsePgTimestamp(row.created_at);
        const space = row.space === 'account' ? 'account' : 'shared';
        const owner = String(row.owner || '').slice(0, 128);
        const actor = String(row.actor || '').slice(0, 200);
        const ip = String(row.ip || '').slice(0, 100);
        const action = String(row.action || '').slice(0, 100);
        const target = String(row.target || '').slice(0, 200);
        const key = `${createdAt.getTime()}|${space}|${actor}|${action}|${target}`;
        if (!existingAuditKeys.has(key)) {
          existingAuditKeys.add(key);
          await conn.query(
            'INSERT INTO audit_log(created_at, space, owner, actor, ip, action, target) VALUES(?, ?, ?, ?, ?, ?, ?)',
            [createdAt, space, owner, actor, ip, action, target]
          );
          inserted.auditLog++;
        }
      }
    });

    // Post-write JSON deep-equality verification for every imported company before commit
    for (const c of importedCompanySnapshots) {
      const [rows] = await conn.query('SELECT revision, body FROM companies WHERE id = ? LIMIT 1', [c.id]);
      if (!rows[0] || Number(rows[0].revision) !== c.revision || !isDeepStrictEqual(parseJson(rows[0].body), c.body)) {
        throw new Error(`Post-import verification failed for company "${c.id}"`);
      }
    }

    await conn.commit();

    // Pass 2: stream dependent tables (pin_company_access, company_history, personal_history)
    // row-by-row so large history dumps (125+ MB) stay low-memory and resumable.
    await streamPgCopyDump(dumpFilePath, async (schema, table, row, bytes) => {
      if (!isTargetSchema(schema, table)) return;
      if (bytes > maxRowBytes) maxRowBytes = bytes;
      if (table === 'pin_company_access') {
        if (!knownPinIds.has(row.pin_id) || !knownCompanyIds.has(row.company_id)) return;
        const [res] = await conn.query(
          'INSERT IGNORE INTO pin_company_access(pin_id, company_id) VALUES(?, ?)',
          [row.pin_id, row.company_id]
        );
        if (res.affectedRows > 0) inserted.pinAccess++;
        validated.pinAccess++;
      } else if (table === 'company_history') {
        if (!knownCompanyIds.has(row.company_id)) return;
        const body = parseJson(row.body);
        if (!body || typeof body !== 'object' || !Array.isArray(body.floors)) {
          throw new Error(`Invalid JSON body in company_history for ${row.company_id}@${row.revision}`);
        }
        const rev = Number(row.revision);
        const [rows] = await conn.query(
          'SELECT revision FROM company_history WHERE company_id = ? AND revision = ? LIMIT 1',
          [row.company_id, rev]
        );
        if (!rows.length) {
          await conn.query(
            'INSERT INTO company_history(company_id, revision, saved_at, body) VALUES(?, ?, ?, ?)',
            [row.company_id, rev, parsePgTimestamp(row.saved_at), JSON.stringify(body)]
          );
          inserted.history++;
        }
        validated.history++;
      } else if (table === 'personal_history') {
        if (!knownAccountIds.has(row.user_id)) return;
        const body = parseJson(row.body);
        if (!body || typeof body !== 'object' || !Array.isArray(body.floors)) {
          throw new Error(`Invalid JSON body in personal_history for ${row.user_id}`);
        }
        const rev = Number(row.revision);
        const [rows] = await conn.query(
          'SELECT revision FROM personal_history WHERE user_id = ? AND company_id = ? AND revision = ? LIMIT 1',
          [row.user_id, row.company_id, rev]
        );
        if (!rows.length) {
          await conn.query(
            'INSERT INTO personal_history(user_id, company_id, revision, saved_at, body) VALUES(?, ?, ?, ?, ?)',
            [row.user_id, row.company_id, rev, parsePgTimestamp(row.saved_at), JSON.stringify(body)]
          );
          inserted.personalHistory++;
        }
        validated.personalHistory++;
      }
    });

    return { dryRun: false, validated, maxRowBytes, ignoredTables, inserted };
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
  if (!args.file && !args.sqlDir && !args.pgDump && !pgUrl) {
    throw new Error(
      'Usage: npm run db:import-postgres -- (--pg-dump data.sql | --sql-dir <dir> | --file export.json | --pg-url postgresql://...) [--export-only --out backup.json] [--dry-run] [--no-snapshot] [--pg-no-verify]'
    );
  }

  // Streaming pg_dump COPY mode (recommended for large 100+ MB Supabase dumps on shared cPanel)
  if (args.pgDump) {
    if (args.dryRun) {
      const result = await importPgDumpStreamToMysql(null, args.pgDump, { dryRun: true });
      console.log(JSON.stringify({ ok: true, mode: 'pg-dump-stream', ...result }, null, 2));
      return;
    }
    const pool = createPool();
    try {
      await runMigrations(pool);
      const result = await importPgDumpStreamToMysql(pool, args.pgDump, { dryRun: false });
      console.log(JSON.stringify({ ok: true, mode: 'pg-dump-stream', ...result }, null, 2));
    } finally {
      await pool.end();
    }
    return;
  }

  let bundle;
  let sqlMeta = null;
  if (args.sqlDir) {
    const res = readFromSqlDir(args.sqlDir);
    bundle = res.bundle;
    sqlMeta = { loadedFiles: res.loadedFiles, ignoredFiles: res.ignoredFiles };
  } else if (args.file) {
    bundle = JSON.parse(fs.readFileSync(path.resolve(args.file), 'utf8'));
  } else {
    bundle = await readFromPostgres(pgUrl, { pgCa: args.pgCa, pgNoVerify: args.pgNoVerify });
  }

  const validated = validateBundle(normalizePgBundle(bundle));

  if (args.exportOnly) {
    const outPath = path.resolve(args.out || path.join(os.homedir(), `supabase-export-${Date.now()}.json`));
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(bundle), { flag: 'wx', mode: 0o600 });
    console.log(JSON.stringify({ ok: true, exported: outPath, ...(sqlMeta || {}), summary: validated }, null, 2));
    return;
  }

  if (args.dryRun) {
    console.log(JSON.stringify({ ok: true, dryRun: true, ...(sqlMeta || {}), validated }, null, 2));
    return;
  }

  let snapshotPath = null;
  if (!args.noSnapshot) {
    const snapshotDir = args.snapshotDir || path.join(os.homedir(), '.patchpanel', 'pg-import-snapshots');
    fs.mkdirSync(snapshotDir, { recursive: true, mode: 0o700 });
    snapshotPath = path.join(snapshotDir, `pg-import-${Date.now()}.json`);
    fs.writeFileSync(snapshotPath, JSON.stringify(bundle), { flag: 'wx', mode: 0o600 });
  }

  const pool = createPool();
  try {
    await runMigrations(pool);
    const result = await importPostgresBundleToMysql(pool, bundle, { dryRun: false });
    console.log(JSON.stringify({ ok: true, ...(snapshotPath ? { snapshot: snapshotPath } : {}), ...(sqlMeta || {}), ...result }, null, 2));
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

module.exports = {
  parsePgTimestamp,
  parsePgInsertSql,
  decodePgCopyField,
  parsePgCopyHeader,
  streamPgCopyDump,
  importPgDumpStreamToMysql,
  readFromSqlDir,
  normalizePgBundle,
  validateBundle,
  isEmptyPlaceholderCompany,
  importPostgresBundleToMysql
};
