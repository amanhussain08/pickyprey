from dataclasses import dataclass, asdict

@dataclass
class VehicleState:
    speed: float = 0.0
    rpm: int = 800
    gear: str = "P"
    signal: str = "green"
    hazard: str = "none"
    destination: str = "Not set"
    navigation: bool = False
    distance_km: float = 0.0
    eta_min: int = 0
    route_status: str = "Primary route"
    traffic: str = "moderate"
    ai_enabled: bool = True
    auto_brake: bool = True
    steering: int = 0
    fuel: int = 78
    last_event: str = "System ready — simulation mode."

    def as_dict(self):
        return asdict(self)

    def sync_telemetry(self, data):
        """Mirror the live browser simulation into this server-side record (used by /api/state)."""
        mapping = {"speed": float, "rpm": int, "gear": str, "signal": str, "hazard": str,
                   "steering": int, "fuel": int, "ai_enabled": bool, "auto_brake": bool,
                   "last_event": str}
        for key, cast in mapping.items():
            if key in data:
                try:
                    setattr(self, key, cast(data[key]))
                except (TypeError, ValueError):
                    pass
        return self.as_dict()

    def brake(self, emergency=False):
        self.speed = max(0.0, self.speed - (28 if emergency else 12))
        self.rpm = max(800, int(800 + self.speed * 42))
        if self.speed == 0:
            self.gear = "P"
        self.last_event = "Emergency braking simulation." if emergency else "Controlled braking simulation."

    def apply(self, action):
        if action == "start":
            self.gear = "D"
            self.last_event = "Vehicle started in simulation."
        elif action == "stop":
            self.speed = 0
            self.rpm = 800
            self.gear = "P"
            self.last_event = "Vehicle stopped."
        elif action == "accelerate":
            if self.gear == "P":
                self.gear = "D"
            self.speed = min(120, self.speed + 8)
            self.rpm = min(6000, int(800 + self.speed * 42))
            self.last_event = "Acceleration applied."
        elif action == "brake":
            self.brake()
        elif action == "left":
            self.steering = max(-45, self.steering - 15)
            self.last_event = "Steering left."
        elif action == "right":
            self.steering = min(45, self.steering + 15)
            self.last_event = "Steering right."
        elif action == "straight":
            self.steering = 0
            self.last_event = "Steering centred."
        elif action == "reverse":
            self.gear = "R"
            self.last_event = "Reverse gear selected in simulation."
        elif action == "neutral":
            self.gear = "N"
            self.last_event = "Neutral selected."
        else:
            return "Unknown control."
        return self.last_event

def route_options(destination):
    return [
        {"name": "Primary route", "distance_km": 142, "eta_min": 185, "traffic": "Heavy (simulated)"},
        {"name": "Alternative route", "distance_km": 151, "eta_min": 165, "traffic": "Moderate (simulated)"}
    ]

def simulate_route_update(destination, severity):
    if severity == "high":
        return {"name": "Alternative route", "eta_min": 165, "distance_km": 151,
                "status": "Selected (simulated)", "destination": destination or "Not set"}
    return {"name": "Primary route", "eta_min": 185, "distance_km": 142,
            "status": "Selected (simulated)", "destination": destination or "Not set"}
