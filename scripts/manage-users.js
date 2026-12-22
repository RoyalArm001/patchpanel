'use strict';
const { randomUUID } = require('node:crypto');
const envConfig = require('../src/server/env-config');
const { createPool } = require('../src/server/mysql-store');
const { hashPassword, normalizeEmail, normalizeUsername } = require('../src/server/password-auth');

function parseFlags(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      const key = argv[i].slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    }
  }
  return flags;
}

async function main() {
  envConfig.loadDefaultEnv();
  const [command, ...rest] = process.argv.slice(2);
  const flags = parseFlags(rest);
  const pool = createPool();
  try {
    if (command === 'list') {
      const [rows] = await pool.query(
        'SELECT id, email, username, full_name, role, team_access, is_active, created_at, last_login_at FROM users ORDER BY created_at DESC'
      );
      console.table(rows);
      return;
    }

    if (command === 'create') {
      const email = normalizeEmail(flags.email);
      const username = normalizeUsername(flags.username);
      const password = flags.password;
      if (!email) throw new Error('Valid --email is required');
      if (username === false) throw new Error('Invalid --username (3-40 chars: a-z0-9._-)');
      if (typeof password !== 'string' || password.length < 12) {
        throw new Error('--password is required (minimum 12 characters)');
      }
      const role = ['admin', 'editor', 'viewer', 'personal'].includes(flags.role) ? flags.role : 'admin';
      const teamAccess = flags.team === 'false' ? 0 : role !== 'personal' || flags.team === true || flags.team === 'true' ? 1 : 0;
      const id = randomUUID();
      const hash = await hashPassword(password);
      await pool.query(
        `INSERT INTO users(id, email, username, password_hash, full_name, phone, role, team_access, is_active, email_verified)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, 1, 1)`,
        [id, email, username, hash, String(flags.name || '').trim().slice(0, 200), String(flags.phone || '').trim().slice(0, 60), role, teamAccess]
      );
      console.log(`Created user ${email} (id=${id}, role=${role}, team_access=${Boolean(teamAccess)}).`);
      return;
    }

    if (command === 'passwd') {
      const email = normalizeEmail(flags.email);
      if (!email || typeof flags.password !== 'string' || flags.password.length < 12) {
        throw new Error('Usage: npm run user:passwd -- --email user@example.com --password "NewStrongPassword123"');
      }
      const hash = await hashPassword(flags.password);
      const [res] = await pool.query('UPDATE users SET password_hash = ? WHERE email = ?', [hash, email]);
      if (!res.affectedRows) throw new Error('User not found: ' + email);
      await pool.query('DELETE s FROM user_sessions s JOIN users u ON u.id = s.user_id WHERE u.email = ?', [email]);
      console.log(`Password updated and active sessions revoked for ${email}.`);
      return;
    }

    if (command === 'role') {
      const email = normalizeEmail(flags.email);
      if (!email) throw new Error('--email is required');
      const updates = [];
      const params = [];
      if (flags.role) {
        if (!['admin', 'editor', 'viewer', 'personal'].includes(flags.role)) {
          throw new Error('--role must be one of: admin, editor, viewer, personal');
        }
        updates.push('role = ?');
        params.push(flags.role);
      }
      if (flags.team !== undefined) {
        updates.push('team_access = ?');
        params.push(flags.team === 'false' ? 0 : 1);
      }
      if (flags.active !== undefined) {
        updates.push('is_active = ?');
        params.push(flags.active === 'false' ? 0 : 1);
      }
      if (!updates.length) throw new Error('Specify at least one of --role, --team, --active');
      params.push(email);
      const [res] = await pool.query(`UPDATE users SET ${updates.join(', ')} WHERE email = ?`, params);
      if (!res.affectedRows) throw new Error('User not found: ' + email);
      console.log(`Updated account settings for ${email}.`);
      return;
    }

    throw new Error('Commands: list | create | passwd | role');
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch(err => {
    console.error('User management failed:', err.code || err.message);
    process.exitCode = 1;
  });
}
