import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseVmd } from "../src";

const MATERIAL_DIR = join(import.meta.dir, "../../../../material");

function findVmd(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) findVmd(p, out);
    else if (name.toLowerCase().endsWith(".vmd")) out.push(p);
  }
  return out;
}

const files = existsSync(MATERIAL_DIR) ? findVmd(MATERIAL_DIR) : [];

function synthetic(): Uint8Array {
  const enc = new TextEncoder();
  const buf = new Uint8Array(30 + 20 + 4 + 111 + 4 + 23 + 4 + 4 + 4 + 4);
  const dv = new DataView(buf.buffer);
  buf.set(enc.encode("Vocaloid Motion Data 0002"), 0);
  buf.set(enc.encode("test"), 30);
  let o = 50;
  dv.setUint32(o, 1, true); o += 4;
  buf.set(enc.encode("center"), o); o += 15;
  dv.setUint32(o, 30, true); o += 4;
  dv.setFloat32(o, 1.5, true); o += 12;
  dv.setFloat32(o + 12, 1, true); o += 16 + 64;
  dv.setUint32(o, 1, true); o += 4;
  buf.set(enc.encode("smile"), o); o += 15;
  dv.setUint32(o, 60, true); o += 4;
  dv.setFloat32(o, 0.5, true);
  return buf;
}

describe("parseVmd", () => {
  test("rejects bad header", () => {
    expect(() => parseVmd(new Uint8Array(100))).toThrow();
  });

  test("parses synthetic motion", () => {
    const m = parseVmd(synthetic());
    expect(m.modelName).toBe("test");
    const t = m.boneTracks.get("center")!;
    expect(t.frames[0]).toBe(30);
    expect(t.positions[0]).toBeCloseTo(1.5);
    expect(t.rotations[3]).toBe(1);
    expect(m.morphTracks.get("smile")!.weights[0]).toBeCloseTo(0.5);
    expect(m.lastFrame).toBe(60);
  });

  if (files.length === 0) test.skip("local material not found", () => {});

  for (const file of files) {
    test(`parses ${file.slice(MATERIAL_DIR.length + 1)}`, async () => {
      const buf = await Bun.file(file).arrayBuffer();
      const t0 = performance.now();
      const m = parseVmd(buf);
      const ms = performance.now() - t0;
      expect(m.warnings).toEqual([]);
      expect(m.lastFrame).toBeGreaterThan(0);
      for (const t of m.boneTracks.values()) {
        for (let i = 1; i < t.frames.length; i++) expect(t.frames[i]!).toBeGreaterThanOrEqual(t.frames[i - 1]!);
      }
      console.log(
        `${file.split(/[\\/]/).pop()} (${(buf.byteLength / 1e6).toFixed(1)}MB, ${ms.toFixed(0)}ms): ` +
          `model="${m.modelName}" bones=${m.boneTracks.size} morphs=${m.morphTracks.size} ` +
          `camera=${m.camera?.frames.length ?? 0} ik=${m.ikFrames.length} last=${m.lastFrame}f (${(m.lastFrame / 30).toFixed(1)}s)`,
      );
    });
  }
});
