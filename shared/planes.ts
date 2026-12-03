export interface PlaneSpec {
  id: string;
  name: string;
  tier: number;
  level: number;
  price: number;
  /** Top speed in metres per second. */
  speed: number;
  /** Thrust acceleration. */
  accel: number;
  /** Max turn rate at full agility (rad/s). */
  turn: number;
  hp: number;
  dmg: number;
  /** Shots per second. */
  fireRate: number;
  bulletSpeed: number;
  body: string;
  accent: string;
  scale: number;
  tagline: string;
}

export const PLANES: PlaneSpec[] = [
  {
    id: 'falcon',
    name: 'FALCON T-1',
    tier: 1,
    level: 1,
    price: 0,
    speed: 152,
    accel: 46,
    turn: 1.5,
    hp: 100,
    dmg: 9,
    fireRate: 6,
    bulletSpeed: 430,
    body: '#c8d4dd',
    accent: '#5ee0ff',
    scale: 0.94,
    tagline: 'The dependable trainer. Free with every pilot licence.',
  },
  {
    id: 'hornet',
    name: 'HORNET F-2',
    tier: 2,
    level: 2,
    price: 600,
    speed: 166,
    accel: 53,
    turn: 1.46,
    hp: 108,
    dmg: 10,
    fireRate: 6.6,
    bulletSpeed: 452,
    body: '#e8b84b',
    accent: '#ff7b3d',
    scale: 0.98,
    tagline: 'Light interceptor with a sting. A solid first upgrade.',
  },
  {
    id: 'viper',
    name: 'VIPER F-4',
    tier: 3,
    level: 4,
    price: 1600,
    speed: 184,
    accel: 59,
    turn: 1.56,
    hp: 106,
    dmg: 11,
    fireRate: 7.2,
    bulletSpeed: 472,
    body: '#d9563f',
    accent: '#ffd166',
    scale: 1.0,
    tagline: 'Fast, twitchy and built for pilots who never fly straight.',
  },
  {
    id: 'spectre',
    name: 'SPECTRE F-6',
    tier: 3,
    level: 6,
    price: 3500,
    speed: 178,
    accel: 57,
    turn: 1.76,
    hp: 122,
    dmg: 9,
    fireRate: 9,
    bulletSpeed: 440,
    body: '#5a4b7c',
    accent: '#b391ff',
    scale: 1.04,
    tagline: 'Twin cannon gunship. Shreds anything inside its cone.',
  },
  {
    id: 'sabre',
    name: 'SABRE X',
    tier: 4,
    level: 9,
    price: 7000,
    speed: 200,
    accel: 64,
    turn: 1.5,
    hp: 118,
    dmg: 13,
    fireRate: 6.2,
    bulletSpeed: 502,
    body: '#b9c3c9',
    accent: '#63f5c0',
    scale: 1.02,
    tagline: 'High-altitude predator with a long, hard-hitting reach.',
  },
  {
    id: 'raptor',
    name: 'RAPTOR V',
    tier: 4,
    level: 12,
    price: 12000,
    speed: 212,
    accel: 70,
    turn: 1.62,
    hp: 132,
    dmg: 14,
    fireRate: 6.6,
    bulletSpeed: 522,
    body: '#3d4857',
    accent: '#ff5fa2',
    scale: 1.05,
    tagline: 'Next-gen air superiority frame. Speed, armour and teeth.',
  },
  {
    id: 'nighthawk',
    name: 'NIGHTHAWK',
    tier: 5,
    level: 16,
    price: 20000,
    speed: 206,
    accel: 66,
    turn: 1.52,
    hp: 152,
    dmg: 16,
    fireRate: 5.2,
    bulletSpeed: 540,
    body: '#232b33',
    accent: '#7cf0d0',
    scale: 1.1,
    tagline: 'Stealth gunship. Barely visible until your wing falls off.',
  },
  {
    id: 'tempest',
    name: 'TEMPEST ZERO',
    tier: 5,
    level: 20,
    price: 35000,
    speed: 228,
    accel: 77,
    turn: 1.72,
    hp: 142,
    dmg: 17,
    fireRate: 7,
    bulletSpeed: 566,
    body: '#2f3b2f',
    accent: '#ffe066',
    scale: 1.08,
    tagline: 'Experimental apex fighter. The sky belongs to you.',
  },
];

export const PLANE_BY_ID: Record<string, PlaneSpec> = Object.fromEntries(PLANES.map((p) => [p.id, p]));
export const DEFAULT_PLANE = 'falcon';

export function planeOf(id: string | undefined | null): PlaneSpec {
  return (id && PLANE_BY_ID[id]) || PLANE_BY_ID[DEFAULT_PLANE];
}
