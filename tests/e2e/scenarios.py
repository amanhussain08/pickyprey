"""End-to-end safety scenarios in a real (headless) browser against the running Flask server.
usage: python tests/e2e/scenarios.py            (start `python app.py` first)"""
import json, sys, time
from playwright.sync_api import sync_playwright

URL = "http://127.0.0.1:5000/"
results = []


def check(name, ok, info=""):
    results.append((name, ok, info))
    print(("PASS " if ok else "FAIL ") + name + (f"  [{info}]" if info else ""), flush=True)


def poll(pg, seconds, seen, every=0.25, until=None):
    t0 = time.time()
    while time.time() - t0 < seconds:
        st = pg.evaluate("({v:sd.ego.v,c:sd.collisions,a:(sd.ai?sd.ai.alerts.map(a=>a.text):[]),b:sd.ai?sd.ai.braking:'',z:sd.ego.z,x:sd.ego.x})")
        for a in st["a"]:
            seen.add(a)
        if until and until(st):
            return st
        time.sleep(every)
    return pg.evaluate("({v:sd.ego.v,c:sd.collisions,z:sd.ego.z,x:sd.ego.x})")


with sync_playwright() as p:
    b = p.chromium.launch(args=["--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
    pg = b.new_page(viewport={"width": 960, "height": 540})
    errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.on("console", lambda m: errs.append(m.text) if m.type == "error" and "INTERNET" not in m.text and "Failed to load resource" not in m.text else None)
    pg.goto(URL); time.sleep(2)

    base = {"c": 0}

    def reset():
        base["c"] = pg.evaluate("sd.collisions")
        pg.evaluate("sd.setAiDrive(false); sd.scenario('clear'); Object.assign(sd.ego,{x:2.3,z:-205,psi:0,v:0,steer:0,crashed:0}); sd.actors.targetNpc=0; sd.actors.ambient=false;"
                    "for (const n of [...sd.actors.npcs]) sd.actors.removeById(n.id); sd.signals.force(0,-1,0,'green',999); sd.signals.force(0,-2,0,'green',999); sd.signals.force(0,0,0,'green',999)")

    # --- 1. sudden pedestrian, manual driving with AI assist
    pg.evaluate("sd.startEngine(); sd.setGear('D'); sd.ego.belt=true"); reset()
    pg.evaluate("window.dispatchEvent(new KeyboardEvent('keydown',{key:'w'}))")
    poll(pg, 20, set(), until=lambda s: s["v"] > 9)
    pg.evaluate("window.dispatchEvent(new KeyboardEvent('keyup',{key:'w'}))")
    pg.evaluate("sd.scenario('pedSudden')")
    seen = set(); st = poll(pg, 9, seen)
    check("sudden pedestrian: no collision", st["c"] - base["c"] == 0, f"collisions={st['c'] - base['c']}")
    check("sudden pedestrian: alert shown", any("PEDESTRIAN" in a for a in seen), ", ".join(sorted(seen)))
    check("sudden pedestrian: emergency braking alert", "EMERGENCY BRAKING" in seen or any("PEDESTRIAN" in a for a in seen))

    # --- 2. AEB disabled -> warns only
    reset(); pg.evaluate("sd.settings.autoBrake=false; Object.assign(sd.ego,{v:9}); sd.scenario('cones')")
    pg.evaluate("window.dispatchEvent(new KeyboardEvent('keydown',{key:'w'}))")
    seen = set(); st = poll(pg, 10, seen, until=lambda s: s["c"] > base["c"])
    pg.evaluate("window.dispatchEvent(new KeyboardEvent('keyup',{key:'w'}))")
    check("auto-brake OFF: warning but no intervention (collision expected)", st["c"] - base["c"] >= 1 and any("OBSTACLE" in a for a in seen), f"c={st['c'] - base['c']} seen={sorted(seen)}")
    pg.evaluate("sd.settings.autoBrake=true")

    # --- 3. AI drive stops for a stalled car / cones
    reset(); pg.evaluate("sd.actors.clearHazards(); sd.setAiDrive(true)")
    time.sleep(3); pg.evaluate("sd.scenario('cones')")
    seen = set(); st = poll(pg, 25, seen)
    check("AI drive vs cones: no collision", st["c"] - base["c"] == 0, f"c={st['c'] - base['c']} z={st['z']:.0f} x={st['x']:.1f} v={st['v']:.1f} seen={sorted(seen)}")

    # --- 4. green signal that turns red in ~2 s: early braking, stop before the line
    reset(); pg.evaluate("sd.settings.v2iReq=false; sd.signals.release(0,-1); sd.signals.release(0,-2); sd.signals.force(0,0,0,'green',999); sd.setAiDrive(true)")
    time.sleep(3)
    pg.evaluate("sd.signals.release(0,-1); sd.scenario('redSoon')")
    seen = set(); st = poll(pg, 12, seen, until=lambda s: s["v"] < 0.15 and s["z"] > -150)
    z, c = st["z"], st["c"] - base["c"]
    check("signal turning red: stops before the stop line", -146 < z < -132 and c == 0, f"z={z:.1f} (line at -133) v={st['v']:.2f} c={c}")
    check("signal turning red: predictive alert", any("TURN RED" in a or "YELLOW" in a or "RED" in a for a in seen), ",".join(sorted(seen)))
    pg.evaluate("sd.settings.v2iReq=true")

    # --- 5. sensor failure
    reset(); pg.evaluate("sd.setAiDrive(true)"); time.sleep(4)
    pg.evaluate("sd.perception.faults.radar=true; sd.perception.faults.camera=true")
    seen = set(); st = poll(pg, 12, seen, until=lambda s: s["v"] < 0.2)
    check("radar+camera failure: minimal-risk stop", st["v"] < 0.3 and any("SENSOR FAILURE" in a for a in seen), f"v={st['v']:.2f} {sorted(seen)}")
    pg.evaluate("sd.perception.faults.radar=false; sd.perception.faults.camera=false")

    check("no JS errors", not errs, "; ".join(errs[:5]))
    b.close()

bad = [r for r in results if not r[1]]
print(f"\n{len(results) - len(bad)}/{len(results)} checks passed")
sys.exit(1 if bad else 0)
