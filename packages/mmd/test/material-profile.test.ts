import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { classifyMaterial, classifyModel, computeLegMask, parsePmx } from "../src";

describe("classifyMaterial", () => {
  test("Japanese / Chinese / English names", () => {
    expect(classifyMaterial("face", "", "tex/skin.png")).toBe("skin");
    expect(classifyMaterial("口", "")).toBe("skin");
    expect(classifyMaterial("髮", "", "tex/hair.png")).toBe("hair");
    expect(classifyMaterial("目", "")).toBe("eye");
    expect(classifyMaterial("瞳", "")).toBe("eye");
    expect(classifyMaterial("HL", "")).toBe("eye");
    expect(classifyMaterial("镜片", "")).toBe("glossy");
    expect(classifyMaterial("メガネ", "")).toBe("glossy");
    expect(classifyMaterial("ニーソ", "")).toBe("satin");
    expect(classifyMaterial("ブーツ", "")).toBe("satin");
    expect(classifyMaterial("ボタン", "")).toBe("metal");
    expect(classifyMaterial("髮影", "")).toBe("none"); // 影のオーバーレイは質感を付けない
    expect(classifyMaterial("绿光", "")).toBe("none");
  });
  test("unknown names default to cloth", () => {
    expect(classifyMaterial("黑", "", "tex/B.png")).toBe("cloth");
    expect(classifyMaterial("スカート", "")).toBe("cloth");
  });
  test("glasses are decided before eyes", () => {
    expect(classifyMaterial("眼镜", "")).toBe("glossy");
  });
});

const PMX = join(import.meta.dir, "../../../../material/Sour式初音ミクVer.1.02/Black.pmx");
describe.skipIf(!existsSync(PMX))("real model (local material)", async () => {
  const model = parsePmx(await Bun.file(PMX).arrayBuffer());
  test("every material gets a kind, face is skin and hair is hair", () => {
    const c = classifyModel(model);
    expect(c.length).toBe(model.materials.length);
    const by = (n: string) => c.find((x) => x.name === n)?.kind;
    expect(by("face")).toBe("skin");
    expect(by("髮")).toBe("hair");
    expect(by("目")).toBe("eye");
    console.log(c.map((x) => `${x.name}:${x.kind}`).join("  "));
  });
  test("leg mask is ~1 on legs and ~0 on the head", () => {
    const m = computeLegMask(model);
    const v = model.vertices;
    let headMax = 0, legMax = 0;
    for (let i = 0; i < v.count; i++) {
      const y = v.positions[i * 3 + 1]!;
      if (y > 14) headMax = Math.max(headMax, m[i]!);
      if (y < 4) legMax = Math.max(legMax, m[i]!);
    }
    expect(headMax).toBeLessThan(0.05);
    expect(legMax).toBeGreaterThan(0.9);
    let legCount = 0;
    for (const x of m) if (x > 0.5) legCount++;
    console.log(`leg-ish vertices: ${legCount} / ${v.count}`);
  });
});
