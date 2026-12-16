// Lane geometry on the city grid: straight lane lines and left/right turn curves through intersections.
import { S, BOX, STOP_D, LANE_OFF, fwdOf, leftOf, kHeading, intersectLines, bezier, Polyline } from './util.js';

export const TURN_K = { left: 1, right: 3, straight: 0 };

/**
 * Build the path from `start` (a point on / near the lane) through intersection (i, j).
 * Returns { poly, k2, node, nextNode, entryS, exitS, stopS, turn }.
 */
export function buildSegment({ start, k, laneOff, i, j, turn = 'straight', tail = 60, exitLane = 0 }) {
  const f = fwdOf(kHeading(k)), l = leftOf(kHeading(k));
  const N = { x: i * S, z: j * S };
  const E = { x: N.x - f.x * BOX + l.x * laneOff, z: N.z - f.z * BOX + l.z * laneOff };
  const pts = [start];
  if (Math.hypot(E.x - start.x, E.z - start.z) > 0.5) pts.push(E); else pts[0] = E;
  let k2 = k;
  if (turn === 'straight') {
    pts.push({ x: N.x + f.x * BOX + l.x * laneOff, z: N.z + f.z * BOX + l.z * laneOff });
  } else {
    k2 = (k + TURN_K[turn]) % 4;
    const f2 = fwdOf(kHeading(k2)), l2 = leftOf(kHeading(k2));
    const off2 = LANE_OFF[exitLane];
    const X = { x: N.x + f2.x * BOX + l2.x * off2, z: N.z + f2.z * BOX + l2.z * off2 };
    const C = intersectLines(E, f, X, f2) || { x: (E.x + X.x) / 2, z: (E.z + X.z) / 2 };
    for (const p of bezier(E, C, X, 16).slice(1)) pts.push(p);
  }
  const f2 = fwdOf(kHeading(k2));
  const last = pts[pts.length - 1];
  pts.push({ x: last.x + f2.x * tail, z: last.z + f2.z * tail });
  const poly = new Polyline(pts);
  const entryS = poly.project(E.x, E.z, 0, 1e9).s;
  return {
    poly, k, k2, turn, i, j, entryS,
    exitS: poly.length - tail,
    stopS: entryS - (STOP_D - BOX),               // stop line, measured along the path
    nextNode: { i: i + Math.round(f2.x), j: j + Math.round(f2.z) },
    laneOff: turn === 'straight' ? laneOff : LANE_OFF[exitLane],
  };
}

/** Start point of the lane just after leaving node (i,j) in heading k. */
export function laneStart(i, j, k, laneOff) {
  const f = fwdOf(kHeading(k)), l = leftOf(kHeading(k));
  return { x: i * S + f.x * BOX + l.x * laneOff, z: j * S + f.z * BOX + l.z * laneOff };
}
