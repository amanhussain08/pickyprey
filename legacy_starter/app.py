from flask import Flask, render_template, jsonify, request
from traffic_engine import VehicleState, route_options, simulate_route_update
from vision import detect_objects_from_image

app = Flask(__name__)
vehicle = VehicleState()

@app.get("/")
def index():
    return render_template("index.html")

@app.get("/api/state")
def state():
    return jsonify(vehicle.as_dict())

@app.post("/api/control")
def control():
    data = request.get_json(silent=True) or {}
    action = data.get("action", "")
    result = vehicle.apply(action)
    return jsonify({"ok": True, "state": vehicle.as_dict(), "message": result})

@app.post("/api/signal")
def signal():
    data = request.get_json(silent=True) or {}
    colour = data.get("colour", "green").lower()
    if colour not in {"red", "yellow", "green"}:
        return jsonify({"ok": False, "error": "Signal must be red, yellow or green"}), 400
    vehicle.signal = colour
    if vehicle.ai_enabled and colour == "red":
        vehicle.brake()
        message = "Red signal detected — controlled braking engaged."
    elif colour == "yellow":
        message = "Yellow signal detected — prepare to stop."
    else:
        message = "Green signal — proceed only when the path is clear."
    return jsonify({"ok": True, "state": vehicle.as_dict(), "message": message})

@app.post("/api/hazard")
def hazard():
    data = request.get_json(silent=True) or {}
    kind = data.get("kind", "pedestrian")
    if kind not in {"pedestrian", "animal", "vehicle", "obstacle"}:
        return jsonify({"ok": False, "error": "Unknown hazard type"}), 400
    vehicle.hazard = kind
    if vehicle.ai_enabled and vehicle.auto_brake:
        vehicle.brake(emergency=True)
        message = f"{kind.title()} detected — emergency braking simulation activated."
    else:
        message = f"{kind.title()} detected — warning displayed; automatic braking is disabled."
    return jsonify({"ok": True, "state": vehicle.as_dict(), "message": message})

@app.post("/api/destination")
def destination():
    data = request.get_json(silent=True) or {}
    dest = (data.get("destination") or "").strip()
    if not dest:
        return jsonify({"ok": False, "error": "Enter a destination."}), 400
    vehicle.destination = dest
    vehicle.navigation = True
    return jsonify({"ok": True, "state": vehicle.as_dict(),
                    "routes": route_options(dest),
                    "message": f"Demo navigation started for {dest}. Route and ETA are illustrative."})

@app.post("/api/congestion")
def congestion():
    data = request.get_json(silent=True) or {}
    severity = data.get("severity", "high")
    vehicle.route_status = "Alternative route" if severity == "high" else "Primary route"
    vehicle.traffic = severity
    route = simulate_route_update(vehicle.destination, severity)
    return jsonify({"ok": True, "state": vehicle.as_dict(), "route": route,
                    "message": "Heavy traffic detected. A simulated alternative route has been selected."
                    if severity == "high" else "Traffic has eased. Primary route selected."})

@app.post("/api/ai")
def ai():
    data = request.get_json(silent=True) or {}
    vehicle.ai_enabled = bool(data.get("enabled", True))
    return jsonify({"ok": True, "state": vehicle.as_dict(),
                    "message": "AI assistance enabled." if vehicle.ai_enabled else "AI assistance disabled."})

@app.post("/api/vision")
def vision():
    # Optional image upload endpoint for future camera integration.
    image = request.files.get("image")
    if not image:
        return jsonify({"ok": False, "error": "Upload an image using the image field."}), 400
    result = detect_objects_from_image(image)
    return jsonify({"ok": True, "result": result})

if __name__ == "__main__":
    app.run(debug=True, host="127.0.0.1", port=5000)
