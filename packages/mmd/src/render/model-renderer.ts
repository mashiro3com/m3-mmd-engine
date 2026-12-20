import { type GpuContext, createSolidTexture, loadImageTexture } from "@mmdengine/gpu";
import { lookAtLH, mat4Multiply, orthographicLH } from "@mmdengine/core";
import { MaterialFlag, type PmxModel, SphereMode } from "../pmx/types";
import { PROFILES, classifyModel, computeLegMask, type MaterialClassification, type MaterialKind } from "./material-profile";
import { MODEL_WGSL } from "./model-shader";

export interface FrameParams {
  viewProj: Float32Array;
  eye: ArrayLike<number>;
  /** 光が進む向き(正規化不要) */
  lightDir: ArrayLike<number>;
  /** 描画ターゲットの画素数(輪郭線の太さ計算用) */
  viewport: [number, number];
  /** 影を投げる範囲の中心(既定: 0,10,0) */
  shadowCenter?: [number, number, number];
}

/** ライティング定数(ポスト処理側のプリセットと同じ形) */
export interface LightingParams {
  hemi: number;
  key: number;
  rim: number;
  spec: number;
  toonStrength: number;
  brightness: number;
  sky: [number, number, number];
  ground: [number, number, number];
  /** SSAO を陰影に掛ける強さ(0..1) */
  aoStrength: number;
  /** 顔のパーツを持ち上げる強さ(0 で無効) */
  faceBoost: number;
  /** 質感(物理ベースの反射・生地のツヤ・肌の透け感・凹凸)の強さ。0 で従来の MMD の見た目 */
  materialStrength: number;
}

export interface CreateOptions {
  /** テクスチャのパス(PMX 内の相対パス)から URL を決める。省略時は baseUrl + パス。利用者のローカルファイルを使うときに差し替える */
  resolveTexture?: (path: string) => string;
  /** 材質名 → 質感の種類。自動分類が合わない材質を指定し直す */
  materialOverrides?: Record<string, MaterialKind>;
  /** メインパスの色フォーマット(既定: キャンバスのフォーマット) */
  colorFormat?: GPUTextureFormat;
  /** メインパスのサンプル数(既定: 1) */
  sampleCount?: number;
}

export interface RenderOptions {
  edge: boolean;
  /** 輪郭線の太さ(px) */
  edgePx: number;
  shadow: boolean;
  ground: boolean;
}

interface DrawItem {
  bindGroup: GPUBindGroup;
  pipeline: GPURenderPipeline;
  indexCount: number;
  firstIndex: number;
  edge: boolean;
  castShadow: boolean;
}

export const DEPTH_FORMAT: GPUTextureFormat = "depth32float";
const SHADOW_SIZE = 2048;
const SHADOW_EXTENT = 60; // 影を描く正方形の一辺(モデル空間の単位)

const BLEND: GPUBlendState = {
  color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha" },
  alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
};

/** MMD モデル描画: GPU スキニング(BDEF/SDEF)、モーフ、トゥーン、輪郭線、セルフシャドウ、地面影。 */
export class MmdModelRenderer {
  readonly options: RenderOptions = { edge: true, edgePx: 1.4, shadow: true, ground: true };
  readonly lighting: LightingParams = {
    hemi: 0.16, key: 1.0, rim: 0.14, spec: 0.6, toonStrength: 1, brightness: 1.04,
    sky: [0.8, 0.86, 1], ground: [0.55, 0.5, 0.5], aoStrength: 0.5, faceBoost: 0.25, materialStrength: 0.6,
  };
  private aoView: GPUTextureView;
  private readonly frameLayout: GPUBindGroupLayout;
  private readonly sdefBuffer: GPUBuffer;
  private readonly dummyShadowView: GPUTextureView;
  private readonly shadowCmp: GPUSampler;
  private frameBindGroup!: GPUBindGroup;
  private shadowBindGroup!: GPUBindGroup;

  private readonly frameBuffer: GPUBuffer;
  private readonly frameData = new Float32Array(80);
  /** ステージの色付きライト(左右の逆光)。dir は「光の来る向き」 */
  readonly stageLights = {
    a: { dir: [-0.7, 0.55, 0.55] as [number, number, number], color: [1, 1, 1] as [number, number, number], intensity: 0 },
    b: { dir: [0.7, 0.55, 0.55] as [number, number, number], color: [1, 1, 1] as [number, number, number], intensity: 0 },
  };
  private cullOf: GPUCullMode[] = [];
  /** 材質ごとに推定した質感の種類(確認・デバッグ用) */
  materialReport: MaterialClassification[] = [];
  private pipeCtx!: { module: GPUShaderModule; layout: GPUPipelineLayout; vertexBuffers: GPUVertexBufferLayout[] };
  private reflFrameBuffer: GPUBuffer | null = null;
  private reflBindGroup: GPUBindGroup | null = null;
  private reflPipelines = new Map<GPUCullMode, GPURenderPipeline>();
  private reflFormat: GPUTextureFormat = "rgba16float";
  private readonly lightView = new Float32Array(16);
  private readonly lightProj = new Float32Array(16);
  private readonly lightViewProj = new Float32Array(16);
  private readonly boneBuffer: GPUBuffer;
  private readonly quatBuffer: GPUBuffer;
  private readonly morphBuffer: GPUBuffer;
  private readonly shadowTexture: GPUTexture;
  private readonly shadowView: GPUTextureView;

  private constructor(
    private readonly gpu: GpuContext,
    private readonly vertexBuffer: GPUBuffer,
    private readonly skinBuffer: GPUBuffer,
    private readonly maskBuffer: GPUBuffer,
    private readonly indexBuffer: GPUBuffer,
    private readonly indexFormat: GPUIndexFormat,
    private readonly items: DrawItem[],
    private readonly materialBuffers: GPUBuffer[],
    private readonly materialData: Float32Array[],
    private readonly pipelines: { edge: GPURenderPipeline; shadow: GPURenderPipeline; ground: GPURenderPipeline; depth: GPURenderPipeline },
    boneCount: number,
    vertexCount: number,
    sdefData: Float32Array,
    frameLayout: GPUBindGroupLayout,
    readonly stats: { missingTextures: string[] },
  ) {
    const { device } = gpu;
    this.frameBuffer = device.createBuffer({
      size: this.frameData.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const storage = (bytes: number) =>
      device.createBuffer({ size: Math.max(16, bytes), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.boneBuffer = storage(boneCount * 64);
    this.quatBuffer = storage(boneCount * 16);
    this.morphBuffer = storage(vertexCount * 16);
    const sdefBuffer = storage(sdefData.byteLength);
    if (sdefData.length) device.queue.writeBuffer(sdefBuffer, 0, sdefData as Float32Array<ArrayBuffer>);

    // 初期姿勢: 単位行列 / 単位クォータニオン
    const id = new Float32Array(boneCount * 16);
    const qid = new Float32Array(boneCount * 4);
    for (let i = 0; i < boneCount; i++) {
      id[i * 16] = id[i * 16 + 5] = id[i * 16 + 10] = id[i * 16 + 15] = 1;
      qid[i * 4 + 3] = 1;
    }
    device.queue.writeBuffer(this.boneBuffer, 0, id);
    device.queue.writeBuffer(this.quatBuffer, 0, qid);

    this.shadowTexture = device.createTexture({
      size: [SHADOW_SIZE, SHADOW_SIZE],
      format: DEPTH_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.shadowView = this.shadowTexture.createView();
    const dummy = device.createTexture({ size: [1, 1], format: DEPTH_FORMAT, usage: GPUTextureUsage.TEXTURE_BINDING });
    const cmp = device.createSampler({ compare: "less", magFilter: "linear", minFilter: "linear" });

    this.frameLayout = frameLayout;
    this.sdefBuffer = sdefBuffer;
    this.shadowCmp = cmp;
    this.dummyShadowView = dummy.createView();
    // AO テクスチャが未接続の間は「遮蔽なし(1)」の 1x1
    const white = device.createTexture({ size: [1, 1], format: "r8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    device.queue.writeTexture({ texture: white }, new Uint8Array([255]), { bytesPerRow: 1 }, [1, 1]);
    this.aoView = white.createView();
    this.rebuildFrameBindGroups();
  }

  private rebuildFrameBindGroups(): void {
    const { device } = this.gpu;
    const entries = (shadowView: GPUTextureView): GPUBindGroupEntry[] => [
      { binding: 0, resource: { buffer: this.frameBuffer } },
      { binding: 1, resource: { buffer: this.boneBuffer } },
      { binding: 2, resource: { buffer: this.morphBuffer } },
      { binding: 3, resource: { buffer: this.quatBuffer } },
      { binding: 4, resource: { buffer: this.sdefBuffer } },
      { binding: 5, resource: shadowView },
      { binding: 6, resource: this.shadowCmp },
      { binding: 7, resource: this.aoView },
    ];
    this.frameBindGroup = device.createBindGroup({ layout: this.frameLayout, entries: entries(this.shadowView) });
    // シャドウパス中は自分自身を読めないのでダミー深度を束縛
    this.shadowBindGroup = device.createBindGroup({ layout: this.frameLayout, entries: entries(this.dummyShadowView) });
  }

  /** SSAO の結果テクスチャを接続する(ポスト処理がリサイズで作り直したら呼ぶ)。 */
  setAmbientOcclusion(view: GPUTextureView): void {
    this.aoView = view;
    this.reflBindGroup = null; // AO を参照する束縛は作り直す
    this.rebuildFrameBindGroups();
  }

  static async create(gpu: GpuContext, model: PmxModel, baseUrl: string, createOptions: CreateOptions = {}): Promise<MmdModelRenderer> {
    const { device } = gpu;
    const colorFormat = createOptions.colorFormat ?? gpu.format;
    const sampleCount = createOptions.sampleCount ?? 1;
    const v = model.vertices;

    // 頂点バッファ 0: pos(3) normal(3) uv(2)
    const vdata = new Float32Array(v.count * 8);
    for (let i = 0; i < v.count; i++) {
      vdata.set(v.positions.subarray(i * 3, i * 3 + 3), i * 8);
      vdata.set(v.normals.subarray(i * 3, i * 3 + 3), i * 8 + 3);
      vdata.set(v.uvs.subarray(i * 2, i * 2 + 2), i * 8 + 6);
    }
    const vertexBuffer = device.createBuffer({ size: vdata.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(vertexBuffer, 0, vdata);

    // 頂点バッファ 1: ボーン index(u16×4) / 重み(f32×4) / SDEF index(u32) / 輪郭スケール(f32)  = 32 byte
    const skinData = new ArrayBuffer(v.count * 32);
    const sU16 = new Uint16Array(skinData), sF32 = new Float32Array(skinData), sU32 = new Uint32Array(skinData);
    for (let i = 0; i < v.count; i++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += v.boneWeights[i * 4 + k]!;
      for (let k = 0; k < 4; k++) {
        sU16[i * 16 + k] = Math.max(0, v.boneIndices[i * 4 + k]!);
        sF32[i * 8 + 2 + k] = sum > 0 ? v.boneWeights[i * 4 + k]! / sum : k === 0 ? 1 : 0;
      }
      sU32[i * 8 + 6] = v.sdefIndex[i]! < 0 ? 0xffffffff : v.sdefIndex[i]!;
      sF32[i * 8 + 7] = v.edgeScale[i]!;
    }
    // 頂点ごとの「脚らしさ」(ストッキングの質感を脚の頂点だけに適用する)
    const legMask = computeLegMask(model);
    const maskBuffer = device.createBuffer({ size: Math.max(16, legMask.byteLength), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(maskBuffer, 0, legMask as Float32Array<ArrayBuffer>);
    const skinBuffer = device.createBuffer({ size: skinData.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(skinBuffer, 0, skinData);

    // SDEF: c, r0, r1 を vec4 ×3 に整列
    const sdefCount = v.sdef.length / 9;
    const sdefData = new Float32Array(sdefCount * 12);
    for (let i = 0; i < sdefCount; i++) for (let k = 0; k < 3; k++) sdefData.set(v.sdef.subarray(i * 9 + k * 3, i * 9 + k * 3 + 3), i * 12 + k * 4);

    const use16 = v.count <= 65536;
    const idata: Uint16Array | Uint32Array = use16 ? Uint16Array.from(model.indices) : model.indices;
    const padded = new Uint8Array(Math.ceil(idata.byteLength / 4) * 4);
    padded.set(new Uint8Array(idata.buffer, idata.byteOffset, idata.byteLength));
    const indexBuffer = device.createBuffer({ size: padded.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(indexBuffer, 0, padded);

    // テクスチャ(失敗しても白で継続)
    const missing: string[] = [];
    const white = createSolidTexture(device, [255, 255, 255, 255]);
    const textures = await Promise.all(
      model.textures.map(async (path) => {
        try {
          return await loadImageTexture(device, createOptions.resolveTexture ? createOptions.resolveTexture(path) : baseUrl + encodeURI(path));
        } catch {
          missing.push(path);
          return null;
        }
      }),
    );
    const tex = (i: number) => (i >= 0 && i < textures.length ? (textures[i] ?? null) : null);

    const module = device.createShaderModule({ code: MODEL_WGSL });
    const frameLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } },
        { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } },
        { binding: 3, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } },
        { binding: 4, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } },
        { binding: 5, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "depth" } },
        { binding: 6, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "comparison" } },
        { binding: 7, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "unfilterable-float" } },
      ],
    });
    const matLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: {} },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: {} },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: {} },
      ],
    });
    const layout = device.createPipelineLayout({ bindGroupLayouts: [frameLayout, matLayout] });
    const vertexBuffers: GPUVertexBufferLayout[] = [
      {
        arrayStride: 32,
        attributes: [
          { shaderLocation: 0, offset: 0, format: "float32x3" },
          { shaderLocation: 1, offset: 12, format: "float32x3" },
          { shaderLocation: 2, offset: 24, format: "float32x2" },
        ],
      },
      {
        arrayStride: 32,
        attributes: [
          { shaderLocation: 3, offset: 0, format: "uint16x4" },
          { shaderLocation: 4, offset: 8, format: "float32x4" },
          { shaderLocation: 5, offset: 24, format: "uint32" },
          { shaderLocation: 6, offset: 28, format: "float32" },
        ],
      },
      { arrayStride: 4, attributes: [{ shaderLocation: 7, offset: 0, format: "float32" }] },
    ];

    const mainPipelines = new Map<GPUCullMode, GPURenderPipeline>();
    const mainPipeline = (cull: GPUCullMode) => {
      let p = mainPipelines.get(cull);
      if (!p) {
        p = device.createRenderPipeline({
          layout,
          vertex: { module, entryPoint: "vs", buffers: vertexBuffers },
          fragment: { module, entryPoint: "fs", targets: [{ format: colorFormat, blend: BLEND }] },
          primitive: { topology: "triangle-list", cullMode: cull, frontFace: "cw" },
          depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: "less" },
          multisample: { count: sampleCount },
        });
        mainPipelines.set(cull, p);
      }
      return p;
    };
    const pipelines = {
      edge: device.createRenderPipeline({
        layout,
        vertex: { module, entryPoint: "vs_edge", buffers: vertexBuffers },
        fragment: { module, entryPoint: "fs_edge", targets: [{ format: colorFormat, blend: BLEND }] },
        primitive: { topology: "triangle-list", cullMode: "front", frontFace: "cw" },
        depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: "less" },
        multisample: { count: sampleCount },
      }),
      depth: device.createRenderPipeline({
        layout,
        vertex: { module, entryPoint: "vs_depth", buffers: vertexBuffers },
        fragment: { module, entryPoint: "fs_shadow", targets: [] },
        primitive: { topology: "triangle-list", cullMode: "none", frontFace: "cw" },
        depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: "less" },
      }),
      shadow: device.createRenderPipeline({
        layout,
        vertex: { module, entryPoint: "vs_shadow", buffers: vertexBuffers },
        fragment: { module, entryPoint: "fs_shadow", targets: [] },
        primitive: { topology: "triangle-list", cullMode: "none", frontFace: "cw" },
        depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: "less", depthBias: 2, depthBiasSlopeScale: 2 },
      }),
      ground: device.createRenderPipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [frameLayout] }),
        vertex: { module, entryPoint: "vs_ground" },
        fragment: { module, entryPoint: "fs_ground", targets: [{ format: colorFormat, blend: BLEND }] },
        primitive: { topology: "triangle-list", cullMode: "none" },
        depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: "less" },
        multisample: { count: sampleCount },
      }),
    };

    const sampler = device.createSampler({
      magFilter: "linear", minFilter: "linear", mipmapFilter: "linear",
      addressModeU: "repeat", addressModeV: "repeat", maxAnisotropy: 8,
    });

    // 材質フラグ: 該当材質が 1 つも無い場合は全材質を対象にする(フラグ未設定のモデル対策)
    const anyCast = model.materials.some((m) => m.flags & MaterialFlag.CastSelfShadow);
    const anyRecv = model.materials.some((m) => m.flags & MaterialFlag.ReceiveSelfShadow);

    const classification = classifyModel(model, createOptions.materialOverrides);
    const materialBuffers: GPUBuffer[] = [];
    const materialData: Float32Array[] = [];
    const items: DrawItem[] = model.materials.map((m, mi) => {
      const base = tex(m.textureIndex);
      const toon = m.sharedToon ? null : tex(m.toonIndex);
      const sphere = m.sphereMode !== SphereMode.None ? tex(m.sphereTextureIndex) : null;
      const data = new Float32Array(32);
      const prof = PROFILES[classification[mi]!.kind];
      data.set(m.diffuse, 0);
      data.set(m.ambient, 4);
      data.set([...m.specular, m.shininess], 8);
      data.set([base ? 1 : 0, toon ? 1 : 0, m.sphereMode, sphere ? 1 : 0], 12);
      data.set(m.edgeColor, 16);
      // 顔のパーツ(材質名で判定): 顔・口・目・瞳・ハイライト・照れ・涙
      const isFace = /^(face|口|目|瞳|hl|照れ|涙|mouth|eye|pupil)$/i.test(m.name.trim()) || /^(face|mouth|eye|pupil|blush|tears?)$/i.test(m.nameEn.trim());
      data.set([m.edgeSize, !anyRecv || m.flags & MaterialFlag.ReceiveSelfShadow ? 1 : 0, isFace ? 1 : 0, prof.code], 20);
      data.set([prof.roughness, prof.specular, prof.sheen, prof.bump], 24);
      data.set([prof.sss, prof.bumpScale, prof.metallic, prof.micro], 28);
      const buf = device.createBuffer({ size: 128, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(buf, 0, data);
      materialBuffers.push(buf);
      materialData.push(data);
      const bindGroup = device.createBindGroup({
        layout: matLayout,
        entries: [
          { binding: 0, resource: { buffer: buf } },
          { binding: 1, resource: sampler },
          { binding: 2, resource: (base ?? white).createView() },
          { binding: 3, resource: (toon ?? white).createView() },
          { binding: 4, resource: (sphere ?? white).createView() },
        ],
      });
      return {
        bindGroup,
        pipeline: mainPipeline(m.flags & MaterialFlag.DoubleSided ? "none" : "back"),
        indexCount: m.indexCount,
        firstIndex: m.indexOffset,
        edge: (m.flags & MaterialFlag.Edge) !== 0,
        castShadow: !anyCast || (m.flags & MaterialFlag.CastSelfShadow) !== 0,
      };
    });

    const renderer = new MmdModelRenderer(
      gpu, vertexBuffer, skinBuffer, maskBuffer, indexBuffer, use16 ? "uint16" : "uint32", items, materialBuffers, materialData,
      pipelines, model.bones.length, v.count, sdefData, frameLayout, { missingTextures: missing },
    );
    renderer.pipeCtx = { module, layout, vertexBuffers };
    renderer.materialReport = classification;
    renderer.cullOf = model.materials.map((m) => (m.flags & MaterialFlag.DoubleSided ? "none" : "back") as GPUCullMode);
    return renderer;
  }

  /** スキン行列(16 float × ボーン数)とボーンのグローバル回転(4 float × ボーン数、SDEF 用)を更新する。 */
  updateBones(skinMatrices: Float32Array, boneRotations: Float32Array): void {
    this.gpu.device.queue.writeBuffer(this.boneBuffer, 0, skinMatrices as Float32Array<ArrayBuffer>);
    this.gpu.device.queue.writeBuffer(this.quatBuffer, 0, boneRotations as Float32Array<ArrayBuffer>);
  }

  /** ステージの床がモデルの影を受けるための素材(シャドウマップ・比較サンプラー・光の行列)。update() の後に有効。 */
  get shadowResources(): { view: GPUTextureView; sampler: GPUSampler; lightViewProj: Float32Array; size: number } {
    return { view: this.shadowView, sampler: this.shadowCmp, lightViewProj: this.lightViewProj, size: SHADOW_SIZE };
  }

  /** 頂点モーフのオフセット(頂点数 × vec4)をアップロードする。 */
  updateMorphDelta(delta: Float32Array): void {
    this.gpu.device.queue.writeBuffer(this.morphBuffer, 0, delta as Float32Array<ArrayBuffer>);
  }

  /** 材質パラメータ更新。params は stride 個ずつ(diffuse4, ambient4, specular4, edgeColor4, edgeSize...)。 */
  updateMaterial(index: number, params: Float32Array, stride: number): void {
    const d = this.materialData[index];
    if (!d) return;
    const o = index * stride;
    d.set(params.subarray(o, o + 12), 0); // diffuse, ambient, specular
    d.set(params.subarray(o + 12, o + 16), 16); // edge color
    d[20] = params[o + 16]!; // edge size
    this.gpu.device.queue.writeBuffer(this.materialBuffers[index]!, 0, d as Float32Array<ArrayBuffer>);
  }

  /** フレーム定数(カメラ、光、影行列)を書き込む。encodeShadow/draw の前に毎フレーム 1 回呼ぶ。 */
  update(p: FrameParams): void {
    const [lx, ly, lz] = [p.lightDir[0]!, p.lightDir[1]!, p.lightDir[2]!];
    const ll = Math.hypot(lx, ly, lz) || 1;
    const c = p.shadowCenter ?? [0, 10, 0];
    const eye: [number, number, number] = [c[0] - (lx / ll) * 60, c[1] - (ly / ll) * 60, c[2] - (lz / ll) * 60];
    const up: [number, number, number] = Math.abs(ly / ll) > 0.99 ? [0, 0, 1] : [0, 1, 0];
    lookAtLH(eye, c, up, this.lightView);
    orthographicLH(SHADOW_EXTENT, SHADOW_EXTENT, 1, 120, this.lightProj);
    mat4Multiply(this.lightProj, this.lightView, this.lightViewProj);

    const f = this.frameData;
    f.set(p.viewProj, 0);
    f.set(this.lightViewProj, 16);
    f[32] = lx / ll; f[33] = ly / ll; f[34] = lz / ll;
    f[36] = p.eye[0]!; f[37] = p.eye[1]!; f[38] = p.eye[2]!;
    f[40] = p.viewport[0]; f[41] = p.viewport[1]; f[42] = this.options.edgePx; f[43] = this.options.shadow ? 1 : 0;
    const L = this.lighting;
    f[44] = L.hemi; f[45] = L.key; f[46] = L.rim; f[47] = L.spec;
    f[48] = L.toonStrength; f[49] = L.aoStrength; f[50] = L.brightness; f[51] = L.faceBoost;
    f.set(L.sky, 52); f[55] = 1;
    f.set(L.ground, 56); f[59] = 1;
    const S = this.stageLights;
    f[60] = S.a.dir[0]; f[61] = S.a.dir[1]; f[62] = S.a.dir[2]; f[63] = S.a.intensity;
    f[64] = S.a.color[0]; f[65] = S.a.color[1]; f[66] = S.a.color[2]; f[67] = 1;
    f[68] = S.b.dir[0]; f[69] = S.b.dir[1]; f[70] = S.b.dir[2]; f[71] = S.b.intensity;
    f[72] = S.b.color[0]; f[73] = S.b.color[1]; f[74] = S.b.color[2]; f[75] = 1;
    f[76] = L.materialStrength; f[77] = 0; f[78] = 0; f[79] = 0;
    this.gpu.device.queue.writeBuffer(this.frameBuffer, 0, f);
  }

  /** シャドウマップを描画する(メインパスの前に呼ぶ)。 */
  encodeShadow(enc: GPUCommandEncoder): void {
    const pass = enc.beginRenderPass({
      colorAttachments: [],
      depthStencilAttachment: { view: this.shadowView, depthClearValue: 1, depthLoadOp: "clear", depthStoreOp: "store" },
    });
    if (this.options.shadow) {
      pass.setPipeline(this.pipelines.shadow);
      pass.setVertexBuffer(0, this.vertexBuffer);
      pass.setVertexBuffer(1, this.skinBuffer);
    pass.setVertexBuffer(2, this.maskBuffer);
      pass.setIndexBuffer(this.indexBuffer, this.indexFormat);
      pass.setBindGroup(0, this.shadowBindGroup);
      for (const it of this.items) {
        if (it.indexCount === 0 || !it.castShadow) continue;
        pass.setBindGroup(1, it.bindGroup);
        pass.drawIndexed(it.indexCount, 1, it.firstIndex);
      }
    }
    pass.end();
  }

  /**
   * 床の映り込み用: y を反転した viewProj で、モデルを反射テクスチャへ描く準備をする。
   * update() の後に呼ぶ。frontFace は反転するので ccw のパイプラインを使う。
   */
  updateReflection(mirroredViewProj: Float32Array, mirroredEye: ArrayLike<number>, size: [number, number], colorFormat: GPUTextureFormat): void {
    const { device } = this.gpu;
    this.reflFormat = colorFormat;
    if (!this.reflFrameBuffer) {
      this.reflFrameBuffer = device.createBuffer({ size: this.frameData.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      this.reflBindGroup = null;
    }
    const f = this.frameData.slice();
    f.set(mirroredViewProj, 0);
    f[36] = mirroredEye[0]!; f[37] = mirroredEye[1]!; f[38] = mirroredEye[2]!;
    f[40] = size[0]; f[41] = size[1];
    f[49] = 0; // SSAO は画面解像度なので鏡像では使わない
    device.queue.writeBuffer(this.reflFrameBuffer, 0, f);
    if (!this.reflBindGroup) {
      this.reflBindGroup = device.createBindGroup({
        layout: this.frameLayout,
        entries: [
          { binding: 0, resource: { buffer: this.reflFrameBuffer } },
          { binding: 1, resource: { buffer: this.boneBuffer } },
          { binding: 2, resource: { buffer: this.morphBuffer } },
          { binding: 3, resource: { buffer: this.quatBuffer } },
          { binding: 4, resource: { buffer: this.sdefBuffer } },
          { binding: 5, resource: this.dummyShadowView },
          { binding: 6, resource: this.shadowCmp },
          { binding: 7, resource: this.aoView },
        ],
      });
    }
  }

  /** 鏡像のモデルを描く(輪郭線なし)。 */
  drawReflection(pass: GPURenderPassEncoder): void {
    if (!this.reflBindGroup) return;
    const { device } = this.gpu;
    const { module, layout, vertexBuffers } = this.pipeCtx;
    const pipe = (cull: GPUCullMode) => {
      let p = this.reflPipelines.get(cull);
      if (!p) {
        p = device.createRenderPipeline({
          layout,
          vertex: { module, entryPoint: "vs", buffers: vertexBuffers },
          fragment: { module, entryPoint: "fs", targets: [{ format: this.reflFormat, blend: BLEND }] },
          primitive: { topology: "triangle-list", cullMode: cull, frontFace: "ccw" },
          depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: "less" },
        });
        this.reflPipelines.set(cull, p);
      }
      return p;
    };
    pass.setBindGroup(0, this.reflBindGroup);
    pass.setVertexBuffer(0, this.vertexBuffer);
    pass.setVertexBuffer(1, this.skinBuffer);
    pass.setVertexBuffer(2, this.maskBuffer);
    pass.setIndexBuffer(this.indexBuffer, this.indexFormat);
    this.items.forEach((it, i) => {
      if (it.indexCount === 0) return;
      pass.setPipeline(pipe(this.cullOf[i] ?? "back"));
      pass.setBindGroup(1, it.bindGroup);
      pass.drawIndexed(it.indexCount, 1, it.firstIndex);
    });
  }

  /** 深度プリパス(SSAO 用、1 サンプル)。encoder の pass は深度のみのアタッチメント。 */
  drawDepth(pass: GPURenderPassEncoder): void {
    pass.setPipeline(this.pipelines.depth);
    pass.setBindGroup(0, this.frameBindGroup);
    pass.setVertexBuffer(0, this.vertexBuffer);
    pass.setVertexBuffer(1, this.skinBuffer);
    pass.setVertexBuffer(2, this.maskBuffer);
    pass.setIndexBuffer(this.indexBuffer, this.indexFormat);
    for (const it of this.items) {
      if (it.indexCount === 0) continue;
      pass.setBindGroup(1, it.bindGroup);
      pass.drawIndexed(it.indexCount, 1, it.firstIndex);
    }
  }

  draw(pass: GPURenderPassEncoder): void {
    pass.setBindGroup(0, this.frameBindGroup);
    if (this.options.ground && this.options.shadow) {
      pass.setPipeline(this.pipelines.ground);
      pass.draw(6);
    }
    pass.setVertexBuffer(0, this.vertexBuffer);
    pass.setVertexBuffer(1, this.skinBuffer);
    pass.setVertexBuffer(2, this.maskBuffer);
    pass.setIndexBuffer(this.indexBuffer, this.indexFormat);
    let current: GPURenderPipeline | null = null;
    for (const it of this.items) {
      if (it.indexCount === 0) continue;
      if (it.pipeline !== current) { pass.setPipeline(it.pipeline); current = it.pipeline; }
      pass.setBindGroup(1, it.bindGroup);
      pass.drawIndexed(it.indexCount, 1, it.firstIndex);
    }
    if (this.options.edge) {
      pass.setPipeline(this.pipelines.edge);
      for (const it of this.items) {
        if (it.indexCount === 0 || !it.edge) continue;
        pass.setBindGroup(1, it.bindGroup);
        pass.drawIndexed(it.indexCount, 1, it.firstIndex);
      }
    }
  }
}
