'use strict';

// Submitting a custom keychain order creates its printable STL file on disk,
// attaches it to the admin notification email, exposes STL + 3MF links in the
// admin queue and download endpoint, and cleans it up when the order is deleted.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const bcrypt = require('bcryptjs');
const nodemailer = require('nodemailer');
const { analyze } = require('../lib/mesh');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shop-kc-order-'));
process.env.DATA_DIR = path.join(root, 'data');

let base;
let server;
let store;
let adminCookie = '';
const sentMails = [];

// Intercept nodemailer so we can assert the exact admin email attachments.
const origCreateTransport = nodemailer.createTransport;
nodemailer.createTransport = () => ({
  async sendMail(mail) {
    sentMails.push(mail);
    return { messageId: 'test-msg' };
  },
});

async function api(method, url, body, { raw = false } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(adminCookie ? { Cookie: adminCookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const set = res.headers.getSetCookie?.() || [];
  if (set.length && url === '/api/admin/login') adminCookie = set.map((c) => c.split(';')[0]).join('; ');
  if (raw) return { status: res.status, headers: res.headers, buf: Buffer.from(await res.arrayBuffer()) };
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, headers: res.headers, json, text };
}

test.before(async () => {
  store = require('../lib/store');
  const d = store.get();
  const s = d.settings;
  s.general.publicUrl = '';
  s.payments.stripeEnabled = false;
  s.payments.allowPayLater = true;
  s.notifications.emailEnabled = true;
  s.notifications.smtpHost = 'smtp.test.local';
  s.notifications.fromAddress = 'shop@resalehavoc.com';
  s.notifications.notifyAdminEmail = 'owner@resalehavoc.com';
  s.notifications.attachKeychainStl = true;
  s.notifications.attachKeychain3mf = true;
  d.admins.push({ id: 'a1', username: 'boss', passwordHash: bcrypt.hashSync('secret-pass-123', 4), sessionVersion: 1, createdAt: new Date().toISOString() });
  store.save();

  const app = require('../server');
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      base = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
  const login = await api('POST', '/api/admin/login', { username: 'boss', password: 'secret-pass-123' });
  assert.strictEqual(login.status, 200);
});

test.after(async () => {
  nodemailer.createTransport = origCreateTransport;
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(root, { recursive: true, force: true });
});

test('keychain order creates STL on disk, emails STL+3MF to admin, and serves download', async () => {
  const res = await api('POST', '/api/orders', {
    customer: {
      name: 'Taylor Swift',
      email: 'taylor@example.com',
      shipTo: { line1: '100 Studio Way', city: 'Austin', state: 'TX', zip: '78701', country: 'United States' },
    },
    items: [
      { type: 'keychain', text: 'HAVOC', font: 'fredoka', shape: 'tag', size: 'medium', baseColor: 'Black', textColor: 'White', quantity: 2 },
    ],
    shippingId: 'standard',
    acceptedTerms: true,
    payMethod: 'later',
  });
  assert.strictEqual(res.status, 200, res.text);

  // Order saved with pre-generated STL file on disk
  const orders = store.get().orders;
  assert.strictEqual(orders.length, 1);
  const o = orders[0];
  const item = o.items[0];
  assert.ok(item.stlFile, 'stlFile recorded on order item');
  const diskPath = path.join(store.KEYCHAIN_DIR, item.stlFile);
  assert.ok(fs.existsSync(diskPath), 'STL file exists on disk immediately after order submission');
  const diskMesh = analyze(fs.readFileSync(diskPath), 'stl', 'mm');
  assert.ok(diskMesh.volumeMm3 > 1000, 'saved STL is a valid solid 3D mesh');

  // Wait briefly for async email dispatch
  for (let i = 0; i < 20 && !sentMails.some((m) => m.to === 'owner@resalehavoc.com'); i += 1) {
    await new Promise((r) => setTimeout(r, 25));
  }
  const adminMail = sentMails.find((m) => m.to === 'owner@resalehavoc.com');
  assert.ok(adminMail, 'admin notification email was sent');
  assert.ok(Array.isArray(adminMail.attachments) && adminMail.attachments.length === 2, 'STL and 3MF attached');
  const stlAtt = adminMail.attachments.find((a) => a.filename.endsWith('.stl'));
  const mfAtt = adminMail.attachments.find((a) => a.filename.endsWith('.3mf'));
  assert.ok(stlAtt && stlAtt.filename.includes('keychain-HAVOC.stl'), `unexpected stl filename: ${stlAtt?.filename}`);
  assert.ok(mfAtt && mfAtt.filename.includes('keychain-HAVOC.3mf'), `unexpected 3mf filename: ${mfAtt?.filename}`);
  assert.ok(analyze(stlAtt.content, 'stl', 'mm').volumeMm3 > 1000);
  assert.ok(adminMail.text.includes('format=stl'), 'admin text email includes direct STL link');
  assert.ok(adminMail.html.includes('Download STL'), 'admin HTML email includes Download STL link');

  // Admin download endpoint serves the STL directly
  const dl = await api('GET', `/api/admin/orders/${encodeURIComponent(o.id)}/keychain/0?format=stl`, null, { raw: true });
  assert.strictEqual(dl.status, 200);
  assert.ok(dl.headers.get('content-disposition').includes('keychain-HAVOC.stl'));
  assert.ok(analyze(dl.buf, 'stl', 'mm').volumeMm3 > 1000);

  // Print queue includes both STL (file) and 3MF (file3mf) links
  const q = await api('GET', '/api/admin/queue');
  assert.strictEqual(q.status, 200);
  assert.strictEqual(q.json.length, 1);
  assert.ok(q.json[0].file.includes('format=stl'));
  assert.ok(q.json[0].file3mf.includes('format=3mf'));

  // Deleting cancelled order cleans up the STL file on disk
  await api('PUT', `/api/admin/orders/${encodeURIComponent(o.id)}`, { status: 'Cancelled' });
  const del = await api('DELETE', `/api/admin/orders/${encodeURIComponent(o.id)}`);
  assert.strictEqual(del.status, 200);
  assert.strictEqual(fs.existsSync(diskPath), false, 'STL cleaned up when order deleted');
});
