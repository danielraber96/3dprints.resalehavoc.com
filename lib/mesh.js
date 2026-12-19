'use strict';

// Reads STL (binary and ASCII), OBJ and 3MF files and measures them:
// volume, surface area, bounding box and triangle count, in the file's units.

const { unzipSync, strFromU8 } = require('fflate');

class MeshError extends Error {}

// Accumulates measurements triangle by triangle.
class Measure {
  constructor(keepTriangles = false) {
    // When asked, also keeps every triangle's corners (x,y,z × 3) for previews.
    this.positions = keepTriangles ? new Float32Array(9 * 1024) : null;
    this.used = 0;
    this.volume = 0; // signed, summed from tetrahedra against the origin
    this.area = 0;
    this.triangles = 0;
    this.min = [Infinity, Infinity, Infinity];
    this.max = [-Infinity, -Infinity, -Infinity];
  }

  point(x, y, z) {
    if (x < this.min[0]) this.min[0] = x;
    if (y < this.min[1]) this.min[1] = y;
    if (z < this.min[2]) this.min[2] = z;
    if (x > this.max[0]) this.max[0] = x;
    if (y > this.max[1]) this.max[1] = y;
    if (z > this.max[2]) this.max[2] = z;
  }

  tri(ax, ay, az, bx, by, bz, cx, cy, cz) {
    if (![ax, ay, az, bx, by, bz, cx, cy, cz].every(Number.isFinite)) return;
    this.point(ax, ay, az);
    this.point(bx, by, bz);
    this.point(cx, cy, cz);
    this.volume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    this.area += Math.sqrt(nx * nx + ny * ny + nz * nz) / 2;
    this.triangles++;
    if (this.positions) {
      if (this.used + 9 > this.positions.length) {
        const bigger = new Float32Array(this.positions.length * 2);
        bigger.set(this.positions);
        this.positions = bigger;
      }
      this.positions.set([ax, ay, az, bx, by, bz, cx, cy, cz], this.used);
      this.used += 9;
    }
  }

  // Triangle corners in millimeters (only when made with keepTriangles).
  trianglesMm(unitScale = 1) {
    const out = this.positions.slice(0, this.used);
    if (unitScale !== 1) for (let i = 0; i < out.length; i++) out[i] *= unitScale;
    return out;
  }

  result(unitScale = 1) {
    if (this.triangles === 0) throw new MeshError('No triangles were found in this file.');
    const s = unitScale;
    const size = [0, 1, 2].map((i) => (this.max[i] - this.min[i]) * s);
    const volume = Math.abs(this.volume) * s * s * s;
    if (!(volume > 0)) throw new MeshError('This model has no volume. It may be a flat surface or not watertight.');
    return {
      volumeMm3: volume,
      areaMm2: this.area * s * s,
      sizeMm: size,
      triangles: this.triangles,
    };
  }
}

function parseStl(buf, m = new Measure()) {
  if (buf.length >= 84) {
    const count = buf.readUInt32LE(80);
    if (84 + count * 50 === buf.length) {
      let o = 84;
      for (let i = 0; i < count; i++, o += 50) {
        const f = (k) => buf.readFloatLE(o + 12 + k * 4);
        m.tri(f(0), f(1), f(2), f(3), f(4), f(5), f(6), f(7), f(8));
      }
      return m;
    }
  }
  const text = buf.toString('latin1');
  if (!/^\s*solid/i.test(text) && !/facet/i.test(text)) throw new MeshError('This does not look like a valid STL file.');
  const re = /vertex\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)/g;
  const v = [];
  let match;
  while ((match = re.exec(text))) {
    v.push(+match[1], +match[2], +match[3]);
    if (v.length === 9) {
      m.tri(...v);
      v.length = 0;
    }
  }
  return m;
}

function parseObj(buf, m = new Measure()) {
  const verts = [];
  const lines = buf.toString('utf8').split(/\r?\n/);
  for (const line of lines) {
    const t = line.trim();
    if (t.startsWith('v ')) {
      const p = t.split(/\s+/);
      verts.push([+p[1], +p[2], +p[3]]);
    } else if (t.startsWith('f ')) {
      const idx = t
        .split(/\s+/)
        .slice(1)
        .map((tok) => {
          const n = parseInt(tok.split('/')[0], 10);
          return n < 0 ? verts.length + n : n - 1;
        });
      for (let i = 1; i + 1 < idx.length; i++) {
        const a = verts[idx[0]], b = verts[idx[i]], c = verts[idx[i + 1]];
        if (a && b && c) m.tri(...a, ...b, ...c);
      }
    }
  }
  return m;
}

const THREE_MF_UNITS = { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 };

function parseTransform(str) {
  if (!str) return null;
  const n = str.trim().split(/\s+/).map(Number);
  return n.length === 12 && n.every(Number.isFinite) ? n : null;
}

// 3MF row-vector convention: p' = p * M, M given as m00 m01 m02 m10 m11 m12 m20 m21 m22 m30 m31 m32.
function compose(a, b) {
  // returns transform equivalent to applying a, then b
  if (!a) return b;
  if (!b) return a;
  const A = [[a[0], a[1], a[2]], [a[3], a[4], a[5]], [a[6], a[7], a[8]], [a[9], a[10], a[11]]];
  const B = [[b[0], b[1], b[2]], [b[3], b[4], b[5]], [b[6], b[7], b[8]], [b[9], b[10], b[11]]];
  const out = [];
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 3; c++) {
      let s = 0;
      for (let k = 0; k < 3; k++) s += A[r][k] * B[k][c];
      if (r === 3) s += B[3][c];
      out.push(s);
    }
  }
  return out;
}

function attr(tag, name) {
  const re = new RegExp(`(?:^|\\s)(?:[\\w]+:)?${name}\\s*=\\s*"([^"]*)"`);
  const m = re.exec(tag);
  return m ? m[1] : undefined;
}

function parse3mfModelXml(xml, modelPath, objects) {
  const objRe = /<(?:\w+:)?object\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?object>/g;
  let om;
  while ((om = objRe.exec(xml))) {
    const id = attr(om[1], 'id');
    const body = om[2];
    const entry = { verts: null, tris: null, components: [] };
    const vertsBlock = /<(?:\w+:)?vertices\b[^>]*>([\s\S]*?)<\/(?:\w+:)?vertices>/.exec(body);
    if (vertsBlock) {
      const verts = [];
      const vRe = /<(?:\w+:)?vertex\b([^>]*)\/?>/g;
      let vm;
      while ((vm = vRe.exec(vertsBlock[1]))) verts.push(+attr(vm[1], 'x'), +attr(vm[1], 'y'), +attr(vm[1], 'z'));
      const tris = [];
      const tRe = /<(?:\w+:)?triangle\b([^>]*)\/?>/g;
      let tm;
      while ((tm = tRe.exec(body))) tris.push(+attr(tm[1], 'v1'), +attr(tm[1], 'v2'), +attr(tm[1], 'v3'));
      entry.verts = verts;
      entry.tris = tris;
    }
    const cRe = /<(?:\w+:)?component\b([^>]*)\/?>/g;
    let cm;
    while ((cm = cRe.exec(body))) {
      const p = attr(cm[1], 'path');
      entry.components.push({
        key: `${p ? p.replace(/^\//, '') : modelPath}#${attr(cm[1], 'objectid')}`,
        transform: parseTransform(attr(cm[1], 'transform')),
      });
    }
    objects.set(`${modelPath}#${id}`, entry);
  }
}

function parse3mf(buf, m = new Measure()) {
  let files;
  try {
    files = unzipSync(new Uint8Array(buf));
  } catch {
    throw new MeshError('This 3MF file could not be opened. It may be damaged.');
  }
  const objects = new Map();
  let rootPath = null;
  let rootXml = null;
  for (const [name, data] of Object.entries(files)) {
    if (!name.toLowerCase().endsWith('.model')) continue;
    const xml = strFromU8(data);
    parse3mfModelXml(xml, name, objects);
    if (/<(?:\w+:)?build\b/.test(xml) && (!rootPath || name.toLowerCase() === '3d/3dmodel.model')) {
      rootPath = name;
      rootXml = xml;
    }
  }
  if (!rootXml) throw new MeshError('No model was found inside this 3MF file.');

  const unitMatch = /<(?:\w+:)?model\b[^>]*\bunit\s*=\s*"(\w+)"/.exec(rootXml);
  const unitScale = THREE_MF_UNITS[unitMatch ? unitMatch[1] : 'millimeter'] || 1;

  const visit = (key, transform, depth) => {
    const obj = objects.get(key);
    if (!obj || depth > 16) return;
    if (obj.verts) {
      const v = obj.verts, t = obj.tris;
      const tf = (i) => {
        const x = v[i * 3], y = v[i * 3 + 1], z = v[i * 3 + 2];
        if (!transform) return [x, y, z];
        const M = transform;
        return [
          x * M[0] + y * M[3] + z * M[6] + M[9],
          x * M[1] + y * M[4] + z * M[7] + M[10],
          x * M[2] + y * M[5] + z * M[8] + M[11],
        ];
      };
      for (let i = 0; i + 2 < t.length; i += 3) m.tri(...tf(t[i]), ...tf(t[i + 1]), ...tf(t[i + 2]));
    }
    for (const c of obj.components) visit(c.key, compose(c.transform, transform), depth + 1);
  };

  const itemRe = /<(?:\w+:)?item\b([^>]*)\/?>/g;
  let im;
  let items = 0;
  while ((im = itemRe.exec(rootXml))) {
    const p = attr(im[1], 'path');
    visit(`${p ? p.replace(/^\//, '') : rootPath}#${attr(im[1], 'objectid')}`, parseTransform(attr(im[1], 'transform')), 0);
    items++;
  }
  if (!items) throw new MeshError('This 3MF file has no printable items.');
  return { measure: m, unitScale };
}

// unit: the units the file is in (STL and OBJ carry none; 3MF declares its own).
// With keepTriangles, the result also has `positions`: every triangle corner in mm.
function analyze(buf, ext, unit = 'mm', { keepTriangles = false } = {}) {
  let scale = { mm: 1, cm: 10, in: 25.4 }[unit] || 1;
  const m = new Measure(keepTriangles);
  switch (ext) {
    case 'stl':
      parseStl(buf, m);
      break;
    case 'obj':
      parseObj(buf, m);
      break;
    case '3mf':
      scale = parse3mf(buf, m).unitScale;
      break;
    default:
      throw new MeshError(`Files of type .${ext} are not supported.`);
  }
  const result = m.result(scale);
  if (keepTriangles) result.positions = m.trianglesMm(scale);
  return result;
}

module.exports = { analyze, MeshError };
