import type { GunSample, PlaneKind, WeaponProfile } from '../shared/planes';
import type { HitZone } from '../shared/damage';
import type { WeatherKind } from '../shared/protocol';

const SR = 44100;
const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const pick = <T,>(arr: T[]): T | undefined => arr[Math.floor(Math.random() * arr.length)];
const tanhCurve = (amount: number) => {
  const n = 1024;
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = ((i * 2) / n - 1) * 3;
    curve[i] = Math.tanh(x * amount) / Math.tanh(amount);
  }
  return curve;
};

type LockChannel = 'own' | 'incoming';
interface LockChannelState {
  key: string;
  beepSrc: AudioBufferSourceNode | null;
  beepGain: GainNode | null;
  toneSrc: AudioBufferSourceNode | null;
  toneGain: GainNode | null;
}
interface RocketLoop {
  src: AudioBufferSourceNode;
  gain: GainNode;
  pan: StereoPannerNode;
  filter: BiquadFilterNode;
}

/**
 * Layered, pre-rendered combat audio. Engine loops and weapon one-shots are
 * synthesised into buffers with an OfflineAudioContext, then played back with
 * RPM, distance, low-pass and stereo pan processing. Explosions and distant
 * gunfire travel at the speed of sound and lose their highs over distance.
 */
export class Sound {
  ctx: AudioContext | null = null;
  muted = false;

  private master: GainNode | null = null;
  private comp: DynamicsCompressorNode | null = null;
  private reverbSend: GainNode | null = null;
  private noise: AudioBuffer | null = null;

  private buffers = {
    propLoop: null as AudioBuffer | null,
    jetLoop: null as AudioBuffer | null,
    windLoop: null as AudioBuffer | null,
    guns: { fifty: null, light: null, medium: null, heavy: null, vulcan: null } as Record<GunSample, AudioBuffer | null>,
    fallbackGuns: [] as AudioBuffer[],
    explosions: [] as AudioBuffer[],
    hits: {} as Record<string, AudioBuffer>,
    hurt: null as AudioBuffer | null,
    reload: null as AudioBuffer | null,
    lockBeeps: null as AudioBuffer | null,
    lockTone: null as AudioBuffer | null,
    missileAlarm: null as AudioBuffer | null,
    rocketLoop: null as AudioBuffer | null,
    rocketFire: null as AudioBuffer | null,
    warLoop: null as AudioBuffer | null,
    warBoom: null as AudioBuffer | null,
  };
  /** CC0 weather recordings: loopable beds plus thunder one-shots. */
  private weatherBuffers = {
    sea: null as AudioBuffer | null,
    wind: null as AudioBuffer | null,
    rain: null as AudioBuffer | null,
    thunder: [] as AudioBuffer[],
  };
  private ambience = new Map<
    'sea' | 'wind' | 'rain',
    { gain: GainNode; filter: BiquadFilterNode }
  >();
  private weatherKind: WeatherKind = 'clear';
  private ready = false;

  private kind: PlaneKind | null = null;
  private engineSrc: AudioBufferSourceNode | null = null;
  private engineGain: GainNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;

  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private stallGain: GainNode | null = null;
  private buffetGain: GainNode | null = null;
  private reloadSrc: AudioBufferSourceNode | null = null;

  private warSrc: AudioBufferSourceNode | null = null;
  private warGain: GainNode | null = null;
  private warFilter: BiquadFilterNode | null = null;
  private lockChannels: Record<LockChannel, LockChannelState> = {
    own: { key: '', beepSrc: null, beepGain: null, toneSrc: null, toneGain: null },
    incoming: { key: '', beepSrc: null, beepGain: null, toneSrc: null, toneGain: null },
  };
  private rocketLoops = new Map<string, RocketLoop>();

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
    comp.threshold.value = -12;
    comp.knee.value = 14;
    comp.ratio.value = 4;
    comp.attack.value = 0.004;
    comp.release.value = 0.22;
    comp.connect(ctx.destination);
    this.comp = comp;

    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : 0.78;
    master.connect(comp);
    this.master = master;

    // A short outdoor space for explosions and distant shots.
    const len = Math.floor(ctx.sampleRate * 1.9);
    const impulse = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = impulse.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / len;
        const pre = i < ctx.sampleRate * 0.02 ? 0 : 1;
        lp = lp * 0.6 + (Math.random() * 2 - 1) * 0.4;
        d[i] = lp * Math.pow(1 - t, 2.4) * pre * 0.8;
      }
    }
    const conv = ctx.createConvolver();
    conv.buffer = impulse;
    const wet = ctx.createGain();
    wet.gain.value = 0.26;
    conv.connect(wet);
    wet.connect(master);
    const send = ctx.createGain();
    send.gain.value = 1;
    send.connect(conv);
    this.reverbSend = send;

    this.noise = this.loopify(this.makeNoiseBuffer(ctx, 3, 1));
    this.buildWind();
    this.buildBuffet();
    this.buildStallHorn();
    void this.prepareAudio();
  }

  private async prepareAudio() {
    try {
      await this.prerender();
    } catch (err) {
      console.warn('[skyduel] synthetic audio failed', err);
    }
    this.ready = true;
    if (this.kind) this.ensureEngine(this.kind);
    try {
      await this.loadExternal();
    } catch (err) {
      console.warn('[skyduel] external audio unavailable, using synthesis', err);
      return;
    }
    // Swap the live engine to the recorded loop once it is decoded.
    if (this.kind) {
      this.stopEngine();
      this.ensureEngine(this.kind);
    }
  }

  /** CC0 recordings bundled under /public/audio. Falls back to synthesis if unavailable. */
  private async loadExternal() {
    const ctx = this.ctx;
    if (!ctx) return;
    const load = async (file: string) => {
      try {
        const res = await fetch(`/audio/${file}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await ctx.decodeAudioData(await res.arrayBuffer());
      } catch (err) {
        console.warn(`[skyduel] audio ${file} unavailable`, err);
        return null;
      }
    };
    const names = [
      'prop-loop.mp3',
      'jet-idle.mp3',
      'gun.mp3',
      'gun-50cal-v2.wav',
      'explosion.mp3',
      'impact.mp3',
      'reload.mp3',
      'gun-light.mp3',
      'gun-medium.mp3',
      'gun-heavy.mp3',
      'gun-vulcan.mp3',
      'lock-warning.mp3',
      'lock-tone.mp3',
      'rocket-loop.mp3',
      'rocket-fire.mp3',
      'ambience-war.mp3',
      'ambience-missile.mp3',
      'amb-sea.ogg',
      'storm-rain.ogg',
      'wind-whistle.ogg',
      'thunder-strike.ogg',
      'thunder-near.ogg',
      'thunder-roll.ogg',
      'thunder-distant.ogg',
    ];
    const files = new Map<string, AudioBuffer | null>();
    await Promise.all(names.map(async (name) => files.set(name, await load(name))));
    const get = (name: string) => files.get(name) ?? null;

    const prop = get('prop-loop.mp3');
    if (prop) this.buffers.propLoop = this.loopify(this.normalize(prop, 0.75));
    const jet = get('jet-idle.mp3');
    if (jet) {
      const jetStart = Math.min(3, Math.max(0, jet.duration - 6));
      const jetLen = Math.min(6, jet.duration - jetStart);
      this.buffers.jetLoop = this.loopify(this.normalize(this.slice(jet, jetStart, jetLen), 0.72));
    }

    // One recorded report per weapon family. The old rifle sample is the
    // fallback if a new recording cannot be decoded.
    const legacy = get('gun.mp3');
    const legacyGun = legacy
      ? this.normalize(this.fadeShot(this.mono(this.slice(legacy, this.onset(legacy), 0.45))), 0.9)
      : null;
    const gunFiles: Array<[GunSample, string, number]> = [
      ['fifty', 'gun-50cal-v2.wav', 0.58],
      ['light', 'gun-light.mp3', 0.38],
      ['medium', 'gun-medium.mp3', 0.55],
      ['heavy', 'gun-heavy.mp3', 0.9],
      ['vulcan', 'gun-vulcan.mp3', 0.32],
    ];
    for (const [id, file, maxLen] of gunFiles) {
      const buf = get(file);
      if (buf) {
        const start = this.onset(buf);
        this.buffers.guns[id] = this.normalize(
          this.fadeShot(this.mono(this.slice(buf, start, Math.min(maxLen, buf.duration - start)))),
          0.9,
        );
      } else {
        this.buffers.guns[id] = legacyGun;
      }
    }

    const explosion = get('explosion.mp3');
    if (explosion) {
      this.buffers.explosions = [this.normalize(explosion, 0.95)];
      this.buffers.hurt = this.normalize(this.slice(explosion, 0, Math.min(0.9, explosion.duration)), 0.85);
    }
    const impact = get('impact.mp3');
    if (impact) {
      const ping = this.normalize(impact, 0.85);
      for (const zone of ['wing', 'engine', 'pilot', 'tail', 'fuselage'] as const) {
        this.buffers.hits[zone] = ping;
      }
    }
    const reload = get('reload.mp3');
    if (reload) {
      const reloadStart = this.onset(reload);
      this.buffers.reload = this.normalize(
        this.mono(this.slice(reload, reloadStart, reload.duration - reloadStart)),
        0.9,
      );
    }

    // 882940 is an accelerating beep train followed by a steady lock tone.
    // Split it so the beeps can be time-scaled to the real lock timer and the
    // steady tone can loop while the target is locked.
    const warning = get('lock-warning.mp3');
    if (warning) {
      const mono = this.mono(warning);
      this.buffers.lockBeeps = this.fadeShot(this.slice(mono, 0, 2.45));
      this.buffers.lockTone = this.loopify(this.normalize(this.slice(mono, 2.5, 0.9), 0.85));
    }
    const alarm = get('lock-tone.mp3');
    if (alarm) {
      const start = this.onset(alarm);
      this.buffers.missileAlarm = this.normalize(
        this.fadeShot(this.slice(alarm, start, Math.min(1.6, alarm.duration - start))),
        0.9,
      );
    }

    const rocketLoop = get('rocket-loop.mp3');
    if (rocketLoop) this.buffers.rocketLoop = this.loopify(this.normalize(rocketLoop, 0.85));
    const rocketFire = get('rocket-fire.mp3');
    if (rocketFire) {
      const start = this.onset(rocketFire);
      this.buffers.rocketFire = this.normalize(
        this.fadeShot(this.slice(rocketFire, start, Math.min(2.2, rocketFire.duration - start))),
        0.9,
      );
    }

    const war = get('ambience-war.mp3');
    if (war) this.buffers.warLoop = this.loopify(this.normalize(war, 0.8));
    const warBoom = get('ambience-missile.mp3');
    if (warBoom) {
      const start = this.onset(warBoom);
      this.buffers.warBoom = this.normalize(
        this.fadeShot(this.slice(warBoom, start, Math.min(5, warBoom.duration - start))),
        0.9,
      );
    }

    // Weather beds and thunder. All CC0 field recordings.
    const sea = get('amb-sea.ogg');
    if (sea) {
      const start = Math.min(24, sea.duration * 0.2);
      this.weatherBuffers.sea = this.loopify(
        this.normalize(this.slice(sea, start, Math.min(38, sea.duration - start)), 0.7),
      );
    }
    const gust = get('wind-whistle.ogg');
    if (gust) {
      this.weatherBuffers.wind = this.loopify(this.normalize(this.mono(gust), 0.62));
    }
    const rain = get('storm-rain.ogg');
    if (rain) {
      // Skip the opening clap so the bed loops as steady rain.
      const start = Math.min(rain.duration * 0.3, 22);
      this.weatherBuffers.rain = this.loopify(
        this.normalize(this.slice(rain, start, Math.min(30, rain.duration - start)), 0.72),
      );
    }
    const thunderFiles: Array<[string, number]> = [
      ['thunder-strike.ogg', 14],
      ['thunder-near.ogg', 9],
      ['thunder-roll.ogg', 10],
      ['thunder-distant.ogg', 6.5],
    ];
    for (const [file, maxLen] of thunderFiles) {
      const buf = get(file);
      if (!buf) continue;
      const start = this.onset(buf);
      const len = Math.min(maxLen, buf.duration - start);
      if (len < 0.4) continue;
      this.weatherBuffers.thunder.push(
        this.normalize(this.fadeShot(this.slice(buf, start, len)), 0.92),
      );
    }

    this.startWarAmbience();
    this.ensureWeatherLayers();
    this.applyWeatherMix();
    console.info('[skyduel] CC0 recorded audio loaded');
  }

  /** One looping source per weather bed, started silent and faded by weather. */
  private ensureWeatherLayers() {
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    const beds: Array<['sea' | 'wind' | 'rain', AudioBuffer | null, number]> = [
      ['sea', this.weatherBuffers.sea, 780],
      ['wind', this.weatherBuffers.wind, 1400],
      ['rain', this.weatherBuffers.rain, 3800],
    ];
    for (const [id, buf, cutoff] of beds) {
      if (!buf || this.ambience.has(id)) continue;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = cutoff;
      filter.Q.value = 0.4;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.master);
      src.start();
      this.ambience.set(id, { gain, filter });
    }
  }

  setWeather(kind: WeatherKind) {
    this.weatherKind = kind;
    this.ensureWeatherLayers();
    this.applyWeatherMix();
  }

  private applyWeatherMix() {
    const ctx = this.ctx;
    if (!ctx) return;
    const k = this.weatherKind;
    const levels: Record<'sea' | 'wind' | 'rain', number> = {
      sea: k === 'clear' ? 0.1 : k === 'cloudy' ? 0.08 : k === 'rain' ? 0.05 : 0.035,
      wind: k === 'clear' ? 0.035 : k === 'cloudy' ? 0.07 : k === 'rain' ? 0.1 : 0.15,
      rain: k === 'clear' ? 0 : k === 'cloudy' ? 0.01 : k === 'rain' ? 0.11 : 0.15,
    };
    const cutoffs = { sea: 900, wind: 1900, rain: 5200 };
    for (const [id, layer] of this.ambience) {
      layer.gain.gain.setTargetAtTime(levels[id], ctx.currentTime, 1.8);
      layer.filter.frequency.setTargetAtTime(cutoffs[id], ctx.currentTime, 1.8);
    }
  }

  /** Distance-delayed thunder with distance-dependent low-pass and pan. */
  thunder(pan = 0, dist = 0, near = false) {
    const ctx = this.ctx;
    const pool = this.weatherBuffers.thunder;
    if (!this.ready || !ctx || !this.master || !pool.length) return;
    const buf = near ? pool[0] : pool[Math.floor(Math.random() * pool.length)];
    if (!buf) return;
    const t = ctx.currentTime + Math.min(2.4, dist / 343);
    const vol = clamp((near ? 1 : 0.78) / (1 + dist / 620), 0.08, 1);
    const rate = 0.86 + Math.random() * 0.26;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = clamp(8600 - dist * 3.4, 420, 8600);
    lp.Q.value = 0.35;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(vol, t + 0.02);
    const panner = ctx.createStereoPanner();
    panner.pan.value = clamp(pan, -1, 1);
    src.connect(lp);
    lp.connect(gain);
    gain.connect(panner);
    panner.connect(this.master);
    if (this.reverbSend) {
      const send = ctx.createGain();
      send.gain.value = 0.45;
      panner.connect(send);
      send.connect(this.reverbSend);
      window.setTimeout(() => send.disconnect(), 26000);
    }
    src.start(t);
    src.stop(t + buf.duration / rate);
  }

  private startWarAmbience() {
    const ctx = this.ctx;
    const buf = this.buffers.warLoop;
    if (!ctx || !buf || !this.master || this.warSrc) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 1500;
    filter.Q.value = 0.5;
    const gain = ctx.createGain();
    gain.gain.value = 0.045;
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.master);
    src.start();
    this.warSrc = src;
    this.warFilter = filter;
    this.warGain = gain;
  }

  private slice(buf: AudioBuffer, startSec: number, durSec: number): AudioBuffer {
    const ctx = this.ctx!;
    const sr = buf.sampleRate;
    const start = Math.max(0, Math.min(buf.duration - 0.01, startSec));
    const offset = Math.floor(start * sr);
    const len = Math.max(1, Math.min(buf.length - offset, Math.floor(durSec * sr)));
    const out = ctx.createBuffer(buf.numberOfChannels, len, sr);
    for (let ch = 0; ch < buf.numberOfChannels; ch++) {
      out.getChannelData(ch).set(buf.getChannelData(ch).subarray(offset, offset + len));
    }
    return out;
  }

  /** Downmix so a stereo recording cannot phase against the pan node. */
  private mono(buf: AudioBuffer): AudioBuffer {
    if (buf.numberOfChannels === 1) return buf;
    const ctx = this.ctx!;
    const out = ctx.createBuffer(1, buf.length, buf.sampleRate);
    const dst = out.getChannelData(0);
    for (let ch = 0; ch < buf.numberOfChannels; ch++) {
      const src = buf.getChannelData(ch);
      for (let i = 0; i < src.length; i++) dst[i] += src[i];
    }
    const inv = 1 / buf.numberOfChannels;
    for (let i = 0; i < dst.length; i++) dst[i] *= inv;
    return out;
  }

  /** First non-silent sample, used to trim leading air from a recording. */
  private onset(buf: AudioBuffer): number {
    const data = buf.getChannelData(0);
    const sr = buf.sampleRate;
    const step = Math.max(1, Math.floor(sr * 0.002));
    for (let i = 0; i < data.length; i += step) {
      if (Math.abs(data[i]) > 0.02) return Math.max(0, i / sr - 0.004);
    }
    return 0;
  }

  /** Apply very short fades so a sliced shot cannot click at the seams. */
  private fadeShot(buf: AudioBuffer): AudioBuffer {
    const ctx = this.ctx!;
    const out = ctx.createBuffer(buf.numberOfChannels, buf.length, buf.sampleRate);
    const fadeIn = Math.min(buf.length, Math.floor(buf.sampleRate * 0.0025));
    const fadeOut = Math.min(buf.length, Math.floor(buf.sampleRate * 0.035));
    for (let ch = 0; ch < buf.numberOfChannels; ch++) {
      const src = buf.getChannelData(ch);
      const dst = out.getChannelData(ch);
      dst.set(src);
      for (let i = 0; i < fadeIn; i++) dst[i] *= i / fadeIn;
      for (let i = 0; i < fadeOut; i++) dst[dst.length - 1 - i] *= i / fadeOut;
    }
    return out;
  }

  /**
   * A recorded burst contains several reports. Split out the first few as
   * separate one-shot reports; each slice stops before the next round starts.
   */
  private splitGunShots(buf: AudioBuffer, max = 4, maxDur = 0.14): AudioBuffer[] {
    const src = this.mono(buf);
    const data = src.getChannelData(0);
    const sr = src.sampleRate;
    const win = Math.max(1, Math.round(sr * 0.004));
    const env: number[] = [];
    for (let i = 0; i + win <= data.length; i += win) {
      let peak = 0;
      for (let j = 0; j < win; j++) peak = Math.max(peak, Math.abs(data[i + j]));
      env.push(peak);
    }
    let maxPeak = 0;
    for (const v of env) maxPeak = Math.max(maxPeak, v);
    if (maxPeak < 0.001) return [];
    const threshold = maxPeak * 0.3;
    const starts: number[] = [];
    let last = -999;
    const gap = Math.round(0.07 / 0.004);
    for (let i = 1; i < env.length; i++) {
      if (env[i] >= threshold && env[i] >= env[i - 1] && i - last >= gap) {
        starts.push((i * win) / sr);
        last = i;
        if (starts.length >= max) break;
      }
    }
    if (!starts.length) starts.push(0);
    const shots: AudioBuffer[] = [];
    for (let i = 0; i < starts.length; i++) {
      const t = starts[i];
      const start = Math.max(0, t - 0.01);
      const next = starts[i + 1] ?? src.duration;
      const dur = Math.min(maxDur, Math.max(0.07, next - start - 0.012), src.duration - start);
      if (dur < 0.06) continue;
      shots.push(this.normalize(this.fadeShot(this.slice(src, start, dur)), 0.82));
    }
    return shots;
  }

  setMuted(m: boolean) {
    this.muted = m;
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.78, this.ctx.currentTime, 0.04);
  }

  // ------------------------------------------------------------ live layers

  private buildWind() {
    const ctx = this.ctx!;
    if (!this.noise || !this.master) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 420;
    f.Q.value = 0.6;
    const g = ctx.createGain();
    g.gain.value = 0;
    src.connect(f);
    f.connect(g);
    g.connect(this.master);
    src.start();
    this.windFilter = f;
    this.windGain = g;
  }

  private buildBuffet() {
    const ctx = this.ctx!;
    if (!this.noise || !this.master) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 170;
    const g = ctx.createGain();
    g.gain.value = 0;
    const lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 13;
    const depth = ctx.createGain();
    depth.gain.value = 0.018;
    lfo.connect(depth);
    depth.connect(g.gain);
    lfo.start();
    src.connect(f);
    f.connect(g);
    g.connect(this.master);
    src.start();
    this.buffetGain = g;
  }

  private buildStallHorn() {
    const ctx = this.ctx!;
    if (!this.master) return;
    const g = ctx.createGain();
    g.gain.value = 0;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 620;
    bp.Q.value = 3.5;
    const a = ctx.createOscillator();
    a.type = 'square';
    a.frequency.value = 355;
    const b = ctx.createOscillator();
    b.type = 'square';
    b.frequency.value = 540;
    const trem = ctx.createOscillator();
    trem.type = 'sine';
    trem.frequency.value = 9.5;
    const tremDepth = ctx.createGain();
    tremDepth.gain.value = 0.008;
    trem.connect(tremDepth);
    tremDepth.connect(g.gain);
    a.connect(bp);
    b.connect(bp);
    bp.connect(g);
    g.connect(this.master);
    a.start();
    b.start();
    trem.start();
    this.stallGain = g;
  }

  // ------------------------------------------------------------ pre-render

  private async prerender() {
    try {
      const prop = await this.renderPropLoop();
      const jet = await this.renderJetLoop();
      const wind = await this.renderWindLoop();
      const guns: AudioBuffer[] = [];
      for (let i = 0; i < 5; i++) guns.push(await this.renderGun(i));
      const explosions: AudioBuffer[] = [];
      for (let i = 0; i < 3; i++) explosions.push(await this.renderExplosion(i));
      const hits: Record<string, AudioBuffer> = {};
      for (const zone of ['wing', 'engine', 'pilot', 'tail', 'fuselage'] as HitZone[]) {
        hits[zone] = await this.renderHit(zone);
      }
      const hurt = await this.renderHurt();
      if (!this.ctx) return;
      this.buffers.propLoop = prop;
      this.buffers.jetLoop = jet;
      this.buffers.windLoop = wind;
      this.buffers.fallbackGuns = guns;
      this.buffers.explosions = explosions;
      this.buffers.hits = hits;
      this.buffers.hurt = hurt;
    } catch (err) {
      console.warn('[skyduel] audio render failed', err);
    }
  }

  private async renderBuffer(duration: number, build: (c: OfflineAudioContext) => void): Promise<AudioBuffer> {
    const c = new OfflineAudioContext(2, Math.ceil(duration * SR), SR);
    build(c);
    return c.startRendering();
  }

  private makeNoiseBuffer(c: BaseAudioContext, seconds: number, channels = 2): AudioBuffer {
    const buf = c.createBuffer(channels, Math.ceil(seconds * SR), SR);
    for (let ch = 0; ch < channels; ch++) {
      const d = buf.getChannelData(ch);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    return buf;
  }

  private normalize(buf: AudioBuffer, peak = 0.9): AudioBuffer {
    let max = 0;
    for (let ch = 0; ch < buf.numberOfChannels; ch++) {
      const d = buf.getChannelData(ch);
      for (let i = 0; i < d.length; i++) max = Math.max(max, Math.abs(d[i]));
    }
    if (max > 0.0001) {
      const k = peak / max;
      for (let ch = 0; ch < buf.numberOfChannels; ch++) {
        const d = buf.getChannelData(ch);
        for (let i = 0; i < d.length; i++) d[i] *= k;
      }
    }
    return buf;
  }

  private loopify(buf: AudioBuffer): AudioBuffer {
    if (!this.ctx) return buf;
    const fade = Math.floor(buf.sampleRate * 0.08);
    const len = buf.length - fade;
    if (len <= 0) return buf;
    const out = this.ctx.createBuffer(buf.numberOfChannels, len, buf.sampleRate);
    for (let ch = 0; ch < buf.numberOfChannels; ch++) {
      const src = buf.getChannelData(ch);
      const dst = out.getChannelData(ch);
      dst.set(src.subarray(0, len));
      for (let i = 0; i < fade; i++) {
        const w = i / fade;
        dst[i] = src[i] * w + src[len + i] * (1 - w);
      }
    }
    return out;
  }

  // ------------------------------------------------------------ loops

  private async renderPropLoop(): Promise<AudioBuffer> {
    const buf = await this.renderBuffer(4.2, (c) => {
      const out = c.createGain();
      out.gain.value = 0.8;
      out.connect(c.destination);
      const shaper = c.createWaveShaper();
      shaper.curve = tanhCurve(1.8);
      shaper.connect(out);
      const lp = c.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 1300;
      lp.Q.value = 0.8;
      lp.connect(shaper);

      const harmonics = [1, 2, 3, 4, 5, 6, 8, 10, 12];
      const amps = [1, 0.6, 0.4, 0.25, 0.16, 0.11, 0.06, 0.04, 0.02];
      harmonics.forEach((h, i) => {
        const o = c.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = 36 * h + (Math.random() - 0.5) * 0.5;
        const g = c.createGain();
        g.gain.value = 0.085 * amps[i];
        o.connect(g);
        g.connect(lp);
        o.start(0);
      });

      const sub = c.createOscillator();
      sub.type = 'sine';
      sub.frequency.value = 18;
      const sg = c.createGain();
      sg.gain.value = 0.22;
      sub.connect(sg);
      sg.connect(out);
      sub.start(0);

      // Two decorrelated prop-wash noise layers.
      for (const pan of [-0.55, 0.55]) {
        const src = c.createBufferSource();
        src.buffer = this.makeNoiseBuffer(c, 4.2, 1);
        src.loop = true;
        const bp = c.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 700 + Math.random() * 300;
        bp.Q.value = 0.9;
        const g = c.createGain();
        g.gain.value = 0.1;
        const am = c.createGain();
        am.gain.value = 0.65;
        const lfo = c.createOscillator();
        lfo.type = 'sine';
        lfo.frequency.value = 57 + pan * 3;
        const depth = c.createGain();
        depth.gain.value = 0.33;
        lfo.connect(depth);
        depth.connect(am.gain);
        lfo.start(0);
        const p = c.createStereoPanner();
        p.pan.value = pan;
        src.connect(bp);
        bp.connect(g);
        g.connect(am);
        am.connect(p);
        p.connect(out);
        src.start(0);
      }

      // Slow radial-engine lope.
      const lope = c.createOscillator();
      lope.type = 'sine';
      lope.frequency.value = 6.2;
      const lopeGain = c.createGain();
      lopeGain.gain.value = 0.07;
      lope.connect(lopeGain);
      lopeGain.connect(out.gain);
      lope.start(0);
    });
    return this.loopify(this.normalize(buf, 0.85));
  }

  private async renderJetLoop(): Promise<AudioBuffer> {
    const buf = await this.renderBuffer(4.2, (c) => {
      const out = c.createGain();
      out.gain.value = 0.8;
      out.connect(c.destination);
      const lp = c.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 2400;
      lp.Q.value = 0.7;
      lp.connect(out);

      // Broadband core roar
      for (const pan of [-0.35, 0.35]) {
        const src = c.createBufferSource();
        src.buffer = this.makeNoiseBuffer(c, 4.2, 1);
        src.loop = true;
        const bp = c.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 650 + Math.random() * 200;
        bp.Q.value = 0.5;
        const g = c.createGain();
        g.gain.value = 0.22;
        const p = c.createStereoPanner();
        p.pan.value = pan;
        src.connect(bp);
        bp.connect(g);
        g.connect(p);
        p.connect(lp);
        src.start(0);
      }

      // Turbine whine with a slight vibrato
      [1080, 2160, 3240].forEach((f, i) => {
        const o = c.createOscillator();
        o.type = 'sine';
        o.frequency.value = f;
        const g = c.createGain();
        g.gain.value = 0.035 / (i + 1);
        const vib = c.createOscillator();
        vib.type = 'sine';
        vib.frequency.value = 4.2 + i;
        const vg = c.createGain();
        vg.gain.value = 2 + i * 2;
        vib.connect(vg);
        vg.connect(o.frequency);
        vib.start(0);
        o.connect(g);
        g.connect(lp);
        o.start(0);
      });

      // Sub rumble
      for (const [f, a] of [
        [42, 0.2],
        [84, 0.08],
        [126, 0.04],
      ] as const) {
        const o = c.createOscillator();
        o.type = 'sine';
        o.frequency.value = f;
        const g = c.createGain();
        g.gain.value = a;
        o.connect(g);
        g.connect(out);
        o.start(0);
      }

      // Afterburner hiss
      const hiss = c.createBufferSource();
      hiss.buffer = this.makeNoiseBuffer(c, 4.2, 1);
      hiss.loop = true;
      const hp = c.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 3800;
      const hg = c.createGain();
      hg.gain.value = 0.035;
      hiss.connect(hp);
      hp.connect(hg);
      hg.connect(out);
      hiss.start(0);
    });
    return this.loopify(this.normalize(buf, 0.85));
  }

  private async renderWindLoop(): Promise<AudioBuffer> {
    const buf = await this.renderBuffer(3, (c) => {
      const out = c.createGain();
      out.gain.value = 0.7;
      out.connect(c.destination);
      for (const pan of [-0.7, 0.7]) {
        const src = c.createBufferSource();
        src.buffer = this.makeNoiseBuffer(c, 3, 1);
        src.loop = true;
        const bp = c.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 900 + Math.random() * 500;
        bp.Q.value = 0.4;
        const g = c.createGain();
        g.gain.value = 0.5;
        const p = c.createStereoPanner();
        p.pan.value = pan;
        src.connect(bp);
        bp.connect(g);
        g.connect(p);
        p.connect(out);
        src.start(0);
      }
    });
    return this.loopify(this.normalize(buf, 0.9));
  }

  // ------------------------------------------------------------ one-shots

  private async renderGun(seed: number): Promise<AudioBuffer> {
    const dur = 0.55;
    const buf = await this.renderBuffer(dur, (c) => {
      const detune = 0.92 + seed * 0.035 + Math.random() * 0.03;
      const out = c.createGain();
      out.gain.value = 0.9;
      out.connect(c.destination);

      const crack = c.createBufferSource();
      crack.buffer = this.makeNoiseBuffer(c, dur, 1);
      const hp = c.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 1500 * detune;
      const cg = c.createGain();
      cg.gain.setValueAtTime(0.7, 0);
      cg.gain.exponentialRampToValueAtTime(0.0001, 0.07);
      crack.connect(hp);
      hp.connect(cg);
      cg.connect(out);
      crack.start(0);

      const boom = c.createOscillator();
      boom.type = 'sine';
      boom.frequency.setValueAtTime(165 * detune, 0);
      boom.frequency.exponentialRampToValueAtTime(44, 0.14);
      const bg = c.createGain();
      bg.gain.setValueAtTime(0.75, 0);
      bg.gain.exponentialRampToValueAtTime(0.0001, 0.16);
      boom.connect(bg);
      bg.connect(out);
      boom.start(0);
      boom.stop(0.18);

      const body = c.createBufferSource();
      body.buffer = this.makeNoiseBuffer(c, dur, 1);
      const bl = c.createBiquadFilter();
      bl.type = 'lowpass';
      bl.frequency.value = 650;
      const bg2 = c.createGain();
      bg2.gain.setValueAtTime(0.4, 0.005);
      bg2.gain.exponentialRampToValueAtTime(0.0001, 0.24);
      body.connect(bl);
      bl.connect(bg2);
      bg2.connect(out);
      body.start(0);

      const ping = c.createOscillator();
      ping.type = 'triangle';
      ping.frequency.setValueAtTime(2100 * detune, 0);
      ping.frequency.exponentialRampToValueAtTime(900, 0.06);
      const pg = c.createGain();
      pg.gain.setValueAtTime(0.09, 0);
      pg.gain.exponentialRampToValueAtTime(0.0001, 0.08);
      ping.connect(pg);
      pg.connect(out);
      ping.start(0);
      ping.stop(0.09);
    });
    return this.normalize(buf, 0.85);
  }

  private async renderExplosion(seed: number): Promise<AudioBuffer> {
    const dur = 2.4;
    const buf = await this.renderBuffer(dur, (c) => {
      const out = c.createGain();
      out.gain.value = 0.95;
      out.connect(c.destination);
      const detune = 0.9 + seed * 0.08;

      const boom = c.createOscillator();
      boom.type = 'sine';
      boom.frequency.setValueAtTime(92 * detune, 0);
      boom.frequency.exponentialRampToValueAtTime(24, 1.1);
      const bg = c.createGain();
      bg.gain.setValueAtTime(0.9, 0);
      bg.gain.exponentialRampToValueAtTime(0.0001, 1.5);
      boom.connect(bg);
      bg.connect(out);
      boom.start(0);
      boom.stop(1.6);

      const blast = c.createBufferSource();
      blast.buffer = this.makeNoiseBuffer(c, dur, 1);
      const lp = c.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(1300, 0);
      lp.frequency.exponentialRampToValueAtTime(70, 1.4);
      const blg = c.createGain();
      blg.gain.setValueAtTime(0.8, 0);
      blg.gain.exponentialRampToValueAtTime(0.0001, 1.7);
      blast.connect(lp);
      lp.connect(blg);
      blg.connect(out);
      blast.start(0);

      // Debris crackle
      for (let i = 0; i < 9; i++) {
        const at = 0.06 + Math.random() * 1.2;
        const len = 0.03 + Math.random() * 0.06;
        const src = c.createBufferSource();
        src.buffer = this.makeNoiseBuffer(c, len, 1);
        const bp = c.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 900 + Math.random() * 2600;
        const g = c.createGain();
        g.gain.setValueAtTime(0, at);
        g.gain.linearRampToValueAtTime(0.2 * (1 - at / 1.6), at + 0.005);
        g.gain.exponentialRampToValueAtTime(0.0001, at + len);
        src.connect(bp);
        bp.connect(g);
        g.connect(out);
        src.start(at);
      }

      const rumble = c.createBufferSource();
      rumble.buffer = this.makeNoiseBuffer(c, dur, 1);
      const rl = c.createBiquadFilter();
      rl.type = 'lowpass';
      rl.frequency.value = 180;
      const rg = c.createGain();
      rg.gain.setValueAtTime(0.4, 0.1);
      rg.gain.exponentialRampToValueAtTime(0.0001, 2.1);
      rumble.connect(rl);
      rl.connect(rg);
      rg.connect(out);
      rumble.start(0);
    });
    return this.normalize(buf, 0.92);
  }

  private async renderHit(zone: HitZone): Promise<AudioBuffer> {
    const dur = 0.45;
    const buf = await this.renderBuffer(dur, (c) => {
      const out = c.createGain();
      out.gain.value = 0.9;
      out.connect(c.destination);
      const noise = c.createBufferSource();
      noise.buffer = this.makeNoiseBuffer(c, dur, 1);

      if (zone === 'engine') {
        const o = c.createOscillator();
        o.type = 'sine';
        o.frequency.setValueAtTime(130, 0);
        o.frequency.exponentialRampToValueAtTime(40, 0.25);
        const g = c.createGain();
        g.gain.setValueAtTime(0.7, 0);
        g.gain.exponentialRampToValueAtTime(0.0001, 0.3);
        o.connect(g);
        g.connect(out);
        o.start(0);
        o.stop(0.32);
        const lp = c.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = 500;
        const ng = c.createGain();
        ng.gain.setValueAtTime(0.5, 0);
        ng.gain.exponentialRampToValueAtTime(0.0001, 0.25);
        noise.connect(lp);
        lp.connect(ng);
        ng.connect(out);
        noise.start(0);
      } else if (zone === 'pilot') {
        const hp = c.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 2400;
        const g = c.createGain();
        g.gain.setValueAtTime(0.5, 0);
        g.gain.exponentialRampToValueAtTime(0.0001, 0.18);
        noise.connect(hp);
        hp.connect(g);
        g.connect(out);
        noise.start(0);
        for (const f of [3200, 4100]) {
          const o = c.createOscillator();
          o.type = 'triangle';
          o.frequency.value = f;
          const og = c.createGain();
          og.gain.setValueAtTime(0.1, 0);
          og.gain.exponentialRampToValueAtTime(0.0001, 0.14);
          o.connect(og);
          og.connect(out);
          o.start(0);
          o.stop(0.15);
        }
      } else {
        // Metallic airframe hit
        const pingFreq = zone === 'wing' ? 1900 : zone === 'tail' ? 1500 : 2300;
        for (const [f, g] of [
          [pingFreq, 0.18],
          [pingFreq * 1.53, 0.1],
          [pingFreq * 2.1, 0.05],
        ] as const) {
          const o = c.createOscillator();
          o.type = 'triangle';
          o.frequency.setValueAtTime(f, 0);
          o.frequency.exponentialRampToValueAtTime(f * 0.8, 0.16);
          const og = c.createGain();
          og.gain.setValueAtTime(g, 0);
          og.gain.exponentialRampToValueAtTime(0.0001, 0.2);
          o.connect(og);
          og.connect(out);
          o.start(0);
          o.stop(0.22);
        }
        const bp = c.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 3000;
        const ng = c.createGain();
        ng.gain.setValueAtTime(0.25, 0);
        ng.gain.exponentialRampToValueAtTime(0.0001, 0.06);
        noise.connect(bp);
        bp.connect(ng);
        ng.connect(out);
        noise.start(0);
      }
    });
    return this.normalize(buf, 0.85);
  }

  private async renderHurt(): Promise<AudioBuffer> {
    const buf = await this.renderBuffer(0.8, (c) => {
      const out = c.createGain();
      out.gain.value = 0.9;
      out.connect(c.destination);
      const noise = c.createBufferSource();
      noise.buffer = this.makeNoiseBuffer(c, 0.8, 1);
      const lp = c.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(700, 0);
      lp.frequency.exponentialRampToValueAtTime(120, 0.5);
      const g = c.createGain();
      g.gain.setValueAtTime(0.7, 0);
      g.gain.exponentialRampToValueAtTime(0.0001, 0.6);
      noise.connect(lp);
      lp.connect(g);
      g.connect(out);
      noise.start(0);
      const o = c.createOscillator();
      o.type = 'sine';
      o.frequency.setValueAtTime(110, 0);
      o.frequency.exponentialRampToValueAtTime(38, 0.5);
      const og = c.createGain();
      og.gain.setValueAtTime(0.6, 0);
      og.gain.exponentialRampToValueAtTime(0.0001, 0.55);
      o.connect(og);
      og.connect(out);
      o.start(0);
      o.stop(0.6);
    });
    return this.normalize(buf, 0.9);
  }

  // ------------------------------------------------------------ playback

  private playBuffer(
    buf: AudioBuffer | null | undefined,
    opts: { gain?: number; rate?: number; pan?: number; delay?: number; lowpass?: number; highpass?: number; reverb?: number } = {},
  ) {
    const ctx = this.ctx;
    if (!buf || !ctx || !this.master) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = opts.rate ?? 1;
    let node: AudioNode = src;
    if (opts.lowpass && opts.lowpass < 18000) {
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = opts.lowpass;
      node.connect(f);
      node = f;
    }
    if (opts.highpass && opts.highpass > 20) {
      const f = ctx.createBiquadFilter();
      f.type = 'highpass';
      f.frequency.value = opts.highpass;
      node.connect(f);
      node = f;
    }
    const g = ctx.createGain();
    g.gain.value = opts.gain ?? 1;
    node.connect(g);
    let out: AudioNode = g;
    if (opts.pan) {
      const p = ctx.createStereoPanner();
      p.pan.value = clamp(opts.pan, -1, 1);
      out.connect(p);
      out = p;
    }
    out.connect(this.master);
    if (opts.reverb && this.reverbSend) {
      const send = ctx.createGain();
      send.gain.value = opts.reverb;
      out.connect(send);
      send.connect(this.reverbSend);
    }
    src.start(ctx.currentTime + (opts.delay ?? 0));
  }

  gun(own = true, pan = 0, dist = 0, weapon?: WeaponProfile) {
    if (!this.ready) return;
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    const w = weapon ?? {
      sample: 'light' as GunSample,
      pitch: 1,
      gain: 0.7,
      lowpass: 9500,
      highpass: 500,
      body: 0.4,
      tracer: '#ffffff',
      flash: '#ffffff',
    };
    const buf = this.buffers.guns[w.sample] ?? this.buffers.guns.light ?? pick(this.buffers.fallbackGuns);
    if (!buf) return;
    // Weapon fire is mixed well under explosions and impacts; the per-plane
    // gain trim keeps light machine guns and heavy cannons balanced.
    const base = own ? 0.21 : clamp(0.2 / (1 + dist / 260), 0.01, 0.2);
    const vol = base * w.gain;
    const delay = own ? 0 : Math.min(0.6, dist / 343);
    const rate = w.pitch * (0.99 + Math.random() * 0.02);
    this.playBuffer(buf, {
      gain: vol,
      rate,
      pan,
      delay,
      lowpass: own ? w.lowpass : Math.min(w.lowpass, clamp(9000 / (1 + dist / 450), 600, 9000)),
      highpass: w.highpass,
      reverb: own ? 0.06 : 0.14,
    });

    if (w.body > 0.05) {
      const t = ctx.currentTime + delay;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      const freq = 46 + w.body * 58;
      osc.frequency.setValueAtTime(freq, t);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.62, t + 0.13);
      const bodyGain = ctx.createGain();
      bodyGain.gain.setValueAtTime(0.0001, t);
      bodyGain.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol * w.body * 0.9), t + 0.006);
      bodyGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
      osc.connect(bodyGain);
      if (pan) {
        const p = ctx.createStereoPanner();
        p.pan.value = clamp(pan, -1, 1);
        bodyGain.connect(p);
        p.connect(this.master);
      } else {
        bodyGain.connect(this.master);
      }
      osc.start(t);
      osc.stop(t + 0.2);
    }
  }

  /** Play the recorded reload at a rate that finishes with the reload timer. */
  reload(durationSec: number) {
    const ctx = this.ctx;
    const buf = this.buffers.reload;
    if (!this.ready || !ctx || !buf || !this.master) return;
    this.stopReload();
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = clamp(buf.duration / Math.max(0.35, durationSec), 0.5, 4);
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 11000;
    const g = ctx.createGain();
    g.gain.value = 0.26;
    src.connect(f);
    f.connect(g);
    g.connect(this.master);
    src.onended = () => {
      if (this.reloadSrc === src) this.reloadSrc = null;
    };
    this.reloadSrc = src;
    src.start();
  }

  stopReload() {
    if (!this.reloadSrc) return;
    try {
      this.reloadSrc.stop();
    } catch {
      // already ended
    }
    this.reloadSrc = null;
  }

  /**
   * Shared lock warning. `own` is the seeker cue for the attacker, `incoming`
   * is the louder warning for the aircraft being locked.
   */
  lockWarning(channel: LockChannel, active: boolean, ready = false, pct = 0, lockTime = 2.2, key = '') {
    const ctx = this.ctx;
    if (!this.ready || !ctx || !this.master) return;
    const ch = this.lockChannels[channel];
    const gain = channel === 'incoming' ? 0.15 : 0.09;
    if (!active) {
      this.stopLockChannel(ch);
      ch.key = '';
      return;
    }
    if (ch.key !== key) {
      this.stopLockChannel(ch);
      ch.key = key;
    }
    if (ready) {
      if (ch.beepSrc) this.stopLockBeeps(ch);
      if (!ch.toneSrc) this.startLockTone(ch, gain * 0.82);
    } else {
      if (ch.toneSrc) this.stopLockTone(ch);
      if (!ch.beepSrc) this.startLockBeeps(ch, gain, pct, lockTime);
    }
  }

  private startLockBeeps(ch: LockChannelState, gain: number, pct: number, lockTime: number) {
    const ctx = this.ctx;
    const buf = this.buffers.lockBeeps;
    if (!ctx || !buf || !this.master) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    // Beeps accelerate through the seeker's real lock timer, so the last beep
    // lands on lock acquisition regardless of rear/all-aspect lock time.
    src.playbackRate.value = clamp(buf.duration / Math.max(0.45, lockTime), 0.55, 4);
    const g = ctx.createGain();
    g.gain.value = gain;
    src.connect(g);
    g.connect(this.master);
    ch.beepSrc = src;
    ch.beepGain = g;
    src.onended = () => {
      if (ch.beepSrc === src) ch.beepSrc = null;
    };
    src.start(ctx.currentTime, clamp(pct, 0, 0.98) * buf.duration);
  }

  private stopLockBeeps(ch: LockChannelState) {
    const ctx = this.ctx;
    if (ch.beepGain && ctx) ch.beepGain.gain.setTargetAtTime(0, ctx.currentTime, 0.01);
    if (ch.beepSrc) {
      try {
        ch.beepSrc.stop((ctx?.currentTime ?? 0) + 0.03);
      } catch {
        // already ended
      }
    }
    ch.beepSrc = null;
    ch.beepGain = null;
  }

  private startLockTone(ch: LockChannelState, gain: number) {
    const ctx = this.ctx;
    const buf = this.buffers.lockTone;
    if (!ctx || !buf || !this.master) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const g = ctx.createGain();
    g.gain.value = 0;
    g.gain.setTargetAtTime(gain, ctx.currentTime, 0.04);
    src.connect(g);
    g.connect(this.master);
    src.start();
    ch.toneSrc = src;
    ch.toneGain = g;
  }

  private stopLockTone(ch: LockChannelState) {
    const ctx = this.ctx;
    if (ch.toneGain && ctx) ch.toneGain.gain.setTargetAtTime(0, ctx.currentTime, 0.05);
    if (ch.toneSrc) {
      try {
        ch.toneSrc.stop((ctx?.currentTime ?? 0) + 0.2);
      } catch {
        // already ended
      }
    }
    ch.toneSrc = null;
    ch.toneGain = null;
  }

  private stopLockChannel(ch: LockChannelState) {
    this.stopLockBeeps(ch);
    this.stopLockTone(ch);
  }

  stopLockWarnings() {
    for (const channel of ['own', 'incoming'] as LockChannel[]) {
      this.stopLockChannel(this.lockChannels[channel]);
      this.lockChannels[channel].key = '';
    }
  }

  /** Short warning played when a missile actually leaves the rail at you. */
  missileAlarm() {
    if (!this.ready) return;
    this.playBuffer(this.buffers.missileAlarm, { gain: 0.22, lowpass: 9500, reverb: 0.12 });
  }

  /** Occasional distant war rumble, panned somewhere across the horizon. */
  warBoom(pan = 0) {
    if (!this.ready) return;
    this.playBuffer(this.buffers.warBoom, {
      gain: 0.14 + Math.random() * 0.06,
      pan,
      delay: Math.random() * 0.5,
      lowpass: 2600,
      reverb: 0.22,
    });
  }

  rocketLaunch(pan = 0, dist = 0, own = true) {
    if (!this.ready) return;
    const vol = own ? 0.34 : clamp(0.38 / (1 + dist / 320), 0.015, 0.32);
    this.playBuffer(this.buffers.rocketFire, {
      gain: vol,
      pan,
      delay: own ? 0 : Math.min(0.7, dist / 343),
      lowpass: own ? 12000 : clamp(8000 / (1 + dist / 500), 500, 8000),
      reverb: 0.2,
    });
  }

  /** Continuous rocket-motor loop, spatialised and updated as the missile moves. */
  rocketMotor(id: string, active: boolean, pan = 0, dist = 0, own = false) {
    const ctx = this.ctx;
    if (!this.ready || !ctx || !this.master) return;
    const existing = this.rocketLoops.get(id);
    if (!active) {
      if (existing) {
        existing.gain.gain.setTargetAtTime(0, ctx.currentTime, 0.06);
        try {
          existing.src.stop(ctx.currentTime + 0.3);
        } catch {
          // already ended
        }
        this.rocketLoops.delete(id);
      }
      return;
    }
    const buf = this.buffers.rocketLoop;
    if (!buf) return;
    const vol = own ? 0.15 : clamp(0.17 / (1 + dist / 260), 0.004, 0.15);
    const lowpass = own ? 2400 : clamp(2400 / (1 + dist / 400), 350, 2400);
    if (!existing) {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = lowpass;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      const panner = ctx.createStereoPanner();
      panner.pan.value = clamp(pan, -1, 1);
      src.connect(filter);
      filter.connect(gain);
      gain.connect(panner);
      panner.connect(this.master);
      src.start(ctx.currentTime, Math.random() * buf.duration);
      gain.gain.setTargetAtTime(vol, ctx.currentTime, 0.05);
      this.rocketLoops.set(id, { src, gain, pan: panner, filter });
    } else {
      existing.gain.gain.setTargetAtTime(vol, ctx.currentTime, 0.08);
      existing.pan.pan.setTargetAtTime(clamp(pan, -1, 1), ctx.currentTime, 0.08);
      existing.filter.frequency.setTargetAtTime(lowpass, ctx.currentTime, 0.1);
    }
  }

  splash(power = 1, pan = 0, dist = 0) {
    const ctx = this.ctx;
    if (!this.ready || !ctx || !this.master || !this.noise) return;
    const t = ctx.currentTime + Math.min(0.5, dist / 343);
    const vol = clamp((0.75 * power) / (1 + dist / 210), 0.03, 1);

    const spray = ctx.createBufferSource();
    spray.buffer = this.noise;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(dist > 500 ? 700 : 1700, t);
    bp.frequency.exponentialRampToValueAtTime(420, t + 0.45);
    bp.Q.value = 0.65;
    const sprayGain = ctx.createGain();
    sprayGain.gain.setValueAtTime(0.0001, t);
    sprayGain.gain.exponentialRampToValueAtTime(vol * 0.9, t + 0.012);
    sprayGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.8);
    const panner = ctx.createStereoPanner();
    panner.pan.value = clamp(pan, -1, 1);
    spray.connect(bp);
    bp.connect(sprayGain);
    sprayGain.connect(panner);
    panner.connect(this.master);
    spray.start(t, Math.random() * Math.max(0.1, this.noise.duration - 0.9));
    spray.stop(t + 0.85);

    const thump = ctx.createOscillator();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(130, t);
    thump.frequency.exponentialRampToValueAtTime(42, t + 0.35);
    const thumpGain = ctx.createGain();
    thumpGain.gain.setValueAtTime(0.0001, t);
    thumpGain.gain.exponentialRampToValueAtTime(vol * 0.6, t + 0.01);
    thumpGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
    thump.connect(thumpGain);
    thumpGain.connect(panner);
    thump.start(t);
    thump.stop(t + 0.5);
  }

  explosion(volume = 1, pan = 0, dist = 0) {
    if (!this.ready) return;
    const buf = pick(this.buffers.explosions);
    const vol = clamp(volume / (1 + dist / 190), 0.03, 1);
    this.playBuffer(buf, {
      gain: vol,
      rate: 0.9 + Math.random() * 0.18,
      pan,
      delay: Math.min(0.8, dist / 343),
      lowpass: clamp(14000 / (1 + dist / 320), 420, 14000),
      reverb: 0.4,
    });
  }

  hit(zone: HitZone = 'fuselage') {
    if (!this.ready) return;
    const buf = this.buffers.hits[zone] ?? this.buffers.hits.fuselage;
    const zoneRate = zone === 'pilot' ? 1.25 : zone === 'engine' ? 0.72 : zone === 'wing' ? 1.05 : zone === 'tail' ? 0.92 : 0.88;
    this.playBuffer(buf, { gain: 0.4, rate: zoneRate * (0.94 + Math.random() * 0.12), lowpass: 9000, reverb: 0.06 });
  }

  hurt() {
    if (!this.ready) return;
    this.playBuffer(this.buffers.hurt, { gain: 0.58, rate: 0.96 + Math.random() * 0.08 });
  }

  setStall(active: boolean) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.stallGain?.gain.setTargetAtTime(active ? 0.018 : 0, t, active ? 0.03 : 0.12);
    this.buffetGain?.gain.setTargetAtTime(active ? 0.03 : 0, t, 0.12);
  }

  updateEngine(throttle: number, speed: number, maxSpeed: number, alive: boolean, kind: PlaneKind, boost = 0) {
    if (!this.ctx) return;
    if (this.ready && alive) this.ensureEngine(kind);
    const t = this.ctx.currentTime;
    const ratio = clamp(speed / Math.max(1, maxSpeed), 0, 1.4);
    const th = clamp(throttle, 0, 1);

    if (this.engineSrc && this.engineGain && this.engineFilter) {
      const rate = kind === 'prop' ? 0.7 + ratio * 0.55 + th * 0.1 + boost * 0.1 : 0.78 + ratio * 0.42 + th * 0.16 + boost * 0.18;
      this.engineSrc.playbackRate.setTargetAtTime(rate, t, 0.35);
      this.engineGain.gain.setTargetAtTime(alive ? (0.07 + th * 0.15) * (0.55 + ratio * 0.45) + boost * 0.05 : 0, t, 0.18);
      this.engineFilter.frequency.setTargetAtTime(320 + ratio * 1100 + th * 420 + boost * 420, t, 0.25);
    }
    if (this.windGain && this.windFilter) {
      this.windGain.gain.setTargetAtTime(alive ? Math.pow(ratio, 2.1) * 0.075 + boost * 0.03 : 0, t, 0.3);
      this.windFilter.frequency.setTargetAtTime(280 + ratio * 650, t, 0.3);
    }
  }

  private ensureEngine(kind: PlaneKind) {
    const ctx = this.ctx;
    if (!ctx || !this.ready || !this.master) return;
    if (this.kind === kind && this.engineSrc) return;
    this.stopEngine();
    const buf = kind === 'prop' ? this.buffers.propLoop : this.buffers.jetLoop;
    if (!buf) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 700;
    filter.Q.value = 0.7;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const pan = ctx.createStereoPanner();
    pan.pan.value = 0;
    src.connect(filter);
    filter.connect(gain);
    gain.connect(pan);
    pan.connect(this.master);
    src.start(0, Math.random() * buf.duration);
    this.engineSrc = src;
    this.engineFilter = filter;
    this.engineGain = gain;
    this.kind = kind;
  }

  private stopEngine() {
    try {
      this.engineSrc?.stop();
      this.engineSrc?.disconnect();
      this.engineGain?.disconnect();
      this.engineFilter?.disconnect();
    } catch {}
    this.engineSrc = null;
    this.engineGain = null;
    this.engineFilter = null;
    this.kind = null;
  }

  alarm() {
    if (!this.ctx || !this.master) return;
    const ctx = this.ctx;
    for (let i = 0; i < 2; i++) {
      const t0 = ctx.currentTime + i * 0.14;
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'square';
      o.frequency.value = i === 0 ? 880 : 660;
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(0.03, t0 + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.1);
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
        s.gain.value = 0.3;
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
