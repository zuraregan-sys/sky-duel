export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];

export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const rnd = (a: number, b: number) => a + Math.random() * (b - a);

export const v3 = (x = 0, y = 0, z = 0): Vec3 => [x, y, z];
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
export const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

export function norm(a: Vec3): Vec3 {
  const l = len(a);
  if (l < 1e-6) return [0, 0, -1];
  return [a[0] / l, a[1] / l, a[2] / l];
}

export function lerpVec(a: Vec3, b: Vec3, t: number): Vec3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** Quaternion helpers. Order is [x, y, z, w]; forward is -Z, up is +Y. */

export function qMul(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

export function qConj(q: Quat): Quat {
  return [-q[0], -q[1], -q[2], q[3]];
}

export function qNormalize(q: Quat): Quat {
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

export function qAxis(axis: Vec3, angle: number): Quat {
  const h = angle * 0.5;
  const s = Math.sin(h);
  const a = norm(axis);
  return [a[0] * s, a[1] * s, a[2] * s, Math.cos(h)];
}

export function qRotate(q: Quat, v: Vec3): Vec3 {
  const [x, y, z, w] = q;
  // t = 2 * cross(q.xyz, v)
  const tx = 2 * (y * v[2] - z * v[1]);
  const ty = 2 * (z * v[0] - x * v[2]);
  const tz = 2 * (x * v[1] - y * v[0]);
  return [
    v[0] + w * tx + (y * tz - z * ty),
    v[1] + w * ty + (z * tx - x * tz),
    v[2] + w * tz + (x * ty - y * tx),
  ];
}

export const qForward = (q: Quat): Vec3 => qRotate(q, [0, 0, -1]);
export const qUp = (q: Quat): Vec3 => qRotate(q, [0, 1, 0]);
export const qRight = (q: Quat): Vec3 => qRotate(q, [1, 0, 0]);

function qFromBasis(x: Vec3, y: Vec3, z: Vec3): Quat {
  const m00 = x[0], m01 = y[0], m02 = z[0];
  const m10 = x[1], m11 = y[1], m12 = z[1];
  const m20 = x[2], m21 = y[2], m22 = z[2];
  const tr = m00 + m11 + m22;
  let qx: number, qy: number, qz: number, qw: number;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    qw = 0.25 * s;
    qx = (m21 - m12) / s;
    qy = (m02 - m20) / s;
    qz = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    qw = (m21 - m12) / s;
    qx = 0.25 * s;
    qy = (m01 + m10) / s;
    qz = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    qw = (m02 - m20) / s;
    qx = (m01 + m10) / s;
    qy = 0.25 * s;
    qz = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    qw = (m10 - m01) / s;
    qx = (m02 + m20) / s;
    qy = (m12 + m21) / s;
    qz = 0.25 * s;
  }
  return qNormalize([qx, qy, qz, qw]);
}

/** Orientation whose nose (-Z) points along `dir`, with an optional roll in radians. */
export function qLookDir(dir: Vec3, roll = 0): Quat {
  const f = norm(dir);
  const back: Vec3 = [-f[0], -f[1], -f[2]];
  const worldUp: Vec3 = Math.abs(back[1]) > 0.999 ? [0, 0, 1] : [0, 1, 0];
  const right = norm(cross(worldUp, back));
  const up = cross(back, right);
  const q = qFromBasis(right, up, back);
  return roll ? qMul(q, qAxis([0, 0, 1], roll)) : q;
}

/**
 * Orientation looking along `dir` while keeping the supplied up hint. Unlike
 * qLookDir, this does not snap to world up when the nose passes through the
 * vertical, so loops and inverted flight stay smooth.
 */
export function qLookDirWithUp(dir: Vec3, upHint: Vec3): Quat {
  const f = norm(dir);
  const back: Vec3 = [-f[0], -f[1], -f[2]];
  let up = norm(upHint);
  const along = dot(up, back);
  up = norm([up[0] - back[0] * along, up[1] - back[1] * along, up[2] - back[2] * along]);
  if (len(up) < 1e-4) {
    up = Math.abs(back[0]) < 0.9 ? norm(cross(back, [1, 0, 0])) : norm(cross(back, [0, 0, 1]));
  }
  const right = norm(cross(up, back));
  const realUp = cross(back, right);
  return qFromBasis(right, realUp, back);
}

export function qAngle(a: Quat, b: Quat): number {
  const d = Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]);
  return 2 * Math.acos(Math.min(1, d));
}

export function qSlerp(a: Quat, b: Quat, t: number): Quat {
  let cos = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  let bb = b;
  if (cos < 0) {
    cos = -cos;
    bb = [-b[0], -b[1], -b[2], -b[3]];
  }
  if (cos > 0.9995) {
    return qNormalize([
      a[0] + (bb[0] - a[0]) * t,
      a[1] + (bb[1] - a[1]) * t,
      a[2] + (bb[2] - a[2]) * t,
      a[3] + (bb[3] - a[3]) * t,
    ]);
  }
  const theta = Math.acos(cos);
  const sin = Math.sin(theta);
  const wa = Math.sin((1 - t) * theta) / sin;
  const wb = Math.sin(t * theta) / sin;
  return qNormalize([a[0] * wa + bb[0] * wb, a[1] * wa + bb[1] * wb, a[2] * wa + bb[2] * wb, a[3] * wa + bb[3] * wb]);
}

export function qRotateTowards(q: Quat, target: Quat, maxAngle: number): Quat {
  const angle = qAngle(q, target);
  if (angle <= maxAngle || angle < 1e-5) return target;
  return qSlerp(q, target, maxAngle / angle);
}

/** Rotate a direction vector towards `to` by at most maxAngle radians. */
export function rotateDirTowards(from: Vec3, to: Vec3, maxAngle: number): Vec3 {
  const a = norm(from);
  const b = norm(to);
  const d = clamp(dot(a, b), -1, 1);
  const angle = Math.acos(d);
  if (angle <= maxAngle) return b;
  const axis = cross(a, b);
  if (len(axis) < 1e-5) return b;
  const q = qAxis(axis, maxAngle);
  return qRotate(q, a);
}

/** Deterministic 32 bit hash -> 0..1 */
export function hash01(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 100000) / 100000;
}
