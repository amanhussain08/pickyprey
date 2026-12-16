// Pure driving-assistance logic (no DOM / WebGL) so it can be unit-tested with Node.
// Units: metres, seconds, m/s, m/s^2.
import { EGO_FRONT, EGO_HALF_W, clamp } from './util.js';

export const AI = {
  aComfort: 2.6,      // comfortable braking
  aHard: 6.5,         // strong braking used in signal "dilemma" situations
  aMax: 9.0,          // physical maximum (emergency)
  aStop: 1.4,         // gentle deceleration used when approaching a stop point
  tReact: 0.35,       // sensing + actuation latency assumed by the planner
  stopMargin: 1.0,    // stop this far before the stop line (m)
  egoLen: 4.6,
};

export const stoppingDistance = (v, a, tReact = AI.tReact) => v * tReact + (v * v) / (2 * a);
export const requiredDecel = (v, d) => (d <= 0.05 ? Infinity : (v * v) / (2 * d));

/**
 * Decide how to treat a traffic signal ahead.
 * sig: { color: 'red'|'yellow'|'green'|'unknown', toRed: seconds until the signal is red (or null) }
 * v: ego speed; dStop: front bumper -> stop line; dClear: front bumper -> far side of the intersection + car length
 */
export function signalDecision({ sig, v, dStop, dClear }) {
  if (dStop < -0.5) return { action: 'proceed', reason: 'Past stop line', urgency: 'none' };
  const dComf = stoppingDistance(v, AI.aComfort);
  const dHard = stoppingDistance(v, AI.aHard);
  const tClear = dClear / Math.max(v, 0.5);
  const color = sig.color;
  if (color === 'red') {
    if (dStop < dHard * 0.6 && v > 4) return { action: 'proceed', reason: 'Too close to stop safely - clearing intersection', urgency: 'warn' };
    return { action: 'stop', reason: 'RED SIGNAL', urgency: dStop < dComf ? 'hard' : 'normal', dComf, dHard };
  }
  if (color === 'yellow') {
    const tLeft = sig.toRed != null ? sig.toRed : 1.5;
    if (dStop >= dComf) return { action: 'stop', reason: 'YELLOW SIGNAL - stopping', urgency: 'normal', dComf, dHard };
    if (v > 2 && tClear <= tLeft) return { action: 'proceed', reason: 'Clearing before red', urgency: 'none' };
    if (dStop >= dHard * 0.9) return { action: 'stop', reason: 'YELLOW SIGNAL - hard stop', urgency: 'hard', dComf, dHard };
    return { action: 'proceed', reason: 'Too close to stop safely', urgency: 'warn' };
  }
  if (color === 'green') {
    if (sig.toRed != null && sig.toRed <= 5.0) {
      const tLeft = sig.toRed;
      const label = sig.toRed <= 2.5 ? 'SIGNAL ABOUT TO TURN RED' : 'SIGNAL WILL TURN RED - braking early';
      if (tClear <= tLeft) return { action: 'proceed', reason: 'Will clear before red', urgency: 'none' };
      if (dStop >= dComf * 0.95) return { action: 'stop', reason: label, urgency: 'normal', dComf, dHard, predicted: true };
      if (dStop >= dHard) return { action: 'stop', reason: label, urgency: 'hard', dComf, dHard, predicted: true };
      return { action: 'proceed', reason: 'Too close to stop safely', urgency: 'warn' };
    }
    return { action: 'proceed', reason: 'GREEN', urgency: 'none' };
  }
  return { action: 'caution', reason: 'SIGNAL UNKNOWN - proceeding cautiously', urgency: 'warn' };
}

/** Acceleration command that brings the car to rest d metres ahead (kinematic, smooth). */
export function stopAccel(v, d, vTarget) {
  if (d <= 0.2) return v > 0.15 ? -AI.aMax * 0.6 : -2.5;           // at the point: hold with brake
  const aReq = (v * v) / (2 * d);
  if (v > 0.6 && aReq > AI.aStop * 0.65) return -Math.min(AI.aMax, aReq * 1.08);
  const vcap = Math.min(vTarget, Math.sqrt(2 * AI.aStop * d));
  return cruiseAccel(v, Math.max(vcap, 0), 1.2);
}

export function cruiseAccel(v, vTarget, aMax = 2.0) {
  return clamp(0.9 * (vTarget - v), -3.0, aMax);
}

/** Adaptive-cruise style car following. */
export function followAccel({ v, gap, vLead, headway = 1.6, g0 = 5.0 }) {
  const gDes = g0 + headway * v;
  if (gap > gDes * 2.2) return { a: Infinity, gDes, active: false };
  const a = 0.28 * (gap - gDes) + 0.95 * (vLead - v);
  return { a: clamp(a, -4.5, 1.6), gDes, active: true };
}

/** Circles approximating an object's footprint at time t (constant-velocity prediction). */
export function objectCircles(o, t) {
  const cx = o.x + o.vx * t, cz = o.z + o.vz * t;
  const len = o.len || 0, r = o.r || 0.5;
  if (len <= 2 * r + 0.1) return [{ x: cx, z: cz, r }];
  const psi = o.psi != null ? o.psi : Math.atan2(o.vx, o.vz);
  const n = Math.ceil(len / (1.8 * r)) + 1, out = [];
  for (let i = 0; i < n; i++) {
    const off = -len / 2 + r + (i * (len - 2 * r)) / (n - 1);
    out.push({ x: cx + Math.sin(psi) * off, z: cz + Math.cos(psi) * off, r });
  }
  return out;
}

/**
 * Predict collisions of the ego vehicle along its planned path against moving/static objects.
 * pathAt(s) -> {x, z, psi}; objects: [{id, kind, x, z, vx, vz, r, len, psi}]
 * Returns the earliest threat (or null) plus the full list.
 */
export function predictCollisions({ pathAt, v, objects, horizon = 5.0, dt = 0.1, marginLat = 0.45, marginFront = 0.8 }) {
  const vp = Math.max(v, 2.5);
  const threats = new Map();
  for (let t = 0; t <= horizon + 1e-9; t += dt) {
    const s = vp * t;
    const p = pathAt(s);
    const sn = Math.sin(p.psi), cs = Math.cos(p.psi);
    for (const o of objects) {
      if (threats.has(o.id)) continue;
      for (const c of objectCircles(o, t)) {
        const dx = c.x - p.x, dz = c.z - p.z;
        const f = dx * sn + dz * cs;           // along ego heading (from ego centre)
        const l = dx * cs - dz * sn;           // lateral (left positive)
        if (Math.abs(l) < EGO_HALF_W + c.r + marginLat && f > -1.0 - c.r && f < EGO_FRONT + c.r + marginFront) {
          threats.set(o.id, { obj: o, t, s, f, l, vof: o.vx * sn + o.vz * cs });
          break;
        }
      }
    }
  }
  const list = [...threats.values()].sort((a, b) => a.t - b.t);
  return { first: list[0] || null, list };
}

/** Convert a predicted collision into a braking demand. */
export function threatResponse({ threat, v }) {
  if (!threat) return { level: 'none', accel: Infinity };
  // closing speed / distance relative to the object (a leader driving away needs less braking)
  const vof = Math.max(0, threat.vof || 0);
  const vRel = Math.max(0.1, v - vof);
  const relDist = Math.max(0.05, threat.s - vof * threat.t - 1.4);
  const aReq = (vRel * vRel) / (2 * relDist);
  const t = threat.t;
  if (v < 0.6) {
    return { level: t < 3.0 ? 'brake' : 'alert', accel: t < 3.0 ? -3.0 : Infinity, aReq: 0, ttc: t, dBrake: relDist };
  }
  if (aReq > 4.8 || (t < 1.3 && v > 2.0)) return { level: 'emergency', accel: -AI.aMax, aReq, ttc: t, dBrake: relDist };
  if (aReq > 0.9 || t < 2.6) return { level: 'brake', accel: -Math.min(AI.aMax, aReq * 1.25 + 0.4), aReq, ttc: t, dBrake: relDist };
  return { level: 'alert', accel: Infinity, aReq, ttc: t, dBrake: relDist };
}

export const ALERT_TEXT = {
  pedestrian: 'PEDESTRIAN DETECTED',
  animal: 'ANIMAL CROSSING',
  obstacle: 'OBSTACLE AHEAD',
  vehicle: 'VEHICLE AHEAD',
};

/** Severity ordering used when fusing sources: the more conservative wins. */
export const SIGNAL_SEVERITY = { green: 0, unknown: 1, yellow: 2, red: 3 };
export function fuseSignals(sources) {
  let best = null;
  for (const s of sources) {
    if (!s) continue;
    if (!best || SIGNAL_SEVERITY[s.color] > SIGNAL_SEVERITY[best.color]) best = s;
  }
  return best;
}
