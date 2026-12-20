import { type Mat4, lookAtLH } from "./math";

/** 注視点まわりを回るカメラ。yaw=0 でモデル正面(-Z 側)から見る。 */
export class OrbitCamera {
  yaw = 0;
  pitch = 0.1;
  distance = 35;
  target: [number, number, number] = [0, 10, 0];
  readonly eye: [number, number, number] = [0, 0, 0];

  updateEye(): void {
    const cp = Math.cos(this.pitch);
    this.eye[0] = this.target[0] + this.distance * Math.sin(this.yaw) * cp;
    this.eye[1] = this.target[1] + this.distance * Math.sin(this.pitch);
    this.eye[2] = this.target[2] - this.distance * Math.cos(this.yaw) * cp;
  }

  view(out?: Mat4): Mat4 {
    this.updateEye();
    return lookAtLH(this.eye, this.target, [0, 1, 0], out);
  }

  /** ドラッグで回転、ホイールでズーム、右/中ドラッグで平行移動。解除関数を返す。 */
  attach(el: HTMLElement): () => void {
    let drag: { x: number; y: number; button: number } | null = null;
    const down = (e: PointerEvent) => {
      drag = { x: e.clientX, y: e.clientY, button: e.button };
      el.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      drag.x = e.clientX; drag.y = e.clientY;
      if (drag.button === 0) {
        this.yaw -= dx * 0.005;
        this.pitch = Math.max(-1.5, Math.min(1.5, this.pitch + dy * 0.005));
      } else {
        const s = this.distance * 0.0015;
        this.target[0] -= Math.cos(this.yaw) * dx * s;
        this.target[2] -= Math.sin(this.yaw) * dx * s;
        this.target[1] += dy * s;
      }
    };
    const up = () => { drag = null; };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      this.distance = Math.max(2, Math.min(300, this.distance * Math.exp(e.deltaY * 0.001)));
    };
    const ctx = (e: Event) => e.preventDefault();
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("contextmenu", ctx);
    return () => {
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("contextmenu", ctx);
    };
  }
}
