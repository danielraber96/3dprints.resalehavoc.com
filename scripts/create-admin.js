'use strict';

// Creates the admin account, or resets its username and password.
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
  if (db.admin) console.log(`An admin account (${db.admin.username}) exists. This will replace its username and password.`);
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
  db.admin = { username, passwordHash: await bcrypt.hash(password, 12), sessionVersion: (db.admin?.sessionVersion || 0) + 1 };
  store.save();
  console.log(`Admin account "${username}" saved. Restart the site if it is running, then log in at /admin.`);
})();
