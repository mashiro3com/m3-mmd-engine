// アイコン・OG カード・favicon を作る(public/ に出力)。文字は LINE Seed JP の輪郭から作るので、実行する環境のフォントに依存しない。
//   LINESEED_DIR=<フォントのフォルダ> bun scripts/make-brand.ts
import opentype from "opentype.js";
import sharp from "sharp";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const here = import.meta.dir;
const dir = process.env.LINESEED_DIR ?? join(here, "../../../../../m3imdl/dev/assets/fonts");
const pub = join(here, "../public");
const load = (f: string) => {
  const b = readFileSync(join(dir, f));
  return opentype.parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
};
const bold = load("LINESeedJP_OTF_Bd.otf");
// 1 文字ずつ並べる。小さい文字サイズだと、一部のカナの輪郭が崩れて描画されたので、4 倍の大きさで輪郭を作り、縮めて置く
const K = 4;
const textPath = (font: opentype.Font, text: string, x: number, y: number, size: number, fill: string, anchor: "start" | "middle" = "start") => {
  const big = size * K;
  const adv = (ch: string) => font.charToGlyph(ch).advanceWidth! * (big / font.unitsPerEm);
  const total = [...text].reduce((w, ch) => w + adv(ch), 0);
  let cx = anchor === "middle" ? x * K - total / 2 : x * K;
  let out = "";
  for (const ch of text) {
    const d = font.charToGlyph(ch).getPath(cx, y * K, big).toPathData(2);
    if (d) out += `<path d="${d}"/>`;
    cx += adv(ch);
  }
  return `<g fill="${fill}" transform="scale(${1 / K})">${out}</g>`;
};

// ---- アイコン: 暗い面に、ステージの 2 本のビームと、足元の光だまり ----
const iconSvg = (size: number, round: boolean) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2a1830"/><stop offset="1" stop-color="#120d17"/></linearGradient>
    <linearGradient id="b1" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ff8fc2" stop-opacity=".95"/><stop offset="1" stop-color="#ff8fc2" stop-opacity="0"/></linearGradient>
    <linearGradient id="b2" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7fe3ff" stop-opacity=".9"/><stop offset="1" stop-color="#7fe3ff" stop-opacity="0"/></linearGradient>
    <radialGradient id="pool" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#ffd3e8" stop-opacity=".95"/><stop offset="1" stop-color="#ff8fc2" stop-opacity="0"/></radialGradient>
  </defs>
  <rect width="512" height="512" rx="${round ? 112 : 0}" fill="url(#bg)"/>
  <polygon points="150,40 250,40 330,400 90,400" fill="url(#b1)"/>
  <polygon points="362,40 262,40 182,400 422,400" fill="url(#b2)" style="mix-blend-mode:screen"/>
  <ellipse cx="256" cy="404" rx="150" ry="34" fill="url(#pool)"/>
  <circle cx="256" cy="268" r="22" fill="#fff6fa"/>
  <path d="M256 296 c-30 0 -44 26 -44 70 h88 c0 -44 -14 -70 -44 -70z" fill="#fff6fa"/>
</svg>`;
const png = (svg: string, size: number) => sharp(Buffer.from(svg)).resize(size, size).png().toBuffer();

writeFileSync(join(pub, "icon.svg"), iconSvg(512, true));
writeFileSync(join(pub, "icon.png"), await png(iconSvg(512, true), 512));
writeFileSync(join(pub, "apple-touch-icon.png"), await png(iconSvg(180, false), 180));
// favicon.ico: 48px の PNG を 1 枚入れた ICO
const ico48 = await png(iconSvg(48, true), 48);
const head = Buffer.alloc(22);
head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(1, 4);
head[6] = 48; head[7] = 48; head.writeUInt16LE(1, 10); head.writeUInt16LE(32, 12);
head.writeUInt32LE(ico48.length, 14); head.writeUInt32LE(22, 18);
writeFileSync(join(pub, "favicon.ico"), Buffer.concat([head, ico48]));

// ---- OG カード 1200 × 630 ----
const W = 1200, H = 630;
// 右側に、MMD で描いた写真(public/hero-bg.jpg)。左の端は背景の色へだんだん消える
const photo = await sharp(join(pub, "hero-bg.jpg")).extract({ left: 0, top: 40, width: 1100, height: 1100 }).resize(H, H).jpeg({ quality: 86, mozjpeg: true }).toBuffer();
const PX = W - H; // 写真の左端
const og = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1b1220"/><stop offset="1" stop-color="#2d1a33"/></linearGradient>
    <linearGradient id="b1" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ff8fc2" stop-opacity=".55"/><stop offset="1" stop-color="#ff8fc2" stop-opacity="0"/></linearGradient>
    <linearGradient id="b2" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7fe3ff" stop-opacity=".5"/><stop offset="1" stop-color="#7fe3ff" stop-opacity="0"/></linearGradient>
    <linearGradient id="b3" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#b9a2ff" stop-opacity=".5"/><stop offset="1" stop-color="#b9a2ff" stop-opacity="0"/></linearGradient>
    <radialGradient id="pool" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#ffd3e8" stop-opacity=".55"/><stop offset="1" stop-color="#ff8fc2" stop-opacity="0"/></radialGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#bg)"/>
  <defs><linearGradient id="fade" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#000"/><stop offset=".42" stop-color="#fff"/></linearGradient><mask id="m"><rect x="${PX}" y="0" width="${H}" height="${H}" fill="url(#fade)"/></mask></defs>
  <image href="data:image/jpeg;base64,${photo.toString("base64")}" x="${PX}" y="0" width="${H}" height="${H}" mask="url(#m)"/>
  <image href="data:image/svg+xml;base64,${Buffer.from(iconSvg(128, true)).toString("base64")}" x="88" y="84" width="72" height="72"/>
  ${textPath(bold, "m3-mmd-engine", 180, 134, 44, "#ff8fc2")}
  ${textPath(bold, "ブラウザで、", 88, 312, 104, "#fbf2f6")}
  ${textPath(bold, "踊らせる。", 88, 430, 104, "#fbf2f6")}
  ${textPath(bold, "WebGPU で動く MMD エンジン", 92, 500, 34, "#d9c4d0")}
  ${textPath(bold, "Make MMD dance in the browser.", 92, 552, 30, "#b8a2b0")}
</svg>`;
writeFileSync(join(pub, "og.png"), await sharp(Buffer.from(og)).png({ compressionLevel: 9 }).toBuffer());
console.log("wrote icon.svg, icon.png, apple-touch-icon.png, favicon.ico, og.png");
