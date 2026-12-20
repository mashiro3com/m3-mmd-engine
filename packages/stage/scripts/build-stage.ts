// 使い方: bun scripts/build-stage.ts <ステージ名> ...
// material/stage/<名前>/<名前>.sculta を Sculta で GLB にして、同じフォルダへ <名前>.glb を書く。
// 水密でないメッシュがあれば(--strict)失敗する。sculta コマンドが PATH に必要(bun add -g sculta-3d)。
import { join } from "node:path";

const root = join(import.meta.dir, "../../../../material/stage");
const names = process.argv.slice(2);
if (names.length === 0) {
  console.error("usage: bun scripts/build-stage.ts <stage-name> [...]");
  process.exit(2);
}
for (const name of names) {
  const dir = join(root, name);
  const proc = Bun.spawn(["sculta", "eval", "--strict", "--scene", "--out", join(dir, `${name}.glb`), join(dir, `${name}.sculta`)], {
    stdout: "inherit",
    stderr: "inherit",
  });
  if ((await proc.exited) !== 0) {
    console.error(`build failed: ${name}`);
    process.exit(1);
  }
  console.log(`built material/stage/${name}/${name}.glb`);
}
