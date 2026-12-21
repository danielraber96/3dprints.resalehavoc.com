'use strict';

// Custom keychains: the fonts on offer, checking a customer's design,
// pricing it, and making the 3MF/STL print files for an order.

const fs = require('fs');
const path = require('path');
const opentype = require('opentype.js');
const ClipperLib = require('clipper-lib');
const { zipSync, strToU8 } = require('fflate');

const FONT_DIR = path.join(__dirname, '..', 'node_modules', '@fontsource');
const FONTS = {
  fredoka: { name: 'Fredoka', file: 'fredoka/files/fredoka-latin-700-normal.woff' },
  pacifico: { name: 'Pacifico', file: 'pacifico/files/pacifico-latin-400-normal.woff' },
  'bebas-neue': { name: 'Bebas Neue', file: 'bebas-neue/files/bebas-neue-latin-400-normal.woff' },
  lobster: { name: 'Lobster', file: 'lobster/files/lobster-latin-400-normal.woff' },
  righteous: { name: 'Righteous', file: 'righteous/files/righteous-latin-400-normal.woff' },
};
const SHAPES = { outline: 'Outline', tag: 'Tag', pill: 'Pill' };

const slug = (name) => String(name).trim().toLowerCase().replace(/\s+/g, '-');
const fontPath = (id) => path.join(FONT_DIR, FONTS[id].file);

const parsed = new Map();
function loadFont(id) {
  if (!parsed.has(id)) {
    const buf = fs.readFileSync(fontPath(id));
    parsed.set(id, opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)));
  }
  return parsed.get(id);
}

class DesignError extends Error {}

const listColors = (k) => String(k.colors || '').split(',').map((c) => c.trim()).filter(Boolean);
const enabledFonts = (k) => (k.fonts || []).map(slug).filter((id) => FONTS[id]);
const enabledShapes = (k) => (k.shapes || []).map(slug).filter((id) => SHAPES[id]);

// What the shop page needs to show the designer.
function publicInfo(k) {
  return {
    fonts: enabledFonts(k).map((id) => ({ id, name: FONTS[id].name, url: `/vendor/keychain-fonts/${id}.woff` })),
    shapes: enabledShapes(k).map((id) => ({ id, name: SHAPES[id] })),
    colors: listColors(k),
    sizes: (k.sizes || []).map((z) => ({ id: z.id, name: z.name, lengthMm: z.lengthMm, heightMm: z.heightMm, extraPrice: z.extraPrice })),
    defaultSize: defaultSize(k)?.id || (k.allowCustomSize ? 'custom' : ''),
    heightPerLength: heightRatio(k),
  };
}

const defaultSize = (k) => (k.sizes || []).find((z) => z.isDefault) || (k.sizes || [])[0];
// Custom sizes keep the height to length proportion of the default size.
function heightRatio(k) {
  const d = defaultSize(k);
  return d && d.lengthMm > 0 ? d.heightMm / d.lengthMm : 1 / 3;
}

// The chosen size: a preset, or a custom length when allowed.
function pickSize(k, raw) {
  if (raw?.size === 'custom' && k.allowCustomSize) {
    const len = Number(raw.lengthMm);
    if (!Number.isFinite(len)) throw new DesignError('Enter a length for your custom size.');
    if (len < k.customMinLengthMm || len > k.customMaxLengthMm) {
      throw new DesignError(`Custom length must be ${k.customMinLengthMm} to ${k.customMaxLengthMm} mm.`);
    }
    const lengthMm = Math.round(len);
    const heightMm = Math.round(lengthMm * heightRatio(k) * 10) / 10;
    return { size: 'custom', sizeName: `Custom (${lengthMm} × ${heightMm} mm)`, lengthMm, heightMm };
  }
  const z = (k.sizes || []).find((x) => x.id === raw?.size) || defaultSize(k);
  if (!z) {
    if (k.allowCustomSize) return pickSize(k, { size: 'custom', lengthMm: k.customIncludedLengthMm });
    throw new DesignError('Keychains are not available right now.');
  }
  return { size: z.id, sizeName: `${z.name} (${z.lengthMm} × ${z.heightMm} mm)`, lengthMm: z.lengthMm, heightMm: z.heightMm };
}

// Checks a design from the cart and returns a clean copy, or throws.
async function cleanDesign(k, raw) {
  const text = String(raw?.text ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
  const letters = text.replace(/ /g, '').length;
  if (!letters) throw new DesignError('Type the text for your keychain.');
  if ([...text].length > k.maxCharacters) throw new DesignError(`Keychain text can be up to ${k.maxCharacters} characters.`);
  const fonts = enabledFonts(k);
  const font = fonts.includes(raw.font) ? raw.font : fonts[0];
  if (!font) throw new DesignError('Keychains are not available right now.');
  const f = loadFont(font);
  const missing = [...new Set([...text].filter((ch) => ch !== ' ' && f.charToGlyphIndex(ch) <= 0))];
  if (missing.length) throw new DesignError(`The ${FONTS[font].name} font can't print: ${missing.join(' ')}`);
  const blocked = String(k.blockedWords || '').split(',').map((w) => w.trim().toLowerCase()).filter(Boolean);
  const lower = text.toLowerCase();
  if (blocked.some((w) => lower.includes(w))) throw new DesignError('Please choose different text for your keychain.');
  const shapes = enabledShapes(k);
  const shape = shapes.includes(raw.shape) ? raw.shape : shapes[0] || 'tag';
  const colors = listColors(k);
  const pick = (c, fallback) => (colors.includes(c) ? c : colors.includes(fallback) ? fallback : colors[0] || '');
  const design = {
    text,
    font,
    fontName: FONTS[font].name,
    shape,
    shapeName: SHAPES[shape],
    baseColor: pick(raw.baseColor, k.defaultBaseColor),
    textColor: pick(raw.textColor, k.defaultTextColor),
    ...pickSize(k, raw),
  };
  // Letters shrink to fit the size; refuse text that would print too small.
  const s = (await model()).keychainShapes({ font: f, text, shape, dims: dimsFrom(k, design), ClipperLib });
  if (!s) throw new DesignError('That text has nothing to print.');
  if (s.letterHeightMm < k.minLetterHeightMm - 0.05) {
    throw new DesignError(`"${text}" is too long for the ${design.sizeName.replace(/ \(.*/, '')} size: the letters would be ${s.letterHeightMm.toFixed(1)} mm tall (smallest is ${k.minLetterHeightMm} mm). Choose a bigger size or use fewer letters.`);
  }
  design.letterHeightMm = Math.round(s.letterHeightMm * 10) / 10;
  return design;
}

function unitPrice(k, design) {
  const letters = design.text.replace(/ /g, '').length;
  const extra = Math.max(0, letters - Math.max(0, k.includedCharacters)) * Math.max(0, k.pricePerExtraCharacter);
  const twoColor = design.textColor !== design.baseColor ? Math.max(0, k.twoColorFee) : 0;
  return Math.max(0, k.basePrice) + extra + twoColor + sizePrice(k, design);
}

function sizePrice(k, design) {
  if (design.size === 'custom') {
    return Math.max(0, design.lengthMm - k.customIncludedLengthMm) * Math.max(0, k.customPricePerExtraMm);
  }
  return Math.max(0, (k.sizes || []).find((z) => z.id === design.size)?.extraPrice || 0);
}

// Every measurement used to build a keychain: the chosen size plus the
// shared settings (thickness, border, hole).
function dimsFrom(k, design) {
  const keys = ['baseThicknessMm', 'textRaiseMm', 'borderMm', 'holeDiameterMm', 'ringWallMm'];
  return { ...Object.fromEntries(keys.map((key) => [key, k[key]])), maxLengthMm: design.lengthMm, maxHeightMm: design.heightMm };
}

let modelModule;
const model = async () => (modelModule ||= await import('../public/js/keychain-model.js'));

// design.dims (saved with an order) wins over the current settings.
async function geometries(k, design) {
  const dims = design.dims || dimsFrom(k, design);
  const g = (await model()).keychainGeometries({ font: loadFont(design.font), text: design.text, shape: design.shape, dims, ClipperLib });
  if (!g) throw new DesignError('That text has nothing to print.');
  return g;
}

// Unique vertices and triangles from a non-indexed three.js geometry.
function meshOf(geom) {
  const pos = geom.getAttribute('position').array;
  const index = geom.index ? geom.index.array : null;
  const count = index ? index.length : pos.length / 3;
  const map = new Map();
  const verts = [];
  const tris = [];
  const vid = (i) => {
    const x = pos[i * 3].toFixed(4);
    const y = pos[i * 3 + 1].toFixed(4);
    const z = pos[i * 3 + 2].toFixed(4);
    const key = `${x},${y},${z}`;
    if (!map.has(key)) { map.set(key, verts.length); verts.push([x, y, z]); }
    return map.get(key);
  };
  for (let t = 0; t < count; t += 3) {
    const a = vid(index ? index[t] : t);
    const b = vid(index ? index[t + 1] : t + 1);
    const c = vid(index ? index[t + 2] : t + 2);
    if (a !== b && b !== c && a !== c) tris.push([a, b, c]);
  }
  return { verts, tris };
}

const xmlEsc = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]);

// A 3MF with the base and the letters as two parts, ready to give each its
// own filament in the slicer.
async function make3mf(k, design) {
  const g = await geometries(k, design);
  const parts = [['Base', design.baseColor, meshOf(g.base)], ['Letters', design.textColor, meshOf(g.letters)]];
  const objects = parts.map(([name, color, m], i) => `
    <object id="${i + 1}" type="model" name="${xmlEsc(`${name} (${color})`)}">
      <mesh>
        <vertices>${m.verts.map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`).join('')}</vertices>
        <triangles>${m.tris.map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"/>`).join('')}</triangles>
      </mesh>
    </object>`).join('');
  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <metadata name="Title">${xmlEsc(`Keychain: ${design.text}`)}</metadata>
  <resources>${objects}
    <object id="3" type="model" name="${xmlEsc(`Keychain ${design.text}`)}">
      <components><component objectid="1"/><component objectid="2"/></components>
    </object>
  </resources>
  <build><item objectid="3"/></build>
</model>`;
  return Buffer.from(zipSync({
    '[Content_Types].xml': strToU8('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>'),
    '_rels/.rels': strToU8('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'),
    '3D/3dmodel.model': strToU8(model),
  }));
}

// A binary STL of one part ('base' or 'letters'), or both together.
async function makeStl(k, design, part = 'all') {
  const g = await geometries(k, design);
  const geoms = part === 'base' ? [g.base] : part === 'letters' ? [g.letters] : [g.base, g.letters];
  const tris = [];
  for (const geom of geoms) {
    const { verts, tris: t } = meshOf(geom);
    for (const [a, b, c] of t) tris.push([verts[a], verts[b], verts[c]].map((v) => v.map(Number)));
  }
  const buf = Buffer.alloc(84 + tris.length * 50);
  buf.write('keychain', 0);
  buf.writeUInt32LE(tris.length, 80);
  tris.forEach(([a, b, c], i) => {
    const o = 84 + i * 50;
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const len = Math.hypot(...n) || 1;
    [...n.map((x) => x / len), ...a, ...b, ...c].forEach((x, j) => buf.writeFloatLE(x, o + j * 4));
  });
  return buf;
}

function fileName(design, ext) {
  const safe = design.text.replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'keychain';
  return `keychain-${safe}.${ext}`;
}

module.exports = {
  FONTS, SHAPES, slug, fontPath, dimsFrom, publicInfo, cleanDesign, unitPrice, sizePrice, make3mf, makeStl, fileName, geometries, DesignError,
};
