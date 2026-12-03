import { PLANES, planeOf } from '../shared/planes';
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
  len,
  norm,
  qForward,
  qLookDir,
  rotateDirTowards,
  scale,
  sub,
  type Quat,
  type Vec3,
} from '../shared/math';
import type { Profile, RosterEntry, SnapshotEntry } from '../shared/protocol';

const TICK_MS = 50;
const RESPAWN_MS = 4200;
const MAX_PLAYERS = 12;
const WORLD_RADIUS = 6500;
const BOT_NAMES = ['VULTURE', 'MAVERICK', 'ROOK', 'KESTREL', 'GHOST', 'COBRA', 'JACKAL', 'ONYX'];
const BOT_PLANES = ['falcon', 'hornet', 'viper', 'spectre', 'sabre'];

interface BotState {
  dir: Vec3;
  bank: number;
  phase: number;
  fireCd: number;
}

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
  fireCd: number;
  lastStateAt: number;
  lastHit: Map<string, number>;
  dmgBy: Map<string, number>;
  botState?: BotState;
}

const sanitizeName = (raw: unknown): string => {
  const s = String(raw ?? '')
    .replace(/[^A-Za-z0-9 _-]/g, '')
    .trim()
    .slice(0, 14);
  return s.length >= 2 ? s : 'PILOT';
};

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
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastTick = 0;
  private botSeed = 0;

  constructor(ctx: any, env: any) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname !== '/ws') {
      return new Response('sky-duel arena', { status: 200 });
    }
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
      /* socket closed */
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
          owned: ['falcon'],
          plane: 'falcon',
          kills: 0,
          deaths: 0,
        };
      }
      prof.owned = Array.isArray(prof.owned) && prof.owned.length ? prof.owned.filter((x) => PLANES.some((p) => p.id === x)) : ['falcon'];
      this.profiles.set(id, prof);
    }
    prof.name = name;
    const chosen = planeOf(plane);
    if (!prof.owned.includes(chosen.id)) prof.plane = prof.owned.includes(prof.plane) ? prof.plane : 'falcon';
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
      case 'hit':
        this.onHit(ws, m);
        break;
      case 'crash':
        this.onCrash(ws);
        break;
      case 'respawn':
        this.onRespawn(ws);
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
      this.send(ws, { t: 'notice', text: 'Invalid pilot id.' });
      try {
        ws.close(4001, 'bad id');
      } catch {}
      return;
    }
    const existing = this.playerSocket.get(id);
    if (existing && existing !== ws) {
      this.send(existing, { t: 'notice', text: 'Session resumed elsewhere.' });
      this.pidOf.set(existing, '');
      try {
        existing.close(4002, 'replaced');
      } catch {}
      this.sockets.delete(existing);
      this.players.delete(id);
    }
    const humans = [...this.players.values()].filter((p) => !p.bot).length;
    if (humans >= MAX_PLAYERS) {
      this.send(ws, { t: 'notice', text: 'Arena is full. Try again shortly.' });
      try {
        ws.close(4003, 'arena full');
      } catch {}
      return;
    }
    const name = sanitizeName(m.name);
    const prof = await this.loadProfile(id, name, String(m.plane || 'falcon'));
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
      fireCd: 0,
      lastStateAt: 0,
      lastHit: new Map(),
      dmgBy: new Map(),
    };
    this.spawn(p, now);
    this.players.set(id, p);
    this.pidOf.set(ws, id);
    this.playerSocket.set(id, ws);
    this.send(ws, {
      t: 'welcome',
      id,
      you: prof,
      roster: this.roster(),
      self: { p: p.pos, q: p.q, plane: p.plane },
    });
    this.broadcastRoster();
    this.balanceBots();
    this.ensureTimer();
  }

  private onState(ws: WebSocket, m: any) {
    const p = this.playerOf(ws);
    if (!p || !p.alive) return;
    const now = Date.now();
    if (now - p.lastStateAt < 12) return;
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
    const q = m.q;
    if (Array.isArray(q) && q.length === 4) {
      const qq: Quat = [Number(q[0]), Number(q[1]), Number(q[2]), Number(q[3])];
      if (qq.every((n) => Number.isFinite(n))) {
        const l = Math.hypot(qq[0], qq[1], qq[2], qq[3]) || 1;
        p.q = [qq[0] / l, qq[1] / l, qq[2] / l, qq[3] / l];
      }
    }
    p.speed = clamp(Number(m.s) || 0, 0, planeOf(p.plane).speed * 1.5);
    p.throttle = clamp(Number(m.th) || 0, 0, 1);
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
    this.broadcast({ t: 'shot', id: p.id, p: pos, d: dir, s: p.speed }, ws);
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
    if (d > 950) return;
    const to = norm(sub(target.pos, p.pos));
    if (dot(qForward(p.q), to) < 0.72) return;
    const spec = planeOf(p.plane);
    const dmg = clamp(Number(m.dmg) || spec.dmg, 1, spec.dmg * 1.25);
    this.damage(target, dmg, p, now);
  }

  private onCrash(ws: WebSocket) {
    const p = this.playerOf(ws);
    if (!p || !p.alive) return;
    // A crash only ever hurts the reporting pilot, so trust it even if the
    // last synced position is still in the air.
    this.kill(p, null, 'crash', Date.now());
  }

  private onRespawn(ws: WebSocket) {
    const p = this.playerOf(ws);
    if (!p || p.alive) return;
    this.spawn(p, Date.now());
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
    this.send(ws, { t: 'notice', text: `${spec.name} added to your hangar.` });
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
    this.send(ws, { t: 'notice', text: `${spec.name} selected. It will launch on your next sortie.` });
  }

  // ---------------------------------------------------------------- combat

  private damage(target: Player, amount: number, by: Player | null, now: number) {
    if (!target.alive) return;
    if (now < target.invulnUntil) return;
    target.hp -= amount;
    if (by && by.id !== target.id) {
      target.dmgBy.set(by.id, (target.dmgBy.get(by.id) || 0) + amount);
    }
    this.broadcast({ t: 'dmg', id: target.id, hp: Math.max(0, Math.round(target.hp)), by: by ? by.id : null });
    if (target.hp <= 0) this.kill(target, by, 'shot', now);
  }

  private kill(victim: Player, killer: Player | null, reason: string, now: number) {
    if (!victim.alive) return;
    victim.alive = false;
    victim.hp = 0;
    victim.deaths++;
    victim.respawnAt = now + (victim.bot ? 6000 : RESPAWN_MS);
    const victimPos: Vec3 = [...victim.pos];
    victim.lastHit.clear();
    victim.dmgBy.delete(victim.id);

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
    if (prof) p.plane = prof.owned.includes(prof.plane) ? prof.plane : 'falcon';
    const spec = planeOf(p.plane);
    const { pos, q } = this.randomSpawn();
    p.pos = pos;
    p.q = q;
    p.speed = spec.speed * 0.7;
    p.throttle = 0.75;
    p.hp = spec.hp;
    p.alive = true;
    p.respawnAt = 0;
    p.invulnUntil = p.bot ? 0 : now + 1800;
    p.fireCd = 0;
    p.lastHit.clear();
    p.dmgBy.clear();
    if (p.bot) {
      p.botState = { dir: qForward(q), bank: 0, phase: Math.random() * Math.PI * 2, fireCd: 0 };
    }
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
    const desired = clamp(5 - humans, 0, 4);
    const bots = [...this.players.values()].filter((p) => p.bot);
    if (bots.length > desired) {
      for (let i = desired; i < bots.length; i++) {
        this.players.delete(bots[i].id);
      }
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
      throttle: 0.8,
      hp: spec.hp,
      alive: true,
      kills: 0,
      deaths: 0,
      level: 5,
      respawnAt: 0,
      invulnUntil: 0,
      fireCd: 0,
      lastStateAt: 0,
      lastHit: new Map(),
      dmgBy: new Map(),
      botState: { dir: qForward(q), bank: 0, phase: Math.random() * Math.PI * 2, fireCd: 0 },
    };
    this.players.set(id, p);
    this.broadcastRoster();
  }

  private tickBot(p: Player, now: number, dt: number) {
    const spec = planeOf(p.plane);
    const bs = p.botState!;
    let target: Player | null = null;
    let best = Infinity;
    for (const h of this.players.values()) {
      if (h.bot || !h.alive || h.id === p.id) continue;
      const d = dist(h.pos, p.pos);
      if (d < best && d < 1900) {
        best = d;
        target = h;
      }
    }
    let desired: Vec3;
    if (target) {
      const lead = Math.min(1.4, best / spec.bulletSpeed) * target.speed * 0.72;
      const aim = add(target.pos, scale(qForward(target.q), lead));
      desired = norm(sub(aim, p.pos));
      if (p.pos[1] < 140) desired = norm([desired[0], Math.max(desired[1], 0.3), desired[2]]);
      if (dist(p.pos, [0, 0, 0]) > 5200) desired = norm(sub([0, 500, 0], p.pos));
    } else {
      const ang = (now / 1000) * 0.3 + bs.phase;
      const goal: Vec3 = [Math.cos(ang) * 1100, 470 + Math.sin(ang * 1.7) * 120, Math.sin(ang) * 1100];
      desired = norm(sub(goal, p.pos));
    }
    const turn = spec.turn * 0.85 * dt;
    const newDir = rotateDirTowards(bs.dir, desired, turn);
    const c = cross(bs.dir, newDir);
    const bankTarget = clamp(c[1] * 26, -1.1, 1.1);
    bs.bank += (bankTarget - bs.bank) * Math.min(1, dt * 6);
    bs.dir = newDir;
    p.q = qLookDir(newDir, bs.bank);
    p.speed += (spec.speed * 0.95 - p.speed) * Math.min(1, dt * 1.4);
    p.pos = add(p.pos, scale(newDir, p.speed * dt));
    if (p.pos[1] < 60) {
      p.pos[1] = 60;
      bs.dir = norm([bs.dir[0], 0.25, bs.dir[2]]);
    }

    if (target && best < 720 && now >= bs.fireCd) {
      const to = norm(sub(target.pos, p.pos));
      if (dot(newDir, to) > 0.983) {
        bs.fireCd = now + Math.max(150, (1000 / spec.fireRate) * 2.8);
        this.broadcast({ t: 'shot', id: p.id, p: p.pos, d: newDir, s: p.speed });
        if (Math.random() < 0.32) this.damage(target, Math.max(3, Math.round(spec.dmg * 0.32)), p, now);
      }
    }
  }

  // ---------------------------------------------------------------- tick

  private tick() {
    const now = Date.now();
    const dt = clamp((now - this.lastTick) / 1000, 0.01, 0.12);
    this.lastTick = now;
    for (const p of this.players.values()) {
      if (!p.bot) {
        if (p.alive && p.pos[1] < 4) this.kill(p, null, 'crash', now);
        continue;
      }
      if (!p.alive) {
        if (now >= p.respawnAt) this.spawn(p, now);
        continue;
      }
      this.tickBot(p, now, dt);
    }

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
