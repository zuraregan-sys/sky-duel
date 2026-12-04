export type PlaneKind = 'prop' | 'jet';
export type WingStyle = 'straight' | 'elliptical' | 'gull' | 'swept' | 'delta';
export type TailStyle = 'single' | 'twin';
export type DecalStyle = 'stripes' | 'raf' | 'hinomaru' | 'star' | 'usaf' | 'none';
export type GunSample = 'fifty' | 'light' | 'medium' | 'heavy' | 'vulcan';

export interface PlaneModel {
  kind: PlaneKind;
  wing: WingStyle;
  tail: TailStyle;
  engines: 1 | 2;
  canopy: 'bubble' | 'framed';
  scale: number;
  decal: DecalStyle;
}

export interface WeaponProfile {
  /** Which recorded weapon report this airframe fires. */
  sample: GunSample;
  /** Pitch multiplier relative to the base recorded shot. */
  pitch: number;
  /** Loudness trim. */
  gain: number;
  lowpass: number;
  highpass: number;
  /** Low-frequency pressure-layer gain. */
  body: number;
  tracer: string;
  flash: string;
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
  /** Number of guided missiles carried. */
  missiles: number;
  /** All-aspect seeker; false means rear-aspect only. */
  allAspectMissiles: boolean;
  missileLabel: string;
  /** Shots per second. */
  fireRate: number;
  /** Trigger pulls (salvos) carried before reloading. */
  ammo: number;
  /** Number of barrels that fire together (visual salvo). */
  guns: number;
  /** Human-readable armament, e.g. "6 x .50 CAL". */
  gunLabel: string;
  /** Per-aircraft acoustic and visual weapon signature. */
  weapon: WeaponProfile;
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
    dmg: 4.2,
    fireRate: 14,
    ammo: 210,
    missiles: 0,
    allAspectMissiles: false,
    missileLabel: '',
    guns: 6,
    gunLabel: '6 x .50 CAL',
    weapon: { sample: 'fifty', pitch: 1.04, gain: 0.66, lowpass: 12500, highpass: 950, body: 0.38, tracer: '#ffe6a3', flash: '#ffd36e' },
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
    speed: 155,
    accel: 49,
    turn: 1.49,
    hp: 108,
    dmg: 7.1,
    fireRate: 8.6,
    ammo: 108,
    missiles: 0,
    allAspectMissiles: false,
    missileLabel: '',
    guns: 6,
    gunLabel: '2 x 20MM + 4 x .303',
    weapon: { sample: 'medium', pitch: 0.86, gain: 0.8, lowpass: 7600, highpass: 380, body: 0.72, tracer: '#ffc76a', flash: '#ffb04a' },
    bulletSpeed: 440,
    stall: 0.33,
    body: '#6f7c4c',
    accent: '#c9a15c',
    tagline: 'Elliptical wings and razor turns. A clear step up from the Mustang.',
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
    speed: 160,
    accel: 51,
    turn: 1.54,
    hp: 112,
    dmg: 8.8,
    fireRate: 7.4,
    ammo: 84,
    missiles: 0,
    allAspectMissiles: false,
    missileLabel: '',
    guns: 4,
    gunLabel: '2 x 20MM + 2 x 7.7MM',
    weapon: { sample: 'medium', pitch: 1.0, gain: 0.72, lowpass: 8800, highpass: 620, body: 0.5, tracer: '#ffb3c7', flash: '#ff9b8a' },
    bulletSpeed: 450,
    stall: 0.32,
    body: '#d6cfba',
    accent: '#b23a2c',
    tagline: 'Featherweight dogfighter. Carries its energy through every turn.',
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
    speed: 166,
    accel: 54,
    turn: 1.57,
    hp: 118,
    dmg: 5.9,
    fireRate: 12,
    ammo: 168,
    missiles: 0,
    allAspectMissiles: false,
    missileLabel: '',
    guns: 6,
    gunLabel: '6 x .50 CAL',
    weapon: { sample: 'fifty', pitch: 0.92, gain: 0.84, lowpass: 7200, highpass: 340, body: 0.84, tracer: '#ffcf78', flash: '#ffb452' },
    bulletSpeed: 460,
    stall: 0.32,
    body: '#2f4266',
    accent: '#e6e0d2',
    tagline: 'Gull-wing heavy fighter. More armour, more cannon, more speed.',
    model: { kind: 'prop', wing: 'gull', tail: 'single', engines: 1, canopy: 'framed', scale: 1.02, decal: 'usaf' },
  },
  {
    id: 'sabre',
    name: 'F-86 SABRE',
    short: 'SABRE',
    era: '1949 · USA',
    tier: 4,
    level: 9,
    price: 7000,
    speed: 176,
    accel: 58,
    turn: 1.59,
    hp: 122,
    dmg: 5.2,
    fireRate: 15,
    ammo: 210,
    missiles: 0,
    allAspectMissiles: false,
    missileLabel: '',
    guns: 6,
    gunLabel: '6 x .50 CAL',
    weapon: { sample: 'fifty', pitch: 1.22, gain: 0.66, lowpass: 11000, highpass: 1300, body: 0.3, tracer: '#dff4ff', flash: '#c9e8ff' },
    bulletSpeed: 480,
    stall: 0.31,
    body: '#cdd6dd',
    accent: '#e0b23a',
    tagline: 'First-generation jet. A clean jump in speed and firepower.',
    model: { kind: 'jet', wing: 'swept', tail: 'single', engines: 1, canopy: 'bubble', scale: 1.0, decal: 'usaf' },
  },
  {
    id: 'mig15',
    name: 'MIG-15',
    short: 'MIG-15',
    era: '1949 · USSR',
    tier: 4,
    level: 12,
    price: 12000,
    speed: 182,
    accel: 61,
    turn: 1.61,
    hp: 126,
    dmg: 24,
    fireRate: 3.4,
    ammo: 40,
    missiles: 0,
    allAspectMissiles: false,
    missileLabel: '',
    guns: 3,
    gunLabel: '1 x 37MM + 2 x 23MM',
    weapon: { sample: 'heavy', pitch: 0.72, gain: 1.0, lowpass: 4600, highpass: 160, body: 1.0, tracer: '#ff9440', flash: '#ff7f2e' },
    bulletSpeed: 495,
    stall: 0.31,
    body: '#b9c2c8',
    accent: '#c33a3a',
    tagline: 'Swept-wing interceptor. Climbs, turns and hits harder than the Sabre.',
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
    speed: 190,
    accel: 65,
    turn: 1.63,
    hp: 132,
    dmg: 5.6,
    fireRate: 16.5,
    ammo: 172,
    missiles: 2,
    allAspectMissiles: false,
    missileLabel: '2 x AIM-9 SIDEWINDER',
    guns: 1,
    gunLabel: '1 x 20MM VULCAN',
    weapon: { sample: 'vulcan', pitch: 1.05, gain: 0.58, lowpass: 9200, highpass: 950, body: 0.4, tracer: '#a8ffcf', flash: '#c2ffdc' },
    bulletSpeed: 510,
    stall: 0.30,
    body: '#5d6752',
    accent: '#d8c07a',
    tagline: 'Twin-engine heavyweight. More of everything the MiG offers.',
    model: { kind: 'jet', wing: 'swept', tail: 'twin', engines: 2, canopy: 'framed', scale: 1.08, decal: 'usaf' },
  },
  {
    id: 'raptor',
    name: 'F-22 RAPTOR',
    short: 'RAPTOR',
    era: '2005 · USA',
    tier: 5,
    level: 20,
    price: 35000,
    speed: 198,
    accel: 69,
    turn: 1.65,
    hp: 138,
    dmg: 5.5,
    fireRate: 18,
    ammo: 192,
    missiles: 2,
    allAspectMissiles: true,
    missileLabel: '2 x AIM-9X SIDEWINDER',
    guns: 1,
    gunLabel: '1 x 20MM VULCAN',
    weapon: { sample: 'vulcan', pitch: 1.26, gain: 0.54, lowpass: 11000, highpass: 1500, body: 0.26, tracer: '#a6e4ff', flash: '#9fdcff' },
    bulletSpeed: 525,
    stall: 0.30,
    body: '#7d858e',
    accent: '#4fd6e0',
    tagline: 'Apex stealth fighter. The final step of the line, and the best of everything.',
    model: { kind: 'jet', wing: 'delta', tail: 'twin', engines: 2, canopy: 'bubble', scale: 1.1, decal: 'none' },
  },
];

export const PLANE_BY_ID: Record<string, PlaneSpec> = Object.fromEntries(PLANES.map((p) => [p.id, p]));
export const DEFAULT_PLANE = 'mustang';

export function planeOf(id: string | undefined | null): PlaneSpec {
  return (id && PLANE_BY_ID[id]) || PLANE_BY_ID[DEFAULT_PLANE];
}

