// サイトの設定。素材(曲)の場所は、公開時に PUBLIC_SONG_BASE で CDN などに向ける。
export const SITE = "https://m3-mmd-engine.mashiro3.com";
export const REPO = "https://github.com/mashiro3com/m3-mmd-engine";
export const NPM = "https://www.npmjs.com/package/m3-mmd-engine";
export const PACKAGE = "m3-mmd-engine";

/** 曲の素材の置き場所(末尾に / )。開発時は /song/ をローカルの song フォルダから配信する */
export const SONG_BASE: string = (import.meta.env.PUBLIC_SONG_BASE ?? "/song/").replace(/\/?$/, "/");

export const STAGES = ["live-arena", "triple-screen", "cyber-stage"] as const;
export type StageId = (typeof STAGES)[number];
