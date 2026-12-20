export interface ReactorState {
  bass: number;
  mid: number;
  high: number;
  /** 全体の音量(平滑化、0..1) */
  level: number;
  /** ビートの瞬間に 1、その後指数的に減衰 */
  beat: number;
  beatCount: number;
  /** 最後のビートからの秒数 */
  sinceBeat: number;
}

/**
 * 音声の周波数分析から、曲に依存しない「音への反応」を作る。
 * 低音のエネルギーが直近の平均を上回った瞬間をビートとして扱う(曲ごとの設定は不要)。
 */
export class AudioReactor {
  readonly state: ReactorState = { bass: 0, mid: 0, high: 0, level: 0, beat: 0, beatCount: 0, sinceBeat: 99 };
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private freq = new Uint8Array(0);
  private hist: number[] = [];
  private lastBeat = -1;
  private clock = 0;
  private synthetic = true;
  /** 音源が無い/未接続のときの擬似ビート間隔(秒)。BPM 140 */
  syntheticInterval = 60 / 140;

  /** audio 要素に接続する(ユーザー操作の後に呼ぶこと。要素の音は AudioContext 経由で出力される)。 */
  connect(audio: HTMLMediaElement): void {
    if (this.ctx) return;
    const ctx = new AudioContext();
    const src = ctx.createMediaElementSource(audio);
    const an = ctx.createAnalyser();
    an.fftSize = 2048;
    an.smoothingTimeConstant = 0.6;
    src.connect(an);
    an.connect(ctx.destination);
    this.ctx = ctx;
    this.analyser = an;
    this.freq = new Uint8Array(an.frequencyBinCount);
    this.synthetic = false;
    void ctx.resume();
  }

  resume(): void {
    void this.ctx?.resume();
  }

  /** 毎フレーム呼ぶ。dt は秒。playing=false なら減衰だけする。 */
  update(dt: number, playing: boolean): ReactorState {
    const s = this.state;
    this.clock += dt;
    let bass = 0, mid = 0, high = 0;
    if (!this.synthetic && this.analyser && playing) {
      this.analyser.getByteFrequencyData(this.freq);
      const hz = (this.ctx!.sampleRate / 2) / this.freq.length;
      const band = (lo: number, hi: number) => {
        let sum = 0, n = 0;
        for (let i = Math.max(1, Math.floor(lo / hz)); i < Math.min(this.freq.length, Math.ceil(hi / hz)); i++) { sum += this.freq[i]!; n++; }
        return n ? sum / n / 255 : 0;
      };
      bass = band(30, 160); mid = band(160, 2000); high = band(2000, 10000);
    } else if (playing) {
      // 擬似: 一定間隔のパルス
      const ph = (this.clock % this.syntheticInterval) / this.syntheticInterval;
      bass = Math.pow(1 - ph, 3) * 0.8; mid = 0.4; high = 0.3;
    }
    const k = 1 - Math.exp(-dt * 18);
    s.bass += (bass - s.bass) * k; s.mid += (mid - s.mid) * k; s.high += (high - s.high) * k;
    const lv = (bass * 0.5 + mid * 0.35 + high * 0.15);
    s.level += (lv - s.level) * (1 - Math.exp(-dt * 4));

    // ビート検出: 低音の瞬間値が平均の 1.3 倍を超え、前回から 0.22 秒以上経過
    this.hist.push(bass);
    if (this.hist.length > 90) this.hist.shift();
    const avg = this.hist.reduce((a, b) => a + b, 0) / this.hist.length;
    s.sinceBeat += dt;
    if (playing && bass > 0.18 && bass > avg * 1.3 && s.sinceBeat > 0.22) {
      s.beat = 1; s.beatCount++; s.sinceBeat = 0;
    }
    s.beat *= Math.exp(-dt * 7);
    if (!playing) { s.level *= Math.exp(-dt * 2); }
    return s;
  }
}
