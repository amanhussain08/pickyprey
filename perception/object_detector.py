"""Pedestrian / animal / vehicle detection with YOLO (optional) and monocular distance estimation."""
import math
import threading

import config

PEDESTRIAN = {"person"}
ANIMAL = {"bird", "cat", "dog", "horse", "sheep", "cow", "elephant", "bear", "zebra", "giraffe"}
VEHICLE = {"car", "truck", "bus", "motorcycle", "bicycle", "train"}
# Typical real-world heights (m) used with the pinhole model: distance = f * H / h_px
REAL_HEIGHT_M = {
    "person": 1.70, "dog": 0.55, "cat": 0.30, "cow": 1.40, "horse": 1.60, "sheep": 0.9, "elephant": 2.8,
    "car": 1.50, "truck": 3.2, "bus": 3.2, "motorcycle": 1.3, "bicycle": 1.1, "bird": 0.3,
}


def category(label):
    if label in PEDESTRIAN:
        return "pedestrian"
    if label in ANIMAL:
        return "animal"
    if label in VEHICLE:
        return "vehicle"
    return "obstacle"


def estimate_distance(label, bbox_h_px, img_h, vfov_deg):
    """Pinhole camera model with a class-specific nominal object height."""
    real_h = REAL_HEIGHT_M.get(label)
    if not real_h or bbox_h_px <= 0:
        return None
    focal_px = (img_h / 2.0) / math.tan(math.radians(vfov_deg) / 2.0)
    return real_h * focal_px / bbox_h_px


class YoloDetector:
    def __init__(self):
        self.model = None
        self.available = False
        self.reason = "not initialised"
        self._lock = threading.Lock()
        self._tried = False

    def _load(self):
        if self._tried:
            return
        self._tried = True
        if config.ENABLE_YOLO == "0":
            self.reason = "disabled (SMARTDRIVE_YOLO=0)"
            return
        try:
            from ultralytics import YOLO  # heavy import, only when needed
            self.model = YOLO(config.YOLO_MODEL)
            self.available, self.reason = True, f"{config.YOLO_MODEL} loaded"
        except ImportError:
            self.reason = "ultralytics not installed (pip install -r requirements-vision.txt)"
        except Exception as exc:
            self.reason = f"could not load model: {exc}"

    def status(self):
        return {"available": self.available, "reason": self.reason, "model": config.YOLO_MODEL}

    def detect(self, bgr, vfov_deg=45.0):
        with self._lock:
            self._load()
        if not self.available:
            return []
        h, w = bgr.shape[:2]
        out = []
        with self._lock:
            results = self.model(bgr, verbose=False, conf=config.YOLO_CONF)
        for r in results:
            for b in r.boxes:
                name = self.model.names.get(int(b.cls[0]), str(int(b.cls[0])))
                x1, y1, x2, y2 = [float(v) for v in b.xyxy[0]]
                cat = category(name)
                if name == "traffic light":
                    continue
                dist = estimate_distance(name, y2 - y1, h, vfov_deg)
                out.append({"label": name, "category": cat, "confidence": round(float(b.conf[0]), 2),
                            "bbox": [int(x1), int(y1), int(x2 - x1), int(y2 - y1)],
                            "cx": round((x1 + x2) / 2 / w, 4), "cy": round((y1 + y2) / 2 / h, 4),
                            "distance_m": None if dist is None else round(dist, 1), "source": "yolo"})
        out.sort(key=lambda d: d["distance_m"] if d["distance_m"] is not None else 1e9)
        return out


detector = YoloDetector()
