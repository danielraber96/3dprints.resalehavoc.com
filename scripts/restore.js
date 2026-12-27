#!/usr/bin/env node
'use strict';

// Rebuilds the shop's data folder from a backup copy (the Google Drive,
// iCloud Drive or extra folder that Settings > Backups copies to), for
// example on a new Mac after the old one died.
//
//   npm run restore -- "/path/to/3D Shop backups"
//   npm run restore -- "/path/to/3D Shop backups" db-2026-12-20.json   (an older day)
//
// Stop the shop first. Anything already in the data folder is moved aside
// to data-before-restore-<time>, never deleted.

const fs = require('fs');
const path = require('path');

const [from, pick] = process.argv.slice(2);
const DATA = process.env.DATA_DIR || path.join(__dirname, '..', 'data');

function fail(msg) {
  console.error(`\n${msg}\n`);
  process.exit(1);
}

if (!from) fail('Say which folder to restore from, e.g.\n  npm run restore -- "$HOME/Library/CloudStorage/GoogleDrive-you@gmail.com/My Drive/3D Shop backups"');
if (!fs.existsSync(from) || !fs.statSync(from).isDirectory()) fail(`Folder not found: ${from}`);

const dbName = pick || (fs.existsSync(path.join(from, 'db-latest.json')) ? 'db-latest.json'
  : fs.readdirSync(from).filter((f) => /^db-\d{4}-\d{2}-\d{2}.*\.json$/.test(f)).sort().pop());
if (!dbName || !fs.existsSync(path.join(from, dbName))) fail(`No backup file (db-latest.json or db-YYYY-MM-DD.json) found in ${from}`);
if (path.basename(dbName) !== dbName) fail('Give just the file name of the backup, not a path.');

let db;
try {
  db = JSON.parse(fs.readFileSync(path.join(from, dbName), 'utf8'));
} catch (e) {
  fail(`${dbName} could not be read: ${e.message}. Try an older day: npm run restore -- "${from}" db-YYYY-MM-DD.json`);
}
if (!db || !Array.isArray(db.orders) || !db.settings) fail(`${dbName} doesn't look like a shop backup.`);

// Keep whatever is there now.
if (fs.existsSync(DATA) && fs.readdirSync(DATA).length) {
  const aside = `${DATA}-before-restore-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  fs.renameSync(DATA, aside);
  console.log(`Moved the current data folder aside to ${aside}`);
}
fs.mkdirSync(DATA, { recursive: true });

function copyDir(sub, to) {
  const src = path.join(from, sub);
  if (!fs.existsSync(src)) return 0;
  fs.mkdirSync(to, { recursive: true });
  let n = 0;
  for (const f of fs.readdirSync(src)) {
    if (f.startsWith('.') || f.endsWith('.tmp')) continue;
    if (!fs.statSync(path.join(src, f)).isFile()) continue;
    fs.copyFileSync(path.join(src, f), path.join(to, f));
    n += 1;
  }
  return n;
}

fs.writeFileSync(path.join(DATA, 'db.json'), JSON.stringify(db, null, 2));
const counts = {
  'product photos': copyDir('media', path.join(DATA, 'media')),
  'product models': copyDir('product-models', path.join(DATA, 'product-models')),
  'customer files': copyDir('uploads', path.join(DATA, 'uploads')),
  'keychain files': copyDir('keychains', path.join(DATA, 'keychains')),
};
// The daily backups too, so the admin still lists them.
const backups = path.join(DATA, 'backups');
fs.mkdirSync(backups, { recursive: true });
let b = 0;
for (const f of fs.readdirSync(from)) {
  if (/^db-\d{4}-\d{2}-\d{2}(-manual-\d{6})?\.json$/.test(f)) { fs.copyFileSync(path.join(from, f), path.join(backups, f)); b += 1; }
}

console.log(`\nRestored from ${dbName}: ${db.orders.length} orders, ${(db.products || []).length} products, ${(db.customers || []).length} customer accounts.`);
for (const [k, n] of Object.entries(counts)) console.log(`  ${n} ${k}`);
console.log(`  ${b} daily backups`);
console.log('\nStart the shop again (npm start, or log out and back in if it runs as a service).\n');
