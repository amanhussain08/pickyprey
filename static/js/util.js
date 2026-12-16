// Shared constants and small math helpers.
export const S = 120;            // distance between intersection centres (m)
export const ROAD_HALF = 8;      // half road width = intersection half size (m)
export const BOX = ROAD_HALF;
export const LANE_OFF = [2.3, 5.7];   // lane-centre offsets from the road centre line (to the driver's LEFT: left-hand traffic)
export const STOP_D = 13.0;      // stop line distance from the node centre (m)
export const CAR_LEN = 4.5;
export const EGO_FRONT = 2.3;    // centre -> front bumper
export const EGO_HALF_W = 0.95;
export const TAU = Math.PI * 2;

export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const sign = (v) => (v < 0 ? -1 : 1);
export const rad = (d) => (d * Math.PI) / 180;
export const deg = (r) => (r * 180) / Math.PI;
export const wrapAngle = (a) => { a = (a + Math.PI) % TAU; if (a < 0) a += TAU; return a - Math.PI; };

// heading psi: forward = (sin psi, cos psi) in (x, z); left = (cos psi, -sin psi); psi + 90deg = turn LEFT.
export const fwdOf = (psi) => ({ x: Math.sin(psi), z: Math.cos(psi) });
export const leftOf = (psi) => ({ x: Math.cos(psi), z: -Math.sin(psi) });
export const kHeading = (k) => k * Math.PI / 2;
export const kOfHeading = (psi) => ((Math.round(psi / (Math.PI / 2)) % 4) + 4) % 4;

export function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const hash2 = (i, j, salt = 0) => {
  let h = (Math.imul(i | 0, 374761393) + Math.imul(j | 0, 668265263) + Math.imul(salt | 0, 2147483647)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0);
};

export const nodePos = (i, j) => ({ x: i * S, z: j * S });
export const nodeKey = (i, j) => `${i},${j}`;

export function intersectLines(p1, d1, p2, d2) {
  const det = d1.x * d2.z - d1.z * d2.x;
  if (Math.abs(det) < 1e-9) return null;
  const t = ((p2.x - p1.x) * d2.z - (p2.z - p1.z) * d2.x) / det;
  return { x: p1.x + d1.x * t, z: p1.z + d1.z * t };
}

export function bezier(p0, c, p2, n = 14) {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, u = 1 - t;
    out.push({ x: u * u * p0.x + 2 * u * t * c.x + t * t * p2.x, z: u * u * p0.z + 2 * u * t * c.z + t * t * p2.z });
  }
  return out;
}

export class Polyline {
  constructor(pts) {
    this.pts = pts;
    this.cum = [0];
    for (let i = 1; i < pts.length; i++) this.cum.push(this.cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
    this.length = this.cum[this.cum.length - 1];
  }
  at(s) {
    s = clamp(s, 0, this.length);
    let lo = 0, hi = this.cum.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (this.cum[m] <= s) lo = m; else hi = m; }
    const seg = this.cum[hi] - this.cum[lo] || 1e-9, t = (s - this.cum[lo]) / seg;
    const a = this.pts[lo], b = this.pts[hi];
    return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, psi: Math.atan2(b.x - a.x, b.z - a.z) };
  }
  // nearest point: returns {s, dist}
  project(x, z, sHint = 0, window = 80) {
    let best = { s: 0, dist: Infinity };
    for (let i = 0; i < this.pts.length - 1; i++) {
      if (this.cum[i + 1] < sHint - 20 || this.cum[i] > sHint + window) continue;
      const a = this.pts[i], b = this.pts[i + 1];
      const dx = b.x - a.x, dz = b.z - a.z, L2 = dx * dx + dz * dz || 1e-9;
      const t = clamp(((x - a.x) * dx + (z - a.z) * dz) / L2, 0, 1);
      const px = a.x + dx * t, pz = a.z + dz * t, d = Math.hypot(x - px, z - pz);
      if (d < best.dist) best = { s: this.cum[i] + t * Math.sqrt(L2), dist: d };
    }
    return best;
  }
}

/** Geometry of the next intersection ahead of a vehicle at (x,z) travelling on cardinal heading k. */
export function approachNode(x, z, k, front = EGO_FRONT) {
  const f = fwdOf(kHeading(k));
  const s = x * f.x + z * f.z;
  const m = Math.ceil((s - BOX - 2.3) / S);
  const nodeS = m * S;
  let i, j;
  if (k === 0) { j = m; i = Math.round(x / S); }
  else if (k === 2) { j = -m; i = Math.round(x / S); }
  else if (k === 1) { i = m; j = Math.round(z / S); }
  else { i = -m; j = Math.round(z / S); }
  const sf = s + front;
  return {
    i, j, k, s, nodeS,
    dStop: nodeS - STOP_D - sf,           // front bumper -> stop line
    dEntry: nodeS - BOX - sf,             // front bumper -> intersection box
    dClear: nodeS + BOX - sf + 4.6,       // front bumper -> box exit + one car length
    inside: sf > nodeS - BOX && s - 2.3 < nodeS + BOX,
  };
}

export function laneOffsetOf(x, z, k) {
  // lateral offset (to the left of travel) from the road centre line, plus the nearest lane index
  const l = leftOf(kHeading(k));
  const c = k % 2 === 0 ? x : z;           // coordinate across the road
  const centre = Math.round(c / S) * S;
  const off = (c - centre) * (k % 2 === 0 ? l.x : l.z);
  return { off, lane: Math.abs(off - LANE_OFF[0]) <= Math.abs(off - LANE_OFF[1]) ? 0 : 1 };
}
