/** Tiny procedural sound engine: engine drone, cannon, explosion, hit ping. */
export class Sound {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private engineGain: GainNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private engineOsc: OscillatorNode | null = null;
  private engineSub: OscillatorNode | null = null;
  private windGain: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  muted = false;

  init() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const Ctor = window.AudioContext || (window as any).webkitAudioContext;
    if (!Ctor) return;
    const ctx: AudioContext = new Ctor();
    this.ctx = ctx;
    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : 0.7;
    master.connect(ctx.destination);
    this.master = master;

    const len = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    this.noise = buf;

    // Engine: filtered saw + sub, gain driven by throttle.
    const eg = ctx.createGain();
    eg.gain.value = 0;
    const ef = ctx.createBiquadFilter();
    ef.type = 'lowpass';
    ef.frequency.value = 520;
    ef.Q.value = 1.2;
    eg.connect(ef);
    ef.connect(master);
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.value = 70;
    osc.connect(eg);
    osc.start();
    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.value = 42;
    sub.connect(eg);
    sub.start();
    this.engineGain = eg;
    this.engineFilter = ef;
    this.engineOsc = osc;
    this.engineSub = sub;

    // Wind: looping filtered noise.
    const wsrc = ctx.createBufferSource();
    wsrc.buffer = buf;
    wsrc.loop = true;
    const wf = ctx.createBiquadFilter();
    wf.type = 'bandpass';
    wf.frequency.value = 900;
    wf.Q.value = 0.6;
    const wg = ctx.createGain();
    wg.gain.value = 0;
    wsrc.connect(wf);
    wf.connect(wg);
    wg.connect(master);
    wsrc.start();
    this.windGain = wg;
  }

  setMuted(m: boolean) {
    this.muted = m;
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(m ? 0 : 0.7, this.ctx.currentTime, 0.05);
    }
  }

  updateEngine(throttle: number, speed: number, maxSpeed: number, alive: boolean) {
    if (!this.ctx || !this.engineGain || !this.engineOsc || !this.engineSub || !this.engineFilter || !this.windGain) return;
    const t = this.ctx.currentTime;
    const sp = Math.min(1.4, speed / maxSpeed);
    const target = alive ? 0.035 + throttle * 0.05 + sp * 0.02 : 0;
    this.engineGain.gain.setTargetAtTime(target, t, 0.12);
    this.engineOsc.frequency.setTargetAtTime(52 + sp * 78, t, 0.15);
    this.engineSub.frequency.setTargetAtTime(30 + sp * 34, t, 0.15);
    this.engineFilter.frequency.setTargetAtTime(320 + sp * 900, t, 0.15);
    this.windGain.gain.setTargetAtTime(alive ? sp * 0.045 : 0, t, 0.2);
  }

  private noiseBurst(dur: number, freq: number, gain: number, type: BiquadFilterType = 'bandpass', freqEnd?: number) {
    const ctx = this.ctx;
    if (!ctx || !this.master || !this.noise) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = 0.8;
    if (freqEnd) f.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), ctx.currentTime + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + dur);
    src.connect(f);
    f.connect(g);
    g.connect(this.master);
    src.start();
    src.stop(ctx.currentTime + dur + 0.02);
  }

  gun() {
    if (!this.ctx) return;
    this.noiseBurst(0.09, 1600, 0.13, 'bandpass', 500);
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(180, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(60, ctx.currentTime + 0.07);
    g.gain.setValueAtTime(0.06, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.08);
    osc.connect(g);
    g.connect(this.master!);
    osc.start();
    osc.stop(ctx.currentTime + 0.09);
  }

  explosion(volume = 1) {
    if (!this.ctx) return;
    this.noiseBurst(1.1, 220, 0.5 * volume, 'lowpass', 40);
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(110, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(28, ctx.currentTime + 0.8);
    g.gain.setValueAtTime(0.35 * volume, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.9);
    osc.connect(g);
    g.connect(this.master!);
    osc.start();
    osc.stop(ctx.currentTime + 1);
  }

  hit() {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(1250, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(1800, ctx.currentTime + 0.04);
    g.gain.setValueAtTime(0.08, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.12);
    osc.connect(g);
    g.connect(this.master!);
    osc.start();
    osc.stop(ctx.currentTime + 0.13);
  }

  hurt() {
    if (!this.ctx) return;
    this.noiseBurst(0.22, 320, 0.18, 'lowpass', 90);
  }

  levelUp() {
    if (!this.ctx) return;
    const ctx = this.ctx;
    [523, 659, 784, 1046].forEach((f, i) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.value = f;
      const t0 = ctx.currentTime + i * 0.09;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.1, t0 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.35);
      osc.connect(g);
      g.connect(this.master!);
      osc.start(t0);
      osc.stop(t0 + 0.4);
    });
  }
}
