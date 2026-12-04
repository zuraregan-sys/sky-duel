import * as THREE from 'three';

/**
 * Cheap procedural sky probe used for aircraft reflections. The scene already
 * has a gradient sky, so this is a small equirectangular copy run through
 * PMREM instead of shipping an HDR cube map.
 */
export function makeSkyEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  const sky = ctx.createLinearGradient(0, 0, 0, 256);
  sky.addColorStop(0, '#1c57b4');
  sky.addColorStop(0.46, '#8fc3ed');
  sky.addColorStop(0.54, '#e8f4fb');
  sky.addColorStop(0.58, '#688794');
  sky.addColorStop(1, '#23343c');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 512, 256);

  // Sun + a little warm counter-glow.
  const sun = ctx.createRadialGradient(380, 78, 0, 380, 78, 70);
  sun.addColorStop(0, 'rgba(255,255,235,1)');
  sun.addColorStop(0.2, 'rgba(255,238,190,0.9)');
  sun.addColorStop(1, 'rgba(255,210,140,0)');
  ctx.fillStyle = sun;
  ctx.fillRect(0, 0, 512, 256);

  const glow = ctx.createRadialGradient(110, 110, 0, 110, 110, 150);
  glow.addColorStop(0, 'rgba(160,210,240,0.22)');
  glow.addColorStop(1, 'rgba(160,210,240,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, 512, 256);

  const tex = new THREE.CanvasTexture(c);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = pmrem.fromEquirectangular(tex).texture;
  pmrem.dispose();
  tex.dispose();
  return env;
}
