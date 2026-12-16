"""AI Smart Traffic System Using Social IoT - Flask backend.

Run:  python app.py        then open  http://127.0.0.1:5000

Modules served from here
  /                       cockpit UI (Three.js driver's-eye simulator)
  /api/vision/*           OpenCV / YOLO perception service
  /api/nav/*              GPS navigation + traffic-aware route optimisation
  /api/scenario/*         scripted events (congestion, accident) for demonstrations
  /api/iot/*              Social-IoT (V2V / V2I) message bus, SSE stream, optional MQTT bridge
  /api/state, /api/control, /api/signal, /api/hazard, ...   original starter API (kept)
"""
import time

from flask import Flask, Response, jsonify, render_template, request, stream_with_context

import config
from iot import Fleet, MessageBus
from navigation import NavError, NavSession, Router, TrafficModel
from perception import object_detector, pipeline
from traffic_engine import VehicleState, route_options, simulate_route_update
from vision import detect_objects_from_image


class Services:
    """Container for the long-lived objects (one set per Flask app)."""

    def __init__(self, start_fleet=True):
        self.bus = MessageBus(config.MQTT_TOPIC_ROOT, config.MQTT_HOST, config.MQTT_PORT)
        self.router = Router()
        self.truth = TrafficModel("ground-truth")
        self.knowledge = TrafficModel("vehicle-knowledge")
        self.nav = NavSession(self.router, self.bus, config.DEMO_SCALE, self.knowledge, self.truth)
        self.fleet = Fleet(self.bus, self.router, self.truth)
        self.nav.scenario_hook = self._auto_scenario
        self.vehicle = VehicleState()
        self.started = time.time()
        if start_fleet:
            self.fleet.start()

    # -- scenario helpers ------------------------------------------------------------------
    def zone_ahead(self, ahead_km, length_km):
        r, p = self.nav.route, self.nav.progress_m
        if r is None:
            raise NavError("Start navigation first.")
        start = min(r.length_m - 2000.0, p + ahead_km * 1000.0)
        centre = min(r.length_m - 500.0, start + length_km * 500.0)
        lat, lon, _ = r.locate(centre)
        return lat, lon, length_km * 500.0

    def _auto_scenario(self, route, progress_m):
        lat, lon, radius = self.zone_ahead(22.0, 9.0)
        self.fleet.create_congestion(lat, lon, radius, 0.12, "Heavy congestion (auto demo scenario)")
        self.nav.notify("info", "Scenario: heavy congestion has formed ahead (simulated ground truth). "
                                "The vehicle has not been told - it must learn it from connected vehicles.",
                        event="scenario")


def create_app(start_fleet=True):
    app = Flask(__name__)
    svc = Services(start_fleet)
    app.extensions["smartdrive"] = svc
    vehicle, nav, bus = svc.vehicle, svc.nav, svc.bus

    def err(msg, code=400):
        return jsonify({"ok": False, "error": msg}), code

    # ================================================================== UI
    @app.get("/")
    def index():
        return render_template("index.html", demo_scale=config.DEMO_SCALE)

    @app.get("/api/system")
    def system():
        return jsonify({
            "ok": True, "uptime_s": round(time.time() - svc.started),
            "vision": {"opencv_traffic_light": True, "yolo": object_detector.detector.status()},
            "iot": bus.status(), "demo_scale": config.DEMO_SCALE,
            "online_services": {"enabled": config.ALLOW_ONLINE, "osrm": config.OSRM_URL,
                                "nominatim": config.NOMINATIM_URL},
            "data_provenance": {
                "camera": "SIMULATED (rendered by the 3D engine); processed by REAL OpenCV/YOLO code",
                "radar": "SIMULATED sensor with noise model",
                "gps": "SIMULATED from route progress (browser GPS may be used as the origin)",
                "traffic": "SIMULATED probe vehicles; no live traffic API key configured",
                "routing": "Offline approximate graph; live OSRM for places outside it",
                "iot": "SIMULATED connected vehicles/RSUs on a real pub/sub bus (+ optional real MQTT)",
            }})

    # ================================================================== telemetry (legacy state mirror)
    @app.post("/api/telemetry")
    def telemetry():
        return jsonify({"ok": True, "state": vehicle.sync_telemetry(request.get_json(silent=True) or {})})

    # ================================================================== vision
    @app.post("/api/vision/frame")
    def vision_frame():
        data = request.get_data()
        if not data:
            return err("Send a JPEG/PNG body.")
        try:
            hfov = float(request.args.get("hfov", 70))
            vfov = float(request.args.get("vfov", 41))
            return jsonify(pipeline.analyze_bytes(data, hfov_deg=hfov, vfov_deg=vfov,
                                                  run_yolo=request.args.get("yolo", "1") == "1"))
        except Exception as exc:
            return err(f"Vision pipeline error: {exc}", 500)

    @app.post("/api/vision")
    def vision():
        image = request.files.get("image")
        if not image:
            return err("Upload an image using the image field.")
        return jsonify({"ok": True, "result": detect_objects_from_image(image)})

    # ================================================================== navigation
    @app.get("/api/nav/suggest")
    def nav_suggest():
        from navigation import geocode
        return jsonify({"ok": True, "places": geocode.suggestions()})

    @app.post("/api/nav/plan")
    def nav_plan():
        data = request.get_json(silent=True) or {}
        try:
            if data.get("origin_lat") is not None:
                nav.set_origin(data["origin_lat"], data["origin_lon"], data.get("origin_name", "Device GPS"))
            return jsonify({"ok": True, "plan": nav.plan(data.get("destination", ""))})
        except NavError as exc:
            return err(str(exc))

    @app.post("/api/nav/start")
    def nav_start():
        data = request.get_json(silent=True) or {}
        try:
            route = nav.start(data.get("route_id"))
        except NavError as exc:
            return err(str(exc))
        return jsonify({"ok": True, "route": route, "nav": nav.snapshot()})

    @app.post("/api/nav/progress")
    def nav_progress():
        d = request.get_json(silent=True) or {}
        snap = nav.update(float(d.get("odometer_m", 0.0)), float(d.get("speed_kmh", 0.0)),
                          int(d.get("since_note", 0)))
        return jsonify({"ok": True, "nav": snap})

    @app.get("/api/nav/state")
    def nav_state():
        return jsonify({"ok": True, "nav": nav.snapshot(int(request.args.get("since_note", 0)))})

    @app.post("/api/nav/stop")
    def nav_stop():
        nav.stop()
        return jsonify({"ok": True, "nav": nav.snapshot()})

    @app.post("/api/nav/reset")
    def nav_reset():
        nav.reset()
        svc.fleet.clear_all()
        return jsonify({"ok": True, "nav": nav.snapshot()})

    @app.post("/api/nav/origin")
    def nav_origin():
        d = request.get_json(silent=True) or {}
        try:
            nav.set_origin(float(d["lat"]), float(d["lon"]), d.get("name", "Device GPS"),
                           d.get("source", "browser geolocation (real GPS)"))
        except (KeyError, ValueError):
            return err("lat and lon are required numbers.")
        except NavError as exc:
            return err(str(exc))
        return jsonify({"ok": True, "nav": nav.snapshot()})

    @app.post("/api/nav/scale")
    def nav_scale():
        d = request.get_json(silent=True) or {}
        try:
            nav.scale = max(1.0, min(400.0, float(d.get("scale", config.DEMO_SCALE))))
        except ValueError:
            return err("scale must be a number")
        return jsonify({"ok": True, "scale": nav.scale})

    # ================================================================== scenarios
    @app.post("/api/scenario/congestion")
    def scenario_congestion():
        d = request.get_json(silent=True) or {}
        try:
            lat, lon, radius = svc.zone_ahead(float(d.get("ahead_km", 22)), float(d.get("length_km", 9)))
        except NavError as exc:
            return err(str(exc))
        z = svc.fleet.create_congestion(lat, lon, radius, float(d.get("factor", 0.12)),
                                        "Heavy congestion (manual scenario)")
        nav.scenario_fired = True
        return jsonify({"ok": True, "zone": z.as_dict(),
                        "message": "Ground-truth congestion created. Connected vehicles will report it."})

    @app.post("/api/scenario/accident")
    def scenario_accident():
        d = request.get_json(silent=True) or {}
        try:
            lat, lon, _ = svc.zone_ahead(float(d.get("ahead_km", 12)), 4.0)
        except NavError as exc:
            return err(str(exc))
        z = svc.fleet.create_accident(lat, lon)
        nav.scenario_fired = True
        return jsonify({"ok": True, "zone": z.as_dict(), "message": "Accident created; V2V alert broadcast."})

    @app.post("/api/scenario/clear")
    def scenario_clear():
        svc.fleet.clear_all()
        nav.knowledge.clear()
        nav._probe_zones.clear()
        nav._last_jam_key = ()
        return jsonify({"ok": True, "message": "All congestion and accidents cleared."})

    @app.post("/api/scenario/auto")
    def scenario_auto():
        nav.auto_scenario = bool((request.get_json(silent=True) or {}).get("enabled", True))
        return jsonify({"ok": True, "enabled": nav.auto_scenario})

    # ================================================================== Social IoT
    @app.get("/api/iot/stream")
    def iot_stream():
        resp = Response(stream_with_context(bus.sse()), mimetype="text/event-stream")
        resp.headers["Cache-Control"] = "no-cache"
        resp.headers["X-Accel-Buffering"] = "no"
        return resp

    @app.get("/api/iot/recent")
    def iot_recent():
        return jsonify({"ok": True, "messages": bus.recent(int(request.args.get("n", 100)),
                                                           int(request.args.get("since", 0)))})

    @app.get("/api/iot/status")
    def iot_status():
        return jsonify({"ok": True, **bus.status()})

    @app.post("/api/iot/publish")
    def iot_publish():
        d = request.get_json(silent=True) or {}
        batch = d.get("messages") if isinstance(d.get("messages"), list) else [d]
        out = []
        for m in batch[:50]:
            if not isinstance(m, dict) or not m.get("type") or not m.get("topic"):
                continue
            out.append(bus.publish(str(m["topic"])[:120], str(m["type"])[:40], str(m.get("sender", "ego"))[:40],
                                   m.get("data") if isinstance(m.get("data"), dict) else {},
                                   sender_kind=str(m.get("sender_kind", "vehicle"))[:12],
                                   simulated=bool(m.get("simulated", True)))["id"])
        return jsonify({"ok": True, "published": out})

    # ================================================================== original starter API (kept)
    @app.get("/api/state")
    def state():
        return jsonify(vehicle.as_dict())

    @app.post("/api/control")
    def control():
        action = (request.get_json(silent=True) or {}).get("action", "")
        result = vehicle.apply(action)
        return jsonify({"ok": True, "state": vehicle.as_dict(), "message": result})

    @app.post("/api/signal")
    def signal():
        colour = ((request.get_json(silent=True) or {}).get("colour") or "green").lower()
        if colour not in {"red", "yellow", "green"}:
            return err("Signal must be red, yellow or green")
        vehicle.signal = colour
        if vehicle.ai_enabled and colour == "red":
            vehicle.brake()
            message = "Red signal detected - controlled braking engaged."
        elif colour == "yellow":
            message = "Yellow signal detected - prepare to stop."
        else:
            message = "Green signal - proceed only when the path is clear."
        return jsonify({"ok": True, "state": vehicle.as_dict(), "message": message})

    @app.post("/api/hazard")
    def hazard():
        kind = (request.get_json(silent=True) or {}).get("kind", "pedestrian")
        if kind not in {"pedestrian", "animal", "vehicle", "obstacle"}:
            return err("Unknown hazard type")
        vehicle.hazard = kind
        if vehicle.ai_enabled and vehicle.auto_brake:
            vehicle.brake(emergency=True)
            message = f"{kind.title()} detected - emergency braking simulation activated."
        else:
            message = f"{kind.title()} detected - warning displayed; automatic braking is disabled."
        return jsonify({"ok": True, "state": vehicle.as_dict(), "message": message})

    @app.post("/api/destination")
    def destination():
        dest = ((request.get_json(silent=True) or {}).get("destination") or "").strip()
        if not dest:
            return err("Enter a destination.")
        vehicle.destination, vehicle.navigation = dest, True
        return jsonify({"ok": True, "state": vehicle.as_dict(), "routes": route_options(dest),
                        "message": f"Demo navigation started for {dest}. Use /api/nav/plan for real routing."})

    @app.post("/api/congestion")
    def congestion():
        severity = (request.get_json(silent=True) or {}).get("severity", "high")
        vehicle.route_status = "Alternative route" if severity == "high" else "Primary route"
        vehicle.traffic = severity
        return jsonify({"ok": True, "state": vehicle.as_dict(),
                        "route": simulate_route_update(vehicle.destination, severity),
                        "message": "Heavy traffic detected. A simulated alternative route has been selected."
                        if severity == "high" else "Traffic has eased. Primary route selected."})

    @app.post("/api/ai")
    def ai():
        vehicle.ai_enabled = bool((request.get_json(silent=True) or {}).get("enabled", True))
        return jsonify({"ok": True, "state": vehicle.as_dict(),
                        "message": "AI assistance enabled." if vehicle.ai_enabled else "AI assistance disabled."})

    return app


app = create_app()

if __name__ == "__main__":
    app.run(debug=config.DEBUG, host=config.HOST, port=config.PORT, threaded=True, use_reloader=False)
