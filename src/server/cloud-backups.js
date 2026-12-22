'use strict';
const { parseJson, isMissingTableError } = require('./mysql-store');

const BACKUP_LOCK_NAME = 'patchpanel_hourly_backup';

// All project reads must include both workspace and owner, including for empty histories.
function projectBackups(pool, space = 'shared', userId = '') {
  if (!['shared', 'account'].includes(space) || (space === 'account' && !userId)) {
    throw new Error('Backup owner required');
  }
  const runQuery = async (sql, args) => {
    try {
      const [rows] = await pool.query(sql, [space, userId, ...args]);
      return rows;
    } catch (error) {
      if (isMissingTableError(error)) return [];
      throw error;
    }
  };
  const from = `FROM automatic_backup_projects p
    JOIN automatic_backups b ON b.id = p.backup_id
    WHERE p.space = ? AND p.user_id = ? AND p.company_id = ?
      AND b.created_at >= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 72 HOUR)`;

  return {
    async history(id, existing = []) {
      const copies = await runQuery(
        `SELECT p.revision, MAX(b.created_at) AS saved_at ${from} GROUP BY p.revision ORDER BY p.revision DESC`,
        [id]
      );
      const versions = new Map(
        copies.map(row => [Number(row.revision), { ...row, revision: Number(row.revision) }])
      );
      for (const row of existing) {
        versions.set(Number(row.revision), { ...row, revision: Number(row.revision) });
      }
      return [...versions.values()].sort((a, b) => b.revision - a.revision);
    },

    async version(id, revision) {
      const rows = await runQuery(
        `SELECT p.body ${from} AND p.revision = ? ORDER BY b.created_at DESC LIMIT 1`,
        [id, revision]
      );
      return rows[0] ? { state: parseJson(rows[0].body) } : null;
    }
  };
}

async function captureAutomaticBackup(pool, { minIntervalMinutes = 0 } = {}) {
  const conn = await pool.getConnection();
  let locked = false;
  try {
    const [lockRows] = await conn.query('SELECT GET_LOCK(?, 0) AS acquired', [BACKUP_LOCK_NAME]);
    if (Number(lockRows[0]?.acquired) !== 1) return null;
    locked = true;

    if (minIntervalMinutes > 0) {
      const [recent] = await conn.query(
        'SELECT id FROM automatic_backups WHERE created_at >= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL ? MINUTE) LIMIT 1',
        [minIntervalMinutes]
      );
      if (recent.length > 0) return { skipped: true, recentId: Number(recent[0].id) };
    }

    await conn.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await conn.beginTransaction();

    const [schemaVersions] = await conn.query('SELECT version, name, applied_at FROM schema_migrations ORDER BY version');
    const [personalAccounts] = await conn.query(
      'SELECT user_id, email, pin_hash, full_name, phone, username, created_at FROM personal_accounts'
    );
    const [pinKeys] = await conn.query(
      'SELECT id, label, pin_hash, role, enabled, created_at, updated_at FROM pin_keys'
    );
    const [pinSessionConfig] = await conn.query('SELECT singleton, secret FROM pin_session_config');
    const [pinCompanyAccess] = await conn.query('SELECT pin_id, company_id FROM pin_company_access');
    const [viewLinks] = await conn.query(
      'SELECT token, scope, company_id, title, created_at, expires_at FROM view_links'
    );

    const accessData = JSON.stringify({
      schema_migrations: schemaVersions,
      personal_accounts: personalAccounts,
      pin_keys: pinKeys,
      pin_session_config: pinSessionConfig,
      pin_company_access: pinCompanyAccess,
      view_links: viewLinks
    });

    const [insertRes] = await conn.query(
      'INSERT INTO automatic_backups(created_at, access_data) VALUES(UTC_TIMESTAMP(3), ?)',
      [accessData]
    );
    const backupId = Number(insertRes.insertId);

    await conn.query(
      `INSERT INTO automatic_backup_projects(backup_id, space, user_id, company_id, revision, body)
       SELECT ?, 'shared', '', c.id, c.revision, c.body FROM companies c`,
      [backupId]
    );
    await conn.query(
      `INSERT INTO automatic_backup_projects(backup_id, space, user_id, company_id, revision, body)
       SELECT ?, 'account', p.user_id, p.id, p.revision, p.body FROM personal_companies p`,
      [backupId]
    );

    // Prune snapshots older than 72 hours only after the new snapshot succeeded.
    await conn.query(
      'DELETE FROM automatic_backups WHERE created_at < DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 72 HOUR) AND id <> ?',
      [backupId]
    );

    await conn.commit();
    return backupId;
  } catch (error) {
    await conn.rollback().catch(() => {});
    throw error;
  } finally {
    if (locked) {
      await conn.query('SELECT RELEASE_LOCK(?)', [BACKUP_LOCK_NAME]).catch(() => {});
    }
    conn.release();
  }
}

async function backupStatus(pool) {
  try {
    const [rows] = await pool.query(
      `SELECT
        MAX(created_at) AS last_backup,
        (MAX(created_at) >= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 90 MINUTE)) AS healthy,
        COUNT(*) AS total_snapshots
       FROM automatic_backups`
    );
    const row = rows[0] || {};
    return {
      enabled: true,
      last_backup: row.last_backup || null,
      healthy: Boolean(Number(row.healthy)),
      totalSnapshots: Number(row.total_snapshots || 0),
      retentionHours: 72,
      intervalHours: 1,
      engine: 'mysql'
    };
  } catch (error) {
    if (isMissingTableError(error)) {
      return { enabled: false, healthy: false, last_backup: null, retentionHours: 72, intervalHours: 1, engine: 'mysql' };
    }
    throw error;
  }
}

async function backupList(pool, space = 'shared', userId = '', companyId = '') {
  if (!['shared', 'account'].includes(space) || (space === 'account' && !userId)) {
    throw new Error('Backup owner required');
  }
  try {
    const [rows] = await pool.query(
      `SELECT
        b.id,
        b.created_at,
        COUNT(p.company_id) AS project_count,
        COALESCE(SUM(OCTET_LENGTH(p.body)), 0) AS size_bytes,
        ? AS space,
        MAX(CASE WHEN p.company_id = ? THEN p.revision ELSE NULL END) AS revision
       FROM automatic_backups b
       JOIN automatic_backup_projects p ON p.backup_id = b.id
       WHERE p.space = ? AND p.user_id = ?
         AND b.created_at >= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 72 HOUR)
       GROUP BY b.id, b.created_at
       ORDER BY b.created_at DESC
       LIMIT 30`,
      [space, companyId || 'default', space, userId]
    );
    return rows.map(r => ({
      id: String(r.id),
      created_at: r.created_at,
      project_count: Number(r.project_count),
      size_bytes: Number(r.size_bytes),
      space: r.space,
      revision: r.revision !== null && r.revision !== undefined ? Number(r.revision) : null
    }));
  } catch (error) {
    if (isMissingTableError(error)) return [];
    throw error;
  }
}

async function backupPreview(pool, space = 'shared', userId = '', backupId = '', companyId = '') {
  if (!['shared', 'account'].includes(space) || (space === 'account' && !userId)) {
    throw new Error('Backup owner required');
  }
  try {
    const [rows] = await pool.query(
      `SELECT p.revision, p.company_id, p.body, b.created_at
       FROM automatic_backup_projects p
       JOIN automatic_backups b ON b.id = p.backup_id
       WHERE p.space = ? AND p.user_id = ? AND b.id = ? AND p.company_id = ?
         AND b.created_at >= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 72 HOUR)
       LIMIT 1`,
      [space, userId, backupId, companyId || 'default']
    );
    if (!rows[0]) return null;
    const body = parseJson(rows[0].body) || {};
    return {
      backupId: String(backupId),
      companyId: rows[0].company_id,
      revision: Number(rows[0].revision),
      created_at: rows[0].created_at,
      company: body.company || '',
      floorsCount: Array.isArray(body.floors) ? body.floors.length : 0,
      racksCount: Array.isArray(body.floors) ? body.floors.flatMap(f => f.racks || []).length : 0,
      devicesCount: Array.isArray(body.floors)
        ? body.floors.flatMap(f => f.racks || []).flatMap(r => r.devices || []).length
        : 0,
      state: body
    };
  } catch (error) {
    if (isMissingTableError(error)) return null;
    throw error;
  }
}

module.exports = {
  BACKUP_LOCK_NAME,
  projectBackups,
  captureAutomaticBackup,
  backupStatus,
  backupList,
  backupPreview
};
