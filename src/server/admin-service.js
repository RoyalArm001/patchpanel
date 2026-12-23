'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);

const ALLOWED_ENV_KEYS = new Set(['DEPLOY_WEBHOOK_SECRET', 'DEPLOY_BRANCH']);

function formatMB(bytes) {
  return Number((Number(bytes || 0) / (1024 * 1024)).toFixed(2));
}

function validateBranch(branch) {
  const clean = typeof branch === 'string' ? branch.trim() : '';
  if (!clean || !/^[a-zA-Z0-9._/-]{1,80}$/.test(clean) || clean.startsWith('-') || clean.includes('..')) {
    throw new Error('Invalid Git branch name');
  }
  return clean;
}

function tailFile(filePath, maxLines = 60) {
  try {
    if (!fs.existsSync(filePath)) return '';
    const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
    return lines.slice(-maxLines).join('\n').trim();
  } catch {
    return '';
  }
}

async function safeQuery(pool, sql, params = []) {
  try {
    const [rows] = await pool.query(sql, params);
    return Array.isArray(rows) ? rows : [];
  } catch (err) {
    if (err?.code === 'ER_NO_SUCH_TABLE' || err?.errno === 1146) return [];
    throw err;
  }
}

async function getAdminOverview(pool, env = {}) {
  const nowMs = Date.now();
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;

  const userRows = await safeQuery(
    pool,
    `SELECT id, email, username, full_name, phone, role, team_access, is_active, created_at, updated_at, last_login_at
     FROM users
     ORDER BY created_at DESC`
  );
  const personalAccountRows = await safeQuery(
    pool,
    'SELECT user_id, email, username, full_name, phone, created_at FROM personal_accounts'
  );
  const personalProjAgg = await safeQuery(
    pool,
    'SELECT user_id, COUNT(*) AS project_count, COALESCE(SUM(OCTET_LENGTH(body)), 0) AS projects_bytes FROM personal_companies GROUP BY user_id'
  );
  const personalHistAgg = await safeQuery(
    pool,
    'SELECT user_id, COUNT(*) AS history_count, COALESCE(SUM(OCTET_LENGTH(body)), 0) AS history_bytes FROM personal_history GROUP BY user_id'
  );
  const shareAgg = await safeQuery(
    pool,
    "SELECT scope, COUNT(*) AS share_count, COALESCE(SUM(OCTET_LENGTH(pdf)), 0) AS shares_bytes FROM view_links WHERE scope LIKE 'personal:account:%' GROUP BY scope"
  );
  const sessionAgg = await safeQuery(
    pool,
    'SELECT user_id, COUNT(*) AS active_sessions FROM user_sessions WHERE expires_at > UTC_TIMESTAMP(3) GROUP BY user_id'
  );

  const personalByUser = new Map(personalAccountRows.map(r => [r.user_id, r]));
  const projByUser = new Map(personalProjAgg.map(r => [r.user_id, r]));
  const histByUser = new Map(personalHistAgg.map(r => [r.user_id, r]));
  const shareByUser = new Map(
    shareAgg.map(r => [String(r.scope || '').replace(/^personal:account:/, ''), r])
  );
  const sessByUser = new Map(sessionAgg.map(r => [r.user_id, Number(r.active_sessions || 0)]));

  const seenUserIds = new Set();
  const users = [];
  for (const r of userRows) {
    seenUserIds.add(r.id);
    const proj = projByUser.get(r.id);
    const hist = histByUser.get(r.id);
    const sh = shareByUser.get(r.id);
    const projectsBytes = Number(proj?.projects_bytes || 0);
    const historyBytes = Number(hist?.history_bytes || 0);
    const sharesBytes = Number(sh?.shares_bytes || 0);
    const totalBytes = projectsBytes + historyBytes + sharesBytes;
    const createdAtMs = r.created_at ? new Date(r.created_at).getTime() : 0;
    users.push({
      id: r.id,
      email: r.email,
      username: r.username || '',
      full_name: r.full_name || '',
      phone: r.phone || '',
      role: r.role || 'personal',
      team_access: Boolean(r.team_access),
      is_active: Boolean(r.is_active),
      has_personal_pin: personalByUser.has(r.id),
      is_new: createdAtMs > 0 && nowMs - createdAtMs <= sevenDaysMs,
      created_at: r.created_at,
      updated_at: r.updated_at,
      last_login_at: r.last_login_at,
      active_sessions: sessByUser.get(r.id) || 0,
      project_count: Number(proj?.project_count || 0),
      history_count: Number(hist?.history_count || 0),
      share_count: Number(sh?.share_count || 0),
      projects_bytes: projectsBytes,
      history_bytes: historyBytes,
      shares_bytes: sharesBytes,
      total_bytes: totalBytes,
      projects_mb: formatMB(projectsBytes),
      history_mb: formatMB(historyBytes),
      shares_mb: formatMB(sharesBytes),
      total_mb: formatMB(totalBytes)
    });
  }
  // Include orphan personal_accounts if any exist without a users row
  for (const pa of personalAccountRows) {
    if (seenUserIds.has(pa.user_id)) continue;
    const proj = projByUser.get(pa.user_id);
    const hist = histByUser.get(pa.user_id);
    const sh = shareByUser.get(pa.user_id);
    const projectsBytes = Number(proj?.projects_bytes || 0);
    const historyBytes = Number(hist?.history_bytes || 0);
    const sharesBytes = Number(sh?.shares_bytes || 0);
    const totalBytes = projectsBytes + historyBytes + sharesBytes;
    const createdAtMs = pa.created_at ? new Date(pa.created_at).getTime() : 0;
    users.push({
      id: pa.user_id,
      email: pa.email,
      username: pa.username || '',
      full_name: pa.full_name || '',
      phone: pa.phone || '',
      role: 'personal',
      team_access: false,
      is_active: true,
      has_personal_pin: true,
      is_new: createdAtMs > 0 && nowMs - createdAtMs <= sevenDaysMs,
      created_at: pa.created_at,
      updated_at: pa.created_at,
      last_login_at: null,
      active_sessions: sessByUser.get(pa.user_id) || 0,
      project_count: Number(proj?.project_count || 0),
      history_count: Number(hist?.history_count || 0),
      share_count: Number(sh?.share_count || 0),
      projects_bytes: projectsBytes,
      history_bytes: historyBytes,
      shares_bytes: sharesBytes,
      total_bytes: totalBytes,
      projects_mb: formatMB(projectsBytes),
      history_mb: formatMB(historyBytes),
      shares_mb: formatMB(sharesBytes),
      total_mb: formatMB(totalBytes)
    });
  }

  // Shared companies storage
  const companyRows = await safeQuery(
    pool,
    `SELECT id, revision, company_name, floor_count, COALESCE(OCTET_LENGTH(body), 0) AS body_bytes, created_at, updated_at
     FROM companies
     ORDER BY created_at, id`
  );
  const compHistAgg = await safeQuery(
    pool,
    'SELECT company_id, COUNT(*) AS history_count, COALESCE(SUM(OCTET_LENGTH(body)), 0) AS history_bytes FROM company_history GROUP BY company_id'
  );
  const compHistById = new Map(compHistAgg.map(r => [r.company_id, r]));

  const sharedCompanies = companyRows.map(c => {
    const h = compHistById.get(c.id);
    const bodyBytes = Number(c.body_bytes || 0);
    const historyBytes = Number(h?.history_bytes || 0);
    const totalBytes = bodyBytes + historyBytes;
    return {
      id: c.id,
      name: c.company_name || c.id,
      revision: Number(c.revision || 0),
      floor_count: Number(c.floor_count || 0),
      history_count: Number(h?.history_count || 0),
      body_bytes: bodyBytes,
      history_bytes: historyBytes,
      total_bytes: totalBytes,
      body_mb: formatMB(bodyBytes),
      history_mb: formatMB(historyBytes),
      total_mb: formatMB(totalBytes),
      created_at: c.created_at,
      updated_at: c.updated_at
    };
  });

  // Automatic backups & PIN summary & audit count
  const backupRows = await safeQuery(
    pool,
    'SELECT COUNT(*) AS count, COALESCE(SUM(OCTET_LENGTH(body)), 0) AS bytes FROM automatic_backup_projects'
  );
  const backupBytes = Number(backupRows[0]?.bytes || 0);
  const pinRows = await safeQuery(
    pool,
    "SELECT COUNT(*) AS total, SUM(CASE WHEN role = 'admin' THEN 1 ELSE 0 END) AS admins, SUM(CASE WHEN enabled = 1 THEN 1 ELSE 0 END) AS enabled FROM pin_keys"
  );
  const auditRows = await safeQuery(pool, 'SELECT COUNT(*) AS total FROM audit_log');

  const personalTotalBytes = users.reduce((sum, u) => sum + u.total_bytes, 0);
  const sharedTotalBytes = sharedCompanies.reduce((sum, c) => sum + c.total_bytes, 0);

  let databaseBytes = personalTotalBytes + sharedTotalBytes + backupBytes;
  try {
    const [tblRows] = await pool.query(
      'SELECT COALESCE(SUM(DATA_LENGTH + INDEX_LENGTH), 0) AS total_bytes FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()'
    );
    const schemaBytes = Number(tblRows?.[0]?.total_bytes || 0);
    if (schemaBytes > 0) databaseBytes = schemaBytes;
  } catch {
    // Fall back to measured content bytes if information_schema is unavailable
  }

  return {
    summary: {
      totalUsers: users.length,
      newUsers7d: users.filter(u => u.is_new).length,
      activeUsers: users.filter(u => u.is_active).length,
      totalActiveSessions: users.reduce((sum, u) => sum + u.active_sessions, 0),
      sharedCompaniesCount: sharedCompanies.length,
      auditCount: Number(auditRows[0]?.total || 0),
      maxStateMB: formatMB(Number(env.MAX_STATE_BYTES) || 16 * 1024 * 1024)
    },
    pinsSummary: {
      total: Number(pinRows[0]?.total || 0),
      admins: Number(pinRows[0]?.admins || 0),
      enabled: Number(pinRows[0]?.enabled || 0)
    },
    storage: {
      database_bytes: databaseBytes,
      database_mb: formatMB(databaseBytes),
      personal_bytes: personalTotalBytes,
      personal_mb: formatMB(personalTotalBytes),
      shared_bytes: sharedTotalBytes,
      shared_mb: formatMB(sharedTotalBytes),
      backups_bytes: backupBytes,
      backups_mb: formatMB(backupBytes),
      backups_rows: Number(backupRows[0]?.count || 0)
    },
    users,
    sharedCompanies
  };
}

async function getActiveSessions(pool) {
  return safeQuery(
    pool,
    `SELECT s.id, s.user_id, s.namespace, s.ip, s.user_agent, s.created_at, s.last_seen_at, s.expires_at,
            u.email, u.full_name, u.role
     FROM user_sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.expires_at > UTC_TIMESTAMP(3)
     ORDER BY s.last_seen_at DESC
     LIMIT 200`
  );
}

async function getUserSecurityInfo(pool, userId, currentSessionId = '') {
  const userRows = await safeQuery(
    pool,
    'SELECT id, email, username, full_name, phone, role, team_access, is_active, created_at, last_login_at FROM users WHERE id = ? LIMIT 1',
    [userId]
  );
  const user = userRows[0] || null;
  const projRows = await safeQuery(
    pool,
    'SELECT COUNT(*) AS project_count, COALESCE(SUM(OCTET_LENGTH(body)), 0) AS projects_bytes FROM personal_companies WHERE user_id = ?',
    [userId]
  );
  const histRows = await safeQuery(
    pool,
    'SELECT COUNT(*) AS history_count, COALESCE(SUM(OCTET_LENGTH(body)), 0) AS history_bytes FROM personal_history WHERE user_id = ?',
    [userId]
  );
  const sessionRows = await safeQuery(
    pool,
    'SELECT id, namespace, ip, user_agent, created_at, last_seen_at, expires_at FROM user_sessions WHERE user_id = ? AND expires_at > UTC_TIMESTAMP(3) ORDER BY last_seen_at DESC',
    [userId]
  );
  const projectsBytes = Number(projRows[0]?.projects_bytes || 0);
  const historyBytes = Number(histRows[0]?.history_bytes || 0);
  const totalBytes = projectsBytes + historyBytes;
  return {
    user: user
      ? { ...user, team_access: Boolean(user.team_access), is_active: Boolean(user.is_active) }
      : null,
    storage: {
      project_count: Number(projRows[0]?.project_count || 0),
      history_count: Number(histRows[0]?.history_count || 0),
      projects_bytes: projectsBytes,
      history_bytes: historyBytes,
      total_bytes: totalBytes,
      total_mb: formatMB(totalBytes)
    },
    sessions: sessionRows.map(s => ({
      ...s,
      is_current: Boolean(currentSessionId) && s.id === currentSessionId
    }))
  };
}

async function revokeUserSessions(pool, userId, { exceptSessionId = '' } = {}) {
  const [result] = exceptSessionId
    ? await pool.query('DELETE FROM user_sessions WHERE user_id = ? AND id <> ?', [userId, exceptSessionId])
    : await pool.query('DELETE FROM user_sessions WHERE user_id = ?', [userId]);
  return { revoked: Number(result?.affectedRows || 0) };
}

async function revokeSessionById(pool, sessionId) {
  const [result] = await pool.query('DELETE FROM user_sessions WHERE id = ?', [sessionId]);
  return { revoked: Number(result?.affectedRows || 0) > 0 };
}

function updateEnvKey(rootDir, key, value) {
  if (!ALLOWED_ENV_KEYS.has(key)) throw new Error('Environment key is not editable');
  const cleanVal = String(value ?? '').replace(/[\r\n]/g, '');
  const envPath = path.join(rootDir, '.env');
  const existing = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
  const lines = existing ? existing.split(/\r?\n/) : [];
  let updated = false;
  const nextLines = lines.map(line => {
    if (line.startsWith(key + '=')) {
      updated = true;
      return `${key}=${cleanVal}`;
    }
    return line;
  });
  if (!updated) nextLines.push(`${key}=${cleanVal}`);
  fs.writeFileSync(envPath, nextLines.join('\n').replace(/\n*$/, '\n'), { mode: 0o600 });
  try {
    fs.chmodSync(envPath, 0o600);
  } catch {
    // Ignore chmod failures on Windows
  }
}

function rotateWebhookSecret(rootDir, env) {
  const secret = randomBytes(32).toString('hex');
  updateEnvKey(rootDir, 'DEPLOY_WEBHOOK_SECRET', secret);
  process.env.DEPLOY_WEBHOOK_SECRET = secret;
  if (env && typeof env === 'object') env.DEPLOY_WEBHOOK_SECRET = secret;
  const baseUrl = String(env?.APP_URL || process.env.APP_URL || 'https://patchpanel.smarttechllc.am').replace(/\/+$/, '');
  return { secret, webhookUrl: baseUrl + '/api/deploy/webhook' };
}

async function runGit(rootDir, args) {
  const { stdout } = await execFileAsync('git', args, {
    cwd: rootDir,
    timeout: 12000,
    maxBuffer: 1024 * 1024
  });
  return String(stdout || '').trim();
}

async function getGitStatus(rootDir, env = {}, { fetch = false } = {}) {
  const targetBranch = (() => {
    try {
      return validateBranch(process.env.DEPLOY_BRANCH || env.DEPLOY_BRANCH || 'main');
    } catch {
      return 'main';
    }
  })();
  const liveSecret = process.env.DEPLOY_WEBHOOK_SECRET || env.DEPLOY_WEBHOOK_SECRET || '';
  const webhookUrl =
    String(env.APP_URL || process.env.APP_URL || 'https://patchpanel.smarttechllc.am').replace(/\/+$/, '') +
    '/api/deploy/webhook';

  const status = {
    available: fs.existsSync(path.join(rootDir, '.git')),
    branch: '',
    targetBranch,
    commit: '',
    commitFull: '',
    commitDate: '',
    commitMessage: '',
    latestTag: '',
    remoteCommit: '',
    behindCount: 0,
    aheadCount: 0,
    updateAvailable: false,
    webhookConfigured: liveSecret.length >= 32,
    webhookUrl,
    cronAutoUpdate: false,
    cronBackup: false,
    lastDeployLog: tailFile(path.join(rootDir, 'tmp', 'last-deploy.log'), 60),
    autoUpdateLog: tailFile(path.join(rootDir, 'tmp', 'autoupdate.log'), 60)
  };

  if (status.available) {
    try {
      if (fetch) {
        await runGit(rootDir, ['fetch', 'origin', targetBranch, '--quiet']);
      }
      status.branch = await runGit(rootDir, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => '');
      status.commit = await runGit(rootDir, ['rev-parse', '--short', 'HEAD']).catch(() => '');
      status.commitFull = await runGit(rootDir, ['rev-parse', 'HEAD']).catch(() => '');
      status.commitDate = await runGit(rootDir, ['log', '-1', '--format=%cI']).catch(() => '');
      status.commitMessage = await runGit(rootDir, ['log', '-1', '--format=%s']).catch(() => '');
      status.latestTag = await runGit(rootDir, ['describe', '--tags', '--abbrev=0']).catch(() => '');
      status.remoteCommit = await runGit(rootDir, ['rev-parse', '--short', `origin/${targetBranch}`]).catch(() => '');
      const behindStr = await runGit(rootDir, ['rev-list', '--count', `HEAD..origin/${targetBranch}`]).catch(() => '0');
      const aheadStr = await runGit(rootDir, ['rev-list', '--count', `origin/${targetBranch}..HEAD`]).catch(() => '0');
      status.behindCount = Number(behindStr) || 0;
      status.aheadCount = Number(aheadStr) || 0;
      status.updateAvailable = status.behindCount > 0;
    } catch (err) {
      status.error = String(err?.message || 'Git status check failed').slice(0, 200);
    }
  }

  if (process.platform !== 'win32') {
    try {
      const { stdout } = await execFileAsync('crontab', ['-l'], { timeout: 5000 });
      const cronText = String(stdout || '');
      status.cronAutoUpdate = cronText.includes('patchpanel-git-autoupdate');
      status.cronBackup = cronText.includes('patchpanel-hourly-backup');
    } catch {
      // No crontab or permission denied
    }
  }

  return status;
}

function triggerGitUpdate(rootDir, branch = 'main') {
  const safeBranch = validateBranch(branch);
  const scriptPath = path.join(rootDir, 'scripts', 'cpanel-autoupdate.sh');
  const child = spawn('/bin/bash', [scriptPath, '--force'], {
    cwd: rootDir,
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, DEPLOY_BRANCH: safeBranch }
  });
  child.unref();
  return { queued: true, branch: safeBranch };
}

async function installCpanelCrons(rootDir) {
  const scriptPath = path.join(rootDir, 'scripts', 'install-cpanel-crons.sh');
  const { stdout } = await execFileAsync('/bin/bash', [scriptPath], {
    cwd: rootDir,
    timeout: 15000
  });
  return { ok: true, output: String(stdout || '').trim() };
}

module.exports = {
  formatMB,
  validateBranch,
  getAdminOverview,
  getActiveSessions,
  getUserSecurityInfo,
  revokeUserSessions,
  revokeSessionById,
  updateEnvKey,
  rotateWebhookSecret,
  getGitStatus,
  triggerGitUpdate,
  installCpanelCrons
};
