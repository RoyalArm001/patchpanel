'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { root, publicFiles } = require('../src/server/public-files');

const out = path.join(root, 'dist');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

for (const [url, source] of Object.entries(publicFiles)) {
  const destination = path.join(out, url.slice(1));
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(source, destination);
}

const hash = crypto.createHash('sha256');
fs.writeFileSync(
  path.join(out, 'asset-manifest.json'),
  JSON.stringify(require('../src/server/asset-manifest').assetManifest())
);

const walk = dir =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });

for (const file of walk(out).sort()) {
  if (path.basename(file) !== 'sw.js') {
    hash.update(fs.readFileSync(file));
  }
}

fs.writeFileSync(
  path.join(out, 'sw.js'),
  fs.readFileSync(publicFiles['/sw.js'], 'utf8').replace('__BUILD_ID__', hash.digest('hex').slice(0, 12))
);

console.log('Built public app assets in dist/; no environment files or database files included.');
