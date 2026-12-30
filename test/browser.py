"""Drives the real app in a phone-sized browser, with maps, weather and news replaced by samples."""
import json, math, subprocess, sys, time
from playwright.sync_api import sync_playwright
K = 111195; k = K * math.cos(math.radians(51.5))
at = lambda e, n: {"latitude": 51.5 + n / K, "longitude": -0.12 + e / k}
node = lambda i, e, n, t=None: {"type": "node", "id": i, "lat": at(e, n)["latitude"], "lon": at(e, n)["longitude"], **({"tags": t} if t else {})}
way = lambda i, ns, name: {"type": "way", "id": i, "nodes": ns, "tags": {"highway": "residential", "name": name}}
O = ["1st", "2nd", "3rd", "4th", "5th", "6th"]
TOWN = {"elements": [way(100 + i, [i * 10 + c for c in range(6)], O[i] + " Street") for i in range(6)] + [way(200 + i, [r * 10 + i for r in range(6)], "ABCDEF"[i] + " Avenue") for i in range(6)]
  + [node(r * 10 + c, c * 100, r * 100) for r in range(6) for c in range(6)]
  + [node(800, 350, 312, {"name": "Joe's <b>Cafe</b>", "amenity": "cafe"}), node(801, 100, 200, {"name": "Corner Foods", "shop": "supermarket"})]}
now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
C = lambda n: {"name": n, "trending": {"at": now, "list": [{"topic": "x", "searches": "20K+", "title": f"{n} trending story", "source": "Paper", "url": "https://example.com/a"}]}, "top": {"at": now, "list": [{"title": f"{n} top story {i}", "source": "Paper", "url": "https://example.com/b"} for i in range(5)]}}
NEWS = {"countries": {c: C(n) for c, n in (("CA", "Canada"), ("US", "United States"), ("NG", "Nigeria"))}}
WEATHER = {"current": {"temperature_2m": -3.4, "weather_code": 71}, "daily": {"temperature_2m_max": [1.2], "temperature_2m_min": [-7.8], "precipitation_probability_max": [60], "weather_code": [71]}}
WIKI = {"query": {"pages": {"5": {"pageid": 5, "title": "Old Clock Tower", "coordinates": [{"lat": at(100, 260)["latitude"], "lon": at(100, 260)["longitude"]}], "extract": "The Old Clock Tower (built 1890) is a landmark."}}}}
SPEECH = """window.said=[];Object.defineProperty(window,'speechSynthesis',{value:{getVoices:()=>[],cancel(){},speak(u){if(u.text.trim())said.push(u.text);setTimeout(()=>u.onend&&u.onend(),20)},addEventListener(){}}});"""
srv = subprocess.Popen([sys.executable, "-m", "http.server", "8099", "-d", "site"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
shots, posts, errors = sys.argv[1], [], []
def reply(route, body): route.fulfill(status=200, content_type="application/json", headers={"access-control-allow-origin": "*"}, body=json.dumps(body))
try:
  with sync_playwright() as p:
    b = p.chromium.launch(executable_path=sys.argv[2])
    def ctx(**kw):
      c = b.new_context(viewport={"width": 393, "height": 760}, device_scale_factor=2, has_touch=True, permissions=["geolocation", "accelerometer", "gyroscope"], geolocation={**at(50, 0), "accuracy": 5}, **kw)
      c.add_init_script(SPEECH)
      c.route("**/api/interpreter", lambda r: (posts.append(1), reply(r, TOWN)))
      c.route("https://nominatim.openstreetmap.org/**", lambda r: reply(r, []))
      c.route("https://api.open-meteo.com/**", lambda r: reply(r, WEATHER))
      c.route("https://en.wikipedia.org/**", lambda r: reply(r, WIKI))
      c.route("**/news.json", lambda r: reply(r, NEWS))
      pg = c.new_page(); pg.set_default_timeout(8000); pg.on("pageerror", lambda e: errors.append(str(e))); pg.on("console", lambda m: m.type == "error" and errors.append(m.text))
      pg.goto("http://localhost:8099/"); return c, pg
    def said(pg): return pg.evaluate("said")
    c, pg = ctx(service_workers="block")
    pg.wait_for_timeout(300); pg.screenshot(path=f"{shots}/1-start.png")
    pg.click("#start"); pg.wait_for_function("document.querySelector('#gps').textContent.startsWith('GPS good')")
    pg.click("#getmap"); pg.wait_for_function("document.querySelector('#mapinfo').textContent.startsWith('Saved')")
    # reminders
    pg.click("[data-tab=remind]"); pg.fill("#gitem", "Milk"); pg.press("#gitem", "Enter"); pg.fill("#gitem", "Eggs"); pg.press("#gitem", "Enter")
    pg.fill("#rtext", "Buy a coffee"); pg.select_option("#rwhere", "kind:cafe"); pg.click("#rform button"); pg.screenshot(path=f"{shots}/2-reminders.png")
    pg.click("[data-tab=walk]"); pg.fill("#spot", "My car"); pg.click("#save button"); pg.wait_for_selector("#spots li")
    pg.click("#whereami"); pg.wait_for_function("said.some(s=>s.startsWith('You are on 1st Street'))")
    pg.fill("#q", "joes cafe"); pg.press("#q", "Enter"); pg.wait_for_selector("#results li"); assert "<b>" in pg.inner_text("#results"), "name shown as text"
    pg.screenshot(path=f"{shots}/3-results.png"); pg.click("#results button"); pg.wait_for_selector("#guiding:not([hidden])")
    def go(pts, step=7):
      for (a, z) in zip(pts, pts[1:]):
        L = math.hypot(z[0] - a[0], z[1] - a[1]); d = 0
        while d <= L:
          c.set_geolocation({**at(a[0] + (z[0] - a[0]) * d / L, a[1] + (z[1] - a[1]) * d / L), "accuracy": 6}); pg.wait_for_timeout(110); d += step
    # Clock runs fast so the 4 s limit between nearby checks doesn't slow the test.
    pg.evaluate("{const n=window.realNow=Date.now.bind(Date);const t=n();Date.now=()=>t+(n()-t)*40}")
    go([(50, 0), (100, 0), (100, 30)]); pg.screenshot(path=f"{shots}/4-guiding.png")
    go([(100, 30), (100, 300), (350, 300)]); pg.wait_for_selector("#guiding", state="hidden")
    s = said(pg); print("\n".join(s))
    for want in ("Walking to Joe", "Turn left onto B Avenue", "Turn right onto 4th Street", "Corner Foods. Your grocery list: Milk, Eggs", "Nearby: Old Clock Tower. The Old Clock Tower is a landmark", "Buy a coffee", "You have arrived"): assert any(want in x for x in s), want
    assert sum("grocery list" in x for x in s) == 1 and sum("Clock Tower" in x for x in s) == 1
    # steps
    pg.evaluate("for(let i=0;i<60*30;i++){const e=new Event('devicemotion');Object.defineProperty(e,'timeStamp',{value:i*1000/60});e.accelerationIncludingGravity={x:0,y:0,z:9.8+3*Math.sin(2*Math.PI*1.8*i/60)};dispatchEvent(e)}")
    n = int(pg.inner_text("#steps")); assert 50 <= n <= 56, n
    # way back, standing still so the phone sends no new position
    pg.evaluate("Date.now=realNow"); c.set_geolocation({**at(350, 300), "accuracy": 7}); pg.wait_for_timeout(300)
    pg.click("#spots button.go"); pg.wait_for_selector("#guiding:not([hidden])"); assert "My car" in pg.inner_text("#where"); pg.click("#stop")
    pg.click("[data-tab=brief]"); pg.wait_for_selector("text=Nigeria trending story"); pg.screenshot(path=f"{shots}/5-briefing.png"); pg.click("#read"); pg.wait_for_function("said.some(s=>s.startsWith('Nigeria.'))"); print("\n".join(said(pg)[-6:]))
    pg.click("[data-tab=more]"); pg.wait_for_timeout(200); pg.screenshot(path=f"{shots}/6-settings.png")
    for w in (320, 393, 900): pg.set_viewport_size({"width": w, "height": 700}); assert pg.evaluate("document.documentElement.scrollWidth<=innerWidth"), w
    pg.reload(); assert pg.locator("#glist li").count() == 2 and pg.locator("#spots li").count() == 1; c.close()
    # opens and guides with no network at all
    c, pg = ctx(color_scheme="dark"); pg.click("#start"); pg.click("#getmap"); pg.wait_for_function("document.querySelector('#mapinfo').textContent.startsWith('Saved')")
    pg.evaluate("navigator.serviceWorker.ready.then(()=>1)"); pg.reload(); pg.wait_for_timeout(400); srv.kill(); c.set_offline(True); before = len(posts); errors_before = len(errors)
    pg.reload(); pg.click("#start"); pg.fill("#q", "corner foods"); pg.press("#q", "Enter"); pg.wait_for_selector("#results li"); pg.click("#results button"); pg.wait_for_selector("#guiding:not([hidden])"); pg.screenshot(path=f"{shots}/7-offline-dark.png")
    assert len(posts) == before; errors[:] = errors[:errors_before]
    print("ERRORS", errors); assert not errors; print("ALL BROWSER CHECKS PASSED")
finally: srv.kill()
