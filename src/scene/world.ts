import * as THREE from 'three';

function makeSky(): THREE.Mesh {
  const geo = new THREE.SphereGeometry(11000, 32, 20);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      top: { value: new THREE.Color('#1c57b4') },
      mid: { value: new THREE.Color('#6ea9e4') },
      horizon: { value: new THREE.Color('#cfe6f9') },
      bottom: { value: new THREE.Color('#7fa8c6') },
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
      void main() {
        float h = normalize(vPos).y;
        vec3 c = mix(horizon, mid, smoothstep(0.0, 0.17, h));
        c = mix(c, top, smoothstep(0.12, 0.52, h));
        c = mix(bottom, c, smoothstep(-0.18, 0.012, h));
        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  return new THREE.Mesh(geo, mat);
}

function makeWaterTexture(): THREE.Texture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 260; i++) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    const r = 3 + Math.random() * 22;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    const a = 0.06 + Math.random() * 0.16;
    g.addColorStop(0, `rgba(255,255,255,${a})`);
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1400, 1400);
  tex.anisotropy = 4;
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

export class World {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera: THREE.PerspectiveCamera;
  sun: THREE.DirectionalLight;
  sunTarget = new THREE.Object3D();
  sky: THREE.Mesh;
  waterTex: THREE.Texture;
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
    this.renderer.toneMappingExposure = 1.18;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    this.camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.5, 16000);
    this.camera.position.set(0, 430, 60);

    this.scene.fog = new THREE.Fog(0xcfe6f9, 1100, 6800);

    this.sky = makeSky();
    this.sky.frustumCulled = false;
    this.scene.add(this.sky);

    const hemi = new THREE.HemisphereLight(0xcfe8ff, 0x3d5d48, 1.6);
    this.scene.add(hemi);

    this.sun = new THREE.DirectionalLight(0xfff2d8, 2.6);
    this.sun.position.set(700, 900, 400);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.camera.near = 100;
    this.sun.shadow.camera.far = 2200;
    this.sun.shadow.camera.left = -170;
    this.sun.shadow.camera.right = 170;
    this.sun.shadow.camera.top = 170;
    this.sun.shadow.camera.bottom = -170;
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 1.2;
    this.scene.add(this.sun);
    this.scene.add(this.sunTarget);
    this.sun.target = this.sunTarget;

    this.waterTex = makeWaterTexture();
    const waterMat = new THREE.MeshStandardMaterial({
      color: 0x1a6285,
      roughness: 0.4,
      metalness: 0.12,
      bumpMap: this.waterTex,
      bumpScale: 1.4,
      emissive: 0x082b3d,
      emissiveIntensity: 1,
    });
    const water = new THREE.Mesh(new THREE.PlaneGeometry(32000, 32000, 1, 1), waterMat);
    water.rotation.x = -Math.PI / 2;
    water.receiveShadow = true;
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
    const greens = new THREE.MeshStandardMaterial({ color: 0x7a9a63, roughness: 0.9, flatShading: true, emissive: 0x1c2a16, emissiveIntensity: 1 });
    const sand = new THREE.MeshStandardMaterial({ color: 0xe2d0a4, roughness: 0.95, flatShading: true, emissive: 0x2c2519, emissiveIntensity: 1 });
    const rock = new THREE.MeshStandardMaterial({ color: 0x8a8f88, roughness: 0.9, flatShading: true, emissive: 0x1d2020, emissiveIntensity: 1 });
    const spots: Array<[number, number, number, number]> = [
      [0.4, 1150, 120, 300],
      [1.5, 1850, 210, 420],
      [2.7, 900, 70, 200],
      [3.6, 2400, 160, 380],
      [4.5, 1400, 95, 250],
      [5.4, 2900, 240, 460],
      [0.9, 3600, 300, 540],
    ];
    for (const [angle, radius, height, base] of spots) {
      const group = new THREE.Group();
      const shore = new THREE.Mesh(new THREE.ConeGeometry(base, height * 0.34, 9), sand);
      shore.position.y = height * 0.13;
      shore.rotation.y = angle;
      shore.receiveShadow = true;
      group.add(shore);
      const hill = new THREE.Mesh(new THREE.ConeGeometry(base * 0.78, height, 9), greens);
      hill.position.y = height * 0.42;
      hill.rotation.y = angle * 1.7;
      hill.castShadow = true;
      hill.receiveShadow = true;
      group.add(hill);
      for (let i = 0; i < 4; i++) {
        const r = new THREE.Mesh(new THREE.DodecahedronGeometry(base * (0.05 + Math.random() * 0.08), 0), rock);
        const a = Math.random() * Math.PI * 2;
        const d = base * (0.45 + Math.random() * 0.5);
        r.position.set(Math.cos(a) * d, height * 0.12, Math.sin(a) * d);
        r.scale.y = 0.6 + Math.random();
        group.add(r);
      }
      group.position.set(Math.cos(angle) * radius, 0, Math.sin(angle) * radius);
      this.scene.add(group);
    }
  }

  private buildClouds(): THREE.InstancedMesh {
    const geo = new THREE.SphereGeometry(1, 10, 7);
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 1,
      metalness: 0,
      emissive: 0xa9c4d8,
      emissiveIntensity: 0.45,
    });
    const clusters = 105;
    const puffsPer = 5;
    const inst = new THREE.InstancedMesh(geo, mat, clusters * puffsPer);
    inst.frustumCulled = false;
    inst.castShadow = false;
    inst.receiveShadow = false;
    const dummy = new THREE.Object3D();
    let i = 0;
    for (let c = 0; c < clusters; c++) {
      const a = Math.random() * Math.PI * 2;
      const r = 650 + Math.random() * 4300;
      const cx = Math.cos(a) * r;
      const cz = Math.sin(a) * r;
      const cy = 260 + Math.random() * 1250;
      for (let p = 0; p < puffsPer; p++) {
        const sx = 12 + Math.random() * 30;
        dummy.position.set(
          cx + (Math.random() - 0.5) * 100,
          cy + (Math.random() - 0.5) * 26,
          cz + (Math.random() - 0.5) * 100,
        );
        dummy.rotation.set(Math.random() * 3, Math.random() * 3, Math.random() * 3);
        dummy.scale.set(sx, sx * (0.32 + Math.random() * 0.22), sx * (0.75 + Math.random() * 0.45));
        dummy.updateMatrix();
        inst.setMatrixAt(i++, dummy.matrix);
      }
    }
    inst.instanceMatrix.needsUpdate = true;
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
    this.waterTex.offset.x = (this.waterTex.offset.x + dt * 0.0016) % 1;
    this.waterTex.offset.y = (this.waterTex.offset.y + dt * 0.0011) % 1;
    this.clouds.rotation.y += dt * 0.0035;
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }
}
