import type { VmdMotion } from "../vmd/types";

/**
 * 複数の VMD を 1 つにまとめる(本体のモーション + 表情 + リップシンクを別ファイルで配るモーション用)。
 * 同じ名前のボーン・モーフは、後ろのファイルが前のファイルを上書きする。
 * カメラとライトは、最初に見つかったものを使う。
 */
export function mergeMotions(motions: VmdMotion[]): VmdMotion {
  if (motions.length === 0) throw new Error("mergeMotions: モーションがありません");
  if (motions.length === 1) return motions[0]!;
  const out: VmdMotion = {
    version: motions[0]!.version,
    modelName: motions[0]!.modelName,
    boneTracks: new Map(),
    morphTracks: new Map(),
    camera: null,
    light: null,
    ikFrames: [],
    lastFrame: 0,
    warnings: [],
  };
  for (const m of motions) {
    for (const [k, v] of m.boneTracks) out.boneTracks.set(k, v);
    for (const [k, v] of m.morphTracks) out.morphTracks.set(k, v);
    out.camera ??= m.camera;
    out.light ??= m.light;
    out.ikFrames.push(...m.ikFrames);
    out.lastFrame = Math.max(out.lastFrame, m.lastFrame);
    out.warnings.push(...m.warnings);
  }
  out.ikFrames.sort((a, b) => a.frame - b.frame);
  return out;
}
