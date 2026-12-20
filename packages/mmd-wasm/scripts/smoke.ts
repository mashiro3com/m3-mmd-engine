import { loadMmdWasm } from "../src/index";
const wasm = await loadMmdWasm(await Bun.file(new URL("../dist/mmd_wasm.wasm", import.meta.url)).arrayBuffer());
const r = wasm.sumF32(new Float32Array([1, 2, 3, 4.5]));
if (r !== 10.5) throw new Error(`sum mismatch: ${r}`);
console.log("wasm smoke OK:", r);
