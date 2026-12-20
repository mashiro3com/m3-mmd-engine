import type { PmxModel } from "../pmx/types";

/** 材質の種類。見た目の質感(シェーダーの分岐)を決める。 */
export type MaterialKind = "none" | "skin" | "cloth" | "satin" | "glossy" | "metal" | "hair" | "eye";

export interface MaterialProfile {
  kind: MaterialKind;
  /** シェーダーに渡す番号(0 = 質感なし) */
  code: number;
  roughness: number;
  /** 反射の強さ(0..1) */
  specular: number;
  /** 布の縁にできる柔らかいツヤ(シーン) */
  sheen: number;
  /** 微細な凹凸の強さ */
  bump: number;
  /** 凹凸の細かさ(UV 1 周あたりの繰り返し数) */
  bumpScale: number;
  /** 皮下散乱(肌の透け感) */
  sss: number;
  metallic: number;
  /**
   * 織り目などの「生地の濃淡」の強さ(0 で無し)。光を曲げずに明るさだけを揺らし、
   * 織り目が画素より細かくなる遠景では自動で消える(縞・点にならない)。
   */
  micro: number;
}

/**
 * 注意: 微細な凹凸(bump)は既定で 0。織り目などの高周波の凹凸は、動く映像では点や縞(モアレ)に見えやすい。
 * 近景だけで使いたい場合に、材質の種類ごとに値を上げる(布は 0.05〜0.1 程度から)。
 */
export const PROFILES: Record<MaterialKind, MaterialProfile> = {
  none: { kind: "none", code: 0, roughness: 1, specular: 0, sheen: 0, bump: 0, bumpScale: 1, sss: 0, metallic: 0, micro: 0 },
  skin: { kind: "skin", code: 1, roughness: 0.5, specular: 0.42, sheen: 0.08, bump: 0, bumpScale: 260, sss: 0.4, metallic: 0, micro: 0 },
  cloth: { kind: "cloth", code: 2, roughness: 0.82, specular: 0.1, sheen: 0.6, bump: 0, bumpScale: 110, sss: 0, metallic: 0, micro: 0.1 },
  satin: { kind: "satin", code: 3, roughness: 0.3, specular: 0.75, sheen: 0.3, bump: 0, bumpScale: 120, sss: 0, metallic: 0, micro: 0 },
  glossy: { kind: "glossy", code: 4, roughness: 0.18, specular: 1, sheen: 0, bump: 0.03, bumpScale: 60, sss: 0, metallic: 0, micro: 0 },
  metal: { kind: "metal", code: 5, roughness: 0.25, specular: 1, sheen: 0, bump: 0.02, bumpScale: 60, sss: 0, metallic: 1, micro: 0 },
  hair: { kind: "hair", code: 6, roughness: 0.35, specular: 0.8, sheen: 0.25, bump: 0, bumpScale: 1, sss: 0, metallic: 0, micro: 0 },
  eye: { kind: "eye", code: 7, roughness: 0.08, specular: 1, sheen: 0, bump: 0, bumpScale: 1, sss: 0, metallic: 0, micro: 0 },
};

/**
 * 材質名(日本語・中国語・英語)とテクスチャ名から、質感の種類を推定する。
 * 判定の順序が重要(例: メガネは「目」を含まないが、先に艶物として確定させる)。
 * 合わないモデルは、材質ごとの上書き(overrides)で直す。
 */
export function classifyMaterial(name: string, nameEn = "", texture = ""): MaterialKind {
  const s = `${name} ${nameEn}`.toLowerCase();
  const t = texture.toLowerCase();
  if (/影|shadow|光|glow|spa|透明|hide|消/.test(s) && !/眼|目/.test(s)) return "none";
  if (/メガネ|眼鏡|眼镜|镜片|鏡片|サングラス|glass|lens/.test(s)) return "glossy";
  if (/涙|泪|tear/.test(s)) return "glossy";
  if (/瞳|目|眼|eye|pupil|iris|^hl$|\bhl\b|ハイライト|highlight/.test(s)) return "eye";
  if (/髮|髪|hair|bang|前髪|後髪|ツインテ/.test(s) || /hair/.test(t)) return "hair";
  if (/黑丝|黒丝|丝袜|絲|黒タイツ/.test(s)) return "satin"; // 中国語の「黒ストッキング」
  if (/face|顔|肌|skin|body|体|^base$|口|mouth|歯|teeth|舌|tongue|照れ|blush|頬|cheek/.test(s) || /(^|[\\/_])(skin|face|body)\b/.test(t)) return "skin";
  if (/金属|metal|ring|chain|zip|ファスナー|バックル|buckle|金具|gold|silver|ピアス|earring|ボタン|button|badge|ブローチ|brooch/.test(s)) return "metal";
  if (/ストッキング|タイツ|stocking|tights|ニーソ|ソックス|socks?|ブーツ|boots?|shoes?|靴|glove|手袋|leather|レザー|latex|ラテックス|ゴム|pantyhose/.test(s)) return "satin";
  return "cloth";
}

export interface MaterialClassification {
  index: number;
  name: string;
  kind: MaterialKind;
}

/** モデルの全材質を分類する(種類を上書きしたいときは overrides に 材質名 → 種類 を渡す)。 */
export function classifyModel(model: PmxModel, overrides: Record<string, MaterialKind> = {}): MaterialClassification[] {
  return model.materials.map((m, index) => ({
    index,
    name: m.name,
    kind: overrides[m.name] ?? classifyMaterial(m.name, m.nameEn, model.textures[m.textureIndex] ?? ""),
  }));
}

/** 脚のボーン名(ストッキング・靴の質感を、脚に影響される頂点だけに適用するため) */
const LEG_BONE = /足|ひざ|膝|足首|つま先|太もも|leg|knee|ankle|foot|toe|thigh/i;
const IK_BONE = /ＩＫ|IK|先$/;

/**
 * 頂点ごとの「脚らしさ」(0..1): 脚のボーンに掛かっているウェイトの合計。
 * 黒い服が 1 つの材質にまとまっているモデルで、ストッキングの部分だけをサテンの質感にするために使う。
 */
export function computeLegMask(model: PmxModel): Float32Array {
  const v = model.vertices;
  const isLeg = model.bones.map((b) => LEG_BONE.test(b.name) && !IK_BONE.test(b.name));
  const out = new Float32Array(v.count);
  for (let i = 0; i < v.count; i++) {
    let w = 0, tot = 0;
    for (let k = 0; k < 4; k++) {
      const bw = v.boneWeights[i * 4 + k]!;
      tot += bw;
      if (isLeg[v.boneIndices[i * 4 + k]!]) w += bw;
    }
    out[i] = tot > 0 ? Math.min(1, w / tot) : 0;
  }
  return out;
}
