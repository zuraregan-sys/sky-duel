import { t as tr } from './i18n';

export interface Point2 {
  x: number;
  y: number;
}

export interface ReticleTarget {
  id: string;
  screen: Point2;
  lead: Point2 | null;
  name: string;
  dist: number;
  /** Positive when the target is above the player, in metres. */
  alt: number;
  aligned: boolean;
  bot: boolean;
}

export interface ReticleFrame {
  gun: Point2 | null;
  target: ReticleTarget | null;
  hit: number;
  kill: boolean;
}

/**
 * Canvas overlay for the gun axis, target bracket and computed gun-solution
 * (lead) pip. The mouse cursor remains a separate steering indicator.
 */
export class Reticle {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private dpr = 1;
  private w = 0;
  private h = 0;
  private lead: Point2 | null = null;
  private targetId = '';
  private pulse = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  resize() {
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.w = window.innerWidth;
    this.h = window.innerHeight;
    this.canvas.width = Math.floor(this.w * this.dpr);
    this.canvas.height = Math.floor(this.h * this.dpr);
    this.canvas.style.width = `${this.w}px`;
    this.canvas.style.height = `${this.h}px`;
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  clear() {
    this.ctx.clearRect(0, 0, this.w, this.h);
    this.lead = null;
    this.targetId = '';
  }

  draw(frame: ReticleFrame) {
    const c = this.ctx;
    c.clearRect(0, 0, this.w, this.h);
    const gun = frame.gun;
    if (!gun) {
      this.lead = null;
      return;
    }
    this.pulse += 0.08;
    const t = frame.target;

    // Smooth the lead pip so 20 Hz snapshots do not make it jitter.
    if (t?.lead) {
      if (this.targetId !== t.id) {
        this.targetId = t.id;
        this.lead = { ...t.lead };
      } else if (this.lead) {
        this.lead.x += (t.lead.x - this.lead.x) * 0.4;
        this.lead.y += (t.lead.y - this.lead.y) * 0.4;
      }
    } else {
      this.lead = null;
      this.targetId = '';
    }
    const lead = t?.lead ? this.lead : null;
    const margin = 24;
    const clampPoint = (p: Point2): Point2 => ({
      x: Math.max(margin, Math.min(this.w - margin, p.x)),
      y: Math.max(margin, Math.min(this.h - margin, p.y)),
    });
    const edgeArrow = (p: Point2, actual: Point2, color: string) => {
      const ang = Math.atan2(actual.y - p.y, actual.x - p.x);
      c.save();
      c.translate(p.x, p.y);
      c.rotate(ang);
      c.strokeStyle = color;
      c.lineWidth = 1.6;
      c.beginPath();
      c.moveTo(-12, -5);
      c.lineTo(0, 0);
      c.lineTo(-12, 5);
      c.stroke();
      c.restore();
    };

    if (t) {
      const color = t.aligned ? '#63f5c0' : t.bot ? '#ffb347' : '#ff7a5e';
      const ts = clampPoint(t.screen);
      const targetOff = Math.abs(ts.x - t.screen.x) > 0.5 || Math.abs(ts.y - t.screen.y) > 0.5;
      const bx = ts.x;
      const by = ts.y;
      const s = 26;

      // Corner brackets
      c.save();
      c.strokeStyle = color;
      c.globalAlpha = 0.9;
      c.lineWidth = 1.6;
      c.beginPath();
      for (const [sx, sy] of [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ] as const) {
        c.moveTo(bx + sx * s, by + sy * s - sy * 9);
        c.lineTo(bx + sx * s, by + sy * s);
        c.lineTo(bx + sx * s - sx * 9, by + sy * s);
      }
      c.stroke();

      // Name + range
      c.font = '600 12px JetBrains Mono, monospace';
      c.textAlign = 'center';
      c.fillStyle = color;
      c.globalAlpha = 0.95;
      const nameY = by < 60 ? by + s + 22 : by - s - 8;
      c.fillText(t.name.toUpperCase(), bx, nameY);
      c.fillStyle = 'rgba(235,248,255,0.8)';
      c.globalAlpha = 0.8;
      const altTxt = `${t.alt >= 0 ? '▲' : '▼'}${Math.abs(Math.round(t.alt / 10) * 10)}`;
      c.fillText(`${Math.round(t.dist)}m  ${altTxt}m`, bx, by + s + 14);
      if (targetOff) edgeArrow(ts, t.screen, color);
      c.restore();

      // Velocity / lead vector
      if (lead) {
        const ls = clampPoint(lead);
        c.save();
        c.strokeStyle = 'rgba(255,209,102,0.35)';
        c.lineWidth = 1;
        c.setLineDash([2, 5]);
        c.beginPath();
        c.moveTo(ts.x, ts.y);
        c.lineTo(ls.x, ls.y);
        c.stroke();
        c.restore();
      }
    }

    // Lead pip and gun-solution line
    if (lead) {
      const ls = clampPoint(lead);
      const leadOff = Math.abs(ls.x - lead.x) > 0.5 || Math.abs(ls.y - lead.y) > 0.5;
      const color = t?.aligned ? '#63f5c0' : '#ffd166';
      c.save();
      c.strokeStyle = color;
      c.fillStyle = color;
      c.lineWidth = 1.4;
      c.setLineDash([3, 7]);
      c.globalAlpha = 0.55;
      c.beginPath();
      c.moveTo(gun.x, gun.y);
      c.lineTo(ls.x, ls.y);
      c.stroke();
      c.setLineDash([]);

      c.globalAlpha = 1;
      c.beginPath();
      c.arc(ls.x, ls.y, 7.5, 0, Math.PI * 2);
      c.stroke();
      c.fillRect(ls.x - 1.5, ls.y - 1.5, 3, 3);
      c.font = '600 10.5px JetBrains Mono, monospace';
      c.textAlign = 'center';
      c.fillStyle = color;
      c.fillText(tr('reticle.lead'), ls.x, Math.max(14, ls.y - 15));
      if (leadOff) edgeArrow(ls, lead, color);

      if (t?.aligned) {
        const r = 13 + Math.sin(this.pulse * 1.6) * 2;
        c.globalAlpha = 0.9;
        c.beginPath();
        c.arc(ls.x, ls.y, r, 0, Math.PI * 2);
        c.stroke();
        c.fillStyle = '#63f5c0';
        c.font = '700 11px JetBrains Mono, monospace';
        c.fillText(tr('reticle.fire'), ls.x, ls.y + 26);
      }
      c.restore();
    }

    // Gun reticle = where the fixed guns actually point
    c.save();
    const aligned = !!t?.aligned;
    c.strokeStyle = aligned ? '#63f5c0' : 'rgba(205,250,255,0.98)';
    c.fillStyle = aligned ? '#63f5c0' : 'rgba(205,250,255,0.98)';
    c.lineWidth = 1.7;
    c.beginPath();
    c.arc(gun.x, gun.y, 13, 0, Math.PI * 2);
    c.stroke();
    c.globalAlpha = 0.32;
    c.beginPath();
    c.arc(gun.x, gun.y, 21, 0, Math.PI * 2);
    c.stroke();
    c.globalAlpha = 1;
    c.beginPath();
    for (const [dx, dy] of [
      [0, -1],
      [0, 1],
      [-1, 0],
      [1, 0],
    ] as const) {
      c.moveTo(gun.x + dx * 17, gun.y + dy * 17);
      c.lineTo(gun.x + dx * 25, gun.y + dy * 25);
    }
    c.stroke();
    c.beginPath();
    c.arc(gun.x, gun.y, 2, 0, Math.PI * 2);
    c.fill();
    c.font = '600 10.5px JetBrains Mono, monospace';
    c.textAlign = 'center';
    c.globalAlpha = 0.7;
    c.fillText(tr('reticle.guns'), gun.x, gun.y + 36);
    c.restore();

    // Hit flash at the gun reticle
    if (frame.hit > 0) {
      c.save();
      const size = frame.kill ? 14 : 9;
      c.globalAlpha = frame.hit;
      c.strokeStyle = frame.kill ? '#ff5a5a' : '#ffffff';
      c.lineWidth = frame.kill ? 2.4 : 1.8;
      c.beginPath();
      c.moveTo(gun.x - size, gun.y - size);
      c.lineTo(gun.x + size, gun.y + size);
      c.moveTo(gun.x + size, gun.y - size);
      c.lineTo(gun.x - size, gun.y + size);
      c.stroke();
      if (frame.kill) {
        c.globalAlpha = frame.hit * 0.5;
        c.beginPath();
        c.arc(gun.x, gun.y, 22 + (1 - frame.hit) * 28, 0, Math.PI * 2);
        c.stroke();
      }
      c.restore();
    }
  }
}
