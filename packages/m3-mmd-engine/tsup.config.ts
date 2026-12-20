import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    index: "src/index.ts", player: "src/player.ts", core: "src/core.ts", gpu: "src/gpu.ts",
    mmd: "src/mmd.ts", physics: "src/physics.ts", render: "src/render.ts", stage: "src/stage.ts",
  },
  format: ["esm"],
  platform: "browser",
  target: "es2022",
  dts: false, // 型定義は scripts/build.ts が tsc で作る(rollup-plugin-dts はワークスペース内のパッケージを取り込めなかった)
  splitting: true, // 複数のエントリで共有するコードは 1 か所にまとめる(同じクラスが二重にならない)
  sourcemap: true,
  clean: true,
  treeshake: true,
  // @mmdengine/* は devDependencies なので、ここにバンドルされる。jolt-physics は dependencies なので外部のまま
});
