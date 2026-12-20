import { describe, expect, test } from "bun:test";
import { mergeMotions } from "../src/anim/merge";
import type { VmdMotion } from "../src/vmd/types";

const mk = (bones: string[], morphs: string[], last: number): VmdMotion => ({
  version: 2, modelName: "m", camera: null, light: null, ikFrames: [], lastFrame: last, warnings: [],
  boneTracks: new Map(bones.map((n) => [n, { name: n, frames: new Uint32Array([0]), positions: new Float32Array(3), rotations: new Float32Array(4), interpolation: new Uint8Array(64) }])),
  morphTracks: new Map(morphs.map((n) => [n, { name: n, frames: new Uint32Array([0]), weights: new Float32Array([last]) }])),
});

describe("mergeMotions", () => {
  test("ボーンは本体、表情とリップは別ファイルから足され、後ろが前を上書きする", () => {
    const body = mk(["センター", "右腕"], ["まばたき"], 100);
    const face = mk([], ["まばたき", "笑い"], 80);
    const lip = mk([], ["あ"], 120);
    const m = mergeMotions([body, face, lip]);
    expect([...m.boneTracks.keys()]).toEqual(["センター", "右腕"]);
    expect([...m.morphTracks.keys()].sort()).toEqual(["あ", "まばたき", "笑い"].sort());
    expect(m.morphTracks.get("まばたき")!.weights[0]).toBe(80); // face が body を上書き
    expect(m.lastFrame).toBe(120);
  });
  test("1 つだけならそのまま返す", () => {
    const a = mk(["x"], [], 1);
    expect(mergeMotions([a])).toBe(a);
  });
});
