"""Traffic-signal recognition with classical computer vision (OpenCV, HSV colour segmentation).

Pipeline
  1. Convert the camera frame to HSV and threshold the three lamp colours (red, amber, green).
  2. Clean the masks with morphology, extract connected blobs.
  3. Keep only blobs that look like a lit signal lamp:
        - roughly circular (blob area vs. its enclosing circle)
        - near-square bounding box
        - in the upper part of the image (lamps hang above the road)
        - surrounded by a dark housing (rejects tail-lights, red cars, billboards)
  4. Return the lamp colour, bounding box, confidence and an estimated distance.
This is real image processing; in this prototype it runs on frames rendered by the 3D simulator.
"""
import math

import cv2
import numpy as np

# (lower, upper) HSV ranges, OpenCV scale H:0-179
RANGES = {
    "red": [((0, 110, 150), (10, 255, 255)), ((168, 110, 150), (179, 255, 255))],
    "yellow": [((16, 110, 170), (34, 255, 255))],
    "green": [((45, 90, 140), (90, 255, 255))],
}
LAMP_DIAMETER_M = 0.30
MIN_AREA_PX = 6


def _mask(hsv, color):
    m = None
    for lo, hi in RANGES[color]:
        part = cv2.inRange(hsv, np.array(lo, np.uint8), np.array(hi, np.uint8))
        m = part if m is None else cv2.bitwise_or(m, part)
    return m


def _housing_score(gray, x, y, w, h):
    """Fraction of dark pixels in a ring around the lamp - signal heads are black."""
    H, W = gray.shape
    pad = max(2, int(max(w, h) * 0.9))
    x0, y0, x1, y1 = max(0, x - pad), max(0, y - pad), min(W, x + w + pad), min(H, y + h + pad)
    roi = gray[y0:y1, x0:x1]
    if roi.size == 0:
        return 0.0
    ring = np.ones(roi.shape, bool)
    ring[(y - y0):(y - y0 + h), (x - x0):(x - x0 + w)] = False
    if ring.sum() == 0:
        return 0.0
    return float((roi[ring] < 70).mean())


def estimate_distance(diameter_px, img_w, hfov_deg):
    if diameter_px <= 0:
        return None
    focal_px = (img_w / 2.0) / math.tan(math.radians(hfov_deg) / 2.0)
    return LAMP_DIAMETER_M * focal_px / diameter_px


def detect_traffic_lights(bgr, hfov_deg=70.0, horizon_fraction=0.72):
    h, w = bgr.shape[:2]
    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    kernel = np.ones((2, 2), np.uint8)
    found = []
    for color in ("red", "yellow", "green"):
        m = cv2.morphologyEx(_mask(hsv, color), cv2.MORPH_OPEN, kernel)
        m = cv2.dilate(m, kernel, iterations=1)
        n, _, stats, cents = cv2.connectedComponentsWithStats(m, connectivity=8)
        for i in range(1, n):
            x, y, bw, bh, area = stats[i]
            if area < MIN_AREA_PX or bw < 3 or bh < 3:
                continue
            if (y + bh / 2) > h * horizon_fraction:        # lamps are in the upper part of the view
                continue
            aspect = bw / float(bh)
            if not 0.55 <= aspect <= 1.8:
                continue
            circ = area / (math.pi * (max(bw, bh) / 2.0) ** 2)
            if circ < 0.45:
                continue
            housing = _housing_score(gray, x, y, bw, bh)
            if housing < 0.30:
                continue
            conf = min(0.99, 0.35 + 0.35 * min(1.0, circ) + 0.30 * min(1.0, housing / 0.6))
            diameter = (bw + bh) / 2.0
            found.append({
                "label": f"traffic_light_{color}", "color": color, "confidence": round(conf, 2),
                "bbox": [int(x), int(y), int(bw), int(bh)],
                "cx": round((x + bw / 2.0) / w, 4), "cy": round((y + bh / 2.0) / h, 4),
                "distance_m": None if (d := estimate_distance(diameter, w, hfov_deg)) is None else round(d, 1),
                "source": "opencv-hsv",
            })
    found.sort(key=lambda d: d["bbox"][2] * d["bbox"][3], reverse=True)
    return found


def pick_relevant(lights, lane_halfwidth=0.38):
    """The signal governing our lane: the biggest (closest) lamp roughly in front of the car."""
    ahead = [d for d in lights if abs(d["cx"] - 0.5) <= lane_halfwidth]
    return ahead[0] if ahead else None
