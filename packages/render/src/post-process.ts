import type { GpuContext } from "@mmdengine/gpu";
import { AO_BLUR_WGSL, BLOOM_WGSL, COMPOSITE_WGSL, SSAO_WGSL } from "./post-shaders";
import type { PostSettings } from "./presets";

export const HDR_FORMAT: GPUTextureFormat = "rgba16float";
export const SCENE_DEPTH_FORMAT: GPUTextureFormat = "depth32float";
export const MSAA_SAMPLES = 4;
const BLOOM_LEVELS = 5;

export interface ProjectionInfo {
  /** 射影行列の [0][0] と [1][1] */
  p00: number;
  p11: number;
  near: number;
  far: number;
}

interface Pass {
  pipeline: GPURenderPipeline;
  bindGroup: GPUBindGroup;
  uniform: GPUBuffer;
}

/**
 * ポスト処理チェーン: MSAA シーン → 解決(HDR)→ SSAO → ブルーム → トーンマップ/グレーディング → 画面。
 * 呼び出し側の流れ:
 *   resize → 深度プリパス(depthPrepassDescriptor) → encodeAO → メインパス(mainPassDescriptor)
 *   → encodeComposite(キャンバスのビュー)
 */
export class PostProcess {
  settings: PostSettings;
  /** AO テクスチャが作り直されたときに通知(モデル描画側のバインドを更新する) */
  onTexturesChanged: (() => void) | null = null;

  private w = 0;
  private h = 0;
  private msaaColor!: GPUTexture;
  private msaaDepth!: GPUTexture;
  private hdr!: GPUTexture;
  private depth1!: GPUTexture;
  private ao!: GPUTexture;
  private aoTmp!: GPUTexture;
  private bloomLevels: GPUTexture[] = [];

  private readonly sampler: GPUSampler;
  private readonly ssaoPipeline: GPURenderPipeline;
  private readonly blurPipeline: GPURenderPipeline;
  private readonly bloomPre: GPURenderPipeline;
  private readonly bloomDown: GPURenderPipeline;
  private readonly bloomUp: GPURenderPipeline;
  private readonly compositePipeline: GPURenderPipeline;

  private ssaoPass!: Pass;
  private blurH!: Pass;
  private blurV!: Pass;
  private preBind!: { bg: GPUBindGroup; u: GPUBuffer };
  private downBinds: { bg: GPUBindGroup; u: GPUBuffer }[] = [];
  private upBinds: { bg: GPUBindGroup; u: GPUBuffer }[] = [];
  private compositeBind!: { bg: GPUBindGroup; u: GPUBuffer };
  private aoClearView!: GPUTextureView;
  private lastProj: ProjectionInfo = { p00: 1, p11: 1, near: 1, far: 100 };

  constructor(private readonly gpu: GpuContext, settings: PostSettings) {
    this.settings = settings;
    const { device } = gpu;
    this.sampler = device.createSampler({ magFilter: "linear", minFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
    const mk = (code: string, entry: string, format: GPUTextureFormat, blend?: GPUBlendState) => {
      const module = device.createShaderModule({ code });
      return device.createRenderPipeline({
        layout: "auto",
        vertex: { module, entryPoint: "vs" },
        fragment: { module, entryPoint: entry, targets: [{ format, blend }] },
        primitive: { topology: "triangle-list" },
      });
    };
    const additive: GPUBlendState = {
      color: { srcFactor: "one", dstFactor: "one" },
      alpha: { srcFactor: "one", dstFactor: "one" },
    };
    this.ssaoPipeline = mk(SSAO_WGSL, "fs", "r8unorm");
    this.blurPipeline = mk(AO_BLUR_WGSL, "fs", "r8unorm");
    // 注意: bloom の 3 本は同じモジュールで vs を共有するため、エントリ違いで作る
    const bloomMod = device.createShaderModule({ code: BLOOM_WGSL });
    const bloomPipe = (entry: string, blend?: GPUBlendState) =>
      device.createRenderPipeline({
        layout: "auto",
        vertex: { module: bloomMod, entryPoint: "vs" },
        fragment: { module: bloomMod, entryPoint: entry, targets: [{ format: HDR_FORMAT, blend }] },
        primitive: { topology: "triangle-list" },
      });
    this.bloomPre = bloomPipe("fs_prefilter");
    this.bloomDown = bloomPipe("fs_down");
    this.bloomUp = bloomPipe("fs_up", additive);
    this.compositePipeline = mk(COMPOSITE_WGSL, "fs", gpu.format);
  }

  /** デバッグ用: 解決後の HDR テクスチャ */
  get debugHdrTexture(): GPUTexture {
    return this.hdr;
  }

  debugBloomTexture(level: number): GPUTexture {
    return this.bloomLevels[level]!;
  }

  get aoView(): GPUTextureView {
    return this.ao.createView();
  }

  /** サイズ変更に追従する。作り直したら true。 */
  resize(w: number, h: number): boolean {
    if (w === this.w && h === this.h) return false;
    this.w = w;
    this.h = h;
    const { device } = this.gpu;
    for (const t of [this.msaaColor, this.msaaDepth, this.hdr, this.depth1, this.ao, this.aoTmp, ...this.bloomLevels]) t?.destroy();

    // COPY_SRC はデバッグ用の読み戻し(?debug=1)のため
    const rt = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC;
    this.msaaColor = device.createTexture({ size: [w, h], format: HDR_FORMAT, sampleCount: MSAA_SAMPLES, usage: GPUTextureUsage.RENDER_ATTACHMENT });
    this.msaaDepth = device.createTexture({ size: [w, h], format: SCENE_DEPTH_FORMAT, sampleCount: MSAA_SAMPLES, usage: GPUTextureUsage.RENDER_ATTACHMENT });
    this.hdr = device.createTexture({ size: [w, h], format: HDR_FORMAT, usage: rt });
    this.depth1 = device.createTexture({ size: [w, h], format: SCENE_DEPTH_FORMAT, usage: rt });
    this.ao = device.createTexture({ size: [w, h], format: "r8unorm", usage: rt });
    this.aoTmp = device.createTexture({ size: [w, h], format: "r8unorm", usage: rt });
    this.aoClearView = this.ao.createView();
    this.bloomLevels = [];
    let bw = w, bh = h;
    for (let i = 0; i < BLOOM_LEVELS; i++) {
      bw = Math.max(1, bw >> 1);
      bh = Math.max(1, bh >> 1);
      this.bloomLevels.push(device.createTexture({ size: [bw, bh], format: HDR_FORMAT, usage: rt }));
    }
    this.buildBindGroups();
    this.onTexturesChanged?.();
    return true;
  }

  private ubuf(bytes: number): GPUBuffer {
    return this.gpu.device.createBuffer({ size: bytes, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }

  private buildBindGroups(): void {
    const { device } = this.gpu;
    const { w, h } = this;
    // SSAO
    const sU = this.ubuf(48);
    this.ssaoPass = {
      pipeline: this.ssaoPipeline,
      uniform: sU,
      bindGroup: device.createBindGroup({
        layout: this.ssaoPipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: this.depth1.createView() }, { binding: 1, resource: { buffer: sU } }],
      }),
    };
    const blur = (src: GPUTexture, dx: number, dy: number): Pass => {
      const u = this.ubuf(32);
      device.queue.writeBuffer(u, 0, new Float32Array([dx, dy, 0, 0, 0, 0, 0, 0]));
      return {
        pipeline: this.blurPipeline,
        uniform: u,
        bindGroup: device.createBindGroup({
          layout: this.blurPipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: src.createView() },
            { binding: 1, resource: this.depth1.createView() },
            { binding: 2, resource: { buffer: u } },
          ],
        }),
      };
    };
    this.blurH = blur(this.ao, 1, 0); // ao → aoTmp
    this.blurV = blur(this.aoTmp, 0, 1); // aoTmp → ao

    // Bloom
    const bind = (pipe: GPURenderPipeline, src: GPUTexture, srcW: number, srcH: number) => {
      const u = this.ubuf(32);
      device.queue.writeBuffer(u, 0, new Float32Array([0, 0, 0, 0, 1 / srcW, 1 / srcH, 0, 0]));
      return {
        u,
        bg: device.createBindGroup({
          layout: pipe.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: src.createView() },
            { binding: 1, resource: this.sampler },
            { binding: 2, resource: { buffer: u } },
          ],
        }),
      };
    };
    this.preBind = bind(this.bloomPre, this.hdr, w, h);
    this.downBinds = [];
    this.upBinds = [];
    for (let i = 1; i < BLOOM_LEVELS; i++) {
      const prev = this.bloomLevels[i - 1]!;
      this.downBinds.push(bind(this.bloomDown, prev, prev.width, prev.height));
    }
    for (let i = BLOOM_LEVELS - 2; i >= 0; i--) {
      const src = this.bloomLevels[i + 1]!;
      this.upBinds.push(bind(this.bloomUp, src, src.width, src.height));
    }
    // Composite
    const cu = this.ubuf(96);
    this.compositeBind = {
      u: cu,
      bg: device.createBindGroup({
        layout: this.compositePipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: this.hdr.createView() },
          { binding: 1, resource: this.bloomLevels[0]!.createView() },
          { binding: 2, resource: this.sampler },
          { binding: 3, resource: { buffer: cu } },
        ],
      }),
    };
  }

  /** 深度プリパス(1 サンプル)。SSAO 用。 */
  depthPrepassDescriptor(): GPURenderPassDescriptor {
    return {
      colorAttachments: [],
      depthStencilAttachment: { view: this.depth1.createView(), depthClearValue: 1, depthLoadOp: "clear", depthStoreOp: "store" },
    };
  }

  /** メインパス(MSAA)。resolveTarget は内部の HDR テクスチャ。 */
  mainPassDescriptor(): GPURenderPassDescriptor {
    return {
      colorAttachments: [
        {
          view: this.msaaColor.createView(),
          resolveTarget: this.hdr.createView(),
          clearValue: { r: 0, g: 0, b: 0, a: 0 }, // 背景は合成時に敷く(ブルームに混ざらないように)
          loadOp: "clear",
          storeOp: "discard",
        },
      ],
      depthStencilAttachment: { view: this.msaaDepth.createView(), depthClearValue: 1, depthLoadOp: "clear", depthStoreOp: "discard" },
    };
  }

  /** プリパスの深度から AO を作る。無効なら 1(遮蔽なし)で埋める。 */
  encodeAO(enc: GPUCommandEncoder, proj: ProjectionInfo): void {
    const { device } = this.gpu;
    const s = this.settings.ssao;
    if (!s.enabled || s.intensity <= 0) {
      enc.beginRenderPass({ colorAttachments: [{ view: this.aoClearView, clearValue: { r: 1, g: 1, b: 1, a: 1 }, loadOp: "clear", storeOp: "store" }] }).end();
      return;
    }
    this.lastProj = proj;
    const { w, h } = this;
    device.queue.writeBuffer(this.ssaoPass.uniform, 0, new Float32Array([
      proj.p00, proj.p11, proj.near, proj.far, s.radius, s.intensity, s.bias, 0, w, h, 1 / w, 1 / h,
    ]));
    for (const pass of [this.blurH, this.blurV]) {
      const dir = pass === this.blurH ? [1, 0] : [0, 1];
      device.queue.writeBuffer(pass.uniform, 0, new Float32Array([dir[0]!, dir[1]!, 0, 0, proj.p00, proj.p11, proj.near, proj.far]));
    }
    const run = (pass: Pass, target: GPUTexture) => {
      const p = enc.beginRenderPass({ colorAttachments: [{ view: target.createView(), loadOp: "clear", storeOp: "store", clearValue: { r: 1, g: 1, b: 1, a: 1 } }] });
      p.setPipeline(pass.pipeline);
      p.setBindGroup(0, pass.bindGroup);
      p.draw(3);
      p.end();
    };
    run(this.ssaoPass, this.ao);
    run(this.blurH, this.aoTmp);
    run(this.blurV, this.ao);
  }

  /** HDR → ブルーム → トーンマップして target(キャンバス)へ描く。 */
  encodeComposite(enc: GPUCommandEncoder, target: GPUTextureView, time: number): void {
    const { device } = this.gpu;
    const s = this.settings;
    const bloomOn = s.bloom.enabled && s.bloom.intensity > 0;

    if (bloomOn) {
      device.queue.writeBuffer(this.preBind.u, 0, new Float32Array([s.bloom.threshold, s.bloom.knee, 0, 0, 1 / this.w, 1 / this.h, 0, 0]));
      const run = (pipe: GPURenderPipeline, b: { bg: GPUBindGroup }, dst: GPUTexture, load: boolean) => {
        const p = enc.beginRenderPass({
          colorAttachments: [{ view: dst.createView(), loadOp: load ? "load" : "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
        });
        p.setPipeline(pipe);
        p.setBindGroup(0, b.bg);
        p.draw(3);
        p.end();
      };
      run(this.bloomPre, this.preBind, this.bloomLevels[0]!, false);
      for (let i = 1; i < BLOOM_LEVELS; i++) run(this.bloomDown, this.downBinds[i - 1]!, this.bloomLevels[i]!, false);
      for (let k = 0, i = BLOOM_LEVELS - 2; i >= 0; i--, k++) run(this.bloomUp, this.upBinds[k]!, this.bloomLevels[i]!, true);
    }

    const tm = s.tonemap === "neutral" ? 1 : 0;
    device.queue.writeBuffer(this.compositeBind.u, 0, new Float32Array([
      s.exposure, bloomOn ? s.bloom.intensity : 0, tm, s.saturation,
      s.contrast, s.vignette, s.grain, (time * 60) % 997,
      this.w, this.h, 0, 0,
      ...s.background.top, 1, ...s.background.bottom, 1,
    ]));
    const p = enc.beginRenderPass({ colorAttachments: [{ view: target, loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 1 } }] });
    p.setPipeline(this.compositePipeline);
    p.setBindGroup(0, this.compositeBind.bg);
    p.draw(3);
    p.end();
  }
}
