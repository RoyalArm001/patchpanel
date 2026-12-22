'use strict';
const path = require('node:path');
const envConfig = require('./src/server/env-config');

// Load local .env before initializing the application (cPanel env vars take precedence).
envConfig.loadDefaultEnv(__dirname);
if (!process.env.NODE_ENV) {
  process.env.NODE_ENV = 'production';
}

const isPassenger = typeof PhusionPassenger !== 'undefined';
if (isPassenger && typeof PhusionPassenger.configure === 'function') {
  PhusionPassenger.configure({ autoInstall: false });
}

const { createApp } = require('./src/server/server');

function startServer(options = {}) {
  const env = envConfig.normalizeEnv(options.env || process.env);
  const cfg = envConfig.publicConfig(env);
  if (envConfig.isCloudStorage(env) && cfg.setupRequired) {
    console.error(
      'Patch Panel startup warning: missing required environment variables: ' + cfg.missing.join(', ')
    );
  }

  const server = createApp({ env, ...options });
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;

  const shutdown = signal => {
    console.log(`Patch Panel shutting down (${signal})...`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10000).unref();
  };

  if (!options.noSignals) {
    process.once('SIGTERM', () => shutdown('SIGTERM'));
    process.once('SIGINT', () => shutdown('SIGINT'));
  }

  if (options.listen === false) {
    return server;
  }

  if (isPassenger && !options.port) {
    server.listen('passenger', () => {
      console.log(`Patch Panel listening via CloudLinux Passenger (${env.APP_URL})`);
    });
  } else {
    const port = Number(options.port ?? process.env.PORT ?? 3000);
    const host = options.host ?? process.env.HOST ?? '0.0.0.0';
    server.listen(port, host, () => {
      console.log(`Patch Panel listening on http://${host}:${port} (${env.NODE_ENV})`);
    });
  }
  return server;
}

if (require.main === module) {
  startServer();
}

module.exports = { startServer };
