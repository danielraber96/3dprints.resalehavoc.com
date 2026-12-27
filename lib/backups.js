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
// Google Drive and/or iCloud Drive (each synced to its company's servers by
// its Mac app) and/or another folder, such as an external drive, so a dead
// Mac doesn't take the orders or the customers' files with it.

const ICLOUD = path.join(os.homedir(), 'Library', 'Mobile Documents', 'com~apple~CloudDocs');
const ICLOUD_SUB = '3D Shop backups';
const CLOUD_STORAGE = path.join(os.homedir(), 'Library', 'CloudStorage');
const LATEST = 'db-latest.json';

// The "My Drive" folder that Google Drive for desktop puts under
// ~/Library/CloudStorage/GoogleDrive-<account>. account: part of the account
// name, to pick one when several Google accounts are signed in.
function googleDrive(account = '') {
  if (!fs.existsSync(CLOUD_STORAGE)) return { error: 'Google Drive for desktop is not installed or not signed in on this Mac.' };
  const want = String(account || '').trim().toLowerCase();
  const roots = fs.readdirSync(CLOUD_STORAGE).filter((f) => f.startsWith('GoogleDrive-') && (!want || f.toLowerCase().includes(want))).sort();
  if (!roots.length) return { error: want ? `No Google Drive signed in as "${account}" on this Mac.` : 'Google Drive for desktop is not installed or not signed in on this Mac.' };
  const root = path.join(CLOUD_STORAGE, roots[0]);
  // "My Drive" is named in the Mac's language (e.g. "Meine Ablage"); it's the
  // folder that isn't shared drives or shortcuts.
  const mine = ['My Drive', ...fs.readdirSync(root).filter((f) => !f.startsWith('.') && !/^(Shared drives|Other computers)$/i.test(f))]
    .find((f) => fs.existsSync(path.join(root, f)) && fs.statSync(path.join(root, f)).isDirectory());
  if (!mine) return { error: 'Google Drive is signed in but its My Drive folder was not found.' };
  return { folder: path.join(root, mine), account: roots[0].slice('GoogleDrive-'.length) };
}
let lastCopy = null; // { at, results: [{ folder, ok, error, files }] }

function targets(cfg) {
  const out = [];
  if (cfg?.copyToGoogleDrive) {
    const g = googleDrive(cfg.googleDriveAccount);
    const sub = String(cfg.googleDriveFolder || '').trim().replace(/[/\\:]/g, '-').replace(/^\.+/, '') || ICLOUD_SUB;
    out.push(g.error ? { label: 'Google Drive', error: g.error } : { label: `Google Drive (${g.account}) › ${sub}`, folder: path.join(g.folder, sub), create: true });
  }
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
// keep(name): which files to copy (all by default). exact: also remove files
// from `to` that are gone from `from` (for customers' files, which should not
// outlive their deletion here).
function mirror(from, to, { keep = () => true, exact = false } = {}) {
  if (!fs.existsSync(from)) return 0;
  fs.mkdirSync(to, { recursive: true });
  let n = 0;
  const wanted = new Set();
  for (const f of fs.readdirSync(from)) {
    if (f.startsWith('.') || f.endsWith('.tmp') || !keep(f)) continue;
    const src = path.join(from, f);
    const st = fs.statSync(src);
    if (!st.isFile()) continue;
    wanted.add(f);
    const dst = path.join(to, f);
    if (fs.existsSync(dst)) {
      const d = fs.statSync(dst);
      if (d.size === st.size && d.mtimeMs >= st.mtimeMs - 2000) continue;
    }
    fs.copyFileSync(src, `${dst}.tmp`);
    fs.renameSync(`${dst}.tmp`, dst);
    n += 1;
  }
  if (exact) {
    for (const f of fs.readdirSync(to)) if (!f.startsWith('.') && !wanted.has(f)) fs.rmSync(path.join(to, f), { force: true });
  }
  return n;
}

// Customers' uploads that belong to something (an order, a saved quote, a
// quote request); quick quotes that were never used are left out.
function keptUploads() {
  const names = new Set();
  for (const u of Object.values(store.get().uploads || {})) {
    if (u && (u.orderId || u.keptAt || u.saved || u.requestId)) names.add(`${u.id}.${u.ext}`);
  }
  return names;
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
      // The latest data, so at most an hour of orders is missing from a copy.
      const tmp = path.join(x.folder, `${LATEST}.tmp`);
      fs.writeFileSync(tmp, JSON.stringify(store.get(), null, 2));
      fs.renameSync(tmp, path.join(x.folder, LATEST));
      // Files that are not inside the data file: product photos and models,
      // customers' uploaded models, and generated keychain print files.
      files += mirror(store.MEDIA_DIR, path.join(x.folder, 'media'));
      if (store.MODEL_DIR) files += mirror(store.MODEL_DIR, path.join(x.folder, 'product-models'));
      const kept = keptUploads();
      files += mirror(store.UPLOAD_DIR, path.join(x.folder, 'uploads'), { keep: (f) => kept.has(f), exact: true });
      if (store.KEYCHAIN_DIR) files += mirror(store.KEYCHAIN_DIR, path.join(x.folder, 'keychains'), { exact: true });
      const cutoff = Date.now() - keep * 86400000;
      for (const f of fs.readdirSync(x.folder)) {
        if (NAME_RE.test(f) && fs.statSync(path.join(x.folder, f)).mtimeMs < cutoff) fs.unlinkSync(path.join(x.folder, f));
      }
      return { folder: x.label, ok: true, files };
    } catch (e) {
      // macOS answers "resource deadlock avoided" (-11) when a background
      // program writes into Google Drive's own folder. A plain folder that
      // Drive for desktop backs up works instead.
      const deadlock = /EDEADLK|system error -11\b/.test(`${e.code} ${e.message}`);
      const hint = deadlock && x.label.startsWith('Google Drive')
        ? 'macOS doesn\'t let the shop write into Google Drive\'s own folder while it runs in the background. Instead, turn this off, put a normal folder such as /Users/you/ShopBackups in Extra folder, and add that folder in Google Drive for desktop under Settings › My Computer › Add folder (see MANUAL-SETUP.md).'
        : e.message;
      return { folder: x.label, ok: false, error: hint };
    }
  });
  lastCopy = { at: new Date().toISOString(), results };
  for (const r of results) if (!r.ok) console.error(`Backup copy to ${r.folder} failed: ${r.error}`);
  return lastCopy;
}

// Runs every hour: makes today's backup if there isn't one yet, removes old
// ones, and copies everything off this Mac.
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

module.exports = { list, pathOf, make, daily, copyOut, copyStatus, googleDrive, DIR, ICLOUD, CLOUD_STORAGE };
