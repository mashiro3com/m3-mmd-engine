import { SONG_BASE } from "../config";

export interface SongRef { id: string; title: string }

/** 曲の一覧(エンジンを読み込まずに、JSON だけ読む)。素材が無ければ空配列 */
export async function fetchSongList(): Promise<SongRef[]> {
  const base = new URL(SONG_BASE, location.href).href;
  try {
    const idx = await (await fetch(base + "index.json")).json();
    const songs = await Promise.all(
      (idx.songs as string[]).map((id) =>
        fetch(`${base}${encodeURIComponent(id)}/song.json`).then((r) => (r.ok ? r.json() : null)).then((j) => (j ? { id, title: j.title as string } : null)).catch(() => null),
      ),
    );
    return songs.filter((s): s is SongRef => !!s);
  } catch {
    return [];
  }
}

export const songUrl = (id: string) => new URL(`${SONG_BASE}${encodeURIComponent(id)}/song.json`, location.href).href;
/** 同梱のステージ(サイトに置いてあるので、曲の素材が無くても選べる) */
export const stageGlb = (id: string) => new URL(`${import.meta.env.BASE_URL.replace(/\/?$/, "/")}stages/${id}.glb`, location.href).href;
export const CYBER_PALETTE: [number, number, number][] = [[0.12, 0.85, 1.0], [0.25, 0.4, 1.0], [1.0, 0.25, 0.85], [1.0, 0.78, 0.18]];

type Stage = { glb: string; unitScale: number; palette?: [number, number, number][] } | null;
/** ステージの選択 → 曲に渡すステージ。"" = 曲の設定のまま / "none" = なし / ステージ名 / "custom" = 自分の GLB */
export function stageFor(choice: string, customGlb: string | null, songStage: Stage): Stage {
  if (choice === "") return songStage;
  if (choice === "none") return null;
  if (choice === "custom") return customGlb ? { glb: customGlb, unitScale: 12.5, palette: songStage?.palette } : songStage;
  return { glb: stageGlb(choice), unitScale: 12.5, palette: choice === "cyber-stage" ? CYBER_PALETTE : songStage?.palette };
}
export const readJson = <T>(id: string): T => JSON.parse(document.getElementById(id)!.textContent!) as T;
