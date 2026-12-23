'use strict';

// Fixes from the security and bug review, plus the Google product feed and
// phone alerts.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const http = require('http');
const path = require('path');
const bcrypt = require('bcryptjs');
const { fakeStripe } = require('./fake-stripe');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shop-review-'));
process.env.DATA_DIR = dataDir;
const fake = fakeStripe();

// Stands in for ntfy: keeps the alerts it is sent.
const alertsGot = [];
const ntfy = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    alertsGot.push({ url: req.url, title: req.headers.title, tags: req.headers.tags, body });
    res.end('{}');
  });
});

let base;
let server;
let store;
let app;
let cookie = '';

async function req(method, url, body, { anon = false, cookies = null } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookies ? { Cookie: cookies } : cookie && !anon ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  const set = res.headers.getSetCookie?.() || [];
  if (set.length && !anon && !cookies) cookie = set.map((c) => c.split(';')[0]).join('; ');
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, text, headers: res.headers };
}

const shipTo = { line1: '12 Elm St', line2: '', city: 'Albany', state: 'NY', zip: '12207', country: 'United States' };
const customer = { name: 'Pat Doe', email: 'pat@example.com', phone: '', shipTo };
const vase = (quantity = 1) => ({ type: 'product', productId: 'vase', color: 'Blue', quantity });
const s = () => store.get().settings;
const product = () => store.get().products.find((p) => p.id === 'vase');
const waitFor = async (fn) => { for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 20)); return fn(); };

test.before(async () => {
  process.env.STRIPE_API_HOST = await fake.listen();
  await new Promise((r) => ntfy.listen(0, '127.0.0.1', r));
  store = require('../lib/store');
  const d = store.get();
  const st = d.settings;
  st.general.publicUrl = 'http://shop.test';
  st.payments.stripeEnabled = true;
  st.payments.stripeSecretKey = 'sk_test_fake123';
  st.payments.allowPayLater = true;
  st.pricing.taxRatePercent = 5;
  st.pricing.minimumOrderTotal = 0;
  st.checkout.termsCheckboxRequired = false;
  st.giftCards.enabled = true;
  // Straight into the store: the settings form only allows https servers.
  Object.assign(st.phoneAlerts, { enabled: true, topic: 'shop-testtopic123', server: `http://127.0.0.1:${ntfy.address().port}` });
  d.products.push({ id: 'vase', name: 'Vase <b>', description: 'A blue vase', category: 'Home', price: 20, compareAtPrice: 25, stock: 50, colors: 'Blue, Red', material: 'PLA', dimensions: '', images: ['/media/vase.webp'], featured: false, active: true, sortOrder: 0, weightGrams: 120, createdAt: new Date().toISOString() });
  d.products.push({ id: 'hidden', name: 'Hidden', description: '', category: '', price: 5, stock: null, colors: '', images: [], active: false, sortOrder: 1, createdAt: new Date().toISOString() });
  d.admins.push({ id: 'a1', username: 'boss', passwordHash: bcrypt.hashSync('secret-pass-123', 4), sessionVersion: 1, createdAt: new Date().toISOString() });
  store.save();
  app = require('../server');
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  assert.strictEqual((await req('POST', '/api/admin/login', { username: 'boss', password: 'secret-pass-123' })).status, 200);
});

test.after(async () => {
  server?.close();
  ntfy.close();
  await fake.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
  setImmediate(() => process.exit(0));
});

test('upload ids like __proto__ find nothing', async () => {
  for (const url of ['/api/quote/keep', '/api/quote/price', '/api/quote/save']) {
    const r = await req('POST', url, { uploadId: '__proto__', options: {} }, { anon: true });
    assert.ok(r.status >= 400, `${url} answered ${r.status}`);
  }
  const r = await req('POST', '/api/quote-requests', { name: 'X', email: 'x@example.com', message: 'Hello there, a question', uploadId: '__proto__' }, { anon: true });
  assert.ok(r.status === 200 || r.status >= 400);
  assert.strictEqual(({}).keptAt, undefined);
  assert.strictEqual(({}).requestId, undefined);
});

test('cancelling an unpaid card order closes its Stripe page and gives stock back once', async () => {
  const start = product().stock;
  let r = await req('POST', '/api/orders', { items: [vase(3)], shippingId: 'standard', customer, payMethod: 'card' }, { anon: true });
  assert.strictEqual(r.status, 200, r.text);
  const o = store.get().orders.find((x) => x.number === r.json.number);
  assert.strictEqual(product().stock, start - 3);
  r = await req('PUT', `/api/admin/orders/${o.id}`, { status: s().orders.cancelledStatus });
  assert.strictEqual(r.status, 200, r.text);
  assert.strictEqual(o.payment.status, 'expired');
  assert.strictEqual(product().stock, start);
  await waitFor(() => fake.sessions.get(o.payment.sessionId).status === 'expired');
  assert.strictEqual(fake.sessions.get(o.payment.sessionId).status, 'expired', 'the Stripe page was closed');
  // Expiry running again (webhook or timer) changes nothing.
  o.payment.status = 'unpaid';
  o.payment.startedAt = new Date(Date.now() - 86400000).toISOString();
  await app.locals.jobs.expireUnpaidOrders();
  assert.strictEqual(product().stock, start, 'not given back twice');
  // Reopening and cancelling again doesn't add stock either.
  o.payment.status = 'expired';
  await req('PUT', `/api/admin/orders/${o.id}`, { status: 'New' });
  await req('PUT', `/api/admin/orders/${o.id}`, { status: s().orders.cancelledStatus });
  assert.strictEqual(product().stock, start);
});

test('a cancelled order that gets paid anyway takes its stock and gift card amount again', async () => {
  const giftcards = require('../lib/giftcards');
  const card = giftcards.create(store.get(), { amount: 5 });
  const start = product().stock;
  let r = await req('POST', '/api/orders', { items: [vase(2)], shippingId: 'standard', customer, payMethod: 'card', giftCardCode: card.code }, { anon: true });
  assert.strictEqual(r.status, 200, r.text);
  const o = store.get().orders.find((x) => x.number === r.json.number);
  assert.strictEqual(card.balance, 0);
  await req('PUT', `/api/admin/orders/${o.id}`, { status: s().orders.cancelledStatus });
  assert.strictEqual(card.balance, 5);
  assert.strictEqual(product().stock, start);
  // The customer had the page open and pays at the last second.
  fake.sessions.get(o.payment.sessionId).status = 'open';
  fake.pay(o.payment.sessionId);
  const tok = new URL(r.json.orderUrl).searchParams.get('t');
  r = await req('GET', `/api/orders/${o.id}?t=${tok}&session_id=${o.payment.sessionId}`, null, { anon: true });
  assert.strictEqual(o.payment.status, 'paid');
  assert.strictEqual(card.balance, 0, 'gift card amount taken again');
  assert.strictEqual(product().stock, start - 2, 'stock taken again');
});

test('orders placed at the same moment cannot overspend a gift card', async () => {
  const giftcards = require('../lib/giftcards');
  const card = giftcards.create(store.get(), { amount: 30 });
  const results = await Promise.all([1, 2, 3, 4, 5].map((n) => req('POST', '/api/orders', {
    items: [vase()], shippingId: 'standard', payMethod: 'later', giftCardCode: card.code,
    customer: { ...customer, email: `race${n}@example.com` }, createAccount: true, accountPassword: `long-password-${n}`,
  }, { anon: true })));
  assert.ok(results.some((r) => r.status === 200));
  assert.ok(card.balance >= 0, `balance went to ${card.balance}`);
  const used = card.uses.filter((u) => !u.released).reduce((a, u) => a + u.amount, 0);
  assert.strictEqual(Math.round(used * 100) / 100, 30);
});

test('Stripe Tax is not used when a gift card pays part of the order', async () => {
  const giftcards = require('../lib/giftcards');
  const card = giftcards.create(store.get(), { amount: 10 });
  s().payments.stripeCalculatesTax = true;
  let r = await req('POST', '/api/cart/price', { items: [vase()], shippingId: 'pickup', payMethod: 'card', giftCardCode: card.code }, { anon: true });
  assert.ok(!r.json.totals.taxByStripe);
  assert.strictEqual(r.json.totals.tax, 1, 'the flat 5% instead');
  r = await req('POST', '/api/cart/price', { items: [vase()], shippingId: 'pickup', payMethod: 'card' }, { anon: true });
  assert.strictEqual(r.json.totals.taxByStripe, true);
  s().payments.stripeCalculatesTax = false;
});

test('unpaid orders must be cancelled before they can be deleted', async () => {
  let r = await req('POST', '/api/orders', { items: [vase()], shippingId: 'standard', customer, payMethod: 'later' }, { anon: true });
  const o = store.get().orders.find((x) => x.number === r.json.number);
  r = await req('DELETE', `/api/admin/orders/${o.id}`);
  assert.strictEqual(r.status, 409);
  await req('PUT', `/api/admin/orders/${o.id}`, { status: s().orders.cancelledStatus });
  r = await req('DELETE', `/api/admin/orders/${o.id}`);
  assert.strictEqual(r.status, 200);
});

test('gift cards bought in an order stop working when it is cancelled', async () => {
  let r = await req('POST', '/api/orders', { items: [{ type: 'giftcard', amount: 25, quantity: 1, recipientName: 'Sam', recipientEmail: 'sam@example.com', fromName: '', message: '' }], customer, payMethod: 'later' }, { anon: true });
  assert.strictEqual(r.status, 200, r.text);
  const o = store.get().orders.find((x) => x.number === r.json.number);
  await req('PUT', `/api/admin/orders/${o.id}`, { paymentStatus: 'paid' });
  const card = store.get().giftCards.find((c) => c.orderId === o.id);
  assert.ok(card && !card.disabled);
  await req('PUT', `/api/admin/orders/${o.id}`, { status: s().orders.cancelledStatus });
  assert.strictEqual(card.disabled, true);
  await req('PUT', `/api/admin/orders/${o.id}`, { status: 'New' });
  assert.strictEqual(card.disabled, false, 'works again when reopened');
});

test('names and phones lose control characters, so CSV exports stay intact', async () => {
  let r = await req('POST', '/api/orders', { items: [vase()], shippingId: 'standard', customer: { ...customer, phone: '1\r@SUM(1)', name: 'Al\nEx' }, payMethod: 'later' }, { anon: true });
  assert.strictEqual(r.status, 200, r.text);
  const o = store.get().orders.find((x) => x.number === r.json.number);
  assert.strictEqual(o.customer.phone, '1 @SUM(1)');
  assert.strictEqual(o.customer.name, 'Al Ex');
  r = await req('GET', '/api/admin/orders.csv');
  assert.ok(!/\r@SUM/.test(r.text));
});

test('trying many discount codes is limited', async () => {
  let r;
  for (let i = 0; i < 21; i++) r = await req('POST', '/api/cart/price', { items: [vase()], shippingId: 'pickup', discountCode: `GUESS${i}` }, { anon: true });
  assert.strictEqual(r.status, 429);
  // The same code again is fine (someone retyping).
});

test('a logged-out admin cookie stops working', async () => {
  const copy = cookie;
  assert.strictEqual((await req('GET', '/api/admin/orders', null, { cookies: copy })).status, 200);
  await req('POST', '/api/admin/logout');
  assert.strictEqual((await req('GET', '/api/admin/orders', null, { cookies: copy })).status, 401);
  assert.strictEqual((await req('POST', '/api/admin/login', { username: 'boss', password: 'secret-pass-123' })).status, 200);
  assert.strictEqual((await req('GET', '/api/admin/orders')).status, 200);
});

test('Google product feed and product page data', async () => {
  let r = await req('GET', '/feeds/google.xml', null, { anon: true });
  assert.strictEqual(r.status, 200);
  assert.match(r.headers.get('content-type'), /xml/);
  assert.match(r.text, /<g:id>vase<\/g:id>/);
  assert.match(r.text, /<g:title>Vase &lt;b&gt;<\/g:title>/, 'escaped');
  assert.match(r.text, /<g:price>25\.00 USD<\/g:price>/);
  assert.match(r.text, /<g:sale_price>20\.00 USD<\/g:sale_price>/);
  assert.match(r.text, /<g:image_link>http:\/\/shop\.test\/media\/vase\.webp<\/g:image_link>/);
  assert.match(r.text, /<g:availability>in_stock<\/g:availability>/);
  assert.match(r.text, /<g:identifier_exists>no<\/g:identifier_exists>/);
  assert.ok(!/<g:id>hidden</.test(r.text), 'inactive products are left out');
  r = await req('GET', '/product?id=vase', null, { anon: true });
  const ld = r.text.match(/<script type="application\/ld\+json">(.*?)<\/script>/);
  assert.ok(ld, 'structured data on the product page');
  const data = JSON.parse(ld[1]);
  assert.strictEqual(data['@type'], 'Product');
  assert.strictEqual(data.offers.price, '20.00');
  assert.ok(!ld[1].includes('<b>'), '< is escaped inside the script');
  s().googleShopping.feedEnabled = false;
  assert.strictEqual((await req('GET', '/feeds/google.xml', null, { anon: true })).status, 404);
  s().googleShopping.feedEnabled = true;
});

test('phone alerts for new orders, with no customer details', async () => {
  alertsGot.length = 0;
  const r = await req('POST', '/api/orders', { items: [vase()], shippingId: 'standard', customer: { ...customer, name: 'Secret Name' }, payMethod: 'later' }, { anon: true });
  assert.strictEqual(r.status, 200, r.text);
  await waitFor(() => alertsGot.length);
  const a = alertsGot.find((x) => /New order/.test(x.title));
  assert.ok(a, 'an alert came');
  assert.strictEqual(a.url, '/shop-testtopic123');
  assert.match(a.body, /\$/);
  assert.ok(!/Secret Name|pat@example/.test(a.body + a.title), 'no customer details');
  // The test button.
  alertsGot.length = 0;
  assert.strictEqual((await req('POST', '/api/admin/settings/test-alert')).status, 200);
  assert.match(alertsGot[0].title, /Test alert/);
  // The topic is not public.
  const pub = await req('GET', '/api/public/settings', null, { anon: true });
  assert.ok(!JSON.stringify(pub.json).includes('shop-testtopic123'));
});

test('two "Pay now" clicks at once make one payment page, and a second payment is flagged', async () => {
  let r = await req('POST', '/api/orders', { items: [vase()], shippingId: 'standard', customer, payMethod: 'card' }, { anon: true });
  assert.strictEqual(r.status, 200, r.text);
  const o = store.get().orders.find((x) => x.number === r.json.number);
  const tok = new URL(r.json.orderUrl).searchParams.get('t');
  const first = o.payment.sessionId;
  fake.sessions.get(first).status = 'expired'; // the old page timed out at Stripe
  const before = fake.sessions.size;
  const [a, b] = await Promise.all([1, 2].map(() => req('POST', `/api/orders/${o.id}/pay`, { t: tok }, { anon: true })));
  assert.strictEqual(a.status, 200, a.text);
  assert.strictEqual(a.json.paymentUrl, b.json.paymentUrl, 'the same page for both');
  assert.strictEqual(fake.sessions.size, before + 1, 'only one new Stripe page');
  // Paid on the new page, then somehow on the old one too.
  fake.pay(o.payment.sessionId);
  await req('GET', `/api/orders/${o.id}?t=${tok}`, null, { anon: true });
  assert.strictEqual(o.payment.status, 'paid');
  // The old page somehow got paid too (its webhook arrives later).
  alertsGot.length = 0;
  const old = Object.assign(fake.sessions.get(first), { status: 'complete', payment_status: 'paid', payment_intent: 'pi_second' });
  assert.strictEqual(app.locals.jobs.markPaid(o, old, 'http://shop.test'), false);
  assert.strictEqual(o.payment.extraPayments.length, 1);
  assert.match(o.history.at(-1).note, /Paid twice.*pi_second/);
  await waitFor(() => alertsGot.some((x) => /paid twice/.test(x.title)));
  assert.ok(alertsGot.some((x) => /paid twice/.test(x.title)), 'phone alert about it');
  // The same webhook again isn't counted twice.
  app.locals.jobs.markPaid(o, old, 'http://shop.test');
  assert.strictEqual(o.payment.extraPayments.length, 1);
});

test('color settings must be color codes', async () => {
  const st = (await req('GET', '/api/admin/settings')).json;
  const settingsBody = st.settings || st;
  const bad = structuredClone(settingsBody);
  bad.phoneAlerts.server = 'https://ntfy.sh'; // the test's own alert server isn't https
  bad.announcement.backgroundColor = 'red;background:url(https://x.test/a)';
  let r = await req('PUT', '/api/admin/settings', bad);
  assert.strictEqual(r.status, 400);
  assert.match(r.text, /color code/);
  bad.announcement.backgroundColor = '#123abc';
  r = await req('PUT', '/api/admin/settings', bad);
  assert.strictEqual(r.status, 200, r.text);
});
