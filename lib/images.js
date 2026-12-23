'use strict';

// Smaller copies of uploaded pictures, so pages load fast on phones:
// /media/abc.jpg?w=480 sends a 480-pixel-wide WebP, made once and kept in
// data/media-sizes. Without the sharp package, the original is sent.

const fs = require('fs');
const path = require('path');
const store = require('./store');

let sharp = null;
try {
  sharp = require('sharp');
  sharp.cache(false);
} catch (e) {
  console.warn('Picture resizing is off (the sharp package could not load):', e.message);
}

const WIDTHS = [160, 320, 480, 640, 960, 1280, 1600];
const SIZES_DIR = path.join(store.DATA_DIR, 'media-sizes');
const RESIZABLE = /\.(jpe?g|png|webp|avif)$/i;
const NAME_RE = /^[\w-]+\.(jpe?g|png|webp|gif|avif)$/i;
const pending = new Map();

const pickWidth = (w) => WIDTHS.find((x) => x >= Number(w)) || WIDTHS[WIDTHS.length - 1];

// Path of a resized copy, made if needed, or null to send the original.
async function sized(name, w) {
  if (!sharp || !NAME_RE.test(name) || !RESIZABLE.test(name)) return null;
  const src = path.join(store.MEDIA_DIR, name);
  let st;
  try { st = fs.statSync(src); } catch { return null; }
  const width = pickWidth(w);
  const out = path.join(SIZES_DIR, `${path.parse(name).name}-${width}.webp`);
  try {
    if (fs.statSync(out).mtimeMs >= st.mtimeMs) return out;
  } catch { /* not made yet */ }
  if (!pending.has(out)) {
    pending.set(out, (async () => {
      fs.mkdirSync(SIZES_DIR, { recursive: true });
      const tmp = `${out}.${process.pid}.tmp`;
      await sharp(src, { limitInputPixels: 80e6 }).rotate().resize({ width, withoutEnlargement: true }).webp({ quality: 80 }).toFile(tmp);
      fs.renameSync(tmp, out);
    })().finally(() => pending.delete(out)));
  }
  try {
    await pending.get(out);
    return out;
  } catch (e) {
    console.error(`Could not resize ${name}:`, e.message);
    return null;
  }
}

// Straight after an upload: turn phone photos the right way up and cap very
// large ones at 2400 pixels, keeping the format. GIFs are left alone.
async function tidyUpload(file) {
  if (!sharp || !RESIZABLE.test(file)) return;
  try {
    const img = sharp(file, { limitInputPixels: 80e6 });
    const meta = await img.metadata();
    const big = Math.max(meta.width || 0, meta.height || 0) > 2400;
    if (!big && !(meta.orientation > 1)) return;
    const tmp = `${file}.tmp`;
    let p = img.rotate();
    if (big) p = p.resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true });
    await p.toFile(tmp);
    fs.renameSync(tmp, file);
  } catch (e) {
    console.error('Could not tidy an uploaded picture:', e.message);
  }
}

// Removes resized copies whose original is gone.
function cleanSizes() {
  let files;
  try { files = fs.readdirSync(SIZES_DIR); } catch { return; }
  const originals = new Set(fs.readdirSync(store.MEDIA_DIR).map((f) => path.parse(f).name));
  for (const f of files) {
    if (!originals.has(f.replace(/-\d+\.webp(\..*)?$/, ''))) fs.rmSync(path.join(SIZES_DIR, f), { force: true });
  }
}

// A customer's photo (for a review): turned the right way up, at most 1600
// pixels, saved as WebP. Re-encoding drops the camera details, such as where
// the photo was taken. Returns the saved file's name.
async function savePhoto(buffer, id) {
  if (!sharp) throw new Error('Photos can\'t be added right now.');
  const name = `${id}.webp`;
  await sharp(buffer, { limitInputPixels: 80e6 }).rotate()
    .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 82 }).toFile(path.join(store.MEDIA_DIR, name));
  return name;
}

module.exports = { sized, tidyUpload, cleanSizes, savePhoto, WIDTHS, enabled: () => Boolean(sharp) };
