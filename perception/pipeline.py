"""Frame analysis entry point used by /api/vision/frame and the image-upload endpoint."""
import time

import cv2
import numpy as np

from . import object_detector, signal_detector


def decode(data: bytes):
    arr = np.frombuffer(data, dtype=np.uint8)
    return cv2.imdecode(arr, cv2.IMREAD_COLOR)


def analyze_frame(bgr, hfov_deg=70.0, vfov_deg=41.0, run_yolo=True):
    t0 = time.perf_counter()
    h, w = bgr.shape[:2]
    lights = signal_detector.detect_traffic_lights(bgr, hfov_deg)
    relevant = signal_detector.pick_relevant(lights)
    objects = object_detector.detector.detect(bgr, vfov_deg) if run_yolo else []
    return {
        "ok": True,
        "frame": {"width": w, "height": h},
        "traffic_lights": lights,
        "relevant_signal": relevant,
        "objects": objects,
        "engines": {"traffic_light": "OpenCV HSV + shape + housing check (real CV)",
                    "objects": "YOLO (real CV)" if object_detector.detector.available
                    else f"YOLO unavailable: {object_detector.detector.reason}"},
        "inference_ms": round((time.perf_counter() - t0) * 1000.0, 1),
        "note": "Real computer vision running on frames rendered by the SIMULATED camera.",
    }


def analyze_bytes(data: bytes, **kw):
    img = decode(data)
    if img is None:
        return {"ok": False, "error": "Could not decode image."}
    return analyze_frame(img, **kw)
