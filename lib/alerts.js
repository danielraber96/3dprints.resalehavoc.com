'use strict';

// Phone alerts through ntfy (https://ntfy.sh): a free app for iPhone and
// Android that shows a notification whenever something is posted to a
// "topic". The topic name works like a password, so it is long and random.
// Alerts carry only order numbers and amounts, never customer details,
// because the ntfy server sees them.

const crypto = require('crypto');

const newTopic = () => `shop-${crypto.randomBytes(9).toString('hex')}`;
const ready = (a) => Boolean(a?.enabled && /^[\w-]{8,64}$/.test(a.topic || ''));

function server(a) {
  const url = String(a.server || '').trim().replace(/\/+$/, '');
  return /^https?:\/\/[^\s/]+/.test(url) ? url : 'https://ntfy.sh';
}

// title and message are plain text. click: a link to open (the admin).
async function send(a, { title, message, tags = [], click = '', priority = 3 }) {
  if (!ready(a)) return false;
  const ascii = (s) => String(s).replace(/[^\x20-\x7e]/g, '').slice(0, 200);
  const res = await fetch(`${server(a)}/${encodeURIComponent(a.topic)}`, {
    method: 'POST',
    headers: {
      // Header values must be plain ASCII; emoji go in Tags (ntfy shows them).
      Title: ascii(title),
      Tags: tags.join(','),
      Priority: String(priority),
      ...(click ? { Click: ascii(click) } : {}),
    },
    body: String(message).slice(0, 2000),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`ntfy answered ${res.status}`);
  return true;
}

module.exports = { newTopic, ready, send, server };
