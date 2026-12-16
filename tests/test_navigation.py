import time

import pytest

from iot.bus import MessageBus
from iot.fleet import Fleet
from navigation import NavSession, Router, TrafficModel, Zone
from navigation.geo import haversine_m

MYS = (12.2958, 76.6394)
BLR = (12.9716, 77.5946)


@pytest.fixture(scope="module")
def router():
    return Router()


def make_session(router, scale=40.0):
    bus = MessageBus()
    truth, know = TrafficModel("t"), TrafficModel("k")
    nav = NavSession(router, bus, scale, know, truth)
    fleet = Fleet(bus, router, truth, size=8)
    return nav, fleet, bus, truth, know


def test_routes_mysuru_bengaluru(router):
    routes = router.plan(MYS, BLR, TrafficModel("x"), "Mysuru", "Bengaluru")
    assert len(routes) >= 2
    fastest = routes[0]
    assert 120_000 < fastest.length_m < 190_000          # real distance is ~145 km
    assert "Mandya" in [p["end_node"] for p in fastest.pieces]
    assert routes[0].remaining_s(0, None) <= routes[1].remaining_s(0, None)
    assert fastest.steps()[0]["type"] == "depart" and fastest.steps()[-1]["type"] == "arrive"


def test_congestion_changes_best_route(router):
    traffic = TrafficModel("x")
    base = router.plan(MYS, BLR, traffic)[0]
    lat, lon, _ = base.locate(base.length_m * 0.6)
    traffic.add(Zone(lat, lon, 7000, 0.1, "congestion"))
    new = router.plan(MYS, BLR, traffic)[0]
    assert new.via() != base.via()
    assert new.remaining_s(0, traffic) < base.remaining_s(0, traffic)


def test_replan_never_turns_back(router):
    traffic = TrafficModel("x")
    base = router.plan(MYS, BLR, traffic)[0]
    prog = base.length_m * 0.5
    lat, lon, _ = base.locate(base.length_m * 0.75)
    traffic.add(Zone(lat, lon, 8000, 0.1, "congestion"))
    alts = router.replan_from(base, prog, BLR, traffic)
    assert alts
    start = alts[0].locate(0)
    here = base.locate(prog)
    assert haversine_m(start[0], start[1], here[0], here[1]) < 100
    assert alts[0].remaining_s(0, traffic) <= base.remaining_s(prog, traffic)


def test_end_to_end_reroute_from_v2v(router):
    """Ground truth congestion -> connected vehicles report -> ego learns -> reroutes."""
    nav, fleet, bus, truth, know = make_session(router)

    def hook(route, progress):
        c = route.locate(min(route.length_m - 1000, progress + 22_000 + 4_500))
        fleet.create_congestion(c[0], c[1], 4500, 0.12)
    nav.scenario_hook = hook
    plan = nav.plan("Bengaluru")
    nav.start(plan["routes"][0]["id"])
    odo = 0.0
    fired = False
    snap = None
    for _ in range(400):
        odo += 10.0                        # 10 sim-metres per update, 400 route-metres
        snap = nav.update(odo, 40)
        if nav.scenario_fired and not fired:
            fired = True
            assert not know.zones(), "ego must not know about congestion before V2V messages arrive"
        if fired:
            for _ in range(3):
                fleet.step(1.0)           # connected vehicles broadcast what they experience
        if nav.reroutes:
            break
    assert fired, "auto scenario should trigger around the halfway point"
    assert nav.reroutes == 1 and snap["route_status"] == "Alternative route"
    assert nav.done_m / nav.original_length_m < 0.9


def test_manual_scenario_triggers_reroute(router):
    nav, fleet, bus, truth, know = make_session(router)
    plan = nav.plan("Bengaluru")
    nav.start(plan["routes"][0]["id"])
    nav.auto_scenario = False
    odo = 0.0
    for _ in range(int(0.45 * nav.route.length_m / (10 * 40)) + 5):
        odo += 10.0
        nav.update(odo, 40)
    r, p = nav.route, nav.progress_m
    centre = r.locate(min(r.length_m - 1000, p + 26_500))
    fleet.create_congestion(centre[0], centre[1], 4500, 0.12)
    assert not know.zones()
    old_via = r.via()
    old_eta = nav.snapshot()["eta_min"]
    for _ in range(8):
        fleet.step(1.0)
    snap = nav.update(odo + 1, 40)
    assert know.zones(), "probe vehicles must have taught the ego about the jam"
    assert nav.reroutes == 1
    assert snap["route_status"] == "Alternative route"
    notes = [n["text"] for n in snap["notifications"]]
    assert any("Heavy traffic detected. Finding a faster route." in t for t in notes)
    assert nav.route.via() != old_via
    assert snap["eta_min"] < old_eta + 60            # new route is not worse than sitting in the jam
    assert snap["next_step"] is not None


def test_arrival(router):
    nav, *_ = make_session(router, scale=2000)
    nav.auto_scenario = False
    plan = nav.plan("Mandya")
    nav.start()
    odo, snap = 0.0, None
    for _ in range(400):
        odo += 20
        snap = nav.update(odo, 50)
        if snap["status"] == "arrived":
            break
    assert snap["status"] == "arrived"


def test_unknown_destination(router):
    nav, *_ = make_session(router)
    from navigation import NavError
    with pytest.raises(NavError):
        nav.plan("zzzz nowhere qq")


def test_bus_pubsub_and_recent():
    bus = MessageBus()
    got = []
    bus.subscribe(got.append)
    m = bus.publish("v2v/x", "V2V_HAZARD", "CV-1", {"a": 1})
    assert got and got[0]["id"] == m["id"] and got[0]["simulated"] is True
    assert bus.recent(5)[-1]["topic"] == "v2v/x"
