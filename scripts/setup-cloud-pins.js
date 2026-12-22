'use strict';
// Run with server credentials loaded into the environment. Never prints PIN values to stdout.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomInt, randomBytes, randomUUID } = require('node:crypto');
const envConfig = require('../src/server/env-config');
const { hashPin } = require('../src/server/pin-auth');
const { createPool } = require('../src/server/mysql-store');

async function main() {
  envConfig.loadDefaultEnv();
  const env = envConfig.normalizeEnv();
  const at = process.argv.indexOf('--count');
  const count = at < 0 ? 3 : Number(process.argv[at + 1]);
  const makeFirstAdmin = process.argv.includes('--admin');
  if (!Number.isInteger(count) || count < 1 || count > 10) {
    throw new Error('Use --count between 1 and 10');
  }

  const pool = createPool(env);
  let conn;
  try {
    const [existingRows] = await pool.query('SELECT COUNT(*) AS count FROM pin_keys WHERE enabled = 1');
    if (Number(existingRows[0].count) + count > 20) {
      throw new Error('At most 20 active PINs. Disable unused keys first.');
    }

    const values = new Set();
    while (values.size < count) values.add(String(randomInt(1000000000, 10000000000)));
    const keys = await Promise.all(
      [...values].map(async (pin, i) => ({
        id: 'pin-' + randomUUID(),
        label: makeFirstAdmin && i === 0 ? 'Admin PIN' : 'PIN ' + (i + 1),
        role: makeFirstAdmin && i === 0 ? 'admin' : 'user',
        pin,
        hash: await hashPin(pin)
      }))
    );

    const directory = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.patchpanel'), 'pins');
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = path.join(directory, 'PatchPanel-PINs-' + stamp + '.json');
    const textFile = file.replace(/\.json$/, '.txt');
    const site = env.APP_URL || 'https://phachpanel.smarttechllc.am';
    const record = {
      site,
      activated: false,
      createdAt: new Date().toISOString(),
      keys: keys.map(({ id, label, role, pin }) => ({ id, label, role, pin }))
    };
    fs.writeFileSync(file, JSON.stringify(record, null, 2), { flag: 'wx', mode: 0o600 });

    conn = await pool.getConnection();
    await conn.beginTransaction();
    const secret =
      env.SESSION_SECRET && env.SESSION_SECRET.length >= 32
        ? env.SESSION_SECRET
        : randomBytes(32).toString('hex');
    await conn.query('INSERT IGNORE INTO pin_session_config(singleton, secret) VALUES(1, ?)', [secret]);
    await conn.query('SELECT singleton FROM pin_session_config WHERE singleton = 1 FOR UPDATE');

    const [checkRows] = await conn.query('SELECT COUNT(*) AS count FROM pin_keys WHERE enabled = 1');
    if (Number(checkRows[0].count) + count > 20) throw new Error('Too many active PINs');

    const [companies] = await conn.query('SELECT id FROM companies');
    for (const key of keys) {
      await conn.query('INSERT INTO pin_keys(id, label, pin_hash, role, enabled) VALUES(?, ?, ?, ?, 1)', [
        key.id,
        key.label,
        key.hash,
        key.role
      ]);
      if (key.role === 'user') {
        for (const c of companies) {
          await conn.query('INSERT IGNORE INTO pin_company_access(pin_id, company_id) VALUES(?, ?)', [key.id, c.id]);
        }
      }
    }
    await conn.commit();

    record.activated = true;
    fs.writeFileSync(file, JSON.stringify(record, null, 2), { mode: 0o600 });
    fs.writeFileSync(
      textFile,
      `Patch Panel — MySQL Team PINs\n\n${site}\n\n` +
        keys.map(x => `${x.label} (${x.role}): ${x.pin}\nID: ${x.id}`).join('\n\n') +
        '\n\nKeep this file private. Never commit PIN files to Git.\n',
      { flag: 'wx', mode: 0o600 }
    );
    console.log('MySQL PINs activated: ' + count + '\nPrivate codes: ' + textFile + '\nPrivate record: ' + file);
  } catch (error) {
    if (conn) await conn.rollback().catch(() => {});
    throw error;
  } finally {
    conn?.release();
    await pool.end();
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error('PIN setup failed:', error.code || error.message);
    process.exitCode = 1;
  });
}
