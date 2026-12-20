// Builds a keychain from text: a flat base with raised letters on top.
// Used by the live preview in the browser and by the server when it makes
// the print file for an order, so both always match.
//
// Needs three.js, a font parsed by opentype.js and ClipperLib (clipper-lib).
// All sizes are in millimetres. Z is up, like in 3D printing files.

import * as THREE from 'three';

const SCALE = 1000; // Clipper works in integers: 1 unit = 0.001 mm

// Turns an opentype.js path into closed polygons (y up, in mm).
function flatten(commands) {
  const polys = [];
  let cur = null;
  let x = 0;
  let y = 0;
  const push = (px, py) => cur.push([px, -py]);
  for (const c of commands) {
    if (c.type === 'M') {
      if (cur && cur.length > 2) polys.push(cur);
      cur = [];
      push(c.x, c.y);
    } else if (c.type === 'L') {
      push(c.x, c.y);
    } else if (c.type === 'Q') {
      for (let i = 1; i <= 8; i++) {
        const t = i / 8;
        const a = (1 - t) * (1 - t);
        const b = 2 * (1 - t) * t;
        const d = t * t;
        push(a * x + b * c.x1 + d * c.x, a * y + b * c.y1 + d * c.y);
      }
    } else if (c.type === 'C') {
      for (let i = 1; i <= 10; i++) {
        const t = i / 10;
        const a = (1 - t) ** 3;
        const b = 3 * (1 - t) ** 2 * t;
        const e = 3 * (1 - t) * t * t;
        const d = t ** 3;
        push(a * x + b * c.x1 + e * c.x2 + d * c.x, a * y + b * c.y1 + e * c.y2 + d * c.y);
      }
    } else if (c.type === 'Z') {
      if (cur && cur.length > 2) polys.push(cur);
      cur = null;
    }
    if (c.x !== undefined) { x = c.x; y = c.y; }
  }
  if (cur && cur.length > 2) polys.push(cur);
  return polys;
}

const toClip = (poly) => poly.map(([x, y]) => ({ X: Math.round(x * SCALE), Y: Math.round(y * SCALE) }));

function circle(cx, cy, r, steps = 48) {
  const pts = [];
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    pts.push({ X: Math.round((cx + Math.cos(a) * r) * SCALE), Y: Math.round((cy + Math.sin(a) * r) * SCALE) });
  }
  return pts;
}

function rect(x0, y0, x1, y1) {
  return [x0, y0, x1, y0, x1, y1, x0, y1].reduce((acc, v, i) => {
    if (i % 2 === 0) acc.push({ X: Math.round(v * SCALE) });
    else acc[acc.length - 1].Y = Math.round(v * SCALE);
    return acc;
  }, []);
}

function clip(C, type, subject, clipPaths = [], tree = false) {
  const c = new C.Clipper();
  c.AddPaths(subject, C.PolyType.ptSubject, true);
  if (clipPaths.length) c.AddPaths(clipPaths, C.PolyType.ptClip, true);
  const out = tree ? new C.PolyTree() : new C.Paths();
  c.Execute(type, out, C.PolyFillType.pftNonZero, C.PolyFillType.pftNonZero);
  return out;
}

function offset(C, paths, delta) {
  const o = new C.ClipperOffset(2, 0.04 * SCALE);
  o.AddPaths(paths, C.JoinType.jtRound, C.EndType.etClosedPolygon);
  const out = new C.Paths();
  o.Execute(out, delta * SCALE);
  return out;
}

// Outer outlines only (fills the inside of letters like "o" in the base).
function outers(C, paths) {
  const tree = clip(C, C.ClipType.ctUnion, paths, [], true);
  return tree.Childs().map((n) => n.Contour());
}

function roundedRect(C, x0, y0, x1, y1, r) {
  r = Math.max(0.01, Math.min(r, (x1 - x0) / 2 - 0.01, (y1 - y0) / 2 - 0.01));
  return offset(C, [rect(x0 + r, y0 + r, x1 - r, y1 - r)], r);
}

// A Clipper PolyTree to three.js shapes (outlines with holes).
function treeToShapes(tree) {
  const shapes = [];
  const vec = (p) => p.map((q) => new THREE.Vector2(q.X / SCALE, q.Y / SCALE));
  const walk = (node) => {
    for (const outer of node.Childs()) {
      const shape = new THREE.Shape(vec(outer.Contour()));
      for (const hole of outer.Childs()) {
        shape.holes.push(new THREE.Path(vec(hole.Contour())));
        walk(hole);
      }
      shapes.push(shape);
    }
  };
  walk(tree);
  return shapes;
}

export const DEFAULT_DIMENSIONS = {
  letterHeightMm: 10,
  maxTextWidthMm: 80,
  baseThicknessMm: 3,
  textRaiseMm: 1.5,
  borderMm: 2.5,
  holeDiameterMm: 4.5,
  ringWallMm: 2.5,
};

// Returns the 2D outlines of the base and the letters, plus the overall size.
export function keychainShapes({ font, text, shape = 'outline', dims = {}, ClipperLib: C }) {
  const d = { ...DEFAULT_DIMENSIONS, ...dims };
  const capUnits = font.tables.os2?.sCapHeight || (font.charToGlyph('H').getBoundingBox().y2) || font.unitsPerEm * 0.7;
  let fontSize = (d.letterHeightMm * font.unitsPerEm) / capUnits;

  let polys = flatten(font.getPath(text, 0, 0, fontSize).commands);
  if (!polys.length) return null;
  let textPaths = clip(C, C.ClipType.ctUnion, polys.map(toClip));
  if (!textPaths.length) return null;

  const bounds = (paths) => {
    const b = C.Clipper.GetBounds(paths);
    return { minX: b.left / SCALE, maxX: b.right / SCALE, minY: b.top / SCALE, maxY: b.bottom / SCALE };
  };
  let tb = bounds(textPaths);
  const width = tb.maxX - tb.minX;
  if (width > d.maxTextWidthMm) {
    const k = d.maxTextWidthMm / width;
    fontSize *= k;
    polys = flatten(font.getPath(text, 0, 0, fontSize).commands);
    textPaths = clip(C, C.ClipType.ctUnion, polys.map(toClip));
    tb = bounds(textPaths);
  }

  const holeR = d.holeDiameterMm / 2;
  const ringR = holeR + d.ringWallMm;
  const midY = (tb.minY + tb.maxY) / 2;
  let basePaths;
  let hole;

  if (shape === 'outline') {
    // Letters grown by the border, joined by a bar so separate words stay
    // in one piece, with a ring on the left for the key ring.
    const cx = tb.minX - holeR - Math.max(0.8, d.borderMm * 0.5);
    const barH = Math.max(2, (tb.maxY - tb.minY) * 0.3);
    basePaths = outers(C, [
      ...offset(C, textPaths, d.borderMm),
      circle(cx, midY, ringR),
      rect(cx, midY - barH / 2, tb.maxX - d.borderMm * 0.5, midY + barH / 2),
    ]);
    hole = circle(cx, midY, holeR);
  } else {
    const pad = d.borderMm + 0.5;
    const y0 = tb.minY - pad;
    const y1 = tb.maxY + pad;
    const h = y1 - y0;
    const pill = shape === 'pill';
    const holeInset = pill ? Math.max(h / 2, d.ringWallMm + holeR) : d.ringWallMm + holeR;
    const x0 = tb.minX - pad - holeInset - holeR;
    const x1 = tb.maxX + pad;
    basePaths = roundedRect(C, x0, y0, x1, y1, pill ? h / 2 : Math.min(4, h / 4));
    hole = circle(x0 + holeInset, (y0 + y1) / 2, holeR);
  }

  const baseTree = clip(C, C.ClipType.ctDifference, basePaths, [hole], true);
  const textTree = clip(C, C.ClipType.ctDifference, textPaths, [hole], true);
  const all = bounds(basePaths);
  return {
    base: treeToShapes(baseTree),
    letters: treeToShapes(textTree),
    size: [all.maxX - all.minX, all.maxY - all.minY, d.baseThicknessMm + d.textRaiseMm],
    center: [(all.minX + all.maxX) / 2, (all.minY + all.maxY) / 2],
    dims: d,
  };
}

// Returns { base, letters } as three.js BufferGeometries, centred on X/Y and
// sitting on Z = 0.
export function keychainGeometries(options) {
  const s = keychainShapes(options);
  if (!s) return null;
  const { baseThicknessMm, textRaiseMm } = s.dims;
  const base = new THREE.ExtrudeGeometry(s.base, { depth: baseThicknessMm, bevelEnabled: false, curveSegments: 1 });
  const letters = new THREE.ExtrudeGeometry(s.letters, { depth: textRaiseMm, bevelEnabled: false, curveSegments: 1 });
  base.translate(-s.center[0], -s.center[1], 0);
  letters.translate(-s.center[0], -s.center[1], baseThicknessMm);
  return { base, letters, size: s.size };
}
