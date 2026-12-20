import {
  mat4FromQuatTranslation,
  qConj,
  qCopy,
  qFromAxisAngle,
  qIdentity,
  qMul,
  qNormalize,
  qRotate,
  qSlerp,
} from "@mmdengine/core";
import { BoneFlag, type PmxModel } from "../pmx/types";
import type { VmdMotion } from "../vmd/types";
import { BoneTrackSampler } from "./bone-sampler";

interface IkLink {
  bone: number;
  /** 単軸制限なら 0/1/2(X/Y/Z)、それ以外は -1 */
  axis: number;
  min: number;
  max: number;
  planeAngle: number;
}

interface IkSolver {
  bone: number;
  target: number;
  loop: number;
  limitAngle: number;
  links: IkLink[];
  /** 最上位リンクから target までの更新経路(親→子の順) */
  path: Int32Array;
}

const _v = new Float32Array(3);
const _q = new Float32Array(4);
const _q2 = new Float32Array(4);

/**
 * MMD ボーンソルバ: VMD サンプリング → 付与 → IK → グローバル姿勢 → スキン行列。
 * 回転は (x,y,z,w) のクォータニオン、座標系は PMX と同じ左手系。
 */
export class MmdSkeleton {
  readonly boneCount: number;
  readonly boneNames: string[];
  /** 16 float × boneCount(列優先)。GPU の storage buffer にそのままアップロードできる。 */
  readonly skinMatrices: Float32Array;

  private readonly parent: Int32Array;
  private readonly restPos: Float32Array;
  private readonly restOffset: Float32Array;
  private readonly order: Int32Array;
  private readonly animT: Float32Array;
  private readonly animR: Float32Array;
  private readonly ikR: Float32Array;
  private readonly appR: Float32Array;
  private readonly appT: Float32Array;
  private readonly locT: Float32Array;
  private readonly locR: Float32Array;
  private readonly gT: Float32Array;
  private readonly gR: Float32Array;

  private readonly appendParent: Int32Array;
  private readonly appendRatio: Float32Array;
  private readonly appendRot: Uint8Array;
  private readonly appendTrans: Uint8Array;
  private readonly iks: IkSolver[] = [];
  private readonly ikByBone: Int32Array;
  private readonly ikEnabled: Uint8Array;
  private readonly physicsOverride: Uint8Array;
  private physicsOverrideCount = 0;

  private samplers: (BoneTrackSampler | null)[];
  private morph: { t: Float32Array; r: Float32Array } | null = null;
  private motion: VmdMotion | null = null;
  private readonly nameToIndex = new Map<string, number>();

  constructor(model: PmxModel) {
    const bones = model.bones;
    const n = (this.boneCount = bones.length);
    this.boneNames = bones.map((b) => b.name);
    bones.forEach((b, i) => {
      if (!this.nameToIndex.has(b.name)) this.nameToIndex.set(b.name, i);
    });
    this.skinMatrices = new Float32Array(n * 16);
    this.parent = new Int32Array(n);
    this.restPos = new Float32Array(n * 3);
    this.restOffset = new Float32Array(n * 3);
    this.animT = new Float32Array(n * 3);
    this.animR = new Float32Array(n * 4);
    this.ikR = new Float32Array(n * 4);
    this.appR = new Float32Array(n * 4);
    this.appT = new Float32Array(n * 3);
    this.locT = new Float32Array(n * 3);
    this.locR = new Float32Array(n * 4);
    this.gT = new Float32Array(n * 3);
    this.gR = new Float32Array(n * 4);
    this.appendParent = new Int32Array(n).fill(-1);
    this.appendRatio = new Float32Array(n);
    this.appendRot = new Uint8Array(n);
    this.appendTrans = new Uint8Array(n);
    this.ikByBone = new Int32Array(n).fill(-1);
    this.ikEnabled = new Uint8Array(n).fill(1);
    this.physicsOverride = new Uint8Array(n);
    this.samplers = new Array(n).fill(null);

    for (let i = 0; i < n; i++) {
      const b = bones[i]!;
      this.parent[i] = b.parentIndex;
      this.restPos.set(b.position, i * 3);
      const p = b.parentIndex;
      for (let k = 0; k < 3; k++) {
        this.restOffset[i * 3 + k] = b.position[k]! - (p >= 0 ? bones[p]!.position[k]! : 0);
      }
      qIdentity(this.animR, i * 4);
      qIdentity(this.ikR, i * 4);
      qIdentity(this.appR, i * 4);
      qIdentity(this.locR, i * 4);
      qIdentity(this.gR, i * 4);
      if (b.appendParentIndex >= 0) {
        this.appendParent[i] = b.appendParentIndex;
        this.appendRatio[i] = b.appendRatio;
        this.appendRot[i] = b.flags & BoneFlag.InheritRotation ? 1 : 0;
        this.appendTrans[i] = b.flags & BoneFlag.InheritTranslation ? 1 : 0;
      }
    }

    // 変形順: 物理前 → 物理後、それぞれ 変形階層 → index
    const idx = Array.from({ length: n }, (_, i) => i);
    idx.sort((a, b) => {
      const ba = bones[a]!, bb = bones[b]!;
      const pa = ba.flags & BoneFlag.AfterPhysics ? 1 : 0, pb = bb.flags & BoneFlag.AfterPhysics ? 1 : 0;
      return pa - pb || ba.layer - bb.layer || a - b;
    });
    this.order = Int32Array.from(idx);

    for (let i = 0; i < n; i++) {
      const ik = bones[i]!.ik;
      if (!ik) continue;
      const links: IkLink[] = ik.links.map((l) => {
        let axis = -1, min = 0, max = 0;
        if (l.limit) {
          const { min: mn, max: mx } = l.limit;
          const nz = [0, 1, 2].filter((k) => mn[k] !== 0 || mx[k] !== 0);
          if (nz.length === 1) { axis = nz[0]!; min = mn[axis]!; max = mx[axis]!; }
        }
        return { bone: l.boneIndex, axis, min, max, planeAngle: 0 };
      });
      // 更新経路: target から最上位リンクまで親を辿る
      const top = links[links.length - 1]!.bone;
      const path: number[] = [];
      for (let c = ik.targetIndex; c >= 0; c = this.parent[c]!) {
        path.push(c);
        if (c === top) break;
      }
      if (path[path.length - 1] !== top) path.length = 0, path.push(...links.map((l) => l.bone).reverse());
      path.reverse();
      // 角度制限付きリンクは CCD の収束が遅い(膝が伸びた姿勢など)ので反復上限を引き上げ、収束すれば早期終了する
      const limited = links.some((l) => l.axis >= 0);
      this.ikByBone[i] = this.iks.length;
      this.iks.push({
        bone: i,
        target: ik.targetIndex,
        loop: limited ? Math.max(ik.loopCount, 100) : ik.loopCount,
        limitAngle: ik.limitAngle,
        links,
        path: Int32Array.from(path),
      });
    }
    this.evaluate(0);
  }

  /** モーションを割り当てる。PMX に無いボーン名のトラックは無視する。 */
  bindMotion(motion: VmdMotion): { unmatched: string[] } {
    this.motion = motion;
    this.samplers = new Array(this.boneCount).fill(null);
    const unmatched: string[] = [];
    for (const [name, track] of motion.boneTracks) {
      const i = this.nameToIndex.get(name);
      if (i === undefined) unmatched.push(name);
      else this.samplers[i] = new BoneTrackSampler(track);
    }
    return { unmatched };
  }

  /** ボーンモーフ(平行移動/回転)をアニメ値に上乗せする。null で解除。 */
  setBoneMorphs(t: Float32Array | null, r?: Float32Array): void {
    this.morph = t && r ? { t, r } : null;
  }

  /** ボーンのグローバル回転(x,y,z,w × ボーン数)。SDEF 用。 */
  get boneRotations(): Float32Array {
    return this.gR;
  }

  boneIndex(name: string): number {
    return this.nameToIndex.get(name) ?? -1;
  }

  /** ワールド(モデル空間)位置。デバッグ/テスト用。 */
  globalPosition(i: number, out: Float32Array | number[] = new Float32Array(3)): Float32Array | number[] {
    out[0] = this.gT[i * 3]!; out[1] = this.gT[i * 3 + 1]!; out[2] = this.gT[i * 3 + 2]!;
    return out;
  }
  localRotation(i: number, out: Float32Array | number[] = new Float32Array(4)): Float32Array | number[] {
    for (let k = 0; k < 4; k++) out[k] = this.locR[i * 4 + k]!;
    return out;
  }

  /** frame は 30fps 基準のフレーム番号(小数可)。物理を使わない場合はこれだけ呼ぶ。 */
  evaluate(frame: number): void {
    this.evaluateAnimation(frame);
    this.finalize();
  }

  /**
   * フェーズ 1: アニメーション/付与/IK を評価してグローバル姿勢を確定する(物理前の姿勢)。
   * 物理を使う場合は、この後に boneGlobalT/R を読んで物理を進め、setBoneGlobal で結果を戻し、finalize() を呼ぶ。
   */
  evaluateAnimation(frame: number): void {
    this.physicsOverride.fill(0);
    this.physicsOverrideCount = 0;
    const n = this.boneCount;
    // 1. アニメーション値、IK 状態のリセット
    for (let i = 0; i < n; i++) {
      const s = this.samplers[i];
      if (s) s.sample(frame, this.animT, i * 3, this.animR, i * 4);
      else {
        this.animT[i * 3] = this.animT[i * 3 + 1] = this.animT[i * 3 + 2] = 0;
        qIdentity(this.animR, i * 4);
      }
      qIdentity(this.ikR, i * 4);
      qIdentity(this.appR, i * 4);
      this.appT[i * 3] = this.appT[i * 3 + 1] = this.appT[i * 3 + 2] = 0;
    }
    if (this.morph) {
      const { t, r } = this.morph;
      for (let i = 0; i < n; i++) {
        this.animT[i * 3] = this.animT[i * 3]! + t[i * 3]!;
        this.animT[i * 3 + 1] = this.animT[i * 3 + 1]! + t[i * 3 + 1]!;
        this.animT[i * 3 + 2] = this.animT[i * 3 + 2]! + t[i * 3 + 2]!;
        if (r[i * 4 + 3] !== 1) qMul(this.animR, i * 4, this.animR, i * 4, r, i * 4);
      }
    }
    this.applyIkSwitches(frame);

    // 2. 変形順に 付与 → ローカル → グローバル → IK
    for (let k = 0; k < n; k++) {
      const i = this.order[k]!;
      this.updateAppend(i);
      this.updateLocal(i);
      this.updateGlobal(i);
      const ik = this.ikByBone[i]!;
      if (ik >= 0 && this.ikEnabled[i]) this.solveIk(this.iks[ik]!);
    }
    // 3. IK が親側のローカルを変えたので、全ボーンのグローバルを親→子で再計算
    for (let k = 0; k < n; k++) this.updateGlobalSafe(this.order[k]!);
  }

  /** フェーズ 2: 物理で上書きされたボーンを尊重して子孫のグローバルを再計算し、スキン行列を書く。 */
  finalize(): void {
    if (this.physicsOverrideCount > 0) {
      for (let k = 0; k < this.boneCount; k++) {
        const i = this.order[k]!;
        if (!this.physicsOverride[i]) this.updateGlobalSafe(i);
      }
    }
    this.writeSkinMatrices();
  }

  /** ボーンのグローバル回転/平行移動(モデル空間)。物理が参照する。 */
  get boneGlobalT(): Float32Array {
    return this.gT;
  }
  get boneGlobalR(): Float32Array {
    return this.gR;
  }

  /** 物理の結果でボーンのグローバル姿勢を上書きする(evaluateAnimation の後、finalize の前)。 */
  setBoneGlobal(i: number, tx: number, ty: number, tz: number, qx: number, qy: number, qz: number, qw: number): void {
    this.gT[i * 3] = tx; this.gT[i * 3 + 1] = ty; this.gT[i * 3 + 2] = tz;
    this.gR[i * 4] = qx; this.gR[i * 4 + 1] = qy; this.gR[i * 4 + 2] = qz; this.gR[i * 4 + 3] = qw;
    if (!this.physicsOverride[i]) { this.physicsOverride[i] = 1; this.physicsOverrideCount++; }
  }

  private applyIkSwitches(frame: number): void {
    const m = this.motion;
    if (!m || m.ikFrames.length === 0) return;
    // frame 以前で最新のキー
    const f = m.ikFrames;
    let lo = 0, hi = f.length - 1, k = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (f[mid]!.frame <= frame) { k = mid; lo = mid + 1; } else hi = mid - 1;
    }
    if (k < 0) return;
    for (const e of f[k]!.ik) {
      const bi = this.nameToIndex.get(e.name);
      if (bi !== undefined) this.ikEnabled[bi] = e.enabled ? 1 : 0;
    }
  }

  private updateAppend(i: number): void {
    const p = this.appendParent[i]!;
    if (p < 0) return;
    const r = this.appendRatio[i]!;
    if (this.appendRot[i]) {
      // 付与元の最終ローカル回転(IK・付与込み)
      if (r >= 0) {
        qIdentity(_q, 0);
        qSlerp(this.appR, i * 4, _q, 0, this.locR, p * 4, r);
      } else {
        qConj(_q2, 0, this.locR, p * 4);
        qIdentity(_q, 0);
        qSlerp(this.appR, i * 4, _q, 0, _q2, 0, -r);
      }
    }
    if (this.appendTrans[i]) {
      for (let k = 0; k < 3; k++) {
        this.appT[i * 3 + k] = (this.locT[p * 3 + k]! - this.restOffset[p * 3 + k]!) * r;
      }
    }
  }

  /** ローカル回転 = IK × アニメ × 付与 */
  private computeLocalRot(i: number): void {
    qMul(_q, 0, this.ikR, i * 4, this.animR, i * 4);
    qMul(this.locR, i * 4, _q, 0, this.appR, i * 4);
    qNormalize(this.locR, i * 4);
  }

  private updateLocal(i: number): void {
    this.computeLocalRot(i);
    for (let k = 0; k < 3; k++) {
      this.locT[i * 3 + k] = this.restOffset[i * 3 + k]! + this.animT[i * 3 + k]! + this.appT[i * 3 + k]!;
    }
  }

  private updateGlobal(i: number): void {
    const p = this.parent[i]!;
    if (p < 0) {
      qCopy(this.gR, i * 4, this.locR, i * 4);
      for (let k = 0; k < 3; k++) this.gT[i * 3 + k] = this.locT[i * 3 + k]!;
      return;
    }
    qRotate(_v, 0, this.gR, p * 4, this.locT[i * 3]!, this.locT[i * 3 + 1]!, this.locT[i * 3 + 2]!);
    this.gT[i * 3] = this.gT[p * 3]! + _v[0]!;
    this.gT[i * 3 + 1] = this.gT[p * 3 + 1]! + _v[1]!;
    this.gT[i * 3 + 2] = this.gT[p * 3 + 2]! + _v[2]!;
    qMul(this.gR, i * 4, this.gR, p * 4, this.locR, i * 4);
    qNormalize(this.gR, i * 4);
  }

  /** 親が先に更新されている前提のグローバル更新(順序が保証されない場合は親を先に再帰)。 */
  private updateGlobalSafe(i: number): void {
    const p = this.parent[i]!;
    if (p >= 0 && p > i) this.updateGlobalSafe(p); // PMX では稀。親 index が後ろの場合
    this.updateGlobal(i);
  }

  private solveIk(ik: IkSolver): void {
    const { links, target, loop, limitAngle, path } = ik;
    for (const l of links) {
      qIdentity(this.ikR, l.bone * 4);
      l.planeAngle = 0;
      this.computeLocalRot(l.bone);
    }
    this.updatePath(path);

    const gx = this.gT[ik.bone * 3]!, gy = this.gT[ik.bone * 3 + 1]!, gz = this.gT[ik.bone * 3 + 2]!;
    for (let it = 0; it < loop; it++) {
      for (const l of links) {
        if (l.bone === target) continue;
        if (l.axis >= 0) this.solvePlane(l, it, target, gx, gy, gz, limitAngle);
        else this.solveFree(l, target, gx, gy, gz, limitAngle);
        this.updatePath(path);
      }
      const dx = this.gT[target * 3]! - gx, dy = this.gT[target * 3 + 1]! - gy, dz = this.gT[target * 3 + 2]! - gz;
      if (dx * dx + dy * dy + dz * dz < 1e-6) break;
    }
  }

  private updatePath(path: Int32Array): void {
    for (let k = 0; k < path.length; k++) this.updateGlobal(path[k]!);
  }

  /** ワールド座標 p を link のローカル空間に変換して正規化して out に書く。長さを返す。 */
  private toLinkLocal(out: Float32Array, link: number, px: number, py: number, pz: number): number {
    qConj(_q2, 0, this.gR, link * 4);
    qRotate(out, 0, _q2, 0, px - this.gT[link * 3]!, py - this.gT[link * 3 + 1]!, pz - this.gT[link * 3 + 2]!);
    const l = Math.hypot(out[0]!, out[1]!, out[2]!);
    if (l > 1e-12) { out[0] = out[0]! / l; out[1] = out[1]! / l; out[2] = out[2]! / l; }
    return l;
  }

  private readonly le = new Float32Array(3);
  private readonly lt = new Float32Array(3);

  private solveFree(l: IkLink, target: number, gx: number, gy: number, gz: number, limitAngle: number): void {
    const { le, lt } = this;
    this.toLinkLocal(le, l.bone, this.gT[target * 3]!, this.gT[target * 3 + 1]!, this.gT[target * 3 + 2]!);
    this.toLinkLocal(lt, l.bone, gx, gy, gz);
    const dot = Math.max(-1, Math.min(1, le[0]! * lt[0]! + le[1]! * lt[1]! + le[2]! * lt[2]!));
    let angle = Math.acos(dot);
    if (angle < 1e-5) return;
    angle = Math.min(angle, limitAngle);
    let ax = le[1]! * lt[2]! - le[2]! * lt[1]!, ay = le[2]! * lt[0]! - le[0]! * lt[2]!, az = le[0]! * lt[1]! - le[1]! * lt[0]!;
    const al = Math.hypot(ax, ay, az);
    if (al < 1e-8) return;
    ax /= al; ay /= al; az /= al;
    const b = l.bone * 4;
    qFromAxisAngle(_q, 0, ax, ay, az, angle);
    // chainRot = ikR * animR * rot → ikR = chainRot * animR^-1
    qMul(_q2, 0, this.ikR, b, this.animR, b);
    qMul(_q2, 0, _q2, 0, _q, 0);
    qConj(_q, 0, this.animR, b);
    qMul(this.ikR, b, _q2, 0, _q, 0);
    qNormalize(this.ikR, b);
    this.computeLocalRot(l.bone);
  }

  /** 単軸制限(膝など)。軸まわりの角度を直接管理して範囲内に収める。 */
  private solvePlane(l: IkLink, it: number, target: number, gx: number, gy: number, gz: number, limitAngle: number): void {
    const { le, lt } = this;
    this.toLinkLocal(le, l.bone, this.gT[target * 3]!, this.gT[target * 3 + 1]!, this.gT[target * 3 + 2]!);
    this.toLinkLocal(lt, l.bone, gx, gy, gz);
    const dot = Math.max(-1, Math.min(1, le[0]! * lt[0]! + le[1]! * lt[1]! + le[2]! * lt[2]!));
    let angle = Math.acos(dot);
    if (angle < 1e-5) return;
    angle = Math.min(angle, limitAngle);

    const axis = l.axis;
    const ax = axis === 0 ? 1 : 0, ay = axis === 1 ? 1 : 0, az = axis === 2 ? 1 : 0;
    // +angle / -angle のどちらが目標に近づくか
    qFromAxisAngle(_q, 0, ax, ay, az, angle);
    qRotate(_v, 0, _q, 0, le[0]!, le[1]!, le[2]!);
    const d1 = _v[0]! * lt[0]! + _v[1]! * lt[1]! + _v[2]! * lt[2]!;
    qFromAxisAngle(_q, 0, ax, ay, az, -angle);
    qRotate(_v, 0, _q, 0, le[0]!, le[1]!, le[2]!);
    const d2 = _v[0]! * lt[0]! + _v[1]! * lt[1]! + _v[2]! * lt[2]!;

    let newAngle = l.planeAngle + (d1 > d2 ? angle : -angle);
    if (it === 0 && (newAngle < l.min || newAngle > l.max)) {
      if (-newAngle > l.min && -newAngle < l.max) newAngle = -newAngle;
      else {
        const half = (l.min + l.max) * 0.5;
        if (Math.abs(half - newAngle) > Math.abs(half + newAngle)) newAngle = -newAngle;
      }
    }
    newAngle = Math.max(l.min, Math.min(l.max, newAngle));
    l.planeAngle = newAngle;

    const b = l.bone * 4;
    qFromAxisAngle(_q, 0, ax, ay, az, newAngle);
    qConj(_q2, 0, this.animR, b);
    qMul(this.ikR, b, _q, 0, _q2, 0);
    qNormalize(this.ikR, b);
    this.computeLocalRot(l.bone);
  }

  private writeSkinMatrices(): void {
    const n = this.boneCount;
    for (let i = 0; i < n; i++) {
      // M = G * T(-rest) → 平行移動 = gT - R * rest
      qRotate(_v, 0, this.gR, i * 4, this.restPos[i * 3]!, this.restPos[i * 3 + 1]!, this.restPos[i * 3 + 2]!);
      mat4FromQuatTranslation(
        this.skinMatrices, i * 16, this.gR, i * 4,
        this.gT[i * 3]! - _v[0]!, this.gT[i * 3 + 1]! - _v[1]!, this.gT[i * 3 + 2]! - _v[2]!,
      );
    }
  }
}
