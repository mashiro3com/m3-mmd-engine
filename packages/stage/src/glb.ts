/** 最小限の glTF 2.0 (GLB) ローダー: 静的メッシュとマテリアルだけを、エンジンの座標系に変換して返す。 */
export interface GlbMaterial {
  name: string;
  baseColor: [number, number, number, number];
  emissive: [number, number, number];
  metallic: number;
  roughness: number;
}

export interface GlbMesh {
  name: string;
  /** エンジン座標(左手系・Y 上)。単位は scale 倍済み */
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  material: GlbMaterial;
  bboxMin: [number, number, number];
  bboxMax: [number, number, number];
}

interface Json {
  nodes?: { name?: string; mesh?: number; children?: number[]; matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[] }[];
  scenes?: { nodes: number[] }[];
  scene?: number;
  meshes?: { name?: string; primitives: { attributes: Record<string, number>; indices?: number; material?: number }[] }[];
  materials?: {
    name?: string;
    emissiveFactor?: number[];
    pbrMetallicRoughness?: { baseColorFactor?: number[]; metallicFactor?: number; roughnessFactor?: number };
  }[];
  accessors: { bufferView: number; byteOffset?: number; componentType: number; count: number; type: string }[];
  bufferViews: { buffer: number; byteOffset?: number; byteLength: number; byteStride?: number }[];
}

const TYPE_SIZE: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

function composeTrs(t: number[] = [0, 0, 0], q: number[] = [0, 0, 0, 1], s: number[] = [1, 1, 1]): Float64Array {
  const [x, y, z, w] = q as [number, number, number, number];
  const m = new Float64Array(16);
  m[0] = (1 - 2 * (y * y + z * z)) * s[0]!; m[1] = 2 * (x * y + w * z) * s[0]!; m[2] = 2 * (x * z - w * y) * s[0]!;
  m[4] = 2 * (x * y - w * z) * s[1]!; m[5] = (1 - 2 * (x * x + z * z)) * s[1]!; m[6] = 2 * (y * z + w * x) * s[1]!;
  m[8] = 2 * (x * z + w * y) * s[2]!; m[9] = 2 * (y * z - w * x) * s[2]!; m[10] = (1 - 2 * (x * x + y * y)) * s[2]!;
  m[12] = t[0]!; m[13] = t[1]!; m[14] = t[2]!; m[15] = 1;
  return m;
}

function mul(a: Float64Array, b: Float64Array): Float64Array {
  const o = new Float64Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    o[c * 4 + r] = a[r]! * b[c * 4]! + a[4 + r]! * b[c * 4 + 1]! + a[8 + r]! * b[c * 4 + 2]! + a[12 + r]! * b[c * 4 + 3]!;
  }
  return o;
}

/**
 * GLB を読む。glTF(右手系・Y 上・+Z が手前)を、エンジン(左手系・Y 上・+Z が奥)へ z を反転して変換する。
 * これにより Sculta の (x, y, z)(Z 上、+y が奥)は、エンジンでは (x, z, y) になる。
 */
export function parseGlb(data: ArrayBuffer, scale = 1): GlbMesh[] {
  const dv = new DataView(data);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error("Not a GLB file");
  let off = 12;
  let json: Json | null = null;
  let bin: Uint8Array | null = null;
  while (off < dv.byteLength) {
    const len = dv.getUint32(off, true), type = dv.getUint32(off + 4, true);
    const chunk = new Uint8Array(data, off + 8, len);
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(chunk));
    else if (type === 0x004e4942) bin = chunk;
    off += 8 + len;
  }
  if (!json || !bin) throw new Error("GLB is missing a JSON or BIN chunk");
  const J = json, B = bin;

  const readAccessor = (index: number): { data: Float32Array | Uint32Array; comps: number } => {
    const a = J.accessors[index]!;
    const bv = J.bufferViews[a.bufferView]!;
    const comps = TYPE_SIZE[a.type]!;
    const base = B.byteOffset + (bv.byteOffset ?? 0) + (a.byteOffset ?? 0);
    const compSize = a.componentType === 5126 || a.componentType === 5125 ? 4 : a.componentType === 5123 ? 2 : 1;
    const stride = bv.byteStride ?? comps * compSize;
    const view = new DataView(B.buffer);
    const isFloat = a.componentType === 5126;
    const out = isFloat ? new Float32Array(a.count * comps) : new Uint32Array(a.count * comps);
    for (let i = 0; i < a.count; i++) for (let c = 0; c < comps; c++) {
      const p = base + i * stride + c * compSize;
      out[i * comps + c] = isFloat ? view.getFloat32(p, true) : a.componentType === 5125 ? view.getUint32(p, true) : a.componentType === 5123 ? view.getUint16(p, true) : view.getUint8(p);
    }
    return { data: out, comps };
  };

  const meshes: GlbMesh[] = [];
  const identity = composeTrs();
  const visit = (ni: number, parent: Float64Array): void => {
    const n = J.nodes![ni]!;
    const local = n.matrix ? Float64Array.from(n.matrix) : composeTrs(n.translation, n.rotation, n.scale);
    const world = mul(parent, local);
    if (n.mesh !== undefined) {
      const mesh = J.meshes![n.mesh]!;
      mesh.primitives.forEach((prim, pi) => {
        const pos = readAccessor(prim.attributes.POSITION!).data as Float32Array;
        const nrm = prim.attributes.NORMAL !== undefined ? (readAccessor(prim.attributes.NORMAL).data as Float32Array) : new Float32Array(pos.length);
        const count = pos.length / 3;
        const positions = new Float32Array(count * 3), normals = new Float32Array(count * 3);
        const mn: [number, number, number] = [1e30, 1e30, 1e30], mx: [number, number, number] = [-1e30, -1e30, -1e30];
        for (let i = 0; i < count; i++) {
          const x = pos[i * 3]!, y = pos[i * 3 + 1]!, z = pos[i * 3 + 2]!;
          const wx = world[0]! * x + world[4]! * y + world[8]! * z + world[12]!;
          const wy = world[1]! * x + world[5]! * y + world[9]! * z + world[13]!;
          const wz = world[2]! * x + world[6]! * y + world[10]! * z + world[14]!;
          const nx = nrm[i * 3]!, ny = nrm[i * 3 + 1]!, nz = nrm[i * 3 + 2]!;
          const wnx = world[0]! * nx + world[4]! * ny + world[8]! * nz;
          const wny = world[1]! * nx + world[5]! * ny + world[9]! * nz;
          const wnz = world[2]! * nx + world[6]! * ny + world[10]! * nz;
          positions[i * 3] = wx * scale; positions[i * 3 + 1] = wy * scale; positions[i * 3 + 2] = -wz * scale;
          normals[i * 3] = wnx; normals[i * 3 + 1] = wny; normals[i * 3 + 2] = -wnz;
          for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k]!, positions[i * 3 + k]!); mx[k] = Math.max(mx[k]!, positions[i * 3 + k]!); }
        }
        const idx = prim.indices !== undefined ? (readAccessor(prim.indices).data as Uint32Array) : Uint32Array.from({ length: count }, (_, i) => i);
        const m = prim.material !== undefined ? J.materials?.[prim.material] : undefined;
        const pbr = m?.pbrMetallicRoughness;
        meshes.push({
          name: mesh.primitives.length > 1 ? `${n.name ?? mesh.name ?? "mesh"}#${pi}` : (n.name ?? mesh.name ?? `mesh${ni}`),
          positions, normals, indices: idx,
          material: {
            name: m?.name ?? "default",
            baseColor: (pbr?.baseColorFactor ?? [0.8, 0.8, 0.8, 1]) as [number, number, number, number],
            emissive: (m?.emissiveFactor ?? [0, 0, 0]) as [number, number, number],
            metallic: pbr?.metallicFactor ?? 0,
            roughness: pbr?.roughnessFactor ?? 0.5,
          },
          bboxMin: mn, bboxMax: mx,
        });
      });
    }
    for (const c of n.children ?? []) visit(c, world);
  };
  const scene = J.scenes?.[J.scene ?? 0];
  for (const r of scene?.nodes ?? J.nodes!.map((_, i) => i)) visit(r, identity);
  return meshes;
}
