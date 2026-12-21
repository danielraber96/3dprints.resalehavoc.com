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

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';

const db = store.load();
const settings = () => store.get().settings;

const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY) app.set('trust proxy', process.env.TRUST_PROXY);

app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'same-origin');
  res.set('X-Frame-Options', 'SAMEORIGIN');
  next();
});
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
  return s;
}

function assertOpen() {
  if (settings().general.maintenanceMode) throw new HttpError(503, settings().general.maintenanceMessage);
}

function isLoopback(req) {
  const a = req.socket.remoteAddress || '';
  return (a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1') && !req.headers['x-forwarded-for'];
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

app.post(
  '/api/cart/price',
  wrap(async (req, res) => {
    const { priced, problems } = await priceItems(req.body.items);
    const totals = orderTotals(settings(), priced.map((i) => i.lineTotal), req.body.shippingId);
    res.json({ items: priced, problems, totals, shippingOptions: shippingOptions(settings()) });
  })
);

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
    const totals = orderTotals(s, priced.map((i) => i.lineTotal), req.body.shippingId);

    const d = store.get();
    d.orderCounter += 1;
    const order = {
      id: store.newId(10),
      number: `${s.checkout.orderNumberPrefix}${d.orderCounter}`,
      createdAt: new Date().toISOString(),
      status: s.orders.defaultStatus,
      customer,
      items: priced.map((i) => (i.type === 'keychain' ? { ...i, dims: keychain.dimsFrom(s.keychains, i) } : i)),
      totals,
      notes: s.store.allowOrderNotes ? String(req.body.notes || '').slice(0, 4000) : '',
      adminNotes: '',
      history: [{ at: new Date().toISOString(), status: s.orders.defaultStatus }],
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
    mailer.sendOrderEmails(s, order).catch((e) => console.error('Email failed:', e.message));
    res.json({ number: order.number, totals, message: s.checkout.thankYouMessage, paymentInstructions: s.checkout.paymentInstructions });
  })
);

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

app.get('/api/admin/orders', (req, res) => res.json(store.get().orders));

app.put('/api/admin/orders/:id', (req, res) => {
  const d = store.get();
  const o = d.orders.find((x) => x.id === req.params.id);
  if (!o) return res.status(404).json({ error: 'Order not found.' });
  if (req.body.status && req.body.status !== o.status) {
    if (!settings().orders.statuses.includes(req.body.status)) return res.status(400).json({ error: 'Unknown status.' });
    o.status = req.body.status;
    o.history.push({ at: new Date().toISOString(), status: o.status });
  }
  if (typeof req.body.adminNotes === 'string') o.adminNotes = req.body.adminNotes.slice(0, 10000);
  store.save();
  res.json(o);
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
