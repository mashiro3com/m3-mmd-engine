import { MorphType, type PmxModel, type PmxMorph } from "../pmx/types";
import type { VmdMorphTrack, VmdMotion } from "../vmd/types";

/** 材質ごとの最終パラメータ(float 数)。diffuse4 / ambient4 / specular(rgb,power)4 / edgeColor4 / edge(size)+pad4 */
export const MATERIAL_PARAM_FLOATS = 20;

class MorphTrackSampler {
  private cursor = 0;
  constructor(private readonly track: VmdMorphTrack) {}
  sample(frame: number): number {
    const { frames, weights } = this.track;
    const n = frames.length;
    if (n === 0) return 0;
    if (frame <= frames[0]!) return weights[0]!;
    if (frame >= frames[n - 1]!) return weights[n - 1]!;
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
    const f0 = frames[k]!, f1 = frames[k + 1]!;
    const t = (frame - f0) / (f1 - f0);
    return weights[k]! + (weights[k + 1]! - weights[k]!) * t;
  }
}

/**
 * モーフ評価: VMD のウェイト → グループ展開 → 頂点/ボーン/材質への反映。
 * 結果はフィールドの配列に書かれ、dirty フラグで更新有無を知らせる。
 */
export class MmdMorphController {
  /** xyz + pad の頂点オフセット(頂点数 × 4) */
  readonly vertexDelta: Float32Array;
  vertexDirty = false;
  /** 材質ごとの最終パラメータ */
  readonly materialParams: Float32Array;
  readonly materialDirty: Uint8Array;
  /** ボーンモーフ(平行移動 xyz / 回転 xyzw) */
  readonly boneMorphT: Float32Array;
  readonly boneMorphR: Float32Array;
  readonly hasBoneMorphs: boolean;

  private readonly morphs: PmxMorph[];
  private readonly nameToIndex = new Map<string, number>();
  private samplers: (MorphTrackSampler | null)[];
  private readonly raw: Float32Array;
  private readonly eff: Float32Array;
  private readonly prevEff: Float32Array;
  private readonly baseMaterial: Float32Array;
  private readonly model: PmxModel;
  private first = true;
  private hasMotion = false;

  constructor(model: PmxModel) {
    this.model = model;
    this.morphs = model.morphs;
    const mc = model.morphs.length;
    model.morphs.forEach((m, i) => { if (!this.nameToIndex.has(m.name)) this.nameToIndex.set(m.name, i); });
    this.samplers = new Array(mc).fill(null);
    this.raw = new Float32Array(mc);
    this.eff = new Float32Array(mc);
    this.prevEff = new Float32Array(mc).fill(Number.NaN);
    this.vertexDelta = new Float32Array(model.vertices.count * 4);
    const nm = model.materials.length;
    this.materialParams = new Float32Array(nm * MATERIAL_PARAM_FLOATS);
    this.baseMaterial = new Float32Array(nm * MATERIAL_PARAM_FLOATS);
    this.materialDirty = new Uint8Array(nm);
    model.materials.forEach((m, i) => {
      const b = i * MATERIAL_PARAM_FLOATS;
      this.baseMaterial.set(m.diffuse, b);
      this.baseMaterial.set(m.ambient, b + 4);
      this.baseMaterial.set([...m.specular, m.shininess], b + 8);
      this.baseMaterial.set(m.edgeColor, b + 12);
      this.baseMaterial[b + 16] = m.edgeSize;
    });
    this.materialParams.set(this.baseMaterial);
    this.boneMorphT = new Float32Array(model.bones.length * 3);
    this.boneMorphR = new Float32Array(model.bones.length * 4);
    for (let i = 0; i < model.bones.length; i++) this.boneMorphR[i * 4 + 3] = 1;
    this.hasBoneMorphs = model.morphs.some((m) => m.type === MorphType.Bone);
  }

  bindMotion(motion: VmdMotion): { unmatched: string[] } {
    this.samplers = new Array(this.morphs.length).fill(null);
    this.hasMotion = true;
    const unmatched: string[] = [];
    for (const [name, track] of motion.morphTracks) {
      const i = this.nameToIndex.get(name);
      if (i === undefined) unmatched.push(name);
      else this.samplers[i] = new MorphTrackSampler(track);
    }
    return { unmatched };
  }

  /** 手動でウェイトを指定する(次の evaluate まで有効)。 */
  setRawWeight(name: string, w: number): void {
    const i = this.nameToIndex.get(name);
    if (i !== undefined) this.raw[i] = w;
  }

  evaluate(frame: number): void {
    const mc = this.morphs.length;
    for (let i = 0; i < mc; i++) {
      const s = this.samplers[i];
      if (s) this.raw[i] = s.sample(frame);
      else if (this.hasMotion) this.raw[i] = 0; // モーション未指定のモーフは 0(手動指定はモーション無しのときだけ有効)
    }
    // グループ/フリップを展開した実効ウェイト
    this.eff.fill(0);
    for (let i = 0; i < mc; i++) if (this.raw[i] !== 0) this.accumulate(i, this.raw[i]!, 0);

    let changed = this.first;
    for (let i = 0; i < mc && !changed; i++) if (this.eff[i] !== this.prevEff[i]) changed = true;
    if (!changed) return;
    this.first = false;
    this.prevEff.set(this.eff);
    this.applyEffective();
  }

  private accumulate(index: number, w: number, depth: number): void {
    const m = this.morphs[index]!;
    if (m.type === MorphType.Group) {
      if (depth >= 4) return;
      for (const o of m.offsets) if (o.type === "group") this.accumulate(o.morphIndex, w * o.weight, depth + 1);
    } else if (m.type === MorphType.Flip) {
      if (depth >= 4 || m.offsets.length === 0 || w <= 0) return;
      const k = Math.min(m.offsets.length - 1, Math.floor(w * m.offsets.length));
      const o = m.offsets[k];
      if (o && o.type === "flip") this.accumulate(o.morphIndex, o.weight, depth + 1);
    } else {
      this.eff[index] = this.eff[index]! + w;
    }
  }

  private applyEffective(): void {
    const { vertexDelta, materialParams, baseMaterial } = this;
    vertexDelta.fill(0);
    this.boneMorphT.fill(0);
    for (let i = 0; i < this.model.bones.length; i++) {
      this.boneMorphR[i * 4] = this.boneMorphR[i * 4 + 1] = this.boneMorphR[i * 4 + 2] = 0;
      this.boneMorphR[i * 4 + 3] = 1;
    }
    const nm = this.model.materials.length;
    // 材質: mul/add を別々に蓄積
    const mul = new Float32Array(nm * MATERIAL_PARAM_FLOATS).fill(1);
    const add = new Float32Array(nm * MATERIAL_PARAM_FLOATS);
    let materialTouched = false;

    for (let mi = 0; mi < this.morphs.length; mi++) {
      const w = this.eff[mi]!;
      if (w === 0) continue;
      const m = this.morphs[mi]!;
      for (const o of m.offsets) {
        switch (o.type) {
          case "vertex": {
            const b = o.vertexIndex * 4;
            vertexDelta[b] = vertexDelta[b]! + o.offset[0] * w;
            vertexDelta[b + 1] = vertexDelta[b + 1]! + o.offset[1] * w;
            vertexDelta[b + 2] = vertexDelta[b + 2]! + o.offset[2] * w;
            break;
          }
          case "bone": {
            const b = o.boneIndex;
            for (let k = 0; k < 3; k++) this.boneMorphT[b * 3 + k] = this.boneMorphT[b * 3 + k]! + o.translation[k]! * w;
            // 回転: 単位から w 倍だけ進めた回転を右から合成(小角近似でなく線形補間+正規化)
            const q = this.boneMorphR;
            let x = o.rotation[0] * w, y = o.rotation[1] * w, z = o.rotation[2] * w, wq = 1 + (o.rotation[3] - 1) * w;
            const l = Math.hypot(x, y, z, wq) || 1;
            x /= l; y /= l; z /= l; wq /= l;
            const ax = q[b * 4]!, ay = q[b * 4 + 1]!, az = q[b * 4 + 2]!, aw = q[b * 4 + 3]!;
            q[b * 4] = aw * x + ax * wq + ay * z - az * y;
            q[b * 4 + 1] = aw * y - ax * z + ay * wq + az * x;
            q[b * 4 + 2] = aw * z + ax * y - ay * x + az * wq;
            q[b * 4 + 3] = aw * wq - ax * x - ay * y - az * z;
            break;
          }
          case "material": {
            materialTouched = true;
            const targets = o.materialIndex < 0 ? Array.from({ length: nm }, (_, i) => i) : [o.materialIndex];
            for (const t of targets) {
              if (t >= nm) continue;
              const b = t * MATERIAL_PARAM_FLOATS;
              const vals: [number, number[]][] = [
                [0, o.diffuse],
                [4, [...o.ambient, 0]],
                [8, [...o.specular, o.shininess]],
                [12, o.edgeColor],
                [16, [o.edgeSize, 0, 0, 0]],
              ];
              for (const [off, v] of vals) {
                for (let k = 0; k < v.length; k++) {
                  if (off === 4 && k === 3) continue;
                  if (o.add) add[b + off + k] = add[b + off + k]! + v[k]! * w;
                  else mul[b + off + k] = mul[b + off + k]! * (1 + (v[k]! - 1) * w);
                }
              }
            }
            break;
          }
          default:
            break; // uv / impulse は未対応
        }
      }
    }
    this.vertexDirty = true;

    // 材質の最終値
    for (let i = 0; i < nm; i++) {
      let dirty = false;
      for (let k = 0; k < MATERIAL_PARAM_FLOATS; k++) {
        const j = i * MATERIAL_PARAM_FLOATS + k;
        const v = materialTouched ? baseMaterial[j]! * mul[j]! + add[j]! : baseMaterial[j]!;
        if (materialParams[j] !== v) { materialParams[j] = v; dirty = true; }
      }
      if (dirty) this.materialDirty[i] = 1;
    }
  }
}
