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

/** Highest solid surface at a world position, 0 over open water. */
export function terrainHeightAt(x: number, z: number): number {
  let height = 0;
  for (const m of LANDMARKS) {
    const d = Math.hypot(x - m.x, z - m.z);
    if (d >= m.radius) continue;
    const t = 1 - d / m.radius;
    height = Math.max(height, m.height * Math.pow(t, 1.2));
  }
  return height;
}
