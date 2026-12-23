'use strict';

// Emails beyond orders: one reminder about an unfinished checkout, and the
// sign-up list for news and deals. Both honor the same unsubscribe list.

const crypto = require('crypto');

const norm = (e) => String(e || '').trim().toLowerCase();
const sign = (secret, what) => crypto.createHmac('sha256', secret).update(what).digest('hex').slice(0, 32);
function same(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// ---------- unsubscribe ----------

const unsubToken = (secret, email) => sign(secret, `unsub:${norm(email)}`);
const checkUnsub = (secret, email, t) => same(t, unsubToken(secret, email));
const unsubLink = (base, secret, email) => `${base}/unsubscribe?e=${encodeURIComponent(norm(email))}&t=${unsubToken(secret, email)}`;
const confirmToken = (secret, email) => sign(secret, `subscribe:${norm(email)}`);
const checkConfirm = (secret, email, t) => same(t, confirmToken(secret, email));
const optedOut = (d, email) => d.emailOptOuts.some((x) => x.email === norm(email));

// No more marketing email of any kind to this address. Order emails still go.
function unsubscribe(d, email) {
  const e = norm(email);
  const sub = d.subscribers.find((x) => x.email === e);
  if (sub) d.subscribers = d.subscribers.filter((x) => x !== sub);
  for (const r of d.cartReminders) if (r.email === e && !r.doneAt) r.doneAt = new Date().toISOString();
  if (!optedOut(d, e)) d.emailOptOuts.push({ email: e, at: new Date().toISOString() });
  return Boolean(sub);
}

// ---------- sign-up list ----------

// confirmed: the person clicked the link in a confirmation email. Only that
// lifts an earlier unsubscribe, so nobody else can sign them up again.
function subscribe(d, email, { name = '', source = 'footer', confirmed = false } = {}) {
  const e = norm(email);
  if (optedOut(d, e)) {
    if (!confirmed) return false;
    d.emailOptOuts = d.emailOptOuts.filter((x) => x.email !== e);
  }
  const had = d.subscribers.find((x) => x.email === e);
  if (had) {
    if (name && !had.name) had.name = name;
    return false;
  }
  d.subscribers.unshift({ email: e, name: String(name || '').slice(0, 200), source, createdAt: new Date().toISOString() });
  return true;
}

const csvCell = (v) => {
  const s = String(v ?? '');
  // A leading = + - @ would run as a formula in a spreadsheet.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
function subscribersCsv(d) {
  const rows = [['Email', 'Name', 'Signed up', 'Where'], ...d.subscribers.map((x) => [x.email, x.name, x.createdAt.slice(0, 10), x.source])];
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

// ---------- cart reminders ----------

const restoreToken = (secret, id) => sign(secret, `cart:${id}`);
const checkRestore = (secret, id, t) => same(t, restoreToken(secret, id));

// Saves (or updates) the cart someone is checking out with.
function rememberCart(d, { email, name, items }, newId) {
  const e = norm(email);
  if (optedOut(d, e)) return null;
  let r = d.cartReminders.find((x) => x.email === e && !x.sentAt && !x.doneAt);
  if (!r) {
    r = { id: newId(), email: e, createdAt: new Date().toISOString() };
    d.cartReminders.unshift(r);
  }
  r.name = String(name || '').slice(0, 200);
  r.items = items;
  r.updatedAt = new Date().toISOString();
  return r;
}

// Checking out finishes any open reminder for that address.
function cartOrdered(d, email, orderId) {
  const e = norm(email);
  for (const r of d.cartReminders) {
    if (r.email === e && !r.doneAt) { r.doneAt = new Date().toISOString(); r.orderId = orderId; }
  }
}

// Reminders to send now: quiet for `hours`, not sent, not finished, at most a
// week old (an old cart is not worth an email), and not opted out.
function due(d, hours, now = Date.now()) {
  const wait = Math.max(1, Number(hours) || 24) * 3600000;
  return d.cartReminders.filter((r) => !r.sentAt && !r.doneAt && r.items?.length
    && now - Date.parse(r.updatedAt) >= wait && now - Date.parse(r.updatedAt) < 7 * 86400000 && !optedOut(d, r.email));
}

// Forget carts after 30 days.
function tidy(d, now = Date.now()) {
  const before = d.cartReminders.length;
  d.cartReminders = d.cartReminders.filter((r) => now - Date.parse(r.updatedAt || r.createdAt) < 30 * 86400000);
  return before !== d.cartReminders.length;
}

module.exports = {
  norm, unsubToken, checkUnsub, unsubLink, optedOut, unsubscribe, confirmToken, checkConfirm,
  subscribe, subscribersCsv,
  restoreToken, checkRestore, rememberCart, cartOrdered, due, tidy,
};
