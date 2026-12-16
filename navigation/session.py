"""Navigation session: trip state, ETA, V2V-driven congestion learning and automatic re-routing."""
import threading
import time
from collections import deque
from datetime import datetime, timedelta

from . import geocode
from .geo import haversine_m
from .osrm import OsrmUnavailable, fetch_routes
from .router import OutOfGraph, Router
from .traffic_model import TrafficModel, Zone

REROUTE_MIN_SAVING_S = 180.0      # only switch if the alternative saves >= 3 min
LOOKAHEAD_M = 60000.0
JAM_RATIO = 0.6                   # effective/free-flow speed below this is "heavy traffic"


class NavError(Exception):
    pass


class NavSession:
    def __init__(self, router: Router, bus, scale: float, knowledge: TrafficModel, truth: TrafficModel):
        self.router, self.bus = router, bus
        self.scale = scale
        self.knowledge, self.truth = knowledge, truth
        self._lock = threading.RLock()
        self.auto_scenario = True
        self.scenario_hook = None          # callable(route, progress_m) -> None, set by the app
        self._notes = deque(maxlen=60)
        self._note_id = 0
        self._probes = deque(maxlen=400)   # recent V2V telemetry used for congestion learning
        self._probe_zones = {}
        self.origin = dict(geocode.DEFAULT_ORIGIN)
        self.reset()
        bus.subscribe(self._on_message)

    # ------------------------------------------------------------------ state
    def reset(self):
        with self._lock:
            self.status = "idle"
            self.dest = None
            self.route = None
            self.candidates = []
            self.progress_m = 0.0
            self.done_m = 0.0            # route metres travelled across all route segments
            self.last_odo = None
            self.elapsed_s = 0.0         # virtual trip time (real traffic conditions applied)
            self.clock0 = datetime.now()
            self.route_status = "Normal"
            self.reroutes = 0
            self.scenario_fired = False
            self._eval_version = -1
            self._last_jam_key = ()
            self.original_length_m = 0.0
            self.knowledge.clear()
            self.truth.clear()
            self._probe_zones.clear()
            self._probes.clear()

    def notify(self, level, text, **extra):
        with self._lock:
            self._note_id += 1
            n = {"id": self._note_id, "level": level, "text": text, "ts": round(time.time(), 2), **extra}
            self._notes.append(n)
        return n

    # ------------------------------------------------------------------ planning
    def set_origin(self, lat, lon, name="Device GPS", source="browser geolocation (real GPS)"):
        with self._lock:
            if self.status == "navigating":
                raise NavError("Stop navigation before changing the origin.")
            self.origin = {"name": name, "lat": float(lat), "lon": float(lon), "source": source}

    def plan(self, destination_text):
        dest = geocode.resolve(destination_text)
        if not dest:
            raise NavError(f"Could not find '{destination_text}'. Try a city such as Bengaluru, Mandya or Tumakuru.")
        origin = self.origin
        with self._lock:
            if self.status == "navigating":
                raise NavError("Navigation is active. Stop it before planning a new trip.")
            routes, provider_note = [], ""
            try:
                routes = self.router.plan((origin["lat"], origin["lon"]), (dest["lat"], dest["lon"]),
                                          self.knowledge, origin["name"], dest["name"])
            except OutOfGraph as exc:
                try:
                    routes = fetch_routes((origin["lat"], origin["lon"]), (dest["lat"], dest["lon"]),
                                          origin["name"], dest["name"])
                    provider_note = "Live OSRM routing (OpenStreetMap data)."
                except OsrmUnavailable as exc2:
                    raise NavError(f"{exc} Online routing is also unavailable: {exc2}")
            if not routes:
                raise NavError("No route found between the origin and destination.")
            self.dest, self.candidates = dest, routes
            self.status = "planned"
            return {"origin": origin, "destination": dest, "provider_note": provider_note,
                    "routes": [r.as_dict(self.knowledge, 0.0) for r in routes]}

    def start(self, route_id=None):
        with self._lock:
            if not self.candidates:
                raise NavError("Plan a route first.")
            route = next((r for r in self.candidates if r.id == route_id), self.candidates[0])
            self.route = route
            self.original_length_m = route.length_m
            self.progress_m = self.done_m = 0.0
            self.elapsed_s = 0.0
            self.last_odo = None
            self.clock0 = datetime.now()
            self.status = "navigating"
            self.route_status = "Normal" if route is self.candidates[0] else "Alternative route"
            self.scenario_fired = False
            self._last_jam_key = ()
            self._eval_version = self.knowledge.version
            self.notify("info", f"Navigation started to {self.dest['name']} - {route.length_m / 1000:.0f} km "
                                f"via {', '.join(route.via()) or 'direct route'}.")
            return route.as_dict(self.knowledge, 0.0)

    def stop(self):
        with self._lock:
            was = self.status
            self.status = "idle"
            self.route = None
            self.candidates = []
            if was == "navigating":
                self.notify("info", "Navigation stopped.")

    # ------------------------------------------------------------------ V2X ingest
    def _on_message(self, msg):
        t, d = msg["type"], msg["data"]
        try:
            if t == "V2V_TELEMETRY" and "lat" in d and "lon" in d:
                self._probes.append({"ts": time.time(), "lat": d["lat"], "lon": d["lon"],
                                     "ratio": max(0.0, min(1.5, d.get("speed_kmh", 0) /
                                                           max(1.0, d.get("free_flow_kmh", 60)))),
                                     "sender": msg["sender"]})
                self._aggregate_probes()
            elif t in ("V2V_ACCIDENT", "V2V_CONGESTION", "V2V_ROAD_CONDITION", "V2I_ADVISORY") and "lat" in d:
                kind = {"V2V_ACCIDENT": "accident", "V2V_CONGESTION": "congestion",
                        "V2V_ROAD_CONDITION": d.get("condition", "roadwork"),
                        "V2I_ADVISORY": "congestion"}[t]
                if t == "V2I_ADVISORY" and not d.get("congestion"):
                    return
                factor = float(d.get("factor", {"accident": 0.12, "congestion": 0.25}.get(kind, 0.7)))
                radius = float(d.get("radius_km", 3.0)) * 1000.0
                existing = self.knowledge.find_nearby(d["lat"], d["lon"], kind=kind, within_m=2500)
                if existing:
                    existing.created = time.time()
                    existing.factor = min(existing.factor, factor)
                else:
                    self.knowledge.add(Zone(d["lat"], d["lon"], radius, factor, kind,
                                            source=f"{t} from {msg['sender']}", note=d.get("note", ""),
                                            ttl_s=float(d.get("ttl_s", 420))))
        except Exception:
            pass

    def _aggregate_probes(self):
        now = time.time()
        recent = [p for p in self._probes if now - p["ts"] < 25.0]
        cells = {}
        for p in recent:
            cells.setdefault((round(p["lat"] / 0.04), round(p["lon"] / 0.04)), []).append(p)
        for cell, ps in cells.items():
            if len(ps) < 2:
                continue
            ratio = sum(p["ratio"] for p in ps) / len(ps)
            lat = sum(p["lat"] for p in ps) / len(ps)
            lon = sum(p["lon"] for p in ps) / len(ps)
            zid = self._probe_zones.get(cell)
            zone = next((z for z in self.knowledge.zones() if z.id == zid), None)
            if ratio < 0.5:
                factor = max(0.08, min(0.6, ratio))
                if zone:
                    zone.created = now
                    if abs(zone.factor - factor) > 0.03:
                        zone.factor = factor
                        self.knowledge._bump()
                else:
                    spread = max(haversine_m(lat, lon, p["lat"], p["lon"]) for p in ps)
                    radius = max(2500.0, min(5000.0, 2000.0 + 1.2 * spread))
                    z = self.knowledge.add(Zone(lat, lon, radius, factor, "congestion",
                                                source=f"V2V probe aggregation ({len(ps)} vehicles)",
                                                note="Slow-moving traffic reported by connected vehicles",
                                                ttl_s=90.0))
                    self._probe_zones[cell] = z.id
            elif ratio > 0.8 and zone:
                self.knowledge.remove(zone.id)
                self._probe_zones.pop(cell, None)

    # ------------------------------------------------------------------ progress / re-routing
    def update(self, odometer_m, speed_kmh=0.0, since_note=0):
        with self._lock:
            self.knowledge.expire()
            if self.status != "navigating" or not self.route:
                return self.snapshot(since_note)
            if self.last_odo is None or odometer_m < self.last_odo:
                self.last_odo = odometer_m
            d_sim = max(0.0, odometer_m - self.last_odo)
            self.last_odo = odometer_m
            d_route = min(d_sim * self.scale, 5000.0)      # guard against jumps
            old = self.progress_m
            self.progress_m = min(self.route.length_m, old + d_route)
            moved = self.progress_m - old
            self.done_m += moved
            # the trip really takes as long as the TRUE traffic says (ground truth, not knowledge)
            self.elapsed_s += self.route.time_between_s(old, self.progress_m, self.truth)
            if self.progress_m >= self.route.length_m - 30.0:
                self.status = "arrived"
                self.notify("success", f"You have arrived at {self.dest['name']}.")
                return self.snapshot(since_note)
            if (self.auto_scenario and not self.scenario_fired and self.scenario_hook
                    and self.done_m >= 0.45 * self.original_length_m):
                self.scenario_fired = True
                self.scenario_hook(self.route, self.progress_m)
            self._evaluate_traffic()
            return self.snapshot(since_note)

    def _evaluate_traffic(self):
        if self.knowledge.version == self._eval_version:
            return
        self._eval_version = self.knowledge.version
        route, prog = self.route, self.progress_m
        ratio, where = route.worst_ahead(prog, LOOKAHEAD_M, self.knowledge)
        if ratio >= JAM_RATIO:
            return
        key = tuple(sorted(z.id for z in self.knowledge.zones() if z.factor < JAM_RATIO))
        if key == self._last_jam_key:
            return                       # same jam already handled; do not spam the driver
        self._last_jam_key = key
        zone_note = self._zone_ahead_text(route, where)
        self.notify("warning", "Heavy traffic detected. Finding a faster route.", event="traffic",
                    detail=zone_note)
        current_eta = route.remaining_s(prog, self.knowledge)
        alts = self._alternatives_from_here()
        best = alts[0] if alts else None
        if best and best.remaining_s(0, self.knowledge) <= current_eta - REROUTE_MIN_SAVING_S:
            new_eta = best.remaining_s(0, self.knowledge)
            saving = (current_eta - new_eta) / 60.0
            self.route = best
            self.candidates = [best] + [a for a in alts[1:]]
            self.progress_m = 0.0
            self.route_status = "Alternative route"
            self.reroutes += 1
            self._eval_version = self.knowledge.version
            arrival = (self._virtual_now() + timedelta(seconds=new_eta)).strftime("%H:%M")
            via = ", ".join(best.via()) or "direct"
            self.notify("success", f"Faster route found via {via}. Saves {saving:.0f} min. New arrival {arrival}.",
                        event="reroute", route=best.as_dict(self.knowledge, 0.0),
                        saving_min=round(saving, 1), arrival=arrival)
        else:
            delay = max(0.0, current_eta - route.remaining_s_free(prog)) / 60.0
            self.notify("info", f"No faster alternative exists. Staying on the current route (+{delay:.0f} min delay).",
                        event="no_reroute")

    def _alternatives_from_here(self):
        route, prog = self.route, self.progress_m
        dest = (self.dest["lat"], self.dest["lon"])
        alts = []
        if route.provider.startswith("offline"):
            alts = self.router.replan_from(route, prog, dest, self.knowledge, self.dest["name"])
        else:
            lat, lon, _ = route.locate(prog)
            try:
                alts = fetch_routes((lat, lon), dest, route.origin_name, self.dest["name"], id_prefix="OR")
                alts.sort(key=lambda r: r.remaining_s(0, self.knowledge))
            except OsrmUnavailable:
                alts = []
        return alts

    def _zone_ahead_text(self, route, where):
        if where is None:
            return ""
        lat, lon, _ = route.locate(where)
        z = self.knowledge.find_nearby(lat, lon, within_m=3000)
        near = f"{(where - self.progress_m) / 1000:.0f} km ahead on route"
        if z:
            return f"{z.kind.title()} {near} (source: {z.source}, speed x{z.factor:.2f})"
        return f"Slow traffic {near}"

    def _virtual_now(self):
        return self.clock0 + timedelta(seconds=self.elapsed_s)

    # ------------------------------------------------------------------ snapshot
    def snapshot(self, since_note=0):
        with self._lock:
            notes = [n for n in self._notes if n["id"] > since_note]
            base = {"status": self.status, "route_status": self.route_status, "reroutes": self.reroutes,
                    "origin": self.origin, "destination": self.dest, "scale": self.scale,
                    "notifications": notes, "last_note_id": self._note_id,
                    "auto_scenario": self.auto_scenario,
                    "traffic_zones": [z.as_dict() for z in self.knowledge.zones()],
                    "truth_zone_count": len(self.truth.zones()),
                    "data_sources": self._sources()}
            if self.status not in ("navigating", "arrived") or not self.route:
                base["gps"] = {"lat": self.origin["lat"], "lon": self.origin["lon"], "heading": 0,
                               "road": "", "source": self.origin["source"]}
                return base
            r, p = self.route, self.progress_m
            lat, lon, hd = r.locate(p)
            nxt = r.next_step(p)
            eta_s = r.remaining_s(p, self.knowledge)
            free_s = r.remaining_s_free(p)
            ratio, where = r.worst_ahead(p, LOOKAHEAD_M, self.knowledge)
            base.update({
                "gps": {"lat": round(lat, 6), "lon": round(lon, 6), "heading": round(hd, 1),
                        "road": r.road_at(p), "source": "simulated GPS (position follows route progress)"},
                "route_id": r.id, "provider": r.provider,
                "route_via": r.via(), "route_label": r.label,
                "remaining_km": round((r.length_m - p) / 1000, 1),
                "done_km": round(self.done_m / 1000, 1),
                "progress_pct": round(100 * min(1.0, self.done_m / max(1.0, self.original_length_m)), 1),
                "eta_min": round(eta_s / 60, 1), "delay_min": round(max(0, eta_s - free_s) / 60, 1),
                "arrival": (self._virtual_now() + timedelta(seconds=eta_s)).strftime("%H:%M"),
                "virtual_clock": self._virtual_now().strftime("%H:%M"),
                "next_step": None if not nxt else {
                    "type": nxt["type"], "text": nxt["text"], "road": nxt["road"],
                    "distance_m": round(max(0.0, nxt["at_m"] - p)), "at_m": round(nxt["at_m"])},
                "traffic_ahead": {"ratio": round(ratio, 2),
                                  "distance_km": None if where is None else round((where - p) / 1000, 1),
                                  "level": "heavy" if ratio < JAM_RATIO else ("moderate" if ratio < 0.85 else "free")},
            })
            return base

    def _sources(self):
        return {"routing": "offline graph (approximate) / live OSRM when outside graph",
                "traffic": "SIMULATED probe vehicles over the Social-IoT bus (no live traffic API configured)",
                "gps": "SIMULATED from route progress; real browser GPS can be used as the origin"}
