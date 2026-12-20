import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";
import { defineConfig } from "vite";

// 開発時のみ: リポジトリの隣の song/ を /song/* で配信する(素材はリポジトリに含まれない)
const SONG_DIR = resolve(import.meta.dirname, process.env.SONG_DIR ?? "../../../../song");
const MIME: Record<string, string> = { ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".wav": "audio/wav", ".mp3": "audio/mpeg", ".mp4": "video/mp4", ".glb": "model/gltf-binary" };

export default defineConfig({
  plugins: [{
    name: "local-songs",
    configureServer(server) {
      server.middlewares.use("/song", (req, res, next) => {
        const file = join(SONG_DIR, normalize(decodeURIComponent((req.url ?? "").split("?")[0]!)));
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
        } else { res.setHeader("Content-Length", size); createReadStream(file).pipe(res); }
      });
    },
  }],
});
