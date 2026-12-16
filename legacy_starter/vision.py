"""
Optional computer-vision integration.
Install the 'vision' extras and provide a compatible YOLO model to run inference.
This demo intentionally does not pretend that simulated dashboard events are camera detections.
"""
def detect_objects_from_image(uploaded_file):
    try:
        import cv2
        import numpy as np
        from ultralytics import YOLO
    except ImportError:
        return {
            "mode": "unavailable",
            "message": "Install the optional vision dependencies: pip install -r requirements-vision.txt",
            "detections": []
        }

    # A pretrained COCO model can identify people and common animals/vehicles.
    # Downloading/loading weights may require internet on first run.
    try:
        raw = uploaded_file.read()
        arr = np.frombuffer(raw, dtype=np.uint8)
        frame = cv2.imdecode(arr, cv2.IMREAD_COLOR)
        if frame is None:
            return {"mode": "error", "message": "Could not decode the uploaded image.", "detections": []}
        model = YOLO("yolov8n.pt")
        results = model(frame, verbose=False)
        detections = []
        for result in results:
            for box in result.boxes:
                cls_id = int(box.cls[0])
                name = model.names.get(cls_id, str(cls_id))
                confidence = float(box.conf[0])
                if confidence >= 0.35:
                    detections.append({"label": name, "confidence": round(confidence, 2)})
        return {"mode": "image_inference", "message": "Image inference completed; not a live safety system.",
                "detections": detections}
    except Exception as exc:
        return {"mode": "error", "message": str(exc), "detections": []}
