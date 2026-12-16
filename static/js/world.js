// Procedural city: multi-lane roads with markings, intersections with signals and crosswalks,
// buildings, trees and street lamps. Chunks are generated around the vehicle and disposed behind it.
import * as THREE from 'three';
import { S, ROAD_HALF, BOX, STOP_D, mulberry32, hash2, nodeKey, fwdOf, leftOf, kHeading, clamp } from './util.js';

const R_NODES = 2;
const BLOCK_IN = ROAD_HALF;                 // blocks start this far from the road centre line
const SLAB_Y = 0.16;

// ---------------------------------------------------------------- textures
function canvasTex(w, h, draw, repeat) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.anisotropy = 8; t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat[0], repeat[1]); }
  return t;
}
function noise(ctx, w, h, base, amt, n) {
  ctx.fillStyle = base; ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < n; i++) {
    const v = Math.floor(Math.random() * amt);
    ctx.fillStyle = `rgba(${v + 30},${v + 30},${v + 34},0.22)`;
    ctx.fillRect(Math.random() * w, Math.random() * h, 1 + Math.random() * 2, 1 + Math.random() * 2);
  }
}

function makeTextures() {
  const T = {};
  const PPM = 16;
  const rw = ROAD_HALF * 2, rl = S - 2 * BOX;
  T.road = canvasTex(rw * PPM, Math.round(rl * PPM), (ctx, w, h) => {
    noise(ctx, w, h, '#3b3e43', 60, 9000);
    for (let i = 0; i < 5; i++) { ctx.fillStyle = 'rgba(15,15,15,0.10)'; ctx.fillRect(w * (0.1 + 0.2 * i) + 18, 0, 22, h); }   // tyre-worn tracks
    const X = (m) => (m + ROAD_HALF) * PPM;
    ctx.fillStyle = '#e6b800';
    ctx.fillRect(X(-0.5), 0, 0.14 * PPM, h); ctx.fillRect(X(0.36), 0, 0.14 * PPM, h);          // double yellow
    ctx.fillStyle = '#ececec';
    ctx.fillRect(X(-7.45), 0, 0.2 * PPM, h); ctx.fillRect(X(7.25), 0, 0.2 * PPM, h);            // edge lines
    for (const lx of [-4.0, 4.0]) for (let y = 0; y < rl; y += 9) ctx.fillRect(X(lx - 0.07), y * PPM, 0.14 * PPM, 3 * PPM);  // lane dashes
  });
  T.asphalt = canvasTex(256, 256, (ctx, w, h) => noise(ctx, w, h, '#3b3e43', 60, 6000), [4, 4]);
  T.zebra = canvasTex(256, 64, (ctx, w, h) => {
    ctx.clearRect(0, 0, w, h); ctx.fillStyle = '#f2f2f2';
    for (let x = 0; x < w; x += 16) ctx.fillRect(x + 2, 0, 8, h);
  });
  T.zebra.wrapS = T.zebra.wrapT = THREE.ClampToEdgeWrapping;
  const facades = [
    ['#b9b2a3', '#27323d', 0.55], ['#8d9aa6', '#1d2a36', 0.7], ['#a85d4a', '#2a2a2e', 0.45],
    ['#d9d5c9', '#33424f', 0.5], ['#6f7f8c', '#cfe3ee', 0.8], ['#c9b27c', '#2e3a44', 0.45],
  ];
  T.facades = facades.map(([wall, win, fill]) => canvasTex(128, 128, (ctx, w, h) => {
    ctx.fillStyle = wall; ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 800; i++) { ctx.fillStyle = `rgba(0,0,0,${Math.random() * 0.05})`; ctx.fillRect(Math.random() * w, Math.random() * h, 3, 3); }
    const cols = 3, rows = 3, mx = 8, my = 12;
    const ww = (w - mx * (cols + 1)) / cols, wh = (h - my * (rows + 1)) / rows * (0.7 + fill * 0.4);
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const lit = Math.random() < 0.18;
      ctx.fillStyle = lit ? '#e8d9a0' : win;
      ctx.fillRect(mx + c * (ww + mx), my + r * (h - my * 2) / rows, ww, wh);
      ctx.fillStyle = 'rgba(255,255,255,0.12)'; ctx.fillRect(mx + c * (ww + mx), my + r * (h - my * 2) / rows, ww, 3);
    }
  }, [1, 1]));
  T.facades.forEach((t) => { t.wrapS = t.wrapT = THREE.RepeatWrapping; });
  T.head = canvasTex(64, 192, (ctx, w, h) => {
    ctx.fillStyle = '#0c0d0f'; ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 3; i++) {
      const y = 36 + i * 60;
      ctx.fillStyle = '#050505'; ctx.beginPath(); ctx.arc(32, y, 24, 0, 7); ctx.fill();
      ctx.fillStyle = ['#2a0a0a', '#2a2208', '#08240f'][i]; ctx.beginPath(); ctx.arc(32, y, 19, 0, 7); ctx.fill();
    }
  });
  return T;
}

// ---------------------------------------------------------------- shared materials / geometries
const MAT = {};
const GEO = {};
function initShared(T) {
  MAT.road = new THREE.MeshLambertMaterial({ map: T.road });
  MAT.asphalt = new THREE.MeshLambertMaterial({ map: T.asphalt });
  MAT.zebra = new THREE.MeshBasicMaterial({ map: T.zebra, transparent: true, alphaTest: 0.5, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  MAT.stop = new THREE.MeshBasicMaterial({ color: 0xf0f0f0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  MAT.slab = new THREE.MeshLambertMaterial({ color: 0x9c9a93 });
  MAT.grass = new THREE.MeshLambertMaterial({ color: 0x5e8a45 });
  MAT.ground = new THREE.MeshLambertMaterial({ color: 0x86877f });
  MAT.roof = new THREE.MeshLambertMaterial({ color: 0x6b6d70 });
  MAT.pole = new THREE.MeshLambertMaterial({ color: 0x3e4349 });
  MAT.trunk = new THREE.MeshLambertMaterial({ color: 0x5a3d26 });
  MAT.crown = new THREE.MeshLambertMaterial({ color: 0xffffff });
  MAT.lampHead = new THREE.MeshBasicMaterial({ color: 0xfff1c4 });
  MAT.headSide = new THREE.MeshLambertMaterial({ color: 0x15171a });
  MAT.headFront = new THREE.MeshBasicMaterial({ map: T.head });
  const lampMat = (c) => new THREE.MeshBasicMaterial({ color: c, fog: false, toneMapped: false });
  MAT.lamp = { red: lampMat(0xff2a1a), yellow: lampMat(0xffb800), green: lampMat(0x19ff6a) };
  const halo = (c) => new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.28, depthWrite: false, fog: false, blending: THREE.AdditiveBlending });
  MAT.halo = { red: halo(0xff3b2a), yellow: halo(0xffc233), green: halo(0x3dff8a) };
  GEO.road = new THREE.PlaneGeometry(ROAD_HALF * 2, S - 2 * BOX).rotateX(-Math.PI / 2);
  GEO.box = new THREE.PlaneGeometry(BOX * 2, BOX * 2).rotateX(-Math.PI / 2);
  GEO.zebra = new THREE.PlaneGeometry(ROAD_HALF * 2, 3.2).rotateX(-Math.PI / 2);
  GEO.stop = new THREE.PlaneGeometry(6.8, 0.45).rotateX(-Math.PI / 2);
  GEO.pole = new THREE.CylinderGeometry(0.1, 0.13, 6.2, 8);
  GEO.arm = new THREE.BoxGeometry(0.12, 0.12, 1);
  GEO.head = new THREE.BoxGeometry(0.46, 1.32, 0.36);
  GEO.lamp = new THREE.CircleGeometry(0.15, 16);
  GEO.halo = new THREE.CircleGeometry(0.42, 16);
  GEO.trunk = new THREE.CylinderGeometry(0.16, 0.22, 3, 6).translate(0, 1.5, 0);
  GEO.crown = new THREE.IcosahedronGeometry(2.1, 0).translate(0, 4.2, 0);
  GEO.lampPole = new THREE.CylinderGeometry(0.07, 0.1, 8, 6).translate(0, 4, 0);
  GEO.lampHead = new THREE.BoxGeometry(0.9, 0.12, 0.35).translate(0.45, 8.05, 0);
  GEO.slab = new THREE.BoxGeometry(1, 1, 1);
}

function scaleUV(geo, w, h, d, tile = 3.8) {
  const uv = geo.attributes.uv;
  // face order: +x -x +y -y +z -z, 4 vertices each
  const dims = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let f = 0; f < 6; f++) {
    for (let v = 0; v < 4; v++) {
      const idx = f * 4 + v;
      uv.setXY(idx, uv.getX(idx) * dims[f][0] / tile, uv.getY(idx) * dims[f][1] / tile);
    }
  }
  uv.needsUpdate = true;
}

// ---------------------------------------------------------------- World
export class World {
  constructor(scene, signals) {
    this.scene = scene;
    this.signals = signals;
    this.T = makeTextures();
    initShared(this.T);
    this.chunks = new Map();
    this.buildings = new Map();       // cellKey -> [{x0,x1,z0,z1,h}]
    this.heads = [];                  // signal heads for lamp updates
    this.group = new THREE.Group();
    scene.add(this.group);
    this.ground = new THREE.Mesh(new THREE.PlaneGeometry(2400, 2400).rotateX(-Math.PI / 2), MAT.ground);
    this.ground.position.y = -0.02;
    scene.add(this.ground);
    this.lastC = null;
  }

  update(ex, ez) {
    this.ground.position.x = ex; this.ground.position.z = ez;
    const ci = Math.round(ex / S), cj = Math.round(ez / S);
    if (this.lastC && this.lastC[0] === ci && this.lastC[1] === cj) return;
    this.lastC = [ci, cj];
    const want = new Set();
    for (let i = ci - R_NODES; i <= ci + R_NODES; i++) for (let j = cj - R_NODES; j <= cj + R_NODES; j++) {
      want.add(`n:${i},${j}`); want.add(`ex:${i},${j}`); want.add(`ez:${i},${j}`);
    }
    for (let i = ci - R_NODES - 1; i <= ci + R_NODES; i++) for (let j = cj - R_NODES - 1; j <= cj + R_NODES; j++) want.add(`c:${i},${j}`);
    for (const key of want) if (!this.chunks.has(key)) this.build(key);
    for (const [key, ch] of this.chunks) if (!want.has(key)) this.remove(key, ch);
  }

  build(key) {
    const [type, rest] = key.split(':');
    const [i, j] = rest.split(',').map(Number);
    const g = new THREE.Group();
    const ch = { group: g, geos: [], mats: [], heads: [], ims: [] };
    if (type === 'n') this.buildNode(i, j, ch);
    else if (type === 'ex') this.buildEdge(i, j, 'x', ch);
    else if (type === 'ez') this.buildEdge(i, j, 'z', ch);
    else this.buildCell(i, j, ch, key);
    this.group.add(g);
    this.chunks.set(key, ch);
    for (const h of ch.heads) this.heads.push(h);
  }

  remove(key, ch) {
    this.group.remove(ch.group);
    for (const g of ch.geos) g.dispose();
    for (const m of ch.mats) m.dispose();
    for (const m of ch.ims) m.dispose();
    if (ch.heads.length) { const set = new Set(ch.heads); this.heads = this.heads.filter((h) => !set.has(h)); }
    if (key.startsWith('c:')) this.buildings.delete(key.slice(2));
    this.chunks.delete(key);
  }

  // -- roads
  buildEdge(i, j, axis, ch) {
    const m = new THREE.Mesh(GEO.road, MAT.road);
    const x = i * S, z = j * S;
    if (axis === 'x') { m.rotation.y = Math.PI / 2; m.position.set(x + S / 2, 0.03, z); }
    else { m.position.set(x, 0.03, z + S / 2); }
    ch.group.add(m);
    // fake kerb strips
    for (const side of [-1, 1]) {
      const kerb = new THREE.Mesh(GEO.slab, MAT.slab);
      if (axis === 'x') { kerb.scale.set(S - 2 * BOX, 0.18, 0.3); kerb.position.set(x + S / 2, 0.09, z + side * (ROAD_HALF + 0.15)); }
      else { kerb.scale.set(0.3, 0.18, S - 2 * BOX); kerb.position.set(x + side * (ROAD_HALF + 0.15), 0.09, z + S / 2); }
      ch.group.add(kerb);
    }
  }

  // -- intersections
  buildNode(i, j, ch) {
    const x = i * S, z = j * S;
    const box = new THREE.Mesh(GEO.box, MAT.asphalt); box.position.set(x, 0.031, z); ch.group.add(box);
    for (let k = 0; k < 4; k++) {
      const f = fwdOf(kHeading(k)), l = leftOf(kHeading(k));
      // crosswalk on the arm the vehicle comes from (distance 10 m before the node centre)
      const zc = new THREE.Mesh(GEO.zebra, MAT.zebra);
      zc.position.set(x - f.x * (BOX + 2.0), 0.06, z - f.z * (BOX + 2.0));
      zc.rotation.y = k % 2 === 0 ? 0 : Math.PI / 2;
      // plane is 16 wide (x) x 3.2 long (z): stripes run along z, i.e. along the travel direction
      ch.group.add(zc);
      // stop line across the approaching lanes (left half of the road for a left-hand-traffic approach)
      const sl = new THREE.Mesh(GEO.stop, MAT.stop);
      sl.position.set(x - f.x * STOP_D + l.x * 4.0, 0.06, z - f.z * STOP_D + l.z * 4.0);
      sl.rotation.y = k % 2 === 0 ? 0 : Math.PI / 2;
      ch.group.add(sl);
      this.buildSignal(i, j, k, f, l, ch);
    }
  }

  buildSignal(i, j, k, f, l, ch) {
    const x = i * S, z = j * S;
    // far-left corner pole with an arm reaching over the approaching lanes
    const px = x + f.x * (BOX + 1.8) + l.x * (ROAD_HALF + 1.3);
    const pz = z + f.z * (BOX + 1.8) + l.z * (ROAD_HALF + 1.3);
    const pole = new THREE.Mesh(GEO.pole, MAT.pole); pole.position.set(px, 3.1, pz); ch.group.add(pole);
    const armLen = 6.2;
    const arm = new THREE.Mesh(GEO.arm, MAT.pole);
    arm.scale.set(1, 1, armLen);
    arm.position.set(px - l.x * armLen / 2, 5.9, pz - l.z * armLen / 2);
    arm.rotation.y = Math.atan2(-l.x, -l.z);
    ch.group.add(arm);
    const hx = px - l.x * (armLen - 0.4), hz = pz - l.z * (armLen - 0.4);
    const head = new THREE.Mesh(GEO.head, [MAT.headSide, MAT.headSide, MAT.headSide, MAT.headSide, MAT.headFront, MAT.headSide]);
    const psi = kHeading(k);
    const hg = new THREE.Group(); hg.position.set(hx, 5.2, hz); hg.rotation.y = psi + Math.PI;     // front faces approaching traffic
    head.position.set(0, 0, 0); hg.add(head);
    const lamp = new THREE.Mesh(GEO.lamp, MAT.lamp.red); lamp.position.set(0, 0.42, 0.185); hg.add(lamp);
    const halo = new THREE.Mesh(GEO.halo, MAT.halo.red); halo.position.set(0, 0.42, 0.19); hg.add(halo);
    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.05, 0.3), MAT.headSide); visor.position.set(0, 0.7, 0.2); hg.add(visor);
    ch.geos.push(visor.geometry);
    ch.group.add(hg);
    ch.heads.push({ i, j, k, lamp, halo, color: 'red' });
  }

  // -- city blocks
  buildCell(i, j, ch, key) {
    const rng = mulberry32(hash2(i, j, 77));
    const x0 = i * S + BLOCK_IN, x1 = (i + 1) * S - BLOCK_IN, z0 = j * S + BLOCK_IN, z1 = (j + 1) * S - BLOCK_IN;
    const w = x1 - x0, d = z1 - z0, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    const type = ['towers', 'midrise', 'midrise', 'houses', 'park', 'market', 'towers'][Math.floor(rng() * 7)];
    const slab = new THREE.Mesh(GEO.slab, type === 'park' ? MAT.grass : MAT.slab);
    slab.scale.set(w, SLAB_Y * 2, d); slab.position.set(cx, 0, cz);
    ch.group.add(slab);
    const list = [];
    const inset = 3.5;
    const lots = type === 'towers' ? [2, 2] : type === 'midrise' ? [3, 2] : type === 'houses' ? [4, 3] : type === 'market' ? [3, 3] : [0, 0];
    const lw = (w - inset * 2) / (lots[0] || 1), ld = (d - inset * 2) / (lots[1] || 1);
    for (let a = 0; a < lots[0]; a++) for (let b = 0; b < lots[1]; b++) {
      if (type === 'midrise' && rng() < 0.12) continue;
      const bw = lw * (0.62 + rng() * 0.3), bd = ld * (0.62 + rng() * 0.3);
      const bx = x0 + inset + a * lw + lw / 2 + (rng() - 0.5) * (lw - bw) * 0.5;
      const bz = z0 + inset + b * ld + ld / 2 + (rng() - 0.5) * (ld - bd) * 0.5;
      let h;
      if (type === 'towers') h = 28 + rng() * 42; else if (type === 'midrise') h = 12 + rng() * 16;
      else if (type === 'houses') h = 6 + rng() * 3.5; else h = 4.5 + rng() * 2.5;
      const geo = new THREE.BoxGeometry(bw, h, bd);
      scaleUV(geo, bw, h, bd, 3.8);
      ch.geos.push(geo);
      const fac = this.T.facades[Math.floor(rng() * this.T.facades.length)];
      const wall = new THREE.MeshLambertMaterial({ map: fac });
      ch.mats.push(wall);
      const mesh = new THREE.Mesh(geo, [wall, wall, MAT.roof, MAT.roof, wall, wall]);
      mesh.position.set(bx, h / 2 + SLAB_Y, bz);
      ch.group.add(mesh);
      if (type !== 'houses' && rng() < 0.7) {    // rooftop plant
        const u = new THREE.Mesh(GEO.slab, MAT.pole); u.scale.set(2 + rng() * 3, 1.6, 2 + rng() * 3);
        u.position.set(bx + (rng() - 0.5) * bw * 0.5, h + SLAB_Y + 0.8, bz + (rng() - 0.5) * bd * 0.5); ch.group.add(u);
      }
      list.push({ x0: bx - bw / 2, x1: bx + bw / 2, z0: bz - bd / 2, z1: bz + bd / 2, h });
    }
    this.buildings.set(`${i},${j}`, list);
    // trees along the kerb + street lamps
    const trees = [];
    const pushTree = (tx, tz) => trees.push([tx, tz, 0.8 + rng() * 0.7, rng()]);
    for (let t = 6; t < w - 3; t += 13 + rng() * 5) { pushTree(x0 + t, z0 + 1.3); pushTree(x0 + t + 5, z1 - 1.3); }
    for (let t = 6; t < d - 3; t += 13 + rng() * 5) { pushTree(x0 + 1.3, z0 + t); pushTree(x1 - 1.3, z0 + t + 5); }
    if (type === 'park') for (let n = 0; n < 26; n++) pushTree(x0 + 8 + rng() * (w - 16), z0 + 8 + rng() * (d - 16));
    const trunks = new THREE.InstancedMesh(GEO.trunk, MAT.trunk, trees.length);
    const crowns = new THREE.InstancedMesh(GEO.crown, MAT.crown, trees.length);
    const m4 = new THREE.Matrix4(), col = new THREE.Color();
    trees.forEach(([tx, tz, sc, cr], n) => {
      m4.makeScale(sc, sc, sc).setPosition(tx, SLAB_Y, tz);
      trunks.setMatrixAt(n, m4); crowns.setMatrixAt(n, m4);
      crowns.setColorAt(n, col.setHSL(0.27 + cr * 0.08, 0.45, 0.3 + cr * 0.12));
    });
    crowns.instanceColor.needsUpdate = true;
    ch.group.add(trunks, crowns); ch.ims.push(trunks, crowns);
    const lamps = [];
    for (let t = 10; t < w - 5; t += 36) { lamps.push([x0 + t, z0 + 0.6, 0]); lamps.push([x0 + t + 18, z1 - 0.6, Math.PI]); }
    for (let t = 10; t < d - 5; t += 36) { lamps.push([x0 + 0.6, z0 + t, Math.PI / 2]); lamps.push([x1 - 0.6, z0 + t + 18, -Math.PI / 2]); }
    const poles = new THREE.InstancedMesh(GEO.lampPole, MAT.pole, lamps.length);
    const heads = new THREE.InstancedMesh(GEO.lampHead, MAT.lampHead, lamps.length);
    lamps.forEach(([lx, lz, ry], n) => { m4.makeRotationY(ry).setPosition(lx, SLAB_Y, lz); poles.setMatrixAt(n, m4); heads.setMatrixAt(n, m4); });
    ch.group.add(poles, heads); ch.ims.push(poles, heads);
  }

  // -- per-frame lamp state
  updateSignals() {
    for (const h of this.heads) {
      const st = this.signals.stateForHeading(h.i, h.j, h.k);
      if (st.color === h.color) continue;
      h.color = st.color;
      h.lamp.material = MAT.lamp[st.color]; h.halo.material = MAT.halo[st.color];
      const y = st.color === 'red' ? 0.42 : st.color === 'yellow' ? 0.0 : -0.42;
      h.lamp.position.y = y; h.halo.position.y = y;
    }
  }

  // -- queries
  cellBuildings(i, j) { return this.buildings.get(`${i},${j}`) || []; }

  collideCircle(x, z, r) {
    const ci = Math.floor(x / S), cj = Math.floor(z / S);
    for (const b of this.cellBuildings(ci, cj)) {
      const nx = clamp(x, b.x0, b.x1), nz = clamp(z, b.z0, b.z1);
      if (Math.hypot(x - nx, z - nz) < r) return b;
    }
    return null;
  }

  onRoad(x, z) {
    const mx = ((x % S) + S) % S, mz = ((z % S) + S) % S;
    const dx = Math.min(mx, S - mx), dz = Math.min(mz, S - mz);
    return dx < ROAD_HALF || dz < ROAD_HALF;
  }

  /** Is the straight segment free of buildings (line of sight for sensors / V2V occlusion)? */
  lineClear(x1, z1, x2, z2) {
    const i0 = Math.floor(Math.min(x1, x2) / S), i1 = Math.floor(Math.max(x1, x2) / S);
    const j0 = Math.floor(Math.min(z1, z2) / S), j1 = Math.floor(Math.max(z1, z2) / S);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      for (const b of this.cellBuildings(i, j)) if (segBox(x1, z1, x2, z2, b)) return false;
    }
    return true;
  }
}

function segBox(x1, z1, x2, z2, b) {
  let t0 = 0, t1 = 1;
  const dx = x2 - x1, dz = z2 - z1;
  for (const [p, q, lo, hi] of [[x1, dx, b.x0, b.x1], [z1, dz, b.z0, b.z1]]) {
    if (Math.abs(q) < 1e-9) { if (p < lo || p > hi) return false; continue; }
    let a = (lo - p) / q, c = (hi - p) / q;
    if (a > c) [a, c] = [c, a];
    t0 = Math.max(t0, a); t1 = Math.min(t1, c);
    if (t0 > t1) return false;
  }
  return true;
}
