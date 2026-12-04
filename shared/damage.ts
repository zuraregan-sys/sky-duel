import type { PlaneKind } from './planes';

export type HitZone = 'wing' | 'engine' | 'pilot' | 'tail' | 'fuselage';

export interface Systems {
  engine: number;
  wingL: number;
  wingR: number;
  tail: number;
}

export const emptySystems = (): Systems => ({ engine: 0, wingL: 0, wingR: 0, tail: 0 });

export const MAX_SYSTEM_DAMAGE = 3;

/** Damage multiplier applied to hull HP for each hit zone. */
export const ZONE_MULT: Record<HitZone, number> = {
  pilot: 999,
  engine: 0.85,
  wing: 0.75,
  tail: 0.7,
  fuselage: 1,
};

/**
 * Classify an impact in the target's local space.
 * Local axes: +X right wing, +Y up, -Z nose (so +Z tail).
 * Aircraft are roughly: wings beyond |x| > 2.3, tail beyond z > 3.1,
 * prop engines in the nose (z < -2.7), jet engines at the rear (z > 2.0).
 */
/** Keep an impact on the airframe instead of out on the collision sphere. */
export function clampHitLocal(local: [number, number, number]): [number, number, number] {
  return [
    Math.max(-5.4, Math.min(5.4, local[0])),
    Math.max(-1.5, Math.min(1.1, local[1])),
    Math.max(-4.6, Math.min(4.5, local[2])),
  ];
}

export function classifyHit(raw: [number, number, number], kind: PlaneKind): HitZone {
  const [x, y, z] = clampHitLocal(raw);
  const ax = Math.abs(x);
  if (ax > 2.35) return 'wing';
  if (kind === 'jet' && z > 2.2 && ax < 1.25 && y < 0.65) return 'engine';
  if (z > 3.15 && ax < 2.2) return 'tail';
  if (kind === 'prop' && z < -2.7 && ax < 1.4) return 'engine';
  if (z > -2.2 && z < -0.35 && y > 0.35 && y < 1.5 && ax < 0.95) return 'pilot';
  return 'fuselage';
}

export function addZoneDamage(sys: Systems, zone: HitZone, localX: number): Systems {
  const next: Systems = { ...sys };
  if (zone === 'wing') {
    if (localX < 0) next.wingL = Math.min(MAX_SYSTEM_DAMAGE, next.wingL + 1);
    else next.wingR = Math.min(MAX_SYSTEM_DAMAGE, next.wingR + 1);
  } else if (zone === 'engine') {
    next.engine = Math.min(MAX_SYSTEM_DAMAGE, next.engine + 1);
  } else if (zone === 'tail') {
    next.tail = Math.min(MAX_SYSTEM_DAMAGE, next.tail + 1);
  }
  return next;
}

export function controlFactor(sys: Systems): number {
  const wing = Math.max(sys.wingL, sys.wingR) * 0.16 + Math.min(sys.wingL, sys.wingR) * 0.05;
  return Math.max(0.18, 1 - wing - sys.tail * 0.17);
}

export function engineFactor(sys: Systems): number {
  // A fully destroyed engine provides no thrust at all: the aircraft becomes a
  // glider until it hits the sea or terrain.
  if (sys.engine >= MAX_SYSTEM_DAMAGE) return 0;
  return Math.max(0, 1 - sys.engine * 0.28);
}

export function stabilityFactor(sys: Systems): number {
  return Math.max(0.08, 1 - (sys.wingL + sys.wingR) * 0.18);
}

export function worstSystem(sys: Systems): number {
  return Math.max(sys.engine, sys.wingL, sys.wingR, sys.tail);
}

export function systemsLabel(zone: HitZone): string {
  switch (zone) {
    case 'pilot':
      return 'PILOT';
    case 'engine':
      return 'ENGINE';
    case 'wing':
      return 'WING';
    case 'tail':
      return 'TAIL';
    default:
      return 'HULL';
  }
}
