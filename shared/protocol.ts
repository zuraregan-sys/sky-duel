import type { Quat, Vec3 } from './math';
import type { HitZone, Systems } from './damage';

export type WeatherKind = 'clear' | 'cloudy' | 'rain' | 'storm';

export interface Profile {
  id: string;
  name: string;
  xp: number;
  money: number;
  owned: string[];
  plane: string;
  kills: number;
  deaths: number;
}

export interface RosterEntry {
  id: string;
  name: string;
  bot: boolean;
  plane: string;
  level: number;
  kills: number;
  deaths: number;
}

/** Compact per-player snapshot: [id, x, y, z, qx, qy, qz, qw, speed, hp, alive, kills, deaths] */
export type SnapshotEntry = [string, number, number, number, number, number, number, number, number, number, number, number, number];

export interface SnapshotMsg {
  t: 's';
  now: number;
  pl: SnapshotEntry[];
}

export type ServerMsg =
  | { t: 'boot'; now: number }
  | { t: 'welcome'; id: string; you: Profile; roster: RosterEntry[]; self: { p: Vec3; q: Quat; plane: string } }
  | { t: 'roster'; players: RosterEntry[] }
  | SnapshotMsg
  | { t: 'shot'; id: string; p: Vec3; d: Vec3; s: number; n?: number }
  | { t: 'lock'; target: string | null; pct: number; ready: boolean; ammo: number; reload?: number; reason?: string; reasonKey?: string; lockTime?: number }
  | { t: 'warn'; from: string; pct: number; ready: boolean; lockTime: number; missile?: boolean }
  | { t: 'msl'; id: string; o: string; target: string; p: Vec3; d: Vec3; s: number; burn: number; seeker: boolean }
  | { t: 'mslend'; id: string; p: Vec3; hit: string | null; water?: boolean }
  | { t: 'weather'; kind: WeatherKind; until: number }
  | { t: 'lightning'; p: Vec3; hit: string | null }
  | { t: 'dmg'; id: string; hp: number; by: string | null; zone: HitZone; p: Vec3 }
  | { t: 'sys'; id: string; sys: Systems }
  | { t: 'kill'; killer: string | null; victim: string; killerName: string; victimName: string; victimPlane: string; pos: Vec3; reason: string; zone?: HitZone }
  | { t: 'you'; you: Profile }
  | { t: 'levelup'; level: number; unlocked: string[] }
  | { t: 'spawn'; p: Vec3; q: Quat; plane: string }
  | { t: 'notice'; text: string; key?: string; vars?: Record<string, string | number>; reasonKey?: string }
  | { t: 'buy'; ok: boolean; plane: string; error?: string }
  | { t: 'pong'; ts: number };

export type ClientMsg =
  | { t: 'hello'; id: string; name: string; plane: string }
  | { t: 'state'; p: Vec3; q: Quat; s: number; th: number; g?: number }
  | { t: 'shot'; p: Vec3; d: Vec3; n?: number }
  | { t: 'hit'; target: string; dmg: number; local: Vec3 }
  | { t: 'lock'; target: string }
  | { t: 'missile'; target: string }
  | { t: 'crash'; terrain?: boolean }
  | { t: 'respawn' }
  | { t: 'hangar' }
  | { t: 'reset' }
  | { t: 'buy'; plane: string }
  | { t: 'select'; plane: string }
  | { t: 'ping'; ts: number };

export const WS_PATH = '/ws';
