'use strict';

// Ship-by dates, cart reminder emails, the email list, photo reviews and
// Stripe Tax.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const bcrypt = require('bcryptjs');
const { fakeStripe } = require('./fake-stripe');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shop-growth-'));
process.env.DATA_DIR = dataDir;
const fake = fakeStripe();
const leadtime = require('../lib/leadtime');

// A tiny mail server that keeps what it is sent.
const mails = [];
const smtp = net.createServer((sock) => {
  let data = false;
  let buf = '';
  let msg = '';
  sock.write('220 test ESMTP\r\n');
  sock.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let i;
    while ((i = buf.indexOf('\r\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 2);
      if (data) {
        if (line === '.') { data = false; mails.push(msg); msg = ''; sock.write('250 OK\r\n'); } else msg += `${line.replace(/^\.\./, '.')}\n`;
      } else if (/^(EHLO|HELO)/i.test(line)) sock.write('250 test\r\n');
      else if (/^DATA/i.test(line)) { data = true; sock.write('354 go\r\n'); } else if (/^QUIT/i.test(line)) { sock.write('221 bye\r\n'); sock.end(); } else sock.write('250 OK\r\n');
    }
  });
});
// Quoted-printable, as nodemailer sends HTML and long lines.
const decode = (m) => m.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));

let base;
let server;
let store;
let app;
let cookie = '';

async function req(method, url, body, { anon = false, form = null } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie && !anon ? { Cookie: cookie } : {}) },
    body: form || (body ? JSON.stringify(body) : undefined),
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
  await new Promise((r) => smtp.listen(0, '127.0.0.1', r));
  store = require('../lib/store');
  const d = store.get();
  const s = d.settings;
  s.general.publicUrl = 'http://shop.test';
  s.payments.stripeEnabled = true;
  s.payments.stripeSecretKey = 'sk_test_fake123';
  s.payments.allowPayLater = true;
  s.pricing.taxRatePercent = 5;
  s.pricing.minimumOrderTotal = 0;
  s.checkout.termsCheckboxRequired = false;
  s.checkout.requireShippingAddress = true;
  Object.assign(s.notifications, { emailEnabled: true, smtpHost: '127.0.0.1', smtpPort: smtp.address().port, smtpSecure: false, smtpUser: '', fromAddress: 'shop@example.com', notifyAdminEmail: '' });
  s.discounts = [{ code: 'COMEBACK', type: 'percent', value: 10, minSubtotal: 0, startsOn: '', endsOn: '', maxUses: 0, enabled: true }];
  d.products.push({ id: 'vase', name: 'Vase', description: 'A vase', category: '', price: 20, compareAtPrice: null, stock: 50, colors: 'Blue', material: 'PLA', dimensions: '', images: [], featured: false, active: true, sortOrder: 0, weightGrams: 120, createdAt: new Date().toISOString() });
  d.admins.push({ id: 'a1', username: 'boss', passwordHash: bcrypt.hashSync('secret-pass-123', 4), sessionVersion: 1, createdAt: new Date().toISOString() });
  store.save();
  app = require('../server');
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  assert.strictEqual((await req('POST', '/api/admin/login', { username: 'boss', password: 'secret-pass-123' })).status, 200);
});

test.after(async () => {
  server?.close();
  smtp.close();
  await fake.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
  setImmediate(() => process.exit(0));
});

const shipTo = { line1: '12 Elm St', line2: '', city: 'Albany', state: 'NY', zip: '12207', country: 'United States' };
const customer = { name: 'Pat Doe', email: 'pat@example.com', phone: '', shipTo };
const vase = (quantity = 1) => ({ type: 'product', productId: 'vase', color: 'Blue', quantity });
const s = () => store.get().settings;

test('ship-by dates: working days, busy queue, closed days, rush', () => {
  const lead = { extraDays: 0, closedUntil: '', weekends: false };
  const fri = new Date(2026, 0, 2, 9); // Friday 2 Jan 2026
  assert.strictEqual(leadtime.shipBy(lead, 1, fri), '2026-01-05', 'Friday + 1 working day = Monday');
  assert.strictEqual(leadtime.shipBy(lead, 5, fri), '2026-01-09');
  assert.strictEqual(leadtime.shipBy({ ...lead, weekends: true }, 1, fri), '2026-01-03');
  assert.strictEqual(leadtime.shipBy({ ...lead, extraDays: 2 }, 5, fri), '2026-01-13');
  assert.strictEqual(leadtime.shipBy({ ...lead, closedUntil: '2026-01-12' }, 1, fri), '2026-01-13');
  const sat = new Date(2026, 0, 3, 9);
  assert.strictEqual(leadtime.shipBy(lead, 0, sat), '2026-01-05', 'never on a weekend');

  // 7 pieces waiting at 3 per day = 2 extra days; rush skips them.
  const st = structuredClone(s());
  st.pricing.queuePiecesPerExtraDay = 3;
  const orders = [{ status: 'New', items: [{ type: 'product', quantity: 7 }, { type: 'product', quantity: 4, printed: true }] }];
  assert.strictEqual(leadtime.info(st, orders).extraDays, 2);
  st.pricing.maxQueueExtraDays = 1;
  assert.strictEqual(leadtime.info(st, orders).extraDays, 1);
  st.pricing.maxQueueExtraDays = 10;
  const mon = new Date(2026, 0, 5, 9);
  assert.strictEqual(leadtime.forItems(st, orders, [{ type: 'product' }], mon), leadtime.shipBy({ ...lead, extraDays: 2 }, st.pricing.standardTurnaroundDays, mon));
  assert.strictEqual(leadtime.forItems(st, orders, [{ type: 'custom', options: { rush: true }, estimate: { turnaroundDays: 2 } }], mon), '2026-01-07');
  assert.strictEqual(leadtime.forItems(st, orders, [{ type: 'giftcard' }], mon), '');
});

test('ship-by: in the cart, saved on the order, shown on the order page', async () => {
  let r = await req('GET', '/api/public/settings', null, { anon: true });
  assert.deepStrictEqual(Object.keys(r.json.leadTime).sort(), ['closedUntil', 'extraDays', 'weekends']);
  r = await req('POST', '/api/cart/price', { items: [vase()], shippingId: 'standard', payMethod: 'later' });
  assert.match(r.json.shipBy, /^\d{4}-\d{2}-\d{2}$/);
  r = await req('POST', '/api/orders', { items: [vase()], shippingId: 'standard', customer, payMethod: 'later' });
  assert.strictEqual(r.status, 200, r.text);
  const o = store.get().orders.find((x) => x.number === r.json.number);
  assert.match(o.shipBy, /^\d{4}-\d{2}-\d{2}$/);
  const t = new URL(r.json.orderUrl).searchParams.get('t');
  r = await req('GET', `/api/orders/${o.id}?t=${t}`, null, { anon: true });
  assert.strictEqual(r.json.shipBy, o.shipBy);
});

test('cart reminders: one email with the cart, a link back, none after ordering or unsubscribing', async () => {
  const items = [vase(2)];
  let r = await req('POST', '/api/cart/remember', { email: 'Robin@Example.com', name: 'Robin Lee', items }, { anon: true });
  assert.deepStrictEqual(r.json, { ok: true });
  // Order emails from other tests arrive here too; look only at Robin's.
  const robin = () => mails.filter((x) => /^To: robin@example\.com/im.test(x));
  // Not yet: it waits for the set number of hours.
  await app.locals.jobs.sendCartReminders();
  assert.strictEqual(robin().length, 0);
  const rem = store.get().cartReminders.find((x) => x.email === 'robin@example.com');
  rem.updatedAt = new Date(Date.now() - 25 * 3600000).toISOString();
  s().cartReminders.discountCode = 'comeback';
  await app.locals.jobs.sendCartReminders();
  assert.strictEqual(robin().length, 1);
  const m = decode(robin()[0]);
  assert.match(m, /To: robin@example\.com/i);
  assert.match(m, /Hi Robin/);
  assert.match(m, /2 x Vase/);
  assert.match(m, /COMEBACK for 10% off/);
  assert.match(robin()[0], /List-Unsubscribe:\s+<http:\/\/shop\.test\/unsubscribe\?e=robin%40example\.com&t=[0-9a-f]{32}>/);
  // Only once.
  await app.locals.jobs.sendCartReminders();
  assert.strictEqual(robin().length, 1);

  // The link puts the cart back.
  const link = m.match(/http:\/\/shop\.test\/cart\?restore=([\w-]+)&amp;t=([0-9a-f]{32})/) || m.match(/http:\/\/shop\.test\/cart\?restore=([\w-]+)&t=([0-9a-f]{32})/);
  assert.ok(link, 'has a cart link');
  r = await req('GET', `/api/cart/restore/${link[1]}?t=${link[2]}`, null, { anon: true });
  assert.deepStrictEqual(r.json.items, items);
  r = await req('GET', `/api/cart/restore/${link[1]}?t=${'0'.repeat(32)}`, null, { anon: true });
  assert.strictEqual(r.status, 404);

  // Ordering finishes a saved cart, so no reminder.
  await req('POST', '/api/cart/remember', { email: 'pat@example.com', name: 'Pat', items }, { anon: true });
  r = await req('POST', '/api/orders', { items, shippingId: 'standard', customer, payMethod: 'later' }, { anon: true });
  assert.strictEqual(r.status, 200, r.text);
  const pat = store.get().cartReminders.find((x) => x.email === 'pat@example.com');
  assert.ok(pat.doneAt);
  assert.ok(pat.orderId);

  // Unsubscribing stops it, and later carts aren't saved.
  await req('POST', '/api/cart/remember', { email: 'sam@example.com', name: 'Sam', items }, { anon: true });
  const unsub = m.match(/unsubscribe\?e=robin%40example\.com&t=([0-9a-f]{32})/);
  r = await req('POST', '/api/unsubscribe', { e: 'sam@example.com', t: unsub[1] }, { anon: true });
  assert.strictEqual(r.status, 400, 'a token only works for its own address');
  r = await req('POST', '/api/unsubscribe', { e: 'robin@example.com', t: unsub[1] }, { anon: true });
  assert.strictEqual(r.status, 200);
  r = await req('POST', '/api/cart/remember', { email: 'robin@example.com', items }, { anon: true });
  assert.deepStrictEqual(r.json, { ok: false });

  // Turned off, or email not set up: nothing is saved.
  s().cartReminders.enabled = false;
  r = await req('GET', '/api/public/settings', null, { anon: true });
  assert.deepStrictEqual(r.json.cartReminders, { enabled: false });
  r = await req('POST', '/api/cart/remember', { email: 'new@example.com', items }, { anon: true });
  assert.deepStrictEqual(r.json, { ok: false });
  s().cartReminders.enabled = true;
});

test('email list: sign up, checkout box, admin list and CSV, unsubscribe', async () => {
  let r = await req('POST', '/api/subscribe', { email: 'not-an-email' }, { anon: true });
  assert.strictEqual(r.status, 400);
  const before = mails.length;
  r = await req('POST', '/api/subscribe', { email: 'Fan@Example.com' }, { anon: true });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.confirm, true, 'with email set up, sign-ups confirm by email first');
  assert.ok(!store.get().subscribers.some((x) => x.email === 'fan@example.com'), 'not on the list until confirmed');
  for (let i = 0; i < 50 && mails.length === before; i++) await new Promise((ok) => setTimeout(ok, 20));
  const confirmMail = mails.slice(before).find((x) => /^To: fan@example\.com/im.test(x));
  assert.ok(confirmMail, 'a confirmation email was sent');
  const link = confirmMail.replace(/=\r?\n/g, '').replace(/=3D/g, '=').match(/\/api\/subscribe\/confirm\?e=[^\s"<]+/)[0].replace(/&amp;/g, '&');
  // A wrong token does nothing.
  r = await req('GET', link.replace(/t=\w+/, 't=0000'), null, { anon: true });
  assert.match(r.headers.get('location'), /subscribed=0/);
  r = await req('GET', link, null, { anon: true });
  assert.match(r.headers.get('location'), /subscribed=1/);
  // Bots that fill the hidden field are quietly ignored.
  await req('POST', '/api/subscribe', { email: 'bot@example.com', website: 'spam' }, { anon: true });
  r = await req('POST', '/api/orders', { items: [vase()], shippingId: 'standard', customer: { ...customer, email: 'buyer@example.com', name: '=Buyer' }, payMethod: 'later', subscribe: true }, { anon: true });
  assert.strictEqual(r.status, 200, r.text);
  r = await req('GET', '/api/admin/subscribers');
  assert.deepStrictEqual(r.json.subscribers.map((x) => x.email), ['buyer@example.com', 'fan@example.com']);
  assert.strictEqual(r.json.subscribers[0].source, 'checkout');
  assert.strictEqual(r.json.reminders.sent, 1);
  r = await req('GET', '/api/admin/subscribers.csv');
  assert.match(r.headers.get('content-disposition'), /attachment/);
  assert.match(r.text, /^Email,Name,Signed up,Where\r\n/);
  assert.match(r.text, /buyer@example\.com,'=Buyer,/, 'formulas are defused');
  assert.strictEqual((await req('GET', '/api/admin/subscribers.csv', null, { anon: true })).status, 401);
  // Unsubscribe from a link.
  const marketing = require('../lib/marketing');
  r = await req('POST', '/api/unsubscribe', { e: 'fan@example.com', t: marketing.unsubToken(store.get().sessionSecret, 'fan@example.com') }, { anon: true });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(store.get().subscribers.map((x) => x.email), ['buyer@example.com']);
  // Admin removal.
  r = await req('DELETE', '/api/admin/subscribers/buyer%40example.com');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(store.get().subscribers.length, 0);
  // The unsubscribe page exists and is kept out of search engines.
  r = await req('GET', '/unsubscribe?e=x%40example.com&t=abc', null, { anon: true });
  assert.strictEqual(r.status, 200);
  assert.match(r.text, /noindex/);
});

test('photo reviews: saved as WebP without camera details, shown once approved, removable', async (t) => {
  let sharp;
  try { sharp = require('sharp'); } catch { return t.skip('sharp is not installed'); }
  let r = await req('POST', '/api/orders', { items: [vase()], shippingId: 'standard', customer, payMethod: 'later' }, { anon: true });
  const o = store.get().orders.find((x) => x.number === r.json.number);
  const tok = new URL(r.json.orderUrl).searchParams.get('t');
  await req('PUT', `/api/admin/orders/${o.id}`, { status: 'Completed' });
  const jpg = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#c33' } })
    .withMetadata({ exif: { IFD0: { Copyright: 'secret place' } } }).jpeg().toBuffer();
  const form = () => {
    const fd = new FormData();
    fd.append('t', tok);
    fd.append('productId', 'vase');
    fd.append('rating', '4');
    fd.append('text', 'Looks great');
    return fd;
  };
  // Not an image.
  let fd = form();
  fd.append('photo', new Blob(['hello'], { type: 'text/plain' }), 'x.txt');
  r = await req('POST', `/api/orders/${o.id}/reviews`, null, { anon: true, form: fd });
  assert.strictEqual(r.status, 400);
  fd = form();
  fd.append('photo', new Blob([jpg], { type: 'image/jpeg' }), 'pic.jpg');
  r = await req('POST', `/api/orders/${o.id}/reviews`, null, { anon: true, form: fd });
  assert.strictEqual(r.status, 200, r.text);
  const rev = store.get().reviews.find((x) => x.orderId === o.id);
  assert.match(rev.photo, /^\/media\/review-[\w-]+\.webp$/);
  const file = path.join(store.MEDIA_DIR, path.basename(rev.photo));
  const meta = await sharp(file).metadata();
  assert.strictEqual(meta.format, 'webp');
  assert.ok(!meta.exif, 'camera details removed');
  let p = await req('GET', '/api/products/vase', null, { anon: true });
  assert.ok(!p.json.reviews.some((x) => x.photo), 'not shown before approval');
  await req('PUT', `/api/admin/reviews/${rev.id}`, { approved: true });
  p = await req('GET', '/api/products/vase', null, { anon: true });
  assert.strictEqual(p.json.reviews.find((x) => x.text === 'Looks great').photo, rev.photo);
  r = await req('GET', '/api/admin/inbox');
  assert.strictEqual(r.json.reviews.find((x) => x.id === rev.id).photo, rev.photo);
  await req('PUT', `/api/admin/reviews/${rev.id}`, { removePhoto: true });
  assert.ok(!fs.existsSync(file));
  assert.ok(!store.get().reviews.find((x) => x.id === rev.id).photo);
  // Photos can be turned off.
  s().store.allowReviewPhotos = false;
  const r2 = await req('POST', '/api/orders', { items: [vase()], shippingId: 'standard', customer, payMethod: 'later' }, { anon: true });
  const o2 = store.get().orders.find((x) => x.number === r2.json.number);
  await req('PUT', `/api/admin/orders/${o2.id}`, { status: 'Completed' });
  fd = new FormData();
  fd.append('t', new URL(r2.json.orderUrl).searchParams.get('t'));
  fd.append('productId', 'vase');
  fd.append('rating', '5');
  fd.append('photo', new Blob([jpg], { type: 'image/jpeg' }), 'pic.jpg');
  r = await req('POST', `/api/orders/${o2.id}/reviews`, null, { anon: true, form: fd });
  assert.strictEqual(r.status, 400);
  s().store.allowReviewPhotos = true;
});

test('Stripe Tax: card orders get tax from Stripe by address; pay later keeps the flat rate', async () => {
  s().payments.stripeCalculatesTax = true;
  let r = await req('POST', '/api/cart/price', { items: [vase()], shippingId: 'standard', payMethod: 'card' });
  assert.strictEqual(r.json.totals.tax, 0);
  assert.strictEqual(r.json.totals.taxByStripe, true);
  r = await req('POST', '/api/cart/price', { items: [vase()], shippingId: 'standard', payMethod: 'later' });
  assert.strictEqual(r.json.totals.tax, 1, '5% flat rate on $20');
  assert.ok(!r.json.totals.taxByStripe);

  fake.calls.length = 0;
  r = await req('POST', '/api/orders', { items: [vase()], shippingId: 'standard', customer, payMethod: 'card' }, { anon: true });
  assert.strictEqual(r.status, 200, r.text);
  const cust = fake.calls.find((c) => c.url === '/v1/customers');
  assert.strictEqual(cust.form['shipping[address][postal_code]'], '12207');
  assert.strictEqual(cust.form['shipping[address][country]'], 'US');
  const sess = fake.calls.find((c) => c.url === '/v1/checkout/sessions').form;
  assert.strictEqual(sess['automatic_tax[enabled]'], 'true');
  assert.strictEqual(sess['line_items[0][price_data][tax_behavior]'], 'exclusive');
  assert.ok(!sess.customer_email, 'customer, not customer_email');
  const o = store.get().orders.find((x) => x.number === r.json.number);
  const before = o.totals.total;
  fake.pay(o.payment.sessionId);
  const tok = new URL(r.json.orderUrl).searchParams.get('t');
  r = await req('GET', `/api/orders/${o.id}?t=${tok}`, null, { anon: true });
  assert.strictEqual(r.json.payment.status, 'paid');
  const tax = Math.round(before * 100 * 0.08) / 100;
  assert.strictEqual(o.totals.tax, tax);
  assert.strictEqual(o.totals.total, Math.round((before + tax) * 100) / 100);
  assert.strictEqual(o.payment.amount, o.totals.total);

  // Pickup has no address: Stripe asks for a billing address instead.
  fake.calls.length = 0;
  r = await req('POST', '/api/orders', { items: [vase()], shippingId: 'pickup', customer: { ...customer, shipTo: undefined }, payMethod: 'card' }, { anon: true });
  assert.strictEqual(r.status, 200, r.text);
  assert.strictEqual(fake.calls.find((c) => c.url === '/v1/checkout/sessions').form.billing_address_collection, 'required');
  s().payments.stripeCalculatesTax = false;
});
