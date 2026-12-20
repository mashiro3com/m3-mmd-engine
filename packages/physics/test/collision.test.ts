import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { parsePmx } from "@mmdengine/mmd";
import { rigidBodiesCollide } from "../src";

describe("rigidBodiesCollide", () => {
  test("mask bit set = collides with that group (Bullet semantics)", () => {
    const skirt = { group: 2, nonCollisionMask: 0xfffb }; // 自分(2)以外すべてと衝突
    const body = { group: 0, nonCollisionMask: 0xffff };
    expect(rigidBodiesCollide(skirt, body)).toBe(true);
    expect(rigidBodiesCollide(skirt, { ...skirt })).toBe(false); // スカート同士は衝突しない
  });
  test("both sides must agree; zero mask collides with nothing", () => {
    expect(rigidBodiesCollide({ group: 1, nonCollisionMask: 0x0001 }, { group: 0, nonCollisionMask: 0x0000 })).toBe(false);
    expect(rigidBodiesCollide({ group: 1, nonCollisionMask: 0 }, { group: 0, nonCollisionMask: 0xffff })).toBe(false);
  });
  const PMX = join(import.meta.dir, "../../../../material/Sour式初音ミクVer.1.02/Black.pmx");
  test.skipIf(!existsSync(PMX))("real model: skirt vs skirt no, skirt vs body yes", async () => {
    const m = parsePmx(await Bun.file(PMX).arrayBuffer());
    const skirts = m.rigidBodies.filter((r) => r.name.startsWith("スカート") && r.mode === "physics");
    const body = m.rigidBodies.find((r) => r.mode === "follow" && r.group === 0 && r.nonCollisionMask === 0xffff)!;
    expect(skirts.length).toBeGreaterThan(5);
    expect(rigidBodiesCollide(skirts[0]!, skirts[1]!)).toBe(false);
    expect(rigidBodiesCollide(skirts[0]!, body)).toBe(true);
  });
});

import { dampingToJolt } from "../src";
describe("dampingToJolt", () => {
  test("PMX 0.999 (float32) maps to ~6.9, not a clamped huge value", () => {
    const c = dampingToJolt(Math.fround(0.999));
    expect(c).toBeGreaterThan(6.5);
    expect(c).toBeLessThan(7.5);
  });
  test("0 maps to 0; 1 stays finite", () => {
    expect(dampingToJolt(0)).toBe(0);
    expect(Number.isFinite(dampingToJolt(1))).toBe(true);
  });
});
