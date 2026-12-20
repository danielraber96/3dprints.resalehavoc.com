'use strict';

const test = require('node:test');
const assert = require('node:assert');
const keychain = require('../lib/keychain');
const { analyze } = require('../lib/mesh');
const { DEFAULT_SETTINGS } = require('../lib/defaults');

const k = { ...DEFAULT_SETTINGS.keychains, blockedWords: 'badword' };

test('cleans a design and falls back to allowed options', () => {
  const d = keychain.cleanDesign(k, { text: '  Daniel   R ', font: 'nope', shape: 'nope', baseColor: 'Plaid', textColor: 'Red' });
  assert.strictEqual(d.text, 'Daniel R');
  assert.strictEqual(d.font, 'fredoka');
  assert.strictEqual(d.shape, 'outline');
  assert.strictEqual(d.baseColor, 'Black');
  assert.strictEqual(d.textColor, 'Red');
});

test('rejects empty, too long, unprintable and blocked text', () => {
  for (const text of ['', '   ', 'x'.repeat(k.maxCharacters + 1), 'Ж', 'my BadWord']) {
    assert.throws(() => keychain.cleanDesign(k, { text }), keychain.DesignError, text);
  }
});

test('prices letters over the included count and the two-color fee', () => {
  const one = keychain.cleanDesign(k, { text: 'Mia', baseColor: 'Black', textColor: 'Black' });
  assert.strictEqual(keychain.unitPrice(k, one), k.basePrice);
  const long = keychain.cleanDesign(k, { text: 'Alexandra Jo', baseColor: 'Black', textColor: 'White' });
  // 11 letters (space not counted), 5 over the 6 included
  assert.ok(Math.abs(keychain.unitPrice(k, long) - (k.basePrice + 5 * k.pricePerExtraCharacter + k.twoColorFee)) < 1e-9);
});

test('makes print files that read back as solid parts', async () => {
  for (const shape of ['outline', 'tag', 'pill']) {
    const d = keychain.cleanDesign(k, { text: 'Hello World', shape, font: 'pacifico' });
    const mf = analyze(await keychain.make3mf(k, d), '3mf', 'mm');
    const stl = analyze(await keychain.makeStl(k, d), 'stl', 'mm');
    assert.ok(mf.volumeMm3 > 500, `${shape} volume ${mf.volumeMm3}`);
    assert.ok(Math.abs(mf.volumeMm3 - stl.volumeMm3) / stl.volumeMm3 < 0.001, 'STL and 3MF match');
    // Both parts face outwards: if one were inside out, the total would be
    // their difference rather than their sum.
    const base = analyze(await keychain.makeStl(k, d, 'base'), 'stl', 'mm').volumeMm3;
    const letters = analyze(await keychain.makeStl(k, d, 'letters'), 'stl', 'mm').volumeMm3;
    assert.ok(Math.abs(base + letters - stl.volumeMm3) / stl.volumeMm3 < 0.001, `${shape} parts ${base} + ${letters} vs ${stl.volumeMm3}`);
    const [x, y, z] = mf.sizeMm;
    assert.ok(x <= d.maxTextWidthMm + 40 && y < 30, `${shape} size ${mf.sizeMm}`);
    assert.ok(Math.abs(z - (k.baseThicknessMm + k.textRaiseMm)) < 0.01, `${shape} height ${z}`);
  }
});

test('sizes: presets, custom heights and their prices', async () => {
  const pick = (raw) => keychain.cleanDesign(k, { text: 'Sam', baseColor: 'Black', textColor: 'Black', ...raw });
  const medium = pick({});
  assert.strictEqual(medium.size, 'medium');
  const large = pick({ size: 'large' });
  assert.strictEqual(large.letterHeightMm, 14);
  assert.strictEqual(keychain.unitPrice(k, large), k.basePrice + 2);
  assert.strictEqual(pick({ size: 'nope' }).size, 'medium');

  const custom = pick({ size: 'custom', letterHeightMm: 20.2 });
  assert.strictEqual(custom.letterHeightMm, 20);
  assert.strictEqual(custom.maxTextWidthMm, 160); // same proportion as medium (80 / 10)
  assert.ok(Math.abs(keychain.unitPrice(k, custom) - (k.basePrice + 10 * k.customPricePerExtraMm)) < 1e-9);
  assert.throws(() => pick({ size: 'custom', letterHeightMm: 99 }), keychain.DesignError);
  assert.throws(() => pick({ size: 'custom', letterHeightMm: 'big' }), keychain.DesignError);
  // With custom sizes turned off, a custom request gets the default size.
  assert.strictEqual(keychain.cleanDesign({ ...k, allowCustomSize: false }, { text: 'Sam', size: 'custom', letterHeightMm: 12 }).size, 'medium');

  // Bigger letters give a bigger keychain.
  const sizeOf = async (d) => analyze(await keychain.makeStl(k, d), 'stl', 'mm').sizeMm;
  const [sy, ly] = [(await sizeOf(pick({ size: 'small' })))[1], (await sizeOf(large))[1]];
  assert.ok(ly > sy * 1.3, `small ${sy} vs large ${ly}`);

  // Sizes saved with an order win over later settings changes.
  const saved = { ...large, dims: keychain.dimsFrom(k, large) };
  const changed = { ...k, sizes: k.sizes.map((z) => (z.id === 'large' ? { ...z, letterHeightMm: 30 } : z)) };
  assert.deepStrictEqual(await sizeOf(saved), (await analyze(await keychain.makeStl(changed, saved), 'stl', 'mm')).sizeMm);
});
