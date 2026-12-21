'use strict';

// The whole order and payment flow against a fake Stripe: discount codes,
// checkout, paying, the customer's order page, webhooks, refunds, expiry,
// status emails setting, stats, CSV and backups.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Stripe = require('stripe');
const bcrypt = require('bcryptjs');
const { fakeStripe } = require('./fake-stripe');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shop-pay-'));
process.env.DATA_DIR = dataDir;
const fake = fakeStripe();

let base;
let server;
let store;
let cookie = '';

async function req(method, url, body, { headers = {}, raw = false } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body && !raw ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
    body: body ? (raw ? body : JSON.stringify(body)) : undefined,
    redirect: 'manual',
  });
  const set = res.headers.getSetCookie?.() || [];
  if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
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
  s.discounts = [
    { code: 'SAVE10', type: 'percent', value: 10, minSubtotal: 0, startsOn: '', endsOn: '', maxUses: 0, enabled: true },
    { code: 'ONCE', type: 'amount', value: 5, minSubtotal: 0, startsOn: '', endsOn: '', maxUses: 1, enabled: true },
    { code: 'BIG', type: 'amount', value: 5, minSubtotal: 500, startsOn: '', endsOn: '', maxUses: 0, enabled: true },
  ];
  s.pricing.taxRatePercent = 0;
  s.pricing.minimumOrderTotal = 0;
  s.checkout.termsCheckboxRequired = false;
  s.checkout.requireShippingAddress = false;
  d.products.push({ id: 'vase', name: 'Vase', description: 'A vase', category: '', price: 20, compareAtPrice: null, stock: 5, colors: 'Blue', material: '', dimensions: '', images: [], featured: false, active: true, sortOrder: 0, createdAt: new Date().toISOString() });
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

const cart = (quantity = 2) => [{ type: 'product', productId: 'vase', color: 'Blue', quantity }];
const customer = { name: 'Pat Doe', email: 'pat@example.com', phone: '', address: '' };
const shippingId = () => store.get().settings.shipping.options.find((o) => o.enabled && o.id === 'pickup')?.id || store.get().settings.shipping.options[0].id;

test('discount codes price the cart', async () => {
  let r = await req('POST', '/api/cart/price', { items: cart(), shippingId: shippingId(), discountCode: 'save10' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.totals.discount, 4);
  assert.strictEqual(r.json.totals.discountCode, 'SAVE10');
  r = await req('POST', '/api/cart/price', { items: cart(), shippingId: shippingId(), discountCode: 'NOPE' });
  assert.match(r.json.discountError, /not valid|isn.t|not/i);
  assert.strictEqual(r.json.totals.discount, 0);
  r = await req('POST', '/api/cart/price', { items: cart(), shippingId: shippingId(), discountCode: 'BIG' });
  assert.ok(r.json.discountError, 'minimum subtotal enforced');
  const pub = await req('GET', '/api/public/settings');
  assert.strictEqual(pub.json.hasDiscounts, true);
  assert.strictEqual(pub.json.discounts, undefined);
  assert.strictEqual(pub.json.payments.card, true);
  assert.strictEqual(pub.json.payments.stripeSecretKey, undefined);
  assert.ok(!JSON.stringify(pub.json).includes('sk_test_fake123'));
});

let order;
test('card order goes to Stripe, then is paid when the customer comes back', async () => {
  const r = await req('POST', '/api/orders', { items: cart(), shippingId: shippingId(), customer, discountCode: 'SAVE10', payMethod: 'card' });
  assert.strictEqual(r.status, 200, r.text);
  assert.match(r.json.paymentUrl, /^https:\/\/checkout\.stripe\.test\/pay\/cs_/);
  const o = store.get().orders.find((x) => x.number === r.json.number);
  assert.strictEqual(o.status, 'Awaiting payment');
  assert.strictEqual(o.payment.status, 'unpaid');
  assert.strictEqual(store.get().products[0].stock, 3, 'stock held for the order');
  const session = fake.sessions.get(o.payment.sessionId);
  assert.strictEqual(session.amount_total, 3600 + Math.round(o.totals.shipping * 100), 'Stripe total matches ours');
  assert.strictEqual(Math.round(o.totals.total * 100), session.amount_total);
  assert.match(session.success_url, /\/order\?o=.+&t=[0-9a-f]{32}&session_id=\{CHECKOUT_SESSION_ID\}$/);
  const orderUrl = new URL(r.json.orderUrl);
  const t = orderUrl.searchParams.get('t');

  // Wrong token: not found.
  assert.strictEqual((await req('GET', `/api/orders/${o.id}?t=${'0'.repeat(32)}`)).status, 404);
  // Not paid yet.
  let page = await req('GET', `/api/orders/${o.id}?t=${t}`);
  assert.strictEqual(page.json.payment.status, 'unpaid');
  assert.strictEqual(page.json.canPay, true);
  assert.strictEqual(page.json.customer.email, undefined, 'email not shown on the order page');
  // Pay again reuses the open session.
  const again = await req('POST', `/api/orders/${o.id}/pay`, { t });
  assert.strictEqual(again.json.paymentUrl, session.url);

  fake.pay(session.id);
  page = await req('GET', `/api/orders/${o.id}?t=${t}`);
  assert.strictEqual(page.json.payment.status, 'paid');
  assert.strictEqual(page.json.status, 'New');
  assert.strictEqual(page.json.canPay, false);
  assert.ok(page.json.history.some((h) => h.note === 'Paid by card'));
  order = { ...o, t };
});

test('the order page renders with noindex and link-preview tags', async () => {
  const r = await req('GET', '/order');
  assert.strictEqual(r.status, 200);
  assert.match(r.text, /<meta name="robots" content="noindex">/);
  const home = await req('GET', '/');
  assert.match(home.text, /og:title/);
  const product = await req('GET', '/product?id=vase');
  assert.match(product.text, /<title>Vase \| /);
  assert.match(product.text, /og:type" content="product"/);
  const evil = await req('GET', '/product?id=%22%3E%3Cscript%3E');
  assert.ok(!evil.text.includes('"><script>'));
  const sm = await req('GET', '/sitemap.xml');
  assert.match(sm.text, /product\?id=vase/);
  assert.match((await req('GET', '/robots.txt')).text, /Sitemap: .*\/sitemap\.xml/);
});

test('webhooks need a valid signature and are idempotent', async () => {
  const s = store.get().settings;
  const send = (event, secret = s.payments.stripeWebhookSecret) => {
    const payload = JSON.stringify(event);
    const header = Stripe.webhooks.generateTestHeaderString({ payload, secret });
    return req('POST', '/api/stripe/webhook', payload, { raw: true, headers: { 'Content-Type': 'application/json', 'Stripe-Signature': header } });
  };
  const session = fake.sessions.get(store.get().orders.find((x) => x.id === order.id).payment.sessionId);
  assert.strictEqual((await send({ id: 'evt_1', type: 'checkout.session.completed', data: { object: session } }, 'whsec_wrong')).status, 400);
  const r = await send({ id: 'evt_2', type: 'checkout.session.completed', data: { object: session } });
  assert.strictEqual(r.status, 200);
  const o = store.get().orders.find((x) => x.id === order.id);
  assert.strictEqual(o.history.filter((h) => h.note === 'Paid by card').length, 1, 'paid only once');

  // A second order paid only through the webhook.
  const r2 = await req('POST', '/api/orders', { items: cart(1), shippingId: shippingId(), customer, payMethod: 'card' });
  const o2 = store.get().orders.find((x) => x.number === r2.json.number);
  const paid = fake.pay(o2.payment.sessionId);
  await send({ id: 'evt_3', type: 'checkout.session.completed', data: { object: paid } });
  assert.strictEqual(o2.payment.status, 'paid');
  // A refund made in the Stripe dashboard.
  await send({ id: 'evt_4', type: 'charge.refunded', data: { object: { payment_intent: paid.payment_intent, amount_refunded: paid.amount_total, refunded: true } } });
  assert.strictEqual(o2.payment.status, 'refunded');
});

test('unpaid orders expire and give their stock back', async () => {
  const stock = store.get().products[0].stock;
  const r = await req('POST', '/api/orders', { items: cart(1), shippingId: shippingId(), customer, payMethod: 'card' });
  const o = store.get().orders.find((x) => x.number === r.json.number);
  assert.strictEqual(store.get().products[0].stock, stock - 1);
  const payload = JSON.stringify({ id: 'evt_5', type: 'checkout.session.expired', data: { object: { ...fake.sessions.get(o.payment.sessionId), status: 'expired' } } });
  const header = Stripe.webhooks.generateTestHeaderString({ payload, secret: 'whsec_fake123' });
  await req('POST', '/api/stripe/webhook', payload, { raw: true, headers: { 'Content-Type': 'application/json', 'Stripe-Signature': header } });
  assert.strictEqual(o.status, 'Cancelled');
  assert.strictEqual(o.payment.status, 'expired');
  assert.strictEqual(store.get().products[0].stock, stock);
  const t = new URL(r.json.orderUrl).searchParams.get('t');
  assert.strictEqual((await req('POST', `/api/orders/${o.id}/pay`, { t })).status, 409);
});

test('pay later skips Stripe; a one-use code is used up', async () => {
  const calls = fake.calls.length;
  const r = await req('POST', '/api/orders', { items: cart(1), shippingId: shippingId(), customer, payMethod: 'later', discountCode: 'ONCE' });
  assert.strictEqual(r.status, 200, r.text);
  assert.strictEqual(r.json.paymentUrl, undefined);
  assert.ok(r.json.orderUrl);
  assert.strictEqual(fake.calls.length, calls, 'no Stripe calls');
  const o = store.get().orders.find((x) => x.number === r.json.number);
  assert.strictEqual(o.payment.method, 'invoice');
  assert.strictEqual(o.payment.status, 'due');
  assert.strictEqual(o.totals.discount, 5);
  const again = await req('POST', '/api/cart/price', { items: cart(1), shippingId: shippingId(), discountCode: 'ONCE' });
  assert.ok(again.json.discountError, 'used up');
});

test('admin: tracking, status, refunds, stats, CSV and backups', async () => {
  assert.strictEqual((await req('GET', '/api/admin/stats')).status, 401);
  assert.strictEqual((await req('POST', '/api/admin/login', { username: 'boss', password: 'secret-pass-123' })).status, 200);
  const list = await req('GET', '/api/admin/orders');
  const o = list.json.find((x) => x.id === order.id);
  assert.match(o.orderUrl, new RegExp(`t=${order.t}`));
  assert.match(o.stripeUrl, /^https:\/\/dashboard\.stripe\.com\/test\/payments\/pi_/);

  let r = await req('PUT', `/api/admin/orders/${order.id}`, { status: 'Shipped', tracking: { carrier: 'USPS', number: '9400 1234' } });
  assert.strictEqual(r.status, 200, r.text);
  assert.match(r.json.tracking.url, /usps\.com.*9400%201234/);
  const pub = await req('GET', `/api/orders/${order.id}?t=${order.t}`);
  assert.strictEqual(pub.json.tracking.number, '9400 1234');

  r = await req('POST', `/api/admin/orders/${order.id}/refund`, { amount: 1000 });
  assert.strictEqual(r.status, 400);
  r = await req('POST', `/api/admin/orders/${order.id}/refund`, { amount: 5 });
  assert.strictEqual(r.status, 200, r.text);
  assert.strictEqual(r.json.payment.refunded, 5);
  assert.strictEqual(fake.refunds.at(-1).amount, 500);
  r = await req('POST', `/api/admin/orders/${order.id}/refund`, {});
  assert.strictEqual(r.json.payment.status, 'refunded');
  assert.strictEqual((await req('POST', `/api/admin/orders/${order.id}/refund`, {})).status, 409);

  const stats = await req('GET', '/api/admin/stats?days=30');
  assert.strictEqual(stats.status, 200);
  assert.strictEqual(stats.json.byDay.length, 30);
  assert.ok(stats.json.discountUses.some((d) => d.code === 'SAVE10'));
  const csv = await req('GET', '/api/admin/orders.csv');
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  assert.match(csv.text, /^Order,Date,Status/);

  const made = await req('POST', '/api/admin/backups');
  assert.match(made.json.name, /^db-\d{4}-\d{2}-\d{2}-manual-\d{6}\.json$/);
  const backups = await req('GET', '/api/admin/backups');
  assert.ok(backups.json.length >= 2, 'daily plus manual');
  const dl = await req('GET', `/api/admin/backups/${made.json.name}`);
  assert.strictEqual(dl.status, 200);
  assert.ok(JSON.parse(dl.text).orders.length > 0);
  assert.strictEqual((await req('GET', '/api/admin/backups/..%2Fdb.json')).status, 404);
});

test('Stripe settings are checked when saved', async () => {
  const cur = (await req('GET', '/api/admin/settings')).json.settings;
  const bad = structuredClone(cur);
  bad.payments.stripeSecretKey = 'pk_live_nope';
  bad.discounts.push({ code: 'save10', type: 'percent', value: 150, minSubtotal: 0, startsOn: '', endsOn: '', maxUses: 0, enabled: true });
  const r = await req('PUT', '/api/admin/settings', bad);
  assert.strictEqual(r.status, 400);
  assert.match(r.text, /secret key/);
  assert.match(r.text, /SAVE10|more than once|100/i);
});
