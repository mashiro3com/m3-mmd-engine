import type { GpuContext } from "@mmdengine/gpu";
import { type GlbMesh, parseGlb } from "./glb";
import { type ReactorState } from "./audio-reactor";
import { type Fixture, type FixtureRole, LightShow, type LightShowConfig } from "./light-show";
import { STAGE_WGSL } from "./shaders";

export interface StageOptions {
  /** GLB の URL */
  glbUrl: string;
  /** 1 メートルあたりのエンジン単位(MMD は約 12.5) */
  unitScale?: number;
  colorFormat: GPUTextureFormat;
  sampleCount: number;
  depthFormat: GPUTextureFormat;
  palette: [number, number, number][];
  show?: Partial<LightShowConfig>;
}

export interface StageFrame {
  view: Float32Array;
  viewProj: Float32Array;
  eye: ArrayLike<number>;
  dt: number;
  time: number;
  reactor: ReactorState;
}

const MAX_BEAMS = 48;
const LIGHTVP_OFFSET = 108;
const SHADOWP_OFFSET = 124;
const BEAM_OFFSET = 128;
const UNIFORM_FLOATS = BEAM_OFFSET + MAX_BEAMS * 12;
const PARTICLES = 520;
const SEG = 28;

interface DrawMesh {
  name: string;
  kind: number;
  vbuf: GPUBuffer;
  ibuf: GPUBuffer;
  count: number;
  bind: GPUBindGroup;
}

/** ライブステージ: GLB の構造物 + 背景動画の映像面 + 鏡面の床 + ビーム/フレア/ボケ。 */
export class StageRenderer {
  readonly show: LightShow;
  readonly fixtures: Fixture[];
  /** ブルームのかかり具合の目安: 映像面の明るさ */
  screenGain = 0.72;
  floorReflection = 0.34;
  floorBlur = 2.2;
  haze = 0.5;
  /** モデルが床に落とす影の濃さ(0..1) */
  shadowStrength = 0.75;

  private meshes: DrawMesh[] = [];
  /** 映像面(0=左, 1=中央, 2=右)。無い面は present=false */
  private screens: { present: boolean; center: [number, number, number]; right: [number, number, number]; up: [number, number, number]; width: number; height: number }[] = [0, 1, 2].map(() => ({
    present: false, center: [0, 0, 0], right: [1, 0, 0], up: [0, 1, 0], width: 1, height: 1,
  }));
  private screenSpan = 200;
  private readonly uMain: GPUBuffer;
  private readonly uRefl: GPUBuffer;
  private readonly data = new Float32Array(UNIFORM_FLOATS);
  private readonly partsBuf: GPUBuffer;
  private readonly parts = new Float32Array(PARTICLES * 8);
  private readonly pvel = new Float32Array(PARTICLES * 3);
  private readonly pmeta = new Float32Array(PARTICLES * 3); // phase, colorIdx, baseAlpha
  private readonly layout0: GPUBindGroupLayout;
  private readonly layout1: GPUBindGroupLayout;
  private pipes!: ReturnType<typeof makePipelines>;
  private reflPipes!: ReturnType<typeof makePipelines>;
  private reflTex!: GPUTexture;
  private reflDepth!: GPUTexture;
  private dummyRefl: GPUTexture;
  private dummyVideo: VideoFrame | null = null;
  private groupMain: GPUBindGroup | null = null;
  private groupRefl: GPUBindGroup | null = null;
  private videos: (HTMLVideoElement | null)[] = [null, null, null];
  private shadow: { view: GPUTextureView; sampler: GPUSampler; lightViewProj: Float32Array; size: number } | null = null;
  private dummyShadow: GPUTexture;
  private dummyShadowSampler: GPUSampler;
  private readonly sampler: GPUSampler;
  private rw = 1;
  private rh = 1;
  private rand = 12345;

  private constructor(
    private readonly gpu: GpuContext,
    private readonly opts: Required<Pick<StageOptions, "colorFormat" | "sampleCount" | "depthFormat">> & { palette: [number, number, number][] },
    meshes: GlbMesh[],
    unitScale: number,
    showCfg: LightShowConfig,
  ) {
    const { device } = gpu;
    this.sampler = device.createSampler({ magFilter: "linear", minFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
    this.uMain = device.createBuffer({ size: this.data.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.uRefl = device.createBuffer({ size: this.data.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.partsBuf = device.createBuffer({ size: this.parts.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.layout0 = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, externalTexture: {} },
        { binding: 4, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } },
        { binding: 5, visibility: GPUShaderStage.FRAGMENT, externalTexture: {} },
        { binding: 6, visibility: GPUShaderStage.FRAGMENT, externalTexture: {} },
        { binding: 7, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "depth" } },
        { binding: 8, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "comparison" } },
      ],
    });
    this.layout1 = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } }],
    });
    this.dummyShadow = device.createTexture({ size: [1, 1], format: opts.depthFormat, usage: GPUTextureUsage.TEXTURE_BINDING });
    this.dummyShadowSampler = device.createSampler({ compare: "less" });
    this.dummyRefl = device.createTexture({ size: [1, 1], format: this.opts.colorFormat, usage: GPUTextureUsage.TEXTURE_BINDING });

    // 映像面・床・LED・照明器具を分類
    const fixtures: Fixture[] = [];
    let ledIndex = 0;
    for (const m of meshes) {
      const name = m.name.toLowerCase();
      let kind = 0;
      let screenIdx = 0;
      if (name === "screen" || name.startsWith("screen_")) {
        kind = 3;
        screenIdx = name.endsWith("_l") ? 0 : name.endsWith("_r") ? 2 : 1;
        this.screens[screenIdx] = { present: true, ...screenFrame(m) };
      } else if (name.startsWith("floor")) kind = 2;
      else if (name.startsWith("led_")) kind = 1;
      else if (name.startsWith("wall_back")) kind = 4;
      else if (name.startsWith("fxwall")) kind = 7;
      if (name.startsWith("fx_")) {
        const role = (name.split("_")[1] ?? "top") as FixtureRole;
        fixtures.push({
          name: m.name, role: (["top", "mid", "front", "side", "floor"].includes(role) ? role : "top") as FixtureRole,
          pos: [(m.bboxMin[0] + m.bboxMax[0]) / 2, (m.bboxMin[1] + m.bboxMax[1]) / 2, (m.bboxMin[2] + m.bboxMax[2]) / 2],
          index: fixtures.length,
        });
      }
      const interleaved = new Float32Array((m.positions.length / 3) * 6);
      for (let i = 0; i < m.positions.length / 3; i++) {
        interleaved.set(m.positions.subarray(i * 3, i * 3 + 3), i * 6);
        interleaved.set(m.normals.subarray(i * 3, i * 3 + 3), i * 6 + 3);
      }
      const vbuf = device.createBuffer({ size: interleaved.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(vbuf, 0, interleaved);
      const idx = m.indices;
      const ibuf = device.createBuffer({ size: Math.ceil(idx.byteLength / 4) * 4, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(ibuf, 0, idx as Uint32Array<ArrayBuffer>);
      const mu = device.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(mu, 0, new Float32Array([
        ...m.material.baseColor, ...m.material.emissive, kind, m.material.metallic, m.material.roughness, kind === 1 ? ledIndex++ : kind === 3 ? screenIdx : 0, kind === 1 && name.startsWith("led_grid") ? 0.28 : 1,
      ]));
      this.meshes.push({
        name: m.name, kind, vbuf, ibuf, count: idx.length,
        bind: device.createBindGroup({ layout: this.layout1, entries: [{ binding: 0, resource: { buffer: mu } }] }),
      });
    }
    void unitScale;
    const present = this.screens.filter((q) => q.present);
    if (present.length) this.screenSpan = Math.max(...present.map((q) => Math.abs(q.center[0]) + q.width / 2)) * 1.1;
    this.fixtures = fixtures.slice(0, MAX_BEAMS);
    this.show = new LightShow(this.fixtures, showCfg);
    this.pipes = makePipelines(gpu, this.layout0, this.layout1, { format: this.opts.colorFormat, sampleCount: this.opts.sampleCount, depthFormat: this.opts.depthFormat, frontFace: "ccw" });
    this.reflPipes = makePipelines(gpu, this.layout0, this.layout1, { format: this.opts.colorFormat, sampleCount: 1, depthFormat: this.opts.depthFormat, frontFace: "cw" });
    this.initParticles();
  }

  static async create(gpu: GpuContext, o: StageOptions): Promise<StageRenderer> {
    const buf = await (await fetch(o.glbUrl)).arrayBuffer();
    const meshes = parseGlb(buf, o.unitScale ?? 12.5);
    return new StageRenderer(
      gpu,
      { colorFormat: o.colorFormat, sampleCount: o.sampleCount, depthFormat: o.depthFormat, palette: o.palette },
      meshes, o.unitScale ?? 12.5,
      { palette: o.palette, ...o.show },
    );
  }

  /** モデルの影を床に映すための素材を渡す(MmdModelRenderer.shadowResources)。毎フレームの update() の前に渡し直してよい。 */
  setShadow(s: { view: GPUTextureView; sampler: GPUSampler; lightViewProj: Float32Array; size: number } | null): void {
    this.shadow = s;
  }

  /** 左・中央・右の映像面に動画を割り当てる(省略した面はパレットのグラデーション)。 */
  setVideos(v: { left?: HTMLVideoElement | null; center?: HTMLVideoElement | null; right?: HTMLVideoElement | null }): void {
    this.videos = [v.left ?? null, v.center ?? null, v.right ?? null];
  }

  /** 中央の映像面だけに動画を割り当てる(1 画面ステージ向け)。 */
  setVideo(video: HTMLVideoElement | null): void {
    this.videos = [null, video, null];
  }

  /** 映像面のうち、動画を割り当てられる面の数と位置(再生同期用) */
  get screenPresent(): boolean[] {
    return this.screens.map((q) => q.present);
  }

  private videoReady(i: number): boolean {
    const v = this.videos[i];
    return !!v && this.screens[i]!.present && v.readyState >= 2 && v.videoWidth > 0;
  }

  get beamCount(): number {
    return this.fixtures.length;
  }

  /** 反射テクスチャ(画面の半分の解像度)を作り直す。キャンバスのサイズ変更のたびに呼ぶ。 */
  resize(w: number, h: number): void {
    const rw = Math.max(2, w >> 1), rh = Math.max(2, h >> 1);
    if (rw === this.rw && rh === this.rh && this.reflTex) return;
    this.rw = rw; this.rh = rh;
    this.reflTex?.destroy(); this.reflDepth?.destroy();
    const { device } = this.gpu;
    this.reflTex = device.createTexture({ size: [rw, rh], format: this.opts.colorFormat, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    this.reflDepth = device.createTexture({ size: [rw, rh], format: this.opts.depthFormat, usage: GPUTextureUsage.RENDER_ATTACHMENT });
  }

  get reflectionSize(): [number, number] {
    return [this.rw, this.rh];
  }

  private rnd(): number {
    this.rand = (this.rand * 1664525 + 1013904223) >>> 0;
    return this.rand / 4294967296;
  }

  private spawn(i: number, anywhere: boolean): void {
    const half = this.screenSpan;
    this.parts[i * 8] = (this.rnd() - 0.5) * 2 * half;
    this.parts[i * 8 + 1] = anywhere ? 2 + this.rnd() * 130 : this.rnd() * 6;
    this.parts[i * 8 + 2] = -70 + this.rnd() * 220;
    const big = this.rnd() > 0.88;
    this.parts[i * 8 + 3] = big ? 5 + this.rnd() * 6 : 0.8 + this.rnd() * 3.2;
    this.pvel[i * 3] = (this.rnd() - 0.5) * 3; this.pvel[i * 3 + 1] = 1.5 + this.rnd() * 6; this.pvel[i * 3 + 2] = (this.rnd() - 0.5) * 3;
    this.pmeta[i * 3] = this.rnd() * 6.283; this.pmeta[i * 3 + 1] = Math.floor(this.rnd() * 4); this.pmeta[i * 3 + 2] = big ? 0.12 : 0.28 + this.rnd() * 0.3;
  }

  private initParticles(): void {
    for (let i = 0; i < PARTICLES; i++) this.spawn(i, true);
  }

  private writeUniforms(buf: GPUBuffer, f: StageFrame, mirror: boolean): void {
    const d = this.data;
    const vp = f.viewProj;
    for (let i = 0; i < 16; i++) d[i] = vp[i]!;
    if (mirror) for (let i = 4; i < 8; i++) d[i] = -d[i]!; // y を反転(床の鏡像)
    d[16] = f.eye[0]!; d[17] = mirror ? -f.eye[1]! : f.eye[1]!; d[18] = f.eye[2]!; d[19] = 1;
    d[20] = f.time; d[21] = f.reactor.beat; d[22] = f.reactor.bass; d[23] = f.reactor.level;
    d[24] = this.floorReflection; d[25] = this.floorBlur; d[26] = f.reactor.beat; d[27] = this.haze;
    d[28] = this.screenGain; d[29] = this.videoReady(0) ? 1 : 0; d[30] = this.videoReady(1) ? 1 : 0; d[31] = this.videoReady(2) ? 1 : 0;
    const pal = this.opts.palette;
    for (let i = 0; i < 4; i++) {
      const c = pal[i % pal.length]!;
      d[32 + i * 4] = c[0]; d[33 + i * 4] = c[1]; d[34 + i * 4] = c[2]; d[35 + i * 4] = 1;
    }
    // カメラの右・上ベクトル(ビルボード用): ビュー行列の 1・2 行目
    d[48] = f.view[0]!; d[49] = f.view[4]!; d[50] = f.view[8]!; d[51] = 0;
    d[52] = f.view[1]!; d[53] = f.view[5]!; d[54] = f.view[9]!; d[55] = 0;
    d[56] = this.rw; d[57] = this.rh; d[58] = this.fixtures.length; d[59] = PARTICLES;
    // 動画の縦横比(読み込み前は 16:9)。面の縦横比と比べて、はみ出す方向を切り出す
    const vref = this.videos.find((v) => v && v.videoWidth > 0);
    const videoAspect = vref ? vref.videoWidth / vref.videoHeight : 16 / 9;
    if (this.shadow) {
      for (let i = 0; i < 16; i++) d[LIGHTVP_OFFSET + i] = this.shadow.lightViewProj[i]!;
      d[SHADOWP_OFFSET] = this.shadowStrength; d[SHADOWP_OFFSET + 1] = this.shadow.size; d[SHADOWP_OFFSET + 2] = 1; d[SHADOWP_OFFSET + 3] = 0;
    } else {
      d[SHADOWP_OFFSET] = 0; d[SHADOWP_OFFSET + 1] = 1; d[SHADOWP_OFFSET + 2] = 0; d[SHADOWP_OFFSET + 3] = 0;
    }
    this.screens.forEach((q, i) => {
      const o = 60 + i * 16;
      d[o] = q.center[0]; d[o + 1] = q.center[1]; d[o + 2] = q.center[2]; d[o + 3] = q.width;
      d[o + 4] = q.right[0]; d[o + 5] = q.right[1]; d[o + 6] = q.right[2]; d[o + 7] = q.height;
      d[o + 8] = q.up[0]; d[o + 9] = q.up[1]; d[o + 10] = q.up[2]; d[o + 11] = 0;
      const aspect = q.width / q.height;
      let uc = 0.5, us = 1, vc = 0.5, vs = 1;
      if (aspect < videoAspect) { us = aspect / videoAspect; uc = i === 0 ? 0.5 - 0.12 : i === 2 ? 0.5 + 0.12 : 0.5; uc = Math.min(1 - us / 2, Math.max(us / 2, uc)); } // 動画は中央に絵が集まりがちなので、切り出しの中心は中央寄り(左はやや左、右はやや右)
      else if (aspect > videoAspect) vs = videoAspect / aspect;
      d[o + 12] = uc; d[o + 13] = us; d[o + 14] = vc; d[o + 15] = vs;
    });
    this.gpu.device.queue.writeBuffer(buf, 0, d);
  }

  /** 毎フレーム 1 回。照明ショーと粒子を進め、ユニフォームとバインドグループを作る。 */
  update(f: StageFrame): void {
    const { device } = this.gpu;
    this.show.update(f.dt, f.time, f.reactor, f.eye);

    // ビーム → ユニフォームの配列
    const b = this.data;
    this.show.beams.forEach((beam, i) => {
      const o = BEAM_OFFSET + i * 12;
      b[o] = beam.pos[0]; b[o + 1] = beam.pos[1]; b[o + 2] = beam.pos[2]; b[o + 3] = beam.tanHalf;
      b[o + 4] = beam.dir[0]; b[o + 5] = beam.dir[1]; b[o + 6] = beam.dir[2]; b[o + 7] = beam.length;
      b[o + 8] = beam.color[0]; b[o + 9] = beam.color[1]; b[o + 10] = beam.color[2]; b[o + 11] = beam.intensity;
    });
    this.writeUniforms(this.uMain, f, false);
    this.writeUniforms(this.uRefl, f, true);

    // 粒子(ボケ)
    const lv = f.reactor.level, bt = f.reactor.beat;
    for (let i = 0; i < PARTICLES; i++) {
      const o = i * 8;
      const ph = this.pmeta[i * 3]!;
      this.parts[o] = this.parts[o]! + (this.pvel[i * 3]! + Math.sin(f.time * 0.4 + ph) * 1.4) * f.dt;
      this.parts[o + 1] = this.parts[o + 1]! + this.pvel[i * 3 + 1]! * f.dt * (0.6 + lv);
      this.parts[o + 2] = this.parts[o + 2]! + this.pvel[i * 3 + 2]! * f.dt;
      if (this.parts[o + 1]! > 140) this.spawn(i, false);
      const c = this.opts.palette[this.pmeta[i * 3 + 1]! % this.opts.palette.length]!;
      const tw = 0.55 + 0.45 * Math.sin(f.time * 1.7 + ph * 3);
      const a = this.pmeta[i * 3 + 2]! * tw * (0.3 + 0.45 * lv + 0.4 * bt) * (0.4 + 0.6 * this.haze);
      this.parts[o + 4] = c[0] * 0.65 + 0.35; this.parts[o + 5] = c[1] * 0.65 + 0.35; this.parts[o + 6] = c[2] * 0.65 + 0.35; this.parts[o + 7] = a;
    }
    device.queue.writeBuffer(this.partsBuf, 0, this.parts);

    // 外部テクスチャ(動画)は毎フレーム作る必要がある。無い面にはダミー(2x2)を入れる
    if (!this.dummyVideo) {
      const c = new OffscreenCanvas(2, 2);
      c.getContext("2d")!.fillRect(0, 0, 2, 2);
      this.dummyVideo = new VideoFrame(c, { timestamp: 0 });
    }
    const ext = [0, 1, 2].map((i) =>
      device.importExternalTexture({ source: this.videoReady(i) ? this.videos[i]! : this.dummyVideo! }),
    );
    const mk = (ubuf: GPUBuffer, refl: GPUTextureView) =>
      device.createBindGroup({
        layout: this.layout0,
        entries: [
          { binding: 0, resource: { buffer: ubuf } },
          { binding: 1, resource: refl },
          { binding: 2, resource: this.sampler },
          { binding: 3, resource: ext[0]! },
          { binding: 4, resource: { buffer: this.partsBuf } },
          { binding: 5, resource: ext[1]! },
          { binding: 6, resource: ext[2]! },
          { binding: 7, resource: this.shadow ? this.shadow.view : this.dummyShadow.createView() },
          { binding: 8, resource: this.shadow ? this.shadow.sampler : this.dummyShadowSampler },
        ],
      });
    this.groupMain = mk(this.uMain, this.reflTex.createView());
    this.groupRefl = mk(this.uRefl, this.dummyRefl.createView());
  }

  /** 反射テクスチャへ、鏡像のシーンを描く。drawModel でモデルの鏡像を差し込む。 */
  encodeReflection(enc: GPUCommandEncoder, drawModel: (pass: GPURenderPassEncoder) => void): void {
    const pass = enc.beginRenderPass({
      colorAttachments: [{ view: this.reflTex.createView(), clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: "clear", storeOp: "store" }],
      depthStencilAttachment: { view: this.reflDepth.createView(), depthClearValue: 1, depthLoadOp: "clear", depthStoreOp: "discard" },
    });
    this.drawOpaque(pass, true);
    drawModel(pass);
    this.drawTransparent(pass, true);
    pass.end();
  }

  drawOpaque(pass: GPURenderPassEncoder, refl = false): void {
    const g = refl ? this.groupRefl : this.groupMain;
    if (!g) return;
    const p = refl ? this.reflPipes : this.pipes;
    pass.setPipeline(p.mesh);
    pass.setBindGroup(0, g);
    for (const m of this.meshes) {
      if (refl && m.kind === 2) continue; // 鏡像に床そのものは描かない
      pass.setBindGroup(1, m.bind);
      pass.setVertexBuffer(0, m.vbuf);
      pass.setIndexBuffer(m.ibuf, "uint32");
      pass.drawIndexed(m.count);
    }
  }

  drawTransparent(pass: GPURenderPassEncoder, refl = false): void {
    const g = refl ? this.groupRefl : this.groupMain;
    if (!g) return;
    const p = refl ? this.reflPipes : this.pipes;
    pass.setBindGroup(0, g);
    const n = this.fixtures.length;
    pass.setPipeline(p.beam);
    pass.draw(SEG * 3, n);
    pass.setPipeline(p.part);
    pass.draw(6, PARTICLES);
    pass.setPipeline(p.flare);
    pass.draw(6, n);
  }

  /** 鏡像描画用: viewProj の y を反転した行列(StageFrame と同じ規則) */
  static mirror(vp: Float32Array, out = new Float32Array(16)): Float32Array {
    out.set(vp);
    for (let i = 4; i < 8; i++) out[i] = -out[i]!;
    return out;
  }
}

function makePipelines(
  gpu: GpuContext, layout0: GPUBindGroupLayout, layout1: GPUBindGroupLayout,
  o: { format: GPUTextureFormat; sampleCount: number; depthFormat: GPUTextureFormat; frontFace: GPUFrontFace },
) {
  const { device } = gpu;
  const module = device.createShaderModule({ code: STAGE_WGSL });
  const meshLayout = device.createPipelineLayout({ bindGroupLayouts: [layout0, layout1] });
  const fxLayout = device.createPipelineLayout({ bindGroupLayouts: [layout0] });
  const additive: GPUBlendState = { color: { srcFactor: "one", dstFactor: "one" }, alpha: { srcFactor: "one", dstFactor: "one" } };
  const ms = { count: o.sampleCount };
  const mesh = device.createRenderPipeline({
    layout: meshLayout,
    vertex: { module, entryPoint: "vs_mesh", buffers: [{ arrayStride: 24, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }, { shaderLocation: 1, offset: 12, format: "float32x3" }] }] },
    fragment: { module, entryPoint: "fs_mesh", targets: [{ format: o.format }] },
    primitive: { topology: "triangle-list", cullMode: "back", frontFace: o.frontFace },
    depthStencil: { format: o.depthFormat, depthWriteEnabled: true, depthCompare: "less" },
    multisample: ms,
  });
  const fx = (vs: string, fs: string) =>
    device.createRenderPipeline({
      layout: fxLayout,
      vertex: { module, entryPoint: vs },
      fragment: { module, entryPoint: fs, targets: [{ format: o.format, blend: additive }] },
      primitive: { topology: "triangle-list", cullMode: "none" },
      depthStencil: { format: o.depthFormat, depthWriteEnabled: false, depthCompare: "less-equal" },
      multisample: ms,
    });
  return { mesh, beam: fx("vs_beam", "fs_beam"), flare: fx("vs_flare", "fs_flare"), part: fx("vs_part", "fs_part") };
}

/**
 * 映像面メッシュから、位置・向き・大きさを割り出す。画面は垂直(Y 軸まわりの回転のみ)で、客席側(-z)を向く前提。
 * 最も面積の大きい三角形の法線を面の向きとし、その面内の右・上方向へ全頂点を射影して幅と高さを求める。
 */
export function screenFrame(m: GlbMesh): { center: [number, number, number]; right: [number, number, number]; up: [number, number, number]; width: number; height: number } {
  const P = m.positions, I = m.indices;
  let best = 0, nx = 0, ny = 0, nz = -1;
  for (let t = 0; t + 2 < I.length; t += 3) {
    const a = I[t]! * 3, b = I[t + 1]! * 3, c = I[t + 2]! * 3;
    const ux = P[b]! - P[a]!, uy = P[b + 1]! - P[a + 1]!, uz = P[b + 2]! - P[a + 2]!;
    const vx = P[c]! - P[a]!, vy = P[c + 1]! - P[a + 1]!, vz = P[c + 2]! - P[a + 2]!;
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    const area = Math.hypot(cx, cy, cz);
    if (area > best && Math.abs(cy) < area * 0.3) { best = area; nx = cx / area; ny = cy / area; nz = cz / area; }
  }
  void ny;
  // 客席側(-z)を向くように符号をそろえる(水平成分だけを使う)
  let hx = nx, hz = nz;
  const hl = Math.hypot(hx, hz) || 1;
  hx /= hl; hz /= hl;
  if (hz > 0) { hx = -hx; hz = -hz; }
  // 画面の右 = cross(法線, 上)、上 = cross(右, 法線)
  const rx = -hz, rz = hx; // cross((hx,0,hz),(0,1,0)) = (0*0-hz*1, hz*0-hx*0, hx*1-0*0) → (-hz, 0, hx)
  const right: [number, number, number] = [rx, 0, rz];
  const up: [number, number, number] = [0, 1, 0];
  let minR = 1e30, maxR = -1e30, minU = 1e30, maxU = -1e30, minN = 1e30, maxN = -1e30;
  for (let i = 0; i < P.length; i += 3) {
    const r = P[i]! * rx + P[i + 2]! * rz, u = P[i + 1]!, n = P[i]! * hx + P[i + 2]! * hz;
    minR = Math.min(minR, r); maxR = Math.max(maxR, r); minU = Math.min(minU, u); maxU = Math.max(maxU, u);
    minN = Math.min(minN, n); maxN = Math.max(maxN, n);
  }
  const cr = (minR + maxR) / 2, cu = (minU + maxU) / 2, cn = (minN + maxN) / 2;
  return {
    center: [cr * rx + cn * hx, cu, cr * rz + cn * hz],
    right, up, width: maxR - minR, height: maxU - minU,
  };
}
