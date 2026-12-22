'use strict';
const { createUserAuth, hashPassword, verifyPassword } = require('./password-auth');

function createAuth(storeOrEnv, options = {}) {
  if (storeOrEnv && storeOrEnv.pool) {
    return createUserAuth(storeOrEnv, options);
  }
  const store = require('./mysql-store').openMysqlStore({ env: storeOrEnv || process.env });
  return createUserAuth(store, options);
}

module.exports = { createAuth, createUserAuth, hashPassword, verifyPassword };
