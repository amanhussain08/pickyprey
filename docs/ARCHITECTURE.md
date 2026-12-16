# Architecture and module guide

```
 Browser (static/js)                                        Flask backend (app.py)
 ┌────────────────────────────────────────────┐            ┌────────────────────────────────────────┐
 │ main.js  loop, controls, camera, HUD        │            │ /api/vision/frame  perception.pipeline  │
 │ world.js city  actors.js NPC/ped/animals    │  JPEG ───► │   OpenCV HSV signal recogniser (+YOLO)  │
 │ signals.js  vehicle.js  models.js           │  ◄── JSON  │ /api/nav/*   navigation.session         │
 │ perception.js radar + tele-camera + V2X     │            │   router (Dijkstra/Yen), traffic model  │
 │ ai.js  safety envelope + autopilot          │  SSE/POST  │ /api/iot/*   iot.bus (+MQTT bridge)     │
 │ logic.js  pure decision maths (unit-tested) │ ◄────────► │   iot.fleet  simulated connected cars   │
 │ nav.js  Leaflet map     cockpit.js  UI      │            │ /api/scenario/*  congestion / accident  │
 └────────────────────────────────────────────┘            └────────────────────────────────────────┘
```

## Backend modules
| Module | Role | Demo talking point |
|---|---|---|
| `perception/signal_detector.py` | Finds traffic lamps in an image: HSV threshold per colour, morphology, connected components, circularity/aspect/size, dark-housing check, upper-image prior; distance from lamp size (`d = f * 0.30 m / px`) | Real computer vision. A red car body is rejected, a red lamp in a dark housing is accepted |
| `perception/object_detector.py` | Optional YOLO (pedestrian, vehicle, animal), COCO -> categories, monocular distance from assumed real heights | Runs only if `ultralytics` is installed; status shown in the UI |
| `perception/pipeline.py` | One entry point used by `/api/vision/frame` and the image-upload endpoint | |
| `navigation/router.py` | Road graph with sub-edges, Dijkstra, Yen k-shortest paths, `Route` (profile, ETA, steps, via), `replan_from` with a no-U-turn ban | Route options + live re-planning |
| `navigation/traffic_model.py` | Traffic zones (circle, speed factor, TTL). Two instances: ground truth and what the vehicle *knows* | The car only reacts to what V2X told it |
| `navigation/session.py` | Navigation session: progress from the odometer, V2V probe aggregation -> zones, jam evaluation, notifications, auto scenario at 45 % | Emits "Heavy traffic detected. Finding a faster route." then new route / ETA |
| `navigation/geocode.py`, `osrm.py` | Place resolution and optional live routing outside the offline graph | |
| `iot/bus.py` | Pub/sub bus: in-process, SSE stream to the browser, optional MQTT bridge with loop avoidance | Social IoT backbone |
| `iot/fleet.py` | 14 simulated connected vehicles + roadside units: telemetry, congestion/accident/road-condition messages, V2I advisories | Vehicles share hazards with each other and with the ego car |
| `traffic_engine.py`, `vision.py` | Original starter modules, kept working (legacy endpoints) | |

## Frontend modules
| Module | Role |
|---|---|
| `logic.js` | Pure functions: `signalDecision` (stop/proceed with yellow/red and *green-about-to-turn-red within 5 s*), `stopAccel`, `followAccel`, `predictCollisions` (constant-velocity TTC along the planned path), `threatResponse` (alert / brake / emergency), `fuseSignals` (most conservative of camera and V2I) |
| `ai.js` | `AIAssist`: combines the decisions above into one longitudinal limit, adds V2V cautions, junction-clear check before moving off, sensor-degradation modes (radar fault -> camera-only <= 30 km/h; no object sensing -> minimal-risk stop). `Autopilot`: pure-pursuit lane following, nav turns, static-obstacle lane change |
| `perception.js` | 20 Hz radar with noise + building occlusion; renders the forward camera to a render target, JPEG-encodes it and sends it to the backend; maps detected lamps to the approach's signal head (range + bearing gating); SPaT/V2V ingestion; fault injection |
| `world.js`, `actors.js`, `signals.js`, `paths.js`, `models.js` | Procedural city, IDM-driven traffic that obeys the signals, pedestrians (crosswalk users wait for red), cows/dogs, obstacles, accidents, signal phases + V2I priority |
| `vehicle.js` | Ego physics, automatic gearbox, RPM, steering (wheel angle -> yaw rate) |
| `cockpit.js`, `nav.js`, `iot.js` | Cluster/wheel/infotainment presentation, Leaflet navigation client, V2X client |

## Safety envelope (what happens every 33 ms)
1. Perception produces radar tracks (+ camera detections) and the best signal estimate (camera gated by geometry, fused with V2I).
2. `AIAssist.evaluate` returns the **most restrictive** acceleration limit from: signal stop profile (stop 1 m before the line), predicted collisions, following distance, V2V cautions, sensor-degradation caps.
3. Manual driving: `min(driver demand, AI limit)` when *Automatic emergency braking* is on; otherwise warnings only. AI Drive: the autopilot's cruise demand is also clamped by the limit.
4. Stopping distance shown on the dashboard: `v * 0.35 s + v^2 / (2 a)` with a = 2.6 m/s^2 (comfort) and 6.5 m/s^2 (hard).
5. Pulling away from a stop line on green requires the junction box and crosswalk to be clear ("WAITING: PATH NOT CLEAR").
