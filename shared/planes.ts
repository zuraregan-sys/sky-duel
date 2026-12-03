export type PlaneKind = 'prop' | 'jet';
export type WingStyle = 'straight' | 'elliptical' | 'gull' | 'swept' | 'delta';
export type TailStyle = 'single' | 'twin';
export type DecalStyle = 'stripes' | 'raf' | 'hinomaru' | 'star' | 'none';

export interface PlaneModel {
  kind: PlaneKind;
  wing: WingStyle;
  tail: TailStyle;
  engines: 1 | 2;
  canopy: 'bubble' | 'framed';
  scale: number;
  decal: DecalStyle;
}

export interface PlaneSpec {
  id: string;
  name: string;
  short: string;
  era: string;
  tier: number;
  level: number;
  price: number;
  /** Top speed in metres per second. */
  speed: number;
  /** Thrust acceleration. */
  accel: number;
  /** Base turn rate (rad/s) at low speed. */
  turn: number;
  hp: number;
  dmg: number;
  /** Shots per second. */
  fireRate: number;
  bulletSpeed: number;
  /** Speed below which lift collapses, as a fraction of top speed. */
  stall: number;
  body: string;
  accent: string;
  tagline: string;
  model: PlaneModel;
}

export const PLANES: PlaneSpec[] = [
  {
    id: 'mustang',
    name: 'P-51 MUSTANG',
    short: 'MUSTANG',
    era: '1944 · USA',
    tier: 1,
    level: 1,
    price: 0,
    speed: 150,
    accel: 47,
    turn: 1.45,
    hp: 105,
    dmg: 9.5,
    fireRate: 6,
    bulletSpeed: 430,
    stall: 0.34,
    body: '#d9dee3',
    accent: '#c8402f',
    tagline: 'Bare-metal legend. Fast, forgiving and free with every pilot licence.',
    model: { kind: 'prop', wing: 'straight', tail: 'single', engines: 1, canopy: 'bubble', scale: 0.98, decal: 'stripes' },
  },
  {
    id: 'spitfire',
    name: 'SPITFIRE MK IX',
    short: 'SPITFIRE',
    era: '1943 · UK',
    tier: 2,
    level: 2,
    price: 600,
    speed: 154,
    accel: 48,
    turn: 1.62,
    hp: 96,
    dmg: 9,
    fireRate: 6.4,
    bulletSpeed: 430,
    stall: 0.32,
    body: '#6f7c4c',
    accent: '#c9a15c',
    tagline: 'Elliptical wings and razor turns. The classic dogfighter.',
    model: { kind: 'prop', wing: 'elliptical', tail: 'single', engines: 1, canopy: 'framed', scale: 0.96, decal: 'raf' },
  },
  {
    id: 'zero',
    name: 'A6M ZERO',
    short: 'ZERO',
    era: '1941 · Japan',
    tier: 3,
    level: 4,
    price: 1600,
    speed: 142,
    accel: 44,
    turn: 1.85,
    hp: 82,
    dmg: 8,
    fireRate: 7,
    bulletSpeed: 410,
    stall: 0.30,
    body: '#d6cfba',
    accent: '#b23a2c',
    tagline: 'Weightless and viciously agile. Fragile if you get caught.',
    model: { kind: 'prop', wing: 'straight', tail: 'single', engines: 1, canopy: 'framed', scale: 0.94, decal: 'hinomaru' },
  },
  {
    id: 'corsair',
    name: 'F4U CORSAIR',
    short: 'CORSAIR',
    era: '1943 · USA',
    tier: 3,
    level: 6,
    price: 3500,
    speed: 160,
    accel: 52,
    turn: 1.52,
    hp: 122,
    dmg: 12,
    fireRate: 5.5,
    bulletSpeed: 450,
    stall: 0.35,
    body: '#2f4266',
    accent: '#e6e0d2',
    tagline: 'Gull-wing brawler. Heavy cannons, thick skin, mean dive.',
    model: { kind: 'prop', wing: 'gull', tail: 'single', engines: 1, canopy: 'framed', scale: 1.02, decal: 'none' },
  },
  {
    id: 'sabre',
    name: 'F-86 SABRE',
    short: 'SABRE',
    era: '1949 · USA',
    tier: 4,
    level: 9,
    price: 7000,
    speed: 196,
    accel: 64,
    turn: 1.42,
    hp: 112,
    dmg: 11,
    fireRate: 8,
    bulletSpeed: 540,
    stall: 0.31,
    body: '#cdd6dd',
    accent: '#e0b23a',
    tagline: 'First-generation jet. Swept wings, screaming dive, six guns.',
    model: { kind: 'jet', wing: 'swept', tail: 'single', engines: 1, canopy: 'bubble', scale: 1.0, decal: 'stripes' },
  },
  {
    id: 'mig15',
    name: 'MIG-15',
    short: 'MIG-15',
    era: '1949 · USSR',
    tier: 4,
    level: 12,
    price: 12000,
    speed: 190,
    accel: 62,
    turn: 1.55,
    hp: 104,
    dmg: 13,
    fireRate: 6.5,
    bulletSpeed: 520,
    stall: 0.30,
    body: '#b9c2c8',
    accent: '#c33a3a',
    tagline: 'Sabre’s rival. Climbs like a rocket and turns on a coin.',
    model: { kind: 'jet', wing: 'swept', tail: 'single', engines: 1, canopy: 'framed', scale: 1.0, decal: 'star' },
  },
  {
    id: 'phantom',
    name: 'F-4 PHANTOM II',
    short: 'PHANTOM',
    era: '1960 · USA',
    tier: 5,
    level: 16,
    price: 20000,
    speed: 210,
    accel: 70,
    turn: 1.38,
    hp: 138,
    dmg: 14,
    fireRate: 7,
    bulletSpeed: 560,
    stall: 0.32,
    body: '#5d6752',
    accent: '#d8c07a',
    tagline: 'Twin-engine heavyweight. Two tails, two engines, no mercy.',
    model: { kind: 'jet', wing: 'swept', tail: 'twin', engines: 2, canopy: 'framed', scale: 1.08, decal: 'none' },
  },
  {
    id: 'raptor',
    name: 'F-22 RAPTOR',
    short: 'RAPTOR',
    era: '2005 · USA',
    tier: 5,
    level: 20,
    price: 35000,
    speed: 228,
    accel: 80,
    turn: 1.5,
    hp: 145,
    dmg: 16,
    fireRate: 8,
    bulletSpeed: 600,
    stall: 0.31,
    body: '#7d858e',
    accent: '#4fd6e0',
    tagline: 'Apex stealth fighter. Thrust vectoring, twin tails, total dominance.',
    model: { kind: 'jet', wing: 'delta', tail: 'twin', engines: 2, canopy: 'bubble', scale: 1.1, decal: 'none' },
  },
];

export const PLANE_BY_ID: Record<string, PlaneSpec> = Object.fromEntries(PLANES.map((p) => [p.id, p]));
export const DEFAULT_PLANE = 'mustang';

export function planeOf(id: string | undefined | null): PlaneSpec {
  return (id && PLANE_BY_ID[id]) || PLANE_BY_ID[DEFAULT_PLANE];
}

