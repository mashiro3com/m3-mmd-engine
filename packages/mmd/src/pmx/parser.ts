import { BinaryReader } from "../binary-reader";
import {
  BoneFlag,
  MorphType,
  type PmxBone,
  type PmxDisplayFrame,
  type PmxHeader,
  type PmxJoint,
  type PmxMaterial,
  type PmxModel,
  type PmxMorph,
  type PmxMorphOffset,
  type PmxRigidBody,
  type PmxVertices,
  type SphereMode,
  type Vec3,
  type Vec4,
  WeightType,
} from "./types";

const decoders = {
  utf16le: new TextDecoder("utf-16le"),
  utf8: new TextDecoder("utf-8"),
};

export class PmxParseError extends Error {}

export function parsePmx(data: ArrayBuffer | ArrayBufferView): PmxModel {
  const r = new BinaryReader(data);
  const warnings: string[] = [];

  if (r.length < 9 || r.string(4, decoders.utf8) !== "PMX ") {
    throw new PmxParseError("Not a PMX file (bad magic).");
  }
  const version = r.f32();
  if (version < 2 || version >= 3) throw new PmxParseError(`Unsupported PMX version: ${version}`);
  const globalsCount = r.u8();
  if (globalsCount < 8) throw new PmxParseError(`Invalid PMX globals count: ${globalsCount}`);
  const g: number[] = [];
  for (let i = 0; i < globalsCount; i++) g.push(r.u8());
  const header: PmxHeader = {
    version,
    encoding: g[0] === 0 ? "utf16le" : "utf8",
    additionalUvCount: g[1]!,
    vertexIndexSize: g[2]!,
    textureIndexSize: g[3]!,
    materialIndexSize: g[4]!,
    boneIndexSize: g[5]!,
    morphIndexSize: g[6]!,
    rigidBodyIndexSize: g[7]!,
  };
  const decoder = decoders[header.encoding];
  const text = (): string => r.string(r.i32(), decoder);
  const vec3 = (): Vec3 => [r.f32(), r.f32(), r.f32()];
  const vec4 = (): Vec4 => [r.f32(), r.f32(), r.f32(), r.f32()];
  const boneIdx = () => r.signedIndex(header.boneIndexSize);
  const texIdx = () => r.signedIndex(header.textureIndexSize);
  const morphIdx = () => r.signedIndex(header.morphIndexSize);
  const matIdx = () => r.signedIndex(header.materialIndexSize);
  const rigidIdx = () => r.signedIndex(header.rigidBodyIndexSize);

  const name = text();
  const nameEn = text();
  const comment = text();
  const commentEn = text();

  const vertices = readVertices(r, header, boneIdx);
  const indices = readIndices(r, header);

  const texCount = r.i32();
  const textures: string[] = [];
  for (let i = 0; i < texCount; i++) textures.push(text().replaceAll("\\", "/"));

  const materials = readMaterials(r, text, vec3, vec4, texIdx);
  let acc = 0;
  for (const m of materials) {
    m.indexOffset = acc;
    acc += m.indexCount;
  }
  if (acc !== indices.length) {
    warnings.push(`Material index counts (${acc}) != index buffer length (${indices.length}).`);
  }

  const bones = readBones(r, text, vec3, boneIdx);
  const morphs = readMorphs(r, header, text, vec3, vec4, boneIdx, morphIdx, matIdx, rigidIdx);
  const displayFrames = readDisplayFrames(r, text, boneIdx, morphIdx);
  const rigidBodies = readRigidBodies(r, text, vec3, boneIdx);
  const joints = readJoints(r, text, vec3, rigidIdx);

  if (r.remaining > 0) {
    warnings.push(`${r.remaining} trailing bytes ignored (soft bodies etc. are unsupported).`);
  }

  return {
    header,
    name,
    nameEn,
    comment,
    commentEn,
    vertices,
    indices,
    textures,
    materials,
    bones,
    morphs,
    displayFrames,
    rigidBodies,
    joints,
    warnings,
  };
}

function readVertices(r: BinaryReader, h: PmxHeader, boneIdx: () => number): PmxVertices {
  const count = r.i32();
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const uvs = new Float32Array(count * 2);
  const additionalUvs = Array.from({ length: h.additionalUvCount }, () => new Float32Array(count * 4));
  const boneIndices = new Int32Array(count * 4);
  const boneWeights = new Float32Array(count * 4);
  const weightTypes = new Uint8Array(count);
  const sdefIndex = new Int32Array(count).fill(-1);
  const edgeScale = new Float32Array(count);
  const sdefChunks: number[] = [];
  let sdefCount = 0;

  for (let i = 0; i < count; i++) {
    r.f32Array(positions, i * 3, 3);
    r.f32Array(normals, i * 3, 3);
    r.f32Array(uvs, i * 2, 2);
    for (const a of additionalUvs) r.f32Array(a, i * 4, 4);
    const wt = r.u8();
    weightTypes[i] = wt;
    const b = i * 4;
    switch (wt) {
      case WeightType.BDEF1:
        boneIndices[b] = boneIdx();
        boneWeights[b] = 1;
        break;
      case WeightType.BDEF2:
      case WeightType.SDEF: {
        boneIndices[b] = boneIdx();
        boneIndices[b + 1] = boneIdx();
        const w = r.f32();
        boneWeights[b] = w;
        boneWeights[b + 1] = 1 - w;
        if (wt === WeightType.SDEF) {
          sdefIndex[i] = sdefCount++;
          for (let k = 0; k < 9; k++) sdefChunks.push(r.f32());
        }
        break;
      }
      case WeightType.BDEF4:
      case WeightType.QDEF:
        for (let k = 0; k < 4; k++) boneIndices[b + k] = boneIdx();
        for (let k = 0; k < 4; k++) boneWeights[b + k] = r.f32();
        break;
      default:
        throw new PmxParseError(`Unknown weight type ${wt} at vertex ${i}`);
    }
    edgeScale[i] = r.f32();
  }
  return {
    count,
    positions,
    normals,
    uvs,
    additionalUvs,
    boneIndices,
    boneWeights,
    weightTypes,
    sdefIndex,
    sdef: Float32Array.from(sdefChunks),
    edgeScale,
  };
}

function readIndices(r: BinaryReader, h: PmxHeader): Uint32Array {
  const count = r.i32();
  const out = new Uint32Array(count);
  const s = h.vertexIndexSize;
  for (let i = 0; i < count; i++) out[i] = r.unsignedIndex(s);
  return out;
}

function readMaterials(
  r: BinaryReader,
  text: () => string,
  vec3: () => Vec3,
  vec4: () => Vec4,
  texIdx: () => number,
): PmxMaterial[] {
  const count = r.i32();
  const out: PmxMaterial[] = [];
  for (let i = 0; i < count; i++) {
    const name = text();
    const nameEn = text();
    const diffuse = vec4();
    const specular = vec3();
    const shininess = r.f32();
    const ambient = vec3();
    const flags = r.u8();
    const edgeColor = vec4();
    const edgeSize = r.f32();
    const textureIndex = texIdx();
    const sphereTextureIndex = texIdx();
    const sphereMode = r.u8() as SphereMode;
    const sharedToon = r.u8() === 1;
    const toonIndex = sharedToon ? r.u8() : texIdx();
    const memo = text();
    const indexCount = r.i32();
    out.push({
      name,
      nameEn,
      diffuse,
      specular,
      shininess,
      ambient,
      flags,
      edgeColor,
      edgeSize,
      textureIndex,
      sphereTextureIndex,
      sphereMode,
      sharedToon,
      toonIndex,
      memo,
      indexCount,
      indexOffset: 0,
    });
  }
  return out;
}

function readBones(r: BinaryReader, text: () => string, vec3: () => Vec3, boneIdx: () => number): PmxBone[] {
  const count = r.i32();
  const out: PmxBone[] = [];
  for (let i = 0; i < count; i++) {
    const name = text();
    const nameEn = text();
    const position = vec3();
    const parentIndex = boneIdx();
    const layer = r.i32();
    const flags = r.u16();
    let tailBoneIndex = -1;
    let tailOffset: Vec3 = [0, 0, 0];
    if (flags & BoneFlag.IndexedTail) tailBoneIndex = boneIdx();
    else tailOffset = vec3();

    let appendParentIndex = -1;
    let appendRatio = 0;
    if (flags & (BoneFlag.InheritRotation | BoneFlag.InheritTranslation)) {
      appendParentIndex = boneIdx();
      appendRatio = r.f32();
    }
    const fixedAxis = flags & BoneFlag.FixedAxis ? vec3() : null;
    let localAxisX: Vec3 | null = null;
    let localAxisZ: Vec3 | null = null;
    if (flags & BoneFlag.LocalAxis) {
      localAxisX = vec3();
      localAxisZ = vec3();
    }
    const externalParentKey = flags & BoneFlag.ExternalParent ? r.i32() : -1;

    let ik: PmxBone["ik"] = null;
    if (flags & BoneFlag.IK) {
      const targetIndex = boneIdx();
      const loopCount = r.i32();
      const limitAngle = r.f32();
      const linkCount = r.i32();
      const links = [];
      for (let k = 0; k < linkCount; k++) {
        const boneIndex = boneIdx();
        const limit = r.u8() === 1 ? { min: vec3(), max: vec3() } : null;
        links.push({ boneIndex, limit });
      }
      ik = { targetIndex, loopCount, limitAngle, links };
    }
    out.push({
      name,
      nameEn,
      position,
      parentIndex,
      layer,
      flags,
      tailBoneIndex,
      tailOffset,
      appendParentIndex,
      appendRatio,
      fixedAxis,
      localAxisX,
      localAxisZ,
      externalParentKey,
      ik,
    });
  }
  return out;
}

function readMorphs(
  r: BinaryReader,
  h: PmxHeader,
  text: () => string,
  vec3: () => Vec3,
  vec4: () => Vec4,
  boneIdx: () => number,
  morphIdx: () => number,
  matIdx: () => number,
  rigidIdx: () => number,
): PmxMorph[] {
  const count = r.i32();
  const out: PmxMorph[] = [];
  const vIdx = () => r.unsignedIndex(h.vertexIndexSize);
  for (let i = 0; i < count; i++) {
    const name = text();
    const nameEn = text();
    const panel = r.u8();
    const type = r.u8() as MorphType;
    const n = r.i32();
    const offsets: PmxMorphOffset[] = [];
    for (let k = 0; k < n; k++) {
      switch (type) {
        case MorphType.Group:
          offsets.push({ type: "group", morphIndex: morphIdx(), weight: r.f32() });
          break;
        case MorphType.Vertex:
          offsets.push({ type: "vertex", vertexIndex: vIdx(), offset: vec3() });
          break;
        case MorphType.Bone:
          offsets.push({ type: "bone", boneIndex: boneIdx(), translation: vec3(), rotation: vec4() });
          break;
        case MorphType.UV:
        case MorphType.AddUV1:
        case MorphType.AddUV2:
        case MorphType.AddUV3:
        case MorphType.AddUV4:
          offsets.push({ type: "uv", channel: type - MorphType.UV, vertexIndex: vIdx(), offset: vec4() });
          break;
        case MorphType.Material:
          offsets.push({
            type: "material",
            materialIndex: matIdx(),
            add: r.u8() === 1,
            diffuse: vec4(),
            specular: vec3(),
            shininess: r.f32(),
            ambient: vec3(),
            edgeColor: vec4(),
            edgeSize: r.f32(),
            textureCoef: vec4(),
            sphereCoef: vec4(),
            toonCoef: vec4(),
          });
          break;
        case MorphType.Flip:
          offsets.push({ type: "flip", morphIndex: morphIdx(), weight: r.f32() });
          break;
        case MorphType.Impulse:
          offsets.push({
            type: "impulse",
            rigidBodyIndex: rigidIdx(),
            local: r.u8() === 1,
            velocity: vec3(),
            torque: vec3(),
          });
          break;
        default:
          throw new PmxParseError(`Unknown morph type ${type} in morph "${name}"`);
      }
    }
    out.push({ name, nameEn, panel, type, offsets });
  }
  return out;
}

function readDisplayFrames(
  r: BinaryReader,
  text: () => string,
  boneIdx: () => number,
  morphIdx: () => number,
): PmxDisplayFrame[] {
  const count = r.i32();
  const out: PmxDisplayFrame[] = [];
  for (let i = 0; i < count; i++) {
    const name = text();
    const nameEn = text();
    const special = r.u8() === 1;
    const n = r.i32();
    const elements: PmxDisplayFrame["elements"] = [];
    for (let k = 0; k < n; k++) {
      const kind = r.u8() === 0 ? "bone" : "morph";
      elements.push({ kind, index: kind === "bone" ? boneIdx() : morphIdx() });
    }
    out.push({ name, nameEn, special, elements });
  }
  return out;
}

const SHAPES = ["sphere", "box", "capsule"] as const;
const MODES = ["follow", "physics", "physicsBone"] as const;

function readRigidBodies(r: BinaryReader, text: () => string, vec3: () => Vec3, boneIdx: () => number): PmxRigidBody[] {
  const count = r.i32();
  const out: PmxRigidBody[] = [];
  for (let i = 0; i < count; i++) {
    const name = text();
    const nameEn = text();
    const boneIndex = boneIdx();
    const group = r.u8();
    const nonCollisionMask = r.u16();
    const shape = SHAPES[r.u8()] ?? "sphere";
    const size = vec3();
    const position = vec3();
    const rotation = vec3();
    const mass = r.f32();
    const linearDamping = r.f32();
    const angularDamping = r.f32();
    const restitution = r.f32();
    const friction = r.f32();
    const mode = MODES[r.u8()] ?? "follow";
    out.push({
      name,
      nameEn,
      boneIndex,
      group,
      nonCollisionMask,
      shape,
      size,
      position,
      rotation,
      mass,
      linearDamping,
      angularDamping,
      restitution,
      friction,
      mode,
    });
  }
  return out;
}

function readJoints(r: BinaryReader, text: () => string, vec3: () => Vec3, rigidIdx: () => number): PmxJoint[] {
  const count = r.i32();
  const out: PmxJoint[] = [];
  for (let i = 0; i < count; i++) {
    out.push({
      name: text(),
      nameEn: text(),
      type: r.u8(),
      rigidBodyA: rigidIdx(),
      rigidBodyB: rigidIdx(),
      position: vec3(),
      rotation: vec3(),
      positionMin: vec3(),
      positionMax: vec3(),
      rotationMin: vec3(),
      rotationMax: vec3(),
      springPosition: vec3(),
      springRotation: vec3(),
    });
  }
  return out;
}
