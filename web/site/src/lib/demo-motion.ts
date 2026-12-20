import type { MmdStageElement, ResolvedSong } from "m3-mmd-engine";

/** gzip はサイトで展開し、エンジンには通常の VMD を渡す。 */
export async function loadDemoMotion(stage: MmdStageElement, song: ResolvedSong, isCurrent = () => true) {
  const urls: string[] = [];
  const expand = async (url: string): Promise<string> => {
    if (!new URL(url, location.href).pathname.toLowerCase().endsWith(".vmd.gz")) return url;
    const response = await fetch(url);
    if (!response.ok || !response.body) throw new Error(`VMD: ${url} (HTTP ${response.status})`);
    const blob = await new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).blob();
    const objectUrl = URL.createObjectURL(blob);
    urls.push(objectUrl);
    return objectUrl;
  };
  try {
    // 順番を保ち、途中で失敗しても作成済みの Blob URL を解放する。
    const motion = [];
    for (const url of Array.isArray(song.motion) ? song.motion : [song.motion]) motion.push(await expand(url));
    const camera = song.camera ? await expand(song.camera) : null;
    if (!isCurrent()) return null;
    return await stage.load({ ...song, motion: Array.isArray(song.motion) ? motion : motion[0]!, camera });
  } finally {
    for (const url of urls) URL.revokeObjectURL(url);
  }
}
