"""Social-IoT message bus.

Every V2V / V2I message in the system flows through this bus:
  * in-process publish/subscribe (always on)
  * Server-Sent Events fan-out to the browser cockpit
  * optional bridge to a real MQTT broker (set MQTT_HOST) so physical devices / other
    processes can take part: topics are  <root>/<topic>  with a JSON payload.
Every message carries `simulated: true/false` so the UI can distinguish real from simulated.
"""
import itertools
import json
import queue
import threading
import time
import uuid
from collections import deque

try:  # optional dependency
    import paho.mqtt.client as mqtt
except Exception:  # pragma: no cover
    mqtt = None

MESSAGE_TYPES = {
    "EGO_BSM", "V2V_TELEMETRY", "V2V_HAZARD", "V2V_CONGESTION", "V2V_ACCIDENT", "V2V_ROAD_CONDITION",
    "V2I_SPAT", "V2I_ADVISORY", "V2I_TLS_COMMAND", "SYSTEM",
}


class MessageBus:
    def __init__(self, topic_root="smartdrive", mqtt_host="", mqtt_port=1883, history=400):
        self.root = topic_root
        self.node_id = uuid.uuid4().hex[:8]
        self._ids = itertools.count(1)
        self._subs = []
        self._clients = set()
        self._lock = threading.RLock()
        self._recent = deque(maxlen=history)
        self.stats = {"published": 0, "mqtt_out": 0, "mqtt_in": 0}
        self.mqtt_host, self.mqtt_port = mqtt_host, mqtt_port
        self._mqtt = None
        self.mqtt_state = "disabled"
        if mqtt_host:
            self._start_mqtt()

    # ------------------------------------------------------------------ MQTT bridge
    def _start_mqtt(self):
        if mqtt is None:
            self.mqtt_state = "paho-mqtt not installed"
            return
        try:
            self._mqtt = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=f"smartdrive-{self.node_id}")
            self._mqtt.on_connect = self._on_connect
            self._mqtt.on_disconnect = lambda *a, **k: setattr(self, "mqtt_state", "disconnected (retrying)")
            self._mqtt.on_message = self._on_mqtt_message
            self._mqtt.reconnect_delay_set(1, 10)
            self._mqtt.connect_async(self.mqtt_host, self.mqtt_port, keepalive=30)
            self._mqtt.loop_start()
            self.mqtt_state = "connecting"
        except Exception as exc:
            self.mqtt_state = f"error: {exc}"

    def _on_connect(self, client, userdata, flags, reason_code, properties=None):
        ok = getattr(reason_code, "is_failure", False) is False
        self.mqtt_state = "connected" if ok else f"refused ({reason_code})"
        if ok:
            client.subscribe(f"{self.root}/#", qos=0)

    def _on_mqtt_message(self, client, userdata, msg):
        try:
            payload = json.loads(msg.payload.decode("utf-8"))
        except Exception:
            return
        if not isinstance(payload, dict) or payload.get("bridge_node") == self.node_id:
            return
        self.stats["mqtt_in"] += 1
        topic = msg.topic[len(self.root) + 1:]
        self.publish(topic, payload.get("type", "SYSTEM"), payload.get("sender", "mqtt-device"),
                     payload.get("data", {}), sender_kind=payload.get("sender_kind", "vehicle"),
                     simulated=bool(payload.get("simulated", False)), _from_mqtt=True)

    # ------------------------------------------------------------------ core API
    def publish(self, topic, mtype, sender, data=None, sender_kind="vehicle", simulated=True, _from_mqtt=False):
        msg = {"id": next(self._ids), "ts": round(time.time(), 3), "topic": topic, "type": mtype,
               "sender": sender, "sender_kind": sender_kind, "simulated": simulated,
               "transport": "mqtt" if _from_mqtt else ("mqtt+local" if self._mqtt_ready() else "local-bus"),
               "data": data or {}}
        with self._lock:
            self._recent.append(msg)
            self.stats["published"] += 1
            subs = list(self._subs)
            clients = list(self._clients)
        for fn in subs:
            try:
                fn(msg)
            except Exception:  # a faulty subscriber must never break the bus
                pass
        for q in clients:
            try:
                q.put_nowait(msg)
            except queue.Full:
                pass
        if not _from_mqtt and self._mqtt_ready():
            try:
                self._mqtt.publish(f"{self.root}/{topic}", json.dumps({**msg, "bridge_node": self.node_id}), qos=0)
                self.stats["mqtt_out"] += 1
            except Exception:
                pass
        return msg

    def _mqtt_ready(self):
        return self._mqtt is not None and self.mqtt_state == "connected"

    def subscribe(self, fn):
        with self._lock:
            self._subs.append(fn)

    def recent(self, n=100, since_id=0):
        with self._lock:
            return [m for m in list(self._recent)[-n:] if m["id"] > since_id]

    def open_stream(self):
        q = queue.Queue(maxsize=500)
        with self._lock:
            self._clients.add(q)
        return q

    def close_stream(self, q):
        with self._lock:
            self._clients.discard(q)

    def sse(self):
        q = self.open_stream()
        try:
            yield "retry: 2000\n\n"
            while True:
                try:
                    m = q.get(timeout=15)
                    yield f"data: {json.dumps(m)}\n\n"
                except queue.Empty:
                    yield ": keep-alive\n\n"
        finally:
            self.close_stream(q)

    def status(self):
        return {"in_process_bus": True, "mqtt_configured": bool(self.mqtt_host), "mqtt_state": self.mqtt_state,
                "mqtt_broker": f"{self.mqtt_host}:{self.mqtt_port}" if self.mqtt_host else None,
                "topic_root": self.root, "stats": dict(self.stats), "sse_clients": len(self._clients)}
