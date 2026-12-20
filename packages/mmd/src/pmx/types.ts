export type Vec3 = [number, number, number];
export type Vec4 = [number, number, number, number];

export const enum WeightType {
  BDEF1 = 0,
  BDEF2 = 1,
  BDEF4 = 2,
  SDEF = 3,
  QDEF = 4,
}

export const enum SphereMode {
  None = 0,
  Multiply = 1,
  Add = 2,
  SubTexture = 3,
}

export const MaterialFlag = {
  DoubleSided: 0x01,
  GroundShadow: 0x02,
  CastSelfShadow: 0x04,
  ReceiveSelfShadow: 0x08,
  Edge: 0x10,
  VertexColor: 0x20,
  PointDraw: 0x40,
  LineDraw: 0x80,
} as const;

export const BoneFlag = {
  IndexedTail: 0x0001,
  Rotatable: 0x0002,
  Translatable: 0x0004,
  Visible: 0x0008,
  Enabled: 0x0010,
  IK: 0x0020,
  InheritRotation: 0x0100,
  InheritTranslation: 0x0200,
  FixedAxis: 0x0400,
  LocalAxis: 0x0800,
  AfterPhysics: 0x1000,
  ExternalParent: 0x2000,
} as const;

export const enum MorphType {
  Group = 0,
  Vertex = 1,
  Bone = 2,
  UV = 3,
  AddUV1 = 4,
  AddUV2 = 5,
  AddUV3 = 6,
  AddUV4 = 7,
  Material = 8,
  Flip = 9,
  Impulse = 10,
}

export interface PmxHeader {
  version: number;
  encoding: "utf16le" | "utf8";
  additionalUvCount: number;
  vertexIndexSize: number;
  textureIndexSize: number;
  materialIndexSize: number;
  boneIndexSize: number;
  morphIndexSize: number;
  rigidBodyIndexSize: number;
}

export interface PmxVertices {
  count: number;
  /** xyz × count */
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  /** xyzw × count × additionalUvCount(UV ごとに連続) */
  additionalUvs: Float32Array[];
  /** 4 × count。使わない枠は 0 */
  boneIndices: Int32Array;
  /** 4 × count */
  boneWeights: Float32Array;
  weightTypes: Uint8Array;
  /** SDEF 頂点ごとの SDEF データ位置(-1 = SDEF でない) */
  sdefIndex: Int32Array;
  /** C, R0, R1 の xyz × 3 × sdefCount */
  sdef: Float32Array;
  edgeScale: Float32Array;
}

export interface PmxMaterial {
  name: string;
  nameEn: string;
  diffuse: Vec4;
  specular: Vec3;
  shininess: number;
  ambient: Vec3;
  flags: number;
  edgeColor: Vec4;
  edgeSize: number;
  textureIndex: number;
  sphereTextureIndex: number;
  sphereMode: SphereMode;
  sharedToon: boolean;
  /** sharedToon なら toon00〜09 の番号、そうでなければテクスチャ index */
  toonIndex: number;
  memo: string;
  /** この材質が使うインデックス数(3 の倍数) */
  indexCount: number;
  /** indices 内の開始位置 */
  indexOffset: number;
}

export interface PmxIkLink {
  boneIndex: number;
  limit: { min: Vec3; max: Vec3 } | null;
}

export interface PmxBone {
  name: string;
  nameEn: string;
  position: Vec3;
  parentIndex: number;
  layer: number;
  flags: number;
  /** IndexedTail なら骨 index、そうでなければ offset */
  tailBoneIndex: number;
  tailOffset: Vec3;
  appendParentIndex: number;
  appendRatio: number;
  fixedAxis: Vec3 | null;
  localAxisX: Vec3 | null;
  localAxisZ: Vec3 | null;
  externalParentKey: number;
  ik: { targetIndex: number; loopCount: number; limitAngle: number; links: PmxIkLink[] } | null;
}

export type PmxMorphOffset =
  | { type: "group"; morphIndex: number; weight: number }
  | { type: "vertex"; vertexIndex: number; offset: Vec3 }
  | { type: "bone"; boneIndex: number; translation: Vec3; rotation: Vec4 }
  | { type: "uv"; channel: number; vertexIndex: number; offset: Vec4 }
  | {
      type: "material";
      materialIndex: number;
      add: boolean;
      diffuse: Vec4;
      specular: Vec3;
      shininess: number;
      ambient: Vec3;
      edgeColor: Vec4;
      edgeSize: number;
      textureCoef: Vec4;
      sphereCoef: Vec4;
      toonCoef: Vec4;
    }
  | { type: "flip"; morphIndex: number; weight: number }
  | { type: "impulse"; rigidBodyIndex: number; local: boolean; velocity: Vec3; torque: Vec3 };

export interface PmxMorph {
  name: string;
  nameEn: string;
  panel: number;
  type: MorphType;
  offsets: PmxMorphOffset[];
}

export interface PmxDisplayFrame {
  name: string;
  nameEn: string;
  special: boolean;
  elements: { kind: "bone" | "morph"; index: number }[];
}

export interface PmxRigidBody {
  name: string;
  nameEn: string;
  boneIndex: number;
  group: number;
  nonCollisionMask: number;
  shape: "sphere" | "box" | "capsule";
  size: Vec3;
  position: Vec3;
  /** ラジアン(XYZ オイラー) */
  rotation: Vec3;
  mass: number;
  linearDamping: number;
  angularDamping: number;
  restitution: number;
  friction: number;
  mode: "follow" | "physics" | "physicsBone";
}

export interface PmxJoint {
  name: string;
  nameEn: string;
  type: number;
  rigidBodyA: number;
  rigidBodyB: number;
  position: Vec3;
  rotation: Vec3;
  positionMin: Vec3;
  positionMax: Vec3;
  rotationMin: Vec3;
  rotationMax: Vec3;
  springPosition: Vec3;
  springRotation: Vec3;
}

export interface PmxModel {
  header: PmxHeader;
  name: string;
  nameEn: string;
  comment: string;
  commentEn: string;
  vertices: PmxVertices;
  /** 3 × 面数 */
  indices: Uint32Array;
  /** テクスチャの相対パス(区切りは / に正規化済み) */
  textures: string[];
  materials: PmxMaterial[];
  bones: PmxBone[];
  morphs: PmxMorph[];
  displayFrames: PmxDisplayFrame[];
  rigidBodies: PmxRigidBody[];
  joints: PmxJoint[];
  warnings: string[];
}
