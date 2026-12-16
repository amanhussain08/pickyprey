import base64

import cv2
import numpy as np
import pytest

from app import create_app


@pytest.fixture()
def client():
    app = create_app(start_fleet=False)
    return app.test_client()


def test_index_renders(client):
    r = client.get("/")
    assert r.status_code == 200
    for needle in (b"SmartDrive", b"id=\"cluster\"", b"id=\"wheel\"", b"id=\"infotainment\"", b"js/main.js"):
        assert needle in r.data, needle


def test_system_reports_provenance(client):
    d = client.get("/api/system").get_json()
    assert d["ok"] and "SIMULATED" in d["data_provenance"]["camera"]


def test_legacy_endpoints_still_work(client):
    assert client.post("/api/control", json={"action": "start"}).get_json()["ok"]
    assert client.get("/api/state").get_json()["gear"] == "D"
    assert client.post("/api/signal", json={"colour": "purple"}).status_code == 400
    s = client.post("/api/hazard", json={"kind": "animal"}).get_json()
    assert s["ok"] and "Animal" in s["message"]
    assert client.post("/api/telemetry", json={"speed": 42, "gear": "D"}).get_json()["state"]["speed"] == 42


def test_nav_flow(client):
    r = client.post("/api/nav/plan", json={"destination": "Bangalore"}).get_json()
    assert r["ok"] and len(r["plan"]["routes"]) >= 2
    rid = r["plan"]["routes"][0]["id"]
    assert client.post("/api/nav/start", json={"route_id": rid}).get_json()["ok"]
    p = client.post("/api/nav/progress", json={"odometer_m": 50, "speed_kmh": 40}).get_json()["nav"]
    assert p["status"] == "navigating" and p["remaining_km"] > 100
    bad = client.post("/api/nav/plan", json={"destination": ""})
    assert bad.status_code == 400


def test_iot_publish_and_recent(client):
    r = client.post("/api/iot/publish", json={"topic": "v2i/test/spat", "type": "V2I_SPAT", "sender": "TLS-1",
                                              "data": {"phase": "red"}, "sender_kind": "rsu"}).get_json()
    assert r["ok"] and r["published"]
    msgs = client.get("/api/iot/recent?n=5").get_json()["messages"]
    assert msgs[-1]["type"] == "V2I_SPAT"


def _frame_with_lamp(color_bgr, y=60):
    img = np.full((360, 640, 1 + 2), (170, 190, 200), np.uint8)       # sky-ish background
    cv2.rectangle(img, (300, y - 30), (340, y + 90), (15, 15, 15), -1)  # dark signal housing
    cv2.circle(img, (320, y), 11, color_bgr, -1)
    ok, buf = cv2.imencode(".jpg", img)
    return buf.tobytes()


@pytest.mark.parametrize("name,bgr", [("red", (30, 30, 255)), ("green", (90, 255, 60)), ("yellow", (0, 190, 255))])
def test_signal_recognition(client, name, bgr):
    r = client.post("/api/vision/frame?hfov=70&yolo=0", data=_frame_with_lamp(bgr),
                    content_type="application/octet-stream").get_json()
    assert r["ok"]
    sig = r["relevant_signal"]
    assert sig is not None and sig["color"] == name


def test_red_car_taillight_is_not_a_signal(client):
    img = np.full((360, 640, 3), (120, 130, 130), np.uint8)
    cv2.rectangle(img, (280, 250), (360, 300), (40, 40, 200), -1)       # red car body low in the frame
    ok, buf = cv2.imencode(".jpg", img)
    r = client.post("/api/vision/frame?yolo=0", data=buf.tobytes()).get_json()
    assert r["relevant_signal"] is None


def test_bad_image_rejected(client):
    r = client.post("/api/vision/frame", data=b"not an image").get_json()
    assert r["ok"] is False
