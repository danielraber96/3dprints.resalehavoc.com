'use strict';

// Discount codes, set under Settings > Discount codes.

const normal = (code) => String(code || '').trim().toUpperCase();

// Today on this computer's clock, as YYYY-MM-DD, so a code ending on the
// 31st works until midnight local time.
function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Orders that used a code and still count (not cancelled).
function usesOf(orders, code, cancelledStatus) {
  return orders.filter((o) => normal(o.totals?.discountCode) === code && o.status !== cancelledStatus).length;
}

// Returns { discount } for a code that can be used on this subtotal, or
// { error } saying why not. An empty code is no discount and no error.
function findDiscount(settings, orders, rawCode, subtotal) {
  const code = normal(rawCode);
  if (!code) return { discount: null };
  const row = (settings.discounts || []).find((d) => d.enabled && normal(d.code) === code);
  if (!row) return { error: `The code ${code} isn't valid.` };
  const now = today();
  if (row.startsOn && now < row.startsOn) return { error: `The code ${code} isn't active yet.` };
  if (row.endsOn && now > row.endsOn) return { error: `The code ${code} has expired.` };
  if (row.maxUses > 0 && usesOf(orders, code, settings.orders.cancelledStatus) >= row.maxUses) return { error: `The code ${code} has been used up.` };
  if (row.minSubtotal > 0 && subtotal < row.minSubtotal) {
    return { error: `The code ${code} needs an order of ${settings.general.currencySymbol}${Number(row.minSubtotal).toFixed(2)} or more.` };
  }
  return { discount: { code, type: row.type === 'amount' ? 'amount' : 'percent', value: Number(row.value) || 0 } };
}

module.exports = { findDiscount, usesOf, normal };
