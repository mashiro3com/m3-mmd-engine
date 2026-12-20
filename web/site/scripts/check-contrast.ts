// tokens.css の色(oklch)から、文字と背景の組み合わせのコントラスト比を計算する(WCAG。通常の文字は 4.5:1 以上)。
//   bun scripts/check-contrast.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";

const css = readFileSync(join(import.meta.dir, "../src/styles/tokens.css"), "utf8");
const [lightBlock, darkBlock] = [css.slice(css.indexOf(":root {"), css.indexOf("@media")), css.slice(css.indexOf("@media"))];
const vars = (block: string) => Object.fromEntries([...block.matchAll(/--([a-z0-9-]+):\s*oklch\(([^)]+)\)/g)].map(([, k, v]) => [k, v!]));
const L = vars(lightBlock);
const D = { ...L, ...vars(darkBlock) };

function oklch(v: string): [number, number, number, number] {
  const [main, a = "1"] = v.split("/").map((x) => x.trim());
  const [l, c, h] = main!.split(/\s+/);
  const Lc = parseFloat(l!) / 100, C = parseFloat(c!), H = (parseFloat(h!) * Math.PI) / 180;
  const a_ = C * Math.cos(H), b_ = C * Math.sin(H);
  const l_ = (Lc + 0.3963377774 * a_ + 0.2158037573 * b_) ** 3, m_ = (Lc - 0.1055613458 * a_ - 0.0638541728 * b_) ** 3, s_ = (Lc - 0.0894841775 * a_ - 1.291485548 * b_) ** 3;
  const lin = [4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_, -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_, -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_];
  return [...(lin.map((x) => Math.min(1, Math.max(0, x))) as [number, number, number]), parseFloat(a)] as [number, number, number, number];
}
const lum = ([r, g, b]: number[]) => 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
const ratio = (fg: number[], bg: number[]) => { const a = lum(fg) + 0.05, b = lum(bg) + 0.05; return Math.max(a, b) / Math.min(a, b); };
const over = (fg: number[], bg: number[]) => { const a = fg[3] ?? 1; return [0, 1, 2].map((i) => fg[i]! * a + bg[i]! * (1 - a)); };

const pairs: [string, string, string][] = [
  ["ink", "paper", "本文"], ["ink", "paper-2", "カード上の見出し"], ["ink-2", "paper", "リード文"], ["ink-2", "paper-2", "カード本文"], ["ink-2", "paper-3", "セグメント(未選択)"],
  ["muted", "paper", "補足"], ["muted", "paper-2", "補足(カード)"], ["muted", "paper-3", "補足(淡い面)"],
  ["accent-text", "paper", "リンク・強調"], ["accent-text", "paper-2", "リンク(カード)"], ["accent-text", "paper-3", "強調(淡い面)"],
  ["accent-ink", "accent", "主ボタンの文字"], ["code-ink", "code-bg", "コード"], ["code-muted", "code-bg", "コードの補足"], ["ok", "paper", "成功"],
];
let fail = 0;
for (const [name, T] of [["ライト", L], ["ダーク", D]] as const) {
  console.log(`\n== ${name} ==`);
  for (const [fg, bg, what] of pairs) {
    const r = ratio(oklch(T[fg]!), oklch(T[bg]!));
    if (r < 4.5) fail++;
    console.log(`${r >= 4.5 ? "OK  " : "FAIL"} ${r.toFixed(2).padStart(5)}  ${fg} on ${bg}  (${what})`);
  }
  // ガラス(半透明)の上の文字: ガラスを紙の上に重ねた色で計算
  const glass = over(oklch(T["glass"]!), oklch(T["paper"]!));
  for (const fg of ["ink", "ink-2", "muted", "accent-text"]) { const r = ratio(oklch(T[fg]!), glass); if (r < 4.5) fail++; console.log(`${r >= 4.5 ? "OK  " : "FAIL"} ${r.toFixed(2).padStart(5)}  ${fg} on glass(over paper)`); }
}
// エラー色(コンポーネント側で指定している値)
for (const [label, fg, bg] of [["ライト err", "52% 0.2 27", L["paper"]!], ["ダーク err", "78% 0.15 25", D["paper"]!], ["ライト err/シート", "52% 0.2 27", L["paper"]!]] as const) {
  const r = ratio(oklch(fg), oklch(bg)); if (r < 4.5) fail++; console.log(`${r >= 4.5 ? "OK  " : "FAIL"} ${r.toFixed(2).padStart(5)}  ${label}`);
}
console.log(fail ? `\n${fail} pair(s) below 4.5:1` : "\nAll pairs reach 4.5:1");
process.exit(fail ? 1 : 0);
