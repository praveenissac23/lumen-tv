// Remote-control input: key normalisation, layer stack, spatial focus movement.
import { on as onNative } from './native.js';

const layers = [];            // [{root, onKey, name}]
export function pushLayer(layer) { layers.push(layer); }
export function popLayer(layer) { const i = layers.lastIndexOf(layer); if (i >= 0) layers.splice(i, 1); }
export function topLayer() { return layers[layers.length - 1]; }
export function clearLayers() { layers.length = 0; }

const KEYMAP = {
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
  Enter: 'ok', NumpadEnter: 'ok', ' ': 'ok',
  Escape: 'back', Backspace: 'back', BrowserBack: 'back', GoBack: 'back',
  ContextMenu: 'menu', F1: 'menu', MediaPlayPause: 'playpause', MediaPlay: 'play', MediaPause: 'pause',
  MediaRewind: 'rew', MediaFastForward: 'ffwd', MediaTrackNext: 'ffwd', MediaTrackPrevious: 'rew',
  ChannelUp: 'chup', ChannelDown: 'chdown', PageUp: 'chup', PageDown: 'chdown',
  BrowserSearch: 'search', F2: 'search', Info: 'info', F3: 'guide', Guide: 'guide',
  ColorF0Red: 'red', ColorF1Green: 'green', ColorF2Yellow: 'yellow', ColorF3Blue: 'blue',
};

let okDown = 0, okTimer = null, okHeld = false, lastMove = 0;

function dispatch(name, e) {
  for (let i = layers.length - 1; i >= 0; i--) {
    const L = layers[i];
    if (L.onKey && L.onKey(name, e) === true) return true;
    if (L.modal) break;
  }
  const L = topLayer();
  if (L && ['up', 'down', 'left', 'right'].includes(name)) return move(name, L.root);
  if (name === 'ok') { const a = document.activeElement; if (a && a.classList.contains('f')) { a.click(); return true; } }
  return false;
}

export function initInput() {
  document.addEventListener('keydown', (e) => {
    const inInput = e.target && (e.target.tagName === 'INPUT');
    let name = KEYMAP[e.key];
    if (!name && /^[0-9]$/.test(e.key)) name = 'd' + e.key;
    if (!name && e.keyCode === 4) name = 'back';
    // Computer keyboard: typing a letter anywhere starts a search
    if (!name && !inInput && window.__desktop && e.key && e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault(); dispatch('char:' + e.key, e); return;
    }
    if (!name) return;
    if (inInput) {
      // let typing work; Backspace edits, arrows leave the field vertically
      if (name === 'back' && e.key === 'Backspace' && e.target.value) return;
      if (name === 'left' || name === 'right' || /^d/.test(name)) return;
      if (name === 'ok') { e.preventDefault(); dispatch('submit', e); return; }
    }
    e.preventDefault();
    if (window.__desktop && ['up', 'down', 'left', 'right'].includes(name) && !document.querySelector('#overlays *') &&
        !onScreen(document.activeElement) && recoverFocus()) return;
    if (name === 'ok' && !inInput) {
      if (e.repeat) return;
      okDown = performance.now(); okHeld = false;
      clearTimeout(okTimer);
      okTimer = setTimeout(() => { okHeld = true; dispatch('hold', e); }, 650);
      return;
    }
    if (name === 'up' || name === 'down' || name === 'left' || name === 'right') {
      const t = performance.now();
      // Holding an arrow: move at a steady pace the animation can follow (about 9 steps a second)
      // instead of every repeat the remote fires, which piles up and looks stuck.
      if (e.repeat && t - lastMove < 105) return;
      lastMove = t; window.__lastNav = t;
    }
    dispatch(name, e);
  }, true);
  document.addEventListener('keyup', (e) => {
    if (KEYMAP[e.key] !== 'ok' || (e.target && e.target.tagName === 'INPUT')) return;
    clearTimeout(okTimer);
    if (!okHeld && okDown) dispatch('ok', e);
    okDown = 0;
  }, true);
  onNative('key', (d) => dispatch(d.name, null));
  if (window.__desktop) initDesktop();
  initTouch();
}

// ---------- tablets and phones: swipe to scroll, tap to open, long-press for options ----------
// A TV has no touchscreen, so none of this runs there. Dragging moves the same lists the Mac
// trackpad moves (rows sideways, pages and grids up and down) and keeps sliding after a flick.
export const touchDevice = () => {
  try { return matchMedia('(any-pointer: coarse)').matches; } catch { return false; }
};
function initTouch() {
  const mark = () => { if (!document.documentElement.classList.contains('touch')) { document.documentElement.classList.add('touch'); window.__touch = true; window.dispatchEvent(new Event('touchmode')); } };
  if (touchDevice()) mark();
  const stageScale = () => { const st = document.getElementById('stage'); const b = st && st.getBoundingClientRect(); return b && b.width ? b.width / 1920 : 1; };
  const scrollFrom = (target, axis, d) => {
    for (let n = target; n && n !== document.body; n = n.parentElement) {
      if (axis === 'y' && n._virt && n._virt.scrollPx(d)) return n;
      if (n.dataset && n.dataset.scroll === axis && scrollTrack(n, axis, d)) return n;
    }
    return null;
  };
  let T = null, glide = 0, eatClickUntil = 0;
  const stopGlide = () => { cancelAnimationFrame(glide); glide = 0; };
  document.addEventListener('touchstart', (e) => {
    mark();
    stopGlide();
    if (e.touches.length !== 1) { T = null; return; }
    const p = e.touches[0];
    const inPlayer = e.target.closest && e.target.closest('#player-ui') && !e.target.closest('.zap-panel');
    if (inPlayer) { T = null; return; }   // the player has its own gestures
    if (document.querySelector('#overlays .sheet-wrap') && !(e.target.closest && e.target.closest('#overlays'))) { T = null; return; }
    T = { x: p.clientX, y: p.clientY, lx: p.clientX, ly: p.clientY, t: performance.now(), lt: performance.now(), axis: null, v: 0, host: null, target: e.target, k: stageScale(), held: false };
    const f = e.target.closest && e.target.closest('.f');
    T.press = setTimeout(() => {
      if (!T || T.axis) return;
      T.held = true;
      if (f) { focus(f, { noScroll: true }); if (navigator.vibrate) try { navigator.vibrate(15); } catch { /* ignore */ } dispatch('hold', null); }
    }, 550);
  }, { passive: true, capture: true });
  document.addEventListener('touchmove', (e) => {
    if (!T) return;
    const p = e.touches[0];
    if (!T.axis) {
      const dx = p.clientX - T.x, dy = p.clientY - T.y;
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      T.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
      clearTimeout(T.press);
    }
    e.preventDefault();
    const now = performance.now();
    const step = (T.axis === 'x' ? T.lx - p.clientX : T.ly - p.clientY) / T.k;   // finger up/left = content moves on
    T.lx = p.clientX; T.ly = p.clientY;
    if (!step) return;
    const host = T.host ? (scrollFrom(T.host, T.axis, step) && T.host) : scrollFrom(T.target, T.axis, step);
    if (host && !T.host) T.host = host;
    const dt = Math.max(1, now - T.lt); T.lt = now;
    T.v = 0.8 * (step / dt) + 0.2 * T.v;
  }, { passive: false, capture: true });
  const end = (e) => {
    if (!T) return;
    clearTimeout(T.press);
    const t = T; T = null;
    if (t.axis) {
      eatClickUntil = performance.now() + 400;
      // keep sliding after a flick, slowing down
      let v = performance.now() - t.lt > 80 ? 0 : t.v, last = performance.now();
      if (t.host && Math.abs(v) > 0.15) {
        const run = (now) => {
          const dt = Math.min(40, now - last); last = now;
          v *= Math.pow(0.94, dt / 16);
          if (Math.abs(v) < 0.05 || !scrollFrom(t.host, t.axis, v * dt)) { glide = 0; return; }
          glide = requestAnimationFrame(run);
        };
        glide = requestAnimationFrame(run);
      }
      return;
    }
    if (t.held) { eatClickUntil = performance.now() + 400; if (e.cancelable) e.preventDefault(); return; }
    // a tap: put focus where the finger was, without moving the list, then let the click open it
    const f = t.target.closest && t.target.closest('.f');
    window.__pointerFocus = Date.now();
    if (f && f !== document.activeElement) focus(f, { noScroll: true });
  };
  document.addEventListener('touchend', end, { passive: false, capture: true });
  document.addEventListener('touchcancel', () => { if (T) clearTimeout(T.press); T = null; }, { capture: true });
  document.addEventListener('click', (e) => { if (performance.now() < eatClickUntil) { e.stopPropagation(); e.preventDefault(); } }, true);
  document.addEventListener('contextmenu', (e) => { if (window.__touch) e.preventDefault(); }, true);
}

// ---------- Mac / computer: real scrolling and pointer behaviour ----------
// The TV interface moves focus with the remote. On a computer the trackpad scrolls the
// content itself, hovering only highlights, and clicking selects.
function scrollTrack(n, axis, d) {
  const track = n.firstElementChild;
  if (!track) return false;
  const x = axis === 'x';
  const view = x ? n.clientWidth : n.clientHeight;
  const full = x ? Math.max(track.scrollWidth, track.offsetWidth) : Math.max(track.scrollHeight, track.offsetHeight);
  const max = Math.max(0, full - view);
  const cur = track._off || 0;
  const next = Math.max(-max, Math.min(0, cur - d));
  if (next === cur) return false;
  track._off = next;
  track.style.transition = 'none';
  track.style.transform = x ? `translate3d(${next}px,0,0)` : `translate3d(0,${next}px,0)`;
  clearTimeout(track._tt);
  track._tt = setTimeout(() => { track.style.transition = ''; }, 180);
  n.dispatchEvent(new CustomEvent('wheelscrolled', { bubbles: true, detail: { axis, off: next } }));
  return true;
}
function initDesktop() {
  document.addEventListener('wheel', (e) => {
    window.__lastWheel = Date.now();
    const k = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
    const dx = e.deltaX * k, dy = e.deltaY * k;
    const vertical = Math.abs(dy) >= Math.abs(dx);
    const d = vertical ? dy : dx;
    if (!d) return;
    e.preventDefault();
    if (document.querySelector('#overlays .sheet-wrap')) return;
    for (let n = e.target; n && n !== document.body; n = n.parentElement) {
      if (vertical && n._virt && n._virt.scrollPx(d)) return;
      const axis = n.dataset && n.dataset.scroll;
      if (axis === (vertical ? 'y' : 'x') && scrollTrack(n, axis, d)) return;
    }
  }, { passive: false, capture: true });
  // click puts keyboard focus where you clicked (hover only highlights, see .desktop .f:hover)
  document.addEventListener('mousedown', (e) => {
    const f = e.target.closest && e.target.closest('.f');
    window.__pointerFocus = Date.now();
    if (f && f !== document.activeElement) focus(f, { noScroll: true });
  }, true);
}

// Arrow keys after scrolling with the trackpad: start from what's on screen, not from an item scrolled away.
function onScreen(elm) {
  if (!elm || !elm.isConnected || elm === document.body) return false;
  const r = elm.getBoundingClientRect();
  return r.width > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
}
function recoverFocus() {
  const view = document.getElementById('view');
  if (!view) return false;
  const cx = innerWidth / 2, cy = innerHeight / 2;
  let best = null, bd = Infinity;
  for (const el of view.querySelectorAll('.f')) {
    const r = el.getBoundingClientRect();
    if (!r.width || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue;
    const dd = Math.hypot(r.left + r.width / 2 - cx, r.top + r.height / 2 - cy);
    if (dd < bd) { bd = dd; best = el; }
  }
  if (best) { focus(best, { noScroll: true }); return true; }
  return false;
}

export function sendKey(name) { return dispatch(name, null); }
// for the automated navigation checks
if (typeof window !== 'undefined') window.__nav = { focus: (e) => focus(e), send: (n) => dispatch(n, null) };

// ---------- focus ----------
export function focus(elm, { noScroll = false } = {}) {
  if (!elm) return;
  const prev = document.activeElement;
  elm.focus({ preventScroll: true });
  const g = elm.closest('[data-group]');
  if (g) g._last = elm;
  if (window.__warmImages && elm.parentElement && elm.parentElement.parentElement && elm.parentElement.parentElement.dataset.scroll === 'x') window.__warmImages(elm);
  if (elm.parentElement && elm.parentElement.parentElement && elm.parentElement.parentElement.dataset.scroll === 'x') elm.parentElement._last = elm;
  if (!noScroll) reveal(elm);
  if (prev !== elm) elm.dispatchEvent(new CustomEvent('focused', { bubbles: true }));
}

function visible(elm) {
  if (elm.disabled || elm.hidden) return false;
  const r = elm.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

export function focusables(root) {
  return Array.from(root.querySelectorAll('.f')).filter(visible);
}

export function focusFirst(root, sel) {
  const t = (sel && root.querySelector(sel)) || focusables(root)[0];
  if (t) focus(t);
  return t;
}

// Move focus in a direction using geometry, honouring group memory.
export function move(dir, root) {
  const cur = document.activeElement;
  if (!cur || !root.contains(cur) || !cur.classList.contains('f')) { focusFirst(root); return true; }
  let xRow = null;
  // Fast path: left/right inside a sideways row just steps to the neighbouring tile
  // (measuring every button on a busy screen for each key press is what makes a TV stick lag).
  if ((dir === 'left' || dir === 'right') && cur.parentElement && cur.parentElement.parentElement &&
      cur.parentElement.parentElement.dataset.scroll === 'x') {
    let n = dir === 'right' ? cur.nextElementSibling : cur.previousElementSibling;
    while (n && !(n.classList.contains('f') && !n.disabled && !n.hidden)) n = dir === 'right' ? n.nextElementSibling : n.previousElementSibling;
    if (n) { focus(n); return true; }
    // End of a row: stay put (never jump to a tile in another row).
    if (dir === 'right') { cur.dispatchEvent(new CustomEvent('edge', { bubbles: true, detail: dir })); return true; }
    xRow = cur.parentElement.parentElement;
  }
  // Fast path: up/down from a tile in a row goes to the row above/below (its last-used tile, else
  // the tile in the same column) without measuring the whole screen.
  if ((dir === 'up' || dir === 'down') && !xRow && cur.parentElement && cur.parentElement.parentElement &&
      cur.parentElement.parentElement.dataset.scroll === 'x') {
    const clip = cur.parentElement.parentElement;
    const host = clip.parentElement && clip.parentElement.closest('[data-scroll="y"]');
    if (host) {
      const rows = host.querySelectorAll('[data-scroll="x"]');
      let i = Array.prototype.indexOf.call(rows, clip);
      for (i += dir === 'down' ? 1 : -1; i >= 0 && i < rows.length; i += dir === 'down' ? 1 : -1) {
        const track = rows[i].firstElementChild;
        if (!track || !track.querySelector('.f')) continue;
        let t = track._last && track._last.isConnected && track._last.parentElement === track ? track._last : null;
        if (!t) {
          // the tile nearest the same spot on screen
          const ax0 = cur.getBoundingClientRect().left;
          let bestD = Infinity;
          for (const el of track.children) {
            if (!el.classList.contains('f')) continue;
            const d = Math.abs(el.getBoundingClientRect().left - ax0);
            if (d < bestD) { bestD = d; t = el; } else if (t) break;
          }
        }
        if (t) { focus(t); return true; }
      }
      if (dir === 'down') return true;   // last row: stay
    }
  }
  const scope = cur.closest('[data-trap]') || root;
  const a = cur.getBoundingClientRect();
  const ax = a.left + a.width / 2, ay = a.top + a.height / 2;
  // Gather candidates that lie in the direction of travel.
  // Up/down never leave a zone (e.g. from the screen into the navigation rail).
  const zone = cur.closest('[data-zone]');
  const cands = [];
  for (const el of focusables(scope)) {
    if (el === cur) continue;
    if ((dir === 'up' || dir === 'down') && el.closest('[data-zone]') !== zone) continue;
    // Left from the start of a row goes out of the rows (to the menu), not into another row.
    if (xRow && el.closest('[data-scroll="x"]')) continue;
    const b = el.getBoundingClientRect();
    const bx = b.left + b.width / 2, by = b.top + b.height / 2;
    let main, cross, beam;
    if (dir === 'right') { if (b.left < a.right - 4 && bx <= ax + 1) continue; main = b.left - a.right; beam = overlap(a.top, a.bottom, b.top, b.bottom); cross = beam ? 0 : Math.abs(by - ay); }
    else if (dir === 'left') { if (b.right > a.left + 4 && bx >= ax - 1) continue; main = a.left - b.right; beam = overlap(a.top, a.bottom, b.top, b.bottom); cross = beam ? 0 : Math.abs(by - ay); }
    else if (dir === 'down') { if (b.top < a.bottom - 4 && by <= ay + 1) continue; main = b.top - a.bottom; beam = overlap(a.left, a.right, b.left, b.right); cross = Math.abs(bx - ax); }
    else { if (b.bottom > a.top + 4 && by >= ay - 1) continue; main = a.top - b.bottom; beam = overlap(a.left, a.right, b.left, b.right); cross = Math.abs(bx - ax); }
    cands.push({ el, main: Math.max(0, main), cross, beam });
  }
  let best = null, bestScore = Infinity;
  if (dir === 'up' || dir === 'down') {
    // Vertical moves go to the nearest row first, then the closest item within it.
    // Things straight above/below come first; only if there are none, look sideways.
    const inBeam = cands.filter((c) => c.beam);
    const pool = inBeam.length ? inBeam : cands;
    const nearest = Math.min(Infinity, ...pool.map((c) => c.main));
    for (const c of pool) {
      if (c.main > nearest + 48) continue;
      const s = c.cross * (c.beam ? 0.3 : 1);
      if (s < bestScore) { bestScore = s; best = c.el; }
    }
  } else {
    // Horizontal moves stay in the row (beam) before jumping elsewhere.
    for (const c of cands) {
      const s = c.main + c.cross * 2.2 + (c.beam ? 0 : 100000);
      if (s < bestScore) { bestScore = s; best = c.el; }
    }
  }
  if (!best) {
    cur.dispatchEvent(new CustomEvent('edge', { bubbles: true, detail: dir }));
    return true;
  }
  // entering a remembered group
  const g = best.closest('[data-group]');
  if (g && g !== cur.closest('[data-group]') && g._last && g._last.isConnected && visible(g._last)) best = g._last;
  focus(best);
  return true;
}
const overlap = (a1, a2, b1, b2) => Math.min(a2, b2) - Math.max(a1, b1) > 8;

// Keep the focused element inside its scrolling ancestors.
// data-scroll="x" | "y" containers move their first child (the track, position:relative)
// with a transform. Layout offsets are used so in-flight animations don't skew the maths.
function offsetWithin(elm, track) {
  let x = 0, y = 0, n = elm;
  while (n && n !== track) { x += n.offsetLeft; y += n.offsetTop; n = n.offsetParent; }
  return { x, y };
}
export function reveal(elm) {
  let node = elm.parentElement;
  while (node && node !== document.body) {
    const axis = node.dataset && node.dataset.scroll;
    if (axis) {
      const track = node.firstElementChild;
      if (track && track.contains(elm)) {
        const pad = +(node.dataset.pad || 0);
        const off = track._off || 0;
        const o = offsetWithin(elm, track);
        const x = axis === 'x';
        const start = x ? o.x : o.y, size = x ? elm.offsetWidth : elm.offsetHeight;
        const W = x ? node.offsetWidth : node.offsetHeight;
        const full = x ? Math.max(track.scrollWidth, track.offsetWidth) : Math.max(track.scrollHeight, track.offsetHeight);
        let next = off;
        if (node.dataset.anchor === 'start') next = -(start - pad);
        else if (start + size > -off + W - pad) next = -(start + size - W + pad);
        else if (start < -off + pad) next = -(start - pad);
        next = Math.max(-Math.max(0, full - W), Math.min(0, next));
        if (next !== off) { track._off = next; track.style.transform = x ? `translate3d(${next}px,0,0)` : `translate3d(0,${next}px,0)`; }
      }
    }
    node = node.parentElement;
  }
}
export function resetScroll(node) {
  const track = node && node.firstElementChild;
  if (track) { track._off = 0; track.style.transform = ''; }
}
