import * as THREE from 'three';

/**
 * Pooled velocity-stretched billboards. Every spark, shrapnel glint and molten
 * fragment is a quad stretched along its own velocity, so it reads as a hot
 * needle instead of a floating dot. One instanced draw call for the lot.
 */
export class SparkField {
  readonly mesh: THREE.Mesh;
  private geo: THREE.InstancedBufferGeometry;
  private pos: Float32Array;
  private vel: Float32Array;
  private col: Float32Array;
  private size: Float32Array;
  private len: Float32Array;
  private alpha: Float32Array;
  private life: Float32Array;
  private maxLife: Float32Array;
  private drag: Float32Array;
  private gravity: Float32Array;
  private count = 0;
  private cursor = 0;
  private cap: number;

  constructor(scene: THREE.Scene, max: number) {
    this.cap = max;
    this.pos = new Float32Array(max * 3);
    this.vel = new Float32Array(max * 3);
    this.col = new Float32Array(max * 3);
    this.size = new Float32Array(max);
    this.len = new Float32Array(max);
    this.alpha = new Float32Array(max);
    this.life = new Float32Array(max);
    this.maxLife = new Float32Array(max);
    this.drag = new Float32Array(max);
    this.gravity = new Float32Array(max);

    const base = new THREE.PlaneGeometry(1, 1);
    this.geo = new THREE.InstancedBufferGeometry();
    this.geo.index = base.index;
    this.geo.setAttribute('position', base.getAttribute('position'));
    this.geo.setAttribute('uv', base.getAttribute('uv'));
    this.geo.setAttribute('aPos', new THREE.InstancedBufferAttribute(this.pos, 3));
    this.geo.setAttribute('aVel', new THREE.InstancedBufferAttribute(this.vel, 3));
    this.geo.setAttribute('aColor', new THREE.InstancedBufferAttribute(this.col, 3));
    this.geo.setAttribute('aSize', new THREE.InstancedBufferAttribute(this.size, 1));
    this.geo.setAttribute('aLen', new THREE.InstancedBufferAttribute(this.len, 1));
    this.geo.setAttribute('aAlpha', new THREE.InstancedBufferAttribute(this.alpha, 1));
    this.geo.instanceCount = 0;

    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute vec3 aPos;
        attribute vec3 aVel;
        attribute vec3 aColor;
        attribute float aSize;
        attribute float aLen;
        attribute float aAlpha;
        varying vec2 vUv;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vUv = uv;
          vColor = aColor;
          vAlpha = aAlpha;
          vec3 dir = normalize(aVel + vec3(0.0001));
          vec3 toCam = normalize(cameraPosition - aPos);
          vec3 side = cross(dir, toCam);
          float sl = length(side);
          side = sl > 0.0001 ? side / sl : vec3(1.0, 0.0, 0.0);
          vec3 world = aPos + side * position.x * aSize + dir * position.y * aLen;
          gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          // Needle: hot white core, sharp taper at both ends.
          float across = abs(vUv.y - 0.5) * 2.0;
          float along = vUv.x;
          float a = smoothstep(1.0, 0.1, across);
          a *= smoothstep(0.0, 0.14, along) * smoothstep(1.0, 0.8, along);
          a *= a;
          gl_FragColor = vec4(vColor, a * vAlpha);
        }
      `,
    });

    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    scene.add(this.mesh);
  }

  spawn(
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    life: number,
    width: number,
    length: number,
    color: THREE.ColorRepresentation,
    drag = 1.2,
    gravity = 9,
  ) {
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % this.cap;
    if (this.count < this.cap) this.count++;
    const o = i * 3;
    this.pos[o] = pos.x;
    this.pos[o + 1] = pos.y;
    this.pos[o + 2] = pos.z;
    this.vel[o] = vel.x;
    this.vel[o + 1] = vel.y;
    this.vel[o + 2] = vel.z;
    const c = new THREE.Color(color);
    this.col[o] = c.r;
    this.col[o + 1] = c.g;
    this.col[o + 2] = c.b;
    this.size[i] = width;
    this.len[i] = length;
    this.alpha[i] = 1;
    this.life[i] = life;
    this.maxLife[i] = life;
    this.drag[i] = drag;
    this.gravity[i] = gravity;
  }

  update(dt: number) {
    for (let i = this.count - 1; i >= 0; i--) {
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        this.count--;
        if (i < this.count) this.copy(this.count, i);
        // The slot at count is now outside the live range; the ring cursor may
        // still point there, but spawn always overwrites on write.
        continue;
      }
      const o = i * 3;
      const decay = Math.exp(-this.drag[i] * dt);
      this.vel[o] *= decay;
      this.vel[o + 1] = this.vel[o + 1] * decay - this.gravity[i] * dt;
      this.vel[o + 2] *= decay;
      this.pos[o] += this.vel[o] * dt;
      this.pos[o + 1] += this.vel[o + 1] * dt;
      this.pos[o + 2] += this.vel[o + 2] * dt;
      const t = this.life[i] / this.maxLife[i];
      this.alpha[i] = t * t;
    }
    // Compacted slots may have left the ring cursor stale; keep it inside the
    // live range so new sparks reuse dead slots first.
    if (this.cursor >= this.count) this.cursor = 0;

    (this.geo.getAttribute('aPos') as THREE.InstancedBufferAttribute).needsUpdate = true;
    (this.geo.getAttribute('aVel') as THREE.InstancedBufferAttribute).needsUpdate = true;
    (this.geo.getAttribute('aColor') as THREE.InstancedBufferAttribute).needsUpdate = true;
    (this.geo.getAttribute('aSize') as THREE.InstancedBufferAttribute).needsUpdate = true;
    (this.geo.getAttribute('aLen') as THREE.InstancedBufferAttribute).needsUpdate = true;
    (this.geo.getAttribute('aAlpha') as THREE.InstancedBufferAttribute).needsUpdate = true;
    this.geo.instanceCount = this.count;
  }

  private copy(from: number, to: number) {
    const f = from * 3;
    const t = to * 3;
    for (let k = 0; k < 3; k++) {
      this.pos[t + k] = this.pos[f + k];
      this.vel[t + k] = this.vel[f + k];
      this.col[t + k] = this.col[f + k];
    }
    this.size[to] = this.size[from];
    this.len[to] = this.len[from];
    this.alpha[to] = this.alpha[from];
    this.life[to] = this.life[from];
    this.maxLife[to] = this.maxLife[from];
    this.drag[to] = this.drag[from];
    this.gravity[to] = this.gravity[from];
  }

  clear() {
    this.count = 0;
    this.cursor = 0;
    this.geo.instanceCount = 0;
  }
}
