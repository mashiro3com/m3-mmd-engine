import type { ReactorState } from "./audio-reactor";

export type FixtureRole = "top" | "mid" | "front" | "side" | "floor";

export interface Fixture {
  name: string;
  role: FixtureRole;
  /** エンジン座標 */
  pos: [number, number, number];
  index: number;
}

export interface Beam {
  pos: [number, number, number];
  dir: [number, number, number];
  tanHalf: number;
  length: number;
  color: [number, number, number];
  intensity: number;
}

export interface LightShowConfig {
  palette: [number, number, number][];
  /** 光の届く長さ(エンジン単位) */
  beamLength?: number;
  /** 全体の強さ */
  gain?: number;
}

const norm = (v: [number, number, number]): [number, number, number] => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};
const hash = (n: number): number => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };

/**
 * 曲に依存しない照明ショー: 小節(ビート 16 回)ごとにパターンを切り替え、ビートで首を振り、色を回す。
 * 出力は「ビームの一覧」で、描画側(StageRenderer)がそのまま使う。
 */
export class LightShow {
  readonly beams: Beam[] = [];
  private dirs: [number, number, number][] = [];
  private cfg: Required<LightShowConfig>;
  /** 舞台の中心(エンジン座標)。ここを狙うパターンがある */
  center: [number, number, number] = [0, 12, 0];

  constructor(readonly fixtures: Fixture[], cfg: LightShowConfig) {
    this.cfg = { beamLength: 230, gain: 1, ...cfg };
    for (const f of fixtures) {
      this.dirs.push(f.role === "floor" ? [0, 1, 0] : [0, -1, -0.2]);
      this.beams.push({ pos: f.pos, dir: this.dirs[this.dirs.length - 1]!, tanHalf: 0.1, length: this.cfg.beamLength, color: [1, 1, 1], intensity: 0 });
    }
  }

  /** 毎フレーム呼ぶ。eye はカメラ位置(エンジン座標)。 */
  update(dt: number, time: number, r: ReactorState, eye: ArrayLike<number>): void {
    const { palette, gain } = this.cfg;
    const bar = Math.floor(r.beatCount / 16);
    const phraseStep = Math.floor(r.beatCount / 4);
    const sweep = Math.sin(time * 0.9);
    const energy = Math.min(1, r.level * 2.2 + 0.15);

    this.fixtures.forEach((f, i) => {
      const side = f.pos[0] < 0 ? -1 : 1;
      const u = (f.pos[0] / 160); // -1..1 程度
      const pattern = (bar + (f.role === "mid" ? 1 : f.role === "front" ? 2 : f.role === "side" ? 3 : 0)) % 5;
      let target: [number, number, number];
      let tanHalf = 0.09 + 0.05 * hash(i);

      if (f.role === "floor") {
        // 床の器具は上向きに扇状に振る
        const a = Math.sin(time * 0.7 + i * 0.9) * 0.55 + side * 0.15;
        const b = Math.cos(time * 0.5 + i * 0.6) * 0.35;
        target = [f.pos[0] + Math.sin(a) * 160, f.pos[1] + 170, f.pos[2] - 40 + b * 120];
        tanHalf = 0.07;
      } else {
        switch (pattern) {
          case 0: // 舞台を囲んで照らす
            target = [this.center[0] + Math.sin(time * 0.6 + i) * 30, 4, this.center[2] + Math.cos(time * 0.8 + i * 1.3) * 25];
            tanHalf = 0.16;
            break;
          case 1: // 客席側へ扇状に振る
            target = [u * 140 + sweep * 90 + Math.sin(i) * 20, 2, -140 + 30 * Math.cos(time + i)];
            tanHalf = 0.09;
            break;
          case 2: // 左右でクロス
            target = [-u * 120 + Math.sin(time * 1.3) * 25, 8, -60];
            tanHalf = 0.1;
            break;
          case 3: // 上空へ放射
            target = [f.pos[0] + Math.sin(i * 1.7 + time) * 170, f.pos[1] + 140, f.pos[2] - 90];
            tanHalf = 0.08;
            break;
          default: // カメラ(客席)へ向ける: ブラインダー
            target = [eye[0]! + Math.sin(time * 1.5 + i) * 40, eye[1]! + Math.cos(time + i) * 20, eye[2]!];
            tanHalf = 0.12;
        }
      }
      // ビートで素早く追従、普段はなめらか
      const want = norm([target[0] - f.pos[0], target[1] - f.pos[1], target[2] - f.pos[2]]);
      const k = 1 - Math.exp(-dt * (2.5 + 9 * r.beat));
      const d = this.dirs[i]!;
      d[0] += (want[0] - d[0]) * k; d[1] += (want[1] - d[1]) * k; d[2] += (want[2] - d[2]) * k;
      const nd = norm(d);
      d[0] = nd[0]; d[1] = nd[1]; d[2] = nd[2];

      // 色: 器具ごとにずらしてパレットを回す。強いビートで白に寄せる
      const ci = (i + Math.floor(r.beatCount / 8) + (f.role === "floor" ? 2 : 0)) % palette.length;
      const c = palette[ci]!;
      const white = Math.pow(r.beat, 3) * 0.45;
      // 強度: 音量 + ビート + 一部の器具だけ瞬間的に点滅
      const flash = hash(i * 17 + phraseStep * 3.1) > 0.82 ? r.beat * 1.5 : 0;
      const base = (0.22 + 0.95 * energy + 0.9 * r.beat + flash) * gain;
      const b = this.beams[i]!;
      b.pos = f.pos; b.dir = nd;
      b.tanHalf += (tanHalf - b.tanHalf) * (1 - Math.exp(-dt * 3));
      b.length = this.cfg.beamLength;
      b.color = [c[0] + (1 - c[0]) * white, c[1] + (1 - c[1]) * white, c[2] + (1 - c[2]) * white];
      b.intensity = Math.min(3.2, base);
    });
  }

  /** キャラクターに当てる左右 2 灯の色と強さ(後ろ上方から) */
  rimLights(r: ReactorState): { a: { dir: [number, number, number]; color: [number, number, number]; intensity: number }; b: { dir: [number, number, number]; color: [number, number, number]; intensity: number } } {
    const pick = (side: number) => {
      const bs = this.beams.filter((b, i) => this.fixtures[i]!.role === "top" && Math.sign(b.pos[0] || 1) === side && b.intensity > 0.05);
      if (!bs.length) return { color: [0.6, 0.6, 0.8] as [number, number, number], strength: 0.3 };
      const c: [number, number, number] = [0, 0, 0];
      let w = 0;
      for (const b of bs) { c[0] += b.color[0] * b.intensity; c[1] += b.color[1] * b.intensity; c[2] += b.color[2] * b.intensity; w += b.intensity; }
      return { color: [c[0] / w, c[1] / w, c[2] / w] as [number, number, number], strength: w / bs.length };
    };
    const A = pick(-1), B = pick(1);
    const k = 0.55 + 0.9 * r.level + 0.7 * r.beat;
    return {
      a: { dir: norm([-0.7, 0.55, 0.55]), color: A.color, intensity: Math.min(1.6, k * Math.min(1, A.strength)) },
      b: { dir: norm([0.7, 0.55, 0.55]), color: B.color, intensity: Math.min(1.6, k * Math.min(1, B.strength)) },
    };
  }
}
