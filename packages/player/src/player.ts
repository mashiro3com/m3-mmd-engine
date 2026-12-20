import { OrbitCamera, mat4Multiply, perspectiveLH } from "@mmdengine/core";
import { createGpuContext, type GpuContext } from "@mmdengine/gpu";
import {
  MATERIAL_PARAM_FLOATS, MmdCameraAnimation, mergeMotions, MmdModelRenderer, MmdMorphController, MmdSkeleton, parsePmx, parseVmd,
  type MaterialClassification,
} from "@mmdengine/mmd";
import { MmdPhysics } from "@mmdengine/physics";
import { HDR_FORMAT, MSAA_SAMPLES, PRESET_ORDER, PostProcess, clonePreset, type RenderSettings } from "@mmdengine/render";
import { AudioReactor, StageRenderer } from "@mmdengine/stage";
import type { ResolvedSong } from "./manifest";
import { messages, type Messages } from "./messages";

export interface PlayerOptions {
  /** 見た目のプリセット名(既定: 曲の設定 → photoreal) */
  preset?: string;
  /** 物理(髪・スカート)。既定 true */
  physics?: boolean;
  /** ステージの霧 0..1 */
  haze?: number;
  /** 背景動画を使う(既定 true) */
  video?: boolean;
  /** 音とモーションのずれ補正(秒) */
  audioOffset?: number;
  /** 動画のずれ補正(秒)。曲の videoOffset を上書き */
  videoOffset?: number;
  /** ステージを使わない */
  noStage?: boolean;
  /** 読み込みの進み具合(0..1 と説明) */
  onProgress?: (fraction: number, label: string) => void;
  /** デバッグ用フック(window.__blackLog など)を有効にする */
  debug?: boolean;
  /** 画面に出す文言の言語("ja" か "en")。省略時は <html lang> */
  lang?: string;
}

export interface PlayerStats {
  fps: number;
  /** 現在のモーション位置(フレーム) */
  frame: number;
  lastFrame: number;
  /** 再生時刻(秒) */
  time: number;
  physicsMs: number;
}

export type ToggleKey = "bloom" | "ao" | "edge" | "shadow" | "physics" | "material" | "camera";

export interface PlayerInfo {
  modelName: string;
  vertices: number;
  triangles: number;
  materials: MaterialClassification[];
  missingTextures: string[];
  hasCamera: boolean;
  hasStage: boolean;
  hasPhysics: boolean;
  videoCount: number;
  timings: { parseMs: number; gpuMs: number; motionMs: number };
}

const CAM_FAR = 700;

/**
 * 1 曲ぶんの再生をまとめたプレイヤー。モデル・モーション・音・ステージ・ポスト処理を組み、canvas に描く。
 * 使い終わったら dispose() を呼ぶ。
 */
export class MmdPlayer {
  /** 現在の統計(0.5 秒ごとに更新) */
  readonly stats: PlayerStats = { fps: 0, frame: 0, lastFrame: 0, time: 0, physicsMs: 0 };
  readonly info: PlayerInfo;
  onStats?: (s: PlayerStats) => void;
  onPlayState?: (playing: boolean) => void;

  private raf = 0;
  private disposed = false;
  private playing = false;
  private started = false;
  private fallbackStart = 0;
  private audioOk = true;
  private lastFrameTime = performance.now();
  private frames = 0;
  private lastFpsTime = performance.now();
  private physicsMs = 0;
  private presetName: string;
  private settings: RenderSettings;
  private useMotionCamera: boolean;
  private usePhysics: boolean;
  private offVideo = 0;
  private readonly detachOrbit: () => void;
  private readonly proj = new Float32Array(16);
  private readonly viewBuf = new Float32Array(16);
  private readonly vp = new Float32Array(16);
  private readonly camera = new OrbitCamera();
  private readonly bgVideos: { el: HTMLVideoElement; shift: number }[];

  private constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly gpu: GpuContext,
    private readonly opts: PlayerOptions,
    private readonly song: ResolvedSong,
    private readonly renderer: MmdModelRenderer,
    private readonly post: PostProcess,
    private readonly stage: StageRenderer | null,
    private readonly reactor: AudioReactor,
    bgVideos: { el: HTMLVideoElement; shift: number }[],
    private readonly skeleton: MmdSkeleton,
    private readonly morphs: MmdMorphController,
    private readonly physics: MmdPhysics | null,
    private readonly cameraAnim: MmdCameraAnimation | null,
    private readonly audio: HTMLAudioElement,
    private videoOffset: number,
    private readonly lastMotionFrame: number,
    presetName: string,
    info: PlayerInfo,
  ) {
    this.bgVideos = bgVideos;
    this.info = info;
    this.presetName = presetName;
    this.settings = clonePreset(presetName);
    this.usePhysics = physics !== null;
    this.useMotionCamera = cameraAnim !== null;
    this.stats.lastFrame = lastMotionFrame;
    this.detachOrbit = this.camera.attach(canvas);
    this.applyPreset(presetName);
    this.audio.addEventListener("error", () => { this.audioOk = false; console.warn("audio failed to load"); });
    this.raf = requestAnimationFrame(this.frame);
  }

  static async create(canvas: HTMLCanvasElement, song: ResolvedSong, opts: PlayerOptions = {}): Promise<MmdPlayer> {
    opts = { ...opts, audioOffset: opts.audioOffset ?? song.audioOffset };
    const progress = opts.onProgress ?? (() => {});
    const m = messages(opts.lang ?? (typeof document !== "undefined" ? document.documentElement.lang : undefined));
    progress(0.02, m.gpu);
    const gpu = await createGpuContext(canvas);
    const t0 = performance.now();

    progress(0.08, m.model);
    const buf = await (await fetchOk(m, song.model.url)).arrayBuffer();
    const model = parsePmx(buf);
    const t1 = performance.now();
    const baseUrl = song.model.url.slice(0, song.model.url.lastIndexOf("/") + 1);
    const renderer = await MmdModelRenderer.create(gpu, model, baseUrl, {
      colorFormat: HDR_FORMAT, sampleCount: MSAA_SAMPLES, resolveTexture: song.model.resolveTexture,
    });

    const presetName = opts.preset ?? song.preset ?? "photoreal";
    const post = new PostProcess(gpu, clonePreset(presetName).post);
    post.onTexturesChanged = () => renderer.setAmbientOcclusion(post.aoView);

    // ---- ステージ・背景動画・音への反応 ----
    progress(0.3, m.stage);
    let stage: StageRenderer | null = null;
    const reactor = new AudioReactor();
    const bgVideos: { el: HTMLVideoElement; shift: number }[] = [];
    if (song.stage && !opts.noStage) {
      stage = await StageRenderer.create(gpu, {
        glbUrl: song.stage.glb, unitScale: song.stage.unitScale, colorFormat: HDR_FORMAT, sampleCount: MSAA_SAMPLES,
        depthFormat: "depth32float", palette: song.stage.palette ?? song.palette,
      });
      renderer.options.ground = false; // 影は床(ステージ)が受ける
      if (opts.haze !== undefined) stage.haze = opts.haze;
      if (opts.video !== false) {
        const sides = ["left", "center", "right"] as const;
        const els: (HTMLVideoElement | null)[] = [null, null, null];
        stage.screenPresent.forEach((present, i) => {
          if (!present) return;
          const own = song.videos[sides[i]!];
          const url = own ?? song.video;
          if (!url) return;
          const el = document.createElement("video");
          el.src = url;
          el.muted = true; el.loop = true; el.playsInline = true; el.preload = "auto";
          els[i] = el;
          bgVideos.push({ el, shift: own ? 0 : (i === 0 ? song.videoShift.left : i === 2 ? song.videoShift.right : 0) });
        });
        stage.setVideos({ left: els[0], center: els[1], right: els[2] });
      }
    }
    const t2 = performance.now();

    // ---- モーション ----
    progress(0.5, m.motion);
    const tm0 = performance.now();
    const motionUrls = Array.isArray(song.motion) ? song.motion : [song.motion];
    const motion = mergeMotions(await Promise.all(motionUrls.map(async (u) => parseVmd(await (await fetchOk(m, u)).arrayBuffer()))));
    const skeleton = new MmdSkeleton(model);
    skeleton.bindMotion(motion);
    const morphs = new MmdMorphController(model);
    morphs.bindMotion(motion);
    if (morphs.hasBoneMorphs) skeleton.setBoneMorphs(morphs.boneMorphT, morphs.boneMorphR);
    const tm1 = performance.now();

    // ---- 物理 ----
    progress(0.65, m.physics);
    let physics: MmdPhysics | null = null;
    if (opts.physics !== false) {
      try { physics = await MmdPhysics.create(model, skeleton); }
      catch (e) { console.warn("physics init failed", e); }
    }

    // ---- カメラモーション(無くても続行) ----
    let cameraAnim: MmdCameraAnimation | null = null;
    if (song.camera) {
      try {
        const cm = parseVmd(await (await fetchOk(m, song.camera)).arrayBuffer());
        if (cm.camera) cameraAnim = new MmdCameraAnimation(cm.camera);
      } catch (e) { console.warn("camera motion not loaded", e); }
    }

    // ---- 音声(再生時計の基準) ----
    progress(0.85, m.audio);
    const audio = new Audio(song.audio);
    audio.preload = "auto";
    audio.loop = true;

    const info: PlayerInfo = {
      modelName: model.name,
      vertices: model.vertices.count,
      triangles: model.indices.length / 3,
      materials: renderer.materialReport,
      missingTextures: renderer.stats.missingTextures,
      hasCamera: cameraAnim !== null,
      hasStage: stage !== null,
      hasPhysics: physics !== null,
      videoCount: bgVideos.length,
      timings: { parseMs: t1 - t0, gpuMs: t2 - t1, motionMs: tm1 - tm0 },
    };
    progress(1, m.ready);
    const player = new MmdPlayer(
      canvas, gpu, opts, song, renderer, post, stage, reactor, bgVideos, skeleton, morphs, physics, cameraAnim, audio,
      opts.videoOffset ?? song.videoOffset, motion.lastFrame, presetName, info,
    );
    if (opts.debug) player.installDebugHooks();
    return player;
  }

  // ---- 操作 ----
  get isPlaying(): boolean { return this.playing && !this.audio.paused; }
  get preset(): string { return this.presetName; }
  get presets(): readonly string[] { return PRESET_ORDER; }
  get haze(): number { return this.stage?.haze ?? 0; }

  /** 再生(ブラウザの自動再生制限のため、最初はクリックなどの操作の中で呼ぶ) */
  play(): void {
    if (this.disposed) return;
    if (!this.started) {
      this.started = true;
      this.playing = true;
      this.fallbackStart = performance.now();
      this.audio.play().catch(() => { this.audioOk = false; });
      try { this.reactor.connect(this.audio); } catch (e) { console.warn("audio analysis unavailable", e); }
    } else if (this.audio.paused) {
      this.audio.play().catch(() => {});
      this.reactor.resume();
    }
    this.bgVideos.forEach((b) => b.el.play().catch(() => {}));
    this.onPlayState?.(true);
  }
  pause(): void {
    this.audio.pause();
    this.bgVideos.forEach((b) => b.el.pause());
    this.onPlayState?.(false);
  }
  toggle(): void { this.isPlaying ? this.pause() : this.play(); }
  restart(): void { this.seek(0); }
  seek(sec: number): void { this.audio.currentTime = Math.max(0, sec); this.fallbackStart = performance.now() - sec * 1000; }

  setPreset(name: string): void { if (PRESET_ORDER.includes(name as never)) this.applyPreset(name); }
  /** オン/オフを切り替え、切り替え後の状態を返す */
  toggleOption(key: ToggleKey): boolean {
    const r = this.renderer;
    switch (key) {
      case "bloom": return (this.settings.post.bloom.enabled = !this.settings.post.bloom.enabled);
      case "ao": return (this.settings.post.ssao.enabled = !this.settings.post.ssao.enabled);
      case "edge": return (r.options.edge = !r.options.edge);
      case "shadow": return (r.options.shadow = !r.options.shadow);
      case "physics":
        if (!this.physics) return false;
        this.usePhysics = !this.usePhysics;
        if (this.usePhysics) this.physics.reset();
        return this.usePhysics;
      case "material":
        r.lighting.materialStrength = r.lighting.materialStrength > 0 ? 0 : this.settings.lighting.materialStrength;
        return r.lighting.materialStrength > 0;
      case "camera":
        if (this.cameraAnim) this.useMotionCamera = !this.useMotionCamera;
        return this.useMotionCamera;
    }
  }
  /** 各オン/オフの現在の状態 */
  optionStates(): Record<ToggleKey, boolean> {
    return {
      bloom: this.settings.post.bloom.enabled,
      ao: this.settings.post.ssao.enabled,
      edge: this.renderer.options.edge,
      shadow: this.renderer.options.shadow,
      physics: this.physics !== null && this.usePhysics,
      material: this.renderer.lighting.materialStrength > 0,
      camera: this.cameraAnim !== null && this.useMotionCamera,
    };
  }
  /** 霧を 0 → .25 → .5 → 1 の順に切り替える */
  cycleHaze(): number {
    if (!this.stage) return 0;
    const L = [0, 0.25, 0.5, 1];
    this.stage.haze = L[(L.findIndex((x) => x >= this.stage!.haze - 1e-6) + 1) % L.length]!;
    return this.stage.haze;
  }
  /** 背景動画のずれを秒単位で動かす */
  nudgeVideo(deltaSec: number): number { return (this.videoOffset += deltaSec); }
  /** 背景動画のずれ(秒)を直接指定する */
  setVideoOffset(sec: number): void { this.videoOffset = sec; }
  get videoOffsetSec(): number { return this.videoOffset; }
  /** 音とモーションのずれ(秒)を指定する(プラスで、モーションが先に進む) */
  setAudioOffset(sec: number): void { this.opts.audioOffset = sec; }
  get audioOffsetSec(): number { return this.opts.audioOffset ?? 0; }
  /** ステージの霧(0..1)を直接指定する */
  setHaze(v: number): void { if (this.stage) this.stage.haze = Math.min(1, Math.max(0, v)); }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.detachOrbit();
    this.audio.pause();
    this.audio.removeAttribute("src");
    this.audio.load();
    this.bgVideos.forEach((b) => { b.el.pause(); b.el.removeAttribute("src"); b.el.load(); });
    this.physics?.dispose();
    this.gpu.device.destroy();
  }

  // ---- 内部 ----
  private applyPreset(name: string): void {
    this.presetName = name;
    this.settings = clonePreset(name);
    this.post.settings = this.settings.post;
    Object.assign(this.renderer.lighting, this.settings.lighting);
    this.renderer.options.edge = this.settings.edge;
    this.renderer.options.edgePx = this.settings.edgePx;
    this.renderer.options.shadow = this.settings.shadow;
  }

  private currentSeconds(): number {
    if (!this.started) return 0;
    return (this.audioOk ? this.audio.currentTime : (performance.now() - this.fallbackStart) / 1000) + (this.opts.audioOffset ?? 0);
  }

  private readonly frame = (): void => {
    if (this.disposed) return;
    const { gpu, canvas, renderer, post, stage, skeleton, morphs, physics, audio, proj, viewBuf, vp } = this;
    gpu.resize();
    post.resize(canvas.width, canvas.height);
    stage?.resize(canvas.width, canvas.height);
    const nowMs = performance.now();
    const dt = Math.min(0.05, (nowMs - this.lastFrameTime) / 1000);
    this.lastFrameTime = nowMs;
    const sec = this.currentSeconds();
    const playing = this.started && !audio.paused;
    if (playing) this.syncVideos(sec);
    const rs = this.reactor.update(dt, playing);

    const fr = Math.max(0, sec * 30);
    morphs.evaluate(fr); // ボーンモーフはスケルトン評価に使われるので先
    skeleton.evaluateAnimation(fr);
    if (physics && this.usePhysics) {
      const tp = performance.now();
      physics.update(fr);
      this.physicsMs += (performance.now() - tp - this.physicsMs) * 0.1;
    }
    skeleton.finalize();
    renderer.updateBones(skeleton.skinMatrices, skeleton.boneRotations);
    if (morphs.vertexDirty) { renderer.updateMorphDelta(morphs.vertexDelta); morphs.vertexDirty = false; }
    for (let i = 0; i < morphs.materialDirty.length; i++) {
      if (morphs.materialDirty[i]) { renderer.updateMaterial(i, morphs.materialParams, MATERIAL_PARAM_FLOATS); morphs.materialDirty[i] = 0; }
    }

    let eye: ArrayLike<number> = this.camera.eye;
    const motionCam = this.started && this.useMotionCamera && this.cameraAnim;
    if (motionCam) {
      const pose = this.cameraAnim!.sample(fr);
      perspectiveLH(pose.fovY, canvas.width / canvas.height, 0.5, CAM_FAR, proj);
      mat4Multiply(proj, this.cameraAnim!.view(pose, viewBuf), vp);
      eye = pose.eye;
    } else {
      perspectiveLH((30 * Math.PI) / 180, canvas.width / canvas.height, 1, CAM_FAR, proj);
      mat4Multiply(proj, this.camera.view(viewBuf), vp);
    }

    renderer.lighting.aoStrength = this.settings.post.ssao.enabled ? 1 : 0;
    // キーライトは真上寄り(影が足元の近くに落ちる)。ステージ無しは従来の向き
    const lightDir: [number, number, number] = stage ? [0.08, -0.88, 0.4] : [-0.5, -1, 0.6];
    const frameArgs = { viewProj: vp, eye, lightDir, viewport: [canvas.width, canvas.height] as [number, number], shadowCenter: [0, 10, 0] as [number, number, number] };
    renderer.update(frameArgs);
    if (stage) {
      // 照明ショー → キャラクターに当たる色付きの逆光。床はモデルの影を受ける(renderer.update の後に影の行列が確定する)
      stage.setShadow(renderer.shadowResources);
      stage.update({ view: viewBuf, viewProj: vp, eye, dt, time: nowMs / 1000, reactor: rs });
      const rim = stage.show.rimLights(rs);
      Object.assign(renderer.stageLights.a, rim.a);
      Object.assign(renderer.stageLights.b, rim.b);
      // ステージライトの色は update の後で確定するので、フレーム定数を書き直す
      renderer.update(frameArgs);
      renderer.updateReflection(StageRenderer.mirror(vp), [eye[0]!, -eye[1]!, eye[2]!], stage.reflectionSize, HDR_FORMAT);
    }
    const enc = gpu.device.createCommandEncoder();
    renderer.encodeShadow(enc);
    const prepass = enc.beginRenderPass(post.depthPrepassDescriptor());
    renderer.drawDepth(prepass);
    prepass.end();
    post.encodeAO(enc, { p00: proj[0]!, p11: proj[5]!, near: motionCam ? 0.5 : 1, far: CAM_FAR });
    stage?.encodeReflection(enc, (rp) => renderer.drawReflection(rp));
    const pass = enc.beginRenderPass(post.mainPassDescriptor());
    stage?.drawOpaque(pass);
    renderer.draw(pass);
    stage?.drawTransparent(pass);
    pass.end();
    const swap = gpu.context.getCurrentTexture();
    post.encodeComposite(enc, swap.createView(), performance.now() / 1000);
    this.watch?.(enc, swap, sec);
    gpu.device.queue.submit([enc.finish()]);

    this.frames++;
    const now = performance.now();
    if (now - this.lastFpsTime >= 500) {
      this.stats.fps = (this.frames * 1000) / (now - this.lastFpsTime);
      this.frames = 0; this.lastFpsTime = now;
      this.stats.frame = fr; this.stats.time = sec; this.stats.physicsMs = this.physicsMs;
      this.onStats?.(this.stats);
    }
    this.raf = requestAnimationFrame(this.frame);
  };

  /** 背景動画を音声時計に合わせる(大きなずれはシーク、小さなずれは再生速度で追いつかせる) */
  private syncVideos(sec: number): void {
    for (const { el, shift } of this.bgVideos) {
      if (el.readyState < 2) continue;
      const dur = Math.max(1, el.duration || 1e9);
      // 中央(shift=0)の面は、曲の頭より前(負の位置)では最初のフレームで待つ。ずらした面は動画の末尾へ回り込む
      let t = sec + this.videoOffset;
      if (shift === 0 && t < 0) t = 0;
      const want = (((t + shift * dur) % dur) + dur) % dur;
      // ずれ(動画 − 目標)。ループの継ぎ目をまたいでも最短で測る
      let d = el.currentTime - want;
      if (d > dur / 2) d -= dur; else if (d < -dur / 2) d += dur;
      if (Math.abs(d) > 0.5) { el.currentTime = want; el.playbackRate = 1; }
      // シークの 1 フレーム飛びを避け、ずれを 20ms 以内に保つ
      else if (Math.abs(d) > 0.02) el.playbackRate = Math.min(1.08, Math.max(0.92, 1 - d * 1.2));
      else el.playbackRate = 1;
      if (el.paused) el.play().catch(() => {});
    }
  }

  // ---- デバッグ(opts.debug): 黒い四角・NaN の調査用 ----
  private watch?: (enc: GPUCommandEncoder, tex: GPUTexture, secNow: number) => void;
  private installDebugHooks(): void {
    const w = window as unknown as Record<string, unknown>;
    w.__seek = (sec: number) => this.seek(sec);
    w.__vstate = () => ({ audio: this.audio.currentTime, videos: this.bgVideos.map((b) => ({ t: b.el.currentTime, shift: b.shift, dur: b.el.duration })), videoOffset: this.videoOffset });
    const blackLog: Record<string, unknown>[] = [];
    w.__blackLog = blackLog;
    const { gpu, post } = this;
    let busy = false;
    this.watch = (enc, tex, secNow) => {
      if (busy) return;
      busy = true;
      const bpr = Math.ceil((tex.width * 4) / 256) * 256;
      const buf = gpu.device.createBuffer({ size: bpr * tex.height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      enc.copyTextureToBuffer({ texture: tex }, { buffer: buf, bytesPerRow: bpr }, [tex.width, tex.height]);
      const W = tex.width, H = tex.height;
      const grab = (t: GPUTexture) => {
        const r = Math.ceil((t.width * 8) / 256) * 256;
        const b = gpu.device.createBuffer({ size: r * t.height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
        enc.copyTextureToBuffer({ texture: t }, { buffer: b, bytesPerRow: r }, [t.width, t.height]);
        return { b, r, t };
      };
      const extras = [grab(post.debugHdrTexture), ...[0, 1, 2, 3, 4].map((i) => grab(post.debugBloomTexture(i)))];
      const stat = async (g: { b: GPUBuffer; r: number; t: GPUTexture }) => {
        await g.b.mapAsync(GPUMapMode.READ);
        const u = new Uint16Array(g.b.getMappedRange().slice(0));
        g.b.unmap(); g.b.destroy();
        let bad = 0, neg = 0, big = 0;
        const row = g.r / 2;
        for (let y = 0; y < g.t.height; y++) for (let x = 0; x < g.t.width; x++) for (let c = 0; c < 4; c++) {
          const v = u[y * row + x * 4 + c]!;
          if ((v & 0x7c00) === 0x7c00) bad++;
          else if ((v & 0x8000) && (v & 0x7fff) > 0) neg++;
          else if ((v & 0x7c00) >= 0x5c00) big++; // >= 256
        }
        return { bad, neg, big };
      };
      gpu.device.queue.onSubmittedWorkDone().then(async () => {
        await buf.mapAsync(GPUMapMode.READ);
        const u8 = new Uint8Array(buf.getMappedRange());
        const T = 8;
        let tiles = 0, x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
        for (let ty = 0; ty + T <= H; ty += T) for (let tx = 0; tx + T <= W; tx += T) {
          let black = true;
          for (let yy = 0; yy < T && black; yy += 3) for (let xx = 0; xx < T; xx += 3) {
            const o = (ty + yy) * bpr + (tx + xx) * 4;
            if (u8[o]! > 3 || u8[o + 1]! > 3 || u8[o + 2]! > 3) { black = false; break; }
          }
          if (black) { tiles++; x0 = Math.min(x0, tx); y0 = Math.min(y0, ty); x1 = Math.max(x1, tx + T); y1 = Math.max(y1, ty + T); }
        }
        buf.unmap(); buf.destroy();
        const stats = await Promise.all(extras.map(stat));
        if (tiles > 0) {
          blackLog.push({ frame: Math.round(secNow * 30), box: [x0, y0, x1, y1], tiles, hdr: stats[0], L0: stats[1], L1: stats[2], L2: stats[3], L3: stats[4], L4: stats[5] });
        }
        busy = false;
      });
    };
  }
}

async function fetchOk(m: Messages, url: string): Promise<Response> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(m.cannotRead(url.startsWith("blob:") ? m.selectedFile : url, res.status));
  return res;
}
