import type { ResolvedSong, Rgb } from "./manifest";

export interface LocalSongFiles {
  /** モデルのフォルダ(ディレクトリ選択で得た、webkitRelativePath つきの全ファイル)。テクスチャもここから探す */
  modelFolder: File[];
  /** フォルダ内の PMX。省略時は最初に見つかったもの(Black があれば優先) */
  pmxName?: string;
  motion: File;
  camera?: File | null;
  audio: File;
  video?: File | null;
}

const norm = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();

/**
 * 利用者が選んだローカルのファイルから ResolvedSong を作る(素材をサーバーに置かずに公開サイトで遊ぶための入口)。
 * 返した曲を使い終わったら revoke() で blob URL を解放する。
 */
export function songFromLocalFiles(
  files: LocalSongFiles,
  opts: { title?: string; palette?: Rgb[]; stage?: ResolvedSong["stage"] } = {},
): { song: ResolvedSong; revoke: () => void } {
  const urls: string[] = [];
  const blob = (f: File) => { const u = URL.createObjectURL(f); urls.push(u); return u; };

  const pmxs = files.modelFolder.filter((f) => /\.pmx$/i.test(f.name));
  if (pmxs.length === 0) throw new Error("選んだフォルダに .pmx がありません");
  const pmx =
    (files.pmxName && pmxs.find((f) => f.name === files.pmxName)) ||
    pmxs.find((f) => /black/i.test(f.name)) ||
    pmxs[0]!;
  // PMX のあるフォルダを基準に、テクスチャの相対パスを解決する
  const rel = (f: File) => (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
  const pmxRel = norm(rel(pmx));
  const dir = pmxRel.includes("/") ? pmxRel.slice(0, pmxRel.lastIndexOf("/") + 1) : "";
  const table = new Map<string, File>();
  for (const f of files.modelFolder) table.set(norm(rel(f)), f);
  const cache = new Map<string, string>();
  const resolveTexture = (path: string) => {
    const key = dir + norm(path);
    // ../ を含むパスの正規化
    const parts: string[] = [];
    for (const seg of key.split("/")) { if (seg === "..") parts.pop(); else if (seg !== ".") parts.push(seg); }
    const k = parts.join("/");
    const hit = table.get(k);
    if (!hit) return "missing:" + path; // fetch に失敗させて「白で継続」させる
    let u = cache.get(k);
    if (!u) { u = blob(hit); cache.set(k, u); }
    return u;
  };

  const song: ResolvedSong = {
    id: "local",
    title: opts.title ?? pmx.name.replace(/\.pmx$/i, ""),
    model: { url: blob(pmx), resolveTexture },
    motion: blob(files.motion),
    camera: files.camera ? blob(files.camera) : null,
    audio: blob(files.audio),
    video: files.video ? blob(files.video) : null,
    videos: {},
    videoShift: { left: 0, right: 0 },
    videoOffset: 0,
    audioOffset: 0,
    palette: opts.palette ?? [[0.2, 0.9, 1], [0.45, 0.5, 1], [1, 0.3, 0.9], [1, 0.85, 0.3]],
    stage: opts.stage ?? null,
  };
  return { song, revoke: () => urls.forEach((u) => URL.revokeObjectURL(u)) };
}
