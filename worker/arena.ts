import { PLANES, planeOf } from '../shared/planes';
import { terrainHeightAt } from '../shared/terrain';
import {
  MONEY_PER_ASSIST,
  MONEY_PER_KILL,
  XP_PER_ASSIST,
  XP_PER_KILL,
  STARTING_MONEY,
  levelFromXp,
} from '../shared/progression';
import {
  add,
  clamp,
  cross,
  dist,
  dot,
  hash01,
  norm,
  qConj,
  qForward,
  qLookDir,
  qRotate,
  rotateDirTowards,
  scale,
  sub,
  type Quat,
  type Vec3,
} from '../shared/math';
import {
  ZONE_MULT,
  addZoneDamage,
  classifyHit,
  clampHitLocal,
  emptySystems,
  type HitZone,
  type Systems,
} from '../shared/damage';
import type { Profile, RosterEntry, SnapshotEntry, WeatherKind } from '../shared/protocol';

const TICK_MS = 50;
const RESPAWN_MS = 4200;
const MAX_PLAYERS = 16;
const WORLD_RADIUS = 6500;
const BOT_NAMES = [
  'VULTURE',
  'MAVERICK',
  'ROOK',
  'KESTREL',
  'GHOST',
  'COBRA',
  'JACKAL',
  'ONYX',
  'TALON',
  'SHRIKE',
  'WRAITH',
  'VECTOR',
  'RAVEN',
  'FALCON',
  'SPECTRE',
  'NOMAD',
  'BOLT',
  'HORNET',
];
const BOT_PLANES = ['mustang', 'spitfire', 'zero', 'corsair', 'sabre', 'phantom', 'raptor', 'phantom', 'raptor'];
const BATTLE_SIZE = 12;
const WEATHER_MS = 300000;
const WEATHER_CYCLE: WeatherKind[] = ['clear', 'cloudy', 'rain', 'storm', 'rain', 'cloudy'];
const LIGHTNING_DAMAGE = 24;
const LIGHTNING_HIT_CHANCE = 0.06;
const MISSILE_MIN_RANGE = 250;
const MISSILE_MAX_RANGE = 1750;
const MISSILE_BOOST = 3.6;
const MISSILE_MAX_G = 7.5;
const MISSILE_DAMAGE = 78;
const MISSILE_RELOAD_MS = 20000;

interface BotState {
  dir: Vec3;
  bank: number;
  phase: number;
  fireCd: number;
  targetId: string;
  retargetAt: number;
  aimError: Vec3;
  aimErrorAt: number;
  breakUntil: number;
  breakDir: Vec3;
  breakReadyAt: number;
  /** 0..1 preference for hunting humans instead of other bots. */
  humanFocus: number;
  extendUntil: number;
  extendDir: Vec3;
  extendNext: number;
  speedBias: number;
  missileTarget: string;
  missileLockAt: number;
  missileCd: number;
}

interface Missile {
  id: string;
  ownerId: string;
  targetId: string;
  pos: Vec3;
  dir: Vec3;
  speed: number;
  burn: number;
  age: number;
  seeker: boolean;
}

const makeBotState = (q: Quat): BotState => ({
  dir: qForward(q),
  bank: 0,
  phase: Math.random() * Math.PI * 2,
  fireCd: 0,
  targetId: '',
  retargetAt: 0,
  aimError: [0, 0, 0],
  aimErrorAt: 0,
  breakUntil: 0,
  breakDir: [0, 0, 0],
  breakReadyAt: 0,
  humanFocus: Math.random() < 0.35 ? rnd(0.45, 0.85) : rnd(0.05, 0.3),
  extendUntil: 0,
  extendDir: [0, 0, -1],
  extendNext: rnd(4000, 9000),
  speedBias: rnd(0.72, 0.96),
  missileTarget: '',
  missileLockAt: 0,
  missileCd: rnd(8000, 18000),
});

interface Player {
  id: string;
  name: string;
  bot: boolean;
  plane: string;
  pos: Vec3;
  q: Quat;
  speed: number;
  throttle: number;
  hp: number;
  alive: boolean;
  kills: number;
  deaths: number;
  level: number;
  respawnAt: number;
  invulnUntil: number;
  /** True while the pilot has deliberately returned to the hangar. */
  inHangar: boolean;
  fireCd: number;
  lastStateAt: number;
  lastHit: Map<string, number>;
  dmgBy: Map<string, number>;
  systems: Systems;
  /** Pilot who destroyed the engine, credited when the glide ends in a crash. */
  disabledBy: string;
  missilesLeft: number;
  /** When an empty rack finishes reloading, or 0. */
  missileReloadAt: number;
  lockTarget: string;
  lockSince: number;
  lastLockSent: number;
  lockReason: string;
  lockReasonKey: string;
  lockReady: boolean;
  gLoad: number;
  lastMissileAt: number;
  botState?: BotState;
}

const sanitizeName = (raw: unknown): string => {
  const s = String(raw ?? '')
    .replace(/[^A-Za-z0-9 _-]/g, '')
    .trim()
    .slice(0, 14);
  return s.length >= 2 ? s : 'PILOT';
};

const rnd = (a: number, b: number) => a + Math.random() * (b - a);
const round1 = (n: number) => Math.round(n * 10) / 10;
const round3 = (n: number) => Math.round(n * 1000) / 1000;

export class Arena {
  private ctx: any;
  private env: any;
  private players = new Map<string, Player>();
  private profiles = new Map<string, Profile>();
  private sockets = new Set<WebSocket>();
  private pidOf = new Map<WebSocket, string>();
  private playerSocket = new Map<string, WebSocket>();
  private msgBudget = new Map<WebSocket, { tokens: number; last: number; strikes: number }>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastTick = 0;
  private weather: WeatherKind = 'clear';
  private weatherIndex = 0;
  private weatherUntil = 0;
  private nextLightningAt = 0;
  private botSeed = 0;
  private missileSeed = 0;
  private missiles = new Map<string, Missile>();

  constructor(ctx: any, env: any) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname !== '/ws') return new Response('sky-duel arena', { status: 200 });
    if ((req.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') {
      return new Response('expected websocket', { status: 426 });
    }
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    (server as any).accept();
    this.sockets.add(server);
    this.pidOf.set(server, '');
    this.ensureTimer();
    server.addEventListener('message', (ev: MessageEvent) => {
      this.onMessage(server, typeof ev.data === 'string' ? ev.data : '').catch((err) => {
        console.error('arena message error', err);
      });
    });
    server.addEventListener('close', () => this.leave(server));
    server.addEventListener('error', () => this.leave(server));
    this.send(server, { t: 'boot', now: Date.now() });
    return new Response(null, { status: 101, webSocket: client } as any);
  }

  // ---------------------------------------------------------------- sockets

  private send(ws: WebSocket, msg: unknown) {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      /* closed */
    }
  }

  private broadcast(msg: unknown, except?: WebSocket | string) {
    const data = JSON.stringify(msg);
    const exceptWs = typeof except === 'string' ? this.playerSocket.get(except) : except;
    for (const ws of this.sockets) {
      if (ws === exceptWs) continue;
      try {
        ws.send(data);
      } catch {
        /* ignore */
      }
    }
  }

  private sendYou(p: Player) {
    const prof = this.profiles.get(p.id);
    if (!prof) return;
    const ws = this.playerSocket.get(p.id);
    if (ws) this.send(ws, { t: 'you', you: prof });
  }

  private playerOf(ws: WebSocket): Player | undefined {
    const pid = this.pidOf.get(ws);
    return pid ? this.players.get(pid) : undefined;
  }

  private profileOf(p: Player): Profile | undefined {
    return p.bot ? undefined : this.profiles.get(p.id);
  }

  // ---------------------------------------------------------------- lifecycle

  private ensureTimer() {
    if (this.timer) return;
    this.lastTick = Date.now();
    this.balanceBots();
    if (!this.weatherUntil) this.rotateWeather(Date.now(), true);
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  private stopTimerIfEmpty() {
    if (this.sockets.size > 0) return;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    for (const [id, p] of this.players) if (p.bot) this.players.delete(id);
  }

  private leave(ws: WebSocket) {
    this.sockets.delete(ws);
    this.msgBudget.delete(ws);
    const pid = this.pidOf.get(ws) || '';
    this.pidOf.delete(ws);
    if (pid && this.playerSocket.get(pid) === ws) {
      this.playerSocket.delete(pid);
      const p = this.players.get(pid);
      if (p) {
        const prof = this.profiles.get(pid);
        if (prof) {
          prof.name = p.name;
          this.saveProfile(prof);
        }
        this.players.delete(pid);
      }
      this.broadcastRoster();
      this.balanceBots();
    }
    this.stopTimerIfEmpty();
  }

  // ---------------------------------------------------------------- profiles

  private async loadProfile(id: string, name: string, plane: string): Promise<Profile> {
    let prof = this.profiles.get(id);
    if (!prof) {
      prof = (await this.ctx.storage.get(`profile:${id}`)) as Profile | undefined;
      if (!prof) {
        prof = {
          id,
          name,
          xp: 0,
          money: STARTING_MONEY,
          owned: ['mustang'],
          plane: 'mustang',
          kills: 0,
          deaths: 0,
        };
      }
      prof.owned = Array.isArray(prof.owned) && prof.owned.length ? prof.owned.filter((x) => PLANES.some((p) => p.id === x)) : ['mustang'];
      if (!prof.owned.length) prof.owned = ['mustang'];
      this.profiles.set(id, prof);
    }
    prof.name = name;
    const chosen = planeOf(plane);
    if (!prof.owned.includes(chosen.id)) prof.plane = prof.owned.includes(prof.plane) ? prof.plane : prof.owned[0];
    return prof;
  }

  private saveProfile(prof: Profile) {
    void this.ctx.storage.put(`profile:${prof.id}`, prof);
  }

  private reward(p: Player, xp: number, money: number) {
    const prof = this.profileOf(p);
    if (!prof) return;
    const before = levelFromXp(prof.xp);
    prof.xp += xp;
    prof.money += money;
    const after = levelFromXp(prof.xp);
    p.level = after;
    this.saveProfile(prof);
    this.sendYou(p);
    if (after > before) {
      const unlocked = PLANES.filter((pl) => pl.level > before && pl.level <= after).map((pl) => pl.id);
      const ws = this.playerSocket.get(p.id);
      if (ws) this.send(ws, { t: 'levelup', level: after, unlocked });
    }
  }

  // ---------------------------------------------------------------- messages

  private async onMessage(ws: WebSocket, raw: string) {
    if (!raw || raw.length > 4096) return;
    const now = Date.now();
    let budget = this.msgBudget.get(ws);
    if (!budget) {
      budget = { tokens: 120, last: now, strikes: 0 };
      this.msgBudget.set(ws, budget);
    }
    budget.tokens = Math.min(120, budget.tokens + ((now - budget.last) / 1000) * 80);
    budget.last = now;
    if (budget.tokens < 1) {
      budget.strikes++;
      if (budget.strikes > 40) {
        this.send(ws, { t: 'notice', text: 'RATE LIMIT - connection closed.', key: 'notice.rateLimit' });
        try {
          ws.close(4008, 'rate limit');
        } catch {
          /* already closed */
        }
      }
      return;
    }
    budget.tokens -= 1;
    budget.strikes = Math.max(0, budget.strikes - 0.02);
    let m: any;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    if (!m || typeof m.t !== 'string') return;
    switch (m.t) {
      case 'hello':
        await this.onHello(ws, m);
        break;
      case 'state':
        this.onState(ws, m);
        break;
      case 'shot':
        this.onShot(ws, m);
        break;
      case 'lock':
        this.onLockRequest(ws, m);
        break;
      case 'missile':
        this.onMissile(ws, m);
        break;
      case 'hit':
        this.onHit(ws, m);
        break;
      case 'crash':
        this.onCrash(ws, m);
        break;
      case 'respawn':
        this.onRespawn(ws);
        break;
      case 'hangar':
        this.onHangar(ws);
        break;
      case 'reset':
        this.onResetProgress(ws);
        break;
      case 'buy':
        await this.onBuy(ws, m);
        break;
      case 'select':
        this.onSelect(ws, m);
        break;
      case 'ping':
        this.send(ws, { t: 'pong', ts: Number(m.ts) || 0 });
        break;
    }
  }

  private async onHello(ws: WebSocket, m: any) {
    if (this.pidOf.get(ws)) return;
    const id = String(m.id || '');
    if (!/^[A-Za-z0-9_-]{6,40}$/.test(id)) {
      this.send(ws, { t: 'notice', text: 'Invalid pilot id.', key: 'notice.invalidPilot' });
      try {
        ws.close(4001, 'bad id');
      } catch {}
      return;
    }
    const existing = this.playerSocket.get(id);
    if (existing && existing !== ws) {
      this.send(existing, { t: 'notice', text: 'Session resumed elsewhere.', key: 'notice.sessionResumed' });
      this.pidOf.set(existing, '');
      try {
        existing.close(4002, 'replaced');
      } catch {}
      this.sockets.delete(existing);
      this.players.delete(id);
    }
    const humans = [...this.players.values()].filter((p) => !p.bot).length;
    if (humans >= MAX_PLAYERS) {
      this.send(ws, { t: 'notice', text: 'Arena is full. Try again shortly.', key: 'notice.arenaFull' });
      try {
        ws.close(4003, 'arena full');
      } catch {}
      return;
    }
    const name = sanitizeName(m.name);
    const prof = await this.loadProfile(id, name, String(m.plane || 'mustang'));
    const now = Date.now();
    const p: Player = {
      id,
      name,
      bot: false,
      plane: prof.plane,
      pos: [0, 500, 0],
      q: qLookDir([0, 0, -1]),
      speed: 120,
      throttle: 0.75,
      hp: 100,
      alive: true,
      kills: prof.kills,
      deaths: prof.deaths,
      level: levelFromXp(prof.xp),
      respawnAt: 0,
      invulnUntil: 0,
      inHangar: false,
      fireCd: 0,
      lastStateAt: 0,
      lastHit: new Map(),
      dmgBy: new Map(),
      systems: emptySystems(),
      disabledBy: '',
      missilesLeft: 0,
      missileReloadAt: 0,
      lockTarget: '',
      lockSince: 0,
      lastLockSent: 0,
      lockReason: '',
      lockReasonKey: '',
      lockReady: false,
      gLoad: 0,
      lastMissileAt: 0,
    };
    this.spawn(p, now);
    this.players.set(id, p);
    this.pidOf.set(ws, id);
    this.playerSocket.set(id, ws);
    this.balanceBots();
    this.send(ws, {
      t: 'welcome',
      id,
      you: prof,
      roster: this.roster(),
      self: { p: p.pos, q: p.q, plane: p.plane },
    });
    this.send(ws, { t: 'weather', kind: this.weather, until: this.weatherUntil });
    this.broadcastRoster();
    this.ensureTimer();
  }

  private onState(ws: WebSocket, m: any) {
    const p = this.playerOf(ws);
    if (!p || !p.alive) return;
    const now = Date.now();
    if (now - p.lastStateAt < 35) return;
    p.lastStateAt = now;
    const pos = m.p;
    if (!Array.isArray(pos) || pos.length !== 3) return;
    const x = Number(pos[0]);
    const y = Number(pos[1]);
    const z = Number(pos[2]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    const d = Math.hypot(x, y, z);
    const k = d > WORLD_RADIUS ? WORLD_RADIUS / d : 1;
    p.pos = [x * k, clamp(y, -10, 2600), z * k];
    const ground = terrainHeightAt(p.pos[0], p.pos[2]);
    if (ground > 0.5 && p.pos[1] < ground + 1) {
      this.kill(p, null, 'terrain', now);
      return;
    }
    const q = m.q;
    if (Array.isArray(q) && q.length === 4) {
      const qq: Quat = [Number(q[0]), Number(q[1]), Number(q[2]), Number(q[3])];
      if (qq.every((n) => Number.isFinite(n))) {
        const l = Math.hypot(qq[0], qq[1], qq[2], qq[3]) || 1;
        p.q = [qq[0] / l, qq[1] / l, qq[2] / l, qq[3] / l];
      }
    }
    p.speed = clamp(Number(m.s) || 0, 0, planeOf(p.plane).speed * 1.6);
    p.throttle = clamp(Number(m.th) || 0, 0, 1);
    p.gLoad = clamp(Number(m.g) || 0, 0, 20);
  }

  private onShot(ws: WebSocket, m: any) {
    const p = this.playerOf(ws);
    if (!p || !p.alive) return;
    const now = Date.now();
    const spec = planeOf(p.plane);
    if (now < p.fireCd) return;
    p.fireCd = now + (1000 / spec.fireRate) * 0.7;
    const pos: Vec3 = [Number(m.p?.[0]) || 0, Number(m.p?.[1]) || 0, Number(m.p?.[2]) || 0];
    const dir: Vec3 = norm([Number(m.d?.[0]) || 0, Number(m.d?.[1]) || 0, Number(m.d?.[2]) || -1]);
    const n = clamp(Math.round(Number(m.n) || 1), 1, 6);
    this.broadcast({ t: 'shot', id: p.id, p: pos, d: dir, s: p.speed, n }, ws);
  }

  private lockCheck(p: Player, target: Player, now: number) {
    const spec = planeOf(p.plane);
    if (spec.missiles <= 0) return { ok: false, reason: 'NO MISSILES', reasonKey: 'lock.noMissiles', lockTime: 0, d: 0 };
    if (p.missilesLeft <= 0) return { ok: false, reason: 'MISSILE RACKS EMPTY', reasonKey: 'lock.empty', lockTime: 0, d: 0 };
    const to = norm(sub(target.pos, p.pos));
    const d = dist(target.pos, p.pos);
    if (dot(qForward(p.q), to) < 0.55) return { ok: false, reason: 'TARGET OUT OF SEEKER CONE', reasonKey: 'lock.cone', lockTime: 0, d };
    if (d < 140 || d > MISSILE_MAX_RANGE) return { ok: false, reason: 'OUT OF LOCK RANGE', reasonKey: 'lock.range', lockTime: 0, d };
    const rear = dot(qForward(target.q), to) > 0.15;
    if (!spec.allAspectMissiles && !rear) return { ok: false, reason: 'REAR ASPECT ONLY', reasonKey: 'lock.rear', lockTime: 0, d };
    const lockTime = rear ? 1.2 : spec.allAspectMissiles ? 3.2 : 2.4;
    void now;
    return { ok: true, reason: '', reasonKey: '', lockTime, d };
  }

  private sendLock(p: Player) {
    if (p.bot) return;
    const ws = this.playerSocket.get(p.id);
    if (!ws) return;
    const now = Date.now();
    const reload = p.missileReloadAt
      ? clamp(1 - (p.missileReloadAt - now) / MISSILE_RELOAD_MS, 0, 1)
      : 0;
    const target = p.lockTarget ? this.players.get(p.lockTarget) : null;
    const spec = planeOf(p.plane);
    if (!target || !target.alive || spec.missiles <= 0) {
      p.lockTarget = '';
      p.lockSince = 0;
      p.lockReady = false;
      this.send(ws, { t: 'lock', target: null, pct: 0, ready: false, ammo: p.missilesLeft, reload, reason: p.lockReason, reasonKey: p.lockReasonKey });
      p.lockReason = '';
      p.lockReasonKey = '';
      return;
    }
    const check = this.lockCheck(p, target, Date.now());
    if (!check.ok) {
      p.lockTarget = '';
      p.lockSince = 0;
      p.lockReady = false;
      p.lockReason = check.reason;
      p.lockReasonKey = check.reasonKey;
      this.send(ws, { t: 'lock', target: null, pct: 0, ready: false, ammo: p.missilesLeft, reload, reason: p.lockReason, reasonKey: p.lockReasonKey });
      p.lockReason = '';
      p.lockReasonKey = '';
      return;
    }
    const pct = clamp((Date.now() - p.lockSince) / Math.max(0.1, check.lockTime), 0, 1);
    p.lockReady = pct >= 1;
    this.send(ws, {
      t: 'lock',
      target: target.id,
      pct,
      ready: p.lockReady,
      ammo: p.missilesLeft,
      reload,
      reason: '',
      reasonKey: '',
      lockTime: check.lockTime,
    });
    const targetWs = this.playerSocket.get(target.id);
    if (targetWs) {
      this.send(targetWs, {
        t: 'warn',
        from: p.id,
        pct,
        ready: p.lockReady,
        lockTime: check.lockTime,
      });
    }
  }

  private onLockRequest(ws: WebSocket, m: any) {
    const p = this.playerOf(ws);
    if (!p || !p.alive) return;
    const target = this.players.get(String(m.target || ''));
    if (!target || !target.alive || target.id === p.id) {
      p.lockTarget = '';
      p.lockSince = 0;
      p.lockReason = '';
      p.lockReasonKey = '';
      this.sendLock(p);
      return;
    }
    const check = this.lockCheck(p, target, Date.now());
    if (!check.ok) {
      p.lockTarget = '';
      p.lockSince = 0;
      p.lockReason = check.reason;
      p.lockReasonKey = check.reasonKey;
      this.sendLock(p);
      return;
    }
    if (p.lockTarget !== target.id) {
      p.lockTarget = target.id;
      p.lockSince = Date.now();
      p.lockReason = '';
      p.lockReasonKey = '';
      p.lockReady = false;
    }
    this.sendLock(p);
  }

  private onMissile(ws: WebSocket, m: any) {
    const p = this.playerOf(ws);
    if (!p || !p.alive) return;
    const now = Date.now();
    const spec = planeOf(p.plane);
    if (spec.missiles <= 0) return;
    if (p.missilesLeft <= 0) {
      this.send(ws, { t: 'notice', text: 'MISSILE RACKS EMPTY', key: 'notice.racksEmpty' });
      return;
    }
    if (now - p.lastMissileAt < 700) return;
    const target = this.players.get(String(m.target || ''));
    if (!target || !target.alive || p.lockTarget !== target.id) {
      this.send(ws, { t: 'notice', text: 'NO MISSILE LOCK', key: 'toast.noLock' });
      return;
    }
    const check = this.lockCheck(p, target, now);
    if (!check.ok || !p.lockReady) {
      this.send(ws, {
        t: 'notice',
        text: `LOCK NOT READY${check.reason ? ` - ${check.reason}` : ''}`,
        key: 'notice.lockNotReady',
        reasonKey: check.reasonKey,
      });
      return;
    }

    const tooClose = check.d < MISSILE_MIN_RANGE;
    const overG = p.gLoad > MISSILE_MAX_G;
    const dud = tooClose || overG;
    const fwd = qForward(p.q);
    const dir: Vec3 = overG
      ? norm([Math.random() - 0.5, -0.4 - Math.random() * 0.4, Math.random() - 0.5])
      : fwd;
    const pos = add(p.pos, qRotate(p.q, [0, -0.4, 4]));
    const missile: Missile = {
      id: `msl-${++this.missileSeed}`,
      ownerId: p.id,
      targetId: target.id,
      pos,
      dir,
      speed: dud ? 45 : p.speed + 80,
      burn: dud ? 0 : MISSILE_BOOST,
      age: 0,
      seeker: !dud,
    };
    this.missiles.set(missile.id, missile);
    p.missilesLeft--;
    p.lastMissileAt = now;
    if (p.missilesLeft <= 0) p.missileReloadAt = now + MISSILE_RELOAD_MS;
    p.lockTarget = '';
    p.lockSince = 0;
    p.lockReady = false;
    this.sendLock(p);
    this.broadcast({ t: 'msl', id: missile.id, o: p.id, target: target.id, p: pos, d: dir, s: missile.speed, burn: missile.burn, seeker: missile.seeker });
    if (!dud) {
      const targetWs = this.playerSocket.get(target.id);
      if (targetWs) {
        this.send(targetWs, {
          t: 'warn',
          from: p.id,
          pct: 1,
          ready: true,
          lockTime: 0,
          missile: true,
        });
      }
    }
    this.send(ws, {
      t: 'notice',
      text: overG
        ? 'OVER-G LAUNCH - MISSILE RIPPED OFF THE RAIL'
        : tooClose
          ? 'TOO CLOSE - MISSILE DID NOT ARM'
          : 'FOX TWO - MISSILE AWAY',
      key: overG ? 'notice.overG' : tooClose ? 'notice.tooClose' : 'notice.foxTwo',
    });
  }

  private endMissile(m: Missile, hit: string | null, water = false) {
    this.missiles.delete(m.id);
    this.broadcast({ t: 'mslend', id: m.id, p: m.pos, hit, water });
  }

  private tickMissiles(now: number, dt: number) {
    for (const m of [...this.missiles.values()]) {
      m.age += dt;
      m.burn = Math.max(0, m.burn - dt);
      if (m.burn > 0) {
        m.speed = Math.min(920, m.speed + 270 * dt);
      } else {
        m.speed = Math.max(0, m.speed - (16 + m.speed * 0.032) * dt);
      }
      const target = this.players.get(m.targetId);
      if (m.seeker && m.age > 0.35 && target && target.alive) {
        const targetVel = scale(qForward(target.q), target.speed);
        const d = dist(target.pos, m.pos);
        const tgo = clamp(d / Math.max(140, m.speed), 0, 2.4);
        const aim = add(target.pos, scale(targetVel, tgo));
        const desired = norm(sub(aim, m.pos));
        const angle = Math.acos(clamp(dot(m.dir, desired), -1, 1));
        const maxTurn = Math.min(2.7, 343 / Math.max(95, m.speed));
        const step = Math.min(angle, maxTurn * dt);
        m.dir = rotateDirTowards(m.dir, desired, step);
        // Hard turns trade airspeed for lateral acceleration.
        m.speed = Math.max(0, m.speed - m.speed * step * 0.52);
      }
      if (m.speed < 95) {
        m.dir = norm([m.dir[0], m.dir[1] - dt * 1.4, m.dir[2]]);
      }
      m.pos = add(m.pos, scale(m.dir, m.speed * dt));

      if (m.pos[1] < 1) {
        this.endMissile(m, null, true);
        continue;
      }
      if (terrainHeightAt(m.pos[0], m.pos[2]) > m.pos[1]) {
        this.endMissile(m, null);
        continue;
      }
      if (m.seeker && target && target.alive && dist(m.pos, target.pos) < 30) {
        const owner = this.players.get(m.ownerId) ?? null;
        const local = qRotate(qConj(target.q), sub(m.pos, target.pos));
        const zone = classifyHit(local, planeOf(target.plane).model.kind);
        this.damage(target, MISSILE_DAMAGE, owner, now, zone, m.pos, 'missile');
        this.endMissile(m, target.id);
        continue;
      }
      if (m.age > 14 || m.speed < 18) {
        this.endMissile(m, null);
        continue;
      }
      this.broadcast({
        t: 'msl',
        id: m.id,
        o: m.ownerId,
        target: m.targetId,
        p: m.pos,
        d: m.dir,
        s: m.speed,
        burn: m.burn,
        seeker: m.seeker,
      });
    }
  }

  private onHit(ws: WebSocket, m: any) {
    const p = this.playerOf(ws);
    if (!p || !p.alive) return;
    const target = this.players.get(String(m.target || ''));
    if (!target || !target.alive || target.id === p.id) return;
    const now = Date.now();
    if (now - (p.lastHit.get(target.id) || 0) < 45) return;
    p.lastHit.set(target.id, now);
    const d = dist(p.pos, target.pos);
    if (d > 1050) return;
    const to = norm(sub(target.pos, p.pos));
    if (dot(qForward(p.q), to) < 0.68) return;

    let local: Vec3 = [0, 0, 0];
    const candidate = m.local;
    if (Array.isArray(candidate) && candidate.length === 3) {
      const pp: Vec3 = [Number(candidate[0]), Number(candidate[1]), Number(candidate[2])];
      if (pp.every((n) => Number.isFinite(n)) && Math.hypot(pp[0], pp[1], pp[2]) < 14) local = pp;
    }
    local = clampHitLocal(local);
    const zone = classifyHit(local, planeOf(target.plane).model.kind);
    const point = add(target.pos, qRotate(target.q, local));
    const spec = planeOf(p.plane);
    const base = clamp(Number(m.dmg) || spec.dmg, 1, spec.dmg * 1.25);
    this.damage(target, base, p, now, zone, point);
  }

  private onCrash(ws: WebSocket, m?: any) {
    const p = this.playerOf(ws);
    if (!p || !p.alive) return;
    this.kill(p, this.engineKiller(p), m?.terrain ? 'terrain' : 'crash', Date.now());
  }

  /** Who disabled this aircraft's engine, if anyone. */
  private engineKiller(p: Player): Player | null {
    if (!p.disabledBy) return null;
    return this.players.get(p.disabledBy) ?? null;
  }

  private onRespawn(ws: WebSocket) {
    const p = this.playerOf(ws);
    if (!p || p.alive) return;
    const now = Date.now();
    if (now < p.respawnAt) return;
    this.spawn(p, now);
  }

  private onHangar(ws: WebSocket) {
    const p = this.playerOf(ws);
    if (!p) return;
    const now = Date.now();
    if (p.alive) {
      // Leaving combat for the hangar is a forfeit, not a free repair. Credit
      // the pilot who did the most damage before the aircraft is withdrawn.
      let topId = '';
      let topDamage = 0;
      for (const [id, damage] of p.dmgBy) {
        if (id !== p.id && damage > topDamage) {
          topDamage = damage;
          topId = id;
        }
      }
      let killer = topId ? this.players.get(topId) ?? null : null;
      if (!killer) {
        // If a missile is already in flight at the forfeiting aircraft, credit
        // the shooter rather than letting the target dodge the kill entirely.
        for (const missile of this.missiles.values()) {
          if (missile.targetId !== p.id || !missile.seeker) continue;
          const owner = this.players.get(missile.ownerId);
          if (owner && owner.alive) {
            killer = owner;
            break;
          }
        }
      }
      this.kill(p, killer, 'hangar', now);
    }
    p.inHangar = true;
    p.hp = 0;
    p.speed = 0;
    p.dmgBy.clear();
    p.lastHit.clear();
    p.systems = emptySystems();
    p.lockTarget = '';
    p.lockSince = 0;
    p.lockReady = false;
    this.broadcast({ t: 'sys', id: p.id, sys: p.systems });
    this.broadcastRoster();
  }

  private onResetProgress(ws: WebSocket) {
    const p = this.playerOf(ws);
    if (!p || p.bot) return;
    const prof = this.profileOf(p);
    if (!prof) return;
    prof.xp = 0;
    prof.money = STARTING_MONEY;
    prof.owned = ['mustang'];
    prof.plane = 'mustang';
    prof.kills = 0;
    prof.deaths = 0;
    p.kills = 0;
    p.deaths = 0;
    p.level = 1;
    p.plane = 'mustang';
    this.saveProfile(prof);
    this.sendYou(p);
    this.spawn(p, Date.now());
    this.send(ws, { t: 'notice', text: 'Progress reset. Back to the P-51 Mustang.', key: 'notice.reset' });
    this.broadcastRoster();
  }

  private async onBuy(ws: WebSocket, m: any) {
    const p = this.playerOf(ws);
    if (!p) return;
    const prof = this.profileOf(p);
    if (!prof) return;
    const spec = planeOf(String(m.plane || ''));
    const fail = (error: string) => this.send(ws, { t: 'buy', ok: false, plane: spec.id, error });
    if (!spec || spec.id !== String(m.plane)) return fail('Unknown aircraft.');
    if (prof.owned.includes(spec.id)) return fail('Already in your hangar.');
    const level = levelFromXp(prof.xp);
    if (level < spec.level) return fail(`Requires level ${spec.level}.`);
    if (prof.money < spec.price) return fail('Not enough credits.');
    prof.money -= spec.price;
    prof.owned.push(spec.id);
    prof.plane = spec.id;
    p.plane = spec.id;
    p.level = level;
    this.saveProfile(prof);
    this.send(ws, { t: 'buy', ok: true, plane: spec.id });
    this.sendYou(p);
    this.send(ws, {
      t: 'notice',
      text: `${spec.name} added to your hangar.`,
      key: 'notice.planeAdded',
      vars: { plane: spec.name },
    });
  }

  private onSelect(ws: WebSocket, m: any) {
    const p = this.playerOf(ws);
    if (!p) return;
    const prof = this.profileOf(p);
    if (!prof) return;
    const spec = planeOf(String(m.plane || ''));
    if (!prof.owned.includes(spec.id)) return;
    prof.plane = spec.id;
    p.plane = spec.id;
    this.saveProfile(prof);
    this.sendYou(p);
    this.send(ws, {
      t: 'notice',
      text: `${spec.name} selected. It will launch on your next sortie.`,
      key: 'notice.planeSelected',
      vars: { plane: spec.name },
    });
  }

  // ---------------------------------------------------------------- combat

  private damage(
    target: Player,
    amount: number,
    by: Player | null,
    now: number,
    zone: HitZone = 'fuselage',
    point?: Vec3,
    reason: 'shot' | 'missile' | 'lightning' = 'shot',
  ) {
    if (!target.alive) return;
    if (now < target.invulnUntil) return;
    const spec = planeOf(target.plane);
    const dealt = zone === 'pilot' ? target.hp + 1 : amount * ZONE_MULT[zone];
    target.hp -= dealt;
    if (by && by.id !== target.id) {
      target.dmgBy.set(by.id, (target.dmgBy.get(by.id) || 0) + dealt);
    }
    if (zone !== 'fuselage' && zone !== 'pilot') {
      const local = point ? qRotate(qConj(target.q), sub(point, target.pos)) : ([0, 0, 0] as Vec3);
      const beforeEngine = target.systems.engine;
      const next = addZoneDamage(target.systems, zone, local[0]);
      if (next.engine >= 3 && beforeEngine < 3 && by && by.id !== target.id) {
        // Remember who took the engine out: the eventual crash is their kill.
        target.disabledBy = by.id;
      }
      target.systems = next;
      this.broadcast({ t: 'sys', id: target.id, sys: next });
    }
    const impact: Vec3 = point ? [...point] : [...target.pos];
    this.broadcast({ t: 'dmg', id: target.id, hp: Math.max(0, Math.round(target.hp)), by: by ? by.id : null, zone, p: impact });
    if (target.hp <= 0) {
      this.kill(target, by, zone === 'pilot' ? 'pilot' : reason, now, zone);
    } else if (zone === 'wing' && Math.max(target.systems.wingL, target.systems.wingR) >= 3) {
      // A missing wing is not a handling penalty: the airframe is done.
      this.kill(target, by, 'wing', now, zone);
    }
    void spec;
  }

  private kill(victim: Player, killer: Player | null, reason: string, now: number, zone?: HitZone) {
    if (!victim.alive) return;
    victim.alive = false;
    victim.hp = 0;
    victim.deaths++;
    victim.respawnAt = now + (victim.bot ? 6500 : RESPAWN_MS);
    victim.inHangar = false;
    const victimPos: Vec3 = [...victim.pos];
    victim.lastHit.clear();
    victim.dmgBy.delete(victim.id);
    victim.systems = emptySystems();
    victim.lockTarget = '';
    victim.lockSince = 0;
    victim.lockReady = false;

    const vprof = this.profileOf(victim);
    if (vprof) {
      vprof.deaths++;
      this.saveProfile(vprof);
      this.sendYou(victim);
    }

    if (killer && killer.alive && killer.id !== victim.id) {
      killer.kills++;
      const kprof = this.profileOf(killer);
      if (kprof) kprof.kills++;
      this.reward(killer, XP_PER_KILL, MONEY_PER_KILL);
      for (const [pid, dmg] of victim.dmgBy) {
        if (pid === killer.id || dmg < 15) continue;
        const assistant = this.players.get(pid);
        if (assistant) this.reward(assistant, XP_PER_ASSIST, MONEY_PER_ASSIST);
      }
    }
    victim.dmgBy.clear();

    this.broadcast({
      t: 'kill',
      killer: killer ? killer.id : null,
      victim: victim.id,
      killerName: killer ? killer.name : '',
      victimName: victim.name,
      victimPlane: victim.plane,
      pos: victimPos,
      reason,
      zone,
    });
    this.broadcastRoster();
  }

  // ---------------------------------------------------------------- spawning

  private randomSpawn(altMin = 320, altMax = 720): { pos: Vec3; q: Quat } {
    const ang = Math.random() * Math.PI * 2;
    const radius = 500 + Math.random() * 1100;
    const pos: Vec3 = [Math.cos(ang) * radius, altMin + Math.random() * (altMax - altMin), Math.sin(ang) * radius];
    const toCenter = norm(sub([0, 460, 0], pos));
    return { pos, q: qLookDir(toCenter) };
  }

  private spawn(p: Player, now: number) {
    const prof = this.profileOf(p);
    if (prof) p.plane = prof.owned.includes(prof.plane) ? prof.plane : prof.owned[0];
    const spec = planeOf(p.plane);
    const { pos, q } = this.randomSpawn();
    p.pos = pos;
    p.q = q;
    p.speed = spec.speed * 0.7;
    p.throttle = 0.75;
    p.hp = spec.hp;
    p.alive = true;
    p.respawnAt = 0;
    p.inHangar = false;
    p.invulnUntil = p.bot ? 0 : now + 2200;
    p.fireCd = 0;
    p.systems = emptySystems();
    p.disabledBy = '';
    p.lastHit.clear();
    p.dmgBy.clear();
    p.missilesLeft = spec.missiles;
    p.missileReloadAt = 0;
    p.lockTarget = '';
    p.lockSince = 0;
    p.lockReason = '';
    p.lockReasonKey = '';
    p.lockReady = false;
    p.gLoad = 0;
    p.lastMissileAt = 0;
    if (p.bot) {
      p.botState = makeBotState(q);
    }
    this.broadcast({ t: 'sys', id: p.id, sys: p.systems });
    const ws = this.playerSocket.get(p.id);
    if (ws) this.send(ws, { t: 'spawn', p: p.pos, q: p.q, plane: p.plane });
  }

  private roster(): RosterEntry[] {
    const out: RosterEntry[] = [];
    for (const p of this.players.values()) {
      out.push({
        id: p.id,
        name: p.name,
        bot: p.bot,
        plane: p.plane,
        level: p.bot ? Math.max(1, PLANES.findIndex((x) => x.id === p.plane) + 1) * 3 : p.level,
        kills: p.kills,
        deaths: p.deaths,
      });
    }
    return out;
  }

  private broadcastRoster() {
    this.broadcast({ t: 'roster', players: this.roster() });
  }

  // ---------------------------------------------------------------- bots

  private balanceBots() {
    const humans = [...this.players.values()].filter((p) => !p.bot).length;
    // Keep a full battle in the air: one human still gets eleven wingmen and
    // opponents, and the bots leave as more humans join.
    const desired = clamp(BATTLE_SIZE - humans, 0, BATTLE_SIZE);
    const bots = [...this.players.values()].filter((p) => p.bot);
    if (bots.length > desired) {
      for (let i = desired; i < bots.length; i++) this.players.delete(bots[i].id);
      this.broadcastRoster();
    }
    let toAdd = desired - Math.min(bots.length, desired);
    while (toAdd-- > 0) this.addBot();
  }

  private addBot() {
    const id = `bot-${++this.botSeed}-${Math.random().toString(36).slice(2, 6)}`;
    const used = new Set([...this.players.values()].map((p) => p.name));
    const pool = BOT_NAMES.filter((n) => !used.has(n));
    const name = (pool.length ? pool : BOT_NAMES)[Math.floor(Math.random() * (pool.length || BOT_NAMES.length))];
    const plane = BOT_PLANES[Math.floor(Math.random() * BOT_PLANES.length)];
    const spec = planeOf(plane);
    const { pos, q } = this.randomSpawn();
    const p: Player = {
      id,
      name,
      bot: true,
      plane,
      pos,
      q,
      speed: spec.speed * 0.7,
      throttle: 0.75,
      hp: spec.hp,
      alive: true,
      kills: 0,
      deaths: 0,
      level: 5,
      respawnAt: 0,
      invulnUntil: 0,
      inHangar: false,
      fireCd: 0,
      lastStateAt: 0,
      lastHit: new Map(),
      dmgBy: new Map(),
      systems: emptySystems(),
      disabledBy: '',
      missilesLeft: spec.missiles,
      missileReloadAt: 0,
      lockTarget: '',
      lockSince: 0,
      lastLockSent: 0,
      lockReason: '',
      lockReasonKey: '',
      lockReady: false,
      gLoad: 0,
      lastMissileAt: 0,
      botState: makeBotState(q),
    };
    this.players.set(id, p);
    this.broadcastRoster();
  }

  private pickBotTarget(p: Player, now: number): Player | null {
    const bs = p.botState!;
    if (bs.targetId && now < bs.retargetAt) {
      const current = this.players.get(bs.targetId);
      if (current && current.alive && dist(current.pos, p.pos) < 2600) return current;
    }
    bs.retargetAt = now + rnd(1800, 3600);
    let best: Player | null = null;
    let bestScore = Infinity;
    for (const q of this.players.values()) {
      if (q.id === p.id || !q.alive) continue;
      const d = dist(q.pos, p.pos);
      if (d > 2600) continue;
      let crowd = 0;
      for (const b of this.players.values()) {
        if (b.bot && b.id !== p.id && b.botState?.targetId === q.id) crowd++;
      }
      // Each bot has its own hunger for human targets. The crowd penalty spreads
      // the pack across the battle so the player is not permanently 1v8.
      const humanPenalty = q.bot ? 0 : (1 - bs.humanFocus) * 1500;
      const crowdPenalty = crowd * (q.bot ? 850 : 1200);
      const score = d + humanPenalty + crowdPenalty + Math.random() * 500;
      if (score < bestScore) {
        bestScore = score;
        best = q;
      }
    }
    bs.targetId = best ? best.id : '';
    return best;
  }

  private zoneOffset(target: Player, zone: HitZone): Vec3 {
    const kind = planeOf(target.plane).model.kind;
    switch (zone) {
      case 'wing':
        return [Math.random() < 0.5 ? -3.1 : 3.1, 0.1, 0];
      case 'engine':
        return kind === 'jet' ? [0, 0.15, 3.6] : [0, 0, -3.9];
      case 'tail':
        return [0, 0.7, 3.4];
      case 'pilot':
        return [0, 0.65, -1.0];
      default:
        return [(Math.random() - 0.5) * 1.2, 0, 0.6];
    }
  }

  private botFire(target: Player, p: Player, spec: ReturnType<typeof planeOf>, now: number) {
    const zoneRoll = Math.random();
    let zone: HitZone = 'fuselage';
    if (zoneRoll < 0.16) zone = 'wing';
    else if (zoneRoll < 0.25) zone = 'engine';
    else if (zoneRoll < 0.31) zone = 'tail';
    // Bots deliberately never land cockpit kills; only players snipe pilots.
    const local = this.zoneOffset(target, zone);
    const point = add(target.pos, qRotate(target.q, local));
    this.broadcast({ t: 'shot', id: p.id, p: p.pos, d: qForward(p.q), s: p.speed, n: Math.min(6, spec.guns) });
    if (Math.random() < 0.3) {
      this.damage(target, spec.dmg * spec.fireRate * 0.055, p, now, zone, point);
    }
  }

  private tickBot(p: Player, now: number, dt: number) {
    const spec = planeOf(p.plane);
    const bs = p.botState!;
    const deadStick = p.systems.engine >= 3;
    const target = this.pickBotTarget(p, now);

    // Occasionally extend straight and level. This gives a pursuing pilot a
    // real rear-aspect window instead of an endlessly turning target.
    if (now > bs.extendUntil && now > bs.extendNext) {
      bs.extendNext = now + rnd(6500, 14000);
      if (Math.random() < 0.45) {
        bs.extendUntil = now + rnd(900, 2200);
        bs.extendDir = norm([bs.dir[0], 0.04 + Math.random() * 0.12, bs.dir[2]]);
      }
    }

    let desired: Vec3;
    if (now < bs.extendUntil) {
      desired = bs.extendDir;
    } else if (target) {
      const d = dist(target.pos, p.pos);
      // Lead the target, then intentionally smear the aim so fights feel fair.
      const lead = Math.min(1.2, d / spec.bulletSpeed) * target.speed * 0.75;
      if (now > bs.aimErrorAt) {
        bs.aimErrorAt = now + rnd(1300, 2400);
        const mag = rnd(14, 52);
        bs.aimError = [rnd(-mag, mag), rnd(-mag * 0.5, mag * 0.5), rnd(-mag, mag)];
      }
      const aim = add(add(target.pos, scale(qForward(target.q), lead)), bs.aimError);
      desired = norm(sub(aim, p.pos));
      if (p.pos[1] < 160) desired = norm([desired[0], Math.max(desired[1], 0.32), desired[2]]);
      if (dist(p.pos, [0, 0, 0]) > 5200) desired = norm(sub([0, 480, 0], p.pos));
    } else {
      const ang = (now / 1000) * 0.26 + bs.phase;
      desired = norm(sub([Math.cos(ang) * 1100, 470 + Math.sin(ang * 1.7) * 140, Math.sin(ang) * 1100], p.pos));
    }

    // Under attack from behind, sometimes run straight or break. The random
    // choice and cooldown keep the behaviour readable and far from perfect.
    if (target && now > bs.breakReadyAt) {
      const d = dist(target.pos, p.pos);
      if (d < 430) {
        const toTarget = norm(sub(target.pos, p.pos));
        if (dot(qForward(p.q), toTarget) < -0.1) {
          bs.breakReadyAt = now + rnd(2800, 5600);
          if (Math.random() < 0.5) {
            bs.extendUntil = now + rnd(900, 1800);
            bs.extendDir = norm([bs.dir[0] + rnd(-0.1, 0.1), 0.05, bs.dir[2] + rnd(-0.1, 0.1)]);
          } else {
            bs.breakUntil = now + rnd(900, 1500);
            const side = Math.random() < 0.5 ? -1 : 1;
            bs.breakDir = norm([
              cross(qForward(p.q), [0, 1, 0])[0] * side,
              -0.3,
              cross(qForward(p.q), [0, 1, 0])[2] * side,
            ]);
          }
        }
      }
    }
    if (now < bs.breakUntil) desired = bs.breakDir;

    // Terrain look-ahead: climb over land instead of flying through it.
    const ahead = add(p.pos, scale(desired, 420));
    const groundAhead = terrainHeightAt(ahead[0], ahead[2]);
    const groundHere = terrainHeightAt(p.pos[0], p.pos[2]);
    if (!deadStick && (groundAhead > p.pos[1] - 90 || groundHere > p.pos[1] - 90)) {
      desired = norm([desired[0] * 0.55, 0.95, desired[2] * 0.55]);
      bs.breakUntil = 0;
    }
    // Engine out: the bot is a glider. Nose down and let it run out of sky.
    if (deadStick) desired = norm([desired[0], Math.min(desired[1], -0.16), desired[2]]);

    // Slow, readable turn rate so a player can outfly them.
    const turn = spec.turn * 0.42 * dt;
    const newDir = rotateDirTowards(bs.dir, desired, turn);
    const c = cross(bs.dir, newDir);
    const bankTarget = clamp(c[1] * 24, -1.0, 1.0);
    bs.bank += (bankTarget - bs.bank) * Math.min(1, dt * 4);
    bs.dir = newDir;
    p.q = qLookDir(newDir, bs.bank);
    const targetSpeed = deadStick
      ? 55
      : spec.speed * (now < bs.breakUntil ? 0.98 : now < bs.extendUntil ? 0.96 : bs.speedBias);
    p.speed += (targetSpeed - p.speed) * Math.min(1, dt * (deadStick ? 0.35 : 1.1));
    p.pos = add(p.pos, scale(newDir, p.speed * dt));
    if (p.pos[1] < 80 && !deadStick) {
      p.pos[1] = 80;
      bs.dir = norm([bs.dir[0], 0.28, bs.dir[2]]);
    }

    if (target && now >= bs.extendUntil) {
      const d = dist(target.pos, p.pos);
      const to = norm(sub(target.pos, p.pos));
      if (d < 640 && now >= bs.fireCd && dot(newDir, to) > 0.965) {
        bs.fireCd = now + 460 + Math.random() * 240;
        this.botFire(target, p, spec, now);
      }
    }

    // Missile employment: missile-capable bots hold a lock for a moment and
    // launch once the target stays inside the seeker envelope.
    if (target && spec.missiles > 0 && p.missilesLeft > 0 && now >= bs.missileCd) {
      const check = this.lockCheck(p, target, now);
      if (check.ok && check.d >= MISSILE_MIN_RANGE) {
        if (bs.missileTarget !== target.id) {
          bs.missileTarget = target.id;
          bs.missileLockAt = now + Math.max(2.4, check.lockTime + 0.6) * 1000;
        }
        if (now >= bs.missileLockAt) {
          this.botLaunchMissile(p, target, now);
          bs.missileCd = now + rnd(20000, 34000);
          bs.missileTarget = '';
          bs.missileLockAt = 0;
        }
      } else {
        bs.missileTarget = '';
        bs.missileLockAt = 0;
      }
    } else if (!target) {
      bs.missileTarget = '';
      bs.missileLockAt = 0;
    }
  }

  private botLaunchMissile(p: Player, target: Player, now: number) {
    const fwd = qForward(p.q);
    const pos = add(p.pos, qRotate(p.q, [0, -0.4, 4]));
    const missile: Missile = {
      id: `msl-${++this.missileSeed}`,
      ownerId: p.id,
      targetId: target.id,
      pos,
      dir: fwd,
      speed: p.speed + 80,
      burn: MISSILE_BOOST,
      age: 0,
      seeker: true,
    };
    this.missiles.set(missile.id, missile);
    p.missilesLeft--;
    p.lastMissileAt = now;
    if (p.missilesLeft <= 0) p.missileReloadAt = now + MISSILE_RELOAD_MS;
    this.broadcast({
      t: 'msl',
      id: missile.id,
      o: p.id,
      target: target.id,
      p: pos,
      d: fwd,
      s: missile.speed,
      burn: missile.burn,
      seeker: missile.seeker,
    });
    const targetWs = this.playerSocket.get(target.id);
    if (targetWs) {
      this.send(targetWs, {
        t: 'warn',
        from: p.id,
        pct: 1,
        ready: true,
        lockTime: 0,
        missile: true,
      });
    }
  }

  // ---------------------------------------------------------------- tick

  private rotateWeather(now: number, initial = false) {
    if (initial) this.weatherIndex = Math.floor(Math.random() * WEATHER_CYCLE.length);
    else this.weatherIndex = (this.weatherIndex + 1) % WEATHER_CYCLE.length;
    this.weather = WEATHER_CYCLE[this.weatherIndex];
    this.weatherUntil = now + WEATHER_MS;
    this.nextLightningAt = this.weather === 'storm' ? now + rnd(4000, 10000) : 0;
    this.broadcast({ t: 'weather', kind: this.weather, until: this.weatherUntil });
  }

  private strikeLightning(now: number) {
    this.nextLightningAt = now + rnd(9000, 22000);
    const alive = [...this.players.values()].filter((p) => p.alive);
    const near = alive.length && Math.random() < 0.45 ? alive[Math.floor(Math.random() * alive.length)] : null;
    let hit: Player | null = null;
    if (alive.length && Math.random() < LIGHTNING_HIT_CHANCE) {
      hit = alive[Math.floor(Math.random() * alive.length)];
    }
    let pos: Vec3;
    if (hit) {
      pos = [hit.pos[0], hit.pos[1] + 4, hit.pos[2]];
    } else if (near) {
      pos = [near.pos[0] + rnd(-90, 90), 0, near.pos[2] + rnd(-90, 90)];
    } else {
      const a = Math.random() * Math.PI * 2;
      const r = 200 + Math.random() * 2400;
      pos = [Math.cos(a) * r, 0, Math.sin(a) * r];
    }
    this.broadcast({ t: 'lightning', p: pos, hit: hit ? hit.id : null });
    if (hit) this.damage(hit, LIGHTNING_DAMAGE, null, now, 'fuselage', pos, 'lightning');
  }

  private tick() {
    const now = Date.now();
    const dt = clamp((now - this.lastTick) / 1000, 0.01, 0.12);
    this.lastTick = now;
    if (now >= this.weatherUntil) this.rotateWeather(now);
    if (this.weather === 'storm' && now >= this.nextLightningAt) this.strikeLightning(now);
    for (const p of this.players.values()) {
      if (
        p.alive &&
        p.missilesLeft <= 0 &&
        p.missileReloadAt > 0 &&
        now >= p.missileReloadAt
      ) {
        p.missilesLeft = planeOf(p.plane).missiles;
        p.missileReloadAt = 0;
        if (!p.bot) this.sendLock(p);
      }
      if (!p.bot) {
        if (!p.alive) continue;
        if (p.pos[1] < 4) {
          this.kill(p, this.engineKiller(p), 'crash', now);
        } else if (terrainHeightAt(p.pos[0], p.pos[2]) > p.pos[1]) {
          this.kill(p, this.engineKiller(p), 'terrain', now);
        } else if (
          planeOf(p.plane).missiles > 0 &&
          (p.missilesLeft > 0 || p.missileReloadAt > 0) &&
          now - p.lastLockSent > 100
        ) {
          p.lastLockSent = now;
          this.sendLock(p);
        }
        continue;
      }
      if (!p.alive) {
        if (now >= p.respawnAt) this.spawn(p, now);
        continue;
      }
      this.tickBot(p, now, dt);
      if (p.alive && p.pos[1] < 4) {
        this.kill(p, this.engineKiller(p), 'crash', now);
      } else if (p.alive && p.pos[1] < terrainHeightAt(p.pos[0], p.pos[2])) {
        this.kill(p, this.engineKiller(p), 'terrain', now);
      }
    }
    this.tickMissiles(now, dt);

    const pl: SnapshotEntry[] = [];
    for (const p of this.players.values()) {
      pl.push([
        p.id,
        round1(p.pos[0]),
        round1(p.pos[1]),
        round1(p.pos[2]),
        round3(p.q[0]),
        round3(p.q[1]),
        round3(p.q[2]),
        round3(p.q[3]),
        Math.round(p.speed),
        Math.round(Math.max(0, p.hp)),
        p.alive ? 1 : 0,
        p.kills,
        p.deaths,
      ]);
    }
    this.broadcast({ t: 's', now, pl });
  }
}
