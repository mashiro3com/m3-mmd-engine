import { describe, expect, test } from "bun:test";
import { ManifestError, parseManifest, resolveManifest } from "../src/manifest";

const ok = {
  schema: 1, id: "x", title: "X", model: { url: "model/Black.pmx" }, motion: "motion.vmd", audio: "music.mp3",
  palette: [[1, 0, 0]], stage: { glb: "../_shared/stages/a/a.glb" },
};

describe("manifest", () => {
  test("正しいマニフェストを受け付け、URL を解決する", () => {
    const r = resolveManifest(parseManifest(ok), "https://example.com/song/x/song.json");
    expect(r.model.url).toBe("https://example.com/song/x/model/Black.pmx");
    expect(r.audio).toBe("https://example.com/song/x/music.mp3");
    expect(r.stage?.glb).toBe("https://example.com/song/_shared/stages/a/a.glb");
    expect(r.stage?.unitScale).toBe(12.5);
    expect(r.camera).toBeNull();
    expect(r.video).toBeNull();
  });
  test("問題のある項目を名指しして拒否する", () => {
    expect(() => parseManifest({ ...ok, schema: 2 })).toThrow(/schema/);
    expect(() => parseManifest({ ...ok, audio: "" })).toThrow(/audio/);
    expect(() => parseManifest({ ...ok, model: {} })).toThrow(/model\.url/);
    expect(() => parseManifest({ ...ok, palette: [] })).toThrow(/palette/);
    expect(() => parseManifest({ ...ok, palette: [[1, 2]] })).toThrow(/palette/);
    expect(() => parseManifest({ ...ok, stage: { glb: 3 } })).toThrow(/stage\.glb/);
    expect(() => parseManifest(null)).toThrow(ManifestError);
  });
  test("モーションは配列でも指定できる", () => {
    const r = resolveManifest(parseManifest({ ...ok, motion: ["a.vmd", "b.vmd"] }), "http://h/s/song.json");
    expect(r.motion).toEqual(["http://h/s/a.vmd", "http://h/s/b.vmd"]);
    expect(() => parseManifest({ ...ok, motion: [] })).toThrow(/motion/);
    expect(() => parseManifest({ ...ok, motion: [1] })).toThrow(/motion/);
  });
  test("audioOffset(モーションのずれ)を読む", () => {
    expect(resolveManifest(parseManifest({ ...ok, audioOffset: 0.25 }), "http://h/s/song.json").audioOffset).toBe(0.25);
    expect(resolveManifest(parseManifest(ok), "http://h/s/song.json").audioOffset).toBe(0);
    expect(() => parseManifest({ ...ok, audioOffset: "1" })).toThrow(/audioOffset/);
  });
  test("動画の面ごとの指定も解決する", () => {
    const r = resolveManifest(parseManifest({ ...ok, videos: { left: "a.mp4" }, videoOffset: -0.8 }), "http://h/s/song.json");
    expect(r.videos.left).toBe("http://h/s/a.mp4");
    expect(r.videoOffset).toBe(-0.8);
  });
});
