import * as THREE from 'three';
import { PLANE_BY_ID, type PlaneSpec } from '../../shared/planes';
import { createPlaneMesh, type PlaneMesh } from './models';
import { makeSkyEnvironment } from './environment';
import { clamp } from '../../shared/math';

/**
 * One small WebGL stage shared by the whole hangar. Cards use cached renders
 * from the same scene, and hovering a card swaps the model on the turntable.
 */
export class HangarPreview {
  readonly canvas: HTMLCanvasElement;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private turntable = new THREE.Group();
  private models = new Map<string, PlaneMesh>();
  private active: PlaneMesh | null = null;
  private activeId = '';
  private time = 0;
  private hover = false;
  private thumbs = new Map<string, string>();
  private width = 480;
  private height = 320;
  private inspectMode = false;
  private inspectT = 0;
  private inspectZoom = 1;
  private dragging = false;
  private dragX = 0;
  private dragY = 0;
  private pitch = 0;
  private readonly basePos = new THREE.Vector3(11.8, 5.9, 16.6);
  private readonly baseLook = new THREE.Vector3(0, 0.35, 0);
  private readonly inspectPos = new THREE.Vector3(7.2, 4.2, 10.2);
  private readonly inspectLook = new THREE.Vector3(0, 0.4, 0);
  private readonly camA = new THREE.Vector3();
  private readonly camB = new THREE.Vector3();

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: true,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    this.camera = new THREE.PerspectiveCamera(40, 3 / 2, 0.1, 80);
    this.camera.position.set(11.8, 5.9, 16.6);
    this.camera.lookAt(0, 0.35, 0);

    const hemi = new THREE.HemisphereLight(0xbfe6ff, 0x22333d, 1.5);
    this.scene.add(hemi);
    this.scene.environment = makeSkyEnvironment(this.renderer);
    this.scene.environmentIntensity = 0.8;

    const key = new THREE.DirectionalLight(0xfff1d4, 3.4);
    key.position.set(6, 9, 7);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.near = 1;
    key.shadow.camera.far = 30;
    key.shadow.camera.left = -7;
    key.shadow.camera.right = 7;
    key.shadow.camera.top = 7;
    key.shadow.camera.bottom = -7;
    key.shadow.bias = -0.0008;
    key.shadow.normalBias = 0.04;
    this.scene.add(key);

    const rim = new THREE.DirectionalLight(0x63e6ff, 2.2);
    rim.position.set(-8, 2.5, -6);
    this.scene.add(rim);

    const fill = new THREE.DirectionalLight(0x8fb4ff, 0.7);
    fill.position.set(-4, -3, 6);
    this.scene.add(fill);

    const platform = new THREE.Mesh(
      new THREE.CylinderGeometry(4.9, 5.2, 0.22, 64),
      new THREE.MeshStandardMaterial({ color: 0x0d1a22, metalness: 0.75, roughness: 0.34 }),
    );
    platform.position.y = -2.05;
    platform.receiveShadow = true;
    this.scene.add(platform);

    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(4.82, 0.045, 8, 96),
      new THREE.MeshBasicMaterial({ color: 0x5ee0ff, transparent: true, opacity: 0.75 }),
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.y = -1.925;
    this.scene.add(ring);

    for (const r of [2.1, 3.4]) {
      const line = new THREE.Mesh(
        new THREE.TorusGeometry(r, 0.012, 6, 72),
        new THREE.MeshBasicMaterial({ color: 0x2d7f94, transparent: true, opacity: 0.35 }),
      );
      line.rotation.x = Math.PI / 2;
      line.position.y = -1.925;
      this.scene.add(line);
    }

    this.turntable.position.y = 0.15;
    this.scene.add(this.turntable);

    new ResizeObserver(() => this.resize()).observe(canvas.parentElement ?? canvas);
    window.addEventListener('resize', () => this.resize());

    canvas.addEventListener('pointerdown', (e) => {
      if (!this.inspectMode || (e.pointerType === 'mouse' && e.button !== 0)) return;
      this.dragging = true;
      this.dragX = e.clientX;
      this.dragY = e.clientY;
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        // Pointer capture can fail when the pointer already left the canvas.
      }
      canvas.style.cursor = 'grabbing';
      e.preventDefault();
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      const dx = e.clientX - this.dragX;
      const dy = e.clientY - this.dragY;
      this.dragX = e.clientX;
      this.dragY = e.clientY;
      this.turntable.rotation.y += dx * 0.0075;
      this.pitch = clamp(this.pitch + dy * 0.0045, -0.5, 0.5);
      if (this.active) this.active.group.rotation.x = this.pitch;
      e.preventDefault();
    });
    const endDrag = (e: PointerEvent) => {
      if (!this.dragging) return;
      this.dragging = false;
      canvas.style.cursor = this.inspectMode ? 'grab' : '';
      try {
        canvas.releasePointerCapture(e.pointerId);
      } catch {
        // Already released.
      }
    };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    canvas.addEventListener(
      'wheel',
      (e) => {
        if (!this.inspectMode) return;
        e.preventDefault();
        this.inspectZoom = clamp(this.inspectZoom * Math.exp(e.deltaY * 0.0012), 0.72, 1.42);
      },
      { passive: false },
    );
  }

  private resize() {
    const parent = this.canvas.parentElement;
    const w = Math.max(1, parent?.clientWidth || this.canvas.clientWidth || 480);
    const h = Math.max(1, parent?.clientHeight || this.canvas.clientHeight || 320);
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  private getModel(id: string): PlaneMesh | null {
    const spec = PLANE_BY_ID[id];
    if (!spec) return null;
    let mesh = this.models.get(id);
    if (!mesh) {
      mesh = createPlaneMesh(spec);
      mesh.group.visible = false;
      this.turntable.add(mesh.group);
      this.models.set(id, mesh);
    }
    return mesh;
  }

  setPlane(id: string, hover = false): PlaneSpec | null {
    const spec = PLANE_BY_ID[id];
    if (!spec) return null;
    const mesh = this.getModel(id);
    if (!mesh) return null;
    if (this.active && this.active !== mesh) this.active.group.visible = false;
    this.active = mesh;
    this.activeId = id;
    this.pitch = 0;
    mesh.group.rotation.x = 0;
    mesh.group.visible = true;
    mesh.resetDamage();
    this.hover = hover;
    return spec;
  }

  /** Enter or leave the close-up inspection view; the camera tween is in update(). */
  setInspect(on: boolean) {
    if (this.inspectMode === on) return;
    this.inspectMode = on;
    this.dragging = false;
    this.pitch = 0;
    if (this.active) this.active.group.rotation.x = 0;
    if (!on) this.inspectZoom = 1;
    this.canvas.style.cursor = on ? 'grab' : '';
  }

  get inspecting() {
    return this.inspectMode;
  }

  setHover(hover: boolean) {
    this.hover = hover;
  }

  /** Render each aircraft once and cache a transparent 3/4 view for the cards. */
  thumbnails(): Map<string, string> {
    if (this.thumbs.size) return this.thumbs;
    const prevW = this.width;
    const prevH = this.height;
    const prevAspect = this.camera.aspect;
    const prevFov = this.camera.fov;
    this.renderer.setSize(440, 260, false);
    this.camera.aspect = 440 / 260;
    this.camera.fov = 30;
    this.camera.updateProjectionMatrix();
    for (const id of Object.keys(PLANE_BY_ID)) {
      const mesh = this.getModel(id);
      if (!mesh) continue;
      mesh.group.visible = true;
      this.turntable.rotation.y = -0.7;
      this.renderer.render(this.scene, this.camera);
      this.thumbs.set(id, this.canvas.toDataURL('image/png'));
      mesh.group.visible = false;
    }
    this.renderer.setSize(prevW, prevH, false);
    this.camera.aspect = prevAspect;
    this.camera.fov = prevFov;
    this.camera.updateProjectionMatrix();
    if (this.active) this.active.group.visible = true;
    return this.thumbs;
  }

  update(dt: number) {
    if (!this.active) return;
    this.time += dt;
    this.resize();
    const spin = this.inspectMode ? (this.dragging ? 0 : 0.12) : this.hover ? 0.72 : 0.3;
    this.turntable.rotation.y += dt * spin;
    this.active.prop.rotation.z += dt * (this.hover ? 14 : 5);
    this.active.group.position.y = Math.sin(this.time * 0.9) * 0.05;
    this.active.group.rotation.z = Math.sin(this.time * 0.55) * 0.018;
    const pulse = 0.75 + Math.sin(this.time * 2.2) * 0.08;
    for (const g of this.active.glows) g.scale.setScalar(pulse);
    this.applyCamera(dt);
    this.renderer.render(this.scene, this.camera);
  }

  private applyCamera(dt: number) {
    const target = this.inspectMode ? 1 : 0;
    const step = dt / 0.6;
    this.inspectT = clamp(this.inspectT + (target > this.inspectT ? step : -step), 0, 1);
    const p = this.inspectT * this.inspectT * (3 - 2 * this.inspectT);
    this.camA.lerpVectors(this.basePos, this.inspectPos, p);
    this.camB.lerpVectors(this.baseLook, this.inspectLook, p);
    if (p > 0.001) {
      // Keep the whole aircraft in frame in a portrait phone viewport.
      const fit = this.camera.aspect < 1 ? 1.16 + (1 - this.camera.aspect) * 0.22 : 1;
      this.camA.sub(this.camB).multiplyScalar(this.inspectZoom * fit).add(this.camB);
    }
    this.camera.position.copy(this.camA);
    this.camera.lookAt(this.camB);
    const fov = 40 + (34 - 40) * p;
    if (Math.abs(this.camera.fov - fov) > 0.01) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
  }

  get current() {
    return this.activeId;
  }
}
