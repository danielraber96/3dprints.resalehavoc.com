'use strict';

// View-only copies of product models.
//
// Customers never receive the original file. They get a preview: the triangles
// rounded to a 16-bit grid inside the model's bounding box (fine for viewing,
// lossy for reuse), with no file format a slicer understands, scrambled with a
// fresh key on every request, and only through a link that expires.
//
// This stops casual downloading. It can't stop a determined person from
// capturing what their own browser draws; nothing on the web can.

const crypto = require('crypto');

const MAGIC = 0x31565048; // "HPV1"
const HEADER = 4 + 4 + 4 + 24; // magic, triangle count, key, min xyz + max xyz
const MAX_TRIANGLES = 3_000_000;

// positions: Float32Array of triangle corners in mm. Returns the stored
// (unscrambled) preview.
function buildPreview(positions) {
  const tris = positions.length / 9;
  if (tris > MAX_TRIANGLES) throw new Error(`This model has ${tris.toLocaleString()} triangles. The 3D preview supports up to ${MAX_TRIANGLES.toLocaleString()}; reduce it in your slicer or modeling app first.`);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) {
    const a = i % 3;
    if (positions[i] < min[a]) min[a] = positions[i];
    if (positions[i] > max[a]) max[a] = positions[i];
  }
  const buf = Buffer.alloc(HEADER + positions.length * 2);
  buf.writeUInt32LE(MAGIC, 0);
  buf.writeUInt32LE(tris, 4);
  buf.writeUInt32LE(0, 8);
  for (let a = 0; a < 3; a++) {
    buf.writeFloatLE(min[a], 12 + a * 4);
    buf.writeFloatLE(max[a], 24 + a * 4);
  }
  const span = [0, 1, 2].map((a) => max[a] - min[a] || 1);
  for (let i = 0; i < positions.length; i++) {
    const a = i % 3;
    buf.writeUInt16LE(Math.round(((positions[i] - min[a]) / span[a]) * 65535), HEADER + i * 2);
  }
  return buf;
}

// xorshift32, shared with the browser's decoder in public/js/viewer.js.
function* keystream(seed) {
  let x = seed >>> 0 || 1;
  for (;;) {
    x ^= x << 13; x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5; x >>>= 0;
    yield x;
  }
}

// A copy of the preview scrambled with a new random key.
function scramble(stored) {
  const out = Buffer.from(stored);
  const key = crypto.randomBytes(4).readUInt32LE(0) || 1;
  out.writeUInt32LE(key, 8);
  const ks = keystream(key);
  let i = HEADER;
  for (; i + 4 <= out.length; i += 4) out.writeUInt32LE((out.readUInt32LE(i) ^ ks.next().value) >>> 0, i);
  if (i < out.length) {
    const k = ks.next().value;
    for (let b = 0; i < out.length; i++, b++) out[i] ^= (k >>> (8 * b)) & 0xff;
  }
  return out;
}

// Signed, expiring links, so a preview URL can't be shared or scraped for long.
function sign(secret, productId, exp) {
  return crypto.createHmac('sha256', secret).update(`${productId}.${exp}`).digest('base64url').slice(0, 32);
}

function previewUrl(secret, productId, minutes = 15) {
  const exp = Math.floor(Date.now() / 1000) + minutes * 60;
  return `/api/products/${encodeURIComponent(productId)}/preview?exp=${exp}&sig=${sign(secret, productId, exp)}`;
}

function checkSignature(secret, productId, exp, sig) {
  if (!/^\d+$/.test(String(exp)) || Number(exp) < Date.now() / 1000) return false;
  const want = Buffer.from(sign(secret, productId, exp));
  const got = Buffer.from(String(sig || ''));
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

module.exports = { buildPreview, scramble, previewUrl, checkSignature, HEADER, MAGIC };
