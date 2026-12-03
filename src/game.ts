import * as THREE from 'three';
import { World } from './scene/world';
import { createPlaneMesh, NameTag, type PlaneMesh } from './scene/models';
import { UI } from './ui';
import { Net } from './net';
import { Sound } from './audio';
import { PLANES, planeOf, type PlaneSpec } from '../shared/planes';
import type { Profile, RosterEntry, ServerMsg, SnapshotEntry } from '../shared/protocol';
import {
  add,
  clamp,
  cross,
  dist,
  norm,
  qAxis,
  qForward,
  qLookDir,
  qMul,
  qRotate,
  qRotateTowards,
  qUp,
  scale,
  sub,
  lerpVec,
  type Quat,
  type Vec3,
} from '../shared/math';

const MAX_AMMO = 260;
const RELOAD_MS = 3300;
const RESPAWN_MS = 4200;
const HIT_RADIUS = 8.5;
const WORLD_SOFT_LIMIT = 6100;

interface RemoteSample {
  t: number;
  p: Vec3;
  q: Quat;
  s: number;
  hp: number;
  alive: boolean;
}

interface Remote {
  id: string;
  name: string;
  bot: boolean;
  plane: string;
  mesh: PlaneMesh;
  tag: NameTag;
  samples: RemoteSample[];
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  hp: number;
  maxHp: number;
  alive: boolean;
}

interface Bullet {
  mesh: THREE.Mesh;
  pos: THREE.Vector3;
  prev: THREE.Vector3;
  vel: THREE.Vector3;
  life: number;
  mine: boolean;
  dmg: number;
}

interface Particle {
  sprite: THREE.Sprite;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
  size0: number;
  size1: number;
}

function radialTexture(inner: string, mid: string, outer: string): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, inner);
  g.addColorStop(0.35, mid);
  g.addColorStop(1, outer);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function segmentSphere(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, radius: number): boolean {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const abz = b.z - a.z;
  const acx = c.x - a.x;
  const acy = c.y - a.y;
  const acz = c.z - a.z;
  const ab2 = abx * abx + aby * aby + abz * abz;
  let t = ab2 > 0 ? (acx * abx + acy * aby + acz * abz) / ab2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const dx = a.x + abx * t - c.x;
  const dy = a.y + aby * t - c.y;
  const dz = a.z + abz * t - c.z;
  return dx * dx + dy * dy + dz * dz <= radius * radius;
}

export class Game {
  private world: World;
  private ui: UI;
  private net = new Net();
  private sound = new Sound();

  // identity
  private myId = '';
  private profile: Profile | null = null;
  private myName = 'PILOT';
  private wantsPlay = false;
  private reconnecting = false;

  // local aircraft
  private myPlane = 'falcon';
  private pos: Vec3 = [0, 520, 0];
  private q: Quat = qLookDir([0, 0, -1]);
  private visualQ: Quat = this.q;
  private vel: Vec3 = [0, 0, -120];
  private speed = 120;
  private throttle = 0.75;
  private bank = 0;
  private hp = 100;
  private maxHp = 100;
  private alive = false;
  private ammo = MAX_AMMO;
  private reloading = false;
  private reloadEnd = 0;
  private nextShot = 0;
  private shake = 0;
  private crashAt = 0;

  // mode
  private mode: 'menu' | 'playing' | 'dead' = 'menu';
  private respawnAtMs = 0;
  private lastRespawnReq = 0;
  private deathPos: Vec3 = [0, 0, 0];

  // input
  private keys = new Set<string>();
  private firing = false;
  private mouse = new THREE.Vector2(0, 0);
  private mouseScreen = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
  private aim: Vec3 = [0, 0, -1];
  private showScore = false;

  // rendering
  private ownMesh: PlaneMesh | null = null;
  private ownMeshPlane = '';
  private demoMesh: PlaneMesh | null = null;
  private remotes = new Map<string, Remote>();
  private bullets: Bullet[] = [];
  private particles: Particle[] = [];
  private bulletGeo = new THREE.BoxGeometry(0.26, 0.26, 7);
  private tracerOwn = new THREE.MeshBasicMaterial({ color: 0x9ff4ff, blending: THREE.AdditiveBlending, transparent: true, opacity: 0.95 });
  private tracerEnemy = new THREE.MeshBasicMaterial({ color: 0xffb35e, blending: THREE.AdditiveBlending, transparent: true, opacity: 0.95 });
  private fireTex = radialTexture('rgba(255,255,235,1)', 'rgba(255,168,60,0.85)', 'rgba(255,60,0,0)');
  private smokeTex = radialTexture('rgba(120,120,120,0.55)', 'rgba(80,80,80,0.35)', 'rgba(40,40,40,0)');

  // camera smoothing
  private camPos = new THREE.Vector3(0, 530, 40);
  private camLook = new THREE.Vector3(0, 520, -50);
  private camUp = new THREE.Vector3(0, 1, 0);
  private raycaster = new THREE.Raycaster();

  // clock / net
  private lastFrame = performance.now();
  private lastStateSent = 0;
  private lastHud = 0;
  private lastMap = 0;
  private lastPing = 0;
  private ping = 0;
  private snapNow = 0;
  private snapRecv = 0;
  private menuT = 0;
  private connectingTimer = 0;

  constructor() {
    const canvas = document.getElementById('scene') as HTMLCanvasElement;
    this.world = new World(canvas);
    this.ui = new UI(document.getElementById('ui')!);

    this.loadIdentity();
    if (this.profile) {
      this.ui.renderProfile(this.profile);
    } else {
      this.ui.renderProfile(this.defaultProfile());
    }
    this.ui.focusName();
    this.ui.setMuted(false);

    this.setupUI();
    this.setupInput();
    this.setupNet();
    this.createDemoMesh();
    requestAnimationFrame((t) => this.loop(t));
  }

  // ------------------------------------------------------------------ setup

  private loadIdentity() {
    let id = localStorage.getItem('skyduel:id');
    if (!id || !/^[A-Za-z0-9_-]{6,40}$/.test(id)) {
      id = `p${Math.random().toString(36).slice(2, 12)}${Math.random().toString(36).slice(2, 6)}`;
      localStorage.setItem('skyduel:id', id);
    }
    this.myId = id;
    const savedName = localStorage.getItem('skyduel:name');
    this.myName = savedName && savedName.length >= 2 ? savedName : `PILOT-${100 + Math.floor(Math.random() * 900)}`;
    this.ui.setNameValue(this.myName);
    try {
      const raw = localStorage.getItem('skyduel:profile');
      if (raw) this.profile = JSON.parse(raw) as Profile;
    } catch {
      /* ignore */
    }
  }

  private defaultProfile(): Profile {
    return {
      id: this.myId,
      name: this.myName,
      xp: 0,
      money: 500,
      owned: ['falcon'],
      plane: 'falcon',
      kills: 0,
      deaths: 0,
    };
  }

  private setupUI() {
    this.ui.onPlay = () => this.play();
    this.ui.onBuy = (plane) => {
      if (!this.net.connected) {
        this.ui.toast('NOT CONNECTED', 'Launch a sortie first — the hangar needs a live arena link.', 'bad');
        return;
      }
      this.net.send({ t: 'buy', plane });
    };
    this.ui.onSelect = (plane) => {
      if (!this.net.connected) {
        this.ui.toast('NOT CONNECTED', 'Launch a sortie first — the hangar needs a live arena link.', 'bad');
        return;
      }
      this.net.send({ t: 'select', plane });
    };
    this.ui.onRedeploy = () => this.requestRespawn(true);
    this.ui.onToggleMute = () => {
      const next = !this.sound.muted;
      this.sound.setMuted(next);
      this.ui.setMuted(next);
    };
  }

  private setupNet() {
    this.net.onOpen = () => {
      const plane = this.profile?.plane || 'falcon';
      this.net.send({ t: 'hello', id: this.myId, name: this.myName, plane });
    };
    this.net.onMessage = (m) => this.onServer(m);
    this.net.onClose = () => {
      if (!this.wantsPlay) return;
      this.ui.showConnecting('SIGNAL LOST — RECONNECTING');
      if (this.reconnecting) return;
      this.reconnecting = true;
      window.setTimeout(() => {
        this.reconnecting = false;
        if (this.wantsPlay) this.net.connect();
      }, 1600);
    };
  }

  private setupInput() {
    window.addEventListener('keydown', (e) => {
      const tag = (document.activeElement?.tagName || '').toLowerCase();
      const typing = tag === 'input' || tag === 'textarea';
      if (typing) {
        if (e.code === 'Enter' && this.mode === 'menu') this.play();
        return;
      }
      if (e.code === 'Tab') {
        e.preventDefault();
        this.showScore = true;
        this.ui.showScore(true, this.ui.getRoster(), this.myId);
        return;
      }
      if (e.code === 'KeyM') {
        const next = !this.sound.muted;
        this.sound.setMuted(next);
        this.ui.setMuted(next);
        return;
      }
      if (e.code === 'KeyH') {
        if (this.ui.state === 'dead' || this.mode === 'dead' || this.mode === 'menu') {
          if (this.ui.state === 'hangar') this.ui.closeHangar();
          else this.ui.showHangar(this.profile);
        }
        return;
      }
      if (e.code === 'Escape') {
        if (this.ui.state === 'hangar') this.ui.closeHangar();
        this.showScore = false;
        this.ui.showScore(false, [], this.myId);
        return;
      }
      if (e.code === 'Enter' && this.mode === 'menu' && this.ui.state === 'menu') {
        this.play();
        return;
      }
      if (e.code === 'KeyR' && this.mode === 'playing') {
        this.startReload(performance.now());
      }
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
      if (e.code === 'Tab') {
        this.showScore = false;
        this.ui.showScore(false, [], this.myId);
      }
    });
    window.addEventListener('blur', () => {
      this.keys.clear();
      this.firing = false;
      this.showScore = false;
      this.ui.showScore(false, [], this.myId);
    });
    window.addEventListener('mousemove', (e) => {
      this.mouseScreen.x = e.clientX;
      this.mouseScreen.y = e.clientY;
      this.mouse.x = (e.clientX / window.innerWidth) * 2 - 1;
      this.mouse.y = -(e.clientY / window.innerHeight) * 2 + 1;
    });
    window.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest && el.closest('button, input, .screen.hangar')) return;
      if (this.mode !== 'playing') return;
      this.firing = true;
      this.sound.init();
    });
    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.firing = false;
    });
    window.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  // ------------------------------------------------------------------ flow

  private play() {
    if (this.mode !== 'menu') return;
    const name = this.ui.getName().replace(/[^A-Za-z0-9 _-]/g, '').slice(0, 14) || this.myName;
    this.myName = name;
    localStorage.setItem('skyduel:name', name);
    this.sound.init();
    this.wantsPlay = true;
    this.ui.showConnecting('CONNECTING TO ARENA');
    this.net.connect();
    clearTimeout(this.connectingTimer);
    this.connectingTimer = window.setTimeout(() => {
      if (!this.net.connected && this.ui.state === 'menu') {
        this.ui.hideConnecting();
        this.ui.toast('CONNECTION FAILED', 'Could not reach the arena. Check your link and try again.', 'bad');
        this.wantsPlay = false;
      }
    }, 9000);
  }

  private onServer(m: ServerMsg) {
    switch (m.t) {
      case 'boot':
        break;
      case 'welcome': {
        clearTimeout(this.connectingTimer);
        this.myId = m.id;
        this.applyProfile(m.you);
        this.spawn({ p: m.self.p, q: m.self.q, plane: m.self.plane });
        this.applyRoster(m.roster);
        this.ui.hideConnecting();
        this.ui.showHud();
        this.ui.clearKillfeed();
        this.mode = 'playing';
        this.sound.init();
        this.ui.toast('WELCOME TO THE ARENA', 'Kill for XP and credits. Press TAB for the scoreboard.');
        break;
      }
      case 'spawn':
        this.spawn({ p: m.p, q: m.q, plane: m.plane });
        this.ui.hideConnecting();
        this.ui.hideDeath();
        this.mode = 'playing';
        break;
      case 'you':
        this.applyProfile(m.you);
        break;
      case 'roster':
        this.applyRoster(m.players);
        if (this.showScore) this.ui.showScore(true, this.ui.getRoster(), this.myId);
        break;
      case 's':
        this.onSnapshot(m);
        break;
      case 'shot':
        this.onEnemyShot(m.id, m.p, m.d, m.s);
        break;
      case 'dmg':
        if (m.id === this.myId) {
          this.hp = m.hp;
          this.ui.damageFlash();
          this.sound.hurt();
          this.shake = Math.min(1.6, this.shake + 0.5);
        } else if (m.by === this.myId) {
          this.ui.hitMarker();
        }
        break;
      case 'kill':
        this.onKill(m);
        break;
      case 'levelup': {
        this.sound.levelUp();
        this.ui.toast(`LEVEL ${m.level}`, 'Rank up. New aircraft may be available in the hangar.', 'good');
        for (const id of m.unlocked) {
          const spec = planeOf(id);
          this.ui.toast('AIRCRAFT UNLOCKED', `${spec.name} — ${spec.price === 0 ? 'free' : `$${spec.price.toLocaleString('en-US')}`}`, 'good');
        }
        this.ui.renderProfile(this.profile);
        break;
      }
      case 'notice':
        this.ui.toast(m.text);
        break;
      case 'buy':
        if (m.ok) {
          const spec = planeOf(m.plane);
          this.ui.toast('PURCHASED', spec.name);
          this.ui.renderProfile(this.profile);
        } else {
          this.ui.toast('PURCHASE FAILED', m.error || 'Unknown error', 'bad');
        }
        break;
      case 'pong':
        this.ping = performance.now() - m.ts;
        break;
    }
  }

  private applyProfile(p: Profile) {
    const changedPlane = this.profile?.plane !== p.plane;
    this.profile = p;
    this.myPlane = p.plane;
    try {
      localStorage.setItem('skyduel:profile', JSON.stringify(p));
    } catch {}
    this.ui.renderProfile(p);
    if (changedPlane) this.refreshDemoMesh();
  }

  private spawn(self: { p: Vec3; q: Quat; plane: string }) {
    this.myPlane = self.plane || this.myPlane;
    const spec = planeOf(this.myPlane);
    this.pos = [...self.p] as Vec3;
    this.q = [...self.q] as Quat;
    this.visualQ = [...self.q] as Quat;
    this.vel = scale(qForward(this.q), spec.speed * 0.7);
    this.speed = spec.speed * 0.7;
    this.throttle = 0.75;
    this.bank = 0;
    this.hp = spec.hp;
    this.maxHp = spec.hp;
    this.alive = true;
    this.ammo = MAX_AMMO;
    this.reloading = false;
    this.nextShot = 0;
    this.shake = 0;
    this.aim = qForward(this.q);
    this.respawnAtMs = 0;
    this.deathPos = [...this.pos] as Vec3;
    this.ensureOwnMesh();
    this.ownMesh!.group.visible = true;
    this.applyOwnTransform();
    if (this.demoMesh) this.demoMesh.group.visible = false;

    const camOff = qRotate(this.visualQ, [0, 3.7, 14.5]);
    this.camPos.set(...add(this.pos, camOff));
    const look = add(this.pos, scale(qForward(this.visualQ), 60));
    this.camLook.set(look[0], look[1], look[2]);
    const up = qUp(this.visualQ);
    this.camUp.set(up[0], up[1], up[2]);
    this.world.camera.fov = 62;
    this.world.camera.updateProjectionMatrix();
    this.crashAt = 0;
  }

  private adoptSpawn(p: Vec3, q: Quat, hp: number) {
    this.alive = true;
    this.mode = 'playing';
    this.pos = [...p] as Vec3;
    this.q = [...q] as Quat;
    this.visualQ = [...q] as Quat;
    this.vel = scale(qForward(this.q), 120);
    this.speed = 120;
    this.throttle = 0.75;
    this.hp = hp;
    this.bank = 0;
    this.aim = qForward(this.q);
    this.ammo = MAX_AMMO;
    this.reloading = false;
    this.crashAt = 0;
    this.deathPos = [...this.pos] as Vec3;
    this.ensureOwnMesh();
    this.ownMesh!.group.visible = true;
    this.applyOwnTransform();
    this.camPos.set(...add(this.pos, qRotate(this.visualQ, [0, 3.7, 14.5])));
    const look = add(this.pos, scale(qForward(this.visualQ), 60));
    this.camLook.set(look[0], look[1], look[2]);
    const up = qUp(this.visualQ);
    this.camUp.set(up[0], up[1], up[2]);
    this.ui.hideDeath();
    this.ui.showHud();
  }

  private die(killerName: string, reason: string) {
    if (this.mode === 'dead') return;
    this.mode = 'dead';
    this.alive = false;
    this.firing = false;
    this.hp = 0;
    this.deathPos = [...this.pos] as Vec3;
    this.respawnAtMs = performance.now() + RESPAWN_MS;
    this.lastRespawnReq = 0;
    if (this.ownMesh) this.ownMesh.group.visible = false;
    this.ui.showDeath(killerName, planeOf(this.myPlane).name);
    this.ui.setCrosshairMsg(null);
    this.ui.updateRespawn(RESPAWN_MS / 1000);
    this.sound.explosion(0.9);
    this.explode(this.pos, 1.2);
    this.shake = 1.8;
    void reason;
  }

  private requestRespawn(force = false) {
    const now = performance.now();
    if (this.mode !== 'dead') return;
    if (!force && now < this.respawnAtMs) return;
    if (now - this.lastRespawnReq < 650) return;
    this.lastRespawnReq = now;
    this.net.send({ t: 'respawn' });
  }

  // ------------------------------------------------------------------ server events

  private applyRoster(roster: RosterEntry[]) {
    this.ui.setRoster(roster);
    const ids = new Set(roster.map((r) => r.id));
    for (const id of [...this.remotes.keys()]) {
      if (!ids.has(id)) this.removeRemote(id);
    }
    for (const entry of roster) {
      if (entry.id === this.myId) continue;
      let r = this.remotes.get(entry.id);
      if (!r) {
        r = this.createRemote(entry.id, entry.name, entry.bot, entry.plane);
      } else {
        r.name = entry.name;
        r.bot = entry.bot;
        r.tag.setName(entry.name);
        if (r.plane !== entry.plane) {
          r.plane = entry.plane;
          r.maxHp = planeOf(entry.plane).hp;
          r.mesh = this.rebuildRemoteMesh(r);
        }
      }
    }
  }

  private createRemote(id: string, name: string, bot: boolean, plane: string): Remote {
    const spec = planeOf(plane);
    const mesh = createPlaneMesh(spec);
    mesh.group.visible = false;
    this.world.scene.add(mesh.group);
    const tag = new NameTag(name, bot ? '#ffb347' : '#ff6b6b');
    tag.sprite.visible = false;
    this.world.scene.add(tag.sprite);
    const r: Remote = {
      id,
      name,
      bot,
      plane,
      mesh,
      tag,
      samples: [],
      pos: new THREE.Vector3(0, -500, 0),
      quat: new THREE.Quaternion(),
      hp: spec.hp,
      maxHp: spec.hp,
      alive: false,
    };
    this.remotes.set(id, r);
    return r;
  }

  private rebuildRemoteMesh(r: Remote): PlaneMesh {
    this.world.scene.remove(r.mesh.group);
    const mesh = createPlaneMesh(planeOf(r.plane));
    mesh.group.position.copy(r.pos);
    mesh.group.quaternion.copy(r.quat);
    this.world.scene.add(mesh.group);
    return mesh;
  }

  private removeRemote(id: string) {
    const r = this.remotes.get(id);
    if (!r) return;
    this.world.scene.remove(r.mesh.group);
    this.world.scene.remove(r.tag.sprite);
    r.tag.sprite.material.dispose();
    this.remotes.delete(id);
  }

  private onSnapshot(m: { now: number; pl: SnapshotEntry[] }) {
    this.snapNow = m.now;
    this.snapRecv = performance.now();
    const roster = this.ui.getRoster();
    for (const e of m.pl) {
      const [id, x, y, z, qx, qy, qz, qw, spd, hp, alive, kills, deaths] = e;
      if (id === this.myId) {
        this.hp = hp;
        if (this.mode === 'playing' && !alive && this.alive) {
          // Death message should arrive first; safety net.
          this.die('', 'shot');
        } else if (this.mode === 'dead' && alive && performance.now() > this.respawnAtMs) {
          // Recover if a spawn packet was lost in flight.
          this.adoptSpawn([x, y, z], [qx, qy, qz, qw], hp);
        }
        continue;
      }
      let r = this.remotes.get(id);
      if (!r) {
        const entry = roster.find((x) => x.id === id);
        r = this.createRemote(id, entry?.name || 'PILOT', entry?.bot || false, entry?.plane || 'falcon');
      }
      r.samples.push({ t: m.now, p: [x, y, z], q: [qx, qy, qz, qw], s: spd, hp, alive: !!alive });
      if (r.samples.length > 16) r.samples.shift();
      r.hp = hp;
      r.alive = !!alive;
      const entry = roster.find((x) => x.id === id);
      if (entry) {
        entry.kills = kills;
        entry.deaths = deaths;
      }
    }
  }

  private onKill(m: Extract<ServerMsg, { t: 'kill' }>) {
    const feedName = (name: string, mine: boolean) => `<b class="${mine ? 'me' : ''}">${name.toUpperCase()}</b>`;
    if (m.killer) {
      const youKilled = m.killer === this.myId;
      const youDied = m.victim === this.myId;
      this.ui.killfeed(
        `${feedName(m.killerName, youKilled)} <span class="kf-icon">✈</span> ${feedName(m.victimName, youDied)}`,
        youKilled ? 'you' : youDied ? 'death' : 'normal',
      );
    } else {
      this.ui.killfeed(`${feedName(m.victimName, m.victim === this.myId)} <span class="kf-icon">⌁</span> <span class="kf-sys">SPLASHED</span>`, m.victim === this.myId ? 'death' : 'normal');
    }
    this.explode(m.pos, 1);
    const d = Math.hypot(m.pos[0] - this.pos[0], m.pos[1] - this.pos[1], m.pos[2] - this.pos[2]);
    if (d < 1200) this.sound.explosion(clamp(1 - d / 1200, 0.1, 1));

    const victim = this.remotes.get(m.victim);
    if (victim) {
      victim.alive = false;
      victim.mesh.group.visible = false;
      victim.tag.sprite.visible = false;
    }
    if (m.killer === this.myId) {
      this.ui.hitMarker(true);
      this.ui.toast('ENEMY DOWN', '+300 XP   +$220', 'good');
      this.ui.alert('KILL +300 XP  +$220');
    }
    if (m.victim === this.myId && this.mode !== 'dead') {
      this.die(m.killerName || 'THE SEA', m.reason);
    }
  }

  private onEnemyShot(id: string, p: Vec3, d: Vec3, speed: number) {
    const from = new THREE.Vector3(p[0], p[1], p[2]);
    const dir = new THREE.Vector3(d[0], d[1], d[2]);
    const spec = planeOf(this.remotes.get(id)?.plane || 'falcon');
    this.spawnBulletMesh(from, dir.multiplyScalar(spec.bulletSpeed + Math.max(0, speed * 0.4)), false, 0);
  }

  // ------------------------------------------------------------------ simulation

  private aimDirection(): Vec3 {
    const cam = this.world.camera;
    this.raycaster.setFromCamera(this.mouse, cam);
    const point = this.raycaster.ray.at(520, new THREE.Vector3());
    if (Math.hypot(this.mouse.x, this.mouse.y) < 0.025) {
      return qForward(this.q);
    }
    let d = norm([point.x - this.pos[0], point.y - this.pos[1], point.z - this.pos[2]]);
    d[1] = clamp(d[1], -0.93, 0.9);
    return norm(d);
  }

  private updateFlight(dt: number, now: number) {
    const spec = planeOf(this.myPlane);
    if (!this.alive) return;

    const tIn = (this.keys.has('KeyW') ? 1 : 0) - (this.keys.has('KeyS') ? 1 : 0);
    this.throttle = clamp(this.throttle + tIn * dt * 0.9, 0.05, 1);

    if (this.reloading && now >= this.reloadEnd) {
      this.reloading = false;
      this.ammo = MAX_AMMO;
    }

    const raw = this.aimDirection();
    const smooth = 1 - Math.exp(-dt * 16);
    this.aim = norm(lerpVec(this.aim, raw, smooth));

    let desired = this.aim;
    const stall = clamp(1 - this.speed / (spec.speed * 0.4), 0, 1);
    if (stall > 0.02) {
      desired = norm([desired[0], desired[1] - stall * 1.35, desired[2]]);
    }
    if (this.pos[1] > 2100) {
      desired = norm([desired[0], Math.min(desired[1], -0.05), desired[2]]);
    }

    const control = 0.45 + 0.55 * clamp(this.speed / (spec.speed * 0.72), 0.35, 1.1);
    const turnRate = spec.turn * control * (1 - stall * 0.55);
    const prevForward = qForward(this.q);
    this.q = qRotateTowards(this.q, qLookDir(desired, 0), turnRate * dt);
    const forward = qForward(this.q);

    const turnVec = cross(prevForward, forward);
    const bankTarget = clamp(turnVec[1] * 30, -1.2, 1.2);
    this.bank += (bankTarget - this.bank) * Math.min(1, dt * 4.2);
    this.visualQ = qMul(this.q, qAxis([0, 0, 1], this.bank));

    const thrust = spec.accel * (0.1 + 0.9 * this.throttle);
    const drag = spec.accel * 0.52 * Math.pow(this.speed / spec.speed, 2) + 5;
    const gravity = -9.81 * forward[1] * 1.6;
    this.speed = clamp(this.speed + (thrust - drag + gravity) * dt, 8, spec.speed * 1.3);

    const targetVel = scale(forward, this.speed);
    this.vel = lerpVec(this.vel, targetVel, 1 - Math.exp(-dt * 6));
    this.pos = add(this.pos, scale(this.vel, dt));
    this.pos[1] -= stall * 14 * dt;

    const radial = Math.hypot(this.pos[0], this.pos[2]);
    if (radial > WORLD_SOFT_LIMIT) {
      const k = WORLD_SOFT_LIMIT / radial;
      this.pos[0] *= k;
      this.pos[2] *= k;
      this.ui.setCrosshairMsg('RETURN TO COMBAT AREA');
    } else if (radial > 5400) {
      this.ui.setCrosshairMsg('LEAVING COMBAT AREA');
    } else {
      this.ui.setCrosshairMsg(null);
    }
    if (this.pos[1] > 2400) this.pos[1] = 2400;
    if (this.pos[1] < 4) {
      this.pos[1] = 4;
      this.crash();
    }

    if ((this.firing || this.keys.has('Space')) && now >= this.nextShot) {
      this.tryFire(now, spec);
    }

    this.applyOwnTransform();
    this.animateMesh(this.ownMesh, dt, this.throttle, now);

    if (now - this.lastStateSent >= 50) {
      this.lastStateSent = now;
      this.net.send({ t: 'state', p: this.pos, q: this.q, s: this.speed, th: this.throttle });
    }
  }

  private crash() {
    const now = performance.now();
    if (now - this.crashAt < 500) return;
    this.crashAt = now;
    this.net.send({ t: 'crash' });
    this.speed = 0;
    this.pos[1] = 3;
    this.die('THE SEA', 'crash');
  }

  private tryFire(now: number, spec: PlaneSpec) {
    if (this.reloading) return;
    if (this.ammo <= 0) {
      this.startReload(now);
      return;
    }
    this.nextShot = now + 1000 / spec.fireRate;
    this.ammo--;
    const forward = qForward(this.q);
    const muzzle = add(add(this.pos, scale(forward, 7.5)), scale(qUp(this.visualQ), -0.4));
    const vel = add(scale(forward, spec.bulletSpeed), this.vel);
    this.spawnBulletMesh(new THREE.Vector3(...muzzle), new THREE.Vector3(...vel), true, spec.dmg);
    this.net.send({ t: 'shot', p: muzzle, d: forward });
    this.sound.gun();
    this.muzzleAt(muzzle);
    this.shake = Math.min(0.5, this.shake + 0.05);
    if (this.ammo <= 0) this.startReload(now);
  }

  private startReload(now: number) {
    if (this.reloading || this.ammo >= MAX_AMMO) return;
    this.reloading = true;
    this.reloadEnd = now + RELOAD_MS;
  }

  private spawnBulletMesh(pos: THREE.Vector3, vel: THREE.Vector3, mine: boolean, dmg: number) {
    if (this.bullets.length > 240) return;
    const mesh = new THREE.Mesh(this.bulletGeo, mine ? this.tracerOwn : this.tracerEnemy);
    mesh.position.copy(pos);
    mesh.lookAt(pos.clone().add(vel));
    this.world.scene.add(mesh);
    this.bullets.push({
      mesh,
      pos: pos.clone(),
      prev: pos.clone(),
      vel: vel.clone(),
      life: 2.6,
      mine,
      dmg,
    });
  }

  private updateBullets(dt: number) {
    for (let i = this.bullets.length - 1; i >= 0; i--) {
      const b = this.bullets[i];
      b.prev.copy(b.pos);
      b.pos.addScaledVector(b.vel, dt);
      b.life -= dt;
      b.mesh.position.copy(b.pos);
      let hit = false;
      if (b.mine) {
        for (const r of this.remotes.values()) {
          if (!r.alive) continue;
          if (segmentSphere(b.prev, b.pos, r.pos, HIT_RADIUS)) {
            hit = true;
            this.net.send({ t: 'hit', target: r.id, dmg: b.dmg });
            this.hitSpark(b.pos);
            this.ui.hitMarker();
            this.sound.hit();
            break;
          }
        }
      }
      if (hit || b.life <= 0 || b.pos.y < 0) {
        this.world.scene.remove(b.mesh);
        this.bullets.splice(i, 1);
      }
    }
  }

  private updateRemotes(dt: number) {
    const nowMs = this.snapNow + (performance.now() - this.snapRecv);
    const renderT = nowMs - 95;
    const qa = new THREE.Quaternion();
    const qb = new THREE.Quaternion();
    for (const r of this.remotes.values()) {
      if (!r.alive) {
        r.mesh.group.visible = false;
        r.tag.sprite.visible = false;
        continue;
      }
      const s = r.samples;
      if (!s.length) continue;
      let a = s[0];
      let b = s[s.length - 1];
      for (let i = 0; i < s.length - 1; i++) {
        if (s[i].t <= renderT && s[i + 1].t >= renderT) {
          a = s[i];
          b = s[i + 1];
          break;
        }
      }
      const span = Math.max(1, b.t - a.t);
      const f = clamp((renderT - a.t) / span, 0, 1);
      r.pos.set(
        a.p[0] + (b.p[0] - a.p[0]) * f,
        a.p[1] + (b.p[1] - a.p[1]) * f,
        a.p[2] + (b.p[2] - a.p[2]) * f,
      );
      qa.set(a.q[0], a.q[1], a.q[2], a.q[3]);
      qb.set(b.q[0], b.q[1], b.q[2], b.q[3]);
      r.quat.slerpQuaternions(qa, qb, f);
      r.mesh.group.visible = true;
      r.mesh.group.position.copy(r.pos);
      r.mesh.group.quaternion.copy(r.quat);
      r.tag.sprite.visible = true;
      r.tag.sprite.position.copy(r.pos);
      r.tag.sprite.position.y += 8.6;
      const d = dist([r.pos.x, r.pos.y, r.pos.z], this.pos);
      r.tag.update(r.hp / Math.max(1, r.maxHp), d);
      this.animateMesh(r.mesh, dt, 0.85, performance.now());
    }
  }

  private animateMesh(mesh: PlaneMesh | null, dt: number, throttle: number, now: number) {
    if (!mesh) return;
    mesh.prop.rotation.z += dt * (14 + throttle * 34);
    const pulse = 0.75 + throttle * 0.55 + Math.sin(now * 0.03) * 0.06;
    for (const g of mesh.glows) g.scale.setScalar(pulse);
    const blink = Math.sin(now * 0.006) > 0.2;
    mesh.navLights.forEach((l, i) => {
      (l.material as THREE.MeshBasicMaterial).opacity = blink ? 1 : 0.15;
      (l.material as THREE.MeshBasicMaterial).transparent = true;
      if (i === 0) l.visible = true;
    });
  }

  private applyOwnTransform() {
    if (!this.ownMesh) return;
    this.ownMesh.group.position.set(this.pos[0], this.pos[1], this.pos[2]);
    this.ownMesh.group.quaternion.set(this.visualQ[0], this.visualQ[1], this.visualQ[2], this.visualQ[3]);
  }

  private updateCamera(dt: number) {
    const cam = this.world.camera;
    if (this.mode === 'playing') {
      const offset = qRotate(this.visualQ, [0, 3.9, 14.8]);
      const desired = new THREE.Vector3(this.pos[0] + offset[0], this.pos[1] + offset[1], this.pos[2] + offset[2]);
      this.camPos.lerp(desired, 1 - Math.exp(-dt * 8));
      cam.position.copy(this.camPos);
      const up = qUp(this.visualQ);
      this.camUp.lerp(new THREE.Vector3(up[0], up[1], up[2]), 1 - Math.exp(-dt * 7)).normalize();
      cam.up.copy(this.camUp);
      const fwd = qForward(this.visualQ);
      const lookTarget = new THREE.Vector3(
        this.pos[0] + fwd[0] * 70,
        this.pos[1] + fwd[1] * 70 + 1.4,
        this.pos[2] + fwd[2] * 70,
      );
      this.camLook.lerp(lookTarget, 1 - Math.exp(-dt * 11));
      cam.lookAt(this.camLook);
      if (this.shake > 0.001) {
        cam.position.x += (Math.random() - 0.5) * this.shake * 1.4;
        cam.position.y += (Math.random() - 0.5) * this.shake * 1.4;
        this.shake *= Math.exp(-dt * 3.2);
      }
      const spec = planeOf(this.myPlane);
      const targetFov = 60 + clamp(this.speed / spec.speed, 0, 1.3) * 11;
      cam.fov += (targetFov - cam.fov) * (1 - Math.exp(-dt * 2.5));
      cam.updateProjectionMatrix();
    } else if (this.mode === 'dead') {
      const t = performance.now() * 0.00016;
      const radius = 42;
      cam.position.set(
        this.deathPos[0] + Math.cos(t) * radius,
        this.deathPos[1] + 22 + Math.sin(t * 0.7) * 6,
        this.deathPos[2] + Math.sin(t) * radius,
      );
      cam.up.set(0, 1, 0);
      cam.lookAt(this.deathPos[0], this.deathPos[1] + 4, this.deathPos[2]);
      cam.fov += (58 - cam.fov) * (1 - Math.exp(-dt * 2));
      cam.updateProjectionMatrix();
      if (this.shake > 0.001) {
        cam.position.x += (Math.random() - 0.5) * this.shake;
        cam.position.y += (Math.random() - 0.5) * this.shake;
        this.shake *= Math.exp(-dt * 2.5);
      }
    }
  }

  private updateMenu(dt: number) {
    this.menuT += dt;
    const t = this.menuT * 0.28;
    const radius = 220;
    const center: Vec3 = [0, 500, 0];
    const pos: Vec3 = [center[0] + Math.cos(t) * radius, center[1] + Math.sin(t * 0.7) * 14, center[2] + Math.sin(t) * radius];
    const tangent: Vec3 = norm([-Math.sin(t), Math.cos(t * 0.7) * 0.06, Math.cos(t)]);
    const q = qLookDir(tangent, -0.5);
    if (this.demoMesh) {
      this.demoMesh.group.visible = true;
      this.demoMesh.group.position.set(pos[0], pos[1], pos[2]);
      this.demoMesh.group.quaternion.set(q[0], q[1], q[2], q[3]);
      this.animateMesh(this.demoMesh, dt, 0.8, performance.now());
    }
    const camOff = qRotate(q, [-20, 7, 40]);
    const desired = new THREE.Vector3(pos[0] + camOff[0], pos[1] + camOff[1], pos[2] + camOff[2]);
    this.camPos.lerp(desired, 1 - Math.exp(-dt * 2.2));
    const cam = this.world.camera;
    cam.position.copy(this.camPos);
    cam.up.set(0, 1, 0);
    const fwd = qForward(q);
    this.camLook.lerp(new THREE.Vector3(pos[0] + fwd[0] * 30, pos[1] + fwd[1] * 30 + 2, pos[2] + fwd[2] * 30), 1 - Math.exp(-dt * 3));
    cam.lookAt(this.camLook);
    if (Math.abs(cam.fov - 58) > 0.1) {
      cam.fov += (58 - cam.fov) * (1 - Math.exp(-dt * 2));
      cam.updateProjectionMatrix();
    }
    this.world.update(dt, new THREE.Vector3(pos[0], pos[1], pos[2]));
  }

  // ------------------------------------------------------------------ effects

  private explode(pos: Vec3, power: number) {
    const p = new THREE.Vector3(pos[0], pos[1], pos[2]);
    for (let i = 0; i < 16; i++) {
      const dir = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.35, Math.random() - 0.5).normalize();
      const vel = dir.multiplyScalar((10 + Math.random() * 42) * power);
      const life = 0.55 + Math.random() * 0.9;
      this.addParticle(p.clone(), vel, life, 4 + Math.random() * 4, 18 + Math.random() * 20, this.fireTex, true);
    }
    for (let i = 0; i < 7; i++) {
      const dir = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.5, Math.random() - 0.5).normalize();
      const vel = dir.multiplyScalar(4 + Math.random() * 14);
      this.addParticle(p.clone(), vel, 1.3 + Math.random() * 1.2, 5 + Math.random() * 4, 26 + Math.random() * 22, this.smokeTex, false);
    }
  }

  private hitSpark(pos: THREE.Vector3) {
    for (let i = 0; i < 5; i++) {
      const vel = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize().multiplyScalar(16 + Math.random() * 26);
      this.addParticle(pos.clone(), vel, 0.18 + Math.random() * 0.2, 1.2 + Math.random() * 1.4, 4 + Math.random() * 6, this.fireTex, true);
    }
  }

  private muzzleAt(pos: Vec3) {
    const p = new THREE.Vector3(pos[0], pos[1], pos[2]);
    this.addParticle(p, new THREE.Vector3(0, 0, 0), 0.06, 2.4, 5.5, this.fireTex, true);
  }

  private addParticle(pos: THREE.Vector3, vel: THREE.Vector3, life: number, s0: number, s1: number, tex: THREE.Texture, additive: boolean) {
    if (this.particles.length > 210) return;
    const mat = new THREE.SpriteMaterial({
      map: tex,
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      opacity: 1,
    });
    const sprite = new THREE.Sprite(mat);
    sprite.position.copy(pos);
    sprite.scale.setScalar(s0);
    this.world.scene.add(sprite);
    this.particles.push({ sprite, vel: vel.clone(), life, maxLife: life, size0: s0, size1: s1 });
  }

  private updateParticles(dt: number) {
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      const t = 1 - p.life / p.maxLife;
      p.sprite.position.addScaledVector(p.vel, dt);
      p.vel.multiplyScalar(1 - dt * 1.6);
      p.sprite.position.y += dt * (p.size1 > 20 ? 2 : 0);
      const s = p.size0 + (p.size1 - p.size0) * t;
      p.sprite.scale.setScalar(s);
      p.sprite.material.opacity = clamp(1 - t, 0, 1) * 0.9;
      if (p.life <= 0) {
        this.world.scene.remove(p.sprite);
        p.sprite.material.dispose();
        this.particles.splice(i, 1);
      }
    }
  }

  // ------------------------------------------------------------------ loop

  private updateHud(now: number) {
    if (now - this.lastHud < 80) return;
    this.lastHud = now;
    const spec = planeOf(this.myPlane);
    const hpTarget = Math.max(0, this.hp);
    this.ui.updateFlight({
      speed: this.vel ? Math.hypot(this.vel[0], this.vel[1], this.vel[2]) : 0,
      throttle: this.throttle,
      alt: this.pos[1],
      hp: hpTarget,
      maxHp: this.maxHp,
      ammo: this.ammo,
      maxAmmo: MAX_AMMO,
      reloading: this.reloading,
      reloadPct: this.reloading ? clamp(1 - (this.reloadEnd - now) / RELOAD_MS, 0, 1) : 0,
      plane: this.myPlane,
      gforce: 0,
    });
    this.ui.setPing(this.ping);
    if (this.mode === 'dead') {
      this.ui.updateRespawn((this.respawnAtMs - now) / 1000);
    }
    void spec;
  }

  private drawMinimap(now: number) {
    if (now - this.lastMap < 90) return;
    this.lastMap = now;
    const contacts: Array<{ x: number; z: number; f: [number, number, number]; bot: boolean; id: string }> = [];
    for (const r of this.remotes.values()) {
      if (!r.alive) continue;
      const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(r.quat);
      contacts.push({ x: r.pos.x, z: r.pos.z, f: [fwd.x, fwd.y, fwd.z], bot: r.bot, id: r.id });
    }
    const f = qForward(this.visualQ);
    this.ui.drawMinimap(this.pos, f, contacts, this.myId);
  }

  private loop(now: number) {
    const dt = clamp((now - this.lastFrame) / 1000, 0.001, 0.05);
    this.lastFrame = now;

    if (this.mode === 'menu' && (this.ui.state === 'menu' || this.ui.state === 'hangar')) {
      this.updateMenu(dt);
    } else {
      if (this.mode === 'playing') this.updateFlight(dt, now);
      if (this.mode === 'dead') {
        this.updateRespawnCountdown(now);
      }
      this.updateRemotes(dt);
      this.updateCamera(dt);
      this.world.update(dt, new THREE.Vector3(this.pos[0], this.pos[1], this.pos[2]));
    }

    this.updateBullets(dt);
    this.updateParticles(dt);

    if (this.mode === 'playing' || this.mode === 'dead') {
      this.ui.setCrosshair(this.mouseScreen.x, this.mouseScreen.y, this.mode === 'playing' && this.ui.state === 'playing' && !this.showScore);
      this.updateHud(now);
      this.drawMinimap(now);
      this.sound.updateEngine(this.throttle, this.speed, planeOf(this.myPlane).speed, this.alive);
      if (now - this.lastPing > 2000) {
        this.lastPing = now;
        this.net.send({ t: 'ping', ts: now });
      }
    }

    this.world.render();
    requestAnimationFrame((t) => this.loop(t));
  }

  private updateRespawnCountdown(now: number) {
    const left = (this.respawnAtMs - now) / 1000;
    this.ui.updateRespawn(left);
    if (left <= 0) this.requestRespawn(false);
  }

  // ------------------------------------------------------------------ models

  private ensureOwnMesh() {
    if (!this.ownMesh) {
      this.ownMesh = createPlaneMesh(planeOf(this.myPlane));
      this.world.scene.add(this.ownMesh.group);
      this.ownMeshPlane = this.myPlane;
      return;
    }
    if (this.ownMeshPlane !== this.myPlane) {
      this.world.scene.remove(this.ownMesh.group);
      this.ownMesh = createPlaneMesh(planeOf(this.myPlane));
      this.ownMeshPlane = this.myPlane;
      this.world.scene.add(this.ownMesh.group);
    }
  }

  private createDemoMesh() {
    if (this.demoMesh) return;
    const plane = this.profile?.plane || this.myPlane || 'falcon';
    this.demoMesh = createPlaneMesh(planeOf(plane));
    this.demoMesh.group.position.set(0, 500, 0);
    this.world.scene.add(this.demoMesh.group);
  }

  private refreshDemoMesh() {
    if (!this.demoMesh) return;
    this.world.scene.remove(this.demoMesh.group);
    this.demoMesh = createPlaneMesh(planeOf(this.profile?.plane || this.myPlane));
    this.world.scene.add(this.demoMesh.group);
    if (this.mode !== 'menu') this.demoMesh.group.visible = false;
  }
}
