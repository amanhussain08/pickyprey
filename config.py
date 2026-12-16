"""Central configuration (override any value with an environment variable)."""
import os


def _env(name, default):
    return os.environ.get(name, default)


HOST = _env("SMARTDRIVE_HOST", "127.0.0.1")
PORT = int(_env("SMARTDRIVE_PORT", "5000"))
DEBUG = _env("SMARTDRIVE_DEBUG", "0") == "1"

# Demo time compression: 1 metre driven in the 3D simulator advances the GPS route by
# DEMO_SCALE metres. 40 => a 145 km Mysuru -> Bengaluru trip needs ~3.6 km of simulated driving.
DEMO_SCALE = float(_env("SMARTDRIVE_DEMO_SCALE", "40"))

# Social IoT: set MQTT_HOST to bridge the in-process message bus to a real MQTT broker.
MQTT_HOST = _env("MQTT_HOST", "")
MQTT_PORT = int(_env("MQTT_PORT", "1883"))
MQTT_TOPIC_ROOT = _env("MQTT_TOPIC_ROOT", "smartdrive")

# Routing / geocoding providers (public demo servers, no API key required).
OSRM_URL = _env("OSRM_URL", "https://router.project-osrm.org")
NOMINATIM_URL = _env("NOMINATIM_URL", "https://nominatim.openstreetmap.org")
ONLINE_TIMEOUT_S = float(_env("SMARTDRIVE_ONLINE_TIMEOUT", "4"))
ALLOW_ONLINE = _env("SMARTDRIVE_ONLINE", "1") == "1"

# Computer vision
YOLO_MODEL = _env("YOLO_MODEL", "yolov8n.pt")
ENABLE_YOLO = _env("SMARTDRIVE_YOLO", "auto")  # auto | 1 | 0
YOLO_CONF = float(_env("YOLO_CONF", "0.35"))
