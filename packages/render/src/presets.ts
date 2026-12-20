/** 見た目のプリセット。ライティング(モデル描画側)とポスト処理の両方を決める。 */
export interface LightingSettings {
  /** 半球環境光の強さ */
  hemi: number;
  /** キーライト(トゥーン陰影)の強さ */
  key: number;
  /** リムライトの強さ */
  rim: number;
  /** スペキュラの倍率 */
  spec: number;
  /** 1 = トゥーンテクスチャ通り、0 = 滑らかなランバート */
  toonStrength: number;
  /** 全体の明るさ */
  brightness: number;
  /** 顔(顔・口・目・瞳など)を持ち上げる強さ */
  faceBoost: number;
  /** 質感(物理ベースの反射・生地のツヤ・肌の透け感)の強さ */
  materialStrength: number;
  sky: [number, number, number];
  ground: [number, number, number];
}

export type ToneMapper = "none" | "neutral";

export interface PostSettings {
  exposure: number;
  tonemap: ToneMapper;
  saturation: number;
  contrast: number;
  vignette: number;
  grain: number;
  /** 背景のグラデーション(上端・下端) */
  background: { top: [number, number, number]; bottom: [number, number, number] };
  bloom: { enabled: boolean; threshold: number; knee: number; intensity: number };
  ssao: { enabled: boolean; radius: number; intensity: number; bias: number };
}

export interface RenderSettings {
  name: string;
  lighting: LightingSettings;
  post: PostSettings;
  edge: boolean;
  edgePx: number;
  shadow: boolean;
}

const SKY: [number, number, number] = [0.80, 0.86, 1.0];
const GROUND: [number, number, number] = [0.55, 0.50, 0.50];

export const PRESETS: Record<string, RenderSettings> = {
  // ライブステージ用: 環境光を抑え、照明(ステージ側)でキャラを照らす。背景はステージが描くので黒。
  live: {
    name: "live",
    lighting: { hemi: 0.05, key: 0.78, rim: 0.0, spec: 0.8, toonStrength: 1, brightness: 1.0, faceBoost: 0.5, materialStrength: 0.85, sky: [0.5, 0.55, 0.8], ground: [0.2, 0.2, 0.25] },
    post: {
      exposure: 1.0, tonemap: "neutral", saturation: 1.08, contrast: 1.1, vignette: 0.3, grain: 0.008,
      background: { top: [0, 0, 0], bottom: [0, 0, 0] },
      bloom: { enabled: true, threshold: 0.95, knee: 0.4, intensity: 0.2 },
      ssao: { enabled: true, radius: 1.3, intensity: 0.5, bias: 0.04 },
    },
    edge: true, edgePx: 1.4, shadow: true,
  },
  "mmd-classic": {
    name: "mmd-classic",
    lighting: { hemi: 0.08, key: 1.0, rim: 0, spec: 0.5, toonStrength: 1, brightness: 1.0, faceBoost: 0, materialStrength: 0, sky: SKY, ground: GROUND },
    post: {
      exposure: 1, tonemap: "none", saturation: 1, contrast: 1, vignette: 0, grain: 0,
      background: { top: [0.93, 0.94, 0.96], bottom: [0.93, 0.94, 0.96] },
      bloom: { enabled: false, threshold: 0.9, knee: 0.3, intensity: 0 },
      ssao: { enabled: false, radius: 1.2, intensity: 0, bias: 0.05 },
    },
    edge: true, edgePx: 1.4, shadow: true,
  },
  toon: {
    name: "toon",
    lighting: { hemi: 0.16, key: 1.0, rim: 0.14, spec: 0.6, toonStrength: 1, brightness: 1.04, faceBoost: 0.25, materialStrength: 0.55, sky: SKY, ground: GROUND },
    post: {
      exposure: 1, tonemap: "neutral", saturation: 1.06, contrast: 1.03, vignette: 0.12, grain: 0.012,
      background: { top: [0.96, 0.97, 0.99], bottom: [0.86, 0.89, 0.94] },
      bloom: { enabled: true, threshold: 0.82, knee: 0.35, intensity: 0.22 },
      ssao: { enabled: true, radius: 1.3, intensity: 0.55, bias: 0.04 },
    },
    edge: true, edgePx: 1.5, shadow: true,
  },
  photoreal: {
    name: "photoreal",
    lighting: { hemi: 0.24, key: 0.82, rim: 0.28, spec: 1.1, toonStrength: 0.2, brightness: 1.0, faceBoost: 0.2, materialStrength: 1.0, sky: SKY, ground: GROUND },
    post: {
      exposure: 0.965, tonemap: "neutral", saturation: 1.04, contrast: 1.08, vignette: 0.3, grain: 0.02,
      background: { top: [0.435, 0.495, 0.615], bottom: [0.705, 0.735, 0.80] },
      bloom: { enabled: true, threshold: 0.7, knee: 0.4, intensity: 0.32 },
      ssao: { enabled: true, radius: 2.0, intensity: 0.9, bias: 0.04 },
    },
    edge: false, edgePx: 1.0, shadow: true,
  },
};

export const PRESET_ORDER = ["mmd-classic", "toon", "photoreal", "live"] as const;

export function clonePreset(name: string): RenderSettings {
  const p = PRESETS[name] ?? PRESETS.toon!;
  return JSON.parse(JSON.stringify(p)) as RenderSettings;
}
