// App shell: navigation rail, screen router, voice overlay, boot sequence.
import { $, esc, el, hhmm, now } from './util.js';
import qrcode from 'qrcode-generator';
import * as N from './native.js';
import { initInput, pushLayer, popLayer, focus, focusFirst, clearLayers, topLayer, touchDevice } from './nav.js';
import { C, loadFromCache, refresh, refreshQuick, refreshEpg, dueParts, autoParts, needsPin, testXtream } from './data.js';
import { S, set, setting, sessionUnlocked, unlockSession, flush, upsertPlaylist } from './store.js';
import { icon, toast, pinPad, patchNowSlots } from './ui.js';
import { mountBackground, applyLook } from './look.js';
import { startUpdateChecks } from './updates.js';
import { search, parseSpoken } from './search.js';
import { player, playLive, playVod, exit as exitPlayer, stopPreview, onEpg as playerEpg } from './player.js';
import { HomeScreen } from './screens/home.js';
import { LiveScreen } from './screens/live.js';
import { GuideScreen } from './screens/guide.js';
import { VodScreen, DetailScreen } from './screens/vod.js';
import { SearchScreen, tryLines } from './screens/searchview.js';
import { SettingsScreen } from './screens/settings.js';
import { DebridScreen } from './screens/debrid.js';

const SCREENS = {
  home: HomeScreen, live: LiveScreen, guide: GuideScreen, movies: VodScreen, series: VodScreen,
  favourites: LiveScreen, detail: DetailScreen, search: SearchScreen, settings: SettingsScreen, debrid: DebridScreen,
};
const RAIL = [
  ['search', 'search', 'Search'], ['home', 'home', 'Home'], ['live', 'live', 'Live TV'], ['guide', 'guide', 'TV guide'],
  ['movies', 'film', 'Films'], ['series', 'series', 'Series'], ['debrid', 'download', 'Debrid'],
  ['favourites', 'heart', 'Favourites'], ['settings', 'gear', 'Settings'],
];

const stack = [];
let current = null;           // { name, params, ctl }
const appLayer = { root: null, onKey: appKey };

export const app = { go, back, reload, ensureUnlocked, openVoice, askText: (q) => askText(q), current: () => current };

function railHtml() {
  return `<nav id="rail" class="rail" data-group="rail" data-zone="rail">
    <div class="brand"><span class="mark"><svg viewBox="22 22 64 64" aria-hidden="true"><defs><linearGradient id="lr" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f6d79c"/><stop offset="1" stop-color="#ec8a6e"/></linearGradient></defs>
      <circle cx="54" cy="54" r="26" fill="#161c26"/><circle cx="54" cy="54" r="24" fill="none" stroke="url(#lr)" stroke-width="4"/><path d="M47.5 41.5 Q46 40.6 46 42.4 V65.6 Q46 67.4 47.5 66.5 L67.2 55.2 Q68.8 54 67.2 52.8 Z" fill="url(#lr)"/></svg></span><span class="brand-name">Lumen</span></div>
    ${RAIL.map(([k, ic, label]) => `<button class="f rail-item" data-go="${k}">${icon(ic)}<span>${label}</span></button>`).join('')}
    <div class="rail-foot" id="rail-clock"></div>
  </nav>`;
}

function mountShell() {
  const stage = $('#stage');
  stage.insertAdjacentHTML('beforeend', `
    <div id="app">${railHtml()}<main id="view" data-group="view" data-zone="view"></main></div>
    <div id="player-ui" class="player-ui"></div>
    <div id="overlays"></div>
    <div id="voice" class="voice" hidden></div>
    <div id="toast" class="toast"></div>`);
  // build 24: new look (Neon theme, preview banner on home) once, for existing installs too
  if (!setting('look24')) { setting('look24', true); setting('theme', 'neon'); setting('homeLayout', 'billboard'); }
  mountBackground();
  appLayer.root = $('#app');
  pushLayer(appLayer);
  $('#rail').addEventListener('click', (e) => {
    const b = e.target.closest('[data-go]');
    if (!b) return;
    if (b.dataset.go === 'search') return go('search', {});
    stack.length = 0;
    go(b.dataset.go, {}, { root: true });
  });
  $('#rail').addEventListener('focusin', () => $('#app').classList.add('rail-open'));
  $('#rail').addEventListener('focusout', () => setTimeout(() => {
    if (!$('#rail').contains(document.activeElement)) $('#app').classList.remove('rail-open');
  }, 0));
  tickClock();
  setInterval(tickClock, 20000);
}

function freshView(name) {
  const old = $('#view');
  const v = document.createElement('main');
  v.id = 'view'; v.dataset.group = 'view'; v.dataset.zone = 'view';
  v.className = 'view v-' + name;
  v.addEventListener('edge', (e) => { if (e.detail === 'left') focusRail(); });
  old.replaceWith(v);
  document.body.dataset.screen = name;
  return v;
}

function tickClock() {
  const c = $('#rail-clock');
  if (c) c.textContent = hhmm(now());
  document.querySelectorAll('[data-clock]').forEach((n) => (n.textContent = hhmm(now())));
}

function focusRail() {
  const active = $(`#rail [data-go="${railKeyFor(current && current.name)}"]`);
  focus(active || $('#rail .rail-item'));
}
const railKeyFor = (name) => (name === 'detail' ? (current.params.kind === 'series' ? 'series' : 'movies') : name);

function markRail() {
  const k = current && railKeyFor(current.name);
  document.querySelectorAll('#rail .rail-item').forEach((b) => b.classList.toggle('active', b.dataset.go === k));
  // entering the rail from the screen lands on the current section
  const act = $('#rail .rail-item.active');
  if (act) $('#rail')._last = act;
}

// ---------- router ----------
function go(name, params = {}, { root = false, replace = false } = {}) {
  if (current) {
    const st = current.ctl.save ? current.ctl.save() : null;
    if (!replace && !root) stack.push({ name: current.name, params: current.params, st });
    current.ctl.destroy && current.ctl.destroy();
  }
  if (root) stack.length = 0;
  stopPreview();
  const view = freshView(name);
  const ctl = new SCREENS[name](view, { ...params, kind: params.kind || (name === 'series' ? 'series' : name === 'movies' ? 'movie' : params.kind), screen: name }, app);
  current = { name, params, ctl };
  markRail();
  ctl.focus ? ctl.focus() : focusFirst(view);
}

function back() {
  if (!stack.length) {
    if (current && current.name !== 'home') { go('home', {}, { root: true }); return; }
    confirmExit();
    return;
  }
  const prev = stack.pop();
  current.ctl.destroy && current.ctl.destroy();
  stopPreview();
  const view = freshView(prev.name);
  const ctl = new SCREENS[prev.name](view, { ...prev.params, kind: prev.params.kind || (prev.name === 'series' ? 'series' : prev.name === 'movies' ? 'movie' : undefined), screen: prev.name, restore: prev.st }, app);
  current = { name: prev.name, params: prev.params, ctl };
  markRail();
  ctl.focus ? ctl.focus() : focusFirst(view);
}

let exitArmed = 0;
function confirmExit() {
  if (Date.now() - exitArmed < 2500) { flush(); N.exitApp(); return; }
  exitArmed = Date.now();
  toast('Press Back again to exit');
}

function reload() {
  if (!current) return;
  const { name, params } = current;
  const st = current.ctl.save ? current.ctl.save() : null;
  current.ctl.destroy && current.ctl.destroy();
  const view = freshView(name);
  const ctl = new SCREENS[name](view, { ...params, kind: params.kind || (name === 'series' ? 'series' : name === 'movies' ? 'movie' : undefined), screen: name, restore: st }, app);
  current.ctl = ctl;
  if (!$('#rail').contains(document.activeElement) && !document.querySelector('#overlays *')) ctl.focus ? ctl.focus() : focusFirst(view);
}

function appKey(k, e) {
  if (current && current.ctl.onKey && current.ctl.onKey(k, e) === true) return true;
  const inRail = $('#rail').contains(document.activeElement);
  if (k === 'back') {
    if (inRail) { back(); return true; }
    // In a row scrolled sideways, Back first returns to the start of the row.
    const a = document.activeElement;
    const track = a && a.closest('[data-scroll="x"] > *');
    if (track) { const first = track.querySelector('.f'); if (first && first !== a) { focus(first); return true; } }
    // On a main screen, Back opens the side menu (Back again goes Home, then asks to exit).
    if (!stack.length) { focusRail(); return true; }
    back(); return true;
  }
  if (k.startsWith('char:')) {
    const c = k.slice(5);
    if (current && current.name === 'search' && current.ctl.typeChar) current.ctl.typeChar(c);
    else go('search', { q: c, type: true });
    return true;
  }
  if (k === 'search') { openVoice(); return true; }
  if (k === 'menu' && setting('menuKey') !== 'options') { openVoice(); return true; }
  if (k === 'guide') { go('guide', {}); return true; }
  if (inRail && k === 'right') { current.ctl.focus ? current.ctl.focus() : focusFirst($('#view')); return true; }
  return false;
}

// ---------- parental PIN ----------
export async function ensureUnlocked(kind, catId) {
  if (!needsPin(kind, catId) || sessionUnlocked(kind, catId)) return true;
  const ok = await pinPad({ title: 'Enter your PIN', subtitle: 'This category is locked', check: (v) => v === S.pin });
  if (ok) unlockSession(kind, catId);
  return ok;
}

// ---------- voice search ----------
let voiceLayer = null;
// Voice search. Boxes with a speech service (Google on Android TV / Minix) listen right here.
// Fire TV gives apps no speech service and its mic button belongs to Alexa, so there the phone is
// the microphone: scan once, then speak into the phone keyboard and the search runs in Lumen.
function openVoice() {
  const dev = N.device();
  if (dev.voice) { listenHere(); return; }
  phoneVoice();
}
function phoneVoice() {
  const v = $('#voice');
  const c = N.companion();
  if (!c || !c.url) { askText(); return; }   // no Wi-Fi address: the TV keyboard is all there is
  const link = `${c.url}/voice?pin=${c.pin}`;
  const q = qrcode(0, 'M'); q.addData(link); q.make();
  v.hidden = false; v.className = 'voice phone';
  v.innerHTML = `<div class="voice-phone">
      <div class="qr-box">${q.createSvgTag({ cellSize: 7, margin: 2, scalable: true })}</div>
      <div class="vp-text">
        <h1>${icon('mic')}Voice search</h1>
        <ol><li>Scan this with your phone camera <small>(first time only — keep the page or add it to your home screen)</small></li>
        <li>Tap the <b>microphone on your phone keyboard</b> and say a film, show or channel</li>
        <li>The search opens here, in Lumen</li></ol>
        <p class="vp-status" id="vp-status">${S.phonePaired ? 'Your phone is set up. Open the Lumen page on it and speak.' : 'Waiting for your phone…'}</p>
        <p class="vp-url">${esc(c.url)}/voice · code <b>${esc(c.pin)}</b></p>
        <div class="vp-btns"><button class="f btn" id="vp-kb">${icon('search')}Type with the TV keyboard</button><button class="f btn ghost" id="vp-close">Close</button></div>
        <p class="vp-note">On Fire TV the remote's mic button always goes to Alexa; apps can't use it.</p>
      </div></div>`;
  if (voiceLayer) popLayer(voiceLayer);
  voiceLayer = { root: v, modal: true, onKey: (k) => { if (k === 'back') { closeVoice(); return true; } return false; } };
  pushLayer(voiceLayer);
  $('#vp-kb').onclick = () => { closeVoice(); askText(); };
  $('#vp-close').onclick = () => closeVoice();
  focus($('#vp-kb'));
}
function listenHere() {
  const v = $('#voice');
  v.hidden = false;
  v.innerHTML = `<div class="voice-inner">
      <div class="voice-orb">${icon('mic')}<i></i><i></i></div>
      <p class="voice-heard" id="voice-heard">Listening</p>
      <p class="voice-hint" id="voice-hint">Say a channel, film or show. Try ${tryLines().slice(0, 2).join(' or ')}.</p>
    </div>`;
  if (voiceLayer) popLayer(voiceLayer);
  voiceLayer = { root: v, modal: true, onKey: (k) => { if (k === 'back') { closeVoice(); return true; } return true; } };
  pushLayer(voiceLayer);
  v.classList.add('listening');
  N.voiceStart();
}
const VOICE_HINT = 'Type with the remote, then press Search.';
function askText(initial = '') {
  const p = N.textInput('Search Lumen TV', VOICE_HINT, initial);
  if (!p) { go('search', { ime: true }); return; }
  p.then((text) => { if (text) { if (player.mode) exitPlayer(); handleSpoken(text); } });
}
function closeVoice() {
  N.voiceStop();
  const v = $('#voice');
  v.hidden = true; v.className = 'voice';
  if (voiceLayer) { popLayer(voiceLayer); voiceLayer = null; }
}
N.on('voice', (d) => {
  const heard = $('#voice-heard');
  if (!voiceLayer || !heard) return;
  if (d.state === 'partial' || d.state === 'final') { heard.textContent = d.text; $('#voice').classList.add('has-text'); }
  if (d.state === 'error') {
    if (d.text && /isn’t available|permission/i.test(d.text) && N.isNative) { closeVoice(); phoneVoice(); return; }   // no usable microphone here: the phone
    heard.textContent = 'Didn’t catch that'; $('#voice-hint').textContent = 'Press the button and speak again.'; $('#voice').classList.remove('listening'); setTimeout(closeVoice, 1600);
  }
  if (d.state === 'final') {
    const text = d.text;
    setTimeout(() => { closeVoice(); handleSpoken(text); }, 450);
  }
});

N.on('toast', (d) => toast(d.text, 'err'));

// Phone remote page sends text and settings here.
N.on('remote', async (d) => {
  if (d.type === 'hello') {
    if (!S.phonePaired) { set('phonePaired', true); flush(); }
    const st = $('#vp-status'); if (st) st.textContent = '\u2713 Phone connected. Tap the mic on its keyboard and speak.';
    return;
  }
  if (d.type === 'search' && d.text) {
    if (voiceLayer) closeVoice();
    if (!S.phonePaired) { set('phonePaired', true); flush(); } if (player.mode) exitPlayer(); go('search', { q: d.text, voice: true }); toast(`From your phone: \u201c${d.text}\u201d`); }
  else if (d.type === 'play' && d.text) { if (player.mode) exitPlayer(); handleSpoken('play ' + d.text); }
  else if (d.type === 'oskey') { setting('osKey', d.text); toast('OpenSubtitles key saved'); if (current && current.name === 'settings') reload(); }
  else if (d.type === 'wallpaper') { setting('wallpaperUrl', d.text); setting('wallpaper', 'image'); applyLook(); toast('Wallpaper updated'); }
  else if (d.type === 'playlist') {
    const pl = d.playlist;
    if (!pl) return;
    pl.id = (pl.type === 'xtream' ? 'x' : 'm') + Date.now().toString(36);
    if (pl.type === 'xtream') { try { await testXtream(pl); } catch (e) { toast(`Couldn\u2019t connect: ${e.message}`, 'err'); return; } }
    upsertPlaylist(pl); set('active', pl.id); flush();
    toast('Loading channels from your new playlist');
    // home opens as soon as the channels are in; films, series and the guide keep loading behind it
    try { await refreshQuick((p) => { if (p === 'vod' && current && current.name === 'home' && !player.mode) reload(); }); toast(`${C.live.length} channels ready · films and series loading`); go('home', {}, { root: true }); }
    catch (e) { toast(`Couldn\u2019t load the playlist: ${e.message}`, 'err'); }
  }
});

async function handleSpoken(text) {
  const p = parseSpoken(text);
  if (p.intent === 'play' || p.number != null) {
    const r = search(text);
    if (r.best && r.best.kind === 'live' && r.best.s >= 700) {
      const ch = r.best.item;
      if (!(await ensureUnlocked('live', ch.cat))) return;
      toast(`Playing ${ch.name}`);
      playLive(ch, C.live, () => reload());
      return;
    }
  }
  go('search', { q: text, voice: true });
}

// ---------- boot ----------
// The TV's web view can scroll clipped containers by itself when focus moves;
// all scrolling here is done with transforms, so undo any native scroll at once.
document.addEventListener('scroll', (e) => {
  const t = e.target;
  if (t && t.nodeType === 1 && (t.scrollTop || t.scrollLeft)) { t.scrollTop = 0; t.scrollLeft = 0; }
  else if (t === document && (scrollX || scrollY)) scrollTo(0, 0);
}, true);

// Guide answers arrive in batches: patch the slots on screen, then let the screen react.
let epgTimer = null;
document.addEventListener('epg', () => {
  if (epgTimer) return;
  epgTimer = setTimeout(() => {
    epgTimer = null;
    try {
      patchNowSlots(document.getElementById('view'));
      if (player.mode) playerEpg();
      else if (current && current.ctl && current.ctl.onEpg) current.ctl.onEpg();
    } catch (e) { console.warn('epg paint', e); }
  }, 80);
});
N.on('epg', (d) => {
  if (d.state === 'ready' && d.count) toast(`TV guide ready: ${d.count.toLocaleString()} programmes`);
  else if (d.state === 'error') toast('Couldn’t download the TV guide', 'err');
});

// Channels, films, series and the guide update automatically: everything the first time the app
// is opened each day, and each section on its own schedule (Settings > Playlists) in between.
// A bar at the bottom of Home shows what is being updated.
let refreshing = false;
const today = () => new Date().toDateString();
const LABEL = { live: 'Channels', movie: 'Films', series: 'Series', epg: 'TV guide' };

const bar = {
  el: null,
  state: {},
  mount() {
    if (this.el) return this.el;
    this.el = document.createElement('div');
    this.el.id = 'upd-bar'; this.el.className = 'upd-bar'; this.el.hidden = true;
    (document.getElementById('stage') || document.body).appendChild(this.el);
    return this.el;
  },
  start(parts) {
    clearTimeout(this.hideT);
    this.state = {}; for (const p of parts) this.state[p] = 'busy';
    this.paint('Updating your lists');
  },
  set(p, st) { if (this.state[p] && this.state[p] !== st) { this.state[p] = st; this.paint(this.title); } },
  paint(title) {
    const el = this.mount();
    this.title = title;
    const done = Object.values(this.state).every((v) => v !== 'busy');
    el.classList.toggle('done', done);
    el.innerHTML = `${done ? icon('check') : '<span class="spinner sm"></span>'}<b>${title}</b>${Object.entries(this.state).map(([p, v]) =>
      `<span class="upd-chip ${v}">${v === 'ok' ? icon('check') : v === 'err' ? '!' : '<i></i>'}${LABEL[p]}</span>`).join('')}`;
    el.hidden = false;
  },
  finish(title) { this.paint(title); clearTimeout(this.hideT); this.hideT = setTimeout(() => { if (this.el) this.el.hidden = true; }, 7000); },
};

// Refill Home with the new lists, but never under the remote: wait until it has been still a few seconds.
function reloadHomeWhenIdle() {
  clearTimeout(reloadHomeWhenIdle.t);
  if (!current || current.name !== 'home' || player.mode) return;
  const idle = performance.now() - (window.__lastNav || 0);
  if (idle < 4000) { reloadHomeWhenIdle.t = setTimeout(reloadHomeWhenIdle, 4100 - idle); return; }
  reload();
}

// Boxes that stay switched on for days (Minix and the like) never "open" the app again, often sit in
// the player all night, and may sleep with timers stopped. So the check also runs whenever the app
// comes back, when the player closes, and every 30 minutes; a refresh that hangs is given up after
// 20 minutes instead of blocking every later one.
let refreshStarted = 0;
function autoRefresh() {
  const pl = S.playlists.find((p) => p.id === S.active);
  if (refreshing && Date.now() - refreshStarted > 20 * 60 * 1000) refreshing = false;
  if (!pl || refreshing) return;
  if (player.mode) { clearTimeout(autoRefresh.t); autoRefresh.t = setTimeout(autoRefresh, 10 * 60 * 1000); return; }   // after the film / channel
  const daily = setting('lastDailyRefresh') !== today();
  const parts = [...new Set([...(daily ? autoParts() : []), ...dueParts()])];
  if (!parts.length) { refreshEpg(pl).then((n) => { if (n && current && ['live', 'guide'].includes(current.name) && !player.mode) reload(); }).catch(() => {}); return; }
  refreshing = true; refreshStarted = Date.now();
  bar.start(daily ? [...parts, 'epg'] : parts);
  refresh((part, kind) => {
    if (part === 'live') bar.set('live', 'ok');
    if (part === 'vod' && kind) bar.set(kind, 'ok');
    if (part !== 'epg') reloadHomeWhenIdle();
  }, parts, { guide: !daily })
    .then(() => {
      if (daily) setting('lastDailyRefresh', today());
      const counts = parts.map((p) => ({ live: `${C.live.length.toLocaleString()} channels`, movie: `${C.movie.length.toLocaleString()} films`, series: `${C.series.length.toLocaleString()} series` })[p]).join(' · ');
      if (!daily) { bar.finish(`Lists updated · ${counts}`); return; }
      // first open of the day: the guide too, fresh
      return refreshEpg(pl, true).then(() => bar.set('epg', 'ok'), () => bar.set('epg', 'err'))
        .then(() => bar.finish(`Lists updated · ${counts}`));
    })
    .catch(() => { for (const p of Object.keys(bar.state)) if (bar.state[p] === 'busy') bar.state[p] = 'err'; bar.finish('Couldn\u2019t update right now \u2014 showing your saved lists'); })
    .finally(() => { refreshing = false; });
}
setInterval(autoRefresh, 30 * 60 * 1000);
// coming back to the app (it may have stayed open overnight)
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') setTimeout(autoRefresh, 1500); });
N.on('lifecycle', (d) => { if (d && d.state === 'start') setTimeout(autoRefresh, 2500); });
document.addEventListener('player-closed', () => setTimeout(autoRefresh, 3000));

function boot() {
  const t0 = performance.now();
  document.body.classList.toggle('lite', !!setting('lite'));
  initInput();
  mountShell();
  // Channels load first so the screen appears at once; films and series follow a moment later.
  const hasCache = loadFromCache((part) => {
    if (part === 'missing') { refresh((p) => { if (p !== 'epg' && current && !player.mode) reload(); }).catch(() => {}); return; }
    if (part === 'vod' && current && !player.mode && current.name !== 'live') reload();
  });
  if (hasCache) start();
  else showLoading();
  // one-time: carry the old single "update every N days" choice over to channels, films and series
  if (!setting('refresh2')) { const d = setting('catalogueRefresh'); if (d != null) for (const k of ['refreshLive', 'refreshMovie', 'refreshSeries']) setting(k, d); setting('refresh2', true); }
  const pl = S.playlists.find((p) => p.id === S.active);
  if (pl && hasCache) setTimeout(autoRefresh, 2500);   // after the screen is up: first open of the day refreshes everything
  if (pl && !hasCache) {
    refresh((part) => {
      if (!current) { start(); return; }
      if (player.mode) return;
      if (part === 'live' || part === 'vod') reload();
      if (part === 'epg' && ['home', 'live', 'guide'].includes(current.name)) reload();
    }).catch((err) => {
      if (!current) { start(); }
      toast(`Couldn’t refresh ${pl.name}: ${err.message}`, 'err');
    });
  }
  startUpdateChecks();
  window.__bootMs = Math.round(performance.now() - t0);
  document.documentElement.dataset.boot = window.__bootMs;
}

function showLoading() {
  $('#view').innerHTML = `<div class="loading"><i class="spinner"></i><p>Loading your channels</p></div>`;
}

function start() {
  const startOn = setting('startScreen') || 'home';
  go(SCREENS[startOn] ? startOn : 'home', {}, { root: true });
  const last = S.recentLive[0] && C.byId.live.get(S.recentLive[0]);
  const np = S.nowPlaying;
  if (np && np.item && N.isNative && N.device().recovered) { playVod(np.item, np.resumeKey, () => reload()); return; }
  if (np) set('nowPlaying', null);
  if (setting('autoplayLast') && last && N.isNative && !needsPin('live', last.cat)) playLive(last, C.live, () => reload());
}

// Scale the 1920x1080 stage to the window.
// Measure the real visible area from inside the page (a fixed 100vw x 100vh box).
// Sizes reported by Android can be in different units on some TVs, so they aren't used.
function viewSize() {
  let p = document.getElementById('vp-probe');
  if (!p) {
    p = document.createElement('div');
    p.id = 'vp-probe';
    p.style.cssText = 'position:fixed;left:0;top:0;width:100vw;height:100vh;visibility:hidden;pointer-events:none;z-index:-1';
    document.documentElement.appendChild(p);
  }
  const r = p.getBoundingClientRect();
  const w = r.width || innerWidth || document.documentElement.clientWidth;
  const h = r.height || innerHeight || document.documentElement.clientHeight;
  return { w, h };
}
window.__viewSize = viewSize;
function fit() {
  const v = viewSize();
  if (!v.w || !v.h) return;
  const adj = { s: 0.92, m: 1, l: 1.06 }[setting('uiSize')] || 1;   // overscan / preference
  // Tablets are taller than a TV (16:10, 4:3): the stage grows downwards to fill the screen
  // instead of leaving black bands. TVs keep the 1920x1080 stage.
  const tall = touchDevice() && !N.device().fireTv && v.h / v.w > 1080 / 1920 + 0.01;
  const H = tall ? Math.round(1920 * v.h / v.w) : 1080;
  const s = Math.min(v.w / 1920, v.h / H) * adj;
  const st = $('#stage');
  window.__stageH = H;
  st.style.height = H + 'px';
  st.style.transform = `scale(${s})`;
  st.style.left = (v.w - 1920 * s) / 2 + 'px';
  st.style.top = (v.h - H * s) / 2 + 'px';
}
addEventListener('resize', fit);
N.on('resize', () => setTimeout(fit, 50));
addEventListener('load', fit);
setTimeout(fit, 300);
setTimeout(fit, 1500);
fit();
window.__fit = fit;
boot();
addEventListener('pagehide', flush);
window.__app = app;
window.__C = C;
window.__look = (t) => { setting('theme', t); applyLook(); };
