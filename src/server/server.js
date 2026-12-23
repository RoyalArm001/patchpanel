'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID, createHash, createHmac, timingSafeEqual } = require('node:crypto');
const { spawn } = require('node:child_process');
const { root, publicFiles } = require('./public-files');
const Domain = require('../shared/domain');
const ExcelJS = require('exceljs');
const PDFDocument = require('pdfkit');
const envConfig = require('./env-config');

const columns = [
  ['floor', 'Հարկ'],
  ['rack', 'Ռաք'],
  ['device', 'Սարք'],
  ['port', 'Պորտ'],
  ['switchName', 'Սվիչ'],
  ['switchPort', 'Սվիչի պորտ'],
  ['status', 'Վիճակ'],
  ['cable', 'Մալուխ'],
  ['destination', 'Նպատակակետի հարկ'],
  ['room', 'Սենյակ'],
  ['door', 'Դուռ'],
  ['side', 'Կողմ'],
  ['connection', 'Կապ'],
  ['notes', 'Նշումներ'],
  ['service', 'Նշանակություն'],
  ['vlan', 'VLAN']
];

const exportValue = (r, k, state, tr = x => x) =>
  k === 'status' ? Domain.statusLabel(state, r[k], tr) : k === 'service' ? Domain.serviceLabel(state, r[k], tr) : r[k];

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function createApp(options = {}) {
  const env = envConfig.normalizeEnv(options.env || process.env);
  const cloud = options.cloud ?? envConfig.isCloudStorage(env);
  const maxStateBytes = cloud
    ? Math.max(1024 * 1024, Math.min(24 * 1024 * 1024, Number(env.MAX_STATE_BYTES) || 16 * 1024 * 1024))
    : 24 * 1024 * 1024;
  const mysqlReady = !cloud || Boolean(options.store) || envConfig.isMysqlConfigured(env);
  const store =
    options.store ||
    (cloud
      ? mysqlReady
        ? require('./mysql-store').openMysqlStore({ env })
        : {
            cloud: true,
            engine: 'mysql',
            unconfigured: true,
            directory: 'MySQL',
            database: 'MySQL (not configured)',
            backups: '',
            ping: async () => ({ ok: false, notConfigured: true }),
            list: async () => [],
            read: async () => null,
            pinEnabled: async () => false,
            pinAttempt: async () => 1,
            pinReset: async () => {},
            close() {}
          }
      : require('./local-repository').openLocalRepository(options));

  const viewLinks = require('./view-links').createViewLinks(store);
  const security = require('./security-store').securityStore(store);
  const pinModule = require('./pin-auth');
  const secureCookies = options.secure ?? (cloud && env.APP_URL.startsWith('https://'));

  const configuredPinAuth = pinModule.createPinAuth(store, { env, secure: secureCookies });
  const databasePinAuth =
    cloud && store.pinConfiguration
      ? pinModule.createDatabasePinAuth(store, { env, secure: secureCookies })
      : null;

  const pinAuth =
    configuredPinAuth || databasePinAuth
      ? {
          enabled: async () =>
            !!(await configuredPinAuth?.enabled?.()) || !!(await databasePinAuth?.enabled?.()),
          authenticate: async (req, res) =>
            (await configuredPinAuth?.authenticate(req, res)) || (await databasePinAuth?.authenticate(req, res)),
          login: async (req, res, pin) =>
            (await configuredPinAuth?.login(req, res, pin)) || (await databasePinAuth?.login(req, res, pin)),
          clear: res => {
            configuredPinAuth?.clear(res);
            databasePinAuth?.clear(res);
          }
        }
      : null;

  const passwordAuth = require('./password-auth');
  const accountAuth =
    options.auth ||
    (cloud && store.pool
      ? passwordAuth.createUserAuth(store, { env, namespace: 'team', cookiePrefix: 'rackmap', secure: secureCookies })
      : null);
  const personalAuth =
    options.personalAuth ||
    (cloud && !options.auth && store.pool
      ? passwordAuth.createUserAuth(store, { env, namespace: 'personal', cookiePrefix: 'mypatch', secure: secureCookies })
      : null);
  const accounts =
    options.accounts ||
    (cloud && store.pool ? require('./account-store').createAccounts(store, { env, secure: secureCookies }) : null);

  const authRequired = cloud || !!pinAuth;
  const auth = authRequired
    ? {
        authenticate: async (req, res) =>
          (await pinAuth?.authenticate(req, res)) || (await accountAuth?.authenticate(req, res)),
        login: async (res, identifier, password, req) => accountAuth?.login(res, identifier, password, req),
        logout: async (req, res) => {
          if (accountAuth?.logout) await accountAuth.logout(req, res);
          else accountAuth?.clear(res, req);
          pinAuth?.clear(res);
        },
        clear: (res, req) => {
          accountAuth?.clear(res, req);
          pinAuth?.clear(res);
        }
      }
    : null;

  const readBody = async req => {
    if (req.body !== undefined) {
      const raw =
        typeof req.body === 'string'
          ? req.body
          : Buffer.isBuffer(req.body)
            ? req.body.toString('utf8')
            : JSON.stringify(req.body);
      if (Buffer.byteLength(raw) > maxStateBytes) {
        const e = new Error('Հարցումը չափազանց մեծ է');
        e.code = 413;
        throw e;
      }
      return JSON.parse(raw);
    }
    let size = 0;
    const parts = [];
    for await (const part of req) {
      size += part.length;
      if (size > maxStateBytes) {
        const e = new Error(
          `Տվյալները գերազանցում են ${Math.round(maxStateBytes / (1024 * 1024))} ՄԲ սահմանը։ Նվազեցրեք լուսանկարների չափը։`
        );
        e.code = 413;
        throw e;
      }
      parts.push(part);
    }
    return JSON.parse(Buffer.concat(parts).toString());
  };

  const { createPresence, streamLive } = require('./live');
  const presence = createPresence(store.pool);

  const json = async (res, code, data) => {
    if (code >= 200 && code < 300 && res.auditContext?.action) {
      try {
        const entry = { ...res.auditContext };
        if (data?.user?.id) entry.actor = (data.user.method === 'pin' ? 'pin:' : 'account:') + data.user.id;
        if (res.auditTarget) entry.target = res.auditTarget;
        else if (entry.action === 'pin.create' && data?.id) entry.target = data.id;
        await security.append(entry);
      } catch (error) {
        console.error('Audit write failed:', error.code || error.name);
        code = 500;
        data = { error: 'Action completed, but audit recording failed. Refresh before retrying.' };
      }
    }
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
  };

  const isTeamAdmin = async user => {
    if (!user) return false;
    if (user.method === 'pin') return (await store.pinRole?.(user.id)) === 'admin';
    return user.role === 'admin';
  };

  const server = http.createServer(async (req, res) => {
    if (require('./editor-isolation').blockEditorApi(req, res)) return;
    if (require('./client-session').clearClientSession(req, res)) return;

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
    );
    if (env.NODE_ENV === 'production' && envConfig.isSecureRequest(req, env)) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    try {
      const url = new URL(req.url, 'http://localhost');
      if (env.APP_BASE_PATH && (url.pathname === env.APP_BASE_PATH || url.pathname.startsWith(env.APP_BASE_PATH + '/'))) {
        url.pathname = url.pathname.slice(env.APP_BASE_PATH.length) || '/';
      }
      const clientIp = envConfig.getClientIp(req, env);
      const auditActions = {
        'POST /api/backup/restore': 'backup.restore',
        'POST /api/account/pin/new': 'pin.rotate',
        'POST /api/account/password': 'password.change',
        'POST /api/account/sessions/revoke-others': 'account.sessions_revoke',
        'POST /api/pins': 'pin.create',
        'PUT /api/pins': 'pin.update',
        'DELETE /api/pins': 'pin.delete',
        'POST /api/users': 'user.create',
        'PUT /api/users': 'user.update',
        'POST /api/admin/users': 'admin.user.create',
        'PUT /api/admin/users': 'admin.user.update',
        'POST /api/admin/users/password': 'admin.user.password_reset',
        'DELETE /api/admin/users/sessions': 'admin.user.sessions_revoke',
        'POST /api/admin/git/update': 'admin.git.update',
        'POST /api/admin/git/webhook-secret': 'admin.git.webhook_rotate',
        'POST /api/admin/git/cron': 'admin.git.cron_install',
        'POST /api/companies': 'company.create',
        'PUT /api/state': 'project.update',
        'POST /api/auth/pin': 'pin.login',
        'POST /api/auth/login': 'account.login',
        'POST /api/account/recover': 'pin.login'
      };
      res.auditContext = {
        space: 'shared',
        owner: '',
        actor: 'local',
        ip: clientIp,
        action: auditActions[req.method + ' ' + url.pathname],
        target: url.searchParams.get('company') || 'default'
      };

      const lang = ['en', 'ru'].includes(url.searchParams.get('lang')) ? url.searchParams.get('lang') : 'hy';
      const tr = require('../shared/i18n').forLanguage(lang);

      if (url.pathname.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');

      // Secure health-check endpoint for cPanel / Passenger / uptime monitors
      if (url.pathname === '/api/health' && (req.method === 'GET' || req.method === 'HEAD')) {
        res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
        const started = Date.now();
        let dbOk = true;
        let schemaVersion = null;
        let notConfigured = false;
        try {
          if (typeof store.ping === 'function') {
            const pingResult = await store.ping();
            dbOk = Boolean(pingResult?.ok);
            schemaVersion = pingResult?.schemaVersion ?? null;
            notConfigured = Boolean(pingResult?.notConfigured);
          } else if (store.pool) {
            await store.pool.query('SELECT 1');
          } else if (store.db) {
            store.db.prepare('SELECT 1').get();
          }
        } catch {
          dbOk = false;
        }
        const cfgCheck = cloud && !options.store ? envConfig.publicConfig(env) : null;
        const payload = {
          status: dbOk ? 'ok' : 'degraded',
          service: 'patchpanel',
          storage: store.engine || (cloud ? 'mysql' : 'sqlite'),
          database: dbOk ? 'connected' : notConfigured ? 'not_configured' : 'unreachable',
          ...(notConfigured && cfgCheck?.missing?.length ? { missing: cfgCheck.missing } : {}),
          ...(schemaVersion !== null ? { schemaVersion } : {}),
          latencyMs: Date.now() - started,
          uptimeSeconds: Math.floor(process.uptime()),
          timestamp: new Date().toISOString()
        };
        const bearer = String(req.headers.authorization || '').replace(/^Bearer /i, '').trim();
        if (env.HEALTH_TOKEN && safeEqual(bearer, env.HEALTH_TOKEN)) {
          payload.nodeVersion = process.version;
          payload.memoryMB = Math.round(process.memoryUsage().rss / (1024 * 1024));
          if (cloud && store.pool && dbOk) {
            try {
              const bk = await require('./cloud-backups').backupStatus(store.pool);
              payload.backup = { enabled: bk.enabled, healthy: bk.healthy, last_backup: bk.last_backup };
            } catch {
              payload.backup = { enabled: false, healthy: false };
            }
          }
        }
        const statusCode = dbOk ? 200 : 503;
        if (req.method === 'HEAD') {
          res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
          return res.end();
        }
        res.auditContext.action = undefined;
        return json(res, statusCode, payload);
      }

      if (url.pathname === '/api/deploy/webhook') {
        res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
        res.auditContext.action = undefined;
        const webhookSecret = process.env.DEPLOY_WEBHOOK_SECRET || env.DEPLOY_WEBHOOK_SECRET || '';
        const deployBranch = process.env.DEPLOY_BRANCH || env.DEPLOY_BRANCH || 'main';
        if (!webhookSecret || webhookSecret.length < 32) {
          return json(res, 404, { error: 'Not found' });
        }
        if (req.method !== 'POST') {
          return json(res, 405, { error: 'Method not allowed' });
        }
        const maxWebhookBytes = 1024 * 1024;
        let rawBuf;
        if (req.body !== undefined) {
          rawBuf = Buffer.isBuffer(req.body)
            ? req.body
            : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body), 'utf8');
          if (rawBuf.length > maxWebhookBytes) {
            return json(res, 413, { error: 'Payload too large' });
          }
        } else {
          let total = 0;
          const chunks = [];
          for await (const chunk of req) {
            total += chunk.length;
            if (total > maxWebhookBytes) {
              return json(res, 413, { error: 'Payload too large' });
            }
            chunks.push(chunk);
          }
          rawBuf = Buffer.concat(chunks);
        }
        const providedSig = String(req.headers['x-hub-signature-256'] || '');
        const expectedSig =
          'sha256=' + createHmac('sha256', webhookSecret).update(rawBuf).digest('hex');
        if (!safeEqual(providedSig, expectedSig)) {
          return json(res, 401, { error: 'Invalid signature' });
        }
        let payload;
        try {
          payload = rawBuf.length ? JSON.parse(rawBuf.toString('utf8')) : {};
        } catch {
          return json(res, 400, { error: 'Invalid JSON' });
        }
        const ghEvent = String(req.headers['x-github-event'] || 'push').toLowerCase();
        if (ghEvent === 'ping') {
          return json(res, 200, { ok: true, event: 'ping' });
        }
        if (ghEvent !== 'push') {
          return json(res, 200, { ok: true, ignored: true, event: ghEvent });
        }
        const branch = deployBranch;
        const targetRef = 'refs/heads/' + branch;
        if (payload.ref && payload.ref !== targetRef) {
          return json(res, 200, { ok: true, ignored: true, ref: payload.ref });
        }
        if (typeof options.onDeployWebhook === 'function') {
          await options.onDeployWebhook({ branch, ref: payload.ref || targetRef });
        } else {
          const child = spawn('/bin/bash', [path.join(root, 'scripts', 'cpanel-autoupdate.sh')], {
            cwd: root,
            detached: true,
            stdio: 'ignore',
            env: { ...process.env, DEPLOY_BRANCH: branch }
          });
          child.unref();
        }
        return json(res, 202, { ok: true, queued: true, branch });
      }

      if (url.pathname === '/asset-manifest.json' && req.method === 'GET') {
        return json(res, 200, require('./asset-manifest').assetManifest());
      }

      if (url.pathname === '/api/config') {
        const cfg = cloud && !options.store ? envConfig.publicConfig(env) : null;
        const pinReady = !!pinAuth && (await pinAuth.enabled());
        return json(res, 200, {
          cloud,
          storage: store.engine || (cloud ? 'mysql' : 'sqlite'),
          authRequired,
          pinEnabled: pinReady,
          accountEnabled: !!accountAuth,
          personalAccountEnabled: !!accounts && !!personalAuth,
          maxStateBytes,
          setupRequired: Boolean(cfg?.setupRequired),
          missing: cfg ? cfg.missing : []
        });
      }

      if (url.pathname.startsWith('/api/shared/')) {
        res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
        res.setHeader('Referrer-Policy', 'no-referrer');
        if (req.method !== 'GET') return json(res, 405, { error: tr('Միայն դիտում') });
        const token = url.pathname.slice('/api/shared/'.length);
        if (!/^[a-f0-9]{64}$/.test(token)) {
          return json(res, 404, { error: tr('Հղումը չի գտնվել կամ այլևս հասանելի չէ') });
        }
        const pdf = await viewLinks.get(token);
        if (!pdf) return json(res, 404, { error: tr('Հղումը չի գտնվել կամ այլևս հասանելի չէ') });
        res.writeHead(200, {
          'Content-Type': 'application/pdf',
          'Content-Disposition': 'inline; filename="MyPatch-shared.pdf"',
          'Cache-Control': 'private, no-store'
        });
        return res.end(pdf);
      }

      let requestStore = store;
      let actorId = '';
      let currentUser = null;
      let pinCompanyIds = null;
      const accountSpace = url.searchParams.get('space') === 'account' || url.pathname.startsWith('/api/account/');
      const checkOrigin = () => {
        if (!req.headers.origin) return true;
        return envConfig.allowedOrigins(req, env).has(req.headers.origin);
      };

      if (accountSpace && url.pathname.startsWith('/api/')) {
        if (!accounts || !personalAuth) {
          return json(res, 503, { code: 'ACCOUNT_UNAVAILABLE', error: tr('Անձնական cloud-ը հասանելի չէ') });
        }
        if (['POST', 'PUT', 'DELETE'].includes(req.method)) {
          if (!checkOrigin()) return json(res, 403, { error: tr('Օտար էջից փոփոխությունն արգելված է') });
          if (!req.headers['content-type']?.startsWith('application/json')) {
            return json(res, 415, { error: tr('Պահանջվում է JSON') });
          }
        }
        if (req.method === 'POST' && ['/api/account/login', '/api/account/signup', '/api/account/recover'].includes(url.pathname)) {
          const rateKey = createHash('sha256').update('account-auth:' + clientIp).digest('hex');
          if ((await store.pinAttempt(rateKey)) > 10) {
            res.setHeader('Retry-After', '900');
            return json(res, 429, { error: tr('Շատ փորձեր։ Կրկին փորձեք 15 րոպեից։') });
          }
          const body = await readBody(req);
          if (url.pathname.endsWith('/recover')) {
            personalAuth.clear(res, req);
            const pin = typeof body.pin === 'string' ? body.pin.trim() : body.pin;
            const user = await accounts.login(req, res, body.email || null, pin);
            if (user && !user.limited) {
              Object.assign(res.auditContext, { space: 'account', owner: user.id, actor: 'account:' + user.id });
              await store.pinReset(rateKey);
            }
            if (user?.limited) return json(res, 429, { error: tr('Շատ փորձեր։ Կրկին փորձեք 15 րոպեից։') });
            return user ? json(res, 200, { user }) : json(res, 401, { error: tr('Անձնական PIN-ը սխալ է') });
          }
          const identifier = typeof (body.email || body.username) === 'string' ? (body.email || body.username).trim() : '';
          const loginEmail = url.pathname.endsWith('/signup')
            ? typeof body.email === 'string'
              ? body.email.trim()
              : body.email
            : (await accounts.emailForLogin(identifier)) || identifier;
          const result = url.pathname.endsWith('/signup')
            ? await personalAuth.signup(
                res,
                typeof body.email === 'string' ? body.email.trim() : body.email,
                body.password,
                {
                  fullName: [body.firstName, body.lastName].filter(Boolean).join(' ').trim(),
                  phone: body.phone,
                  username: typeof body.username === 'string' ? body.username.trim() : body.username
                },
                req
              )
            : { user: await personalAuth.login(res, loginEmail, body.password, req) };
          if (result?.confirmationRequired) {
            await store.pinReset(rateKey);
            return json(res, 200, result);
          }
          if (!result?.user) {
            return json(res, 400, {
              error: tr('Մուտքը կամ գրանցումը չհաջողվեց։ Ստուգեք տվյալները։')
            });
          }
          await store.pinReset(rateKey);
          accounts.clear(res, req);
          return json(res, 200, { user: result.user, pin: await accounts.provision(result.user) });
        }
        if (req.method === 'POST' && url.pathname === '/api/auth/logout') {
          if (personalAuth.logout) await personalAuth.logout(req, res);
          else personalAuth.clear(res, req);
          accounts.clear(res, req);
          return json(res, 200, { ok: true });
        }
        const isSelfServiceTeam =
          url.searchParams.get('space') === 'team' &&
          ['/api/account/security', '/api/account/password', '/api/account/sessions/revoke-others'].includes(url.pathname);
        const user =
          (isSelfServiceTeam ? await accountAuth?.authenticate(req, res) : null) ||
          (await personalAuth.authenticate(req, res)) ||
          (await accounts.authenticate(req, res));
        if (!user) return json(res, 401, { error: tr('Մուտք գործեք ձեր անձնական հաշվով') });
        currentUser = user;
        if (url.pathname === '/api/auth/session') return json(res, 200, { user });
        if (req.method === 'POST' && url.pathname === '/api/account/pin/new') {
          Object.assign(res.auditContext, { space: 'account', owner: user.id, actor: 'account:' + user.id });
          return json(res, 200, { pin: await accounts.provision(user, true) });
        }
        if (req.method === 'GET' && url.pathname === '/api/account/security') {
          const adminService = require('./admin-service');
          return json(res, 200, await adminService.getUserSecurityInfo(store.pool, user.id, user.session_id || ''));
        }
        if (req.method === 'POST' && url.pathname === '/api/account/sessions/revoke-others') {
          const adminService = require('./admin-service');
          const result = await adminService.revokeUserSessions(store.pool, user.id, {
            exceptSessionId: user.session_id || ''
          });
          Object.assign(res.auditContext, {
            space: isSelfServiceTeam ? 'shared' : 'account',
            owner: isSelfServiceTeam ? '' : user.id,
            actor: 'account:' + user.id
          });
          res.auditTarget = user.id;
          return json(res, 200, { ok: true, ...result });
        }
        if (req.method === 'POST' && url.pathname === '/api/account/password') {
          const pwdHandler = isSelfServiceTeam ? accountAuth : personalAuth;
          if (user.method === 'recovery' || !pwdHandler?.changePassword) {
            return json(res, 403, { error: tr('Գաղտնաբառի փոփոխման համար մուտք գործեք գաղտնաբառով') });
          }
          const body = await readBody(req);
          const changed = await pwdHandler.changePassword(user.id, body.currentPassword, body.newPassword);
          if (!changed.ok) return json(res, 400, { error: tr(changed.error) });
          Object.assign(res.auditContext, {
            space: isSelfServiceTeam ? 'shared' : 'account',
            owner: isSelfServiceTeam ? '' : user.id,
            actor: 'account:' + user.id
          });
          return json(res, 200, { ok: true });
        }
        actorId = 'account:' + user.id;
        requestStore = accounts.scope(user.id);
        Object.assign(res.auditContext, { space: 'account', owner: user.id, actor: actorId });
      } else if (authRequired && url.pathname.startsWith('/api/')) {
        if (['POST', 'PUT', 'DELETE'].includes(req.method) && !checkOrigin()) {
          return json(res, 403, { error: tr('Օտար էջից փոփոխությունն արգելված է') });
        }
        if (url.pathname === '/api/auth/pin' && req.method === 'POST' && pinAuth) {
          if (!req.headers['content-type']?.startsWith('application/json')) {
            return json(res, 415, { error: tr('Պահանջվում է JSON') });
          }
          const body = await readBody(req);
          const pin = typeof body.pin === 'string' ? body.pin.trim() : body.pin;
          const user = await pinAuth.login(req, res, pin);
          if (user?.limited) {
            res.setHeader('Retry-After', '900');
            return json(res, 429, { error: tr('Շատ փորձեր։ Կրկին փորձեք 15 րոպեից։') });
          }
          return user ? json(res, 200, { user }) : json(res, 401, { error: tr('PIN կոդը սխալ է') });
        }
        if (url.pathname === '/api/auth/login' && req.method === 'POST') {
          if (!req.headers['content-type']?.startsWith('application/json')) {
            return json(res, 415, { error: tr('Պահանջվում է JSON') });
          }
          const rateKey = createHash('sha256').update('auth-login:' + clientIp).digest('hex');
          if ((await store.pinAttempt(rateKey)) > 10) {
            res.setHeader('Retry-After', '900');
            return json(res, 429, { error: tr('Շատ փորձեր։ Կրկին փորձեք 15 րոպեից։') });
          }
          const credentials = await readBody(req);
          const identifier = typeof (credentials.email || credentials.username) === 'string'
            ? (credentials.email || credentials.username).trim()
            : '';
          const user = await auth.login(res, identifier, credentials.password, req);
          if (user) await store.pinReset(rateKey);
          return user
            ? json(res, 200, { user })
            : json(res, 401, { error: tr('Մուտքը չհաջողվեց կամ RackMap-ի թույլտվությունը բացակայում է') });
        }
        if (url.pathname === '/api/auth/logout' && req.method === 'POST') {
          await auth.logout(req, res);
          return json(res, 200, { ok: true });
        }
        const user = await auth.authenticate(req, res);
        if (!user) return json(res, 401, { error: tr('Մուտք գործեք Իմ փաչ-ի ձեր հաշվով') });
        currentUser = user;
        actorId = (user.method === 'pin' ? 'pin:' : 'account:') + user.id;
        res.auditContext.actor = actorId;
        if (user.method === 'pin') {
          const access = await store.pinAccess?.(user.id);
          if (access?.role === 'user') pinCompanyIds = new Set(access.ids);
        }
        if (url.pathname === '/api/auth/session') return json(res, 200, { user });

        // Enforce read-only for viewer role in team workspace
        if (
          user.method === 'account' &&
          user.role === 'viewer' &&
          ['POST', 'PUT', 'DELETE'].includes(req.method) &&
          !['/api/live/leave', '/api/backup'].includes(url.pathname)
        ) {
          return json(res, 403, { error: tr('Միայն դիտում') });
        }

        if (url.pathname === '/api/pins') {
          if (!(await isTeamAdmin(user))) {
            return json(res, 403, { error: tr('PIN օգտատերերի կառավարումը հասանելի է միայն գլխավոր PIN-ին') });
          }
          if (req.method === 'GET') return json(res, 200, await store.pinUsers());
          if (!req.headers['content-type']?.startsWith('application/json')) {
            return json(res, 415, { error: tr('Պահանջվում է JSON') });
          }
          const body = await readBody(req);
          const label = typeof body.label === 'string' ? body.label.trim() : '';
          if (req.method === 'POST') {
            if (!label || label.length > 80) return json(res, 400, { error: tr('Գրեք օգտատիրոջ անունը') });
            if ((await store.pinUsers()).length >= 20) return json(res, 400, { error: tr('Առավելագույնը 20 PIN օգտատեր') });
            const pin = String(require('node:crypto').randomInt(1000000000, 10000000000));
            const id = 'pin-' + randomUUID();
            const hash = await pinModule.hashPin(pin);
            await store.pinCreate(id, label, hash);
            const valid = new Set((await store.list()).map(x => x.id));
            const ids = Array.isArray(body.companyIds)
              ? [...new Set(body.companyIds.filter(x => typeof x === 'string' && valid.has(x)))]
              : [];
            await store.pinSetAccess(id, ids);
            return json(res, 201, { id, pin });
          }
          const id = typeof body.id === 'string' ? body.id : '';
          res.auditTarget = id;
          if (req.method === 'PUT') {
            if (!label || label.length > 80) return json(res, 400, { error: tr('Գրեք օգտատիրոջ անունը') });
            const pin = body.rotate ? String(require('node:crypto').randomInt(1000000000, 10000000000)) : null;
            const hash = pin ? await pinModule.hashPin(pin) : null;
            const result = await store.pinUpdate(id, label, body.enabled !== false, hash);
            if (result.rows.length && Array.isArray(body.companyIds)) {
              const valid = new Set((await store.list()).map(x => x.id));
              const ids = [...new Set(body.companyIds.filter(x => typeof x === 'string' && valid.has(x)))];
              await store.pinSetAccess(id, ids);
            }
            return result.rows.length
              ? json(res, 200, { ok: true, ...(pin ? { pin } : {}) })
              : json(res, 400, { error: tr('Գլխավոր PIN-ը չի կարող փոփոխվել այստեղ') });
          }
          if (req.method === 'DELETE') {
            const result = await store.pinDelete(id);
            return result.rows.length
              ? json(res, 200, { ok: true })
              : json(res, 400, { error: tr('Գլխավոր PIN-ը չի կարող ջնջվել') });
          }
        }

        if (url.pathname === '/api/users' && store.usersList) {
          if (!(await isTeamAdmin(user))) {
            return json(res, 403, { error: tr('Հաշիվների կառավարումը հասանելի է միայն ադմինին') });
          }
          if (req.method === 'GET') return json(res, 200, await store.usersList());
          if (!req.headers['content-type']?.startsWith('application/json')) {
            return json(res, 415, { error: tr('Պահանջվում է JSON') });
          }
          const body = await readBody(req);
          if (req.method === 'POST') {
            const email = passwordAuth.normalizeEmail(body.email);
            const username = passwordAuth.normalizeUsername(body.username);
            if (!email || username === false || typeof body.password !== 'string' || body.password.length < 12) {
              return json(res, 400, { error: tr('Հարցման ձևաչափը սխալ է') });
            }
            const role = ['admin', 'editor', 'viewer', 'personal'].includes(body.role) ? body.role : 'editor';
            const teamAccess = body.teamAccess !== undefined ? Boolean(body.teamAccess) : role !== 'personal';
            const id = randomUUID();
            const passwordHash = await passwordAuth.hashPassword(body.password);
            await store.pool.query(
              'INSERT INTO users(id, email, username, password_hash, full_name, phone, role, team_access, is_active, email_verified) VALUES(?, ?, ?, ?, ?, ?, ?, ?, 1, 1)',
              [
                id,
                email,
                username,
                passwordHash,
                String(body.fullName || '').trim().slice(0, 200),
                String(body.phone || '').trim().slice(0, 60),
                role,
                teamAccess ? 1 : 0
              ]
            );
            res.auditTarget = id;
            return json(res, 201, { id, email, role, team_access: teamAccess });
          }
          if (req.method === 'PUT') {
            const id = typeof body.id === 'string' ? body.id : '';
            if (!id) return json(res, 400, { error: tr('Հարցման ձևաչափը սխալ է') });
            const passwordHash =
              typeof body.password === 'string' && body.password.length >= 12
                ? await passwordAuth.hashPassword(body.password)
                : undefined;
            const result = await store.userUpdate(id, {
              role: body.role,
              teamAccess: typeof body.teamAccess === 'boolean' ? body.teamAccess : undefined,
              isActive: typeof body.isActive === 'boolean' ? body.isActive : undefined,
              fullName: body.fullName,
              phone: body.phone,
              passwordHash
            });
            res.auditTarget = id;
            return result.updated ? json(res, 200, { ok: true }) : json(res, 404, { error: tr('Չի գտնվել') });
          }
        }

        if (url.pathname.startsWith('/api/admin/')) {
          if (!(await isTeamAdmin(user))) {
            return json(res, 403, { ok: false, isAdmin: false, error: tr('Մուտքը միայն ադմինիստրատորի համար է') });
          }
          if (['POST', 'PUT', 'DELETE'].includes(req.method) && !req.headers['content-type']?.startsWith('application/json')) {
            return json(res, 415, { error: tr('Պահանջվում է JSON') });
          }
          const adminService = require('./admin-service');
          const adminGit = options.adminGit || adminService;

          if (url.pathname === '/api/admin/session' && req.method === 'GET') {
            return json(res, 200, { ok: true, isAdmin: true, user });
          }
          if (url.pathname === '/api/admin/overview' && req.method === 'GET') {
            let appVersion = '';
            try {
              appVersion = JSON.parse(fs.readFileSync(publicFiles['/release.json'], 'utf8')).version || '';
            } catch {
              appVersion = '';
            }
            const overview = await adminService.getAdminOverview(store.pool, env);
            return json(res, 200, { ok: true, appVersion, ...overview });
          }
          if (url.pathname === '/api/admin/sessions' && req.method === 'GET') {
            return json(res, 200, await adminService.getActiveSessions(store.pool));
          }
          if (url.pathname === '/api/admin/users' && req.method === 'POST') {
            const body = await readBody(req);
            const email = passwordAuth.normalizeEmail(body.email);
            const username = passwordAuth.normalizeUsername(body.username);
            if (!email || username === false || typeof body.password !== 'string' || body.password.length < 12) {
              return json(res, 400, { error: tr('Ստուգեք էլ․ փոստը, մուտքանունը և գաղտնաբառը (12+ նիշ)') });
            }
            const role = ['admin', 'editor', 'viewer', 'personal'].includes(body.role) ? body.role : 'personal';
            const teamAccess = body.teamAccess !== undefined ? Boolean(body.teamAccess) : role !== 'personal';
            const id = randomUUID();
            const passwordHash = await passwordAuth.hashPassword(body.password);
            await store.pool.query(
              'INSERT INTO users(id, email, username, password_hash, full_name, phone, role, team_access, is_active, email_verified) VALUES(?, ?, ?, ?, ?, ?, ?, ?, 1, 1)',
              [
                id,
                email,
                username,
                passwordHash,
                String(body.fullName || '').trim().slice(0, 200),
                String(body.phone || '').trim().slice(0, 60),
                role,
                teamAccess ? 1 : 0
              ]
            );
            res.auditTarget = id;
            return json(res, 201, { ok: true, id, email, role, team_access: teamAccess });
          }
          if (url.pathname === '/api/admin/users' && req.method === 'PUT') {
            const body = await readBody(req);
            const id = typeof body.id === 'string' ? body.id : '';
            if (!id) return json(res, 400, { error: tr('Հարցման ձևաչափը սխալ է') });
            if (
              user.method === 'account' &&
              id === user.id &&
              (body.isActive === false || (body.role && body.role !== 'admin'))
            ) {
              return json(res, 400, { error: tr('Չեք կարող անջատել կամ նվազեցնել սեփական ադմինի իրավունքները') });
            }
            const result = await store.userUpdate(id, {
              role: body.role,
              teamAccess: typeof body.teamAccess === 'boolean' ? body.teamAccess : undefined,
              isActive: typeof body.isActive === 'boolean' ? body.isActive : undefined,
              fullName: body.fullName,
              phone: body.phone
            });
            res.auditTarget = id;
            return result.updated ? json(res, 200, { ok: true }) : json(res, 404, { error: tr('Չի գտնվել') });
          }
          if (url.pathname === '/api/admin/users/password' && req.method === 'POST') {
            const body = await readBody(req);
            const id = typeof body.id === 'string' ? body.id : '';
            if (!id || typeof body.password !== 'string' || body.password.length < 12) {
              return json(res, 400, { error: tr('Գաղտնաբառը պետք է լինի առնվազն 12 նիշ') });
            }
            const passwordHash = await passwordAuth.hashPassword(body.password);
            const result = await store.userUpdate(id, { passwordHash });
            if (!result.updated) return json(res, 404, { error: tr('Չի գտնվել') });
            await adminService.revokeUserSessions(store.pool, id);
            res.auditTarget = id;
            return json(res, 200, { ok: true });
          }
          if (url.pathname === '/api/admin/users/sessions' && req.method === 'DELETE') {
            const body = await readBody(req);
            if (typeof body.sessionId === 'string' && body.sessionId) {
              const result = await adminService.revokeSessionById(store.pool, body.sessionId);
              res.auditTarget = body.sessionId;
              return json(res, 200, { ok: true, ...result });
            }
            if (typeof body.userId === 'string' && body.userId) {
              const exceptSessionId =
                user.method === 'account' && body.userId === user.id && body.includeCurrent !== true
                  ? user.session_id || ''
                  : '';
              const result = await adminService.revokeUserSessions(store.pool, body.userId, { exceptSessionId });
              res.auditTarget = body.userId;
              return json(res, 200, { ok: true, ...result });
            }
            return json(res, 400, { error: tr('Հարցման ձևաչափը սխալ է') });
          }
          if (url.pathname === '/api/admin/git/status' && req.method === 'GET') {
            return json(res, 200, await adminGit.getGitStatus(root, env, { fetch: false }));
          }
          if (url.pathname === '/api/admin/git/check' && req.method === 'POST') {
            return json(res, 200, await adminGit.getGitStatus(root, env, { fetch: true }));
          }
          if (url.pathname === '/api/admin/git/update' && req.method === 'POST') {
            const branch = process.env.DEPLOY_BRANCH || env.DEPLOY_BRANCH || 'main';
            const queued = await adminGit.triggerGitUpdate(root, branch);
            res.auditTarget = branch;
            return json(res, 202, { ok: true, ...queued });
          }
          if (url.pathname === '/api/admin/git/settings' && req.method === 'PUT') {
            const body = await readBody(req);
            let branch;
            try {
              branch = adminService.validateBranch(body.branch);
            } catch {
              return json(res, 400, { error: tr('Git branch-ի անունը սխալ է') });
            }
            if (adminGit.updateEnvKey) adminGit.updateEnvKey(root, 'DEPLOY_BRANCH', branch);
            else adminService.updateEnvKey(root, 'DEPLOY_BRANCH', branch);
            process.env.DEPLOY_BRANCH = branch;
            env.DEPLOY_BRANCH = branch;
            res.auditTarget = branch;
            return json(res, 200, { ok: true, branch });
          }
          if (url.pathname === '/api/admin/git/webhook-secret' && req.method === 'POST') {
            const rotated = adminGit.rotateWebhookSecret
              ? await adminGit.rotateWebhookSecret(root, env)
              : adminService.rotateWebhookSecret(root, env);
            res.auditTarget = 'webhook-secret';
            return json(res, 200, { ok: true, ...rotated });
          }
          if (url.pathname === '/api/admin/git/cron' && req.method === 'POST') {
            const installed = await adminGit.installCpanelCrons(root);
            res.auditTarget = 'crontab';
            return json(res, 200, installed);
          }
          return json(res, 404, { error: tr('Չի գտնվել') });
        }
      }

      if (pinCompanyIds) {
        const baseStore = requestStore;
        requestStore = {
          ...baseStore,
          list: async () => (await baseStore.list()).filter(x => pinCompanyIds.has(x.id)),
          read: async id => (pinCompanyIds.has(id) ? baseStore.read(id) : null)
        };
      }

      if (url.pathname === '/api/live' || url.pathname === '/api/live/leave') {
        const client = url.searchParams.get('client') || '';
        if (!/^[a-zA-Z0-9_-]{16,80}$/.test(client)) return json(res, 400, { error: tr('Հարցման ձևաչափը սխալ է') });
        const scope = accountSpace ? 'personal:' + actorId : 'team';
        const actor = actorId || 'device:' + client;
        if (url.pathname === '/api/live/leave' && req.method === 'POST') {
          if (!checkOrigin()) return json(res, 403, { error: tr('Օտար էջից փոփոխությունն արգելված է') });
          await presence.leave(scope, actor, client);
          return json(res, 200, { ok: true });
        }
        if (url.pathname === '/api/live' && req.method === 'GET') {
          return await streamLive(req, res, { presence, scope, actor, client, store: requestStore });
        }
        return json(res, 405, { error: tr('Գործողությունը չի գտնվել') });
      }

      const companyId = url.searchParams.get('company') || 'default';
      if (req.method === 'GET' && url.pathname === '/api/audit') {
        if (!accountSpace && authRequired && !(await isTeamAdmin(currentUser))) {
          return json(res, 403, { error: tr('Պատմությունը հասանելի է միայն ադմինին') });
        }
        return json(
          res,
          200,
          await security.list(
            accountSpace ? 'account' : 'shared',
            accountSpace ? actorId.slice(8) : '',
            url.searchParams.get('before') || Number.MAX_SAFE_INTEGER
          )
        );
      }

      const read = id => requestStore.read(id);
      const listCompanies = () => requestStore.list();

      if (req.method === 'GET' && url.pathname === '/api/storage') {
        return json(res, 200, {
          directory: requestStore.directory,
          database: requestStore.database,
          backups: requestStore.backups,
          cloud
        });
      }

      if (req.method === 'GET' && url.pathname === '/api/companies') {
        return json(res, 200, await listCompanies());
      }

      if (req.method === 'POST' || req.method === 'PUT' || req.method === 'DELETE') {
        if (!checkOrigin()) return json(res, 403, { error: tr('Օտար էջից փոփոխությունն արգելված է') });
        if (!req.headers['content-type']?.startsWith('application/json')) {
          return json(res, 415, { error: tr('Պահանջվում է JSON') });
        }
      }

      if (req.method === 'DELETE' && url.pathname === '/api/companies') {
        if (cloud && !accountSpace && !(await isTeamAdmin(currentUser))) {
          return json(res, 403, { error: tr('Թիմային նախագիծը կարող է ջնջել միայն ադմինը։') });
        }
        const current = await read(companyId);
        if (!current) return json(res, 404, { error: tr('Նախագիծը չի գտնվել') });
        try {
          const body = await readBody(req);
          if (!Number.isSafeInteger(body?.revision) || typeof body?.name !== 'string') {
            return json(res, 400, { error: tr('Հարցման ձևաչափը սխալ է') });
          }
          const result = await requestStore.remove(companyId, body.revision, body.name);
          res.auditContext.action = 'company.delete';
          return json(res, 200, result);
        } catch (e) {
          if (e.status || e instanceof SyntaxError) return json(res, e.status || 400, { error: tr(e.message) });
          throw e;
        }
      }

      if (url.pathname === '/api/projects/import') {
        if (!['GET', 'POST'].includes(req.method)) return json(res, 405, { error: tr('Գործողությունը չի գտնվել') });
        let body;
        try {
          body = req.method === 'POST' ? await readBody(req) : {};
        } catch {
          return json(res, 400, { error: tr('Հարցման ձևաչափը սխալ է') });
        }
        const sourceId = req.method === 'GET' ? url.searchParams.get('source') : body.sourceId;
        if (typeof sourceId !== 'string' || !sourceId || sourceId === companyId) {
          return json(res, 400, { error: tr('Ընտրեք այլ սկզբնական նախագիծ') });
        }
        const source = await read(sourceId);
        const target = await read(companyId);
        if (!source || !target) return json(res, 404, { error: tr('Նախագիծը չի գտնվել') });
        if (req.method === 'GET') {
          return json(res, 200, {
            revision: source.revision,
            name: source.state.company,
            floors: source.state.floors.map(f => ({
              id: f.id,
              name: f.name,
              racks: f.racks.map(r => ({ id: r.id, name: r.name, devices: r.devices.length }))
            }))
          });
        }
        if (
          typeof body.preview !== 'boolean' ||
          !Number.isSafeInteger(body.sourceRevision) ||
          !Number.isSafeInteger(body.targetRevision)
        ) {
          return json(res, 400, { error: tr('Հարցման ձևաչափը սխալ է') });
        }
        const request = {
          sourceId,
          targetId: companyId,
          sourceRevision: body.sourceRevision,
          targetRevision: body.targetRevision,
          rackIds: body.rackIds,
          mode: body.mode,
          maxBytes: maxStateBytes
        };
        try {
          if (body.preview) {
            const result = require('./project-transfer').prepare(source, target, request);
            return json(res, 200, { summary: result.summary });
          }
          const result = await requestStore.transfer(request);
          res.auditContext.action = body.mode === 'move' ? 'project.move' : 'project.copy';
          res.auditContext.target = sourceId + ' → ' + companyId;
          return json(res, 200, result);
        } catch (e) {
          if (e.status || !e.code) return json(res, e.status || 400, { error: tr(e.message) });
          throw e;
        }
      }

      if (url.pathname === '/api/shares' || url.pathname === '/api/shares/revoke') {
        const current = await read(companyId);
        if (!current) return json(res, 404, { error: tr('Ընկերությունը չի գտնվել') });
        const scope = accountSpace ? 'personal:' + actorId : 'team';
        if (req.method === 'GET' && url.pathname === '/api/shares') {
          return json(res, 200, await viewLinks.list(scope, companyId));
        }
        if (req.method !== 'POST') return json(res, 405, { error: tr('Գործողությունը չի գտնվել') });
        const body = await readBody(req);
        if (url.pathname.endsWith('/revoke')) {
          await viewLinks.revoke(scope, companyId, String(body.token || ''));
          return json(res, 200, { ok: true });
        }
        if (body.revision !== current.revision) {
          return json(res, 409, { error: tr('Տվյալները փոփոխվել են այլ աշխատակցի կողմից։ Թարմացրեք էջը։') });
        }
        body.rackId ??= '';
        if (
          !['maps', 'devices', 'all'].includes(body.kind) ||
          !['hy', 'en', 'ru'].includes(body.language) ||
          !['all', ...Domain.deviceTypes(current.state).map(([id]) => id)].includes(body.deviceType) ||
          ![7, 30, 90].includes(body.days) ||
          ['floorId', 'rackId', 'deviceId', 'planId'].some(k => typeof body[k] !== 'string' || body[k].length > 200)
        ) {
          return json(res, 400, { error: tr('Հարցման ձևաչափը սխալ է') });
        }
        if (body.mapPageSize !== undefined && !['auto', 'A4', 'A3'].includes(body.mapPageSize)) {
          return json(res, 400, { error: tr('Հարցման ձևաչափը սխալ է') });
        }
        const handover = require('../shared/handover-pdf');
        const selection = handover.select(current.state, body);
        if (
          body.kind === 'maps'
            ? !selection.plans.length
            : body.kind === 'devices'
              ? !selection.devices.length
              : !selection.plans.length && !selection.devices.length
        ) {
          return json(res, 400, { error: tr('Ընտրված պայմաններով տվյալներ չկան') });
        }
        if ((await viewLinks.list(scope, companyId)).length >= 100) {
          return json(res, 429, { error: tr('Նախ անջատեք հին հղումներից մի քանիսը') });
        }
        const outputTr = require('../shared/i18n').forLanguage(body.language);
        const font = options.font || env.RACKMAP_FONT || path.join(root, 'assets', 'fonts', 'DejaVuSans.ttf');
        const pdf = Buffer.concat(
          await handover.create(PDFDocument, current.state, {
            kind: body.kind,
            floorId: body.floorId,
            rackId: body.rackId,
            planId: body.planId,
            deviceType: body.deviceType,
            deviceId: body.deviceId,
            mapPageSize: body.mapPageSize || 'auto',
            font,
            tr: outputTr,
            showItSpecialist: body.showItSpecialist === true
          })
        );
        if (pdf.length > maxStateBytes) {
          return json(res, 413, { error: tr('Հաշվետվությունը մեծ է։ Արտահանեք առանձին հարկերով կամ ռաքերով։') });
        }
        const title = [
          current.state.company,
          body.planId ? selection.plans.find(p => p.id === body.planId)?.name : '',
          body.rackId ? current.state.floors.flatMap(f => f.racks).find(r => r.id === body.rackId)?.name : '',
          body.floorId ? current.state.floors.find(f => f.id === body.floorId)?.name : outputTr('Բոլոր հարկերը'),
          outputTr(
            body.kind === 'maps'
              ? 'Քարտեզ'
              : body.kind === 'devices'
                ? 'Սարքերի սխեմաներ'
                : 'Քարտեզ և սարքերի սխեմաներ'
          ),
          body.deviceId
            ? selection.devices.find(x => x.d.id === body.deviceId)?.d.name
            : body.deviceType === 'all'
              ? ''
              : outputTr(Domain.deviceTypes(current.state).find(([id]) => id === body.deviceType)?.[1] || body.deviceType)
        ]
          .filter(Boolean)
          .join(' · ');
        return json(res, 201, await viewLinks.create(scope, companyId, title, pdf, body.days));
      }

      if (req.method === 'GET' && url.pathname === '/api/backup/status') {
        if (cloud && requestStore?.pool) {
          try {
            const cloudBackups = require('./cloud-backups');
            return json(res, 200, await cloudBackups.backupStatus(requestStore.pool));
          } catch {
            return json(res, 200, { enabled: false, healthy: false, last_backup: null, retentionHours: 72, intervalHours: 1 });
          }
        }
        return json(res, 200, {
          enabled: true,
          healthy: true,
          last_backup: new Date().toISOString(),
          retentionHours: 72,
          intervalHours: 1,
          local: true
        });
      }

      if (req.method === 'GET' && url.pathname === '/api/backup/list') {
        const space = accountSpace ? 'account' : 'shared';
        const userId = accountSpace ? actorId.replace(/^account:/, '') : '';
        if (cloud && requestStore?.pool) {
          try {
            const cloudBackups = require('./cloud-backups');
            return json(res, 200, await cloudBackups.backupList(requestStore.pool, space, userId, companyId));
          } catch {
            return json(res, 200, []);
          }
        }
        try {
          const dir = requestStore.backups;
          if (!dir || !fs.existsSync(dir)) return json(res, 200, []);
          const files = fs.readdirSync(dir).filter(f => f.endsWith('.sqlite')).sort().reverse();
          const list = files.slice(0, 30).map(f => {
            const stat = fs.statSync(path.join(dir, f));
            return { id: f, created_at: stat.mtime.toISOString(), size_bytes: stat.size, space: 'local', project_count: 1 };
          });
          return json(res, 200, list);
        } catch {
          return json(res, 200, []);
        }
      }

      if (req.method === 'GET' && url.pathname === '/api/backup/preview') {
        const backupId = url.searchParams.get('id') || '';
        if (!backupId) return json(res, 400, { error: tr('Պահանջվում է backup ID') });
        const space = accountSpace ? 'account' : 'shared';
        const userId = accountSpace ? actorId.replace(/^account:/, '') : '';
        if (cloud && requestStore?.pool) {
          try {
            const cloudBackups = require('./cloud-backups');
            const preview = await cloudBackups.backupPreview(requestStore.pool, space, userId, backupId, companyId);
            return preview ? json(res, 200, preview) : json(res, 404, { error: tr('Պահուստային snapshot-ը չի գտնվել') });
          } catch (e) {
            return json(res, 500, { error: e.message });
          }
        }
        try {
          const filePath = path.join(requestStore.backups, path.basename(backupId));
          if (!fs.existsSync(filePath)) return json(res, 404, { error: tr('Պահուստային snapshot-ը չի գտնվել') });
          const { DatabaseSync } = require('node:sqlite');
          const check = new DatabaseSync(filePath, { readOnly: true });
          try {
            const row =
              check.prepare('SELECT revision,body FROM companies WHERE id=?').get(companyId) ||
              check.prepare('SELECT revision,body FROM companies LIMIT 1').get();
            if (!row) return json(res, 404, { error: tr('Տվյալները չեն գտնվել') });
            const s = JSON.parse(row.body);
            return json(res, 200, {
              backupId,
              companyId,
              revision: row.revision,
              created_at: fs.statSync(filePath).mtime.toISOString(),
              company: s.company || '',
              floorsCount: s.floors?.length || 0,
              racksCount: s.floors?.flatMap(f => f.racks || []).length || 0,
              devicesCount: s.floors?.flatMap(f => f.racks || []).flatMap(r => r.devices || []).length || 0,
              state: s
            });
          } finally {
            check.close();
          }
        } catch (e) {
          return json(res, 500, { error: e.message });
        }
      }

      if (req.method === 'POST' && url.pathname === '/api/backup/restore') {
        let body;
        try {
          body = await readBody(req);
        } catch {
          return json(res, 400, { error: tr('Հարցման ձևաչափը սխալ է') });
        }
        const backupId = typeof body.backupId === 'string' ? body.backupId : '';
        if (!backupId) return json(res, 400, { error: tr('Պահանջվում է backup ID') });
        const space = accountSpace ? 'account' : 'shared';
        const userId = accountSpace ? actorId.replace(/^account:/, '') : '';
        let targetState = null;
        if (cloud && requestStore?.pool) {
          const cloudBackups = require('./cloud-backups');
          const preview = await cloudBackups.backupPreview(requestStore.pool, space, userId, backupId, companyId);
          if (!preview || !preview.state) return json(res, 404, { error: tr('Պահուստային snapshot-ը չի գտնվել') });
          targetState = preview.state;
        } else {
          const filePath = path.join(requestStore.backups, path.basename(backupId));
          if (!fs.existsSync(filePath)) return json(res, 404, { error: tr('Պահուստային snapshot-ը չի գտնվել') });
          const { DatabaseSync } = require('node:sqlite');
          const check = new DatabaseSync(filePath, { readOnly: true });
          try {
            const row =
              check.prepare('SELECT revision,body FROM companies WHERE id=?').get(companyId) ||
              check.prepare('SELECT revision,body FROM companies LIMIT 1').get();
            if (!row) return json(res, 404, { error: tr('Տվյալները չեն գտնվել') });
            targetState = JSON.parse(row.body);
          } finally {
            check.close();
          }
        }
        Domain.validate(targetState);
        const cur = await read(companyId);
        if (!cur) return json(res, 404, { error: tr('Ընկերությունը չի գտնվել') });
        const result = await requestStore.save(companyId, targetState, cur.revision);
        if (result.conflict) {
          return json(res, 409, {
            error: tr('Տվյալները փոփոխվել են այլ աշխատակցի կողմից։ Թարմացրեք էջը։'),
            revision: result.revision
          });
        }
        return json(res, 200, { ok: true, ...result, state: targetState });
      }

      if (req.method === 'POST' && url.pathname === '/api/backup') {
        if (cloud) {
          const data = Buffer.from(JSON.stringify(await requestStore.backup()));
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Content-Disposition': 'attachment; filename="MyPatch-all.json"'
          });
          return res.end(data);
        }
        const file = await requestStore.backup();
        res.writeHead(200, {
          'Content-Type': 'application/vnd.sqlite3',
          'Content-Disposition': 'attachment; filename="RackMap-all-companies.sqlite"'
        });
        return fs.createReadStream(file).pipe(res);
      }

      if (req.method === 'POST' && url.pathname === '/api/companies') {
        if (pinCompanyIds) return json(res, 403, { error: tr('Այս PIN-ը նոր նախագիծ ստեղծելու իրավունք չունի') });
        let body;
        try {
          body = await readBody(req);
        } catch (e) {
          return json(res, e.code || 400, { error: tr('Հարցման ձևաչափը սխալ է') });
        }
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        if (!name || name.length > 200 || !Number.isInteger(body.floorCount) || body.floorCount < 1 || body.floorCount > 200) {
          return json(res, 400, { error: tr('Նշեք ընկերության անունը և 1–200 հարկ') });
        }
        if ((await listCompanies()).some(x => x.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
          return json(res, 400, { error: tr('Այս անունով ընկերություն արդեն կա') });
        }
        const state = {
          ...Domain.empty(),
          ...Domain.projectStyle(body.style),
          company: name,
          floors: Array.from({ length: body.floorCount }, (_, i) => ({
            id: randomUUID(),
            name: tr`${i + 1}-րդ հարկ`,
            racks: []
          }))
        };
        try {
          Domain.validate(state);
        } catch (e) {
          return json(res, 400, { error: tr(e.message) });
        }
        const id = randomUUID();
        await requestStore.create(id, state);
        res.auditTarget = id;
        return json(res, 201, { id, revision: 0, state });
      }

      const scoped =
        ['/api/state', '/api/revision', '/api/history', '/api/export.xlsx', '/api/export.pdf'].includes(url.pathname) ||
        url.pathname.startsWith('/api/history/');
      const current = scoped ? await read(companyId) : null;
      if (scoped && !current) return json(res, 404, { error: tr('Ընկերությունը չի գտնվել') });

      if (req.method === 'GET' && url.pathname === '/api/state') return json(res, 200, current);
      if (req.method === 'GET' && url.pathname === '/api/revision') return json(res, 200, { revision: current.revision });

      if (req.method === 'PUT' && url.pathname === '/api/state') {
        if (!checkOrigin()) return json(res, 403, { error: tr('Օտար էջից փոփոխությունն արգելված է') });
        if (!req.headers['content-type']?.startsWith('application/json')) {
          return json(res, 415, { error: tr('Պահանջվում է JSON') });
        }
        let body;
        try {
          body = await readBody(req);
          Domain.validate(body.state);
        } catch (e) {
          return json(res, e.code || 400, { error: e.message });
        }
        if (
          body.state.company &&
          (await listCompanies()).some(
            x => x.id !== companyId && x.name.toLocaleLowerCase() === body.state.company.trim().toLocaleLowerCase()
          )
        ) {
          return json(res, 400, { error: tr('Այս անունով ընկերություն արդեն կա') });
        }
        const result = await requestStore.save(companyId, body.state, body.revision);
        return result.conflict
          ? json(res, 409, {
              error: tr('Տվյալները փոփոխվել են այլ աշխատակցի կողմից։ Թարմացրեք էջը։'),
              revision: result.revision
            })
          : json(res, 200, result);
      }

      if (req.method === 'GET' && url.pathname === '/api/history') {
        return json(res, 200, await requestStore.history(companyId));
      }

      if (req.method === 'GET' && url.pathname.startsWith('/api/history/')) {
        const h = await requestStore.version(companyId, Number(url.pathname.split('/').pop()));
        return h ? json(res, 200, h) : json(res, 404, { error: tr('Տարբերակը չի գտնվել') });
      }

      if (req.method === 'GET' && url.pathname === '/api/network') {
        const publicUrl = cloud
          ? [env.APP_URL || `https://${req.headers.host}`]
          : Object.values(os.networkInterfaces())
              .flat()
              .filter(x => x && x.family === 'IPv4' && !x.internal)
              .map(x => `http://${x.address}:${server.address()?.port || 3000}`);
        return json(res, 200, { urls: publicUrl });
      }

      if (req.method === 'GET' && ['/api/export.xlsx', '/api/export.pdf'].includes(url.pathname)) {
        const { state } = current;
        const rows = Domain.rows(state, Object.fromEntries(url.searchParams));
        if (url.pathname.endsWith('xlsx')) {
          const book = new ExcelJS.Workbook();
          book.creator = tr('Սիփան Դանիելյան · royalarm.uk · Իմ փաչ');
          const sheet = book.addWorksheet(tr('Միացումներ'), { views: [{ state: 'frozen', ySplit: 1 }] });
          sheet.columns = columns.map(([key, header]) => ({
            header: tr(header),
            key,
            width: key === 'notes' ? 45 : key === 'connection' ? 36 : 22
          }));
          for (const row of rows) sheet.addRow(Object.fromEntries(columns.map(([k]) => [k, exportValue(row, k, state, tr)])));
          sheet.getRow(1).height = 30;
          sheet.getRow(1).eachCell(c => {
            c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF174E50' } };
            c.font = { color: { argb: 'FFFFFFFF' }, bold: true };
          });
          sheet.eachRow(r => {
            r.alignment = { vertical: 'middle', wrapText: true };
          });
          sheet.autoFilter = { from: 'A1', to: 'P1' };
          const inventory = book.addWorksheet(tr('Ռաքեր և սարքեր'));
          inventory.columns = [
            { header: tr('Հարկ'), key: 'floor', width: 24 },
            { header: tr('Ռաք'), key: 'rack', width: 24 },
            { header: tr('Ռաք U'), key: 'u', width: 12 },
            { header: tr('Սարք'), key: 'device', width: 24 },
            { header: tr('U դիրք'), key: 'pos', width: 12 },
            { header: tr('Բարձրություն U'), key: 'height', width: 18 },
            { header: tr('Պորտեր'), key: 'ports', width: 12 }
          ];
          for (const f of state.floors) {
            for (const r of f.racks) {
              if (
                (!url.searchParams.get('floor') || url.searchParams.get('floor') === f.id) &&
                (!url.searchParams.get('rack') || url.searchParams.get('rack') === r.id)
              ) {
                if (!r.devices.length) inventory.addRow({ floor: f.name, rack: r.name, u: r.u });
                for (const d of r.devices) {
                  inventory.addRow({
                    floor: f.name,
                    rack: r.name,
                    u: r.u,
                    device: d.name,
                    pos: d.pos,
                    height: d.height,
                    ports: d.portList.length
                  });
                }
              }
            }
          }
          const buffer = await book.xlsx.writeBuffer();
          res.writeHead(200, {
            'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'Content-Disposition': 'attachment; filename="RackMap.xlsx"'
          });
          return res.end(buffer);
        }
        const font =
          options.font ||
          env.RACKMAP_FONT ||
          (fs.existsSync(path.join(root, 'assets', 'fonts', 'DejaVuSans.ttf'))
            ? path.join(root, 'assets', 'fonts', 'DejaVuSans.ttf')
            : 'C:/Windows/Fonts/sylfaen.ttf');
        if (!fs.existsSync(font)) {
          return json(res, 503, { error: tr('Հայերեն PDF-ի համար նշեք RACKMAP_FONT տառատեսակի ֆայլը') });
        }
        const chunks = await require('../shared/handover-pdf').createPortReport(PDFDocument, state, {
          font,
          tr,
          language: lang,
          filters: Object.fromEntries(url.searchParams),
          showItSpecialist: url.searchParams.get('showItSpecialist') === '1'
        });
        res.writeHead(200, {
          'Content-Type': 'application/pdf',
          'Content-Disposition': 'attachment; filename="RackMap.pdf"'
        });
        res.end(Buffer.concat(chunks));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/sw.js') {
        const manifest = require('./asset-manifest').assetManifest();
        const id = createHash('sha256').update(JSON.stringify(manifest)).digest('hex').slice(0, 12);
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' });
        return res.end(fs.readFileSync(publicFiles['/sw.js'], 'utf8').replace('__BUILD_ID__', id));
      }

      const editorHost = String(req.headers.host || '').split(':')[0] === 'editor.ditaknet.com';
      const file =
        publicFiles[
          (url.pathname === '/' || url.pathname === '/index.html') && editorHost
            ? '/editor.html'
            : url.pathname === '/admin' || url.pathname === '/admin/'
              ? '/admin.html'
              : url.pathname === '/'
                ? '/index.html'
                : url.pathname
        ];
      if (req.method === 'GET' && file) {
        const mime = file.endsWith('.json')
          ? 'application/json'
          : file.endsWith('.xml')
            ? 'application/xml'
            : file.endsWith('.txt')
              ? 'text/plain'
              : file.endsWith('.ttf')
                ? 'font/ttf'
                : file.endsWith('.ico')
                  ? 'image/x-icon'
                  : file.endsWith('.png')
                    ? 'image/png'
                    : file.endsWith('.webmanifest')
                      ? 'application/manifest+json'
                      : /\.(m?js)$/.test(file)
                        ? 'text/javascript'
                        : file.endsWith('.css')
                          ? 'text/css'
                          : 'text/html';
        res.writeHead(200, { 'Content-Type': mime + '; charset=utf-8', 'Cache-Control': 'no-cache' });
        return fs.createReadStream(file).pipe(res);
      }

      json(res, 404, { error: tr('Չի գտնվել') });
    } catch (e) {
      const tr = require('../shared/i18n').forLanguage('hy');
      console.error('PatchPanel request failed:', e.code || e.name);
      const isDuplicate = e.code === 'ER_DUP_ENTRY' || e.errno === 1062 || e.code === '23505';
      if (!res.headersSent) {
        json(
          res,
          e.code === 'PIN_SESSION_UNAVAILABLE' ? 503 : isDuplicate ? 400 : 500,
          {
            ...(e.code === 'PIN_SESSION_UNAVAILABLE' ? { code: e.code } : {}),
            error: tr(
              e.code === 'PIN_SESSION_UNAVAILABLE'
                ? 'Մուտքի ստուգումը ժամանակավորապես անհասանելի է։ Կրկին փորձեք։'
                : isDuplicate
                  ? 'Այս անունով գրառում արդեն գոյություն ունի'
                  : 'Չհաջողվեց կատարել գործողությունը'
            )
          }
        );
      } else {
        res.end();
      }
    }
  });

  // Periodic automatic backups:
  // - Local SQLite: daily snapshot
  // - MySQL cloud mode: optional in-process hourly backup guarded by MySQL GET_LOCK
  let backupDay = new Date().toISOString().slice(0, 10);
  let periodicBackup = null;
  if (!cloud) {
    periodicBackup = setInterval(() => {
      const today = new Date().toISOString().slice(0, 10);
      if (today !== backupDay) {
        try {
          store.backup();
          backupDay = today;
        } catch (e) {
          console.error('Automatic local backup failed:', e.message);
        }
      }
    }, 60 * 60 * 1000);
    periodicBackup.unref();
  } else if (store.pool && env.ENABLE_IN_PROCESS_BACKUP !== 'false' && options.enableBackupTimer !== false) {
    const cloudBackups = require('./cloud-backups');
    const runHourly = () => {
      cloudBackups.captureAutomaticBackup(store.pool, { minIntervalMinutes: 55 }).catch(err => {
        if (err.code !== 'ER_NO_SUCH_TABLE') console.error('Automatic MySQL backup failed:', err.code || err.message);
      });
    };
    periodicBackup = setInterval(runHourly, 60 * 60 * 1000);
    periodicBackup.unref();
  }

  server.on('close', () => {
    if (periodicBackup) clearInterval(periodicBackup);
    store.close?.();
  });
  return server;
}

if (require.main === module) {
  envConfig.loadDefaultEnv();
  const accessFile = path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'),
    'RackMap',
    'access.env'
  );
  if (fs.existsSync(accessFile)) envConfig.loadEnvFile(accessFile);
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '0.0.0.0';
  createApp().listen(port, host, () =>
    console.log(`Patch Panel running on http://${host}:${port}`)
  );
}

module.exports = { createApp };
