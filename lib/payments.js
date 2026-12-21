'use strict';

// Card payments through Stripe Checkout. Customers pay on Stripe's own page;
// card details never reach this server.

const Stripe = require('stripe');

const clients = new Map();
function client(secretKey) {
  if (!clients.has(secretKey)) {
    // STRIPE_API_HOST lets the tests talk to a local stand-in for Stripe.
    const host = process.env.STRIPE_API_HOST;
    const options = host
      ? { host: host.split(':')[0], port: Number(host.split(':')[1]) || 80, protocol: 'http', maxNetworkRetries: 0 }
      : { maxNetworkRetries: 2 };
    clients.set(secretKey, new Stripe(secretKey, options));
  }
  return clients.get(secretKey);
}

const enabled = (s) => Boolean(s.payments.stripeEnabled && s.payments.stripeSecretKey);
const stripe = (s) => client(s.payments.stripeSecretKey);
const cents = (v) => Math.round(Number(v) * 100);
const isTestKey = (s) => /^(sk|rk)_test_/.test(s.payments.stripeSecretKey);

function itemTitle(i) {
  if (i.type === 'giftcard') return `Gift card${i.recipientName ? ` for ${i.recipientName}` : ''}`;
  if (i.type === 'product') return `${i.name}${i.color ? ` (${i.color})` : ''}`;
  if (i.type === 'keychain') return `Custom keychain "${i.text}"`;
  return `Custom print: ${i.fileName}`;
}

function itemDetail(i) {
  if (i.type === 'giftcard') return [`${i.amount.toFixed(2)} value`, i.recipientEmail ? `emailed to ${i.recipientEmail}` : 'emailed to you'].join(', ');
  if (i.type === 'keychain') return [i.sizeName, i.fontName, i.shapeName, `${i.baseColor} base`, `${i.textColor} letters`].filter(Boolean).join(', ');
  if (i.type === 'custom') return [i.options.materialName, i.options.color, i.options.infillLabel, i.options.layerLabel, i.options.finishName].filter(Boolean).join(', ');
  return '';
}

// Starts a Stripe Checkout session for an order. Each order line is one
// Stripe line (quantity 1, line total) so Stripe's total matches ours to the
// cent; a discount becomes a one-off coupon for its exact amount.
async function createCheckout(s, order, { successUrl, cancelUrl }) {
  const api = stripe(s);
  const currency = String(s.general.currencyCode || 'USD').toLowerCase();
  const line = (name, amount, description) => ({
    quantity: 1,
    price_data: { currency, unit_amount: cents(amount), product_data: { name: name.slice(0, 250), ...(description ? { description: description.slice(0, 500) } : {}) } },
  });
  const t = order.totals;
  const lineItems = order.items.map((i) => line(`${i.quantity} × ${itemTitle(i)}`, i.lineTotal, itemDetail(i)));
  if (t.minimumAdjustment) lineItems.push(line('Minimum order adjustment', t.minimumAdjustment));
  if (t.shipping) lineItems.push(line(t.shippingName, t.shipping));
  if (t.tax) lineItems.push(line(`Tax (${s.pricing.taxRatePercent}%)`, t.tax));

  // Stripe takes one coupon per payment: the discount code and the gift card together.
  const off = (t.discount || 0) + (t.giftCard || 0);
  let discounts;
  if (off > 0) {
    const name = [t.discount > 0 ? `Code ${t.discountCode}` : '', t.giftCard > 0 ? 'Gift card' : ''].filter(Boolean).join(' + ');
    const coupon = await api.coupons.create({ amount_off: cents(off), currency, duration: 'once', name: name.slice(0, 40), max_redemptions: 1 });
    discounts = [{ coupon: coupon.id }];
  }
  const minutes = Math.min(1440, Math.max(30, Number(s.payments.unpaidOrderExpiryMinutes) || 60));
  const metadata = { orderId: order.id, orderNumber: order.number };
  return api.checkout.sessions.create({
    mode: 'payment',
    line_items: lineItems,
    ...(discounts ? { discounts } : {}),
    customer_email: order.customer.email,
    client_reference_id: order.id,
    metadata,
    payment_intent_data: { metadata, description: `${s.general.siteName} order ${order.number}` },
    success_url: successUrl,
    cancel_url: cancelUrl,
    expires_at: Math.floor(Date.now() / 1000) + minutes * 60,
  });
}

const getSession = (s, id) => stripe(s).checkout.sessions.retrieve(id);

async function expireSession(s, id) {
  try { await stripe(s).checkout.sessions.expire(id); } catch { /* already finished or expired */ }
}

async function refund(s, paymentIntent, amount) {
  return stripe(s).refunds.create({ payment_intent: paymentIntent, ...(amount ? { amount: cents(amount) } : {}) });
}

// Checks a webhook's signature and returns the event, or throws.
function webhookEvent(s, rawBody, signature) {
  return stripe(s).webhooks.constructEvent(rawBody, signature, s.payments.stripeWebhookSecret);
}

function dashboardUrl(s, paymentIntent) {
  return paymentIntent ? `https://dashboard.stripe.com/${isTestKey(s) ? 'test/' : ''}payments/${encodeURIComponent(paymentIntent)}` : '';
}

module.exports = { enabled, createCheckout, getSession, expireSession, refund, webhookEvent, dashboardUrl, itemTitle, itemDetail, isTestKey, cents };
