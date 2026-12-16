"""Optional live routing through the public OSRM service (real road geometry and turn data).

Used only when a trip lies outside the offline Karnataka graph. If the network is unavailable
the caller gets a clear error instead of fabricated data.
"""
import requests

import config
from .router import Route, make_piece


class OsrmUnavailable(Exception):
    pass


def fetch_routes(origin, dest, origin_name="", dest_name="", alternatives=True, id_prefix="O"):
    if not config.ALLOW_ONLINE:
        raise OsrmUnavailable("Online routing disabled (SMARTDRIVE_ONLINE=0).")
    url = (f"{config.OSRM_URL}/route/v1/driving/{origin[1]},{origin[0]};{dest[1]},{dest[0]}")
    try:
        r = requests.get(url, params={"alternatives": "true" if alternatives else "false", "steps": "true",
                                      "overview": "false", "geometries": "geojson"},
                         headers={"User-Agent": "SmartDriveAcademicPrototype/1.0"},
                         timeout=config.ONLINE_TIMEOUT_S * 2)
        r.raise_for_status()
        data = r.json()
    except Exception as exc:  # network / HTTP / JSON problems
        raise OsrmUnavailable(f"OSRM routing service unreachable: {exc}")
    if data.get("code") != "Ok":
        raise OsrmUnavailable(f"OSRM returned: {data.get('code')}")
    routes = []
    for i, rt in enumerate(data["routes"]):
        pieces = []
        for leg in rt["legs"]:
            for st in leg["steps"]:
                coords = [(c[1], c[0]) for c in st["geometry"]["coordinates"]]
                if len(coords) < 2 or st["distance"] <= 0:
                    continue
                kph = min(120.0, max(8.0, st["distance"] / max(1.0, st["duration"]) * 3.6))
                pieces.append(make_piece(coords, kph, st.get("name") or "Road", end_node="",
                                         junction=True, cls="osrm"))
        if pieces:
            routes.append(Route(pieces, origin_name, dest_name, "OSRM (live OpenStreetMap data)",
                                f"{id_prefix}{i + 1}", "Fastest" if i == 0 else f"Alternative {i}"))
    if not routes:
        raise OsrmUnavailable("OSRM returned no route.")
    return routes
