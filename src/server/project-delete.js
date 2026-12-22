'use strict';
const { parseJson } = require('./mysql-store');

function verify(current, revision, name) {
  const error = (message, status) => {
    const e = new Error(message);
    e.status = status;
    throw e;
  };
  if (!current) error('Նախագիծը չի գտնվել', 404);
  if (current.revision !== revision) error('Նախագիծը փոխվել է։ Թարմացրեք էջը և կրկին փորձեք։', 409);
  if (!name || name !== current.state.company) error('Հաստատման համար գրեք նախագծի ճշգրիտ անվանումը։', 400);
}

async function removeMysql(pool, owner, id, revision, name) {
  const conn = await pool.getConnection();
  const personal = owner !== null;
  const table = personal ? 'personal_companies' : 'companies';
  const history = personal ? 'personal_history' : 'company_history';
  const params = personal ? [id, owner] : [id];
  const where = personal ? 'id = ? AND user_id = ?' : 'id = ?';
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query(`SELECT revision, body FROM ${table} WHERE ${where} FOR UPDATE`, params);
    const row = rows[0];
    verify(row && { revision: Number(row.revision), state: parseJson(row.body) }, revision, name);
    await conn.query('DELETE FROM view_links WHERE scope = ? AND company_id = ?', [
      personal ? 'personal:account:' + owner : 'team',
      id
    ]);
    await conn.query(`DELETE FROM ${history} WHERE company_id = ?${personal ? ' AND user_id = ?' : ''}`, params);
    await conn.query(`DELETE FROM ${table} WHERE ${where}`, params);
    await conn.commit();
    return { ok: true };
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
}

function removeLocal(db, read, id, revision, name) {
  db.exec('BEGIN IMMEDIATE');
  try {
    verify(read(id), revision, name);
    db.prepare("DELETE FROM view_links WHERE scope='team' AND company_id=?").run(id);
    db.prepare('DELETE FROM company_history WHERE company_id=?').run(id);
    db.prepare('DELETE FROM companies WHERE id=?').run(id);
    db.exec('COMMIT');
    return { ok: true };
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

module.exports = { verify, removeMysql, removeLocal };
