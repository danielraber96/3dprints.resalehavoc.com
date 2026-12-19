'use strict';

// Builds a cube of the given size in every supported format.
const { zipSync, strToU8 } = require('fflate');

function cube(size) {
  const s = size;
  const v = [[0, 0, 0], [s, 0, 0], [s, s, 0], [0, s, 0], [0, 0, s], [s, 0, s], [s, s, s], [0, s, s]];
  // outward-facing triangles
  const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  return { v, f };
}

function binaryStl(size) {
  const { v, f } = cube(size);
  const buf = Buffer.alloc(84 + f.length * 50);
  buf.writeUInt32LE(f.length, 80);
  f.forEach((tri, i) => {
    const o = 84 + i * 50 + 12;
    tri.forEach((vi, k) => v[vi].forEach((c, j) => buf.writeFloatLE(c, o + k * 12 + j * 4)));
  });
  return buf;
}

function asciiStl(size) {
  const { v, f } = cube(size);
  const facets = f.map((t) => `facet normal 0 0 0\n outer loop\n${t.map((i) => `  vertex ${v[i].join(' ')}`).join('\n')}\n endloop\nendfacet`).join('\n');
  return Buffer.from(`solid cube\n${facets}\nendsolid cube\n`);
}

function obj(size) {
  const { v, f } = cube(size);
  return Buffer.from(v.map((p) => `v ${p.join(' ')}`).join('\n') + '\n' + f.map((t) => `f ${t.map((i) => i + 1).join(' ')}`).join('\n') + '\n');
}

function threeMf(size, unit = 'millimeter', itemTransform = '') {
  const { v, f } = cube(size);
  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="${unit}" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
 <resources>
  <object id="1" type="model"><mesh>
   <vertices>${v.map((p) => `<vertex x="${p[0]}" y="${p[1]}" z="${p[2]}"/>`).join('')}</vertices>
   <triangles>${f.map((t) => `<triangle v1="${t[0]}" v2="${t[1]}" v3="${t[2]}"/>`).join('')}</triangles>
  </mesh></object>
  <object id="2" type="model"><components><component objectid="1"/></components></object>
 </resources>
 <build><item objectid="2"${itemTransform ? ` transform="${itemTransform}"` : ''}/></build>
</model>`;
  return Buffer.from(zipSync({
    '[Content_Types].xml': strToU8('<Types/>'),
    '3D/3dmodel.model': strToU8(model),
  }));
}

module.exports = { binaryStl, asciiStl, obj, threeMf };
