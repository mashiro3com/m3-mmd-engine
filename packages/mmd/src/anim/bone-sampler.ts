import { qSlerp } from "@mmdengine/core";
import type { VmdBoneTrack } from "../vmd/types";
import { bezierInterp } from "./bezier";

/** ボーン 1 本分のトラックをフレーム(小数可)でサンプリングする。 */
export class BoneTrackSampler {
  private cursor = 0;
  constructor(readonly track: VmdBoneTrack) {}

  /** 位置 outT[to..to+2]、回転 outR[ro..ro+3] に書く。 */
  sample(frame: number, outT: Float32Array, to: number, outR: Float32Array, ro: number): void {
    const { frames, positions, rotations, interpolation } = this.track;
    const n = frames.length;
    let k = this.cursor;
    if (k >= n || frames[k]! > frame) {
      // 巻き戻し/シーク: 二分探索
      let lo = 0, hi = n - 1;
      k = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (frames[mid]! <= frame) { k = mid; lo = mid + 1; } else hi = mid - 1;
      }
      if (k < 0) k = 0;
    } else {
      while (k + 1 < n && frames[k + 1]! <= frame) k++;
    }
    this.cursor = k;

    if (k >= n - 1 || frame <= frames[k]!) {
      const i = Math.min(k, n - 1);
      outT[to] = positions[i * 3]!; outT[to + 1] = positions[i * 3 + 1]!; outT[to + 2] = positions[i * 3 + 2]!;
      outR[ro] = rotations[i * 4]!; outR[ro + 1] = rotations[i * 4 + 1]!;
      outR[ro + 2] = rotations[i * 4 + 2]!; outR[ro + 3] = rotations[i * 4 + 3]!;
      return;
    }
    const f0 = frames[k]!, f1 = frames[k + 1]!;
    const t = (frame - f0) / (f1 - f0);
    // 補間パラメータは区間の終端キー(k+1)が持つ
    const b = (k + 1) * 64;
    const ip = (ch: number, t_: number) =>
      bezierInterp(
        interpolation[b + ch]! / 127,
        interpolation[b + 4 + ch]! / 127,
        interpolation[b + 8 + ch]! / 127,
        interpolation[b + 12 + ch]! / 127,
        t_,
      );
    const tx = ip(0, t), ty = ip(1, t), tz = ip(2, t), tr = ip(3, t);
    const p0 = k * 3, p1 = (k + 1) * 3;
    outT[to] = positions[p0]! + (positions[p1]! - positions[p0]!) * tx;
    outT[to + 1] = positions[p0 + 1]! + (positions[p1 + 1]! - positions[p0 + 1]!) * ty;
    outT[to + 2] = positions[p0 + 2]! + (positions[p1 + 2]! - positions[p0 + 2]!) * tz;
    qSlerp(outR, ro, rotations, k * 4, rotations, (k + 1) * 4, tr);
  }
}
