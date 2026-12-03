import type { PlaneKind } from '../shared/planes';

/**
 * Procedural combat audio: layered engine (prop or turbine), wind, cannon,
 * explosions through a small convolution reverb, hit pings, stall horn and
 * damage alarms. Everything is synthesised at runtime.
 */
export class Sound {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private comp: DynamicsCompressorNode | null = null;
  private reverb: ConvolverNode | null = null;
  private reverbSend: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  muted = false;

  private engineType: PlaneKind | null = null;
  private engineNodes: AudioNode[] = [];
  private engineGain: GainNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private engineOscA: OscillatorNode | null = null;
  private engineOscB: OscillatorNode | null = null;
  private turbine: OscillatorNode | null = null;
  private turbineGain: GainNode | null = null;
  private chopGain: GainNode | null = null;
  private chopLfo: OscillatorNode | null = null;
  private windGain: GainNode | null = null;
  private stallGain: GainNode | null = null;
  private stallOsc: OscillatorNode | null = null;

  init() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const Ctor = window.AudioContext || (window as any).webkitAudioContext;
    if (!Ctor) return;
    const ctx: AudioContext = new Ctor();
    this.ctx = ctx;

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.knee.value = 18;
    comp.ratio.value = 7;
    comp.attack.value = 0.003;
    comp.release.value = 0.22;
    comp.connect(ctx.destination);
    this.comp = comp;

    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : 0.72;
    master.connect(comp);
    this.master = master;

    // Small synthetic hall for explosions and rewards.
    const len = Math.floor(ctx.sampleRate * 1.4);
    const impulse = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = impulse.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        const t = i / len;
        d[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, 2.6) * 0.7;
      }
    }
    const conv = ctx.createConvolver();
    conv.buffer = impulse;
    const wet = ctx.createGain();
    wet.gain.value = 0.3;
    conv.connect(wet);
    wet.connect(master);
    this.reverb = conv;
    const send = ctx.createGain();
    send.gain.value = 1;
    send.connect(conv);
    this.reverbSend = send;

    // Shared white noise
    const nlen = Math.floor(ctx.sampleRate * 2);
    const buf = ctx.createBuffer(1, nlen, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < nlen; i++) data[i] = Math.random() * 2 - 1;
    this.noise = buf;

    this.buildWind();
    this.buildStallHorn();
  }

  private buildWind() {
    const ctx = this.ctx!;
    if (!this.noise || !this.master) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1200;
    bp.Q.value = 0.5;
    const g = ctx.createGain();
    g.gain.value = 0;
    src.connect(bp);
    bp.connect(g);
    g.connect(this.master);
    src.start();
    this.windGain = g;
  }

  private buildStallHorn() {
    const ctx = this.ctx!;
    if (!this.master) return;
    const g = ctx.createGain();
    g.gain.value = 0;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 620;
    bp.Q.value = 1.6;
    const a = ctx.createOscillator();
    a.type = 'square';
    a.frequency.value = 360;
    const b = ctx.createOscillator();
    b.type = 'square';
    b.frequency.value = 545;
    const am = ctx.createOscillator();
    am.type = 'sine';
    am.frequency.value = 11;
    const amGain = ctx.createGain();
    amGain.gain.value = 0.012;
    am.connect(amGain);
    amGain.connect(g.gain);
    a.connect(bp);
    b.connect(bp);
    bp.connect(g);
    g.connect(this.master);
    a.start();
    b.start();
    am.start();
    this.stallGain = g;
    this.stallOsc = a;
  }

  private buildEngine(type: PlaneKind) {
    const ctx = this.ctx!;
    if (!this.master) return;
    this.teardownEngine();
    const bus = ctx.createGain();
    bus.gain.value = 0;
    bus.connect(this.master);
    this.engineGain = bus;
    this.engineType = type;

    if (type === 'prop') {
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 420;
      lp.Q.value = 1.1;
      lp.connect(bus);
      this.engineFilter = lp;
      const a = ctx.createOscillator();
      a.type = 'sawtooth';
      a.frequency.value = 62;
      const ag = ctx.createGain();
      ag.gain.value = 0.16;
      a.connect(ag);
      ag.connect(lp);
      a.start();
      const b = ctx.createOscillator();
      b.type = 'sine';
      b.frequency.value = 31;
      const bg = ctx.createGain();
      bg.gain.value = 0.14;
      b.connect(bg);
      bg.connect(lp);
      b.start();
      this.engineOscA = a;
      this.engineOscB = b;

      // Prop chopper: gated noise at blade-pass frequency.
      if (this.noise) {
        const src = ctx.createBufferSource();
        src.buffer = this.noise;
        src.loop = true;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 950;
        bp.Q.value = 0.9;
        const chop = ctx.createGain();
        chop.gain.value = 0.035;
        const lfo = ctx.createOscillator();
        lfo.type = 'sine';
        lfo.frequency.value = 34;
        const depth = ctx.createGain();
        depth.gain.value = 0.03;
        lfo.connect(depth);
        depth.connect(chop.gain);
        src.connect(bp);
        bp.connect(chop);
        chop.connect(bus);
        src.start();
        lfo.start();
        this.chopGain = chop;
        this.chopLfo = lfo;
        this.engineNodes.push(src, lfo);
      }
    } else {
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 900;
      lp.Q.value = 0.7;
      lp.connect(bus);
      this.engineFilter = lp;
      if (this.noise) {
        const src = ctx.createBufferSource();
        src.buffer = this.noise;
        src.loop = true;
        const g = ctx.createGain();
        g.gain.value = 0.2;
        src.connect(g);
        g.connect(lp);
        src.start();
        this.engineNodes.push(src);
      }
      const sub = ctx.createOscillator();
      sub.type = 'sine';
      sub.frequency.value = 58;
      const sg = ctx.createGain();
      sg.gain.value = 0.14;
      sub.connect(sg);
      sg.connect(bus);
      sub.start();
      this.engineOscB = sub;

      const whine = ctx.createOscillator();
      whine.type = 'sine';
      whine.frequency.value = 1500;
      const wg = ctx.createGain();
      wg.gain.value = 0.02;
      whine.connect(wg);
      wg.connect(bus);
      whine.start();
      this.turbine = whine;
      this.turbineGain = wg;

      // Afterburner roar for the top of the throttle range.
      if (this.noise) {
        const src = ctx.createBufferSource();
        src.buffer = this.noise;
        src.loop = true;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 260;
        bp.Q.value = 0.8;
        const g = ctx.createGain();
        g.gain.value = 0.05;
        src.connect(bp);
        bp.connect(g);
        g.connect(bus);
        src.start();
        this.engineNodes.push(src);
      }
    }
  }

  private teardownEngine() {
    for (const n of this.engineNodes) {
      try {
        (n as OscillatorNode).stop?.();
      } catch {}
      try {
        n.disconnect();
      } catch {}
    }
    this.engineNodes = [];
    for (const o of [this.engineOscA, this.engineOscB, this.turbine, this.chopLfo]) {
      try {
        o?.stop();
      } catch {}
      try {
        o?.disconnect();
      } catch {}
    }
    try {
      this.engineGain?.disconnect();
      this.engineFilter?.disconnect();
    } catch {}
    this.engineOscA = null;
    this.engineOscB = null;
    this.turbine = null;
    this.turbineGain = null;
    this.chopGain = null;
    this.chopLfo = null;
    this.engineFilter = null;
    this.engineGain = null;
    this.engineType = null;
  }

  setMuted(m: boolean) {
    this.muted = m;
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.72, this.ctx.currentTime, 0.04);
  }

  updateEngine(throttle: number, speed: number, maxSpeed: number, alive: boolean, kind: PlaneKind) {
    if (!this.ctx) return;
    if (this.engineType !== kind) this.buildEngine(kind);
    if (!this.engineGain) return;
    const t = this.ctx.currentTime;
    const ratio = Math.min(1.45, speed / Math.max(1, maxSpeed));
    const live = alive ? 1 : 0;
    const throttleN = Math.max(0, Math.min(1, throttle));
    const power = (0.25 + throttleN * 0.75) * (0.35 + ratio * 0.75) * live;
    this.engineGain.gain.setTargetAtTime(0.55 * power, t, 0.12);
    if (kind === 'prop') {
      if (this.engineOscA) this.engineOscA.frequency.setTargetAtTime(52 + ratio * 62 + throttleN * 10, t, 0.15);
      if (this.engineOscB) this.engineOscB.frequency.setTargetAtTime(26 + ratio * 30, t, 0.15);
      if (this.engineFilter) this.engineFilter.frequency.setTargetAtTime(300 + ratio * 700, t, 0.12);
      if (this.chopLfo) this.chopLfo.frequency.setTargetAtTime(22 + ratio * 38, t, 0.15);
      if (this.chopGain) this.chopGain.gain.setTargetAtTime(0.012 + ratio * 0.045, t, 0.1);
    } else {
      if (this.engineOscB) this.engineOscB.frequency.setTargetAtTime(44 + ratio * 44, t, 0.18);
      if (this.turbine) this.turbine.frequency.setTargetAtTime(850 + ratio * 1450, t, 0.18);
      if (this.turbineGain) this.turbineGain.gain.setTargetAtTime(0.01 + ratio * 0.03, t, 0.15);
      if (this.engineFilter) this.engineFilter.frequency.setTargetAtTime(500 + ratio * 1300, t, 0.15);
    }
    if (this.windGain) this.windGain.gain.setTargetAtTime(Math.pow(ratio, 2.2) * 0.12 * live, t, 0.2);
  }

  /** Continuous horn while the wing is stalled. */
  setStall(active: boolean) {
    if (!this.ctx || !this.stallGain) return;
    this.stallGain.gain.setTargetAtTime(active ? 0.035 : 0, this.ctx.currentTime, active ? 0.03 : 0.12);
  }

  private noiseBurst(dur: number, freq: number, gain: number, type: BiquadFilterType, sweepTo?: number, reverb = 0) {
    const ctx = this.ctx;
    if (!ctx || !this.master || !this.noise) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = 0.8;
    if (sweepTo) f.frequency.exponentialRampToValueAtTime(Math.max(30, sweepTo), ctx.currentTime + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + dur);
    src.connect(f);
    f.connect(g);
    g.connect(this.master);
    if (reverb && this.reverbSend) {
      const send = ctx.createGain();
      send.gain.value = reverb;
      g.connect(send);
      send.connect(this.reverbSend);
    }
    src.start();
    src.stop(ctx.currentTime + dur + 0.03);
  }

  gun() {
    if (!this.ctx || !this.master) return;
    const ctx = this.ctx;
    const detune = 0.94 + Math.random() * 0.12;

    // Crack
    this.noiseBurst(0.055, 2600 * detune, 0.3, 'highpass', 900);
    // Thump
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(150 * detune, ctx.currentTime);
    o.frequency.exponentialRampToValueAtTime(52, ctx.currentTime + 0.11);
    g.gain.setValueAtTime(0.32, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.13);
    o.connect(g);
    g.connect(this.master);
    o.start();
    o.stop(ctx.currentTime + 0.14);
    // Metal
    const p = ctx.createOscillator();
    const pg = ctx.createGain();
    p.type = 'triangle';
    p.frequency.setValueAtTime(1900 * detune, ctx.currentTime);
    p.frequency.exponentialRampToValueAtTime(900, ctx.currentTime + 0.05);
    pg.gain.setValueAtTime(0.05, ctx.currentTime);
    pg.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.07);
    p.connect(pg);
    pg.connect(this.master);
    p.start();
    p.stop(ctx.currentTime + 0.08);
  }

  explosion(volume = 1) {
    if (!this.ctx || !this.master) return;
    const ctx = this.ctx;
    const v = Math.max(0.05, Math.min(1.3, volume));
    this.noiseBurst(1.15, 700, 0.55 * v, 'lowpass', 45, 0.35);
    this.noiseBurst(0.5, 2400, 0.18 * v, 'highpass', 400, 0.2);
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(95, ctx.currentTime);
    o.frequency.exponentialRampToValueAtTime(26, ctx.currentTime + 0.9);
    g.gain.setValueAtTime(0.5 * v, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 1.0);
    o.connect(g);
    g.connect(this.master);
    if (this.reverbSend) {
      const s = ctx.createGain();
      s.gain.value = 0.35;
      g.connect(s);
      s.connect(this.reverbSend);
    }
    o.start();
    o.stop(ctx.currentTime + 1.05);
    // Debris crackle
    for (let i = 0; i < 6; i++) {
      const at = 0.08 + Math.random() * 0.75;
      const src = ctx.createBufferSource();
      src.buffer = this.noise;
      const f = ctx.createBiquadFilter();
      f.type = 'bandpass';
      f.frequency.value = 900 + Math.random() * 2200;
      const cg = ctx.createGain();
      cg.gain.setValueAtTime(0, ctx.currentTime + at);
      cg.gain.linearRampToValueAtTime(0.08 * v, ctx.currentTime + at + 0.01);
      cg.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + at + 0.09);
      src.connect(f);
      f.connect(cg);
      cg.connect(this.master);
      src.start(ctx.currentTime + at);
      src.stop(ctx.currentTime + at + 0.1);
    }
  }

  hit() {
    if (!this.ctx || !this.master) return;
    const ctx = this.ctx;
    for (const [freq, gain] of [
      [1650, 0.09],
      [2380, 0.055],
    ] as const) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'triangle';
      o.frequency.setValueAtTime(freq, ctx.currentTime);
      o.frequency.exponentialRampToValueAtTime(freq * 0.82, ctx.currentTime + 0.15);
      g.gain.setValueAtTime(gain, ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.18);
      o.connect(g);
      g.connect(this.master);
      o.start();
      o.stop(ctx.currentTime + 0.2);
    }
    this.noiseBurst(0.045, 3200, 0.12, 'highpass');
  }

  hurt() {
    if (!this.ctx || !this.master) return;
    const ctx = this.ctx;
    this.noiseBurst(0.3, 380, 0.3, 'lowpass', 90);
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(120, ctx.currentTime);
    o.frequency.exponentialRampToValueAtTime(45, ctx.currentTime + 0.25);
    g.gain.setValueAtTime(0.25, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.3);
    o.connect(g);
    g.connect(this.master);
    o.start();
    o.stop(ctx.currentTime + 0.32);
  }

  alarm() {
    if (!this.ctx || !this.master) return;
    const ctx = this.ctx;
    for (let i = 0; i < 2; i++) {
      const t0 = ctx.currentTime + i * 0.13;
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'square';
      o.frequency.value = i === 0 ? 880 : 660;
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(0.035, t0 + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.11);
      o.connect(g);
      g.connect(this.master);
      o.start(t0);
      o.stop(t0 + 0.12);
    }
  }

  levelUp() {
    if (!this.ctx || !this.master) return;
    const ctx = this.ctx;
    const master = this.master;
    [523, 659, 784, 1046].forEach((f, i) => {
      const t0 = ctx.currentTime + i * 0.085;
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'triangle';
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.09, t0 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.5);
      o.connect(g);
      g.connect(master);
      if (this.reverbSend) {
        const s = ctx.createGain();
        s.gain.value = 0.25;
        g.connect(s);
        s.connect(this.reverbSend);
      }
      o.start(t0);
      o.stop(t0 + 0.52);
    });
  }

  uiClick() {
    if (!this.ctx || !this.master) return;
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(720, ctx.currentTime);
    o.frequency.exponentialRampToValueAtTime(980, ctx.currentTime + 0.04);
    g.gain.setValueAtTime(0.03, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.09);
    o.connect(g);
    g.connect(this.master);
    o.start();
    o.stop(ctx.currentTime + 0.1);
  }
}
