'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { analyze } = require('../lib/mesh');
const fx = require('./fixtures');

const near = (a, b, tol = 1e-3) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${a} != ${b}`);

for (const [name, make, ext] of [['binary STL', fx.binaryStl, 'stl'], ['ASCII STL', fx.asciiStl, 'stl'], ['OBJ', fx.obj, 'obj'], ['3MF', fx.threeMf, '3mf']]) {
  test(`measures a 20 mm cube from ${name}`, () => {
    const m = analyze(make(20), ext, 'mm');
    near(m.volumeMm3, 8000);
    near(m.areaMm2, 2400);
    m.sizeMm.forEach((d) => near(d, 20));
    assert.strictEqual(m.triangles, 12);
  });
}

test('applies the customer unit to STL files', () => {
  const m = analyze(fx.binaryStl(1), 'stl', 'in');
  near(m.sizeMm[0], 25.4);
  near(m.volumeMm3, 25.4 ** 3);
});

test('uses the units declared inside a 3MF file', () => {
  const m = analyze(fx.threeMf(2, 'centimeter'), '3mf', 'mm');
  near(m.sizeMm[0], 20);
  near(m.volumeMm3, 8000);
});

test('applies 3MF build item transforms', () => {
  // scale x2 on every axis
  const m = analyze(fx.threeMf(10, 'millimeter', '2 0 0 0 2 0 0 0 2 5 5 0'), '3mf');
  near(m.volumeMm3, 8000);
  near(m.sizeMm[2], 20);
});

test('rejects files that are not models', () => {
  assert.throws(() => analyze(Buffer.from('hello world'), 'stl'));
  assert.throws(() => analyze(Buffer.from('not a zip'), '3mf'));
});
