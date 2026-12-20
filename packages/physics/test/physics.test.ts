import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { MmdSkeleton, parsePmx, parseVmd } from "@mmdengine/mmd";
import { MmdPhysics } from "../src";

const ROOT = join(import.meta.dir, "../../../../material");
const PMX = join(ROOT, "Sour式初音ミクVer.1.02/Black.pmx");
const VMD = join(ROOT, "Catch The Wave/motion.vmd");
const have = existsSync(PMX) && existsSync(VMD);

describe.skipIf(!have)("MmdPhysics (local material)", async () => {
  const model = parsePmx(await Bun.file(PMX).arrayBuffer());
  const motion = parseVmd(await Bun.file(VMD).arrayBuffer());

  test("simulates hair/skirt stably during the dance", async () => {
    const sk = new MmdSkeleton(model);
    sk.bindMotion(motion);
    const phys = await MmdPhysics.create(model, sk);
    console.log(`rigid bodies ${phys.bodyCount} (dynamic ${phys.dynamicCount}), joints ${model.joints.length}`);
    expect(phys.dynamicCount).toBeGreaterThan(10);

    const dynBones = model.rigidBodies.filter((r) => r.mode !== "follow" && r.mass > 0 && r.boneIndex >= 0).map((r) => r.boneIndex);
    let maxDev = 0, maxAbs = 0, steps = 0;
    const t0 = performance.now();
    const f0 = 0, f1 = 900; // 30 秒ぶん相当、60Hz
    for (let f = f0; f < f1; f += 0.5) {
      sk.evaluateAnimation(f);
      // 物理前のボーン位置を記録
      const before = dynBones.map((b) => [sk.boneGlobalT[b * 3]!, sk.boneGlobalT[b * 3 + 1]!, sk.boneGlobalT[b * 3 + 2]!]);
      phys.update(f);
      sk.finalize();
      dynBones.forEach((b, i) => {
        const p = [sk.boneGlobalT[b * 3]!, sk.boneGlobalT[b * 3 + 1]!, sk.boneGlobalT[b * 3 + 2]!];
        for (const v of p) { if (!Number.isFinite(v)) throw new Error(`NaN at frame ${f} bone ${model.bones[b]!.name}`); maxAbs = Math.max(maxAbs, Math.abs(v)); }
        maxDev = Math.max(maxDev, Math.hypot(p[0]! - before[i]![0]!, p[1]! - before[i]![1]!, p[2]! - before[i]![2]!));
      });
      steps++;
    }
    for (const v of sk.skinMatrices) expect(Number.isFinite(v)).toBe(true);
    const ms = (performance.now() - t0) / steps;
    console.log(`physics+skeleton: ${ms.toFixed(2)} ms/step, max |coord| ${maxAbs.toFixed(1)}, max deviation from animated pose ${maxDev.toFixed(2)}`);
    expect(maxAbs).toBeLessThan(200); // 爆発していない
    expect(maxDev).toBeGreaterThan(0.01); // 実際に動いている
    phys.dispose();
  }, 120000);
});
