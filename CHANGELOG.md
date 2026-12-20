# Changelog

## 0.2.0
- `song.json` の `motion` を配列にできるようにした(本体・表情・リップが別ファイルのモーションを、後ろのファイルが前を上書きする形でまとめて読む)。`mergeMotions()` を `m3-mmd-engine/mmd` に追加。
- `song.json` に `audioOffset`(モーションと音のずれ・秒)を追加。
- `MmdPlayer` に `setHaze()` / `setAudioOffset()` / `setVideoOffset()` を追加(プレイグラウンドのスライダー用)。
- 画面に出す文言(読み込み中・クリックで再生など)を日本語 / English に対応(`lang` 属性か `<html lang>` で選ぶ)。
- 布の織り目の濃淡(micro)を弱めた(0.16 → 0.10)。
- 公開パッケージの説明・キーワード・README を整理。

## 0.1.0
- 初回公開。PMX/VMD パーサ、ボーンソルバ(IK・付与)、GPU スキニング(BDEF/SDEF)、モーフ、VMD カメラ。
- Jolt による MMD 物理(Bullet と同じ衝突・ダンピングの意味)。
- 材質の質感(肌・布・サテン・艶物・金属・髪・目の自動分類)。
- HDR ポスト処理(MSAA 4x・SSAO・ブルーム・PBR Neutral)と 4 つのプリセット。
- ライブステージ(LED / 動画スクリーン・鏡面床・音に反応する照明)。
- `<mmd-stage>` Web Component、曲のマニフェスト(`song.json`)、ローカルファイル読み込み。
