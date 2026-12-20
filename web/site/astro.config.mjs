import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";
import { defineConfig } from "astro/config";

/**
 * 曲の素材フォルダ(既定: リポジトリの隣の song/)。権利上、リポジトリにも dist にも含めない。
 * 開発時は /song/* で配信する。公開時は素材を別の場所(CDN など)に置き、PUBLIC_SONG_BASE でその URL を指す。
 */
const SONG_DIR = resolve(import.meta.dirname, process.env.SONG_DIR ?? "../../../song");
const MIME = {
  ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".bmp": "image/bmp", ".tga": "image/x-tga",
  ".wav": "audio/wav", ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".mp4": "video/mp4", ".glb": "model/gltf-binary",
  ".txt": "text/plain; charset=utf-8",
};

function localSongs() {
  return {
    name: "local-songs",
    configureServer(server) {
      server.middlewares.use("/song", (req, res, next) => {
        const rel = normalize(decodeURIComponent((req.url ?? "").split("?")[0]));
        const file = join(SONG_DIR, rel);
        if (!file.startsWith(SONG_DIR) || !existsSync(file) || !statSync(file).isFile()) return next();
        const size = statSync(file).size;
        res.setHeader("Content-Type", MIME[extname(file).toLowerCase()] ?? "application/octet-stream");
        res.setHeader("Accept-Ranges", "bytes");
        const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
        if (m) {
          const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
          const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
          res.statusCode = 206;
          res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
          res.setHeader("Content-Length", end - start + 1);
          createReadStream(file, { start, end }).pipe(res);
        } else {
          res.setHeader("Content-Length", size);
          createReadStream(file).pipe(res);
        }
      });
    },
  };
}

export default defineConfig({
  // 公開するドメインが決まったら、site を直す(canonical / OG の絶対 URL に使う)
  site: "https://m3-mmd-engine.mashiro3.com",
  output: "static",
  build: { inlineStylesheets: "auto" },
  i18n: { defaultLocale: "ja", locales: ["ja", "en"], routing: { prefixDefaultLocale: false } },
  server: { port: 4321 },
  vite: { plugins: [localSongs()] },
});
