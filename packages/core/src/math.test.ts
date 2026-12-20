import { expect, test } from "bun:test";
import { lookAtLH, mat4Multiply, perspectiveLH } from "./math";

function transform(m: Float32Array, p: [number, number, number]): [number, number, number, number] {
  const o: number[] = [];
  for (let r = 0; r < 4; r++) o.push(m[r]! * p[0] + m[4 + r]! * p[1] + m[8 + r]! * p[2] + m[12 + r]!);
  return o as [number, number, number, number];
}

test("lookAtLH puts target straight ahead on +z", () => {
  const v = lookAtLH([0, 0, -10], [0, 0, 0], [0, 1, 0]);
  const p = transform(v, [0, 0, 0]);
  expect(p[0]).toBeCloseTo(0);
  expect(p[1]).toBeCloseTo(0);
  expect(p[2]).toBeCloseTo(10);
});

test("lookAtLH keeps +x to the right", () => {
  const v = lookAtLH([0, 0, -10], [0, 0, 0], [0, 1, 0]);
  expect(transform(v, [1, 0, 0])[0]).toBeGreaterThan(0);
});

test("perspectiveLH maps near->0 and far->1", () => {
  const p = perspectiveLH(1, 1, 1, 100);
  const n = transform(p, [0, 0, 1]);
  const f = transform(p, [0, 0, 100]);
  expect(n[2]! / n[3]!).toBeCloseTo(0);
  expect(f[2]! / f[3]!).toBeCloseTo(1);
});

test("multiply applies right operand first", () => {
  const v = lookAtLH([0, 0, -10], [0, 0, 0], [0, 1, 0]);
  const p = perspectiveLH(1, 1, 1, 100);
  const vp = mat4Multiply(p, v);
  const a = transform(vp, [0, 0, 0]);
  expect(a[2]! / a[3]!).toBeCloseTo((10 * 100 / 99 - 100 / 99) / 10, 4);
});
