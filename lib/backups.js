'use strict';

// Daily copies of the data file (orders, products, settings, admin users) in
// data/backups, kept for the number of days set under Settings > Backups.

const fs = require('fs');
const os = require('os');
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

// ---------- copies off this folder ----------
// The backups above sit on the same disk as the shop. These copies go to
// iCloud Drive (synced to Apple's servers) and/or another folder, such as
// an external drive, so a dead Mac doesn't take the orders with it.

const ICLOUD = path.join(os.homedir(), 'Library', 'Mobile Documents', 'com~apple~CloudDocs');
const ICLOUD_SUB = '3D Shop backups';
let lastCopy = null; // { at, results: [{ folder, ok, error, files }] }

function targets(cfg) {
  const out = [];
  if (cfg?.copyToICloudDrive) {
    out.push(fs.existsSync(ICLOUD)
      ? { label: 'iCloud Drive', folder: path.join(ICLOUD, ICLOUD_SUB), create: true }
      : { label: 'iCloud Drive', error: 'iCloud Drive is not turned on for this Mac (System Settings › Apple Account › iCloud › iCloud Drive).' });
  }
  const extra = String(cfg?.extraFolder || '').trim();
  if (extra) {
    // The folder must already exist: if an external drive isn't plugged in,
    // creating its path would quietly write to the Mac's own disk instead.
    out.push(fs.existsSync(extra) && fs.statSync(extra).isDirectory()
      ? { label: extra, folder: extra, create: false }
      : { label: extra, error: 'This folder was not found. Is the drive plugged in?' });
  }
  return out;
}

// Copies files from `from` into `to` that are missing or changed there.
function mirror(from, to) {
  if (!fs.existsSync(from)) return 0;
  fs.mkdirSync(to, { recursive: true });
  let n = 0;
  for (const f of fs.readdirSync(from)) {
    if (f.startsWith('.')) continue;
    const src = path.join(from, f);
    const st = fs.statSync(src);
    if (!st.isFile()) continue;
    const dst = path.join(to, f);
    if (fs.existsSync(dst) && fs.statSync(dst).size === st.size) continue;
    fs.copyFileSync(src, dst);
    n += 1;
  }
  return n;
}

function copyOut(cfg) {
  const t = targets(cfg);
  if (!t.length) return null;
  const keep = Math.max(1, Number(cfg.keepDays) || 30);
  const results = t.map((x) => {
    if (x.error) return { folder: x.label, ok: false, error: x.error };
    try {
      if (x.create) fs.mkdirSync(x.folder, { recursive: true });
      let files = mirror(DIR, x.folder);
      // Product photos too: they are not inside the data file.
      files += mirror(store.MEDIA_DIR, path.join(x.folder, 'media'));
      const cutoff = Date.now() - keep * 86400000;
      for (const f of fs.readdirSync(x.folder)) {
        if (NAME_RE.test(f) && fs.statSync(path.join(x.folder, f)).mtimeMs < cutoff) fs.unlinkSync(path.join(x.folder, f));
      }
      return { folder: x.label, ok: true, files };
    } catch (e) {
      return { folder: x.label, ok: false, error: e.message };
    }
  });
  lastCopy = { at: new Date().toISOString(), results };
  for (const r of results) if (!r.ok) console.error(`Backup copy to ${r.folder} failed: ${r.error}`);
  return lastCopy;
}

// Makes today's backup if there isn't one yet, removes old ones, and copies
// them off this folder.
function daily(cfg) {
  try {
    if (!cfg?.automaticBackups) return;
    const today = `db-${new Date().toISOString().slice(0, 10)}.json`;
    if (!fs.existsSync(path.join(DIR, today))) make();
    const keep = Math.max(1, Number(cfg.keepDays) || 30);
    const cutoff = Date.now() - keep * 86400000;
    for (const b of list()) if (Date.parse(b.createdAt) < cutoff) fs.unlinkSync(path.join(DIR, b.name));
    copyOut(cfg);
  } catch (e) {
    console.error('Backup failed:', e.message);
  }
}

const copyStatus = (cfg) => ({ targets: targets(cfg).map((x) => x.label), last: lastCopy });

module.exports = { list, pathOf, make, daily, copyOut, copyStatus, DIR, ICLOUD };
