'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'shop-img-'));
const store = require('../lib/store');
const images = require('../lib/images');
const sharp = require('sharp');

test.after(() => fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }));

test('uploads are capped at 2400 px and served as smaller WebP copies', async () => {
  fs.mkdirSync(store.MEDIA_DIR, { recursive: true });
  const file = path.join(store.MEDIA_DIR, 'abc.jpg');
  await sharp({ create: { width: 4000, height: 3000, channels: 3, background: '#e07050' } }).jpeg().toFile(file);
  await images.tidyUpload(file);
  assert.strictEqual((await sharp(file).metadata()).width, 2400);

  const out = await images.sized('abc.jpg', 300);
  const meta = await sharp(out).metadata();
  assert.strictEqual(meta.format, 'webp');
  assert.strictEqual(meta.width, 320, 'rounded up to a standard width');
  assert.strictEqual(await images.sized('../db.json', 300), null);
  assert.strictEqual(await images.sized('missing.jpg', 300), null);

  fs.rmSync(file);
  images.cleanSizes();
  assert.ok(!fs.existsSync(out), 'copies of deleted pictures are removed');
});
