// Sensing layer: simulated radar (with building occlusion + noise), a forward camera whose rendered frames are
// analysed by REAL computer vision on the backend (OpenCV traffic-signal recognition, YOLO objects),
// V2I signal-phase messages and V2V hazard messages. Sensor failures degrade gracefully.
import * as THREE from 'three';
import { S, approachNode, clamp, kOfHeading, fwdOf, kHeading, deg } from './util.js';
import { fuseSignals } from './logic.js';

const CAP_W = 1280, CAP_H = 720, CAM_VFOV = 40;
const randn = () => { let u = 0, v = 0; while (!u) u = Math.random(); while (!v) v = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };

export class Perception {
  constructor({ renderer, scene, camera, world, actors, signals, iot }) {
    Object.assign(this, { renderer, scene, camera, world, actors, signals, iot });
    this.faults = { radar: false, camera: false, v2x: false };
    this.useYolo = true;
    this.tracks = [];
    this.radarT = 0;
    this.radarStats = { seen: 0, occluded: 0 };
    this.cam = { t: 0, lights: [], relevant: null, objects: [], ms: 0, ok: false, fails: 0, frames: 0, engines: null, lastError: '' };
    this.spat = new Map();
    this.v2vHazards = [];
    this.inflight = false;
    this.lastCap = 0;
    this.camAge = 99;
    // dedicated forward camera (telephoto, independent of the windshield view and the cockpit overlay)
    this.fwdCam = new THREE.PerspectiveCamera(CAM_VFOV, CAP_W / CAP_H, 0.5, 500);
    this.rt = new THREE.WebGLRenderTarget(CAP_W, CAP_H, { depthBuffer: true });
    this.rt.texture.colorSpace = THREE.SRGBColorSpace;
    this.buf = new Uint8Array(CAP_W * CAP_H * 4);
    this.c1 = document.createElement('canvas'); this.c1.width = CAP_W; this.c1.height = CAP_H;
    this.c2 = document.createElement('canvas'); this.c2.width = CAP_W; this.c2.height = CAP_H;
    this.hfov = deg(2 * Math.atan(Math.tan((CAM_VFOV * Math.PI) / 360) * (CAP_W / CAP_H)));
    this.previewCanvas = null;
    iot.on((m) => this.onMessage(m));
  }

  // ------------------------------------------------------------------ messages (V2I / V2V)
  onMessage(m) {
    if (this.faults.v2x) return;
    const d = m.data || {};
    const now = performance.now();
    if (m.type === 'V2I_SPAT') this.spat.set(d.node, { ...d, rx: now, sender: m.sender });
    else if ((m.type === 'V2V_HAZARD' || m.type === 'V2V_ACCIDENT') && d.x != null && d.z != null) {
      const same = this.v2vHazards.find((h) => Math.hypot(h.x - d.x, h.z - d.z) < 6 && h.kind === (d.hazard || 'accident'));
      const rec = { kind: d.hazard || 'accident', sub: d.sub || '', x: d.x, z: d.z, t: now, from: m.sender, ttl: m.type === 'V2V_ACCIDENT' ? 150000 : 14000 };
      if (same) Object.assign(same, rec); else this.v2vHazards.push(rec);
    }
  }

  spatFor(i, j) {
    const s = this.spat.get(`${i},${j}`);
    return s && performance.now() - s.rx < 2500 ? s : null;
  }

  // ------------------------------------------------------------------ health
  health() {
    const camStale = performance.now() - this.cam.t > 3200;
    return {
      radar: this.faults.radar ? 'FAULT' : 'OK',
      camera: this.faults.camera ? 'FAULT' : (!this.cam.ok || camStale ? (this.cam.frames ? 'NO DATA' : 'STARTING') : 'OK'),
      vision: this.cam.fails >= 3 ? 'BACKEND DOWN' : (this.cam.engines && /unavailable/i.test(this.cam.engines.objects) ? 'OPENCV (YOLO off)' : 'OK'),
      v2x: this.faults.v2x ? 'FAULT' : this.iot.status === 'connected' ? 'OK' : 'LOCAL ONLY',
    };
  }

  cameraUsable() { return !this.faults.camera && this.cam.ok && performance.now() - this.cam.t < 3200; }
  yoloAvailable() { return this.cam.engines && !/unavailable/i.test(this.cam.engines.objects || 'unavailable'); }

  // ------------------------------------------------------------------ radar (20 Hz)
  updateRadar(dt, ego) {
    this.radarT += dt;
    if (this.radarT < 0.05) return;
    this.radarT = 0;
    const tracks = [];
    let seen = 0, occ = 0;
    if (!this.faults.radar) {
      const s = Math.sin(ego.psi), c = Math.cos(ego.psi);
      for (const o of this.actors.objs) {
        if (o.id === 'ego') continue;
        const dx = o.x - ego.x, dz = o.z - ego.z;
        if (Math.abs(dx) > 100 || Math.abs(dz) > 100) continue;
        const f = dx * s + dz * c, l = dx * c - dz * s;
        const range = Math.hypot(dx, dz);
        const ang = Math.atan2(l, f);                               // + = left
        const longRange = f > 1 && f < 95 && Math.abs(ang) < 0.38;   // front radar +/-22 deg
        const corner = range < 34 && Math.abs(ang) < 1.5 && f > -4;  // corner radars
        if (!longRange && !corner) continue;
        if (!this.world.lineClear(ego.x, ego.z, o.x, o.z)) { occ++; continue; }
        seen++;
        const sr = 0.2 + 0.004 * range, nr = randn() * sr, nl = randn() * 0.1;
        const ux = dx / range, uz = dz / range;
        const nx = o.x + ux * nr - uz * nl, nz = o.z + uz * nr + ux * nl;
        tracks.push({
          id: o.id, kind: o.kind, sub: o.sub, x: nx, z: nz, vx: o.vx + randn() * 0.1, vz: o.vz + randn() * 0.1,
          psi: o.psi, r: o.r, len: o.len || 0, w: o.w || 0, f, l, range, ang, conf: 0.9 + Math.random() * 0.07, src: ['radar'],
        });
      }
    } else if (this.cameraUsable() && this.cam.objects.length) {
      // radar lost: fall back to camera-only tracks (YOLO + monocular range) - velocity unknown
      for (const d of this.cam.objects) {
        if (d.distance_m == null) continue;
        const bearing = Math.atan(((0.5 - d.cx) * 2) * Math.tan((this.hfov * Math.PI) / 360));
        const range = d.distance_m;
        const f = Math.cos(bearing) * range, l = Math.sin(bearing) * range;
        const s = Math.sin(ego.psi), c = Math.cos(ego.psi);
        tracks.push({ id: `cam-${d.label}-${Math.round(bearing * 20)}`, kind: d.category, sub: d.label, x: ego.x + f * s + l * c, z: ego.z + f * c - l * s,
          vx: 0, vz: 0, psi: ego.psi, r: d.category === 'vehicle' ? 0.95 : 0.4, len: d.category === 'vehicle' ? 4.5 : 0, w: 0, f, l, range, ang: bearing,
          conf: d.confidence * 0.8, src: ['camera'], velUnknown: true });
      }
    }
    // camera cross-confirmation (bearing match)
    if (this.cameraUsable()) {
      for (const t of tracks) {
        if (t.src.includes('camera')) continue;
        const hit = this.cam.objects.find((d) => Math.abs(Math.atan(((0.5 - d.cx) * 2) * Math.tan((this.hfov * Math.PI) / 360)) - t.ang) < 0.07);
        if (hit) { t.src.push('camera'); t.conf = Math.min(0.99, t.conf + 0.05); t.camLabel = hit.label; }
      }
    }
    this.radarStats = { seen, occluded: occ };
    this.tracks = tracks.sort((a, b) => a.range - b.range);
  }

  // ------------------------------------------------------------------ camera -> backend CV
  afterRender(now, ego) {
    if (this.faults.camera || this.inflight || now - this.lastCap < 240) return;
    this.lastCap = now;
    const cam = this.fwdCam;
    cam.position.copy(this.camera.position); cam.quaternion.copy(this.camera.quaternion); cam.updateMatrixWorld(true);
    const prevRT = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(this.rt);
    this.renderer.render(this.scene, cam);
    this.renderer.readRenderTargetPixels(this.rt, 0, 0, CAP_W, CAP_H, this.buf);
    this.renderer.setRenderTarget(prevRT);
    const ctx1 = this.c1.getContext('2d');
    ctx1.putImageData(new ImageData(new Uint8ClampedArray(this.buf.buffer.slice(0)), CAP_W, CAP_H), 0, 0);
    const ctx2 = this.c2.getContext('2d');
    ctx2.setTransform(1, 0, 0, -1, 0, CAP_H);             // GL rows are bottom-up
    ctx2.drawImage(this.c1, 0, 0);
    ctx2.setTransform(1, 0, 0, 1, 0, 0);
    if (this.previewCanvas) {
      const p = this.previewCanvas.getContext('2d');
      p.drawImage(this.c2, 0, 0, this.previewCanvas.width, this.previewCanvas.height);
    }
    this.inflight = true;
    const sent = performance.now();
    this.c2.toBlob((blob) => {
      if (!blob) { this.inflight = false; return; }
      fetch(`/api/vision/frame?hfov=${this.hfov.toFixed(1)}&vfov=${CAM_VFOV}&yolo=${this.useYolo ? 1 : 0}`, { method: 'POST', body: blob })
        .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
        .then((j) => {
          if (!j.ok) throw new Error(j.error || 'vision error');
          Object.assign(this.cam, { t: performance.now(), ok: true, fails: 0, frames: this.cam.frames + 1, lights: j.traffic_lights, relevant: j.relevant_signal,
            objects: j.objects, ms: j.inference_ms, rtt: performance.now() - sent, engines: j.engines, lastError: '' });
        })
        .catch((e) => { this.cam.fails++; this.cam.lastError = String(e.message || e); if (this.cam.fails >= 3) this.cam.ok = false; })
        .finally(() => { this.inflight = false; });
    }, 'image/jpeg', 0.88);
  }

  // ------------------------------------------------------------------ signal state for the approach ahead
  signalAhead(ego) {
    const k = kOfHeading(ego.psi);
    const ap = approachNode(ego.x, ego.z, k);
    const spat = this.faults.v2x ? null : this.spatFor(ap.i, ap.j);
    let v2i = null;
    if (spat) {
      const st = spat.states[k % 2];
      v2i = { color: st.color, toRed: st.color === 'red' ? 0 : st.toRed, toGreen: st.toGreen, src: 'V2I', rxAge: (performance.now() - spat.rx) / 1000 };
    }
    let camSig = null;
    if (this.cameraUsable() && this.cam.lights && ap.dStop > -0.5) {
      // Which detected lamp belongs to OUR approach? Gate each candidate on where the map says our signal head must
      // appear (range + bearing): rejects cross-street heads seen edge-on and signals of far-away junctions.
      const f = fwdOf(kHeading(k)), l = { x: f.z, z: -f.x };
      const hx = ap.i * S + f.x * 9.8 + l.x * 3.5, hz = ap.j * S + f.z * 9.8 + l.z * 3.5;
      const sE = Math.sin(ego.psi), cE = Math.cos(ego.psi);
      const fe = (hx - ego.x) * sE + (hz - ego.z) * cE, le = (hx - ego.x) * cE - (hz - ego.z) * sE;
      const expBearing = -Math.atan2(le, fe);                         // + = right of the image centre
      const tanH = Math.tan((this.hfov * Math.PI) / 360);
      let best = null;
      for (const r of this.cam.lights) {
        const bearing = Math.atan(((r.cx - 0.5) * 2) * tanH);
        const tol = Math.atan(3.5 / Math.max(fe, 8)) + 0.03;
        const okRange = r.distance_m == null || Math.abs(r.distance_m - fe) < 12 + 0.3 * fe;
        const err = Math.abs(bearing - expBearing);
        if (err < tol && okRange && (!best || err < best.err)) best = { r, err };
      }
      if (best) camSig = { color: best.r.color, toRed: null, src: 'CAMERA', dist: best.r.distance_m, conf: best.r.confidence };
    }
    const fused = fuseSignals([camSig, v2i]);
    let out = fused ? { ...fused } : { color: 'unknown', toRed: null, src: 'NONE' };
    // camera sees colour only; borrow timing from V2I when the colours agree
    if (camSig && v2i && camSig.color === v2i.color) out = { ...v2i, src: 'CAMERA+V2I', dist: camSig.dist };
    out.conflict = !!(camSig && v2i && camSig.color !== v2i.color);
    out.camera = camSig; out.v2i = v2i; out.ap = ap;
    return out;
  }

  // ------------------------------------------------------------------ V2V hazard hints
  activeV2vHazards(ego) {
    const now = performance.now();
    this.v2vHazards = this.v2vHazards.filter((h) => now - h.t < h.ttl);
    return this.v2vHazards;
  }
}
