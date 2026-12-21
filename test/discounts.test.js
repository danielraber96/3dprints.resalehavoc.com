'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { findDiscount } = require('../lib/discounts');
const { orderTotals } = require('../lib/quote');
const { DEFAULT_SETTINGS } = require('../lib/defaults');

const ymd = (offsetDays) => {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const row = (extra) => ({ code: 'X', type: 'percent', value: 10, minSubtotal: 0, startsOn: '', endsOn: '', maxUses: 0, enabled: true, ...extra });
const settingsWith = (...discounts) => ({ ...structuredClone(DEFAULT_SETTINGS), discounts });

test('discount code rules', () => {
  assert.deepStrictEqual(findDiscount(settingsWith(row()), [], '', 50), { discount: null });
  assert.strictEqual(findDiscount(settingsWith(row()), [], ' x ', 50).discount.code, 'X');
  assert.ok(findDiscount(settingsWith(row({ enabled: false })), [], 'X', 50).error);
  assert.match(findDiscount(settingsWith(row({ startsOn: ymd(2) })), [], 'X', 50).error, /active yet/);
  assert.match(findDiscount(settingsWith(row({ endsOn: ymd(-2) })), [], 'X', 50).error, /expired/);
  assert.ok(findDiscount(settingsWith(row({ startsOn: ymd(0), endsOn: ymd(0) })), [], 'X', 50).discount, 'valid on its only day');
  assert.match(findDiscount(settingsWith(row({ minSubtotal: 60 })), [], 'X', 50).error, /60\.00 or more/);
  const used = [{ status: 'New', totals: { discountCode: 'X' } }, { status: 'Cancelled', totals: { discountCode: 'X' } }];
  assert.match(findDiscount(settingsWith(row({ maxUses: 1 })), used, 'X', 50).error, /used up/);
  assert.ok(findDiscount(settingsWith(row({ maxUses: 2 })), used, 'X', 50).discount, 'cancelled orders give their use back');
});

test('discounts come off before the minimum order and tax, never below zero', () => {
  const s = structuredClone(DEFAULT_SETTINGS);
  s.pricing.taxRatePercent = 10;
  s.pricing.minimumOrderTotal = 0;
  const ship = 'pickup';
  let t = orderTotals(s, [40, 10], ship, { code: 'P', type: 'percent', value: 20 });
  assert.strictEqual(t.discount, 10);
  assert.strictEqual(t.tax, 4);
  assert.strictEqual(t.total, 44 + t.shipping);
  t = orderTotals(s, [3], ship, { code: 'A', type: 'amount', value: 5 });
  assert.strictEqual(t.discount, 3);
  assert.strictEqual(t.total, t.shipping);
  s.pricing.minimumOrderTotal = 15;
  t = orderTotals(s, [20], ship, { code: 'A', type: 'amount', value: 10 });
  assert.strictEqual(t.minimumAdjustment, 5);
});
