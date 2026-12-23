'use strict';

// A tiny stand-in for the parts of the Stripe API the shop uses, so the
// payment flow can be tested without a Stripe account or network access.

const http = require('http');

function parseForm(body) {
  const out = {};
  for (const [k, v] of new URLSearchParams(body)) out[k] = v;
  return out;
}

function fakeStripe() {
  const sessions = new Map();
  const coupons = new Map();
  const refunds = [];
  const calls = [];
  let n = 0;
  const id = (p) => `${p}_test${++n}`;

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const f = parseForm(body);
      const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      const url = req.url.split('?')[0];
      calls.push({ method: req.method, url, form: f });
      let m;
      if (req.method === 'POST' && url === '/v1/coupons') {
        const c = { id: id('coupon'), object: 'coupon', amount_off: Number(f.amount_off), currency: f.currency };
        coupons.set(c.id, c);
        return send(200, c);
      }
      if (req.method === 'POST' && url === '/v1/customers') {
        return send(200, { id: id('cus'), object: 'customer', email: f.email, name: f.name, address: { postal_code: f['address[postal_code]'] || null } });
      }
      if (req.method === 'POST' && url === '/v1/checkout/sessions') {
        let total = 0;
        for (let i = 0; f[`line_items[${i}][quantity]`]; i++) total += Number(f[`line_items[${i}][price_data][unit_amount]`]) * Number(f[`line_items[${i}][quantity]`]);
        const coupon = coupons.get(f['discounts[0][coupon]']);
        if (coupon) total -= coupon.amount_off;
        // Stripe Tax stand-in: a flat 8% on whatever is paid by card.
        const tax = f['automatic_tax[enabled]'] === 'true' ? Math.round(total * 0.08) : 0;
        total += tax;
        const s = {
          total_details: { amount_tax: tax, amount_discount: coupon ? coupon.amount_off : 0 },
          customer: f.customer || null,
          automatic_tax: { enabled: f['automatic_tax[enabled]'] === 'true' },
          id: id('cs'), object: 'checkout.session', status: 'open', payment_status: 'unpaid', amount_total: total,
          currency: f.currency || 'usd', url: '', metadata: { orderId: f['metadata[orderId]'], orderNumber: f['metadata[orderNumber]'] },
          customer_email: f.customer_email, success_url: f.success_url, cancel_url: f.cancel_url, expires_at: Number(f.expires_at), payment_intent: null,
          line_items_form: Object.fromEntries(Object.entries(f).filter(([k]) => k.startsWith('line_items'))),
        };
        s.url = `https://checkout.stripe.test/pay/${s.id}`;
        sessions.set(s.id, s);
        return send(200, s);
      }
      if ((m = url.match(/^\/v1\/checkout\/sessions\/([^/]+)$/)) && req.method === 'GET') {
        const s = sessions.get(m[1]);
        return s ? send(200, s) : send(404, { error: { type: 'invalid_request_error', message: 'No such session' } });
      }
      if ((m = url.match(/^\/v1\/checkout\/sessions\/([^/]+)\/expire$/)) && req.method === 'POST') {
        const s = sessions.get(m[1]);
        if (!s || s.status !== 'open') return send(400, { error: { type: 'invalid_request_error', message: 'Session is not open' } });
        s.status = 'expired';
        return send(200, s);
      }
      if (req.method === 'POST' && url === '/v1/refunds') {
        const r = { id: id('re'), object: 'refund', payment_intent: f.payment_intent, amount: f.amount ? Number(f.amount) : null, status: 'succeeded' };
        refunds.push(r);
        return send(200, r);
      }
      send(404, { error: { type: 'invalid_request_error', message: `Unknown ${req.method} ${url}` } });
    });
  });

  return {
    server,
    sessions,
    refunds,
    calls,
    // What Stripe does when the customer pays on its page.
    pay(sessionId) {
      const s = sessions.get(sessionId);
      Object.assign(s, { status: 'complete', payment_status: 'paid', payment_intent: id('pi') });
      return s;
    },
    listen: () => new Promise((r) => server.listen(0, '127.0.0.1', () => r(`127.0.0.1:${server.address().port}`))),
    close: () => new Promise((r) => server.close(r)),
  };
}

module.exports = { fakeStripe };
