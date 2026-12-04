/**
 * Screen-edge speed streaks. Radial lines are born outside the centre, rush
 * towards the frame edge and vanish past it, so speed reads at the borders of
 * the canopy without blurring, warping or darkening the centre of the view.
 */
interface Streak {
  angle: number;
  /** Position along the ray from the centre to the border (1 = at the edge). */
  pos: number;
  speed: number;
  length: number;
  width: number;
  alpha: number;
}

export class SpeedLines {
  private ctx: CanvasRenderingContext2D;
  private streaks: Streak[] = [];
  private level = 0;
  private width = 0;
  private height = 0;

  constructor(
    private canvas: HTMLCanvasElement,
    mobile: boolean,
  ) {
    this.ctx = canvas.getContext('2d')!;
    const count = mobile ? 84 : 176;
    for (let i = 0; i < count; i++) this.streaks.push(this.make(true));
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  private make(scatter = false): Streak {
    return {
      angle: Math.random() * Math.PI * 2,
      pos: scatter ? 0.74 + Math.random() * 0.55 : 0.68 + Math.random() * 0.1,
      speed: 0.6 + Math.random() * 0.8,
      length: 0.04 + Math.random() * 0.075,
      width: 0.9 + Math.random() * 1.8,
      alpha: 0.4 + Math.random() * 0.6,
    };
  }

  private resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.width = window.innerWidth;
    this.height = window.innerHeight;
    this.canvas.width = Math.max(1, Math.round(this.width * dpr));
    this.canvas.height = Math.max(1, Math.round(this.height * dpr));
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.ctx.clearRect(0, 0, this.width, this.height);
  }

  /** Wipe the layer immediately, e.g. when pausing or leaving the cockpit. */
  clear() {
    this.level = 0;
    this.ctx.clearRect(0, 0, this.width, this.height);
  }

  /** intensity: 0 idle, ~0.9 fast, >1 with the afterburner lit. */
  update(dt: number, intensity: number) {
    const target = Math.max(0, Math.min(1.3, intensity));
    this.level += (target - this.level) * Math.min(1, dt * 5);
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);
    if (this.level < 0.02) return;

    const cx = this.width / 2;
    const cy = this.height / 2;
    const level = this.level;
    const maxLen = Math.min(this.width, this.height) * 0.13;
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgb(230, 246, 255)';

    for (const s of this.streaks) {
      s.pos += dt * (0.4 + level * 0.9) * s.speed;
      if (s.pos > 1.28) {
        const next = this.make();
        s.angle = next.angle;
        s.pos = 0.64 + Math.random() * 0.12;
        s.speed = next.speed;
        s.length = next.length;
        s.width = next.width;
        s.alpha = next.alpha;
        continue;
      }
      if (s.pos < 0.68) continue;

      const cos = Math.cos(s.angle);
      const sin = Math.sin(s.angle);
      // Distance from the centre to the screen border along this angle, so a
      // streak always lives in the outer band whatever the aspect ratio.
      const edge =
        Math.min(
          Math.abs(cos) > 1e-4 ? this.width / 2 / Math.abs(cos) : Infinity,
          Math.abs(sin) > 1e-4 ? this.height / 2 / Math.abs(sin) : Infinity,
        ) || 1;
      const head = s.pos * edge;
      const len = Math.min(maxLen, edge * s.length * (0.8 + level * 0.7));
      const tail = Math.max(0, head - len);
      const fade = Math.min(1, (s.pos - 0.68) / 0.16);
      const alpha = Math.min(0.85, s.alpha * level * 0.8) * fade;
      if (alpha <= 0.01) continue;
      ctx.globalAlpha = alpha;
      const width = s.width * (0.8 + level * 0.5);
      const x0 = cx + cos * tail;
      const y0 = cy + sin * tail;
      const x1 = cx + cos * head;
      const y1 = cy + sin * head;
      // A faint wide pass under the core reads as a soft motion blur without
      // actually blurring the world behind it.
      ctx.globalAlpha = alpha * 0.2;
      ctx.lineWidth = width * 2.8;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
      ctx.globalAlpha = alpha;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;  }
}
