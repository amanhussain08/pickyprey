"""Road graph, traffic-aware routing (Dijkstra + Yen k-shortest paths) and the Route model."""
import hashlib
import heapq
import itertools
import math

from .geo import (angle_diff, bearing_deg, haversine_m, interpolate, point_at,
                  polyline_cumulative)
from .graph_data import EDGES, NODES, SUBDIVIDE_KM

BIN_M = 250.0
SNAP_MAX_M = 35000.0
CITY_CONNECTOR_KPH = 30.0


class OutOfGraph(Exception):
    """Origin or destination is too far from the offline road graph."""


# --------------------------------------------------------------------------------------
# Graph
# --------------------------------------------------------------------------------------
class Edge:
    __slots__ = ("id", "a", "b", "road", "cls", "kph", "pts", "cum", "length", "samples")

    def __init__(self, eid, a, b, road, cls, kph, pts):
        self.id, self.a, self.b, self.road, self.cls, self.kph = eid, a, b, road, cls, kph
        self.pts = pts
        self.cum = polyline_cumulative(pts)
        self.length = self.cum[-1]
        # midpoints of ~500 m slices, used to apply congestion zones
        n = max(1, int(math.ceil(self.length / 500.0)))
        self.samples = []
        for i in range(n):
            d0, d1 = self.length * i / n, self.length * (i + 1) / n
            lat, lon, _ = point_at(pts, self.cum, (d0 + d1) / 2)
            self.samples.append((lat, lon, d1 - d0))


def _bent_geometry(a, b, key, bend_ratio=0.045, spacing_m=2000.0):
    """Straight link with a gentle deterministic bend so roads do not look ruler-straight."""
    total = haversine_m(a[0], a[1], b[0], b[1])
    n = max(2, int(total / spacing_m))
    h = int(hashlib.md5(key.encode()).hexdigest()[:6], 16)
    sign = 1 if h % 2 == 0 else -1
    amp = bend_ratio * (0.6 + (h % 100) / 250.0)
    dlat, dlon = b[0] - a[0], b[1] - a[1]
    # perpendicular in lat/lon space
    px, py = -dlon, dlat
    norm = math.hypot(px, py) or 1.0
    pts = []
    for i in range(n + 1):
        t = i / n
        lat, lon = interpolate(a, b, t)
        off = sign * amp * math.sin(math.pi * t) * math.hypot(dlat, dlon)
        pts.append((lat + off * py / norm, lon + off * px / norm * 1.0))
    pts[0], pts[-1] = a, b
    return pts


class RoadGraph:
    def __init__(self):
        self.nodes = {}
        self.real_nodes = set(NODES)
        self.adj = {}
        self.edges = {}
        self._time_cache = {}
        for name, ll in NODES.items():
            self.nodes[name] = ll
            self.adj[name] = []
        counter = itertools.count(1)
        for a, b, road, kph, cls in EDGES:
            geom = _bent_geometry(NODES[a], NODES[b], f"{a}-{b}")
            self._add_split(a, b, road, kph, cls, geom, counter)

    def _add_split(self, a, b, road, kph, cls, geom, counter):
        cum = polyline_cumulative(geom)
        total = cum[-1]
        parts = max(1, int(math.ceil(total / (SUBDIVIDE_KM * 1000.0))))
        cuts = [total * i / parts for i in range(parts + 1)]
        prev_name = a
        for i in range(parts):
            d0, d1 = cuts[i], cuts[i + 1]
            pts = [point_at(geom, cum, d0)[:2]]
            pts += [geom[j] for j in range(len(geom)) if d0 < cum[j] < d1]
            pts.append(point_at(geom, cum, d1)[:2])
            nxt = b if i == parts - 1 else f"{a}~{b}~{i + 1}"
            if nxt not in self.nodes:
                self.nodes[nxt] = pts[-1]
                self.adj[nxt] = []
            self._add_edge(prev_name, nxt, road, cls, kph, pts, counter)
            prev_name = nxt

    def _add_edge(self, a, b, road, cls, kph, pts, counter):
        e1 = Edge(next(counter), a, b, road, cls, kph, pts)
        e2 = Edge(next(counter), b, a, road, cls, kph, list(reversed(pts)))
        self.adj[a].append(e1)
        self.adj[b].append(e2)
        self.edges[e1.id] = e1
        self.edges[e2.id] = e2

    def is_real(self, name):
        return name in self.real_nodes

    def nearest_node(self, lat, lon, real_only=True):
        best, bd = None, float("inf")
        for name, (la, lo) in self.nodes.items():
            if real_only and name not in self.real_nodes:
                continue
            d = haversine_m(lat, lon, la, lo)
            if d < bd:
                best, bd = name, d
        return best, bd

    def edge_time_s(self, e, traffic):
        key = (e.id, getattr(traffic, "version", 0), id(traffic))
        v = self._time_cache.get(key)
        if v is None:
            base = e.kph / 3.6
            v = 0.0
            for lat, lon, ln in e.samples:
                f = traffic.factor_at(lat, lon) if traffic else 1.0
                v += ln / (base * max(0.03, f))
            if len(self._time_cache) > 20000:
                self._time_cache.clear()
            self._time_cache[key] = v
        return v


# --------------------------------------------------------------------------------------
# Route
# --------------------------------------------------------------------------------------
def subpolyline(points, cum, d0, d1):
    if d1 <= d0:
        p = point_at(points, cum, d0)[:2]
        return [p, p]
    out = [point_at(points, cum, d0)[:2]]
    out += [points[i] for i in range(len(points)) if d0 < cum[i] < d1]
    out.append(point_at(points, cum, d1)[:2])
    return out


def make_piece(points, kph, road, end_node=None, junction=False, cls="highway"):
    return {"points": list(points), "kph": float(kph), "road": road,
            "end_node": end_node, "junction": junction, "cls": cls}


class Route:
    def __init__(self, pieces, origin_name="", dest_name="", provider="offline-graph", route_id="R0",
                 label=""):
        self.pieces = [p for p in pieces if len(p["points"]) >= 2]
        self.origin_name, self.dest_name = origin_name, dest_name
        self.provider = provider
        self.id = route_id
        self.label = label
        pts, ends = [], []
        for p in self.pieces:
            seg = p["points"]
            if pts and haversine_m(pts[-1][0], pts[-1][1], seg[0][0], seg[0][1]) < 1.0:
                seg = seg[1:]
            pts.extend(seg)
            ends.append(len(pts) - 1)
        self.points = pts
        self.cum = polyline_cumulative(pts) if pts else [0.0]
        self.length_m = self.cum[-1]
        self.piece_end_m = [self.cum[i] for i in ends]
        self._profile_key = None
        self._profile = None
        self._steps = None

    # -- geometry helpers
    def locate(self, d):
        return point_at(self.points, self.cum, max(0.0, min(self.length_m, d)))

    def _piece_index(self, d):
        for i, e in enumerate(self.piece_end_m):
            if d <= e + 1e-6:
                return i
        return len(self.pieces) - 1

    def road_at(self, d):
        return self.pieces[self._piece_index(d)]["road"] if self.pieces else ""

    def base_speed_ms(self, d):
        return self.pieces[self._piece_index(d)]["kph"] / 3.6

    # -- traffic-aware timing
    def profile(self, traffic):
        key = (id(traffic), getattr(traffic, "version", 0))
        if self._profile_key == key:
            return self._profile
        n = max(1, int(math.ceil(self.length_m / BIN_M)))
        prof = []
        for k in range(n):
            c = min(self.length_m, (k + 0.5) * BIN_M)
            lat, lon, _ = self.locate(c)
            f = traffic.factor_at(lat, lon) if traffic else 1.0
            prof.append(max(0.5, self.base_speed_ms(c) * max(0.03, f)))
        self._profile_key, self._profile = key, prof
        return prof

    def speed_at(self, d, traffic):
        prof = self.profile(traffic)
        return prof[min(len(prof) - 1, max(0, int(d // BIN_M)))]

    def time_between_s(self, d0, d1, traffic):
        d0, d1 = max(0.0, d0), min(self.length_m, d1)
        if d1 <= d0:
            return 0.0
        prof = self.profile(traffic)
        t, d = 0.0, d0
        while d < d1 - 1e-6:
            k = min(len(prof) - 1, int(d // BIN_M))
            seg_end = min(d1, (k + 1) * BIN_M)
            t += (seg_end - d) / prof[k]
            d = seg_end
        return t

    def remaining_s(self, progress_m, traffic):
        return self.time_between_s(progress_m, self.length_m, traffic)

    def worst_ahead(self, progress_m, lookahead_m, traffic):
        """Slowest effective-vs-free speed ratio within the look-ahead window."""
        prof = self.profile(traffic)
        worst, where = 1.0, None
        d = progress_m
        end = min(self.length_m, progress_m + lookahead_m)
        while d < end:
            k = min(len(prof) - 1, int(d // BIN_M))
            ratio = prof[k] / max(0.1, self.base_speed_ms((k + 0.5) * BIN_M))
            if ratio < worst:
                worst, where = ratio, (k + 0.5) * BIN_M
            d = (k + 1) * BIN_M
        return worst, where

    # -- slicing for re-routing
    def slice_pieces(self, d0, d1):
        out, start = [], 0.0
        for p, end in zip(self.pieces, self.piece_end_m):
            s, e = start, end
            start = end
            if e <= d0 or s >= d1:
                continue
            seg_cum = polyline_cumulative(p["points"])
            lo, hi = max(d0, s) - s, min(d1, e) - s
            q = dict(p)
            q["points"] = subpolyline(p["points"], seg_cum, lo, hi)
            if hi < (e - s) - 1.0:   # cut inside the piece
                q["end_node"], q["junction"] = None, False
            out.append(q)
        return out

    # -- turn-by-turn steps
    def steps(self):
        if self._steps is not None:
            return self._steps
        steps = []
        if not self.pieces:
            self._steps = steps
            return steps
        lat, lon, _ = self.locate(0)
        first_road = self.pieces[0]["road"]
        steps.append({"at_m": 0.0, "type": "depart", "text": f"Head onto {first_road}", "road": first_road,
                      "lat": lat, "lon": lon, "node": self.origin_name})
        for i in range(len(self.pieces) - 1):
            p, q = self.pieces[i], self.pieces[i + 1]
            if not p.get("junction"):
                continue
            at = self.piece_end_m[i]
            a, b = p["points"], q["points"]
            if len(a) < 2 or len(b) < 2:
                continue
            bin_ = bearing_deg(a[-2][0], a[-2][1], a[-1][0], a[-1][1])
            bout = bearing_deg(b[0][0], b[0][1], b[1][0], b[1][1])
            delta = angle_diff(bin_, bout)
            mag = abs(delta)
            side = "left" if delta < 0 else "right"
            node = p.get("end_node") or ""
            town = node if (node and "~" not in node) else ""
            road_changed = p["road"] != q["road"]
            if mag < 20:
                if not (road_changed or town):
                    continue
                typ = "straight"
                text = f"Continue onto {q['road']}" if road_changed else f"Continue straight through {town}"
            elif mag < 55:
                typ = f"slight_{side}"
                text = f"Bear {side} onto {q['road']}"
            elif mag < 135:
                typ = side
                text = f"Turn {side} onto {q['road']}"
            else:
                typ = f"sharp_{side}"
                text = f"Sharp {side} onto {q['road']}"
            lat, lon, _ = self.locate(at)
            steps.append({"at_m": at, "type": typ, "text": text, "road": q["road"], "lat": lat, "lon": lon,
                          "node": town})
        lat, lon, _ = self.locate(self.length_m)
        steps.append({"at_m": self.length_m, "type": "arrive", "text": f"Arrive at {self.dest_name}",
                      "road": "", "lat": lat, "lon": lon, "node": self.dest_name})
        self._steps = steps
        return steps

    def next_step(self, progress_m):
        for s in self.steps():
            if s["at_m"] > progress_m + 1.0:
                return s
        return self.steps()[-1] if self.steps() else None

    def via(self, limit=4):
        names = []
        for p in self.pieces[:-1]:
            if p["road"] == "City street":
                continue
            n = p.get("end_node")
            if n and "~" not in n and n not in (self.origin_name, self.dest_name) and n not in names:
                names.append(n)
        if len(names) > limit:
            idx = sorted({round(i * (len(names) - 1) / (limit - 1)) for i in range(limit)})
            names = [names[i] for i in idx]
        return names

    def as_dict(self, traffic=None, progress_m=0.0, full_geometry=True):
        eta = self.remaining_s(progress_m, traffic)
        free = self.remaining_s_free(progress_m)
        d = {
            "id": self.id, "label": self.label, "provider": self.provider,
            "origin": self.origin_name, "destination": self.dest_name,
            "via": self.via(), "length_km": round(self.length_m / 1000.0, 1),
            "remaining_km": round(max(0.0, self.length_m - progress_m) / 1000.0, 1),
            "eta_min": round(eta / 60.0, 1), "free_flow_min": round(free / 60.0, 1),
            "delay_min": round(max(0.0, eta - free) / 60.0, 1),
            "worst_ratio": round(self.worst_ahead(progress_m, 60000, traffic)[0], 2) if traffic else 1.0,
        }
        if full_geometry:
            step = max(1, len(self.points) // 400)
            d["geometry"] = [[round(p[0], 5), round(p[1], 5)] for p in self.points[::step]]
            if self.points and d["geometry"][-1] != [round(self.points[-1][0], 5), round(self.points[-1][1], 5)]:
                d["geometry"].append([round(self.points[-1][0], 5), round(self.points[-1][1], 5)])
            d["steps"] = [{k: (round(v, 5) if isinstance(v, float) else v) for k, v in s.items()}
                          for s in self.steps()]
        return d

    def remaining_s_free(self, progress_m):
        return self.time_between_s_free(progress_m, self.length_m)

    def time_between_s_free(self, d0, d1):
        t, d = 0.0, max(0.0, d0)
        while d < d1 - 1e-6:
            k = int(d // BIN_M)
            seg_end = min(d1, (k + 1) * BIN_M)
            t += (seg_end - d) / self.base_speed_ms(d + 1e-3)
            d = seg_end
        return t


# --------------------------------------------------------------------------------------
# Router
# --------------------------------------------------------------------------------------
class Router:
    def __init__(self, graph=None):
        self.graph = graph or RoadGraph()
        self._seq = itertools.count(1)

    # -- shortest paths
    def dijkstra(self, src, dst, traffic, banned_edges=frozenset(), banned_nodes=frozenset()):
        g = self.graph
        dist = {src: 0.0}
        prev = {}
        pq = [(0.0, src)]
        done = set()
        while pq:
            d, u = heapq.heappop(pq)
            if u in done:
                continue
            done.add(u)
            if u == dst:
                break
            for e in g.adj[u]:
                if e.id in banned_edges or e.b in banned_nodes:
                    continue
                nd = d + g.edge_time_s(e, traffic)
                if nd < dist.get(e.b, float("inf")):
                    dist[e.b] = nd
                    prev[e.b] = e
                    heapq.heappush(pq, (nd, e.b))
        if dst not in dist:
            return None
        path, n = [], dst
        while n != src:
            e = prev[n]
            path.append(e)
            n = e.a
        path.reverse()
        return dist[dst], path

    def k_shortest(self, src, dst, traffic, k=3, banned_first=frozenset()):
        first = self.dijkstra(src, dst, traffic, banned_first)
        if not first:
            return []
        A = [first]
        B, seen = [], {tuple(e.id for e in first[1])}
        counter = itertools.count()
        for _ in range(1, k):
            prev_path = A[-1][1]
            for i in range(len(prev_path)):
                spur = prev_path[i].a
                root = prev_path[:i]
                banned_edges = set(banned_first) if i == 0 else set()
                for _, p in A:
                    if len(p) > i and [e.id for e in p[:i]] == [e.id for e in root]:
                        banned_edges.add(p[i].id)
                banned_nodes = {e.a for e in root}
                res = self.dijkstra(spur, dst, traffic, banned_edges, banned_nodes)
                if not res:
                    continue
                total = root + res[1]
                key = tuple(e.id for e in total)
                if key in seen:
                    continue
                seen.add(key)
                cost = sum(self.graph.edge_time_s(e, traffic) for e in total)
                heapq.heappush(B, (cost, next(counter), total))
            if not B:
                break
            cost, _, path = heapq.heappop(B)
            A.append((cost, path))
        return A

    # -- building Route objects
    def _pieces_from_edges(self, edges):
        out = []
        for e in edges:
            out.append(make_piece(e.pts, e.kph, e.road, end_node=e.b,
                                  junction=self.graph.is_real(e.b), cls=e.cls))
        return out

    def _connector(self, a_ll, b_ll, node, junction):
        if haversine_m(a_ll[0], a_ll[1], b_ll[0], b_ll[1]) < 80:
            return None
        return make_piece([a_ll, b_ll], CITY_CONNECTOR_KPH, "City street", end_node=node,
                          junction=junction, cls="city")

    def _label_routes(self, routes, traffic):
        routes.sort(key=lambda r: r.remaining_s(0, traffic))
        for i, r in enumerate(routes):
            r.label = "Fastest" if i == 0 else f"Alternative {i}"
        return routes

    def plan(self, origin, dest, traffic, origin_name="", dest_name="", k=3):
        g = self.graph
        s, ds = g.nearest_node(origin[0], origin[1])
        d, dd = g.nearest_node(dest[0], dest[1])
        if ds > SNAP_MAX_M or dd > SNAP_MAX_M:
            raise OutOfGraph("Origin or destination is outside the built-in road graph.")
        if s == d:
            raise OutOfGraph("Origin and destination resolve to the same place.")
        routes = []
        for _, edges in self.k_shortest(s, d, traffic, k):
            pieces = []
            c = self._connector(origin, g.nodes[s], s, False)
            if c:
                pieces.append(c)
            pieces += self._pieces_from_edges(edges)
            c = self._connector(g.nodes[d], dest, None, False)
            if c:
                pieces.append(c)
            routes.append(Route(pieces, origin_name or s, dest_name or d, "offline-graph",
                                f"G{next(self._seq)}"))
        return self._label_routes(routes, traffic)

    def replan_from(self, route, progress_m, dest, traffic, dest_name="", k=3):
        """Alternatives from the vehicle's current position, never turning back."""
        g = self.graph
        fwd_node, fwd_m, behind = None, None, None
        for i, (p, end) in enumerate(zip(route.pieces, route.piece_end_m)):
            n = p.get("end_node")
            if n and end > progress_m + 50.0 and n in g.nodes:
                fwd_node, fwd_m = n, end
                behind = route.pieces[i - 1].get("end_node") if i > 0 else None
                break
        if fwd_node is None:
            return []
        # a vehicle on a road cannot make a U-turn: forbid the edge back to where it came from
        no_uturn = {e.id for e in g.adj[fwd_node] if behind and e.b == behind}
        prefix = route.slice_pieces(progress_m, fwd_m)
        d, dd = g.nearest_node(dest[0], dest[1])
        if dd > SNAP_MAX_M:
            return []
        routes = []
        results = [(0.0, [])] if fwd_node == d else self.k_shortest(fwd_node, d, traffic, k, no_uturn)
        for _, edges in results:
            pieces = list(prefix) + self._pieces_from_edges(edges)
            c = self._connector(g.nodes[d], dest, None, False)
            if c:
                pieces.append(c)
            routes.append(Route(pieces, route.origin_name, dest_name or route.dest_name, "offline-graph",
                                f"G{next(self._seq)}"))
        # offsets of the prefix mean "progress" for the new route is 0 at the current position
        return self._label_routes(routes, traffic)
