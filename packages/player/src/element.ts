import { loadSong, type ResolvedSong } from "./manifest";
import { messages } from "./messages";
import { MmdPlayer, type PlayerOptions, type PlayerStats } from "./player";

/**
 * <mmd-stage src="/song/electric-angel/song.json"></mmd-stage>
 *
 * 属性: src(曲のマニフェスト)/ preset / no-stage / no-physics / no-video / haze / debug / keys(キー操作を有効にする)
 * イベント: mmd-progress({fraction,label}) / mmd-ready({player}) / mmd-error({message}) / mmd-stats(PlayerStats) / mmd-playstate({playing})
 * 曲を直接渡すとき(ローカルファイルなど)は el.load(song)。
 */
/** <mmd-stage> 要素の公開 API */
export interface MmdStageElement extends HTMLElement {
  readonly player: MmdPlayer | null;
  /** 解決済みの曲を読み込んで描画を始める */
  load(song: ResolvedSong, extra?: PlayerOptions): Promise<MmdPlayer | null>;
  unload(): void;
}

/**
 * <mmd-stage> を登録する(何度呼んでもよい)。
 * クラスは DOM が無い環境(サーバー側レンダリング)で import だけしても壊れないよう、ここで初めて作る。
 */
export function defineMmdStage(): void {
  if (typeof customElements === "undefined" || customElements.get("mmd-stage")) return;
  class MmdStageElementImpl extends HTMLElement {
    static observedAttributes = ["src"];
    private root: ShadowRoot;
    private canvas: HTMLCanvasElement;
    private overlay: HTMLDivElement;
    private status: HTMLDivElement;
    private _player: MmdPlayer | null = null;
    private token = 0;
    private keyHandler = (e: KeyboardEvent) => this.onKey(e);

    constructor() {
      super();
      this.root = this.attachShadow({ mode: "open" });
      this.root.innerHTML = `
        <style>
          :host { display: block; position: relative; background: #0b0d14; overflow: hidden; }
          canvas { width: 100%; height: 100%; display: block; touch-action: none; }
          .layer { position: absolute; inset: 0; display: none; place-items: center; text-align: center; padding: 1.5rem; font: 15px/1.6 system-ui, sans-serif; }
          .status { color: #cfd6ea; background: rgba(8,10,16,.55); }
          .status.error { color: #ffb4b4; }
          .overlay { cursor: pointer; color: #101420; background: rgba(255,255,255,.28); font-size: 1.4rem; letter-spacing: .04em; }
          .overlay span { background: rgba(255,255,255,.85); padding: .7rem 1.6rem; border-radius: 999px; }
        </style>
        <canvas part="canvas"></canvas>
        <div class="layer overlay" part="play-overlay"><span></span></div>
        <div class="layer status" part="status"></div>`;
      this.canvas = this.root.querySelector("canvas")!;
      this.overlay = this.root.querySelector(".overlay")!;
      this.status = this.root.querySelector(".status")!;
      this.overlay.addEventListener("click", () => this._player?.play());
      this.refreshText();
    }

    get player(): MmdPlayer | null { return this._player; }

    connectedCallback(): void {
      if (this.hasAttribute("keys")) addEventListener("keydown", this.keyHandler);
      if (this.getAttribute("src") && !this._player) void this.loadFromSrc();
    }
    disconnectedCallback(): void {
      removeEventListener("keydown", this.keyHandler);
      this.unload();
    }
    attributeChangedCallback(name: string, old: string | null, val: string | null): void {
      if (name === "src" && this.isConnected && val && val !== old) void this.loadFromSrc();
    }

    /** 表示の言語: lang 属性 → <html lang> の順 */
    private get msg() { return messages(this.getAttribute("lang") ?? document.documentElement.lang); }
    private refreshText(): void { this.overlay.firstElementChild!.textContent = this.msg.clickToPlay; }

    private async loadFromSrc(): Promise<void> {
      const my = ++this.token;
      try {
        this.showStatus(`${this.msg.loadingSong}…`);
        const song = await loadSong(this.getAttribute("src")!);
        if (my !== this.token) return;
        await this.load(song);
      } catch (e) {
        if (my === this.token) this.fail(e);
      }
    }

    /** 解決済みの曲を読み込んで描画を始める */
    async load(song: ResolvedSong, extra: PlayerOptions = {}): Promise<MmdPlayer | null> {
      const my = ++this.token;
      this.unload();
      this.refreshText();
      this.showStatus(`${this.msg.loading}…`);
      try {
        const opts: PlayerOptions = {
          preset: this.getAttribute("preset") ?? undefined,
          physics: !this.hasAttribute("no-physics"),
          video: !this.hasAttribute("no-video"),
          noStage: this.hasAttribute("no-stage"),
          haze: this.hasAttribute("haze") ? Number(this.getAttribute("haze")) : undefined,
          debug: this.hasAttribute("debug"),
        lang: this.getAttribute("lang") ?? undefined,
          onProgress: (fraction, label) => {
            if (my === this.token) this.showStatus(`${label}… ${Math.round(fraction * 100)}%`);
            this.dispatchEvent(new CustomEvent("mmd-progress", { detail: { fraction, label } }));
          },
          ...extra,
        };
        const player = await MmdPlayer.create(this.canvas, song, opts);
        if (my !== this.token) { player.dispose(); return null; }
        player.onStats = (s: PlayerStats) => this.dispatchEvent(new CustomEvent("mmd-stats", { detail: s }));
        player.onPlayState = (playing) => {
          this.overlay.style.display = "none";
          this.dispatchEvent(new CustomEvent("mmd-playstate", { detail: { playing } }));
        };
        this._player = player;
        this.hideStatus();
        this.overlay.style.display = "grid";
        this.dispatchEvent(new CustomEvent("mmd-ready", { detail: { player } }));
        return player;
      } catch (e) {
        if (my === this.token) this.fail(e);
        return null;
      }
    }

    unload(): void {
      this._player?.dispose();
      this._player = null;
      this.overlay.style.display = "none";
    }

    private showStatus(text: string): void { this.status.className = "layer status"; this.status.textContent = text; this.status.style.display = "grid"; }
    private hideStatus(): void { this.status.style.display = "none"; }
    private fail(e: unknown): void {
      console.error(e);
      const message = e instanceof Error ? e.message : String(e);
      this.status.className = "layer status error";
      this.status.textContent = message;
      this.status.style.display = "grid";
      this.dispatchEvent(new CustomEvent("mmd-error", { detail: { message } }));
    }

    private onKey(e: KeyboardEvent): void {
      const p = this._player;
      if (!p || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && /^(input|textarea|select)$/i.test(t.tagName)) return;
      if (e.code === "Space") { e.preventDefault(); p.toggle(); return; }
      const map: Record<string, () => unknown> = {
        c: () => p.toggleOption("camera"), p: () => p.toggleOption("physics"), e: () => p.toggleOption("edge"),
        s: () => p.toggleOption("shadow"), b: () => p.toggleOption("bloom"), o: () => p.toggleOption("ao"),
        m: () => p.toggleOption("material"), h: () => p.cycleHaze(), r: () => p.restart(),
        ",": () => p.nudgeVideo(-0.05), ".": () => p.nudgeVideo(0.05),
      };
      if (map[e.key]) { map[e.key]!(); return; }
      const i = Number(e.key);
      if (i >= 1 && i <= p.presets.length) p.setPreset(p.presets[i - 1]!);
    }
  }
  customElements.define("mmd-stage", MmdStageElementImpl);
}
