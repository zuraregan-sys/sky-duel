import * as THREE from 'three';
import type { PlaneSpec, WingStyle } from '../../shared/planes';
import type { HitZone, Systems } from '../../shared/damage';
import type { Vec3 } from '../../shared/math';

/**
 * Aircraft-local flex constants. The vertex shader and the CPU attachment
 * updates must use the same numbers so muzzles, holes and loose parts stay on
 * the deformed skin.
 */
const FLEX_LATERAL = 0.009;
const FLEX_LIFT = 0.016;
const FLEX_DROOP = 0.0038;
const DENT_FALLOFF = 1.35;

/**
 * Deform a point in aircraft-local space (+X right, +Y up, +Z aft).
 * Mirrored points deform symmetrically because the lateral term uses z² and
 * the lift/droop term uses x².
 */
export function deformAircraftPoint(rest: Vec3, flexX: number, flexY: number): Vec3 {
  const along = rest[2] * rest[2];
  const span = rest[0] * rest[0];
  return [
    rest[0] + flexX * along * FLEX_LATERAL,
    rest[1] + flexY * (span * FLEX_LIFT - along * FLEX_DROOP),
    rest[2],
  ];
}

export interface PlaneMesh {
  group: THREE.Group;
  prop: THREE.Object3D;
  glows: THREE.Mesh[];
  navLights: THREE.Mesh[];
  jet: boolean;
  holes: THREE.Group;
  wingL: THREE.Mesh;
  wingR: THREE.Mesh;
  /** Local-space muzzle tips, used for flashes and tracer origins. */
  muzzles: Vec3[];
  /** Local-space centres of the bullet holes, for smoke wisps. */
  holePoints: Vec3[];
  /** Attached flame sprites, shown when the airframe is critically damaged. */
  fire: THREE.Group;
  /** Local-space flame origins, for trailing fire/smoke particles. */
  firePoints: Vec3[];
  /** Vertex-shader fuselage flex uniform (x = lateral, y = vertical). */
  flex: { value: THREE.Vector2 };
  /** Re-apply the rigid attachment offsets for the current flex value. */
  applyFlex(): void;
  /** Cosmetic parts that can break off when hit. */
  detachables: Array<{ mesh: THREE.Mesh; zone: HitZone }>;
  /** Hide a matching part and return a free-floating clone in world space. */
  detach(zone: HitZone): { mesh: THREE.Mesh; pos: THREE.Vector3 } | null;
  addHole(local: Vec3, zone: HitZone, size?: number): void;
  /** Local-space impact dents applied by the vertex shader. */
  dent(local: Vec3, strength: number): void;
  /** Flutter loose panels in the slipstream. */
  flutter(now: number, speed: number): void;
  applySystems(sys: Systems): void;
  resetDamage(): void;
}

/* ------------------------------------------------------------------ merge helpers */

/**
 * Bake per-object transforms into one non-indexed geometry. Used to collapse
 * static decorations, gun barrels and propeller blades into single draw calls.
 * The source geometries are left untouched.
 */
function mergeTransformed(items: Array<{ geo: THREE.BufferGeometry; matrix?: THREE.Matrix4 }>): THREE.BufferGeometry {
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  for (const item of items) {
    const src = item.geo.index ? item.geo.toNonIndexed() : item.geo.clone();
    if (item.matrix) src.applyMatrix4(item.matrix);
    const p = src.getAttribute('position');
    const n = src.getAttribute('normal');
    const u = src.getAttribute('uv');
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i), p.getY(i), p.getZ(i));
      if (n) nor.push(n.getX(i), n.getY(i), n.getZ(i));
      else nor.push(0, 1, 0);
      if (u) uv.push(u.getX(i), u.getY(i));
      else uv.push(0, 0);
    }
    src.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.computeBoundingSphere();
  return geo;
}

/* ------------------------------------------------------------------ materials */

let roughTexCache: THREE.CanvasTexture | null = null;
/** Shared weathering map: subtly varies roughness without loading an image. */
function roughnessTexture(): THREE.CanvasTexture {
  if (roughTexCache) return roughTexCache;
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#cfcfcf';
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 1200; i++) {
    const v = Math.round(160 + Math.random() * 70);
    ctx.fillStyle = `rgba(${v},${v},${v},0.35)`;
    ctx.fillRect(Math.random() * size, Math.random() * size, 1 + Math.random() * 3, 1 + Math.random() * 3);
  }
  for (let i = 0; i < 12; i++) {
    const x = Math.random() * size;
    const g = ctx.createLinearGradient(x, 0, x + 14, 0);
    g.addColorStop(0, 'rgba(240,240,240,0)');
    g.addColorStop(0.5, 'rgba(245,245,245,0.35)');
    g.addColorStop(1, 'rgba(240,240,240,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x, 0, 14, size);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  tex.anisotropy = 4;
  roughTexCache = tex;
  return tex;
}



function paint(color: string, metalness = 0.4, roughness = 0.38, clearcoat = 0.55) {
  return new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(color),
    metalness,
    roughness,
    clearcoat,
    clearcoatRoughness: 0.28,
    side: THREE.DoubleSide,
  });
}

/** Per-airframe finish: bare metal, matte camouflage, gloss sea blue, etc. */
const FINISH: Record<string, { metal: number; rough: number; clear: number }> = {
  mustang: { metal: 0.62, rough: 0.31, clear: 0.38 },
  spitfire: { metal: 0.18, rough: 0.5, clear: 0.25 },
  zero: { metal: 0.15, rough: 0.53, clear: 0.22 },
  corsair: { metal: 0.42, rough: 0.37, clear: 0.5 },
  sabre: { metal: 0.56, rough: 0.29, clear: 0.46 },
  mig15: { metal: 0.5, rough: 0.37, clear: 0.34 },
  phantom: { metal: 0.46, rough: 0.4, clear: 0.36 },
  raptor: { metal: 0.32, rough: 0.5, clear: 0.26 },
};

/** Shared panel-line / rivet / grime detail texture. White base so the paint colour shows through. */
function detailTexture(): THREE.CanvasTexture {
  const size = 512;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#f2f2f0';
  ctx.fillRect(0, 0, size, size);

  // fine surface noise
  for (let i = 0; i < 2200; i++) {
    ctx.fillStyle = `rgba(0,0,0,${0.015 + Math.random() * 0.035})`;
    ctx.fillRect(Math.random() * size, Math.random() * size, 1 + Math.random() * 2, 1 + Math.random() * 2);
  }

  // panel seams: short, broken segments avoid the long UV seam lines that
  // used to look like glitchy stripes wrapped around the fuselage
  ctx.strokeStyle = 'rgba(35,38,40,0.18)';
  ctx.lineWidth = 1;
  for (let i = 0; i < 26; i++) {
    const vertical = Math.random() < 0.55;
    const x = Math.random() * size;
    const y = Math.random() * size;
    const len = 18 + Math.random() * 46;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(vertical ? x + (Math.random() - 0.5) * 2 : x + len, vertical ? y + len : y + (Math.random() - 0.5) * 2);
    ctx.stroke();
  }

  // rivets scattered along the seams
  ctx.fillStyle = 'rgba(55,58,60,0.24)';
  for (let i = 0; i < 180; i++) {
    ctx.fillRect(Math.random() * size, Math.random() * size, 1.2, 1.2);
  }

  // exhaust / oil streaks
  for (let i = 0; i < 14; i++) {
    const x = Math.random() * size;
    const y = Math.random() * size * 0.7;
    const h = 30 + Math.random() * 120;
    const g = ctx.createLinearGradient(x, y, x, y + h);
    g.addColorStop(0, 'rgba(30,28,24,0.13)');
    g.addColorStop(1, 'rgba(30,28,24,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x, y, 3 + Math.random() * 4, h);
  }

  // scratches
  ctx.strokeStyle = 'rgba(90,90,86,0.22)';
  ctx.lineWidth = 0.8;
  for (let i = 0; i < 40; i++) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (Math.random() - 0.5) * 22, y + (Math.random() - 0.5) * 22);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/* ------------------------------------------------------------------ fuselage */

export interface Station {
  z: number;
  rx: number;
  ry: number;
  y?: number;
}

export function loftBody(stations: Station[], segments = 28): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const rings: number[][] = [];
  const z0 = stations[0].z;
  const z1 = stations[stations.length - 1].z;
  for (const s of stations) {
    const base = pos.length / 3;
    const ring: number[] = [];
    for (let j = 0; j < segments; j++) {
      const a = (j / segments) * Math.PI * 2;
      pos.push(Math.cos(a) * s.rx, Math.sin(a) * s.ry + (s.y ?? 0), s.z);
      uv.push(j / segments, ((s.z - z0) / Math.max(0.01, z1 - z0)) * 1.6);
      ring.push(base + j);
    }
    rings.push(ring);
  }
  for (let i = 0; i < rings.length - 1; i++) {
    const a = rings[i];
    const b = rings[i + 1];
    for (let j = 0; j < segments; j++) {
      const j2 = (j + 1) % segments;
      // Rings run nose -> tail with vertices counter-clockwise seen from +Z.
      // This order keeps the side faces outward-facing.
      idx.push(a[j], a[j2], b[j], a[j2], b[j2], b[j]);
    }
  }
  const cap = (ring: number[], z: number, y: number, v: number, front: boolean) => {
    const c = pos.length / 3;
    pos.push(0, y, z);
    uv.push(0.5, v);
    for (let j = 0; j < segments; j++) {
      const j2 = (j + 1) % segments;
      // The nose cap faces -Z and the tail cap faces +Z.
      if (front) idx.push(c, ring[j2], ring[j]);
      else idx.push(c, ring[j], ring[j2]);
    }
  };
  const first = stations[0];
  const last = stations[stations.length - 1];
  cap(rings[0], first.z - 0.22, first.y ?? 0, 0, true);
  cap(rings[rings.length - 1], last.z + 0.18, last.y ?? 0, 1.6, false);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

function bodyRadiusAt(stations: Station[], z: number): { rx: number; ry: number; y: number } {
  for (let i = 0; i < stations.length - 1; i++) {
    const a = stations[i];
    const b = stations[i + 1];
    if (z >= a.z && z <= b.z) {
      const t = (z - a.z) / Math.max(0.001, b.z - a.z);
      return {
        rx: a.rx + (b.rx - a.rx) * t,
        ry: a.ry + (b.ry - a.ry) * t,
        y: (a.y ?? 0) + ((b.y ?? 0) - (a.y ?? 0)) * t,
      };
    }
  }
  return { rx: 0.4, ry: 0.4, y: 0 };
}

/* ------------------------------------------------------------------ wings */

export interface WingCfg {
  span: number;
  root: number;
  tip: number;
  sweep: number;
  thickness: number;
  style: WingStyle;
  /** Multiplier on the style's dihedral; 0 = flat, negative = anhedral. */
  rise?: number;
}

function wingDihedral(style: WingStyle, x: number): number {
  if (style === 'gull') return x < 1.7 ? x * 0.26 : 0.442 + (x - 1.7) * 0.02;
  if (style === 'swept' || style === 'delta') return x * 0.03;
  if (style === 'elliptical') return x * 0.035;
  return x * 0.02;
}

function wingRise(cfg: WingCfg, x: number): number {
  return wingDihedral(cfg.style, x) * (cfg.rise ?? 1);
}

export function wingGeometry(cfg: WingCfg, side: 1 | -1 = 1): THREE.BufferGeometry {
  const S = 26;
  const P = 18;
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const rings: number[][] = [];
  const rise = cfg.rise ?? 1;
  for (let i = 0; i <= S; i++) {
    const t = i / S;
    const x = t * cfg.span;
    let chord: number;
    if (cfg.style === 'elliptical') {
      chord = cfg.tip + (cfg.root - cfg.tip) * Math.sqrt(Math.max(0, 1 - t * t));
    } else {
      chord = cfg.root + (cfg.tip - cfg.root) * t;
    }
    const zc = cfg.sweep * t;
    const y0 = wingDihedral(cfg.style, x) * rise;
    const th = cfg.thickness * (1 - 0.48 * t) * 0.5;
    const ring: number[] = [];
    for (let j = 0; j < P; j++) {
      const a = (j / P) * Math.PI * 2;
      pos.push(x, y0 + Math.sin(a) * th, zc - Math.cos(a) * chord * 0.5);
      uv.push(t * 1.8, j / P);
      ring.push(pos.length / 3 - 1);
    }
    rings.push(ring);
  }
  for (let i = 0; i < S; i++) {
    const a = rings[i];
    const b = rings[i + 1];
    for (let j = 0; j < P; j++) {
      const j2 = (j + 1) % P;
      // Outward-facing sides for a wing extending along +X.
      idx.push(a[j], a[j2], b[j], a[j2], b[j2], b[j]);
    }
  }
  const cap = (ring: number[], x: number, y: number, z: number, u: number, tip: boolean) => {
    const c = pos.length / 3;
    pos.push(x, y, z);
    uv.push(u, 0.5);
    for (let j = 0; j < P; j++) {
      const j2 = (j + 1) % P;
      // Root cap faces -X, tip cap faces +X.
      if (tip) idx.push(c, ring[j], ring[j2]);
      else idx.push(c, ring[j2], ring[j]);
    }
  };
  cap(rings[0], 0, 0, 0, 0, false);
  cap(rings[S], cfg.span, wingDihedral(cfg.style, cfg.span) * rise, cfg.sweep, 1.8, true);
  if (side < 0) {
    // Mirror the finished right-hand wing: negate X and swap the triangle
    // winding so the mirrored skin still faces outwards.
    for (let i = 0; i < pos.length; i += 3) pos[i] = -pos[i];
    for (let i = 0; i < idx.length; i += 3) {
      const t = idx[i + 1];
      idx[i + 1] = idx[i + 2];
      idx[i + 2] = t;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/* ------------------------------------------------------------------ airframes */

interface Airframe {
  stations: Station[];
  cowl?: { r: number; len: number; z: number; radial?: boolean };
  scoop?: boolean;
  noseIntake?: boolean;
  sideIntakes?: boolean;
  /** Under-wing radiator housings (Spitfire). */
  radiators?: boolean;
  wing: WingCfg;
  wingPos: { y: number; z: number };
  tail: { span: number; root: number; tip: number; sweep: number; z: number; y: number; rise?: number };
  fin: { height: number; root: number; tip: number; sweep: number; z: number; y: number; twin?: boolean; cant?: number; round?: boolean };
  canopy: { z: number; sx: number; sy: number; sz: number; framed: boolean };
  prop?: { radius: number; blades: number; z: number };
  nozzles?: { xs: number[]; z: number; r: number };
  fences?: number[];
}

export function airframe(spec: PlaneSpec): Airframe {
  const id = spec.id;
  const isJet = spec.model.kind === 'jet';
  switch (id) {
    case 'mustang':
      return {
        stations: [
          { z: -3.5, rx: 0.7, ry: 0.68 },
          { z: -3.0, rx: 0.79, ry: 0.74 },
          { z: -2.2, rx: 0.82, ry: 0.8 },
          { z: -1.2, rx: 0.79, ry: 0.84 },
          { z: -0.2, rx: 0.75, ry: 0.8 },
          { z: 1.0, rx: 0.67, ry: 0.72 },
          { z: 2.2, rx: 0.52, ry: 0.58 },
          { z: 3.2, rx: 0.34, ry: 0.42 },
          { z: 4.1, rx: 0.16, ry: 0.22 },
          { z: 4.5, rx: 0.03, ry: 0.05 },
        ],
        cowl: { r: 0.83, len: 1.05, z: -3.95 },
        scoop: true,
        wing: { span: 5.6, root: 2.95, tip: 1.2, sweep: 1.05, thickness: 0.2, style: 'straight' },
        wingPos: { y: -0.18, z: -0.35 },
        tail: { span: 2.25, root: 1.45, tip: 0.55, sweep: 0.45, z: 3.7, y: 0.08 },
        fin: { height: 1.65, root: 1.75, tip: 0.55, sweep: 0.95, z: 3.55, y: 0.3, round: true },
        canopy: { z: -1.2, sx: 0.8, sy: 0.64, sz: 2.0, framed: false },
        prop: { radius: 1.28, blades: 4, z: -4.66 },
      };
    case 'spitfire':
      return {
        stations: [
          { z: -3.2, rx: 0.66, ry: 0.64 },
          { z: -2.7, rx: 0.75, ry: 0.72 },
          { z: -1.8, rx: 0.8, ry: 0.78 },
          { z: -0.8, rx: 0.78, ry: 0.82 },
          { z: 0.4, rx: 0.72, ry: 0.78 },
          { z: 1.6, rx: 0.62, ry: 0.68 },
          { z: 2.8, rx: 0.44, ry: 0.52 },
          { z: 3.8, rx: 0.24, ry: 0.32 },
          { z: 4.3, rx: 0.04, ry: 0.08 },
        ],
        cowl: { r: 0.77, len: 0.95, z: -3.6 },
        radiators: true,
        wing: { span: 5.5, root: 2.9, tip: 0.42, sweep: 0.2, thickness: 0.2, style: 'elliptical' },
        wingPos: { y: -0.16, z: -0.3 },
        tail: { span: 2.15, root: 1.4, tip: 0.5, sweep: 0.5, z: 3.55, y: 0.08 },
        fin: { height: 1.55, root: 1.65, tip: 0.5, sweep: 0.85, z: 3.4, y: 0.3, round: true },
        canopy: { z: -1.1, sx: 0.72, sy: 0.6, sz: 1.65, framed: true },
        prop: { radius: 1.2, blades: 4, z: -4.05 },
      };
    case 'zero':
      return {
        stations: [
          { z: -3.4, rx: 0.64, ry: 0.62 },
          { z: -2.9, rx: 0.74, ry: 0.72 },
          { z: -2.0, rx: 0.78, ry: 0.76 },
          { z: -1.0, rx: 0.76, ry: 0.8 },
          { z: 0.2, rx: 0.7, ry: 0.78 },
          { z: 1.5, rx: 0.6, ry: 0.66 },
          { z: 2.7, rx: 0.42, ry: 0.5 },
          { z: 3.8, rx: 0.22, ry: 0.3 },
          { z: 4.3, rx: 0.04, ry: 0.08 },
        ],
        cowl: { r: 0.93, len: 1.2, z: -3.95, radial: true },
        wing: { span: 5.5, root: 2.75, tip: 1.05, sweep: 0.25, thickness: 0.19, style: 'straight' },
        wingPos: { y: -0.16, z: -0.3 },
        tail: { span: 2.2, root: 1.4, tip: 0.55, sweep: 0.45, z: 3.6, y: 0.08 },
        fin: { height: 1.5, root: 1.7, tip: 0.55, sweep: 0.8, z: 3.45, y: 0.3, round: true },
        canopy: { z: -1.0, sx: 0.7, sy: 0.58, sz: 1.7, framed: true },
        prop: { radius: 1.18, blades: 3, z: -4.55 },
      };
    case 'corsair':
      return {
        stations: [
          { z: -3.7, rx: 0.72, ry: 0.7 },
          { z: -3.1, rx: 0.8, ry: 0.78 },
          { z: -2.1, rx: 0.84, ry: 0.84 },
          { z: -1.0, rx: 0.8, ry: 0.86 },
          { z: 0.3, rx: 0.74, ry: 0.8 },
          { z: 1.7, rx: 0.62, ry: 0.7 },
          { z: 3.0, rx: 0.44, ry: 0.54 },
          { z: 4.1, rx: 0.24, ry: 0.34 },
          { z: 4.6, rx: 0.05, ry: 0.1 },
        ],
        cowl: { r: 1.0, len: 1.25, z: -4.15, radial: true },
        wing: { span: 5.75, root: 2.85, tip: 1.25, sweep: 0.4, thickness: 0.21, style: 'gull' },
        wingPos: { y: -0.2, z: -0.35 },
        tail: { span: 2.3, root: 1.45, tip: 0.55, sweep: 0.5, z: 3.75, y: 0.08 },
        fin: { height: 1.6, root: 1.75, tip: 0.55, sweep: 0.85, z: 3.6, y: 0.3, round: true },
        canopy: { z: -1.2, sx: 0.74, sy: 0.6, sz: 1.7, framed: true },
        prop: { radius: 1.3, blades: 4, z: -4.85 },
      };
    case 'sabre':
      return {
        stations: [
          { z: -4.4, rx: 0.55, ry: 0.55 },
          { z: -3.8, rx: 0.62, ry: 0.62 },
          { z: -2.8, rx: 0.67, ry: 0.66 },
          { z: -1.6, rx: 0.66, ry: 0.69 },
          { z: -0.2, rx: 0.62, ry: 0.67 },
          { z: 1.4, rx: 0.55, ry: 0.6 },
          { z: 2.8, rx: 0.44, ry: 0.5 },
          { z: 4.0, rx: 0.3, ry: 0.36 },
          { z: 4.9, rx: 0.12, ry: 0.18 },
          { z: 5.2, rx: 0.04, ry: 0.06 },
        ],
        noseIntake: true,
        wing: { span: 5.2, root: 3.0, tip: 1.0, sweep: 2.2, thickness: 0.12, style: 'swept' },
        wingPos: { y: -0.12, z: -0.5 },
        tail: { span: 2.3, root: 1.5, tip: 0.55, sweep: 0.85, z: 4.3, y: 0.08 },
        fin: { height: 1.75, root: 1.9, tip: 0.55, sweep: 1.15, z: 4.15, y: 0.3 },
        canopy: { z: -1.75, sx: 0.72, sy: 0.58, sz: 2.1, framed: false },
        nozzles: { xs: [0], z: 5.1, r: 0.38 },
      };
    case 'mig15':
      return {
        stations: [
          { z: -4.1, rx: 0.56, ry: 0.56 },
          { z: -3.5, rx: 0.63, ry: 0.63 },
          { z: -2.5, rx: 0.66, ry: 0.66 },
          { z: -1.4, rx: 0.64, ry: 0.68 },
          { z: 0.0, rx: 0.6, ry: 0.66 },
          { z: 1.5, rx: 0.52, ry: 0.58 },
          { z: 2.9, rx: 0.4, ry: 0.48 },
          { z: 4.0, rx: 0.26, ry: 0.34 },
          { z: 4.7, rx: 0.08, ry: 0.12 },
        ],
        noseIntake: true,
        wing: { span: 5.0, root: 2.9, tip: 0.95, sweep: 2.0, thickness: 0.12, style: 'swept' },
        wingPos: { y: -0.12, z: -0.4 },
        tail: { span: 2.2, root: 1.45, tip: 0.5, sweep: 0.75, z: 3.9, y: 0.08 },
        fin: { height: 1.65, root: 1.8, tip: 0.55, sweep: 1.0, z: 3.8, y: 0.3, round: true },
        canopy: { z: -1.55, sx: 0.7, sy: 0.56, sz: 1.9, framed: true },
        nozzles: { xs: [0], z: 4.7, r: 0.35 },
        fences: [2.6, 3.6],
      };
    case 'phantom':
      return {
        stations: [
          { z: -4.9, rx: 0.6, ry: 0.6 },
          { z: -4.2, rx: 0.68, ry: 0.68 },
          { z: -3.0, rx: 0.72, ry: 0.72 },
          { z: -1.8, rx: 0.72, ry: 0.75 },
          { z: -0.4, rx: 0.68, ry: 0.72 },
          { z: 1.2, rx: 0.6, ry: 0.66 },
          { z: 2.8, rx: 0.5, ry: 0.56 },
          { z: 4.2, rx: 0.36, ry: 0.44 },
          { z: 5.4, rx: 0.2, ry: 0.28 },
          { z: 6.0, rx: 0.06, ry: 0.1 },
        ],
        noseIntake: false,
        sideIntakes: true,
        wing: { span: 5.75, root: 3.45, tip: 1.05, sweep: 2.45, thickness: 0.13, style: 'swept', rise: 0 },
        wingPos: { y: -0.12, z: -0.6 },
        tail: { span: 2.5, root: 1.65, tip: 0.55, sweep: 1.0, z: 4.8, y: 0.08, rise: -14 },
        fin: { height: 1.8, root: 1.9, tip: 0.55, sweep: 1.2, z: 4.5, y: 0.3, twin: true, cant: 0.16 },
        canopy: { z: -2.05, sx: 0.72, sy: 0.58, sz: 2.4, framed: true },
        nozzles: { xs: [-0.52, 0.52], z: 5.9, r: 0.34 },
      };
    case 'raptor':
      return {
        stations: [
          { z: -5.0, rx: 0.58, ry: 0.58 },
          { z: -4.3, rx: 0.66, ry: 0.66 },
          { z: -3.2, rx: 0.72, ry: 0.7 },
          { z: -2.0, rx: 0.73, ry: 0.74 },
          { z: -0.6, rx: 0.7, ry: 0.72 },
          { z: 1.0, rx: 0.62, ry: 0.66 },
          { z: 2.6, rx: 0.5, ry: 0.56 },
          { z: 4.0, rx: 0.34, ry: 0.42 },
          { z: 5.4, rx: 0.16, ry: 0.24 },
          { z: 6.1, rx: 0.04, ry: 0.06 },
        ],
        sideIntakes: true,
        wing: { span: 5.2, root: 5.0, tip: 0.75, sweep: 3.3, thickness: 0.12, style: 'delta', rise: -0.8 },
        wingPos: { y: -0.12, z: -0.7 },
        tail: { span: 2.3, root: 1.6, tip: 0.5, sweep: 1.0, z: 4.9, y: 0.08, rise: -11 },
        fin: { height: 1.7, root: 1.85, tip: 0.5, sweep: 1.15, z: 4.6, y: 0.3, twin: true, cant: 0.22 },
        canopy: { z: -2.1, sx: 0.7, sy: 0.55, sz: 2.2, framed: false },
        nozzles: { xs: [-0.5, 0.5], z: 6.0, r: 0.32 },
      };
    default:
      return airframe({ ...spec, id: 'mustang' });
  }
}

/* ------------------------------------------------------------------ details */

function circleDecal(radius: number, material: THREE.Material): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.CircleGeometry(radius, 20), material);
  m.rotation.x = -Math.PI / 2;
  m.renderOrder = 3;
  return m;
}

function starShape(outer: number, inner: number) {
  const s = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (i === 0) s.moveTo(x, y);
    else s.lineTo(x, y);
  }
  s.closePath();
  return s;
}

/* ------------------------------------------------------------------ battle damage */

let holeTexCache: THREE.CanvasTexture | null = null;
function holeTexture(): THREE.CanvasTexture {
  if (holeTexCache) return holeTexCache;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 64);
  // A faint sky tint in the middle reads as depth, not a black sticker.
  g.addColorStop(0, 'rgba(52,74,86,0.92)');
  g.addColorStop(0.45, 'rgba(14,20,24,0.98)');
  g.addColorStop(0.82, 'rgba(5,8,11,1)');
  g.addColorStop(1, 'rgba(5,8,11,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  // Torn metal highlights around the lip.
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 14; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = 48 + Math.random() * 10;
    ctx.fillStyle = `rgba(150,160,168,${0.1 + Math.random() * 0.2})`;
    ctx.beginPath();
    ctx.arc(64 + Math.cos(a) * r, 64 + Math.sin(a) * r, 2 + Math.random() * 5, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  holeTexCache = tex;
  return tex;
}

let oilTexCache: THREE.CanvasTexture | null = null;
function oilTexture(): THREE.CanvasTexture {
  if (oilTexCache) return oilTexCache;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, 64, 256);
  // Canvas bottom maps to v=0, the impact end of the streak.
  const g = ctx.createLinearGradient(0, 256, 0, 0);
  g.addColorStop(0, 'rgba(12,12,12,0.85)');
  g.addColorStop(0.45, 'rgba(16,15,14,0.55)');
  g.addColorStop(0.85, 'rgba(20,18,16,0.12)');
  g.addColorStop(1, 'rgba(20,18,16,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 256);
  ctx.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 26; i++) {
    const x = Math.random() * 64;
    const w = 1 + Math.random() * 5;
    ctx.fillStyle = `rgba(0,0,0,${0.1 + Math.random() * 0.35})`;
    ctx.fillRect(x, Math.random() * 200, w, 40 + Math.random() * 60);
  }
  ctx.globalCompositeOperation = 'source-over';
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  oilTexCache = tex;
  return tex;
}

/** A punched, ragged hole silhouette instead of a perfect circle. */
function jaggedDisc(radius: number, segments = 9): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    const r = radius * (0.6 + Math.random() * 0.45);
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  shape.closePath();
  return new THREE.ShapeGeometry(shape);
}

/* ------------------------------------------------------------------ builder */

let detailCache: THREE.CanvasTexture | null = null;
let flameCache: THREE.CanvasTexture | null = null;
let exhaustCache: THREE.CanvasTexture | null = null;

function exhaustTexture(): THREE.CanvasTexture {
  if (exhaustCache) return exhaustCache;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  const g = ctx.createLinearGradient(0, 0, 0, 128);
  // UV v=1 is the cone tip, v=0 is the nozzle base.
  g.addColorStop(0, 'rgba(255,255,255,0)');
  g.addColorStop(0.38, 'rgba(180,230,255,0.22)');
  g.addColorStop(0.72, 'rgba(220,245,255,0.55)');
  g.addColorStop(1, 'rgba(255,255,255,0.9)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  exhaustCache = tex;
  return tex;
}

function flameTexture(): THREE.CanvasTexture {
  if (flameCache) return flameCache;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, 128, 128);

  // Teardrop flame: a hot base with a tapering, irregular tip.
  for (let i = 0; i < 7; i++) {
    const y = 102 - i * 9;
    const x = 64 + (Math.random() - 0.5) * (10 - i);
    const r = 42 - i * 4.2;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    const a = 0.22 + i * 0.06;
    g.addColorStop(0, `rgba(255,255,235,${a})`);
    g.addColorStop(0.4, `rgba(255,226,140,${a * 0.8})`);
    g.addColorStop(0.76, `rgba(255,130,40,${a * 0.4})`);
    g.addColorStop(1, 'rgba(255,60,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
  }
  const core = ctx.createRadialGradient(64, 96, 0, 64, 96, 26);
  core.addColorStop(0, 'rgba(255,255,245,0.9)');
  core.addColorStop(0.5, 'rgba(255,240,180,0.4)');
  core.addColorStop(1, 'rgba(255,180,70,0)');
  ctx.fillStyle = core;
  ctx.fillRect(0, 0, 128, 128);

  // Ragged edges.
  ctx.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 12; i++) {
    const ang = Math.random() * Math.PI * 2;
    const d = 28 + Math.random() * 28;
    const x = 64 + Math.cos(ang) * d;
    const y = 64 + Math.sin(ang) * d * 1.2;
    const r = 5 + Math.random() * 13;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(0,0,0,${0.12 + Math.random() * 0.3})`);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
  }
  ctx.globalCompositeOperation = 'source-over';

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  flameCache = tex;
  return tex;
}

export interface PlaneMeshOptions {
  /** Remote aircraft use a shallower damage-detail budget. */
  lowDetail?: boolean;
}

export function createPlaneMesh(spec: PlaneSpec, accentOverride?: string, options: PlaneMeshOptions = {}): PlaneMesh {
  const holeLimit = options.lowDetail ? 72 : 150;
  const cfg = airframe(spec);
  const isJet = spec.model.kind === 'jet';
  const g = new THREE.Group();
  const accent = accentOverride || spec.accent;
  if (!detailCache) detailCache = detailTexture();
  const detail = detailCache;
  const finish = FINISH[spec.id] ?? { metal: isJet ? 0.5 : 0.35, rough: isJet ? 0.3 : 0.42, clear: 0.45 };
  const bodyMat = paint(spec.body, finish.metal, finish.rough, finish.clear);
  bodyMat.map = detail;
  bodyMat.roughnessMap = roughnessTexture();
  bodyMat.roughness = Math.min(0.95, finish.rough / 0.82);
  const wingMat = paint(spec.body, finish.metal * 0.92, finish.rough + 0.03, finish.clear * 0.9);
  wingMat.map = detail;
  wingMat.roughnessMap = roughnessTexture();
  wingMat.roughness = Math.min(0.95, (finish.rough + 0.03) / 0.82);
  const accentMat = paint(accent, 0.35, 0.35);
  accentMat.emissive = new THREE.Color(accent);
  accentMat.emissiveIntensity = 0.1;
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x12171c, metalness: 0.55, roughness: 0.45, side: THREE.DoubleSide });
  const metalMat = new THREE.MeshStandardMaterial({ color: 0x8b9196, metalness: 0.95, roughness: 0.22, side: THREE.DoubleSide });
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0x0a2432,
    metalness: 0.9,
    roughness: 0.04,
    clearcoat: 1,
    transparent: true,
    opacity: 0.78,
    side: THREE.DoubleSide,
  });
  const panelMat = new THREE.MeshBasicMaterial({
    color: 0x22282c,
    transparent: true,
    opacity: 0.35,
    side: THREE.DoubleSide,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });

  // Airframe flex. Every deformation is evaluated in aircraft-local space
  // (+X right, +Y up, +Z aft), not in each mesh's private local space. The
  // rest position of every skin vertex is baked into aAircraft, and
  // uRestToLocal maps the deformed aircraft-space point back into the mesh
  // frame so the shader can still output mesh-local vertices.
  const flex = { value: new THREE.Vector2(0, 0) };
  const dents = [
    { value: new THREE.Vector4(0, 0, 0, 0) },
    { value: new THREE.Vector4(0, 0, 0, 0) },
    { value: new THREE.Vector4(0, 0, 0, 0) },
  ];
  let dentSlot = 0;

  const SKIN_PROGRAM_KEY = 'plane-skin-v1';
  const addRim = (mat: THREE.Material) => {
    mat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
         float rimFresnel = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 3.0);
         totalEmissiveRadiance += vec3(0.18, 0.28, 0.42) * rimFresnel;`,
      );
    };
    mat.customProgramCacheKey = () => 'plane-rim-v1';
  };
  for (const mat of [bodyMat, wingMat, accentMat, darkMat, metalMat, glassMat, panelMat]) addRim(mat);
  const makeSkinMaterial = (base: THREE.Material, restToLocal: THREE.Matrix4) => {
    const mat = base.clone();
    const restUniform = { value: restToLocal };
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uFlex = flex;
      shader.uniforms.uDentA = dents[0];
      shader.uniforms.uDentB = dents[1];
      shader.uniforms.uDentC = dents[2];
      shader.uniforms.uRestToLocal = restUniform;
      shader.vertexShader =
        'attribute vec3 aAircraft;\nattribute vec3 aAircraftNormal;\nuniform mat4 uRestToLocal;\nuniform vec2 uFlex;\nuniform vec4 uDentA;\nuniform vec4 uDentB;\nuniform vec4 uDentC;\n' +
        shader.vertexShader.replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
           vec3 restPos = aAircraft;
           float flexAlong = restPos.z * restPos.z;
           float flexSpan = restPos.x * restPos.x;
           vec3 aircraftOffset = vec3(
             uFlex.x * flexAlong * ${FLEX_LATERAL.toFixed(5)},
             uFlex.y * (flexSpan * ${FLEX_LIFT.toFixed(5)} - flexAlong * ${FLEX_DROOP.toFixed(5)}),
             0.0
           );
           float dentA = 1.0 - smoothstep(0.0, 1.0, length(restPos - uDentA.xyz) * ${DENT_FALLOFF.toFixed(5)});
           float dentB = 1.0 - smoothstep(0.0, 1.0, length(restPos - uDentB.xyz) * ${DENT_FALLOFF.toFixed(5)});
           float dentC = 1.0 - smoothstep(0.0, 1.0, length(restPos - uDentC.xyz) * ${DENT_FALLOFF.toFixed(5)});
           aircraftOffset += aAircraftNormal * (uDentA.w * dentA * dentA + uDentB.w * dentB * dentB + uDentC.w * dentC * dentC);
           transformed = (uRestToLocal * vec4(restPos + aircraftOffset, 1.0)).xyz;`,
        );
      // Cheap Fresnel rim: separates dark airframes from sky, terrain and storms.
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
         float rimFresnel = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 3.0);
         totalEmissiveRadiance += vec3(0.18, 0.28, 0.42) * rimFresnel;`,
      );
    };
    mat.customProgramCacheKey = () => SKIN_PROGRAM_KEY;
    return mat;
  };


  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, parent: THREE.Object3D = g) => {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  };
  /** Meshes that are part of the airframe skin and deform in the vertex shader. */
  const skinEntries: Array<{ mesh: THREE.Mesh; base: THREE.Material }> = [];
  const addSkin = (geo: THREE.BufferGeometry, mat: THREE.Material) => {
    const mesh = add(geo, mat);
    skinEntries.push({ mesh, base: mat });
    return mesh;
  };
  const damageSurfaces: THREE.Mesh[] = [];
  const holePoints: Vec3[] = [];
  const holePointBase: Vec3[] = [];
  const detachables: Array<{ mesh: THREE.Mesh; zone: HitZone }> = [];
  const panelMeshes: THREE.Mesh[] = [];
  const decalMeshes: THREE.Mesh[] = [];
  const bodyParts: THREE.Mesh[] = [];

  // ---------------------------------------------------------- fuselage
  const body = addSkin(loftBody(cfg.stations), bodyMat);
  damageSurfaces.push(body);
  bodyParts.push(body);
  if (cfg.cowl) {
    const cowl = addSkin(
      new THREE.CylinderGeometry(cfg.cowl.r * 0.96, cfg.cowl.r, cfg.cowl.len, 20),
      bodyMat,
    );
    cowl.rotation.x = Math.PI / 2;
    cowl.position.z = cfg.cowl.z;
    damageSurfaces.push(cowl);
    bodyParts.push(cowl);
    const lip = addSkin(new THREE.TorusGeometry(cfg.cowl.r * 0.92, 0.055, 6, 20), accentMat);
    lip.position.z = cfg.cowl.z - cfg.cowl.len / 2;
    lip.castShadow = false;
    if (cfg.cowl.radial) {
      const face = add(new THREE.CircleGeometry(cfg.cowl.r * 0.78, 20), darkMat);
      face.position.z = cfg.cowl.z - cfg.cowl.len / 2 - 0.01;
      face.rotation.y = Math.PI;
    }
    for (const side of [-1, 1]) {
      for (let i = 0; i < 3; i++) {
        const stack = add(new THREE.BoxGeometry(0.16, 0.09, 0.28), metalMat);
        stack.position.set(side * (cfg.cowl.r + 0.02), 0.16 - i * 0.16, cfg.cowl.z + 0.3 + i * 0.18);
        stack.castShadow = false;
        detachables.push({ mesh: stack, zone: 'engine' });
      }
    }
  }

  if (cfg.noseIntake) {
    const r = bodyRadiusAt(cfg.stations, cfg.stations[0].z).rx;
    const ring = add(new THREE.TorusGeometry(r * 0.62, 0.05, 6, 20), metalMat);
    ring.position.z = cfg.stations[0].z - 0.14;
    const throat = add(new THREE.CircleGeometry(r * 0.58, 20), darkMat);
    throat.position.z = cfg.stations[0].z - 0.15;
    throat.rotation.y = Math.PI;
    const splitter = add(new THREE.ConeGeometry(r * 0.24, 0.5, 10), darkMat);
    splitter.rotation.x = -Math.PI / 2;
    splitter.position.z = cfg.stations[0].z - 0.18;
  }

  if (cfg.sideIntakes) {
    for (const side of [-1, 1]) {
      const box = add(new THREE.BoxGeometry(0.34, 0.54, 2.1), darkMat);
      box.position.set(side * 0.9, -0.02, -1.1);
      const lip = add(new THREE.BoxGeometry(0.38, 0.58, 0.12), accentMat);
      lip.position.set(side * 0.9, -0.02, -2.16);
    }
  }

  if (cfg.scoop) {
    const scoop = addSkin(new THREE.SphereGeometry(0.42, 12, 8), bodyMat);
    scoop.scale.set(0.72, 0.7, 2.6);
    scoop.position.set(0, -0.66, 0.55);
    damageSurfaces.push(scoop);
    bodyParts.push(scoop);
    const mouth = add(new THREE.CircleGeometry(0.24, 12), darkMat);
    mouth.position.set(0, -0.63, -0.62);
    mouth.rotation.y = Math.PI;
  }

  // Anti-glare panel ahead of the cockpit on the piston fighters.
  if (!isJet) {
    const z = cfg.canopy.z - 1.55;
    const rad = bodyRadiusAt(cfg.stations, z);
    const glareMat = new THREE.MeshStandardMaterial({
      color: 0x1b1f22,
      metalness: 0.05,
      roughness: 0.86,
      side: THREE.DoubleSide,
    });
    const glare = addSkin(new THREE.BoxGeometry(0.5, 0.012, 1.5), glareMat);
    glare.position.set(0, rad.ry + rad.y + 0.012, z);
    glare.castShadow = false;
  }

  // Pointed radomes on the two modern fighters.
  if (spec.id === 'phantom' || spec.id === 'raptor') {
    const r = bodyRadiusAt(cfg.stations, cfg.stations[0].z).rx;
    const radomeMat = paint(spec.id === 'phantom' ? '#191d21' : '#707880', 0.2, 0.56, 0.16);
    const radome = addSkin(new THREE.ConeGeometry(r * 0.82, 1.0, 16), radomeMat);
    radome.rotation.x = -Math.PI / 2;
    radome.position.z = cfg.stations[0].z - 0.42;
    radome.castShadow = false;
    damageSurfaces.push(radome);
  }

  // Panel seams around the hull
  for (const z of [-2.2, 0.2, 2.2]) {
    const rad = bodyRadiusAt(cfg.stations, z);
    const seam = add(new THREE.TorusGeometry(rad.rx * 1.008, 0.012, 4, 22), panelMat);
    seam.scale.y = rad.ry / rad.rx;
    seam.position.set(0, rad.y, z);
    seam.renderOrder = 2;
    panelMeshes.push(seam);
  }

  // ---------------------------------------------------------- wings
  const wingR = addSkin(wingGeometry(cfg.wing, 1), wingMat);
  wingR.position.set(0.38, cfg.wingPos.y, cfg.wingPos.z);
  const wingL = addSkin(wingGeometry(cfg.wing, -1), wingMat);
  wingL.position.set(-0.38, cfg.wingPos.y, cfg.wingPos.z);
  damageSurfaces.push(wingL, wingR);

  // Smooth wing-root fairings hide the body/wing intersection seam.
  for (const side of [-1, 1]) {
    const fairing = addSkin(new THREE.SphereGeometry(1, 18, 12), bodyMat);
    fairing.scale.set(0.72, 0.34, 1.85);
    fairing.position.set(side * 0.62, cfg.wingPos.y + 0.015, cfg.wingPos.z - 0.1);
    damageSurfaces.push(fairing);
    bodyParts.push(fairing);
  }

  // Spitfire-style under-wing radiator/oil-cooler housings.
  if (cfg.radiators) {
    for (const side of [-1, 1]) {
      const x = side * 1.62;
      const housing = addSkin(new THREE.BoxGeometry(0.44, 0.17, 1.25), wingMat);
      housing.position.set(x, cfg.wingPos.y - 0.19, cfg.wingPos.z + 0.25);
      housing.castShadow = false;
      const mouth = add(new THREE.BoxGeometry(0.36, 0.12, 0.08), darkMat);
      mouth.position.set(x, cfg.wingPos.y - 0.19, cfg.wingPos.z - 0.37);
      detachables.push({ mesh: housing, zone: 'wing' });
    }
  }

  // Separate aileron/flap surfaces give the wings actual control-surface detail
  // and can be torn away by damage.
  const chordAt = (x: number) => {
    const t = Math.min(1, Math.max(0, x / cfg.wing.span));
    return cfg.wing.style === 'elliptical'
      ? cfg.wing.tip + (cfg.wing.root - cfg.wing.tip) * Math.sqrt(Math.max(0, 1 - t * t))
      : cfg.wing.root + (cfg.wing.tip - cfg.wing.root) * t;
  };

  const wingTopY = (x: number) =>
    cfg.wingPos.y +
    wingRise(cfg.wing, x) +
    cfg.wing.thickness * (1 - 0.48 * (x / cfg.wing.span)) * 0.5 +
    0.025;

  for (const side of [-1, 1]) {
    for (const x of [2.4, 4.0]) {
      if (x > cfg.wing.span - 0.45) continue;
      const surface = addSkin(new THREE.BoxGeometry(0.72, 0.02, 0.32), wingMat);
      surface.castShadow = false;
      surface.userData.matte = true;
      surface.position.set(
        side * (x + 0.38),
        wingTopY(x) + 0.004,
        cfg.wingPos.z + cfg.wing.sweep * (x / cfg.wing.span) + chordAt(x) * 0.4,
      );
      detachables.push({ mesh: surface, zone: 'wing' });
    }
  }

  // wing panel lines
  for (const side of [-1, 1]) {
    for (const x of [2.0, 3.3]) {
      if (x > cfg.wing.span - 0.4) continue;
      const line = add(new THREE.BoxGeometry(0.018, 0.012, 0.75), panelMat);
      line.position.set(
        side * (x + 0.38),
        wingTopY(x) + 0.02,
        cfg.wingPos.z + cfg.wing.sweep * (x / cfg.wing.span),
      );
      line.renderOrder = 2;
      panelMeshes.push(line);
    }
  }
  if (spec.id === 'corsair') {
    // The F4U's wing fold joint is part of its silhouette.
    const x = 1.7;
    for (const side of [-1, 1]) {
      const line = add(new THREE.BoxGeometry(0.02, 0.012, chordAt(x) * 0.88), panelMat);
      line.position.set(
        side * (x + 0.38),
        wingTopY(x) + 0.02,
        cfg.wingPos.z + cfg.wing.sweep * (x / cfg.wing.span),
      );
      line.renderOrder = 2;
      panelMeshes.push(line);
    }
  }

  // ---------------------------------------------------------- tail
  const tailCfg: WingCfg = {
    span: cfg.tail.span,
    root: cfg.tail.root,
    tip: cfg.tail.tip,
    sweep: cfg.tail.sweep,
    thickness: 0.13,
    style: 'straight',
    rise: cfg.tail.rise ?? 1,
  };
  for (const side of [-1, 1] as const) {
    const stab = addSkin(wingGeometry(tailCfg, side), wingMat);
    stab.position.set(side * 0.18, cfg.tail.y, cfg.tail.z);
    damageSurfaces.push(stab);
    const tip = addSkin(new THREE.BoxGeometry(0.55, 0.035, 0.3), wingMat);
    tip.castShadow = false;
    tip.position.set(
      side * (cfg.tail.span * 0.9 + 0.18),
      cfg.tail.y + wingRise(tailCfg, cfg.tail.span * 0.9) + 0.01,
      cfg.tail.z + cfg.tail.sweep * 0.9,
    );
    detachables.push({ mesh: tip, zone: 'tail' });
  }

  const finGeo = wingGeometry({ span: cfg.fin.height, root: cfg.fin.root, tip: cfg.fin.tip, sweep: cfg.fin.sweep, thickness: 0.14, style: cfg.fin.round ? 'elliptical' : 'straight' });
  finGeo.rotateZ(Math.PI / 2);
  const fins: THREE.Mesh[] = [];
  const finXs = cfg.fin.twin ? [-0.82, 0.82] : [0];
  for (const x of finXs) {
    const fin = addSkin(finGeo, wingMat);
    fin.position.set(x, cfg.fin.y, cfg.fin.z);
    fin.rotation.z = cfg.fin.twin ? x * (cfg.fin.cant ?? 0.16) : 0;
    fins.push(fin);
    damageSurfaces.push(fin);
    const tilt = fin.rotation.z;
    const tip = addSkin(new THREE.BoxGeometry(0.16, 0.035, 0.55), wingMat);
    tip.castShadow = false;
    tip.rotation.z = tilt;
    tip.position.set(
      x - Math.sin(tilt) * cfg.fin.height,
      cfg.fin.y + Math.cos(tilt) * cfg.fin.height - 0.02,
      cfg.fin.z + cfg.fin.sweep * 0.95,
    );
    detachables.push({ mesh: tip, zone: 'tail' });
  }

  // ---------------------------------------------------------- cockpit
  const canopy = add(new THREE.SphereGeometry(0.58, 24, 16), glassMat);
  canopy.scale.set(cfg.canopy.sx, cfg.canopy.sy, cfg.canopy.sz);
  canopy.position.set(0, 0.78, cfg.canopy.z);
  const pilot = add(new THREE.SphereGeometry(0.22, 12, 10), darkMat);
  pilot.position.set(0, 0.8, cfg.canopy.z + 0.12);
  pilot.castShadow = false;
  const visor = add(new THREE.BoxGeometry(0.28, 0.07, 0.05), metalMat);
  visor.position.set(0, 0.83, cfg.canopy.z - 0.12);
  visor.castShadow = false;
  if (cfg.canopy.framed) {
    const frame = add(new THREE.BoxGeometry(0.04, 0.04, cfg.canopy.sz * 1.35), darkMat);
    frame.position.set(0, 1.0, cfg.canopy.z);
    frame.castShadow = false;
    const hoop = add(new THREE.TorusGeometry(0.5, 0.03, 4, 14), darkMat);
    hoop.rotation.y = Math.PI / 2;
    hoop.scale.set(1, 0.66, 1);
    hoop.position.set(0, 0.82, cfg.canopy.z + 0.42);
    hoop.castShadow = false;
  }
  const antenna = add(new THREE.BoxGeometry(0.02, 0.42, 0.02), darkMat);
  antenna.position.set(0, 1.05, cfg.canopy.z + 1.3);
  antenna.castShadow = false;
  detachables.push({ mesh: antenna, zone: 'fuselage' });

  // ---------------------------------------------------------- livery
  const liveryCache = new Map<string, THREE.MeshBasicMaterial>();
  const liveryMat = (color: string) => {
    const key = color.toLowerCase();
    let mat = liveryCache.get(key);
    if (!mat) {
      mat = new THREE.MeshBasicMaterial({
        color,
        side: THREE.DoubleSide,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });
      liveryCache.set(key, mat);
    }
    return mat;
  };
  const queueDecal = (mesh: THREE.Mesh) => {
    decalMeshes.push(mesh);
  };
  const decalY = (x: number) => wingTopY(x);
  const decalZ = (x: number) => cfg.wingPos.z + cfg.wing.sweep * (x / cfg.wing.span);
  if (spec.model.decal === 'stripes') {
    for (let i = 0; i < 3; i++) {
      const z = 1.35 + i * 0.36;
      const rad = bodyRadiusAt(cfg.stations, z);
      const band = add(new THREE.CylinderGeometry(rad.rx * 1.018, rad.rx * 1.018, 0.18, 18, 1, true), liveryMat(i % 2 === 0 ? '#f1f2ee' : '#15191c'));
      band.rotation.x = Math.PI / 2;
      band.scale.z = rad.ry / rad.rx;
      band.position.set(0, rad.y, z);
      band.renderOrder = 3;
      queueDecal(band);
    }
    for (const side of [-1, 1]) {
      for (let i = 0; i < 2; i++) {
        const band = add(new THREE.BoxGeometry(0.26, 0.012, 1.25), liveryMat(i === 0 ? '#f1f2ee' : '#15191c'));
        band.position.set(side * (2.2 + i * 0.34 + 0.38), wingTopY(2.4) + 0.02, decalZ(2.4) + 0.1);
        band.renderOrder = 3;
        queueDecal(band);
      }
    }
  } else if (spec.model.decal === 'raf' || spec.model.decal === 'hinomaru') {
    const raf = spec.model.decal === 'raf';
    const radii = raf ? [0.5, 0.33, 0.16] : [0.5, 0.32];
    const colors = raf ? ['#1b3f8f', '#e9e7df', '#c33a3a'] : ['#ece9df', '#b23a2c'];
    for (const side of [-1, 1]) {
      const x = 3.0;
      radii.forEach((r, i) => {
        const c = circleDecal(r, liveryMat(colors[i]));
        c.position.set(side * (x + 0.38), decalY(x) + 0.02 + i * 0.006, decalZ(x) + 0.1);
        c.renderOrder = 3;
        g.add(c);
        queueDecal(c);
      });
      const rad = bodyRadiusAt(cfg.stations, 0.8);
      radii.forEach((r, i) => {
        const c = circleDecal(r * 0.7, liveryMat(colors[i]));
        c.rotation.set(0, side * (Math.PI / 2), 0);
        c.position.set(side * rad.rx * 1.02, 0.25, 0.8);
        c.renderOrder = 3;
        g.add(c);
        queueDecal(c);
      });
    }
  } else if (spec.model.decal === 'star') {
    const geo = new THREE.ShapeGeometry(starShape(0.55, 0.22));
    const mat = liveryMat('#c33a3a');
    for (const side of [-1, 1]) {
      const wingStar = add(geo, mat);
      wingStar.rotation.set(-Math.PI / 2, 0, 0);
      wingStar.position.set(side * 3.38, decalY(3.0) + 0.02, decalZ(3.0) + 0.1);
      wingStar.renderOrder = 3;
      queueDecal(wingStar);
      const rad = bodyRadiusAt(cfg.stations, 1.4);
      const sideStar = add(geo, mat);
      sideStar.rotation.set(0, side * (Math.PI / 2), 0);
      sideStar.position.set(side * rad.rx * 1.02, 0.2, 1.4);
      sideStar.scale.setScalar(0.75);
      sideStar.renderOrder = 3;
      queueDecal(sideStar);
    }
  } else if (spec.model.decal === 'usaf') {
    // US national insignia: blue disc with a white star (and wing bars feel).
    const blueMat = liveryMat('#1b3f8f');
    const whiteMat = liveryMat('#e9e7df');
    const wingStarGeo = new THREE.ShapeGeometry(starShape(0.44, 0.18));
    for (const side of [-1, 1]) {
      const x = 3.0;
      const disc = circleDecal(0.52, blueMat);
      disc.position.set(side * (x + 0.38), decalY(x) + 0.02, decalZ(x) + 0.1);
      disc.renderOrder = 3;
      g.add(disc);
      queueDecal(disc);
      const star = add(wingStarGeo, whiteMat);
      star.rotation.set(-Math.PI / 2, 0, 0);
      star.position.set(side * (x + 0.38), decalY(x) + 0.038, decalZ(x) + 0.1);
      star.renderOrder = 4;
      queueDecal(star);
      const rad = bodyRadiusAt(cfg.stations, 0.9);
      const sideDisc = new THREE.Mesh(new THREE.CircleGeometry(0.38, 20), blueMat);
      sideDisc.rotation.y = side * (Math.PI / 2);
      sideDisc.position.set(side * rad.rx * 1.02, 0.22, 0.9);
      sideDisc.renderOrder = 3;
      g.add(sideDisc);
      queueDecal(sideDisc);
      const sideStar = new THREE.Mesh(wingStarGeo, whiteMat);
      sideStar.rotation.y = side * (Math.PI / 2);
      sideStar.position.set(side * rad.rx * 1.038, 0.22, 0.9);
      sideStar.scale.setScalar(0.7);
      sideStar.renderOrder = 4;
      g.add(sideStar);
      queueDecal(sideStar);
    }
  }

  if (cfg.fences) {
    for (const side of [-1, 1]) {
      for (const x of cfg.fences) {
        const fence = add(new THREE.BoxGeometry(0.03, 0.16, 1.0), metalMat);
        fence.position.set(
          side * (x + 0.38),
          wingTopY(x) + 0.04,
          decalZ(x) + 0.2,
        );
      }
    }
  }

  // Wingtip nav lights
  const navLights: THREE.Mesh[] = [];
  for (const [side, color] of [
    [-1, 0xff3b3b],
    [1, 0x3bff7a],
  ] as const) {
    const light = new THREE.Mesh(new THREE.SphereGeometry(0.11, 6, 6), new THREE.MeshBasicMaterial({ color }));
    light.position.set(
      side * (cfg.wing.span + 0.1),
      wingTopY(cfg.wing.span) + 0.04,
      cfg.wingPos.z + cfg.wing.sweep - 0.1,
    );
    g.add(light);
    navLights.push(light);
  }
  const pitot = add(new THREE.CylinderGeometry(0.025, 0.025, 0.9, 5), metalMat);
  pitot.rotation.x = Math.PI / 2;
  pitot.position.set(-(cfg.wing.span + 0.15), wingTopY(cfg.wing.span) - 0.03, cfg.wingPos.z + cfg.wing.sweep - 1.1);
  pitot.castShadow = false;
  detachables.push({ mesh: pitot, zone: 'wing' });

  // Gun barrels: fighters here carried 1-6 muzzles, so the model and the
  // firing salvo both follow the aircraft's real armament count.
  const boxy = spec.gunLabel.includes('20MM');
  const barrelGeo = new THREE.CylinderGeometry(boxy ? 0.055 : 0.038, boxy ? 0.055 : 0.038, 0.85, 6);
  barrelGeo.rotateX(Math.PI / 2);
  const muzzles: Vec3[] = [];
  const barrelItems: Array<{ geo: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
  const gunCount = Math.max(1, Math.min(6, spec.guns ?? 1));
  if (isJet) {
    for (let i = 0; i < gunCount; i++) {
      const x = (i - (gunCount - 1) / 2) * 0.5;
      const y = 0.04;
      const z = cfg.stations[0].z + 0.55;
      barrelItems.push({ geo: barrelGeo, matrix: new THREE.Matrix4().makeTranslation(x, y, z + 0.35) });
      muzzles.push([x, y, z - 0.18]);
    }
  } else {
    const perSide = Math.ceil(gunCount / 2);
    for (const side of [-1, 1]) {
      for (let j = 0; j < perSide; j++) {
        if (muzzles.length >= gunCount) break;
        const x = 1.45 + j * 0.78;
        if (x > cfg.wing.span - 0.28) continue;
        const y = wingTopY(x) - 0.02;
        const z = cfg.wingPos.z + cfg.wing.sweep * (x / cfg.wing.span) - 1.1;
        barrelItems.push({ geo: barrelGeo, matrix: new THREE.Matrix4().makeTranslation(side * (x + 0.38), y, z) });
        muzzles.push([side * (x + 0.38), y, z - 0.48]);
      }
    }
  }
  if (barrelItems.length) {
    const barrels = addSkin(mergeTransformed(barrelItems), darkMat);
    barrels.castShadow = false;
  }
  if (!muzzles.length) muzzles.push([0, -0.2, cfg.stations[0].z]);
  const muzzleBase = muzzles.map((p) => [...p] as Vec3);

  // ---------------------------------------------------------- propulsion
  const glows: THREE.Mesh[] = [];
  let prop: THREE.Object3D = new THREE.Group();
  if (cfg.prop) {
    const spinner = add(new THREE.ConeGeometry(cfg.cowl ? 0.28 : 0.3, 0.72, 20), accentMat);
    spinner.rotation.x = -Math.PI / 2;
    spinner.position.z = cfg.prop.z + 0.3;
    spinner.castShadow = false;
    const propGroup = new THREE.Group();
    const bladeShape = new THREE.Shape();
    bladeShape.moveTo(0, 0);
    bladeShape.quadraticCurveTo(0.17, 1.1, 0.075, 2.45);
    bladeShape.lineTo(-0.055, 2.45);
    bladeShape.quadraticCurveTo(-0.13, 1.1, 0, 0);
    const bladeGeo = new THREE.ExtrudeGeometry(bladeShape, { depth: 0.045, bevelEnabled: false, curveSegments: 8 });
    bladeGeo.scale(1, cfg.prop.radius / 2.45, 1);
    const bladeObj = new THREE.Object3D();
    bladeObj.rotation.y = 0.16;
    const bladeItems: Array<{ geo: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
    const tipItems: Array<{ geo: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
    const tipGeo = new THREE.BoxGeometry(0.09, 0.16, 0.07);
    for (let i = 0; i < cfg.prop.blades; i++) {
      bladeObj.rotation.z = (i * Math.PI * 2) / cfg.prop.blades;
      bladeObj.updateMatrix();
      const bladeMatrix = bladeObj.matrix.clone();
      bladeItems.push({ geo: bladeGeo, matrix: bladeMatrix });
      tipItems.push({
        geo: tipGeo,
        matrix: bladeMatrix.clone().multiply(new THREE.Matrix4().makeTranslation(0, cfg.prop.radius - 0.06, 0)),
      });
    }
    const blades = new THREE.Mesh(mergeTransformed(bladeItems), darkMat);
    blades.castShadow = false;
    propGroup.add(blades);
    const tips = new THREE.Mesh(
      mergeTransformed(tipItems),
      new THREE.MeshStandardMaterial({ color: 0xf2c14e, metalness: 0.15, roughness: 0.5, side: THREE.DoubleSide }),
    );
    tips.castShadow = false;
    propGroup.add(tips);
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.2, 10), metalMat);
    hub.rotation.x = Math.PI / 2;
    hub.castShadow = false;
    propGroup.add(hub);
    const disc = new THREE.Mesh(
      new THREE.CircleGeometry(cfg.prop.radius, 24),
      new THREE.MeshBasicMaterial({ color: 0xe8f4ff, transparent: true, opacity: 0.028, side: THREE.DoubleSide, depthWrite: false }),
    );
    // Sit the blur disc just behind the blades so the two never share a plane.
    disc.position.z = -0.035;
    disc.castShadow = false;
    propGroup.add(disc);
    propGroup.position.z = cfg.prop.z - 0.1;
    g.add(propGroup);
    prop = propGroup;
  } else if (cfg.nozzles) {
    const nozzleGeo = new THREE.CylinderGeometry(cfg.nozzles.r * 0.86, cfg.nozzles.r, 0.75, 20, 1, true);
    nozzleGeo.rotateX(Math.PI / 2);
    for (const x of cfg.nozzles.xs) {
      const nozzle = add(nozzleGeo, metalMat);
      nozzle.position.set(x, 0, cfg.nozzles.z);
      const glow = new THREE.Mesh(
        new THREE.CircleGeometry(cfg.nozzles.r * 0.55, 18),
        new THREE.MeshBasicMaterial({
          color: new THREE.Color(accent),
          transparent: true,
          opacity: 0.7,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      );
      glow.position.set(x, 0, cfg.nozzles.z + 0.42);
      glow.userData.jetFlame = 'glow';
      g.add(glow);
      glows.push(glow);
      const exhaust = exhaustTexture();
      const outer = new THREE.Mesh(
        new THREE.ConeGeometry(cfg.nozzles.r * 0.46, 2.2, 16, 3, true),
        new THREE.MeshBasicMaterial({
          color: new THREE.Color(accent),
          map: exhaust,
          transparent: true,
          opacity: 0.2,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          side: THREE.DoubleSide,
        }),
      );
      outer.rotation.x = Math.PI / 2;
      outer.position.set(x, 0, cfg.nozzles.z + 1.52);
      outer.userData.jetFlame = 'outer';
      g.add(outer);
      glows.push(outer);
      const inner = new THREE.Mesh(
        new THREE.ConeGeometry(cfg.nozzles.r * 0.22, 1.1, 12, 2, true),
        new THREE.MeshBasicMaterial({
          color: 0xc9f4ff,
          map: exhaust,
          transparent: true,
          opacity: 0.55,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          side: THREE.DoubleSide,
        }),
      );
      inner.rotation.x = Math.PI / 2;
      inner.position.set(x, 0, cfg.nozzles.z + 0.97);
      inner.userData.jetFlame = 'inner';
      g.add(inner);
      glows.push(inner);
      const spike = new THREE.Mesh(
        new THREE.ConeGeometry(cfg.nozzles.r * 0.14, 3.2, 10, 2, true),
        new THREE.MeshBasicMaterial({
          color: new THREE.Color(accent),
          map: exhaust,
          transparent: true,
          opacity: 0.12,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          side: THREE.DoubleSide,
        }),
      );
      spike.rotation.x = Math.PI / 2;
      spike.position.set(x, 0, cfg.nozzles.z + 2.02);
      spike.userData.jetFlame = 'spike';
      g.add(spike);
      glows.push(spike);
    }
  }

  // ---------------------------------------------------------- critical fire
  const engineZ = cfg.prop ? cfg.prop.z + 0.9 : cfg.nozzles ? cfg.nozzles.z + 0.2 : 2.6;
  const firePoints: Vec3[] = [
    [0, 0.5, engineZ],
    [0, 0.24, engineZ + 0.95],
    [0.6, 0.18, 1.0],
  ];
  const fireBase = firePoints.map((p) => [...p] as Vec3);
  const fire = new THREE.Group();
  fire.name = 'fire';
  fire.visible = false;
  const flame = flameTexture();
  firePoints.forEach((p, i) => {
    const mat = new THREE.SpriteMaterial({
      map: flame,
      color: i === 0 ? 0xffa63a : i === 1 ? 0xffd36a : 0xff7a22,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      opacity: i === 0 ? 0.8 : i === 1 ? 0.62 : 0.52,
    });
    const sprite = new THREE.Sprite(mat);
    sprite.position.set(p[0], p[1], p[2]);
    sprite.scale.setScalar(i === 0 ? 2.5 : i === 1 ? 1.8 : 1.35);
    sprite.renderOrder = 6;
    sprite.userData.base = sprite.scale.x;
    sprite.userData.baseOpacity = mat.opacity;
    sprite.userData.phase = i * 2.3;
    fire.add(sprite);
  });
  g.add(fire);

  // ---------------------------------------------------------- damage geometry
  const holes = new THREE.Group();
  holes.name = 'holes';
  g.add(holes);
  const holeMat = new THREE.MeshBasicMaterial({
    map: holeTexture(),
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
  });
  const rimMat = new THREE.MeshBasicMaterial({ color: 0x6d757b, side: THREE.DoubleSide, depthWrite: false, transparent: true, opacity: 0.55, polygonOffset: true, polygonOffsetFactor: -2 });
  const scorchMat = new THREE.MeshBasicMaterial({ color: 0x141617, side: THREE.DoubleSide, depthWrite: false, transparent: true, opacity: 0.55, polygonOffset: true, polygonOffsetFactor: -1 });
  const ribMat = new THREE.MeshBasicMaterial({
    color: 0x9aa1a6,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.6,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  });
  const oilMat = new THREE.MeshBasicMaterial({
    map: oilTexture(),
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
    opacity: 0.78,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });

  const dent = (local: Vec3, strength: number) => {
    const slot = dents[dentSlot++ % dents.length];
    slot.value.set(local[0], local[1], local[2], Math.min(0.07, strength));
  };

  const normalFor = (zone: HitZone, local: Vec3): Vec3 => {
    if (zone === 'wing') return [0, local[1] < -0.4 ? -1 : 1, 0];
    if (zone === 'engine') return [0, 0.2, -1];
    if (zone === 'tail') return [0, 0.35, 1];
    if (zone === 'pilot') return [0, 1, 0.15];
    return Math.abs(local[0]) > 0.25 ? [local[0] >= 0 ? 1 : -1, 0.15, 0] : [0, 1, 0];
  };

  const surfaceAt = (local: Vec3, n: Vec3) => {
    const approxNormal = new THREE.Vector3(n[0], n[1], n[2]).normalize();
    g.updateMatrixWorld(true);
    const groupQ = g.quaternion.clone();
    const localPoint = new THREE.Vector3(local[0], local[1], local[2]);
    const worldPoint = g.localToWorld(localPoint.clone());
    const normalW = approxNormal.clone().applyQuaternion(groupQ).normalize();
    const ray = new THREE.Raycaster(
      worldPoint.clone().addScaledVector(normalW, 5),
      normalW.clone().negate(),
      0,
      30,
    );
    let hits = ray.intersectObjects(damageSurfaces, false);
    if (!hits.length) {
      const center = g.localToWorld(new THREE.Vector3(0, 0, 0));
      const dir = center.clone().sub(worldPoint).normalize();
      ray.set(worldPoint.clone().addScaledVector(dir, -7), dir);
      hits = ray.intersectObjects(damageSurfaces, false);
    }
    if (!hits.length) return null;
    const hit = hits[0];
    const surfaceLocal = g.worldToLocal(hit.point.clone());
    let faceNormalW = hit.face
      ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld).normalize()
      : normalW.clone();
    if (faceNormalW.dot(normalW) < 0) faceNormalW.negate();
    const normal = faceNormalW.clone().applyQuaternion(groupQ.clone().invert()).normalize();
    return { point: surfaceLocal, normal };
  };

  const paintHole = (
    surfaceLocal: THREE.Vector3,
    normal: THREE.Vector3,
    zone: HitZone,
    size: number,
    scattered = false,
  ) => {
    if (holes.children.length >= holeLimit) return;
    const meta = { zone, side: surfaceLocal.x < 0 ? 'L' : 'R' };
    const p = surfaceLocal.clone().addScaledVector(normal, scattered ? 0.014 : 0.018);
    if (holePoints.length < 36) {
      holePoints.push([p.x, p.y, p.z]);
      holePointBase.push([p.x, p.y, p.z]);
    }
    const radius = size * (0.85 + Math.random() * 0.5);
    const orient = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
    const spin = Math.random() * Math.PI * 2;
    dent([p.x, p.y, p.z], 0.045 + radius * 0.22);

    const scorch = new THREE.Mesh(new THREE.CircleGeometry(radius * 1.55, 8), scorchMat);
    scorch.position.copy(p).addScaledVector(normal, 0.001);
    scorch.quaternion.copy(orient);
    scorch.rotateZ(spin);
    scorch.scale.set(1, 0.8 + Math.random() * 0.5, 1);
    scorch.renderOrder = 2;
    scorch.userData = meta;
    holes.add(scorch);

    // Ragged, punched-through hole with a faint depth tint.
    const hole = new THREE.Mesh(jaggedDisc(radius), holeMat);
    hole.position.copy(p).addScaledVector(normal, 0.006);
    hole.quaternion.copy(orient);
    hole.rotateZ(spin);
    hole.scale.set(1, 1 + Math.random() * 0.4, 1);
    hole.renderOrder = 4;
    hole.userData = meta;
    holes.add(hole);

    const rim = new THREE.Mesh(new THREE.RingGeometry(radius * 0.95, radius * 1.18, 7), rimMat);
    rim.position.copy(p).addScaledVector(normal, 0.004);
    rim.quaternion.copy(orient);
    rim.rotateZ(spin);
    rim.renderOrder = 3;
    rim.userData = meta;
    holes.add(rim);

    // Exposed structure across the larger holes.
    if (!options.lowDetail && radius > 0.11 && Math.random() < 0.65) {
      for (let i = 0; i < 2; i++) {
        const rib = new THREE.Mesh(new THREE.PlaneGeometry(radius * 1.8, radius * 0.14), ribMat);
        rib.position.copy(p).addScaledVector(normal, 0.008);
        rib.quaternion.copy(orient);
        rib.rotateZ(spin + (i === 0 ? -0.5 : 0.55));
        rib.renderOrder = 3;
        rib.userData = meta;
        holes.add(rib);
      }
    }

    // Soot and oil stream aft along the local airflow (+Z).
    if (zone !== 'pilot') {
      const tangent = new THREE.Vector3(0, 0, 1).addScaledVector(normal, -normal.z);
      if (tangent.lengthSq() < 0.05) tangent.set(0, 1, 0).addScaledVector(normal, -normal.y);
      if (tangent.lengthSq() > 0.01) {
        tangent.normalize();
        const side = new THREE.Vector3().crossVectors(tangent, normal).normalize();
        const basis = new THREE.Matrix4().makeBasis(side, tangent, normal);
        const len = (zone === 'wing' ? 1.8 : 1.2) * (0.8 + Math.random() * 0.9);
        const streak = new THREE.Mesh(new THREE.PlaneGeometry(radius * 2.4, len), oilMat);
        streak.position.copy(p).addScaledVector(normal, 0.012).addScaledVector(tangent, len * 0.5);
        streak.quaternion.setFromRotationMatrix(basis);
        streak.renderOrder = 2;
        streak.userData = meta;
        holes.add(streak);
      }
    }
  };

  /**
   * Pick a random point on the airframe and punch another hole there. Hits
   * usually arrive from one direction, so spreading battle damage over the
   * wings, spine and tail keeps the airframe visibly torn from every camera
   * angle.
   */
  const scatterHole = (prefer?: HitZone) => {
    if (holes.children.length >= holeLimit) return;
    const roll = Math.random();
    const zone: HitZone =
      prefer && Math.random() < 0.15
        ? prefer
        : roll < 0.48
          ? 'wing'
          : roll < 0.74
            ? 'fuselage'
            : roll < 0.9
              ? 'tail'
              : 'engine';
    let local: Vec3;
    let n: Vec3;
    if (zone === 'wing') {
      const side = Math.random() < 0.5 ? -1 : 1;
      const x = 1.1 + Math.random() * Math.max(0.2, cfg.wing.span * 0.85 - 1.1);
      const top = Math.random() < 0.7;
      local = [
        side * x,
        wingTopY(x) + (top ? 0.55 : -0.55),
        cfg.wingPos.z + cfg.wing.sweep * (x / cfg.wing.span) + chordAt(x) * (0.15 + Math.random() * 0.6),
      ];
      n = [0, top ? 1 : -1, 0];
    } else if (zone === 'tail') {
      const side = Math.random() < 0.5 ? -1 : 1;
      local = [
        side * (0.35 + Math.random() * 1.1),
        cfg.tail.y + 0.55,
        cfg.tail.z - 0.2 - Math.random() * 1.1,
      ];
      n = [0, 1, 0.2];
    } else if (zone === 'engine' && cfg.cowl) {
      const side = Math.random() < 0.5 ? -1 : 1;
      local = [
        side * (cfg.cowl.r + 0.55),
        0.05 + Math.random() * 0.35,
        cfg.cowl.z + (Math.random() - 0.5) * cfg.cowl.len * 0.8,
      ];
      n = [side, 0.1, 0];
    } else if (zone === 'engine' && cfg.nozzles) {
      const xs = cfg.nozzles.xs;
      local = [
        xs[Math.floor(Math.random() * xs.length)],
        0.15 + Math.random() * 0.35,
        cfg.nozzles.z + Math.random() * 0.8,
      ];
      n = [0, 0.2, 1];
    } else {
      const zMin = cfg.stations[0].z;
      const zMax = cfg.stations[cfg.stations.length - 1].z;
      const z = zMin + Math.random() * (zMax - zMin);
      const rad = bodyRadiusAt(cfg.stations, z);
      if (Math.random() < 0.45) {
        local = [0, rad.ry + 0.55, z];
        n = [0, 1, 0];
      } else {
        const side = Math.random() < 0.5 ? -1 : 1;
        local = [side * (rad.rx + 0.55), 0.05 + Math.random() * 0.35, z];
        n = [side, 0.15, 0];
      }
    }
    const target = surfaceAt(local, n);
    if (target) paintHole(target.point, target.normal, zone, 0.07 + Math.random() * 0.05, true);
  };

  const addHole = (local: Vec3, zone: HitZone, size = 0.11) => {
    if (holes.children.length >= holeLimit) return;
    // Bullet impacts are never identical: jitter the hit over a wide patch of
    // the airframe skin so repeated fire from one direction does not stack one
    // huge blot on the same square metre.
    const spreadX = zone === 'wing' ? 1.2 : 1.0;
    const spreadZ = zone === 'wing' ? 1.0 : 2.4;
    const jx = local[0] + (Math.random() - 0.5) * spreadX;
    const jy = local[1] + (Math.random() - 0.5) * 0.5;
    const jz = local[2] + (Math.random() - 0.5) * spreadZ;
    const target = surfaceAt([jx, jy, jz], normalFor(zone, [jx, jy, jz]));
    const exact = !!target && Math.random() < 0.55;
    if (exact && target) paintHole(target.point, target.normal, zone, size);
    // Fill the airframe out with impacts somewhere else. Even when the exact
    // point is drawn, extra random scars keep the damage readable from the
    // chase camera instead of hiding it all behind the fuselage.
    if (holes.children.length < holeLimit) scatterHole(zone);
    if (holes.children.length < holeLimit && Math.random() < (options.lowDetail ? 0.3 : 0.55)) scatterHole();
  };

  const detach = (zone: HitZone) => {
    let list = detachables.filter((d) => d.mesh.visible && d.zone === zone);
    if (!list.length) list = detachables.filter((d) => d.mesh.visible);
    if (!list.length) return null;
    const part = list[Math.floor(Math.random() * list.length)];
    g.updateMatrixWorld(true);
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    part.mesh.getWorldPosition(pos);
    part.mesh.getWorldQuaternion(quat);
    part.mesh.getWorldScale(scale);
    part.mesh.visible = false;
    const clone = part.mesh.clone();
    clone.position.copy(pos);
    clone.quaternion.copy(quat);
    clone.scale.copy(scale);
    clone.castShadow = true;
    return { mesh: clone, pos };
  };

  const applySystems = (sys: Systems) => {
    wingL.visible = sys.wingL < 3;
    wingR.visible = sys.wingR < 3;
    for (const f of fins) f.visible = sys.tail < 3;
    const deadEngine = sys.engine >= 3;
    prop.visible = !deadEngine;
    for (const gl of glows) gl.visible = !deadEngine;
    for (const c of holes.children) {
      const zone = c.userData.zone as HitZone | undefined;
      if (zone === 'wing') {
        c.visible = !((sys.wingL >= 3 && c.userData.side === 'L') || (sys.wingR >= 3 && c.userData.side === 'R'));
      } else if (zone === 'tail') {
        c.visible = sys.tail < 3;
      }
    }
    const wingLBad = sys.wingL >= 2;
    const wingRBad = sys.wingR >= 2;
    const engineBad = sys.engine >= 2;
    for (const d of danglers) {
      const active =
        d.zone === 'engine' ? engineBad : d.side === 'L' ? wingLBad : wingRBad;
      if (active && d.target === 0) d.target = 1.05 + Math.random() * 0.35;
      else if (!active) d.target = 0;
    }
  };

  // ---------------------------------------------------------- loose panels
  // Access panels that tear open at one hinge and flutter in the slipstream.
  const danglers: Array<{
    hinge: THREE.Group;
    axis: 'x' | 'y' | 'z';
    sign: number;
    open: number;
    target: number;
    phase: number;
    freq: number;
    zone: HitZone;
    side: 'L' | 'R';
  }> = [];
  const addDangler = (
    hingePos: THREE.Vector3,
    size: THREE.Vector3,
    offset: THREE.Vector3,
    axis: 'x' | 'y' | 'z',
    sign: number,
    zone: HitZone,
    side: 'L' | 'R',
    mat: THREE.Material,
  ) => {
    const hinge = new THREE.Group();
    hinge.position.copy(hingePos);
    hinge.visible = false;
    g.add(hinge);
    const panel = new THREE.Mesh(new THREE.BoxGeometry(size.x, size.y, size.z), mat);
    panel.position.copy(offset);
    panel.castShadow = false;
    hinge.add(panel);
    danglers.push({
      hinge,
      axis,
      sign,
      open: 0,
      target: 0,
      phase: Math.random() * Math.PI * 2,
      freq: 0.7 + Math.random() * 0.7,
      zone,
      side,
    });
  };
  if (cfg.cowl) {
    for (const side of [-1, 1]) {
      addDangler(
        new THREE.Vector3(side * (cfg.cowl.r + 0.02), 0.08, cfg.cowl.z - 0.32),
        new THREE.Vector3(0.04, 0.34, 0.46),
        new THREE.Vector3(0, 0, -0.23),
        'y',
        side,
        'engine',
        side < 0 ? 'L' : 'R',
        darkMat,
      );
    }
  }
  for (const side of [-1, 1]) {
    const x = cfg.wing.span * 0.55;
    addDangler(
      new THREE.Vector3(
        side * x,
        wingTopY(x) + 0.02,
        cfg.wingPos.z + cfg.wing.sweep * (x / cfg.wing.span) + chordAt(x) * 0.42,
      ),
      new THREE.Vector3(0.55, 0.02, 0.5),
      new THREE.Vector3(0, 0, 0.25),
      'x',
      1,
      'wing',
      side < 0 ? 'L' : 'R',
      bodyMat,
    );
  }

  const flutter = (now: number, speed: number) => {
    const k = Math.min(1.35, Math.abs(speed) / 130);
    for (const d of danglers) {
      d.open += (d.target - d.open) * 0.045;
      if (d.open < 0.01 && d.target === 0) {
        d.hinge.visible = false;
        continue;
      }
      d.hinge.visible = true;
      const amp = (0.14 + 0.32 * k) * Math.min(1, d.open * 2.4);
      const wob = Math.sin(now * 0.011 * d.freq + d.phase) * amp;
      d.hinge.rotation[d.axis] = d.open * d.sign + wob * d.sign;
      if (d.axis !== 'x') {
        d.hinge.rotation.x = Math.sin(now * 0.017 * d.freq + d.phase * 2.1) * amp * 0.2;
      }
    }
  };

  // ---------------------------------------------------------- skin deformation setup
  // Bake every skin vertex's rest position in aircraft space. Each mesh gets a
  // private material clone (sharing the flex/dent uniforms) because the
  // aircraft-to-mesh inverse is per mesh; geometries are cloned so shared wing,
  // tail and fin builders can carry their own rest attributes.
  g.updateMatrixWorld(true);
  const dropDamageSurface = (mesh: THREE.Mesh) => {
    const at = damageSurfaces.indexOf(mesh);
    if (at >= 0) damageSurfaces.splice(at, 1);
  };
  if (bodyParts.length > 1) {
    const items = bodyParts.map((m) => {
      m.updateMatrix();
      return { geo: m.geometry, matrix: m.matrix };
    });
    const merged = addSkin(mergeTransformed(items), bodyMat);
    for (const m of bodyParts) {
      g.remove(m);
      m.geometry.dispose();
      dropDamageSurface(m);
      for (let s = skinEntries.length - 1; s >= 0; s--) if (skinEntries[s].mesh === m) skinEntries.splice(s, 1);
    }
    damageSurfaces.push(merged);
  }
  if (cfg.fin.twin && fins.length > 1) {
    const items = fins.map((m) => {
      m.updateMatrix();
      return { geo: m.geometry, matrix: m.matrix };
    });
    const merged = addSkin(mergeTransformed(items), wingMat);
    for (const m of fins) {
      g.remove(m);
      m.geometry.dispose();
      dropDamageSurface(m);
      for (let s = skinEntries.length - 1; s >= 0; s--) if (skinEntries[s].mesh === m) skinEntries.splice(s, 1);
    }
    fins.length = 0;
    fins.push(merged);
    damageSurfaces.push(merged);
  }
  // Collapse the static livery and panel-line meshes into one mesh per
  // material/order. These are all skinned afterwards, so they still follow the
  // airframe flex while costing a handful of draw calls instead of dozens.
  const mergeQueued = (meshes: THREE.Mesh[]) => {
    if (!meshes.length) return;
    const groups = new Map<string, { mat: THREE.Material; order: number; list: THREE.Mesh[] }>();
    for (const m of meshes) {
      m.updateMatrix();
      const mat = Array.isArray(m.material) ? m.material[0] : m.material;
      const key = `${mat.uuid}|${m.renderOrder}`;
      let group = groups.get(key);
      if (!group) {
        group = { mat, order: m.renderOrder, list: [] };
        groups.set(key, group);
      }
      group.list.push(m);
    }
    const merged: Array<{ geo: THREE.BufferGeometry; mat: THREE.Material; order: number }> = [];
    for (const group of groups.values()) {
      const geo = mergeTransformed(group.list.map((m) => ({ geo: m.geometry, matrix: m.matrix })));
      merged.push({ geo, mat: group.mat, order: group.order });
    }
    for (const m of meshes) {
      g.remove(m);
      m.geometry.dispose();
    }
    for (const item of merged) {
      const mesh = addSkin(item.geo, item.mat);
      mesh.renderOrder = item.order;
      mesh.castShadow = false;
    }
  };
  mergeQueued(decalMeshes);
  mergeQueued(panelMeshes);
  const skins = new Set<THREE.Mesh>();
  {
    const v = new THREE.Vector3();
    for (const { mesh, base } of skinEntries) {
      mesh.updateMatrixWorld(true);
      mesh.geometry = mesh.geometry.clone();
      const geo = mesh.geometry;
      if (!geo.getAttribute('normal')) geo.computeVertexNormals();
      const pos = geo.getAttribute('position');
      const nor = geo.getAttribute('normal');
      const rest = new Float32Array(pos.count * 3);
      const restN = new Float32Array(pos.count * 3);
      const normalMatrix = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
        rest[i * 3] = v.x;
        rest[i * 3 + 1] = v.y;
        rest[i * 3 + 2] = v.z;
        v.fromBufferAttribute(nor, i).applyMatrix3(normalMatrix).normalize();
        restN[i * 3] = v.x;
        restN[i * 3 + 1] = v.y;
        restN[i * 3 + 2] = v.z;
      }
      geo.setAttribute('aAircraft', new THREE.BufferAttribute(rest, 3));
      geo.setAttribute('aAircraftNormal', new THREE.BufferAttribute(restN, 3));
      const restToLocal = mesh.matrixWorld.clone().invert();
      mesh.userData.restToLocal = restToLocal;
      mesh.userData.skin = true;
      mesh.material = makeSkinMaterial(base, restToLocal);
      if (mesh.userData.matte) {
        const mat = mesh.material as THREE.MeshPhysicalMaterial;
        if (mat.isMeshPhysicalMaterial) {
          mat.roughness = Math.min(0.92, Math.max(mat.roughness, 0.8));
          mat.clearcoat = 0.05;
          mat.metalness *= 0.4;
        }
      }
      skins.add(mesh);
    }
  }

  // Attached rigid parts follow the same bend. Skin meshes already deform in
  // the vertex shader, so they are deliberately excluded here: moving them as
  // well would apply the bend twice.
  const flexParts: Array<{ obj: THREE.Object3D; x: number; y: number; z: number }> = [];
  for (const obj of g.children) {
    if (obj === fire) {
      for (const child of obj.children) {
        flexParts.push({ obj: child, x: child.position.x, y: child.position.y, z: child.position.z });
      }
    } else if (!skins.has(obj as THREE.Mesh)) {
      flexParts.push({ obj, x: obj.position.x, y: obj.position.y, z: obj.position.z });
    }
  }
  const applyFlex = () => {
    const fx = flex.value.x;
    const fy = flex.value.y;
    for (const part of flexParts) {
      const p = deformAircraftPoint([part.x, part.y, part.z], fx, fy);
      part.obj.position.set(p[0], p[1], p[2]);
    }
    for (const hole of holes.children) {
      const base = hole.userData.flexBase as THREE.Vector3 | undefined;
      if (!base) {
        hole.userData.flexBase = hole.position.clone();
        continue;
      }
      const p = deformAircraftPoint([base.x, base.y, base.z], fx, fy);
      hole.position.set(p[0], p[1], p[2]);
    }
    for (let i = 0; i < muzzleBase.length; i++) {
      const p = deformAircraftPoint(muzzleBase[i], fx, fy);
      const m = muzzles[i];
      m[0] = p[0];
      m[1] = p[1];
      m[2] = p[2];
    }
    for (let i = 0; i < fireBase.length; i++) {
      const p = deformAircraftPoint(fireBase[i], fx, fy);
      const f = firePoints[i];
      f[0] = p[0];
      f[1] = p[1];
      f[2] = p[2];
    }
    for (let i = 0; i < holePointBase.length; i++) {
      const p = deformAircraftPoint(holePointBase[i], fx, fy);
      const h = holePoints[i];
      h[0] = p[0];
      h[1] = p[1];
      h[2] = p[2];
    }
  };

  const resetDamage = () => {
    wingL.visible = true;
    wingR.visible = true;
    for (const f of fins) f.visible = true;
    prop.visible = true;
    for (const gl of glows) gl.visible = true;
    for (const child of [...holes.children]) {
      const mesh = child as THREE.Mesh;
      mesh.geometry?.dispose();
    }
    holes.clear();
    holePoints.length = 0;
    holePointBase.length = 0;
    fire.visible = false;
    flex.value.set(0, 0);
    applyFlex();
    for (const d of detachables) d.mesh.visible = true;
    for (const d of dents) d.value.w = 0;
    for (const d of danglers) {
      d.open = 0;
      d.target = 0;
      d.hinge.visible = false;
      d.hinge.rotation.set(0, 0, 0);
    }
  };

  g.scale.setScalar(spec.model.scale);
  return {
    group: g,
    prop,
    glows,
    navLights,
    jet: isJet,
    holes,
    wingL,
    wingR,
    muzzles,
    holePoints,
    fire,
    firePoints,
    flex,
    applyFlex,
    detachables,
    detach,
    addHole,
    dent,
    flutter,
    applySystems,
    resetDamage,
  };
}

/* ------------------------------------------------------------------ name tags */

export class NameTag {
  sprite: THREE.Sprite;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private texture: THREE.CanvasTexture;
  private key = '';
  private name = '';
  private color: string;

  constructor(name: string, color = '#ff6b6b') {
    this.name = name;
    this.color = color;
    this.canvas = document.createElement('canvas');
    this.canvas.width = 512;
    this.canvas.height = 128;
    this.ctx = this.canvas.getContext('2d')!;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.sprite = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: this.texture, transparent: true, depthWrite: false, depthTest: false }),
    );
    this.sprite.scale.set(26, 6.5, 1);
    this.sprite.renderOrder = 20;
    this.draw(1, 0);
  }

  setName(name: string) {
    this.name = name;
    this.key = '';
  }

  update(hpPct: number, distance: number) {
    this.sprite.visible = distance > 55;
    const s = Math.min(1, Math.max(0.34, distance / 480));
    this.sprite.scale.set(27 * s, 6.75 * s, 1);
    const k = `${Math.round(hpPct * 10)}|${Math.round(distance / 10)}`;
    if (k === this.key) return;
    this.key = k;
    this.draw(hpPct, distance);
  }

  private draw(hpPct: number, distance: number) {
    const c = this.ctx;
    const w = this.canvas.width;
    c.clearRect(0, 0, w, this.canvas.height);
    c.font = '600 30px Rajdhani, Segoe UI, sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillStyle = 'rgba(4,10,16,0.34)';
    c.beginPath();
    c.roundRect(w / 2 - 150, 12, 300, 60, 8);
    c.fill();
    c.fillStyle = this.color;
    c.fillText(this.name.toUpperCase(), w / 2, 38);
    c.fillStyle = 'rgba(255,255,255,0.75)';
    c.font = '600 20px JetBrains Mono, monospace';
    c.fillText(distance > 0 ? `${Math.round(distance)}m` : '', w / 2, 64);
    const bw = 240;
    c.fillStyle = 'rgba(0,0,0,0.5)';
    c.fillRect(w / 2 - bw / 2, 86, bw, 10);
    c.fillStyle = hpPct > 0.55 ? '#5ee0ff' : hpPct > 0.25 ? '#ffd166' : '#ff5252';
    c.fillRect(w / 2 - bw / 2, 86, bw * Math.max(0, Math.min(1, hpPct)), 10);
    this.texture.needsUpdate = true;
  }
}
