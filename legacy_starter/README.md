# AI Smart Traffic System Using Social IoT

A Flask-based academic prototype with a modern car cockpit dashboard, vehicle controls,
traffic-signal and hazard event simulation, route-replanning demonstration, and an optional
single-image YOLO inference endpoint.

## Important scope and safety
This is a **simulation prototype**, not a certified autonomous-driving system. The dashboard's
traffic signal, hazard, route congestion, vehicle speed and GPS/ETA values are simulated.
The optional image endpoint performs one-image object detection only; it is not live camera
tracking, distance estimation, traffic-light phase prediction, or a validated braking controller.
Do not connect this software to a real vehicle's steering, throttle or braking systems.

## Requirements
- Python 3.10 or newer
- pip

## Run on Windows (VS Code terminal / PowerShell)
```powershell
py -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
python app.py
```
If PowerShell blocks activation, run:
```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
.venv\Scripts\Activate.ps1
```
Then open http://127.0.0.1:5000

## Run on macOS/Linux
```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python app.py
```

## Optional image object detection
```bash
pip install -r requirements-vision.txt
```
The first YOLO model run may download `yolov8n.pt`. Use the image upload control in the dashboard.
This is an optional demonstration, not a safety-rated detector.

## Features in this starter
- Driver cockpit layout inspired by the supplied VW-style dashboard reference.
- Dynamic simulated speed, RPM, gear and steering.
- Start, stop, accelerate, brake and steering controls.
- Red/yellow/green traffic signal event controls.
- Pedestrian, animal, vehicle and obstacle warning controls.
- Destination entry and illustrative route choices.
- Simulated congestion event and alternative-route selection.
- AI assistance toggle.
- Clearly labelled simulation status.

## Next development stages
1. Connect a webcam/video stream and implement real-time object detection.
2. Add a traffic-light dataset/model and robust signal-state tracking.
3. Integrate a mapping provider and a routing API with live traffic support.
4. Add MQTT broker and message schemas for V2V/V2I demonstrations.
5. Add sensor fusion, calibrated distance estimation and extensive testing.
6. Keep all vehicle actuation inside a simulator such as CARLA; never test unvalidated control code on a real car.
