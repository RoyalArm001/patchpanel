'use strict';
const path = require('node:path');
const fs = require('node:fs');
const root = path.resolve(__dirname, '../..');

function resolvePackageFile(pkgSubpath) {
  try {
    return require.resolve(pkgSubpath);
  } catch {
    return path.join(root, 'node_modules', pkgSubpath);
  }
}

function resolvePackageDir(pkgName) {
  try {
    return path.dirname(require.resolve(pkgName + '/package.json'));
  } catch {
    return path.join(root, 'node_modules', pkgName);
  }
}

const pdfjsDir = resolvePackageDir('pdfjs-dist');
const pdfjsAssets = Object.fromEntries(
  ['cmaps', 'standard_fonts'].flatMap(dir => {
    const fullDir = path.join(pdfjsDir, dir);
    if (!fs.existsSync(fullDir)) return [];
    return fs.readdirSync(fullDir).map(name => [`pdfjs/${dir}/${name}`, path.join(fullDir, name)]);
  })
);

// Keep browser URLs stable while sources live in folders by responsibility.
// Only these files may be served locally or copied to the public build.
const localSources = {
  'index.html': 'src/client/index.html',
  'admin.html': 'src/client/admin.html',
  'admin.js': 'src/client/js/admin.js',
  'admin.css': 'src/client/css/admin.css',
  'editor.html': 'src/client/editor.html',
  'editor.js': 'src/client/js/editor.js',
  'editor.css': 'src/client/css/editor.css',
  'editor-handoff.js': 'src/shared/editor-handoff.js',
  'editor-draft-store.js': 'src/client/js/editor-draft-store.js',
  'share.html': 'src/client/share.html',
  'share-view.js': 'src/client/js/share-view.js',
  'share.css': 'src/client/css/share.css',
  'robots.txt': 'src/client/robots.txt',
  'sitemap.xml': 'src/client/sitemap.xml',
  'open-local.js': 'src/client/open-local.js',
  'merge-state.js': 'src/shared/merge-state.js',
  'workspace-links.js': 'src/shared/workspace-links.js',
  'connection-report.js': 'src/shared/connection-report.js',
  'map-label-layout.js': 'src/shared/map-label-layout.js',
  'map-marker-groups.js': 'src/shared/map-marker-groups.js',
  'map-routing.js': 'src/shared/map-routing.js',
  'drawing-model.js': 'src/shared/drawing-model.js',
  'drawing-geometry.js': 'src/shared/drawing-geometry.js',
  'drawings.js': 'src/client/js/drawings.js',
  'drawings.css': 'src/client/css/drawings.css',
  'handover-pdf.js': 'src/shared/handover-pdf.js',
  'pdf-branding.js': 'src/shared/pdf-branding.js',
  'assets/smart-tech.png': 'assets/branding/smart-tech.png',
  'maps.js': 'src/client/js/maps.js',
  'help.js': 'src/client/js/help.js',
  'demo.js': 'src/client/js/demo.js',
  'maps.css': 'src/client/css/maps.css',
  'release.json': 'src/client/release.json',
  'manifest.webmanifest': 'src/client/manifest.webmanifest',
  'editor.webmanifest': 'src/client/editor.webmanifest',
  'sw.js': 'src/client/sw.js',
  'styles.css': 'src/client/css/styles.css',
  'theme.css': 'src/client/css/theme.css',
  ...Object.fromEntries(
    ['live', 'app-reset', 'project-file', 'app', 'personal-store', 'pwa', 'rack3d', 'theme'].map(name => [
      name + '.js',
      'src/client/js/' + name + '.js'
    ])
  ),
  ...Object.fromEntries(['domain', 'i18n', 'locales'].map(name => [name + '.js', 'src/shared/' + name + '.js'])),
  ...Object.fromEntries(['favicon.ico', 'icon-192.png', 'icon-512.png'].map(name => [name, 'assets/icons/' + name])),
  'assets/DejaVuSans.ttf': 'assets/fonts/DejaVuSans.ttf',
  'assets/LICENSE_DEJAVU': 'assets/fonts/LICENSE_DEJAVU'
};

const packageSources = {
  'pdfkit.js': resolvePackageFile('pdfkit/js/pdfkit.standalone.js'),
  'pdfjs/pdf.mjs': path.join(pdfjsDir, 'legacy/build/pdf.mjs'),
  'pdfjs/pdf.worker.mjs': path.join(pdfjsDir, 'legacy/build/pdf.worker.mjs'),
  ...pdfjsAssets,
  'exceljs.min.js': resolvePackageFile('exceljs/dist/exceljs.min.js')
};

const publicFiles = Object.freeze({
  ...Object.fromEntries(Object.entries(localSources).map(([url, file]) => ['/' + url, path.join(root, file)])),
  ...Object.fromEntries(Object.entries(packageSources).map(([url, absPath]) => ['/' + url, absPath]))
});

module.exports = { root, publicFiles };
