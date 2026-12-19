'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { quotePart, orderTotals, fitsBuildVolume } = require('../lib/quote');
const { DEFAULT_SETTINGS } = require('../lib/defaults');

const cube20 = { volumeMm3: 8000, areaMm2: 2400, sizeMm: [20, 20, 20] };
const S = () => structuredClone(DEFAULT_SETTINGS);

test('more infill costs more', () => {
  const light = quotePart(S(), cube20, { infillPercent: 10 });
  const solid = quotePart(S(), cube20, { infillPercent: 100 });
  assert.ok(solid.estimate.grams > light.estimate.grams);
  assert.ok(solid.lineTotal >= light.lineTotal);
});

test('solid infill weighs volume × density plus waste', () => {
  const s = S();
  s.printer.wasteFactorPercent = 0;
  const q = quotePart(s, cube20, { infillPercent: 100, materialId: 'pla' });
  assert.strictEqual(q.estimate.grams, Math.round(8 * 1.24 * 10) / 10);
});

test('quantity discounts apply', () => {
  const s = S();
  s.pricing.minimumPricePerPart = 0;
  const one = quotePart(s, cube20, { quantity: 1 });
  const ten = quotePart(s, cube20, { quantity: 10 });
  assert.strictEqual(ten.breakdown.discountPercent, 10);
  assert.ok(ten.lineTotal < (one.lineTotal - s.pricing.setupFeePerLine) * 10 + s.pricing.setupFeePerLine);
});

test('rush and supports raise the price', () => {
  const s = S();
  s.pricing.minimumPricePerPart = 0;
  const base = quotePart(s, { ...cube20, volumeMm3: 200000, areaMm2: 20000 }, {});
  const rush = quotePart(s, { ...cube20, volumeMm3: 200000, areaMm2: 20000 }, { rush: true, supports: true });
  assert.ok(rush.lineTotal > base.lineTotal);
});

test('minimum price per part is enforced', () => {
  const q = quotePart(S(), { volumeMm3: 1, areaMm2: 6, sizeMm: [1, 1, 1] }, {});
  assert.ok(q.breakdown.unitPrice >= DEFAULT_SETTINGS.pricing.minimumPricePerPart);
});

test('disabled materials cannot be chosen', () => {
  const q = quotePart(S(), cube20, { materialId: 'abs' });
  assert.strictEqual(q.options.materialId, 'pla');
});

test('build volume check, with and without rotation', () => {
  const p = { buildVolumeXmm: 200, buildVolumeYmm: 100, buildVolumeZmm: 100, allowRotationToFit: true };
  assert.ok(fitsBuildVolume([100, 200, 50], p));
  assert.ok(!fitsBuildVolume([100, 200, 50], { ...p, allowRotationToFit: false }));
  assert.ok(!fitsBuildVolume([300, 10, 10], p));
});

test('order totals: minimum order, free shipping, tax', () => {
  const s = S();
  s.pricing.taxRatePercent = 10;
  const small = orderTotals(s, [4], 'standard');
  assert.strictEqual(small.minimumAdjustment, 6);
  assert.strictEqual(small.shipping, 6.95);
  assert.strictEqual(small.tax, 1);
  const big = orderTotals(s, [100], 'standard');
  assert.strictEqual(big.shipping, 0);
  assert.strictEqual(big.total, 110);
});
