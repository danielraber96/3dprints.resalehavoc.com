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
// Stripe Tax codes: shipping, and nontaxable (gift cards are not taxed when sold).
const TAX_SHIPPING = 'txcd_92010001';
const TAX_NONE = 'txcd_00000000';

async function createCheckout(s, order, { successUrl, cancelUrl }) {
  const api = stripe(s);
  const currency = String(s.general.currencyCode || 'USD').toLowerCase();
  const t = order.totals;
  const autoTax = Boolean(t.taxByStripe);
  const line = (name, amount, description, taxCode) => ({
    quantity: 1,
    price_data: {
      currency,
      unit_amount: cents(amount),
      ...(autoTax ? { tax_behavior: 'exclusive' } : {}),
      product_data: { name: name.slice(0, 250), ...(description ? { description: description.slice(0, 500) } : {}), ...(autoTax && taxCode ? { tax_code: taxCode } : {}) },
    },
  });
  const lineItems = order.items.map((i) => line(`${i.quantity} × ${itemTitle(i)}`, i.lineTotal, itemDetail(i), i.type === 'giftcard' ? TAX_NONE : ''));
  if (t.minimumAdjustment) lineItems.push(line('Minimum order adjustment', t.minimumAdjustment));
  if (t.shipping) lineItems.push(line(t.shippingName, t.shipping, '', TAX_SHIPPING));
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
  // Stripe Tax needs to know where the order goes: the shipping address we
  // already have, or (for pickup and gift cards) a billing address asked for
  // on Stripe's page.
  let who = { customer_email: order.customer.email };
  if (autoTax) {
    const a = order.customer.shipTo;
    // Stripe wants a two-letter country code; other countries are asked for on its page.
    const cc = !a?.country || /^(US|USA|United States)$/i.test(a.country) ? 'US' : /^[A-Z]{2}$/i.test(a.country) ? a.country.toUpperCase() : '';
    const addr = a?.line1 && cc ? { line1: a.line1, line2: a.line2 || undefined, city: a.city, state: a.state, postal_code: a.zip, country: cc } : null;
    const c = await api.customers.create({
      email: order.customer.email,
      name: order.customer.name,
      ...(addr ? { address: addr, shipping: { name: order.customer.name, address: addr } } : {}),
      metadata,
    });
    who = { customer: c.id, customer_update: { address: 'auto', name: 'auto' }, automatic_tax: { enabled: true }, ...(addr ? {} : { billing_address_collection: 'required' }) };
  }
  return api.checkout.sessions.create({
    mode: 'payment',
    line_items: lineItems,
    ...(discounts ? { discounts } : {}),
    ...who,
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
