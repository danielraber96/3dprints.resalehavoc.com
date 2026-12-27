'use strict';

// Copies to Google Drive (through the Google Drive for desktop folder) and
// restoring the shop from such a copy.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shop-drive-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.HOME = path.join(tmp, 'home'); // so ~/Library/CloudStorage is ours
const myDrive = path.join(tmp, 'home', 'Library', 'CloudStorage', 'GoogleDrive-me@example.com', 'My Drive');

const store = require('../lib/store');
const backups = require('../lib/backups');
const cfg = (extra = {}) => ({ automaticBackups: true, keepDays: 30, copyToGoogleDrive: true, googleDriveFolder: '3D Shop backups', googleDriveAccount: '', copyToICloudDrive: false, extraFolder: '', ...extra });
const out = path.join(myDrive, '3D Shop backups');

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('without Google Drive for desktop it says so', () => {
  const r = backups.copyOut(cfg());
  assert.strictEqual(r.results[0].ok, false);
  assert.match(r.results[0].error, /Google Drive for desktop/);
});

test('copies data, photos, models, kept customer files and keychain files; not unused quotes', () => {
  fs.mkdirSync(myDrive, { recursive: true });
  fs.mkdirSync(path.join(tmp, 'home', 'Library', 'CloudStorage', 'GoogleDrive-me@example.com', 'Shared drives'), { recursive: true });
  const d = store.get();
  d.orders.push({ id: 'o1', number: 'HP-1', items: [], totals: { total: 5 }, customer: { name: 'A' } });
  d.uploads.kept = { id: 'kept', ext: 'stl', orderId: 'o1' };
  d.uploads.temp = { id: 'temp', ext: 'stl', keptAt: null };
  store.save();
  fs.writeFileSync(path.join(store.UPLOAD_DIR, 'kept.stl'), 'solid kept');
  fs.writeFileSync(path.join(store.UPLOAD_DIR, 'temp.stl'), 'solid temp');
  fs.writeFileSync(path.join(store.MEDIA_DIR, 'photo.webp'), 'img');
  fs.writeFileSync(path.join(store.MODEL_DIR, 'm1.hpv'), 'model');
  fs.writeFileSync(path.join(store.KEYCHAIN_DIR, 'o1-0.stl'), 'solid kc');
  backups.daily(cfg());

  const r = backups.copyStatus(cfg());
  assert.match(r.targets[0], /Google Drive \(me@example\.com\) › 3D Shop backups/);
  assert.ok(r.last.results[0].ok, JSON.stringify(r.last));
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(out, 'db-latest.json'), 'utf8')).orders[0].number, 'HP-1');
  assert.ok(fs.readdirSync(out).some((f) => /^db-\d{4}-\d{2}-\d{2}\.json$/.test(f)), 'the daily backup');
  assert.ok(fs.existsSync(path.join(out, 'media', 'photo.webp')));
  assert.ok(fs.existsSync(path.join(out, 'product-models', 'm1.hpv')));
  assert.ok(fs.existsSync(path.join(out, 'uploads', 'kept.stl')));
  assert.ok(!fs.existsSync(path.join(out, 'uploads', 'temp.stl')), 'unused quick quotes stay off Drive');
  assert.ok(fs.existsSync(path.join(out, 'keychains', 'o1-0.stl')));
  assert.ok(!fs.readdirSync(out).some((f) => f.endsWith('.tmp')));

  // A new order shows up in the next hourly copy.
  d.orders.push({ id: 'o2', number: 'HP-2', items: [], totals: { total: 7 }, customer: { name: 'B' } });
  backups.copyOut(cfg());
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(out, 'db-latest.json'), 'utf8')).orders.length, 2);

  // A customer's file deleted in the shop is deleted from Drive too.
  delete d.uploads.kept;
  fs.rmSync(path.join(store.UPLOAD_DIR, 'kept.stl'));
  backups.copyOut(cfg());
  assert.ok(!fs.existsSync(path.join(out, 'uploads', 'kept.stl')));
});

test('picks the named account, and a wrong name is reported', () => {
  fs.mkdirSync(path.join(tmp, 'home', 'Library', 'CloudStorage', 'GoogleDrive-other@example.com', 'My Drive'), { recursive: true });
  assert.match(backups.googleDrive('me@').account, /^me@example\.com$/);
  assert.match(backups.googleDrive('other').account, /^other@/);
  assert.match(backups.googleDrive('nobody').error, /nobody/);
});

test('npm run restore rebuilds the data folder from the Drive copy', () => {
  const target = path.join(tmp, 'restored');
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, 'db.json'), '{"old":true}');
  const msg = execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'restore.js'), out], { env: { ...process.env, DATA_DIR: target }, encoding: 'utf8' });
  assert.match(msg, /2 orders/);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(target, 'db.json'), 'utf8')).orders.length, 2);
  assert.ok(fs.existsSync(path.join(target, 'media', 'photo.webp')));
  assert.ok(fs.existsSync(path.join(target, 'keychains', 'o1-0.stl')));
  assert.ok(fs.readdirSync(path.join(target, 'backups')).length >= 1);
  const aside = fs.readdirSync(tmp).find((f) => f.startsWith('restored-before-restore-'));
  assert.ok(aside, 'the old folder was moved aside, not deleted');
  assert.strictEqual(fs.readFileSync(path.join(tmp, aside, 'db.json'), 'utf8'), '{"old":true}');
});
