'use strict';

// Gift cards: bought in the shop (the code is emailed once the order is
// paid) or made by you in the admin. A card's balance pays for any part of
// an order, including shipping and tax.

const crypto = require('crypto');

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O or 1/I
const normal = (code) => String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

function newCode(existing) {
  for (;;) {
    const bytes = crypto.randomBytes(12);
    const raw = [...bytes].map((b) => ALPHABET[b % 32]).join('');
    const code = `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
    if (!existing.some((c) => c.code === code)) return code;
  }
}

const find = (d, code) => (normal(code) ? d.giftCards.find((c) => normal(c.code) === normal(code)) : null);

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// { card } that can pay something now, or { error }.
function usable(d, code) {
  if (!normal(code)) return {};
  const card = find(d, code);
  if (!card || card.disabled) return { error: 'That gift card code is not valid.' };
  if (card.expiresOn && today() > card.expiresOn) return { error: 'That gift card has expired.' };
  if (!(card.balance > 0.004)) return { error: 'That gift card has no balance left.' };
  return { card };
}

const round = (v) => Math.round(v * 100) / 100;

// Takes the order's gift card amount off the card.
function hold(card, order, amount) {
  card.balance = round(card.balance - amount);
  card.uses.push({ orderId: order.id, orderNumber: order.number, amount, at: new Date().toISOString() });
}

// Puts it back, if the order is cancelled.
function release(d, order) {
  if (!order.totals?.giftCardCode) return;
  const card = find(d, order.totals.giftCardCode);
  if (!card) return;
  const use = card.uses.find((u) => u.orderId === order.id && !u.released);
  if (!use) return;
  card.balance = round(card.balance + use.amount);
  use.released = true;
}

function create(d, { amount, recipientName = '', recipientEmail = '', fromName = '', message = '', orderId = '', source = 'admin', validMonths = 0 }) {
  const now = new Date();
  let expiresOn = '';
  if (validMonths > 0) {
    const e = new Date(now);
    e.setMonth(e.getMonth() + Number(validMonths));
    expiresOn = e.toISOString().slice(0, 10);
  }
  const card = {
    code: newCode(d.giftCards), initial: round(amount), balance: round(amount), createdAt: now.toISOString(), expiresOn,
    source, orderId, recipientName, recipientEmail, fromName, message, disabled: false, uses: [], sentAt: null,
  };
  d.giftCards.unshift(card);
  return card;
}

module.exports = { newCode, find, usable, hold, release, create, normal };
