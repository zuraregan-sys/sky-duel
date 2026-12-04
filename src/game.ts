import * as THREE from 'three';
import { World } from './scene/world';
import { createPlaneMesh, NameTag, type PlaneMesh } from './scene/models';
import { UI } from './ui';
import { Net } from './net';
import { Sound } from './audio';
import { Reticle, type ReticleTarget } from './reticle';
import { SparkField } from './scene/streaks';
import { SmokeRibbons } from './scene/ribbons';
import { SpeedLines } from './speedlines';
import { PLANES, planeOf, type PlaneSpec, type WeaponProfile } from '../shared/planes';
import { terrainHeightAt } from '../shared/terrain';
import type { Profile, RosterEntry, ServerMsg, SnapshotEntry } from '../shared/protocol';
import {
  add,
  clamp,
  cross,
  dist,
  dot,
  len,
  norm,
  qAxis,
  qConj,
  qForward,
  qLookDir,
  qLookDirWithUp,
  qMul,
  qRight,
  qRotate,
  qRotateTowards,
  qUp,
  scale,
  sub,
  lerpVec,
  type Quat,
  type Vec3,
} from '../shared/math';
import {
  classifyHit,
  clampHitLocal,
  controlFactor,
  emptySystems,
  engineFactor,
  stabilityFactor,
  worstSystem,
  type HitZone,
  type Systems,
} from '../shared/damage';
import { formatNumber, t } from './i18n';

const RELOAD_MS = 2800;
const RESPAWN_MS = 4200;
const HIT_RADIUS = 10.5;
const WORLD_SOFT_LIMIT = 6100;

type I18nKey = Parameters<typeof t>[0];
const zoneLabel = (zone: string) => t(`zone.${zone}` as I18nKey);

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
  systems: Systems;
  lastSmoke: number;
  lastHoleSmoke: number;
  lastFireAt: number;
  lastVapor: number;
}

interface Bullet {
  mesh: THREE.Mesh;
  trail: THREE.Line;
  trailPts: THREE.Vector3[];
  pos: THREE.Vector3;
  prev: THREE.Vector3;
  vel: THREE.Vector3;
  life: number;
  mine: boolean;
  dmg: number;
}

interface Wreck {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  spin: THREE.Vector3;
  life: number;
  maxLife: number;
}

/** A shot-down airframe that keeps burning and spiralling to the ground. */
interface FallingWreck {
  id: string;
  group: THREE.Group;
  vel: THREE.Vector3;
  spin: THREE.Vector3;
  age: number;
  maxAge: number;
  plane: string;
  jet: boolean;
  phase: number;
  lastTrail: number;
  nextBlast: number;
  nextDebris: number;
  flames: Array<{ sprite: THREE.Sprite; base: number }>;
}

interface Ripple {
  mesh: THREE.Mesh;
  life: number;
  maxLife: number;
  from: number;
  to: number;
}

/** A thin additive polyline streaming back from one wingtip. */
interface VaporTrail {
  line: THREE.Line;
  geo: THREE.BufferGeometry;
  pts: Float32Array;
  cols: Float32Array;
  ages: Float32Array;
  count: number;
  cap: number;
  lastEmit: number;
}

interface PendingBlast {
  at: number;
  pos: Vec3;
  power: number;
}

interface MissileVisual {
  id: string;
  group: THREE.Group;
  flame: THREE.Mesh;
  glow: THREE.Sprite;
  pos: THREE.Vector3;
  dir: THREE.Vector3;
  targetPos: THREE.Vector3;
  targetDir: THREE.Vector3;
  speed: number;
  burn: number;
  lastTrail: number;
}

interface DebrisPart {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  spin: THREE.Vector3;
  life: number;
}

interface Particle {
  sprite: THREE.Sprite;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
  size0: number;
  size1: number;
  opacity: number;
  age: number;
  spin: number;
  phase: number;
  swirl: number;
  rise: number;
  drag: number;
  gravity: number;
  additive: boolean;
  /** Fade exponent: lower values hold their opacity longer. */
  fadeK: number;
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

function puffTexture(fire: boolean, seed: number): THREE.Texture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);
  let state = seed * 9301 + 49297;
  const rnd = () => {
    state = (state * 9301 + 49297) % 233280;
    return state / 233280;
  };
  const half = size / 2;

  // Overlapping soft lobes make each puff irregular instead of a single disc.
  const lobes = fire ? 11 : 8;
  for (let i = 0; i < lobes; i++) {
    const ang = rnd() * Math.PI * 2;
    const dist = rnd() * size * 0.26;
    const x = half + Math.cos(ang) * dist;
    const y = half + Math.sin(ang) * dist * (fire ? 0.75 : 1);
    const r = fire ? size * (0.11 + rnd() * 0.16) : size * (0.13 + rnd() * 0.21);
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    if (fire) {
      const a = 0.18 + rnd() * 0.26;
      g.addColorStop(0, `rgba(255,255,255,${a})`);
      g.addColorStop(0.35, `rgba(255,242,205,${a * 0.75})`);
      g.addColorStop(0.72, `rgba(255,172,82,${a * 0.35})`);
      g.addColorStop(1, 'rgba(255,80,20,0)');
    } else {
      const a = 0.1 + rnd() * 0.2;
      g.addColorStop(0, `rgba(255,255,255,${a})`);
      g.addColorStop(0.5, `rgba(255,255,255,${a * 0.5})`);
      g.addColorStop(1, 'rgba(255,255,255,0)');
    }
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }

  // Dense centre: hot for fire, soft body for smoke.
  const core = ctx.createRadialGradient(half, half, 0, half, half, size * (fire ? 0.23 : 0.31));
  if (fire) {
    core.addColorStop(0, 'rgba(255,255,255,0.7)');
    core.addColorStop(0.4, 'rgba(255,245,210,0.28)');
    core.addColorStop(1, 'rgba(255,180,90,0)');
  } else {
    core.addColorStop(0, 'rgba(255,255,255,0.22)');
    core.addColorStop(0.55, 'rgba(255,255,255,0.1)');
    core.addColorStop(1, 'rgba(255,255,255,0)');
  }
  ctx.fillStyle = core;
  ctx.fillRect(0, 0, size, size);

  if (fire) {
    // Licking tongues give the flame a hard, directional silhouette instead of
    // the cotton-ball look of a single radial gradient.
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 16; i++) {
      const ang = rnd() * Math.PI * 2;
      const dist = size * (0.12 + rnd() * 0.24);
      const rx = size * (0.04 + rnd() * 0.08);
      const ry = size * (0.12 + rnd() * 0.22);
      ctx.save();
      ctx.translate(half + Math.cos(ang) * dist, half + Math.sin(ang) * dist);
      ctx.rotate(ang);
      const tg = ctx.createRadialGradient(0, 0, 0, 0, 0, ry);
      tg.addColorStop(0, 'rgba(255,252,232,0.5)');
      tg.addColorStop(0.38, 'rgba(255,216,126,0.26)');
      tg.addColorStop(0.74, 'rgba(255,122,34,0.1)');
      tg.addColorStop(1, 'rgba(220,58,8,0)');
      ctx.fillStyle = tg;
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  // Erode the outer edge so the sprite reads as a wisp rather than a circle.
  ctx.globalCompositeOperation = 'destination-out';
  const erodes = fire ? 20 : 22;
  for (let i = 0; i < erodes; i++) {
    const ang = rnd() * Math.PI * 2;
    const dist = size * (0.27 + rnd() * 0.21);
    const x = half + Math.cos(ang) * dist;
    const y = half + Math.sin(ang) * dist;
    const r = size * (0.04 + rnd() * 0.11);
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(0,0,0,${0.1 + rnd() * 0.35})`);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  ctx.globalCompositeOperation = 'source-over';

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Flat, jagged sheet-metal plate used for tumbling wreckage. */
function shardGeometry(): THREE.BufferGeometry {
  const v = [
    -0.52, -0.3, 0.02,
    0.18, -0.5, -0.03,
    0.52, 0.06, 0.04,
    -0.52, -0.3, 0.02,
    0.52, 0.06, 0.04,
    -0.08, 0.24, -0.05,
    -0.08, 0.24, -0.05,
    0.52, 0.06, 0.04,
    0.24, 0.52, 0.03,
    -0.08, 0.24, -0.05,
    0.24, 0.52, 0.03,
    -0.36, 0.44, -0.02,
  ];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  geo.computeVertexNormals();
  return geo;
}

function shockwaveTexture(): THREE.Texture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  const half = size / 2;
  const g = ctx.createRadialGradient(half, half, size * 0.22, half, half, size * 0.49);
  g.addColorStop(0, 'rgba(255,255,255,0)');
  g.addColorStop(0.55, 'rgba(255,255,255,0)');
  g.addColorStop(0.72, 'rgba(255,255,255,0.45)');
  g.addColorStop(0.82, 'rgba(255,255,255,0.85)');
  g.addColorStop(0.9, 'rgba(255,255,255,0.3)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);

  // Break the ring so it reads as a shockwave rather than a perfect bubble.
  ctx.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 36; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = size * (0.28 + Math.random() * 0.2);
    const x = half + Math.cos(a) * r;
    const y = half + Math.sin(a) * r;
    const er = size * (0.015 + Math.random() * 0.07);
    const eg = ctx.createRadialGradient(x, y, 0, x, y, er);
    eg.addColorStop(0, `rgba(0,0,0,${0.2 + Math.random() * 0.6})`);
    eg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = eg;
    ctx.fillRect(0, 0, size, size);
  }
  ctx.globalCompositeOperation = 'source-over';

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function closestOnSegment(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3): THREE.Vector3 {
  const ab = new THREE.Vector3().subVectors(b, a);
  const t = clamp(new THREE.Vector3().subVectors(c, a).dot(ab) / Math.max(1e-6, ab.lengthSq()), 0, 1);
  return a.clone().addScaledVector(ab, t);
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
  private canvasEl!: HTMLCanvasElement;
  private speedFx: SpeedLines;
  private ui: UI;
  private net = new Net();
  private sound = new Sound();
  private reticle!: Reticle;

  // identity
  private myId = '';
  private profile: Profile | null = null;
  private myName = t('menu.callsignPlaceholder');
  private wantsPlay = false;
  private reconnecting = false;

  // local aircraft
  private myPlane = 'mustang';
  private pos: Vec3 = [0, 520, 0];
  private q: Quat = qLookDir([0, 0, -1]);
  private visualQ: Quat = this.q;
  private vel: Vec3 = [0, 0, -120];
  private speed = 120;
  private throttle = 0.75;
  private throttleTarget = 0.75;
  /** Afterburner fuel, 0..1, and the smoothed visual/thrust amount. */
  private boost = 1;
  private boostAmount = 0;
  private boostLocked = false;
  private touchBoost = false;
  private bank = 0;
  private roll = 0;
  /** Extra model-only attitude offsets driven by the mouse aim. */
  private visualPitch = 0;
  private visualYaw = 0;
  private modelQ: Quat = this.q;
  private pointerLocked = false;
  private lockExitAt = 0;
  private shakePhase = 0;
  private buffetPhase = 0;
  private hp = 100;
  private maxHp = 100;
  private alive = false;
  private ammo = 0;
  private maxAmmo = 90;
  private reloading = false;
  private reloadEnd = 0;
  private nextShot = 0;
  private shake = 0;
  private hitKick = new THREE.Vector3();
  private hitKickRoll = 0;
  private vibePhase = 0;
  private lastVapor = 0;
  private speedLines: THREE.LineSegments | null = null;
  private speedLinePts: Float32Array | null = null;
  private speedLineCount = 0;
  private speedLinePrimed = false;
  private vaporTrails = new Map<string, VaporTrail>();
  private sparks!: SparkField;
  private ribbons!: SmokeRibbons;
  private crashAt = 0;
  private systems: Systems = emptySystems();
  private stallAmount = 0;
  private stallHoldUntil = 0;
  private stick = 0;
  private gForce = 1;
  private lastLocalHitAt = 0;
  private lastKillFlashAt = 0;
  private lastVibrate = 0;
  private lastHurtSound = 0;
  private reticleTargetId = '';
  private lastSmokeAt = 0;
  private lastHoleSmokeAt = 0;
  private lastCriticalFireAt = 0;
  private lastCrashBurstAt = 0;
  private lastAlarmAt = 0;

  // mode
  private mode: 'menu' | 'playing' | 'dead' | 'hangar' = 'menu';
  private paused = false;
  private respawnAtMs = 0;
  private lastRespawnReq = 0;
  private pendingLaunch = false;
  private launchRetryAt = 0;
  private deathPos: Vec3 = [0, 0, 0];
  private spectateId = '';

  // input
  private keys = new Set<string>();
  private firing = false;
  private mouse = new THREE.Vector2(0, 0);
  private mousePrev = new THREE.Vector2(0, 0);
  private mouseLean = 0;
  private idleSeed = Math.random() * Math.PI * 2;
  private mouseScreen = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
  private aim: Vec3 = [0, 0, -1];
  private showScore = false;
  private touchMode = false;
  private maxParticles = 620;
  private maxBullets = 240;

  // rendering
  private ownMesh: PlaneMesh | null = null;
  private ownMeshPlane = '';
  private demoMesh: PlaneMesh | null = null;
  private remotes = new Map<string, Remote>();
  private bullets: Bullet[] = [];
  private particles: Particle[] = [];
  private wrecks: Wreck[] = [];
  private ripples: Ripple[] = [];
  private pendingBlasts: PendingBlast[] = [];
  private missileVisuals = new Map<string, MissileVisual>();
  private fallingWrecks: FallingWreck[] = [];
  private debrisParts: DebrisPart[] = [];
  private lockState = { target: '', pct: 0, ready: false, ammo: 0, reload: 0, reason: '' };
  private lastLockRequest = 0;
  private lastLockTarget = '';
  private lastWarnAt = 0;
  private incomingLockWarned = false;
  private lastMissileAlarmAt = 0;
  private nextWarBoom = 0;
  private bulletGeo = new THREE.BoxGeometry(0.26, 0.26, 9);
  private bulletGlowGeo = new THREE.BoxGeometry(0.72, 0.72, 19);
  private mslQ = new THREE.Quaternion();
  private tracerCache = new Map<
    string,
    { mesh: THREE.MeshBasicMaterial; glow: THREE.MeshBasicMaterial; trail: THREE.LineBasicMaterial }
  >();
  private fireTextures = [puffTexture(true, 3), puffTexture(true, 7), puffTexture(true, 11)];
  private fireTex = this.fireTextures[0];
  private smokeTextures = [puffTexture(false, 5), puffTexture(false, 13), puffTexture(false, 21), puffTexture(false, 29)];
  private smokeTex = this.smokeTextures[0];
  private splashTex = radialTexture('rgba(255,255,255,0.95)', 'rgba(170,230,255,0.6)', 'rgba(120,200,235,0)');
  private wreckGeo = shardGeometry();
  private wreckMats = new Map<string, THREE.MeshStandardMaterial>();
  private shockwaveTex = shockwaveTexture();
  private ringTex = (() => {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(64, 64, 24, 64, 64, 62);
    g.addColorStop(0, 'rgba(255,255,255,0)');
    g.addColorStop(0.55, 'rgba(255,255,255,0)');
    g.addColorStop(0.78, 'rgba(255,255,255,0.75)');
    g.addColorStop(0.92, 'rgba(255,255,255,0.3)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  })();
  private blastLight: THREE.PointLight;
  private ownShadow: THREE.Mesh;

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
  private clockOffset = 0;
  private clockInit = false;
  private lastSnapAt = 0;
  private menuT = 0;
  private connectingTimer = 0;

  constructor() {
    this.touchMode = window.matchMedia('(pointer: coarse)').matches;
    this.maxParticles = this.touchMode ? 320 : 620;
    this.maxBullets = this.touchMode ? 180 : 240;
    const canvas = document.getElementById('scene') as HTMLCanvasElement;
    this.canvasEl = canvas;
    this.world = new World(canvas);
    this.speedFx = new SpeedLines(document.getElementById('speedlines') as HTMLCanvasElement, this.touchMode);
    this.initSpeedLines();
    for (const tex of this.smokeTextures) {
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
    }
    this.sparks = new SparkField(this.world.scene, this.touchMode ? 150 : 280);
    this.ribbons = new SmokeRibbons(this.world.scene, this.smokeTex);
    this.ui = new UI(document.getElementById('ui')!);
    this.reticle = new Reticle(this.ui.reticleCanvas);

    this.loadIdentity();
    if (this.profile) {
      this.ui.renderProfile(this.profile);
    } else {
      this.ui.renderProfile(this.defaultProfile());
    }
    this.ui.focusName();
    this.ui.setMuted(false);

    // One reusable blast light: adding/removing lights at runtime would force
    // shader recompiles, so it lives in the scene at zero intensity.
    this.blastLight = new THREE.PointLight(0xffb066, 0, 950, 2);
    this.blastLight.position.set(0, -500, 0);
    this.world.scene.add(this.blastLight);

    // A soft contact shadow on the sea. The water shader does not receive the
    // shadow map, so this fake blob supplies the missing depth cue.
    const shadowTex = radialTexture('rgba(0,0,0,0.55)', 'rgba(0,0,0,0.24)', 'rgba(0,0,0,0)');
    this.ownShadow = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false, opacity: 0.4 }),
    );
    this.ownShadow.rotation.x = -Math.PI / 2;
    this.ownShadow.renderOrder = 1;
    this.ownShadow.visible = false;
    this.world.scene.add(this.ownShadow);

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
      owned: ['mustang'],
      plane: 'mustang',
      kills: 0,
      deaths: 0,
    };
  }

  private setupUI() {
    this.ui.onPlay = () => this.play();
    this.ui.onBuy = (plane) => {
      if (!this.net.connected) {
        this.ui.toast(t('toast.notConnected'), t('toast.notConnectedHangar'), 'bad');
        return;
      }
      this.net.send({ t: 'buy', plane });
    };
    this.ui.onSelect = (plane) => {
      if (!this.net.connected) {
        this.ui.toast(t('toast.notConnected'), t('toast.notConnectedHangar'), 'bad');
        return;
      }
      this.net.send({ t: 'select', plane });
    };
    this.ui.onRedeploy = () => {
      this.lockPointer();
      this.requestRespawn(true);
    };
    this.ui.onLaunch = () => this.launchFromHangar();
    this.ui.onCloseHangar = () => this.closeHangar();
    this.ui.onResume = () => this.setPaused(false);
    this.ui.onPauseHangar = () => {
      this.setPaused(false);
      this.enterHangar();
    };
    this.ui.onResetProgress = () => this.resetProgress();
    this.ui.onToggleMute = () => {
      const next = !this.sound.muted;
      this.sound.setMuted(next);
      this.ui.setMuted(next);
    };
    this.ui.onTouchSteer = (x, y) => {
      if (this.mode !== 'playing' || this.paused) return;
      const nx = clamp(x, -1, 1);
      const ny = clamp(y, -1, 1);
      this.mouse.set(nx * 0.95, ny * 0.95);
      this.mousePrev.copy(this.mouse);
      this.mouseScreen.x = (nx * 0.5 + 0.5) * window.innerWidth;
      this.mouseScreen.y = (0.5 - ny * 0.5) * window.innerHeight;
    };
    this.ui.onTouchSteerEnd = () => {
      this.mouse.set(0, 0);
      this.mousePrev.set(0, 0);
      this.mouseLean = 0;
      this.mouseScreen.x = window.innerWidth / 2;
      this.mouseScreen.y = window.innerHeight / 2;
    };
    this.ui.onTouchFire = (down) => {
      if (this.mode !== 'playing' || this.paused) {
        this.firing = false;
        return;
      }
      this.firing = down;
      if (down) this.sound.init();
    };
    this.ui.onTouchMissile = () => this.fireMissile();
    this.ui.onTouchReload = () => {
      if (this.mode === 'playing') this.startReload(performance.now());
    };
    this.ui.onTouchLook = (down) => {
      if (down) this.keys.add('KeyC');
      else this.keys.delete('KeyC');
    };
    this.ui.onTouchThrottle = (dir, down) => {
      const key = dir > 0 ? 'KeyW' : 'KeyS';
      if (down) this.keys.add(key);
      else this.keys.delete(key);
    };
    this.ui.onTouchBoost = (down) => {
      this.touchBoost = down;
    };
    this.ui.onTouchPause = () => {
      if (this.mode === 'playing' || this.mode === 'dead') this.setPaused(!this.paused);
    };
    this.ui.onTouchScore = () => {
      this.showScore = !this.showScore;
      this.ui.showScore(this.showScore, this.ui.getRoster(), this.myId);
    };
  }

  private setupNet() {
    this.net.onOpen = () => {
      const plane = this.profile?.plane || 'mustang';
      this.net.send({ t: 'hello', id: this.myId, name: this.myName, plane });
    };
    this.net.onMessage = (m) => this.onServer(m);
    this.net.onClose = () => {
      if (!this.wantsPlay) return;
      this.ui.showConnecting(t('connect.lost'));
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
      if (this.paused && e.code !== 'Escape') return;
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
        if (this.ui.state === 'hangar') {
          if (this.mode === 'menu') this.ui.closeHangar();
          else this.launchFromHangar();
        } else if (this.mode === 'menu') {
          this.ui.showHangar(this.profile);
        } else if (this.mode === 'playing' || this.mode === 'dead') {
          this.enterHangar();
        }
        return;
      }
      if (e.code === 'Escape') {
        // The browser may deliver this same Esc that just exited pointer lock;
        // it is already handled by the pause above, so don't immediately resume.
        if (this.paused && performance.now() - this.lockExitAt < 350) return;
        if (this.paused) {
          this.setPaused(false);
          return;
        }
        if (this.ui.state === 'hangar') {
          if (this.mode === 'menu') this.ui.closeHangar();
          else this.launchFromHangar();
          return;
        }
        if (this.showScore) {
          this.showScore = false;
          this.ui.showScore(false, [], this.myId);
          return;
        }
        if (this.mode === 'playing' || this.mode === 'dead') {
          this.setPaused(true);
          return;
        }
        return;
      }
      if (e.code === 'Enter' && this.mode === 'menu' && this.ui.state === 'menu') {
        this.play();
        return;
      }
      if (e.code === 'KeyF' && this.mode === 'playing' && !this.paused) {
        this.fireMissile();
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
      this.touchBoost = false;
      this.showScore = false;
      this.ui.showScore(false, [], this.myId);
    });
    window.addEventListener('mousemove', (e) => {
      if (this.touchMode) return;
      if (document.pointerLockElement === this.canvasEl) {
        // Pointer lock: move a virtual cursor with relative mouse motion. The OS
        // cursor stays hidden and cannot wander onto another monitor.
        const dx = e.movementX || 0;
        const dy = e.movementY || 0;
        this.mouse.x = clamp(this.mouse.x + dx / (window.innerWidth / 2), -1, 1);
        this.mouse.y = clamp(this.mouse.y - dy / (window.innerHeight / 2), -1, 1);
      } else {
        this.mouse.x = (e.clientX / window.innerWidth) * 2 - 1;
        this.mouse.y = -(e.clientY / window.innerHeight) * 2 + 1;
      }
      this.mouseScreen.x = (this.mouse.x * 0.5 + 0.5) * window.innerWidth;
      this.mouseScreen.y = (0.5 - this.mouse.y * 0.5) * window.innerHeight;
    });
    window.addEventListener('mousedown', (e) => {
      if (this.touchMode) return;
      if (e.button !== 0) return;
      if (this.paused) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest && el.closest('button, input, .screen.hangar, .pause, .mobile-controls')) return;
      if (this.mode !== 'playing') return;
      if (!document.pointerLockElement) this.lockPointer();
      this.firing = true;
      this.sound.init();
    });
    window.addEventListener('mouseup', (e) => {
      if (this.touchMode) return;
      if (e.button === 0) this.firing = false;
    });
    window.addEventListener('contextmenu', (e) => e.preventDefault());
    document.addEventListener('pointerlockchange', () => this.onPointerLockChange());
    document.addEventListener('pointerlockerror', () => {
      this.pointerLocked = false;
    });
  }

  private lockPointer() {
    if (this.touchMode) return;
    if (document.pointerLockElement === this.canvasEl) return;
    try {
      const request = this.canvasEl.requestPointerLock() as unknown as Promise<void> | undefined;
      if (request && typeof request.catch === 'function') void request.catch(() => {});
    } catch {
      // Pointer lock can be rejected without a user gesture; the fallback is a
      // normal visible cursor with absolute aim.
    }
  }

  private releasePointer() {
    if (document.pointerLockElement) document.exitPointerLock();
  }

  private onPointerLockChange() {
    const locked = document.pointerLockElement === this.canvasEl;
    this.pointerLocked = locked;
    document.documentElement.classList.toggle('pointer-locked', locked);
    if (locked) {
      this.mouse.set(0, 0);
      this.mousePrev.set(0, 0);
      this.mouseLean = 0;
      this.visualPitch = 0;
      this.visualYaw = 0;
      this.mouseScreen.x = window.innerWidth / 2;
      this.mouseScreen.y = window.innerHeight / 2;
      return;
    }
    this.firing = false;
    // Esc or a lost capture releases the mouse: pause so the player can click
    // the UI instead of accidentally shooting or clicking the desktop.
    this.lockExitAt = performance.now();
    if (this.mode === 'playing' && !this.paused) this.setPaused(true);
  }

  private fireMissile() {
    if (this.mode !== 'playing' || this.paused) return;
    if (this.lockState.ready && this.lockState.ammo > 0 && this.lockState.target) {
      this.net.send({ t: 'missile', target: this.lockState.target });
    } else {
      this.ui.toast(t('toast.noLock'), this.lockState.reason || t('toast.noLockSub'), 'bad');
    }
  }

  // ------------------------------------------------------------------ flow

  private play() {
    if (this.mode !== 'menu') return;
    const name = this.ui.getName().replace(/[^A-Za-z0-9 _-]/g, '').slice(0, 14) || this.myName;
    this.myName = name;
    localStorage.setItem('skyduel:name', name);
    this.sound.init();
    this.wantsPlay = true;
    this.lockPointer();
    this.ui.showConnecting(t('connect.title'));
    this.net.connect();
    clearTimeout(this.connectingTimer);
    this.connectingTimer = window.setTimeout(() => {
      if (!this.net.connected && this.ui.state === 'menu') {
        this.ui.hideConnecting();
        this.ui.toast(t('toast.connFailed'), t('toast.connFailedSub'), 'bad');
        this.wantsPlay = false;
        this.releasePointer();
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
        this.ui.toast(
          t('toast.welcome'),
          this.touchMode ? t('toast.welcomeSubTouch') : t('toast.welcomeSubDesktop'),
        );
        break;
      }
      case 'spawn':
        this.pendingLaunch = false;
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
        this.onEnemyShot(m.id, m.p, m.d, m.s, m.n ?? 1);
        break;
      case 'lock':
        this.lockState.target = m.target || '';
        this.lockState.pct = m.pct;
        this.lockState.ready = m.ready;
        this.lockState.ammo = m.ammo;
        this.lockState.reload = m.reload ?? 0;
        this.lockState.reason = m.reasonKey ? t(m.reasonKey as I18nKey) : m.reason || '';
        this.sound.lockWarning(
          'own',
          !!m.target && m.ammo > 0,
          m.ready,
          m.pct,
          m.lockTime ?? 2.2,
          m.target || '',
        );
        break;
      case 'warn':
        this.onLockWarning(m);
        break;
      case 'msl':
        this.onMissileUpdate(m);
        break;
      case 'mslend':
        this.onMissileEnd(m);
        break;
      case 'weather':
        this.world.setWeather(m.kind);
        this.ui.setWeather(m.kind);
        this.sound.setWeather(m.kind);
        if (m.kind === 'storm') this.ui.toast(t('toast.thunderstorm'), t('toast.thunderstormSub'), 'bad');
        else if (m.kind === 'rain') this.ui.toast(t('toast.rain'), t('toast.rainSub'), 'normal');
        break;
      case 'lightning':
        this.onLightning(m);
        break;
      case 'dmg':
        if (m.id === this.myId) {
          const now = performance.now();
          const before = this.hp;
          this.hp = m.hp;
          const dmg = Math.max(1, before - m.hp);
          const severity = clamp(dmg / 42, 0.35, 1.5);
          const hit = new THREE.Vector3(m.p[0], m.p[1], m.p[2]);

          // Directional feedback: kick the camera away from the hit, jolt the
          // roll slightly and flash an arrow toward the impact.
          const cam = this.world.camera;
          const toHit = hit.clone().sub(cam.position);
          const hitDist = Math.max(1, toHit.length());
          toHit.multiplyScalar(1 / hitDist);
          const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0);
          const up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
          const angle = Math.atan2(toHit.dot(right), toHit.dot(up));
          this.hitKick.addScaledVector(toHit, -severity * 1.7);
          if (this.hitKick.length() > 3) this.hitKick.setLength(3);
          this.hitKickRoll += (Math.random() - 0.5) * severity * 0.05;
          this.ui.hitDirection(angle, severity);
          this.ui.damageFlash(severity);
          this.shake = Math.min(1.6, this.shake + severity * (m.zone === 'engine' ? 0.5 : 0.34));
          // A small physical jolt through the airframe, not just the camera.
          const jolt = new THREE.Quaternion().setFromEuler(
            new THREE.Euler(
              (Math.random() - 0.5) * 0.035 * severity,
              (Math.random() - 0.5) * 0.035 * severity,
              (Math.random() - 0.5) * 0.05 * severity,
            ),
          );
          const jolted = new THREE.Quaternion(this.q[0], this.q[1], this.q[2], this.q[3]).multiply(jolt);
          this.q = [jolted.x, jolted.y, jolted.z, jolted.w];
          const activation = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
          if (this.touchMode && navigator.vibrate && (!activation || activation.isActive) && now - this.lastVibrate > 90) {
            this.lastVibrate = now;
            navigator.vibrate(Math.round(18 + severity * 46));
          }
          if (severity > 0.75 || now - this.lastHurtSound > 220) {
            this.lastHurtSound = now;
            this.sound.hurt();
          } else {
            this.sound.hit(m.zone ?? 'fuselage');
          }

          const local = qRotate(qConj(this.modelQ), sub(m.p, this.pos));
          this.ownMesh?.addHole(local, m.zone ?? 'fuselage');
          const ownChance = Math.min(0.7, 0.16 + planeOf(this.myPlane).dmg / 40);
          if (this.ownMesh && Math.random() < ownChance) {
            this.detachDebris(this.ownMesh, m.zone ?? 'fuselage', this.pos, this.modelQ, this.vel);
          }
          // Visible impact on the airframe itself.
          this.hitSpark(hit);
          this.muzzleAt(m.p, '#ffcf86', 0.6);
          this.addParticle(
            hit.clone(),
            new THREE.Vector3((Math.random() - 0.5) * 3, 1 + Math.random() * 2, (Math.random() - 0.5) * 3),
            0.55,
            1.3,
            4.5,
            this.smokeTex,
            false,
            0x4c4e50,
            0.5,
          );
        } else {
          const r = this.remotes.get(m.id);
          if (r) {
            const local = qRotate(qConj([r.quat.x, r.quat.y, r.quat.z, r.quat.w]), [
              m.p[0] - r.pos.x,
              m.p[1] - r.pos.y,
              m.p[2] - r.pos.z,
            ]);
            r.mesh.addHole(local, m.zone ?? 'fuselage');
            const remoteChance = Math.min(0.7, 0.16 + planeOf(r.plane).dmg / 40);
            if (Math.random() < remoteChance) {
              const rq: Quat = [r.quat.x, r.quat.y, r.quat.z, r.quat.w];
              const rspeed = r.samples[r.samples.length - 1]?.s ?? 0;
              this.detachDebris(r.mesh, m.zone ?? 'fuselage', [r.pos.x, r.pos.y, r.pos.z], rq, scale(qForward(rq), rspeed));
            }
            if (m.by !== this.myId) this.hitSpark(new THREE.Vector3(m.p[0], m.p[1], m.p[2]));
          }
          if (m.by === this.myId) {
            if (performance.now() - this.lastLocalHitAt > 260) {
              this.ui.hitMarker();
              this.sound.hit(m.zone);
            }
            if (m.zone === 'pilot') this.ui.toast(t('toast.cockpitHit'), t('toast.cockpitHitSub'), 'good');
          }
        }
        break;
      case 'sys': {
        const empty = m.sys.engine === 0 && m.sys.wingL === 0 && m.sys.wingR === 0 && m.sys.tail === 0;
        if (m.id === this.myId) {
          const prev = this.systems;
          if (empty && (prev.engine || prev.wingL || prev.wingR || prev.tail)) this.ownMesh?.resetDamage();
          this.systems = m.sys;
          this.ui.setSystems(m.sys);
          this.ownMesh?.applySystems(m.sys);
          if (m.sys.engine >= 3 && prev.engine < 3) {
            this.ui.toast(t('toast.engineOut'), t('toast.engineOutSub'), 'bad');
          }
          this.onSystemsChanged(prev, m.sys, this.pos, this.modelQ, this.myPlane);
          const worst = worstSystem(m.sys);
          if (worst >= 2 && performance.now() - this.lastAlarmAt > 1500) {
            this.lastAlarmAt = performance.now();
            this.sound.alarm();
          }
        } else {
          const r = this.remotes.get(m.id);
          if (r) {
            const prev = r.systems;
            if (empty && (prev.engine || prev.wingL || prev.wingR || prev.tail)) r.mesh.resetDamage();
            r.systems = m.sys;
            r.mesh.applySystems(m.sys);
            this.onSystemsChanged(
              prev,
              m.sys,
              [r.pos.x, r.pos.y, r.pos.z],
              [r.quat.x, r.quat.y, r.quat.z, r.quat.w],
              r.plane,
            );
          }
        }
        break;
      }
      case 'kill':
        this.onKill(m);
        break;
      case 'levelup': {
        this.sound.levelUp();
        this.ui.toast(t('toast.levelUp', { level: m.level }), t('toast.levelUpSub'), 'good');
        for (const id of m.unlocked) {
          const spec = planeOf(id);
          const price = spec.price === 0 ? t('common.free') : `$${formatNumber(spec.price)}`;
          this.ui.toast(t('toast.unlocked'), `${spec.name} — ${price}`, 'good');
        }
        this.ui.renderProfile(this.profile);
        break;
      }
      case 'notice':
        this.ui.toast(this.noticeText(m));
        break;
      case 'buy':
        if (m.ok) {
          const spec = planeOf(m.plane);
          this.ui.toast(t('toast.purchased'), spec.name);
          this.ui.renderProfile(this.profile);
        } else {
          this.ui.toast(t('toast.purchaseFailed'), m.error || t('common.unknownError'), 'bad');
        }
        break;
      case 'pong':
        this.ping = performance.now() - m.ts;
        break;
    }
  }

  private noticeText(m: Extract<ServerMsg, { t: 'notice' }>): string {
    if (!m.key) return m.text;
    const base = t(m.key as I18nKey, m.vars);
    if (m.key === 'notice.lockNotReady' && m.reasonKey) {
      return `${base} — ${t(m.reasonKey as I18nKey)}`;
    }
    return base;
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
    this.paused = false;
    this.ui.hidePause();
    this.myPlane = self.plane || this.myPlane;
    const spec = planeOf(this.myPlane);
    this.pos = [...self.p] as Vec3;
    this.q = [...self.q] as Quat;
    this.visualQ = [...self.q] as Quat;
    this.modelQ = [...self.q] as Quat;
    this.vel = scale(qForward(this.q), spec.speed * 0.7);
    this.speed = spec.speed * 0.7;
    this.throttle = 0.75;
    this.throttleTarget = 0.75;
    this.boost = 1;
    this.boostAmount = 0;
    this.boostLocked = false;
    this.bank = 0;
    this.roll = 0;
    this.visualPitch = 0;
    this.visualYaw = 0;
    this.shake = 0;
    this.shakePhase = 0;
    this.hitKick.set(0, 0, 0);
    this.hitKickRoll = 0;
    this.buffetPhase = 0;
    this.hp = spec.hp;
    this.maxHp = spec.hp;
    this.alive = true;
    this.maxAmmo = spec.ammo;
    this.ammo = this.maxAmmo;
    this.lockState = { target: '', pct: 0, ready: false, ammo: spec.missiles, reload: 0, reason: '' };
    this.lastLockTarget = '';
    this.reloading = false;
    this.nextShot = 0;
    this.shake = 0;
    this.stick = 0;
    this.stallAmount = 0;
    this.stallHoldUntil = 0;
    this.gForce = 1;
    this.systems = emptySystems();
    this.aim = qForward(this.q);
    this.respawnAtMs = 0;
    this.deathPos = [...this.pos] as Vec3;
    this.spectateId = '';
    this.ensureOwnMesh();
    this.ownMesh!.resetDamage();
    this.ownMesh!.group.visible = true;
    this.applyOwnTransform();
    if (this.demoMesh) this.demoMesh.group.visible = false;
    this.ui.setSystems(this.systems);
    this.ui.setStall(0);
    this.ui.updateG(1);
    this.sound.setStall(false);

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
    this.paused = false;
    this.ui.hidePause();
    this.alive = true;
    this.mode = 'playing';
    this.lockPointer();
    this.pos = [...p] as Vec3;
    this.q = [...q] as Quat;
    this.visualQ = [...q] as Quat;
    this.modelQ = [...q] as Quat;
    this.vel = scale(qForward(this.q), 120);
    this.speed = 120;
    this.throttle = 0.75;
    this.throttleTarget = 0.75;
    this.boost = 1;
    this.boostAmount = 0;
    this.boostLocked = false;
    this.hp = hp;
    this.bank = 0;
    this.aim = qForward(this.q);
    this.maxAmmo = planeOf(this.myPlane).ammo;
    this.ammo = this.maxAmmo;
    this.lockState = { target: '', pct: 0, ready: false, ammo: planeOf(this.myPlane).missiles, reload: 0, reason: '' };
    this.lastLockTarget = '';
    this.reloading = false;
    this.crashAt = 0;
    this.systems = emptySystems();
    this.bank = 0;
    this.roll = 0;
    this.visualPitch = 0;
    this.visualYaw = 0;
    this.modelQ = [...this.q] as Quat;
    this.shake = 0;
    this.shakePhase = 0;
    this.hitKick.set(0, 0, 0);
    this.hitKickRoll = 0;
    this.buffetPhase = 0;
    this.stallAmount = 0;
    this.stallHoldUntil = 0;
    this.gForce = 1;
    this.deathPos = [...this.pos] as Vec3;
    this.ensureOwnMesh();
    this.ownMesh!.resetDamage();
    this.ownMesh!.group.visible = true;
    this.applyOwnTransform();
    this.camPos.set(...add(this.pos, qRotate(this.visualQ, [0, 3.7, 14.5])));
    const look = add(this.pos, scale(qForward(this.visualQ), 60));
    this.camLook.set(look[0], look[1], look[2]);
    const up = qUp(this.visualQ);
    this.camUp.set(up[0], up[1], up[2]);
    this.ui.setSystems(this.systems);
    this.ui.setStall(0);
    this.ui.updateG(1);
    this.sound.setStall(false);
    this.ui.hideDeath();
    this.ui.showHud();
  }

  private die(killerName: string, reason: string, detail = '', killerId: string | null = null) {
    if (this.mode === 'dead') return;
    this.paused = false;
    this.ui.hidePause();
    this.mode = 'dead';
    this.alive = false;
    this.firing = false;
    this.speedFx.clear();
    this.releasePointer();
    this.hp = 0;
    this.deathPos = [...this.pos] as Vec3;
    this.spectateId = killerId && this.remotes.has(killerId) ? killerId : '';
    this.respawnAtMs = performance.now() + RESPAWN_MS;
    this.lastRespawnReq = 0;
    if (this.ownMesh) this.ownMesh.group.visible = false;
    const title =
      reason === 'crash'
        ? t('death.splashed')
        : reason === 'terrain'
          ? t('death.crashed')
          : reason === 'wing'
            ? t('death.wingSheared')
            : reason === 'hangar'
              ? t('death.forfeit')
              : reason === 'lightning'
                ? t('death.lightning')
                : t('death.shotDown');
    this.ui.showDeath(killerName, planeOf(this.myPlane).name, detail, title);
    this.ui.setSpectate(this.spectateId ? killerName : null);
    this.ui.setCrosshairMsg(null);
    this.ui.setStall(0);
    this.sound.setStall(false);
    this.sound.stopReload();
    this.sound.stopLockWarnings();
    this.ui.updateRespawn(RESPAWN_MS / 1000);
    if (reason === 'crash') {
      const now = performance.now();
      if (now - this.lastCrashBurstAt > 350) {
        this.lastCrashBurstAt = now;
        this.splash(this.deathPos, 1.5);
        this.sound.splash(1, 0, 0);
        this.spawnWreck(this.deathPos, this.modelQ, this.myPlane, this.vel);
      }
    } else if (reason === 'terrain') {
      const now = performance.now();
      if (now - this.lastCrashBurstAt > 350) {
        this.lastCrashBurstAt = now;
        this.explode(this.deathPos, 1.1);
        this.sound.explosion(1, 0, 0);
        this.spawnWreck(this.deathPos, this.modelQ, this.myPlane, this.vel);
      }
    }
    this.shake = 1.8;
  }

  private requestRespawn(force = false) {
    const now = performance.now();
    if (this.mode !== 'dead') return;
    if (!force && now < this.respawnAtMs) return;
    if (now - this.lastRespawnReq < 650) return;
    this.lastRespawnReq = now;
    this.net.send({ t: 'respawn' });
  }

  private enterHangar() {
    if (this.mode === 'hangar') return;
    if (this.mode === 'playing' && this.alive) {
      if (!window.confirm(t('confirm.hangarForfeit'))) return;
    }
    this.paused = false;
    this.ui.hidePause();
    if (this.mode === 'menu') {
      this.ui.showHangar(this.profile);
      return;
    }
    this.mode = 'hangar';
    this.speedFx.clear();
    this.releasePointer();
    this.pendingLaunch = false;
    this.alive = false;
    this.firing = false;
    this.ammo = this.maxAmmo;
    this.reloading = false;
    this.sound.setStall(false);
    this.sound.stopReload();
    this.sound.stopLockWarnings();
    this.ui.setStall(0);
    this.ui.setCrosshairMsg(null);
    this.ui.setCrosshair(0, 0, false);
    if (this.ownMesh) this.ownMesh.group.visible = false;
    this.reticle.clear();
    this.net.send({ t: 'hangar' });
    this.ui.showHangar(this.profile);
  }

  private launchFromHangar() {
    if (this.mode === 'menu') {
      this.ui.closeHangar();
      this.play();
      return;
    }
    if (!this.net.connected) {
      this.ui.toast(t('toast.notConnected'), t('toast.notConnectedReconnect'), 'bad');
      return;
    }
    this.pendingLaunch = true;
    this.launchRetryAt = performance.now() + 750;
    this.lockPointer();
    this.net.send({ t: 'respawn' });
  }

  private closeHangar() {
    if (this.mode === 'hangar') {
      this.launchFromHangar();
      return;
    }
    this.ui.closeHangar();
  }

  private setPaused(on: boolean) {
    if (on === this.paused) return;
    if (on) {
      if (this.mode !== 'playing' && this.mode !== 'dead') return;
      this.paused = true;
      this.firing = false;
      this.keys.clear();
      this.ui.setCrosshair(this.mouseScreen.x, this.mouseScreen.y, false);
      this.reticle.clear();
      this.speedFx.clear();
      this.ui.showPause(this.profile);
      this.releasePointer();
    } else {
      this.paused = false;
      this.ui.hidePause();
      this.lastFrame = performance.now();
      this.lockPointer();
    }
  }

  private resetProgress() {
    if (!this.net.connected) {
      this.ui.toast(t('toast.notConnected'), t('toast.notConnectedReset'), 'bad');
      return;
    }
    this.ui.setPauseBusy(t('pause.resetting'));
    this.net.send({ t: 'reset' });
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
      systems: emptySystems(),
      lastSmoke: 0,
      lastHoleSmoke: 0,
      lastFireAt: 0,
      lastVapor: 0,
    };
    this.remotes.set(id, r);
    return r;
  }

  private rebuildRemoteMesh(r: Remote): PlaneMesh {
    this.world.scene.remove(r.mesh.group);
    const mesh = createPlaneMesh(planeOf(r.plane), undefined, { lowDetail: true });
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
    // Anchor the interpolation clock to the server clock, but filter the
    // anchor: a raw per-packet reset turns network jitter into visible
    // teleporting (a 10 ms wobble is ~2 m at combat speed). A 600 ms filter
    // keeps the remote timeline smooth without adding meaningful delay.
    const recv = performance.now();
    const raw = m.now - recv;
    if (!this.clockInit) {
      this.clockOffset = raw;
      this.clockInit = true;
    } else {
      const gap = recv - this.lastSnapAt;
      if (gap > 1000 || Math.abs(raw - this.clockOffset) > 700) {
        this.clockOffset = raw;
      } else {
        this.clockOffset += (raw - this.clockOffset) * (1 - Math.exp(-Math.max(1, gap) / 600));
      }
    }
    this.lastSnapAt = recv;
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
        r = this.createRemote(id, entry?.name || t('menu.callsignPlaceholder'), entry?.bot || false, entry?.plane || 'mustang');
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
    const pilotKill = m.reason === 'pilot';
    const forfeit = m.reason === 'hangar';
    const tag = pilotKill
      ? ` <span class="kf-sys">${t('kill.pilot')}</span>`
      : forfeit
        ? ` <span class="kf-sys">${t('kill.forfeit')}</span>`
        : '';
    if (m.killer) {
      const youKilled = m.killer === this.myId;
      const youDied = m.victim === this.myId;
      this.ui.killfeed(
        `${feedName(m.killerName, youKilled)} <span class="kf-icon">${pilotKill ? '⌖' : '✈'}</span> ${feedName(m.victimName, youDied)}${tag}`,
        youKilled ? 'you' : youDied ? 'death' : 'normal',
      );
    } else {
      const how =
        m.reason === 'terrain'
          ? t('kill.crashed')
          : m.reason === 'missile'
            ? t('kill.missile')
            : m.reason === 'lightning'
              ? t('kill.lightning')
              : forfeit
                ? t('kill.forfeit')
                : t('kill.splashed');
      this.ui.killfeed(`${feedName(m.victimName, m.victim === this.myId)} <span class="kf-icon">⌁</span> <span class="kf-sys">${how}</span>`, m.victim === this.myId ? 'death' : 'normal');
    }
    const victim = this.remotes.get(m.victim);
    const own = m.victim === this.myId;
    const vq: Quat = own
      ? this.modelQ
      : victim
        ? [victim.quat.x, victim.quat.y, victim.quat.z, victim.quat.w]
        : [0, 0, 0, 1];
    const wreckVel: Vec3 = own ? this.vel : [0, 0, 0];
    const burstNow = performance.now();
    const d = Math.hypot(m.pos[0] - this.pos[0], m.pos[1] - this.pos[1], m.pos[2] - this.pos[2]);
    const localBurstHandled = own && burstNow - this.lastCrashBurstAt < 1500;
    const forfeitInHangar = own && m.reason === 'hangar' && this.mode === 'hangar';
    if (!localBurstHandled && !forfeitInHangar) {
      if (m.reason === 'crash') {
        // A water impact is a splash, not a fireball.
        this.splash(m.pos, own ? 1.5 : 1.2);
        this.spawnWreck(m.pos, vq, m.victimPlane, wreckVel, 0.55);
        if (d < 1300) {
          const { pan, dist: blastDist } = this.soundPos(m.pos);
          this.sound.splash(1, pan, blastDist);
        }
      } else if (
        victim &&
        m.reason !== 'terrain' &&
        m.reason !== 'hangar' &&
        this.startFallingWreck(victim, m)
      ) {
        // The airframe is now a burning wreck: let it spiral down and explode
        // where it lands instead of popping immediately.
        if (d < 1300) {
          const { pan, dist: blastDist } = this.soundPos(m.pos);
          this.sound.explosion(0.6, pan, blastDist);
        }
        if (!own && d < 700) this.shake = Math.max(this.shake, 0.85 * (1 - d / 700));
      } else {
        this.explode(m.pos, 1);
        this.spawnWreck(m.pos, vq, m.victimPlane, wreckVel);
        if (d < 1300) {
          const { pan, dist: blastDist } = this.soundPos(m.pos);
          this.sound.explosion(1, pan, blastDist);
        }
        if (!own && d < 700) this.shake = Math.max(this.shake, 0.9 * (1 - d / 700));
      }
      if (own) this.lastCrashBurstAt = burstNow;
    }

    if (victim) {
      victim.alive = false;
      victim.mesh.group.visible = false;
      victim.tag.sprite.visible = false;
    }
    if (m.killer === this.myId) {
      this.ui.hitMarker(true);
      this.ui.toast(pilotKill ? t('toast.pilotKill') : t('toast.enemyDown'), t('toast.killSub'), 'good');
      this.ui.alert(pilotKill ? t('alert.pilotKill') : t('alert.kill'));
      this.lastKillFlashAt = performance.now();
      this.lastLocalHitAt = this.lastKillFlashAt;
    }
    if (m.victim === this.myId && this.mode !== 'dead' && this.mode !== 'hangar') {
      const detail =
        m.reason === 'pilot'
          ? t('death.detailCockpit')
          : m.reason === 'crash'
            ? t('death.detailSea')
            : m.reason === 'terrain'
              ? t('death.detailTerrain')
              : m.reason === 'wing'
                ? t('death.detailWing')
                : m.reason === 'missile'
                  ? t('death.detailMissile')
                  : m.reason === 'hangar'
                    ? t('death.detailLeft')
                    : m.reason === 'lightning'
                      ? t('death.detailLightning')
                      : m.zone && m.zone !== 'fuselage'
                        ? t('death.detailZone', { zone: zoneLabel(m.zone) })
                        : t('death.destroyed');
      this.die(
        m.killerName || (m.reason === 'hangar' ? t('death.theHangar') : t('death.theSea')),
        m.reason,
        detail,
        m.killer,
      );
    } else if (m.victim === this.myId && this.mode === 'hangar') {
      const label =
        m.reason === 'hangar'
          ? t('death.forfeit')
          : m.reason === 'missile'
            ? t('toast.missileHit')
            : t('death.shotDown');
      const sub =
        m.reason === 'hangar' ? t('toast.forfeitSub') : t('toast.shotInHangarSub');
      this.ui.toast(label, sub, 'bad');
    }
  }

  private onLightning(m: Extract<ServerMsg, { t: 'lightning' }>) {
    if (this.mode !== 'playing' && this.mode !== 'dead') return;
    this.world.strikeLightning(m.p as [number, number, number]);
    const { pan, dist } = this.soundPos(m.p);
    const near = m.hit === this.myId || dist < 260;
    this.sound.thunder(pan, dist, near);
    this.ui.lightningFlash();
    if (dist < 1100) this.shake = Math.max(this.shake, 0.25 + (1 - dist / 1100) * 0.9);
    if (m.hit === this.myId) this.ui.toast(t('toast.lightning'), t('toast.lightningSub'), 'bad');
  }

  private onEnemyShot(id: string, p: Vec3, d: Vec3, speed: number, n = 1) {
    const from = new THREE.Vector3(p[0], p[1], p[2]);
    const dir = new THREE.Vector3(d[0], d[1], d[2]).normalize();
    // A round cracking past the canopy is worth a small flinch.
    const toMe = new THREE.Vector3(this.pos[0] - p[0], this.pos[1] - p[1], this.pos[2] - p[2]);
    const along = toMe.dot(dir);
    if (along > 0 && along < 800) {
      const miss = toMe.addScaledVector(dir, -along).length();
      if (miss < 15) this.shake = Math.max(this.shake, 0.15);
    }
    const side = new THREE.Vector3(0, 1, 0).cross(dir).normalize();
    const spec = planeOf(this.remotes.get(id)?.plane || 'mustang');
    const count = Math.max(1, Math.min(6, Math.round(n)));
    for (let i = 0; i < count; i++) {
      const offset = (i - (count - 1) / 2) * 0.85;
      const origin = from.clone().addScaledVector(side, offset);
      const shotDir = dir.clone().addScaledVector(side, offset * 0.0012).normalize();
      this.spawnBulletMesh(origin, shotDir.multiplyScalar(spec.bulletSpeed + Math.max(0, speed * 0.4)), spec.weapon, false, 0);
    }
    this.muzzleAt(p, spec.weapon.flash);
    const { pan, dist: shotDist } = this.soundPos(p);
    if (shotDist < 1400) this.sound.gun(false, pan, shotDist, spec.weapon);
  }

  private onLockWarning(m: Extract<ServerMsg, { t: 'warn' }>) {
    if (m.missile) {
      const now = performance.now();
      if (now - this.lastMissileAlarmAt > 900) {
        this.lastMissileAlarmAt = now;
        this.lastWarnAt = 0;
        this.incomingLockWarned = false;
        this.sound.lockWarning('incoming', false);
        this.sound.missileAlarm();
        this.ui.toast(t('toast.missileInbound'), t('toast.missileInboundSub'), 'bad');
      }
      return;
    }
    this.lastWarnAt = performance.now();
    this.sound.lockWarning('incoming', true, m.ready, m.pct, m.lockTime, `in-${m.from}`);
    if (m.ready && !this.incomingLockWarned) {
      this.incomingLockWarned = true;
      this.ui.toast(t('toast.missileLock'), t('toast.missileLockSub'), 'bad');
    } else if (!m.ready) {
      this.incomingLockWarned = false;
    }
  }

  private createMissileVisual(m: Extract<ServerMsg, { t: 'msl' }>): MissileVisual {
    const group = new THREE.Group();
    group.scale.setScalar(1.6);
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0xe4edf2, metalness: 0.55, roughness: 0.34 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x222a30, metalness: 0.4, roughness: 0.55 });
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 1.8, 10), bodyMat);
    body.rotation.x = Math.PI / 2;
    group.add(body);
    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.48, 10), bodyMat);
    nose.rotation.x = -Math.PI / 2;
    nose.position.z = -1.04;
    group.add(nose);
    for (const side of [-1, 1]) {
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.03, 0.38), darkMat);
      fin.position.set(side * 0.22, 0, 0.78);
      group.add(fin);
      const canard = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.03, 0.22), darkMat);
      canard.position.set(side * 0.18, 0, -0.75);
      group.add(canard);
    }
    const flame = new THREE.Mesh(
      new THREE.ConeGeometry(0.24, 2.6, 10, 1, true),
      new THREE.MeshBasicMaterial({ color: 0xffc46b, transparent: true, opacity: 0.7, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    flame.rotation.x = Math.PI / 2;
    flame.position.z = 1.7;
    group.add(flame);
    const glow = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.fireTex,
        color: 0xffc27a,
        transparent: true,
        opacity: 0.8,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    glow.scale.setScalar(1.35);
    glow.material.opacity = 0.45;
    glow.position.z = 1.2;
    group.add(glow);
    const pos = new THREE.Vector3(m.p[0], m.p[1], m.p[2]);
    const dir = new THREE.Vector3(m.d[0], m.d[1], m.d[2]).normalize();
    group.position.copy(pos);
    group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), dir);
    this.world.scene.add(group);
    const own = m.o === this.myId;
    if (m.burn > 0) {
      const { pan, dist } = this.soundPos(m.p);
      this.sound.rocketLaunch(pan, dist, own);
      this.muzzleAt(m.p, '#ffd39a', 1.8);
      // Launch smoke leaves the rail visibly, then the motor trail takes over.
      for (let i = 0; i < 10; i++) {
        const spread = i < 5 ? 0.5 : 2.4;
        this.addParticle(
          pos.clone(),
          new THREE.Vector3((Math.random() - 0.5) * spread * 9, -1 + Math.random() * 5, (Math.random() - 0.5) * spread * 9),
          1.1 + Math.random() * 0.9,
          1.6 + Math.random() * 1.2,
          9 + Math.random() * 7,
          this.smokeTex,
          false,
          i < 5 ? 0xd8d8d8 : 0x9a9d9f,
          i < 5 ? 0.55 : 0.4,
          true,
        );
      }
      for (let i = 0; i < 5; i++) {
        this.addParticle(
          pos.clone(),
          new THREE.Vector3((Math.random() - 0.5) * 12, (Math.random() - 0.3) * 8, (Math.random() - 0.5) * 12),
          0.22 + Math.random() * 0.18,
          2.2 + Math.random() * 1.5,
          7 + Math.random() * 4,
          this.fireTex,
          true,
          0xffc070,
          0.8,
          true,
        );
      }
    }
    const visual: MissileVisual = {
      id: m.id,
      group,
      flame,
      glow,
      pos,
      dir,
      targetPos: pos.clone(),
      targetDir: dir.clone(),
      speed: m.s,
      burn: m.burn,
      lastTrail: 0,
    };
    this.missileVisuals.set(m.id, visual);
    return visual;
  }

  private onMissileUpdate(m: Extract<ServerMsg, { t: 'msl' }>) {
    let visual = this.missileVisuals.get(m.id);
    if (!visual) visual = this.createMissileVisual(m);
    // Do not snap to the packet position: packets arrive at ~28 Hz and the raw
    // jump reads as stutter. Store the target and ease toward it each frame.
    visual.targetPos.set(m.p[0], m.p[1], m.p[2]);
    visual.targetDir.set(m.d[0], m.d[1], m.d[2]);
    if (visual.targetDir.lengthSq() > 1e-6) visual.targetDir.normalize();
    visual.speed = m.s;
    visual.burn = m.burn;
    const { pan, dist } = this.soundPos(m.p);
    this.sound.rocketMotor(m.id, m.burn > 0, pan, dist, m.o === this.myId);
  }

  private updateMissiles(dt: number, now: number) {
    const posK = 1 - Math.exp(-dt * 22);
    const rotK = 1 - Math.exp(-dt * 16);
    const fwd = new THREE.Vector3(0, 0, -1);
    for (const v of this.missileVisuals.values()) {
      v.pos.lerp(v.targetPos, posK);
      v.dir.lerp(v.targetDir, posK);
      if (v.dir.lengthSq() < 1e-5) v.dir.copy(v.targetDir);
      else v.dir.normalize();
      v.group.position.copy(v.pos);
      this.mslQ.setFromUnitVectors(fwd, v.dir);
      v.group.quaternion.slerp(this.mslQ, rotK);

      const boost = v.burn > 0 ? 1 : 0.16;
      const flicker = 0.82 + Math.random() * 0.36;
      const flameMat = v.flame.material as THREE.MeshBasicMaterial;
      flameMat.opacity = (0.18 + boost * 0.55) * flicker;
      const width = 0.85 + boost * 0.3;
      v.flame.scale.set(width, width, (0.5 + boost * (1.5 + v.speed / 620)) * flicker);
      const glowScale = (0.8 + boost * (0.72 + v.speed / 1500)) * flicker;
      v.glow.scale.setScalar(glowScale);
      (v.glow.material as THREE.SpriteMaterial).opacity = (0.2 + boost * 0.34) * flicker;

      const interval = v.burn > 0 ? 44 : 90;
      if (now - v.lastTrail >= interval) {
        v.lastTrail = now;
        const back = v.pos.clone().addScaledVector(v.dir, -3.2);
        const jitter = () => (Math.random() - 0.5) * 1.6;
        const slow = v.burn > 0 ? 1 : 1.2;
        // One continuous ribbon instead of a string of billboard puffs, so the
        // trail stays solid even when the missile moves hundreds of metres.
        this.ribbons.emit(
          `msl:${v.id}`,
          back,
          v.dir,
          (v.burn > 0 ? 3.2 : 2.5) * slow,
          v.burn > 0 ? 0.78 : 0.64,
          v.burn > 0 ? 2.0 : 1.7,
          v.burn > 0 ? 0xc7ccd1 : 0xe2e6e8,
        );
        if (v.burn > 0) {
          for (let i = 0; i < 3; i++) {
            const sdir = v.dir
              .clone()
              .multiplyScalar(-1)
              .add(new THREE.Vector3(jitter(), jitter(), jitter()))
              .normalize();
            this.sparks.spawn(
              back,
              sdir.multiplyScalar(70 + Math.random() * 80),
              0.12 + Math.random() * 0.16,
              0.05 + Math.random() * 0.06,
              1.0 + Math.random() * 1.6,
              0xffd998,
              0.8,
              6,
            );
          }
        }
        if (v.burn > 0) {
          // Bright motor plume right behind the nozzle.
          this.addParticle(
            v.pos.clone().addScaledVector(v.dir, -1.9),
            new THREE.Vector3(jitter() * 2, 0.5 + Math.random(), jitter() * 2),
            0.22 + Math.random() * 0.18,
            2.4 + Math.random() * 1.1,
            6 + Math.random() * 4,
            this.fireTex,
            true,
            0xffb85c,
            0.95,
            true,
          );
          if (Math.random() < 0.4) {
            this.addParticle(
              v.pos.clone().addScaledVector(v.dir, -2.4),
              new THREE.Vector3(jitter() * 9, jitter() * 9, jitter() * 9),
              0.3 + Math.random() * 0.3,
              0.6,
              2.6,
              this.fireTex,
              true,
              0xfff0b0,
              0.95,
              true,
            );
          }
        }
      }
    }
  }

  // ------------------------------------------------------------ speed cues

  /**
   * World-space air streaks. They sit still in the world and the aircraft flies
   * through them, so they sweep past with real parallax instead of acting like
   * a screen overlay glued to the camera.
   */
  private initSpeedLines() {
    const count = this.touchMode ? 55 : 90;
    const pts = new Float32Array(count * 3);
    const data = new Float32Array(count * 6);
    const colors = new Float32Array(count * 6);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(data, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const mat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const lines = new THREE.LineSegments(geo, mat);
    lines.frustumCulled = false;
    lines.visible = false;
    this.world.scene.add(lines);
    this.speedLines = lines;
    this.speedLinePts = pts;
    this.speedLineCount = count;
  }

  private updateSpeedLines(dt: number) {
    if (!this.speedLines || !this.speedLinePts) return;
    const spec = planeOf(this.myPlane);
    const ratio = clamp(this.speed / Math.max(80, spec.speed), 0, 1.6);
    const mat = this.speedLines.material as THREE.LineBasicMaterial;
    const visible = this.mode === 'playing' || this.mode === 'dead';
    const target = visible ? clamp((ratio - 0.55) / 0.55, 0, 1) * 0.22 : 0;
    mat.opacity += (target - mat.opacity) * Math.min(1, dt * 4);
    this.speedLines.visible = mat.opacity > 0.01;
    if (!this.speedLines.visible) {
      this.speedLinePrimed = false;
      return;
    }

    const cam = this.world.camera;
    const fwd = cam.getWorldDirection(new THREE.Vector3());
    const right = new THREE.Vector3().crossVectors(fwd, cam.up).normalize();
    const up = new THREE.Vector3().crossVectors(right, fwd).normalize();
    const dir = new THREE.Vector3(this.vel[0], this.vel[1], this.vel[2]);
    if (dir.lengthSq() < 1) dir.copy(fwd);
    else dir.normalize();
    const len = 5 + Math.min(this.speed, 380) * 0.045;

    const pts = this.speedLinePts;
    const geo = this.speedLines.geometry;
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const col = geo.getAttribute('color') as THREE.BufferAttribute;
    const posArr = pos.array as Float32Array;
    const colArr = col.array as Float32Array;
    const px = cam.position.x;
    const py = cam.position.y;
    const pz = cam.position.z;

    const spawn = (i: number) => {
      const ahead = 55 + Math.random() * 330;
      const lat = (Math.random() - 0.5) * 150;
      const vert = (Math.random() - 0.5) * 95;
      pts[i * 3] = px + fwd.x * ahead + right.x * lat + up.x * vert;
      pts[i * 3 + 1] = py + fwd.y * ahead + right.y * lat + up.y * vert;
      pts[i * 3 + 2] = pz + fwd.z * ahead + right.z * lat + up.z * vert;
    };

    for (let i = 0; i < this.speedLineCount; i++) {
      const o = i * 3;
      if (!this.speedLinePrimed) spawn(i);
      let dx = pts[o] - px;
      let dy = pts[o + 1] - py;
      let dz = pts[o + 2] - pz;
      // Behind, too close, or left far to the side: recycle ahead.
      if (dx * fwd.x + dy * fwd.y + dz * fwd.z < 8 || dx * dx + dy * dy + dz * dz < 30) {
        spawn(i);
        dx = pts[o] - px;
        dy = pts[o + 1] - py;
        dz = pts[o + 2] - pz;
      }
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const g = i * 6;
      posArr[g] = pts[o];
      posArr[g + 1] = pts[o + 1];
      posArr[g + 2] = pts[o + 2];
      posArr[g + 3] = pts[o] - dir.x * len;
      posArr[g + 4] = pts[o + 1] - dir.y * len;
      posArr[g + 5] = pts[o + 2] - dir.z * len;
      // Fade in from the far edge and out as the streak reaches the canopy.
      const strength = Math.min(1, (dist - 12) / 70) * (1 - Math.min(1, Math.max(0, (dist - 300) / 130)));
      colArr[g] = 0.68 * strength;
      colArr[g + 1] = 0.82 * strength;
      colArr[g + 2] = 0.95 * strength;
      colArr[g + 3] = 0;
      colArr[g + 4] = 0;
      colArr[g + 5] = 0;
    }
    this.speedLinePrimed = true;
    pos.needsUpdate = true;
    col.needsUpdate = true;
  }

  /**
   * Border airflow: radial streaks at the frame edges that ramp in with
   * airspeed and afterburner. Replaces the old FOV pump and G tunnel vision.
   */
  private updateBorderSpeedLines(dt: number) {
    if (this.mode !== 'playing' || this.paused || !this.alive) {
      this.speedFx.update(dt, 0);
      return;
    }
    const spec = planeOf(this.myPlane);
    const ratio = this.speed / Math.max(1, spec.speed);
    const fast = clamp((ratio - 0.62) / 0.4, 0, 1);
    this.speedFx.update(dt, fast * 0.85 + this.boostAmount * 0.45);
  }

  private createVaporTrail(): VaporTrail {
    const cap = 30;
    const pts = new Float32Array(cap * 3);
    const cols = new Float32Array(cap * 3);
    const ages = new Float32Array(cap);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pts, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    geo.setDrawRange(0, 0);
    const line = new THREE.Line(
      geo,
      new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.62,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    line.frustumCulled = false;
    this.world.scene.add(line);
    return { line, geo, pts, cols, ages, count: 0, cap, lastEmit: 0 };
  }

  /** Wingtip vapour under sustained G: one thin polyline per wingtip. */
  private emitVaporPair(pos: Vec3, q: Quat, planeId: string, strength: number, key: string) {
    const spec = planeOf(planeId);
    const span = 4.7 * spec.model.scale;
    const now = performance.now();
    for (const side of [-1, 1]) {
      const tip = add(pos, qRotate(q, [side * span, 0.05, 0]));
      const id = `${key}:${side > 0 ? 'r' : 'l'}`;
      let trail = this.vaporTrails.get(id);
      if (!trail) {
        if (this.vaporTrails.size > 40) {
          // Evict the trail that has been idle longest, never the one feeding
          // this wingtip.
          let oldestKey: string | null = null;
          let oldestAt = Infinity;
          for (const [k, t] of this.vaporTrails) {
            if (k === id) continue;
            if (t.lastEmit < oldestAt) {
              oldestAt = t.lastEmit;
              oldestKey = k;
            }
          }
          if (oldestKey) {
            const dead = this.vaporTrails.get(oldestKey);
            if (dead) {
              this.world.scene.remove(dead.line);
              dead.geo.dispose();
              (dead.line.material as THREE.Material).dispose();
            }
            this.vaporTrails.delete(oldestKey);
          }
        }
        trail = this.createVaporTrail();
        this.vaporTrails.set(id, trail);
      }
      if (trail.count >= trail.cap) {
        trail.pts.copyWithin(0, 3);
        trail.ages.copyWithin(0, 1);
        trail.count = trail.cap - 1;
      }
      const o = trail.count * 3;
      trail.pts[o] = tip[0];
      trail.pts[o + 1] = tip[1];
      trail.pts[o + 2] = tip[2];
      trail.ages[trail.count] = 0;
      trail.count++;
      trail.lastEmit = now;
      (trail.line.material as THREE.LineBasicMaterial).opacity = 0.35 + strength * 0.35;
    }
  }

  private updateVaporTrails(dt: number) {
    const life = 0.62;
    const now = performance.now();
    for (const [id, trail] of this.vaporTrails) {
      let drop = 0;
      while (drop < trail.count && trail.ages[drop] > life) drop++;
      if (drop > 0) {
        trail.pts.copyWithin(0, drop * 3);
        trail.ages.copyWithin(0, drop);
        trail.count -= drop;
      }
      for (let i = 0; i < trail.count; i++) {
        trail.ages[i] += dt;
        const t = Math.min(1, trail.ages[i] / life);
        // Hot white at the wingtip, then a faint cold wisp.
        const fade = (1 - t) * (1 - t) * 0.9;
        const o = i * 3;
        trail.cols[o] = 0.72 * fade;
        trail.cols[o + 1] = 0.86 * fade;
        trail.cols[o + 2] = 0.98 * fade;
      }
      trail.geo.setDrawRange(0, trail.count);
      (trail.geo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      (trail.geo.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
      trail.line.visible = trail.count > 1;
      if (trail.count === 0 && now - trail.lastEmit > 1500) {
        this.world.scene.remove(trail.line);
        trail.geo.dispose();
        (trail.line.material as THREE.Material).dispose();
        this.vaporTrails.delete(id);
      }
    }
  }

  private onMissileEnd(m: Extract<ServerMsg, { t: 'mslend' }>) {
    const visual = this.missileVisuals.get(m.id);
    this.sound.rocketMotor(m.id, false);
    if (visual) {
      this.world.scene.remove(visual.group);
      visual.group.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        mesh.geometry?.dispose();
        const mat = (mesh as THREE.Mesh).material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else mat?.dispose();
      });
      this.missileVisuals.delete(m.id);
    }
    if (m.water) {
      this.splash(m.p, 1.05);
    } else {
      this.explode(m.p, 1.0);
    }
    const { pan, dist: blastDist } = this.soundPos(m.p);
    if (blastDist < 1200) {
      if (m.water) this.sound.splash(0.8, pan, blastDist);
      else this.sound.explosion(0.7, pan, blastDist);
    }
  }

  // ------------------------------------------------------------------ simulation

  private aimDirection(): Vec3 {
    // Looking back is a free-look glance: keep the current heading instead of
    // steering relative to the reversed camera.
    if (this.keys.has('KeyC')) return qForward(this.q);
    const cam = this.world.camera;
    this.raycaster.setFromCamera(this.mouse, cam);
    const point = this.raycaster.ray.at(520, new THREE.Vector3());
    if (Math.hypot(this.mouse.x, this.mouse.y) < 0.025) {
      return qForward(this.q);
    }
    let d = norm([point.x - this.pos[0], point.y - this.pos[1], point.z - this.pos[2]]);
    d[1] = clamp(d[1], -0.985, 0.985);
    return norm(d);
  }

  private updateFlight(dt: number, now: number) {
    const spec = planeOf(this.myPlane);
    if (!this.alive) return;

    // Throttle lever spools up rather than teleporting.
    const tIn = (this.keys.has('KeyW') ? 1 : 0) - (this.keys.has('KeyS') ? 1 : 0);
    this.throttleTarget = clamp(this.throttleTarget + tIn * dt * 0.8, 0.05, 1);
    this.throttle += (this.throttleTarget - this.throttle) * Math.min(1, dt * 3.2);

    if (this.reloading && now >= this.reloadEnd) {
      this.reloading = false;
      this.ammo = this.maxAmmo;
    }

    const engineP = engineFactor(this.systems);
    const control = controlFactor(this.systems);
    const stability = stabilityFactor(this.systems);
    const deadStick = this.systems.engine >= 3;

    // Afterburner: a finite fuel reserve that drains under boost and recharges
    // in cruise. It locks out when drained until it has recovered a little.
    const boostInput =
      this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || this.touchBoost;
    if (this.boost <= 0.002) this.boostLocked = true;
    else if (this.boost > 0.25) this.boostLocked = false;
    const boosting = boostInput && !this.boostLocked && this.boost > 0.01 && engineP > 0.08;
    this.boost = clamp(this.boost + (boosting ? -dt * 0.2 : dt * 0.085), 0, 1);
    this.boostAmount += ((boosting ? 1 : 0) - this.boostAmount) * Math.min(1, dt * 4.5);


    const raw = this.aimDirection();
    this.aim = norm(lerpVec(this.aim, raw, 1 - Math.exp(-dt * 7)));

    // Mouse motion feeds a short-lived lean: the airframe banks into a flick
    // and settles back, instead of staying rigid while the cursor travels.
    const mdx = this.mouse.x - this.mousePrev.x;
    const mdy = this.mouse.y - this.mousePrev.y;
    this.mousePrev.copy(this.mouse);
    const leanTarget = clamp(mdx * 10 + mdy * 2.6, -1, 1);
    this.mouseLean += (leanTarget - this.mouseLean) * Math.min(1, dt * 6.5);
    // Cursor-driven model attitude: the nose and tail visibly lead the turn,
    // and a steady hold on the edge of the screen keeps a pitch/yaw offset.
    const pitchTarget = clamp(this.mouse.y * 0.2 + mdy * 2.8, -0.3, 0.3);
    const yawTarget = clamp(this.mouse.x * 0.12 + mdx * 2.4, -0.22, 0.22);
    this.visualPitch += (pitchTarget - this.visualPitch) * Math.min(1, dt * 6.5);
    this.visualYaw += (yawTarget - this.visualYaw) * Math.min(1, dt * 6.5);

    let desired = this.aim;
    const forward = qForward(this.q);
    const ratio = clamp(this.speed / spec.speed, 0.02, 1.5);
    const stallSpeed = Math.max(30, spec.speed * spec.stall);
    const rawStall = clamp(1 - this.speed / stallSpeed, 0, 1);
    if (rawStall > 0.3) this.stallHoldUntil = now + 500;
    const hold = clamp((this.stallHoldUntil - now) / 500, 0, 1);
    const stall = Math.max(rawStall, hold * 0.3);
    this.stallAmount = stall;

    // Lift collapse: the nose wanders down and buffets.
    if (stall > 0.01) {
      // Smooth stall buffet: a slow aerodynamic wander, never per-frame noise.
      const buffet = Math.sin(now * 0.016) * stall * 0.12;
      const buffetZ = Math.cos(now * 0.011 + 1.6) * stall * 0.08;
      desired = norm([desired[0] + buffet, desired[1] - stall * 0.7, desired[2] + buffetZ]);
    }
    if (this.pos[1] > 2100) desired = norm([desired[0], Math.min(desired[1], -0.05), desired[2]]);

    // How far the stick is pushed. Small cursor offsets give gentle turns,
    // full deflection gives the maximum rate, and the rate builds up.
    const err = Math.acos(clamp(dot(forward, desired), -1, 1));
    const stickTarget = clamp(err / 0.4, 0, 1);
    this.stick += (stickTarget - this.stick) * Math.min(1, dt * 6);

    // Low speed = tighter turn (same lift, smaller radius); high speed stiffens up.
    // Damage and stall cut the available rate.
    const lowSpeedBoost = clamp(1.78 - 0.92 * ratio, 0.45, 1.78);
    const omega = spec.turn * lowSpeedBoost * control * this.stick * (1 - stall * 0.4);
    const prevForward = forward;
    const step = Math.min(omega * dt, err);
    // Keep the aircraft's current up hint instead of snapping to world up, so
    // the nose can be pushed through the vertical for loops and inverted flight.
    this.q = qRotateTowards(this.q, qLookDirWithUp(desired, qUp(this.q)), step);
    const fwd = qForward(this.q);

    // G loading and turn-induced drag bleed energy. A real airframe tops out
    // near 9 g, so the raw turn rate is softly compressed instead of climbing
    // to 20+.
    const omegaUsed = step / Math.max(dt, 1e-4);
    const rawG = 1 + (omegaUsed * this.speed) / 9.81;
    const targetG = rawG <= 8 ? rawG : 8 + (1 - Math.exp(-(rawG - 8) * 2.2));
    this.gForce += (Math.max(1, targetG) - this.gForce) * Math.min(1, dt * 4.2);
    const induced = 4.0 * Math.pow(omegaUsed / Math.max(0.35, spec.turn), 2);

    const turnVec = cross(prevForward, fwd);
    const idleBank =
      Math.sin(now * 0.00047 + this.idleSeed) * 0.1 * (1 - this.stick * 0.65) * stability;
    const bankTarget = clamp(
      turnVec[1] * 55 * stability + this.mouseLean * 0.9 + idleBank,
      -1.55,
      1.55,
    );
    this.bank += (bankTarget - this.bank) * Math.min(1, dt * 5);

    // A/D rolls the airframe. The roll also produces a small sideways slip,
    // which is what makes it useful for dodging incoming fire.
    const rollInput = (this.keys.has('KeyD') ? 1 : 0) - (this.keys.has('KeyA') ? 1 : 0);
    if (rollInput !== 0) {
      // D = roll right (negative local Z rotation), A = roll left.
      this.roll -= rollInput * 2.9 * dt;
      this.vel = add(this.vel, scale(qRight(this.q), rollInput * 26 * dt));
    } else {
      let diff = this.bank - this.roll;
      diff = ((diff + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
      // Only auto-level small deviations. Large rolls and inverted attitudes
      // hold until the pilot rolls back, instead of being forced upright.
      const rate = Math.abs(diff) < 0.55 ? 0.9 : 0.1;
      this.roll += diff * Math.min(1, dt * rate);
    }
    if (this.roll > Math.PI * 2) this.roll -= Math.PI * 2;
    else if (this.roll < -Math.PI * 2) this.roll += Math.PI * 2;

    // Smooth instability wobble from wing damage (no per-frame jitter).
    const wobble = (1 - stability) * Math.sin(now * 0.0035 + this.systems.wingL * 1.7 + this.systems.wingR) * 0.18;
    // A slow, tiny heading/attitude wander keeps the aircraft alive on the
    // stick-neutral cruise; it disappears as the pilot loads the airframe.
    const idleAmt = 1 - this.stick * 0.75;
    const swayYaw = Math.sin(now * 0.00061 + this.idleSeed * 2.1) * 0.012 * idleAmt + this.mouseLean * 0.025;
    const swayPitch = Math.sin(now * 0.00083 + this.idleSeed * 3.7) * 0.008 * idleAmt;
    const sway = qMul(qAxis([0, 1, 0], swayYaw), qAxis([1, 0, 0], swayPitch));
    this.visualQ = qMul(
      this.q,
      qMul(sway, qAxis([0, 0, 1], this.roll + wobble + (this.systems.wingL - this.systems.wingR) * 0.05)),
    );
    // The model leans further into cursor pitch/yaw than the flight path, so
    // steering with the mouse reads as a manoeuvring airframe rather than a
    // rigid model sliding around the sky. The camera stays on visualQ.
    const controlQ = qMul(
      qAxis([1, 0, 0], this.visualPitch),
      qMul(qAxis([0, 1, 0], -this.visualYaw), qAxis([0, 0, 1], -this.mouseLean * 0.18)),
    );
    this.modelQ = qMul(this.visualQ, controlQ);

    const thrust = spec.accel * engineP * (0.05 + 0.95 * this.throttle) * (1 + this.boostAmount * 1.05);
    const drag = spec.accel * (deadStick ? 0.18 : 0.8) * ratio * ratio + 4.2;
    // Gravity component plus an extra penalty for steep climbs so a vertical
    // climb bleeds energy down to the stall instead of hanging on thrust.
    const climb = Math.max(0, fwd[1]);
    const gravity = -9.81 * fwd[1] * 1.9 - climb * climb * 9.81 * 3.8;
    this.speed += (thrust - drag + gravity - induced) * dt;
    if (this.systems.engine >= 3) this.throttleTarget = 0;
    this.speed = clamp(this.speed, 4, spec.speed * (1.35 + this.boostAmount * 0.42));

    // Heavy: velocity lags the nose, so turns arc through the air.
    const targetVel = scale(fwd, this.speed);
    this.vel = lerpVec(this.vel, targetVel, 1 - Math.exp(-dt * 3));
    this.pos = add(this.pos, scale(this.vel, dt));
    this.pos[1] -= stall * stall * 14 * dt;

    const ground = terrainHeightAt(this.pos[0], this.pos[2]);
    if (ground > 0.5 && this.pos[1] < ground + 2) {
      this.pos[1] = ground + 2;
      this.crashTerrain(ground);
      return;
    }

    // Stall horn; the camera applies a smooth buffet, not per-frame noise.
    this.sound.setStall(stall > 0.32);

    if (worstSystem(this.systems) > 0 && now - this.lastSmokeAt > 110) {
      this.lastSmokeAt = now;
      this.emitOwnDamageSmoke();
    }

    const radial = Math.hypot(this.pos[0], this.pos[2]);
    if (radial > WORLD_SOFT_LIMIT) {
      const k = WORLD_SOFT_LIMIT / radial;
      this.pos[0] *= k;
      this.pos[2] *= k;
      this.ui.setCrosshairMsg(t('hud.returnArea'));
    } else if (radial > 5400) {
      this.ui.setCrosshairMsg(t('hud.leaveArea'));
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
    this.animateMesh(this.ownMesh, dt, this.throttle, now, this.gForce, this.stick, this.bank, this.speed, this.boostAmount);
    if (this.gForce > 3.4 && this.speed > 70 && now - this.lastVapor > 28) {
      this.lastVapor = now;
      this.emitVaporPair(this.pos, this.modelQ, this.myPlane, clamp((this.gForce - 3) / 6, 0, 1), 'me');
    }

    if (now - this.lastStateSent >= 50) {
      this.lastStateSent = now;
      this.net.send({ t: 'state', p: this.pos, q: this.q, s: this.speed, th: this.throttle, g: this.gForce });
    }
  }

  private crash() {
    const now = performance.now();
    if (now - this.crashAt < 500) return;
    this.crashAt = now;
    this.net.send({ t: 'crash' });
    this.speed = 0;
    this.pos[1] = 3;
    this.die(t('death.theSea'), 'crash', t('death.detailSea'));
  }

  private crashTerrain(ground: number) {
    const now = performance.now();
    if (now - this.crashAt < 500) return;
    this.crashAt = now;
    this.net.send({ t: 'crash', terrain: true });
    this.speed = 0;
    this.pos[1] = ground + 1;
    this.die(t('death.theTerrain'), 'terrain', t('death.detailTerrain'));
  }

  private tryFire(now: number, spec: PlaneSpec) {
    if (this.reloading) return;
    if (this.ammo <= 0) {
      this.startReload(now);
      return;
    }
    this.nextShot = now + 1000 / spec.fireRate;
    this.ammo--;
    // Guns are fixed to the airframe: the gun reticle is the true firing line.
    const fireDir = qForward(this.q);
    const muzzleLocals = this.ownMesh?.muzzles?.length ? this.ownMesh.muzzles : [[0, -0.4, -5] as Vec3];
    const count = Math.min(muzzleLocals.length, 6);
    const scaleModel = spec.model.scale;
    const right = qRight(this.modelQ);
    let firstMuzzle: Vec3 = this.pos;
    for (let i = 0; i < count; i++) {
      const local = scale(muzzleLocals[i], scaleModel);
      const muzzle = add(this.pos, qRotate(this.modelQ, local));
      if (i === 0) firstMuzzle = muzzle;
      const spread = local[0] * 0.0009;
      const dir = norm([fireDir[0] + right[0] * spread, fireDir[1] + right[1] * spread, fireDir[2] + right[2] * spread]);
      const vel = add(scale(dir, spec.bulletSpeed), this.vel);
      // Only the primary barrel applies damage; the rest are tracers, so the
      // salvo looks like the real battery without multiplying DPS.
      this.spawnBulletMesh(new THREE.Vector3(...muzzle), new THREE.Vector3(...vel), spec.weapon, true, i === 0 ? spec.dmg : 0);
      this.muzzleAt(muzzle, spec.weapon.flash);
    }
    this.net.send({ t: 'shot', p: firstMuzzle, d: fireDir, n: count });
    this.sound.gun(true, 0, 0, spec.weapon);
    if (this.ammo <= 0) this.startReload(now);
  }

  private startReload(now: number) {
    if (this.reloading || this.ammo >= this.maxAmmo) return;
    this.reloading = true;
    this.reloadEnd = now + RELOAD_MS;
    this.sound.reload(RELOAD_MS / 1000);
  }

  private tracerFor(color: string) {
    let set = this.tracerCache.get(color);
    if (!set) {
      const c = new THREE.Color(color);
      set = {
        mesh: new THREE.MeshBasicMaterial({
          color: c,
          blending: THREE.AdditiveBlending,
          transparent: true,
          opacity: 0.95,
        }),
        glow: new THREE.MeshBasicMaterial({
          color: c.clone().multiplyScalar(0.72),
          blending: THREE.AdditiveBlending,
          transparent: true,
          opacity: 0.16,
          depthWrite: false,
        }),
        trail: new THREE.LineBasicMaterial({
          color: c.clone().multiplyScalar(0.82),
          transparent: true,
          opacity: 0.5,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      };
      this.tracerCache.set(color, set);
    }
    return set;
  }

  private spawnBulletMesh(pos: THREE.Vector3, vel: THREE.Vector3, weapon: WeaponProfile, mine: boolean, dmg: number) {
    if (this.bullets.length > this.maxBullets) return;
    const set = this.tracerFor(weapon.tracer);
    const mesh = new THREE.Mesh(this.bulletGeo, set.mesh);
    const glow = new THREE.Mesh(this.bulletGlowGeo, set.glow);
    glow.renderOrder = 1;
    mesh.add(glow);
    mesh.position.copy(pos);
    mesh.lookAt(pos.clone().add(vel));
    this.world.scene.add(mesh);

    const trailPts = Array.from({ length: 7 }, () => pos.clone());
    const trailGeo = new THREE.BufferGeometry().setFromPoints(trailPts);
    const trail = new THREE.Line(trailGeo, set.trail);
    trail.frustumCulled = false;
    trail.renderOrder = 1;
    this.world.scene.add(trail);

    this.bullets.push({
      mesh,
      trail,
      trailPts,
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
      for (let p = b.trailPts.length - 1; p > 0; p--) b.trailPts[p].copy(b.trailPts[p - 1]);
      b.trailPts[0].copy(b.pos);
      const attr = b.trail.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let p = 0; p < b.trailPts.length; p++) {
        const pt = b.trailPts[p];
        attr.setXYZ(p, pt.x, pt.y, pt.z);
      }
      attr.needsUpdate = true;
      let hit = false;
      if (b.mine) {
        for (const r of this.remotes.values()) {
          if (!r.alive) continue;
          if (segmentSphere(b.prev, b.pos, r.pos, HIT_RADIUS)) {
            hit = true;
            const point = closestOnSegment(b.prev, b.pos, r.pos);
            if (b.dmg > 0) {
              const localQ: Quat = [r.quat.x, r.quat.y, r.quat.z, r.quat.w];
              const raw = qRotate(qConj(localQ), [point.x - r.pos.x, point.y - r.pos.y, point.z - r.pos.z]);
              const local = clampHitLocal([raw[0], raw[1], raw[2]]);
              const zone = classifyHit(local, planeOf(r.plane).model.kind);
              const impact = new THREE.Vector3(...add([r.pos.x, r.pos.y, r.pos.z], qRotate(localQ, local)));
              this.net.send({ t: 'hit', target: r.id, dmg: b.dmg, local });
              this.hitSpark(impact);
              this.ui.hitZone(zoneLabel(zone), zone, this.mouseScreen.x, this.mouseScreen.y);
              this.ui.hitMarker();
              this.sound.hit(zone);
              this.lastLocalHitAt = performance.now();
            } else {
              this.hitSpark(point);
            }
            break;
          }
        }
      }
      if (hit || b.life <= 0 || b.pos.y < 0) {
        this.world.scene.remove(b.mesh);
        this.world.scene.remove(b.trail);
        b.trail.geometry.dispose();
        this.bullets.splice(i, 1);
      }
    }
  }

  private updateRemotes(dt: number) {
    const renderT = performance.now() + this.clockOffset - 95;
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
      r.tag.sprite.visible = this.mode !== 'dead';
      r.tag.sprite.position.copy(r.pos);
      r.tag.sprite.position.y += 8.6;
      const d = dist([r.pos.x, r.pos.y, r.pos.z], this.pos);
      r.tag.update(r.hp / Math.max(1, r.maxHp), d);
      if (this.mode === 'dead') r.tag.sprite.visible = false;
      const remoteSpec = planeOf(r.plane);
      const lastSample = r.samples[r.samples.length - 1];
      const remoteThrottle = clamp((lastSample?.s ?? remoteSpec.speed * 0.7) / remoteSpec.speed, 0, 1);
      let remoteG = 1;
      if (s.length >= 2) {
        const q1 = s[s.length - 2];
        const q2 = s[s.length - 1];
        const f1 = qForward(q1.q);
        const f2 = qForward(q2.q);
        const angle = Math.acos(clamp(dot(f1, f2), -1, 1));
        const spanMs = Math.max(50, q2.t - q1.t);
        remoteG = clamp(1 + ((angle / (spanMs / 1000)) * q2.s) / 9.81, 1, 9);
      }
      this.animateMesh(r.mesh, dt, remoteThrottle, performance.now(), remoteG, 0, 0, lastSample?.s ?? 0);
      const nowVapor = performance.now();
      const vaporDist = dist([r.pos.x, r.pos.y, r.pos.z], this.pos);
      if (remoteG > 3.4 && (lastSample?.s ?? 0) > 70 && vaporDist < 950 && nowVapor - r.lastVapor > 36) {
        r.lastVapor = nowVapor;
        this.emitVaporPair(
          [r.pos.x, r.pos.y, r.pos.z],
          [r.quat.x, r.quat.y, r.quat.z, r.quat.w],
          r.plane,
          clamp((remoteG - 3) / 6, 0, 1),
          r.id,
        );
      }
      const holeNow = performance.now();
      const burning = r.alive && r.hp > 0 && r.hp / Math.max(1, r.maxHp) <= 0.3;
      r.mesh.fire.visible = burning;
      if (burning) {
        this.animateCriticalFire(r.mesh, holeNow);
        if (holeNow - r.lastFireAt > 105) {
          r.lastFireAt = holeNow;
          this.emitFireTrail(r.mesh, [r.pos.x, r.pos.y, r.pos.z], [r.quat.x, r.quat.y, r.quat.z, r.quat.w], [0, 0, 0]);
        }
      }
      if (r.mesh.holePoints.length > 0 && holeNow - r.lastHoleSmoke > 90) {
        r.lastHoleSmoke = holeNow;
        this.emitHoleSmoke(r.mesh, [r.pos.x, r.pos.y, r.pos.z], [r.quat.x, r.quat.y, r.quat.z, r.quat.w], [0, 0, 0], 4);
      }
      if (worstSystem(r.systems) > 0 && performance.now() - r.lastSmoke > 120) {
        r.lastSmoke = performance.now();
        this.remoteDamageSmoke(r);
      }
    }
  }

  private animateMesh(mesh: PlaneMesh | null, dt: number, throttle: number, now: number, gLoad = 1, stick = 0, bank = 0, speed = 0, boost = 0) {
    if (!mesh) return;
    mesh.flutter(now, speed);
    const load = clamp((gLoad - 1) / 6, -0.45, 1.5);
    const flexY = load * 0.95 + clamp(stick, 0, 1) * 0.12 + Math.sin(now * 0.017) * 0.02 * Math.abs(load);
    const flexX = clamp(bank, -1.4, 1.4) * 0.22 * Math.abs(load);
    mesh.flex.value.x += (flexX - mesh.flex.value.x) * Math.min(1, dt * 5);
    mesh.flex.value.y += (flexY - mesh.flex.value.y) * Math.min(1, dt * 5);
    mesh.applyFlex();
    mesh.prop.rotation.z += dt * (14 + throttle * 34);
    const th = clamp(throttle, 0, 1);
    if (mesh.jet) {
      const ab = clamp((th - 0.55) / 0.45, 0, 1);
      const flicker = 0.9 + Math.sin(now * 0.047) * 0.07 + Math.sin(now * 0.113) * 0.035;
      for (const g of mesh.glows) {
        const kind = g.userData.jetFlame as string | undefined;
        if (!kind) continue;
        const mat = g.material as THREE.MeshBasicMaterial;
        if (kind === 'glow') {
          g.scale.setScalar((0.75 + th * 0.35 + boost * 0.5) * flicker);
          mat.opacity = 0.5 + th * 0.35 + boost * 0.1;
        } else if (kind === 'outer') {
          g.scale.set(0.9 + th * 0.2 + boost * 0.3, 0.9 + th * 0.2 + boost * 0.3, (0.6 + th * 0.7 + ab * 0.8 + boost * 1.3) * flicker);
          mat.opacity = 0.08 + th * 0.12 + ab * 0.18 + boost * 0.26;
        } else if (kind === 'inner') {
          g.scale.set(0.85 + th * 0.25 + boost * 0.2, 0.85 + th * 0.25 + boost * 0.2, (0.5 + th * 0.5 + ab * 0.4 + boost * 0.9) * flicker);
          mat.opacity = 0.2 + th * 0.2 + ab * 0.16 + boost * 0.22;
        } else if (kind === 'spike') {
          g.scale.set(0.8 + th * 0.3 + boost * 0.25, 0.8 + th * 0.3 + boost * 0.25, (0.3 + th * 0.5 + ab * 1.0 + boost * 1.6) * flicker);
          mat.opacity = 0.02 + th * 0.04 + ab * 0.1 + boost * 0.16;
        }
      }
    } else {
      const pulse = 0.75 + th * 0.55 + boost * 0.55 + Math.sin(now * 0.03) * 0.06;
      for (const g of mesh.glows) g.scale.setScalar(pulse);
    }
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
    this.ownMesh.group.quaternion.set(this.modelQ[0], this.modelQ[1], this.modelQ[2], this.modelQ[3]);
  }

  private updateOwnShadow() {
    const alt = Math.max(0, this.pos[1]);
    const show = this.alive && alt < 620 && this.mode === 'playing';
    this.ownShadow.visible = show;
    if (!show) return;
    const fade = clamp(1 - alt / 620, 0, 1);
    this.ownShadow.position.set(this.pos[0], 0.6, this.pos[2]);
    const size = 18 + alt * 0.075;
    this.ownShadow.scale.set(size, size, 1);
    (this.ownShadow.material as THREE.MeshBasicMaterial).opacity = 0.34 * fade;
  }

  private updateCamera(dt: number) {
    const cam = this.world.camera;
    if (this.mode === 'playing') {
      const spec = planeOf(this.myPlane);
      const fwd = qForward(this.visualQ);
      const up = qUp(this.visualQ);
      const speedLen = Math.hypot(this.vel[0], this.vel[1], this.vel[2]);
      const velDir = speedLen > 1 ? norm(this.vel) : fwd;
      // Blend nose and flight path: the camera lags the nose so pitch and yaw
      // are visible instead of the aircraft looking glued level to the screen.
      const lookBack = this.keys.has('KeyC');
      const blend = norm(lerpVec(fwd, velDir, lookBack ? 0.2 : 0.7));
      const camQ = qLookDir(blend, 0);
      const dist = 14.5 + clamp(this.speed / spec.speed, 0, 1.3) * 1.8;
      // Looking back puts the camera in front of the aircraft, looking past it.
      const offset = qRotate(camQ, lookBack ? [0, 4.0, -13.5] : [2.6, 4.0, dist]);
      // Feed the aircraft's velocity into the target so the camera keeps a
      // constant distance instead of trailing kilometres behind at speed.
      const follow = 6;
      const desired = new THREE.Vector3(
        this.pos[0] + offset[0] + this.vel[0] / follow,
        this.pos[1] + offset[1] + this.vel[1] / follow,
        this.pos[2] + offset[2] + this.vel[2] / follow,
      );
      this.camPos.lerp(desired, 1 - Math.exp(-dt * follow));
      cam.position.copy(this.camPos);

      // Blend toward the aircraft's up axis once the wings pass ~60°, so an
      // inverted aircraft stays inverted instead of collapsing the camera up
      // vector and flipping the view.
      const worldUp: Vec3 = [0, 1, 0];
      const upright = clamp(dot(up, worldUp), -1, 1);
      let upMix = clamp((0.42 - upright) / 0.34, 0, 1);
      upMix = upMix * upMix * (3 - 2 * upMix);
      const upTarget = lookBack ? worldUp : norm(lerpVec(worldUp, up, upMix));
      this.camUp
        .lerp(new THREE.Vector3(upTarget[0], upTarget[1], upTarget[2]), 1 - Math.exp(-dt * 4.6))
        .normalize();
      cam.up.copy(this.camUp);
      // Look mostly along the flight path, not the nose: during a pitch or yaw
      // input the nose visibly leads the camera instead of staying glued level.
      const lookDir: Vec3 = lookBack ? [-fwd[0], -fwd[1], -fwd[2]] : norm(lerpVec(velDir, fwd, 0.3));
      const lookDistance = lookBack ? 55 : 65;
      const lookTarget = new THREE.Vector3(
        this.pos[0] + lookDir[0] * lookDistance - up[0] * (lookBack ? 1.5 : -2.2),
        this.pos[1] + lookDir[1] * lookDistance - up[1] * (lookBack ? 1.5 : -2.2),
        this.pos[2] + lookDir[2] * lookDistance - up[2] * (lookBack ? 1.5 : -2.2),
      );
      this.camLook.lerp(lookTarget, 1 - Math.exp(-dt * 10));
      cam.lookAt(this.camLook);

      // Directional damage kick, then a small camera roll jolt.
      if (this.hitKick.lengthSq() > 0.0001) {
        cam.position.add(this.hitKick);
        this.hitKick.multiplyScalar(Math.exp(-dt * 11));
      }
      if (Math.abs(this.hitKickRoll) > 0.0002) {
        cam.rotateZ(this.hitKickRoll);
        this.hitKickRoll *= Math.exp(-dt * 9);
      }

      // High-frequency airframe vibration: speed, G-load and cannon fire.
      const speedRatio = clamp(this.speed / spec.speed, 0, 1.4);
      this.vibePhase += dt * (82 + speedRatio * 72);
      const vib =
        (0.0022 + speedRatio * 0.0052 + clamp(this.gForce - 1, 0, 7) * 0.0011 + this.boostAmount * 0.0028) *
        (this.firing ? 2.2 : 1);
      cam.position.x += Math.sin(this.vibePhase) * vib;
      cam.position.y += Math.sin(this.vibePhase * 1.37 + 1.1) * vib * 0.8;
      cam.position.z += Math.cos(this.vibePhase * 0.91 + 2.3) * vib * 0.5;
      cam.rotateZ(Math.sin(this.vibePhase * 1.11) * vib * 0.03);

      // Smooth sinusoidal shake; no per-frame random vibration.
      if (this.shake > 0.002) {
        this.shakePhase += dt * 42;
        const amp = this.shake * 0.22;
        cam.position.x += Math.sin(this.shakePhase) * amp;
        cam.position.y += Math.sin(this.shakePhase * 1.31 + 1.2) * amp * 0.85;
        cam.position.z += Math.cos(this.shakePhase * 0.93) * amp * 0.5;
        this.shake *= Math.exp(-dt * 4.5);
      }
      if (this.stallAmount > 0.18) {
        this.buffetPhase += dt * (22 + this.stallAmount * 18);
        const amp = this.stallAmount * 0.05;
        cam.position.x += Math.sin(this.buffetPhase) * amp;
        cam.position.y += Math.cos(this.buffetPhase * 1.27) * amp;
      }

      // Fixed cockpit FOV: speed is carried by the border airflow streaks and
      // the world-space slipstream, not by a zooming lens.
      cam.fov += (62 - cam.fov) * (1 - Math.exp(-dt * 2.5));
      cam.updateProjectionMatrix();
    } else if (this.mode === 'dead') {
      const target = this.spectateId ? this.remotes.get(this.spectateId) : null;
      if (target && target.alive) {
        // Cinematic chase of the aircraft that shot us down: a slow,
        // level orbit behind its current heading, with a hard cut on the
        // first frame instead of a long camera fly-across.
        const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(target.quat);
        const flat = new THREE.Vector3(fwd.x, 0, fwd.z);
        if (flat.lengthSq() < 0.001) flat.set(0, 0, -1);
        flat.normalize();
        const side = new THREE.Vector3(-flat.z, 0, flat.x);
        const tv = this.remoteVelocity(target);
        const t = performance.now() * 0.00016;
        const desired = target.pos
          .clone()
          .addScaledVector(flat, -(27 + Math.sin(t * 0.7) * 3))
          .addScaledVector(side, Math.sin(t * 1.1) * 7)
          .add(new THREE.Vector3(tv[0] / 7, tv[1] / 7, tv[2] / 7))
          .add(new THREE.Vector3(0, 5.5 + Math.sin(t * 0.9) * 1.2, 0));
        desired.y = Math.max(desired.y, terrainHeightAt(desired.x, desired.z) + 6);
        if (this.camPos.distanceTo(desired) > 90) this.camPos.copy(desired);
        else this.camPos.lerp(desired, 1 - Math.exp(-dt * 5.2));
        cam.position.copy(this.camPos);
        cam.up.set(0, 1, 0);
        const lookAt = target.pos.clone().addScaledVector(fwd, 9).add(new THREE.Vector3(0, 1.2, 0));
        this.camLook.lerp(lookAt, 1 - Math.exp(-dt * 5));
        cam.lookAt(this.camLook);
        cam.fov += (52 - cam.fov) * (1 - Math.exp(-dt * 2));
        cam.updateProjectionMatrix();
      } else {
        if (this.spectateId) {
          this.spectateId = '';
          this.ui.setSpectate(null);
        }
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
      }
      if (this.shake > 0.001) {
        this.shakePhase += dt * 28;
        cam.position.x += Math.sin(this.shakePhase) * this.shake * 0.3;
        cam.position.y += Math.cos(this.shakePhase * 1.2) * this.shake * 0.3;
        this.shake *= Math.exp(-dt * 3);
      }
    }
  }

  private updateMenu(dt: number) {
    this.menuT += dt;
    if (this.speedLines) this.speedLines.visible = false;
    this.sparks.clear();
    this.ribbons.clear();
    if (this.vaporTrails.size) {
      for (const trail of this.vaporTrails.values()) {
        this.world.scene.remove(trail.line);
        trail.geo.dispose();
        (trail.line.material as THREE.Material).dispose();
      }
      this.vaporTrails.clear();
    }
    this.ui.setSunFlare(0, 0, 0);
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

  private explode(pos: Vec3, power: number, secondary = false) {
    const p = new THREE.Vector3(pos[0], pos[1], pos[2]);
    this.blastLight.position.copy(p);
    this.blastLight.intensity = 10 + power * 8;
    // White-hot core.
    for (let i = 0; i < 3; i++) {
      this.addParticle(
        p.clone().add(new THREE.Vector3((Math.random() - 0.5) * 3, (Math.random() - 0.5) * 3, (Math.random() - 0.5) * 3)),
        new THREE.Vector3(0, 2, 0),
        0.18 + Math.random() * 0.12,
        5 + Math.random() * 4,
        18 + Math.random() * 12,
        this.fireTex,
        true,
        0xffcf7a,
      );
    }
    for (let i = 0; i < 24; i++) {
      const dir = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.35, Math.random() - 0.5).normalize();
      const vel = dir.multiplyScalar((8 + Math.random() * 55) * power);
      const life = 0.45 + Math.random() * 1.1;
      this.addParticle(
        p.clone(),
        vel,
        life,
        3 + Math.random() * 5,
        12 + Math.random() * 26,
        this.fireTex,
        true,
        i % 3 === 0 ? 0xffd36a : 0xff8a2e,
        0.55,
      );
    }
    for (let i = 0; i < 16; i++) {
      const dir = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.55, Math.random() - 0.5).normalize();
      const vel = dir.multiplyScalar(4 + Math.random() * 18);
      const light = i % 2 === 0;
      this.addParticle(
        p.clone(),
        vel,
        1.6 + Math.random() * 1.5,
        5 + Math.random() * 5,
        24 + Math.random() * 28,
        this.smokeTex,
        false,
        light ? 0x5a5e62 : 0x26282a,
        light ? 0.3 : 0.5,
      );
    }
    // Fast sparks and molten shrapnel: velocity-stretched needles.
    for (let i = 0; i < 30; i++) {
      const dir = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.2, Math.random() - 0.5).normalize();
      const speed = (45 + Math.random() * 95) * Math.max(0.8, power);
      this.sparks.spawn(
        p,
        dir.multiplyScalar(speed),
        0.22 + Math.random() * 0.42,
        0.06 + Math.random() * 0.14,
        1.6 + Math.random() * 3.6,
        i % 4 === 0 ? 0xfff6da : i % 3 === 0 ? 0xffd36a : 0xff9738,
        0.9,
        11,
      );
    }
    // A handful of long, bright fragments that outrun the fireball.
    for (let i = 0; i < 5; i++) {
      const dir = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.6, Math.random() - 0.5).normalize();
      this.sparks.spawn(
        p,
        dir.multiplyScalar(110 + Math.random() * 90),
        0.3 + Math.random() * 0.3,
        0.09 + Math.random() * 0.07,
        4.5 + Math.random() * 3.5,
        0xffe9b5,
        0.5,
        6,
      );
    }
    // Expanding pressure rings, oriented to the camera by the sprite system.
    this.addParticle(p.clone(), new THREE.Vector3(0, 0, 0), 0.3, 4, 28 * Math.max(0.7, power), this.shockwaveTex, true, 0xffd8a8, 0.3);
    this.addParticle(p.clone(), new THREE.Vector3(0, 0, 0), 0.46, 3, 21 * Math.max(0.7, power), this.shockwaveTex, true, 0xffe6c4, 0.16);
    this.addParticle(p.clone(), new THREE.Vector3(0, 0, 0), 0.62, 2, 15 * Math.max(0.7, power), this.shockwaveTex, true, 0xfff2da, 0.1);
    if (!secondary && power >= 0.7) {
      const now = performance.now();
      for (let i = 0; i < 2; i++) {
        this.pendingBlasts.push({
          at: now + 140 + i * 180 + Math.random() * 120,
          pos: [pos[0] + (Math.random() - 0.5) * 12, pos[1] + (Math.random() - 0.5) * 6, pos[2] + (Math.random() - 0.5) * 12],
          power: 0.45 + Math.random() * 0.25,
        });
      }
    }
  }

  private updatePendingBlasts(now: number) {
    for (let i = this.pendingBlasts.length - 1; i >= 0; i--) {
      if (now >= this.pendingBlasts[i].at) {
        const b = this.pendingBlasts[i];
        this.pendingBlasts.splice(i, 1);
        this.explode(b.pos, b.power, true);
      }
    }
  }

  private splash(pos: Vec3, power = 1) {
    const p = new THREE.Vector3(pos[0], Math.max(1, pos[1]), pos[2]);
    for (let i = 0; i < 38; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = 4 + Math.random() * 18 * power;
      const vel = new THREE.Vector3(Math.cos(a) * r, 12 + Math.random() * 30 * power, Math.sin(a) * r);
      this.addParticle(
        p.clone(),
        vel,
        0.7 + Math.random() * 1.0,
        1.2 + Math.random() * 1.8,
        7 + Math.random() * 9,
        this.splashTex,
        true,
        0xd8f4ff,
      );
    }
    for (let i = 0; i < 15; i++) {
      const a = Math.random() * Math.PI * 2;
      const d = Math.random() * 7;
      this.addParticle(
        p.clone().add(new THREE.Vector3(Math.cos(a) * d, 0, Math.sin(a) * d)),
        new THREE.Vector3(Math.cos(a) * 5, 3 + Math.random() * 7, Math.sin(a) * 5),
        1.6 + Math.random() * 1.4,
        2 + Math.random() * 3,
        14 + Math.random() * 3,
        this.smokeTex,
        false,
        0xd4e7f2,
        0.32,
      );
    }
    // Expanding horizontal ripple, built from a flat plane rather than a camera-facing sprite.
    const ringMat = new THREE.MeshBasicMaterial({
      map: this.ringTex,
      color: 0xbfe8ff,
      transparent: true,
      opacity: 0.8,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    const ring = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(p.x, 0.65, p.z);
    ring.scale.setScalar(7);
    this.world.scene.add(ring);
    this.ripples.push({ mesh: ring, life: 0.9, maxLife: 0.9, from: 7, to: 95 * Math.max(0.7, power) });

    this.blastLight.position.set(p.x, 2, p.z);
    this.blastLight.intensity = 1.2;
  }

  private updateRipples(dt: number) {
    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const r = this.ripples[i];
      r.life -= dt;
      const t = clamp(1 - r.life / r.maxLife, 0, 1);
      const s = r.from + (r.to - r.from) * (1 - Math.pow(1 - t, 2));
      r.mesh.scale.set(s, s, 1);
      (r.mesh.material as THREE.MeshBasicMaterial).opacity = 0.8 * (1 - t);
      if (r.life <= 0) {
        this.world.scene.remove(r.mesh);
        (r.mesh.material as THREE.Material).dispose();
        r.mesh.geometry.dispose();
        this.ripples.splice(i, 1);
      }
    }
  }

  private wreckMaterial(color: string) {
    let mat = this.wreckMats.get(color);
    if (!mat) {
      mat = new THREE.MeshStandardMaterial({
        color,
        roughness: 0.58,
        metalness: 0.35,
        flatShading: true,
        side: THREE.DoubleSide,
      });
      this.wreckMats.set(color, mat);
    }
    return mat;
  }

  /** Break the airframe into chunky, tumbling fragments instead of a clean pop. */
  private spawnWreck(pos: Vec3, q: Quat, planeId: string, baseVel: Vec3, power = 1) {
    const spec = planeOf(planeId);
    const s = spec.model.scale;
    const palette = [spec.body, spec.body, spec.accent, '#1c2125'];
    const pieces: Array<{ local: Vec3; size: Vec3 }> = [];
    for (let i = 0; i < 8; i++) {
      pieces.push({
        local: [(Math.random() - 0.5) * 0.9, (Math.random() - 0.5) * 0.7, -4.4 + i * 1.25],
        size: [0.38 + Math.random() * 0.3, 0.32 + Math.random() * 0.3, 0.55 + Math.random() * 0.5],
      });
    }
    for (const side of [-1, 1]) {
      for (let j = 0; j < 4; j++) {
        pieces.push({
          local: [side * (1.35 + j * 1.05), (Math.random() - 0.5) * 0.12, (Math.random() - 0.5) * 1.5],
          size: [0.58 + Math.random() * 0.3, 0.12, 0.6 + Math.random() * 0.5],
        });
      }
    }
    for (const side of [-1, 1]) {
      pieces.push({
        local: [side * 1.1, 0.9, 3.9 + Math.random() * 0.4],
        size: [0.7, 0.35, 0.45],
      });
    }
    for (let i = 0; i < 2; i++) {
      pieces.push({
        local: [(Math.random() - 0.5) * 0.8, (Math.random() - 0.5) * 0.5, -5.2 - i * 0.35],
        size: [0.5, 0.4, 0.7],
      });
    }

    for (const piece of pieces) {
      const world = add(pos, qRotate(q, scale(piece.local, s)));
      const mat = this.wreckMaterial(palette[Math.floor(Math.random() * palette.length)]);
      const mesh = new THREE.Mesh(this.wreckGeo, mat);
      mesh.position.set(world[0], world[1], world[2]);
      mesh.scale.set(piece.size[0] * s, piece.size[1] * s, piece.size[2] * s);
      mesh.rotation.set(Math.random() * 6.28, Math.random() * 6.28, Math.random() * 6.28);
      mesh.castShadow = true;
      this.world.scene.add(mesh);
      const out = norm([world[0] - pos[0], world[1] - pos[1] + 1.5, world[2] - pos[2]]);
      this.wrecks.push({
        mesh,
        vel: new THREE.Vector3(
          baseVel[0] * 0.5 + out[0] * (7 + Math.random() * 16) * power,
          baseVel[1] * 0.3 + out[1] * (5 + Math.random() * 12) * power + 4,
          baseVel[2] * 0.5 + out[2] * (7 + Math.random() * 16) * power,
        ),
        spin: new THREE.Vector3((Math.random() - 0.5) * 9, (Math.random() - 0.5) * 9, (Math.random() - 0.5) * 9),
        life: 3.2 + Math.random() * 1.6,
        maxLife: 4.8,
      });
    }
    for (let i = 0; i < 8; i++) {
      this.addParticle(
        new THREE.Vector3(pos[0] + (Math.random() - 0.5) * 6, pos[1] + (Math.random() - 0.5) * 3, pos[2] + (Math.random() - 0.5) * 6),
        new THREE.Vector3((Math.random() - 0.5) * 4, 2 + Math.random() * 3, (Math.random() - 0.5) * 4),
        1.4 + Math.random(),
        1.5,
        9,
        this.smokeTex,
        false,
        0x2a2c2d,
        0.5,
      );
    }
    if (power > 0.7) {
      for (let i = 0; i < 6; i++) {
        this.addParticle(
          new THREE.Vector3(pos[0] + (Math.random() - 0.5) * 4, pos[1] + (Math.random() - 0.5) * 2, pos[2] + (Math.random() - 0.5) * 4),
          new THREE.Vector3((Math.random() - 0.5) * 3, 1 + Math.random() * 3, (Math.random() - 0.5) * 3),
          0.5 + Math.random() * 0.4,
          1.5,
          7,
          this.fireTex,
          true,
        );
      }
    }
  }

  private updateWrecks(dt: number) {
    for (let i = this.wrecks.length - 1; i >= 0; i--) {
      const w = this.wrecks[i];
      w.life -= dt;
      w.vel.y -= 19 * dt;
      w.vel.multiplyScalar(1 - dt * 0.55);
      w.mesh.position.addScaledVector(w.vel, dt);
      w.mesh.rotation.x += w.spin.x * dt;
      w.mesh.rotation.y += w.spin.y * dt;
      w.mesh.rotation.z += w.spin.z * dt;
      if (w.mesh.position.y < 0.4) {
        w.mesh.position.y = 0.4;
        w.vel.y *= -0.18;
        w.vel.x *= 0.62;
        w.vel.z *= 0.62;
        w.spin.multiplyScalar(0.7);
      }
      if (w.life <= 0) {
        this.world.scene.remove(w.mesh);
        this.wrecks.splice(i, 1);
      }
    }
  }

  /**
   * Keep the victim's airframe in the world as a burning wreck instead of
   * popping it into loose debris. The clone shares geometry/materials with the
   * live aircraft, so it costs object wrappers only.
   */
  private startFallingWreck(victim: Remote, m: Extract<ServerMsg, { t: 'kill' }>): boolean {
    // Clone even when a snapshot already hid the mesh this frame.
    while (this.fallingWrecks.length >= 4) {
      const oldest = this.fallingWrecks.shift();
      if (oldest) this.finishFallingWreck(oldest, false);
    }
    const group = victim.mesh.group.clone(true) as THREE.Group;
    group.visible = true;
    group.position.copy(victim.pos);
    if (group.position.y < 1) group.position.set(m.pos[0], m.pos[1], m.pos[2]);
    group.quaternion.copy(victim.quat);
    this.world.scene.add(group);

    const spec = planeOf(victim.plane);
    const jet = spec.model.kind === 'jet';
    const flames: Array<{ sprite: THREE.Sprite; base: number }> = [];
    const localPoints: Vec3[] = jet
      ? [
          [0, 0.5, 3.3],
          [0, 0.25, 1.5],
        ]
      : [
          [0, 0.4, -2.6],
          [0, 0.5, 0.4],
        ];
    for (const local of localPoints) {
      const material = new THREE.SpriteMaterial({
        map: this.fireTex,
        color: 0xffa64c,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const sprite = new THREE.Sprite(material);
      sprite.position.set(local[0], local[1], local[2]);
      const base = 3.2 + Math.random() * 1.1;
      sprite.scale.set(base, base * 1.35, 1);
      group.add(sprite);
      flames.push({ sprite, base });
    }

    const vv = this.remoteVelocity(victim);
    const speed = Math.hypot(vv[0], vv[1], vv[2]);
    const dir = speed > 4 ? norm(vv) : qForward(victim.quat.toArray() as Quat);
    const vel = new THREE.Vector3(dir[0], dir[1], dir[2]).multiplyScalar(Math.max(22, speed * 0.62));

    this.fallingWrecks.push({
      id: Math.random().toString(36).slice(2),
      group,
      vel,
      spin: new THREE.Vector3(0.55 + Math.random() * 0.9, 0.35 + Math.random() * 0.7, 1.8 + Math.random() * 2.4),
      age: 0,
      maxAge: 18,
      plane: victim.plane,
      jet,
      phase: Math.random() * Math.PI * 2,
      lastTrail: 0,
      nextBlast: performance.now() + 450 + Math.random() * 500,
      nextDebris: performance.now() + 320 + Math.random() * 420,
      flames,
    });

    // Immediate hit feedback at the kill point; the big blast waits for impact.
    const p = new THREE.Vector3(m.pos[0], m.pos[1], m.pos[2]);
    this.muzzleAt(m.pos, '#ffd39a', 1.6);
    this.hitSpark(p);
    for (let i = 0; i < 5; i++) {
      this.addParticle(
        p.clone().add(new THREE.Vector3((Math.random() - 0.5) * 4, (Math.random() - 0.5) * 2, (Math.random() - 0.5) * 4)),
        new THREE.Vector3((Math.random() - 0.5) * 6, 2 + Math.random() * 4, (Math.random() - 0.5) * 6),
        0.45 + Math.random() * 0.3,
        2.2,
        8,
        this.fireTex,
        true,
        0xffbe6a,
        0.9,
        true,
      );
    }
    return true;
  }

  private updateFallingWrecks(dt: number, now: number) {
    for (let i = this.fallingWrecks.length - 1; i >= 0; i--) {
      const w = this.fallingWrecks[i];
      w.age += dt;

      // Gravity, drag and a rolling spiral.
      w.vel.y -= 22 * dt;
      w.vel.multiplyScalar(1 - dt * 0.2);
      const right = new THREE.Vector3(1, 0, 0).applyQuaternion(w.group.quaternion);
      w.vel.addScaledVector(right, Math.sin(w.age * 2.7 + w.phase) * 32 * dt);
      w.group.position.addScaledVector(w.vel, dt);
      const spinQ = new THREE.Quaternion().setFromEuler(
        new THREE.Euler(w.spin.x * dt, w.spin.y * dt, w.spin.z * dt, 'XYZ'),
      );
      w.group.quaternion.multiply(spinQ);

      for (const f of w.flames) {
        const k = 0.82 + Math.random() * 0.4;
        const b = f.base * k;
        f.sprite.scale.set(b, b * 1.35, 1);
        (f.sprite.material as THREE.SpriteMaterial).opacity = 0.5 + Math.random() * 0.4;
      }

      if (now - w.lastTrail > 42) {
        w.lastTrail = now;
        const nozzle = new THREE.Vector3(0, 0.4, w.jet ? 3.2 : -2.6)
          .applyQuaternion(w.group.quaternion)
          .add(w.group.position);
        const jitter = () => (Math.random() - 0.5) * 3;
        this.ribbons.emit(
          `wreck:${w.id}`,
          nozzle,
          w.vel.clone().normalize(),
          5.6,
          0.78,
          2.1,
          0x27292b,
        );
        this.addParticle(
          nozzle,
          new THREE.Vector3(jitter(), 1.2 + Math.random() * 2.4, jitter()),
          2.8 + Math.random() * 0.8,
          3.4,
          20 + Math.random() * 5,
          this.smokeTex,
          false,
          0x252728,
          0.32,
          true,
          0.65,
        );
        if (Math.random() < 0.85) {
          this.addParticle(
            nozzle,
            new THREE.Vector3(jitter() * 2, 0.8 + Math.random(), jitter() * 2),
            0.32 + Math.random() * 0.2,
            2.6,
            9 + Math.random() * 4,
            this.fireTex,
            true,
            0xffb057,
            0.9,
            true,
          );
        }
      }

      if (now >= w.nextBlast) {
        w.nextBlast = now + 600 + Math.random() * 900;
        const p = w.group.position.clone();
        this.muzzleAt([p.x, p.y, p.z], '#ffd39a', 1.3 + Math.random() * 0.5);
        for (let k = 0; k < 4; k++) {
          this.addParticle(
            p.clone(),
            new THREE.Vector3((Math.random() - 0.5) * 7, 1 + Math.random() * 5, (Math.random() - 0.5) * 7),
            0.5 + Math.random() * 0.35,
            2.4,
            8,
            this.fireTex,
            true,
            0xffc26b,
            0.9,
            true,
          );
        }
        const { pan, dist } = this.soundPos([p.x, p.y, p.z]);
        if (dist < 750) this.sound.explosion(0.2 + Math.random() * 0.15, pan, dist);
      }

      if (now >= w.nextDebris) {
        w.nextDebris = now + 420 + Math.random() * 650;
        this.shedWreckChunk(w);
      }

      const ground = terrainHeightAt(w.group.position.x, w.group.position.z);
      const floor = ground > 0.5 ? ground : 0.6;
      if (w.group.position.y <= floor + 1.2) {
        this.finishFallingWreck(w, true);
        this.fallingWrecks.splice(i, 1);
        continue;
      }
      if (w.age > w.maxAge) {
        this.finishFallingWreck(w, false);
        this.fallingWrecks.splice(i, 1);
      }
    }
  }

  private shedWreckChunk(w: FallingWreck) {
    const spec = planeOf(w.plane);
    const s = spec.model.scale;
    const palette = [spec.body, spec.accent, '#1c2125'];
    const mesh = new THREE.Mesh(this.wreckGeo, this.wreckMaterial(palette[Math.floor(Math.random() * palette.length)]));
    mesh.position.copy(w.group.position);
    mesh.scale.set(0.3 * s + Math.random() * 0.35, 0.26 * s + Math.random() * 0.3, 0.45 * s + Math.random() * 0.5);
    mesh.rotation.set(Math.random() * 6.28, Math.random() * 6.28, Math.random() * 6.28);
    mesh.castShadow = true;
    this.world.scene.add(mesh);
    for (let i = 0; i < 2; i++) {
      const dir = new THREE.Vector3(
        w.vel.x + (Math.random() - 0.5) * 30,
        w.vel.y + (Math.random() - 0.5) * 30,
        w.vel.z + (Math.random() - 0.5) * 30,
      );
      this.sparks.spawn(
        mesh.position,
        dir,
        0.2 + Math.random() * 0.25,
        0.07 + Math.random() * 0.08,
        1.4 + Math.random() * 2.2,
        0xffd9a0,
        0.7,
        8,
      );
    }
    this.wrecks.push({
      mesh,
      vel: new THREE.Vector3(
        w.vel.x * 0.85 + (Math.random() - 0.5) * 9,
        w.vel.y * 0.7 + (Math.random() - 0.5) * 7,
        w.vel.z * 0.85 + (Math.random() - 0.5) * 9,
      ),
      spin: new THREE.Vector3((Math.random() - 0.5) * 10, (Math.random() - 0.5) * 10, (Math.random() - 0.5) * 10),
      life: 3 + Math.random() * 2,
      maxLife: 5,
    });
  }

  private finishFallingWreck(w: FallingWreck, impact: boolean) {
    const p = w.group.position;
    const pos: Vec3 = [p.x, Math.max(1, p.y), p.z];
    const q: Quat = [w.group.quaternion.x, w.group.quaternion.y, w.group.quaternion.z, w.group.quaternion.w];
    const vel: Vec3 = [w.vel.x, w.vel.y, w.vel.z];
    const overWater = terrainHeightAt(pos[0], pos[2]) <= 0.5;
    if (impact) {
      if (overWater) {
        this.splash(pos, 1.6);
        this.spawnWreck(pos, q, w.plane, vel, 0.7);
      } else {
        this.explode(pos, 1.35);
        this.spawnWreck(pos, q, w.plane, vel, 1.25);
      }
      const { pan, dist } = this.soundPos(pos);
      if (dist < 1600) {
        if (overWater) this.sound.splash(1, pan, dist);
        else this.sound.explosion(1, pan, dist);
      }
      if (dist < 900) this.shake = Math.max(this.shake, 1.1 * (1 - dist / 900));
    } else {
      this.explode(pos, 0.9);
    }
    this.world.scene.remove(w.group);
    for (const f of w.flames) (f.sprite.material as THREE.SpriteMaterial).dispose();
    w.flames.length = 0;
  }

  private hitSpark(pos: THREE.Vector3) {
    for (let i = 0; i < 7; i++) {
      const dir = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.25, Math.random() - 0.5).normalize();
      const speed = 26 + Math.random() * 68;
      this.sparks.spawn(
        pos,
        dir.multiplyScalar(speed),
        0.14 + Math.random() * 0.22,
        0.07 + Math.random() * 0.09,
        1.0 + (speed / 90) * 2.4,
        i % 3 === 0 ? 0xfff4d2 : 0xffc568,
        1.1,
        14,
      );
    }
    this.addParticle(pos.clone(), new THREE.Vector3(), 0.1, 1.5, 4.2, this.fireTex, true, 0xffd9a0, 0.75);
  }

  private onSystemsChanged(prev: Systems, next: Systems, pos: Vec3, q: Quat, planeId: string) {
    const jet = planeOf(planeId).model.kind === 'jet';
    if (next.wingL > prev.wingL) this.spawnDebris(pos, q, [-3.5, 0, 0.2], next.wingL >= 3 ? 9 : 4);
    if (next.wingR > prev.wingR) this.spawnDebris(pos, q, [3.5, 0, 0.2], next.wingR >= 3 ? 9 : 4);
    if (next.tail > prev.tail) this.spawnDebris(pos, q, [0, 1.0, 3.2], next.tail >= 3 ? 7 : 3);
    if (next.engine > prev.engine) {
      this.spawnDebris(pos, q, jet ? [0, 0, 3.6] : [0, 0, -3.4], next.engine >= 3 ? 8 : 3);
    }
  }

  private detachDebris(mesh: PlaneMesh, zone: HitZone, pos: Vec3, q: Quat, vel: Vec3) {
    const part = mesh.detach(zone);
    if (!part) return;
    const world = part.pos;
    const away = norm([
      world.x - pos[0] + (Math.random() - 0.5) * 2,
      world.y - pos[1] + Math.random() * 1.5,
      world.z - pos[2] + (Math.random() - 0.5) * 2,
    ]);
    const velPart = new THREE.Vector3(
      vel[0] * 0.72 + away[0] * (6 + Math.random() * 11),
      vel[1] * 0.5 + away[1] * (4 + Math.random() * 8) + 2,
      vel[2] * 0.72 + away[2] * (6 + Math.random() * 11),
    );
    part.mesh.castShadow = true;
    this.world.scene.add(part.mesh);
    this.debrisParts.push({
      mesh: part.mesh,
      vel: velPart,
      spin: new THREE.Vector3(
        (Math.random() - 0.5) * 10,
        (Math.random() - 0.5) * 10,
        (Math.random() - 0.5) * 10,
      ),
      life: 4.5 + Math.random() * 2,
    });
    this.hitSpark(world.clone());
    this.addParticle(
      world.clone(),
      new THREE.Vector3(0, 1.5, 0),
      0.9,
      0.5,
      4,
      this.smokeTex,
      false,
      0x44484b,
      0.4,
    );
  }

  private updateDebris(dt: number) {
    for (let i = this.debrisParts.length - 1; i >= 0; i--) {
      const d = this.debrisParts[i];
      d.life -= dt;
      d.vel.y -= 9.81 * dt;
      d.vel.multiplyScalar(1 - dt * 0.3);
      d.mesh.position.addScaledVector(d.vel, dt);
      d.mesh.rotation.x += d.spin.x * dt;
      d.mesh.rotation.y += d.spin.y * dt;
      d.mesh.rotation.z += d.spin.z * dt;
      if (d.life <= 0 || d.mesh.position.y < 0.2) {
        this.world.scene.remove(d.mesh);
        this.debrisParts.splice(i, 1);
      }
    }
  }

  private spawnDebris(pos: Vec3, q: Quat, local: Vec3, count: number) {
    const world = add(pos, qRotate(q, local));
    for (let i = 0; i < count; i++) {
      const vel = new THREE.Vector3(
        (Math.random() - 0.5) * 8,
        -1 + Math.random() * 4,
        (Math.random() - 0.5) * 8,
      );
      this.addParticle(
        new THREE.Vector3(world[0], world[1], world[2]),
        vel,
        0.8 + Math.random() * 1.0,
        0.45 + Math.random() * 0.4,
        1.4 + Math.random() * 1.2,
        this.smokeTex,
        false,
        0x34383b,
      );
    }
    this.addParticle(
      new THREE.Vector3(world[0], world[1], world[2]),
      new THREE.Vector3(0, 1, 0),
      0.28,
      1.2,
      3.2,
      this.fireTex,
      true,
    );
    for (let i = 0; i < 4; i++) {
      const dir = new THREE.Vector3(
        (Math.random() - 0.5) * 2,
        Math.random() * 0.8,
        (Math.random() - 0.5) * 2,
      ).normalize();
      this.sparks.spawn(
        new THREE.Vector3(world[0], world[1], world[2]),
        dir.multiplyScalar(35 + Math.random() * 55),
        0.16 + Math.random() * 0.2,
        0.06 + Math.random() * 0.08,
        1.0 + Math.random() * 2.0,
        i % 2 === 0 ? 0xfff1c8 : 0xffbf62,
        0.9,
        12,
      );
    }
  }

  private muzzleAt(pos: Vec3, colour = '#ffd070', size = 1) {
    const p = new THREE.Vector3(pos[0], pos[1], pos[2]);
    this.addParticle(p, new THREE.Vector3(0, 0, 0), 0.06, 2.4 * size, 5.5 * size, this.fireTex, true, colour);
  }

  private addParticle(
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    life: number,
    s0: number,
    s1: number,
    tex: THREE.Texture,
    additive: boolean,
    color: THREE.ColorRepresentation = 0xffffff,
    opacity = 0.9,
    urgent = false,
    fadeK = 1.25,
  ) {
    // Missile trails and explosions may overrun the soft budget a little: they
    // are the effects the player is actually looking at.
    if (this.particles.length > this.maxParticles + (urgent ? 180 : 0)) return;
    const map =
      tex === this.smokeTex
        ? this.smokeTextures[Math.floor(Math.random() * this.smokeTextures.length)]
        : tex === this.fireTex
          ? this.fireTextures[Math.floor(Math.random() * this.fireTextures.length)]
          : tex;
    const tint = new THREE.Color(color);
    tint.multiplyScalar(additive ? 0.9 + Math.random() * 0.2 : 0.82 + Math.random() * 0.36);
    const mat = new THREE.SpriteMaterial({
      map,
      color: tint,
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      opacity: 1,
      rotation: Math.random() * Math.PI * 2,
    });
    const sprite = new THREE.Sprite(mat);
    sprite.position.copy(pos);
    sprite.scale.setScalar(s0);
    this.world.scene.add(sprite);
    const sizeMid = Math.max(s0, s1);
    const rise = additive
      ? sizeMid < 4
        ? 0.2 + Math.random() * 0.4
        : 0.3 + Math.random() * 0.5
      : 0.6 + Math.min(1.4, sizeMid * 0.035) + Math.random() * 0.7;
    this.particles.push({
      sprite,
      vel: vel.clone(),
      life,
      maxLife: life,
      size0: s0,
      size1: s1,
      opacity,
      age: 0,
      spin: (Math.random() - 0.5) * (additive ? 1.4 : 0.8),
      phase: Math.random() * Math.PI * 2,
      swirl: additive ? 0.3 : 1.1 + Math.random() * 1.8,
      rise,
      drag: additive ? 0.9 + Math.random() * 0.9 : 0.7 + Math.random() * 0.7,
      gravity: additive && sizeMid < 4 ? 16 : 0,
      additive,
      fadeK,
    });
  }

  private emitHoleSmoke(mesh: PlaneMesh, pos: Vec3, q: Quat, vel: Vec3, max = 3) {
    const pts = mesh.holePoints;
    if (!pts.length) return;
    const count = Math.min(max, pts.length);
    for (let i = 0; i < count; i++) {
      const local = pts[Math.floor(Math.random() * pts.length)];
      const world = add(pos, qRotate(q, scale(local, mesh.group.scale.x)));
      this.addParticle(
        new THREE.Vector3(world[0], world[1], world[2]),
        new THREE.Vector3(
          -vel[0] * 0.018 + (Math.random() - 0.5) * 1.5,
          0.7 + Math.random() * 1.6,
          -vel[2] * 0.018 + (Math.random() - 0.5) * 1.5,
        ),
        1.2 + Math.random() * 1.1,
        0.5 + Math.random() * 0.4,
        5.5 + Math.random() * 3.0,
        this.smokeTex,
        false,
        0x565b5f,
        0.55,
      );
    }
  }

  private animateCriticalFire(mesh: PlaneMesh, now: number) {
    mesh.fire.children.forEach((child) => {
      const sprite = child as THREE.Sprite;
      const base = (sprite.userData.base as number) || 2;
      const phase = (sprite.userData.phase as number) || 0;
      const flicker =
        0.82 +
        0.22 * Math.sin(now * 0.021 + phase) +
        0.08 * Math.sin(now * 0.049 + phase * 2.1);
      sprite.scale.setScalar(base * flicker);
      const mat = sprite.material as THREE.SpriteMaterial;
      mat.rotation = Math.sin(now * 0.003 + phase) * 0.12;
      mat.opacity = ((sprite.userData.baseOpacity as number) || 0.8) * (0.72 + flicker * 0.3);
    });
  }

  private emitFireTrail(mesh: PlaneMesh, pos: Vec3, q: Quat, vel: Vec3) {
    const points = mesh.firePoints;
    const point = points[Math.floor(Math.random() * points.length)];
    const world = add(pos, qRotate(q, scale(point, mesh.group.scale.x)));
    this.addParticle(
      new THREE.Vector3(world[0], world[1], world[2]),
      new THREE.Vector3(
        -vel[0] * 0.03 + (Math.random() - 0.5) * 1.6,
        1.2 + Math.random() * 2.2,
        -vel[2] * 0.03 + (Math.random() - 0.5) * 1.6,
      ),
      0.35 + Math.random() * 0.25,
      1.2 + Math.random() * 0.8,
      5 + Math.random() * 3,
      this.fireTex,
      true,
      0xff8a2e,
    );
    if (Math.random() < 0.5) {
      this.addParticle(
        new THREE.Vector3(world[0], world[1], world[2]),
        new THREE.Vector3((Math.random() - 0.5) * 1.4, 1.4 + Math.random() * 1.8, (Math.random() - 0.5) * 1.4),
        1.2 + Math.random() * 0.8,
        1.0,
        7 + Math.random() * 3,
        this.smokeTex,
        false,
        0x242628,
        0.42,
      );
    }
  }

  private updateCriticalFire(now: number) {
    if (!this.ownMesh) return;
    const burning = this.alive && this.mode === 'playing' && this.hp > 0 && this.hp / Math.max(1, this.maxHp) <= 0.3;
    this.ownMesh.fire.visible = burning;
    if (!burning) return;
    this.animateCriticalFire(this.ownMesh, now);
    if (now - this.lastCriticalFireAt > 95) {
      this.lastCriticalFireAt = now;
      this.emitFireTrail(this.ownMesh, this.pos, this.modelQ, this.vel);
    }
  }

  private updateHoleSmoke(now: number) {
    if (!this.alive || this.mode !== 'playing' || !this.ownMesh) return;
    const damaged = this.ownMesh.holePoints.length > 0 || worstSystem(this.systems) > 0;
    if (!damaged || now - this.lastHoleSmokeAt < 60) return;
    this.lastHoleSmokeAt = now;
    this.emitHoleSmoke(this.ownMesh, this.pos, this.modelQ, this.vel, 5);
  }

  /** Secondary damage effects: coolant mist, embers and electrical arcs. */
  private damageEffects(pos: Vec3, q: Quat, sys: Systems, planeId: string) {
    const spec = planeOf(planeId);
    const s = spec.model.scale;
    const jet = spec.model.kind === 'jet';
    const wingL = sys.wingL >= 2;
    const wingR = sys.wingR >= 2;
    if (wingL || wingR) {
      const side = wingL && !wingR ? -1 : wingR && !wingL ? 1 : Math.random() < 0.5 ? -1 : 1;
      const wp = add(pos, qRotate(q, [side * 2.55 * s, 0.05 * s, 0.35 * s]));
      const p = new THREE.Vector3(wp[0], wp[1], wp[2]);
      if (Math.random() < 0.72) {
        this.addParticle(
          p.clone(),
          new THREE.Vector3((Math.random() - 0.5) * 1.8, 1.1 + Math.random() * 1.4, (Math.random() - 0.5) * 1.8),
          0.85 + Math.random() * 0.5,
          0.45,
          3.2 + Math.random() * 2.0,
          this.smokeTex,
          false,
          0xdbeef7,
          0.34,
        );
      }
      if ((sys.wingL >= 3 || sys.wingR >= 3) && Math.random() < 0.5) {
        for (let i = 0; i < 5; i++) {
          const dir = new THREE.Vector3(
            (Math.random() - 0.5) * 2,
            Math.random() * 1.2 - 0.2,
            (Math.random() - 0.5) * 2,
          ).normalize();
          this.sparks.spawn(p, dir.multiplyScalar(38 + Math.random() * 75), 0.12 + Math.random() * 0.18, 0.05, 1.0 + Math.random() * 1.8, 0xfff2b0, 0.9, 10);
        }
      }
    }
    if (sys.engine >= 2) {
      const ex = add(pos, qRotate(q, [0, 0.18 * s, (jet ? 2.85 : -2.4) * s]));
      const ep = new THREE.Vector3(ex[0], ex[1], ex[2]);
      for (let i = 0; i < 2; i++) {
        const dir = new THREE.Vector3(
          (Math.random() - 0.5) * 2,
          (Math.random() - 0.5) * 1.4,
          (Math.random() - 0.5) * 2,
        ).normalize();
        this.sparks.spawn(ep, dir.multiplyScalar(20 + Math.random() * 45), 0.2 + Math.random() * 0.3, 0.055, 1.0 + Math.random() * 1.6, i === 0 ? 0xffd27a : 0xff8a36, 1.0, 7);
      }
      if (sys.engine >= 3 && Math.random() < 0.45) {
        for (let i = 0; i < 6; i++) {
          const dir = new THREE.Vector3(
            (Math.random() - 0.5) * 2,
            (Math.random() - 0.5) * 2,
            (Math.random() - 0.5) * 2,
          ).normalize();
          this.sparks.spawn(ep, dir.multiplyScalar(55 + Math.random() * 90), 0.10 + Math.random() * 0.14, 0.045, 0.8 + Math.random() * 1.4, 0xfffbe0, 0.8, 4);
        }
      }
    }
  }

  private emitOwnDamageSmoke() {
    const sys = this.systems;
    if (sys.engine <= 0) return;
    const q = this.modelQ;
    const heavy = sys.engine >= 2;
    const origin = add(this.pos, qRotate(q, [0, 0.15, 2.9]));
    const f = qForward(q);
    this.ribbons.emit(
      'dmg:me',
      new THREE.Vector3(origin[0], origin[1] - 0.12, origin[2]),
      new THREE.Vector3(f[0], f[1], f[2]),
      heavy ? 3.4 : 2.2,
      heavy ? 0.78 : 0.62,
      heavy ? 2.1 : 1.7,
      heavy ? 0x2c2e30 : 0x50545a,
    );
    if (sys.engine >= 2 && Math.random() < 0.55) {
      const firePos = add(this.pos, qRotate(q, [0, 0.1, 3.4]));
      this.addParticle(
        new THREE.Vector3(...firePos),
        new THREE.Vector3((Math.random() - 0.5) * 2, 1, (Math.random() - 0.5) * 2),
        0.35,
        1.2,
        4,
        this.fireTex,
        true,
      );
    }
    this.damageEffects(this.pos, this.modelQ, sys, this.myPlane);
  }

  private remoteDamageSmoke(r: Remote) {
    if (r.systems.engine <= 0) return;
    const q: Quat = [r.quat.x, r.quat.y, r.quat.z, r.quat.w];
    const sys = r.systems;
    const heavy = sys.engine >= 2;
    const p = add([r.pos.x, r.pos.y, r.pos.z], qRotate(q, [0, 0.15, 3.0]));
    const f = qForward(q);
    this.ribbons.emit(
      `dmg:${r.id}`,
      new THREE.Vector3(p[0], p[1], p[2]),
      new THREE.Vector3(f[0], f[1], f[2]),
      heavy ? 3.6 : 2.3,
      heavy ? 0.8 : 0.58,
      heavy ? 2.1 : 1.7,
      heavy ? 0x2a2c2e : 0x51555a,
    );
    if (heavy && Math.random() < 0.4) {
      this.addParticle(
        new THREE.Vector3(p[0], p[1], p[2]),
        new THREE.Vector3((Math.random() - 0.5) * 2, 1.2, (Math.random() - 0.5) * 2),
        0.3,
        1.0,
        3.5,
        this.fireTex,
        true,
      );
    }
    this.damageEffects([r.pos.x, r.pos.y, r.pos.z], q, sys, r.plane);
  }

  private updateParticles(dt: number) {
    this.blastLight.intensity *= Math.exp(-dt * 7);
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.age += dt;
      p.life -= dt;
      const t = 1 - p.life / p.maxLife;
      p.sprite.position.addScaledVector(p.vel, dt);
      p.vel.multiplyScalar(Math.exp(-p.drag * dt));
      p.vel.y -= p.gravity * dt;
      p.sprite.position.y += p.rise * dt;
      const swirl = Math.sin(p.age * 2.2 + p.phase) * p.swirl;
      p.sprite.position.x += swirl * dt;
      p.sprite.position.z += Math.cos(p.age * 1.7 + p.phase) * p.swirl * 0.7 * dt;
      p.sprite.material.rotation += p.spin * dt;
      const grow = p.size0 + (p.size1 - p.size0) * Math.pow(t, 0.65);
      const flicker = 1 + Math.sin(p.age * 8 + p.phase) * 0.04;
      p.sprite.scale.setScalar(grow * flicker);
      const fade = p.additive ? Math.pow(1 - t, 1.6) : Math.min(1, t * 8) * Math.pow(1 - t, p.fadeK);
      p.sprite.material.opacity = clamp(fade, 0, 1) * p.opacity;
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
    const velDir = this.speed > 0.5 ? norm(this.vel) : qForward(this.q);
    const aoa = (Math.acos(clamp(dot(qForward(this.q), velDir), -1, 1)) * 180) / Math.PI;
    const stallSpeed = Math.max(30, spec.speed * spec.stall);
    let target: { name: string; dist: number; alt: number; closure: number } | null = null;
    const rt = this.remotes.get(this.reticleTargetId);
    if (rt && rt.alive) {
      const tp: Vec3 = [rt.pos.x, rt.pos.y, rt.pos.z];
      const to = norm(sub(tp, this.pos));
      const tv = this.remoteVelocity(rt);
      target = {
        name: rt.name,
        dist: dist(tp, this.pos),
        alt: rt.pos.y - this.pos[1],
        closure: dot(sub(this.vel, tv), to),
      };
    }
    this.ui.setHealthWarn(this.mode === 'playing' ? hpTarget / Math.max(1, this.maxHp) : 1);
    this.ui.updateFlight({
      speed: this.speed,
      throttle: this.throttle,
      boost: this.boost,
      boostActive: this.boostAmount > 0.15,
      alt: this.pos[1],
      hp: hpTarget,
      maxHp: this.maxHp,
      ammo: this.ammo,
      maxAmmo: this.maxAmmo,
      reloading: this.reloading,
      reloadPct: this.reloading ? clamp(1 - (this.reloadEnd - now) / RELOAD_MS, 0, 1) : 0,
      plane: this.myPlane,
      gforce: this.gForce,
      stall: this.stallAmount,
      aoa,
      vsi: this.vel[1],
      mach: this.speed / 343,
      rpm: spec.model.kind === 'prop' ? 1300 + this.throttle * 1500 + this.speed * 1.5 : 0,
      energy: this.pos[1] + (this.speed * this.speed) / (2 * 9.81),
      stallMargin: (this.speed - stallSpeed) * 3.6,
      target,
      missiles: spec.missiles,
      missileAmmo: this.lockState.ammo,
      missileReload: this.lockState.reload,
      lockPct: this.lockState.pct,
      lockReady: this.lockState.ready,
      lockName: this.remotes.get(this.lockState.target)?.name || '',
      lockReason: this.lockState.reason,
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
    const contacts: Array<{ x: number; y: number; z: number; f: [number, number, number]; bot: boolean; id: string; burning: boolean }> = [];
    for (const r of this.remotes.values()) {
      if (!r.alive) continue;
      const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(r.quat);
      contacts.push({
        x: r.pos.x,
        y: r.pos.y,
        z: r.pos.z,
        f: [fwd.x, fwd.y, fwd.z],
        bot: r.bot,
        id: r.id,
        burning: r.hp / Math.max(1, r.maxHp) <= 0.3,
      });
    }
    const f = qForward(this.visualQ);
    this.ui.drawMinimap(this.pos, f, contacts, this.myId, this.reticleTargetId);
  }

  private loop(now: number) {
    const dt = clamp((now - this.lastFrame) / 1000, 0.001, 0.05);
    this.lastFrame = now;

    if (this.mode === 'playing') {
      if (!this.nextWarBoom) {
        this.nextWarBoom = now + 8000 + Math.random() * 9000;
      } else if (now > this.nextWarBoom) {
        this.nextWarBoom = now + 14000 + Math.random() * 22000;
        this.sound.warBoom(Math.random() * 1.6 - 0.8);
      }
    }
    if (this.lastWarnAt && now - this.lastWarnAt > 450) {
      this.lastWarnAt = 0;
      this.incomingLockWarned = false;
      this.sound.lockWarning('incoming', false);
    }

    if (this.mode === 'menu' && (this.ui.state === 'menu' || this.ui.state === 'hangar')) {
      this.updateMenu(dt);
    } else {
      if (this.mode === 'playing' && !this.paused) this.updateFlight(dt, now);
      if (this.mode === 'dead' && this.ui.state !== 'hangar') {
        this.updateRespawnCountdown(now);
      }
      this.updateRemotes(dt);
      this.updateCamera(dt);
      this.updateSpeedLines(dt);
      this.updateBorderSpeedLines(dt);
      this.updateVaporTrails(dt);
      this.updateSunFlare();
      this.world.update(dt, new THREE.Vector3(this.pos[0], this.pos[1], this.pos[2]));
    }

    this.updateMissiles(dt, now);
    this.updateBullets(dt);
    this.updateParticles(dt);
    this.sparks.update(dt);
    this.ribbons.update(dt, this.world.camera, now);
    this.updateWrecks(dt);
    this.updateFallingWrecks(dt, now);
    this.updateDebris(dt);
    this.updatePendingBlasts(now);
    this.updateRipples(dt);
    this.updateHoleSmoke(now);
    this.updateCriticalFire(now);
    this.updateOwnShadow();
    if (this.ui.state === 'hangar') this.ui.updateHangar(dt);

    if (this.mode === 'playing' || this.mode === 'dead') {
      const lookingBack = this.keys.has('KeyC');
      this.ui.setCrosshair(
        this.mouseScreen.x,
        this.mouseScreen.y,
        this.mode === 'playing' && this.ui.state === 'playing' && !this.showScore && !lookingBack && !this.paused,
      );
      this.updateHud(now);
      this.drawMinimap(now);
      const myKind = planeOf(this.myPlane).model.kind;
      this.sound.updateEngine(this.throttle, this.speed, planeOf(this.myPlane).speed, this.alive && this.systems.engine < 3, myKind, this.boostAmount);
      if (now - this.lastPing > 2000) {
        this.lastPing = now;
        this.net.send({ t: 'ping', ts: now });
      }
      const mslSpec = planeOf(this.myPlane);
      if (mslSpec.missiles > 0 && this.lockState.ammo > 0 && !this.paused && now - this.lastLockRequest > 300) {
        const target = this.reticleTargetId;
        if (target !== this.lastLockTarget || target) {
          this.lastLockRequest = now;
          this.lastLockTarget = target;
          this.net.send({ t: 'lock', target });
        }
      }
    } else if (this.mode === 'hangar') {
      const myKind = planeOf(this.myPlane).model.kind;
      this.sound.updateEngine(0, 0, planeOf(this.myPlane).speed, false, myKind);
    }

    if (this.pendingLaunch && now >= this.launchRetryAt) {
      this.launchRetryAt = now + 750;
      this.net.send({ t: 'respawn' });
    }

    if (
      this.mode === 'playing' &&
      this.ui.state === 'playing' &&
      !this.showScore &&
      !this.paused &&
      !this.keys.has('KeyC')
    ) {
      this.updateReticle(now);
    } else {
      this.reticle.clear();
    }

    if (this.ui.state !== 'hangar') {
      this.world.render();
    }
    requestAnimationFrame((t) => this.loop(t));
  }

  private soundPos(p: Vec3): { pan: number; dist: number } {
    const d = sub(p, this.pos);
    const dd = len(d);
    const right = qRight(this.visualQ);
    const pan = dd > 0.5 ? clamp(dot(norm(d), right), -1, 1) : 0;
    return { pan, dist: dd };
  }

  private updateSunFlare() {
    if (this.ui.state === 'hangar') {
      this.ui.setSunFlare(0, 0, 0);
      return;
    }
    const cam = this.world.camera;
    const dir = new THREE.Vector3(0.55, 0.62, -0.55).normalize();
    const fwd = new THREE.Vector3();
    cam.getWorldDirection(fwd);
    const facing = fwd.dot(dir);
    if (facing < 0.12) {
      this.ui.setSunFlare(0, 0, 0);
      return;
    }
    const sun = cam.position.clone().addScaledVector(dir, 9000);
    const p = this.projectPoint([sun.x, sun.y, sun.z]);
    const clear = 1 - clamp(this.world.storminess, 0, 1);
    const opacity = p ? clamp((facing - 0.12) / 0.55, 0, 1) * clear * 0.55 : 0;
    this.ui.setSunFlare(p?.x ?? 0, p?.y ?? 0, opacity);
  }

  private updateRespawnCountdown(now: number) {
    const left = (this.respawnAtMs - now) / 1000;
    this.ui.updateRespawn(left);
    if (left <= 0) this.requestRespawn(false);
  }

  // ------------------------------------------------------------------ reticle

  private projectPoint(p: Vec3): { x: number; y: number } | null {
    const cam = this.world.camera;
    const v = new THREE.Vector3(p[0], p[1], p[2]);
    const camDir = new THREE.Vector3();
    cam.getWorldDirection(camDir);
    if (v.clone().sub(cam.position).dot(camDir) < 1) return null;
    v.project(cam);
    if (v.z > 1) return null;
    return { x: (v.x * 0.5 + 0.5) * window.innerWidth, y: (-v.y * 0.5 + 0.5) * window.innerHeight };
  }

  private remoteVelocity(r: Remote): Vec3 {
    // The aircraft's velocity is its nose vector times airspeed. Deriving it
    // from snapshot positions is noisy and makes the lead pip jitter.
    const last = r.samples[r.samples.length - 1];
    if (!last?.q) return [0, 0, 0];
    return scale(qForward(last.q), last.s);
  }

  private updateReticle(now: number) {
    if (!this.alive || this.mode !== 'playing' || this.ui.state !== 'playing' || this.showScore) {
      this.reticle.clear();
      return;
    }
    const forward = qForward(this.q);
    const gun = this.projectPoint(add(this.pos, scale(forward, 600)));

    let best: { r: Remote; screen: { x: number; y: number }; d: number; score: number } | null = null;
    const viewLimit = Math.max(460, Math.min(window.innerWidth, window.innerHeight) * 0.62);
    for (const r of this.remotes.values()) {
      if (!r.alive) continue;
      const rp: Vec3 = [r.pos.x, r.pos.y, r.pos.z];
      const d = dist(rp, this.pos);
      if (d > 1500) continue;
      // Any enemy in front of the camera can be targeted, even when it is
      // beside or behind the nose; the mouse cursor decides the intent.
      const scr = this.projectPoint(rp);
      if (!scr) continue;
      // Clamp off-screen enemies to the edge so a close/edge target still has
      // a reticle and direction arrow instead of vanishing.
      const margin = 24;
      const cx = clamp(scr.x, margin, window.innerWidth - margin);
      const cy = clamp(scr.y, margin, window.innerHeight - margin);
      const offscreen = Math.abs(cx - scr.x) > 0.5 || Math.abs(cy - scr.y) > 0.5;
      const screenDist = Math.hypot(cx - this.mouseScreen.x, cy - this.mouseScreen.y) + (offscreen ? 70 : 0);
      const locked = r.id === this.reticleTargetId;
      if (screenDist > (locked ? viewLimit + 120 : viewLimit)) continue;
      // Latch onto the current target so two enemies close together do not
      // make the reticle flicker between them.
      const score = screenDist + d * 0.02 - (locked ? 85 : 0);
      if (!best || score < best.score) best = { r, screen: scr, d, score };
    }
    this.reticleTargetId = best ? best.r.id : '';

    let target: ReticleTarget | null = null;
    if (best && gun) {
      const spec = planeOf(this.myPlane);
      const targetPos: Vec3 = [best.r.pos.x, best.r.pos.y, best.r.pos.z];
      const targetVel = this.remoteVelocity(best.r);
      const muzzle = add(this.pos, scale(forward, 7));
      const rel = sub(targetPos, muzzle);
      const v = sub(targetVel, this.vel);
      const s = spec.bulletSpeed;
      const a = dot(v, v) - s * s;
      const b = 2 * dot(rel, v);
      const c = dot(rel, rel);
      let flight = Math.sqrt(c) / s;
      const disc = b * b - 4 * a * c;
      if (Math.abs(a) > 0.001 && disc >= 0) {
        const t1 = (-b - Math.sqrt(disc)) / (2 * a);
        const t2 = (-b + Math.sqrt(disc)) / (2 * a);
        const positive = [t1, t2].filter((x) => x > 0.02);
        if (positive.length) flight = Math.min(...positive);
      }
      flight = clamp(flight, 0, 3);
      const leadWorld: Vec3 = add(targetPos, scale(targetVel, flight));
      const leadScreen = this.projectPoint(leadWorld);
      const aligned = !!leadScreen && best.d < 1050 && Math.hypot(leadScreen.x - gun.x, leadScreen.y - gun.y) < 30;
      target = {
        id: best.r.id,
        screen: best.screen,
        lead: leadScreen,
        name: best.r.name,
        dist: best.d,
        alt: best.r.pos.y - this.pos[1],
        aligned,
        bot: best.r.bot,
      };
    }

    const sinceHit = now - this.lastLocalHitAt;
    const hit = sinceHit >= 0 && sinceHit < 220 ? 1 - sinceHit / 220 : 0;
    this.reticle.draw({
      gun,
      target,
      hit,
      kill: now - this.lastKillFlashAt < 320,
    });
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
    const plane = this.profile?.plane || this.myPlane || 'mustang';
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
