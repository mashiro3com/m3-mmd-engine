export interface MmdWasm {
  sumF32(values: Float32Array): number;
}

interface Exports {
  memory: WebAssembly.Memory;
  sum_f32(ptr: number, len: number): number;
  alloc(size: number): number;
  dealloc(ptr: number, size: number): void;
}

export async function loadMmdWasm(source: BufferSource | Response | URL | string): Promise<MmdWasm> {
  let module: WebAssembly.Module;
  if (source instanceof ArrayBuffer || ArrayBuffer.isView(source)) {
    module = await WebAssembly.compile(source as BufferSource);
  } else {
    const res = source instanceof Response ? source : await fetch(source as string | URL);
    module = (await WebAssembly.compileStreaming?.(res)) ?? (await WebAssembly.compile(await res.arrayBuffer()));
  }
  const { exports } = (await WebAssembly.instantiate(module, {})) as unknown as { exports: Exports };
  return {
    sumF32(values) {
      const bytes = values.byteLength;
      const ptr = exports.alloc(bytes);
      new Float32Array(exports.memory.buffer, ptr, values.length).set(values);
      const r = exports.sum_f32(ptr, values.length);
      exports.dealloc(ptr, bytes);
      return r;
    },
  };
}
