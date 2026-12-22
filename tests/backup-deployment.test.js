'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { verify, e2e } = require('../scripts/apply-backup-migration');

function poolMock({ tableCount = 4, secondLock = false, connectError = false } = {}) {
  const clients = [];
  return {
    clients,
    async query(sql) {
      if (sql.includes('information_schema.tables')) {
        return [Array.from({ length: tableCount }, (_, i) => ({ table_name: 't' + i }))];
      }
      return [[]];
    },
    async getConnection() {
      if (connectError && clients.length) throw new Error('Connection failed');
      const index = clients.length;
      const client = {
        commands: [],
        released: false,
        async query(sql) {
          this.commands.push(sql);
          if (sql.includes('GET_LOCK')) return [[{ acquired: index === 0 || secondLock ? 1 : 0 }]];
          if (sql.includes('RELEASE_LOCK')) return [[{ released: 1 }]];
          if (sql.includes('INSERT INTO automatic_backups')) return [{ insertId: 42 }];
          return [[]];
        },
        async beginTransaction() {
          this.commands.push('BEGIN');
        },
        async commit() {
          this.commands.push('COMMIT');
        },
        async rollback() {
          this.commands.push('ROLLBACK');
        },
        release() {
          this.released = true;
        }
      };
      clients.push(client);
      return client;
    }
  };
}

test('MySQL backup verification checks tables and GET_LOCK exclusion, releasing both connections', async () => {
  const pool = poolMock();
  assert.deepEqual(await verify(pool), { tables: true, advisoryLock: true });
  assert.ok(pool.clients.every(c => c.released));
  assert.ok(pool.clients[0].commands.some(c => c.includes('RELEASE_LOCK')));

  await assert.rejects(verify(poolMock({ tableCount: 2 })), /verification failed/);
  const broken = poolMock({ secondLock: true });
  await assert.rejects(verify(broken), /contention/);
  assert.ok(broken.clients.every(c => c.released));

  const disconnected = poolMock({ connectError: true });
  await assert.rejects(verify(disconnected), /Connection/);
  assert.ok(disconnected.clients[0].released);
});

test('E2E backup verification refuses missing credentials and checks newly created snapshot in API list', async t => {
  const pool = poolMock();
  await assert.rejects(e2e(pool, {}), /CLOUD_VERIFY/);
  await assert.rejects(e2e(pool, { CLOUD_VERIFY_URL: 'http://example.test', CLOUD_VERIFY_COOKIE: 'secret' }), /HTTPS/);

  const env = {
    CLOUD_VERIFY_URL: 'https://phachpanel.smarttechllc.am',
    CLOUD_VERIFY_COOKIE: 'secret',
    CLOUD_VERIFY_SPACE: 'account',
    CLOUD_VERIFY_COMPANY: 'own'
  };
  let listed = true;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.searchParams.get('space'), 'account');
    assert.equal(url.searchParams.get('company'), 'own');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Cookie, 'secret');
    return {
      ok: true,
      json: async () => (url.pathname.endsWith('status') ? { enabled: true, healthy: true } : listed ? [{ id: '42' }] : [])
    };
  });
  assert.deepEqual(await e2e(poolMock(), env), { snapshotCreated: true, statusHealthy: true, snapshotListed: true });
  listed = false;
  await assert.rejects(e2e(poolMock(), env), /missing/);
});
