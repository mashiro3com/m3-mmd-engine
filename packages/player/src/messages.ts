export type Lang = "ja" | "en";

/** 画面に出す文言(読み込みの進み具合など)。要素の lang 属性 / <html lang> から選ぶ */
const M = {
  ja: {
    clickToPlay: "クリックで再生", loadingSong: "曲の設定を読み込み中", loading: "読み込み中",
    gpu: "GPU を初期化中", model: "モデルを読み込み中", stage: "ステージを読み込み中", motion: "モーションを読み込み中", physics: "物理を初期化中", audio: "音声を準備中", ready: "準備完了",
    cannotRead: (u: string, s: number) => `読み込めません: ${u}(HTTP ${s})`, selectedFile: "(選択したファイル)",
  },
  en: {
    clickToPlay: "Click to play", loadingSong: "Loading the song settings", loading: "Loading",
    gpu: "Initializing the GPU", model: "Loading the model", stage: "Loading the stage", motion: "Loading the motion", physics: "Initializing physics", audio: "Preparing the audio", ready: "Ready",
    cannotRead: (u: string, s: number) => `Could not load: ${u} (HTTP ${s})`, selectedFile: "(the selected file)",
  },
};
export type Messages = (typeof M)["ja"];
export const messages = (lang: string | undefined): Messages => (lang && lang.toLowerCase().startsWith("ja") ? M.ja : M.en);
