'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const targets = ['new-start.js'];

function collect(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collect(full);
    else if (entry.name.endsWith('.js')) targets.push(path.relative(root, full));
  }
}

for (const folder of ['src', 'scripts']) {
  const p = path.join(root, folder);
  if (fs.existsSync(p)) collect(p);
}

for (const rel of targets.sort()) {
  execFileSync(process.execPath, ['--check', path.join(root, rel)], { stdio: 'inherit' });
}

console.log(`Syntax check passed for ${targets.length} JavaScript files.`);
