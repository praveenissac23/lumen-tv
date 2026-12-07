"""Navigation audit: on every screen, (1) walk the focus graph with the arrow keys from where the
screen starts and list anything the remote can never reach, (2) time each key press with the CPU
slowed to Fire TV speed. Uses a provider-sized demo catalogue. Run after tools/build-web.sh.
Exit code 1 if anything is unreachable or presses are too slow (thresholds below)."""
import functools, http.server, json, os, sys, threading
from pathlib import Path
from playwright.sync_api import sync_playwright
ROOT = Path(__file__).resolve().parents[1]
SCALE = int(os.environ.get('DEMO_SCALE', '30'))
THROTTLE = float(os.environ.get('CPU_THROTTLE', '6'))
P95_LIMIT = float(os.environ.get('P95_LIMIT', '0'))   # ms; 0 = report only
class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Quiet, directory=str(ROOT / 'build/web')))
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f'http://127.0.0.1:{srv.server_port}/index.html'
seed = {'settings': {'autoPreview': False, 'preview': False, 'autoUpdateCheck': False}}

WALK = r"""
async (opts) => {
  const view = document.getElementById('view'), rail = document.getElementById('rail');
  const scope = () => { const o = document.querySelector('#overlays .sheet-wrap'); return o ? [o] : [rail, view]; };
  const keyOf = (el) => {
    const g = el.closest('[data-group]'); const gid = g ? (g.dataset.group || '') : '';
    if (el.dataset.vi != null) return gid + '#vi' + el.dataset.vi;
    if (el.dataset.ri != null) return gid + '#ri' + el.dataset.ri;
    const t = (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    return gid + '|' + (el.id || '') + '|' + Object.entries(el.dataset).map(([k, v]) => k + '=' + v).join(',') + '|' + t;
  };
  const shown = (el) => { if (el.disabled || el.hidden) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !el.closest('[hidden]'); };
  const all = () => scope().flatMap((r) => [...r.querySelectorAll('.f')]).filter(shown);
  const byKey = new Map();
  const start = document.activeElement && document.activeElement.classList.contains('f') ? document.activeElement : all()[0];
  if (!start) return { error: 'nothing focusable' };
  const seen = new Set([keyOf(start)]); const q = [keyOf(start)]; byKey.set(keyOf(start), start);
  const find = (k) => { let e = byKey.get(k); if (e && e.isConnected) return e; e = all().find((x) => keyOf(x) === k); if (e) byKey.set(k, e); return e; };
  let steps = 0;
  const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
  while (q.length && steps < opts.max) {
    const k = q.shift();
    for (const dir of ['up', 'down', 'left', 'right']) {
      const el = find(k); if (!el) break;
      window.__nav.focus(el);
      if (opts.settle) await frame();
      window.__nav.send(dir); steps++;
      if (scope()[0] !== (document.querySelector('#overlays .sheet-wrap') || rail)) { /* a sheet opened or closed */ }
      const a = document.activeElement;
      if (a && a.classList && a.classList.contains('f')) { const ak = keyOf(a); byKey.set(ak, a); if (!seen.has(ak)) { seen.add(ak); q.push(ak); } }
    }
  }
  // everything focusable that exists now: what was never reached
  const missing = [];
  for (const el of all()) { const k = keyOf(el); if (!seen.has(k)) missing.push(k); }
  return { reached: seen.size, missing, steps };
}
"""
TIMER = r"""
window.__lat = []; document.addEventListener('keydown', (e) => {
  if (!/^Arrow/.test(e.key)) return; const t0 = performance.now();
  requestAnimationFrame(() => requestAnimationFrame(() => window.__lat.push(performance.now() - t0)));
}, true);
"""
problems = []
def pct(a, p):
    a = sorted(a); return a[min(len(a) - 1, int(len(a) * p))] if a else 0
with sync_playwright() as p:
    b = p.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH') or None)
    page = b.new_page(viewport={'width': 1920, 'height': 1080})
    errs = []; page.on('pageerror', lambda e: errs.append(str(e)))
    page.add_init_script(f'window.__demoScale={SCALE}; localStorage.setItem("c:state",{json.dumps(json.dumps(seed))});' + TIMER)
    page.route('**/*youtube*/**', lambda r: r.abort()); page.route('**/*github*/**', lambda r: r.abort())
    page.goto(URL); page.wait_for_function('window.__bootMs !== undefined', timeout=60000); page.wait_for_timeout(2500)
    cdp = page.context.new_cdp_session(page)
    def go(js, wait=1800): page.evaluate(js); page.wait_for_timeout(wait)
    screens = [
      ('Home', "__app.go('home',{},{root:true})"),
      ('Live TV', "__app.go('live',{},{root:true})"),
      ('TV guide', "__app.go('guide',{},{root:true})"),
      ('Films', "__app.go('movies',{},{root:true})"),
      ('Series', "__app.go('series',{},{root:true})"),
      ('Film details', "__app.go('movies',{},{root:true})", "document.querySelector('#view .grid .f, #view .vgrid .f, #view .tile.f').click()"),
      ('Series details', "__app.go('series',{},{root:true})", "document.querySelector('#view .grid .f, #view .vgrid .f, #view .tile.f').click()"),
      ('Search (empty)', "__app.go('search',{},{root:true})"),
      ('Search (results)', "__app.go('search',{q:'the'},{root:true})"),
      ('Search (Debrid tab)', "__app.go('search',{q:'the'},{root:true})", "document.querySelector('[data-tab=debrid]').click()"),
      ('Settings', "__app.go('settings',{},{root:true})"),
      ('Debrid', "__app.go('debrid',{},{root:true})"),
    ]
    report = []
    for name, js, *then in screens:
        go(js)
        for t in then: go(t)
        r = page.evaluate(WALK, {'max': 40000, 'settle': False})
        # speed: a realistic burst of presses at Fire TV speed
        go("__app.current() && 0", 100)
        page.evaluate("window.__lat = []")
        cdp.send('Emulation.setCPUThrottlingRate', {'rate': THROTTLE})
        page.evaluate("document.activeElement && document.activeElement.blur && 0")
        for k in ['ArrowRight'] * 8 + ['ArrowDown'] * 4 + ['ArrowLeft'] * 3 + ['ArrowUp'] * 3 + ['ArrowDown'] * 3:
            page.keyboard.press(k); page.wait_for_timeout(140)
        page.wait_for_timeout(600)
        lat = page.evaluate("window.__lat")
        cdp.send('Emulation.setCPUThrottlingRate', {'rate': 1})
        miss = r.get('missing', [])
        report.append((name, r.get('reached'), len(miss), pct(lat, .5), pct(lat, .95), max(lat) if lat else 0))
        print(f"{name:22} reached {r.get('reached', 0):4}  unreachable {len(miss):3}  press p50 {pct(lat,.5):5.0f} ms  p95 {pct(lat,.95):5.0f} ms  max {max(lat) if lat else 0:5.0f} ms" + (f"  error {r['error']}" if 'error' in r else ''))
        for m in miss[:8]: print('      can\'t reach:', m)
        if miss: problems.append(f'{name}: {len(miss)} unreachable')
        if P95_LIMIT and pct(lat, .95) > P95_LIMIT: problems.append(f'{name}: p95 {pct(lat,.95):.0f} ms')
    print('page errors:', errs[:5])
    if errs: problems.append('page errors')
    b.close()
print('PROBLEMS:' if problems else 'PASS', problems)
sys.exit(1 if problems else 0)
