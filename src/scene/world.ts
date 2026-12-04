import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { LANDMARKS, coastlineRadius, landHeightAt, type Landmass } from '../../shared/terrain';
import type { WeatherKind } from '../../shared/protocol';
import { makeSkyEnvironment } from './environment';

interface TreeSpec {
  x: number;
  y: number;
  z: number;
  h: number;
  r: number;
  conifer: boolean;
  tint: THREE.Color;
}

function hash2(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function valueNoise(x: number, y: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi);
  const b = hash2(xi + 1, yi);
  const c = hash2(xi, yi + 1);
  const d = hash2(xi + 1, yi + 1);
  return a * (1 - u) * (1 - v) + b * u * (1 - v) + c * (1 - u) * v + d * u * v;
}

function fbm2(x: number, y: number): number {
  let n = 0;
  let amp = 0.55;
  let f = 1;
  for (let i = 0; i < 3; i++) {
    n += valueNoise(x * f, y * f) * amp;
    f *= 2.03;
    amp *= 0.5;
  }
  return n;
}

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
        float sunDot = max(dot(dir, sunDir), 0.0);
        // Warm haze banks up toward the sun and thickens at the horizon.
        vec3 haze = mix(horizon, sunColor, pow(sunDot, 3.0) * 0.5);
        vec3 c = mix(haze, mid, smoothstep(0.0, 0.17, h));
        c = mix(c, top, smoothstep(0.12, 0.52, h));
        c = mix(bottom, c, smoothstep(-0.18, 0.012, h));
        c = mix(c, horizon, exp(-abs(h) * 9.0) * 0.2);
        c += sunColor * pow(sunDot, 260.0) * 0.9;
        c += sunColor * pow(sunDot, 7.0) * 0.1;
        c += sunColor * pow(sunDot, 1.7) * 0.04;
        // Faint high-altitude banding keeps the gradient from looking flat.
        float bands = sin(dir.y * 42.0 + dir.x * 18.0) * 0.5 + sin(dir.z * 23.0 - dir.y * 31.0) * 0.5;
        c += bands * 0.005 * smoothstep(0.03, 0.5, h);
        // Break up 8-bit gradient banding without a noise texture.
        float dither = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
        c += (dither - 0.5) / 220.0;
        gl_FragColor = vec4(c, 1.0);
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

/**
 * 2x2 atlas of cumulus puffs. Each variant is built from soft lobes inside a
 * domed mask, with a flattened base and internal mottling; the shader picks a
 * variant per puff and lights it from the sun.
 */
function makeCloudAtlas(): THREE.CanvasTexture {
  const cell = 256;
  const size = cell * 2;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  for (let v = 0; v < 4; v++) {
    const ox = (v % 2) * cell;
    const oy = Math.floor(v / 2) * cell;
    ctx.save();
    ctx.beginPath();
    ctx.rect(ox, oy, cell, cell);
    ctx.clip();
    ctx.translate(ox, oy);

    // Build a whole cumulus: a broad base, a rounded dome and a lobed rim.
    for (let i = 0; i < 120; i++) {
      const t = Math.pow(Math.random(), 0.62); // 0 near the top, 1 at the base
      const y = 58 + t * 138;
      const half = 72 + t * 40;
      const x = 128 + (Math.random() * 2 - 1) * half * (0.35 + Math.random() * 0.65);
      const rad = 14 + (0.25 + t * 0.75) * (16 + Math.random() * 36);
      const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
      g.addColorStop(0, 'rgba(255,255,255,0.46)');
      g.addColorStop(0.55, 'rgba(249,252,255,0.26)');
      g.addColorStop(1, 'rgba(242,249,255,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, rad, 0, Math.PI * 2);
      ctx.fill();
    }

    // Keep stray lobes inside the atlas cell without smoothing the silhouette.
    ctx.globalCompositeOperation = 'destination-in';
    const clip = ctx.createRadialGradient(128, 132, 30, 128, 132, 122);
    clip.addColorStop(0, 'rgba(0,0,0,1)');
    clip.addColorStop(0.92, 'rgba(0,0,0,1)');
    clip.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.save();
    ctx.translate(128, 132);
    ctx.scale(0.98, 0.9);
    ctx.translate(-128, -132);
    ctx.fillStyle = clip;
    ctx.beginPath();
    ctx.arc(128, 132, 118, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Flatten the base so every variant sits on a cloud deck.
    ctx.globalCompositeOperation = 'destination-out';
    const cut = ctx.createLinearGradient(0, 194, 0, 238);
    cut.addColorStop(0, 'rgba(0,0,0,0)');
    cut.addColorStop(1, 'rgba(0,0,0,1)');
    ctx.fillStyle = cut;
    ctx.fillRect(0, 190, cell, 66);

    // Internal shade and highlights: gives the surface structure.
    ctx.globalCompositeOperation = 'source-atop';
    for (let i = 0; i < 110; i++) {
      const x = 128 + (Math.random() - 0.5) * 190;
      const y = 96 + (Math.random() - 0.5) * 130;
      const rad = 4 + Math.random() * 24;
      const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
      const light = Math.random() < 0.55;
      g.addColorStop(0, light ? 'rgba(255,255,255,0.2)' : 'rgba(122,142,164,0.22)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, rad, 0, Math.PI * 2);
      ctx.fill();
    }
    const hi = ctx.createLinearGradient(0, 26, 0, 158);
    hi.addColorStop(0, 'rgba(255,255,255,0.26)');
    hi.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = hi;
    ctx.fillRect(0, 20, cell, 140);

    ctx.restore();
  }

  // Crisp the silhouettes: cumulus edges are much harder than a plain radial
  // falloff, and denser cores stop overlapping puffs from looking milky.
  for (let v = 0; v < 4; v++) {
    const ox = (v % 2) * cell;
    const oy = Math.floor(v / 2) * cell;
    const img = ctx.getImageData(ox, oy, cell, cell);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      let a = d[i + 3] / 255;
      if (a <= 0.03) {
        d[i + 3] = 0;
        continue;
      }
      a = Math.min(1, Math.pow(a, 1.45) * 1.85);
      d[i + 3] = Math.round(a * 255);
      // Strengthen the internal light/shade mottling.
      const lift = 0.5 + (d[i] / 255 - 0.5) * 1.25;
      const g = Math.max(0, Math.min(255, Math.round(lift * 255)));
      d[i] = g;
      d[i + 1] = g;
      d[i + 2] = Math.max(g, Math.round(g * 1.02));
    }
    ctx.putImageData(img, ox, oy);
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
  private skyMat: THREE.ShaderMaterial;
  private cloudMat: THREE.ShaderMaterial;
  private overcast: THREE.InstancedMesh | null = null;
  private overcastBase: Float32Array | null = null;
  private overcastDummy = new THREE.Object3D();
  private stormBuild = 0;
  private hemi: THREE.HemisphereLight;
  private fill: THREE.DirectionalLight;
  private sunSprite: THREE.Sprite;
  private weatherKind: WeatherKind = 'clear';
  private weatherMix = 0;
  private weatherTarget = 0;
  private rain!: THREE.LineSegments;
  private rainMat!: THREE.LineBasicMaterial;
  private shoreMat!: THREE.ShaderMaterial;
  private composer!: EffectComposer;
  private bloomPass!: UnrealBloomPass;
  private gradePass!: ShaderPass;
  private isTouch = false;
  private slowFrames = 0;
  private rainDrops: Array<{ x: number; y: number; z: number; len: number; speed: number }> = [];
  private rainPositions!: Float32Array;
  private bolts: Array<{ line: THREE.Line; life: number; max: number }> = [];
  private lightningLight: THREE.PointLight;
  private clearColors = {
    top: new THREE.Color('#1b52ab'),
    mid: new THREE.Color('#6ea9e4'),
    horizon: new THREE.Color('#d3e8f7'),
    bottom: new THREE.Color('#7fa8c6'),
    fog: new THREE.Color('#cfe6f9'),
    cloud: new THREE.Color('#ccdae5'),
    sun: new THREE.Color('#fff1d6'),
    hemiSky: new THREE.Color('#cfe8ff'),
    hemiGround: new THREE.Color('#3d5d48'),
    deep: new THREE.Color('#0a3147'),
    crest: new THREE.Color('#286e84'),
    waterSky: new THREE.Color('#6d9fc4'),
    waterHorizon: new THREE.Color('#cfe6f9'),
    waterSun: new THREE.Color('#fff0cf'),
  };
  private stormColors = {
    top: new THREE.Color('#081019'),
    mid: new THREE.Color('#1a2632'),
    horizon: new THREE.Color('#56626c'),
    bottom: new THREE.Color('#2b353c'),
    fog: new THREE.Color('#6e7c86'),
    cloud: new THREE.Color('#36414a'),
    sun: new THREE.Color('#b7c4cf'),
    hemiSky: new THREE.Color('#7a8b98'),
    hemiGround: new THREE.Color('#1b252a'),
    deep: new THREE.Color('#061923'),
    crest: new THREE.Color('#1e3944'),
    waterSky: new THREE.Color('#4b5a66'),
    waterHorizon: new THREE.Color('#68737b'),
    waterSun: new THREE.Color('#c8d4dd'),
  };

  constructor(canvas: HTMLCanvasElement) {
    const touch =
      window.matchMedia('(pointer: coarse)').matches ||
      (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0);
    this.isTouch = touch;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, touch ? 1.25 : 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 1.2, 16000);
    this.camera.position.set(0, 430, 60);

    this.scene.fog = new THREE.Fog(FOG_COLOR, FOG_NEAR, FOG_FAR);
    this.scene.environment = makeSkyEnvironment(this.renderer);
    this.scene.environmentIntensity = 0.65;

    // HDR pipeline: multisampled scene target -> bloom -> ACES output -> grade.
    const hdrTarget = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      samples: touch ? 2 : 4,
    });
    this.composer = new EffectComposer(this.renderer, hdrTarget);
    this.composer.setSize(window.innerWidth, window.innerHeight);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(window.innerWidth, window.innerHeight),
      touch ? 0.32 : 0.42,
      touch ? 0.4 : 0.42,
      touch ? 1.05 : 1.04,
    );
    this.bloomPass.enabled = true;
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(new OutputPass());
    this.gradePass = new ShaderPass({
      uniforms: { tDiffuse: { value: null }, uStorm: { value: 0 }, uG: { value: 0 } },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse;
        uniform float uStorm;
        uniform float uG;
        varying vec2 vUv;
        void main() {
          vec4 c = texture2D(tDiffuse, vUv);
          vec3 col = c.rgb;
          vec2 q = vUv - 0.5;
          float edge = smoothstep(0.16, 0.78, length(q) * 1.32);
          // High-G tunnel vision: smear and desaturate the periphery while the
          // centre of the canopy stays readable.
          if (uG > 0.001) {
            float amt = uG * edge;
            vec3 acc = col;
            float wsum = 1.0;
            for (int i = 1; i <= 6; i++) {
              float t = float(i) / 6.0;
              float w = 1.0 - t * 0.72;
              acc += texture2D(tDiffuse, vUv + q * t * 0.11 * amt).rgb * w;
              wsum += w;
            }
            col = mix(col, acc / wsum, amt * 0.92);
            float grey = dot(col, vec3(0.2126, 0.7152, 0.0722));
            col = mix(col, vec3(grey), amt * 0.22);
            col *= 1.0 - amt * 0.3;
          }
          float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
          // Cool shadows, warm highlights.
          col = mix(col, col * vec3(0.94, 0.99, 1.06), (1.0 - l) * 0.28);
          col = mix(col, col * vec3(1.06, 1.0, 0.94), l * 0.22);
          col = (col - 0.5) * 1.05 + 0.5;
          float g = dot(col, vec3(0.2126, 0.7152, 0.0722));
          col = mix(vec3(g), col, 1.1);
          float vig = smoothstep(0.32, 0.95, length(q) * 1.35);
          col *= 1.0 - vig * (0.3 + uStorm * 0.12);
          float grain = fract(sin(dot(vUv, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
          col += grain * 0.012;
          gl_FragColor = vec4(clamp(col, 0.0, 1.0), c.a);
        }
      `,
    });
    this.composer.addPass(this.gradePass);

    this.sky = makeSky();
    this.sky.frustumCulled = false;
    this.scene.add(this.sky);
    this.skyMat = this.sky.material as THREE.ShaderMaterial;

    this.hemi = new THREE.HemisphereLight(0xcfe8ff, 0x3d5d48, 1.45);
    this.scene.add(this.hemi);

    // Cool bounce from the opposite side separates the wings from the fuselage.
    this.fill = new THREE.DirectionalLight(0x9ec8ff, 0.55);
    this.fill.position.set(-600, 380, -520);
    this.scene.add(this.fill);

    this.sun = new THREE.DirectionalLight(0xfff1d6, 2.95);
    this.sun.position.set(700, 900, 400);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(touch ? 1024 : 2048, touch ? 1024 : 2048);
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
        uStorm: { value: 0 },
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
        uniform float uStorm;
        varying vec3 vWorld;

        mat2 rot(float a) {
          float c = cos(a);
          float s = sin(a);
          return mat2(c, -s, s, c);
        }

        // Two counter-scrolling octaves at different world scales hide tiling.
        float waterHeight(vec2 p) {
          vec2 w1 = texture2D(uNoise, p * 0.00042 + vec2(uTime * 0.0011, 0.0)).rg - 0.5;
          vec2 w2 = texture2D(uNoise, p * 0.00061 + vec2(0.0, -uTime * 0.0008)).rg - 0.5;
          vec2 warped = p + (w1 + w2) * 210.0;
          vec2 uv1 = rot(0.36) * warped * 0.013 + vec2(uTime * 0.045, uTime * 0.030);
          vec2 uv2 = rot(2.15) * warped * 0.027 + vec2(-uTime * 0.038, uTime * 0.058);
          vec2 uv3 = rot(4.05) * warped * 0.0055 + vec2(uTime * 0.018, -uTime * 0.014);
          float a = texture2D(uNoise, uv1).r;
          float b = texture2D(uNoise, uv2).r;
          float c = texture2D(uNoise, uv3).r;
          return a * 0.46 + b * 0.34 + c * 0.20;
        }

        // Long travelling swell: three directions, noise-modulated so the
        // sine trains never read as a regular grid.
        float swell(vec2 p) {
          vec2 d1 = vec2(0.86, 0.51);
          vec2 d2 = vec2(-0.42, 0.91);
          vec2 d3 = vec2(0.62, -0.78);
          float w = 0.0;
          w += sin(dot(p, d1) * 0.0035 + uTime * 0.22);
          w += 0.5 * sin(dot(p, d2) * 0.0052 - uTime * 0.3 + 1.3);
          w += 0.26 * sin(dot(p, d3) * 0.0091 + uTime * 0.42 + 4.1);
          float mod = texture2D(uNoise, p * 0.00019 + vec2(uTime * 0.0016, -uTime * 0.0011)).r;
          return w * (0.65 + mod * 0.5);
        }

        void main() {
          vec2 p = vWorld.xz;
          float e = 2.6;
          float hC = waterHeight(p);
          float hX = waterHeight(p + vec2(e, 0.0));
          float hZ = waterHeight(p + vec2(0.0, e));
          float dist = distance(cameraPosition, vWorld);
          // Wave detail fades out before it aliases into a sparkling mess.
          float detail = 1.0 - smoothstep(260.0, 2400.0, dist);

          // Big swell stays visible from altitude; chop dominates up close.
          float sC = swell(p);
          float sX = swell(p + vec2(34.0, 0.0));
          float sZ = swell(p + vec2(0.0, 34.0));
          float chop = 1.0 + uStorm * 0.45;
          float slopeX = (hC - hX) * 3.6 * detail + (sC - sX) * 1.7 * chop;
          float slopeZ = (hC - hZ) * 3.6 * detail + (sC - sZ) * 1.7 * chop;
          vec3 N = normalize(vec3(slopeX, 1.0, slopeZ));

          vec3 V = normalize(cameraPosition - vWorld);
          float fres = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 5.0);
          fres = mix(0.02, 0.5, fres);

          vec3 R = reflect(-V, N);
          vec3 reflected = mix(uHorizon, uSky, pow(clamp(R.y, 0.0, 1.0), 0.8));
          float swell01 = clamp(sC * 0.5 + 0.5, 0.0, 1.0);
          vec3 col = mix(uDeep, uCrest, smoothstep(0.3, 0.82, swell01 * 0.5 + hC * 0.5));
          col = mix(col, reflected, fres);

          // Two specular lobes plus animated glitter read as sun on open water.
          vec3 H = normalize(V + uSunDir);
          float ndh = max(dot(N, H), 0.0);
          float tight = pow(ndh, 900.0) * 2.4;
          float broad = pow(ndh, 48.0) * 0.14;
          float glitter = pow(texture2D(uNoise, p * 0.09 + vec2(uTime * 0.06, -uTime * 0.045)).r, 16.0);
          col += uSunColor * (tight + broad) * 0.5 * (1.0 - uStorm * 0.35);
          col += uSunColor * glitter * 0.45 * detail * smoothstep(0.15, 0.85, ndh + 0.25) * (1.0 - uStorm * 0.6);
          col += uSunColor * pow(max(dot(R, uSunDir), 0.0), 8.0) * 0.08;

          // Slow drifting mottling fakes cloud shadows on the open sea.
          float shade = texture2D(uNoise, p * 0.00035 + vec2(uTime * 0.0022, uTime * 0.0014)).r;
          col *= mix(1.0, 0.8, smoothstep(0.42, 0.8, shade) * 0.75);

          // Whitecaps on the swell plus wind-stretched foam streaks.
          vec2 wind = normalize(vec2(0.84, 0.54));
          float crest = smoothstep(0.7, 0.97, swell01 + hC * 0.1);
          float grain = texture2D(uNoise, p * 0.0055 + vec2(uTime * 0.018, uTime * 0.011)).r;
          float cap = crest * smoothstep(0.55, 0.82, grain);
          float across = dot(p, vec2(-wind.y, wind.x));
          float along = dot(p, wind);
          float streakN = texture2D(uNoise, vec2(along, across * 4.0) * 0.004 + vec2(uTime * 0.012, 0.0)).r;
          float streak = smoothstep(0.7, 0.9, streakN) * smoothstep(0.55, 0.85, swell01);
          float foam = clamp((cap * 0.32 + streak * 0.16) * (0.6 + uStorm * 0.8), 0.0, 0.5);
          foam *= 0.35 + 0.65 * detail;
          vec3 foamCol = mix(vec3(0.84, 0.91, 0.95), vec3(0.68, 0.75, 0.8), uStorm * 0.6);
          col = mix(col, foamCol, foam);

          float fog = smoothstep(uFogNear, uFogFar, dist);
          col = mix(col, uFogColor, fog);

          gl_FragColor = vec4(col, 1.0);
        }
      `,
      side: THREE.DoubleSide,
    });
    const water = new THREE.Mesh(new THREE.PlaneGeometry(60000, 60000, 1, 1), this.waterMat);
    water.rotation.x = -Math.PI / 2;
    water.receiveShadow = false;
    this.scene.add(water);

    this.sunSprite = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: makeSunTexture(), transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending }),
    );
    this.sunSprite.position.set(5200, 5600, -4600);
    this.sunSprite.scale.set(2600, 2600, 1);
    this.scene.add(this.sunSprite);

    this.lightningLight = new THREE.PointLight(0xdff2ff, 0, 3200, 2);
    this.lightningLight.position.set(0, -600, 0);
    this.scene.add(this.lightningLight);
    this.buildRain();

    this.buildIslands();
    this.clouds = this.buildClouds();
    this.scene.add(this.clouds);
    this.cloudMat = this.clouds.material as THREE.ShaderMaterial;
    this.overcast = this.buildOvercast();
    this.scene.add(this.overcast);

    window.addEventListener('resize', () => this.resize());
  }

  private buildIslands() {
    this.shoreMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      uniforms: { uTime: { value: 0 } },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying float vDist;
        void main() {
          vUv = uv;
          vec4 world = modelMatrix * vec4(position, 1.0);
          vDist = distance(cameraPosition, world.xyz);
          gl_Position = projectionMatrix * viewMatrix * world;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        varying vec2 vUv;
        varying float vDist;
        void main() {
          float r = vUv.y;
          float ang = vUv.x * 6.2831853;
          // Fade the fine surf detail with distance so it cannot shimmer.
          float detail = 1.0 - smoothstep(500.0, 2200.0, vDist);
          vec3 shallow = vec3(0.32, 0.76, 0.73);
          vec3 deep = vec3(0.07, 0.34, 0.41);
          vec3 col = mix(shallow, deep, smoothstep(0.0, 0.85, r));
          float surf =
            sin(r * 26.0 - uTime * 0.7 + sin(ang * 7.0 + uTime * 0.2) * 2.5) * 0.5 + 0.5;
          float foam = smoothstep(0.6, 0.95, surf) * smoothstep(1.0, 0.35, r);
          foam *= 0.25 + 0.75 * detail;
          col = mix(col, vec3(0.88, 0.96, 0.96), foam * 0.8);
          float alpha =
            (1.0 - smoothstep(0.05, 0.95, r)) * (0.32 + 0.26 * detail) + foam * 0.25;
          gl_FragColor = vec4(col, min(alpha, 0.82));
        }
      `,
    });

    const forest: TreeSpec[] = [];
    const rocks: TreeSpec[] = [];
    for (const land of LANDMARKS) {
      this.buildLandMesh(land);
      this.buildShoreRing(land);
      this.collectTrees(land, forest);
      this.collectRocks(land, rocks);
    }
    this.buildForest(forest);
    this.buildRocks(rocks);
  }

  /** Polar terrain mesh sampled from the same height field used for collisions. */
  private buildLandMesh(land: Landmass) {
    const SEG = 128;
    const RINGS = 30;
    const positions: number[] = [];
    const indices: number[] = [];
    positions.push(0, landHeightAt(land, land.x, land.z), 0);
    for (let j = 1; j <= RINGS + 1; j++) {
      const skirt = j > RINGS;
      const f = skirt ? 1.12 : j / RINGS;
      for (let a = 0; a < SEG; a++) {
        const ang = (a / SEG) * Math.PI * 2;
        const rr = coastlineRadius(land, ang) * f;
        const lx = Math.cos(ang) * rr;
        const lz = Math.sin(ang) * rr;
        const y = skirt ? -14 : landHeightAt(land, land.x + lx, land.z + lz) - 0.55 * Math.pow(f, 12);
        positions.push(lx, y, lz);
      }
    }
    const start = (j: number) => 1 + (j - 1) * SEG;
    for (let a = 0; a < SEG; a++) {
      const an = (a + 1) % SEG;
      indices.push(0, start(1) + an, start(1) + a);
    }
    for (let j = 1; j <= RINGS; j++) {
      const inner = start(j);
      const outer = start(j + 1);
      for (let a = 0; a < SEG; a++) {
        const an = (a + 1) % SEG;
        indices.push(inner + a, outer + an, outer + a);
        indices.push(inner + a, inner + an, outer + an);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    const pos = geo.getAttribute('position');
    const nrm = geo.getAttribute('normal');
    const colors = new Float32Array(pos.count * 3);
    const palette = {
      sand: new THREE.Color('#e2cfa0'),
      wetSand: new THREE.Color('#c8b487'),
      underwater: new THREE.Color('#2b5755'),
      grass: new THREE.Color('#6d9355'),
      darkGrass: new THREE.Color('#4a6d3e'),
      rock: new THREE.Color('#7c766a'),
      darkRock: new THREE.Color('#57534c'),
      snow: new THREE.Color('#eef4f7'),
    };
    const c = new THREE.Color();
    const deepGrass = new THREE.Color();
    const deepRock = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      const ny = nrm.getY(i);
      const wx = pos.getX(i) + land.x;
      const wz = pos.getZ(i) + land.z;
      const patch = fbm2(wx * 0.009, wz * 0.009);
      const detail = fbm2(wx * 0.022 + 17, wz * 0.022 + 31);
      const snowLine = land.height * (0.46 + patch * 0.14);
      deepGrass.copy(palette.grass).lerp(palette.darkGrass, patch * 0.75);
      deepRock.copy(palette.rock).lerp(palette.darkRock, detail * 0.8);
      if (y < -0.4) c.copy(palette.underwater);
      else if (y < 3.2) c.copy(palette.wetSand);
      else if (y < 7) c.copy(palette.sand).lerp(deepGrass, (y - 3.2) / 3.8);
      else if (land.kind === 'mountain') {
        if (y > snowLine && ny > 0.3) c.copy(palette.snow);
        else if (ny < 0.56) c.copy(deepRock);
        else if (y > land.height * 0.3) c.copy(deepRock);
        else c.copy(deepGrass);
      } else if (ny < 0.56 || y > land.height * 0.74) {
        c.copy(deepRock);
      } else {
        c.copy(deepGrass);
      }
      const shade = 0.92 + detail * 0.12;
      colors[i * 3] = c.r * shade;
      colors[i * 3 + 1] = c.g * shade;
      colors[i * 3 + 2] = c.b * shade;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    const terrainMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.96,
      metalness: 0.02,
      side: THREE.DoubleSide,
    });
    terrainMat.onBeforeCompile = (shader) => {
      shader.uniforms.uDetail = { value: this.waterTex };
      shader.vertexShader =
        'varying vec3 vTerrainPos;\n' +
        shader.vertexShader.replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
           vTerrainPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
        );
      shader.fragmentShader =
        'uniform sampler2D uDetail;\nvarying vec3 vTerrainPos;\n' +
        shader.fragmentShader.replace(
          '#include <color_fragment>',
          `#include <color_fragment>
           float tDetailA = texture2D(uDetail, vTerrainPos.xz * 0.045).r;
           float tDetailB = texture2D(uDetail, vTerrainPos.xz * 0.16 + 0.37).r;
           float tDetail = tDetailA * 0.65 + tDetailB * 0.35;
           float tFade = 1.0 - smoothstep(240.0, 1700.0, length(vViewPosition));
           diffuseColor.rgb *= mix(1.0, 0.82 + tDetail * 0.36, tFade * 0.8);`,
        );
    };
    terrainMat.customProgramCacheKey = () => 'terrain-detail-v1';

    const mesh = new THREE.Mesh(geo, terrainMat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.position.set(land.x, 0, land.z);
    this.scene.add(mesh);
  }

  /** Turquoise shallows and animated surf around the irregular coastline. */
  private buildShoreRing(land: Landmass) {
    const SEG = 96;
    const fractions = [1.005, 1.08, 1.2, 1.4];
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    for (let j = 0; j < fractions.length; j++) {
      const v = j / (fractions.length - 1);
      for (let a = 0; a < SEG; a++) {
        const ang = (a / SEG) * Math.PI * 2;
        const rr = coastlineRadius(land, ang) * fractions[j];
        positions.push(Math.cos(ang) * rr, 0.12, Math.sin(ang) * rr);
        uvs.push(a / SEG, v);
      }
    }
    for (let j = 0; j < fractions.length - 1; j++) {
      const inner = j * SEG;
      const outer = (j + 1) * SEG;
      for (let a = 0; a < SEG; a++) {
        const an = (a + 1) % SEG;
        indices.push(inner + a, outer + an, outer + a);
        indices.push(inner + a, inner + an, outer + an);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    const mesh = new THREE.Mesh(geo, this.shoreMat);
    mesh.position.set(land.x, 0, land.z);
    mesh.renderOrder = 1;
    this.scene.add(mesh);
  }

  /** Scatter deterministic low-poly trees on the gentle green slopes. */
  private collectTrees(land: Landmass, out: TreeSpec[]) {
    const mountain = land.kind === 'mountain';
    const limit = mountain ? 110 : 230;
    let seed =
      ((land.x * 73856093) ^ (land.z * 19349663) ^ Math.round(land.radius * 83492791)) >>> 0;
    const rnd = () => {
      seed = (seed + 0x6d2b79f5) >>> 0;
      let t = seed;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    let placed = 0;
    for (let i = 0; i < limit * 6 && placed < limit; i++) {
      const ang = rnd() * Math.PI * 2;
      const rad = Math.sqrt(rnd()) * 0.86 * coastlineRadius(land, ang);
      const x = land.x + Math.cos(ang) * rad;
      const z = land.z + Math.sin(ang) * rad;
      const y = landHeightAt(land, x, z);
      if (y < 5 || y > (mountain ? land.height * 0.5 : land.height * 0.62)) continue;
      const sx = landHeightAt(land, x + 3, z) - y;
      const sz = landHeightAt(land, x, z + 3) - y;
      if (Math.abs(sx) + Math.abs(sz) > 5.5) continue;
      // Groves rather than an even sprinkle.
      if (fbm2(x * 0.02 + 5, z * 0.02 + 9) < 0.33) continue;
      const conifer = mountain ? rnd() < 0.85 : rnd() < 0.45;
      out.push({
        x,
        y,
        z,
        h: mountain ? 8 + rnd() * 7 : 6 + rnd() * 7,
        r: 2.2 + rnd() * 2.8,
        conifer,
        tint: new THREE.Color(
          conifer ? (rnd() < 0.5 ? '#2f5637' : '#3b6540') : rnd() < 0.5 ? '#4c7a41' : '#5d8d4b',
        ),
      });
      placed++;
    }
  }

  /** Exposed rock and boulders on steep slopes and high ground. */
  private collectRocks(land: Landmass, out: TreeSpec[]) {
    const mountain = land.kind === 'mountain';
    const limit = mountain ? 80 : 24;
    let seed = ((land.z * 83492791) ^ (land.x * 19349663) ^ 0x9e3779b9) >>> 0;
    const rnd = () => {
      seed = (seed + 0x6d2b79f5) >>> 0;
      let t = seed;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    let placed = 0;
    for (let i = 0; i < limit * 10 && placed < limit; i++) {
      const ang = rnd() * Math.PI * 2;
      const rad = Math.sqrt(rnd()) * 0.88 * coastlineRadius(land, ang);
      const x = land.x + Math.cos(ang) * rad;
      const z = land.z + Math.sin(ang) * rad;
      const y = landHeightAt(land, x, z);
      if (y < 12) continue;
      const sx = landHeightAt(land, x + 4, z) - y;
      const sz = landHeightAt(land, x, z + 4) - y;
      const steep = Math.abs(sx) + Math.abs(sz);
      if (steep < (mountain ? 4 : 2.6) && y < land.height * 0.6) continue;
      const r = 1.4 + rnd() * (mountain ? 5.5 : 3.2);
      const tint = new THREE.Color(rnd() < 0.5 ? '#77726a' : rnd() < 0.5 ? '#5d5952' : '#8a857b');
      out.push({ x, y, z, r, h: r * 0.75, conifer: false, tint });
      placed++;
    }
  }

  private buildRocks(rocks: TreeSpec[]) {
    if (!rocks.length) return;
    const geo = new THREE.DodecahedronGeometry(1, 0);
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.98, metalness: 0.02, flatShading: true });
    const mesh = new THREE.InstancedMesh(geo, mat, rocks.length);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < rocks.length; i++) {
      const r = rocks[i];
      dummy.position.set(r.x, r.y + r.h * 0.3, r.z);
      dummy.scale.set(r.r, r.h, r.r * (0.75 + (i % 5) * 0.08));
      dummy.rotation.set((i % 7) * 0.13, (i % 11) * 0.23, (i % 3) * 0.17);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      mesh.setColorAt(i, r.tint);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.frustumCulled = false;
    this.scene.add(mesh);
  }

  private buildForest(trees: TreeSpec[]) {    const conifers = trees.filter((t) => t.conifer);
    const broadleaf = trees.filter((t) => !t.conifer);
    const dummy = new THREE.Object3D();
    const make = (
      list: TreeSpec[],
      geo: THREE.BufferGeometry,
      place: (t: TreeSpec) => { y: number; sx: number; sy: number; sz: number },
    ) => {
      if (!list.length) return;
      const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, metalness: 0 });
      const mesh = new THREE.InstancedMesh(geo, mat, list.length);
      for (let i = 0; i < list.length; i++) {
        const t = list[i];
        const s = place(t);
        dummy.position.set(t.x, s.y, t.z);
        dummy.scale.set(s.sx, s.sy, s.sz);
        dummy.rotation.set(0, (t.x + t.z) * 0.7, 0);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        mesh.setColorAt(i, t.tint);
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.frustumCulled = false;
      this.scene.add(mesh);
    };

    const coneGeo = new THREE.ConeGeometry(1, 1, 6, 1);
    coneGeo.translate(0, 0.5, 0);
    make(conifers, coneGeo, (t) => ({ y: t.y - 0.3, sx: t.r, sy: t.h, sz: t.r }));

    const leafGeo = new THREE.IcosahedronGeometry(1, 0);
    make(broadleaf, leafGeo, (t) => ({ y: t.y + t.h * 0.5, sx: t.r * 1.2, sy: t.h * 0.55, sz: t.r * 1.2 }));
  }

  /**
   * Billboarded soft puffs in one instanced draw call. Cheap stand-in for
   * volumetrics: soft alpha, layered depth and distance/height shading.
   */
  private buildClouds(): THREE.InstancedMesh {
    const geo = new THREE.PlaneGeometry(1, 1);
    const clusters = 44;
    const puffsPer = 6;
    const count = clusters * puffsPer;
    const seeds = new Float32Array(count);
    const inst = new THREE.InstancedMesh(geo, new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      uniforms: {
        uTex: { value: makeCloudAtlas() },
        uShade: { value: new THREE.Color('#ccdae5') },
        uStorm: { value: 0 },
        uOpacity: { value: 0.9 },
        uFogColor: { value: new THREE.Color(FOG_COLOR) },
        uFogNear: { value: FOG_NEAR * 0.7 },
        uFogFar: { value: FOG_FAR },
        uSunDir: { value: new THREE.Vector3(0.55, 0.62, -0.55).normalize() },
        uBuild: { value: 0 },
      },
      vertexShader: /* glsl */ `
        attribute float aSeed;
        uniform vec3 uSunDir;
        uniform float uBuild;
        varying vec2 vUv;
        varying vec2 vLocal;
        varying vec2 vSun;
        varying float vSeed;
        varying float vFog;
        varying float vDist;
        varying float vAlt;
        varying float vClear;
        void main() {
          vec4 center = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          vec4 mvCenter = modelViewMatrix * center;
          float sx = length(instanceMatrix[0].xyz);
          float sy = length(instanceMatrix[1].xyz);
          // Storm build: the whole cloud field swells into a dense overcast.
          float grow = 1.0 + uBuild * 0.45;
          sx *= grow;
          sy *= grow;
          // Only a slight roll, so the flat base and domed top stay upright.
          float ang = (aSeed - 0.5) * 0.42;
          float c = cos(ang);
          float s = sin(ang);
          vec2 p = vec2(position.x * c - position.y * s, position.x * s + position.y * c);
          mvCenter.xy += p * vec2(sx, sy);

          // Pick one of four atlas cells per puff.
          float variant = floor(aSeed * 3.999);
          vec2 cell = vec2(mod(variant, 2.0), floor(variant * 0.5)) * 0.5;
          vec2 uv = position.xy + 0.5;
          vLocal = uv;
          vUv = cell + vec2(0.012) + uv * 0.476;

          vSeed = aSeed;
          vDist = length(mvCenter.xyz);
          // Keep a clear bubble around the camera: the cloud fades out when its
          // bulk gets close, instead of putting the player inside a white-out.
          float cloudRadius = 0.5 * length(vec2(sx, sy));
          vClear = smoothstep(cloudRadius * 0.9 + 80.0, cloudRadius * 1.5 + 350.0, vDist);
          vFog = smoothstep(2600.0, 7600.0, vDist);
          vAlt = clamp(center.y / 2200.0, 0.0, 1.0);
          vec3 sunView = normalize((viewMatrix * vec4(uSunDir, 0.0)).xyz);
          vSun = normalize(sunView.xy + vec2(0.0001, 0.0));
          gl_Position = projectionMatrix * mvCenter;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uTex;
        uniform vec3 uShade;
        uniform float uStorm;
        uniform float uOpacity;
        uniform vec3 uFogColor;
        varying vec2 vUv;
        varying vec2 vLocal;
        varying vec2 vSun;
        varying float vSeed;
        varying float vFog;
        varying float vDist;
        varying float vAlt;
        varying float vClear;
        void main() {
          vec4 tex = texture2D(uTex, vUv);
          float a = tex.a;
          if (a < 0.02) discard;

          vec2 q = vLocal - vec2(0.5, 0.46);
          // Dome normal: the surface rolls away from the centre.
          vec3 n = normalize(vec3(q.x * 1.9, q.y * 1.5 + 0.15, 0.85));
          vec3 sun = normalize(vec3(vSun * 0.9, 0.62));
          float lambert = max(dot(n, sun), 0.0);
          float upper = smoothstep(0.1, 0.96, vLocal.y);

          vec3 shadow = uShade * vec3(0.48, 0.58, 0.72);
          vec3 lit = mix(uShade, vec3(1.04, 1.0, 0.95), 0.78);
          float light = clamp(0.06 + lambert * 0.72 + upper * 0.36 + vAlt * 0.06, 0.0, 1.0);
          vec3 col = mix(shadow, lit, light);

          // Silver lining on the sun-facing rim.
          float edge = smoothstep(0.5, 0.98, length(q) * 1.9) * smoothstep(0.06, 0.4, a);
          col += vec3(1.0, 0.94, 0.82) * edge * lambert * 0.26 * (1.0 - uStorm * 0.8);

          // Texture mottling keeps the surface from reading as flat white.
          col *= 0.9 + tex.r * 0.12;
          col = mix(col, vec3(0.15, 0.18, 0.22), uStorm * 0.6);

          col = mix(col, uFogColor, vFog * 0.94);
          a *= 1.0 - vFog * 0.9;
          a *= smoothstep(25.0, 150.0, vDist);
          a *= vClear;
          a *= uOpacity * (0.78 + vSeed * 0.22);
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
      const r = 650 + Math.random() * 4900;
      const cx = Math.cos(a) * r;
      const cz = Math.sin(a) * r;
      const cy = 500 + Math.random() * 1450;
      const spread = 160 + Math.random() * 270;
      const spin = Math.random() * Math.PI * 2;
      for (let p = 0; p < puffsPer; p++) {
        // Each sprite is a whole cumulus; overlapping copies give volume.
        const core = p === 0;
        const w = spread * (core ? 2.15 : 1.5 + Math.random() * 0.6);
        const h = spread * (core ? 1.4 : 1.0 + Math.random() * 0.35);
        dummy.position.set(
          cx + (Math.random() - 0.5) * spread * 0.8,
          cy + (Math.random() - 0.5) * spread * 0.34 + spread * 0.08,
          cz + (Math.random() - 0.5) * spread * 0.6,
        );
        dummy.rotation.set(0, 0, Math.sin(spin + p) * 0.05);
        dummy.scale.set(w, h, 1);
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

  /**
   * A giant second layer of cloud puffs that stays scaled to nothing until a
   * storm builds, then blankets the sky from ~1.2 km up.
   */
  private buildOvercast(): THREE.InstancedMesh {
    const count = 86;
    const geo = new THREE.PlaneGeometry(1, 1);
    const seeds = new Float32Array(count);
    const base = new Float32Array(count * 6);
    const inst = new THREE.InstancedMesh(geo, this.cloudMat, count);
    inst.frustumCulled = false;
    inst.castShadow = false;
    inst.receiveShadow = false;
    inst.renderOrder = 1;
    const dummy = new THREE.Object3D();
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = 250 + Math.sqrt(Math.random()) * 7800;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      const y = 2000 + Math.random() * 500;
      const w = 1500 + Math.random() * 1700;
      const h = 380 + Math.random() * 250;
      const rot = (Math.random() - 0.5) * 0.12;
      base[i * 6] = x;
      base[i * 6 + 1] = y;
      base[i * 6 + 2] = z;
      base[i * 6 + 3] = w;
      base[i * 6 + 4] = h;
      base[i * 6 + 5] = rot;
      dummy.position.set(x, y, z);
      dummy.rotation.set(0, 0, rot);
      dummy.scale.set(0.001, 0.001, 1);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
      seeds[i] = Math.random();
    }
    (inst.instanceMatrix as THREE.InstancedBufferAttribute).setUsage(THREE.DynamicDrawUsage);
    inst.instanceMatrix.needsUpdate = true;
    geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 1));
    this.overcastBase = base;
    return inst;
  }

  private updateOvercast() {
    const inst = this.overcast;
    const base = this.overcastBase;
    if (!inst || !base) return;
    const s = Math.max(0.0001, this.stormBuild);
    const dummy = this.overcastDummy;
    for (let i = 0; i < inst.count; i++) {
      const o = i * 6;
      const h = base[o + 4];
      // Grow upward from the cloud base so the deck never sinks onto the player.
      dummy.position.set(base[o], base[o + 1] - h * 0.5 + (h * s) * 0.5, base[o + 2]);
      dummy.rotation.set(0, 0, base[o + 5]);
      dummy.scale.set(base[o + 3] * s, h * s, 1);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
    }
    inst.instanceMatrix.needsUpdate = true;
  }

  private buildRain() {
    const drops = 420;
    const positions = new Float32Array(drops * 6);
    this.rainDrops = [];
    for (let i = 0; i < drops; i++) {
      const x = (Math.random() - 0.5) * 190;
      const y = (Math.random() - 0.5) * 150;
      const z = (Math.random() - 0.5) * 190;
      const len = 1.2 + Math.random() * 3.4;
      const speed = 70 + Math.random() * 50;
      this.rainDrops.push({ x, y, z, len, speed });
      positions[i * 6] = x;
      positions[i * 6 + 1] = y;
      positions[i * 6 + 2] = z;
      positions[i * 6 + 3] = x;
      positions[i * 6 + 4] = y - len;
      positions[i * 6 + 5] = z;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.rainMat = new THREE.LineBasicMaterial({
      color: 0x9db9cc,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    this.rain = new THREE.LineSegments(geo, this.rainMat);
    this.rain.frustumCulled = false;
    this.rain.visible = false;
    this.rain.renderOrder = 3;
    this.scene.add(this.rain);
    this.rainPositions = positions;
  }

  /** Weather is server-driven; the client eases toward the target atmosphere. */
  setWeather(kind: WeatherKind) {
    this.weatherKind = kind;
    this.weatherTarget =
      kind === 'clear' ? 0 : kind === 'cloudy' ? 0.3 : kind === 'rain' ? 0.68 : 1;
  }

  strikeLightning(pos: [number, number, number]) {
    const start = new THREE.Vector3(pos[0] + (Math.random() - 0.5) * 160, 1200 + Math.random() * 220, pos[2] + (Math.random() - 0.5) * 160);
    const end = new THREE.Vector3(pos[0], Math.max(0, pos[1]), pos[2]);
    const points: THREE.Vector3[] = [start];
    const segments = 12;
    for (let i = 1; i <= segments; i++) {
      const t = i / segments;
      const p = start.clone().lerp(end, t);
      const spread = (1 - t) * 58 + 8;
      p.x += (Math.random() - 0.5) * spread;
      p.z += (Math.random() - 0.5) * spread;
      points.push(p);
    }
    const makeLine = (pts: THREE.Vector3[]) => {
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(pts),
        new THREE.LineBasicMaterial({
          color: 0xdff4ff,
          transparent: true,
          opacity: 1,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      );
      line.frustumCulled = false;
      this.scene.add(line);
      this.bolts.push({ line, life: 0.55, max: 0.55 });
    };
    makeLine(points);
    // A shorter fork makes the bolt read as lightning rather than a single line.
    const forkStart = points[6].clone();
    const fork: THREE.Vector3[] = [forkStart];
    for (let i = 1; i <= 5; i++) {
      const t = i / 5;
      fork.push(
        new THREE.Vector3(
          forkStart.x + (Math.random() - 0.5) * 170 * t,
          forkStart.y - t * 180,
          forkStart.z + (Math.random() - 0.5) * 170 * t,
        ),
      );
    }
    makeLine(fork);
    this.lightningLight.position.set(end.x, end.y + 260, end.z);
    this.lightningLight.intensity = 34;
  }

  private updateWeather(dt: number) {
    const mix = this.weatherMix;
    this.weatherMix += (this.weatherTarget - this.weatherMix) * (1 - Math.exp(-dt * 0.28));
    const clear = this.clearColors;
    const storm = this.stormColors;

    const u = this.skyMat.uniforms;
    (u.top.value as THREE.Color).lerpColors(clear.top, storm.top, mix);
    (u.mid.value as THREE.Color).lerpColors(clear.mid, storm.mid, mix);
    (u.horizon.value as THREE.Color).lerpColors(clear.horizon, storm.horizon, mix);
    (u.bottom.value as THREE.Color).lerpColors(clear.bottom, storm.bottom, mix);

    const fog = this.scene.fog as THREE.Fog;
    fog.color.lerpColors(clear.fog, storm.fog, mix);
    fog.near = THREE.MathUtils.lerp(FOG_NEAR, 650, mix);
    fog.far = THREE.MathUtils.lerp(FOG_FAR, 5400, mix);

    this.sun.intensity = THREE.MathUtils.lerp(3.1, 0.45, mix);
    this.sun.color.lerpColors(clear.sun, storm.sun, mix);
    this.hemi.intensity = THREE.MathUtils.lerp(1.5, 0.5, mix);
    this.hemi.color.lerpColors(clear.hemiSky, storm.hemiSky, mix);
    this.hemi.groundColor.lerpColors(clear.hemiGround, storm.hemiGround, mix);
    this.fill.intensity = THREE.MathUtils.lerp(0.68, 0.18, mix);
    (this.sunSprite.material as THREE.SpriteMaterial).opacity = 1 - mix * 0.92;
    this.scene.environmentIntensity = 0.85 - mix * 0.48;
    this.renderer.toneMappingExposure = 1.1 - mix * 0.2;

    const wu = this.waterMat.uniforms;
    (wu.uFogColor.value as THREE.Color).copy(fog.color);
    wu.uFogNear.value = fog.near;
    wu.uFogFar.value = fog.far;
    (wu.uDeep.value as THREE.Color).lerpColors(clear.deep, storm.deep, mix);
    (wu.uCrest.value as THREE.Color).lerpColors(clear.crest, storm.crest, mix);
    (wu.uSky.value as THREE.Color).lerpColors(clear.waterSky, storm.waterSky, mix);
    (wu.uHorizon.value as THREE.Color).lerpColors(clear.waterHorizon, storm.waterHorizon, mix);
    (wu.uSunColor.value as THREE.Color).lerpColors(clear.waterSun, storm.waterSun, mix);
    wu.uStorm.value = mix;
    this.gradePass.uniforms.uStorm.value = mix;

    const cu = this.cloudMat.uniforms;
    const buildTarget =
      this.weatherKind === 'storm' || this.weatherKind === 'rain'
        ? 1
        : this.weatherKind === 'cloudy'
          ? 0.25
          : 0;
    this.stormBuild +=
      (buildTarget - this.stormBuild) *
      (1 - Math.exp(-dt * (buildTarget > this.stormBuild ? 0.16 : 0.08)));
    (cu.uShade.value as THREE.Color).lerpColors(clear.cloud, storm.cloud, mix);
    cu.uStorm.value = mix;
    cu.uOpacity.value = Math.min(1, 0.9 + mix * 0.1 + this.stormBuild * 0.06);
    cu.uBuild.value = this.stormBuild;
    (cu.uFogColor.value as THREE.Color).copy(fog.color);
    this.updateOvercast();

    this.clouds.rotation.y += dt * (0.0028 + mix * 0.009 + this.stormBuild * 0.004);

    this.rain.position.copy(this.camera.position);
    if (mix > 0.04) {
      this.rain.visible = true;
      this.rainMat.opacity = mix * 0.34;
      const attr = this.rain.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < this.rainDrops.length; i++) {
        const drop = this.rainDrops[i];
        drop.y -= drop.speed * dt;
        if (drop.y < -78) drop.y += 160;
        this.rainPositions[i * 6 + 1] = drop.y;
        this.rainPositions[i * 6 + 4] = drop.y - drop.len;
      }
      attr.needsUpdate = true;
    } else {
      this.rain.visible = false;
    }

    this.lightningLight.intensity *= Math.exp(-dt * 9);
    for (let i = this.bolts.length - 1; i >= 0; i--) {
      const bolt = this.bolts[i];
      bolt.life -= dt;
      const mat = bolt.line.material as THREE.LineBasicMaterial;
      mat.opacity = Math.max(0, bolt.life / bolt.max);
      if (bolt.life <= 0) {
        this.scene.remove(bolt.line);
        bolt.line.geometry.dispose();
        mat.dispose();
        this.bolts.splice(i, 1);
      }
    }
  }

  resize() {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.composer.setSize(window.innerWidth, window.innerHeight);
  }

  update(dt: number, focus: THREE.Vector3) {
    this.time += dt;
    // On touch hardware, drop the bloom pass if the game stays below ~38fps.
    if (this.isTouch && this.bloomPass.enabled) {
      if (dt > 0.026) this.slowFrames++;
      else this.slowFrames = Math.max(0, this.slowFrames - 1);
      if (this.slowFrames > 120) this.bloomPass.enabled = false;
    }
    this.sky.position.copy(this.camera.position);
    this.sunTarget.position.copy(focus);
    this.sun.position.set(focus.x + 700, focus.y + 900, focus.z + 420);
    this.sunTarget.updateMatrixWorld();
    this.waterMat.uniforms.uTime.value = this.time;
    if (this.shoreMat) this.shoreMat.uniforms.uTime.value = this.time;
    this.updateWeather(dt);
  }

  get storminess() {
    return this.weatherMix;
  }

  /** 0 = normal, 1 = edge-of-blackout blur at high sustained G. */
  setGLoad(v: number) {
    this.gradePass.uniforms.uG.value = v;
  }

  render() {
    this.composer.render();
  }
}
