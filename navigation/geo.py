"""Small geographic helpers (no external dependencies)."""
import math

EARTH_R = 6371000.0


def haversine_m(lat1, lon1, lat2, lon2):
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = p2 - p1
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_R * math.asin(min(1.0, math.sqrt(a)))


def bearing_deg(lat1, lon1, lat2, lon2):
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    y = math.sin(dl) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return (math.degrees(math.atan2(y, x)) + 360.0) % 360.0


def angle_diff(a, b):
    """Signed smallest difference b - a in degrees, range (-180, 180]."""
    d = (b - a + 180.0) % 360.0 - 180.0
    return 180.0 if d == -180.0 else d


def interpolate(p, q, t):
    return (p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t)


def polyline_cumulative(points):
    cum = [0.0]
    for i in range(1, len(points)):
        cum.append(cum[-1] + haversine_m(points[i - 1][0], points[i - 1][1], points[i][0], points[i][1]))
    return cum


def point_at(points, cum, d):
    """Return (lat, lon, heading_deg) at distance d metres along a polyline."""
    if not points:
        return (0.0, 0.0, 0.0)
    if d <= 0:
        i = 0
    elif d >= cum[-1]:
        i = len(points) - 2
        d = cum[-1]
    else:
        lo, hi = 0, len(cum) - 1
        while hi - lo > 1:
            mid = (lo + hi) // 2
            if cum[mid] <= d:
                lo = mid
            else:
                hi = mid
        i = lo
    if len(points) == 1:
        return (points[0][0], points[0][1], 0.0)
    seg = cum[i + 1] - cum[i]
    t = 0.0 if seg <= 0 else (d - cum[i]) / seg
    lat, lon = interpolate(points[i], points[i + 1], max(0.0, min(1.0, t)))
    return (lat, lon, bearing_deg(points[i][0], points[i][1], points[i + 1][0], points[i + 1][1]))


def nearest_on_polyline(points, cum, lat, lon):
    """Project a point on a polyline. Returns (distance_along_m, offset_m)."""
    best = (0.0, float("inf"))
    cos_lat = math.cos(math.radians(lat))
    for i in range(len(points) - 1):
        ax, ay = points[i][1] * cos_lat, points[i][0]
        bx, by = points[i + 1][1] * cos_lat, points[i + 1][0]
        px, py = lon * cos_lat, lat
        dx, dy = bx - ax, by - ay
        L2 = dx * dx + dy * dy
        t = 0.0 if L2 == 0 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / L2))
        qx, qy = ax + t * dx, ay + t * dy
        off = haversine_m(py, px / cos_lat, qy, qx / cos_lat)
        if off < best[1]:
            best = (cum[i] + t * (cum[i + 1] - cum[i]), off)
    return best


def resample(points, step_m):
    """Insert points so no segment is longer than step_m."""
    out = [points[0]]
    for i in range(1, len(points)):
        a, b = points[i - 1], points[i]
        d = haversine_m(a[0], a[1], b[0], b[1])
        n = max(1, int(math.ceil(d / step_m)))
        for k in range(1, n + 1):
            out.append(interpolate(a, b, k / n))
    return out
