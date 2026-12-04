export type LandmassKind = 'island' | 'mountain';

export interface Landmass {
  x: number;
  z: number;
  /** Footprint radius in metres. */
  radius: number;
  /** Peak height in metres. */
  height: number;
  kind: LandmassKind;
}

/**
 * Shared, deterministic land layout. The renderer builds these shapes and the
 * arena uses the same height field for collisions, so what players see is what
 * they hit.
 */
export const LANDMARKS: Landmass[] = [
  { x: 1059, z: 448, radius: 300, height: 110, kind: 'island' },
  { x: 131, z: 1846, radius: 420, height: 193, kind: 'island' },
  { x: -813, z: 428, radius: 200, height: 64, kind: 'island' },
  { x: -2082, z: -1131, radius: 380, height: 147, kind: 'island' },
  { x: -295, z: -1369, radius: 250, height: 87, kind: 'island' },
  { x: 1786, z: -2226, radius: 460, height: 220, kind: 'island' },
  { x: 2237, z: 2821, radius: 540, height: 276, kind: 'island' },
  { x: -3200, z: 2200, radius: 700, height: 150, kind: 'island' },
  { x: 3900, z: 1200, radius: 500, height: 110, kind: 'island' },
  // A connected mountain massif in the north-west. Tall enough to hide behind.
  { x: 2500, z: -3300, radius: 950, height: 1450, kind: 'mountain' },
  { x: 1800, z: -2700, radius: 600, height: 900, kind: 'mountain' },
  { x: 3100, z: -2600, radius: 520, height: 760, kind: 'mountain' },
];

/** Irregular coastline multiplier for an angle around a landmass. */
export function coastProfile(land: Landmass, ang: number): number {
  return (
    1 +
    Math.sin(ang * 3 + land.x * 0.0017) * 0.08 +
    Math.sin(ang * 7 + land.z * 0.0023 + 1.7) * 0.045 +
    Math.sin(ang * 13 + land.x * 0.0041 + 3.1) * 0.02
  );
}

export function coastlineRadius(land: Landmass, ang: number): number {
  return land.radius * coastProfile(land, ang);
}

/**
 * Height of a single landmass at a world position. Long, smooth flanks with a
 * gently shelved beach, ridged shoulders and a little high-frequency relief.
 */
export function landHeightAt(land: Landmass, x: number, z: number): number {
  const dx = x - land.x;
  const dz = z - land.z;
  const d = Math.hypot(dx, dz);
  if (d <= 0.0001) return land.height;
  const ang = Math.atan2(dz, dx);
  const rr = coastlineRadius(land, ang);
  if (d >= rr) return 0;

  const t = 1 - d / rr;
  const steep = land.kind === 'mountain' ? 1.12 : 1.42;
  let h = land.height * Math.pow(t, steep);

  // Mountains are ridges rather than cones: a long crest with tapered ends.
  if (land.kind === 'mountain') {
    const dirAng = Math.sin(land.x * 0.0017 + land.z * 0.0021 + 1.4) * Math.PI;
    const ca = Math.cos(dirAng);
    const sa = Math.sin(dirAng);
    const along = dx * ca + dz * sa;
    const across = -dx * sa + dz * ca;
    const ridge =
      Math.exp(-Math.pow(across / (rr * 0.3), 2)) * Math.exp(-Math.pow(along / (rr * 0.82), 2));
    const ridgeH = land.height * 0.98 * ridge;
    if (ridgeH > h) h = ridgeH;
  }

  // Ridges and shoulders: broad angular variation plus distance ripples.
  const ridge =
    Math.sin(ang * 4 + land.x * 0.0027 + d * 0.008) * 0.55 +
    Math.sin(ang * 9 - land.z * 0.0019 + d * 0.013) * 0.3;
  h += land.height * 0.1 * Math.pow(t, 2.0) * ridge;

  // Fine gullies, strongest inland.
  h += land.height * 0.02 * t * Math.sin(dx * 0.022 + dz * 0.018 + land.x * 0.002);

  // A second summit offset from the centre breaks the single-cone silhouette.
  const ox = Math.cos(land.x * 0.0027 + 0.6) * land.radius * 0.34;
  const oz = Math.sin(land.z * 0.0031 + 2.1) * land.radius * 0.34;
  const d2 = Math.hypot(x - (land.x + ox), z - (land.z + oz));
  const rr2 = rr * 0.34;
  if (d2 < rr2) {
    const t2 = 1 - d2 / rr2;
    const secondary =
      land.height * (land.kind === 'mountain' ? 0.42 : 0.46) * Math.pow(t2, 1.25);
    if (secondary > h) h = secondary;
  }

  return h > 0 ? h : 0;
}

/** Highest solid surface at a world position, 0 over open water. */
export function terrainHeightAt(x: number, z: number): number {
  let height = 0;
  for (const m of LANDMARKS) {
    if (Math.abs(x - m.x) > m.radius * 1.2 || Math.abs(z - m.z) > m.radius * 1.2) continue;
    const h = landHeightAt(m, x, z);
    if (h > height) height = h;
  }
  return height;
}
