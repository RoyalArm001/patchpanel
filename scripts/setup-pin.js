'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomInt, randomBytes } = require('node:crypto');
const { hashPin } = require('../src/server/pin-auth');

(async () => {
  const directory = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'RackMap');
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const config = path.join(directory, 'access.env');
  const privateFile = path.join(directory, 'staff-pin.txt');
  if ((fs.existsSync(config) || fs.existsSync(privateFile)) && !process.argv.includes('--rotate')) {
    throw new Error('PIN already configured. Use --rotate to replace it and invalidate sessions.');
  }
  const pin = String(randomInt(10000000, 100000000));
  const hash = await hashPin(pin);
  const secret = randomBytes(32).toString('hex');
  fs.writeFileSync(config, `RACKMAP_PIN_HASH=${hash}\nSESSION_SECRET=${secret}\n`, { mode: 0o600 });
  fs.writeFileSync(
    privateFile,
    `Իմ փաչ · Աշխատակիցների PIN\n\n${pin}\n\nԱյս ֆայլը մի հրապարակեք GitHub-ում։ PIN-ը տրամադրեք միայն աշխատակիցներին։\nՍերվերի .env ֆայլում տեղադրեք access.env-ի արժեքները կամ օգտագործեք npm run pin:cloud՝ MySQL բազայում PIN-եր ստեղծելու համար։\n`,
    { mode: 0o600 }
  );
  console.log('PIN configured. Private code: ' + privateFile + '\nServer environment: ' + config);
})().catch(e => {
  console.error(e.message);
  process.exitCode = 1;
});
