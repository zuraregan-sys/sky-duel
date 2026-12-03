import * as THREE from 'three';
import type { PlaneSpec, WingStyle } from '../../shared/planes';
import type { HitZone, Systems } from '../../shared/damage';
import type { Vec3 } from '../../shared/math';

export interface PlaneMesh {
  group: THREE.Group;
  prop: THREE.Object3D;
  glows: THREE.Mesh[];
  navLights: THREE.Mesh[];
  jet: boolean;
  holes: THREE.Group;
  wingL: THREE.Mesh;
  wingR: THREE.Mesh;
  addHole(local: Vec3, zone: HitZone, size?: number): void;
  applySystems(sys: Systems): void;
  resetDamage(): void;
}

function bodyMaterial(color: string, metalness = 0.34, roughness = 0.48) {
  return new THREE.MeshStandardMaterial({
    color: new THREE.Color(color),
    metalness,
    roughness,
    flatShading: true,
  });
}

/** Wing planform in (span, chord) space. +Y in the shape ends up pointing at the nose. */
function wingShape(span: number, rootChord: number, tipChord: number, sweep: number, style: WingStyle) {
  const s = new THREE.Shape();
  if (style === 'elliptical') {
    s.moveTo(0, rootChord * 0.5);
    s.bezierCurveTo(span * 0.38, rootChord * 0.48, span * 0.8, tipChord * 0.6 - sweep * 0.4, span, tipChord * 0.12 - sweep);
    s.lineTo(span, -tipChord * 0.12 - sweep);
    s.bezierCurveTo(span * 0.8, -tipChord * 0.6 - sweep * 0.4, span * 0.38, -rootChord * 0.48, 0, -rootChord * 0.5);
  } else if (style === 'delta') {
    s.moveTo(0, rootChord * 0.5);
    s.lineTo(span, -sweep + tipChord * 0.3);
    s.lineTo(span, -sweep - tipChord * 0.5);
    s.lineTo(0, -rootChord * 0.5);
  } else {
    s.moveTo(0, rootChord * 0.5);
    s.lineTo(span, tipChord * 0.5 - sweep);
    s.lineTo(span, -tipChord * 0.5 - sweep);
    s.lineTo(0, -rootChord * 0.5);
  }
  s.closePath();
  return s;
}

function wingGeometry(
  span: number,
  rootChord: number,
  tipChord: number,
  sweep: number,
  style: WingStyle,
  thickness: number,
  bend = true,
) {
  const geo = new THREE.ExtrudeGeometry(wingShape(span, rootChord, tipChord, sweep, style), {
    depth: thickness,
    bevelEnabled: false,
    curveSegments: 10,
    steps: 1,
  });
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, -thickness / 2, 0);
  if (bend) {
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = Math.abs(pos.getX(i));
      let dy = x * 0.012;
      if (style === 'gull') dy = x < 1.7 ? x * 0.26 : 0.442 + (x - 1.7) * 0.018;
      else if (style === 'swept' || style === 'delta') dy = x * 0.032;
      pos.setY(i, pos.getY(i) + dy);
    }
    geo.computeVertexNormals();
  }
  return geo;
}

function wingSurfaceY(style: WingStyle, x: number): number {
  if (style === 'gull') return x < 1.7 ? x * 0.26 : 0.442 + (x - 1.7) * 0.018;
  if (style === 'swept' || style === 'delta') return x * 0.032;
  return x * 0.012;
}

function flatCircle(radius: number, color: string, opacity = 1): THREE.Mesh {
  const m = new THREE.Mesh(
    new THREE.CircleGeometry(radius, 18),
    new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity, side: THREE.DoubleSide }),
  );
  m.rotation.x = -Math.PI / 2;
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

/**
 * Procedural warbird / jet. Nose points at -Z so the model matches the flight
 * quaternion convention. Each airframe gets the silhouette cues of its real
 * counterpart: elliptical Spitfire wings, the Corsair's gull wing, the
 * Phantom's twin tails and so on.
 */
export function createPlaneMesh(spec: PlaneSpec, accentOverride?: string): PlaneMesh {
  const m = spec.model;
  const isJet = m.kind === 'jet';
  const g = new THREE.Group();
  const accent = accentOverride || spec.accent;
  const bodyMat = bodyMaterial(spec.body, isJet ? 0.45 : 0.32, isJet ? 0.36 : 0.52);
  const accentMat = bodyMaterial(accent, 0.4, 0.4);
  accentMat.emissive = new THREE.Color(accent);
  accentMat.emissiveIntensity = 0.14;
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x151b22, metalness: 0.6, roughness: 0.38, flatShading: true });
  const metalMat = new THREE.MeshStandardMaterial({ color: 0x6d7378, metalness: 0.9, roughness: 0.28, flatShading: true });
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0x0c2a3a,
    metalness: 0.9,
    roughness: 0.05,
    transparent: true,
    opacity: 0.8,
    clearcoat: 1,
  });

  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, parent: THREE.Object3D = g) => {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  };

  // ------------------------------------------------------------ fuselage
  const fuseR = isJet ? 0.62 : 0.8;
  const fuseLen = isJet ? 7.9 : 6.3;
  const fuse = add(new THREE.CapsuleGeometry(fuseR, fuseLen, 4, 14), bodyMat);
  fuse.rotation.x = Math.PI / 2;
  fuse.scale.set(1, 1, isJet ? 0.9 : 0.94);

  if (isJet) {
    const nose = add(new THREE.ConeGeometry(fuseR * 0.98, 2.5, 14), bodyMat);
    nose.rotation.x = -Math.PI / 2;
    nose.position.z = -(fuseLen / 2 + 1.0);
    // Side intakes
    for (const side of [-1, 1]) {
      const intake = add(new THREE.BoxGeometry(0.38, 0.5, 2.2), darkMat);
      intake.position.set(side * (fuseR + 0.12), -0.02, -0.1);
      const lip = add(new THREE.BoxGeometry(0.42, 0.54, 0.12), accentMat);
      lip.position.set(side * (fuseR + 0.12), -0.02, -1.2);
    }
  } else {
    const cowl = add(new THREE.CylinderGeometry(0.86, 0.92, 1.15, 14), bodyMat);
    cowl.rotation.x = Math.PI / 2;
    cowl.position.z = -(fuseLen / 2 + 0.35);
    const cowlLip = add(new THREE.TorusGeometry(0.8, 0.11, 6, 16), accentMat);
    cowlLip.position.z = -(fuseLen / 2 + 0.95);
  }

  // ------------------------------------------------------------ wings
  const span = m.wing === 'delta' ? 4.9 : spanFor(m.wing);
  const rootChord = m.wing === 'delta' ? 5.1 : m.wing === 'swept' ? 3.05 : 2.75;
  const tipChord = m.wing === 'delta' ? 0.9 : m.wing === 'swept' ? 0.95 : m.wing === 'elliptical' ? 0.45 : 1.35;
  const sweep = m.wing === 'swept' ? 2.3 : m.wing === 'delta' ? 3.4 : 0.35;
  const thickness = isJet ? 0.13 : 0.23;
  const wingY = isJet ? -0.12 : -0.2;
  const wingZ = isJet ? -0.2 : -0.35;
  const wingGeo = wingGeometry(span, rootChord, tipChord, sweep, m.wing, thickness);
  const wingMeshes: { L: THREE.Mesh; R: THREE.Mesh } = { L: new THREE.Mesh(), R: new THREE.Mesh() };
  for (const side of [-1, 1]) {
    const wing = add(wingGeo, bodyMat);
    wing.position.set(side * 0.42, wingY, wingZ);
    wing.scale.x = side;
    if (side < 0) wingMeshes.L = wing;
    else wingMeshes.R = wing;
  }

  // Tailplane
  const stabGeo = wingGeometry(isJet ? 2.3 : 2.2, isJet ? 1.6 : 1.5, 0.6, isJet ? 0.9 : 0.5, 'straight', 0.13);
  for (const side of [-1, 1]) {
    const stab = add(stabGeo, bodyMat);
    stab.position.set(side * 0.2, 0.08, isJet ? 3.45 : 3.1);
    stab.scale.x = side;
  }

  // Fins
  const finGeo = wingGeometry(isJet ? 1.75 : 1.55, isJet ? 1.9 : 1.7, 0.52, isJet ? 1.15 : 0.75, 'straight', 0.14, false);
  finGeo.rotateZ(Math.PI / 2);
  const finPositions = m.tail === 'twin' ? [-0.9, 0.9] : [0];
  const fins: THREE.Mesh[] = [];
  for (const x of finPositions) {
    const fin = add(finGeo, bodyMat);
    fin.position.set(x, isJet ? 0.32 : 0.26, isJet ? 3.25 : 2.95);
    fin.rotation.z = m.tail === 'twin' ? x * 0.16 : 0;
    fins.push(fin);
  }

  const holes = new THREE.Group();
  holes.name = 'holes';
  g.add(holes);
  const holeMat = new THREE.MeshBasicMaterial({
    color: 0x05080b,
    side: THREE.DoubleSide,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
  });
  const rimMat = new THREE.MeshBasicMaterial({
    color: 0x9aa2a8,
    side: THREE.DoubleSide,
    depthWrite: false,
    transparent: true,
    opacity: 0.9,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  });
  const scorchMat = new THREE.MeshBasicMaterial({
    color: 0x141617,
    side: THREE.DoubleSide,
    depthWrite: false,
    transparent: true,
    opacity: 0.55,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });

  // ------------------------------------------------------------ cockpit
  const canopyZ = isJet ? -1.55 : -1.15;
  const canopy = add(new THREE.SphereGeometry(0.58, 14, 10), glassMat);
  canopy.scale.set(m.canopy === 'bubble' ? 0.82 : 0.72, 0.6, m.canopy === 'bubble' ? 2.0 : 1.55);
  canopy.position.set(0, 0.54, canopyZ);
  const pilot = add(new THREE.SphereGeometry(0.24, 8, 8), darkMat);
  pilot.position.set(0, 0.6, canopyZ + 0.1);
  const visor = add(new THREE.BoxGeometry(0.3, 0.08, 0.05), metalMat);
  visor.position.set(0, 0.63, canopyZ - 0.14);
  if (m.canopy === 'framed') {
    const frame = add(new THREE.BoxGeometry(0.05, 0.05, 1.5), darkMat);
    frame.position.set(0, 0.96, canopyZ);
    const hoop = add(new THREE.TorusGeometry(0.5, 0.035, 4, 12), darkMat);
    hoop.rotation.y = Math.PI / 2;
    hoop.scale.set(1, 0.7, 1);
    hoop.position.set(0, 0.62, canopyZ + 0.55);
  }

  // ------------------------------------------------------------ markings
  addMarkings(g, spec, m.wing, wingSurfaceY, add, flatCircle, starShape, isJet ? 0.06 : 0.1);

  // Wingtip lights
  const navLights: THREE.Mesh[] = [];
  const tipX = span + 0.35;
  for (const [side, color] of [
    [-1, 0xff3b3b],
    [1, 0x3bff7a],
  ] as const) {
    const light = new THREE.Mesh(
      new THREE.SphereGeometry(0.14, 6, 6),
      new THREE.MeshBasicMaterial({ color }),
    );
    light.position.set(side * tipX, wingY + wingSurfaceY(m.wing, span) + 0.04, wingZ + 0.4);
    g.add(light);
    navLights.push(light);
  }

  // Gun barrels
  const barrelGeo = new THREE.CylinderGeometry(0.06, 0.06, 1.0, 6);
  barrelGeo.rotateX(Math.PI / 2);
  for (const side of [-1, 1]) {
    for (const dx of isJet ? [1.7] : [2.2, 3.1]) {
      const barrel = add(barrelGeo, darkMat);
      const bx = side * dx;
      barrel.position.set(bx, wingY + wingSurfaceY(m.wing, dx) - 0.02, wingZ - 1.3);
    }
  }

  // ------------------------------------------------------------ propulsion
  const glows: THREE.Mesh[] = [];
  let prop: THREE.Object3D = new THREE.Group();
  if (isJet) {
    const nozzleGeo = new THREE.CylinderGeometry(0.36, 0.46, 0.75, 12, 1, true);
    nozzleGeo.rotateX(Math.PI / 2);
    const xs = m.engines === 2 ? [-0.52, 0.52] : [0];
    for (const x of xs) {
      const nozzle = add(nozzleGeo, metalMat);
      nozzle.position.set(x, 0, fuseLen / 2 + 0.25);
      const glow = new THREE.Mesh(
        new THREE.CircleGeometry(0.33, 14),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(accent), transparent: true, opacity: 0.95, side: THREE.DoubleSide }),
      );
      glow.position.set(x, 0, fuseLen / 2 + 0.64);
      g.add(glow);
      glows.push(glow);
      const flame = new THREE.Mesh(
        new THREE.ConeGeometry(0.3, 1.8, 10, 1, true),
        new THREE.MeshBasicMaterial({
          color: new THREE.Color(accent),
          transparent: true,
          opacity: 0.35,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      );
      flame.rotation.x = Math.PI / 2;
      flame.position.set(x, 0, fuseLen / 2 + 1.0);
      g.add(flame);
      glows.push(flame);
    }
  } else {
    const spinner = add(new THREE.ConeGeometry(0.33, 0.85, 12), accentMat);
    spinner.rotation.x = -Math.PI / 2;
    spinner.position.z = -(fuseLen / 2 + 1.35);
    const propGroup = new THREE.Group();
    const bladeGeo = new THREE.BoxGeometry(0.14, 2.45, 0.06);
    for (let i = 0; i < 4; i++) {
      const blade = new THREE.Mesh(bladeGeo, darkMat);
      blade.rotation.z = (i * Math.PI) / 2;
      blade.rotation.y = 0.2;
      blade.castShadow = true;
      propGroup.add(blade);
    }
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.22, 8), metalMat);
    hub.rotation.x = Math.PI / 2;
    propGroup.add(hub);
    const disc = new THREE.Mesh(
      new THREE.CircleGeometry(1.28, 22),
      new THREE.MeshBasicMaterial({ color: 0xe8f4ff, transparent: true, opacity: 0.07, side: THREE.DoubleSide, depthWrite: false }),
    );
    propGroup.add(disc);
    propGroup.position.z = -(fuseLen / 2 + 1.7);
    g.add(propGroup);
    prop = propGroup;
  }

  // Exhaust stacks for prop fighters
  if (!isJet) {
    for (const side of [-1, 1]) {
      for (let i = 0; i < 3; i++) {
        const stack = add(new THREE.BoxGeometry(0.15, 0.12, 0.32), metalMat);
        stack.position.set(side * (fuseR + 0.03), 0.12 - i * 0.16, -(fuseLen / 2 - 0.7) + i * 0.4);
      }
    }
  }

  const addHole = (local: Vec3, zone: HitZone, size = 0.32) => {
    if (holes.children.length >= 120) return;
    const meta = { zone, side: local[0] < 0 ? 'L' : 'R' };
    let n: Vec3;
    if (zone === 'wing') n = [0, local[1] < -0.4 ? -1 : 1, 0];
    else if (zone === 'engine') n = [0, 0.2, -1];
    else if (zone === 'tail') n = [0, 0.35, 1];
    else if (zone === 'pilot') n = [0, 1, 0.15];
    else n = Math.abs(local[0]) > 0.25 ? [local[0] >= 0 ? 1 : -1, 0.15, 0] : [0, 1, 0];
    const normal = new THREE.Vector3(n[0], n[1], n[2]).normalize();
    const p = new THREE.Vector3(local[0], local[1], local[2]).addScaledVector(normal, 0.07);
    const radius = size * (0.75 + Math.random() * 0.55);
    const orient = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
    const spin = Math.random() * Math.PI * 2;

    const scorch = new THREE.Mesh(new THREE.CircleGeometry(radius * 1.7, 8), scorchMat);
    scorch.position.copy(p).addScaledVector(normal, 0.001);
    scorch.quaternion.copy(orient);
    scorch.rotateZ(spin);
    scorch.scale.set(1, 0.8 + Math.random() * 0.5, 1);
    scorch.renderOrder = 2;
    scorch.userData = meta;
    holes.add(scorch);

    const hole = new THREE.Mesh(new THREE.CircleGeometry(radius, 7), holeMat);
    hole.position.copy(p).addScaledVector(normal, 0.006);
    hole.quaternion.copy(orient);
    hole.rotateZ(spin);
    hole.scale.set(1, 1 + Math.random() * 0.4, 1);
    hole.renderOrder = 4;
    hole.userData = meta;
    holes.add(hole);

    const rim = new THREE.Mesh(new THREE.RingGeometry(radius * 0.95, radius * 1.35, 7), rimMat);
    rim.position.copy(p).addScaledVector(normal, 0.004);
    rim.quaternion.copy(orient);
    rim.rotateZ(spin);
    rim.renderOrder = 3;
    rim.userData = meta;
    holes.add(rim);
  };

  const applySystems = (sys: Systems) => {
    wingMeshes.L.visible = sys.wingL < 3;
    wingMeshes.R.visible = sys.wingR < 3;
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
  };

  const resetDamage = () => {
    wingMeshes.L.visible = true;
    wingMeshes.R.visible = true;
    for (const f of fins) f.visible = true;
    prop.visible = true;
    for (const gl of glows) gl.visible = true;
    for (const child of [...holes.children]) {
      const mesh = child as THREE.Mesh;
      mesh.geometry?.dispose();
    }
    holes.clear();
  };

  g.scale.setScalar(m.scale);
  return {
    group: g,
    prop,
    glows,
    navLights,
    jet: isJet,
    holes,
    wingL: wingMeshes.L,
    wingR: wingMeshes.R,
    addHole,
    applySystems,
    resetDamage,
  };
}

function spanFor(style: WingStyle): number {
  switch (style) {
    case 'elliptical':
      return 5.35;
    case 'gull':
      return 5.6;
    case 'swept':
      return 5.1;
    default:
      return 5.45;
  }
}

function addMarkings(
  g: THREE.Group,
  spec: PlaneSpec,
  wing: WingStyle,
  surfaceY: (style: WingStyle, x: number) => number,
  add: (geo: THREE.BufferGeometry, mat: THREE.Material) => THREE.Mesh,
  circle: (r: number, color: string) => THREE.Mesh,
  star: (o: number, i: number) => THREE.Shape,
  scale: number,
) {
  const decal = spec.model.decal;
  if (decal === 'none') return;
  const wingY = spec.model.kind === 'jet' ? -0.12 : -0.2;
  const decalY = (x: number) => wingY + surfaceY(wing, x) + 0.09;

  if (decal === 'stripes') {
    // Invasion-style bands around the rear fuselage
    for (let i = 0; i < 3; i++) {
      const geo = new THREE.CylinderGeometry(0.84, 0.84, 0.3, 14, 1, true);
      geo.rotateX(Math.PI / 2);
      const band = add(geo, new THREE.MeshBasicMaterial({ color: 0xf1f2ee, side: THREE.DoubleSide }));
      band.position.z = 1.45 + i * 0.42;
    }
    for (const side of [-1, 1]) {
      for (let i = 0; i < 2; i++) {
        const band = add(new THREE.BoxGeometry(0.3, 0.035, 1.55), new THREE.MeshBasicMaterial({ color: 0xf1f2ee }));
        band.position.set(side * (2.05 + i * 0.42), decalY(2.3), 0.05);
      }
    }
  }

  if (decal === 'raf' || decal === 'hinomaru') {
    const raf = decal === 'raf';
    const radii = raf ? [0.55, 0.36, 0.18] : [0.55, 0.36];
    const colors = raf ? ['#1b3f8f', '#e9e7df', '#c33a3a'] : ['#ece9df', '#b23a2c'];
    for (const side of [-1, 1]) {
      const x = side * 3.05;
      radii.forEach((r, i) => {
        const c = circle(r, colors[i]);
        c.position.set(x, decalY(3.05) + i * 0.004, -0.1);
        g.add(c);
      });
      // Fuselage roundel
      radii.forEach((r, i) => {
        const c = circle(r * 0.7, colors[i]);
        c.rotation.set(0, side * (Math.PI / 2), 0);
        c.position.set(side * 0.795, 0.32, 0.9);
        g.add(c);
      });
    }
  }

  if (decal === 'star') {
    const geo = new THREE.ShapeGeometry(star(0.6, 0.24));
    const mat = new THREE.MeshBasicMaterial({ color: 0xc33a3a, side: THREE.DoubleSide });
    for (const side of [-1, 1]) {
      const wingStar = add(geo, mat);
      wingStar.rotation.set(-Math.PI / 2, 0, 0);
      wingStar.position.set(side * 3.0, decalY(3.0), 0.1);
      const sideStar = add(geo, mat);
      sideStar.rotation.set(0, side * (Math.PI / 2), 0);
      sideStar.position.set(side * 0.79, 0.2, 1.5);
      sideStar.scale.setScalar(0.8);
    }
  }
  void scale;
}

// ---------------------------------------------------------------- name tags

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
