# SmartDrive AI - Artificial Intelligence Smart Traffic System Using Social IoT

A complete **simulation** of a smart connected car driving through a live 3D city: a realistic driver's-eye cockpit,
AI traffic-signal and hazard handling, GPS navigation with real-time traffic re-routing, and a Social-IoT layer
(V2V / V2I) shared with simulated connected vehicles and roadside units.

> **Safety / scope.** This is a software simulation for study and demonstration. Every sensor value, vehicle,
> pedestrian, traffic condition and GPS position is simulated and labelled as such in the UI. It is not a certified
> driving system - never connect it to a real vehicle's steering, throttle or brakes.
> See [docs/REAL_VS_SIMULATED.md](docs/REAL_VS_SIMULATED.md) for exactly what is real and what is simulated.

## Quick start

```bash
python3 -m venv .venv && source .venv/bin/activate          # Windows: py -m venv .venv ; .venv\Scripts\Activate.ps1
pip install -r requirements.txt
python app.py                                               # open http://127.0.0.1:5000
```

Optional extras: `pip install -r requirements-vision.txt` (YOLO) - see [docs/SETUP_AND_TESTING.md](docs/SETUP_AND_TESTING.md).

### 60-second demo
1. Open the page, press **CONTROLS** (or `H`) and click **One-click demo: Mysuru -> Bengaluru**.
2. The car starts itself, plans the route and drives with **AI Drive**: it stops at red signals, requests green priority
   over V2I, brakes for pedestrians/animals and follows the navigation.
3. At ~45 % of the trip connected vehicles slow down. After a few V2V probe reports the cockpit shows
   **"Heavy traffic detected. Finding a faster route."**, then the new route, the time saved and the new ETA.
   (The notification, new route and ETA also appear on the NAV tab and in the live dashboard.)

### Driving it yourself
| Key | Action | Key | Action |
|---|---|---|---|
| `E` | start / stop vehicle | `W` / `Up` | accelerate |
| `1 2 3 4` | gear P R N D | `S` / `Down` | brake |
| `A` `D` / arrows | steer (wheel turns on screen) | `Space` | emergency brake |
| `Q` / `R` | left / right indicator | `L` / `B` | headlights / seatbelt |
| `T` | AI assist on/off | `M` | AI Drive on/off |
| `H` | control panel | | |

The control panel has: Start/Stop, gear, hold-to-press **Accelerate / Brake / Steer** buttons, **AI assist**,
**Automatic emergency braking** and **AI Drive** switches, destination + route selection + **Start navigation**, a
**Scenario lab** (pedestrian, sudden pedestrian, cow, dog, cones, stalled car, accident, signal turning red in 2 s,
forced red/green, heavy traffic, highway accident), **sensor-failure injection** (radar / camera / V2X) and the
**live dashboard** (speed, RPM, gear, GPS, destination, signal, obstacle, distance, stopping distance, ETA, route
status, AI status, sensors, V2X link).

## What is in the cockpit
* Driver's-eye windshield view (right-hand drive, left-hand traffic) rendered with Three.js.
* Flat-bottom leather multifunction steering wheel (SVG) that rotates with the steering angle, with a digital instrument
  cluster behind it: speedometer, RPM, gear (P R N D), fuel, indicators, headlight / seatbelt / park-brake / AI / AEB
  telltales and the next navigation manoeuvre.
* Centre infotainment screen with tabs **NAV** (Leaflet map + route + traffic zones + turn card + ETA),
  **AI VISION** (the forward camera frame with the detections returned by the backend CV), **V2X** (live message feed)
  and **SYSTEM** (sensor health).
* AR overlay on the windshield: detection boxes with class and distance, planned path, stop-line marker coloured by
  signal state, and a warning banner ("PEDESTRIAN DETECTED", "ANIMAL CROSSING", "OBSTACLE AHEAD",
  "EMERGENCY BRAKING", "SIGNAL ABOUT TO TURN RED", ...).

## Project layout
```
app.py                 Flask app + all HTTP/SSE endpoints (create_app)
config.py              env-configurable settings (ports, MQTT, YOLO, online services, demo scale)
navigation/            road graph, Dijkstra + k-shortest routing, traffic model, nav session, geocoder, OSRM client
iot/                   message bus (in-process pub/sub + SSE + optional MQTT bridge) and the simulated connected fleet
perception/            OpenCV traffic-light recogniser, optional YOLO detector, monocular distance, frame pipeline
templates/index.html   cockpit page            static/css/style.css   cockpit styling
static/js/             main loop, world, actors, ego physics, AI assist + autopilot, perception, nav client, cockpit UI
static/vendor/         Three.js and Leaflet (vendored, works offline)
tests/                 pytest (backend), node --test (AI logic), e2e/ (headless-browser safety scenarios)
docs/                  architecture, real-vs-simulated, setup & testing
legacy_starter/        the original starter files, kept untouched for reference
traffic_engine.py, vision.py   original starter modules (still served by the legacy /api endpoints)
```
Module-by-module explanations for the demo are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Tests
```bash
pip install -r requirements-dev.txt
pytest -q                          # backend: routing, re-routing, V2V learning, CV, API
node --test tests/                 # AI decision logic (signals, TTC, braking, following)
python app.py &                    # then, with Chromium installed (python -m playwright install chromium):
python tests/e2e/scenarios.py      # real browser: pedestrian, cones, signal -> red, sensor failure, ...
```

## Honest limitations
* The camera image is rendered by the 3D engine (not a real camera); the CV that analyses it is real. YOLO is trained on
  photos and may miss the stylised low-poly models - radar tracks cover objects, OpenCV covers signals.
* The Karnataka road graph is an approximate offline model (18 towns, straight-ish links), not survey data. Outside it the
  app can call live OSRM/Nominatim if the network allows. Traffic is simulated (no live traffic API key is configured).
* The 3D city is a procedurally generated grid; the trip is time-compressed (`DEMO_SCALE`, default 40 route metres per
  simulated metre) so a 140 km journey can be watched in minutes.
