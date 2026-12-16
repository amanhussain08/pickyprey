// Cockpit presentation layer: digital cluster (SVG), steering-wheel animation, infotainment tabs, banners, live table.
import { MSG_LABEL, describe } from './iot.js';

const NS = 'http://www.w3.org/2000/svg';
const $ = (id) => document.getElementById(id);
const el = (tag, attrs = {}, parent) => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
};
const polar = (r, deg) => [r * Math.cos((deg * Math.PI) / 180), r * Math.sin((deg * Math.PI) / 180)];
const arcPath = (r, a0, a1) => {
  const [x0, y0] = polar(r, a0), [x1, y1] = polar(r, a1);
  return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
};

function buildGauge(g, { max, major, minor, labelEvery, labelDiv = 1, unit, red = null, r = 62 }) {
  const A0 = 135, SWEEP = 270;
  el('circle', { r: r + 9, fill: '#06090e', stroke: '#1a2430', 'stroke-width': 1.5 }, g);
  el('path', { d: arcPath(r, A0, A0 + SWEEP), fill: 'none', stroke: '#16202c', 'stroke-width': 7, 'stroke-linecap': 'round' }, g);
  if (red) el('path', { d: arcPath(r, A0 + SWEEP * red / max, A0 + SWEEP), fill: 'none', stroke: '#8a1c1c', 'stroke-width': 7 }, g);
  const prog = el('path', { d: arcPath(r, A0, A0 + SWEEP), fill: 'none', stroke: '#2fb0ff', 'stroke-width': 7, 'stroke-linecap': 'round', 'stroke-dasharray': '0 999' }, g);
  const len = (r * SWEEP * Math.PI) / 180;
  for (let v = 0; v <= max + 1e-6; v += minor) {
    const a = A0 + (SWEEP * v) / max, isMaj = Math.abs((v / major) - Math.round(v / major)) < 1e-6;
    const [x0, y0] = polar(r - (isMaj ? 14 : 10), a), [x1, y1] = polar(r - 5, a);
    el('line', { x1: x0, y1: y0, x2: x1, y2: y1, stroke: isMaj ? '#cfe3f7' : '#566b80', 'stroke-width': isMaj ? 1.6 : 1 }, g);
    if (isMaj && Math.abs((v / labelEvery) - Math.round(v / labelEvery)) < 1e-6) {
      const [tx, ty] = polar(r - 25, a);
      const t = el('text', { x: tx, y: ty + 3, fill: '#b7c9db', 'font-size': 8.5, 'text-anchor': 'middle', 'font-family': 'Helvetica, Arial, sans-serif' }, g);
      t.textContent = String(Math.round(v / labelDiv));
    }
  }
  const needle = el('g', {}, g);
  el('polygon', { points: `-10,-1.6 ${r - 12},-0.6 ${r - 12},0.6 -10,1.6`, fill: '#fff' }, needle);
  el('polygon', { points: `-10,-1.6 -14,0 -10,1.6`, fill: '#ff4a4a' }, needle);
  el('circle', { r: 4.5, fill: '#10161f', stroke: '#cfe3f7', 'stroke-width': 1.3 }, g);
  const readout = el('text', { x: 0, y: 30, fill: '#fff', 'font-size': 22, 'font-weight': 700, 'text-anchor': 'middle', 'font-family': 'Helvetica, Arial, sans-serif' }, g);
  const u = el('text', { x: 0, y: 41, fill: '#7f94a8', 'font-size': 8, 'text-anchor': 'middle', 'font-family': 'Helvetica, Arial, sans-serif' }, g);
  u.textContent = unit;
  return {
    set(v) {
      const f = Math.max(0, Math.min(1, v / max));
      needle.setAttribute('transform', `rotate(${A0 + SWEEP * f})`);
      prog.setAttribute('stroke-dasharray', `${(len * f).toFixed(1)} 999`);
      prog.setAttribute('stroke', red && v >= red ? '#ff4a4a' : '#2fb0ff');
    },
    readout,
  };
}

const ARROW_ROT = { straight: 0, depart: 0, slight_left: -40, left: -90, sharp_left: -135, slight_right: 40, right: 90, sharp_right: 135, arrive: 0 };
const NAV_GLYPH = { straight: '\u2191', depart: '\u2191', slight_left: '\u2196', left: '\u2190', sharp_left: '\u2199', slight_right: '\u2197', right: '\u2192', sharp_right: '\u2198', arrive: '\u2691' };

export class Cockpit {
  constructor() {
    this.speedG = buildGauge($('cSpeed'), { max: 240, major: 20, minor: 10, labelEvery: 40, unit: 'km/h' });
    this.rpmG = buildGauge($('cRpm'), { max: 8000, major: 1000, minor: 500, labelEvery: 1000, labelDiv: 1000, unit: 'x1000 rpm', red: 6500 });
    this.rpmG.readout.setAttribute('font-size', 17);
    this.wheel = $('wheel');
    this.bannerEl = $('banner'); this.bannerText = $('bannerText');
    this.live = {};
    this.v2xN = 0;
    this._tab = 'nav';
    this.onTab = null;
    document.querySelectorAll('#tabs button').forEach((b) => b.addEventListener('click', () => this.tab(b.dataset.tab)));
    this.buildLive();
    // detection overlay on the camera preview
    const prev = $('camPreview');
    const wrap = document.createElement('div'); wrap.style.cssText = 'position:relative;width:300px;height:169px';
    prev.parentNode.insertBefore(wrap, prev); wrap.appendChild(prev);
    this.camOver = document.createElement('canvas'); this.camOver.width = 300; this.camOver.height = 169;
    this.camOver.style.cssText = 'position:absolute;left:0;top:0;width:300px;height:169px;pointer-events:none';
    wrap.appendChild(this.camOver);
    prev.width = 300; prev.height = 169;
    this.previewCanvas = prev;
    this.fitStage();
    addEventListener('resize', () => this.fitStage());
    this.toastT = 0;
  }

  fitStage() {
    const s = Math.min(innerWidth / 1600, innerHeight / 900);
    document.documentElement.style.setProperty('--s', s.toFixed(4));
    this.scale = s;
  }

  tab(name) {
    this._tab = name;
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
    document.querySelectorAll('.pane').forEach((p) => p.classList.toggle('on', p.id === `pane-${name}`));
    if (this.onTab) this.onTab(name);
  }

  // ------------------------------------------------------------------ live table in the operator panel
  buildLive() {
    const rows = [['speed', 'Speed'], ['rpm', 'RPM'], ['gear', 'Gear'], ['engine', 'Engine / fuel'], ['gps', 'GPS'], ['road', 'Road'], ['dest', 'Destination'], ['routeStatus', 'Route status'], ['eta', 'ETA / remaining'],
      ['signal', 'Traffic signal'], ['obstacle', 'Nearest obstacle'], ['dist', 'Obstacle distance'], ['stopdist', 'Stopping distance'], ['ai', 'AI status'], ['mode', 'Driving mode'], ['sensors', 'Sensors'], ['v2x', 'V2X link']];
    const t = $('live');
    for (const [k, label] of rows) {
      const tr = document.createElement('tr'); tr.innerHTML = `<td>${label}</td><td id="lv-${k}">-</td>`; t.appendChild(tr);
      this.live[k] = tr.lastChild;
    }
  }

  setLive(k, text, cls = '') {
    const e = this.live[k]; if (!e) return;
    if (e.textContent !== text) e.textContent = text;
    e.className = cls;
  }

  // ------------------------------------------------------------------ per-frame cluster update
  update(d, t) {
    this.speedG.set(d.speed);
    this.speedG.readout.textContent = Math.round(d.speed);
    this.rpmG.set(d.rpm);
    this.rpmG.readout.textContent = (d.rpm / 1000).toFixed(1);
    $('cGear').textContent = d.gear;
    $('cGear').setAttribute('fill', d.gear === 'D' ? '#4ae38a' : d.gear === 'R' ? '#ff9a4a' : '#fff');
    $('cGearNum').textContent = d.engineOn && (d.gear === 'D' || d.gear === 'R') ? `${d.gear === 'D' ? 'AUTO' : 'REV'} \u00b7 ${d.gearNum}` : (d.engineOn ? 'READY' : 'OFF');
    $('cClock').textContent = d.clock;
    $('cOdo').textContent = `${d.odo.toFixed(1)} km`;
    $('cFuel').setAttribute('width', (100 * Math.max(0, Math.min(1, d.fuel / 100))).toFixed(1));
    $('cFuel').setAttribute('fill', d.fuel < 12 ? '#ff4a4a' : '#2fb0ff');
    const blink = Math.floor(t * 2.6) % 2 === 0;
    $('ttL').setAttribute('fill', d.ind < 0 && blink ? '#37ff6a' : '#16321c');
    $('ttR').setAttribute('fill', d.ind > 0 && blink ? '#37ff6a' : '#16321c');
    const tt = (id, on, onBg, onFg, offBg = '#0f1a24', offFg = '#3a5068') => {
      const g = $(id); g.firstChild.setAttribute('fill', on ? onBg : offBg); g.lastChild.setAttribute('fill', on ? onFg : offFg);
    };
    tt('ttBelt', !d.belt && (d.speed < 5 || blink) && d.engineOn, '#5a1010', '#ff5a5a', '#0f1a24', '#2a3b4c');
    tt('ttLights', d.lights, '#0f3a1c', '#4cff8a');
    tt('ttPark', d.park, '#5a1010', '#ff5a5a', '#0f1a24', '#2a3b4c');
    tt('ttFuel', d.fuel < 12, '#5a3a08', '#ffb02e', '#0f1a24', '#2a3b4c');
    tt('ttAi', d.ai, '#0c3a28', '#4cffb0');
    tt('ttAeb', d.aeb === 'active' && blink ? true : d.aeb === 'ready', d.aeb === 'active' ? '#6a1010' : '#0c2a46', d.aeb === 'active' ? '#ff6a6a' : '#5cc0ff');
    // nav
    const n = d.nav;
    if (n) {
      $('cArrow').parentNode.setAttribute('transform', `translate(0,52) rotate(${ARROW_ROT[n.type] ?? 0})`);
      $('cDist').textContent = n.dist;
      $('cRoad').textContent = n.road;
    } else { $('cArrow').parentNode.setAttribute('transform', 'translate(0,52)'); $('cDist').textContent = '--'; $('cRoad').textContent = 'no route'; }
    // steering wheel
    this.wheel.style.transform = `rotateX(14deg) rotate(${d.steer.toFixed(1)}deg)`;
  }

  setNavCard(snap, text, sub) {
    const st = snap && snap.next_step;
    $('navArrow').textContent = st ? (NAV_GLYPH[st.type] || '\u2191') : '\u2191';
    $('navText').textContent = text;
    $('navSub').textContent = sub;
    if (snap && snap.status === 'navigating') {
      $('navEta').textContent = `ETA ${snap.arrival}`;
      $('navRem').textContent = `${snap.remaining_km} km \u00b7 ${snap.eta_min.toFixed(0)} min`;
    } else { $('navEta').textContent = 'ETA --:--'; $('navRem').textContent = '-- km'; }
    $('navStatus').textContent = snap ? (snap.route_status || snap.status) : 'idle';
  }

  toast(text, level = 'info', ms = 7000) {
    const e = $('navToast');
    e.textContent = text; e.className = `toast show ${level}`;
    clearTimeout(this.toastT);
    this.toastT = setTimeout(() => { e.className = 'toast'; }, ms);
  }

  // ------------------------------------------------------------------ banner
  banner(text, level) {
    if (!text) { this.bannerEl.className = 'banner'; return; }
    this.bannerText.textContent = text;
    this.bannerEl.className = `banner show ${level || 'info'}`;
  }

  // ------------------------------------------------------------------ vision tab
  drawVision(cam, health, sig) {
    const c = this.camOver, g = c.getContext('2d');
    g.clearRect(0, 0, c.width, c.height);
    const sx = c.width / 1280, sy = c.height / 720;
    const draw = (b, color, label) => {
      g.strokeStyle = color; g.lineWidth = 2; g.strokeRect(b[0] * sx, b[1] * sy, b[2] * sx, b[3] * sy);
      g.font = 'bold 10px sans-serif'; g.fillStyle = color; g.fillText(label, b[0] * sx, Math.max(10, b[1] * sy - 3));
    };
    const col = { red: '#ff4a4a', yellow: '#ffd23a', green: '#3aff7a' };
    for (const l of cam.lights || []) draw(l.bbox, col[l.color] || '#fff', `${l.color.toUpperCase()} ${l.distance_m != null ? l.distance_m + 'm' : ''}`);
    for (const o of cam.objects || []) draw(o.bbox, '#4ac8ff', `${o.label} ${o.distance_m != null ? o.distance_m + 'm' : ''}`);
    const list = $('detList');
    const rows = [];
    rows.push(`<div class="it"><span>engine</span><b>${cam.engines ? cam.engines.objects.split(':')[0] : '...'}</b></div>`);
    rows.push(`<div class="it"><span>inference</span><b>${cam.ms ? cam.ms.toFixed(0) : '-'} ms (rtt ${cam.rtt ? cam.rtt.toFixed(0) : '-'})</b></div>`);
    rows.push(`<div class="it"><span>frames</span><b>${cam.frames}</b></div>`);
    for (const l of (cam.lights || []).slice(0, 3)) rows.push(`<div class="it"><span>signal ${l.color}</span><b>${(l.confidence * 100).toFixed(0)}% ${l.distance_m != null ? l.distance_m + ' m' : ''}</b></div>`);
    for (const o of (cam.objects || []).slice(0, 5)) rows.push(`<div class="it"><span>${o.label}</span><b>${(o.confidence * 100).toFixed(0)}% ${o.distance_m != null ? o.distance_m + ' m' : ''}</b></div>`);
    if (!cam.ok && cam.lastError) rows.push(`<div class="it bad"><span>error</span><b>${cam.lastError}</b></div>`);
    list.innerHTML = rows.join('');
    const lamp = $('sigLamp');
    lamp.className = `lamp ${sig && sig.color && sig.color !== 'unknown' ? sig.color : ''}`;
    $('sigText').textContent = sig && sig.color !== 'unknown' ? `${sig.color.toUpperCase()} ahead` : 'No signal in view';
    $('sigSub').textContent = sig ? `source: ${sig.src}${sig.conflict ? ' - CONFLICT camera/V2I (using most restrictive)' : ''}${sig.toRed != null && sig.color === 'green' ? ` - red in ${sig.toRed.toFixed(1)} s` : ''}` : '';
  }

  // ------------------------------------------------------------------ V2X feed
  addV2x(m) {
    if (m.type === 'V2V_TELEMETRY' && (this.v2xN++ % 12)) return;
    if (m.type === 'V2I_SPAT' && (this.v2xN++ % 3)) return;
    const feed = $('v2xFeed');
    const div = document.createElement('div'); div.className = 'm';
    const cls = /HAZARD|ACCIDENT/.test(m.type) ? 'hz' : /V2I/.test(m.type) ? 'i' : /CONGEST|ROAD/.test(m.type) ? 'tr' : '';
    const sim = m.simulated === false ? '' : ' (sim)';
    div.innerHTML = `<span class="t ${cls}">${MSG_LABEL[m.type] || m.type}</span>${describe(m).replace(/</g, '&lt;')}${sim}`;
    feed.prepend(div);
    while (feed.children.length > 15) feed.lastChild.remove();
  }

  setV2xStatus(status, counts, mqtt) {
    $('v2xStatus').textContent = `backend bus: ${status}${mqtt ? ` | MQTT: ${mqtt}` : ''}`;
    $('v2xCounts').textContent = Object.entries(counts).map(([k, v]) => `${(MSG_LABEL[k] || k)} ${v}`).slice(0, 4).join(' \u00b7 ');
  }

  setSystem(rows, note) {
    $('sysTable').innerHTML = rows.map(([k, v, c]) => `<tr><td>${k}</td><td class="${c || ''}">${v}</td></tr>`).join('');
    $('sysNote').innerHTML = note;
  }
}
