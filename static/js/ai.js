// AI driving assistant: safety envelope (signals, hazards, following distance, V2X cautions, sensor-failure
// degradation) + an optional autopilot that follows navigation turns through the simulated city.
import {
  S, BOX, STOP_D, LANE_OFF, EGO_FRONT, clamp, deg, rad, fwdOf, leftOf, kHeading, kOfHeading, approachNode, laneOffsetOf, wrapAngle,
} from './util.js';
import {
  AI, ALERT_TEXT, signalDecision, stopAccel, cruiseAccel, followAccel, predictCollisions, threatResponse,
} from './logic.js';
import { buildSegment } from './paths.js';

const WHEELBASE = 2.7, STEER_RATIO = 15;

// ====================================================================================== safety envelope
export class AIAssist {
  constructor(perception, world) {
    this.p = perception; this.world = world;
    this.last = null;
    this.waitStart = 0;
  }

  evaluate({ ego, pathAt, vCruise, settings, now }) {
    const out = {
      accelLimit: Infinity, speedCap: Infinity, alerts: [], braking: 'none', hold: null, signal: null, threat: null, follow: null,
      objectSensing: true, signalSensing: true, degraded: null, intervene: false, reasons: [],
    };
    if (!settings.aiAssist) { this.last = out; return out; }
    const v = Math.max(0, ego.v);
    const h = this.p.health();
    const vision = this.p.cameraUsable();
    const radarOk = !this.p.faults.radar;

    // ---- sensor health / graceful degradation
    const objectSensing = radarOk || (vision && this.p.yoloAvailable());
    const sig0 = this.p.signalAhead(ego);
    const signalSensing = vision || !!sig0.v2i;
    out.objectSensing = objectSensing; out.signalSensing = signalSensing;
    if (!objectSensing) {
      // nothing can detect pedestrians / vehicles any more: the autopilot performs a minimal-risk stop,
      // a human driver is limited to walking-pace-plus and asked to take over
      out.degraded = 'critical';
      out.alerts.push({ text: settings.aiDrive ? 'SENSOR FAILURE - STOPPING, TAKE OVER' : 'SENSOR FAILURE - DRIVE CAREFULLY', level: 'danger' });
      if (settings.aiDrive) {
        out.speedCap = 0;
        out.accelLimit = Math.min(out.accelLimit, v > 0.3 ? -2.4 : -2.0);
        out.reasons.push('object sensing lost: controlled stop');
      } else out.speedCap = Math.min(out.speedCap, 8.3);
    } else if (!radarOk) {
      out.degraded = 'radar';
      out.alerts.push({ text: 'RADAR FAULT - CAMERA ONLY, SPEED LIMITED', level: 'warn' });
      out.speedCap = Math.min(out.speedCap, 8.3);
    } else if (!signalSensing) {
      out.degraded = 'signal';
      out.alerts.push({ text: 'SIGNAL RECOGNITION OFFLINE', level: 'warn' });
    } else if (!vision) {
      out.degraded = 'camera';
      out.alerts.push({ text: 'CAMERA OFFLINE - USING V2I', level: 'info' });
    }

    const tracks = this.p.tracks;
    // ---- traffic signal
    const ap = sig0.ap;
    out.signal = { ...sig0, ap: undefined };
    out.signalApproach = { dStop: ap.dStop, dClear: ap.dClear, inside: ap.inside, i: ap.i, j: ap.j, k: ap.k };
    if (ap.dStop > -0.5 && ap.dStop < 150) {
      let sigUse = sig0;
      if (!signalSensing) sigUse = { color: 'unknown' };
      const dec = signalDecision({ sig: sigUse, v, dStop: ap.dStop, dClear: ap.dClear });
      // "unknown" only matters close to the line (the camera / V2I normally know the state much earlier)
      if (dec.action === 'caution' && signalSensing && ap.dStop > 45) dec.action = 'proceed';
      out.signalDecision = dec;
      if (dec.action === 'stop') {
        const dTarget = Math.max(0, ap.dStop - AI.stopMargin);
        const a = stopAccel(v, dTarget, vCruise);
        out.accelLimit = Math.min(out.accelLimit, a);
        out.reasons.push(dec.reason);
        if (a < -0.4 || v < 0.5) out.alerts.push({ text: dec.reason.includes('RED') || dec.reason.includes('YELLOW') ? dec.reason : dec.reason, level: dec.predicted ? 'warn' : 'info', icon: 'signal' });
        if (a < -0.4) out.braking = a < -4 ? 'controlled-hard' : 'controlled';
        out.stopTarget = dTarget;
      } else if (dec.action === 'caution') {
        out.speedCap = Math.min(out.speedCap, ap.dStop < 45 ? 4.5 : 8);
        out.alerts.push({ text: dec.reason, level: 'warn', icon: 'signal' });
      } else if (dec.action === 'proceed' && ap.dStop < 9 && v < 3.0 && sigUse.color !== 'red') {
        // light is green (or we are creeping): verify the junction is clear before moving off
        const blockers = this.junctionOccupants(tracks, ap);
        if (blockers.length) {
          out.accelLimit = Math.min(out.accelLimit, -2.5);
          out.hold = 'WAITING: PATH NOT CLEAR';
          out.alerts.push({ text: `PATH NOT CLEAR (${blockers[0].kind.toUpperCase()})`, level: 'warn' });
        }
      }
    }

    // ---- hazards: predicted collisions along the planned path
    const objs = [];
    for (const t of tracks) {
      if (t.f < -2 || t.range > 100) continue;
      objs.push({ id: t.id, kind: t.kind, sub: t.sub, x: t.x, z: t.z, vx: t.vx, vz: t.vz, r: t.kind === 'vehicle' ? Math.max(0.8, (t.w || 1.8) / 2) : t.r, len: t.len, psi: t.psi, label: t.sub, src: t.src, conf: t.conf });
    }
    // V2V hazards the sensors cannot see yet (around a corner / behind a building)
    for (const hzd of this.p.activeV2vHazards(ego)) {
      const dx = hzd.x - ego.x, dz = hzd.z - ego.z, s = Math.sin(ego.psi), c = Math.cos(ego.psi);
      const f = dx * s + dz * c, l = dx * c - dz * s;
      if (f > -4 && f < 85 && Math.abs(l) < 12) {
        out.speedCap = Math.min(out.speedCap, hzd.kind === 'accident' ? 5.5 : 6.9);
        out.alerts.push({ text: `V2V: ${hzd.kind.toUpperCase()} REPORTED AHEAD (${hzd.from})`, level: 'warn', icon: 'v2x' });
        const seen = objs.some((o) => Math.hypot(o.x - hzd.x, o.z - hzd.z) < 6);
        if (!seen && f > 0) objs.push({ id: `v2v-${hzd.from}-${Math.round(hzd.x)}`, kind: 'obstacle', sub: hzd.kind, x: hzd.x, z: hzd.z, vx: 0, vz: 0, r: 1.0, len: 0, src: ['v2v'], conf: 0.6 });
      }
    }
    const { first, list } = predictCollisions({ pathAt, v, objects: objs });
    if (first) {
      const resp = threatResponse({ threat: first, v });
      out.threat = { ...resp, obj: first.obj, distance: first.f };
      if (resp.level !== 'none') {
        const label = ALERT_TEXT[first.obj.kind] || 'OBSTACLE AHEAD';
        out.alerts.push({ text: first.obj.sub === 'cow' || first.obj.sub === 'dog' ? 'ANIMAL CROSSING' : label, level: resp.level === 'alert' ? 'warn' : 'danger', obj: first.obj });
        if (resp.level === 'emergency') { out.alerts.push({ text: 'EMERGENCY BRAKING', level: 'danger' }); out.braking = 'emergency'; }
        else if (resp.level === 'brake' && out.braking === 'none') out.braking = 'controlled';
        out.accelLimit = Math.min(out.accelLimit, resp.accel);
      }
    }
    out.threatCount = list.length;

    // ---- following distance (adaptive-cruise style) for the vehicle directly ahead
    let lead = null;
    for (const t of tracks) {
      if (t.kind !== 'vehicle' || t.f < 1 || t.range > 70) continue;
      const s = Math.sin(ego.psi), c = Math.cos(ego.psi);
      const lateral = (t.x - ego.x) * c - (t.z - ego.z) * s;
      const vof = t.vx * s + t.vz * c;
      if (Math.abs(lateral) > 1.7 || vof < -1) continue;
      const gap = t.f - EGO_FRONT - (t.len || 4.5) / 2;
      if (!lead || gap < lead.gap) lead = { gap, vLead: Math.max(0, vof), t };
    }
    if (lead) {
      const fa = followAccel({ v, gap: lead.gap, vLead: lead.vLead });
      out.follow = { gap: lead.gap, gDes: fa.gDes, active: fa.active, vLead: lead.vLead };
      if (fa.active) {
        out.accelLimit = Math.min(out.accelLimit, fa.a);
        if (lead.gap < fa.gDes * 0.8 && lead.gap < 14) out.alerts.push({ text: 'KEEP SAFE DISTANCE', level: 'info', icon: 'vehicle' });
      }
    }

    // speed cap -> accel limit
    if (out.speedCap < Infinity && v > out.speedCap) out.accelLimit = Math.min(out.accelLimit, cruiseAccel(v, out.speedCap));

    out.intervene = settings.autoBrake && out.accelLimit < -0.6;
    if (!settings.autoBrake) { out.wouldLimit = out.accelLimit; out.accelLimit = Infinity; out.speedCapSoft = out.speedCap; out.speedCap = Infinity; }
    this.last = out;
    return out;
  }

  junctionOccupants(tracks, ap) {
    const Nx = ap.i * S, Nz = ap.j * S, out = [];
    for (const t of tracks) {
      if (Math.abs(t.x - Nx) < BOX + 2 && Math.abs(t.z - Nz) < BOX + 2) {
        const sp = Math.hypot(t.vx, t.vz);
        if (t.kind === 'pedestrian' || t.kind === 'animal' || t.kind === 'obstacle' || sp > 0.8) out.push(t);
      }
    }
    // pedestrians on the crosswalk of the arm we are on
    const f = fwdOf(kHeading(ap.k));
    const Cx = Nx - f.x * (BOX + 2), Cz = Nz - f.z * (BOX + 2);
    for (const t of tracks) if (t.kind === 'pedestrian' && Math.hypot(t.x - Cx, t.z - Cz) < 11 && !out.includes(t)) out.push(t);
    return out;
  }
}

// ====================================================================================== autopilot
export class Autopilot {
  constructor(world) {
    this.world = world;
    this.active = false;
    this.seg = null; this.sProj = 0; this.laneOff = LANE_OFF[0];
    this.consumedAt = null; this.lastTurn = null; this.nav = null; this.scale = 40; this.laneChangeCool = 0;
    this.cruiseKmh = 45;
  }

  engage(ego) {
    const k = kOfHeading(ego.psi);
    const err = Math.abs(wrapAngle(ego.psi - kHeading(k)));
    if (err > rad(35)) return { ok: false, reason: 'Align the car with the road before engaging AI Drive.' };
    const { off, lane } = laneOffsetOf(ego.x, ego.z, k);
    if (off < 0.5 || off > 7.8) return { ok: false, reason: 'Move into a lane on the left side of the road first (left-hand traffic).' };
    this.laneOff = LANE_OFF[lane];
    this.active = true; this.consumedAt = null;
    this.buildNext(ego, k);
    return { ok: true };
  }

  disengage() { this.active = false; this.seg = null; }

  setNav(nav) { this.nav = nav; }

  decideTurn(dNodeSim) {
    const st = this.nav && this.nav.status === 'navigating' ? this.nav.next_step : null;
    if (!st || st.at_m === this.consumedAt) return 'straight';
    const t = st.type;
    if (!/left|right/.test(t)) return 'straight';
    const dStepSim = st.distance_m / Math.max(1, this.nav.scale || this.scale);
    if (dStepSim <= dNodeSim + 20) {
      this.consumedAt = st.at_m;
      return /left/.test(t) ? 'left' : 'right';
    }
    return 'straight';
  }

  buildNext(ego, k, forced = null) {
    let ap = approachNode(ego.x, ego.z, k);
    let { i, j } = ap;
    if (ap.inside) { const f = fwdOf(kHeading(k)); i += Math.round(f.x); j += Math.round(f.z); ap = { ...ap, nodeS: ap.nodeS + S }; }
    const dNode = ap.nodeS - ap.s;
    const turn = forced || this.decideTurn(dNode);
    this.lastTurn = turn;
    this.seg = buildSegment({ start: { x: ego.x, z: ego.z }, k, laneOff: this.laneOff, i, j, turn });
    this.sProj = 0;
  }

  /** Static obstacle ahead in our lane and the neighbouring lane is free -> change lane early. */
  maybeChangeLane(ego, tracks, ap) {
    if (this.laneChangeCool > 0 || this.seg.turn !== 'straight' && this.seg.entryS - this.sProj < 60) return;
    if (ap.inside || ap.dEntry < 30) return;                 // never change lane in / just before a junction
    const s = Math.sin(ego.psi), c = Math.cos(ego.psi);
    const mine = this.laneOff;
    const other = mine === LANE_OFF[0] ? LANE_OFF[1] : LANE_OFF[0];
    const shift = other - mine;                     // lateral shift to the left (+) / right (-)
    for (const t of tracks) {
      const speed = Math.hypot(t.vx, t.vz);
      if (speed > 0.6 || t.f < 6 || t.f > 60 || t.kind === 'pedestrian') continue;
      const l = (t.x - ego.x) * c - (t.z - ego.z) * s;
      if (Math.abs(l) > 1.9) continue;
      const blocked = tracks.some((o) => o !== t && o.f > -14 && o.f < t.f + 12 && Math.abs(((o.x - ego.x) * c - (o.z - ego.z) * s) - shift) < 2.5 && o.kind !== 'pedestrian');
      if (blocked) return;
      this.laneOff = other; this.laneChangeCool = 6;
      const k = this.seg.k;
      const { i, j } = this.seg;
      this.seg = buildSegment({ start: { x: ego.x, z: ego.z }, k, laneOff: other, i, j, turn: this.seg.turn });
      this.sProj = 0;
      return 'lane-change';
    }
    return null;
  }

  step(dt, ego, tracks) {
    this.laneChangeCool = Math.max(0, this.laneChangeCool - dt);
    const k = this.seg.k;
    const proj = this.seg.poly.project(ego.x, ego.z, this.sProj, 120);
    this.sProj = Math.max(this.sProj, proj.s);
    if (this.sProj > this.seg.exitS + 2) { this.buildNext(ego, this.seg.k2); }
    const ap = approachNode(ego.x, ego.z, this.seg.k);
    const note = this.maybeChangeLane(ego, tracks, ap);
    const poly = this.seg.poly;
    const v = Math.max(0, ego.v);
    const Ld = clamp(4.8 + 0.55 * v, 5.5, 16);
    const tgt = poly.at(Math.min(poly.length, this.sProj + Ld));
    const dx = tgt.x - ego.x, dz = tgt.z - ego.z, c = Math.cos(ego.psi), s = Math.sin(ego.psi);
    const lx = dx * c - dz * s, fx = dx * s + dz * c;
    const d2 = Math.max(4, lx * lx + fx * fx);
    const kappa = (2 * lx) / d2;                          // + = left
    const delta = Math.atan(WHEELBASE * kappa);
    const steerDeg = clamp(-deg(delta) * STEER_RATIO, -430, 430);
    // speed plan
    let vT = Math.min(this.cruiseKmh, 50) / 3.6;
    const seg = this.seg;
    if (seg.turn !== 'straight') {
      const dEntry = seg.entryS - this.sProj - EGO_FRONT;
      if (dEntry > 0) vT = Math.min(vT, Math.sqrt(5.2 * 5.2 + 2 * 2.0 * dEntry));
      else if (this.sProj < seg.exitS) vT = Math.min(vT, 5.2);
    }
    const pathAt = (ds) => { const q = poly.at(Math.min(poly.length, this.sProj + ds)); return q; };
    return { steerDeg, vTarget: vT, pathAt, laneChange: note, turn: seg.turn, node: { i: seg.i, j: seg.j } };
  }
}

/** Manual-driving predicted path: constant-curvature arc from the current steering angle. */
export function manualPathAt(ego) {
  const delta = rad(ego.steer / STEER_RATIO);
  const kappa = -Math.tan(delta) / WHEELBASE;      // + = left
  const { x: x0, z: z0, psi: p0 } = ego;
  return (s) => {
    if (Math.abs(kappa) < 1e-4) return { x: x0 + Math.sin(p0) * s, z: z0 + Math.cos(p0) * s, psi: p0 };
    const p = p0 + kappa * s;
    return { x: x0 + (Math.cos(p0) - Math.cos(p)) / kappa, z: z0 + (Math.sin(p) - Math.sin(p0)) / kappa, psi: p };
  };
}
