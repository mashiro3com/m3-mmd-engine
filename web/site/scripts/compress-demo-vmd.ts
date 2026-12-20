import { cp, readFile, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";

// 公開用の song/ を別フォルダに作る。元の素材とマニフェストはそのまま残す。
const [sourceArg, outputArg] = process.argv.slice(2);
if (!sourceArg || !outputArg) throw new Error("Usage: bun scripts/compress-demo-vmd.ts <source-song-directory> <output-song-directory>");
const source = resolve(sourceArg);
const output = resolve(outputArg);
if (source === output) throw new Error("Source and output must differ.");
const index = JSON.parse(await readFile(resolve(source, "index.json"), "utf8")) as { songs: string[] };
await cp(source, output, { recursive: true, filter: (file) => !file.toLowerCase().endsWith(".vmd") });

for (const id of index.songs) {
  const path = resolve(source, id, "song.json");
  const manifest = JSON.parse(await readFile(path, "utf8"));
  const replaced = new Map<string, string>();
  const compress = async (name: string): Promise<string> => {
    if (!name.toLowerCase().endsWith(".vmd")) return name;
    const previous = replaced.get(name);
    if (previous) return previous;
    const file = resolve(dirname(path), name);
    const original = await readFile(file);
    const compressed = gzipSync(original, { level: 9 });
    if (!gunzipSync(compressed).equals(original)) throw new Error(`Verification failed: ${file}`);
    await writeFile(resolve(output, `${relative(source, file)}.gz`), compressed);
    replaced.set(name, `${name}.gz`);
    console.log(`${id}/${name}: ${original.length} -> ${compressed.length} bytes`);
    return `${name}.gz`;
  };

  if (Array.isArray(manifest.motion)) {
    const motion: string[] = [];
    for (const name of manifest.motion) motion.push(await compress(name));
    manifest.motion = motion;
  } else {
    manifest.motion = await compress(manifest.motion);
  }
  if (manifest.camera) manifest.camera = await compress(manifest.camera);
  await writeFile(resolve(output, relative(source, path)), JSON.stringify(manifest, null, 2) + "\n");
}
