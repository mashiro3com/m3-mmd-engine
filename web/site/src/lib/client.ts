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
export const stageGlb = (id: string) => `${new URL(SONG_BASE, location.href).href}_shared/stages/${id}/${id}.glb`;
export const readJson = <T>(id: string): T => JSON.parse(document.getElementById(id)!.textContent!) as T;
