// Procedural 3D models: modern cars, bus, truck, auto-rickshaw, motorbike, people, animals, obstacles.
// All models face +Z with their origin on the ground at the footprint centre.
import * as THREE from 'three';

const M = {
  glass: new THREE.MeshPhongMaterial({ color: 0x0c1722, specular: 0x8fb4d8, shininess: 120 }),
  tyre: new THREE.MeshLambertMaterial({ color: 0x141414 }),
  rim: new THREE.MeshPhongMaterial({ color: 0xb9c0c6, shininess: 80 }),
  head: new THREE.MeshBasicMaterial({ color: 0xfff6dc }),
  trim: new THREE.MeshLambertMaterial({ color: 0x1b1d20 }),
  skin: [0xe0b08c, 0xc68a62, 0x9a6540, 0x6f4a30].map((c) => new THREE.MeshLambertMaterial({ color: c })),
};
const paintCache = new Map();
export function paint(color) {
  if (!paintCache.has(color)) paintCache.set(color, new THREE.MeshPhongMaterial({ color, specular: 0x555555, shininess: 55 }));
  return paintCache.get(color);
}
export const CAR_COLORS = [0xe8e8ea, 0xc9ccd1, 0x23272d, 0x8b1d24, 0x1f3f78, 0x3d6b4f, 0xd8b23a, 0x6b7076, 0xf1f1f1, 0x2b4d8c, 0x9c9ea3];

const shapeCache = new Map();
function extrudedProfile(key, pts, width, bevel = 0.06) {
  const ck = `${key}:${width}`;
  if (shapeCache.has(ck)) return shapeCache.get(ck);
  const shape = new THREE.Shape();
  shape.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) shape.lineTo(pts[i][0], pts[i][1]);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth: width - bevel * 2, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments: 1 });
  geo.translate(0, 0, -(width - bevel * 2) / 2);   // centre across width
  geo.rotateY(-Math.PI / 2);                        // profile x-axis -> +Z (forward)
  shapeCache.set(ck, geo);
  return geo;
}

function wheel(r, w) {
  const g = new THREE.Group();
  const t = new THREE.Mesh(new THREE.CylinderGeometry(r, r, w, 16), M.tyre);
  const rim = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.62, r * 0.62, w + 0.02, 12), M.rim);
  t.rotation.z = rim.rotation.z = Math.PI / 2;
  g.add(t, rim);
  return g;
}

const blobTex = (() => {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const x = c.getContext('2d'); const g = x.createRadialGradient(32, 32, 4, 32, 32, 32);
  g.addColorStop(0, 'rgba(0,0,0,0.55)'); g.addColorStop(1, 'rgba(0,0,0,0)');
  x.fillStyle = g; x.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
})();
function blob(w, l) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, l), new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false }));
  m.rotation.x = -Math.PI / 2; m.position.y = 0.03;
  return m;
}

function lamp(x, y, z, w, h, color, emissiveOff) {
  const mat = new THREE.MeshBasicMaterial({ color: emissiveOff });
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.06), mat);
  m.position.set(x, y, z);
  m.userData.on = color; m.userData.off = emissiveOff;
  return m;
}

const SPEC = {
  sedan: { L: 4.5, W: 1.8, belt: 0.95, roof: 1.45, hood: [1.55, 0.95, 2.2, 0.8], cab: [[-1.3, 0.95], [-0.9, 1.43], [0.55, 1.43], [1.15, 0.95]], rear: 0.83, wr: 0.33 },
  hatch: { L: 3.9, W: 1.7, belt: 0.95, roof: 1.5, hood: [1.2, 0.95, 1.9, 0.8], cab: [[-1.75, 0.95], [-1.55, 1.48], [0.35, 1.48], [0.95, 0.95]], rear: 0.95, wr: 0.31 },
  suv: { L: 4.6, W: 1.9, belt: 1.12, roof: 1.75, hood: [1.5, 1.12, 2.25, 0.95], cab: [[-2.05, 1.12], [-1.95, 1.72], [0.85, 1.72], [1.3, 1.12]], rear: 1.1, wr: 0.38 },
};

export function makeCar(kind = 'sedan', color = 0xffffff) {
  if (kind === 'bus') return makeBus(color);
  if (kind === 'truck') return makeTruck(color);
  if (kind === 'rickshaw') return makeRickshaw();
  if (kind === 'bike') return makeBike();
  const sp = SPEC[kind] || SPEC.sedan;
  const g = new THREE.Group();
  const h = sp.L / 2;
  const lower = [[-h, 0.4], [-h, sp.rear], [-h + 0.3, sp.belt], [sp.hood[0], sp.belt], [sp.hood[2] - 0.2, sp.hood[3] + 0.05], [h, sp.hood[3] - 0.2], [h, 0.4]];
  const body = new THREE.Mesh(extrudedProfile(`lower-${kind}`, lower, sp.W), paint(color));
  const cabin = new THREE.Mesh(extrudedProfile(`cab-${kind}`, sp.cab, sp.W - 0.28, 0.04), M.glass);
  const roofLen = Math.abs(sp.cab[2][0] - sp.cab[1][0]) + 0.1;
  const roof = new THREE.Mesh(new THREE.BoxGeometry(sp.W - 0.34, 0.05, roofLen), paint(color));
  roof.position.set(0, sp.roof + 0.02, (sp.cab[1][0] + sp.cab[2][0]) / 2);
  const bumperF = new THREE.Mesh(new THREE.BoxGeometry(sp.W - 0.1, 0.22, 0.12), M.trim); bumperF.position.set(0, 0.5, h);
  const bumperR = bumperF.clone(); bumperR.position.z = -h;
  g.add(body, cabin, roof, bumperF, bumperR);
  const wheels = [];
  for (const sx of [-1, 1]) for (const z of [-h + 0.8, h - 0.85]) {
    const w = wheel(sp.wr, 0.24); w.position.set(sx * (sp.W / 2 - 0.1), sp.wr, z); g.add(w); wheels.push(w);
  }
  const tails = [lamp(-sp.W / 2 + 0.3, 0.8, -h - 0.01, 0.38, 0.12, 0xff2a1a, 0x5a0d0a), lamp(sp.W / 2 - 0.3, 0.8, -h - 0.01, 0.38, 0.12, 0xff2a1a, 0x5a0d0a)];
  const heads = [lamp(-sp.W / 2 + 0.3, 0.78, h + 0.01, 0.4, 0.1, 0xfffbe8, 0xcfd3d6), lamp(sp.W / 2 - 0.3, 0.78, h + 0.01, 0.4, 0.1, 0xfffbe8, 0xcfd3d6)];
  g.add(...tails, ...heads, blob(sp.W + 0.5, sp.L + 0.6));
  return pack(g, { length: sp.L, width: sp.W, height: sp.roof + 0.05, wheels, tails, heads, wheelR: sp.wr });
}

function makeBus(color) {
  const g = new THREE.Group(); const L = 11, W = 2.5;
  const body = new THREE.Mesh(new THREE.BoxGeometry(W, 2.6, L), paint(color)); body.position.y = 1.85;
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(W + 0.02, 0.35, L + 0.02), paint(0xf2f2f2)); stripe.position.y = 0.95;
  const win = new THREE.Mesh(new THREE.BoxGeometry(W + 0.03, 0.8, L - 1.2), M.glass); win.position.set(0, 2.35, -0.2);
  const ws = new THREE.Mesh(new THREE.BoxGeometry(W - 0.2, 1.0, 0.05), M.glass); ws.position.set(0, 2.3, L / 2 + 0.01);
  const roof = new THREE.Mesh(new THREE.BoxGeometry(W - 0.1, 0.1, L - 0.2), paint(0xdadada)); roof.position.y = 3.2;
  g.add(body, stripe, win, ws, roof);
  const wheels = [];
  for (const sx of [-1, 1]) for (const z of [-3.6, -2.5, 3.2]) { const w = wheel(0.5, 0.3); w.position.set(sx * (W / 2 - 0.1), 0.5, z); g.add(w); wheels.push(w); }
  const tails = [lamp(-0.9, 0.9, -L / 2 - 0.02, 0.3, 0.2, 0xff2a1a, 0x5a0d0a), lamp(0.9, 0.9, -L / 2 - 0.02, 0.3, 0.2, 0xff2a1a, 0x5a0d0a)];
  const heads = [lamp(-0.9, 0.8, L / 2 + 0.02, 0.3, 0.2, 0xfffbe8, 0xcfd3d6), lamp(0.9, 0.8, L / 2 + 0.02, 0.3, 0.2, 0xfffbe8, 0xcfd3d6)];
  g.add(...tails, ...heads, blob(W + 0.6, L + 0.8));
  return pack(g, { length: L, width: W, height: 3.3, wheels, tails, heads, wheelR: 0.5 });
}

function makeTruck(color) {
  const g = new THREE.Group(); const L = 7.5, W = 2.4;
  const cab = new THREE.Mesh(new THREE.BoxGeometry(W, 2.2, 2.2), paint(color)); cab.position.set(0, 1.6, L / 2 - 1.1);
  const glass = new THREE.Mesh(new THREE.BoxGeometry(W - 0.2, 0.8, 0.05), M.glass); glass.position.set(0, 2.0, L / 2 + 0.01);
  const cargo = new THREE.Mesh(new THREE.BoxGeometry(W, 2.5, L - 2.6), paint(0xe9e3d2)); cargo.position.set(0, 2.05, -1.4);
  const chassis = new THREE.Mesh(new THREE.BoxGeometry(W - 0.3, 0.3, L), M.trim); chassis.position.y = 0.65;
  g.add(cab, glass, cargo, chassis);
  const wheels = [];
  for (const sx of [-1, 1]) for (const z of [-2.6, -1.5, 2.3]) { const w = wheel(0.55, 0.32); w.position.set(sx * (W / 2 - 0.1), 0.55, z); g.add(w); wheels.push(w); }
  const tails = [lamp(-0.9, 0.9, -L / 2 - 0.02, 0.3, 0.2, 0xff2a1a, 0x5a0d0a), lamp(0.9, 0.9, -L / 2 - 0.02, 0.3, 0.2, 0xff2a1a, 0x5a0d0a)];
  const heads = [lamp(-0.8, 0.9, L / 2 + 0.02, 0.3, 0.2, 0xfffbe8, 0xcfd3d6), lamp(0.8, 0.9, L / 2 + 0.02, 0.3, 0.2, 0xfffbe8, 0xcfd3d6)];
  g.add(...tails, ...heads, blob(W + 0.6, L + 0.8));
  return pack(g, { length: L, width: W, height: 3.3, wheels, tails, heads, wheelR: 0.55 });
}

function makeRickshaw() {
  const g = new THREE.Group(); const L = 2.7, W = 1.4;
  const body = new THREE.Mesh(new THREE.BoxGeometry(W, 0.7, L - 0.6), paint(0xf2c200)); body.position.set(0, 0.75, -0.2);
  const nose = new THREE.Mesh(new THREE.BoxGeometry(W - 0.5, 0.9, 0.7), paint(0x1c7a3c)); nose.position.set(0, 0.9, L / 2 - 0.45);
  const roof = new THREE.Mesh(new THREE.BoxGeometry(W + 0.05, 0.07, L - 0.5), paint(0x161616)); roof.position.set(0, 1.78, -0.25);
  const pillars = new THREE.Mesh(new THREE.BoxGeometry(W - 0.1, 0.95, L - 0.9), M.glass); pillars.position.set(0, 1.28, -0.4);
  g.add(body, nose, roof, pillars);
  const wheels = [];
  for (const [x, z] of [[-0.62, -0.85], [0.62, -0.85], [0, L / 2 - 0.2]]) { const w = wheel(0.26, 0.14); w.position.set(x, 0.26, z); g.add(w); wheels.push(w); }
  const tails = [lamp(-0.45, 0.8, -L / 2 + 0.02, 0.16, 0.1, 0xff2a1a, 0x5a0d0a), lamp(0.45, 0.8, -L / 2 + 0.02, 0.16, 0.1, 0xff2a1a, 0x5a0d0a)];
  const heads = [lamp(0, 1.1, L / 2 + 0.02, 0.2, 0.14, 0xfffbe8, 0xcfd3d6)];
  g.add(...tails, ...heads, blob(W + 0.4, L + 0.4));
  return pack(g, { length: L, width: W, height: 1.85, wheels, tails, heads, wheelR: 0.26 });
}

function makeBike() {
  const g = new THREE.Group(); const L = 2.0, W = 0.8;
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.45, 1.3), paint(0x8a1c1c)); body.position.set(0, 0.7, 0);
  const tank = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.22, 0.5), paint(0xc02a2a)); tank.position.set(0, 0.98, 0.25);
  const bars = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.05, 0.05), M.trim); bars.position.set(0, 1.08, 0.62);
  const rider = makePerson(1, true); rider.position.set(0, 0.05, -0.15);
  g.add(body, tank, bars, rider);
  const wheels = [];
  for (const z of [-0.72, 0.72]) { const w = wheel(0.32, 0.12); w.position.set(0, 0.32, z); g.add(w); wheels.push(w); }
  const tails = [lamp(0, 0.85, -0.7, 0.22, 0.08, 0xff2a1a, 0x5a0d0a)];
  const heads = [lamp(0, 0.95, 0.9, 0.18, 0.12, 0xfffbe8, 0xcfd3d6)];
  g.add(...tails, ...heads);
  return pack(g, { length: L, width: W, height: 1.8, wheels, tails, heads, wheelR: 0.32 });
}

function pack(group, info) {
  group.userData = { ...info, braking: false, hazard: false };
  group.userData.setBrake = (on) => {
    if (group.userData.braking === on) return;
    group.userData.braking = on;
    for (const t of group.userData.tails) t.material.color.setHex(on ? t.userData.on : t.userData.off);
  };
  group.userData.setHeadlights = (on) => { for (const h of group.userData.heads) h.material.color.setHex(on ? 0xffffff : 0xcfd3d6); };
  group.userData.spin = (dist) => { for (const w of group.userData.wheels) w.rotation.x += dist / group.userData.wheelR; };
  return group;
}

// ---------------------------------------------------------------- people & animals
let skinI = 0;
export function makePerson(seed = 0, seated = false) {
  const g = new THREE.Group();
  const shirt = paint([0xc0392b, 0x2e86c1, 0x27ae60, 0xf4d03f, 0x8e44ad, 0xecf0f1, 0xe67e22, 0x16a085][seed % 8]);
  const pants = paint([0x2c3e50, 0x34495e, 0x1b1b1b, 0x5d4a3a][(seed >> 1) % 4]);
  const skin = M.skin[(skinI++ + seed) % 4];
  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.62, 0.26), shirt); torso.position.y = 1.18;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.125, 10, 8), skin); head.position.y = 1.6;
  const hair = new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2), M.trim); hair.position.y = 1.62;
  const mkLimb = (w, l, mat, x, y) => {
    const piv = new THREE.Group(); piv.position.set(x, y, 0);
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, l, w), mat); m.position.y = -l / 2; piv.add(m); return piv;
  };
  const legL = mkLimb(0.17, 0.88, pants, -0.12, 0.9), legR = mkLimb(0.17, 0.88, pants, 0.12, 0.9);
  const armL = mkLimb(0.12, 0.58, shirt, -0.3, 1.46), armR = mkLimb(0.12, 0.58, shirt, 0.3, 1.46);
  if (seated) { legL.rotation.x = legR.rotation.x = -1.2; }
  g.add(torso, head, hair, legL, legR, armL, armR, blob(0.8, 0.8));
  g.userData = { legL, legR, armL, armR, height: 1.75, phase: Math.random() * 6 };
  g.userData.walk = (t, speed) => {
    if (seated) return;
    const a = Math.sin(t * (3 + speed * 2.2) + g.userData.phase) * Math.min(0.9, 0.25 + speed * 0.3);
    legL.rotation.x = a; legR.rotation.x = -a; armL.rotation.x = -a * 0.8; armR.rotation.x = a * 0.8;
  };
  const s = 0.9 + ((seed * 37) % 20) / 100; g.scale.setScalar(s);
  return g;
}

export function makeAnimal(kind = 'cow') {
  const g = new THREE.Group();
  const cow = kind === 'cow';
  const col = cow ? [0xf0ece2, 0x6b4a32, 0x1d1d1d, 0xb98f5b][Math.floor(Math.random() * 4)] : [0x9c6b3c, 0x2b2b2b, 0xd9c7a0][Math.floor(Math.random() * 3)];
  const mat = new THREE.MeshLambertMaterial({ color: col });
  const dark = new THREE.MeshLambertMaterial({ color: 0x2a211b });
  const S = cow ? 1 : 0.38;
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.62 * S, 0.72 * S, 1.7 * S), mat); body.position.y = 1.05 * S;
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.32 * S, 0.34 * S, 0.5 * S), mat); head.position.set(0, 1.15 * S, 1.05 * S); head.rotation.x = 0.25;
  g.add(body, head);
  if (cow) {
    const hornL = new THREE.Mesh(new THREE.ConeGeometry(0.035, 0.24, 6), paint(0xe8e1cc)); hornL.position.set(-0.16, 1.45, 0.95); hornL.rotation.z = 0.7;
    const hornR = hornL.clone(); hornR.position.x = 0.16; hornR.rotation.z = -0.7;
    const hump = new THREE.Mesh(new THREE.SphereGeometry(0.22, 8, 6), mat); hump.position.set(0, 1.45, 0.45);
    g.add(hornL, hornR, hump);
  }
  const tail = new THREE.Mesh(new THREE.BoxGeometry(0.05 * S, 0.7 * S, 0.05 * S), dark); tail.position.set(0, 1.0 * S, -0.9 * S);
  g.add(tail);
  const legs = [];
  for (const [x, z] of [[-0.2, 0.6], [0.2, 0.6], [-0.2, -0.6], [0.2, -0.6]]) {
    const piv = new THREE.Group(); piv.position.set(x * S, 0.7 * S, z * S);
    const m = new THREE.Mesh(new THREE.BoxGeometry(0.12 * S, 0.7 * S, 0.12 * S), dark); m.position.y = -0.35 * S; piv.add(m);
    g.add(piv); legs.push(piv);
  }
  g.add(blob(1.1 * S + 0.3, 2.0 * S + 0.3));
  g.userData = { legs, kind, height: 1.4 * S, len: 1.9 * S };
  g.userData.walk = (t, speed) => {
    const a = Math.sin(t * (2.5 + speed * 1.6)) * Math.min(0.7, 0.2 + speed * 0.12);
    legs[0].rotation.x = a; legs[3].rotation.x = a; legs[1].rotation.x = -a; legs[2].rotation.x = -a;
  };
  return g;
}

export function makeObstacle(kind = 'cones') {
  const g = new THREE.Group();
  const orange = paint(0xff6a00), white = paint(0xf4f4f4);
  if (kind === 'cones') {
    for (let i = 0; i < 3; i++) {
      const c = new THREE.Mesh(new THREE.ConeGeometry(0.2, 0.7, 10), orange); c.position.set((i - 1) * 0.7, 0.35, 0);
      const band = new THREE.Mesh(new THREE.CylinderGeometry(0.115, 0.14, 0.12, 10), white); band.position.set((i - 1) * 0.7, 0.4, 0);
      const base = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.04, 0.42), orange); base.position.set((i - 1) * 0.7, 0.02, 0);
      g.add(c, band, base);
    }
    g.userData = { r: 1.1, len: 2.2 };
  } else if (kind === 'barrier') {
    const b = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.9, 0.35), white); b.position.y = 0.55;
    const s = new THREE.Mesh(new THREE.BoxGeometry(2.22, 0.2, 0.36), orange); s.position.y = 0.7;
    const s2 = s.clone(); s2.position.y = 0.4;
    g.add(b, s, s2);
    g.userData = { r: 1.1, len: 2.2 };
  } else if (kind === 'debris') {
    const m = paint(0x8a6a43);
    const a = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.7, 0.8), m); a.position.y = 0.35;
    const b = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.5, 0.6), m); b.position.set(0.8, 0.25, 0.3); b.rotation.y = 0.6;
    g.add(a, b);
    g.userData = { r: 0.9, len: 1.8 };
  } else {
    const t = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 0.3, 14), M.tyre); t.position.y = 0.15; g.add(t);
    g.userData = { r: 0.5, len: 0.9 };
  }
  g.add(blob(2.4, 1.2));
  return g;
}
