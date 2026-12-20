/** ボーン 1 本分のキーフレーム列(frame 昇順)。SoA。 */
export interface VmdBoneTrack {
  name: string;
  frames: Uint32Array;
  /** xyz × n */
  positions: Float32Array;
  /** xyzw × n(クォータニオン) */
  rotations: Float32Array;
  /** 64 byte × n(ベジェ補間の生データ) */
  interpolation: Uint8Array;
}

export interface VmdMorphTrack {
  name: string;
  frames: Uint32Array;
  weights: Float32Array;
}

export interface VmdCameraTrack {
  frames: Uint32Array;
  distance: Float32Array;
  /** xyz × n */
  positions: Float32Array;
  /** xyz × n(オイラー角, ラジアン) */
  rotations: Float32Array;
  /** 24 byte × n */
  interpolation: Uint8Array;
  /** 度 */
  fov: Float32Array;
  /** 1 = パース有効 */
  perspective: Uint8Array;
}

export interface VmdLightTrack {
  frames: Uint32Array;
  colors: Float32Array;
  directions: Float32Array;
}

export interface VmdIkFrame {
  frame: number;
  show: boolean;
  ik: { name: string; enabled: boolean }[];
}

export interface VmdMotion {
  version: 1 | 2;
  modelName: string;
  boneTracks: Map<string, VmdBoneTrack>;
  morphTracks: Map<string, VmdMorphTrack>;
  camera: VmdCameraTrack | null;
  light: VmdLightTrack | null;
  ikFrames: VmdIkFrame[];
  /** 全トラックの最大フレーム番号(30fps) */
  lastFrame: number;
  warnings: string[];
}
