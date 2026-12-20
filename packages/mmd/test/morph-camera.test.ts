import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { MmdCameraAnimation, MmdMorphController, parsePmx, parseVmd } from "../src";

const ROOT = join(import.meta.dir, "../../../../material");
const PMX = join(ROOT, "Sour式初音ミクVer.1.02/Black.pmx");
const VMD = join(ROOT, "Catch The Wave/motion.vmd");
const CAM = join(ROOT, "Catch The Wave/camera.vmd");
const have = existsSync(PMX) && existsSync(VMD) && existsSync(CAM);

describe.skipIf(!have)("morph & camera (local material)", async () => {
  const model = parsePmx(await Bun.file(PMX).arrayBuffer());
  const motion = parseVmd(await Bun.file(VMD).arrayBuffer());
  const cam = parseVmd(await Bun.file(CAM).arrayBuffer());

  test("morph weights move vertices and materials", () => {
    const mc = new MmdMorphController(model);
    const { unmatched } = mc.bindMotion(motion);
    console.log(`morph tracks unmatched: ${unmatched.length} (${unmatched.slice(0, 6).join(",")})`);
    let maxDelta = 0, matChanged = 0;
    const types = new Map<string, number>();
    for (const m of model.morphs) types.set(String(m.type), (types.get(String(m.type)) ?? 0) + 1);
    console.log("morph types:", [...types].map(([k, v]) => `${k}:${v}`).join(" "));
    for (let f = 0; f < 6000; f += 40) {
      mc.evaluate(f);
      for (const v of mc.vertexDelta) maxDelta = Math.max(maxDelta, Math.abs(v));
      matChanged += mc.materialDirty.reduce((a, b) => a + b, 0);
      mc.materialDirty.fill(0);
    }
    for (const v of mc.vertexDelta) expect(Number.isFinite(v)).toBe(true);
    expect(maxDelta).toBeGreaterThan(0);
    console.log(`max vertex delta ${maxDelta.toFixed(3)}, material updates ${matChanged}`);
  });

  test("camera pose is sane over the whole motion", () => {
    const anim = new MmdCameraAnimation(cam.camera!);
    let minD = Infinity, maxD = 0;
    for (let f = 0; f < 6250; f += 5) {
      const p = anim.sample(f);
      for (const x of [...p.eye, ...p.target, ...p.up, p.fovY]) expect(Number.isFinite(x)).toBe(true);
      const d = Math.hypot(p.eye[0] - p.target[0], p.eye[1] - p.target[1], p.eye[2] - p.target[2]);
      minD = Math.min(minD, d); maxD = Math.max(maxD, d);
    }
    console.log(`camera distance range ${minD.toFixed(1)}..${maxD.toFixed(1)}`);
    const p0 = anim.sample(0);
    console.log("frame0 eye", p0.eye.map((v) => v.toFixed(1)), "target", p0.target.map((v) => v.toFixed(1)), "fov(deg)", ((p0.fovY * 180) / Math.PI).toFixed(1));
    // カメラはモデル(原点付近・身長 ~20)の周囲にある
    expect(maxD).toBeLessThan(200);
  });
});
