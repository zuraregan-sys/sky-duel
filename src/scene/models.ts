import * as THREE from 'three';
import type { PlaneSpec } from '../../shared/planes';

export interface PlaneMesh {
  group: THREE.Group;
  prop: THREE.Object3D;
  glows: THREE.Mesh[];
  navLights: THREE.Mesh[];
}

function wingGeometry(span: number, rootChord: number, tipChord: number, sweep: number, thickness: number) {
  const shape = new THREE.Shape();
  shape.moveTo(0, rootChord * 0.5);
  shape.lineTo(span, tipChord * 0.5 - sweep);
  shape.lineTo(span, -tipChord * 0.5 - sweep);
  shape.lineTo(0, -rootChord * 0.5);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    bevelEnabled: false,
    curveSegments: 1,
    steps: 1,
  });
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, -thickness / 2, 0);
  geo.computeVertexNormals();
  return geo;
}

function bodyMaterial(color: string) {
  return new THREE.MeshStandardMaterial({
    color: new THREE.Color(color),
    metalness: 0.36,
    roughness: 0.48,
    flatShading: true,
  });
}

/**
 * Procedural low-poly fighter. Nose points toward -Z so it matches camera
 * convention and the shared quaternion helpers.
 */
export function createPlaneMesh(spec: PlaneSpec, accentOverride?: string): PlaneMesh {
  const g = new THREE.Group();
  const accent = accentOverride || spec.accent;
  const bodyMat = bodyMaterial(spec.body);
  const accentMat = bodyMaterial(accent);
  accentMat.emissive = new THREE.Color(accent);
  accentMat.emissiveIntensity = 0.18;
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x151b22, metalness: 0.5, roughness: 0.4, flatShading: true });
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0x0a2433,
    metalness: 0.85,
    roughness: 0.06,
    transparent: true,
    opacity: 0.82,
    envMapIntensity: 1.2,
  });

  const addMesh = (geo: THREE.BufferGeometry, mat: THREE.Material) => {
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = true;
    m.receiveShadow = true;
    g.add(m);
    return m;
  };

  // Fuselage
  const fuse = addMesh(new THREE.CapsuleGeometry(0.78, 5.9, 4, 12), bodyMat);
  fuse.rotation.x = Math.PI / 2;
  fuse.scale.set(1, 1, 0.92);

  // Nose cone + spinner
  const nose = addMesh(new THREE.ConeGeometry(0.78, 2.1, 12), bodyMat);
  nose.rotation.x = -Math.PI / 2;
  nose.position.z = -4.0;

  const spinner = addMesh(new THREE.ConeGeometry(0.34, 0.8, 10), accentMat);
  spinner.rotation.x = -Math.PI / 2;
  spinner.position.z = -5.0;

  // Wings
  const wing = wingGeometry(5.5, 2.9, 1.05, 2.05, 0.24);
  const wingR = addMesh(wing, bodyMat);
  wingR.position.set(0.5, -0.18, -0.2);
  const wingL = addMesh(wing, bodyMat);
  wingL.position.set(-0.5, -0.18, -0.2);
  wingL.scale.x = -1;

  // Wing stripes
  const stripeGeo = new THREE.BoxGeometry(2.4, 0.06, 0.42);
  const stripeR = addMesh(stripeGeo, accentMat);
  stripeR.position.set(2.6, 0.05, 0.55);
  stripeR.rotation.y = -0.22;
  const stripeL = addMesh(stripeGeo, accentMat);
  stripeL.position.set(-2.6, 0.05, 0.55);
  stripeL.rotation.y = 0.22;

  // Tail stabilisers
  const stab = wingGeometry(2.3, 1.5, 0.62, 0.62, 0.16);
  const stabR = addMesh(stab, bodyMat);
  stabR.position.set(0.2, 0.05, 3.05);
  const stabL = addMesh(stab, bodyMat);
  stabL.position.set(-0.2, 0.05, 3.05);
  stabL.scale.x = -1;

  // Vertical fin
  const finGeo = wingGeometry(1.75, 1.9, 0.75, 0.85, 0.16);
  finGeo.rotateZ(Math.PI / 2);
  const fin = addMesh(finGeo, bodyMat);
  fin.position.set(0, 0.55, 3.0);

  // Cockpit
  const canopy = addMesh(new THREE.SphereGeometry(0.62, 12, 8), glassMat);
  canopy.scale.set(0.78, 0.62, 1.9);
  canopy.position.set(0, 0.6, -1.0);

  // Engine block + exhaust glow
  const engine = addMesh(new THREE.CylinderGeometry(0.5, 0.62, 1.2, 10), darkMat);
  engine.rotation.x = Math.PI / 2;
  engine.position.z = 3.35;

  const glows: THREE.Mesh[] = [];
  for (const x of [-0.32, 0.32]) {
    const glow = new THREE.Mesh(
      new THREE.SphereGeometry(0.26, 8, 8),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(accent), transparent: true, opacity: 0.9 }),
    );
    glow.position.set(x, 0, 3.85);
    g.add(glow);
    glows.push(glow);
  }

  // Navigation lights (red port / green starboard)
  const navLights: THREE.Mesh[] = [];
  for (const [x, color] of [
    [-5.45, 0xff3b3b],
    [5.45, 0x3bff7a],
  ] as const) {
    const light = new THREE.Mesh(
      new THREE.SphereGeometry(0.16, 6, 6),
      new THREE.MeshBasicMaterial({ color }),
    );
    light.position.set(x, 0.02, 0.55);
    g.add(light);
    navLights.push(light);
  }

  // Propeller
  const prop = new THREE.Group();
  const bladeGeo = new THREE.BoxGeometry(0.13, 2.5, 0.07);
  for (let i = 0; i < 3; i++) {
    const blade = new THREE.Mesh(bladeGeo, darkMat);
    blade.rotation.z = (i * Math.PI) / 3;
    blade.position.y = 0;
    prop.add(blade);
  }
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.24, 8), accentMat);
  hub.rotation.x = Math.PI / 2;
  prop.add(hub);
  const disc = new THREE.Mesh(
    new THREE.CircleGeometry(1.3, 20),
    new THREE.MeshBasicMaterial({ color: 0xdfefff, transparent: true, opacity: 0.1, side: THREE.DoubleSide, depthWrite: false }),
  );
  prop.add(disc);
  prop.position.z = -5.15;
  g.add(prop);

  g.scale.setScalar(spec.scale);
  return { group: g, prop, glows, navLights };
}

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
    // Shrink with range and get out of the way in a close dogfight.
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
    // Health bar
    const bw = 240;
    c.fillStyle = 'rgba(0,0,0,0.5)';
    c.fillRect(w / 2 - bw / 2, 86, bw, 10);
    c.fillStyle = hpPct > 0.55 ? '#5ee0ff' : hpPct > 0.25 ? '#ffd166' : '#ff5252';
    c.fillRect(w / 2 - bw / 2, 86, bw * Math.max(0, Math.min(1, hpPct)), 10);
    this.texture.needsUpdate = true;
  }
}

export function createCrosshairTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.strokeStyle = 'rgba(94,224,255,0.9)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(64, 64, 26, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(64, 18);
  ctx.lineTo(64, 44);
  ctx.moveTo(64, 84);
  ctx.lineTo(64, 110);
  ctx.moveTo(18, 64);
  ctx.lineTo(44, 64);
  ctx.moveTo(84, 64);
  ctx.lineTo(110, 64);
  ctx.stroke();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
