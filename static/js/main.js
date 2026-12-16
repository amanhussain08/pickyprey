// SmartDrive AI - cockpit boot + simulation loop (simulation only: no real vehicle is controlled).
import * as THREE from 'three';
import { S, LANE_OFF, STOP_D, clamp, lerp, kOfHeading, fwdOf, kHeading } from './util.js';
import { Ego } from './vehicle.js';
import { SignalSystem } from './signals.js';
import { World } from './world.js';
import { Actors } from './actors.js';
import { IotClient } from './iot.js';
import { Perception } from './perception.js';
import { AIAssist, Autopilot, manualPathAt } from './ai.js';
import { NavClient } from './nav.js';
import { Cockpit } from './cockpit.js';
import { cruiseAccel, stoppingDistance, AI } from './logic.js';
import { approachNode } from './util.js';

const $ = (id) => document.getElementById(id);
const START = { x: LANE_OFF[0], z: -200, psi: 0 };

// =========================================================================== renderer / scene
const glCanvas = $('gl');
const renderer = new THREE.WebGLRenderer({ canvas: glCanvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.12, 820);
camera.rotation.order = 'YXZ';

const hemi = new THREE.HemisphereLight(0xdfeaff, 0x6d6a64, 1.0); scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff1d6, 1.6); sun.position.set(-120, 220, 90); scene.add(sun);
const beam = new THREE.SpotLight(0xfff4dd, 0, 110, 0.5, 0.6, 1.2); scene.add(beam, beam.target);

const skyGeo = new THREE.SphereGeometry(700, 24, 12);
skyGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(skyGeo.attributes.position.count * 3), 3));
const sky = new THREE.Mesh(skyGeo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false }));
sky.renderOrder = -10; scene.add(sky);
function paintSky(top, hor) {
  const t = new THREE.Color(top), h = new THREE.Color(hor), c = new THREE.Color();
  const pos = skyGeo.attributes.position, col = skyGeo.attributes.color;
  for (let i = 0; i < pos.count; i++) {
    const k = Math.pow(clamp(pos.getY(i) / 700, 0, 1), 0.55);
    c.copy(h).lerp(t, k); col.setXYZ(i, c.r, c.g, c.b);
  }
  col.needsUpdate = true;
}
function setNight(on) {
  if (on) {
    paintSky(0x04070f, 0x1a2640); scene.fog = new THREE.Fog(0x0e1626, 20, 200); scene.background = new THREE.Color(0x0e1626);
    hemi.intensity = 0.32; hemi.color.set(0x6f86b8); sun.intensity = 0.1;
  } else {
    paintSky(0x4f8fdc, 0xd2e0ee); scene.fog = new THREE.Fog(0xd2e0ee, 90, 440); scene.background = new THREE.Color(0xd2e0ee);
    hemi.intensity = 1.0; hemi.color.set(0xdfeaff); sun.intensity = 1.6;
  }
  settings.night = on;
}

// =========================================================================== simulation objects
const settings = { aiAssist: true, autoBrake: true, aiDrive: false, cruiseKmh: 45, night: false, v2iReq: true };
const ego = new Ego(START.x, START.z, START.psi);
const signals = new SignalSystem();
const world = new World(scene, signals);
const iot = new IotClient();
const actors = new Actors(scene, world, signals, (type, topic, sender, data) => iot.publish(type, topic, sender, data));
const perception = new Perception({ renderer, scene, camera, world, actors, signals, iot });
const assist = new AIAssist(perception, world);
const auto = new Autopilot(world);
const cockpit = new Cockpit();
perception.previewCanvas = cockpit.previewCanvas;
const nav = new NavClient($('map'), onNavNote);
nav.onSelect = () => renderRoutes();
setNight(false);

iot.on((m) => cockpit.addV2x(m));

// =========================================================================== state
const keys = new Set();
const holds = { throttle: false, brake: false, left: false, right: false };
let pedalT = 0, pedalB = 0;
let aiOut = null, aiPath = manualPathAt(ego), apInfo = null;
let transients = [];
let bannerCur = null;
let arrivedHold = false;
let lastBeepAt = 0;
let collisions = 0, lastEvent = '';
const logLines = [];
let simTime = 0, wallClockStart = Date.now();

function log(text, level = 'info') {
  logLines.unshift({ t: new Date().toLocaleTimeString(), text, level });
  if (logLines.length > 40) logLines.pop();
  const box = $('log');
  box.innerHTML = logLines.slice(0, 14).map((l) => `<div class="${l.level === 'warn' ? 'warn' : ''}">${l.t} - ${l.text}</div>`).join('');
  lastEvent = text;
}
function transient(text, level = 'info', ms = 3500) {
  const now = performance.now();
  const ex = transients.find((t) => t.text === text);
  if (ex) ex.until = now + ms; else transients.push({ text, level, until: now + ms });
}

// audio cues (needs a user gesture to unlock)
let actx = null;
function beep(freq = 880, dur = 0.12, vol = 0.05, type = 'square') {
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    if (actx.state === 'suspended') actx.resume();
    const o = actx.createOscillator(), g = actx.createGain();
    o.type = type; o.frequency.value = freq; g.gain.value = vol;
    o.connect(g); g.connect(actx.destination); o.start(); o.stop(actx.currentTime + dur);
  } catch (e) { /* no audio */ }
}

// =========================================================================== actions
function startEngine() {
  if (ego.fuel <= 0) { transient('OUT OF FUEL', 'danger'); return; }
  ego.start(); log('Engine started'); beep(520, 0.1, 0.03, 'sine');
  if (ego.gear === 'P' && Math.abs(ego.v) < 0.1) log('Select D (key 4) to drive');
}
function stopEngine() {
  if (Math.abs(ego.v) > 0.5) { transient('Stop the vehicle before switching off', 'warn'); return; }
  if (settings.aiDrive) setAiDrive(false);
  ego.stop(); log('Engine stopped');
}
function setGear(g) {
  if (!ego.engineOn && g !== 'P') { transient('Start the vehicle first (E)', 'warn'); return; }
  if (!ego.setGear(g)) transient('Cannot change to that gear while moving', 'warn');
}
function setAiDrive(on) {
  const sw = $('swDrive');
  if (on) {
    if (!settings.aiAssist) { $('swAi').checked = true; settings.aiAssist = true; }
    if (!ego.engineOn) startEngine();
    if (!ego.belt) { ego.belt = true; }
    const r = auto.engage(ego);
    if (!r.ok) { transient(r.reason, 'warn', 5000); log(r.reason, 'warn'); sw.checked = false; settings.aiDrive = false; return; }
    settings.aiDrive = true; arrivedHold = false; log('AI Drive engaged');
  } else {
    auto.disengage(); settings.aiDrive = false; ego.steerTarget = null; ego.indicator = 0; log('AI Drive disengaged - driver in control');
  }
  sw.checked = settings.aiDrive;
}
function resetCar() {
  if (settings.aiDrive) setAiDrive(false);
  Object.assign(ego, { x: START.x, z: START.z, psi: START.psi, v: 0, steer: 0, crashed: 0, throttle: 0, brake: 0 });
  actors.clearHazards(); log('Car reset to the start position');
}
function currentApproach() { const k = kOfHeading(ego.psi); return { k, ap: approachNode(ego.x, ego.z, k) }; }

async function scenario(kind) {
  const { k, ap } = currentApproach();
  switch (kind) {
    case 'ped': actors.spawnCrossing('pedestrian', ego, 'normal'); log('Scenario: pedestrian crossing ahead'); break;
    case 'pedSudden': actors.spawnCrossing('pedestrian', ego, 'sudden'); log('Scenario: pedestrian steps out suddenly', 'warn'); break;
    case 'cow': actors.spawnCrossing('cow', ego, 'normal'); log('Scenario: cow crossing'); break;
    case 'dog': actors.spawnCrossing('dog', ego, 'normal'); log('Scenario: dog crossing'); break;
    case 'cones': actors.spawnObstacle('cones', ego, 70); log('Scenario: traffic cones in lane'); break;
    case 'debris': actors.spawnObstacle('debris', ego, 70); log('Scenario: road debris in lane'); break;
    case 'stalled': actors.spawnObstacle('stalled', ego, 80); log('Scenario: stalled vehicle in lane'); break;
    case 'accident': actors.spawnAccident(ego, 150); log('Scenario: accident ahead (V2V alert broadcast)', 'warn'); break;
    case 'redSoon':
      signals.scheduleRed(ap.i, ap.j, k % 2, 1.2, 1.0, 40);
      log(`Scenario: signal ${Math.round(ap.dStop)} m ahead is green but turns yellow in 1.2 s and red in 2.2 s`, 'warn'); break;
    case 'red': signals.force(ap.i, ap.j, k % 2, 'red', 45); log('Scenario: signal ahead forced RED'); break;
    case 'green': signals.force(ap.i, ap.j, k % 2, 'green', 45); log('Scenario: signal ahead forced GREEN'); break;
    case 'clear': actors.clearHazards(); signals.release(ap.i, ap.j); log('Hazards cleared'); break;
    default: break;
  }
}
async function fleet(kind) {
  try {
    const r = await fetch(`/api/scenario/${kind}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const j = await r.json();
    log(j.message || j.error || kind, j.ok ? 'info' : 'warn');
    if (!j.ok) transient(j.error, 'warn');
  } catch (e) { log(`Backend unreachable: ${e.message}`, 'warn'); }
}

// ---- navigation
function formatDist(m) { return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.max(0, Math.round(m / 10) * 10)} m`; }
function onNavNote(n) {
  const lvl = n.level === 'warning' ? 'warn' : n.level;
  cockpit.toast(n.text, lvl === 'success' ? 'success' : lvl === 'warn' ? 'warn' : 'info', 9000);
  transient(n.text, n.level === 'warning' || n.level === 'warn' ? 'warn' : 'info', 7000);
  log(`NAV: ${n.text}`, n.level === 'warning' ? 'warn' : 'info');
  if (n.event) { cockpit.tab('nav'); nav.invalidate(); }
  beep(660, 0.1, 0.03, 'sine');
}
function renderRoutes() {
  const box = $('routes');
  if (!nav.plan) { box.innerHTML = ''; return; }
  box.innerHTML = nav.plan.routes.map((r) => `<div class="rt ${r.id === nav.selected ? 'sel' : ''}" data-rid="${r.id}"><div><b>${r.label}</b><small>via ${r.via.join(', ') || 'direct'} &middot; ${r.length_km} km</small></div><div style="text-align:right"><b>${Math.round(r.eta_min)} min</b><small>${r.delay_min > 0.5 ? '+' + Math.round(r.delay_min) + ' min traffic' : 'free flow'}</small></div></div>`).join('');
  box.querySelectorAll('.rt').forEach((e) => e.addEventListener('click', () => { nav.select(e.dataset.rid); renderRoutes(); }));
}
async function planRoute() {
  const dest = $('dest').value.trim();
  if (!dest) return;
  try {
    const plan = await nav.planRoute(dest);
    renderRoutes(); cockpit.tab('nav'); nav.invalidate();
    log(`Route options to ${plan.destination.name}: ${plan.routes.length} found`);
  } catch (e) { transient(e.message, 'warn', 5000); log(e.message, 'warn'); }
}
async function startNav() {
  try {
    await nav.start(ego); renderRoutes(); log(`Navigation started: ${nav.snap.destination ? nav.snap.destination.name : ''}`);
    cockpit.tab('nav'); nav.invalidate(); auto.consumedAt = null;
  } catch (e) { transient(e.message, 'warn', 5000); log(e.message, 'warn'); }
}
async function demo() {
  resetCar();
  startEngine(); ego.belt = true; ego.lights = true; ego.setGear('D');
  $('dest').value = 'Bengaluru'; $('swAutoScn').checked = true;
  await fetch('/api/scenario/auto', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true }) });
  await fetch('/api/scenario/clear', { method: 'POST' });
  await nav.reset().catch(() => {});
  await planRoute();
  await startNav();
  setAiDrive(true);
  $('drawer').classList.remove('open');
  log('Demo running: Mysuru -> Bengaluru with AI Drive. Heavy traffic appears at ~45% of the trip.');
}

// =========================================================================== UI wiring
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const v = b.dataset.v;
  switch (b.dataset.act) {
    case 'engine': ego.engineOn ? stopEngine() : startEngine(); break;
    case 'gear': setGear(v); break;
    case 'ind': ego.indicator = ego.indicator === +v ? 0 : +v; break;
    case 'lights': ego.lights = !ego.lights; break;
    case 'belt': ego.belt = !ego.belt; break;
    case 'plan': planRoute(); break;
    case 'navStart': startNav(); break;
    case 'navStop': nav.stop().then(() => { renderRoutes(); log('Navigation stopped'); }); break;
    case 'navReset': nav.reset().then(() => { renderRoutes(); log('Navigation reset'); }); break;
    case 'demo': demo(); break;
    case 'scn': scenario(v); break;
    case 'fleet': fleet(v === 'congestion' ? 'congestion' : v === 'accident' ? 'accident' : 'clear'); break;
    case 'resetCar': resetCar(); break;
    default: break;
  }
  beep(0, 0.001, 0);
});
document.querySelectorAll('[data-hold]').forEach((b) => {
  const k = b.dataset.hold;
  const on = (e) => { holds[k] = true; b.classList.add('held'); e.preventDefault(); };
  const off = () => { holds[k] = false; b.classList.remove('held'); };
  b.addEventListener('pointerdown', on);
  ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => b.addEventListener(ev, off));
});
$('swAi').addEventListener('change', (e) => { settings.aiAssist = e.target.checked; if (!settings.aiAssist && settings.aiDrive) setAiDrive(false); log(`AI assist ${settings.aiAssist ? 'ON' : 'OFF'}`); });
$('swAuto').addEventListener('change', (e) => { settings.autoBrake = e.target.checked; log(`Automatic emergency braking ${settings.autoBrake ? 'ON' : 'OFF (warnings only)'}`); });
$('swDrive').addEventListener('change', (e) => setAiDrive(e.target.checked));
$('swYolo').addEventListener('change', (e) => { perception.useYolo = e.target.checked; });
$('swV2iReq').addEventListener('change', (e) => { settings.v2iReq = e.target.checked; });
$('swNight').addEventListener('change', (e) => { setNight(e.target.checked); if (e.target.checked) ego.lights = true; });
$('swAmbient').addEventListener('change', (e) => { actors.ambient = e.target.checked; });
$('swAutoScn').addEventListener('change', (e) => fetch('/api/scenario/auto', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: e.target.checked }) }));
$('rngCruise').addEventListener('input', (e) => { settings.cruiseKmh = +e.target.value; auto.cruiseKmh = settings.cruiseKmh; $('lblCruise').textContent = `${e.target.value} km/h`; });
$('rngTraffic').addEventListener('input', (e) => { actors.targetNpc = +e.target.value; $('lblTraffic').textContent = e.target.value; });
$('rngScale').addEventListener('input', (e) => { $('lblScale').textContent = `x${e.target.value}`; $('scaleTxt').textContent = e.target.value; });
$('rngScale').addEventListener('change', (e) => fetch('/api/nav/scale', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scale: +e.target.value }) }));
document.querySelectorAll('[data-fault]').forEach((c) => c.addEventListener('change', () => {
  perception.faults[c.dataset.fault] = c.checked;
  log(`Sensor fault ${c.checked ? 'INJECTED' : 'cleared'}: ${c.dataset.fault}`, c.checked ? 'warn' : 'info');
}));
$('recenter').addEventListener('click', () => nav.recenter());
cockpit.onTab = (t) => { if (t === 'nav') nav.invalidate(); };
const drawer = $('drawer');
$('drawerBtn').addEventListener('click', () => drawer.classList.toggle('open'));
$('drawerClose').addEventListener('click', () => drawer.classList.remove('open'));
$('scaleTxt').textContent = document.body.dataset.demoScale || '40';
$('rngScale').value = document.body.dataset.demoScale || 40; $('lblScale').textContent = `x${$('rngScale').value}`;
nav.suggestions().then((p) => { $('places').innerHTML = (p || []).map((n) => `<option value="${n}">`).join(''); });

addEventListener('keydown', (e) => {
  if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName) && e.target.type !== 'checkbox' && e.target.type !== 'range') return;
  if (e.repeat) { if (['w', 's', 'a', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(e.key.toLowerCase())) e.preventDefault(); return; }
  const k = e.key.toLowerCase();
  keys.add(k);
  if ([' ', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) e.preventDefault();
  switch (k) {
    case 'e': ego.engineOn ? stopEngine() : startEngine(); break;
    case '1': setGear('P'); break; case '2': setGear('R'); break; case '3': setGear('N'); break; case '4': setGear('D'); break;
    case 'q': ego.indicator = ego.indicator === -1 ? 0 : -1; break;
    case 'r': ego.indicator = ego.indicator === 1 ? 0 : 1; break;
    case 'l': ego.lights = !ego.lights; break;
    case 'b': ego.belt = !ego.belt; break;
    case 't': { const c = $('swAi'); c.checked = !c.checked; c.dispatchEvent(new Event('change')); break; }
    case 'm': setAiDrive(!settings.aiDrive); break;
    case 'h': drawer.classList.toggle('open'); break;
    default: break;
  }
  beep(0, 0.001, 0);
});
addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));
addEventListener('blur', () => keys.clear());

// =========================================================================== sizing / camera
let W = 1, H = 1;
const hud = $('hud'), hctx = hud.getContext('2d');
function resize() {
  W = innerWidth; H = innerHeight;
  renderer.setSize(W, H, false);
  const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
  hud.width = Math.round(W * dpr); hud.height = Math.round(H * dpr); hud.dpr = dpr;
  camera.aspect = W / H;
  const s = Math.min(W / 1600, H / 900);
  const dy = 600 * s - H / 2;                                // put the horizon at stage y = 300
  camera.fov = 62;
  camera.setViewOffset(W, H, 0, dy, W, H);
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize); resize();

const eye = { pitch: 0, roll: 0, yaw: 0 };
function placeCamera(dt, t) {
  const s = Math.sin(ego.psi), c = Math.cos(ego.psi);
  const bump = Math.min(ego.v / 12, 1);
  eye.pitch += ((0.0032 * ego.accel) - eye.pitch) * Math.min(1, dt * 5);
  eye.roll += ((-0.0016 * ego.latAccel) - eye.roll) * Math.min(1, dt * 4);
  eye.yaw += ((clamp(0.22 * ego.yawRate, -0.14, 0.14)) - eye.yaw) * Math.min(1, dt * 3);
  const crash = ego.crashed > 0 ? Math.sin(t * 60) * 0.02 * Math.min(1, ego.crashed) : 0;
  camera.position.set(ego.x + s * 0.25 + -c * 0.38, 1.22 + Math.sin(t * 27) * 0.0025 * bump + crash, ego.z + c * 0.25 + s * 0.38);
  camera.rotation.set(eye.pitch + Math.sin(t * 19) * 0.0009 * bump + crash, ego.psi + Math.PI + eye.yaw, eye.roll, 'YXZ');
  camera.updateMatrixWorld(true);
  sky.position.copy(camera.position);
  beam.position.set(ego.x + s * 1.5, 0.8, ego.z + c * 1.5);
  beam.target.position.set(ego.x + s * 40, 0, ego.z + c * 40);
  beam.intensity = ego.lights && ego.engineOn ? (settings.night ? 55 : 8) : 0;
}

// =========================================================================== control
function applyAccel(a) {
  if (!ego.engineOn) { ego.throttle = 0; ego.brake = Math.max(ego.brake, 0); return; }
  if (a >= -0.3) { ego.throttle = clamp(a / 3.6, 0, 1); ego.brake = 0; }
  else { ego.throttle = 0; ego.brake = clamp(-a / 9.2, 0, 1); }
}

function driverInput(h) {
  const up = keys.has('w') || keys.has('arrowup') || holds.throttle;
  const dn = keys.has('s') || keys.has('arrowdown') || holds.brake;
  const space = keys.has(' ');
  pedalT = clamp(pedalT + (up ? 1.8 : -4.5) * h, 0, 1);
  pedalB = clamp(pedalB + (dn || space ? 6 : -7) * h, 0, 1);
  if (space) pedalB = 1;
  const l = keys.has('a') || keys.has('arrowleft') || holds.left;
  const r = keys.has('d') || keys.has('arrowright') || holds.right;
  ego.steerTarget = null; ego.steerKey = (r ? 1 : 0) - (l ? 1 : 0);
}

const lastReq = { key: '', t: 0 };
function v2iPriority(ap, k, signal, now) {
  if (!settings.v2iReq || !settings.aiDrive || perception.faults.v2x) return;
  if (signal.color !== 'red' || ap.dStop > 80 || ap.dStop < 0) return;
  const key = `${ap.i},${ap.j},${k % 2}`;
  if (lastReq.key === key && now - lastReq.t < 7000) return;
  lastReq.key = key; lastReq.t = now;
  const cx = ap.i * S, cz = ap.j * S, axis = k % 2;
  const busy = actors.npcs.some((n) => {
    const o = n.obj, d = Math.hypot(o.x - cx, o.z - cz);
    const oax = Math.abs(o.vx) > Math.abs(o.vz) ? 1 : 0;
    return d < 48 && oax !== axis && (Math.hypot(o.vx, o.vz) > 0.8 || d < 22);
  });
  const res = signals.requestGreen(ap.i, ap.j, axis, busy);
  iot.publish('V2I_TLS_COMMAND', `v2i/RSU-${ap.i}_${ap.j}/command`, 'EGO-CV', { request: 'green priority', granted: res.granted, reason: res.reason, node: `${ap.i},${ap.j}` });
  log(`V2I priority request at node ${ap.i},${ap.j}: ${res.granted ? 'GRANTED' : 'denied'} (${res.reason})`);
}

function simStep(h, now) {
  simTime += h;
  signals.update(h);
  world.update(ego.x, ego.z);
  actors.update(h, ego);
  perception.updateRadar(h, ego);

  let vCruise = settings.cruiseKmh / 3.6;
  let drive = null;
  if (settings.aiDrive) {
    if (Math.abs(ego.v) < 0.3 && ego.gear !== 'D' && ego.engineOn) ego.setGear('D');
    auto.nav = nav.snap;
    drive = auto.step(h, ego, perception.tracks);
    vCruise = drive.vTarget; aiPath = drive.pathAt;
    ego.steerTarget = drive.steerDeg; ego.steerKey = 0;
    const ind = drive.turn === 'left' ? -1 : drive.turn === 'right' ? 1 : 0;
    ego.indicator = ind !== 0 && (auto.seg.entryS - auto.sProj) < 55 ? ind : 0;
  } else {
    driverInput(h); aiPath = manualPathAt(ego);
  }
  aiOut = assist.evaluate({ ego, pathAt: aiPath, vCruise, settings, now });
  apInfo = aiOut.signalApproach;

  // ---------------- longitudinal command
  const lim = aiOut.accelLimit;
  if (ego.crashed > 0) { ego.crashed -= h; ego.throttle = 0; ego.brake = 1; }
  else if (settings.aiDrive) {
    let a = cruiseAccel(ego.v, Math.min(vCruise, aiOut.speedCap));
    const snap = nav.snap;
    if (snap.status === 'arrived') { arrivedHold = true; }
    if (arrivedHold) a = Math.min(a, ego.v > 0.2 ? -2.0 : -3.0);
    a = Math.min(a, lim);
    applyAccel(a);
    if (ego.v < 0.25 && a < -0.2) ego.brake = Math.max(ego.brake, 0.45);
    if (arrivedHold && ego.v < 0.2) { setAiDrive(false); ego.setGear('P'); transient('You have arrived at your destination', 'info', 8000); }
  } else {
    const aDriver = pedalT * 3.8 - pedalB * 9.2;
    ego.throttle = ego.engineOn ? pedalT : 0; ego.brake = pedalB;
    if (settings.aiAssist && settings.autoBrake && lim < aDriver - 0.05 && lim < 0) {
      applyAccel(lim);
      if (ego.v < 0.25) ego.brake = Math.max(ego.brake, 0.45);
    } else if (settings.aiAssist && settings.autoBrake && lim < aDriver && lim < 0.3 && lim >= 0) {
      ego.throttle = Math.min(ego.throttle, Math.max(0, lim / 3.6));
    }
  }
  if (ego.fuel <= 0 && ego.engineOn) { ego.stop(); transient('OUT OF FUEL', 'danger'); }

  if (settings.aiDrive && aiOut.degraded === 'critical' && ego.v < 0.3) { setAiDrive(false); transient('AI Drive off: sensor failure - driver must take over', 'danger', 8000); }
  if (settings.aiAssist && aiOut.signalApproach) v2iPriority(aiOut.signalApproach, aiOut.signalApproach.k, aiOut.signal, now);

  ego.update(h);

  // ---------------- world interaction
  const sn = Math.sin(ego.psi), cs = Math.cos(ego.psi);
  ego.offRoad = !world.onRoad(ego.x, ego.z) && !world.onRoad(ego.x + sn * 2, ego.z + cs * 2);
  if (ego.offRoad && ego.v > 7) ego.v *= 1 - 0.9 * h;
  if (ego.crashed <= 0) {
    const hit = actors.collision(ego);
    const wall = world.collideCircle(ego.x + sn * 1.7, ego.z + cs * 1.7, 0.9) || world.collideCircle(ego.x - sn * 1.5, ego.z - cs * 1.5, 0.9);
    if ((hit || wall) && Math.abs(ego.v) > 0.4) {
      collisions++; ego.crashed = 2.2;
      const back = Math.sign(ego.v) * 1.0;
      ego.x -= sn * back; ego.z -= cs * back; ego.v = 0; ego.steer = 0;
      const what = hit ? (hit.sub || hit.kind) : 'building';
      log(`COLLISION with ${what}`, 'warn'); transient(`COLLISION - ${String(what).toUpperCase()}`, 'danger', 4000);
      beep(120, 0.4, 0.12, 'sawtooth');
      if (settings.aiDrive) setAiDrive(false);
      if (hit && (hit.kind === 'pedestrian' || hit.kind === 'animal')) actors.removeById(hit.id);
    }
  }
}

// =========================================================================== HUD overlay
const v3 = new THREE.Vector3();
function proj(x, y, z) {
  v3.set(x, y, z).project(camera);
  if (v3.z > 1 || v3.z < -1) return null;
  return [(v3.x * 0.5 + 0.5) * hud.width, (-v3.y * 0.5 + 0.5) * hud.height];
}
const SUB_H = { bus: 3.1, truck: 3.0, suv: 1.8, rickshaw: 1.8, bike: 1.5, sedan: 1.45, hatch: 1.45, person: 1.75, cow: 1.4, dog: 0.6 };
function drawHud() {
  hctx.setTransform(1, 0, 0, 1, 0, 0);
  hctx.clearRect(0, 0, hud.width, hud.height);
  if (!settings.aiAssist || !aiOut) return;
  const d = hud.dpr || 1;
  hctx.setTransform(d, 0, 0, d, 0, 0);
  const sc = (hud.width / d) / W;
  const P = (x, y, z) => { const p = proj(x, y, z); return p && [p[0] / d, p[1] / d]; };
  // planned path ribbon (AI drive) or predicted path
  if (settings.aiDrive || Math.abs(ego.steer) > 8) {
    hctx.beginPath(); let started = false;
    for (let s = 3; s <= 55; s += 2) {
      const q = aiPath(s); const p = P(q.x, 0.06, q.z);
      if (!p) continue;
      if (!started) { hctx.moveTo(p[0], p[1]); started = true; } else hctx.lineTo(p[0], p[1]);
    }
    hctx.lineWidth = 7; hctx.strokeStyle = settings.aiDrive ? 'rgba(60,255,150,.30)' : 'rgba(255,255,255,.18)'; hctx.lineJoin = 'round'; hctx.stroke();
  }
  // stop line marker
  const ap = aiOut.signalApproach;
  if (ap && aiOut.signal && ap.dStop > 0 && ap.dStop < 110) {
    const f = fwdOf(kHeading(ap.k)), l = { x: f.z, z: -f.x };
    const cx = ap.i * S - f.x * STOP_D, cz = ap.j * S - f.z * STOP_D;
    const a = P(cx + l.x * 7.5, 0.07, cz + l.z * 7.5), b = P(cx - l.x * 0.5, 0.07, cz - l.z * 0.5);
    const col = { red: '255,60,60', yellow: '255,205,40', green: '60,255,120' }[aiOut.signal.color] || '150,170,190';
    if (a && b) {
      hctx.beginPath(); hctx.moveTo(a[0], a[1]); hctx.lineTo(b[0], b[1]);
      hctx.lineWidth = 6; hctx.strokeStyle = `rgba(${col},.75)`; hctx.stroke();
      hctx.font = 'bold 13px sans-serif'; hctx.fillStyle = `rgb(${col})`; hctx.textAlign = 'center';
      hctx.fillText(`${aiOut.signal.color === 'unknown' ? 'SIGNAL ?' : aiOut.signal.color.toUpperCase()} ${Math.round(ap.dStop)} m`, (a[0] + b[0]) / 2, Math.min(a[1], b[1]) - 10);
    }
  }
  // detections
  const thrId = aiOut.threat && aiOut.threat.obj ? aiOut.threat.obj.id : null;
  hctx.textAlign = 'left';
  for (const t of perception.tracks) {
    if (t.f < 2 || t.range > 95) continue;
    const half = t.kind === 'vehicle' ? Math.max(t.r, Math.min(t.len / 2, 2.3)) * 0.9 : Math.max(t.r, 0.3);
    const hgt = SUB_H[t.sub] || (t.kind === 'obstacle' ? 0.9 : t.kind === 'vehicle' ? 1.5 : 1.2);
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9, ok = true;
    for (const dx of [-half, half]) for (const dz of [-half, half]) for (const y of [0.05, hgt]) {
      const p = P(t.x + dx, y, t.z + dz); if (!p) { ok = false; break; }
      x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]);
    }
    if (!ok || x1 < 0 || x0 > W) continue;
    const danger = t.id === thrId && aiOut.threat && aiOut.threat.level !== 'none';
    const col = danger ? '#ff3030' : t.kind === 'pedestrian' ? '#ffd23a' : t.kind === 'animal' ? '#ff9a3a' : t.kind === 'obstacle' ? '#ff6bd6' : '#4ad0ff';
    hctx.strokeStyle = col; hctx.lineWidth = danger ? 3 : 1.6;
    const L = Math.min(14, (x1 - x0) / 3, (y1 - y0) / 3);
    hctx.beginPath();
    for (const [px, py, sx, sy] of [[x0, y0, 1, 1], [x1, y0, -1, 1], [x0, y1, 1, -1], [x1, y1, -1, -1]]) { hctx.moveTo(px + sx * L, py); hctx.lineTo(px, py); hctx.lineTo(px, py + sy * L); }
    hctx.stroke();
    const name = (t.kind === 'vehicle' ? t.sub : t.kind === 'pedestrian' ? 'pedestrian' : t.sub || t.kind).toUpperCase();
    const label = `${name} ${t.range.toFixed(0)} m${t.src.includes('camera') ? ' \u2022cam' : ''}`;
    hctx.font = 'bold 12px sans-serif';
    const tw = hctx.measureText(label).width + 8;
    hctx.fillStyle = danger ? 'rgba(160,10,10,.85)' : 'rgba(6,12,20,.72)'; hctx.fillRect(x0, y0 - 17, tw, 16);
    hctx.fillStyle = col; hctx.fillText(label, x0 + 4, y0 - 5);
  }
  void sc;
}

// =========================================================================== dashboard / banner
let lastLive = 0, lastTel = 0, lastSpat = 0, lastBsm = 0, lastSys = 0, lastVision = 0;
function pickBanner(now) {
  transients = transients.filter((t) => t.until > now);
  const rank = { danger: 3, warn: 2, info: 1 };
  const cands = [...(aiOut ? aiOut.alerts : []), ...transients];
  if (ego.offRoad && ego.engineOn && ego.v > 1) cands.push({ text: 'OFF ROAD', level: 'warn' });
  if (ego.engineOn && !ego.belt && ego.v > 3) { cands.push({ text: 'FASTEN SEATBELT', level: 'info' }); if (now - lastBeepAt > 3500) { lastBeepAt = now; beep(900, 0.15, 0.03, 'sine'); } }
  if (ego.fuel > 0 && ego.fuel < 10 && ego.engineOn) cands.push({ text: 'LOW FUEL', level: 'info' });
  if (aiOut && aiOut.hold) cands.push({ text: aiOut.hold, level: 'warn' });
  cands.sort((a, b) => rank[b.level] - rank[a.level]);
  const best = cands[0];
  if (best) {
    if (!bannerCur || rank[best.level] >= rank[bannerCur.level] || now > bannerCur.until || best.text === bannerCur.text) {
      if (best.level === 'danger' && (!bannerCur || bannerCur.text !== best.text) && now - lastBeepAt > 700) { lastBeepAt = now; beep(1200, 0.18, 0.06); }
      bannerCur = { text: best.text, level: best.level, until: now + 900 };
    }
  }
  if (bannerCur && now > bannerCur.until) bannerCur = null;
  cockpit.banner(bannerCur && bannerCur.text, bannerCur && bannerCur.level);
}

function updateDashboard(now, t) {
  const snap = nav.snap || { status: 'idle' };
  const navOn = snap.status === 'navigating';
  const st = navOn ? snap.next_step : null;
  const kmh = Math.abs(ego.v) * 3.6;
  const aeb = !settings.aiAssist || !settings.autoBrake ? 'off' : (aiOut && aiOut.intervene ? 'active' : 'ready');
  cockpit.update({
    speed: kmh, rpm: ego.rpm, gear: ego.gear, gearNum: ego.gearNum, engineOn: ego.engineOn, steer: ego.steer,
    ind: ego.indicator, belt: ego.belt, lights: ego.lights, park: ego.parkBrake && ego.gear === 'P' || false, fuel: ego.fuel,
    ai: settings.aiAssist, aeb, odo: ego.odo / 1000,
    clock: snap.virtual_clock || new Date().toTimeString().slice(0, 5),
    nav: st ? { type: st.type, dist: formatDist(st.distance_m), road: st.road || st.text } : null,
  }, t / 1000);
  if (navOn && st) cockpit.setNavCard(snap, st.text, `in ${formatDist(st.distance_m)}${snap.traffic_ahead && snap.traffic_ahead.level !== 'free' ? ' - traffic ' + snap.traffic_ahead.level + ' ahead' : ''}`);
  else if (snap.status === 'arrived') cockpit.setNavCard(snap, 'You have arrived', snap.destination ? snap.destination.name : '');
  else cockpit.setNavCard(null, nav.plan ? `Route ready to ${nav.plan.destination.name}` : 'No active route', nav.plan ? 'Press Start navigation in the control panel' : 'Open the control panel (H) to set a destination');

  if (now - lastLive < 250) return;
  lastLive = now;
  const sig = aiOut && aiOut.signal;
  const thr = aiOut && aiOut.threat && aiOut.threat.level !== 'none' ? aiOut.threat : null;
  let near = null;
  for (const tr of perception.tracks) {
    if (tr.f < 0.5) continue;
    const lat = Math.abs((tr.x - ego.x) * Math.cos(ego.psi) - (tr.z - ego.z) * Math.sin(ego.psi));
    if (lat < 4 && (!near || tr.f < near.f)) near = tr;
  }
  const L = (k, v, c) => cockpit.setLive(k, v, c);
  $('bEngine').textContent = ego.engineOn ? 'Stop vehicle' : 'Start vehicle';
  $('bLights').classList.toggle('on', ego.lights); $('bBelt').classList.toggle('on', ego.belt);
  document.querySelectorAll('[data-act="gear"]').forEach((b) => b.classList.toggle('on', b.dataset.v === ego.gear));
  L('speed', `${kmh.toFixed(0)} km/h`);
  L('rpm', `${ego.rpm}`);
  L('gear', `${ego.gear}${ego.gear === 'D' ? ' (auto ' + ego.gearNum + ')' : ''}`);
  L('engine', `${ego.engineOn ? 'ON' : 'OFF'} | ${ego.fuel.toFixed(0)} %`, ego.fuel < 12 ? 'bad' : '');
  const gps = snap.gps;
  L('gps', gps ? `${gps.lat.toFixed(4)}, ${gps.lon.toFixed(4)}` : '-');
  L('road', gps && gps.road ? gps.road : '-');
  L('dest', snap.destination ? snap.destination.name : '-');
  L('routeStatus', navOn || snap.status === 'arrived' ? `${snap.route_status || snap.status}${snap.reroutes ? ' (' + snap.reroutes + ' re-route)' : ''}` : (snap.status || 'idle'), snap.route_status === 'Alternative route' ? 'ok' : '');
  L('eta', navOn ? `${snap.arrival} | ${snap.remaining_km} km | ${snap.eta_min.toFixed(0)} min` : '-');
  L('signal', sig && sig.color !== 'unknown' ? `${sig.color.toUpperCase()} (${sig.src})${aiOut.signalApproach ? ' ' + Math.max(0, aiOut.signalApproach.dStop).toFixed(0) + ' m' : ''}` : 'none', sig && sig.color === 'red' ? 'bad' : sig && sig.color === 'green' ? 'ok' : sig && sig.color === 'yellow' ? 'warn' : '');
  L('obstacle', thr ? `${thr.obj.sub || thr.obj.kind} (${thr.level})` : near ? `${near.sub || near.kind}` : 'clear', thr ? 'bad' : '');
  L('dist', near ? `${near.f.toFixed(1)} m` : thr ? `${thr.distance.toFixed(1)} m` : '-');
  L('stopdist', `${stoppingDistance(Math.max(0, ego.v), AI.aComfort).toFixed(0)} m (comfort) / ${stoppingDistance(Math.max(0, ego.v), AI.aHard).toFixed(0)} m (hard)`);
  const aiTxt = !settings.aiAssist ? 'INACTIVE' : aiOut && aiOut.braking === 'emergency' ? 'EMERGENCY BRAKING' : aiOut && aiOut.hold ? aiOut.hold : aiOut && aiOut.intervene ? 'BRAKING (' + (aiOut.reasons[0] || 'hazard') + ')' : aiOut && aiOut.degraded ? 'DEGRADED (' + aiOut.degraded + ')' : settings.aiDrive ? 'DRIVING' : 'MONITORING';
  L('ai', aiTxt, aiOut && (aiOut.braking !== 'none' || aiOut.degraded) ? 'warn' : settings.aiAssist ? 'ok' : '');
  L('mode', settings.aiDrive ? 'AI DRIVE (autopilot)' : settings.aiAssist ? 'Manual + AI assist' : 'Manual');
  const hh = perception.health();
  L('sensors', `radar ${hh.radar} | cam ${hh.camera} | vision ${hh.vision}`, hh.radar !== 'OK' || hh.camera !== 'OK' ? 'warn' : 'ok');
  L('v2x', `${hh.v2x} | ${iot.serverMsgs} backend msgs`, hh.v2x === 'OK' ? 'ok' : 'warn');
}

function updateTabs(now) {
  if (now - lastVision > 300 && cockpit._tab === 'vision') { lastVision = now; cockpit.drawVision(perception.cam, perception.health(), aiOut && aiOut.signal); }
  if (now - lastSys > 700) {
    lastSys = now;
    cockpit.setV2xStatus(iot.status, iot.counts, '');
    if (cockpit._tab === 'sys') {
      const h = perception.health(), c = (v) => (v === 'OK' ? 'ok' : /FAULT|DOWN/.test(v) ? 'bad' : 'warn');
      cockpit.setSystem([
        ['Radar (simulated)', h.radar, c(h.radar)], ['Camera -> CV', h.camera, c(h.camera)], ['Vision backend', h.vision, c(h.vision)], ['V2X link', h.v2x, c(h.v2x)],
        ['Radar tracks / occluded', `${perception.tracks.length} / ${perception.radarStats.occluded}`],
        ['Camera frames analysed', String(perception.cam.frames)], ['Vision latency', perception.cam.rtt ? `${perception.cam.rtt.toFixed(0)} ms` : '-'],
        ['NPC / pedestrians / animals', `${actors.stats.npc} / ${actors.stats.ped} / ${actors.stats.animals}`],
        ['Collisions', String(collisions)], ['Navigation backend', nav.offline ? 'OFFLINE' : 'OK', nav.offline ? 'bad' : 'ok'],
      ], '<b>Real:</b> OpenCV/YOLO on rendered frames, routing/re-routing, message bus, braking maths.<br><b>Simulated:</b> camera image, radar, GPS, traffic, connected vehicles. See docs/REAL_VS_SIMULATED.md');
    }
  }
}

function backgroundIO(now) {
  if (now - lastSpat > 200) {
    lastSpat = now;
    const ci = Math.round(ego.x / S), cj = Math.round(ego.z / S);
    for (let i = ci - 1; i <= ci + 1; i++) for (let j = cj - 1; j <= cj + 1; j++) {
      if (Math.hypot(i * S - ego.x, j * S - ego.z) > 240) continue;
      const states = [0, 1].map((ax) => { const s = signals.state(i, j, ax); return { color: s.color, toRed: s.color === 'red' ? 0 : +s.toRed.toFixed(2), toGreen: +(s.toGreen || 0).toFixed(2) }; });
      iot.publish('V2I_SPAT', `v2i/RSU-${i}_${j}/spat`, `RSU-${i}_${j}`, { node: `${i},${j}`, states }, { kind: 'rsu', forward: false });
    }
  }
  if (now - lastBsm > 2000) {
    lastBsm = now;
    iot.publish('EGO_BSM', 'v2v/EGO-CV/bsm', 'EGO-CV', { speed_kmh: +(ego.v * 3.6).toFixed(0), heading: +(((ego.psi * 180) / Math.PI) % 360).toFixed(0), x: +ego.x.toFixed(1), z: +ego.z.toFixed(1) });
  }
  if (now - lastTel > 1000) {
    lastTel = now;
    const sig = aiOut && aiOut.signal;
    fetch('/api/telemetry', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      speed: +(ego.v * 3.6).toFixed(1), rpm: ego.rpm, gear: ego.gear, signal: sig && sig.color !== 'unknown' ? sig.color : 'green',
      hazard: aiOut && aiOut.threat && aiOut.threat.obj ? aiOut.threat.obj.kind : 'none', steering: Math.round(ego.steer), fuel: Math.round(ego.fuel),
      ai_enabled: settings.aiAssist, auto_brake: settings.autoBrake, last_event: lastEvent,
    }) }).catch(() => {});
  }
}

// =========================================================================== main loop
let last = performance.now(), simAcc = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const dtReal = Math.min(0.25, (now - last) / 1000); last = now;
  simAcc += dtReal;
  let n = 0;
  while (simAcc >= 1 / 30 && n < 8) { simStep(1 / 30, now); simAcc -= 1 / 30; n++; }
  if (n === 8) simAcc = 0;
  world.updateSignals();
  placeCamera(dtReal, now / 1000);
  renderer.render(scene, camera);
  if (settings.aiAssist) perception.afterRender(now, ego);
  nav.tick(ego, now);
  drawHud();
  pickBanner(now);
  updateDashboard(now, now);
  updateTabs(now);
  backgroundIO(now);
}
requestAnimationFrame(frame);

window.sd = { get collisions() { return collisions; }, ego, actors, signals, perception, assist, auto, nav, settings, scenario, world, cockpit, get ai() { return aiOut; }, setAiDrive, startEngine, setGear, planRoute, startNav, demo, camera };
log('SmartDrive AI ready. Press E to start the vehicle, 4 for Drive - or use the one-click demo in the control panel.');
