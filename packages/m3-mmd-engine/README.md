# m3-mmd-engine

WebGPU-native MMD (PMX / VMD) engine for the web. Drop one `<mmd-stage>` element into your page. PMX/VMD parsers, bone solver (IK / append), GPU skinning, morphs, Jolt physics, material-aware shading, SSAO / bloom / tone mapping and a live-stage renderer are included. Works with any framework (or none).

ブラウザで MMD を動かす WebGPU ネイティブのエンジンです。

```bash
bun add m3-mmd-engine     # or: npm install m3-mmd-engine / pnpm add m3-mmd-engine
```

Requires a WebGPU-capable browser and a bundler that handles `.wasm` (Vite, Astro, webpack 5, …). Models, motions and music are **not** included — bring your own and respect their licenses.

## Quick start

```html
<mmd-stage src="/song/my-song/song.json" keys style="display:block;height:100vh"></mmd-stage>
<script type="module">
  import { defineMmdStage } from "m3-mmd-engine";
  defineMmdStage();
</script>
```

`song.json` (paths are relative to the file):

```json
{
  "schema": 1, "id": "my-song", "title": "My Song",
  "model": { "url": "model/Black.pmx" },
  "motion": ["motion.vmd", "face.vmd", "lip.vmd"],
  "camera": "camera.vmd", "audio": "music.mp3",
  "palette": [[0.2, 0.9, 1], [0.45, 0.5, 1], [1, 0.3, 0.9], [1, 0.85, 0.3]],
  "stage": { "glb": "stage/live-arena.glb", "unitScale": 12.5 }
}
```

From code:

```ts
import { MmdPlayer, loadSong } from "m3-mmd-engine";

const song = await loadSong("/song/my-song/song.json");
const player = await MmdPlayer.create(canvas, song, { preset: "photoreal" });
button.onclick = () => player.toggle();          // call play() from a user gesture
```

Local files (nothing is uploaded):

```ts
import { songFromLocalFiles } from "m3-mmd-engine";
const { song, revoke } = songFromLocalFiles({ modelFolder, motion, audio });
```

## Entry points

| Import | Contents |
|---|---|
| `m3-mmd-engine` / `/player` | `MmdPlayer`, `<mmd-stage>`, song manifest, local-file loader |
| `m3-mmd-engine/mmd` | PMX/VMD parsers, skeleton/IK, morphs, camera, `MmdModelRenderer` |
| `m3-mmd-engine/physics` | `MmdPhysics` (Jolt) |
| `m3-mmd-engine/render` | HDR post-processing chain and presets |
| `m3-mmd-engine/stage` | GLB stage renderer, light show, audio reactor |
| `m3-mmd-engine/gpu`, `/core` | WebGPU helpers, math |

`jolt-physics` is the only runtime dependency.

## License

MIT — covers the code only. Assets are not included and remain under their authors' terms.
