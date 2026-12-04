import * as THREE from 'three';

interface Ribbon {
  key: string;
  geo: THREE.BufferGeometry;
  mesh: THREE.Mesh;
  pos: Float32Array;
  dir: Float32Array;
  col: Float32Array;
  age: Float32Array;
  life: Float32Array;
  width: Float32Array;
  alpha: Float32Array;
  count: number;
  cap: number;
  lastEmit: number;
  lastUpdate: number;
}

/**
 * Continuous triangle-strip smoke ribbons. Unlike a string of sprites, the
 * mesh stays connected at any speed, so a missile or a burning engine leaves a
 * razor-sharp trail instead of a line of pearls.
 */
export class SmokeRibbons {
  private ribbons = new Map<string, Ribbon>();
  private material: THREE.ShaderMaterial;
  private scene: THREE.Scene;

  constructor(scene: THREE.Scene, map: THREE.Texture) {
    this.scene = scene;
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: map },
        uTime: { value: 0 },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        attribute float aAlpha;
        attribute vec3 aColor;
        varying vec2 vUv;
        varying float vAlpha;
        varying vec3 vColor;
        void main() {
          vUv = uv;
          vAlpha = aAlpha;
          vColor = aColor;
          gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        uniform float uTime;
        varying vec2 vUv;
        varying float vAlpha;
        varying vec3 vColor;
        void main() {
          vec4 t = texture2D(uMap, vec2(vUv.x, vUv.y + uTime * 0.35));
          float a = t.a * vAlpha;
          a *= smoothstep(0.0, 0.26, vUv.x) * smoothstep(1.0, 0.74, vUv.x);
          a = clamp(pow(a, 0.7) * 1.7, 0.0, 1.0);
          if (a < 0.008) discard;
          gl_FragColor = vec4(vColor * (0.86 + 0.3 * t.rgb), a);
        }
      `,
    });
  }

  emit(
    key: string,
    pos: THREE.Vector3,
    dir: THREE.Vector3,
    width: number,
    alpha: number,
    life: number,
    color: THREE.ColorRepresentation = 0x555a5e,
  ) {
    let r = this.ribbons.get(key);
    if (!r) {
      if (this.ribbons.size > 22) {
        let oldestKey = '';
        let oldestAt = Infinity;
        for (const [k, v] of this.ribbons) {
          if (v.lastEmit < oldestAt) {
            oldestAt = v.lastEmit;
            oldestKey = k;
          }
        }
        if (oldestKey) this.dispose(oldestKey);
      }
      r = this.create(key);
      this.ribbons.set(key, r);
    }
    const norm = dir.lengthSq() > 1e-4 ? dir.clone().normalize() : new THREE.Vector3(0, 0, -1);
    if (r.count >= r.cap) {
      r.pos.copyWithin(0, 3);
      r.dir.copyWithin(0, 3);
      r.col.copyWithin(0, 3);
      r.age.copyWithin(0, 1);
      r.life.copyWithin(0, 1);
      r.width.copyWithin(0, 1);
      r.alpha.copyWithin(0, 1);
      r.count = r.cap - 1;
    }
    const i = r.count;
    r.pos[i * 3] = pos.x;
    r.pos[i * 3 + 1] = pos.y;
    r.pos[i * 3 + 2] = pos.z;
    r.dir[i * 3] = norm.x;
    r.dir[i * 3 + 1] = norm.y;
    r.dir[i * 3 + 2] = norm.z;
    const c = new THREE.Color(color);
    r.col[i * 3] = c.r;
    r.col[i * 3 + 1] = c.g;
    r.col[i * 3 + 2] = c.b;
    r.age[i] = 0;
    r.life[i] = life;
    r.width[i] = width;
    r.alpha[i] = alpha * (0.72 + Math.random() * 0.4);
    r.count++;
    r.lastEmit = performance.now();
  }

  update(dt: number, camera: THREE.Camera, now: number) {
    this.material.uniforms.uTime.value = now * 0.001;
    for (const [key, r] of this.ribbons) {
      let drop = 0;
      while (drop < r.count && r.age[drop] > r.life[drop]) drop++;
      if (drop > 0) {
        r.pos.copyWithin(0, drop * 3);
        r.dir.copyWithin(0, drop * 3);
        r.col.copyWithin(0, drop * 3);
        r.age.copyWithin(0, drop);
        r.life.copyWithin(0, drop);
        r.width.copyWithin(0, drop);
        r.alpha.copyWithin(0, drop);
        r.count -= drop;
      }
      if (r.count === 0) {
        if (now - r.lastEmit > 1400) this.dispose(key);
        continue;
      }

      const posAttr = r.geo.getAttribute('position') as THREE.BufferAttribute;
      const uvAttr = r.geo.getAttribute('uv') as THREE.BufferAttribute;
      const colAttr = r.geo.getAttribute('aColor') as THREE.BufferAttribute;
      const alphaAttr = r.geo.getAttribute('aAlpha') as THREE.BufferAttribute;
      const pa = posAttr.array as Float32Array;
      const ua = uvAttr.array as Float32Array;
      const ca = colAttr.array as Float32Array;
      const aa = alphaAttr.array as Float32Array;

      let vRun = 0;
      let prevX = 0;
      let prevZ = 0;
      for (let i = 0; i < r.count; i++) {
        const o = i * 3;
        r.age[i] += dt;
        const px = r.pos[o];
        const py = r.pos[o + 1];
        const pz = r.pos[o + 2];
        if (i > 0) vRun += Math.min(4, Math.hypot(px - prevX, pz - prevZ) / 12);
        prevX = px;
        prevZ = pz;

        const t = Math.min(1, r.age[i] / r.life[i]);
        let dx = px - camera.position.x;
        let dy = py - camera.position.y;
        let dz = pz - camera.position.z;
        const dl = Math.max(0.001, Math.sqrt(dx * dx + dy * dy + dz * dz));
        dx /= dl;
        dy /= dl;
        dz /= dl;
        // Cross-section follows the trail itself, not the aircraft nose: a
        // ribbon viewed from directly behind would otherwise collapse.
        const j = i + 1 < r.count ? i + 1 : i - 1;
        let vx = r.pos[j * 3] - px;
        let vy = r.pos[j * 3 + 1] - py;
        let vz = r.pos[j * 3 + 2] - pz;
        const vl = Math.sqrt(vx * vx + vy * vy + vz * vz);
        if (vl > 0.001) {
          vx /= vl;
          vy /= vl;
          vz /= vl;
        } else {
          vx = r.dir[o];
          vy = r.dir[o + 1];
          vz = r.dir[o + 2];
        }
        let sx = vy * dz - vz * dy;
        let sy = vz * dx - vx * dz;
        let sz = vx * dy - vy * dx;
        let sl = Math.sqrt(sx * sx + sy * sy + sz * sz);
        if (sl < 0.22) {
          // Looking straight down the trail: fall back to the camera's up axis
          // so the ribbon stays face-on instead of collapsing to a sliver.
          const ux = camera.up.x;
          const uy = camera.up.y;
          const uz = camera.up.z;
          sx = vy * uz - vz * uy;
          sy = vz * ux - vx * uz;
          sz = vx * uy - vy * ux;
          sl = Math.max(0.0001, Math.sqrt(sx * sx + sy * sy + sz * sz));
        }
        const half = r.width[i] * (0.5 + t * 1.15) * 0.5;
        sx = (sx / sl) * half;
        sy = (sy / sl) * half;
        sz = (sz / sl) * half;

        const a = r.alpha[i] * Math.pow(1 - t, 1.5) * Math.min(1, r.age[i] * 12) * Math.min(1, Math.max(0, (dl - 14) / 42));
        const vi = i * 2;
        const v0 = vi * 3;
        pa[v0] = px + sx;
        pa[v0 + 1] = py + sy;
        pa[v0 + 2] = pz + sz;
        pa[v0 + 3] = px - sx;
        pa[v0 + 4] = py - sy;
        pa[v0 + 5] = pz - sz;
        ua[vi * 2] = 0;
        ua[vi * 2 + 1] = vRun;
        ua[vi * 2 + 2] = 1;
        ua[vi * 2 + 3] = vRun;
        for (let k = 0; k < 3; k++) {
          ca[v0 + k] = r.col[o + k];
          ca[v0 + 3 + k] = r.col[o + k];
        }
        aa[vi] = a;
        aa[vi + 1] = a;
      }
      r.geo.setDrawRange(0, Math.max(0, (r.count - 1) * 6));
      const idx = r.geo.getIndex() as THREE.BufferAttribute;
      const ia = idx.array as Uint16Array;
      let ii = 0;
      for (let i = 0; i < r.count - 1; i++) {
        const a = i * 2;
        ia[ii++] = a;
        ia[ii++] = a + 1;
        ia[ii++] = a + 2;
        ia[ii++] = a + 2;
        ia[ii++] = a + 1;
        ia[ii++] = a + 3;
      }
      idx.needsUpdate = true;
      posAttr.needsUpdate = true;
      uvAttr.needsUpdate = true;
      colAttr.needsUpdate = true;
      alphaAttr.needsUpdate = true;
      r.lastUpdate = now;
    }
  }

  clear() {
    for (const key of [...this.ribbons.keys()]) this.dispose(key);
  }

  private create(key: string): Ribbon {
    const cap = 44;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(cap * 2 * 3), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(cap * 2 * 2), 2));
    geo.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array(cap * 2 * 3), 3));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(new Float32Array(cap * 2), 1));
    geo.setIndex(new THREE.BufferAttribute(new Uint16Array(cap * 6), 1));
    geo.setDrawRange(0, 0);
    const mesh = new THREE.Mesh(geo, this.material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 2;
    this.scene.add(mesh);
    return {
      key,
      geo,
      mesh,
      pos: new Float32Array(cap * 3),
      dir: new Float32Array(cap * 3),
      col: new Float32Array(cap * 3),
      age: new Float32Array(cap),
      life: new Float32Array(cap),
      width: new Float32Array(cap),
      alpha: new Float32Array(cap),
      count: 0,
      cap,
      lastEmit: performance.now(),
      lastUpdate: performance.now(),
    };
  }

  private dispose(key: string) {
    const r = this.ribbons.get(key);
    if (!r) return;
    this.scene.remove(r.mesh);
    r.geo.dispose();
    this.ribbons.delete(key);
  }
}
