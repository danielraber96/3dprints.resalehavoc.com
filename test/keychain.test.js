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
    assert.ok(x <= k.maxTextWidthMm + 40 && y < 30, `${shape} size ${mf.sizeMm}`);
    assert.ok(Math.abs(z - (k.baseThicknessMm + k.textRaiseMm)) < 0.01, `${shape} height ${z}`);
  }
});
