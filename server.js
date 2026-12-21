'use strict';

const fs = require('fs');
const path = require('path');
const express = require('express');
const cookieSession = require('cookie-session');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');

const store = require('./lib/store');
const { analyze, MeshError } = require('./lib/mesh');
const { quotePart, orderTotals, shippingOptions, QuoteError, money } = require('./lib/quote');
const { sanitizeSettings, validateSettings } = require('./lib/sanitize');
const { DEFAULT_SETTINGS, ROW_TEMPLATES, HELP } = require('./lib/defaults');
const mailer = require('./lib/mailer');
const preview = require('./lib/preview');
const keychain = require('./lib/keychain');
const payments = require('./lib/payments');
const { findDiscount } = require('./lib/discounts');
const backups = require('./lib/backups');
const seo = require('./lib/seo');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';

const db = store.load();
const settings = () => store.get().settings;

const app = express();
app.disable('x-powered-by');
// Cloudflare Tunnel (or another proxy) runs on this computer and passes on
// the visitor's address and https. Only trust it from this computer.
app.set('trust proxy', process.env.TRUST_PROXY || 'loopback');

app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'same-origin');
  res.set('X-Frame-Options', 'SAMEORIGIN');
  next();
});
// Stripe signs the raw body, so this route must come before the JSON parser.
app.post('/api/stripe/webhook', express.raw({ type: 'application/json', limit: '1mb' }), (req, res, next) => stripeWebhook(req, res).catch(next));
app.use(express.json({ limit: '2mb' }));
app.use(
  cookieSession({
    name: 'shop_admin',
    keys: [db.sessionSecret],
    httpOnly: true,
    sameSite: 'strict',
    secure: process.env.COOKIE_SECURE === '1',
  })
);
// Mark the login cookie secure whenever the visit is over https (through the
// tunnel), while still allowing plain http on the home network.
app.use((req, res, next) => {
  if (req.secure) req.sessionOptions.secure = true;
  next();
});

// ---------- helpers ----------

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function requireAdmin(req, res, next) {
  const d = store.get();
  const s = req.session;
  const admin = currentAdmin(req);
  if (!admin) return res.status(401).json({ error: 'Please log in.' });
  const timeoutMs = Number(settings().security.sessionTimeoutMinutes) * 60000;
  if (timeoutMs > 0 && Date.now() - (s.seen || 0) > timeoutMs) {
    req.session = null;
    return res.status(401).json({ error: 'Your session timed out. Please log in again.' });
  }
  s.seen = Date.now();
  req.admin = admin;
  next();
}

// The admin user this request's session belongs to, if it is still valid.
// Changing a user's password or removing them ends their sessions.
function currentAdmin(req) {
  const s = req.session;
  if (!s || !s.uid) return null;
  return store.get().admins.find((a) => a.id === s.uid && a.sessionVersion === s.v) || null;
}

const USERNAME_RE = /^[\w.@-]{3,64}$/;
const USERNAME_HELP = 'Use 3 to 64 letters, numbers or . _ @ - for the username.';

function findUser(username) {
  const u = String(username || '').toLowerCase();
  return store.get().admins.find((a) => a.username.toLowerCase() === u);
}

async function newAdmin(username, password) {
  username = String(username || '').trim();
  if (!USERNAME_RE.test(username)) throw new HttpError(400, USERNAME_HELP);
  if (findUser(username)) throw new HttpError(400, `There is already a user called ${username}.`);
  checkPassword(password);
  const a = { id: store.newId(8), username, passwordHash: await bcrypt.hash(password, 12), sessionVersion: 1, createdAt: new Date().toISOString() };
  store.get().admins.push(a);
  return a;
}

function publicSettings() {
  const s = structuredClone(settings());
  delete s.notifications;
  delete s.security;
  s.materials = s.materials.filter((m) => m.enabled);
  s.finishes = s.finishes.filter((f) => f.enabled);
  s.shippingOptions = shippingOptions(settings());
  delete s.shipping.options;
  s.keychainOptions = keychain.publicInfo(s.keychains);
  delete s.keychains.blockedWords;
  // Payment keys and discount codes stay private.
  s.payments = {
    card: payments.enabled(settings()),
    allowPayLater: s.payments.allowPayLater,
    payLaterLabel: s.payments.payLaterLabel,
    payButtonText: s.payments.payButtonText,
  };
  s.hasDiscounts = s.discounts.some((d) => d.enabled);
  delete s.discounts;
  delete s.backups;
  s.home.reviews = s.home.showReviews ? s.home.reviews : [];
  return s;
}

function assertOpen() {
  if (settings().general.maintenanceMode) throw new HttpError(503, settings().general.maintenanceMessage);
}

// A visit from this computer itself, not one passed on by the tunnel.
function isLoopback(req) {
  const a = req.socket.remoteAddress || '';
  const proxied = ['x-forwarded-for', 'x-forwarded-proto', 'x-forwarded-host', 'forwarded', 'x-real-ip', 'cf-connecting-ip', 'cf-ray'].some((k) => req.headers[k]);
  return (a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1') && !proxied;
}

// ---------- uploads ----------

// The size limit follows the admin setting, so read it on each request.
function quoteUpload(req, res, next) {
  const mb = Math.max(1, Number(settings().quoting.maxFileSizeMB) || 1);
  multer({ storage: multer.memoryStorage(), limits: { fileSize: mb * 1024 * 1024, files: 1 } }).single('file')(req, res, next);
}

const imageUpload = multer({
  storage: multer.diskStorage({
    destination: store.MEDIA_DIR,
    filename: (req, file, cb) => cb(null, store.newId(8) + path.extname(file.originalname).toLowerCase()),
  }),
  limits: { fileSize: 15 * 1024 * 1024, files: 10 },
  fileFilter: (req, file, cb) => {
    const ok = /\.(png|jpe?g|webp|gif|avif)$/i.test(file.originalname) && /^image\//.test(file.mimetype);
    cb(ok ? null : new HttpError(400, 'Only PNG, JPG, WEBP, GIF or AVIF images can be uploaded.'), ok);
  },
});

// ---------- public API ----------

app.get('/api/public/settings', (req, res) => res.json(publicSettings()));

function publicProduct(p) {
  const s = settings().store;
  const out = { ...p };
  if (!s.showStockCount && out.stock != null) {
    out.lowStock = out.stock > 0 && out.stock <= s.lowStockThreshold;
    out.stockLabel = out.stock <= 0 ? 'Out of stock' : out.lowStock ? 'Only a few left' : 'In stock';
    delete out.stock;
  }
  out.inStock = p.stock == null || p.stock > 0;
  // Only a view-only preview link is public; the model file itself never is.
  out.model = p.model ? { sizeMm: p.model.metrics.sizeMm, previewUrl: preview.previewUrl(store.get().sessionSecret, p.id) } : null;
  return out;
}

// The scrambled, view-only preview of a product's 3D model.
app.get('/api/products/:id/preview', (req, res) => {
  const p = store.get().products.find((x) => x.id === req.params.id && x.active);
  if (!p || !p.model || !settings().store.enabled) return res.status(404).json({ error: 'Not found.' });
  if (!preview.checkSignature(store.get().sessionSecret, p.id, req.query.exp, req.query.sig)) {
    return res.status(403).json({ error: 'This preview link has expired. Reload the page.' });
  }
  let stored;
  try {
    stored = fs.readFileSync(path.join(store.MODEL_DIR, `${p.model.id}.hpv`));
  } catch {
    return res.status(404).json({ error: 'Not found.' });
  }
  res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'Content-Type': 'application/octet-stream' });
  res.send(preview.scramble(stored));
});

app.get('/api/products', (req, res) => {
  const s = settings().store;
  if (!s.enabled) return res.json([]);
  const list = store
    .get()
    .products.filter((p) => p.active && (s.showOutOfStock || p.stock == null || p.stock > 0))
    .map(publicProduct);
  res.json(list);
});

app.get('/api/products/:id', (req, res) => {
  const p = store.get().products.find((x) => x.id === req.params.id && x.active);
  if (!p || !settings().store.enabled) return res.status(404).json({ error: 'Product not found.' });
  res.json(publicProduct(p));
});

app.post(
  '/api/quote/upload',
  quoteUpload,
  wrap(async (req, res) => {
    assertOpen();
    const q = settings().quoting;
    if (!q.enabled) throw new HttpError(403, 'Instant quotes are turned off right now.');
    if (!req.file) throw new HttpError(400, 'Choose a file to upload.');
    if (req.file.size > Number(q.maxFileSizeMB) * 1024 * 1024) throw new HttpError(413, `Files can be up to ${q.maxFileSizeMB} MB.`);
    const ext = path.extname(req.file.originalname).slice(1).toLowerCase();
    if (!q.allowedExtensions.includes(ext)) throw new HttpError(400, `Upload one of: ${q.allowedExtensions.map((e) => '.' + e).join(', ')}.`);
    const unit = q.allowUnitSelection && ['mm', 'cm', 'in'].includes(req.body.unit) ? req.body.unit : q.defaultUnit;

    let metrics;
    try {
      metrics = analyze(req.file.buffer, ext, unit);
    } catch (e) {
      if (e instanceof MeshError) throw new HttpError(422, e.message);
      throw new HttpError(422, 'This file could not be read. Check that it is a valid 3D model.');
    }

    const id = store.newId(16);
    fs.writeFileSync(path.join(store.UPLOAD_DIR, `${id}.${ext}`), req.file.buffer);
    const fileName = path.basename(req.file.originalname).replace(/[^\w.\- ()]+/g, '_').slice(0, 120);
    store.get().uploads[id] = { id, fileName, ext, unit, metrics, size: req.file.size, createdAt: new Date().toISOString(), keptAt: null, saved: null, orderId: null };
    store.save();

    let opts = {};
    try { opts = JSON.parse(req.body.options || '{}'); } catch { /* defaults */ }
    res.json({ uploadId: id, fileName, ext, unit, metrics, quote: quotePart(settings(), metrics, opts) });
  })
);

const EXPIRED = 'That upload has expired. Please upload the file again.';

app.post(
  '/api/quote/price',
  wrap(async (req, res) => {
    const u = store.get().uploads[req.body.uploadId];
    if (!u) throw new HttpError(404, EXPIRED);
    res.json(quotePart(settings(), u.metrics, req.body.options || {}));
  })
);

// Uploads are deleted after a short time unless they are kept: added to a
// cart, or saved as a quote. Kept files follow the longer retention setting.
function keepUpload(u) {
  if (!u.keptAt) {
    u.keptAt = new Date().toISOString();
    return true;
  }
  return false;
}

// Called when a customer adds a custom model to their cart.
app.post('/api/quote/keep', (req, res) => {
  const u = store.get().uploads[req.body.uploadId];
  if (!u) return res.status(404).json({ error: EXPIRED });
  if (keepUpload(u)) store.save();
  res.json({ ok: true });
});

// Save a quote so the customer can come back to it with a link.
app.post('/api/quote/save', (req, res) => {
  if (!settings().quoting.allowSavingQuotes) return res.status(403).json({ error: 'Saving quotes is turned off.' });
  const u = store.get().uploads[req.body.uploadId];
  if (!u) return res.status(404).json({ error: EXPIRED });
  const q = quotePart(settings(), u.metrics, req.body.options || {});
  keepUpload(u);
  u.saved = { at: new Date().toISOString(), options: q.options };
  store.save();
  res.json({ url: `/quote?saved=${u.id}`, quote: q });
});

// Reopen a saved quote. Prices are worked out again with today's settings.
app.get('/api/quote/saved/:id', (req, res) => {
  const u = store.get().uploads[req.params.id];
  if (!u || !u.saved) return res.status(404).json({ error: 'This saved quote has expired or was removed.' });
  res.json({ uploadId: u.id, fileName: u.fileName, ext: u.ext, unit: u.unit, metrics: u.metrics, options: u.saved.options, quote: quotePart(settings(), u.metrics, u.saved.options) });
});

// The model file of a saved quote, for the 3D preview.
app.get('/api/quote/saved/:id/file', (req, res) => {
  const u = store.get().uploads[req.params.id];
  if (!u || !u.saved) return res.status(404).json({ error: 'This saved quote has expired or was removed.' });
  res.set('Cache-Control', 'private, max-age=3600');
  res.sendFile(path.join(store.UPLOAD_DIR, `${u.id}.${u.ext}`));
});

// Price a cart. Every price is computed here; the browser's numbers are never trusted.
async function priceItems(items) {
  const d = store.get();
  const s = settings();
  if (!Array.isArray(items) || !items.length) throw new HttpError(400, 'Your cart is empty.');
  if (items.length > 100) throw new HttpError(400, 'Too many items in one order.');
  const priced = [];
  const problems = [];
  for (const raw of items) {
    if (raw.type === 'custom') {
      const u = d.uploads[raw.uploadId];
      if (!u) { problems.push('A custom model in your cart has expired. Please upload it again.'); continue; }
      if (keepUpload(u)) store.save();
      const q = quotePart(s, u.metrics, { ...raw.options, quantity: raw.options?.quantity ?? raw.quantity });
      if (!q.fits) problems.push(`${u.fileName} is too big for our printer.`);
      priced.push({ type: 'custom', uploadId: u.id, fileName: u.fileName, quantity: q.options.quantity, options: q.options, estimate: q.estimate, breakdown: q.breakdown, lineTotal: q.lineTotal });
    } else if (raw.type === 'product') {
      const p = d.products.find((x) => x.id === raw.productId && x.active);
      if (!p || !s.store.enabled) { problems.push('An item in your cart is no longer available.'); continue; }
      const max = Number(s.store.maxQuantityPerItem) || 1;
      const quantity = Math.min(Math.max(Math.floor(Number(raw.quantity) || 1), 1), max);
      if (p.stock != null && p.stock < quantity) problems.push(p.stock <= 0 ? `${p.name} is out of stock.` : `Only ${p.stock} of ${p.name} left.`);
      const colors = String(p.colors || '').split(',').map((c) => c.trim()).filter(Boolean);
      const color = colors.includes(raw.color) ? raw.color : colors[0] || '';
      priced.push({ type: 'product', productId: p.id, name: p.name, image: p.images?.[0] || '', color, quantity, unitPrice: money(p.price), lineTotal: money(p.price * quantity) });
    } else if (raw.type === 'keychain') {
      if (!s.keychains.enabled) { problems.push('Custom keychains are not available right now.'); continue; }
      let design;
      try {
        design = await keychain.cleanDesign(s.keychains, raw);
      } catch (e) {
        if (!(e instanceof keychain.DesignError)) throw e;
        problems.push(`Keychain "${String(raw.text || '').slice(0, 40)}": ${e.message}`);
        continue;
      }
      const max = Number(s.store.maxQuantityPerItem) || 1;
      const quantity = Math.min(Math.max(Math.floor(Number(raw.quantity) || 1), 1), max);
      const unit = money(keychain.unitPrice(s.keychains, design));
      priced.push({ type: 'keychain', ...design, quantity, unitPrice: unit, lineTotal: money(unit * quantity) });
    }
  }
  return { priced, problems };
}

// ---------- orders and payments ----------

// The address customers use: the public URL from the settings, or the one
// this visit came in on.
function baseUrl(req) {
  return settings().general.publicUrl || `${req.protocol}://${req.get('host')}`;
}

// A secret per order, so only the customer (with the link) can see it.
function orderToken(id) {
  return crypto.createHmac('sha256', store.get().sessionSecret).update(`order:${id}`).digest('hex').slice(0, 32);
}
function checkToken(id, token) {
  const want = Buffer.from(orderToken(id));
  const got = Buffer.from(String(token || ''));
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
function orderLink(base, order) {
  return `${base}/order?o=${encodeURIComponent(order.id)}&t=${orderToken(order.id)}`;
}

function pricedTotals(s, priced, body) {
  const subtotal = priced.reduce((a, i) => a + i.lineTotal, 0);
  const { discount, error } = findDiscount(s, store.get().orders, body.discountCode, subtotal);
  const totals = orderTotals(s, priced.map((i) => i.lineTotal), body.shippingId, discount);
  return { totals, discountError: error || '' };
}

app.post(
  '/api/cart/price',
  wrap(async (req, res) => {
    const s = settings();
    const { priced, problems } = await priceItems(req.body.items);
    const { totals, discountError } = pricedTotals(s, priced, req.body);
    res.json({ items: priced, problems, totals, discountError, shippingOptions: shippingOptions(s) });
  })
);

function addHistory(order, status, note) {
  order.status = status;
  order.history.push({ at: new Date().toISOString(), status, ...(note ? { note } : {}) });
}

// Stock and uploaded files are held for an order until it is cancelled.
function releaseOrder(d, order) {
  for (const item of order.items) {
    if (item.type === 'product') {
      const p = d.products.find((x) => x.id === item.productId);
      if (p && p.stock != null) p.stock += item.quantity;
    }
    if (item.type === 'custom' && d.uploads[item.uploadId]?.orderId === order.id) delete d.uploads[item.uploadId].orderId;
  }
}

function cancelUnpaid(order, reason) {
  const s = settings();
  const d = store.get();
  if (order.payment?.status !== 'unpaid') return;
  order.payment.status = 'expired';
  releaseOrder(d, order);
  addHistory(order, s.orders.cancelledStatus, reason);
  store.save();
}

// Called when Stripe says a checkout session was paid (webhook, or the
// customer coming back to the site). Safe to call more than once.
function markPaid(order, session, base) {
  const s = settings();
  if (!order.payment || order.payment.status === 'paid' || order.payment.status === 'refunded') return false;
  if (session.payment_status !== 'paid' || session.metadata?.orderId !== order.id) return false;
  const wasExpired = order.payment.status === 'expired';
  order.payment.status = 'paid';
  order.payment.paidAt = new Date().toISOString();
  order.payment.amount = (session.amount_total || 0) / 100;
  order.payment.paymentIntent = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id || '';
  order.payment.sessionId = session.id;
  if (wasExpired) {
    // Paid at the last moment after we gave up on it: take the stock again.
    const d = store.get();
    for (const item of order.items) {
      if (item.type === 'product') {
        const p = d.products.find((x) => x.id === item.productId);
        if (p && p.stock != null) p.stock -= item.quantity;
      }
      if (item.type === 'custom' && d.uploads[item.uploadId]) d.uploads[item.uploadId].orderId = order.id;
    }
  }
  addHistory(order, s.orders.defaultStatus, 'Paid by card');
  store.save();
  mailer.sendOrderEmails(s, order, { link: orderLink(base, order) }).catch((e) => console.error('Email failed:', e.message));
  return true;
}

app.post(
  '/api/orders',
  wrap(async (req, res) => {
    assertOpen();
    const s = settings();
    if (!s.checkout.enabled) throw new HttpError(403, 'Checkout is turned off right now.');
    const c = req.body.customer || {};
    const customer = {
      name: String(c.name || '').trim().slice(0, 200),
      email: String(c.email || '').trim().slice(0, 200),
      phone: String(c.phone || '').trim().slice(0, 50),
      address: String(c.address || '').trim().slice(0, 1000),
    };
    if (!customer.name) throw new HttpError(400, 'Enter your name.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email)) throw new HttpError(400, 'Enter a valid email address.');
    if (s.checkout.requirePhone && !customer.phone) throw new HttpError(400, 'Enter a phone number.');
    if (s.checkout.requireShippingAddress && req.body.shippingId !== 'pickup' && !customer.address) throw new HttpError(400, 'Enter a shipping address.');
    if (s.checkout.termsCheckboxRequired && !req.body.acceptedTerms) throw new HttpError(400, 'Please accept the terms to place your order.');

    const { priced, problems } = await priceItems(req.body.items);
    if (problems.length) throw new HttpError(409, problems.join(' '));
    const { totals, discountError } = pricedTotals(s, priced, req.body);
    if (discountError) throw new HttpError(409, discountError);

    const card = payments.enabled(s) && !(s.payments.allowPayLater && req.body.payMethod === 'later') && totals.total > 0;
    const d = store.get();
    d.orderCounter += 1;
    const order = {
      id: store.newId(10),
      number: `${s.checkout.orderNumberPrefix}${d.orderCounter}`,
      createdAt: new Date().toISOString(),
      status: card ? s.orders.awaitingPaymentStatus : s.orders.defaultStatus,
      customer,
      items: priced.map((i) => (i.type === 'keychain' ? { ...i, dims: keychain.dimsFrom(s.keychains, i) } : i)),
      totals,
      payment: { method: card ? 'card' : totals.total > 0 ? 'invoice' : 'none', status: card ? 'unpaid' : totals.total > 0 ? 'due' : 'paid' },
      tracking: { carrier: '', number: '', url: '' },
      notes: s.store.allowOrderNotes ? String(req.body.notes || '').slice(0, 4000) : '',
      adminNotes: '',
      history: [{ at: new Date().toISOString(), status: card ? s.orders.awaitingPaymentStatus : s.orders.defaultStatus }],
    };
    d.orders.unshift(order);
    for (const item of priced) {
      if (item.type === 'custom') d.uploads[item.uploadId].orderId = order.id;
      if (item.type === 'product') {
        const p = d.products.find((x) => x.id === item.productId);
        if (p && p.stock != null) p.stock -= item.quantity;
      }
    }
    store.save();
    const base = baseUrl(req);
    const link = orderLink(base, order);

    if (card) {
      try {
        const session = await payments.createCheckout(s, order, { successUrl: `${link}&session_id={CHECKOUT_SESSION_ID}`, cancelUrl: `${link}&canceled=1` });
        order.payment.sessionId = session.id;
        order.payment.startedAt = new Date().toISOString();
        store.save();
        return res.json({ number: order.number, orderUrl: link, paymentUrl: session.url });
      } catch (e) {
        console.error('Stripe checkout failed:', e.message);
        // Undo the order so the customer can simply try again.
        releaseOrder(d, order);
        d.orders.splice(d.orders.indexOf(order), 1);
        store.save();
        throw new HttpError(502, 'Card payments are not working right now. Please try again in a few minutes, or contact us.');
      }
    }
    mailer.sendOrderEmails(s, order, { link }).catch((e) => console.error('Email failed:', e.message));
    res.json({ number: order.number, orderUrl: link, totals, message: s.checkout.thankYouMessage, paymentInstructions: order.payment.status === 'due' ? s.checkout.paymentInstructions : '' });
  })
);

function findOrderFor(req) {
  const o = store.get().orders.find((x) => x.id === req.params.id);
  if (!o || !checkToken(o.id, req.query.t || req.body?.t)) throw new HttpError(404, 'We could not find that order. Check the link in your email.');
  return o;
}

// What the customer sees on their order page.
function publicOrder(o) {
  const s = settings();
  return {
    number: o.number,
    createdAt: o.createdAt,
    status: o.status,
    cancelled: o.status === s.orders.cancelledStatus,
    history: o.history.map((h) => ({ at: h.at, status: h.status, note: h.note || '' })),
    customer: { name: o.customer.name, address: o.customer.address },
    items: o.items.map((i) => ({ title: payments.itemTitle(i), detail: payments.itemDetail(i), quantity: i.quantity, lineTotal: i.lineTotal, type: i.type })),
    totals: o.totals,
    payment: { method: o.payment?.method || 'invoice', status: o.payment?.status || 'due', refunded: o.payment?.refunded || 0 },
    canPay: o.payment?.method === 'card' && o.payment.status === 'unpaid' && payments.enabled(s),
    paymentInstructions: o.payment?.status === 'due' ? s.checkout.paymentInstructions : '',
    tracking: o.tracking?.number ? o.tracking : null,
    steps: s.orders.statuses.filter((x) => x !== s.orders.awaitingPaymentStatus && x !== s.orders.cancelledStatus),
  };
}

app.get(
  '/api/orders/:id',
  wrap(async (req, res) => {
    const o = findOrderFor(req);
    const s = settings();
    // Back from Stripe: confirm the payment now rather than waiting for the webhook.
    if (o.payment?.method === 'card' && o.payment.status !== 'paid' && o.payment.sessionId && payments.enabled(s)) {
      try {
        const session = await payments.getSession(s, o.payment.sessionId);
        markPaid(o, session, baseUrl(req));
      } catch (e) {
        console.error('Could not check the payment:', e.message);
      }
    }
    res.json(publicOrder(o));
  })
);

// Pay for an order whose payment page was closed or ran out of time.
app.post(
  '/api/orders/:id/pay',
  wrap(async (req, res) => {
    const o = findOrderFor(req);
    const s = settings();
    if (!payments.enabled(s) || o.payment?.method !== 'card') throw new HttpError(409, 'This order is not paid by card.');
    if (o.payment.status === 'paid') return res.json({ paid: true });
    if (o.payment.status !== 'unpaid') throw new HttpError(409, 'This order was cancelled because it was not paid in time. Please place it again.');
    if (o.payment.sessionId) {
      const old = await payments.getSession(s, o.payment.sessionId).catch(() => null);
      if (old && markPaid(o, old, baseUrl(req))) return res.json({ paid: true });
      if (old?.status === 'open') return res.json({ paymentUrl: old.url });
    }
    const link = orderLink(baseUrl(req), o);
    const session = await payments.createCheckout(s, o, { successUrl: `${link}&session_id={CHECKOUT_SESSION_ID}`, cancelUrl: `${link}&canceled=1` });
    o.payment.sessionId = session.id;
    o.payment.startedAt = new Date().toISOString();
    store.save();
    res.json({ paymentUrl: session.url });
  })
);

async function stripeWebhook(req, res) {
  const s = settings();
  if (!payments.enabled(s) || !s.payments.stripeWebhookSecret) return res.status(400).send('Webhooks are not set up.');
  let event;
  try {
    event = payments.webhookEvent(s, req.body, req.headers['stripe-signature']);
  } catch (e) {
    return res.status(400).send(`Webhook signature check failed: ${e.message}`);
  }
  const obj = event.data.object;
  const d = store.get();
  if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
    const o = d.orders.find((x) => x.id === obj.metadata?.orderId);
    if (o) markPaid(o, obj, s.general.publicUrl || '');
  } else if (event.type === 'checkout.session.expired') {
    const o = d.orders.find((x) => x.id === obj.metadata?.orderId);
    if (o && o.payment?.sessionId === obj.id) cancelUnpaid(o, 'Not paid in time');
  } else if (event.type === 'charge.refunded') {
    const pi = typeof obj.payment_intent === 'string' ? obj.payment_intent : obj.payment_intent?.id;
    const o = d.orders.find((x) => x.payment?.paymentIntent && x.payment.paymentIntent === pi);
    if (o) {
      o.payment.refunded = (obj.amount_refunded || 0) / 100;
      if (obj.refunded) o.payment.status = 'refunded';
      store.save();
    }
  }
  res.json({ received: true });
}

// Orders still unpaid after the payment time limit: check with Stripe once
// more, then cancel them and release their stock.
async function expireUnpaidOrders() {
  const s = settings();
  if (!payments.enabled(s)) return;
  const limit = (Math.min(1440, Math.max(30, Number(s.payments.unpaidOrderExpiryMinutes) || 60)) + 5) * 60000;
  for (const o of store.get().orders) {
    if (o.payment?.method !== 'card' || o.payment.status !== 'unpaid') continue;
    if (Date.now() - Date.parse(o.payment.startedAt || o.createdAt) < limit) continue;
    try {
      const session = o.payment.sessionId ? await payments.getSession(s, o.payment.sessionId) : null;
      if (session && markPaid(o, session, s.general.publicUrl || '')) continue;
      if (session?.status === 'open') { await payments.expireSession(s, session.id); }
      cancelUnpaid(o, 'Not paid in time');
    } catch (e) {
      console.error(`Could not check payment for ${o.number}:`, e.message);
    }
  }
}

// ---------- admin auth ----------

const attempts = new Map(); // ip -> { count, until }

// While no admin exists, a one-time setup code is printed in the terminal.
// Anyone who can see that terminal can create the first admin from any device
// on the network; on the computer running the site, no code is needed.
let setupCode = null;
function currentSetupCode() {
  if (store.get().admins.length) return null;
  setupCode ||= crypto.randomBytes(4).toString('hex').toUpperCase();
  return setupCode;
}

function lockedOut(ip) {
  const a = attempts.get(ip);
  if (a && a.until > Date.now()) {
    const mins = Math.ceil((a.until - Date.now()) / 60000);
    throw new HttpError(429, `Too many failed attempts. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`);
  }
}

function recordFailure(ip) {
  const sec = settings().security;
  const count = (attempts.get(ip)?.count || 0) + 1;
  const locked = count >= Number(sec.maxLoginAttempts);
  attempts.set(ip, { count: locked ? 0 : count, until: locked ? Date.now() + Number(sec.lockoutMinutes) * 60000 : 0 });
}

app.get('/api/admin/status', (req, res) => {
  const none = store.get().admins.length === 0;
  const me = currentAdmin(req);
  res.json({
    setupNeeded: none,
    setupAllowedHere: none,
    setupNeedsCode: none && !isLoopback(req),
    loggedIn: Boolean(me),
    username: me ? me.username : null,
  });
});

function checkPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 10) throw new HttpError(400, 'Use a password of at least 10 characters.');
}

app.post(
  '/api/admin/setup',
  wrap(async (req, res) => {
    if (store.get().admins.length) throw new HttpError(403, 'An admin account already exists.');
    if (!isLoopback(req)) {
      lockedOut(req.ip);
      const code = currentSetupCode();
      const given = String(req.body.setupCode || '').trim().toUpperCase();
      if (given.length !== code.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(code))) {
        recordFailure(req.ip);
        throw new HttpError(403, 'Wrong setup code. Look in the Terminal window where the site is running.');
      }
    }
    const a = await newAdmin(req.body.username, req.body.password);
    setupCode = null;
    store.save();
    req.session = { uid: a.id, v: a.sessionVersion, seen: Date.now() };
    res.json({ ok: true });
  })
);

// Compared against when the username is unknown, so a wrong username takes
// as long as a wrong password.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 12);

app.post(
  '/api/admin/login',
  wrap(async (req, res) => {
    const ip = req.ip;
    lockedOut(ip);
    const a = findUser(req.body.username);
    const ok = await bcrypt.compare(String(req.body.password || ''), a ? a.passwordHash : DUMMY_HASH);
    if (!a || !ok) {
      recordFailure(ip);
      throw new HttpError(401, 'Wrong username or password.');
    }
    attempts.delete(ip);
    req.session = { uid: a.id, v: a.sessionVersion, seen: Date.now() };
    res.json({ ok: true });
  })
);

app.post('/api/admin/logout', (req, res) => {
  req.session = null;
  res.json({ ok: true });
});

// Everything below needs a logged-in admin.
app.use('/api/admin', requireAdmin);

// Change your own username or password.
app.post(
  '/api/admin/account',
  wrap(async (req, res) => {
    const me = req.admin;
    if (!(await bcrypt.compare(String(req.body.currentPassword || ''), me.passwordHash))) throw new HttpError(400, 'Your current password is wrong.');
    const username = String(req.body.username || me.username).trim();
    if (!USERNAME_RE.test(username)) throw new HttpError(400, USERNAME_HELP);
    const other = findUser(username);
    if (other && other !== me) throw new HttpError(400, `There is already a user called ${username}.`);
    if (req.body.newPassword) {
      checkPassword(req.body.newPassword);
      me.passwordHash = await bcrypt.hash(req.body.newPassword, 12);
    }
    me.username = username;
    me.sessionVersion += 1; // logs you out on every other device
    store.save();
    req.session = { uid: me.id, v: me.sessionVersion, seen: Date.now() };
    res.json({ ok: true });
  })
);

// ---------- admin users ----------

app.get('/api/admin/users', (req, res) => {
  res.json(store.get().admins.map((a) => ({ id: a.id, username: a.username, createdAt: a.createdAt || null, you: a.id === req.admin.id })));
});

app.post(
  '/api/admin/users',
  wrap(async (req, res) => {
    const a = await newAdmin(req.body.username, req.body.password);
    store.save();
    res.json({ id: a.id, username: a.username, createdAt: a.createdAt, you: false });
  })
);

// Set a new password for another user. It logs them out everywhere.
app.post(
  '/api/admin/users/:id/password',
  wrap(async (req, res) => {
    const a = store.get().admins.find((x) => x.id === req.params.id);
    if (!a) throw new HttpError(404, 'User not found.');
    if (a.id === req.admin.id) throw new HttpError(400, 'Change your own password in the form above.');
    checkPassword(req.body.password);
    a.passwordHash = await bcrypt.hash(req.body.password, 12);
    a.sessionVersion += 1;
    store.save();
    res.json({ ok: true });
  })
);

app.delete('/api/admin/users/:id', (req, res) => {
  const d = store.get();
  if (req.params.id === req.admin.id) return res.status(400).json({ error: "You can't remove yourself. Log in as another admin to do that." });
  const before = d.admins.length;
  d.admins = d.admins.filter((a) => a.id !== req.params.id);
  if (d.admins.length === before) return res.status(404).json({ error: 'User not found.' });
  store.save();
  res.json({ ok: true });
});

// ---------- admin settings ----------

app.get('/api/admin/settings', (req, res) => {
  res.json({ settings: settings(), defaults: DEFAULT_SETTINGS, rowTemplates: ROW_TEMPLATES, help: HELP });
});

app.put('/api/admin/settings', (req, res) => {
  const clean = sanitizeSettings(req.body);
  const errors = validateSettings(clean);
  if (errors.length) return res.status(400).json({ error: errors.join('\n'), errors });
  store.get().settings = clean;
  store.save();
  res.json({ settings: clean });
});

app.post('/api/admin/settings/reset', (req, res) => {
  const section = req.body.section;
  const d = store.get();
  if (section) {
    if (!(section in DEFAULT_SETTINGS)) return res.status(400).json({ error: 'Unknown section.' });
    d.settings[section] = structuredClone(DEFAULT_SETTINGS[section]);
  } else {
    d.settings = structuredClone(DEFAULT_SETTINGS);
  }
  store.save();
  res.json({ settings: d.settings });
});

app.post(
  '/api/admin/settings/test-email',
  wrap(async (req, res) => {
    try {
      await mailer.sendTest(settings(), String(req.body.to || settings().notifications.notifyAdminEmail));
    } catch (e) {
      throw new HttpError(400, `Email failed: ${e.message}`);
    }
    res.json({ ok: true });
  })
);

app.get('/api/admin/backup', (req, res) => {
  const d = store.get();
  const backup = { exportedAt: new Date().toISOString(), settings: d.settings, products: d.products, orders: d.orders };
  res.set('Content-Disposition', `attachment; filename="shop-backup-${new Date().toISOString().slice(0, 10)}.json"`);
  res.json(backup);
});

app.post('/api/admin/restore', (req, res) => {
  const b = req.body || {};
  const d = store.get();
  if (b.settings) {
    const clean = sanitizeSettings(store.mergeDefaults(DEFAULT_SETTINGS, b.settings));
    const errors = validateSettings(clean);
    if (errors.length) return res.status(400).json({ error: errors.join('\n') });
    d.settings = clean;
  }
  if (Array.isArray(b.products) && req.query.products === '1') d.products = b.products.map(cleanProduct);
  store.save();
  res.json({ ok: true });
});

// ---------- admin products ----------

// A product's model reference, accepted only if its files really exist.
function cleanModel(m) {
  if (!m || typeof m !== 'object' || !MODEL_ID_RE.test(String(m.id)) || !['stl', 'obj', '3mf'].includes(m.ext)) return null;
  if (!fs.existsSync(path.join(store.MODEL_DIR, `${m.id}.hpv`)) || !fs.existsSync(path.join(store.MODEL_DIR, `${m.id}.${m.ext}`))) return null;
  const sz = Array.isArray(m.metrics?.sizeMm) ? m.metrics.sizeMm.map(Number) : [0, 0, 0];
  return {
    id: m.id,
    ext: m.ext,
    fileName: String(m.fileName || `model.${m.ext}`).slice(0, 120),
    unit: ['mm', 'cm', 'in'].includes(m.unit) ? m.unit : 'mm',
    size: Number(m.size) || 0,
    metrics: { sizeMm: sz, volumeMm3: Number(m.metrics?.volumeMm3) || 0, areaMm2: Number(m.metrics?.areaMm2) || 0, triangles: Number(m.metrics?.triangles) || 0 },
    uploadedAt: String(m.uploadedAt || new Date().toISOString()),
  };
}

function cleanProduct(p, existing = {}) {
  const num = (v, dflt) => (v === '' || v == null ? dflt : Number.isFinite(Number(v)) ? Number(v) : dflt);
  return {
    id: existing.id || p.id || store.newId(8),
    name: String(p.name ?? existing.name ?? '').trim().slice(0, 200) || 'Untitled product',
    description: String(p.description ?? existing.description ?? '').slice(0, 10000),
    category: String(p.category ?? existing.category ?? '').trim().slice(0, 100),
    price: Math.max(0, num(p.price, existing.price ?? 0)),
    compareAtPrice: p.compareAtPrice === '' || p.compareAtPrice == null ? null : Math.max(0, num(p.compareAtPrice, null)),
    stock: p.stock === '' || p.stock == null ? null : Math.floor(num(p.stock, 0)),
    colors: String(p.colors ?? existing.colors ?? '').slice(0, 1000),
    material: String(p.material ?? existing.material ?? '').slice(0, 100),
    dimensions: String(p.dimensions ?? existing.dimensions ?? '').slice(0, 200),
    images: Array.isArray(p.images) ? p.images.filter((u) => typeof u === 'string').slice(0, 20) : existing.images || [],
    model: p.model === undefined ? existing.model || null : cleanModel(p.model),
    featured: Boolean(p.featured),
    active: p.active === undefined ? existing.active ?? true : Boolean(p.active),
    sortOrder: num(p.sortOrder, existing.sortOrder ?? 0),
    createdAt: existing.createdAt || p.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

app.get('/api/admin/products', (req, res) => res.json(store.get().products));

app.post('/api/admin/products', (req, res) => {
  const p = cleanProduct({ ...req.body, id: undefined });
  store.get().products.push(p);
  store.save();
  res.json(p);
});

app.put('/api/admin/products/:id', (req, res) => {
  const d = store.get();
  const i = d.products.findIndex((p) => p.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: 'Product not found.' });
  const old = d.products[i].model;
  d.products[i] = cleanProduct(req.body, d.products[i]);
  store.save();
  if (old && old.id !== d.products[i].model?.id) removeModelIfUnused(old);
  res.json(d.products[i]);
});

app.delete('/api/admin/products/:id', (req, res) => {
  const d = store.get();
  const gone = d.products.find((p) => p.id === req.params.id);
  d.products = d.products.filter((p) => p.id !== req.params.id);
  store.save();
  if (gone) removeModelIfUnused(gone.model);
  res.json({ ok: true });
});

// ---------- admin product models ----------

const MODEL_ID_RE = /^[a-f0-9]{16,64}$/;

function modelUpload(req, res, next) {
  multer({ storage: multer.memoryStorage(), limits: { fileSize: 300 * 1024 * 1024, files: 1 } }).single('file')(req, res, next);
}

// Upload a product's 3D model. The original is kept private; a view-only
// preview is made for the product page.
app.post(
  '/api/admin/models',
  modelUpload,
  wrap(async (req, res) => {
    if (!req.file) throw new HttpError(400, 'Choose a file to upload.');
    const ext = path.extname(req.file.originalname).slice(1).toLowerCase();
    if (!['stl', 'obj', '3mf'].includes(ext)) throw new HttpError(400, 'Upload an STL, OBJ or 3MF file.');
    const unit = ['mm', 'cm', 'in'].includes(req.body.unit) ? req.body.unit : 'mm';
    let result;
    try {
      result = analyze(req.file.buffer, ext, unit, { keepTriangles: true });
    } catch (e) {
      throw new HttpError(422, e instanceof MeshError ? e.message : 'This file could not be read. Check that it is a valid 3D model.');
    }
    let hpv;
    try {
      hpv = preview.buildPreview(result.positions);
    } catch (e) {
      throw new HttpError(422, e.message);
    }
    const id = store.newId(12);
    fs.writeFileSync(path.join(store.MODEL_DIR, `${id}.${ext}`), req.file.buffer);
    fs.writeFileSync(path.join(store.MODEL_DIR, `${id}.hpv`), hpv);
    delete result.positions;
    res.json({
      id,
      fileName: path.basename(req.file.originalname).replace(/[^\w.\- ()]+/g, '_').slice(0, 120),
      ext,
      unit: ext === '3mf' ? 'mm' : unit,
      size: req.file.size,
      metrics: result,
      uploadedAt: new Date().toISOString(),
    });
  })
);

// The original model file, for admins only.
app.get('/api/admin/models/:id/download', (req, res) => {
  const p = store.get().products.find((x) => x.model && x.model.id === req.params.id);
  if (!p) return res.status(404).type('text').send('Model not found.');
  res.download(path.join(store.MODEL_DIR, `${p.model.id}.${p.model.ext}`), p.model.fileName);
});

// Delete a model's files if no product uses it any more.
function removeModelIfUnused(model) {
  if (!model || !MODEL_ID_RE.test(model.id)) return;
  if (store.get().products.some((p) => p.model && p.model.id === model.id)) return;
  for (const f of [`${model.id}.${model.ext}`, `${model.id}.hpv`]) fs.rm(path.join(store.MODEL_DIR, f), { force: true }, () => {});
}

app.post('/api/admin/media', imageUpload.array('images', 10), (req, res) => {
  res.json({ urls: (req.files || []).map((f) => `/media/${f.filename}`) });
});

// ---------- admin orders and uploads ----------

// Orders for the admin, with the customer's order page and the Stripe link.
function adminOrder(req, o) {
  const s = settings();
  return {
    ...o,
    payment: o.payment || { method: 'invoice', status: 'due' },
    tracking: o.tracking || { carrier: '', number: '', url: '' },
    orderUrl: orderLink(baseUrl(req), o),
    stripeUrl: payments.dashboardUrl(s, o.payment?.paymentIntent),
  };
}

app.get('/api/admin/orders', (req, res) => res.json(store.get().orders.map((o) => adminOrder(req, o))));

app.put('/api/admin/orders/:id', (req, res) => {
  const d = store.get();
  const o = d.orders.find((x) => x.id === req.params.id);
  if (!o) return res.status(404).json({ error: 'Order not found.' });
  const s = settings();
  let changed = false;
  if (req.body.status && req.body.status !== o.status) {
    if (!s.orders.statuses.includes(req.body.status)) return res.status(400).json({ error: 'Unknown status.' });
    if (req.body.status === s.orders.cancelledStatus && o.status !== s.orders.cancelledStatus) releaseOrder(d, o);
    addHistory(o, req.body.status);
    changed = true;
  }
  if (typeof req.body.adminNotes === 'string') o.adminNotes = req.body.adminNotes.slice(0, 10000);
  if (req.body.tracking && typeof req.body.tracking === 'object') {
    const carrier = String(req.body.tracking.carrier || '').slice(0, 60);
    const number = String(req.body.tracking.number || '').trim().slice(0, 100);
    const template = s.orders.carriers.find((c) => c.name === carrier)?.trackingUrl || '';
    o.tracking = { carrier, number, url: number && template ? template.replace('{tracking}', encodeURIComponent(number)) : '' };
  }
  if (req.body.paymentStatus && ['due', 'paid'].includes(req.body.paymentStatus) && o.payment?.method !== 'card') {
    o.payment = { ...(o.payment || { method: 'invoice' }), status: req.body.paymentStatus, ...(req.body.paymentStatus === 'paid' ? { paidAt: new Date().toISOString() } : {}) };
  }
  store.save();
  let emailed = false;
  if (changed && req.body.notifyCustomer !== false) {
    mailer.sendStatusEmail(s, o, { link: orderLink(baseUrl(req), o) })
      .then((sent) => { if (sent) { o.history[o.history.length - 1].emailed = true; store.save(); } })
      .catch((e) => console.error('Email failed:', e.message));
    emailed = Boolean(s.notifications.emailEnabled && s.notifications.emailCustomerOnStatusChange && (s.notifications.statusEmailStatuses || []).includes(o.status));
  }
  res.json({ ...adminOrder(req, o), emailed });
});

// Refund a card payment, in full or in part, through Stripe.
app.post(
  '/api/admin/orders/:id/refund',
  wrap(async (req, res) => {
    const s = settings();
    const o = store.get().orders.find((x) => x.id === req.params.id);
    if (!o) throw new HttpError(404, 'Order not found.');
    if (o.payment?.method !== 'card' || !['paid'].includes(o.payment.status) || !o.payment.paymentIntent) throw new HttpError(409, 'Only paid card orders can be refunded here.');
    if (!payments.enabled(s)) throw new HttpError(409, 'Stripe is not set up.');
    const left = money(o.payment.amount - (o.payment.refunded || 0));
    const amount = req.body.amount == null ? left : money(Number(req.body.amount));
    if (!(amount > 0) || amount > left + 0.001) throw new HttpError(400, `Refund between 0.01 and ${left.toFixed(2)}.`);
    try {
      await payments.refund(s, o.payment.paymentIntent, amount);
    } catch (e) {
      throw new HttpError(502, `Stripe refused the refund: ${e.message}`);
    }
    o.payment.refunded = money((o.payment.refunded || 0) + amount);
    if (o.payment.refunded >= o.payment.amount - 0.001) o.payment.status = 'refunded';
    o.history.push({ at: new Date().toISOString(), status: o.status, note: `Refunded ${s.general.currencySymbol}${amount.toFixed(2)}` });
    store.save();
    res.json(adminOrder(req, o));
  })
);

// ---------- dashboard, export and backups ----------

// Orders that count as sales: not cancelled, and paid or to be paid by
// invoice. Unpaid card orders and fully refunded ones don't count.
function countsAsSale(s, o) {
  if (o.status === s.orders.cancelledStatus) return false;
  return !o.payment || ['paid', 'due'].includes(o.payment.status);
}

app.get('/api/admin/stats', (req, res) => {
  const s = settings();
  const days = Math.min(365, Math.max(7, Number(req.query.days) || 30));
  const since = Date.now() - days * 86400000;
  const all = store.get().orders;
  const recent = all.filter((o) => Date.parse(o.createdAt) >= since);
  const sales = recent.filter((o) => countsAsSale(s, o));
  const revenue = money(sales.reduce((a, o) => a + o.totals.total - (o.payment?.refunded || 0), 0));
  const byDay = new Map();
  for (let i = days - 1; i >= 0; i--) byDay.set(new Date(Date.now() - i * 86400000).toISOString().slice(0, 10), { revenue: 0, orders: 0 });
  for (const o of sales) {
    const day = byDay.get(o.createdAt.slice(0, 10));
    if (day) { day.revenue = money(day.revenue + o.totals.total); day.orders += 1; }
  }
  const items = new Map();
  for (const o of sales) {
    for (const i of o.items) {
      const name = i.type === 'product' ? i.name : i.type === 'keychain' ? 'Custom keychains' : 'Custom prints (uploads)';
      const row = items.get(name) || { name, quantity: 0, revenue: 0 };
      row.quantity += i.quantity;
      row.revenue = money(row.revenue + i.lineTotal);
      items.set(name, row);
    }
  }
  const statusCounts = {};
  for (const o of all) statusCounts[o.status] = (statusCounts[o.status] || 0) + 1;
  res.json({
    days,
    revenue,
    orders: sales.length,
    averageOrder: sales.length ? money(revenue / sales.length) : 0,
    awaitingPayment: all.filter((o) => o.payment?.status === 'unpaid').length,
    toDo: all.filter((o) => ![s.orders.cancelledStatus, 'Completed', 'Shipped', s.orders.awaitingPaymentStatus].includes(o.status)).length,
    byDay: [...byDay].map(([date, v]) => ({ date, ...v })),
    topItems: [...items.values()].sort((a, b) => b.revenue - a.revenue).slice(0, 8),
    statusCounts,
    discountUses: Object.entries(all.reduce((acc, o) => { if (o.totals.discountCode && o.status !== s.orders.cancelledStatus) acc[o.totals.discountCode] = (acc[o.totals.discountCode] || 0) + 1; return acc; }, {})).map(([code, uses]) => ({ code, uses })),
  });
});

app.get('/api/admin/orders.csv', (req, res) => {
  const cell = (v) => {
    const t = String(v ?? '');
    // Leading = + - @ would run as a formula in a spreadsheet.
    const safe = /^[=+\-@\t\r]/.test(t) ? `'${t}` : t;
    return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const head = ['Order', 'Date', 'Status', 'Payment', 'Name', 'Email', 'Phone', 'Items', 'Subtotal', 'Discount', 'Discount code', 'Shipping', 'Tax', 'Total', 'Refunded', 'Shipping method', 'Tracking'];
  const rows = store.get().orders.map((o) => [
    o.number, o.createdAt.slice(0, 19).replace('T', ' '), o.status, o.payment ? `${o.payment.method} ${o.payment.status}` : '',
    o.customer.name, o.customer.email, o.customer.phone,
    o.items.map((i) => `${i.quantity} x ${payments.itemTitle(i)}`).join('; '),
    o.totals.subtotal, o.totals.discount || 0, o.totals.discountCode || '', o.totals.shipping, o.totals.tax, o.totals.total, o.payment?.refunded || 0,
    o.totals.shippingName, o.tracking?.number ? `${o.tracking.carrier} ${o.tracking.number}`.trim() : '',
  ]);
  res.set('Content-Disposition', `attachment; filename="orders-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.type('text/csv').send([head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n'));
});

app.get('/api/admin/backups', (req, res) => res.json(backups.list()));
app.post('/api/admin/backups', (req, res) => res.json(backups.make(true)));
app.get('/api/admin/backups/:file', (req, res) => {
  const file = backups.pathOf(req.params.file);
  if (!file) return res.status(404).json({ error: 'Backup not found.' });
  res.download(file);
});

// Print file for a keychain in an order: 3MF with two parts (default), or STL
// of everything, the base or the letters.
app.get(
  '/api/admin/orders/:id/keychain/:n',
  wrap(async (req, res) => {
    const o = store.get().orders.find((x) => x.id === req.params.id);
    const item = o?.items[Number(req.params.n)];
    if (!item || item.type !== 'keychain') return res.status(404).json({ error: 'Keychain not found.' });
    const format = ['3mf', 'stl', 'base', 'letters'].includes(req.query.format) ? req.query.format : '3mf';
    // The item carries the sizes saved with the order (item.dims), so later
    // settings changes don't change what the customer bought.
    const k = settings().keychains;
    const buf = format === '3mf' ? await keychain.make3mf(k, item) : await keychain.makeStl(k, item, format === 'stl' ? 'all' : format);
    const name = keychain.fileName(item, format === '3mf' ? '3mf' : format === 'stl' ? 'stl' : `${format}.stl`);
    res.set('Content-Disposition', `attachment; filename="${name}"`);
    res.type(format === '3mf' ? 'application/vnd.ms-package.3dmanufacturing-3dmodel+xml' : 'model/stl').send(buf);
  })
);

app.delete('/api/admin/orders/:id', (req, res) => {
  const d = store.get();
  d.orders = d.orders.filter((o) => o.id !== req.params.id);
  store.save();
  res.json({ ok: true });
});

app.get('/api/admin/uploads', (req, res) => {
  res.json(Object.values(store.get().uploads).sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
});

// Delete uploaded models. ids: list of upload ids.
app.post('/api/admin/uploads/delete', (req, res) => {
  const d = store.get();
  const ids = Array.isArray(req.body.ids) ? req.body.ids.map(String) : [];
  let deleted = 0;
  for (const id of ids) {
    const u = d.uploads[id];
    if (!u) continue;
    fs.rm(path.join(store.UPLOAD_DIR, `${u.id}.${u.ext}`), { force: true }, () => {});
    delete d.uploads[id];
    deleted++;
  }
  if (deleted) store.save();
  res.json({ deleted });
});

app.get('/api/admin/uploads/:id/download', (req, res) => {
  const u = store.get().uploads[req.params.id];
  if (!u) return res.status(404).type('text').send('This file was deleted.');
  res.download(path.join(store.UPLOAD_DIR, `${u.id}.${u.ext}`), u.fileName);
});

// ---------- static files ----------

app.use('/vendor/three', express.static(path.join(__dirname, 'node_modules', 'three'), { maxAge: '7d' }));
app.use('/vendor/nunito', express.static(path.join(__dirname, 'node_modules', '@fontsource-variable', 'nunito'), { maxAge: '30d' }));
app.use('/vendor/opentype', express.static(path.join(__dirname, 'node_modules', 'opentype.js', 'dist'), { maxAge: '7d' }));
app.use('/vendor/clipper', express.static(path.join(__dirname, 'node_modules', 'clipper-lib'), { maxAge: '7d' }));
app.get('/vendor/keychain-fonts/:file', (req, res) => {
  const id = req.params.file.replace(/\.woff$/, '');
  if (!Object.hasOwn(keychain.FONTS, id)) return res.status(404).end();
  res.set('Cache-Control', 'public, max-age=2592000');
  res.type('font/woff').sendFile(keychain.fontPath(id));
});
app.use('/media', express.static(store.MEDIA_DIR, { maxAge: '7d' }));
app.get('/sitemap.xml', (req, res) => res.type('application/xml').send(seo.sitemap(settings(), store.get(), baseUrl(req))));
app.get('/robots.txt', (req, res) => res.type('text').send(seo.robots(baseUrl(req))));
app.use(seo.pages(settings, store.get, baseUrl));
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
app.use((req, res) => res.status(404).sendFile(path.join(__dirname, 'public', '404.html')));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    const msg = err.code === 'LIMIT_FILE_SIZE' ? `That file is too big. The limit is ${settings().quoting.maxFileSizeMB} MB for models and 15 MB for images.` : err.message;
    return res.status(413).json({ error: msg });
  }
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err instanceof QuoteError) return res.status(400).json({ error: err.message });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid request.' });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong on our side.' });
});

// ---------- housekeeping ----------

function cleanOldUploads() {
  const q = settings().quoting;
  const minutes = Number(q.unsavedUploadExpiryMinutes);
  const days = Number(q.deleteUnorderedUploadsAfterDays);
  const now = Date.now();
  const d = store.get();
  let changed = false;
  for (const u of Object.values(d.uploads)) {
    if (u.orderId) continue;
    const expired = u.keptAt
      ? days > 0 && now - Date.parse(u.keptAt) > days * 86400000
      : minutes > 0 && now - Date.parse(u.createdAt) > minutes * 60000;
    if (expired) {
      fs.rm(path.join(store.UPLOAD_DIR, `${u.id}.${u.ext}`), { force: true }, () => {});
      delete d.uploads[u.id];
      changed = true;
    }
  }
  if (changed) store.save();
}
// Product model files that no product uses (for example, uploaded and then
// the product form was cancelled) are removed after a day.
function cleanOrphanModels() {
  const used = new Set(store.get().products.filter((p) => p.model).map((p) => p.model.id));
  let files;
  try { files = fs.readdirSync(store.MODEL_DIR); } catch { return; }
  for (const f of files) {
    const id = f.split('.')[0];
    if (used.has(id)) continue;
    const full = path.join(store.MODEL_DIR, f);
    try {
      if (Date.now() - fs.statSync(full).mtimeMs > 86400000) fs.rmSync(full, { force: true });
    } catch { /* already gone */ }
  }
}
setInterval(cleanOrphanModels, 3600000).unref();
cleanOrphanModels();

setInterval(cleanOldUploads, 60000).unref();
cleanOldUploads();
setInterval(() => expireUnpaidOrders().catch((e) => console.error(e)), 5 * 60000).unref();
setInterval(() => backups.daily(settings().backups), 3600000).unref();
backups.daily(settings().backups);

if (require.main === module) {
  app.listen(PORT, HOST, () => {
    console.log(`Shop running at http://localhost:${PORT}`);
    if (!store.get().admins.length) {
      console.log('');
      console.log('No admin account yet. Open /admin on any device on your network to create one.');
      console.log(`Setup code: ${currentSetupCode()}`);
      console.log('(No code is needed at http://localhost:' + PORT + '/admin on this computer. You can also run: npm run create-admin)');
      console.log('');
    }
  });
}

module.exports = app;
