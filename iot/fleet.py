"""Simulated connected vehicles (V2V) and roadside units (V2I).

Everything produced here is labelled `simulated: true`. The fleet is the only part of the system
that "feels" the GROUND-TRUTH traffic; the ego vehicle only learns about congestion through the
messages these vehicles broadcast, exactly as a real Social-IoT deployment would.
"""
import random
import threading
import time

from navigation.geo import haversine_m
from navigation.router import OutOfGraph, Router
from navigation.traffic_model import TrafficModel, Zone

ROAD_CONDITIONS = [
    ("roadwork", "Road work, one lane closed"),
    ("pothole", "Potholes reported on the left lane"),
    ("fog", "Dense fog, reduced visibility"),
    ("wet", "Wet road surface, reduce speed"),
]

RSU_SITES = {   # name: (lat, lon) - illustrative toll plazas / junction units
    "RSU-Srirangapatna-Toll": (12.4214, 76.6947),
    "RSU-Maddur-Junction": (12.5846, 77.0449),
    "RSU-Ramanagara-Toll": (12.7157, 77.2810),
    "RSU-Kengeri-Gantry": (12.9081, 77.4828),
}


class FleetVehicle:
    def __init__(self, vid, route, s, direction):
        self.id, self.route, self.s, self.dir = vid, route, s, direction
        self.speed_kmh = 0.0
        self.slow_ticks = 0
        self.last_report = 0.0
        self.pinned = False   # probes pinned inside a congestion zone

    def position(self):
        lat, lon, hd = self.route.locate(self.s)
        return lat, lon, (hd + (180 if self.dir < 0 else 0)) % 360


class Fleet:
    def __init__(self, bus, router: Router, truth: TrafficModel, size=14, seed=7):
        self.bus, self.router, self.truth = bus, router, truth
        self.rng = random.Random(seed)
        self.vehicles = []
        self._lock = threading.RLock()
        self._thread = None
        self._stop = threading.Event()
        self._tick = 0
        self._build(size)

    # ------------------------------------------------------------------ setup
    def _build(self, size):
        routes = []
        for a, b in (((12.2958, 76.6394), (12.9716, 77.5946)), ((12.9716, 77.5946), (12.2958, 76.6394))):
            try:
                routes += self.router.plan(a, b, TrafficModel("empty"), k=3)
            except OutOfGraph:
                pass
        self.routes = routes
        for i in range(size):
            r = routes[i % len(routes)] if routes else None
            if r is None:
                break
            self.vehicles.append(FleetVehicle(f"CV-{101 + i}", r, self.rng.uniform(0, r.length_m), 1))

    def start(self):
        if self._thread and self._thread.is_alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._run, name="fleet", daemon=True)
        self._thread.start()

    def stop(self):
        self._stop.set()

    # ------------------------------------------------------------------ scenario controls
    def create_congestion(self, lat, lon, radius_m=7000.0, factor=0.12, note="Heavy congestion"):
        zone = self.truth.add(Zone(lat, lon, radius_m, factor, "congestion", source="ground truth (simulated)",
                                   note=note, ttl_s=1800))
        self._spawn_probes(zone, 5)
        return zone

    def create_accident(self, lat, lon, note="Multi-vehicle collision, lanes blocked"):
        zone = self.truth.add(Zone(lat, lon, 3500.0, 0.08, "accident", source="ground truth (simulated)",
                                   note=note, ttl_s=1800))
        witnesses = self._spawn_probes(zone, 3)
        w = witnesses[0] if witnesses else None
        plat, plon = (w.position()[:2] if w else (lat, lon))
        self.bus.publish(f"v2v/{w.id if w else 'CV-000'}/accident", "V2V_ACCIDENT", w.id if w else "CV-000",
                         {"lat": plat, "lon": plon, "severity": "major", "lanes_blocked": 2,
                          "radius_km": 3.5, "factor": 0.08, "note": note, "ttl_s": 420})
        return zone

    def clear_all(self):
        self.truth.clear()
        with self._lock:
            self.vehicles = [v for v in self.vehicles if not v.pinned]
            for v in self.vehicles:
                v.pinned = False

    def _spawn_probes(self, zone, n):
        """Place connected vehicles inside the zone, on whichever route passes through it."""
        best = None
        for r in self.routes:
            # find the route sample closest to the zone centre
            step = max(1, len(r.points) // 300)
            for p in r.points[::step]:
                d = haversine_m(p[0], p[1], zone.lat, zone.lon)
                if best is None or d < best[0]:
                    best = (d, r)
        out = []
        if not best:
            return out
        from navigation.geo import nearest_on_polyline
        route = best[1]
        s0, _ = nearest_on_polyline(route.points, route.cum, zone.lat, zone.lon)
        with self._lock:
            for i in range(n):
                v = FleetVehicle(f"CV-{200 + len(self.vehicles)}", route,
                                 max(0.0, min(route.length_m, s0 + self.rng.uniform(-0.7, 0.7) * zone.radius_m)),
                                 1 if i % 2 == 0 else -1)
                v.pinned = True
                self.vehicles.append(v)
                out.append(v)
        return out

    # ------------------------------------------------------------------ simulation loop
    def _run(self):
        while not self._stop.wait(1.0):
            try:
                self.step(1.0)
            except Exception:
                pass

    def step(self, dt):
        self._tick += 1
        now = time.time()
        self.truth.expire(now)
        with self._lock:
            vehicles = list(self.vehicles)
        for v in vehicles:
            lat, lon, _ = v.position()
            free = v.route.base_speed_ms(v.s) * 3.6
            factor = self.truth.factor_at(lat, lon)
            jitter = self.rng.uniform(0.9, 1.1) if factor > 0.5 else self.rng.uniform(0.6, 1.4)
            v.speed_kmh = max(2.0, free * factor * jitter)
            if v.pinned and factor >= 1.0:
                v.speed_kmh = free * 0.85
            v.s += v.dir * (v.speed_kmh / 3.6) * dt * (0.25 if v.pinned else 1.0)
            if v.s >= v.route.length_m:
                v.s, v.dir = v.route.length_m, -1
            elif v.s <= 0:
                v.s, v.dir = 0.0, 1
            ratio = v.speed_kmh / max(1.0, free)
            v.slow_ticks = v.slow_ticks + 1 if ratio < 0.35 else 0
            if self._tick % 2 == 0:
                lat, lon, hd = v.position()
                self.bus.publish(f"v2v/{v.id}/telemetry", "V2V_TELEMETRY", v.id,
                                 {"lat": round(lat, 5), "lon": round(lon, 5), "speed_kmh": round(v.speed_kmh, 1),
                                  "free_flow_kmh": round(free, 1), "heading": round(hd),
                                  "road": v.route.road_at(v.s)})
            if v.slow_ticks == 3 and now - v.last_report > 30:
                v.last_report = now
                lat, lon, _ = v.position()
                self.bus.publish(f"v2v/{v.id}/congestion", "V2V_CONGESTION", v.id,
                                 {"lat": round(lat, 5), "lon": round(lon, 5), "radius_km": 4.0,
                                  "factor": round(max(0.08, ratio), 2), "ttl_s": 120,
                                  "note": f"{v.id} is crawling at {v.speed_kmh:.0f} km/h"})
        if self._tick % 5 == 0:
            self._rsu_advisories()
        if self._tick % 60 == 30 and vehicles:
            self._random_road_condition(vehicles)

    def _rsu_advisories(self):
        for name, (la, lo) in RSU_SITES.items():
            for z in self.truth.zones():
                d = haversine_m(la, lo, z.lat, z.lon)
                if d < 35000 + z.radius_m:
                    self.bus.publish(f"v2i/{name}/advisory", "V2I_ADVISORY", name,
                                     {"lat": z.lat, "lon": z.lon, "radius_km": round(z.radius_m / 1000, 1),
                                      "factor": z.factor, "congestion": True, "ttl_s": 120,
                                      "message": f"{z.kind.title()} {d / 1000:.0f} km from this unit",
                                      "variable_message_sign": "HEAVY TRAFFIC AHEAD"},
                                     sender_kind="rsu")
                    break
            else:
                if self._tick % 30 == 0:
                    self.bus.publish(f"v2i/{name}/advisory", "V2I_ADVISORY", name,
                                     {"congestion": False, "message": "Road clear. Speed limit 80 km/h."},
                                     sender_kind="rsu")

    def _random_road_condition(self, vehicles):
        v = self.rng.choice(vehicles)
        if v.pinned:
            return
        cond, text = self.rng.choice(ROAD_CONDITIONS)
        lat, lon, _ = v.position()
        self.bus.publish(f"v2v/{v.id}/road", "V2V_ROAD_CONDITION", v.id,
                         {"lat": round(lat, 5), "lon": round(lon, 5), "condition": cond, "note": text,
                          "radius_km": 1.5, "factor": 0.85, "ttl_s": 120})
