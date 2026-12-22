'use strict';
const { createHash } = require('node:crypto');
const ready = new WeakMap();

function securityStore(store) {
  const { pool, db } = store;

  async function ensure() {
    const key = pool || db;
    if (!key) throw new Error('Persistent security storage required');
    if (!ready.has(key)) {
      const setup = pool
        ? Promise.resolve()
            .then(() =>
              pool.query(`CREATE TABLE IF NOT EXISTS active_pin_sessions (
                namespace VARCHAR(64) NOT NULL,
                actor VARCHAR(128) NOT NULL,
                digest TEXT NOT NULL,
                updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
                PRIMARY KEY (namespace, actor)
              ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci ROW_FORMAT=DYNAMIC`)
            )
            .then(() =>
              pool.query(`CREATE TABLE IF NOT EXISTS audit_log (
                id BIGINT AUTO_INCREMENT PRIMARY KEY,
                created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
                space ENUM('shared', 'account') NOT NULL,
                owner VARCHAR(128) NOT NULL DEFAULT '',
                actor VARCHAR(200) NOT NULL,
                ip VARCHAR(100) NOT NULL DEFAULT '',
                action VARCHAR(100) NOT NULL,
                target VARCHAR(200) NOT NULL DEFAULT '',
                INDEX idx_audit_log_owner (space, owner, id)
              ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci ROW_FORMAT=DYNAMIC`)
            )
        : Promise.resolve().then(() =>
            db.exec(`CREATE TABLE IF NOT EXISTS active_pin_sessions(namespace TEXT NOT NULL,actor TEXT NOT NULL,digest TEXT NOT NULL,PRIMARY KEY(namespace,actor));
        CREATE TABLE IF NOT EXISTS audit_log(id INTEGER PRIMARY KEY AUTOINCREMENT,created_at TEXT NOT NULL,space TEXT NOT NULL,owner TEXT NOT NULL,actor TEXT NOT NULL,ip TEXT NOT NULL,action TEXT NOT NULL,target TEXT NOT NULL);`)
          );
      ready.set(
        key,
        setup.catch(error => {
          ready.delete(key);
          throw error;
        })
      );
    }
    await ready.get(key);
  }

  const digest = nonce => createHash('sha256').update(nonce).digest('hex');

  return {
    async claim(namespace, actor, nonce) {
      await ensure();
      const hash = digest(nonce);
      if (pool) {
        const [rows] = await pool.query(
          'SELECT digest FROM active_pin_sessions WHERE namespace = ? AND actor = ? LIMIT 1',
          [namespace, actor]
        );
        const current = rows[0]?.digest ? String(rows[0].digest).split(',').filter(Boolean) : [];
        const next = [...current.filter(h => h !== hash), hash].slice(-3).join(',');
        await pool.query(
          'INSERT INTO active_pin_sessions(namespace, actor, digest) VALUES(?, ?, ?) ON DUPLICATE KEY UPDATE digest = VALUES(digest)',
          [namespace, actor, next]
        );
      } else {
        const row = db
          .prepare('SELECT digest FROM active_pin_sessions WHERE namespace=? AND actor=?')
          .get(namespace, actor);
        const current = row?.digest ? row.digest.split(',').filter(Boolean) : [];
        const next = [...current.filter(h => h !== hash), hash].slice(-3).join(',');
        db.prepare(
          'INSERT INTO active_pin_sessions VALUES(?,?,?) ON CONFLICT(namespace,actor) DO UPDATE SET digest=excluded.digest'
        ).run(namespace, actor, next);
      }
    },

    async valid(namespace, actor, nonce) {
      if (typeof nonce !== 'string' || !nonce) return false;
      await ensure();
      const hash = digest(nonce);
      if (pool) {
        const [rows] = await pool.query(
          "SELECT 1 FROM active_pin_sessions WHERE namespace = ? AND actor = ? AND CONCAT(',', digest, ',') LIKE CONCAT('%,', ?, ',%') LIMIT 1",
          [namespace, actor, hash]
        );
        return rows.length > 0;
      }
      return !!db
        .prepare(
          "SELECT 1 FROM active_pin_sessions WHERE namespace=? AND actor=? AND (','||digest||',' LIKE '%,'||?||',%')"
        )
        .get(namespace, actor, hash);
    },

    async append({ space, owner = '', actor, ip = '', action, target = '' }) {
      await ensure();
      const now = new Date();
      if (pool) {
        await pool.query(
          'INSERT INTO audit_log(created_at, space, owner, actor, ip, action, target) VALUES(?, ?, ?, ?, ?, ?, ?)',
          [
            now,
            space,
            String(owner).slice(0, 128),
            String(actor).slice(0, 200),
            String(ip).slice(0, 100),
            String(action).slice(0, 100),
            String(target).slice(0, 200)
          ]
        );
      } else {
        db.prepare(
          'INSERT INTO audit_log(created_at,space,owner,actor,ip,action,target) VALUES(?,?,?,?,?,?,?)'
        ).run(
          now.toISOString(),
          space,
          String(owner).slice(0, 128),
          String(actor).slice(0, 200),
          String(ip).slice(0, 100),
          String(action).slice(0, 100),
          String(target).slice(0, 200)
        );
      }
    },

    async list(space, owner = '', before = Number.MAX_SAFE_INTEGER) {
      await ensure();
      const cursor = Number(before);
      if (!Number.isSafeInteger(cursor) || cursor < 1) throw new Error('Invalid audit cursor');
      if (pool) {
        const [rows] = await pool.query(
          'SELECT id, created_at, space, owner, actor, ip, action, target FROM audit_log WHERE space = ? AND owner = ? AND id < ? ORDER BY id DESC LIMIT 100',
          [space, owner, cursor]
        );
        return rows.map(r => ({
          ...r,
          id: Number(r.id),
          created_at: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at
        }));
      }
      return db
        .prepare('SELECT * FROM audit_log WHERE space=? AND owner=? AND id<? ORDER BY id DESC LIMIT 100')
        .all(space, owner, cursor);
    }
  };
}

module.exports = { securityStore };
