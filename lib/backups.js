'use strict';

// Daily copies of the data file (orders, products, settings, admin users) in
// data/backups, kept for the number of days set under Settings > Backups.

const fs = require('fs');
const path = require('path');
const store = require('./store');

const DIR = path.join(store.DATA_DIR, 'backups');
const NAME_RE = /^db-\d{4}-\d{2}-\d{2}(-manual-\d{6})?\.json$/;

function list() {
  if (!fs.existsSync(DIR)) return [];
  return fs.readdirSync(DIR).filter((f) => NAME_RE.test(f)).sort().reverse().map((name) => {
    const st = fs.statSync(path.join(DIR, name));
    return { name, size: st.size, createdAt: st.mtime.toISOString() };
  });
}

// A backup file's full path, or null for anything that isn't one.
function pathOf(name) {
  return NAME_RE.test(name) && fs.existsSync(path.join(DIR, name)) ? path.join(DIR, name) : null;
}

function make(manual = false) {
  fs.mkdirSync(DIR, { recursive: true });
  const now = new Date().toISOString();
  const name = `db-${now.slice(0, 10)}${manual ? `-manual-${now.slice(11, 19).replace(/:/g, '')}` : ''}.json`;
  const tmp = path.join(DIR, `${name}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(store.get(), null, 2));
  fs.renameSync(tmp, path.join(DIR, name));
  return { name };
}

// Makes today's backup if there isn't one yet, and removes old ones.
function daily(cfg) {
  try {
    if (!cfg?.automaticBackups) return;
    const today = `db-${new Date().toISOString().slice(0, 10)}.json`;
    if (!fs.existsSync(path.join(DIR, today))) make();
    const keep = Math.max(1, Number(cfg.keepDays) || 30);
    const cutoff = Date.now() - keep * 86400000;
    for (const b of list()) if (Date.parse(b.createdAt) < cutoff) fs.unlinkSync(path.join(DIR, b.name));
  } catch (e) {
    console.error('Backup failed:', e.message);
  }
}

module.exports = { list, pathOf, make, daily, DIR };
