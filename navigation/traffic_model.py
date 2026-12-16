"""Congestion zones.

The same class is used for two purposes:
  * GROUND TRUTH (simulated world): where traffic is actually bad. Only the simulated fleet
    vehicles "see" it, exactly like real probe vehicles would.
  * VEHICLE KNOWLEDGE: what the ego vehicle has learned from V2V/V2I messages.
Routing always uses the vehicle's knowledge model, never the ground truth.
"""
import itertools
import threading
import time
from dataclasses import dataclass, field, asdict

from .geo import haversine_m

_ids = itertools.count(1)


@dataclass
class Zone:
    lat: float
    lon: float
    radius_m: float
    factor: float            # speed multiplier inside the zone (0.1 = crawling)
    kind: str = "congestion"  # congestion | accident | roadwork | weather
    source: str = "simulated"
    note: str = ""
    ttl_s: float = 600.0
    id: str = field(default_factory=lambda: f"Z{next(_ids)}")
    created: float = field(default_factory=time.time)

    @property
    def expires(self):
        return self.created + self.ttl_s

    def covers(self, lat, lon):
        return haversine_m(self.lat, self.lon, lat, lon) <= self.radius_m

    def as_dict(self):
        d = asdict(self)
        d["expires_in_s"] = max(0, round(self.expires - time.time(), 1))
        return d


class TrafficModel:
    def __init__(self, name="traffic"):
        self.name = name
        self._zones = {}
        self._lock = threading.RLock()
        self.version = 0

    def _bump(self):
        self.version += 1

    def add(self, zone: Zone):
        with self._lock:
            self._zones[zone.id] = zone
            self._bump()
        return zone

    def remove(self, zone_id):
        with self._lock:
            if self._zones.pop(zone_id, None) is not None:
                self._bump()

    def clear(self):
        with self._lock:
            if self._zones:
                self._zones.clear()
                self._bump()

    def expire(self, now=None):
        now = now or time.time()
        with self._lock:
            dead = [z for z, v in self._zones.items() if v.expires <= now]
            for z in dead:
                del self._zones[z]
            if dead:
                self._bump()
        return dead

    def zones(self):
        with self._lock:
            return list(self._zones.values())

    def factor_at(self, lat, lon):
        f = 1.0
        for z in self.zones():
            if z.factor < f and z.covers(lat, lon):
                f = z.factor
        return f

    def find_nearby(self, lat, lon, kind=None, within_m=4000):
        for z in self.zones():
            if (kind is None or z.kind == kind) and haversine_m(z.lat, z.lon, lat, lon) <= within_m + z.radius_m:
                return z
        return None
