import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { parsePmx } from "../src";

// リポジトリ外のローカル素材(権利上コミットしない)。無ければスキップ。
const MATERIAL_DIR = join(import.meta.dir, "../../../../material");

function findPmx(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) findPmx(p, out);
    else if (name.toLowerCase().endsWith(".pmx")) out.push(p);
  }
  return out;
}

const files = existsSync(MATERIAL_DIR) ? findPmx(MATERIAL_DIR) : [];

describe("parsePmx", () => {
  test("rejects non-PMX data", () => {
    expect(() => parsePmx(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]))).toThrow();
  });

  if (files.length === 0) test.skip("local material not found", () => {});

  for (const file of files) {
    test(`parses ${file.slice(MATERIAL_DIR.length + 1)}`, async () => {
      const model = parsePmx(await Bun.file(file).arrayBuffer());
      const v = model.vertices;
      expect(v.count).toBeGreaterThan(0);
      expect(model.indices.length % 3).toBe(0);
      expect(model.warnings).toEqual([]);

      for (let i = 0; i < model.indices.length; i++) {
        if (model.indices[i]! >= v.count) throw new Error(`index out of range at ${i}`);
      }
      const nb = model.bones.length;
      for (const b of model.bones) {
        expect(b.parentIndex).toBeLessThan(nb);
        expect(b.parentIndex).toBeGreaterThanOrEqual(-1);
      }
      for (let i = 0; i < v.count * 4; i++) {
        expect(v.boneIndices[i]!).toBeLessThan(nb);
      }
      for (const m of model.materials) {
        expect(m.textureIndex).toBeLessThan(model.textures.length);
      }
      for (const rb of model.rigidBodies) expect(rb.boneIndex).toBeLessThan(nb);
      for (const j of model.joints) {
        expect(j.rigidBodyA).toBeLessThan(model.rigidBodies.length);
        expect(j.rigidBodyB).toBeLessThan(model.rigidBodies.length);
      }
      console.log(
        `${model.name} v${model.header.version}: verts=${v.count} tris=${model.indices.length / 3} ` +
          `mats=${model.materials.length} bones=${nb} morphs=${model.morphs.length} ` +
          `rigid=${model.rigidBodies.length} joints=${model.joints.length} ` +
          `sdef=${v.sdef.length / 9} ik=${model.bones.filter((b) => b.ik).length}`,
      );
    });
  }
});
