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
const { quotePart, orderTotals, shippingOptions, parcelKg, QuoteError, money } = require('./lib/quote');
const { sanitizeSettings, validateSettings } = require('./lib/sanitize');
const { DEFAULT_SETTINGS, ROW_TEMPLATES, HELP } = require('./lib/defaults');
const mailer = require('./lib/mailer');
const preview = require('./lib/preview');
const keychain = require('./lib/keychain');
const payments = require('./lib/payments');
const { findDiscount } = require('./lib/discounts');
const backups = require('./lib/backups');
const seo = require('./lib/seo');
const totp = require('./lib/totp');
const images = require('./lib/images');
const documents = require('./lib/documents');
const giftcards = require('./lib/giftcards');
const assets = require('./lib/assets');
const address = require('./lib/address');
const tracking = require('./lib/tracking');
const customers = require('./lib/customers');
const leadtime = require('./lib/leadtime');
const marketing = require('./lib/marketing');
const alerts = require('./lib/alerts');
const feed = require('./lib/feed');
const QRCode = require('qrcode');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';

const db = store.load();
const settings = () => store.get().settings;

const app = express();
app.disable('x-powered-by');
// Squeeze text (pages, scripts, the 3D library) before sending: much faster on phones.
app.use(require('compression')());
// Cloudflare Tunnel (or another proxy) runs on this computer and passes on
// the visitor's address and https. Only trust it from this computer.
app.set('trust proxy', process.env.TRUST_PROXY || 'loopback');

// What pages may load. Scripts and styles are this site's own (plus
// Cloudflare's analytics script when it is turned on); pictures can come
// from any https address, because settings accept picture links.
const CSP = () => [
  "default-src 'self'",
  // Inline scripts only if they are exactly the ones in the page files.
  `script-src 'self' ${assets.scriptHashes().join(' ')} https://static.cloudflareinsights.com`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' https: data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' https://cloudflareinsights.com",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ');

app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'same-origin');
  res.set('X-Frame-Options', 'SAMEORIGIN');
  res.set('Content-Security-Policy', CSP());
  res.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  if (req.secure) res.set('Strict-Transport-Security', 'max-age=15552000');
  next();
});

// Changes (anything but GET) must come from this site's own pages. The login
// cookie is already SameSite=Strict; this is a second lock on the same door.
// Stripe's webhook is checked by its signature instead.
app.use((req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.path === '/api/stripe/webhook') return next();
  const site = req.get('sec-fetch-site');
  if (site && !['same-origin', 'none'].includes(site)) return res.status(403).json({ error: 'Blocked: this request came from another website.' });
  const origin = req.get('origin');
  if (origin && origin !== 'null') {
    let host = '';
    try { host = new URL(origin).host; } catch { /* bad origin */ }
    if (host !== req.get('host')) return res.status(403).json({ error: 'Blocked: this request came from another website.' });
  }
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
  const a = store.get().admins.find((x) => x.id === s.uid && x.sessionVersion === s.v) || null;
  // A session that logged out stays logged out, even if its cookie was copied.
  if (a && s.sid && a.loggedOut?.some((x) => x.sid === s.sid)) return null;
  return a;
}
function adminSession(a) {
  return { uid: a.id, v: a.sessionVersion, sid: crypto.randomBytes(12).toString('hex'), seen: Date.now() };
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
  delete s.phoneAlerts;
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
  s.cartReminders = { enabled: s.cartReminders.enabled && mailer.ready(settings().notifications) };
  s.home.reviews = s.home.showReviews ? s.home.reviews : [];
  // For "Ships by" dates: extra days while the print queue is busy.
  s.leadTime = leadtime.info(settings(), store.get().orders);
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

let activeUploads = 0;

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
  const reviews = store.get().reviews.filter((r) => r.productId === p.id && r.approved);
  out.reviews = reviews.slice(0, 50).map((r) => ({ name: r.name, rating: r.rating, text: r.text, reply: r.reply || '', createdAt: r.createdAt, photo: r.photo || '' }));
  out.rating = reviews.length ? Math.round((reviews.reduce((a, r) => a + r.rating, 0) / reviews.length) * 10) / 10 : null;
  out.reviewCount = reviews.length;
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
  (req, res, next) => {
    // Before the file is read, so a flood of uploads is turned away cheaply.
    try { rateLimit(req, 120, 'Too many uploads from your connection. Please try again in an hour.', 'uploads'); } catch (e) { return next(e); }
    if (activeUploads >= 8) return next(new HttpError(503, 'We are busy measuring other files. Please try again in a moment.'));
    activeUploads += 1;
    let done = false;
    const end = () => { if (!done) { done = true; activeUploads -= 1; } };
    res.on('finish', end);
    res.on('close', end);
    next();
  },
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
    const u = getUpload(store.get(), req.body.uploadId);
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
  const u = getUpload(store.get(), req.body.uploadId);
  if (!u) return res.status(404).json({ error: EXPIRED });
  if (keepUpload(u)) store.save();
  res.json({ ok: true });
});

// Save a quote so the customer can come back to it with a link.
app.post('/api/quote/save', (req, res) => {
  if (!settings().quoting.allowSavingQuotes) return res.status(403).json({ error: 'Saving quotes is turned off.' });
  const u = getUpload(store.get(), req.body.uploadId);
  if (!u) return res.status(404).json({ error: EXPIRED });
  const q = quotePart(settings(), u.metrics, req.body.options || {});
  keepUpload(u);
  u.saved = { at: new Date().toISOString(), options: q.options };
  store.save();
  res.json({ url: `/quote?saved=${u.id}`, quote: q });
});

// Reopen a saved quote. Prices are worked out again with today's settings.
app.get('/api/quote/saved/:id', (req, res) => {
  const u = getUpload(store.get(), req.params.id);
  if (!u || !u.saved) return res.status(404).json({ error: 'This saved quote has expired or was removed.' });
  res.json({ uploadId: u.id, fileName: u.fileName, ext: u.ext, unit: u.unit, metrics: u.metrics, options: u.saved.options, quote: quotePart(settings(), u.metrics, u.saved.options) });
});

// The model file of a saved quote, for the 3D preview.
app.get('/api/quote/saved/:id/file', (req, res) => {
  const u = getUpload(store.get(), req.params.id);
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
      const u = getUpload(d, raw.uploadId);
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
    } else if (raw.type === 'giftcard') {
      const g = s.giftCards;
      if (!g.enabled) { problems.push('Gift cards are not available right now.'); continue; }
      const amount = money(Number(raw.amount));
      const fixed = (g.amounts || []).map(Number).includes(amount);
      if (!(amount > 0) || (!fixed && !(g.allowCustomAmount && amount >= g.minAmount && amount <= g.maxAmount))) {
        problems.push(`Gift cards can be ${g.allowCustomAmount ? `from ${s.general.currencySymbol}${g.minAmount} to ${s.general.currencySymbol}${g.maxAmount}` : `${(g.amounts || []).map((a) => s.general.currencySymbol + a).join(', ')}`}.`);
        continue;
      }
      const email = String(raw.recipientEmail || '').trim().slice(0, 200);
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { problems.push('Check the gift card recipient\'s email address.'); continue; }
      const quantity = Math.min(Math.max(Math.floor(Number(raw.quantity) || 1), 1), 20);
      priced.push({
        type: 'giftcard', amount, quantity, unitPrice: amount, lineTotal: money(amount * quantity),
        recipientName: String(raw.recipientName || '').trim().slice(0, 100), recipientEmail: email,
        fromName: String(raw.fromName || '').trim().slice(0, 100), message: String(raw.message || '').trim().slice(0, 500),
      });
    }
  }
  return { priced, problems };
}

// ---------- quote requests and reviews from customers ----------

// A few per hour from one address, to keep spam down.
const formHits = new Map();
const cartEmails = new Map(); // ip -> addresses typed in the cart this hour
function rateLimit(req, max = 5, message = 'Thanks! We already got your messages. Please try again in an hour.', bucket = 'forms') {
  const now = Date.now();
  const key = `${bucket}:${req.ip}`;
  const list = (formHits.get(key) || []).filter((t) => now - t < 3600000);
  if (list.length >= max) throw new HttpError(429, message);
  list.push(now);
  formHits.set(key, list);
}
// Uploads by id. Only the store's own entries count, so ids like
// "__proto__" find nothing.
const getUpload = (d, id) => (typeof id === 'string' && Object.hasOwn(d.uploads, id) ? d.uploads[id] : null);
// Text that must stay on one line (names, phone numbers): no control characters.
const oneLine = (v) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
const cleanText = (v, max) => String(v || '').replace(/\r/g, '').trim().slice(0, max);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ---------- customer accounts ----------

function signedIn(req) {
  return customers.current(req, store.get().sessionSecret, store.get().customers);
}
function requireCustomer(req) {
  if (!settings().customers.accountsEnabled) throw new HttpError(403, 'Accounts are turned off.');
  const c = signedIn(req);
  if (!c) throw new HttpError(401, 'Please log in again.');
  return c;
}
async function newCustomer(name, email, password) {
  return {
    id: store.newId(10), email: String(email).trim(), name: cleanText(name, 200), phone: '', shipTo: null,
    passwordHash: await bcrypt.hash(String(password), 10), sessionVersion: 1, verifiedAt: null, createdAt: new Date().toISOString(),
  };
}
function accountView(req, c) {
  const list = store.get().orders.filter((o) => o.customerId === c.id);
  return {
    customer: { name: c.name, email: c.email, phone: c.phone || '', shipTo: c.shipTo || null, verified: Boolean(c.verifiedAt), createdAt: c.createdAt },
    orders: list.map((o) => ({
      number: o.number, createdAt: o.createdAt, status: o.status, total: o.totals.total, payment: o.payment?.status || 'due',
      items: o.items.reduce((a, i) => a + i.quantity, 0),
      summary: o.items.slice(0, 3).map((i) => payments.itemTitle(i)).join(', ') + (o.items.length > 3 ? '…' : ''),
      url: `/order?o=${encodeURIComponent(o.id)}&t=${orderToken(o.id)}`,
    })),
    emailReady: Boolean(mailer.ready(settings().notifications)),
  };
}
// Guest orders placed with this email join the account once the email is confirmed.
function linkGuestOrders(c) {
  let n = 0;
  for (const o of store.get().orders) {
    if (!o.customerId && o.customer.email.toLowerCase() === c.email.toLowerCase()) { o.customerId = c.id; n += 1; }
  }
  return n;
}
function sendConfirmEmail(base, c) {
  if (!base) return Promise.resolve(false);
  const link = `${base}/account?confirm=${customers.makeToken(store.get().sessionSecret, 'confirm', c, 72)}`;
  return mailer.sendCustomer(settings(), {
    to: c.email, subject: 'Confirm your email', heading: `Welcome, ${c.name.split(' ')[0] || 'there'}!`,
    introHtml: 'Your account is ready. Confirm your email address to add any earlier orders you placed with it to your account.',
    text: `Your account is ready. Confirm your email address to add earlier orders placed with it:\n${link}\n\nThis link works for 3 days.`,
    button: { url: link, label: 'Confirm my email' },
  }).catch((e) => { console.error('Email failed:', e.message); return false; });
}

app.get('/api/account', (req, res) => {
  const on = settings().customers.accountsEnabled;
  const c = on ? signedIn(req) : null;
  res.set('Cache-Control', 'no-store');
  res.json(c ? accountView(req, c) : { customer: null, enabled: on });
});

app.post('/api/account/signup', wrap(async (req, res) => {
  assertOpen();
  if (!settings().customers.accountsEnabled) throw new HttpError(403, 'Accounts are turned off.');
  const name = cleanText(req.body.name, 200);
  const email = cleanText(req.body.email, 200);
  if (!name) throw new HttpError(400, 'Enter your name.');
  if (!EMAIL_RE.test(email)) throw new HttpError(400, 'Enter a valid email address.');
  const why = customers.passwordProblem(req.body.password);
  if (why) throw new HttpError(400, why);
  rateLimit(req, 10, 'Too many tries from here. Please wait an hour and try again.');
  if (customers.findByEmail(store.get().customers, email)) throw new HttpError(409, 'There is already an account with this email. Log in instead, or reset your password.');
  const c = await newCustomer(name, email, req.body.password);
  store.get().customers.push(c);
  store.save();
  customers.signIn(req, res, store.get().sessionSecret, c);
  sendConfirmEmail(emailBaseOrNull(req), c);
  res.json(accountView(req, c));
}));

app.post('/api/account/login', wrap(async (req, res) => {
  if (!settings().customers.accountsEnabled) throw new HttpError(403, 'Accounts are turned off.');
  const key = `cust:${req.ip}`;
  lockedOut(key);
  const c = customers.findByEmail(store.get().customers, req.body.email);
  // Compare against something even for an unknown email, so timing doesn't tell.
  const ok = await bcrypt.compare(String(req.body.password || ''), c?.passwordHash || CUSTOMER_DUMMY_HASH);
  if (!c || !ok) {
    recordFailure(key);
    throw new HttpError(401, 'That email and password don\'t match.');
  }
  attempts.delete(key);
  customers.signIn(req, res, store.get().sessionSecret, c);
  res.json(accountView(req, c));
}));

app.post('/api/account/logout', (req, res) => {
  customers.signOut(req, res);
  res.json({ ok: true });
});

app.put('/api/account', (req, res) => {
  const c = requireCustomer(req);
  const name = cleanText(req.body.name, 200);
  if (!name) throw new HttpError(400, 'Enter your name.');
  let shipTo = null;
  if (req.body.shipTo && Object.entries(req.body.shipTo).some(([k, v]) => k !== 'country' && String(v || '').trim())) {
    shipTo = address.clean(req.body.shipTo);
    const why = address.problem(shipTo);
    if (why) throw new HttpError(400, why);
  }
  c.name = name;
  c.phone = cleanText(req.body.phone, 50);
  c.shipTo = shipTo;
  store.save();
  res.json(accountView(req, c));
});

app.post('/api/account/password', wrap(async (req, res) => {
  const c = requireCustomer(req);
  if (!(await bcrypt.compare(String(req.body.currentPassword || ''), c.passwordHash))) throw new HttpError(400, 'Your current password is wrong.');
  const why = customers.passwordProblem(req.body.newPassword);
  if (why) throw new HttpError(400, why);
  c.passwordHash = await bcrypt.hash(String(req.body.newPassword), 10);
  c.sessionVersion += 1; // signs out other devices
  store.save();
  customers.signIn(req, res, store.get().sessionSecret, c);
  res.json({ ok: true });
}));

app.post('/api/account/email', wrap(async (req, res) => {
  const c = requireCustomer(req);
  if (!(await bcrypt.compare(String(req.body.currentPassword || ''), c.passwordHash))) throw new HttpError(400, 'Your current password is wrong.');
  const email = cleanText(req.body.email, 200);
  if (!EMAIL_RE.test(email)) throw new HttpError(400, 'Enter a valid email address.');
  const other = customers.findByEmail(store.get().customers, email);
  if (other && other !== c) throw new HttpError(409, 'There is already an account with this email.');
  if (email.toLowerCase() !== c.email.toLowerCase()) { c.email = email; c.verifiedAt = null; }
  store.save();
  sendConfirmEmail(emailBaseOrNull(req), c);
  res.json(accountView(req, c));
}));

app.post('/api/account/confirm', (req, res) => {
  const c = customers.readToken(store.get().sessionSecret, 'confirm', req.body.token, store.get().customers);
  if (!c) throw new HttpError(400, 'This link has expired or was already replaced. Log in and send a new one.');
  if (!c.verifiedAt) c.verifiedAt = new Date().toISOString();
  const linked = linkGuestOrders(c);
  store.save();
  res.json({ ok: true, linked });
});

app.post('/api/account/confirm/resend', wrap(async (req, res) => {
  const c = requireCustomer(req);
  rateLimit(req, 5, 'Too many tries from here. Please wait an hour and try again.');
  if (!(await sendConfirmEmail(emailBaseOrNull(req), c))) throw new HttpError(409, 'We can\'t send emails right now. Please contact us.');
  res.json({ ok: true });
}));

app.post('/api/account/forgot', wrap(async (req, res) => {
  if (!settings().customers.accountsEnabled) throw new HttpError(403, 'Accounts are turned off.');
  rateLimit(req, 5, 'Too many tries from here. Please wait an hour and try again.');
  if (!mailer.ready(settings().notifications)) throw new HttpError(409, 'We can\'t send emails right now. Please contact us to reset your password.');
  const c = customers.findByEmail(store.get().customers, req.body.email);
  if (c) {
    const link = `${emailBase(req)}/account?reset=${customers.makeToken(store.get().sessionSecret, 'reset', c, 2)}`;
    const sent = await mailer.sendCustomer(settings(), {
      to: c.email, subject: 'Reset your password', heading: 'Reset your password',
      introHtml: 'Someone (hopefully you) asked to reset the password for your account. The link works for 2 hours. If it wasn\'t you, ignore this email.',
      text: `Reset your password (the link works for 2 hours):\n${link}\n\nIf it wasn't you, ignore this email.`,
      button: { url: link, label: 'Choose a new password' },
    }).catch((e) => { console.error('Email failed:', e.message); return false; });
    if (!sent) throw new HttpError(409, 'We can\'t send emails right now. Please contact us to reset your password.');
  }
  // The same answer either way, so this can't be used to find accounts.
  res.json({ ok: true });
}));

app.post('/api/account/reset', wrap(async (req, res) => {
  const c = customers.readToken(store.get().sessionSecret, 'reset', req.body.token, store.get().customers);
  if (!c) throw new HttpError(400, 'This link has expired or was already used. Ask for a new one.');
  const why = customers.passwordProblem(req.body.password);
  if (why) throw new HttpError(400, why);
  c.passwordHash = await bcrypt.hash(String(req.body.password), 10);
  c.sessionVersion += 1;
  // The reset link came to their inbox, so the email is theirs.
  if (!c.verifiedAt) { c.verifiedAt = new Date().toISOString(); linkGuestOrders(c); }
  store.save();
  customers.signIn(req, res, store.get().sessionSecret, c);
  res.json(accountView(req, c));
}));

// From a guest order's page: make an account with that order's details, or
// add the order to the account you're logged in to (same email only).
app.post('/api/account/from-order', wrap(async (req, res) => {
  if (!settings().customers.accountsEnabled) throw new HttpError(403, 'Accounts are turned off.');
  const d = store.get();
  const o = d.orders.find((x) => x.id === String(req.body.o || ''));
  if (!o || !checkToken(o.id, req.body.t)) throw new HttpError(404, 'Order not found.');
  let c = signedIn(req);
  if (c) {
    if (c.email.toLowerCase() !== o.customer.email.toLowerCase()) throw new HttpError(409, `This order was placed with a different email than your account (${c.email}).`);
  } else {
    const why = customers.passwordProblem(req.body.password);
    if (why) throw new HttpError(400, why);
    if (customers.findByEmail(d.customers, o.customer.email)) throw new HttpError(409, 'There is already an account with this order\'s email. Log in to add the order to it.');
    rateLimit(req, 10, 'Too many tries from here. Please wait an hour and try again.');
    c = await newCustomer(o.customer.name, o.customer.email, req.body.password);
    c.phone = o.customer.phone || '';
    c.shipTo = o.customer.shipTo || null;
    d.customers.push(c);
    customers.signIn(req, res, d.sessionSecret, c);
    sendConfirmEmail(emailBaseOrNull(req), c);
  }
  if (o.customerId && o.customerId !== c.id) throw new HttpError(409, 'This order belongs to another account.');
  o.customerId = c.id;
  store.save();
  res.json(accountView(req, c));
}));

// "Buy again": a past order's items as cart items. Prices are worked out
// again in the cart, at today's prices.
app.get('/api/account/orders/:number/again', (req, res) => {
  const c = requireCustomer(req);
  const d = store.get();
  const s = settings();
  const o = d.orders.find((x) => x.customerId === c.id && x.number === req.params.number);
  if (!o) throw new HttpError(404, 'Order not found.');
  const items = [];
  const skipped = [];
  for (const i of o.items) {
    if (i.type === 'product') {
      const p = d.products.find((x) => x.id === i.productId && x.active);
      if (p && s.store.enabled) items.push({ type: 'product', productId: i.productId, color: i.color, quantity: i.quantity });
      else skipped.push(i.name || 'A product');
    } else if (i.type === 'keychain') {
      if (s.keychains.enabled) items.push({ type: 'keychain', text: i.text, font: i.font, shape: i.shape, baseColor: i.baseColor, textColor: i.textColor, size: i.size, lengthMm: i.lengthMm, quantity: i.quantity });
      else skipped.push(`Keychain "${i.text}"`);
    } else if (i.type === 'custom') {
      if (getUpload(d, i.uploadId) && s.quoting.enabled) items.push({ type: 'custom', uploadId: i.uploadId, fileName: i.fileName, quantity: i.quantity, options: { ...i.options } });
      else skipped.push(`${i.fileName} (the file is no longer kept; upload it again on the quote page)`);
    }
  }
  res.json({ items, skipped });
});

app.delete('/api/account', wrap(async (req, res) => {
  const c = requireCustomer(req);
  if (!(await bcrypt.compare(String(req.body.password || ''), c.passwordHash))) throw new HttpError(400, 'Your password is wrong.');
  const d = store.get();
  // Orders stay (they are your sales records), just no longer tied to an account.
  for (const o of d.orders) if (o.customerId === c.id) delete o.customerId;
  d.customers = d.customers.filter((x) => x !== c);
  store.save();
  customers.signOut(req, res);
  res.json({ ok: true });
}));

app.post('/api/quote-requests', (req, res) => {
  assertOpen();
  const s = settings();
  if (!s.quoting.allowQuoteRequests) throw new HttpError(403, 'Quote requests are turned off.');
  const name = cleanText(req.body.name, 200);
  const email = cleanText(req.body.email, 200);
  const message = cleanText(req.body.message, 4000);
  if (!name) throw new HttpError(400, 'Enter your name.');
  if (!EMAIL_RE.test(email)) throw new HttpError(400, 'Enter a valid email address.');
  if (message.length < 5) throw new HttpError(400, 'Tell us a little about what you need.');
  rateLimit(req);
  const d = store.get();
  const u = req.body.uploadId ? getUpload(d, req.body.uploadId) : null;
  let quote = null;
  if (u) {
    try {
      const q = quotePart(s, u.metrics, req.body.options || {});
      quote = { options: q.options, estimate: q.estimate, lineTotal: q.lineTotal, fits: q.fits };
    } catch { /* options were odd; the file is still attached */ }
  }
  const r = {
    id: store.newId(8), createdAt: new Date().toISOString(), status: 'open', name, email, message,
    upload: u ? { id: u.id, fileName: u.fileName, sizeMm: u.metrics?.sizeMm || null } : null, quote,
  };
  if (u) u.requestId = r.id;
  d.quoteRequests.unshift(r);
  store.save();
  phoneAlert('quoteRequests', { title: 'New quote request', message: `${message.slice(0, 120)}${message.length > 120 ? '…' : ''}${u ? ` (file: ${u.fileName})` : ''}`, tags: ['speech_balloon'] });
  if (s.notifications.emailQuoteRequests) {
    mailer.sendAdminNotice(s, {
      subject: `quote request from ${name}`,
      replyTo: email,
      text: `${name} <${email}> asked for a quote:\n\n${message}${u ? `\n\nFile: ${u.fileName}` : ''}${quote ? `\nInstant price for their options: ${s.general.currencySymbol}${quote.lineTotal.toFixed(2)}${quote.fits ? '' : ' (too big for the printer)'}` : ''}\n\nReply to this email to answer them. The request is in Admin > Inbox.`,
    }).catch((e) => console.error('Email failed:', e.message));
  }
  res.json({ ok: true });
});

// From the order page: one review per product per order, once the order
// has reached one of the review statuses. Shown after you approve it.
const reviewPhoto = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    const ok = /^image\/(jpeg|png|webp|heic|heif|avif)$/.test(file.mimetype);
    cb(ok ? null : new HttpError(400, 'The photo must be a JPG, PNG, WEBP or HEIC picture.'), ok);
  },
}).single('photo');

app.post('/api/orders/:id/reviews', (req, res, next) => reviewPhoto(req, res, (err) => {
  if (err?.code === 'LIMIT_FILE_SIZE') return next(new HttpError(400, 'That photo is too big (12 MB at most).'));
  return next(err);
}), wrap(async (req, res) => {
  const o = findOrderFor(req);
  const s = settings();
  if (!s.store.allowProductReviews || !(s.store.reviewAfterStatuses || []).includes(o.status)) throw new HttpError(409, 'Reviews open once your order is ready.');
  const productId = String(req.body.productId || '');
  if (!o.items.some((i) => i.type === 'product' && i.productId === productId)) throw new HttpError(400, 'That product is not in this order.');
  const d = store.get();
  if (d.reviews.some((r) => r.orderId === o.id && r.productId === productId)) throw new HttpError(409, 'You already reviewed this product. Thank you!');
  const rating = Math.round(Number(req.body.rating));
  if (!(rating >= 1 && rating <= 5)) throw new HttpError(400, 'Pick 1 to 5 stars.');
  const text = cleanText(req.body.text, 2000);
  // First name and last initial, unless the customer typed another name.
  const parts = o.customer.name.split(/\s+/);
  const name = cleanText(req.body.name, 60) || `${parts[0]}${parts[1] ? ` ${parts[1][0]}.` : ''}`;
  const r = { id: store.newId(8), createdAt: new Date().toISOString(), orderId: o.id, orderNumber: o.number, productId, rating, text, name, approved: false };
  if (req.file) {
    if (!s.store.allowReviewPhotos) throw new HttpError(400, 'Photos can\'t be added to reviews.');
    rateLimit(req, 10, 'Too many photos from here. Please try again later.', 'photos');
    try {
      r.photo = `/media/${await images.savePhoto(req.file.buffer, `review-${r.id}`)}`;
    } catch (e) {
      console.error('Review photo failed:', e.message);
      throw new HttpError(400, 'We couldn\'t read that photo. Try a JPG or PNG, or send the review without it.');
    }
  }
  // Another review may have arrived while the photo was saved.
  if (d.reviews.some((x) => x.orderId === o.id && x.productId === productId)) throw new HttpError(409, 'You already reviewed this product. Thank you!');
  d.reviews.unshift(r);
  store.save();
  phoneAlert('newReviews', { title: `New ${rating}-star review`, message: `${d.products.find((x) => x.id === productId)?.name || 'A product'}${r.photo ? ' (with a photo)' : ''}. Approve it in the Inbox.`, tags: ['star'] });
  if (s.notifications.emailNewReviews) {
    const p = d.products.find((x) => x.id === productId);
    mailer.sendAdminNotice(s, { subject: `new ${rating}-star review of ${p?.name || 'a product'}`, text: `${'★'.repeat(rating)}${'☆'.repeat(5 - rating)} from ${name} (order ${o.number}):\n\n${text || '(no text)'}${r.photo ? '\n\nWith a photo.' : ''}\n\nApprove or hide it in Admin > Inbox.` }).catch((e) => console.error('Email failed:', e.message));
  }
  res.json({ ok: true });
}));

// ---------- cart reminders and the email list ----------

// The cart page sends the cart once a valid email is typed at checkout, so
// one reminder can go out if the order isn't finished.
app.post('/api/cart/remember', (req, res) => {
  const s = settings();
  if (!s.cartReminders.enabled || !mailer.ready(s.notifications)) return res.json({ ok: false });
  const email = cleanText(req.body.email, 200);
  if (!EMAIL_RE.test(email)) throw new HttpError(400, 'Enter a valid email address.');
  const items = Array.isArray(req.body.items) ? req.body.items.slice(0, 100) : [];
  if (!items.length || JSON.stringify(items).length > 100000) return res.json({ ok: false });
  rateLimit(req, 60, 'Too many updates. Please try again later.', 'cart');
  // A shopper types one or two addresses; more than that is someone
  // trying to send reminders to strangers.
  const seen = (cartEmails.get(req.ip) || []).filter((x) => Date.now() - x.at < 3600000);
  if (!seen.some((x) => x.email === marketing.norm(email))) {
    if (seen.length >= 3) return res.json({ ok: false });
    seen.push({ email: marketing.norm(email), at: Date.now() });
  }
  cartEmails.set(req.ip, seen);
  const r = marketing.rememberCart(store.get(), { email, name: cleanText(req.body.name, 200), items }, () => store.newId(10));
  store.save();
  res.json({ ok: Boolean(r) });
});

// The link in a reminder: the saved cart, to put back in the browser.
app.get('/api/cart/restore/:id', (req, res) => {
  const d = store.get();
  const r = d.cartReminders.find((x) => x.id === req.params.id);
  if (!r || !marketing.checkRestore(d.sessionSecret, r.id, req.query.t)) throw new HttpError(404, 'That cart link has expired.');
  if (!r.clickedAt) { r.clickedAt = new Date().toISOString(); store.save(); }
  res.json({ items: r.items || [] });
});

app.post('/api/subscribe', (req, res) => {
  assertOpen();
  const s = settings();
  if (!s.newsletter.enabled) throw new HttpError(403, 'Sign-ups are closed right now.');
  // A hidden field people never fill in; bots often do.
  if (req.body.website) return res.json({ ok: true });
  const email = cleanText(req.body.email, 200);
  if (!EMAIL_RE.test(email)) throw new HttpError(400, 'Enter a valid email address.');
  rateLimit(req, 10, 'Too many sign-ups from here. Please try again later.', 'subscribe');
  const d = store.get();
  if (!mailer.ready(s.notifications)) {
    // No email set up, so no way to confirm. The list is only exported.
    marketing.subscribe(d, email, { source: 'footer' });
    store.save();
    return res.json({ ok: true });
  }
  // Double opt-in: a link to click, so nobody can sign up someone else.
  if (d.subscribers.some((x) => x.email === marketing.norm(email))) return res.json({ ok: true, confirm: true });
  const link = `${baseUrl(req)}/api/subscribe/confirm?e=${encodeURIComponent(marketing.norm(email))}&t=${marketing.confirmToken(d.sessionSecret, email)}`;
  mailer.sendCustomer(s, {
    to: email,
    subject: `Please confirm: ${s.newsletter.title || `news from ${s.general.siteName}`}`,
    heading: 'One click to confirm',
    introHtml: `Someone (hopefully you) asked to get news and deals from ${mailer.escapeHtml(s.general.siteName)} at this address. Click the button to confirm. If it wasn't you, ignore this email and nothing happens.`,
    text: `Someone (hopefully you) asked to get news and deals from ${s.general.siteName} at this address. To confirm, open:\n\n${link}\n\nIf it wasn't you, ignore this email and nothing happens.`,
    button: { url: link, label: 'Yes, sign me up' },
  }).catch((e) => console.error('Email failed:', e.message));
  res.json({ ok: true, confirm: true });
});

app.get('/api/subscribe/confirm', (req, res) => {
  const d = store.get();
  const email = marketing.norm(req.query.e);
  if (!EMAIL_RE.test(email) || !marketing.checkConfirm(d.sessionSecret, email, req.query.t)) return res.redirect(303, '/?subscribed=0');
  marketing.subscribe(d, email, { source: 'footer', confirmed: true });
  store.save();
  res.redirect(303, '/?subscribed=1');
});

app.post('/api/unsubscribe', (req, res) => {
  const d = store.get();
  const email = marketing.norm(req.body.e);
  if (!email || !marketing.checkUnsub(d.sessionSecret, email, req.body.t)) throw new HttpError(400, 'This unsubscribe link is not valid. Reply to any of our emails and we\'ll take you off the list.');
  marketing.unsubscribe(d, email);
  store.save();
  res.json({ ok: true, email });
});

async function sendCartReminders() {
  const s = settings();
  const c = s.cartReminders;
  const d = store.get();
  if (marketing.tidy(d)) store.save();
  if (!c.enabled || !mailer.ready(s.notifications)) return;
  const base = s.general.publicUrl || '';
  if (!base) return;
  const code = c.discountCode ? findDiscount(s, d.orders, c.discountCode, 1e9) : { discount: null };
  for (const r of marketing.due(d, c.sendAfterHours)) {
    // Mark first, so a slow or failed email is never sent twice.
    r.sentAt = new Date().toISOString();
    store.save();
    let priced = [];
    try { ({ priced } = await priceItems(r.items)); } catch { /* nothing left to show */ }
    if (!priced.length) continue;
    const link = `${base}/cart?restore=${encodeURIComponent(r.id)}&t=${marketing.restoreToken(d.sessionSecret, r.id)}`;
    const unsub = marketing.unsubLink(base, d.sessionSecret, r.email);
    const h = mailer.escapeHtml;
    const offer = code.discount ? `Use the code ${code.discount.code} for ${code.discount.type === 'percent' ? `${code.discount.value}%` : mailer.money(s, code.discount.value)} off.` : '';
    const rows = priced.map((i) => `<tr><td style="padding:6px 0;border-bottom:1px solid #eee">${i.quantity} × ${h(payments.itemTitle(i))}</td><td style="padding:6px 0;border-bottom:1px solid #eee;text-align:right">${h(mailer.money(s, i.lineTotal))}</td></tr>`).join('');
    try {
      await mailer.sendCustomer(s, {
        to: r.email,
        subject: c.subject,
        heading: c.heading,
        introHtml: `${r.name ? `Hi ${h(r.name.split(/\s+/)[0])}, ` : ''}${h(c.message)}${offer ? `<br><br><strong>${h(offer)}</strong>` : ''}`,
        body: `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse">${rows}</table>`,
        button: { label: 'Back to my cart', url: link },
        footnote: `You're getting this one reminder because you started checking out at ${h(s.general.siteName)}. <a href="${h(unsub)}" style="color:inherit">Unsubscribe</a>`,
        text: `${c.heading}\n\n${c.message}${offer ? `\n\n${offer}` : ''}\n\n${priced.map((i) => `${i.quantity} x ${payments.itemTitle(i)}: ${mailer.money(s, i.lineTotal)}`).join('\n')}\n\nBack to your cart: ${link}\n\nUnsubscribe: ${unsub}`,
        headers: { 'List-Unsubscribe': `<${unsub}>` },
      });
    } catch (e) {
      console.error('Cart reminder failed:', e.message);
    }
  }
}

// A phone alert (Settings → Phone alerts). kind is one of the on/off settings.
function phoneAlert(kind, { title, message, tags, priority }) {
  const a = settings().phoneAlerts;
  if (!alerts.ready(a) || !a[kind]) return;
  const admin = settings().general.publicUrl ? `${settings().general.publicUrl}/admin/` : '';
  alerts.send(a, { title, message, tags, priority, click: admin }).catch((e) => console.error('Phone alert failed:', e.message));
}
function orderAlert(order) {
  const s = settings();
  const n = order.items.reduce((a, i) => a + (Number(i.quantity) || 0), 0);
  const kinds = [...new Set(order.items.map((i) => ({ product: 'product', custom: 'custom print', keychain: 'keychain', giftcard: 'gift card' })[i.type]))].join(', ');
  phoneAlert('newOrders', {
    title: `New order ${order.number}`,
    message: `${mailer.money(s, order.totals.total)} · ${n} item${n === 1 ? '' : 's'} (${kinds})${order.payment?.status === 'paid' ? ' · paid' : ' · not paid yet'}${order.shipBy ? ` · ships by ${order.shipBy}` : ''}`,
    tags: ['package'],
    priority: 4,
  });
}

// ---------- orders and payments ----------

// The address customers use: the public URL from the settings, or the one
// this visit came in on.
function baseUrl(req) {
  return settings().general.publicUrl || `${req.protocol}://${req.get('host')}`;
}

function emailBaseOrNull(req) {
  try { return emailBase(req); } catch { return null; }
}

// For links with a secret in them (password reset, confirm email). Without a
// public address set, only trust a Host header that is this machine or the
// home network, so a forged Host can't send the secret somewhere else.
function emailBase(req) {
  if (settings().general.publicUrl) return settings().general.publicUrl;
  const host = String(req.get('host') || '');
  if (/^(localhost|127\.0\.0\.1|\[::1\]|10(\.\d{1,3}){3}|192\.168(\.\d{1,3}){2}|172\.(1[6-9]|2\d|3[01])(\.\d{1,3}){2}|[a-z0-9-]+\.local)(:\d{1,5})?$/i.test(host)) return `${req.protocol}://${host}`;
  throw new HttpError(409, 'The shop\'s public address is not set, so this email can\'t be sent. Please contact us.');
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

// Grams of the items in a cart, for shipping by weight.
function itemsGrams(s, priced) {
  const products = store.get().products;
  return priced.reduce((g, i) => {
    if (i.type === 'product') return g + (Number(products.find((p) => p.id === i.productId)?.weightGrams) || 0) * i.quantity;
    if (i.type === 'custom') return g + (Number(i.estimate?.grams) || 0) * i.quantity;
    if (i.type === 'keychain') return g + (Number(s.keychains.weightGrams) || 0) * i.quantity;
    return g;
  }, 0);
}

// Discount codes are short words, so cap how many different codes one
// connection may try in an hour (typing mistakes are fine).
const codeTries = new Map();
function limitCodeGuesses(req) {
  const codes = [req.body.discountCode, req.body.giftCardCode].map((c) => String(c || '').trim().toUpperCase()).filter(Boolean);
  if (!codes.length) return;
  const list = (codeTries.get(req.ip) || []).filter((x) => Date.now() - x.at < 3600000);
  for (const code of codes) if (!list.some((x) => x.code === code)) list.push({ code, at: Date.now() });
  codeTries.set(req.ip, list);
  if (list.length > 20) throw new HttpError(429, 'Too many different codes tried. Please try again in an hour.');
}

function pricedTotals(s, priced, body) {
  const goods = priced.filter((i) => i.type !== 'giftcard');
  const exempt = priced.filter((i) => i.type === 'giftcard').reduce((a, i) => a + i.lineTotal, 0);
  const subtotal = goods.reduce((a, i) => a + i.lineTotal, 0);
  const { discount, error } = findDiscount(s, store.get().orders, body.discountCode, subtotal);
  const gc = s.giftCards.enabled ? giftcards.usable(store.get(), body.giftCardCode) : {};
  const grams = itemsGrams(s, goods);
  // With Stripe Tax, card payments get their tax from Stripe (by address)
  // instead of the flat rate.
  // A gift card is a payment, but Stripe would treat it as a discount and
  // tax less, so orders with a gift card use the flat rate.
  const stripeTax = payments.enabled(s) && s.payments.stripeCalculatesTax && !(s.payments.allowPayLater && body.payMethod === 'later') && !gc.card;
  const rates = stripeTax ? { ...s, pricing: { ...s.pricing, taxRatePercent: 0 } } : s;
  const totals = orderTotals(rates, goods.map((i) => i.lineTotal), body.shippingId, discount, grams, {
    exempt, physical: goods.length > 0, credit: gc.card ? { code: gc.card.code, balance: gc.card.balance } : null,
  });
  totals.weightKg = Math.round(parcelKg(s, grams) * 100) / 100;
  if (stripeTax && totals.total > 0) totals.taxByStripe = true;
  if (gc.card) totals.giftCardBalance = gc.card.balance;
  return { totals, discountError: error || '', giftCardError: gc.error || '', grams };
}

app.post(
  '/api/cart/price',
  wrap(async (req, res) => {
    const s = settings();
    limitCodeGuesses(req);
    const { priced, problems } = await priceItems(req.body.items);
    const { totals, discountError, giftCardError, grams } = pricedTotals(s, priced, req.body);
    res.json({ items: priced, problems, totals, discountError, giftCardError, shippingOptions: shippingOptions(s, grams), shipBy: leadtime.forItems(s, store.get().orders, priced) });
  })
);

function addHistory(order, status, note) {
  order.status = status;
  order.history.push({ at: new Date().toISOString(), status, ...(note ? { note } : {}) });
}

// Gift cards an order bought stop working when the order is cancelled or
// refunded in full, and work again if the order is reopened.
function disableBoughtCards(d, order, off) {
  for (const card of d.giftCards) {
    if (card.orderId !== order.id || card.source !== 'order') continue;
    if (off && !card.disabled) { card.disabled = true; card.disabledBy = order.id; }
    if (!off && card.disabledBy === order.id) { card.disabled = false; delete card.disabledBy; }
  }
}

// Stock, the gift card amount and uploaded files are held for an order until
// it is cancelled. Safe to call more than once.
function releaseOrder(d, order) {
  if (order.released) return;
  giftcards.release(d, order);
  for (const item of order.items) {
    if (item.type === 'product') {
      const p = d.products.find((x) => x.id === item.productId);
      if (p && p.stock != null) p.stock += item.quantity;
    }
    if (item.type === 'custom' && getUpload(d, item.uploadId)?.orderId === order.id) delete d.uploads[item.uploadId].orderId;
  }
  disableBoughtCards(d, order, true);
  order.released = true;
}

// The reverse: an order that was released is back on (paid late, or reopened).
function holdOrder(d, order) {
  for (const item of order.items) {
    if (item.type === 'product') {
      const p = d.products.find((x) => x.id === item.productId);
      if (p && p.stock != null) p.stock -= item.quantity;
    }
    if (item.type === 'custom' && getUpload(d, item.uploadId)) d.uploads[item.uploadId].orderId = order.id;
  }
  const gc = order.totals.giftCard > 0 && giftcards.find(d, order.totals.giftCardCode);
  if (gc) giftcards.hold(gc, order, order.totals.giftCard);
  disableBoughtCards(d, order, false);
  order.released = false;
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

// Makes the gift cards an order bought, once it is paid, and emails each
// one to its recipient (or to the buyer). Safe to call more than once.
function issueGiftCards(order) {
  const s = settings();
  const d = store.get();
  for (const item of order.items) {
    if (item.type !== 'giftcard' || item.codes?.length) continue;
    item.codes = [];
    for (let n = 0; n < item.quantity; n++) {
      const card = giftcards.create(d, {
        amount: item.amount, recipientName: item.recipientName, recipientEmail: item.recipientEmail || order.customer.email,
        fromName: item.fromName || order.customer.name, message: item.message, orderId: order.id, source: 'order', validMonths: Number(s.giftCards.validMonths) || 0,
      });
      item.codes.push(card.code);
      sendGiftCard(card).catch((e) => console.error('Email failed:', e.message));
    }
  }
  store.save();
}

async function sendGiftCard(card) {
  const s = settings();
  const h = mailer.escapeHtml;
  const amount = mailer.money(s, card.initial);
  const from = card.fromName ? `${card.fromName} sent you` : 'You have';
  const sent = await mailer.sendCustomer(s, {
    to: card.recipientEmail,
    subject: `${card.fromName ? `${card.fromName} sent you` : 'Your'} ${amount} gift card for ${s.general.siteName}`,
    heading: `${from} a ${amount} gift card 🎁`,
    introHtml: `${card.recipientName ? `Hi ${h(card.recipientName)}! ` : ''}${card.message ? `<br><br>“${h(card.message)}”<br><br>` : ''}Use it on anything in the shop: ready-made prints, custom keychains, or your own model. Type the code in the cart at checkout.`,
    body: `<p style="font-size:26px;font-weight:800;letter-spacing:3px;text-align:center;background:#f5f5f5;border-radius:12px;padding:16px;margin:8px 0">${h(card.code)}</p>${card.expiresOn ? `<p style="color:#777;font-size:13px">Valid until ${h(card.expiresOn)}.</p>` : ''}`,
    text: `${from} a ${amount} gift card for ${s.general.siteName}.${card.message ? `\n\n"${card.message}"` : ''}\n\nCode: ${card.code}\n\nType the code in the cart at checkout.${s.general.publicUrl ? `\n\n${s.general.publicUrl}` : ''}`,
    button: s.general.publicUrl ? { url: s.general.publicUrl, label: 'Visit the shop' } : null,
  });
  if (sent) {
    card.sentAt = new Date().toISOString();
    store.save();
  }
  return sent;
}

// Called when Stripe says a checkout session was paid (webhook, or the
// customer coming back to the site). Safe to call more than once.
function markPaid(order, session, base) {
  const s = settings();
  if (!order.payment || session.payment_status !== 'paid' || session.metadata?.orderId !== order.id) return false;
  if (order.payment.status === 'paid' || order.payment.status === 'refunded') {
    // Paid a second time through another payment page. Shouldn't happen,
    // but if it does, say so loudly so it can be refunded.
    if (session.id && session.id !== order.payment.sessionId && !(order.payment.extraPayments || []).some((x) => x.sessionId === session.id)) {
      const amount = (session.amount_total || 0) / 100;
      const pi = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id || '';
      order.payment.extraPayments = [...(order.payment.extraPayments || []), { sessionId: session.id, paymentIntent: pi, amount, at: new Date().toISOString() }];
      order.history.push({ at: new Date().toISOString(), status: order.status, note: `Paid twice: a second payment of ${s.general.currencySymbol}${amount.toFixed(2)} came in. Refund it in Stripe (${pi || session.id}).` });
      store.save();
      phoneAlert('newOrders', { title: `Order ${order.number} was paid twice`, message: `Refund the second payment of ${mailer.money(s, amount)} in Stripe.`, tags: ['warning'], priority: 5 });
      mailer.sendAdminNotice(s, { subject: `order ${order.number} was paid twice`, text: `Order ${order.number} received a second card payment of ${mailer.money(s, amount)} (${pi || session.id}). Refund it in the Stripe dashboard.` }).catch((e) => console.error('Email failed:', e.message));
    }
    return false;
  }
  const wasExpired = order.payment.status === 'expired';
  order.payment.status = 'paid';
  order.payment.paidAt = new Date().toISOString();
  order.payment.amount = (session.amount_total || 0) / 100;
  order.payment.paymentIntent = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id || '';
  order.payment.sessionId = session.id;
  if (order.totals.taxByStripe && session.total_details) {
    // The tax Stripe worked out for the customer's address.
    order.totals.tax = money((session.total_details.amount_tax || 0) / 100);
    order.totals.total = money(order.totals.total + order.totals.tax);
    order.totals.taxByStripe = 'done';
  }
  // Paid at the last moment after we gave up on it (or after it was
  // cancelled): take the stock and gift card amount again.
  if (order.released || (wasExpired && order.released !== false)) holdOrder(store.get(), order);
  addHistory(order, s.orders.defaultStatus, 'Paid by card');
  issueGiftCards(order);
  store.save();
  orderAlert(order);
  sendConfirmedOrderEmails(s, order, base);
  return true;
}

// Generate and save printable STL files for every keychain item on an order,
// and build email attachments + admin download links.
async function prepareKeychainFiles(s, order, base = '') {
  const attachments = [];
  const keychainLinks = [];
  let savedAny = false;
  for (let n = 0; n < order.items.length; n += 1) {
    const item = order.items[n];
    if (item.type !== 'keychain') continue;
    const diskName = `${order.id}-${n}.stl`;
    const diskPath = path.join(store.KEYCHAIN_DIR, diskName);
    let stlBuf = null;
    try {
      if (fs.existsSync(diskPath)) {
        stlBuf = fs.readFileSync(diskPath);
      } else {
        stlBuf = await keychain.makeStl(s.keychains, item, 'all');
        fs.writeFileSync(diskPath, stlBuf);
      }
      if (item.stlFile !== diskName) {
        item.stlFile = diskName;
        item.stlName = keychain.fileName(item, 'stl');
        savedAny = true;
      }
    } catch (e) {
      console.error(`Keychain STL generation failed for ${order.number} item ${n}:`, e.message);
    }
    const prefix = `${order.number}-${n + 1}-`;
    if (stlBuf && s.notifications.attachKeychainStl !== false) {
      attachments.push({
        filename: `${prefix}${keychain.fileName(item, 'stl')}`,
        content: stlBuf,
        contentType: 'model/stl',
      });
    }
    if (s.notifications.attachKeychain3mf) {
      try {
        const mfBuf = await keychain.make3mf(s.keychains, item);
        attachments.push({
          filename: `${prefix}${keychain.fileName(item, '3mf')}`,
          content: mfBuf,
          contentType: 'application/vnd.ms-package.3dmanufacturing-3dmodel+xml',
        });
      } catch (e) {
        console.error(`Keychain 3MF generation failed for ${order.number} item ${n}:`, e.message);
      }
    }
    if (base) {
      keychainLinks.push({
        label: `Keychain "${item.text}" (×${item.quantity} · ${item.baseColor}/${item.textColor})`,
        stlUrl: `${base}/api/admin/orders/${encodeURIComponent(order.id)}/keychain/${n}?format=stl`,
        mfUrl: `${base}/api/admin/orders/${encodeURIComponent(order.id)}/keychain/${n}?format=3mf`,
      });
    }
  }
  if (savedAny) store.save();
  return { attachments, keychainLinks };
}

function sendConfirmedOrderEmails(s, order, base) {
  const link = orderLink(base, order);
  const adminUrl = `${base}/admin/#orders`;
  return prepareKeychainFiles(s, order, base)
    .then(({ attachments, keychainLinks }) => mailer.sendOrderEmails(s, order, { link, adminUrl, attachments, keychainLinks }))
    .catch((e) => console.error('Email failed:', e.message));
}

app.post(
  '/api/orders',
  wrap(async (req, res) => {
    assertOpen();
    const s = settings();
    if (!s.checkout.enabled) throw new HttpError(403, 'Checkout is turned off right now.');
    const c = req.body.customer || {};
    const customer = {
      name: oneLine(c.name).slice(0, 200),
      email: oneLine(c.email).slice(0, 200),
      phone: oneLine(c.phone).slice(0, 50),
      address: String(c.address || '').replace(/\r/g, '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').trim().slice(0, 1000),
    };
    if (!customer.name) throw new HttpError(400, 'Enter your name.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email)) throw new HttpError(400, 'Enter a valid email address.');
    if (s.checkout.requirePhone && !customer.phone) throw new HttpError(400, 'Enter a phone number.');

    limitCodeGuesses(req);
    if (s.checkout.termsCheckboxRequired && !req.body.acceptedTerms) throw new HttpError(400, 'Please accept the terms to place your order.');

    // Signed in, or making an account with this order. The password hashing
    // happens first, so nothing waits between checking the stock and gift
    // card balance and taking them.
    const accounts = s.customers.accountsEnabled;
    const me = accounts ? signedIn(req) : null;
    let newAccount = null;
    if (accounts && !me && req.body.createAccount) {
      const why = customers.passwordProblem(req.body.accountPassword);
      if (why) throw new HttpError(400, why);
      const taken = () => customers.findByEmail(store.get().customers, customer.email);
      if (taken()) throw new HttpError(409, 'There is already an account with this email. Log in first, or untick "Create an account".');
      newAccount = await newCustomer(customer.name, customer.email, req.body.accountPassword);
      if (taken()) throw new HttpError(409, 'There is already an account with this email. Log in first, or untick "Create an account".');
    }

    const { priced, problems } = await priceItems(req.body.items);
    if (problems.length) throw new HttpError(409, problems.join(' '));
    // Stock may have changed while the items were priced.
    const want = new Map();
    for (const i of priced) if (i.type === 'product') want.set(i.productId, (want.get(i.productId) || 0) + i.quantity);
    for (const [id, n] of want) {
      const p = store.get().products.find((x) => x.id === id);
      if (p && p.stock != null && p.stock < n) throw new HttpError(409, `Only ${Math.max(0, p.stock)} of ${p.name} left.`);
    }
    const { totals, discountError, giftCardError } = pricedTotals(s, priced, req.body);
    if (discountError) throw new HttpError(409, discountError);
    if (giftCardError) throw new HttpError(409, giftCardError);
    const ships = priced.some((i) => i.type !== 'giftcard');
    const needsAddress = ships && totals.shippingId !== 'pickup';
    if (needsAddress && c.shipTo && typeof c.shipTo === 'object') {
      // The address in parts (street, city, state, ZIP), ready for label services.
      const parts = address.clean(c.shipTo);
      const filled = Object.entries(parts).some(([k, v]) => k !== 'country' && v);
      if (s.checkout.requireShippingAddress || filled) {
        const why = address.problem(parts);
        if (why) throw new HttpError(400, why);
      }
      if (filled) {
        customer.shipTo = parts;
        customer.address = address.format(parts);
      }
    } else if (!needsAddress) {
      customer.address = '';
    }
    if (needsAddress && s.checkout.requireShippingAddress && !customer.address) throw new HttpError(400, 'Enter a shipping address.');

    const card = payments.enabled(s) && !(s.payments.allowPayLater && req.body.payMethod === 'later') && totals.total > 0;
    const d = store.get();
    d.orderCounter += 1;
    const order = {
      id: store.newId(10),
      number: `${s.checkout.orderNumberPrefix}${d.orderCounter}`,
      createdAt: new Date().toISOString(),
      status: card ? s.orders.awaitingPaymentStatus : s.orders.defaultStatus,
      customer,
      ...(me || newAccount ? { customerId: (me || newAccount).id } : {}),
      items: priced.map((i) => (i.type === 'keychain' ? { ...i, dims: keychain.dimsFrom(s.keychains, i) } : i)),
      totals,
      shipBy: leadtime.forItems(s, d.orders, priced),
      payment: { method: card ? 'card' : totals.total > 0 ? 'invoice' : totals.giftCard > 0 ? 'giftcard' : 'none', status: card ? 'unpaid' : totals.total > 0 ? 'due' : 'paid' },
      tracking: { carrier: '', number: '', url: '' },
      notes: s.store.allowOrderNotes ? String(req.body.notes || '').slice(0, 4000) : '',
      adminNotes: '',
      history: [{ at: new Date().toISOString(), status: card ? s.orders.awaitingPaymentStatus : s.orders.defaultStatus }],
    };
    d.orders.unshift(order);
    marketing.cartOrdered(d, customer.email, order.id);
    if (req.body.subscribe && s.newsletter.enabled && s.newsletter.offerAtCheckout) marketing.subscribe(d, customer.email, { name: customer.name, source: 'checkout' });
    if (newAccount) {
      d.customers.push(newAccount);
      customers.signIn(req, res, store.get().sessionSecret, newAccount);
      sendConfirmEmail(emailBaseOrNull(req), newAccount);
    }
    const acct = me || newAccount;
    if (acct) {
      // Remember the latest details for next time.
      acct.name = customer.name;
      if (customer.phone) acct.phone = customer.phone;
      if (customer.shipTo) acct.shipTo = customer.shipTo;
    }
    if (totals.giftCard > 0) giftcards.hold(giftcards.find(d, totals.giftCardCode), order, totals.giftCard);
    const low = [];
    for (const item of priced) {
      if (item.type === 'custom') d.uploads[item.uploadId].orderId = order.id;
      if (item.type === 'product') {
        const p = d.products.find((x) => x.id === item.productId);
        if (p && p.stock != null) {
          const before = p.stock;
          p.stock -= item.quantity;
          if (before > s.store.lowStockThreshold && p.stock <= s.store.lowStockThreshold) low.push(p);
        }
      }
    }
    store.save();
    if (low.length) phoneAlert('lowStock', { title: 'Low stock', message: low.map((p) => `${p.name}: ${Math.max(0, p.stock)} left`).join('\n'), tags: ['warning'] });
    if (low.length && s.notifications.emailLowStock) {
      mailer.sendAdminNotice(s, {
        subject: `low stock: ${low.map((p) => p.name).join(', ')}`,
        text: `These products are running low after order ${order.number}:\n\n${low.map((p) => `- ${p.name}: ${Math.max(0, p.stock)} left`).join('\n')}\n\nUpdate stock under Admin > Products.`,
      }).catch((e) => console.error('Email failed:', e.message));
    }
    const base = baseUrl(req);
    const link = orderLink(base, order);

    if (order.items.some((i) => i.type === 'keychain')) {
      await prepareKeychainFiles(s, order, base);
    }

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
    if (order.payment.status === 'paid') issueGiftCards(order);
    orderAlert(order);
    sendConfirmedOrderEmails(s, order, base);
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
    linked: Boolean(o.customerId),
    history: o.history.map((h) => ({ at: h.at, status: h.status, note: h.note || '' })),
    customer: { name: o.customer.name, address: o.customer.address },
    items: o.items.map((i) => ({ title: payments.itemTitle(i), detail: payments.itemDetail(i), quantity: i.quantity, lineTotal: i.lineTotal, type: i.type, ...(i.codes?.length ? { codes: i.codes } : {}) })),
    totals: o.totals,
    shipBy: o.shipBy || '',
    payment: { method: o.payment?.method || 'invoice', status: o.payment?.status || 'due', refunded: o.payment?.refunded || 0 },
    canPay: o.payment?.method === 'card' && o.payment.status === 'unpaid' && payments.enabled(s),
    paymentInstructions: o.payment?.status === 'due' ? s.checkout.paymentInstructions : '',
    tracking: o.tracking?.number ? o.tracking : null,
    steps: s.orders.statuses.filter((x) => x !== s.orders.awaitingPaymentStatus && x !== s.orders.cancelledStatus),
    reviewable: s.store.allowProductReviews && (s.store.reviewAfterStatuses || []).includes(o.status)
      ? [...new Map(o.items.filter((i) => i.type === 'product').map((i) => [i.productId, i.name])).entries()].map(([productId, name]) => ({
        productId, name, reviewed: store.get().reviews.some((r) => r.orderId === o.id && r.productId === productId),
      }))
      : [],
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
    // One payment page at a time per order: a second click (or a second tab)
    // waits for the first and gets the same page.
    if (!payLocks.has(o.id)) payLocks.set(o.id, payPage(req, o).finally(() => payLocks.delete(o.id)));
    res.json(await payLocks.get(o.id));
  })
);

const payLocks = new Map(); // order id -> the payment page being made
async function payPage(req, o) {
  {
    const s = settings();
    if (!payments.enabled(s) || o.payment?.method !== 'card') throw new HttpError(409, 'This order is not paid by card.');
    if (o.payment.status === 'paid') return { paid: true };
    if (o.payment.status !== 'unpaid') throw new HttpError(409, 'This order was cancelled because it was not paid in time. Please place it again.');
    if (o.payment.sessionId) {
      const old = await payments.getSession(s, o.payment.sessionId).catch(() => null);
      if (old && markPaid(o, old, baseUrl(req))) return { paid: true };
      if (old?.status === 'open') return { paymentUrl: old.url };
    }
    const link = orderLink(baseUrl(req), o);
    const session = await payments.createCheckout(s, o, { successUrl: `${link}&session_id={CHECKOUT_SESSION_ID}`, cancelUrl: `${link}&canceled=1` });
    if (o.payment.sessionId) o.payment.earlierSessions = [...(o.payment.earlierSessions || []), o.payment.sessionId].slice(-20);
    o.payment.sessionId = session.id;
    o.payment.startedAt = new Date().toISOString();
    store.save();
    return { paymentUrl: session.url };
  }
}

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
      if (obj.refunded) { o.payment.status = 'refunded'; disableBoughtCards(d, o, true); }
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
  attempts.set(ip, { count: locked ? 0 : count, until: locked ? Date.now() + Number(sec.lockoutMinutes) * 60000 : 0, last: Date.now() });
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
    twoStep: Boolean(me?.totp?.secret),
    recoveryLeft: me?.totp?.recovery?.length ?? 0,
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
    req.session = adminSession(a);
    res.json({ ok: true });
  })
);

// Compared against when the username is unknown, so a wrong username takes
// as long as a wrong password.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 12);
// Customers' passwords use cost 10; the stand-in must take as long.
const CUSTOMER_DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);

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
    if (a.totp?.secret) {
      // Password was right; now the code from the authenticator app.
      req.session = { pending: a.id, pv: a.sessionVersion, pat: Date.now() };
      return res.json({ needCode: true });
    }
    req.session = adminSession(a);
    res.json({ ok: true });
  })
);

// Second step: a 6-digit code from the app, or a one-time recovery code.
app.post('/api/admin/login/code', (req, res) => {
  const ip = req.ip;
  lockedOut(ip);
  const s = req.session || {};
  const a = store.get().admins.find((x) => x.id === s.pending && x.sessionVersion === s.pv);
  if (!a || !a.totp?.secret || Date.now() - (s.pat || 0) > 5 * 60000) {
    req.session = null;
    throw new HttpError(401, 'That took too long. Please enter your password again.');
  }
  const code = String(req.body.code || '').trim();
  let ok = false;
  const step = totp.verify(a.totp.secret, code, a.totp.lastStep ?? -1);
  if (step >= 0) {
    a.totp.lastStep = step;
    ok = true;
  } else if (/[a-z]/i.test(code)) {
    const h = totp.hashRecovery(code);
    const i = (a.totp.recovery || []).indexOf(h);
    if (i >= 0) {
      a.totp.recovery.splice(i, 1);
      ok = true;
    }
  }
  if (!ok) {
    recordFailure(ip);
    throw new HttpError(401, 'That code is not right. Check the time on your phone, or use a recovery code.');
  }
  attempts.delete(ip);
  store.save();
  req.session = adminSession(a);
  res.json({ ok: true, recoveryLeft: a.totp.recovery?.length ?? 0 });
});

app.post('/api/admin/logout', (req, res) => {
  const a = currentAdmin(req);
  if (a && req.session.sid) {
    const week = Date.now() - 7 * 86400000;
    a.loggedOut = [...(a.loggedOut || []).filter((x) => x.at > week), { sid: req.session.sid, at: Date.now() }].slice(-200);
    store.save();
  }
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
    req.session = adminSession(me);
    res.json({ ok: true });
  })
);

// ---------- admin users ----------

app.get('/api/admin/users', (req, res) => {
  res.json(store.get().admins.map((a) => ({ id: a.id, username: a.username, createdAt: a.createdAt || null, you: a.id === req.admin.id, twoStep: Boolean(a.totp?.secret) })));
});

// ---------- two-step login ----------

// Start: a new secret and its QR code. Nothing changes until a code from the
// app confirms it.
app.post(
  '/api/admin/2fa/start',
  wrap(async (req, res) => {
    const me = req.admin;
    if (!(await bcrypt.compare(String(req.body.currentPassword || ''), me.passwordHash))) throw new HttpError(400, 'Your current password is wrong.');
    const secret = totp.newSecret();
    req.session.totpPending = secret;
    const url = totp.otpauthUrl(secret, me.username, settings().general.siteName || 'Shop admin');
    const qrSvg = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    res.json({ secret, qrSvg });
  })
);

app.post('/api/admin/2fa/enable', (req, res) => {
  const me = req.admin;
  const secret = req.session.totpPending;
  if (!secret) throw new HttpError(400, 'Start again: click "Turn on two-step login".');
  const step = totp.verify(secret, req.body.code);
  if (step < 0) throw new HttpError(400, 'That code is not right. Type the 6 digits the app shows now.');
  const codes = totp.newRecoveryCodes();
  me.totp = { secret, lastStep: step, recovery: codes.map(totp.hashRecovery), since: new Date().toISOString() };
  me.sessionVersion += 1; // other devices log in again, with the code
  req.session = adminSession(me);
  store.save();
  res.json({ recoveryCodes: codes });
});

app.post(
  '/api/admin/2fa/recovery',
  wrap(async (req, res) => {
    const me = req.admin;
    if (!me.totp?.secret) throw new HttpError(400, 'Two-step login is off.');
    if (!(await bcrypt.compare(String(req.body.currentPassword || ''), me.passwordHash))) throw new HttpError(400, 'Your current password is wrong.');
    const codes = totp.newRecoveryCodes();
    me.totp.recovery = codes.map(totp.hashRecovery);
    store.save();
    res.json({ recoveryCodes: codes });
  })
);

app.post(
  '/api/admin/2fa/disable',
  wrap(async (req, res) => {
    const me = req.admin;
    if (!(await bcrypt.compare(String(req.body.currentPassword || ''), me.passwordHash))) throw new HttpError(400, 'Your current password is wrong.');
    delete me.totp;
    me.sessionVersion += 1; // logs you out on every other device
    req.session = adminSession(me);
    store.save();
    res.json({ ok: true });
  })
);

// For a user who lost their phone and their recovery codes.
app.post('/api/admin/users/:id/2fa-off', (req, res) => {
  const a = store.get().admins.find((x) => x.id === req.params.id);
  if (!a) throw new HttpError(404, 'User not found.');
  if (a.id === req.admin.id) throw new HttpError(400, 'Turn yours off in the form above.');
  delete a.totp;
  a.sessionVersion += 1;
  store.save();
  res.json({ ok: true });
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

app.post(
  '/api/admin/settings/test-alert',
  wrap(async (req, res) => {
    const a = settings().phoneAlerts;
    if (!alerts.ready(a)) throw new HttpError(400, 'Turn on phone alerts and save first.');
    try {
      await alerts.send(a, { title: 'Test alert', message: `Phone alerts from ${settings().general.siteName} are working.`, tags: ['tada'] });
    } catch (e) {
      throw new HttpError(400, `The alert couldn't be sent: ${e.message}`);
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
    weightGrams: Math.max(0, num(p.weightGrams, existing.weightGrams ?? 0)),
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

app.post(
  '/api/admin/media',
  imageUpload.array('images', 10),
  wrap(async (req, res) => {
    for (const f of req.files || []) await images.tidyUpload(f.path);
    res.json({ urls: (req.files || []).map((f) => `/media/${f.filename}`) });
  })
);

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
    if (req.body.status === s.orders.cancelledStatus && o.status !== s.orders.cancelledStatus) {
      if (o.payment?.method === 'card' && o.payment.status === 'unpaid') {
        // Close the Stripe page too, so the customer can't pay a cancelled order.
        o.payment.status = 'expired';
        if (o.payment.sessionId && payments.enabled(s)) payments.expireSession(s, o.payment.sessionId).catch(() => {});
      }
      releaseOrder(d, o);
    } else if (o.status === s.orders.cancelledStatus && o.released && o.payment?.status !== 'expired') {
      // Reopened: hold its stock and gift card amount again.
      holdOrder(d, o);
    }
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
    if (o.payment.status === 'paid') issueGiftCards(o);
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

// Pirate Ship shipments spreadsheet: which orders the tracking numbers belong to.
app.post('/api/admin/tracking-import/preview', (req, res) => {
  const s = settings();
  const r = tracking.preview(store.get().orders, s.orders.carriers || [], String(req.body.csv || '').slice(0, 2000000));
  if (r.error) throw new HttpError(400, r.error);
  res.json({ ...r, shippedStatus: s.orders.statuses.includes('Shipped') ? 'Shipped' : '' });
});

// ---------- customer accounts (admin) ----------

app.get('/api/admin/customers', (req, res) => {
  const d = store.get();
  res.json(d.customers.map((c) => {
    const mine = d.orders.filter((o) => o.customerId === c.id && o.status !== settings().orders.cancelledStatus);
    return {
      id: c.id, name: c.name, email: c.email, phone: c.phone || '', createdAt: c.createdAt, verified: Boolean(c.verifiedAt),
      orders: mine.length, spent: money(mine.reduce((a, o) => a + (o.payment?.status === 'paid' ? o.totals.total - (o.payment.refunded || 0) : 0), 0)),
      lastOrder: mine[0]?.createdAt || null,
    };
  }).reverse());
});

app.delete('/api/admin/customers/:id', (req, res) => {
  const d = store.get();
  const c = d.customers.find((x) => x.id === req.params.id);
  if (!c) throw new HttpError(404, 'Customer not found.');
  for (const o of d.orders) if (o.customerId === c.id) delete o.customerId;
  d.customers = d.customers.filter((x) => x !== c);
  store.save();
  res.json({ ok: true });
});

// ---------- gift cards ----------

app.get('/api/admin/subscribers', (req, res) => {
  const d = store.get();
  const sent = d.cartReminders.filter((r) => r.sentAt);
  res.json({
    subscribers: d.subscribers,
    unsubscribed: d.emailOptOuts.length,
    reminders: { sent: sent.length, clicked: sent.filter((r) => r.clickedAt).length, ordered: sent.filter((r) => r.orderId).length, waiting: d.cartReminders.filter((r) => !r.sentAt && !r.doneAt).length },
  });
});
app.get('/api/admin/subscribers.csv', (req, res) => {
  res.set('Content-Disposition', `attachment; filename="email-list-${leadtime.today()}.csv"`);
  res.type('text/csv').send(marketing.subscribersCsv(store.get()));
});
app.delete('/api/admin/subscribers/:email', (req, res) => {
  const d = store.get();
  const e = marketing.norm(req.params.email);
  d.subscribers = d.subscribers.filter((x) => x.email !== e);
  store.save();
  res.json({ ok: true });
});

app.get('/api/admin/giftcards', (req, res) => res.json(store.get().giftCards));

app.post('/api/admin/giftcards', (req, res) => {
  const amount = money(Number(req.body.amount));
  if (!(amount > 0 && amount <= 10000)) throw new HttpError(400, 'Enter an amount.');
  const email = String(req.body.recipientEmail || '').trim().slice(0, 200);
  if (email && !EMAIL_RE.test(email)) throw new HttpError(400, 'Check the email address.');
  const card = giftcards.create(store.get(), {
    amount, recipientName: cleanText(req.body.recipientName, 100), recipientEmail: email, fromName: cleanText(req.body.fromName, 100),
    message: cleanText(req.body.message, 500), source: 'admin', validMonths: Number(req.body.validMonths) || 0,
  });
  store.save();
  if (req.body.send && email) sendGiftCard(card).catch((e) => console.error('Email failed:', e.message));
  res.json(card);
});

app.put('/api/admin/giftcards/:code', (req, res) => {
  const card = giftcards.find(store.get(), req.params.code);
  if (!card) throw new HttpError(404, 'Gift card not found.');
  if (typeof req.body.disabled === 'boolean') card.disabled = req.body.disabled;
  if (req.body.balance != null) {
    const b = money(Number(req.body.balance));
    if (!(b >= 0)) throw new HttpError(400, 'Enter a balance of 0 or more.');
    card.uses.push({ orderId: '', orderNumber: '', amount: money(card.balance - b), at: new Date().toISOString(), note: `Balance set to ${b.toFixed(2)} by ${req.admin.username}` });
    card.balance = b;
  }
  store.save();
  res.json(card);
});

app.post(
  '/api/admin/giftcards/:code/send',
  wrap(async (req, res) => {
    const card = giftcards.find(store.get(), req.params.code);
    if (!card) throw new HttpError(404, 'Gift card not found.');
    if (!card.recipientEmail) throw new HttpError(400, 'This card has no email address.');
    if (!(await sendGiftCard(card))) throw new HttpError(409, 'Email is not set up (Settings > Email notifications).');
    res.json(card);
  })
);

// ---------- inbox: quote requests and reviews ----------

app.get('/api/admin/inbox', (req, res) => {
  const d = store.get();
  res.json({
    requests: d.quoteRequests.map((r) => ({ ...r, fileUrl: r.upload && getUpload(d, r.upload.id) ? `/api/admin/uploads/${encodeURIComponent(r.upload.id)}/download` : '' })),
    reviews: d.reviews.map((r) => ({ ...r, productName: d.products.find((p) => p.id === r.productId)?.name || '(deleted product)' })),
  });
});
app.put('/api/admin/requests/:id', (req, res) => {
  const r = store.get().quoteRequests.find((x) => x.id === req.params.id);
  if (!r) return res.status(404).json({ error: 'Request not found.' });
  if (['open', 'replied', 'closed'].includes(req.body.status)) r.status = req.body.status;
  if (typeof req.body.notes === 'string') r.notes = req.body.notes.slice(0, 4000);
  store.save();
  res.json(r);
});
app.delete('/api/admin/requests/:id', (req, res) => {
  const d = store.get();
  const r = d.quoteRequests.find((x) => x.id === req.params.id);
  if (!r) return res.status(404).json({ error: 'Request not found.' });
  // Its file goes back to the normal clean-up rules.
  if (r.upload && getUpload(d, r.upload.id)) delete d.uploads[r.upload.id].requestId;
  d.quoteRequests = d.quoteRequests.filter((x) => x !== r);
  store.save();
  res.json({ ok: true });
});
app.put('/api/admin/reviews/:id', (req, res) => {
  const r = store.get().reviews.find((x) => x.id === req.params.id);
  if (!r) return res.status(404).json({ error: 'Review not found.' });
  if (typeof req.body.approved === 'boolean') r.approved = req.body.approved;
  if (typeof req.body.reply === 'string') r.reply = req.body.reply.slice(0, 2000);
  if (req.body.removePhoto && r.photo) {
    fs.rmSync(path.join(store.MEDIA_DIR, path.basename(r.photo)), { force: true });
    delete r.photo;
  }
  store.save();
  res.json(r);
});
app.delete('/api/admin/reviews/:id', (req, res) => {
  const d = store.get();
  const gone = d.reviews.find((x) => x.id === req.params.id);
  if (gone?.photo) fs.rmSync(path.join(store.MEDIA_DIR, path.basename(gone.photo)), { force: true });
  d.reviews = d.reviews.filter((x) => x.id !== req.params.id);
  store.save();
  res.json({ ok: true });
});

// Printable invoice or packing slip.
app.get('/api/admin/orders/:id/document', (req, res) => {
  const o = store.get().orders.find((x) => x.id === req.params.id);
  if (!o) return res.status(404).json({ error: 'Order not found.' });
  res.type('html').send(documents.render(settings(), o, req.query.type === 'invoice' ? 'invoice' : 'slip'));
});

// Tick an item off in the print queue.
app.put('/api/admin/orders/:id/items/:n', (req, res) => {
  const o = store.get().orders.find((x) => x.id === req.params.id);
  const item = o?.items[Number(req.params.n)];
  if (!item) return res.status(404).json({ error: 'Item not found.' });
  item.printed = Boolean(req.body.printed);
  store.save();
  res.json({ printed: item.printed });
});

// Everything still to print, oldest order first, with material totals.
app.get('/api/admin/queue', (req, res) => {
  const s = settings();
  const want = new Set(s.orders.printQueueStatuses || []);
  const products = store.get().products;
  const rows = [];
  for (const o of [...store.get().orders].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    if (!want.has(o.status)) continue;
    o.items.forEach((i, n) => {
      if (i.type === 'giftcard') return;
      const p = i.type === 'product' ? products.find((x) => x.id === i.productId) : null;
      const material = i.type === 'custom' ? i.options.materialName : i.type === 'product' ? p?.material || '' : 'Keychain';
      const color = i.type === 'custom' ? i.options.color : i.type === 'product' ? i.color : `${i.baseColor} + ${i.textColor}`;
      const grams = i.type === 'custom' ? i.estimate.grams : i.type === 'keychain' ? Number(s.keychains.weightGrams) || 0 : Number(p?.weightGrams) || 0;
      const days = i.type === 'custom' ? i.estimate.turnaroundDays : null;
      rows.push({
        orderId: o.id, number: o.number, status: o.status, createdAt: o.createdAt, customer: o.customer.name, n,
        type: i.type, title: payments.itemTitle(i), detail: payments.itemDetail(i), quantity: i.quantity,
        material, color, grams: Math.round(grams * i.quantity), hours: i.type === 'custom' ? Math.round(i.estimate.hours * i.quantity * 10) / 10 : null,
        dueBy: o.shipBy ? `${o.shipBy}T12:00:00` : days ? new Date(Date.parse(o.createdAt) + days * 86400000).toISOString() : null,
        printed: Boolean(i.printed), rush: Boolean(i.options?.rush),
        file: i.type === 'custom' ? `/api/admin/uploads/${encodeURIComponent(i.uploadId)}/download` : i.type === 'keychain' ? `/api/admin/orders/${encodeURIComponent(o.id)}/keychain/${n}?format=stl` : '',
        file3mf: i.type === 'keychain' ? `/api/admin/orders/${encodeURIComponent(o.id)}/keychain/${n}?format=3mf` : '',
      });
    });
  }
  res.json(rows);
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
    const before = o.payment.refunded || 0;
    try {
      await payments.refund(s, o.payment.paymentIntent, amount);
    } catch (e) {
      throw new HttpError(502, `Stripe refused the refund: ${e.message}`);
    }
    // Stripe's webhook may have recorded it already while we waited.
    o.payment.refunded = money(Math.max(o.payment.refunded || 0, before + amount));
    if (o.payment.refunded >= o.payment.amount - 0.001) {
      o.payment.status = 'refunded';
      disableBoughtCards(store.get(), o, true);
    }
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
    if (day) { day.revenue = money(day.revenue + o.totals.total - (o.payment?.refunded || 0)); day.orders += 1; }
  }
  const items = new Map();
  for (const o of sales) {
    for (const i of o.items) {
      const name = i.type === 'product' ? i.name : i.type === 'keychain' ? 'Custom keychains' : i.type === 'giftcard' ? 'Gift cards' : 'Custom prints (uploads)';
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

// Orders to ship, as a spreadsheet for Pirate Ship's "Import spreadsheet".
// ?ids=a,b picks orders; otherwise every paid order that still has to ship
// (?all=1 includes ones already exported). Exported orders are marked.
app.get('/api/admin/orders/pirateship.csv', (req, res) => {
  const s = settings();
  const d = store.get();
  const done = new Set([s.orders.cancelledStatus, s.orders.awaitingPaymentStatus, 'Shipped', 'Completed']);
  const ships = (o) => o.items.some((i) => i.type !== 'giftcard') && o.totals.shippingId !== 'pickup' && o.totals.shippingId !== 'email' && (o.customer.shipTo || o.customer.address);
  const ids = String(req.query.ids || '').split(',').filter(Boolean);
  const list = ids.length
    ? d.orders.filter((o) => ids.includes(o.id) && ships(o))
    : d.orders.filter((o) => ships(o) && !done.has(o.status) && o.payment?.status === 'paid' && (req.query.all === '1' || !o.labelExportedAt)).reverse();
  if (!list.length) throw new HttpError(404, ids.length ? 'This order has nothing to ship by carrier (pickup, gift cards only or no address).' : 'No paid orders are waiting to ship. Orders already exported are left out.');
  const cell = (v) => {
    const t = String(v ?? '');
    const safe = /^[=+\-@\t\r]/.test(t) ? `'${t}` : t;
    return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const box = (n) => (Number(n) > 0 ? Number(n) : '');
  let unsure = 0;
  const head = ['Order ID', 'Name', 'Company', 'Address', 'Address 2', 'City', 'State', 'Zipcode', 'Country', 'Email', 'Phone', 'Pounds', 'Ounces', 'Length', 'Width', 'Height', 'Rubber Stamp 1', 'Rubber Stamp 2'];
  const rows = list.map((o) => {
    let p = o.customer.shipTo;
    if (!p) {
      const guess = address.parse(o.customer.address);
      if (!guess.ok) unsure += 1;
      p = guess.parts;
    }
    const kg = o.totals.weightKg || parcelKg(s, itemsGrams(s, o.items));
    const oz = kg * 35.27396;
    const lb = Math.floor(oz / 16);
    const items = o.items.filter((i) => i.type !== 'giftcard').map((i) => `${i.quantity}x ${payments.itemTitle(i)}`).join(', ');
    return [
      o.number, o.customer.name, '', p.line1, p.line2, p.city, p.state, p.zip, address.countryCode(p.country), o.customer.email, o.customer.phone,
      kg ? lb : '', kg ? Math.ceil((oz - lb * 16) * 10) / 10 : '',
      box(s.shipping.boxLengthIn), box(s.shipping.boxWidthIn), box(s.shipping.boxHeightIn),
      o.number, items.slice(0, 60),
    ];
  });
  const now = new Date().toISOString();
  for (const o of list) o.labelExportedAt = now;
  store.save();
  res.set({ 'Content-Disposition': `attachment; filename="pirateship-${now.slice(0, 10)}.csv"`, 'X-Orders': String(list.length), 'X-Unsure-Addresses': String(unsure) });
  res.type('text/csv').send([head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n'));
});

app.get('/api/admin/orders.csv', (req, res) => {
  const cell = (v) => {
    const t = String(v ?? '');
    // Leading = + - @ would run as a formula in a spreadsheet.
    const safe = /^[=+\-@\t\r]/.test(t) ? `'${t}` : t;
    return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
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
app.post('/api/admin/backups', (req, res) => {
  const made = backups.make(true);
  backups.copyOut(settings().backups);
  res.json(made);
});
app.get('/api/admin/backup-copies', (req, res) => res.json(backups.copyStatus(settings().backups)));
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
    const n = Number(req.params.n);
    const item = o?.items[n];
    if (!item || item.type !== 'keychain') return res.status(404).json({ error: 'Keychain not found.' });
    const format = ['3mf', 'stl', 'base', 'letters'].includes(req.query.format) ? req.query.format : '3mf';
    // The item carries the sizes saved with the order (item.dims), so later
    // settings changes don't change what the customer bought.
    const k = settings().keychains;
    let buf;
    const savedPath = format === 'stl' && item.stlFile ? path.join(store.KEYCHAIN_DIR, path.basename(item.stlFile)) : '';
    if (savedPath && fs.existsSync(savedPath)) {
      buf = fs.readFileSync(savedPath);
    } else {
      buf = format === '3mf' ? await keychain.make3mf(k, item) : await keychain.makeStl(k, item, format === 'stl' ? 'all' : format);
      if (format === 'stl') {
        try {
          const diskName = `${o.id}-${n}.stl`;
          fs.writeFileSync(path.join(store.KEYCHAIN_DIR, diskName), buf);
          item.stlFile = diskName;
          item.stlName = keychain.fileName(item, 'stl');
          store.save();
        } catch { /* non-fatal cache write */ }
      }
    }
    const name = keychain.fileName(item, format === '3mf' ? '3mf' : format === 'stl' ? 'stl' : `${format}.stl`);
    res.set('Content-Disposition', `attachment; filename="${name}"`);
    res.type(format === '3mf' ? 'application/vnd.ms-package.3dmanufacturing-3dmodel+xml' : 'model/stl').send(buf);
  })
);

app.delete('/api/admin/orders/:id', (req, res) => {
  const d = store.get();
  const o = d.orders.find((x) => x.id === req.params.id);
  if (o && o.status !== settings().orders.cancelledStatus && ['unpaid', 'due'].includes(o.payment?.status)) {
    return res.status(409).json({ error: 'Cancel this order first, so its stock and any gift card amount go back (and an open payment page is closed).' });
  }
  if (o) {
    for (const item of o.items || []) {
      if (item.type === 'keychain' && item.stlFile) {
        try { fs.unlinkSync(path.join(store.KEYCHAIN_DIR, path.basename(item.stlFile))); } catch { /* ignore */ }
      }
    }
  }
  d.orders = d.orders.filter((x) => x.id !== req.params.id);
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
    const u = getUpload(d, id);
    if (!u) continue;
    fs.rm(path.join(store.UPLOAD_DIR, `${u.id}.${u.ext}`), { force: true }, () => {});
    delete d.uploads[id];
    deleted++;
  }
  if (deleted) store.save();
  res.json({ deleted });
});

app.get('/api/admin/uploads/:id/download', (req, res) => {
  const u = getUpload(store.get(), req.params.id);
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
// Uploaded pictures never change under the same name, so browsers and
// Cloudflare may keep them for a long time.
app.get(
  '/media/:file',
  wrap(async (req, res, next) => {
    if (!req.query.w) return next();
    const out = await images.sized(req.params.file, req.query.w);
    if (!out) return next();
    res.set('Cache-Control', 'public, max-age=31536000, immutable');
    res.type('image/webp').sendFile(out);
  })
);
app.use('/media', (req, res, next) => (req.path.startsWith('/.') ? res.status(404).end() : next()), express.static(store.MEDIA_DIR, { maxAge: '365d', immutable: true }));
app.get('/sitemap.xml', (req, res) => res.type('application/xml').send(seo.sitemap(settings(), store.get(), baseUrl(req))));
app.get('/feeds/google.xml', (req, res) => {
  const s = settings();
  if (!s.googleShopping.feedEnabled) return res.status(404).type('text').send('The product feed is turned off.');
  res.set('Cache-Control', 'public, max-age=3600');
  res.type('application/xml').send(feed.googleFeed(s, store.get(), baseUrl(req)));
});
app.get('/robots.txt', (req, res) => res.type('text').send(seo.robots(baseUrl(req))));
// Browsers ask for /favicon.ico on their own. Send the one set in Appearance,
// or a simple icon with the shop's first letter in its main color.
app.get('/favicon.svg', (req, res) => {
  const s = settings();
  const color = /^#[0-9a-f]{3,8}$/i.test(s.appearance.primaryColor) ? s.appearance.primaryColor : '#e0562b';
  const letter = (String(s.general.siteName || '').trim().charAt(0) || '?').toUpperCase()
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  res.set('Cache-Control', 'public, max-age=86400');
  res.type('image/svg+xml').send(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="${color}"/><text x="32" y="45" font-family="Arial, Helvetica, sans-serif" font-size="38" font-weight="700" text-anchor="middle" fill="#fff">${letter}</text></svg>`);
});
app.get('/favicon.ico', (req, res) => res.redirect(302, settings().appearance.faviconUrl || '/favicon.svg'));
app.use(assets.middleware());
// The admin page, stamped like the others.
app.get(['/admin', '/admin/', '/admin/index.html'], (req, res) => {
  if (req.path === '/admin') return res.redirect(301, '/admin/');
  assets.sendPage(res, 'admin/index.html');
});
app.use(seo.pages(settings, store.get, baseUrl));
// Site files: browsers check back for changes (cheap, thanks to ETags), so
// updates show up straight away; fonts and libraries are kept longer above.
app.use(express.static(path.join(__dirname, 'public'), {
  extensions: ['html'],
  setHeaders: (res, file) => res.set('Cache-Control', /\.(woff2?|png|jpe?g|svg|webp|ico)$/.test(file) ? 'public, max-age=86400' : 'public, max-age=0, must-revalidate'),
}));

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
app.use((req, res) => assets.sendPage(res, '404.html', 404));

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
    if (u.orderId || u.requestId) continue;
    const expired = u.keptAt
      ? days > 0 && now - Date.parse(u.keptAt) > days * 86400000
      : minutes > 0 && now - Date.parse(u.createdAt) > minutes * 60000;
    if (expired) {
      fs.rm(path.join(store.UPLOAD_DIR, `${u.id}.${u.ext}`), { force: true }, () => {});
      delete d.uploads[u.id];
      changed = true;
    }
  }
  // Files of finished orders and closed requests, after the set number of days.
  const keepDays = Number(q.deleteOrderFilesAfterDays);
  if (keepDays > 0) {
    const s = settings();
    const finished = new Set(['Shipped', 'Completed', s.orders.cancelledStatus]);
    const old = (iso) => iso && now - Date.parse(iso) > keepDays * 86400000;
    for (const u of Object.values(d.uploads)) {
      let expired = false;
      if (u.orderId) {
        const o = d.orders.find((x) => x.id === u.orderId);
        // When the order reached its current status, from its history.
        expired = o ? finished.has(o.status) && old(o.history?.[o.history.length - 1]?.at || o.createdAt) : old(u.keptAt || u.createdAt);
      } else if (u.requestId) {
        const r = d.quoteRequests.find((x) => x.id === u.requestId);
        expired = r ? r.status !== 'open' && old(r.createdAt) : old(u.createdAt);
      } else continue;
      if (expired) {
        fs.rm(path.join(store.UPLOAD_DIR, `${u.id}.${u.ext}`), { force: true }, () => {});
        delete d.uploads[u.id];
        // "Buy again" can put one file in several orders.
        for (const o of d.orders) for (const i of o.items) if (i.type === 'custom' && i.uploadId === u.id) i.fileDeleted = true;
        changed = true;
      }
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
setInterval(images.cleanSizes, 6 * 3600000).unref();
cleanOrphanModels();

setInterval(cleanOldUploads, 60000).unref();
cleanOldUploads();
setInterval(() => expireUnpaidOrders().catch((e) => console.error(e)), 5 * 60000).unref();
setInterval(() => backups.daily(settings().backups), 3600000).unref();
setInterval(() => sendCartReminders().catch((e) => console.error(e)), 10 * 60000).unref();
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

// Background jobs, so the tests can run them on demand.
// Forget rate-limit entries older than an hour, so the maps don't grow forever.
setInterval(() => {
  const old = Date.now() - 3600000;
  for (const [k, v] of formHits) if (!v.some((t) => t > old)) formHits.delete(k);
  for (const m of [cartEmails, codeTries]) for (const [k, v] of m) if (!v.some((x) => x.at > old)) m.delete(k);
  for (const [k, v] of attempts) if (!(v.until > Date.now()) && !(v.last > old)) attempts.delete(k);
}, 600000).unref();

app.locals.jobs = { markPaid, sendCartReminders, expireUnpaidOrders };

module.exports = app;
