"""Destination lookup: offline alias table first, OpenStreetMap Nominatim when online."""
import re

import requests

import config
from .graph_data import ALIASES, NODES

DEFAULT_ORIGIN = {"name": "Mysuru city centre", "lat": 12.3051, "lon": 76.6551, "source": "simulated GPS"}

_COORD = re.compile(r"^\s*(-?\d+(?:\.\d+)?)\s*[,; ]\s*(-?\d+(?:\.\d+)?)\s*$")


def resolve(text):
    """Return {name, lat, lon, source} or None."""
    q = (text or "").strip()
    if not q:
        return None
    m = _COORD.match(q)
    if m:
        lat, lon = float(m.group(1)), float(m.group(2))
        if -90 <= lat <= 90 and -180 <= lon <= 180:
            return {"name": f"{lat:.4f}, {lon:.4f}", "lat": lat, "lon": lon, "source": "coordinates"}
    key = re.sub(r"[^a-z ]", "", q.lower().split(",")[0]).strip()
    node = ALIASES.get(key)
    if node is None:
        for alias, n in ALIASES.items():
            if key and (key == alias or (len(key) >= 4 and (key in alias or alias in key))):
                node = n
                break
    if node:
        lat, lon = NODES[node]
        return {"name": node, "lat": lat, "lon": lon, "source": "offline place table"}
    if config.ALLOW_ONLINE:
        try:
            r = requests.get(f"{config.NOMINATIM_URL}/search",
                             params={"q": q, "format": "jsonv2", "limit": 1},
                             headers={"User-Agent": "SmartDriveAcademicPrototype/1.0"},
                             timeout=config.ONLINE_TIMEOUT_S)
            r.raise_for_status()
            data = r.json()
            if data:
                name = data[0].get("display_name", q).split(",")[0:2]
                return {"name": ", ".join(s.strip() for s in name), "lat": float(data[0]["lat"]),
                        "lon": float(data[0]["lon"]), "source": "OpenStreetMap Nominatim (live)"}
        except Exception:
            return None
    return None


def suggestions():
    return sorted({n for n in NODES if n not in ("Thalaghattapura",)})
