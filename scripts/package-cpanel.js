'use strict';
/**
 * Reproducible cPanel Deployment Package Builder
 *
 * Stages clean runtime files into cpanel-release/patchpanel/ (excluding .git,
 * node_modules, .env, tests, backups, and secrets) and generates SHA-256 manifest.
 * If `tar` is available on PATH, also produces cpanel-release/patchpanel-cpanel.tar.gz.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const releaseDir = path.join(root, 'cpanel-release');
const stageDir = path.join(releaseDir, 'patchpanel');

const INCLUDE = [
  'new-start.js',
  'package.json',
  'package-lock.json',
  '.env.example',
  'README.md',
  'src',
  'assets',
  'migrations',
  'scripts',
  'docs'
];

const EXCLUDE_PATTERNS = [
  /(^|[\\/])\.env($|\.)(?!example$)/i,
  /\.sqlite($|-)/i,
  /\.bak$/i,
  /\.pem$/i,
  /\.key$/i,
  /MyPatch-cloud-PINs-/i,
  /PatchPanel-PINs-/i,
  /create_plan\.py$/i
];

function copyFiltered(srcPath, dstPath) {
  const rel = path.relative(root, srcPath);
  if (EXCLUDE_PATTERNS.some(re => re.test(rel))) return;
  const stat = fs.statSync(srcPath);
  if (stat.isDirectory()) {
    fs.mkdirSync(dstPath, { recursive: true });
    for (const entry of fs.readdirSync(srcPath)) {
      copyFiltered(path.join(srcPath, entry), path.join(dstPath, entry));
    }
  } else {
    fs.mkdirSync(path.dirname(dstPath), { recursive: true });
    fs.copyFileSync(srcPath, dstPath);
  }
}

function walkFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walkFiles(full) : [full];
  });
}

fs.rmSync(releaseDir, { recursive: true, force: true });
fs.mkdirSync(stageDir, { recursive: true });

for (const item of INCLUDE) {
  const full = path.join(root, item);
  if (fs.existsSync(full)) {
    copyFiltered(full, path.join(stageDir, item));
  }
}

const files = walkFiles(stageDir).sort();
const checksums = {};
for (const file of files) {
  const rel = path.relative(stageDir, file).replace(/\\/g, '/');
  checksums[rel] = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

const manifest = {
  name: 'patchpanel',
  version: require('../package.json').version,
  nodeEngine: require('../package.json').engines.node,
  startupFile: 'new-start.js',
  appRoot: 'repositories/patchpanel',
  domain: 'https://phachpanel.smarttechllc.am',
  filesCount: files.length,
  generatedAt: new Date().toISOString(),
  checksums
};
fs.writeFileSync(path.join(releaseDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

let archivePath = null;
try {
  const tarPath = path.join(releaseDir, 'patchpanel-cpanel.tar.gz');
  execFileSync('tar', ['-czf', tarPath, '-C', releaseDir, 'patchpanel'], { stdio: 'ignore' });
  archivePath = tarPath;
} catch {
  // tar not available; staged directory is still ready.
}

console.log(
  JSON.stringify(
    {
      ok: true,
      stagedDir: stageDir,
      archive: archivePath,
      filesCount: files.length,
      manifest: path.join(releaseDir, 'manifest.json')
    },
    null,
    2
  )
);
