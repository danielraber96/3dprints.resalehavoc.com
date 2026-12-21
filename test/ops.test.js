'use strict';

// Running the shop: backups copied off the data folder, tracking numbers
// from a Pirate Ship spreadsheet, "Buy again", and old model files removed.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const bcrypt = require('bcryptjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shop-ops-'));
const dataDir = path.join(root, 'data');
const home = path.join(root, 'home');
const icloud = path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs');
const drive = path.join(root, 'drive');
fs.mkdirSync(icloud, { recursive: true });
fs.mkdirSync(drive);
process.env.DATA_DIR = dataDir;
process.env.HOME = home;

let base;
let server;
let store;
const jars = { admin: '', cust: '' };
async function req(jar, method, url, body) {
  const res = await fetch(base + url, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(jars[jar] ? { Cookie: jars[jar] } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const set = res.headers.getSetCookie?.() || [];
  if (set.length && jar) jars[jar] = set.map((c) => c.split(';')[0]).join('; ');
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, text };
}

const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();
const order = (id, number, status, at, extra = {}) => ({
  id, number, createdAt: at, status, customer: { name: 'Pat Doe', email: 'pat@example.com', phone: '', address: '1 Main St\nBoise, ID 83702', shipTo: { line1: '1 Main St', line2: '', city: 'Boise', state: 'ID', zip: '83702', country: 'United States' } },
  items: [{ type: 'product', productId: 'cup', name: 'Cup', color: 'Red', quantity: 2, unitPrice: 10, lineTotal: 20 }],
  totals: { subtotal: 20, shipping: 5, shippingId: 'standard', shippingName: 'Standard', tax: 0, total: 25 }, payment: { method: 'invoice', status: 'paid' },
  tracking: { carrier: '', number: '', url: '' }, notes: '', adminNotes: '', history: [{ at, status }], ...extra,
});

test.before(async () => {
  store = require('../lib/store');
  const d = store.get();
  const s = d.settings;
  s.general.publicUrl = '';
  s.backups.extraFolder = drive;
  s.quoting.deleteOrderFilesAfterDays = 30;
  d.products.push({ id: 'cup', name: 'Cup', description: '', category: '', price: 10, compareAtPrice: null, stock: null, colors: 'Red', material: '', dimensions: '', images: [], featured: false, active: true, sortOrder: 0, createdAt: daysAgo(100) });
  d.admins.push({ id: 'a1', username: 'boss', passwordHash: bcrypt.hashSync('secret-pass-123', 4), sessionVersion: 1, createdAt: daysAgo(100) });
  // Model files: one from an order finished long ago, one recent, one still printing.
  const metrics = { sizeMm: [10, 10, 10], volumeMm3: 1000, surfaceMm2: 600, triangles: 12 };
  for (const [id, orderId] of [['oldfile', 'o-old'], ['newfile', 'o-new'], ['busyfile', 'o-busy']]) {
    d.uploads[id] = { id, ext: 'stl', fileName: `${id}.stl`, metrics, createdAt: daysAgo(100), keptAt: daysAgo(100), orderId };
    fs.writeFileSync(path.join(store.UPLOAD_DIR, `${id}.stl`), 'solid x\nendsolid x\n');
  }
  const custom = (uploadId) => ({ type: 'custom', uploadId, fileName: `${uploadId}.stl`, quantity: 1, options: { quantity: 1 }, estimate: { grams: 5, hours: 1 }, breakdown: { unitPrice: 5 }, lineTotal: 5 });
  d.orders.push(
    order('o-old', 'HP-2001', 'Completed', daysAgo(60), { items: [custom('oldfile')] }),
    order('o-new', 'HP-2002', 'Completed', daysAgo(5), { items: [custom('newfile')] }),
    order('o-busy', 'HP-2003', 'Printing', daysAgo(90), { items: [custom('busyfile')] }),
    order('o-ship', 'HP-2004', 'Ready', daysAgo(1)),
  );
  store.save();
  const app = require('../server');
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => {
  server?.close();
  fs.rmSync(root, { recursive: true, force: true });
  setImmediate(() => process.exit(0));
});

test('backups are copied to iCloud Drive and the extra folder', async () => {
  const backups = require('../lib/backups');
  const inCloud = fs.readdirSync(path.join(icloud, '3D Shop backups'));
  assert.ok(inCloud.some((f) => /^db-\d{4}-\d{2}-\d{2}\.json$/.test(f)), 'daily backup copied to iCloud Drive');
  assert.ok(fs.readdirSync(drive).some((f) => f.startsWith('db-')), 'and to the extra folder');
  fs.writeFileSync(path.join(store.MEDIA_DIR, 'photo.jpg'), 'jpg');
  await req('admin', 'POST', '/api/admin/login', { username: 'boss', password: 'secret-pass-123' });
  const r = await req('admin', 'POST', '/api/admin/backups');
  assert.strictEqual(r.status, 200);
  assert.ok(fs.existsSync(path.join(drive, r.json.name)), 'a manual backup is copied too');
  assert.ok(fs.existsSync(path.join(drive, 'media', 'photo.jpg')), 'product photos are copied');
  const st = await req('admin', 'GET', '/api/admin/backup-copies');
  assert.strictEqual(st.json.last.results.length, 2);
  assert.ok(st.json.last.results.every((x) => x.ok));
  // A drive that isn't plugged in is reported, not created on the Mac's disk.
  const gone = path.join(root, 'unplugged', 'Shop');
  const res = backups.copyOut({ keepDays: 30, copyToICloudDrive: false, extraFolder: gone });
  assert.strictEqual(res.results[0].ok, false);
  assert.match(res.results[0].error, /plugged in/);
  assert.ok(!fs.existsSync(gone));
  // Settings must be a full path.
  const s = (await req('admin', 'GET', '/api/admin/settings')).json.settings;
  s.backups.extraFolder = 'relative/folder';
  assert.strictEqual((await req('admin', 'PUT', '/api/admin/settings', s)).status, 400);
  s.backups.extraFolder = drive;
  assert.strictEqual((await req('admin', 'PUT', '/api/admin/settings', s)).status, 200);
});

test('model files go once the order is finished for the set number of days', () => {
  const d = store.get();
  assert.ok(!d.uploads.oldfile && !fs.existsSync(path.join(store.UPLOAD_DIR, 'oldfile.stl')), 'finished 60 days ago: deleted');
  assert.strictEqual(d.orders.find((o) => o.id === 'o-old').items[0].fileDeleted, true);
  assert.ok(d.uploads.newfile && fs.existsSync(path.join(store.UPLOAD_DIR, 'newfile.stl')), 'finished 5 days ago: kept');
  assert.ok(d.uploads.busyfile, 'still printing: kept, however old');
});

test('tracking numbers from a Pirate Ship spreadsheet', async () => {
  const csv = [
    'Created Date,Recipient,Zip,Carrier,Service,Tracking Number,Rubber Stamp 1',
    '2026-12-20,Pat Doe,83702,USPS,Ground Advantage,9400111899223344556677,HP-2004',
    '2026-12-20,Somebody Else,10001,USPS,Priority,9400111899223344550000,',
  ].join('\n');
  let r = await req('admin', 'POST', '/api/admin/tracking-import/preview', { csv: 'name,zip\nx,1' });
  assert.strictEqual(r.status, 400);
  r = await req('admin', 'POST', '/api/admin/tracking-import/preview', { csv });
  assert.strictEqual(r.status, 200, r.text);
  assert.strictEqual(r.json.matches.length, 1);
  assert.deepStrictEqual([r.json.matches[0].number, r.json.matches[0].carrier, r.json.matches[0].tracking], ['HP-2004', 'USPS', '9400111899223344556677']);
  assert.strictEqual(r.json.unmatched.length, 1);
  assert.strictEqual(r.json.shippedStatus, 'Shipped');
  // Applying uses the normal order update.
  r = await req('admin', 'PUT', '/api/admin/orders/o-ship', { status: 'Shipped', tracking: { carrier: 'USPS', number: '9400111899223344556677' }, notifyCustomer: false });
  assert.strictEqual(r.json.status, 'Shipped');
  assert.match(r.json.tracking.url, /usps\.com.*9400111899223344556677/);
  r = await req('admin', 'POST', '/api/admin/tracking-import/preview', { csv });
  assert.strictEqual(r.json.matches[0].already, true);
  assert.strictEqual((await req('', 'POST', '/api/admin/tracking-import/preview', { csv })).status, 401);
});

test('buy again puts a past order back in the cart', async () => {
  await req('cust', 'POST', '/api/account/signup', { name: 'Pat Doe', email: 'pat@example.com', password: 'longenough1' });
  const c = store.get().customers[0];
  for (const o of store.get().orders) o.customerId = c.id;
  let r = await req('cust', 'GET', '/api/account/orders/HP-2004/again');
  assert.deepStrictEqual(r.json.items, [{ type: 'product', productId: 'cup', color: 'Red', quantity: 2 }]);
  const priced = await req('', 'POST', '/api/cart/price', { items: r.json.items, shippingId: 'standard' });
  assert.strictEqual(priced.json.problems.length, 0, 'the cart accepts them');
  r = await req('cust', 'GET', '/api/account/orders/HP-2001/again');
  assert.strictEqual(r.json.items.length, 0);
  assert.match(r.json.skipped[0], /no longer kept/);
  r = await req('cust', 'GET', '/api/account/orders/HP-2002/again');
  assert.strictEqual(r.json.items[0].uploadId, 'newfile');
  store.get().products[0].active = false;
  r = await req('cust', 'GET', '/api/account/orders/HP-2004/again');
  assert.deepStrictEqual(r.json.skipped, ['Cup']);
  assert.strictEqual((await req('', 'GET', '/api/account/orders/HP-2004/again')).status, 401);
  for (const o of store.get().orders) delete o.customerId;
  assert.strictEqual((await req('cust', 'GET', '/api/account/orders/HP-2004/again')).status, 404, 'only your own orders');
});
