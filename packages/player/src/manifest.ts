/**
 * 曲のマニフェスト(song.json)。キャラクター・モーション・音・動画・ステージの割り当てを 1 つにまとめる。
 * パスはすべて「マニフェストのある場所からの相対 URL」。素材は別の場所(CDN など)に置いてもよい。
 */
export type Rgb = [number, number, number];

export interface SongManifest {
  schema: 1;
  id: string;
  title: string;
  /** モデル(PMX)。テクスチャは PMX のあるフォルダからの相対パスで読む */
  model: { url: string };
  /** モーション(VMD)。本体・表情・リップなどが別ファイルのときは配列で(後ろのファイルが前を上書き) */
  motion: string | string[];
  camera?: string | null;
  audio: string;
  /** 背景に流す動画(音なし)。無ければ null */
  video?: string | null;
  /** 左・中央・右の映像面ごとの動画(3 画面のステージ用)。省略した面は video を使う */
  videos?: { left?: string; center?: string; right?: string };
  videoShift?: { left: number; right: number };
  /** 動画の再生位置 = 曲の時刻 + videoOffset(秒) */
  videoOffset?: number;
  /** モーションの位置 = 音の時刻 + audioOffset(秒)。モーションが音より遅れて見えるときは、プラスにする */
  audioOffset?: number;
  /** 照明の色(RGB 0..1)。4 色まで */
  palette: Rgb[];
  /** ステージ(GLB)。null / 省略でステージなし */
  stage?: { glb: string; unitScale?: number; palette?: Rgb[] } | null;
  /** 見た目のプリセット(既定 photoreal) */
  preset?: string;
}

/** URL を解決済みの曲(プレイヤーが受け取る形)。ローカルファイルの blob: URL も入れられる */
export interface ResolvedSong {
  id: string;
  title: string;
  model: { url: string; resolveTexture?: (path: string) => string };
  motion: string | string[];
  camera: string | null;
  audio: string;
  video: string | null;
  videos: { left?: string; center?: string; right?: string };
  videoShift: { left: number; right: number };
  videoOffset: number;
  /** モーションの位置 = 音の時刻 + audioOffset(秒) */
  audioOffset: number;
  palette: Rgb[];
  stage: { glb: string; unitScale: number; palette?: Rgb[] } | null;
  preset?: string;
}

export class ManifestError extends Error {}

const isStr = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const isRgb = (v: unknown): v is Rgb => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && x >= 0 && x <= 4);
const isPalette = (v: unknown): v is Rgb[] => Array.isArray(v) && v.length >= 1 && v.length <= 4 && v.every(isRgb);

/** JSON を検証して SongManifest にする。問題があれば、どの項目かを示して ManifestError を投げる。 */
export function parseManifest(json: unknown): SongManifest {
  if (typeof json !== "object" || json === null) throw new ManifestError("manifest: オブジェクトではありません");
  const m = json as Record<string, unknown>;
  if (m.schema !== 1) throw new ManifestError(`manifest.schema: 1 が必要です(${String(m.schema)})`);
  for (const k of ["id", "title", "audio"] as const) if (!isStr(m[k])) throw new ManifestError(`manifest.${k}: 文字列が必要です`);
  if (!(isStr(m.motion) || (Array.isArray(m.motion) && m.motion.length > 0 && m.motion.every(isStr)))) throw new ManifestError("manifest.motion: 文字列か、文字列の配列が必要です");
  const model = m.model as { url?: unknown } | undefined;
  if (!model || !isStr(model.url)) throw new ManifestError("manifest.model.url: 文字列が必要です");
  if (!isPalette(m.palette)) throw new ManifestError("manifest.palette: [r,g,b] を 1〜4 色(各 0..4)で指定してください");
  for (const k of ["camera", "video"] as const) if (m[k] != null && !isStr(m[k])) throw new ManifestError(`manifest.${k}: 文字列か null です`);
  if (m.videoOffset != null && typeof m.videoOffset !== "number") throw new ManifestError("manifest.videoOffset: 数値が必要です");
  if (m.audioOffset != null && typeof m.audioOffset !== "number") throw new ManifestError("manifest.audioOffset: 数値が必要です");
  const st = m.stage as { glb?: unknown; unitScale?: unknown; palette?: unknown } | null | undefined;
  if (st != null) {
    if (!isStr(st.glb)) throw new ManifestError("manifest.stage.glb: 文字列が必要です");
    if (st.unitScale != null && (typeof st.unitScale !== "number" || st.unitScale <= 0)) throw new ManifestError("manifest.stage.unitScale: 正の数が必要です");
    if (st.palette != null && !isPalette(st.palette)) throw new ManifestError("manifest.stage.palette: [r,g,b] を 1〜4 色で指定してください");
  }
  return json as SongManifest;
}

/** 相対パスを、マニフェストの URL を基準に絶対 URL にする */
export function resolveManifest(m: SongManifest, manifestUrl: string): ResolvedSong {
  const abs = (p: string) => new URL(p, manifestUrl).href;
  const absOrNull = (p: string | null | undefined) => (p ? abs(p) : null);
  const videos: ResolvedSong["videos"] = {};
  for (const k of ["left", "center", "right"] as const) if (m.videos?.[k]) videos[k] = abs(m.videos[k]!);
  return {
    id: m.id,
    title: m.title,
    model: { url: abs(m.model.url) },
    motion: Array.isArray(m.motion) ? m.motion.map(abs) : abs(m.motion),
    camera: absOrNull(m.camera),
    audio: abs(m.audio),
    video: absOrNull(m.video),
    videos,
    videoShift: m.videoShift ?? { left: 0, right: 0 },
    videoOffset: m.videoOffset ?? 0,
    audioOffset: m.audioOffset ?? 0,
    palette: m.palette,
    stage: m.stage ? { glb: abs(m.stage.glb), unitScale: m.stage.unitScale ?? 12.5, palette: m.stage.palette } : null,
    preset: m.preset,
  };
}

/** マニフェストを fetch して検証・解決する */
export async function loadSong(manifestUrl: string): Promise<ResolvedSong> {
  const abs = new URL(manifestUrl, typeof location !== "undefined" ? location.href : undefined).href;
  const res = await fetch(abs);
  if (!res.ok) throw new ManifestError(`manifest を読めません: ${abs}(HTTP ${res.status})`);
  return resolveManifest(parseManifest(await res.json()), abs);
}

/** 曲の一覧(index.json)を読む。各曲の song.json は ${base}/${id}/song.json */
export async function loadSongIndex(baseUrl: string): Promise<{ id: string; manifestUrl: string }[]> {
  const base = new URL(baseUrl.endsWith("/") ? baseUrl : baseUrl + "/", typeof location !== "undefined" ? location.href : undefined).href;
  const res = await fetch(base + "index.json");
  if (!res.ok) throw new ManifestError(`曲の一覧を読めません: ${base}index.json(HTTP ${res.status})`);
  const j = (await res.json()) as { schema?: number; songs?: unknown };
  if (j.schema !== 1 || !Array.isArray(j.songs) || !j.songs.every(isStr)) throw new ManifestError("index.json: { schema: 1, songs: string[] } が必要です");
  return (j.songs as string[]).map((id) => ({ id, manifestUrl: `${base}${encodeURIComponent(id)}/song.json` }));
}
