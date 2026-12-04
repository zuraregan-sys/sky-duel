/**
 * Aircraft geometry audit.
 *
 * Runs the real production generator (through Vite so the TypeScript imports
 * resolve exactly as in the app) and checks:
 *   - triangle winding / normals / caps for the custom builders
 *   - mirror symmetry with no negative scaling
 *   - aircraft-space deformation at zero, +max and -max flex
 *   - attached components following the same deformation
 *   - damage raycasting on both sides
 */
import { createServer } from 'vite';

// The model builder generates its detail textures from 2D canvases. Node has no
// DOM, so provide just enough of one for texture creation; no pixels are read.
const gradient = { addColorStop() {} };
const ctx = new Proxy(function () {}, {
  get(_target, prop) {
    if (prop === 'createLinearGradient' || prop === 'createRadialGradient') return () => gradient;
    if (prop === 'getImageData') return () => ({ data: new Uint8ClampedArray(4) });
    if (prop === 'measureText') return () => ({ width: 10 });
    return () => {};
  },
  set() {
    return true;
  },
});
globalThis.document = {
  createElement(tag) {
    if (tag !== 'canvas') return {};
    return { width: 1, height: 1, style: {}, getContext: () => ctx, toDataURL: () => '' };
  },
};

const server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' });
const models = await server.ssrLoadModule('/src/scene/models.ts');
const { PLANES } = await server.ssrLoadModule('/shared/planes.ts');
const THREE = await import('three');

const { createPlaneMesh, airframe, loftBody, wingGeometry, deformAircraftPoint } = models;

const FLEX_POS = 1.5;
const EPS = 1e-4;
let passed = 0;
const failures = [];

function check(ok, label, detail = '') {
  if (ok) passed++;
  else failures.push(`${label}${detail ? ` (${detail})` : ''}`);
}
function near(a, b, eps = EPS) {
  return Math.abs(a - b) <= eps;
}
function vecNear(a, b, eps = EPS) {
  return near(a[0], b[0], eps) && near(a[1], b[1], eps) && near(a[2], b[2], eps);
}

function signedVolume(geo) {
  const pos = geo.getAttribute('position');
  const index = geo.index;
  let v = 0;
  for (let i = 0; i < index.count; i += 3) {
    const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2);
    const ax = pos.getX(a), ay = pos.getY(a), az = pos.getZ(a);
    const bx = pos.getX(b), by = pos.getY(b), bz = pos.getZ(b);
    const cx = pos.getX(c), cy = pos.getY(c), cz = pos.getZ(c);
    v += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return v / 6;
}

function triangle(geo, i) {
  const pos = geo.getAttribute('position');
  const index = geo.index;
  const ia = index.getX(i), ib = index.getX(i + 1), ic = index.getX(i + 2);
  const a = [pos.getX(ia), pos.getY(ia), pos.getZ(ia)];
  const b = [pos.getX(ib), pos.getY(ib), pos.getZ(ib)];
  const c = [pos.getX(ic), pos.getY(ic), pos.getZ(ic)];
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  return { n, len: Math.hypot(n[0], n[1], n[2]), mid: [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3] };
}

function degenerateCount(geo) {
  let bad = 0;
  for (let i = 0; i < geo.index.count; i += 3) if (triangle(geo, i).len < 1e-7) bad++;
  return bad;
}

function stationCenterY(stations, z) {
  for (let i = 0; i < stations.length - 1; i++) {
    const a = stations[i], b = stations[i + 1];
    if (z >= a.z && z <= b.z) {
      const t = (z - a.z) / Math.max(0.001, b.z - a.z);
      return (a.y ?? 0) + ((b.y ?? 0) - (a.y ?? 0)) * t;
    }
  }
  return stations[0].y ?? 0;
}

function auditBody(spec, cfg) {
  const geo = loftBody(cfg.stations);
  const label = `${spec.id} body`;
  check(signedVolume(geo) > 0, `${label} volume/winding`, `${signedVolume(geo).toFixed(3)}`);
  check(degenerateCount(geo) === 0, `${label} degenerate triangles`);
  const zFront = cfg.stations[0].z;
  const zBack = cfg.stations[cfg.stations.length - 1].z;
  let capFront = 0, capBack = 0, sideIn = 0;
  for (let i = 0; i < geo.index.count; i += 3) {
    const { n, len, mid } = triangle(geo, i);
    if (len < 1e-7) continue;
    if (mid[2] < zFront - 0.02) {
      if (n[2] < 0) capFront++;
      else sideIn++;
    } else if (mid[2] > zBack + 0.02) {
      if (n[2] > 0) capBack++;
      else sideIn++;
    } else {
      const yc = stationCenterY(cfg.stations, mid[2]);
      if (n[0] * mid[0] + n[1] * (mid[1] - yc) <= 0) sideIn++;
    }
  }
  check(capFront > 0 && capBack > 0, `${label} caps face out`, `front ${capFront}, back ${capBack}`);
  check(sideIn === 0, `${label} side normals face out`, `${sideIn} inward`);
}

function auditWingBuilder(spec, cfg, name) {
  const span = cfg.span;
  for (const side of [1, -1]) {
    const geo = wingGeometry(cfg, side);
    const label = `${spec.id} ${name}${side < 0 ? ' left' : ' right'}`;
    check(signedVolume(geo) > 0, `${label} volume/winding`, `${signedVolume(geo).toFixed(3)}`);
    check(degenerateCount(geo) === 0, `${label} degenerate triangles`);
    let capRoot = 0, capTip = 0, sideIn = 0;
    for (let i = 0; i < geo.index.count; i += 3) {
      const { n, len, mid } = triangle(geo, i);
      if (len < 1e-7) continue;
      const ix = geo.index;
      const xa = geo.getAttribute('position').getX(ix.getX(i));
      const xb = geo.getAttribute('position').getX(ix.getX(i + 1));
      const xc = geo.getAttribute('position').getX(ix.getX(i + 2));
      const allRoot = Math.abs(xa) < 1e-4 && Math.abs(xb) < 1e-4 && Math.abs(xc) < 1e-4;
      const allTip = Math.abs(xa - side * span) < 1e-4 && Math.abs(xb - side * span) < 1e-4 && Math.abs(xc - side * span) < 1e-4;
      if (allRoot) {
        if (n[0] * side < 0) capRoot++;
        else sideIn++;
      } else if (allTip) {
        if (n[0] * side > 0) capTip++;
        else sideIn++;
      } else {
        const x = mid[0] * side;
        const t = x / span;
        const chord = cfg.style === 'elliptical'
          ? cfg.tip + (cfg.root - cfg.tip) * Math.sqrt(Math.max(0, 1 - t * t))
          : cfg.root + (cfg.tip - cfg.root) * t;
        const zc = cfg.sweep * t;
        const y0 = (() => {
          if (cfg.style === 'gull') return x < 1.7 ? x * 0.26 : 0.442 + (x - 1.7) * 0.02;
          if (cfg.style === 'swept' || cfg.style === 'delta') return x * 0.03;
          if (cfg.style === 'elliptical') return x * 0.035;
          return x * 0.02;
        })() * (cfg.rise ?? 1);
        const rx = Math.max(1e-4, (cfg.thickness * (1 - 0.48 * t)) / 2);
        const rz = Math.max(1e-4, chord / 2);
        const dy = mid[1] - y0;
        const dz = mid[2] - zc;
        // Outward section normal of the elliptical section, ignore the span
        // component introduced by sweep.
        if (n[1] * (dy / (rx * rx)) + n[2] * (dz / (rz * rz)) <= 0) sideIn++;
      }
    }
    check(capRoot > 0 && capTip > 0, `${label} caps face out`, `root ${capRoot}, tip ${capTip}`);
    check(sideIn === 0, `${label} side normals face out`, `${sideIn} inward`);
  }
  const right = wingGeometry(cfg, 1);
  const left = wingGeometry(cfg, -1);
  const rp = right.getAttribute('position');
  const lp = left.getAttribute('position');
  const rn = right.getAttribute('normal');
  const ln = left.getAttribute('normal');
  let mirrorOk = right.getAttribute('position').count === left.getAttribute('position').count;
  for (let i = 0; mirrorOk && i < rp.count; i++) {
    if (!near(lp.getX(i), -rp.getX(i)) || !near(lp.getY(i), rp.getY(i)) || !near(lp.getZ(i), rp.getZ(i))) mirrorOk = false;
    if (!near(ln.getX(i), -rn.getX(i)) || !near(ln.getY(i), rn.getY(i)) || !near(ln.getZ(i), rn.getZ(i))) mirrorOk = false;
  }
  check(mirrorOk, `${spec.id} ${name} mirrored geometry/normals`);
}

function auditBuilderWinding(spec, cfg) {
  auditBody(spec, cfg);
  auditWingBuilder(spec, cfg.wing, 'wing');
  const tailCfg = { span: cfg.tail.span, root: cfg.tail.root, tip: cfg.tail.tip, sweep: cfg.tail.sweep, thickness: 0.13, style: 'straight', rise: cfg.tail.rise ?? 1 };
  auditWingBuilder(spec, tailCfg, 'tail');
  const finCfg = { span: cfg.fin.height, root: cfg.fin.root, tip: cfg.fin.tip, sweep: cfg.fin.sweep, thickness: 0.14, style: cfg.fin.round ? 'elliptical' : 'straight' };
  auditWingBuilder(spec, finCfg, 'fin');
}

function aabb(mesh) {
  const a = mesh.geometry.getAttribute('aAircraft');
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < a.count; i++) {
    for (let k = 0; k < 3; k++) {
      const v = a.getComponent(i, k);
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  return { min, max };
}

function auditModel(spec) {
  const model = createPlaneMesh(spec);
  const g = model.group;
  g.updateMatrixWorld(true);
  const skin = [];
  const meshes = [];
  g.traverse((o) => {
    if (!o.isMesh) return;
    meshes.push(o);
    if (o.userData.skin) skin.push(o);
  });
  const label = spec.id;
  check(skin.length >= 12, `${label} skin meshes present`, `${skin.length}`);
  check(meshes.every((m) => m.matrixWorld.determinant() > 0), `${label} no negative mesh scale`);

  // Per-vertex aircraft-space rest data and mesh-local round trip.
  let roundTrip = true;
  let normalOk = true;
  let finite = true;
  const restTemps = [];
  for (const m of skin) {
    const rest = m.geometry.getAttribute('aAircraft');
    const restN = m.geometry.getAttribute('aAircraftNormal');
    const pos = m.geometry.getAttribute('position');
    check(!!rest && !!restN && rest.count === pos.count && restN.count === pos.count, `${label} skin rest attributes`);
    if (!rest || !restN) {
      roundTrip = false;
      continue;
    }
    const inv = m.userData.restToLocal;
    const restAt = inv.clone().invert();
    const v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i += 7) {
      const p = new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(restAt);
      if (!near(p.x, rest.getX(i), 2e-4) || !near(p.y, rest.getY(i), 2e-4) || !near(p.z, rest.getZ(i), 2e-4)) roundTrip = false;
      const nl = Math.hypot(restN.getX(i), restN.getY(i), restN.getZ(i));
      if (!near(nl, 1, 2e-3)) normalOk = false;
    }
    restTemps.push({ m, rest, restN });
  }
  check(roundTrip, `${label} aircraft-local rest round trip`);
  check(normalOk, `${label} aircraft-space normals normalised`);

  // Paired mirror meshes (wings, stabilisers, twin fins). Compare rest data
  // and deformation in aircraft space at zero, + and - flex.
  const bboxes = skin.map((m) => ({ m, bbox: aabb(m) }));
  const pairs = [];
  const used = new Set();
  for (let i = 0; i < bboxes.length; i++) {
    if (used.has(i)) continue;
    const A = bboxes[i];
    // Fins are tall (maxY > 0.6); their left/right pair is canted rather than
    // a simple mirror, so pair-check only the wings and stabilisers here.
    // Small boxes (flaps, tips) are translated copies, not mirrored shells.
    if (A.bbox.max[1] > 0.6 || A.m.geometry.getAttribute('aAircraft').count !== 488) continue;
    for (let j = i + 1; j < bboxes.length; j++) {
      if (used.has(j)) continue;
      const B = bboxes[j];
      if (B.bbox.max[1] > 0.6 || B.m.geometry.getAttribute('aAircraft').count !== 488) continue;
      if (
        near(A.bbox.max[0], -B.bbox.min[0], 0.02) &&
        near(-A.bbox.min[0], B.bbox.max[0], 0.02) &&
        near(A.bbox.max[1], B.bbox.max[1], 0.02) &&
        near(A.bbox.min[1], B.bbox.min[1], 0.02) &&
        near(A.bbox.max[2], B.bbox.max[2], 0.02) &&
        near(A.bbox.min[2], B.bbox.min[2], 0.02)
      ) {
        pairs.push([A, B]);
        used.add(i);
        used.add(j);
        break;
      }
    }
  }
  check(pairs.length >= 2, `${label} mirrored mesh pairs`, `${pairs.length}`);
  let pairOk = true;
  let deformOk = true;
  for (const [A, B] of pairs) {
    const ar = A.m.geometry.getAttribute('aAircraft');
    const br = B.m.geometry.getAttribute('aAircraft');
    if (ar.count !== br.count) {
      pairOk = false;
      continue;
    }
    for (let i = 0; i < ar.count; i += 5) {
      if (!near(ar.getX(i), -br.getX(i), 2e-4) || !near(ar.getY(i), br.getY(i), 2e-4) || !near(ar.getZ(i), br.getZ(i), 2e-4)) pairOk = false;
      const z = ar.getZ(i);
      for (const f of [FLEX_POS, -FLEX_POS]) {
        // Pure lift/droop must be a mirror image.
        const aSym = deformAircraftPoint([ar.getX(i), ar.getY(i), z], 0, f);
        const bSym = deformAircraftPoint([br.getX(i), br.getY(i), z], 0, f);
        if (!near(aSym[0], -bSym[0], 2e-4) || !near(aSym[1], bSym[1], 2e-4) || !near(aSym[2], bSym[2], 2e-4)) deformOk = false;
        // The lateral bend is a shared translation of the two sides, not a
        // differential warp; both mirrored points move by the same dx.
        const fx = f * 0.6;
        const a = deformAircraftPoint([ar.getX(i), ar.getY(i), z], fx, f);
        const b = deformAircraftPoint([br.getX(i), br.getY(i), z], fx, f);
        const sharedLateral = 2 * fx * z * z * 0.009;
        if (!near(a[0] + b[0], sharedLateral, 2e-4) || !near(a[1], b[1], 2e-4) || !near(a[2], b[2], 2e-4)) deformOk = false;
      }
    }
  }
  check(pairOk, `${label} mirrored rest vertices`);
  check(deformOk, `${label} mirrored deformation`);

  // Deformation signs and bounds on every skin vertex.
  let signOk = true;
  let boundOk = true;
  for (const { rest } of restTemps) {
    for (let i = 0; i < rest.count; i += 11) {
      const p = [rest.getX(i), rest.getY(i), rest.getZ(i)];
      const up = deformAircraftPoint(p, 0, FLEX_POS);
      const down = deformAircraftPoint(p, 0, -FLEX_POS);
      if (Math.abs(p[0]) > 3.5 && !(up[1] > p[1] - 1e-6 && down[1] < p[1] + 1e-6)) signOk = false;
      if (Math.abs(p[0]) < 0.5 && Math.abs(p[2]) > 3.5 && !(up[1] < p[1] + 1e-6)) signOk = false;
      if (![up[0], up[1], up[2], down[0], down[1], down[2]].every(Number.isFinite)) finite = false;
      const disp = Math.hypot(up[0] - p[0], up[1] - p[1], up[2] - p[2]);
      if (disp > 3.5) boundOk = false;
    }
  }
  check(signOk, `${label} flex sign (wingtips lift, long stations droop)`);
  check(finite, `${label} deformation finite at +/- max`);
  check(boundOk, `${label} deformation stays bounded`);

  // Attached arrays follow the helper.
  model.flex.value.set(0, 0);
  model.applyFlex();
  const muzzles0 = model.muzzles.map((p) => [...p]);
  const fire0 = model.firePoints.map((p) => [...p]);
  model.flex.value.set(0.7, FLEX_POS);
  model.applyFlex();
  let attachOk = true;
  for (let i = 0; i < muzzles0.length; i++) {
    const want = deformAircraftPoint(muzzles0[i], 0.7, FLEX_POS);
    if (!vecNear(model.muzzles[i], want, 1e-4)) attachOk = false;
  }
  for (let i = 0; i < fire0.length; i++) {
    const want = deformAircraftPoint(fire0[i], 0.7, FLEX_POS);
    if (!vecNear(model.firePoints[i], want, 1e-4)) attachOk = false;
  }
  check(attachOk, `${label} muzzles/fire points follow the airframe`);
  model.flex.value.set(0, 0);
  model.applyFlex();

  // Damage attachment points follow the same deformation (holes on both sides).
  for (let i = 0; i < 3; i++) model.addHole([3.2, 0.3, -0.1], 'wing');
  for (let i = 0; i < 3; i++) model.addHole([-3.2, 0.3, -0.1], 'wing');
  const hole0 = model.holePoints.map((p) => [...p]);
  check(hole0.length > 0, `${label} holes generated on both wings`);
  check(model.holes.children.some((c) => c.userData.side === 'R') && model.holes.children.some((c) => c.userData.side === 'L'), `${label} holes on left and right`);
  model.flex.value.set(0.7, FLEX_POS);
  model.applyFlex();
  let holeFollow = true;
  for (let i = 0; i < hole0.length; i++) {
    const want = deformAircraftPoint(hole0[i], 0.7, FLEX_POS);
    if (!vecNear(model.holePoints[i], want, 1e-4)) holeFollow = false;
  }
  check(holeFollow, `${label} hole smoke points follow the airframe`);
  model.flex.value.set(0, 0);
  model.applyFlex();

  // Damage raycasting hits both wings from above and reports upward normals.
  const wingPairs = pairs.filter(([A, B]) => Math.max(A.bbox.max[0], -B.bbox.min[0]) > 3);
  check(wingPairs.length >= 1, `${label} wing pair found`);
  if (wingPairs.length) {
    const [A, B] = wingPairs[0];
    for (const entry of [A, B]) {
      const m = entry.m;
      const rest = m.geometry.getAttribute('aAircraft');
      let best = null;
      const span = Math.max(entry.bbox.max[0], -entry.bbox.min[0]);
      for (let i = 0; i < rest.count; i++) {
        const x = Math.abs(rest.getX(i));
        if (x < 2 || x > span - 0.4) continue;
        const y = rest.getY(i);
        if (!best || y > best.y) best = { x: rest.getX(i), y, z: rest.getZ(i) };
      }
      if (!best) continue;
      const origin = new THREE.Vector3(best.x, best.y + 4, best.z).applyMatrix4(g.matrixWorld);
      const dir = new THREE.Vector3(0, -1, 0).transformDirection(g.matrixWorld).normalize();
      const ray = new THREE.Raycaster(origin, dir);
      const hits = ray.intersectObject(m, false);
      check(hits.length > 0, `${label} raycast ${entry === A ? 'right' : 'left'} wing`);
      if (hits.length) {
        const n = hits[0].face.normal.clone().transformDirection(m.matrixWorld).normalize();
        check(n.y > 0.1, `${label} raycast ${entry === A ? 'right' : 'left'} wing normal up`, `${n.y.toFixed(2)}`);
      }
    }
  }
}

for (const spec of PLANES) {
  const cfg = airframe(spec);
  auditBuilderWinding(spec, cfg);
  auditModel(spec);
}

await server.close();

console.log(`\nGeometry audit: ${passed} checks passed, ${failures.length} failed.`);
if (failures.length) {
  for (const f of failures.slice(0, 40)) console.error('FAIL:', f);
  if (failures.length > 40) console.error(`... and ${failures.length - 40} more`);
  process.exit(1);
}
console.log('PASS: all eight aircraft');
