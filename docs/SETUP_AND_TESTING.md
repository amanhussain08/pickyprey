# Setup, datasets and testing

## Install and run
```bash
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
python app.py                  # http://127.0.0.1:5000  (SMARTDRIVE_PORT / SMARTDRIVE_HOST to change)
```
A WebGL-capable browser is required (any current Chrome / Edge / Firefox; hardware acceleration recommended - the forward
camera is rendered and read back about 4 times per second).

Everything the page needs (Three.js, Leaflet) is vendored in `static/vendor/`, so the UI works offline. Map tiles
need internet; without it the route is drawn on a dark background.

## Environment variables (`config.py`)
| Variable | Default | Meaning |
|---|---|---|
| `SMARTDRIVE_HOST` / `SMARTDRIVE_PORT` | `127.0.0.1` / `5000` | bind address |
| `SMARTDRIVE_DEMO_SCALE` | `40` | route metres per simulated metre (time compression; also a slider in the panel) |
| `SMARTDRIVE_ONLINE` | `1` | allow live OSRM / Nominatim calls; `0` = fully offline |
| `SMARTDRIVE_YOLO` | `auto` | `auto` / `1` use YOLO if `ultralytics` is installed, `0` disables it |
| `YOLO_MODEL`, `YOLO_CONF` | `yolov8n.pt`, `0.35` | detector model / threshold |
| `MQTT_HOST`, `MQTT_PORT`, `MQTT_TOPIC_ROOT` | unset, `1883`, `smartdrive` | real MQTT bridge for the Social-IoT bus |

## Dataset / models
* **Traffic signals** - no dataset needed: the recogniser is classical computer vision (HSV colour segmentation,
  morphology, circularity / aspect / dark-housing checks). To retrain on real photos use the
  [LISA Traffic Light dataset](https://www.kaggle.com/datasets/mbornoe/lisa-traffic-light-dataset) or Bosch Small Traffic
  Lights and plug a detector into `perception/signal_detector.py` (same output format).
* **Objects** - YOLOv8n pre-trained on COCO (person, car, bus, truck, motorcycle, bicycle, cow, dog, horse, ...).
  `pip install -r requirements-vision.txt`; the first run downloads `yolov8n.pt`. To fine-tune on Indian road scenes use the
  [IDD dataset](https://idd.insaan.iiit.ac.in/) and set `YOLO_MODEL=/path/to/best.pt`.
  The AI VISION tab shows `YOLO (real CV)` or `YOLO unavailable: ...` so you always know which engine is running.
* **Roads** - the offline graph lives in `navigation/graph_data.py` (edit nodes/edges to add towns).

## MQTT (optional)
```bash
docker run -p 1883:1883 eclipse-mosquitto        # or any broker
MQTT_HOST=localhost python app.py
mosquitto_sub -t 'smartdrive/#' -v               # watch the V2V / V2I traffic
```
Messages published on the bus are mirrored to the broker and external publishers on `smartdrive/#` are injected
into the bus (loop-protected by a bridge id).

## Tests
```bash
pip install -r requirements-dev.txt
pytest -q                           # routing, V2V learning + automatic re-route, CV detector, API
node --test tests/                  # signal decision, TTC, braking, following (pure JS logic)

python -m playwright install chromium
python app.py &                     # keep the server running
python tests/e2e/scenarios.py       # headless Chromium: 9 safety scenarios (pedestrian, AEB off, cones, red in 2 s, sensor failure, ...)
python tests/e2e/shot.py out.png    # screenshot + console errors + the camera frame the CV analyses
```

Manual checks worth showing in a demo
1. Press `E`, `4`, hold `W`; open the panel -> Scenario lab -> **Sudden pedestrian**: banner "PEDESTRIAN DETECTED", then
   "EMERGENCY BRAKING"; the HUD box turns red.
2. Turn **Automatic emergency braking** off and repeat: warnings only (the car hits the obstacle) - shows the system really
   is what brakes.
3. **Signal -> red in 2 s** while driving at 30-40 km/h: "SIGNAL ABOUT TO TURN RED", early braking, stop before the line,
   continue on green only after the junction is clear.
4. **Sensor faults**: radar off -> camera-only at <= 30 km/h; radar + camera off -> controlled stop and "TAKE OVER".
5. Demo button: watch NAV tab, V2X tab (probe reports, the accident/congestion messages) and the notification
   "Heavy traffic detected. Finding a faster route."
