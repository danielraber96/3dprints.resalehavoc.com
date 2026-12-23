'use strict';

// Gift cards, quote requests, reviews, the inbox, the print queue and the
// printable invoice / packing slip.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const bcrypt = require('bcryptjs');
const { fakeStripe } = require('./fake-stripe');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shop-extra-'));
process.env.DATA_DIR = dataDir;
const fake = fakeStripe();

let base;
let server;
let store;
let cookie = '';

async function req(method, url, body, { anon = false } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie && !anon ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  const set = res.headers.getSetCookie?.() || [];
  if (set.length && !anon) cookie = set.map((c) => c.split(';')[0]).join('; ');
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, text, headers: res.headers };
}

test.before(async () => {
  process.env.STRIPE_API_HOST = await fake.listen();
  store = require('../lib/store');
  const d = store.get();
  const s = d.settings;
  s.general.publicUrl = '';
  s.payments.stripeEnabled = true;
  s.payments.stripeSecretKey = 'sk_test_fake123';
  s.payments.stripeWebhookSecret = 'whsec_fake123';
  s.payments.allowPayLater = true;
  s.pricing.taxRatePercent = 0;
  s.pricing.minimumOrderTotal = 0;
  s.checkout.termsCheckboxRequired = false;
  s.checkout.requireShippingAddress = true;
  s.store.lowStockThreshold = 2;
  d.products.push({ id: 'vase', name: 'Vase', description: 'A vase', category: '', price: 20, compareAtPrice: null, stock: 50, colors: 'Blue', material: 'PLA', dimensions: '', images: [], featured: false, active: true, sortOrder: 0, weightGrams: 120, createdAt: new Date().toISOString() });
  d.admins.push({ id: 'a1', username: 'boss', passwordHash: bcrypt.hashSync('secret-pass-123', 4), sessionVersion: 1, createdAt: new Date().toISOString() });
  store.save();
  const app = require('../server');
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  server?.close();
  await fake.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
  setImmediate(() => process.exit(0));
});

const customer = { name: 'Pat Doe', email: 'pat@example.com', phone: '', address: '1 Main St' };
const pickup = () => store.get().settings.shipping.options.find((o) => o.id === 'pickup')?.id || store.get().settings.shipping.options[0].id;
const gift = (amount, extra = {}) => ({ type: 'giftcard', amount, quantity: 1, recipientName: 'Sam', recipientEmail: 'sam@example.com', fromName: 'Pat', message: 'Enjoy', ...extra });
const vase = (quantity = 1) => ({ type: 'product', productId: 'vase', color: 'Blue', quantity });

let code;
test('buying a gift card: nothing ships, the code is made once it is paid', async () => {
  let r = await req('POST', '/api/cart/price', { items: [gift(3)] });
  assert.match(r.json.problems.join(' '), /Gift cards can be/);
  r = await req('POST', '/api/cart/price', { items: [gift(50)] });
  assert.strictEqual(r.json.totals.total, 50);
  assert.strictEqual(r.json.totals.shipping, 0);
  assert.strictEqual(r.json.totals.shippingName, 'Delivered by email');

  // No address needed for a gift card alone, even though addresses are required.
  r = await req('POST', '/api/orders', { items: [gift(50)], shippingId: 'standard', customer: { ...customer, address: '' }, payMethod: 'card' });
  assert.strictEqual(r.status, 200, r.text);
  const o = store.get().orders.find((x) => x.number === r.json.number);
  assert.ok(!o.items[0].codes, 'no code before payment');
  assert.strictEqual(store.get().giftCards.length, 0);
  fake.pay(o.payment.sessionId);
  const t = new URL(r.json.orderUrl).searchParams.get('t');
  const page = await req('GET', `/api/orders/${o.id}?t=${t}`);
  assert.strictEqual(page.json.payment.status, 'paid');
  assert.strictEqual(store.get().giftCards.length, 1);
  code = store.get().giftCards[0].code;
  assert.match(code, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  assert.deepStrictEqual(page.json.items[0].codes, [code]);
  assert.strictEqual(store.get().giftCards[0].balance, 50);
  // Paying again does not make a second card.
  await req('GET', `/api/orders/${o.id}?t=${t}`);
  assert.strictEqual(store.get().giftCards.length, 1);
  // A product needs an address.
  r = await req('POST', '/api/orders', { items: [vase()], shippingId: 'standard', customer: { ...customer, address: '' }, payMethod: 'later' });
  assert.strictEqual(r.status, 400);
});

test('spending a gift card: part, then the rest; cancelling gives it back', async () => {
  let r = await req('POST', '/api/cart/price', { items: [vase()], shippingId: pickup(), giftCardCode: 'NOPE-NOPE-NOPE' });
  assert.match(r.json.giftCardError, /not valid/);
  r = await req('POST', '/api/cart/price', { items: [vase()], shippingId: pickup(), giftCardCode: code.toLowerCase().replace(/-/g, ' ') });
  assert.strictEqual(r.json.totals.giftCard, 20 + r.json.totals.shipping);
  assert.strictEqual(r.json.totals.total, 0);

  // Fully covered: paid at once, no Stripe.
  r = await req('POST', '/api/orders', { items: [vase()], shippingId: pickup(), customer, giftCardCode: code, payMethod: 'card' });
  assert.strictEqual(r.status, 200, r.text);
  assert.ok(!r.json.paymentUrl);
  const o1 = store.get().orders.find((x) => x.number === r.json.number);
  assert.strictEqual(o1.payment.status, 'paid');
  assert.strictEqual(o1.payment.method, 'giftcard');
  const card = store.get().giftCards[0];
  const left = 50 - o1.totals.giftCard;
  assert.strictEqual(card.balance, left);

  // More than is left: the rest goes to Stripe, with one combined coupon.
  r = await req('POST', '/api/orders', { items: [vase(3)], shippingId: pickup(), customer, giftCardCode: code, payMethod: 'card' });
  assert.strictEqual(r.status, 200, r.text);
  const o2 = store.get().orders.find((x) => x.number === r.json.number);
  assert.strictEqual(o2.totals.giftCard, left);
  assert.strictEqual(card.balance, 0);
  const session = fake.sessions.get(o2.payment.sessionId);
  assert.strictEqual(session.amount_total, Math.round(o2.totals.total * 100));
  r = await req('POST', '/api/cart/price', { items: [vase()], shippingId: pickup(), giftCardCode: code });
  assert.match(r.json.giftCardError, /no balance/);

  // Admin cancels the unpaid order: the balance comes back.
  assert.strictEqual((await req('POST', '/api/admin/login', { username: 'boss', password: 'secret-pass-123' })).status, 200);
  r = await req('PUT', `/api/admin/orders/${o2.id}`, { status: 'Cancelled' });
  assert.strictEqual(r.status, 200, r.text);
  assert.strictEqual(card.balance, left);
  assert.ok(card.uses.some((u) => u.released));
});

test('admin gift cards: make, turn off, set balance', async () => {
  let r = await req('POST', '/api/admin/giftcards', { amount: 15, recipientName: 'Lee', recipientEmail: 'lee@example.com', send: false });
  assert.strictEqual(r.status, 200, r.text);
  const c = r.json.code;
  assert.strictEqual(r.json.source, 'admin');
  r = await req('PUT', `/api/admin/giftcards/${c}`, { disabled: true });
  assert.strictEqual(r.json.disabled, true);
  r = await req('POST', '/api/cart/price', { items: [vase()], shippingId: pickup(), giftCardCode: c }, { anon: true });
  assert.match(r.json.giftCardError, /not valid/);
  r = await req('PUT', `/api/admin/giftcards/${c}`, { disabled: false, balance: 7.5 });
  assert.strictEqual(r.json.balance, 7.5);
  r = await req('POST', '/api/cart/price', { items: [vase()], shippingId: pickup(), giftCardCode: c }, { anon: true });
  assert.strictEqual(r.json.totals.giftCard, 7.5);
  assert.strictEqual((await req('GET', '/api/admin/giftcards', null, { anon: true })).status, 401);
  // Email is not set up in tests.
  r = await req('POST', `/api/admin/giftcards/${c}/send`);
  assert.strictEqual(r.status, 409);
});

test('quote requests reach the inbox', async () => {
  let r = await req('POST', '/api/quote-requests', { name: 'Kim', email: 'bad', message: 'Big print please' }, { anon: true });
  assert.strictEqual(r.status, 400);
  r = await req('POST', '/api/quote-requests', { name: 'Kim', email: 'kim@example.com', message: 'Can you print a 40 cm statue?' }, { anon: true });
  assert.strictEqual(r.status, 200, r.text);
  r = await req('GET', '/api/admin/inbox');
  assert.strictEqual(r.json.requests[0].name, 'Kim');
  const id = r.json.requests[0].id;
  r = await req('PUT', `/api/admin/requests/${id}`, { status: 'replied' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(store.get().quoteRequests[0].status, 'replied');
  r = await req('DELETE', `/api/admin/requests/${id}`);
  assert.strictEqual(store.get().quoteRequests.length, 0);
});

test('reviews: only after the order is done, shown once approved', async () => {
  const r0 = await req('POST', '/api/orders', { items: [vase()], shippingId: pickup(), customer, payMethod: 'later' });
  const o = store.get().orders.find((x) => x.number === r0.json.number);
  const t = new URL(r0.json.orderUrl).searchParams.get('t');
  const body = { t, productId: 'vase', rating: 5, text: 'Lovely vase' };
  let r = await req('POST', `/api/orders/${o.id}/reviews`, body, { anon: true });
  assert.notStrictEqual(r.status, 200, 'not yet delivered');
  await req('PUT', `/api/admin/orders/${o.id}`, { status: 'Completed' });
  r = await req('GET', `/api/orders/${o.id}?t=${t}`, null, { anon: true });
  assert.deepStrictEqual(r.json.reviewable.map((x) => x.productId), ['vase']);
  r = await req('POST', `/api/orders/${o.id}/reviews`, { ...body, t: '0'.repeat(32) }, { anon: true });
  assert.strictEqual(r.status, 404);
  r = await req('POST', `/api/orders/${o.id}/reviews`, body, { anon: true });
  assert.strictEqual(r.status, 200, r.text);
  r = await req('POST', `/api/orders/${o.id}/reviews`, body, { anon: true });
  assert.notStrictEqual(r.status, 200, 'one review per product per order');
  let p = await req('GET', '/api/products/vase', null, { anon: true });
  assert.strictEqual(p.json.reviews.length, 0, 'waits for approval');
  const rev = store.get().reviews[0];
  assert.strictEqual(rev.name, 'Pat D.');
  r = await req('PUT', `/api/admin/reviews/${rev.id}`, { approved: true, reply: 'Thank you!' });
  assert.strictEqual(r.status, 200);
  p = await req('GET', '/api/products/vase', null, { anon: true });
  assert.strictEqual(p.json.reviews.length, 1);
  assert.strictEqual(p.json.reviews[0].reply, 'Thank you!');
  assert.strictEqual(p.json.rating, 5);
});

test('print queue, invoice and packing slip', async () => {
  const r0 = await req('POST', '/api/orders', { items: [vase(2), gift(25)], shippingId: 'standard', customer, payMethod: 'later' });
  assert.strictEqual(r0.status, 200, r0.text);
  const o = store.get().orders.find((x) => x.number === r0.json.number);
  let r = await req('GET', '/api/admin/queue');
  assert.strictEqual(r.status, 200);
  const entry = (r.json.orders || r.json).find?.((x) => x.id === o.id) ?? JSON.stringify(r.json).includes(o.number);
  assert.ok(entry, 'order is in the queue');
  assert.ok(!JSON.stringify(r.json).includes('"type":"giftcard"'), 'gift cards are not printed');
  r = await req('PUT', `/api/admin/orders/${o.id}/items/0`, { printed: true });
  assert.strictEqual(r.status, 200, r.text);
  assert.strictEqual(o.items[0].printed, true);
  r = await req('GET', `/api/admin/orders/${o.id}/document?type=invoice`);
  assert.strictEqual(r.status, 200);
  assert.match(r.text, new RegExp(o.number));
  assert.match(r.text, /Vase/);
  r = await req('GET', `/api/admin/orders/${o.id}/document?type=slip`);
  assert.strictEqual(r.status, 200);
  const scripts = r.text.match(/<script[\s\S]*?<\/script>/g) || [];
  assert.deepStrictEqual(scripts, [`<script>document.getElementById('print-btn').addEventListener('click', () => print());</script>`], 'only the print button script');
  // The page's security policy allows that script and nothing else inline.
  const csp = r.headers.get('content-security-policy');
  assert.ok(!/unsafe-inline/.test(csp.match(/script-src[^;]*/)[0]));
  const want = require('crypto').createHash('sha256').update("document.getElementById('print-btn').addEventListener('click', () => print());").digest('base64');
  assert.ok(csp.includes(`'sha256-${want}'`));
  assert.strictEqual((await req('GET', `/api/admin/orders/${o.id}/document?type=invoice`, null, { anon: true })).status, 401);
});

test('gift card page is served and listed', async () => {
  const r = await req('GET', '/gift-card', null, { anon: true });
  assert.strictEqual(r.status, 200);
  assert.match(r.text, /<title>Gift cards \| /);
  assert.match((await req('GET', '/sitemap.xml', null, { anon: true })).text, /\/gift-card/);
});

test('scripts and styles carry a version, so updates never mix old and new files', async () => {
  const home = await req('GET', '/', null, { anon: true });
  const v = home.text.match(/\/js\/common\.js\?v=([a-f0-9]{10})/)?.[1];
  assert.ok(v, 'home page asks for a stamped common.js');
  assert.match(home.text, new RegExp(`/css/site\\.css\\?v=${v}`));
  let r = await req('GET', `/js/common.js?v=${v}`, null, { anon: true });
  assert.match(r.headers.get('cache-control'), /immutable/);
  r = await req('GET', '/js/common.js?v=old', null, { anon: true });
  assert.strictEqual(r.headers.get('cache-control'), 'no-cache');
  const admin = await req('GET', '/admin/', null, { anon: true });
  assert.match(admin.text, new RegExp(`/admin/admin\\.js\\?v=${v}`));
  r = await req('GET', '/admin/admin.js', null, { anon: true });
  assert.match(r.text, new RegExp(`from '/js/common\\.js\\?v=${v}'`));
  assert.strictEqual((await req('GET', '/nope', null, { anon: true })).status, 404);
});

test('addresses in parts, and the Pirate Ship export', async () => {
  for (const x of store.get().orders) x.labelExportedAt = 'earlier test';
  const shipTo = { line1: '12 Elm St', line2: 'Apt 3', city: 'Albany', state: 'new york', zip: '12207', country: 'USA' };
  let r = await req('POST', '/api/orders', { items: [vase()], shippingId: 'standard', customer: { ...customer, address: '', shipTo: { ...shipTo, zip: '122' } }, payMethod: 'later' });
  assert.strictEqual(r.status, 400);
  assert.match(r.json.error, /ZIP/);
  r = await req('POST', '/api/orders', { items: [vase()], shippingId: 'standard', customer: { ...customer, address: '', shipTo: { ...shipTo, state: '' } }, payMethod: 'later' });
  assert.match(r.json.error, /state/);
  r = await req('POST', '/api/orders', { items: [vase(2)], shippingId: 'standard', customer: { ...customer, address: '', shipTo }, payMethod: 'later' });
  assert.strictEqual(r.status, 200, r.text);
  const o = store.get().orders.find((x) => x.number === r.json.number);
  assert.deepStrictEqual(o.customer.shipTo, { line1: '12 Elm St', line2: 'Apt 3', city: 'Albany', state: 'NY', zip: '12207', country: 'United States' });
  assert.strictEqual(o.customer.address, '12 Elm St\nApt 3\nAlbany, NY 12207');
  // An older order with the address typed as one block.
  const r2 = await req('POST', '/api/orders', { items: [vase()], shippingId: 'standard', customer: { ...customer, address: '9 Pine Ave\nAustin, TX 78701' }, payMethod: 'later' });
  const o2 = store.get().orders.find((x) => x.number === r2.json.number);

  // Not paid yet: nothing to export.
  r = await req('GET', '/api/admin/orders/pirateship.csv');
  assert.strictEqual(r.status, 404);
  for (const x of [o, o2]) await req('PUT', `/api/admin/orders/${x.id}`, { paymentStatus: 'paid' });
  store.get().settings.shipping.boxLengthIn = 8;
  r = await req('GET', '/api/admin/orders/pirateship.csv');
  assert.strictEqual(r.status, 200, r.text);
  assert.strictEqual(r.headers.get('x-orders'), '2');
  assert.strictEqual(r.headers.get('x-unsure-addresses'), '0');
  const [head, ...rows] = r.text.split('\r\n').map((l) => l.split(','));
  const col = (row, name) => row[head.indexOf(name)];
  const row = rows.find((x) => x[0] === o.number);
  assert.strictEqual(col(row, 'Address'), '12 Elm St');
  assert.strictEqual(col(row, 'City'), 'Albany');
  assert.strictEqual(col(row, 'State'), 'NY');
  assert.strictEqual(col(row, 'Zipcode'), '12207');
  assert.strictEqual(col(row, 'Country'), 'US');
  assert.strictEqual(col(row, 'Length'), '8');
  // 2 vases at 120 g + 150 g packaging = 390 g = 13.8 oz.
  assert.strictEqual(col(row, 'Pounds'), '0');
  assert.strictEqual(col(row, 'Ounces'), '13.8');
  const row2 = rows.find((x) => x[0] === o2.number);
  assert.strictEqual(col(row2, 'City'), 'Austin');
  assert.strictEqual(col(row2, 'Zipcode'), '78701');
  assert.ok(o.labelExportedAt);
  // Exported orders are left out next time, unless picked by id.
  assert.strictEqual((await req('GET', '/api/admin/orders/pirateship.csv')).status, 404);
  r = await req('GET', `/api/admin/orders/pirateship.csv?ids=${o.id}`);
  assert.strictEqual(r.headers.get('x-orders'), '1');
  assert.strictEqual((await req('GET', '/api/admin/orders/pirateship.csv', null, { anon: true })).status, 401);
});

test('speed and polish: favicon, compressed files, room kept for the header', async () => {
  let r = await req('GET', '/favicon.ico', null, { anon: true });
  assert.strictEqual(r.status, 302);
  assert.strictEqual(r.headers.get('location'), '/favicon.svg');
  r = await req('GET', '/favicon.svg', null, { anon: true });
  assert.match(r.headers.get('content-type'), /svg/);
  assert.match(r.text, /<svg[\s\S]*<\/svg>/);
  // fetch() asks for gzip by default, and the header says what came back.
  const res = await fetch(`${base}/vendor/three/build/three.core.js`, { headers: { 'Accept-Encoding': 'gzip' } });
  assert.match(res.headers.get('content-encoding') || '', /gzip|br|deflate/);
  r = await req('GET', '/terms', null, { anon: true });
  assert.match(r.text, /<body>\s*<div id="hdr-slot"/);
  assert.match(r.text, /<link rel="icon" href="\/favicon.svg"/);
});
