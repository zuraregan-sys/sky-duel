import * as THREE from 'three';
import { LANDMARKS } from '../../shared/terrain';

function makeSky(): THREE.Mesh {
  const geo = new THREE.SphereGeometry(11000, 32, 20);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      top: { value: new THREE.Color('#1b52ab') },
      mid: { value: new THREE.Color('#6ea9e4') },
      horizon: { value: new THREE.Color('#d3e8f7') },
      bottom: { value: new THREE.Color('#7fa8c6') },
      sunDir: { value: new THREE.Vector3(0.55, 0.62, -0.55).normalize() },
      sunColor: { value: new THREE.Color('#fff1cf') },
    },
    vertexShader: /* glsl */ `
      varying vec3 vPos;
      void main() {
        vPos = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vPos;
      uniform vec3 top;
      uniform vec3 mid;
      uniform vec3 horizon;
      uniform vec3 bottom;
      uniform vec3 sunDir;
      uniform vec3 sunColor;
      void main() {
        vec3 dir = normalize(vPos);
        float h = dir.y;
        vec3 c = mix(horizon, mid, smoothstep(0.0, 0.17, h));
        c = mix(c, top, smoothstep(0.12, 0.52, h));
        c = mix(bottom, c, smoothstep(-0.18, 0.012, h));
        float sun = max(dot(dir, sunDir), 0.0);
        c += sunColor * pow(sun, 260.0) * 0.9;
        c += sunColor * pow(sun, 7.0) * 0.09;
        // Break up 8-bit gradient banding without a noise texture.
        float dither = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
        c += (dither - 0.5) / 220.0;
        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  return new THREE.Mesh(geo, mat);
}

/** Tileable fBm texture used by the water shader. One channel is enough. */
function makeWaterNoise(): THREE.DataTexture {
  const size = 256;
  const data = new Uint8Array(size * size * 4);
  const smooth = (t: number) => t * t * (3 - 2 * t);
  const hash = (x: number, y: number, seed: number) => {
    const v = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453123;
    return v - Math.floor(v);
  };
  const sample = (x: number, y: number, cells: number, seed: number) => {
    const fx = x * cells;
    const fy = y * cells;
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const tx = smooth(fx - x0);
    const ty = smooth(fy - y0);
    const wrap = (n: number) => ((n % cells) + cells) % cells;
    const a = hash(wrap(x0), wrap(y0), seed);
    const b = hash(wrap(x0 + 1), wrap(y0), seed);
    const c = hash(wrap(x0), wrap(y0 + 1), seed);
    const d = hash(wrap(x0 + 1), wrap(y0 + 1), seed);
    return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      let n = 0;
      let amp = 0.5;
      let cells = 4;
      for (let o = 0; o < 4; o++) {
        n += sample(u, v, cells, o * 13.7) * amp;
        amp *= 0.5;
        cells *= 2;
      }
      const value = Math.max(0, Math.min(255, Math.round(n * 255)));
      const i = (y * size + x) * 4;
      data[i] = value;
      data[i + 1] = value;
      data[i + 2] = value;
      data[i + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

function makeCloudTexture(): THREE.CanvasTexture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);
  for (let i = 0; i < 34; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = Math.pow(Math.random(), 0.65) * 74;
    const x = 128 + Math.cos(a) * r;
    const y = 128 + Math.sin(a) * r * 0.72;
    const rad = 34 + Math.random() * 58;
    const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
    g.addColorStop(0, 'rgba(255,255,255,0.5)');
    g.addColorStop(0.5, 'rgba(250,253,255,0.24)');
    g.addColorStop(1, 'rgba(245,250,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, rad, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeSunTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
  g.addColorStop(0, 'rgba(255,252,235,1)');
  g.addColorStop(0.12, 'rgba(255,244,200,0.95)');
  g.addColorStop(0.35, 'rgba(255,214,140,0.35)');
  g.addColorStop(1, 'rgba(255,200,120,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const FOG_COLOR = 0xcfe6f9;
const FOG_NEAR = 1050;
const FOG_FAR = 7200;

export class World {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera: THREE.PerspectiveCamera;
  sun: THREE.DirectionalLight;
  sunTarget = new THREE.Object3D();
  sky: THREE.Mesh;
  waterTex: THREE.DataTexture;
  waterMat: THREE.ShaderMaterial;
  clouds: THREE.InstancedMesh;
  time = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    this.camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.5, 16000);
    this.camera.position.set(0, 430, 60);

    this.scene.fog = new THREE.Fog(FOG_COLOR, FOG_NEAR, FOG_FAR);

    this.sky = makeSky();
    this.sky.frustumCulled = false;
    this.scene.add(this.sky);

    const hemi = new THREE.HemisphereLight(0xcfe8ff, 0x3d5d48, 1.45);
    this.scene.add(hemi);

    // Cool bounce from the opposite side separates the wings from the fuselage.
    const fill = new THREE.DirectionalLight(0x9ec8ff, 0.55);
    fill.position.set(-600, 380, -520);
    this.scene.add(fill);

    this.sun = new THREE.DirectionalLight(0xfff1d6, 2.95);
    this.sun.position.set(700, 900, 400);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.camera.near = 10;
    this.sun.shadow.camera.far = 2600;
    this.sun.shadow.camera.left = -95;
    this.sun.shadow.camera.right = 95;
    this.sun.shadow.camera.top = 95;
    this.sun.shadow.camera.bottom = -95;
    this.sun.shadow.bias = -0.00035;
    this.sun.shadow.normalBias = 0.55;
    this.sun.shadow.camera.updateProjectionMatrix();
    this.scene.add(this.sun);
    this.scene.add(this.sunTarget);
    this.sun.target = this.sunTarget;

    this.waterTex = makeWaterNoise();
    const deep = new THREE.Color('#0a3147');
    const crest = new THREE.Color('#286e84');
    const skyReflect = new THREE.Color('#6d9fc4');
    this.waterMat = new THREE.ShaderMaterial({
      uniforms: {
        uNoise: { value: this.waterTex },
        uTime: { value: 0 },
        uDeep: { value: deep },
        uCrest: { value: crest },
        uSky: { value: skyReflect },
        uHorizon: { value: new THREE.Color('#cfe6f9') },
        uSunColor: { value: new THREE.Color('#fff0cf') },
        uSunDir: { value: new THREE.Vector3(0.55, 0.62, -0.55).normalize() },
        uFogColor: { value: new THREE.Color(FOG_COLOR) },
        uFogNear: { value: FOG_NEAR },
        uFogFar: { value: FOG_FAR },
      },
      vertexShader: /* glsl */ `
        uniform float uTime;
        varying vec3 vWorld;
        void main() {
          vec4 world = modelMatrix * vec4(position, 1.0);
          vWorld = world.xyz;
          gl_Position = projectionMatrix * viewMatrix * world;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uNoise;
        uniform float uTime;
        uniform vec3 uDeep;
        uniform vec3 uCrest;
        uniform vec3 uSky;
        uniform vec3 uHorizon;
        uniform vec3 uSunColor;
        uniform vec3 uSunDir;
        uniform vec3 uFogColor;
        uniform float uFogNear;
        uniform float uFogFar;
        varying vec3 vWorld;

        mat2 rot(float a) {
          float c = cos(a);
          float s = sin(a);
          return mat2(c, -s, s, c);
        }

        // Two counter-scrolling octaves at different world scales hide tiling.
        float waterHeight(vec2 p) {
          vec2 w1 = texture2D(uNoise, p * 0.00042 + vec2(uTime * 0.0007, 0.0)).rg - 0.5;
          vec2 w2 = texture2D(uNoise, p * 0.00061 + vec2(0.0, -uTime * 0.0005)).rg - 0.5;
          vec2 warped = p + (w1 + w2) * 210.0;
          vec2 uv1 = rot(0.36) * warped * 0.013 + vec2(uTime * 0.011, uTime * 0.007);
          vec2 uv2 = rot(2.15) * warped * 0.027 + vec2(-uTime * 0.009, uTime * 0.015);
          vec2 uv3 = rot(4.05) * warped * 0.0055 + vec2(uTime * 0.004, -uTime * 0.003);
          float a = texture2D(uNoise, uv1).r;
          float b = texture2D(uNoise, uv2).r;
          float c = texture2D(uNoise, uv3).r;
          return a * 0.46 + b * 0.34 + c * 0.20;
        }

        void main() {
          vec2 p = vWorld.xz;
          float e = 2.6;
          float hC = waterHeight(p);
          float hX = waterHeight(p + vec2(e, 0.0));
          float hZ = waterHeight(p + vec2(0.0, e));
          float dist = distance(cameraPosition, vWorld);
          // Wave detail fades out before it aliases into a sparkling mess.
          float detail = 1.0 - smoothstep(200.0, 2200.0, dist);
          vec3 N = normalize(vec3((hC - hX) * 3.2 * detail, 1.0, (hC - hZ) * 3.2 * detail));

          vec3 V = normalize(cameraPosition - vWorld);
          float fres = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 5.0);
          fres = mix(0.02, 0.48, fres);

          vec3 R = reflect(-V, N);
          vec3 reflected = mix(uHorizon, uSky, pow(clamp(R.y, 0.0, 1.0), 0.8));
          vec3 col = mix(uDeep, uCrest, smoothstep(0.32, 0.82, hC));
          col = mix(col, reflected, fres);

          float spec = pow(max(dot(R, uSunDir), 0.0), 240.0);
          col += uSunColor * spec * 0.28;
          float foam = smoothstep(0.88, 0.97, hC) * 0.05;
          col = mix(col, vec3(0.8, 0.89, 0.94), foam);

          float fog = smoothstep(uFogNear, uFogFar, dist);
          col = mix(col, uFogColor, fog);

          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
      side: THREE.DoubleSide,
    });
    const water = new THREE.Mesh(new THREE.PlaneGeometry(60000, 60000, 1, 1), this.waterMat);
    water.rotation.x = -Math.PI / 2;
    water.receiveShadow = false;
    this.scene.add(water);

    const sunSprite = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: makeSunTexture(), transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending }),
    );
    sunSprite.position.set(5200, 5600, -4600);
    sunSprite.scale.set(2600, 2600, 1);
    this.scene.add(sunSprite);

    this.buildIslands();
    this.clouds = this.buildClouds();
    this.scene.add(this.clouds);

    window.addEventListener('resize', () => this.resize());
  }

  private buildIslands() {
    const greens = new THREE.MeshStandardMaterial({ color: 0x6f9159, roughness: 0.9, flatShading: true, emissive: 0x1c2a16, emissiveIntensity: 0.65 });
    const sand = new THREE.MeshStandardMaterial({ color: 0xe2d0a4, roughness: 0.95, flatShading: true, emissive: 0x2c2519, emissiveIntensity: 0.7 });
    const rock = new THREE.MeshStandardMaterial({ color: 0x7d827c, roughness: 0.92, flatShading: true, emissive: 0x1d2020, emissiveIntensity: 0.55 });
    const snow = new THREE.MeshStandardMaterial({ color: 0xe8eef2, roughness: 0.8, flatShading: true, emissive: 0x30383d, emissiveIntensity: 0.45 });
    for (const land of LANDMARKS) {
      const group = new THREE.Group();
      const base = land.radius;
      const height = land.height;
      if (land.kind === 'island') {
        const shore = new THREE.Mesh(new THREE.ConeGeometry(base, height * 0.34, 9), sand);
        shore.position.y = height * 0.13;
        shore.rotation.y = land.x * 0.001;
        shore.receiveShadow = true;
        group.add(shore);
        const hill = new THREE.Mesh(new THREE.ConeGeometry(base * 0.78, height, 9), greens);
        hill.position.y = height * 0.42;
        hill.rotation.y = land.z * 0.001;
        hill.castShadow = true;
        hill.receiveShadow = true;
        group.add(hill);
        for (let i = 0; i < 4; i++) {
          const r = new THREE.Mesh(new THREE.DodecahedronGeometry(base * (0.05 + Math.random() * 0.08), 0), rock);
          const a = Math.random() * Math.PI * 2;
          const d = base * (0.45 + Math.random() * 0.5);
          r.position.set(Math.cos(a) * d, height * 0.12, Math.sin(a) * d);
          r.scale.y = 0.6 + Math.random();
          r.castShadow = true;
          r.receiveShadow = true;
          group.add(r);
        }
      } else {
        // Layered mountain: rocky core, green lower skirt, snow cap.
        const core = new THREE.Mesh(new THREE.ConeGeometry(base, height, 14), rock);
        core.position.y = height / 2;
        core.rotation.y = land.x * 0.002;
        core.castShadow = true;
        core.receiveShadow = true;
        group.add(core);
        const skirt = new THREE.Mesh(new THREE.ConeGeometry(base * 1.02, height * 0.3, 14), greens);
        skirt.position.y = height * 0.15;
        skirt.rotation.y = land.z * 0.002;
        skirt.castShadow = true;
        skirt.receiveShadow = true;
        group.add(skirt);
        const cap = new THREE.Mesh(new THREE.ConeGeometry(base * 0.34, height * 0.3, 12), snow);
        cap.position.y = height * 0.85;
        cap.rotation.y = land.x * 0.003;
        cap.castShadow = true;
        group.add(cap);
        for (let i = 0; i < 7; i++) {
          const r = new THREE.Mesh(new THREE.DodecahedronGeometry(base * (0.08 + Math.random() * 0.16), 0), rock);
          const a = Math.random() * Math.PI * 2;
          const d = base * (0.5 + Math.random() * 0.42);
          r.position.set(Math.cos(a) * d, height * (0.08 + Math.random() * 0.12), Math.sin(a) * d);
          r.scale.y = 0.7 + Math.random() * 1.2;
          r.castShadow = true;
          r.receiveShadow = true;
          group.add(r);
        }
      }
      group.position.set(land.x, 0, land.z);
      this.scene.add(group);
    }
  }

  /**
   * Billboarded soft puffs in one instanced draw call. Cheap stand-in for
   * volumetrics: soft alpha, layered depth and distance/height shading.
   */
  private buildClouds(): THREE.InstancedMesh {
    const geo = new THREE.PlaneGeometry(1, 1);
    const clusters = 66;
    const puffsPer = 11;
    const count = clusters * puffsPer;
    const seeds = new Float32Array(count);
    const inst = new THREE.InstancedMesh(geo, new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      uniforms: {
        uTex: { value: makeCloudTexture() },
        uShade: { value: new THREE.Color('#ccdae5') },
        uFogColor: { value: new THREE.Color(FOG_COLOR) },
        uFogNear: { value: FOG_NEAR * 0.7 },
        uFogFar: { value: FOG_FAR },
        uSunDir: { value: new THREE.Vector3(0.55, 0.62, -0.55).normalize() },
      },
      vertexShader: /* glsl */ `
        attribute float aSeed;
        uniform vec3 uFogColor;
        varying vec2 vUv;
        varying float vSeed;
        varying float vFog;
        varying float vDist;
        void main() {
          vec4 center = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          vec4 mvCenter = modelViewMatrix * center;
          float sx = length(instanceMatrix[0].xyz);
          float sy = length(instanceMatrix[1].xyz);
          float ang = aSeed * 6.2831853;
          float c = cos(ang);
          float s = sin(ang);
          vec2 p = vec2(position.x * c - position.y * s, position.x * s + position.y * c);
          mvCenter.xy += p * vec2(sx, sy);
          vUv = position.xy + 0.5;
          vSeed = aSeed;
          vDist = length(mvCenter.xyz);
          vFog = smoothstep(2200.0, 7000.0, vDist);
          gl_Position = projectionMatrix * mvCenter;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uTex;
        uniform vec3 uShade;
        uniform vec3 uSunDir;
        varying vec2 vUv;
        varying float vSeed;
        varying float vFog;
        varying float vDist;
        void main() {
          vec4 tex = texture2D(uTex, vUv);
          float a = tex.a;
          if (a < 0.01) discard;
          float upper = smoothstep(0.08, 0.95, vUv.y);
          vec3 col = mix(uShade, vec3(1.0), upper * 0.85 + 0.15);
          float sun = max(dot(normalize(vec3(vUv - 0.5, 0.55)), uSunDir), 0.0);
          col += vec3(1.0, 0.92, 0.8) * sun * 0.18 * (0.6 + vSeed * 0.4);
          vec3 fogC = vec3(0.81, 0.9, 0.976);
          col = mix(col, fogC, vFog * 0.9);
          a *= 1.0 - vFog * 0.85;
          a *= smoothstep(45.0, 240.0, vDist);
          gl_FragColor = vec4(col, a);
        }
      `,
    }), count);
    inst.frustumCulled = false;
    inst.castShadow = false;
    inst.receiveShadow = false;
    inst.renderOrder = 2;
    const dummy = new THREE.Object3D();
    let i = 0;
    for (let c = 0; c < clusters; c++) {
      const a = Math.random() * Math.PI * 2;
      const r = 700 + Math.random() * 4800;
      const cx = Math.cos(a) * r;
      const cz = Math.sin(a) * r;
      const cy = 420 + Math.random() * 1500;
      const spread = 70 + Math.random() * 110;
      for (let p = 0; p < puffsPer; p++) {
        const size = spread * (0.8 + Math.random() * 0.55);
        dummy.position.set(
          cx + (Math.random() - 0.5) * spread * 2.1,
          cy + (Math.random() - 0.5) * spread * 0.75,
          cz + (Math.random() - 0.5) * spread * 2.1,
        );
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(size * (1.25 + Math.random() * 0.9), size * (0.45 + Math.random() * 0.22), 1);
        dummy.updateMatrix();
        inst.setMatrixAt(i, dummy.matrix);
        seeds[i] = Math.random();
        i++;
      }
    }
    inst.instanceMatrix.needsUpdate = true;
    geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 1));
    return inst;
  }

  resize() {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  }

  update(dt: number, focus: THREE.Vector3) {
    this.time += dt;
    this.sky.position.copy(this.camera.position);
    this.sunTarget.position.copy(focus);
    this.sun.position.set(focus.x + 700, focus.y + 900, focus.z + 420);
    this.sunTarget.updateMatrixWorld();
    this.waterMat.uniforms.uTime.value = this.time;
    this.clouds.rotation.y += dt * 0.0028;
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }
}
