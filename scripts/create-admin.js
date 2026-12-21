'use strict';

// Adds an admin user, or sets a new password for an existing one.
// Usage: npm run create-admin

const readline = require('readline');
const bcrypt = require('bcryptjs');
const store = require('../lib/store');

function ask(rl, question, hidden = false) {
  return new Promise((resolve) => {
    if (!hidden) return rl.question(question, resolve);
    const out = rl.output;
    rl.output = { write: (s) => (s === question ? out.write(s) : null) };
    rl.question(question, (answer) => {
      rl.output = out;
      out.write('\n');
      resolve(answer);
    });
  });
}

(async () => {
  const db = store.load();
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  if (db.admins.length) console.log(`Admin users: ${db.admins.map((a) => a.username).join(', ')}`);
  console.log('Type a new username to add a user, or an existing one to set a new password for it.');
  const username = (await ask(rl, 'Admin username: ')).trim();
  if (!/^[\w.@-]{3,64}$/.test(username)) {
    console.error('Use 3 to 64 letters, numbers or . _ @ -');
    process.exit(1);
  }
  const password = await ask(rl, 'Password (10+ characters): ', true);
  if (password.length < 10) {
    console.error('The password must be at least 10 characters.');
    process.exit(1);
  }
  const again = await ask(rl, 'Repeat password: ', true);
  rl.close();
  if (password !== again) {
    console.error('The passwords do not match.');
    process.exit(1);
  }
  const passwordHash = await bcrypt.hash(password, 12);
  const existing = db.admins.find((a) => a.username.toLowerCase() === username.toLowerCase());
  if (existing) {
    existing.passwordHash = passwordHash;
    existing.sessionVersion += 1;
    // Locked out usually means the phone is gone too: turn two-step off.
    if (existing.totp) {
      delete existing.totp;
      console.log('Two-step login was turned off for this user. Turn it on again under Account & users.');
    }
  } else {
    db.admins.push({ id: store.newId(8), username, passwordHash, sessionVersion: 1, createdAt: new Date().toISOString() });
  }
  store.save();
  console.log(`${existing ? 'New password set for' : 'Added admin user'} "${username}". If the site is running, stop it (Ctrl+C) and start it again, then log in at /admin.`);
})();
