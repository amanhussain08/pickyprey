// Dynamic actors: other cars / buses / trucks / auto-rickshaws / bikes (IDM car-following, obey signals),
// pedestrians (sidewalk walkers + signal-aware crosswalk users), animals and road obstacles.
import * as THREE from 'three';
import { makeCar, makePerson, makeAnimal, makeObstacle, CAR_COLORS, paint } from './models.js';
import { S, BOX, ROAD_HALF, LANE_OFF, STOP_D, clamp, fwdOf, leftOf, kHeading, kOfHeading, mulberry32, nodeKey } from './util.js';
import { buildSegment, laneStart } from './paths.js';

const KIND_TABLE = [['sedan', 30], ['hatch', 22], ['suv', 16], ['bus', 7], ['truck', 6], ['rickshaw', 12], ['bike', 7]];
const DESIRED = { sedan: [11, 14], hatch: [10, 13.5], suv: [11, 14], bus: [8.5, 10.5], truck: [8.5, 10.5], rickshaw: [7, 9], bike: [10, 13] };
const WIDTH = { sedan: 1.8, hatch: 1.7, suv: 1.9, bus: 2.5, truck: 2.4, rickshaw: 1.4, bike: 0.8 };

function pickKind(r) {
  let tot = KIND_TABLE.reduce((a, b) => a + b[1], 0), x = r() * tot;
  for (const [k, w] of KIND_TABLE) { if ((x -= w) < 0) return k; }
  return 'sedan';
}

export class Actors {
  constructor(scene, world, signals, emit) {
    this.scene = scene; this.world = world; this.signals = signals; this.emit = emit || (() => {});
    this.npcs = []; this.peds = []; this.animals = []; this.obstacles = [];
    this.t = 0; this.nextId = 1; this.spawnClock = 0; this.pedClock = 0;
    this.targetNpc = 22; this.ambient = true; this.hazardClock = 25 + Math.random() * 30;
    this.group = new THREE.Group(); scene.add(this.group);
    this.objs = [];
    this.stats = { npc: 0, ped: 0, animals: 0 };
  }

  // ------------------------------------------------------------------ registry for sensors / IDM
  buildRegistry(ego) {
    const o = [];
    o.push({ id: 'ego', kind: 'vehicle', sub: 'ego', x: ego.x, z: ego.z, vx: Math.sin(ego.psi) * ego.v, vz: Math.cos(ego.psi) * ego.v, psi: ego.psi, r: 0.95, len: 4.6, w: 1.9 });
    for (const n of this.npcs) o.push(n.obj);
    for (const p of this.peds) o.push(p.obj);
    for (const a of this.animals) o.push(a.obj);
    for (const b of this.obstacles) o.push(b.obj);
    this.objs = o;
    return o;
  }

  // ------------------------------------------------------------------ main update
  update(dt, ego) {
    this.t += dt;
    this.buildRegistry(ego);
    for (const n of this.npcs) this.stepNpc(n, dt, ego);
    for (const p of this.peds) this.stepPed(p, dt, ego);
    for (const a of this.animals) this.stepAnimal(a, dt, ego);
    for (const b of this.obstacles) this.stepObstacle(b, dt);
    this.manage(dt, ego);
    this.stats = { npc: this.npcs.length, ped: this.peds.length, animals: this.animals.length };
  }

  manage(dt, ego) {
    // despawn far actors
    this.npcs = this.npcs.filter((n) => this.keep(n, ego, 340, () => n.mesh.userData));
    this.peds = this.peds.filter((p) => !p.done && this.keep(p, ego, 260));
    this.animals = this.animals.filter((a) => !a.done && this.keep(a, ego, 260));
    this.obstacles = this.obstacles.filter((b) => this.keep(b, ego, 420));
    this.spawnClock -= dt; this.pedClock -= dt;
    if (this.spawnClock <= 0 && this.npcs.length < this.targetNpc) { this.spawnClock = 0.35; this.spawnNpc(ego); }
    if (this.pedClock <= 0) { this.pedClock = 1.2; this.spawnAmbientPeds(ego); }
    if (this.ambient) {
      this.hazardClock -= dt;
      if (this.hazardClock <= 0) {
        this.hazardClock = 45 + Math.random() * 60;
        if (ego.speedKmh > 15) this.spawnCrossing(Math.random() < 0.55 ? 'pedestrian' : (Math.random() < 0.6 ? 'cow' : 'dog'), ego, 'normal');
      }
    }
  }

  keep(a, ego, maxDist) {
    const d = Math.hypot(a.obj.x - ego.x, a.obj.z - ego.z);
    if (d > maxDist) { this.dispose(a); return false; }
    return true;
  }

  dispose(a) {
    if (a.mesh) { this.group.remove(a.mesh); a.mesh.traverse((c) => { if (c.material && c.material.userData && c.material.userData.own) c.material.dispose(); }); }
  }

  // ------------------------------------------------------------------ NPC vehicles
  spawnNpc(ego) {
    const ci = Math.round((ego.x + (Math.random() - 0.5) * 520) / S), cj = Math.round((ego.z + (Math.random() - 0.5) * 520) / S);
    const k = Math.floor(Math.random() * 4);
    const kind = pickKind(Math.random);
    const lane = Math.random() < 0.6 ? 0 : 1;
    const laneOff = LANE_OFF[lane];
    // the vehicle enters the lane just after node (ci - f) and drives to node (ci, cj)
    const f = fwdOf(kHeading(k));
    const start = laneStart(ci - Math.round(f.x), cj - Math.round(f.z), k, laneOff);
    const s0 = 6 + Math.random() * (S - 2 * BOX - 20);
    const turn = Math.random() < 0.7 || kind === 'bus' || kind === 'truck' ? 'straight' : 'left';
    const seg = buildSegment({ start, k, laneOff, i: ci, j: cj, turn });
    const p = seg.poly.at(s0);
    if (Math.hypot(p.x - ego.x, p.z - ego.z) < 85 || Math.hypot(p.x - ego.x, p.z - ego.z) > 300) return;
    for (const o of this.objs) { if (Math.hypot(o.x - p.x, o.z - p.z) < 14) return; }
    const mesh = makeCar(kind, CAR_COLORS[Math.floor(Math.random() * CAR_COLORS.length)]);
    mesh.position.set(p.x, 0, p.z); mesh.rotation.y = p.psi;
    this.group.add(mesh);
    const [lo, hi] = DESIRED[kind];
    const id = `npc${this.nextId++}`;
    const n = {
      id, kind, mesh, seg, k, s: s0, v: 5 + Math.random() * 5, vDes: lo + Math.random() * (hi - lo), aMax: kind === 'bus' || kind === 'truck' ? 1.0 : 1.7,
      len: mesh.userData.length, wid: WIDTH[kind], connected: Math.random() < 0.5, name: `CV-${300 + (this.nextId % 700)}`,
      lastReport: 0, stuck: 0,
      obj: { id, kind: 'vehicle', sub: kind, x: p.x, z: p.z, vx: 0, vz: 0, psi: p.psi, r: WIDTH[kind] / 2, len: mesh.userData.length, w: WIDTH[kind] },
    };
    this.npcs.push(n);
  }

  stepNpc(n, dt, ego) {
    const poly = n.seg.poly;
    const p = poly.at(n.s);
    const f = { x: Math.sin(p.psi), z: Math.cos(p.psi) }, l = { x: Math.cos(p.psi), z: -Math.sin(p.psi) };
    let gap = Infinity, vLead = 0, leader = null;
    for (const o of this.objs) {
      if (o.id === n.id) continue;
      const dx = o.x - p.x, dz = o.z - p.z;
      if (Math.abs(dx) > 60 || Math.abs(dz) > 60) continue;
      const fw = dx * f.x + dz * f.z;
      if (fw < 0.5 || fw > 50) continue;
      const lat = dx * l.x + dz * l.z;
      const half = n.wid / 2 + (o.w ? o.w / 2 : o.r) + 0.4 + (o.kind === 'pedestrian' || o.kind === 'animal' ? 0.5 : 0);
      if (Math.abs(lat) > half) continue;
      const g = fw - n.len / 2 - (o.len ? Math.min(o.len / 2, 2.3) : o.r);
      if (g < gap) { gap = g; vLead = o.vx * f.x + o.vz * f.z; leader = o; }
    }
    // signal
    const seg = n.seg;
    let vDes = n.vDes;
    if (n.s < seg.entryS) {
      const st = this.signals.stateForHeading(seg.i, seg.j, n.k);
      const dStop = seg.stopS - (n.s + n.len / 2);
      if (dStop > -1.0) {
        const brakeD = (n.v * n.v) / (2 * 3.3);
        const stop = st.color === 'red' || (st.color === 'yellow' && dStop > brakeD + 1.5) ||
          (st.color === 'green' && st.toRed < 1.8 && dStop > brakeD + 3);
        if (stop && dStop < gap) { gap = Math.max(0.05, dStop); vLead = 0; leader = null; }
      }
      if (seg.turn !== 'straight') vDes = Math.min(vDes, Math.sqrt(30 + 2 * 2.0 * Math.max(0, seg.entryS - n.s)));
    } else if (n.s < seg.exitS && seg.turn !== 'straight') vDes = Math.min(vDes, 5.5);

    const a0 = n.aMax, b = 2.4, T = 1.3, s0 = 2.0;
    let a = a0 * (1 - Math.pow(n.v / Math.max(0.5, vDes), 4));
    if (gap < 90) {
      const dv = n.v - vLead;
      const sStar = s0 + Math.max(0, n.v * T + (n.v * dv) / (2 * Math.sqrt(a0 * b)));
      a -= a0 * Math.pow(sStar / Math.max(gap, 0.1), 2);
    }
    a = clamp(a, -8, a0);
    const vOld = n.v;
    n.v = Math.max(0, n.v + a * dt);
    if (gap < 0.8 && n.v > 0.3) n.v *= 0.5;
    n.s += n.v * dt;
    n.stuck = n.v < 0.2 ? n.stuck + dt : 0;
    if (n.stuck > 120) n.s = poly.length;   // force a re-plan / eventual despawn
    const q = poly.at(n.s);
    n.mesh.position.set(q.x, 0, q.z); n.mesh.rotation.y = q.psi;
    n.mesh.userData.spin(n.v * dt);
    n.mesh.userData.setBrake(a < -0.9 || (n.v < 0.3 && gap < 12));
    const o = n.obj; o.x = q.x; o.z = q.z; o.psi = q.psi; o.vx = Math.sin(q.psi) * n.v; o.vz = Math.cos(q.psi) * n.v;
    // V2V: connected cars warn others about pedestrians / animals / obstacles they are braking for
    if (n.connected && leader && ['pedestrian', 'animal', 'obstacle'].includes(leader.kind) && a < -1.5 && this.t - n.lastReport > 6) {
      n.lastReport = this.t;
      this.emit('V2V_HAZARD', `v2v/${n.name}/hazard`, n.name, { hazard: leader.kind, sub: leader.sub, x: +leader.x.toFixed(1), z: +leader.z.toFixed(1), dist: +gap.toFixed(1), braking: +(-a).toFixed(1) });
    }
    // next segment
    if (n.s >= poly.length - 8) {
      const nx = n.seg.nextNode;
      const turn = n.kind === 'bus' || n.kind === 'truck' ? 'straight' : (Math.random() < 0.72 ? 'straight' : 'left');
      n.k = n.seg.k2;
      n.seg = buildSegment({ start: { x: q.x, z: q.z }, k: n.k, laneOff: n.seg.laneOff, i: nx.i, j: nx.j, turn });
      n.s = 0;
    }
  }

  // ------------------------------------------------------------------ pedestrians
  spawnAmbientPeds(ego) {
    const walkers = this.peds.filter((p) => p.mode === 'walk').length;
    const crossers = this.peds.filter((p) => p.mode === 'cross').length;
    const ci = Math.round((ego.x + (Math.random() - 0.5) * 300) / S), cj = Math.round((ego.z + (Math.random() - 0.5) * 300) / S);
    if (walkers < 10 && Math.random() < 0.7) {
      const i = Math.floor((ego.x + (Math.random() - 0.5) * 260) / S), j = Math.floor((ego.z + (Math.random() - 0.5) * 260) / S);
      const x0 = i * S + 9.8, x1 = (i + 1) * S - 9.8, z0 = j * S + 9.8, z1 = (j + 1) * S - 9.8;
      const w = x1 - x0, d = z1 - z0;
      const loop = { x0, z0, w, d, P: 2 * (w + d) };
      const mesh = makePerson(Math.floor(Math.random() * 99)); this.group.add(mesh);
      const id = `ped${this.nextId++}`;
      const p = { id, mode: 'walk', mesh, loop, u: Math.random() * loop.P, dir: Math.random() < 0.5 ? 1 : -1, speed: 1.1 + Math.random() * 0.5,
        obj: { id, kind: 'pedestrian', sub: 'person', x: 0, z: 0, vx: 0, vz: 0, psi: 0, r: 0.35, len: 0 } };
      this.peds.push(p);
    }
    if (crossers < 4 && Math.random() < 0.55) {
      const k = Math.floor(Math.random() * 4);
      const f = fwdOf(kHeading(k)), l = leftOf(kHeading(k));
      const C = { x: ci * S - f.x * (BOX + 2.0), z: cj * S - f.z * (BOX + 2.0) };
      if (Math.hypot(C.x - ego.x, C.z - ego.z) < 30) return;
      const side = Math.random() < 0.5 ? 1 : -1;
      const from = { x: C.x + l.x * (ROAD_HALF + 1.4) * side, z: C.z + l.z * (ROAD_HALF + 1.4) * side };
      const to = { x: C.x - l.x * (ROAD_HALF + 1.4) * side, z: C.z - l.z * (ROAD_HALF + 1.4) * side };
      const mesh = makePerson(Math.floor(Math.random() * 99)); this.group.add(mesh);
      const id = `ped${this.nextId++}`;
      this.peds.push({ id, mode: 'cross', state: 'wait', mesh, from, to, node: { i: ci, j: cj }, axis: k % 2, speed: 1.35 + Math.random() * 0.3, u: 0, dist: Math.hypot(to.x - from.x, to.z - from.z),
        obj: { id, kind: 'pedestrian', sub: 'person', x: from.x, z: from.z, vx: 0, vz: 0, psi: 0, r: 0.35, len: 0 } });
    }
  }

  stepPed(p, dt, ego) {
    const o = p.obj;
    let nx = o.x, nz = o.z, vx = 0, vz = 0, speed = 0;
    if (p.mode === 'walk') {
      p.u = (p.u + p.dir * p.speed * dt + p.loop.P) % p.loop.P;
      const { x0, z0, w, d } = p.loop; let u = p.u, ps;
      if (u < w) ps = [x0 + u, z0, 1, 0]; else if (u < w + d) ps = [x0 + w, z0 + (u - w), 0, 1];
      else if (u < 2 * w + d) ps = [x0 + w - (u - w - d), z0 + d, -1, 0]; else ps = [x0, z0 + d - (u - 2 * w - d), 0, -1];
      nx = ps[0]; nz = ps[1]; vx = ps[2] * p.dir * p.speed; vz = ps[3] * p.dir * p.speed; speed = p.speed;
    } else if (p.mode === 'cross') {
      if (p.state === 'wait') {
        const st = this.signals.state(p.node.i, p.node.j, p.axis);
        if (st.color === 'red' && st.toGreen > 12.5) p.state = 'go';
        nx = p.from.x; nz = p.from.z;
      }
      if (p.state === 'go') {
        p.u += p.speed * dt;
        const t = clamp(p.u / p.dist, 0, 1);
        nx = p.from.x + (p.to.x - p.from.x) * t; nz = p.from.z + (p.to.z - p.from.z) * t;
        const dx = (p.to.x - p.from.x) / p.dist, dz = (p.to.z - p.from.z) / p.dist;
        vx = dx * p.speed; vz = dz * p.speed; speed = p.speed;
        if (t >= 1) p.done = true;
      }
    } else if (p.mode === 'script') {          // sudden crossing created by the scenario controls / ambient events
      p.u += p.speed * dt;
      const t = clamp(p.u / p.dist, 0, 1);
      nx = p.from.x + (p.to.x - p.from.x) * t; nz = p.from.z + (p.to.z - p.from.z) * t;
      vx = ((p.to.x - p.from.x) / p.dist) * p.speed; vz = ((p.to.z - p.from.z) / p.dist) * p.speed; speed = p.speed;
      if (t >= 1) p.done = true;
    }
    o.x = nx; o.z = nz; o.vx = vx; o.vz = vz;
    if (speed > 0) o.psi = Math.atan2(vx, vz);
    p.mesh.position.set(nx, this.world.onRoad(nx, nz) ? 0.04 : 0.16, nz); p.mesh.rotation.y = o.psi;
    p.mesh.userData.walk(this.t, speed);
  }

  // ------------------------------------------------------------------ events: sudden crossings, animals, obstacles
  egoRoad(ego) {
    const k = kOfHeading(ego.psi);
    const f = fwdOf(kHeading(k)), l = leftOf(kHeading(k));
    return { k, f, l };
  }

  /** Spawn a pedestrian / cow / dog that crosses the road ahead of the ego vehicle. */
  spawnCrossing(kind, ego, mode = 'normal') {
    const { k, f, l } = this.egoRoad(ego);
    const v = Math.max(ego.v, 0);
    const speedOf = { pedestrian: mode === 'sudden' ? 2.7 : 1.6, cow: 1.1, dog: 3.2 }[kind] || 1.5;
    const reachDist = ROAD_HALF + 1.2 + 3.4;                    // from the far kerb to the ego lane
    let D = mode === 'sudden' ? Math.max(17, v * 1.55 + 5) : Math.max(34, v * (reachDist / speedOf) * 0.95 + 8);
    // the crossing must be on a road segment, not inside an intersection
    const ahead = (d) => ({ x: ego.x + f.x * d, z: ego.z + f.z * d });
    for (let tries = 0; tries < 6; tries++) {
      const q = ahead(D);
      const c = k % 2 === 0 ? q.z : q.x;
      const m = ((c % S) + S) % S, dn = Math.min(m, S - m);
      if (dn > BOX + 6) break;
      D += 14;
    }
    const q = ahead(D);
    // centre line of the road at that point
    const lat = k % 2 === 0 ? q.x : q.z, centre = Math.round(lat / S) * S;
    const C = k % 2 === 0 ? { x: centre, z: q.z } : { x: q.x, z: centre };
    const side = Math.random() < 0.5 ? 1 : -1;       // + = from the left kerb
    const from = { x: C.x + l.x * (ROAD_HALF + 1.2) * side, z: C.z + l.z * (ROAD_HALF + 1.2) * side };
    const to = { x: C.x - l.x * (ROAD_HALF + 1.2) * side, z: C.z - l.z * (ROAD_HALF + 1.2) * side };
    const dist = Math.hypot(to.x - from.x, to.z - from.z), id = `${kind}${this.nextId++}`;
    if (kind === 'pedestrian') {
      const mesh = makePerson(Math.floor(Math.random() * 99)); this.group.add(mesh);
      this.peds.push({ id, mode: 'script', mesh, from, to, speed: speedOf, u: 0, dist,
        obj: { id, kind: 'pedestrian', sub: 'person', x: from.x, z: from.z, vx: 0, vz: 0, psi: 0, r: 0.35, len: 0 } });
    } else {
      const mesh = makeAnimal(kind === 'cow' ? 'cow' : 'dog'); this.group.add(mesh);
      const len = mesh.userData.len, r = kind === 'cow' ? 0.65 : 0.3;
      this.animals.push({ id, kind, mesh, from, to, speed: speedOf, u: 0, dist, pauseAt: kind === 'cow' ? 0.5 : -1, pause: kind === 'cow' ? 5 + Math.random() * 3 : 0,
        obj: { id, kind: 'animal', sub: kind, x: from.x, z: from.z, vx: 0, vz: 0, psi: 0, r, len } });
    }
    return { id, D, from, to };
  }

  stepAnimal(a, dt) {
    const o = a.obj;
    let moving = true;
    if (a.pauseAt >= 0 && a.u / a.dist >= a.pauseAt && a.pause > 0) { a.pause -= dt; moving = false; }
    if (moving) a.u += a.speed * dt;
    const t = clamp(a.u / a.dist, 0, 1);
    o.x = a.from.x + (a.to.x - a.from.x) * t; o.z = a.from.z + (a.to.z - a.from.z) * t;
    const dx = (a.to.x - a.from.x) / a.dist, dz = (a.to.z - a.from.z) / a.dist;
    o.vx = moving ? dx * a.speed : 0; o.vz = moving ? dz * a.speed : 0; o.psi = Math.atan2(dx, dz);
    a.mesh.position.set(o.x, this.world.onRoad(o.x, o.z) ? 0.04 : 0.16, o.z); a.mesh.rotation.y = o.psi;
    a.mesh.userData.walk(this.t, moving ? a.speed : 0);
    if (t >= 1) a.done = true;
  }

  /** Place a static obstacle in the ego's lane, `dist` metres ahead. */
  spawnObstacle(kind, ego, dist = 70, lane = null) {
    const { k, f, l } = this.egoRoad(ego);
    let D = dist;
    for (let tries = 0; tries < 8; tries++) {
      const q = { x: ego.x + f.x * D, z: ego.z + f.z * D };
      const c = k % 2 === 0 ? q.z : q.x, m = ((c % S) + S) % S, dn = Math.min(m, S - m);
      if (dn > BOX + 8) break;
      D += 12;
    }
    const q = { x: ego.x + f.x * D, z: ego.z + f.z * D };
    const lat = k % 2 === 0 ? q.x : q.z, centre = Math.round(lat / S) * S;
    const C = k % 2 === 0 ? { x: centre, z: q.z } : { x: q.x, z: centre };
    const laneIdx = lane != null ? lane : (Math.abs((k % 2 === 0 ? ego.x : ego.z) - centre) < 4 ? 0 : 1);
    const off = LANE_OFF[laneIdx];
    const pos = { x: C.x + l.x * off, z: C.z + l.z * off };
    const id = `obs${this.nextId++}`;
    let mesh, obj;
    if (kind === 'stalled') {
      mesh = makeCar('sedan', CAR_COLORS[Math.floor(Math.random() * 6)]);
      mesh.rotation.y = Math.atan2(f.x, f.z);
      obj = { id, kind: 'obstacle', sub: 'stalled car', x: pos.x, z: pos.z, vx: 0, vz: 0, psi: mesh.rotation.y, r: 0.95, len: 4.5, w: 1.8 };
    } else {
      mesh = makeObstacle(kind);
      mesh.rotation.y = Math.atan2(f.x, f.z) + Math.PI / 2;
      obj = { id, kind: 'obstacle', sub: kind, x: pos.x, z: pos.z, vx: 0, vz: 0, psi: mesh.rotation.y, r: mesh.userData.r, len: 0 };
    }
    mesh.position.set(pos.x, 0.16, pos.z);
    this.group.add(mesh);
    this.obstacles.push({ id, kind, mesh, obj, blink: kind === 'stalled' });
    return obj;
  }

  /** Two crashed cars blocking the ego's lane plus debris; a connected car broadcasts V2V_ACCIDENT. */
  spawnAccident(ego, dist = 150) {
    const first = this.spawnObstacle('stalled', ego, dist);
    const { f, l } = this.egoRoad(ego);
    const car2 = this.spawnObstacle('stalled', ego, dist + 7, null);
    const crashed = this.obstacles[this.obstacles.length - 1];
    crashed.mesh.rotation.y += 0.5; crashed.obj.psi = crashed.mesh.rotation.y;
    crashed.obj.x += l.x * 0.5; crashed.obj.z += l.z * 0.5; crashed.mesh.position.set(crashed.obj.x, 0.16, crashed.obj.z);
    const deb = this.spawnObstacle('debris', ego, dist - 7);
    this.emit('V2V_ACCIDENT', 'v2v/CV-ACC/accident', 'CV-ACC', { x: +first.x.toFixed(1), z: +first.z.toFixed(1), scope: 'city', severity: 'major', lanes_blocked: 1, note: 'Collision ahead, one lane blocked' });
    return first;
  }

  stepObstacle(b, dt) {
    if (b.blink) {
      b.phase = (b.phase || 0) + dt;
      const on = Math.floor(b.phase * 2.2) % 2 === 0;
      for (const t of b.mesh.userData.tails) t.material.color.setHex(on ? 0xffa000 : 0x5a3500);
      for (const h of b.mesh.userData.heads) h.material.color.setHex(on ? 0xffa000 : 0xcfd3d6);
    }
  }

  clearHazards() {
    for (const list of [this.peds.filter((p) => p.mode === 'script'), this.animals, this.obstacles]) for (const a of list) { this.dispose(a); a.done = true; }
    this.peds = this.peds.filter((p) => p.mode !== 'script');
    this.animals = []; this.obstacles = [];
  }

  /** First object overlapping the ego footprint, or null. */
  collision(ego) {
    const s = Math.sin(ego.psi), c = Math.cos(ego.psi);
    for (const o of this.objs) {
      if (o.id === 'ego') continue;
      const dx = o.x - ego.x, dz = o.z - ego.z;
      if (Math.abs(dx) > 8 || Math.abs(dz) > 8) continue;
      const f = dx * s + dz * c, l = dx * c - dz * s;
      const olen = o.len ? Math.min(o.len / 2, 2.4) : o.r;
      if (Math.abs(l) < 0.95 + (o.w ? o.w / 2 : o.r) * 0.9 && f > -2.2 - olen * 0.8 && f < 2.3 + olen * 0.9) return o;
    }
    return null;
  }

  removeById(id) {
    const rm = (list) => { const i = list.findIndex((a) => a.id === id); if (i >= 0) { this.dispose(list[i]); list.splice(i, 1); return true; } return false; };
    return rm(this.npcs) || rm(this.peds) || rm(this.animals) || rm(this.obstacles);
  }
}
