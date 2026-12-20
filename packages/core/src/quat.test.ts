import { expect, test } from "bun:test";
import { mat4FromQuatTranslation, qConj, qFromAxisAngle, qMul, qRotate, qSlerp } from "./quat";

test("axis-angle rotation of vector", () => {
  const q = new Float32Array(4);
  qFromAxisAngle(q, 0, 0, 0, 1, Math.PI / 2);
  const o = new Float32Array(3);
  qRotate(o, 0, q, 0, 1, 0, 0);
  expect(o[0]).toBeCloseTo(0);
  expect(o[1]).toBeCloseTo(1);
});

test("mul composes b first, conj inverts", () => {
  const a = new Float32Array(4), b = new Float32Array(4), c = new Float32Array(4);
  qFromAxisAngle(a, 0, 0, 0, 1, Math.PI / 2);
  qFromAxisAngle(b, 0, 1, 0, 0, Math.PI / 2);
  qMul(c, 0, a, 0, b, 0);
  const v1 = new Float32Array(3), v2 = new Float32Array(3);
  qRotate(v1, 0, b, 0, 0, 1, 0); // b first
  qRotate(v1, 0, a, 0, v1[0]!, v1[1]!, v1[2]!);
  qRotate(v2, 0, c, 0, 0, 1, 0);
  for (let i = 0; i < 3; i++) expect(v1[i]).toBeCloseTo(v2[i]!);
  const inv = new Float32Array(4), id = new Float32Array(4);
  qConj(inv, 0, a, 0);
  qMul(id, 0, a, 0, inv, 0);
  expect(id[3]).toBeCloseTo(1);
});

test("slerp halfway", () => {
  const a = new Float32Array([0, 0, 0, 1]), b = new Float32Array(4), m = new Float32Array(4);
  qFromAxisAngle(b, 0, 0, 1, 0, Math.PI);
  qSlerp(m, 0, a, 0, b, 0, 0.5);
  const o = new Float32Array(3);
  qRotate(o, 0, m, 0, 1, 0, 0);
  expect(o[2]).toBeCloseTo(-1); // 90° about Y
});

test("matrix matches quaternion rotation", () => {
  const q = new Float32Array(4);
  qFromAxisAngle(q, 0, 0, 1, 0, 0.7);
  const m = new Float32Array(16);
  mat4FromQuatTranslation(m, 0, q, 0, 1, 2, 3);
  const o = new Float32Array(3);
  qRotate(o, 0, q, 0, 1, 2, 3);
  expect(m[0]! * 1 + m[4]! * 2 + m[8]! * 3 + m[12]!).toBeCloseTo(o[0]! + 1);
});
