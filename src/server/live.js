'use strict';

function createPresence(pool, { now = () => Date.now() } = {}) {
  const memory = new Map();
  const key = (scope, actor, client) => JSON.stringify([scope, actor, client]);

  return {
    async touch(scope, actor, client) {
      if (pool) {
        await pool.query(
          'INSERT INTO live_presence(scope, actor_id, client_id, seen_at) VALUES(?, ?, ?, UTC_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE seen_at = UTC_TIMESTAMP(3)',
          [scope, actor, client]
        );
        return;
      }
      memory.set(key(scope, actor, client), { scope, actor, at: now() });
    },

    async leave(scope, actor, client) {
      if (pool) {
        await pool.query('DELETE FROM live_presence WHERE scope = ? AND actor_id = ? AND client_id = ?', [
          scope,
          actor,
          client
        ]);
      } else {
        memory.delete(key(scope, actor, client));
      }
    },

    async count(scope) {
      if (pool) {
        const [rows] = await pool.query(
          'SELECT COUNT(DISTINCT actor_id) AS total FROM live_presence WHERE scope = ? AND seen_at > DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 30 SECOND)',
          [scope]
        );
        return Number(rows[0]?.total || 0);
      }
      for (const [id, row] of memory) if (row.at <= now() - 30000) memory.delete(id);
      return new Set([...memory.values()].filter(x => x.scope === scope).map(x => x.actor)).size;
    },

    async users(scope) {
      if (!pool) {
        return [...new Set([...memory.values()].filter(x => x.scope === scope && x.at > now() - 30000).map(x => x.actor))].map(
          id => ({ id, name: id })
        );
      }
      const [rows] = await pool.query(
        `SELECT DISTINCT
           p.actor_id AS id,
           COALESCE(
             k.label,
             NULLIF(u.full_name, ''),
             NULLIF(u.username, ''),
             u.email,
             NULLIF(a.full_name, ''),
             NULLIF(a.username, ''),
             a.email,
             p.actor_id
           ) AS name
         FROM live_presence p
         LEFT JOIN pin_keys k ON p.actor_id = CONCAT('pin:', k.id)
         LEFT JOIN users u ON p.actor_id = CONCAT('account:', u.id)
         LEFT JOIN personal_accounts a ON p.actor_id = CONCAT('account:', a.user_id)
         WHERE p.scope = ? AND p.seen_at > DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 30 SECOND)
         ORDER BY name`,
        [scope]
      );
      return rows;
    },

    async activeOther(scope, actor, client) {
      if (pool) {
        const [rows] = await pool.query(
          'SELECT EXISTS(SELECT 1 FROM live_presence WHERE scope = ? AND actor_id = ? AND client_id <> ? AND seen_at > DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 30 SECOND)) AS active',
          [scope, actor, client]
        );
        return Boolean(Number(rows[0]?.active));
      }
      return [...memory.entries()].some(
        ([id, x]) => x.scope === scope && x.actor === actor && id !== key(scope, actor, client) && x.at > now() - 30000
      );
    },

    async prune() {
      if (pool) {
        await pool.query('DELETE FROM live_presence WHERE seen_at < DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 2 MINUTE)');
      }
    }
  };
}

async function streamLive(req, res, { presence, scope, actor, client, store, duration = 25000, interval = 1000 }) {
  await presence.prune();
  await presence.touch(scope, actor, client);
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store, no-transform',
    'X-Accel-Buffering': 'no'
  });
  res.write('retry: 1000\n\n');
  res.flushHeaders?.();
  let stopped = false;
  let timer;
  let previous = '';
  let heartbeat = 0;
  const finish = () => {
    stopped = true;
    clearTimeout(timer);
    clearTimeout(deadline);
  };
  const deadline = setTimeout(() => {
    finish();
    res.end();
  }, duration);
  res.once('close', finish);

  async function tick() {
    if (stopped) return;
    try {
      if (Date.now() - heartbeat >= 10000) {
        await presence.touch(scope, actor, client);
        heartbeat = Date.now();
      }
      const [companies, users] = await Promise.all([store.list(), presence.users(scope)]);
      const online = users.length;
      if (stopped) return;
      const payload = JSON.stringify({ companies, online, users });
      if (payload !== previous) {
        res.write('data: ' + payload + '\n\n');
        previous = payload;
      } else {
        res.write(': ping\n\n');
      }
    } catch {
      finish();
      res.end();
      return;
    }
    if (!stopped) timer = setTimeout(tick, interval);
  }
  await tick();
}

module.exports = { createPresence, streamLive };
