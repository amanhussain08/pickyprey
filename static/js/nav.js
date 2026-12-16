// Navigation client: talks to /api/nav/*, draws the Leaflet map, surfaces notifications.
const L = window.L;

async function api(path, body, method = 'POST') {
  const r = await fetch(path, method === 'GET' ? {} : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  let j = null;
  try { j = await r.json(); } catch (e) { /* ignore */ }
  if (!r.ok || !j || j.ok === false) throw new Error((j && j.error) || `HTTP ${r.status}`);
  return j;
}

export class NavClient {
  constructor(mapEl, onNote) {
    this.onNote = onNote || (() => {});
    this.snap = { status: 'idle' };
    this.plan = null;
    this.selected = null;
    this.lastNote = 0;
    this.odo0 = 0;
    this.inflight = false;
    this.lastPoll = 0;
    this.following = true;
    this.map = null;
    this.layers = { alts: [], route: null, zones: [], dest: null };
    this.marker = null;
    if (L && mapEl) this.initMap(mapEl);
  }

  initMap(el) {
    this.map = L.map(el, { zoomControl: false, attributionControl: false, zoomSnap: 0.25 }).setView([12.7, 77.0], 8);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, opacity: 0.85, crossOrigin: true }).addTo(this.map);
    const icon = L.divIcon({ className: 'car-marker', html: '<div class="car-arrow"></div>', iconSize: [26, 26], iconAnchor: [13, 13] });
    this.marker = L.marker([12.2958, 76.6394], { icon, zIndexOffset: 1000 }).addTo(this.map);
    this.map.on('dragstart', () => { this.following = false; });
  }

  invalidate() { if (this.map) setTimeout(() => this.map.invalidateSize(), 60); }
  recenter() { this.following = true; if (this.map && this.snap.gps) this.map.setView([this.snap.gps.lat, this.snap.gps.lon], this.map.getZoom()); }

  async suggestions() { try { return (await api('/api/nav/suggest', null, 'GET')).places; } catch (e) { return []; } }

  async planRoute(destination) {
    const j = await api('/api/nav/plan', { destination });
    this.plan = j.plan; this.selected = j.plan.routes[0].id;
    this.drawPlan();
    return j.plan;
  }

  select(id) { this.selected = id; this.drawPlan(); }

  async start(ego) {
    if (!this.plan) throw new Error('Plan a route first.');
    const j = await api('/api/nav/start', { route_id: this.selected });
    this.odo0 = ego.odo;
    this.snap = j.nav; this.lastNote = j.nav.last_note_id || 0;
    this.route = j.route;
    this.clearAlts();
    this.drawRoute(j.route);
    return j;
  }

  async stop() { const j = await api('/api/nav/stop', {}); this.snap = j.nav; this.clearRoute(); this.clearAlts(); this.plan = null; return j; }
  async reset() { const j = await api('/api/nav/reset', {}); this.snap = j.nav; this.clearRoute(); this.clearAlts(); this.plan = null; this.lastNote = 0; }

  async tick(ego, now) {
    if (this.inflight || now - this.lastPoll < 500) return;
    this.lastPoll = now; this.inflight = true;
    try {
      const odo = this.snap.status === 'navigating' ? ego.odo - this.odo0 : 0;
      const j = await api('/api/nav/progress', { odometer_m: odo, speed_kmh: ego.speedKmh, since_note: this.lastNote });
      const s = j.nav;
      for (const n of s.notifications || []) {
        this.onNote(n);
        if (n.event === 'reroute' && n.route) { this.route = n.route; this.drawRoute(n.route); this.odo0 = ego.odo; }
      }
      this.lastNote = s.last_note_id || this.lastNote;
      this.snap = s;
      this.offline = false;
      this.updateMap();
    } catch (e) { this.offline = true; } finally { this.inflight = false; }
  }

  // ------------------------------------------------------------------ drawing
  clearAlts() { for (const l of this.layers.alts) l.remove(); this.layers.alts = []; }
  clearRoute() { if (this.layers.route) this.layers.route.remove(); this.layers.route = null; if (this.layers.dest) this.layers.dest.remove(); this.layers.dest = null; }

  drawPlan() {
    if (!this.map || !this.plan) return;
    this.clearAlts();
    for (const r of this.plan.routes) {
      const sel = r.id === this.selected;
      const line = L.polyline(r.geometry, { color: sel ? '#35a7ff' : '#7c8798', weight: sel ? 6 : 4, opacity: sel ? 0.95 : 0.6, dashArray: sel ? null : '8 8' }).addTo(this.map);
      line.on('click', () => { this.select(r.id); if (this.onSelect) this.onSelect(r.id); });
      this.layers.alts.push(line);
    }
    const sel = this.plan.routes.find((r) => r.id === this.selected) || this.plan.routes[0];
    this.map.fitBounds(L.polyline(sel.geometry).getBounds(), { padding: [24, 24] });
    this.drawDest();
  }

  drawDest() {
    const d = (this.plan && this.plan.destination) || this.snap.destination;
    if (!d || !this.map) return;
    if (this.layers.dest) this.layers.dest.remove();
    this.layers.dest = L.circleMarker([d.lat, d.lon], { radius: 9, color: '#fff', weight: 3, fillColor: '#ff3b3b', fillOpacity: 1 }).addTo(this.map).bindTooltip(d.name, { permanent: true, direction: 'top', className: 'dest-tip' });
  }

  drawRoute(r) {
    if (!this.map || !r) return;
    if (this.layers.route) this.layers.route.remove();
    this.layers.route = L.polyline(r.geometry, { color: '#2f9bff', weight: 7, opacity: 0.95 }).addTo(this.map);
    this.drawDest();
    this.map.fitBounds(this.layers.route.getBounds(), { padding: [24, 24] });
    this.following = false;
    setTimeout(() => { this.following = true; }, 2500);
  }

  updateMap() {
    if (!this.map) return;
    const s = this.snap;
    for (const l of this.layers.zones) l.remove();
    this.layers.zones = [];
    for (const z of s.traffic_zones || []) {
      const c = z.kind === 'accident' ? '#ff2d2d' : '#ff8a00';
      this.layers.zones.push(L.circle([z.lat, z.lon], { radius: z.radius_m, color: c, weight: 1, fillColor: c, fillOpacity: 0.25 }).addTo(this.map)
        .bindTooltip(`${z.kind} x${(+z.factor).toFixed(2)} (${z.source})`));
    }
    if (s.gps && this.marker) {
      this.marker.setLatLng([s.gps.lat, s.gps.lon]);
      const el = this.marker.getElement();
      if (el) el.firstChild.style.transform = `rotate(${s.gps.heading || 0}deg)`;
      if (this.following && s.status === 'navigating') this.map.panTo([s.gps.lat, s.gps.lon], { animate: true, duration: 0.4 });
    }
  }
}
