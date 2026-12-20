// LINE Seed JP (SIL OFL) を、このサイトで使う文字だけに絞って woff2 にする。元の 1 本が約 4MB あるので、そのまま配ると重い。
// 文言(src/i18n.ts)や、コンポーネントに直接書いた文字を変えたら、もう一度実行する。
//   LINESEED_DIR=<LINESeedJP_OTF_Rg.otf / _Bd.otf があるフォルダ> bun scripts/subset-fonts.ts
import subsetFont from "subset-font";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const here = import.meta.dir;
const src = process.env.LINESEED_DIR ?? join(here, "../../../../../m3imdl/dev/assets/fonts");
const out = join(here, "../src/assets/fonts");
if (!existsSync(join(src, "LINESeedJP_OTF_Rg.otf"))) {
  console.error(`LINE Seed JP の元ファイルが見つかりません: ${src}\nLINESEED_DIR で、LINESeedJP_OTF_Rg.otf と LINESeedJP_OTF_Bd.otf のあるフォルダを指定してください。`);
  process.exit(1);
}
mkdirSync(out, { recursive: true });

// src/ の .ts / .astro にある文字 + 基本ラテン + ラテン補助 + 句読点
const chars = new Set<string>();
const walk = (d: string) => {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(ts|astro|css)$/.test(f)) for (const c of readFileSync(p, "utf8")) chars.add(c);
  }
};
walk(join(here, "../src"));
for (let c = 0x20; c <= 0x17f; c++) chars.add(String.fromCodePoint(c));
for (const c of "–—‘’“”…•©®™→←↑↓×÷°±　、。「」『』・〜～！？：；（）％＆▶⏸⏮") chars.add(c);
const subset = [...chars].join("");

for (const [file, name] of [["Rg", "Regular"], ["Bd", "Bold"]] as const) {
  const buf = readFileSync(join(src, `LINESeedJP_OTF_${file}.otf`));
  const woff2 = await subsetFont(buf, subset, { targetFormat: "woff2" });
  writeFileSync(join(out, `LINESeedJP-${name}.woff2`), woff2);
  console.log(name, (woff2.length / 1024).toFixed(1), "KB,", chars.size, "characters requested");
}
