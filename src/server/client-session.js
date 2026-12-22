'use strict';
const { allowedOrigins, isSecureRequest } = require('./env-config');

// Only expire this browser's cookies. Never touch accounts, PINs, files or databases.
function clearClientSession(req, res) {
  if (new URL(req.url, 'http://localhost').pathname !== '/api/auth/reset-device') return false;
  const origin = req.headers.origin;
  const allowed = allowedOrigins(req);
  const forbidden = req.headers['sec-fetch-site'] === 'cross-site' || (origin && !allowed.has(origin));
  const status =
    req.method !== 'POST' ? 405 : forbidden ? 403 : !req.headers['content-type']?.startsWith('application/json') ? 415 : 200;
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  if (status === 200) {
    const secure = isSecureRequest(req) || origin?.startsWith('https:');
    const names = [
      'rackmap_session',
      'mypatch_session',
      'rackmap_pin',
      'mypatch_recovery',
      'rackmap_access',
      'rackmap_refresh',
      'mypatch_access',
      'mypatch_refresh'
    ];
    headers['Set-Cookie'] = names.map(
      name => `${name}=; Path=/api; HttpOnly; ${secure ? 'Secure; ' : ''}SameSite=Lax; Max-Age=0`
    );
    headers['Set-Cookie'].push(`mypatch_workspace=; Path=/; ${secure ? 'Secure; ' : ''}SameSite=Lax; Max-Age=0`);
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify({ ok: status === 200 }));
  return true;
}

module.exports = { clearClientSession };
