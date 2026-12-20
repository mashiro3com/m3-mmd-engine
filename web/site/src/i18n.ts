// ページの文言(日本語・English)。フォントは、ここに出てくる文字だけに絞って作る(bun run fonts)。文言を変えたら作り直す。
export const LANGS = ["ja", "en"] as const;
export type Lang = (typeof LANGS)[number];
export const NATIVE: Record<Lang, string> = { ja: "日本語", en: "English" };
/** 日本語が基準で、English は /en/ */
export const pathFor = (l: Lang, path = "") => (l === "ja" ? `/${path}` : `/en/${path}`);

type Rows = [string, string][];
export interface Copy {
  meta: { title: string; description: string };
  nav: { features: string; demo: string; playground: string; language: string; skip: string; home: string; primary: string; github: string };
  hero: { eyebrow: string; title: string; lead: string; primary: string; secondary: string; note: string; windowLabel: string };
  features: { title: string; lead: string; items: { id: string; title: string; body: string }[] };
  demo: { title: string; lead: string; play: string; stage: string; noStage: string; video: string; camera: string; empty: string; emptyCta: string; loading: string };
  start: { title: string; lead: string; steps: { title: string; body: string; code: string }[]; copy: string; copied: string };
  works: { title: string; lead: string; rows: Rows };
  needs: { title: string; rows: Rows };
  footer: { license: string; assets: string };
  player: {
    title: string; stage: string; stageSong: string; stageNone: string; stageCustom: string; stageHint: string; fullscreen: string; exitFullscreen: string; hideUi: string; showUi: string; back: string; play: string; pause: string; restart: string; preset: string; presets: Record<string, string>; controls: string;
    toggles: Record<string, string>; haze: string; keys: string; loadingSong: string; songs: string; mySong: string; files: string; local: string;
    notFound: string;
  };
  local: {
    title: string; lead: string; model: string; modelHint: string; motion: string; camera: string; audio: string; video: string; stage: string; stageNone: string; glb: string;
    stages: Record<string, string>; submit: string; cancel: string; optional: string; needModel: string;
  };
  pg: {
    title: string; lead: string; tabs: Record<"song" | "look" | "info" | "embed", string>; songLabel: string; manifest: string; apply: string; reset: string; applied: string;
    invalid: string; audioOffset: string; videoOffset: string; seconds: string; stats: string; fps: string; frame: string; physics: string; model: string;
    verts: string; tris: string; mats: string; loadTime: string; materials: string; missing: string; none: string; embedTitle: string; embedLead: string; copy: string; copied: string;
    baseNote: string; writeBack: string; writeBackHint: string; mine: string; mineLead: string; fromUrl: string; fromUrlHint: string; urlLoad: string; urlBad: string;
  };
}

const FOOT = "© 2026 mashiro3. MIT License.";

export const copy: Record<Lang, Copy> = {
  ja: {
    meta: {
      title: "m3-mmd-engine | ブラウザで、MMD を踊らせる",
      description: "PMX / VMD をそのまま動かす、WebGPU ネイティブのエンジン。<mmd-stage> という HTML 要素を置くだけ。物理・質感・ライブステージつき。",
    },
    nav: { features: "特長", demo: "デモ", playground: "プレイグラウンド", language: "言語", skip: "本文へ移動", home: "ホーム", primary: "主なページ", github: "GitHub" },
    hero: {
      eyebrow: "WebGPU ネイティブの MMD エンジン",
      title: "ブラウザで、|踊らせる。",
      lead: "PMX と VMD をそのまま読み込み、物理も質感もライブ照明も、ブラウザの中で。HTML に 1 行置くだけで、動き出します。",
      primary: "プレイグラウンドを開く",
      secondary: "GitHub で見る",
      note: "WebGPU 対応のブラウザ(Chrome・Edge・Brave)で動きます。",
      windowLabel: "HTML に置くだけ",
    },
    features: {
      title: "ひとつずつ、見てみる。",
      lead: "パーサから物理、質感、ステージまで、すべて TypeScript と WebGPU で書いてあります。",
      items: [
        { id: "material", title: "質感", body: "材質を自動で分類して、肌の透け感・布のツヤ・サテンの反射を加えます。ステージの色が、肌や服に映ります。" },
        { id: "physics", title: "物理", body: "髪・スカート・ネクタイは Jolt で動かします。衝突の意味は MMD(Bullet)と同じなので、見慣れた揺れ方になります。" },
        { id: "stage", title: "ライブステージ", body: "LED と動画スクリーン、鏡のような床、ビームとボケ。音に反応する照明が、曲に合わせて切り替わります。" },
        { id: "post", title: "ポスト処理", body: "MSAA 4x、SSAO、ブルーム、トーンマップ。4 つのプリセットで、アニメ調から実写調まで切り替えられます。" },
        { id: "element", title: "HTML 要素として", body: "<mmd-stage> は標準の Web Component です。フレームワークを選ばず、属性とイベントだけで操作できます。" },
        { id: "local", title: "ファイルは手元のまま", body: "自分のモデルやモーションを選んで再生できます。ファイルはブラウザの中だけで使われ、送信されません。" },
      ],
    },
    demo: {
      title: "デモ曲",
      lead: "曲ごとに、モデル・モーション・ステージの割り当てが JSON にまとまっています。",
      play: "再生",
      stage: "ステージあり",
      noStage: "ステージなし",
      video: "背景動画",
      camera: "カメラモーション",
      empty: "このサイトでは、デモ曲の素材を配信していません。",
      emptyCta: "プレイグラウンドで、自分のファイルを使う",
      loading: "読み込み中…",
    },
    start: {
      title: "3 ステップで、動かす。",
      lead: "Bun でも npm でも、Vite でも Astro でも同じです。",
      steps: [
        { title: "インストール", body: "パッケージを入れます。", code: "bun add m3-mmd-engine" },
        { title: "HTML に置く", body: "要素を置いて、ブラウザ側で 1 回だけ登録します。", code: `<mmd-stage src="/song/my-song/song.json" keys\n  style="display:block;height:100vh"></mmd-stage>\n\n<script type="module">\n  import { defineMmdStage } from "m3-mmd-engine";\n  defineMmdStage();\n</script>` },
        { title: "曲を書く", body: "モデル・モーション・音・ステージを、JSON にまとめます。", code: `{\n  "schema": 1, "id": "my-song", "title": "My Song",\n  "model": { "url": "model/Black.pmx" },\n  "motion": "motion.vmd",\n  "camera": "camera.vmd",\n  "audio": "music.mp3",\n  "palette": [[0.2, 0.9, 1], [1, 0.3, 0.9]],\n  "stage": { "glb": "stage.glb" }\n}` },
      ],
      copy: "コピー",
      copied: "コピーしました",
    },
    works: {
      title: "動作環境",
      lead: "確認できたものだけを、「確認済み」と書いています。",
      rows: [
        ["Vite(フレームワークなし)", "確認済み"],
        ["Astro", "確認済み"],
        ["React / Vue / Svelte など", "未検証(標準の Web Component なので、動くはずです)"],
        ["バンドラーなしの <script>", "非対応(物理の jolt-physics が、バンドラーを必要とします)"],
      ],
    },
    needs: {
      title: "動かすのに必要なもの",
      rows: [
        ["ブラウザ", "WebGPU 対応(Chrome・Edge・Brave の最近のバージョン)"],
        ["素材", "モデル・モーション・音源は含まれません。自分で用意して、配布元の規約に従ってください"],
        ["ライセンス", "コードは MIT。素材は、それぞれの配布元の規約に従います"],
      ],
    },
    footer: { license: FOOT, assets: "モデル・モーション・音源の権利は、それぞれの配布元に帰属します。" },
    player: {
      title: "再生", stage: "ステージ", stageSong: "曲の設定", stageNone: "なし", stageCustom: "自分の GLB…", stageHint: "GLB は、1 メートル = 1 単位で作ってください(自動で MMD の大きさにそろえます)。", fullscreen: "全画面", exitFullscreen: "全画面を終了", hideUi: "UI を隠す", showUi: "UI を表示", back: "ホーム", play: "再生", pause: "一時停止", restart: "最初から", preset: "見た目", presets: { "mmd-classic": "クラシック", toon: "トゥーン", photoreal: "フォトリアル", live: "ライブ" }, controls: "再生の操作",
      toggles: { material: "質感", bloom: "ブルーム", ao: "AO", shadow: "影", edge: "輪郭", physics: "物理", camera: "カメラ", haze: "霧" },
      haze: "霧", keys: "Space 再生 · F 全画面 · U UI を隠す · 1–4 見た目 · ドラッグで回転", loadingSong: "曲の設定を読み込み中…", songs: "曲", mySong: "自分のファイル…", files: "ファイル", local: "自分のファイル",
      notFound: "この曲の素材が見つかりません。",
    },
    local: {
      title: "自分のファイルで再生", lead: "ファイルはこのブラウザの中だけで使われ、どこにも送信されません。", model: "モデルのフォルダ", modelHint: "PMX とテクスチャが入ったフォルダ", motion: "モーション(.vmd)",
      camera: "カメラ(.vmd)", audio: "音源", video: "背景動画", stage: "ステージ", stageNone: "なし", glb: "自分のステージ(.glb)",
      stages: { "live-arena": "ライブアリーナ(映像 1 面)", "triple-screen": "トリプルスクリーン(映像 3 面)", "cyber-stage": "サイバーステージ(映像なし)" },
      submit: "読み込む", cancel: "キャンセル", optional: "任意", needModel: "フォルダの中に、.pmx が見つかりません。",
    },
    pg: {
      title: "プレイグラウンド", lead: "曲の JSON を書き換えて、すぐに試せます。見た目やずれの調整、材質の分類の確認、埋め込みコードの取得もできます。",
      tabs: { song: "曲", look: "見た目", info: "情報", embed: "埋め込み" }, songLabel: "曲", manifest: "曲の設定(song.json)", apply: "適用", reset: "元に戻す", applied: "適用しました。",
      invalid: "設定に問題があります", audioOffset: "音とモーションのずれ", videoOffset: "背景動画のずれ", seconds: "秒", stats: "統計", fps: "フレームレート", frame: "フレーム", physics: "物理の計算", model: "モデル",
      verts: "頂点", tris: "三角形", mats: "材質", loadTime: "読み込み", materials: "材質の分類", missing: "見つからないテクスチャ", none: "なし", embedTitle: "埋め込みコード", embedLead: "今の曲の設定を、そのまま自分のページに置けます。",
      copy: "コピー", copied: "コピーしました", baseNote: "パスは、この曲の song.json のある場所からの相対パスです。", writeBack: "曲の設定に書き込む", writeBackHint: "ずれの値を、曲の JSON(audioOffset / videoOffset)に書き込みます。", mine: "自分のファイルで再生", mineLead: "手元のモデル・モーション・音源を選びます(送信されません)。", fromUrl: "song.json の URL", fromUrlHint: "公開されている song.json を、URL で読み込みます(配信側が CORS を許可している必要があります)。", urlLoad: "読み込む", urlBad: "URL を読み込めませんでした",
    },
  },
  en: {
    meta: {
      title: "m3-mmd-engine | Make MMD dance in the browser",
      description: "A WebGPU-native engine that plays PMX / VMD as they are. Drop in one <mmd-stage> element. Physics, material shading and a live stage included.",
    },
    nav: { features: "Features", demo: "Demo", playground: "Playground", language: "Language", skip: "Skip to content", home: "Home", primary: "Main pages", github: "GitHub" },
    hero: {
      eyebrow: "A WebGPU-native MMD engine",
      title: "Make MMD|dance in the browser.",
      lead: "Load PMX and VMD as they are. Physics, material shading and stage lighting all run in the browser. One element in your HTML is enough.",
      primary: "Open the playground",
      secondary: "View on GitHub",
      note: "Runs in WebGPU-capable browsers (Chrome, Edge, Brave).",
      windowLabel: "Just drop it in your HTML",
    },
    features: {
      title: "Take a closer look.",
      lead: "From the parsers to physics, materials and the stage, everything is written in TypeScript and WebGPU.",
      items: [
        { id: "material", title: "Materials", body: "Materials are classified automatically, adding skin translucency, fabric sheen and satin reflections. Stage colors reflect onto skin and clothes." },
        { id: "physics", title: "Physics", body: "Hair, skirts and ties run on Jolt. Collisions mean the same as in MMD (Bullet), so the sway looks familiar." },
        { id: "stage", title: "Live stage", body: "LED and video screens, a mirror-like floor, beams and bokeh. Audio-reactive lighting changes with the song." },
        { id: "post", title: "Post-processing", body: "MSAA 4x, SSAO, bloom and tone mapping. Four presets take you from anime-style to photoreal." },
        { id: "element", title: "As an HTML element", body: "<mmd-stage> is a standard Web Component. Use it with any framework through attributes and events." },
        { id: "local", title: "Your files stay yours", body: "Play your own models and motions. Files are used only inside the browser and never uploaded." },
      ],
    },
    demo: {
      title: "Demo songs",
      lead: "Each song keeps its model, motion and stage assignment in one JSON file.",
      play: "Play",
      stage: "With stage",
      noStage: "No stage",
      video: "Background video",
      camera: "Camera motion",
      empty: "This site does not host the demo assets.",
      emptyCta: "Use your own files in the playground",
      loading: "Loading…",
    },
    start: {
      title: "Up and running in three steps.",
      lead: "The same with Bun or npm, Vite or Astro.",
      steps: [
        { title: "Install", body: "Add the package.", code: "bun add m3-mmd-engine" },
        { title: "Place it in HTML", body: "Add the element and register it once in the browser.", code: `<mmd-stage src="/song/my-song/song.json" keys\n  style="display:block;height:100vh"></mmd-stage>\n\n<script type="module">\n  import { defineMmdStage } from "m3-mmd-engine";\n  defineMmdStage();\n</script>` },
        { title: "Describe a song", body: "Put the model, motion, audio and stage in one JSON file.", code: `{\n  "schema": 1, "id": "my-song", "title": "My Song",\n  "model": { "url": "model/Black.pmx" },\n  "motion": "motion.vmd",\n  "camera": "camera.vmd",\n  "audio": "music.mp3",\n  "palette": [[0.2, 0.9, 1], [1, 0.3, 0.9]],\n  "stage": { "glb": "stage.glb" }\n}` },
      ],
      copy: "Copy",
      copied: "Copied",
    },
    works: {
      title: "Compatibility",
      lead: "Only what has been tested is marked as tested.",
      rows: [
        ["Vite (no framework)", "Tested"],
        ["Astro", "Tested"],
        ["React / Vue / Svelte and others", "Not tested (it is a standard Web Component, so it should work)"],
        ["A plain <script> without a bundler", "Not supported (jolt-physics for physics needs a bundler)"],
      ],
    },
    needs: {
      title: "What you need",
      rows: [
        ["Browser", "WebGPU support (recent Chrome, Edge or Brave)"],
        ["Assets", "Models, motions and music are not included. Bring your own and follow their license terms"],
        ["License", "The code is MIT. Assets follow their own authors' terms"],
      ],
    },
    footer: { license: FOOT, assets: "Rights to models, motions and music belong to their respective authors." },
    player: {
      title: "Player", stage: "Stage", stageSong: "Song default", stageNone: "None", stageCustom: "My GLB…", stageHint: "Build the GLB at 1 unit = 1 meter (it is scaled to MMD size automatically).", fullscreen: "Full screen", exitFullscreen: "Exit full screen", hideUi: "Hide UI", showUi: "Show UI", back: "Home", play: "Play", pause: "Pause", restart: "Restart", preset: "Look", presets: { "mmd-classic": "Classic", toon: "Toon", photoreal: "Photoreal", live: "Live" }, controls: "Playback controls",
      toggles: { material: "Material", bloom: "Bloom", ao: "AO", shadow: "Shadow", edge: "Outline", physics: "Physics", camera: "Camera", haze: "Haze" },
      haze: "Haze", keys: "Space play · F full screen · U hide UI · 1–4 look · drag to orbit", loadingSong: "Loading the song…", songs: "Songs", mySong: "My files…", files: "Files", local: "My files",
      notFound: "The assets for this song were not found.",
    },
    local: {
      title: "Play your own files", lead: "Files are used only inside this browser and are never uploaded.", model: "Model folder", modelHint: "A folder with the PMX and its textures", motion: "Motion (.vmd)",
      camera: "Camera (.vmd)", audio: "Audio", video: "Background video", stage: "Stage", stageNone: "None", glb: "Your own stage (.glb)",
      stages: { "live-arena": "Live arena (one screen)", "triple-screen": "Triple screen (three screens)", "cyber-stage": "Cyber stage (no video)" },
      submit: "Load", cancel: "Cancel", optional: "Optional", needModel: "No .pmx was found in the folder.",
    },
    pg: {
      title: "Playground", lead: "Edit a song's JSON and try it right away. Tune the look and offsets, check how materials were classified, and get the embed code.",
      tabs: { song: "Song", look: "Look", info: "Info", embed: "Embed" }, songLabel: "Song", manifest: "Song settings (song.json)", apply: "Apply", reset: "Reset", applied: "Applied.",
      invalid: "There is a problem with the settings", audioOffset: "Audio / motion offset", videoOffset: "Background video offset", seconds: "s", stats: "Stats", fps: "Frame rate", frame: "Frame", physics: "Physics time", model: "Model",
      verts: "Vertices", tris: "Triangles", mats: "Materials", loadTime: "Load time", materials: "Material classification", missing: "Missing textures", none: "None", embedTitle: "Embed code", embedLead: "Drop the current song settings straight into your own page.",
      copy: "Copy", copied: "Copied", baseNote: "Paths are relative to this song's song.json.", writeBack: "Write to song settings", writeBackHint: "Writes the offsets into the song JSON (audioOffset / videoOffset).", mine: "Play your own files", mineLead: "Pick a model, motion and audio from your device (nothing is uploaded).", fromUrl: "song.json URL", fromUrlHint: "Load a published song.json by URL (the host must allow CORS).", urlLoad: "Load", urlBad: "Could not load that URL",
    },
  },
};
