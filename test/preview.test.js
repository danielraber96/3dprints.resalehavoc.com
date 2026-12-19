'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { analyze } = require('../lib/mesh');
const { buildPreview, scramble, previewUrl, checkSignature, HEADER } = require('../lib/preview');
const fx = require('./fixtures');

// Same unscrambling as the browser (public/js/viewer.js).
function unscramble(buf) {
  const out = Buffer.from(buf);
  let x = out.readUInt32LE(8) >>> 0 || 1;
  const next = () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x; };
  let i = HEADER;
  for (; i + 4 <= out.length; i += 4) out.writeUInt32LE((out.readUInt32LE(i) ^ next()) >>> 0, i);
  const k = next();
  for (let b = 0; i < out.length; i++, b++) out[i] ^= (k >>> (8 * b)) & 0xff;
  return out;
}

test('preview keeps the shape to within the 16-bit grid', () => {
  const { positions } = analyze(fx.binaryStl(20), 'stl', 'mm', { keepTriangles: true });
  const stored = buildPreview(positions);
  const back = unscramble(scramble(stored));
  assert.deepStrictEqual(back.subarray(HEADER), stored.subarray(HEADER));
  for (let i = 0; i < positions.length; i++) {
    const v = back.readUInt16LE(HEADER + i * 2) / 65535 * 20;
    assert.ok(Math.abs(v - positions[i]) < 20 / 65535 + 1e-6);
  }
});

test('each scrambled copy is different and is not the original file', () => {
  const stl = fx.binaryStl(20);
  const stored = buildPreview(analyze(stl, 'stl', 'mm', { keepTriangles: true }).positions);
  const a = scramble(stored), b = scramble(stored);
  assert.ok(!a.equals(b));
  assert.ok(!a.includes(stl.subarray(84, 134)));
});

test('preview links are signed and expire', () => {
  const url = new URL(previewUrl('secret', 'prod1', 15), 'http://x');
  const exp = url.searchParams.get('exp'), sig = url.searchParams.get('sig');
  assert.ok(checkSignature('secret', 'prod1', exp, sig));
  assert.ok(!checkSignature('secret', 'prod2', exp, sig));
  assert.ok(!checkSignature('other', 'prod1', exp, sig));
  assert.ok(!checkSignature('secret', 'prod1', String(Number(exp) + 1), sig));
  assert.ok(!checkSignature('secret', 'prod1', '1000', sig));
});
