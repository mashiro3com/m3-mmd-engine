# m3-mmd-engine

[![npm](https://img.shields.io/npm/v/m3-mmd-engine)](https://www.npmjs.com/package/m3-mmd-engine) [![license](https://img.shields.io/npm/l/m3-mmd-engine)](./LICENSE)

**A WebGPU-native MMD (PMX / VMD) engine for the web.** Drop one `<mmd-stage>` element into your page. Physics, material-aware shading, post-processing and a live stage are included. Works with any framework, or none.

ブラウザで MMD(PMX / VMD)を動かす、WebGPU ネイティブのエンジンです。`<mmd-stage>` という HTML 要素を置くだけで動きます。

## 特長

- **読み込み**: PMX 2.0 / 2.1(ボーン・モーフ・剛体・ジョイント・SDEF)、VMD(ボーン・モーフ・カメラ・IK)。本体・表情・リップが別ファイルのモーションも重ねて読めます
- **物理**: Jolt(WASM)。衝突やダンピングの意味は、MMD(Bullet)と同じです
- **質感**: 材質を自動で分類し、肌の透け感・布のツヤ・サテンの反射・環境反射を加えます
- **ポスト処理**: MSAA 4x、SSAO、ブルーム、トーンマップ。4 つの見た目プリセット
- **ライブステージ**: LED・動画スクリーン、鏡面の床、ビーム、音に反応する照明
- **自分のファイル**: モデルやモーションを選んで再生できます。ファイルは送信されません

## インストール

```bash
bun add m3-mmd-engine        # npm install m3-mmd-engine / pnpm add m3-mmd-engine
```

WebGPU 対応のブラウザ(Chrome / Edge / Brave の最近のバージョン)と、`.wasm` を扱えるバンドラー(Vite・Astro・webpack 5 など)が必要です。モデル・モーション・音源は含まれません。

## 使い方

### HTML 要素として

```html
<mmd-stage src="/song/my-song/song.json" keys style="display:block;height:100vh"></mmd-stage>
<script type="module">
  import { defineMmdStage } from "m3-mmd-engine";
  defineMmdStage();
</script>
```

属性: `src` / `preset` / `no-stage` / `no-physics` / `no-video` / `haze` / `lang` / `keys`(キー操作)/ `debug`
イベント: `mmd-progress` `mmd-ready` `mmd-error` `mmd-stats` `mmd-playstate`

### コードから

```ts
import { MmdPlayer, loadSong } from "m3-mmd-engine";

const song = await loadSong("/song/my-song/song.json");
const player = await MmdPlayer.create(canvas, song, { preset: "photoreal" });
button.onclick = () => player.toggle();   // 最初の再生は、クリックなどの操作の中で
```

### 自分のファイルで

```ts
import { songFromLocalFiles } from "m3-mmd-engine";
const { song, revoke } = songFromLocalFiles({ modelFolder, motion, audio });
```

## song.json

モデル・モーション・カメラ・音・動画・ステージの割り当てを、曲ごとの JSON にまとめます。パスは song.json からの相対 URL です。

```json
{
  "schema": 1,
  "id": "my-song",
  "title": "My Song",
  "model": { "url": "model/Black.pmx" },
  "motion": ["motion.vmd", "face.vmd", "lip.vmd"],
  "camera": "camera.vmd",
  "audio": "music.mp3",
  "video": "video.mp4",
  "videoOffset": 0,
  "palette": [[0.2, 0.9, 1.0], [0.45, 0.5, 1.0], [1.0, 0.3, 0.9], [1.0, 0.85, 0.3]],
  "stage": { "glb": "stage/live-arena.glb", "unitScale": 12.5 }
}
```

`motion` は 1 つの文字列でも、配列でも書けます(後ろのファイルが前を上書き)。`camera` / `video` / `stage` は無ければ省略します。

## 入口

| import | 中身 |
|---|---|
| `m3-mmd-engine` | `MmdPlayer`、`<mmd-stage>`、曲のマニフェスト、ローカルファイル読み込み |
| `m3-mmd-engine/mmd` | PMX / VMD パーサ、スケルトン・IK、モーフ、カメラ、`MmdModelRenderer` |
| `m3-mmd-engine/physics` | `MmdPhysics`(Jolt) |
| `m3-mmd-engine/render` | HDR ポスト処理とプリセット |
| `m3-mmd-engine/stage` | GLB ステージ、ライトショー、音声解析 |
| `m3-mmd-engine/gpu` `/core` | WebGPU の下支え、数学 |

## 動作確認

| 環境 | 状況 |
|---|---|
| Vite(フレームワークなし) | 確認済み |
| Astro | 確認済み |
| React / Vue / Svelte など | 未検証(標準の Web Component なので、動くはずです) |

## ライセンス

コードは MIT です。モデル・モーション・音源・動画は含まれず、それぞれの配布元の規約に従います。
