"""Headless-browser smoke test / screenshot helper.  usage: python tests/e2e/shot.py out.png [js-to-eval] [wait_s]"""
import sys, time, json
from playwright.sync_api import sync_playwright

out = sys.argv[1] if len(sys.argv) > 1 else "/tmp/shot.png"
js = sys.argv[2] if len(sys.argv) > 2 else ""
wait = float(sys.argv[3]) if len(sys.argv) > 3 else 4
with sync_playwright() as p:
    b = p.chromium.launch(args=["--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-webgl"])
    pg = b.new_page(viewport={"width": 1600, "height": 900})
    errs = []
    pg.on("console", lambda m: errs.append(f"[{m.type}] {m.text}") if m.type in ("error", "warning") else None)
    pg.on("pageerror", lambda e: errs.append(f"[pageerror] {e}"))
    pg.goto("http://127.0.0.1:5000/", wait_until="load")
    time.sleep(2)
    if js:
        r = pg.evaluate(js)
        if r is not None: print("eval:", json.dumps(r)[:1500])
    time.sleep(wait)
    pg.screenshot(path=out)
    import base64
    d = pg.evaluate("sd.perception.c2.toDataURL('image/jpeg',0.9)")
    open(out.replace('.png','_cam.jpg'),'wb').write(base64.b64decode(d.split(',')[1]))
    print("log:", pg.evaluate("document.getElementById('log').innerText")); print("state:", json.dumps(pg.evaluate("({v: window.sd && sd.ego.v, x: window.sd && sd.ego.x, z: window.sd && sd.ego.z, ai: window.sd && sd.ai && sd.ai.alerts.map(a=>a.text), frames: sd.perception.cam.frames, cam: sd.perception.cam.relevant})")))
    print("\n".join(errs[:25]) or "no console errors")
    b.close()
