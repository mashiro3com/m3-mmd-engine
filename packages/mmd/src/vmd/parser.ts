import { BinaryReader } from "../binary-reader";
import type {
  VmdBoneTrack,
  VmdCameraTrack,
  VmdIkFrame,
  VmdLightTrack,
  VmdMorphTrack,
  VmdMotion,
} from "./types";

const sjis = new TextDecoder("shift-jis");
const ascii = new TextDecoder("utf-8");

export class VmdParseError extends Error {}

function readName(r: BinaryReader, size: number): string {
  const start = r.pos;
  // 先頭の NUL までが名前(後ろはパディング)
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = r.u8();
  let end = bytes.indexOf(0);
  if (end < 0) end = size;
  void start;
  return sjis.decode(bytes.subarray(0, end));
}

export function parseVmd(data: ArrayBuffer | ArrayBufferView): VmdMotion {
  const r = new BinaryReader(data);
  const warnings: string[] = [];
  if (r.length < 50) throw new VmdParseError("File too small for VMD.");

  const magic = r.string(30, ascii);
  let version: 1 | 2;
  let modelName: string;
  if (magic.startsWith("Vocaloid Motion Data 0002")) {
    version = 2;
    modelName = readName(r, 20);
  } else if (magic.startsWith("Vocaloid Motion Data file")) {
    version = 1;
    modelName = readName(r, 10);
  } else {
    throw new VmdParseError("Not a VMD file (bad header).");
  }

  const boneTracks = readBoneFrames(r, warnings);
  const morphTracks = r.remaining >= 4 ? readMorphFrames(r, warnings) : new Map();
  const camera = r.remaining >= 4 ? readCamera(r) : null;
  const light = r.remaining >= 4 ? readLight(r) : null;
  if (r.remaining >= 4) skipSelfShadow(r);
  const ikFrames = r.remaining >= 4 ? readIk(r) : [];

  let lastFrame = 0;
  for (const t of boneTracks.values()) lastFrame = Math.max(lastFrame, t.frames[t.frames.length - 1] ?? 0);
  for (const t of morphTracks.values()) lastFrame = Math.max(lastFrame, t.frames[t.frames.length - 1] ?? 0);
  if (camera) lastFrame = Math.max(lastFrame, camera.frames[camera.frames.length - 1] ?? 0);

  return { version, modelName, boneTracks, morphTracks, camera, light, ikFrames, lastFrame, warnings };
}

interface RawBone {
  frame: number;
  px: number;
  py: number;
  pz: number;
  rx: number;
  ry: number;
  rz: number;
  rw: number;
  interp: Uint8Array;
}

function readBoneFrames(r: BinaryReader, warnings: string[]): Map<string, VmdBoneTrack> {
  const count = r.u32();
  if (count * 111 > r.remaining) {
    warnings.push("Bone frame count exceeds file size; truncated.");
  }
  const groups = new Map<string, RawBone[]>();
  const n = Math.min(count, Math.floor(r.remaining / 111));
  for (let i = 0; i < n; i++) {
    const name = readName(r, 15);
    const frame = r.u32();
    const px = r.f32(), py = r.f32(), pz = r.f32();
    const rx = r.f32(), ry = r.f32(), rz = r.f32(), rw = r.f32();
    const interp = r.bytes(64);
    let list = groups.get(name);
    if (!list) groups.set(name, (list = []));
    list.push({ frame, px, py, pz, rx, ry, rz, rw, interp });
  }
  const out = new Map<string, VmdBoneTrack>();
  for (const [name, list] of groups) {
    list.sort((a, b) => a.frame - b.frame);
    const m = list.length;
    const t: VmdBoneTrack = {
      name,
      frames: new Uint32Array(m),
      positions: new Float32Array(m * 3),
      rotations: new Float32Array(m * 4),
      interpolation: new Uint8Array(m * 64),
    };
    for (let i = 0; i < m; i++) {
      const k = list[i]!;
      t.frames[i] = k.frame;
      t.positions.set([k.px, k.py, k.pz], i * 3);
      t.rotations.set([k.rx, k.ry, k.rz, k.rw], i * 4);
      t.interpolation.set(k.interp, i * 64);
    }
    out.set(name, t);
  }
  return out;
}

function readMorphFrames(r: BinaryReader, warnings: string[]): Map<string, VmdMorphTrack> {
  const count = r.u32();
  const n = Math.min(count, Math.floor(r.remaining / 23));
  if (n < count) warnings.push("Morph frame count exceeds file size; truncated.");
  const groups = new Map<string, { frame: number; weight: number }[]>();
  for (let i = 0; i < n; i++) {
    const name = readName(r, 15);
    const frame = r.u32();
    const weight = r.f32();
    let list = groups.get(name);
    if (!list) groups.set(name, (list = []));
    list.push({ frame, weight });
  }
  const out = new Map<string, VmdMorphTrack>();
  for (const [name, list] of groups) {
    list.sort((a, b) => a.frame - b.frame);
    out.set(name, {
      name,
      frames: Uint32Array.from(list, (k) => k.frame),
      weights: Float32Array.from(list, (k) => k.weight),
    });
  }
  return out;
}

function readCamera(r: BinaryReader): VmdCameraTrack | null {
  const count = Math.min(r.u32(), Math.floor(r.remaining / 61));
  if (count === 0) return null;
  const rows: { f: number; d: number; p: number[]; r: number[]; i: Uint8Array; fov: number; persp: number }[] = [];
  for (let k = 0; k < count; k++) {
    const f = r.u32();
    const d = r.f32();
    const p = [r.f32(), r.f32(), r.f32()];
    const rot = [r.f32(), r.f32(), r.f32()];
    const i = r.bytes(24);
    const fov = r.u32();
    const persp = r.u8() === 0 ? 1 : 0;
    rows.push({ f, d, p, r: rot, i, fov, persp });
  }
  rows.sort((a, b) => a.f - b.f);
  const t: VmdCameraTrack = {
    frames: new Uint32Array(count),
    distance: new Float32Array(count),
    positions: new Float32Array(count * 3),
    rotations: new Float32Array(count * 3),
    interpolation: new Uint8Array(count * 24),
    fov: new Float32Array(count),
    perspective: new Uint8Array(count),
  };
  rows.forEach((row, i) => {
    t.frames[i] = row.f;
    t.distance[i] = row.d;
    t.positions.set(row.p, i * 3);
    t.rotations.set(row.r, i * 3);
    t.interpolation.set(row.i, i * 24);
    t.fov[i] = row.fov;
    t.perspective[i] = row.persp;
  });
  return t;
}

function readLight(r: BinaryReader): VmdLightTrack | null {
  const count = Math.min(r.u32(), Math.floor(r.remaining / 28));
  if (count === 0) return null;
  const rows: { f: number; c: number[]; d: number[] }[] = [];
  for (let k = 0; k < count; k++) {
    rows.push({ f: r.u32(), c: [r.f32(), r.f32(), r.f32()], d: [r.f32(), r.f32(), r.f32()] });
  }
  rows.sort((a, b) => a.f - b.f);
  const t: VmdLightTrack = {
    frames: new Uint32Array(count),
    colors: new Float32Array(count * 3),
    directions: new Float32Array(count * 3),
  };
  rows.forEach((row, i) => {
    t.frames[i] = row.f;
    t.colors.set(row.c, i * 3);
    t.directions.set(row.d, i * 3);
  });
  return t;
}

function skipSelfShadow(r: BinaryReader): void {
  const count = Math.min(r.u32(), Math.floor(r.remaining / 9));
  r.skip(count * 9);
}

function readIk(r: BinaryReader): VmdIkFrame[] {
  const count = r.u32();
  const out: VmdIkFrame[] = [];
  for (let i = 0; i < count && r.remaining >= 9; i++) {
    const frame = r.u32();
    const show = r.u8() === 1;
    const n = r.u32();
    const ik: VmdIkFrame["ik"] = [];
    for (let k = 0; k < n && r.remaining >= 21; k++) {
      ik.push({ name: readName(r, 20), enabled: r.u8() === 1 });
    }
    out.push({ frame, show, ik });
  }
  return out;
}
