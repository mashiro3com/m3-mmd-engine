// Bun から cargo を呼び、wasm を dist/ に出力する。
import { mkdir, copyFile } from "node:fs/promises";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const proc = Bun.spawn(["cargo", "build", "--release"], {
  cwd: root,
  stdout: "inherit",
  stderr: "inherit",
});
if ((await proc.exited) !== 0) process.exit(1);

await mkdir(join(root, "dist"), { recursive: true });
await copyFile(
  join(root, "target/wasm32-unknown-unknown/release/mmd_wasm.wasm"),
  join(root, "dist/mmd_wasm.wasm"),
);
console.log("built dist/mmd_wasm.wasm");
