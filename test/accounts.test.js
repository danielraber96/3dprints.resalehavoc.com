'use strict';

// Customer accounts: sign up, log in, order history, guest orders joining
// an account, password reset, deleting, and the admin list.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const bcrypt = require('bcryptjs');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shop-acct-'));
process.env.DATA_DIR = dataDir;

let base;
let server;
let store;
const jars = { a: '', b: '', admin: '' };

async function req(jar, method, url, body) {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(jars[jar] ? { Cookie: jars[jar] } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  const set = res.headers.getSetCookie?.() || [];
  if (set.length && jar) {
    const map = Object.fromEntries((jars[jar] || '').split('; ').filter(Boolean).map((c) => c.split(/=(.*)/s).slice(0, 2)));
    for (const c of set) { const [kv] = c.split(';'); const [k, v] = kv.split(/=(.*)/s); if (v) map[k] = v; else delete map[k]; }
    jars[jar] = Object.entries(map).map(([k, v]) => `${k}=${v}`).join('; ');
  }
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, text, headers: res.headers, set };
}

test.before(async () => {
  store = require('../lib/store');
  const d = store.get();
  const s = d.settings;
  s.general.publicUrl = '';
  s.pricing.taxRatePercent = 0;
  s.pricing.minimumOrderTotal = 0;
  s.checkout.termsCheckboxRequired = false;
  d.products.push({ id: 'cup', name: 'Cup', description: '', category: '', price: 10, compareAtPrice: null, stock: null, colors: 'Red', material: '', dimensions: '', images: [], featured: false, active: true, sortOrder: 0, createdAt: new Date().toISOString() });
  d.admins.push({ id: 'a1', username: 'boss', passwordHash: bcrypt.hashSync('secret-pass-123', 4), sessionVersion: 1, createdAt: new Date().toISOString() });
  store.save();
  const app = require('../server');
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => {
  server?.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
  setImmediate(() => process.exit(0));
});

const shipTo = { line1: '1 Main St', city: 'Boise', state: 'ID', zip: '83702', country: 'United States' };
const order = (jar, email, extra = {}) => req(jar, 'POST', '/api/orders', {
  items: [{ type: 'product', productId: 'cup', color: 'Red', quantity: 1 }], shippingId: 'standard',
  customer: { name: 'Alex Kim', email, phone: '555-0100', shipTo }, payMethod: 'later', ...extra,
});

test('sign up, log in, log out', async () => {
  let r = await req('a', 'GET', '/api/account');
  assert.strictEqual(r.json.customer, null);
  r = await req('a', 'POST', '/api/account/signup', { name: 'Alex Kim', email: 'Alex@Example.com', password: 'short' });
  assert.strictEqual(r.status, 400);
  r = await req('a', 'POST', '/api/account/signup', { name: 'Alex Kim', email: 'Alex@Example.com', password: 'longenough1' });
  assert.strictEqual(r.status, 200, r.text);
  const cookie = r.set.find((c) => c.startsWith('shop_customer='));
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Lax/i);
  assert.ok(!store.get().customers[0].passwordHash.includes('longenough1'));
  r = await req('a', 'GET', '/api/account');
  assert.strictEqual(r.json.customer.email, 'Alex@Example.com');
  assert.strictEqual(r.json.customer.passwordHash, undefined);
  r = await req('b', 'POST', '/api/account/signup', { name: 'X', email: 'alex@example.com', password: 'longenough1' });
  assert.strictEqual(r.status, 409, 'one account per email, any letter case');
  await req('a', 'POST', '/api/account/logout');
  assert.strictEqual((await req('a', 'GET', '/api/account')).json.customer, null);
  assert.strictEqual((await req('a', 'POST', '/api/account/login', { email: 'alex@example.com', password: 'wrong-password' })).status, 401);
  assert.strictEqual((await req('a', 'POST', '/api/account/login', { email: 'nobody@example.com', password: 'wrong-password' })).status, 401);
  r = await req('a', 'POST', '/api/account/login', { email: 'ALEX@example.com', password: 'longenough1' });
  assert.strictEqual(r.status, 200);
  // A changed cookie is not accepted.
  const forged = jars.a.replace(/shop_customer=([^.]+)\./, 'shop_customer=someoneelse.');
  const f = await fetch(`${base}/api/account`, { headers: { Cookie: forged } });
  assert.strictEqual((await f.json()).customer, null);
});

test('orders while logged in show in the account, with the details saved', async () => {
  let r = await order('a', 'alex@example.com');
  assert.strictEqual(r.status, 200, r.text);
  r = await req('a', 'GET', '/api/account');
  assert.strictEqual(r.json.orders.length, 1);
  assert.match(r.json.orders[0].url, /^\/order\?o=.+&t=[0-9a-f]{32}$/);
  const page = await req('', 'GET', `/api/orders/${r.json.orders[0].url.split('o=')[1].split('&')[0]}?t=${r.json.orders[0].url.split('t=')[1]}`);
  assert.strictEqual(page.status, 200, 'the history link opens the order');
  assert.strictEqual(page.json.linked, true);
  assert.deepStrictEqual(r.json.customer.shipTo, { line1: '1 Main St', line2: '', city: 'Boise', state: 'ID', zip: '83702', country: 'United States' });
  assert.strictEqual(r.json.customer.phone, '555-0100');
  // Saving details checks the address.
  r = await req('a', 'PUT', '/api/account', { name: 'Alex K', phone: '', shipTo: { ...shipTo, zip: '1' } });
  assert.strictEqual(r.status, 400);
  r = await req('a', 'PUT', '/api/account', { name: 'Alex K', phone: '', shipTo: null });
  assert.strictEqual(r.json.customer.shipTo, null);
});

test('guest checkout can make an account; other guest orders join after the email is confirmed', async () => {
  // An older guest order with the same email.
  const old = await order('', 'sam@example.com');
  assert.strictEqual(old.status, 200);
  let r = await order('b', 'sam@example.com', { createAccount: true, accountPassword: 'x' });
  assert.strictEqual(r.status, 400, 'password too short');
  r = await order('b', 'alex@example.com', { createAccount: true, accountPassword: 'longenough2' });
  assert.strictEqual(r.status, 409, 'email already has an account');
  r = await order('b', 'sam@example.com', { createAccount: true, accountPassword: 'longenough2' });
  assert.strictEqual(r.status, 200, r.text);
  r = await req('b', 'GET', '/api/account');
  assert.strictEqual(r.json.customer.email, 'sam@example.com');
  assert.strictEqual(r.json.orders.length, 1, 'only the order it was made with, until the email is confirmed');
  const customersLib = require('../lib/customers');
  const sam = store.get().customers.find((c) => c.email === 'sam@example.com');
  const token = customersLib.makeToken(store.get().sessionSecret, 'confirm', sam, 1);
  assert.strictEqual((await req('', 'POST', '/api/account/confirm', { token: token + 'x' })).status, 400);
  r = await req('', 'POST', '/api/account/confirm', { token });
  assert.strictEqual(r.json.linked, 1);
  r = await req('b', 'GET', '/api/account');
  assert.strictEqual(r.json.orders.length, 2);
  assert.strictEqual(r.json.customer.verified, true);
});

test('making an account from a guest order page', async () => {
  const g = await order('', 'lee@example.com');
  const u = new URL(g.json.orderUrl, base);
  const o = u.searchParams.get('o');
  const t = u.searchParams.get('t');
  assert.strictEqual((await req('', 'POST', '/api/account/from-order', { o, t: '0'.repeat(32), password: 'longenough3' })).status, 404);
  let r = await req('', 'POST', '/api/account/from-order', { o, t, password: 'longenough3' });
  assert.strictEqual(r.status, 200, r.text);
  assert.strictEqual(r.json.orders.length, 1);
  assert.deepStrictEqual(r.json.customer.shipTo.city, 'Boise');
  // Someone logged in with another email can't take it.
  r = await req('a', 'POST', '/api/account/from-order', { o, t });
  assert.strictEqual(r.status, 409);
});

test('password change and reset log out other devices', async () => {
  const before = jars.a;
  let r = await req('a', 'POST', '/api/account/password', { currentPassword: 'nope-nope', newPassword: 'newpassword1' });
  assert.strictEqual(r.status, 400);
  r = await req('a', 'POST', '/api/account/password', { currentPassword: 'longenough1', newPassword: 'newpassword1' });
  assert.strictEqual(r.status, 200);
  assert.ok((await req('a', 'GET', '/api/account')).json.customer, 'this device stays logged in');
  const stale = await fetch(`${base}/api/account`, { headers: { Cookie: before } });
  assert.strictEqual((await stale.json()).customer, null, 'the old cookie no longer works');
  // Email isn't set up in tests: forgot says so, the same for any email.
  assert.strictEqual((await req('', 'POST', '/api/account/forgot', { email: 'nobody@example.com' })).status, 409);
  const customersLib = require('../lib/customers');
  const alex = store.get().customers.find((c) => c.email === 'Alex@Example.com');
  const token = customersLib.makeToken(store.get().sessionSecret, 'reset', alex, 1);
  r = await req('', 'POST', '/api/account/reset', { token, password: 'resetpass99' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await req('', 'POST', '/api/account/reset', { token, password: 'again-again1' })).status, 400, 'a reset link works once');
  assert.strictEqual((await req('a', 'GET', '/api/account')).json.customer, null);
  assert.strictEqual((await req('a', 'POST', '/api/account/login', { email: 'alex@example.com', password: 'resetpass99' })).status, 200);
});

test('admin list, deleting accounts keeps the orders', async () => {
  assert.strictEqual((await req('admin', 'GET', '/api/admin/customers')).status, 401);
  await req('admin', 'POST', '/api/admin/login', { username: 'boss', password: 'secret-pass-123' });
  let r = await req('admin', 'GET', '/api/admin/customers');
  assert.strictEqual(r.json.length, 3);
  assert.ok(!JSON.stringify(r.json).includes('passwordHash'));
  const orders = store.get().orders.length;
  r = await req('a', 'DELETE', '/api/account', { password: 'wrong-wrong' });
  assert.strictEqual(r.status, 400);
  r = await req('a', 'DELETE', '/api/account', { password: 'resetpass99' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(store.get().orders.length, orders);
  assert.strictEqual((await req('admin', 'GET', '/api/admin/customers')).json.length, 2);
  const lee = store.get().customers.find((c) => c.email === 'lee@example.com');
  r = await req('admin', 'DELETE', `/api/admin/customers/${lee.id}`);
  assert.strictEqual(r.status, 200);
  assert.ok(!store.get().orders.some((o) => o.customerId === lee.id));
  // Turned off: no logins.
  store.get().settings.customers.accountsEnabled = false;
  assert.strictEqual((await req('b', 'GET', '/api/account')).json.customer, null);
  assert.strictEqual((await req('', 'POST', '/api/account/login', { email: 'sam@example.com', password: 'longenough2' })).status, 403);
  const page = await req('', 'GET', '/account');
  assert.match(page.text, /noindex/);
});
