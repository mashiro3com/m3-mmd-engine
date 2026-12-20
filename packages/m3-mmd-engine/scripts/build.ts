// 公開用ビルド:
//  1. tsup で dist/*.js(ESM、共有コードは chunk にまとめる)
//  2. tsc で型定義(.d.ts)を dist/types/ に出し、パッケージ間の import を相対パスに直す
//  3. README と LICENSE を同梱
import { copyFileSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const dist = join(root, "dist");
const sh = (cmd: string[]) => {
  const r = Bun.spawnSync(cmd, { cwd: root, stdout: "inherit", stderr: "inherit" });
  if (r.exitCode !== 0) { console.error(`failed: ${cmd.join(" ")}`); process.exit(r.exitCode ?? 1); }
};

sh(["bunx", "tsup"]);
rmSync(join(dist, "types"), { recursive: true, force: true });
sh(["bunx", "tsc", "-p", "tsconfig.dts.json"]);

// ---- .d.ts の import を、Node16 / Bundler のどちらでも解決できる形(拡張子 .js つきの相対パス)にする ----
const typesDir = join(dist, "types");
const files: string[] = [];
(function walk(d: string) {
  for (const e of readdirSync(d, { withFileTypes: true })) (e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith(".d.ts") && files.push(join(d, e.name)));
})(typesDir);

const workspace = (pkg: string) => join(typesDir, pkg, "src", "index.d.ts");
const spec = /(\bfrom\s+|\bimport\s*\(\s*)(["'])([^"']+)\2/g;
for (const f of files) {
  const src = readFileSync(f, "utf8");
  const out = src.replace(spec, (m, pre: string, q: string, s: string) => {
    let target: string | null = null;
    const ws = /^@mmdengine\/([a-z-]+)$/.exec(s);
    if (ws) target = workspace(ws[1]!);
    else if (s.startsWith(".")) {
      const base = resolve(dirname(f), s);
      if (existsSync(base + ".d.ts")) target = base + ".d.ts";
      else if (existsSync(join(base, "index.d.ts"))) target = join(base, "index.d.ts");
      else if (s.endsWith(".js") && existsSync(base.replace(/\.js$/, ".d.ts"))) return m; // すでに .js つき
    }
    if (!target) return m; // 外部パッケージ(jolt-physics など)はそのまま
    let rel = relative(dirname(f), target).replace(/\\/g, "/").replace(/\.d\.ts$/, ".js");
    if (!rel.startsWith(".")) rel = "./" + rel;
    return `${pre}${q}${rel}${q}`;
  });
  if (out !== src) writeFileSync(f, out);
}
// 公開する入口: dist/<name>.d.ts → types/<pkg>/src/index.d.ts
const entries: Record<string, string> = { index: "player", player: "player", core: "core", gpu: "gpu", mmd: "mmd", physics: "physics", render: "render", stage: "stage" };
for (const [name, pkg] of Object.entries(entries)) writeFileSync(join(dist, `${name}.d.ts`), `export * from "./types/${pkg}/src/index.js";\n`);

copyFileSync(resolve(root, "../../LICENSE"), join(root, "LICENSE"));
if (!existsSync(join(root, "README.md"))) throw new Error("README.md がありません");

let total = 0;
const js = readdirSync(dist).filter((f) => f.endsWith(".js"));
for (const f of js) total += statSync(join(dist, f)).size;
console.log(`built: ${js.length} JS files, ${(total / 1024).toFixed(0)} KB (sourcemap 除く), ${files.length} .d.ts files`);
