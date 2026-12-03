export const MAX_LEVEL = 30;
export const XP_PER_KILL = 300;
export const MONEY_PER_KILL = 220;
export const XP_PER_ASSIST = 120;
export const MONEY_PER_ASSIST = 60;
export const STARTING_MONEY = 500;

/** Total XP required to reach `level` (level 1 = 0). */
export function xpForLevel(level: number): number {
  if (level <= 1) return 0;
  return Math.round(400 * Math.pow(level - 1, 1.25));
}

export function levelFromXp(xp: number): number {
  let l = 1;
  while (l < MAX_LEVEL && xp >= xpForLevel(l + 1)) l++;
  return l;
}

export interface LevelInfo {
  level: number;
  xp: number;
  into: number;
  need: number;
  pct: number;
  next: number;
}

export function levelInfo(xp: number): LevelInfo {
  const level = levelFromXp(xp);
  const base = xpForLevel(level);
  const next = xpForLevel(level + 1);
  const need = Math.max(1, next - base);
  return {
    level,
    xp,
    into: Math.max(0, xp - base),
    need,
    pct: level >= MAX_LEVEL ? 1 : Math.min(1, (xp - base) / need),
    next,
  };
}
