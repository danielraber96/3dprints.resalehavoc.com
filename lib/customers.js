'use strict';

// Customer accounts: the login cookie and the signed links in emails.
// Kept apart from the admin login, which has its own cookie.

const crypto = require('crypto');

const COOKIE = 'shop_customer';
const DAYS = 60;

const hmac = (secret, text) => crypto.createHmac('sha256', secret).update(text).digest('base64url');
const same = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

function readCookie(req) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === COOKIE) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return '';
}

// The signed-in customer, or null. The cookie names the account and its
// session version, so changing the password signs out everywhere else.
function current(req, secret, customers) {
  const [id, ver, exp, sig] = readCookie(req).split('.');
  if (!sig || Number(exp) < Date.now() || !same(sig, hmac(secret, `cust:${id}.${ver}.${exp}`))) return null;
  const c = customers.find((x) => x.id === id);
  return c && String(c.sessionVersion) === ver ? c : null;
}

function signIn(req, res, secret, c) {
  const exp = Date.now() + DAYS * 86400000;
  const value = `${c.id}.${c.sessionVersion}.${exp}`;
  res.cookie(COOKIE, `${value}.${hmac(secret, `cust:${value}`)}`, {
    httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: DAYS * 86400000, path: '/',
  });
}

function signOut(req, res) {
  res.clearCookie(COOKIE, { httpOnly: true, sameSite: 'lax', secure: req.secure, path: '/' });
}

// Links in emails: what they are for, whose, until when. A reset link stops
// working once the password changes; a confirm link only for that email.
function makeToken(secret, purpose, c, hours) {
  const exp = Date.now() + hours * 3600000;
  const bind = purpose === 'reset' ? c.passwordHash : c.email.toLowerCase();
  return `${c.id}.${exp}.${hmac(secret, `${purpose}:${c.id}.${exp}.${bind}`)}`;
}

function readToken(secret, purpose, token, customers) {
  const [id, exp, sig] = String(token || '').split('.');
  if (!sig || Number(exp) < Date.now()) return null;
  const c = customers.find((x) => x.id === id);
  if (!c) return null;
  const bind = purpose === 'reset' ? c.passwordHash : c.email.toLowerCase();
  return same(sig, hmac(secret, `${purpose}:${id}.${exp}.${bind}`)) ? c : null;
}

function passwordProblem(pw) {
  pw = String(pw || '');
  if (pw.length < 8) return 'Use a password of at least 8 characters.';
  if (pw.length > 200) return 'That password is too long.';
  return '';
}

const findByEmail = (customers, email) => customers.find((c) => c.email.toLowerCase() === String(email || '').trim().toLowerCase());

module.exports = { current, signIn, signOut, makeToken, readToken, passwordProblem, findByEmail, COOKIE };
