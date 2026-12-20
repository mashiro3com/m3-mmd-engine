import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { MmdSkeleton, parsePmx, parseVmd } from "../src";

const ROOT = join(import.meta.dir, "../../../../material");
const PMX = join(ROOT, "Sour式初音ミクVer.1.02/Black.pmx");
const VMD = join(ROOT, "Catch The Wave/motion.vmd");
const have = existsSync(PMX) && existsSync(VMD);

describe.skipIf(!have)("MmdSkeleton (local material)", async () => {
  const model = parsePmx(await Bun.file(PMX).arrayBuffer());
  const motion = parseVmd(await Bun.file(VMD).arrayBuffer());

  test("rest pose is identity skinning", () => {
    const sk = new MmdSkeleton(model);
    sk.evaluate(0);
    for (let i = 0; i < sk.boneCount; i++) {
      const m = sk.skinMatrices;
      expect(m[i * 16]).toBeCloseTo(1, 3);
      expect(m[i * 16 + 5]).toBeCloseTo(1, 3);
      // モデルの IK ボーン配置の誤差(W ボーン等)で最大 0.01 程度ずれる
      expect(Math.abs(m[i * 16 + 12]!)).toBeLessThan(0.01);
      expect(Math.abs(m[i * 16 + 13]!)).toBeLessThan(0.01);
    }
  });

  test("dance produces finite matrices; feet reach IK targets; knees within limits", () => {
    const sk = new MmdSkeleton(model);
    const { unmatched } = sk.bindMotion(motion);
    expect(unmatched.length).toBeLessThan(100);
    const lfoot = sk.boneIndex("左足ＩＫ"), lankle = sk.boneIndex("左足首");
    const rfoot = sk.boneIndex("右足ＩＫ"), rankle = sk.boneIndex("右足首");
    const lknee = sk.boneIndex("左ひざ");
    let worst = 0, minKnee = 0;
    const t0 = performance.now();
    const frames = [0, 1, 100, 500, 1234, 2000, 3000, 4500, 6000, 6100];
    for (const f of frames) {
      sk.evaluate(f);
      for (const v of sk.skinMatrices) if (!Number.isFinite(v)) throw new Error(`non-finite at frame ${f}`);
      const dist = (a: number, b: number) => {
        const p = sk.globalPosition(a), q = sk.globalPosition(b);
        return Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!, p[2]! - q[2]!);
      };
      for (const [ik, an, hip, kn] of [
        [lfoot, lankle, sk.boneIndex("左足"), lknee],
        [rfoot, rankle, sk.boneIndex("右足"), sk.boneIndex("右ひざ")],
      ] as const) {
        // 脚の長さを超える目標は物理的に届かないので除外
        if (dist(hip, ik) > dist(hip, kn) + dist(kn, an) - 0.02) continue;
        worst = Math.max(worst, dist(ik, an));
      }
      const q = sk.localRotation(lknee);
      // X 軸回転角(膝の曲げ)
      minKnee = Math.min(minKnee, 2 * Math.atan2(q[0]!, q[3]!));
    }
    const ms = (performance.now() - t0) / frames.length;
    console.log(`ankle-to-IK worst distance: ${worst.toFixed(4)}, knee min angle: ${minKnee.toFixed(2)} rad, ${ms.toFixed(2)} ms/frame (incl. warmup)`);
    expect(worst).toBeLessThan(0.1); // 脚が伸び切る付近は CCD の収束が遅く、最大 ~0.06 残る
    expect(minKnee).toBeGreaterThan(-Math.PI - 0.01);
  });

  test("evaluate cost", () => {
    const sk = new MmdSkeleton(model);
    sk.bindMotion(motion);
    for (let i = 0; i < 50; i++) sk.evaluate(i);
    const t0 = performance.now();
    const N = 600;
    for (let i = 0; i < N; i++) sk.evaluate(1000 + i * 0.5);
    console.log(`skeleton evaluate: ${((performance.now() - t0) / N).toFixed(3)} ms/frame (${model.bones.length} bones)`);
  });
});
