'use strict';

// Two-step login, recovery codes, and blocking changes sent from other sites.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const bcrypt = require('bcryptjs');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shop-sec-'));
process.env.DATA_DIR = dataDir;
const store = require('../lib/store');
const totp = require('../lib/totp');

let base;
let server;
let cookie = '';
async function req(method, url, body, headers = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const set = res.headers.getSetCookie?.() || [];
  if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, headers: res.headers };
}

test.before(async () => {
  store.get().admins.push({ id: 'a1', username: 'boss', passwordHash: bcrypt.hashSync('secret-pass-123', 4), sessionVersion: 1, createdAt: new Date().toISOString() });
  store.get().admins.push({ id: 'a2', username: 'helper', passwordHash: bcrypt.hashSync('secret-pass-456', 4), sessionVersion: 1, createdAt: new Date().toISOString() });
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

test('TOTP matches the RFC 6238 test values and refuses reuse', () => {
  const secret = totp.base32Encode(Buffer.from('12345678901234567890'));
  assert.strictEqual(totp.codeAt(secret, 1), '287082');
  assert.strictEqual(totp.codeAt(secret, Math.floor(1111111109 / 30)), '081804');
  const now = 1111111109 * 1000;
  const step = totp.verify(secret, '081804', -1, now);
  assert.ok(step > 0);
  assert.strictEqual(totp.verify(secret, '081804', step, now), -1, 'used once only');
  assert.strictEqual(totp.verify(secret, '000000', -1, now), -1);
  assert.strictEqual(totp.verify(secret, 'abc', -1, now), -1);
});

test('changes from another website are blocked', async () => {
  const evil = await req('POST', '/api/admin/login', { username: 'boss', password: 'secret-pass-123' }, { Origin: 'https://evil.example' });
  assert.strictEqual(evil.status, 403);
  const cross = await req('POST', '/api/cart/price', { items: [] }, { 'Sec-Fetch-Site': 'cross-site' });
  assert.strictEqual(cross.status, 403);
  const same = await req('POST', '/api/cart/price', { items: [] }, { Origin: base, 'Sec-Fetch-Site': 'same-origin' });
  assert.notStrictEqual(same.status, 403);
  const page = await req('GET', '/');
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'self'/);
});

test('two-step login: turn on, log in with a code or a recovery code, turn off', async () => {
  assert.strictEqual((await req('POST', '/api/admin/login', { username: 'boss', password: 'secret-pass-123' })).json.ok, true);
  assert.strictEqual((await req('POST', '/api/admin/2fa/start', { currentPassword: 'wrong' })).status, 400);
  const start = await req('POST', '/api/admin/2fa/start', { currentPassword: 'secret-pass-123' });
  assert.match(start.json.qrSvg, /^<svg/);
  assert.strictEqual((await req('POST', '/api/admin/2fa/enable', { code: '000000' })).status, 400);
  const on = await req('POST', '/api/admin/2fa/enable', { code: totp.codeAt(start.json.secret, totp.stepNow()) });
  assert.strictEqual(on.json.recoveryCodes.length, 8);
  const saved = store.get().admins[0].totp;
  assert.ok(!JSON.stringify(saved.recovery).includes(on.json.recoveryCodes[0]), 'only hashes stored');
  const users = await req('GET', '/api/admin/users');
  assert.strictEqual(users.json.find((u) => u.username === 'boss').twoStep, true);
  assert.ok(!JSON.stringify(users.json).includes(start.json.secret));

  await req('POST', '/api/admin/logout');
  let r = await req('POST', '/api/admin/login', { username: 'boss', password: 'secret-pass-123' });
  assert.deepStrictEqual(r.json, { needCode: true });
  assert.strictEqual((await req('GET', '/api/admin/orders')).status, 401, 'password alone is not enough');
  assert.strictEqual((await req('POST', '/api/admin/login/code', { code: '123456' })).status, 401);
  // A code from the next time step (the one used to turn it on is spent).
  r = await req('POST', '/api/admin/login/code', { code: totp.codeAt(start.json.secret, totp.stepNow() + 1) });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.strictEqual((await req('GET', '/api/admin/orders')).status, 200);

  await req('POST', '/api/admin/logout');
  await req('POST', '/api/admin/login', { username: 'boss', password: 'secret-pass-123' });
  r = await req('POST', '/api/admin/login/code', { code: on.json.recoveryCodes[3].toLowerCase() });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.recoveryLeft, 7);
  await req('POST', '/api/admin/logout');
  await req('POST', '/api/admin/login', { username: 'boss', password: 'secret-pass-123' });
  assert.strictEqual((await req('POST', '/api/admin/login/code', { code: on.json.recoveryCodes[3] })).status, 401, 'recovery code works once');

  // Another admin can turn it off for a user who lost their phone.
  await req('POST', '/api/admin/logout');
  await req('POST', '/api/admin/login', { username: 'helper', password: 'secret-pass-456' });
  assert.strictEqual((await req('POST', '/api/admin/users/a1/2fa-off')).status, 200);
  await req('POST', '/api/admin/logout');
  assert.strictEqual((await req('POST', '/api/admin/login', { username: 'boss', password: 'secret-pass-123' })).json.ok, true);
});
