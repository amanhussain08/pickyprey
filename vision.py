"""Image-upload detection (kept from the original starter, now backed by the perception package).

`detect_objects_from_image` analyses ONE uploaded still image with:
  * OpenCV traffic-signal recognition (always available)
  * YOLO pedestrian / animal / vehicle detection (when `ultralytics` is installed)
The live driving loop uses the same engines through POST /api/vision/frame.
"""
from perception import pipeline


def detect_objects_from_image(uploaded_file):
    try:
        result = pipeline.analyze_bytes(uploaded_file.read())
    except Exception as exc:  # never let a bad image take the server down
        return {"mode": "error", "message": str(exc), "detections": []}
    if not result.get("ok"):
        return {"mode": "error", "message": result.get("error", "Could not decode the uploaded image."),
                "detections": []}
    detections = [{"label": d["label"], "confidence": d["confidence"], "distance_m": d["distance_m"]}
                  for d in result["traffic_lights"] + result["objects"]]
    mode = "image_inference" if result["objects"] or "unavailable" not in result["engines"]["objects"] else "opencv_only"
    return {"mode": mode, "message": "Image analysed; this is a prototype, not a safety-rated detector.",
            "engines": result["engines"], "detections": detections,
            "traffic_lights": result["traffic_lights"], "objects": result["objects"]}
