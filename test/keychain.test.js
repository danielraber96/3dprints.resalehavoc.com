'use strict';

const test = require('node:test');
const assert = require('node:assert');
const keychain = require('../lib/keychain');
const { analyze } = require('../lib/mesh');
const { DEFAULT_SETTINGS } = require('../lib/defaults');

const k = { ...DEFAULT_SETTINGS.keychains, blockedWords: 'badword' };
const clean = (raw) => keychain.cleanDesign(k, raw);
const sizeOf = async (design, settings = k) => analyze(await keychain.makeStl(settings, design), 'stl', 'mm').sizeMm;

test('cleans a design and falls back to allowed options', async () => {
  const d = await clean({ text: '  Daniel   R ', font: 'nope', shape: 'nope', baseColor: 'Plaid', textColor: 'Red' });
  assert.strictEqual(d.text, 'Daniel R');
  assert.strictEqual(d.font, 'fredoka');
  assert.strictEqual(d.shape, 'outline');
  assert.strictEqual(d.baseColor, 'Black');
  assert.strictEqual(d.textColor, 'Red');
  assert.strictEqual(d.size, 'medium');
});

test('rejects empty, too long, unprintable and blocked text', async () => {
  for (const text of ['', '   ', 'x'.repeat(k.maxCharacters + 1), 'Ж', 'my BadWord']) {
    await assert.rejects(clean({ text }), keychain.DesignError, text);
  }
});

test('prices letters over the included count, size and the two-color fee', async () => {
  const one = await clean({ text: 'Mia', baseColor: 'Black', textColor: 'Black' });
  assert.strictEqual(keychain.unitPrice(k, one), k.basePrice);
  const long = await clean({ text: 'Alexandra Jo', baseColor: 'Black', textColor: 'White', size: 'large' });
  // 11 letters (space not counted), 5 over the 6 included, plus Large
  assert.ok(Math.abs(keychain.unitPrice(k, long) - (k.basePrice + 5 * k.pricePerExtraCharacter + k.twoColorFee + 2)) < 1e-9);
  const custom = await clean({ text: 'Mia', baseColor: 'Black', textColor: 'Black', size: 'custom', lengthMm: 80 });
  assert.ok(Math.abs(keychain.unitPrice(k, custom) - (k.basePrice + 20 * k.customPricePerExtraMm)) < 1e-9);
});

test('makes print files that read back as solid parts', async () => {
  for (const shape of ['outline', 'tag', 'pill']) {
    const d = await clean({ text: 'Hello World', shape, font: 'pacifico' });
    const mf = analyze(await keychain.make3mf(k, d), '3mf', 'mm');
    const stl = analyze(await keychain.makeStl(k, d), 'stl', 'mm');
    assert.ok(mf.volumeMm3 > 500, `${shape} volume ${mf.volumeMm3}`);
    assert.ok(Math.abs(mf.volumeMm3 - stl.volumeMm3) / stl.volumeMm3 < 0.001, 'STL and 3MF match');
    // Both parts face outwards: if one were inside out, the total would be
    // their difference rather than their sum.
    const base = analyze(await keychain.makeStl(k, d, 'base'), 'stl', 'mm').volumeMm3;
    const letters = analyze(await keychain.makeStl(k, d, 'letters'), 'stl', 'mm').volumeMm3;
    assert.ok(Math.abs(base + letters - stl.volumeMm3) / stl.volumeMm3 < 0.001, `${shape} parts ${base} + ${letters} vs ${stl.volumeMm3}`);
    assert.ok(Math.abs(mf.sizeMm[2] - (k.baseThicknessMm + k.textRaiseMm)) < 0.01, `${shape} height ${mf.sizeMm[2]}`);
  }
});

test('tags and pills are exactly the chosen size, whatever the text', async () => {
  for (const shape of ['tag', 'pill']) {
    for (const size of k.sizes) {
      for (const text of ['Jo', 'Mia', 'Daniel']) {
        const [x, y] = await sizeOf(await clean({ text, shape, size: size.id }));
        assert.ok(Math.abs(x - size.lengthMm) < 0.1 && Math.abs(y - size.heightMm) < 0.1, `${shape} ${size.id} "${text}": ${x} x ${y}`);
      }
    }
  }
});

test('outlines fit inside the chosen size, and letters scale with it', async () => {
  for (const font of ['fredoka', 'pacifico', 'bebas-neue', 'lobster', 'righteous']) {
    for (const size of k.sizes) {
      const d = await clean({ text: 'Daniel', font, size: size.id });
      const [x, y] = await sizeOf(d);
      assert.ok(x <= size.lengthMm + 0.3 && y <= size.heightMm + 0.3, `${font} ${size.id}: ${x} x ${y}`);
      // and it fills the size in at least one direction
      assert.ok(x >= size.lengthMm - 1 || y >= size.heightMm - 1, `${font} ${size.id} too small: ${x} x ${y}`);
    }
  }
  const small = await clean({ text: 'Daniel', size: 'small' });
  const large = await clean({ text: 'Daniel', size: 'large' });
  assert.ok(large.letterHeightMm > small.letterHeightMm * 1.4, `${small.letterHeightMm} vs ${large.letterHeightMm}`);
});

test('custom sizes keep the default proportions and stay in range', async () => {
  const d = await clean({ text: 'Sam', size: 'custom', lengthMm: 90.4, shape: 'tag' });
  assert.strictEqual(d.lengthMm, 90);
  assert.strictEqual(d.heightMm, 30); // 60 x 20 proportions
  const [x, y] = await sizeOf(d);
  assert.ok(Math.abs(x - 90) < 0.1 && Math.abs(y - 30) < 0.1, `${x} x ${y}`);
  await assert.rejects(clean({ text: 'Sam', size: 'custom', lengthMm: 999 }), keychain.DesignError);
  await assert.rejects(clean({ text: 'Sam', size: 'custom', lengthMm: 'big' }), keychain.DesignError);
  // With custom sizes turned off, a custom request gets the default size.
  assert.strictEqual((await keychain.cleanDesign({ ...k, allowCustomSize: false }, { text: 'Sam', size: 'custom', lengthMm: 80 })).size, 'medium');
});

test('refuses text whose letters would be too small for the size', async () => {
  await assert.rejects(clean({ text: 'Bartholomew Jo', size: 'small', shape: 'tag' }), /too long for the Small size/);
  const ok = await clean({ text: 'Bartholomew Jo', size: 'large', shape: 'tag' });
  assert.ok(ok.letterHeightMm >= k.minLetterHeightMm);
});

test('orders keep the sizes they were placed with', async () => {
  const d = await clean({ text: 'Sam', size: 'large', shape: 'pill' });
  const saved = { ...d, dims: keychain.dimsFrom(k, d) };
  const changed = { ...k, sizes: k.sizes.map((z) => (z.id === 'large' ? { ...z, lengthMm: 120 } : z)) };
  assert.deepStrictEqual(await sizeOf(saved, changed), await sizeOf(saved));
  // Orders from before sizes were overall sizes still rebuild.
  const old = { ...d, dims: { letterHeightMm: 10, maxTextWidthMm: 80, baseThicknessMm: 3, textRaiseMm: 1.5, borderMm: 2.5, holeDiameterMm: 4.5, ringWallMm: 2.5 } };
  const [x, y] = await sizeOf(old);
  assert.ok(x > 20 && y > 10, `${x} x ${y}`);
});
