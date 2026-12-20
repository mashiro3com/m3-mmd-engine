import { type Mat4, lookAtLH, qFromAxisAngle, qMul, qRotate } from "@mmdengine/core";
import type { VmdCameraTrack } from "../vmd/types";
import { bezierInterp } from "./bezier";

export interface MmdCameraPose {
  eye: [number, number, number];
  target: [number, number, number];
  up: [number, number, number];
  /** 垂直画角(ラジアン) */
  fovY: number;
  perspective: boolean;
}

/** VMD カメラモーション。MMD は「注視点 + 回転 + 距離(負)」でカメラを表す。 */
export class MmdCameraAnimation {
  private cursor = 0;
  readonly pose: MmdCameraPose = { eye: [0, 0, 0], target: [0, 0, 0], up: [0, 1, 0], fovY: 0.5, perspective: true };
  private readonly q = new Float32Array(4);
  private readonly qx = new Float32Array(4);
  private readonly qz = new Float32Array(4);
  private readonly v = new Float32Array(3);

  constructor(private readonly track: VmdCameraTrack) {}

  sample(frame: number): MmdCameraPose {
    const { frames, positions, rotations, distance, fov, interpolation, perspective } = this.track;
    const n = frames.length;
    let k = this.cursor;
    if (k >= n || frames[k]! > frame) {
      let lo = 0, hi = n - 1;
      k = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (frames[mid]! <= frame) { k = mid; lo = mid + 1; } else hi = mid - 1;
      }
    } else {
      while (k + 1 < n && frames[k + 1]! <= frame) k++;
    }
    this.cursor = k;

    let px: number, py: number, pz: number, rx: number, ry: number, rz: number, d: number, fv: number;
    if (k >= n - 1 || frame <= frames[k]!) {
      const i = Math.min(k, n - 1);
      [px, py, pz] = [positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!];
      [rx, ry, rz] = [rotations[i * 3]!, rotations[i * 3 + 1]!, rotations[i * 3 + 2]!];
      d = distance[i]!; fv = fov[i]!;
    } else {
      const t = (frame - frames[k]!) / (frames[k + 1]! - frames[k]!);
      const b = (k + 1) * 24;
      // チャンネル順: X, Y, Z, 回転, 距離, 画角。各 4 byte = x1, x2, y1, y2
      const ip = (c: number) =>
        bezierInterp(
          interpolation[b + c * 4]! / 127, interpolation[b + c * 4 + 2]! / 127,
          interpolation[b + c * 4 + 1]! / 127, interpolation[b + c * 4 + 3]! / 127, t,
        );
      const tx = ip(0), ty = ip(1), tz = ip(2), tr = ip(3), td = ip(4), tf = ip(5);
      const lerp = (a: number, c: number, s: number) => a + (c - a) * s;
      const a = k * 3, c = (k + 1) * 3;
      px = lerp(positions[a]!, positions[c]!, tx);
      py = lerp(positions[a + 1]!, positions[c + 1]!, ty);
      pz = lerp(positions[a + 2]!, positions[c + 2]!, tz);
      rx = lerp(rotations[a]!, rotations[c]!, tr);
      ry = lerp(rotations[a + 1]!, rotations[c + 1]!, tr);
      rz = lerp(rotations[a + 2]!, rotations[c + 2]!, tr);
      d = lerp(distance[k]!, distance[k + 1]!, td);
      fv = lerp(fov[k]!, fov[k + 1]!, tf);
    }

    // R = Ry * Rx * Rz (D3DXMatrixRotationYawPitchRoll と同じ)
    const { q, qx, qz, v } = this;
    qFromAxisAngle(q, 0, 0, 1, 0, ry);
    qFromAxisAngle(qx, 0, 1, 0, 0, rx);
    qFromAxisAngle(qz, 0, 0, 0, 1, rz);
    qMul(q, 0, q, 0, qx, 0);
    qMul(q, 0, q, 0, qz, 0);
    // 距離 0 だと視点と注視点が重なり向きが失われる(一人称カメラ)。向きは回転で決まるので、ごく小さい距離を保つ
    if (d > -0.01) d = -0.01;
    qRotate(v, 0, q, 0, 0, 0, d);
    const p = this.pose;
    p.target = [px, py, pz];
    p.eye = [px + v[0]!, py + v[1]!, pz + v[2]!];
    qRotate(v, 0, q, 0, 0, 1, 0);
    p.up = [v[0]!, v[1]!, v[2]!];
    p.fovY = (fv * Math.PI) / 180;
    p.perspective = perspective[Math.min(k, n - 1)] === 1;
    return p;
  }

  view(pose: MmdCameraPose, out?: Mat4): Mat4 {
    return lookAtLH(pose.eye, pose.target, pose.up, out);
  }
}
