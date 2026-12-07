// Home: master search bar, last-channel hero with live preview, content rows.
import { C, nowNext, itemsIn, progs, needsPin, catOf, vodInfo } from '../data.js';
import { S, continueList, isFav, setting, langRowsFor, homeSections, langPrefs } from '../store.js';
import { langById, langItems, newest, langCatList, catYear } from '../languages.js';
import { itemActions } from '../actions.js';
import { update, installUpdate } from '../updates.js';
import { esc, hhmm, now, minutesLeft, tint } from '../util.js';
import { focus, reveal } from '../nav.js';
import { icon, logo, poster, progressBar, stars, nowSlot, patchNowSlots, resolveArtwork, artworkImage, directImageUrl } from '../ui.js';
import { prefetchNow, hasProgs } from '../epg.js';
import { preview, stopPreview, playLive, playVod, playCatchup } from '../player.js';
import { movieUrl, episodeUrl, seriesInfo } from '../data.js';

import { ytPageUrl, trailerCandidates } from '../trailer.js';

// Rows can hold thousands of titles, but only a window of tiles around the focused one exists at a
// time (tiles are added ahead and dropped behind as you move), so Home costs the same however far
// you scroll. A spacer keeps every tile at its true position.
const WIN = 14;     // tiles kept on each side of the focused one
const EDGE = 6;     // re-window when focus comes this close to either end of what's there

// Trailer candidates for a film or series (provider link, else YouTube search; see trailer.js).
function trailerOf(kind, id, it) {
  const item = it || C.byId[kind].get(String(id)) || {};
  return trailerCandidates(kind + ':' + id, { known: item.yt, name: item.name || item.title || item.seriesName, year: item.year, kind,
    info: kind === 'movie' ? vodInfo(id) : null });
}


// Newest-first lists, sorted once per catalogue load (sorting 50,000 films on every visit is slow on a TV stick).
const sorted = new Map();
function newestAll(key, list) {
  const k = `${key}:${C.updatedAt}:${list.length}`;
  let v = sorted.get(k);
  if (!v) {
    v = list.slice().sort((a, b) => (b.added || 0) - (a.added || 0));
    for (const old of sorted.keys()) if (old.startsWith(key + ':')) sorted.delete(old);
    sorted.set(k, v);
  }
  return v;
}

export class HomeScreen {
  constructor(view, params, app) {
    this.app = app; this.view = view; this.params = params;
    this.render();
    this.bind();
  }

  heroChannel() {
    const id = S.recentLive[0] || S.favs.live[0];
    return (id && C.byId.live.get(id)) || C.live[0];
  }

  rows() {
    const rows = [];
    const cap = (list, n) => (n > 0 ? list.slice(0, n) : list);
    const ok = (kind) => (it) => !needsPin(kind, it.cat);
    for (const sec of homeSections()) {
      if (!sec.on) continue;
      const n = sec.n;
      if (sec.id === 'cont') {
        const cont = cap(continueList().filter((x) => !x.torrentItem), n || 20);
        if (cont.length) rows.push({ key: 'cont', title: 'Continue watching', kind: 'cont', items: cont });
      } else if (sec.id === 'recentLive') {
        const rch = cap(S.recentLive.map((id) => C.byId.live.get(id)).filter((c) => c && !needsPin('live', c.cat)), n);
        if (rch.length) rows.push({ key: 'recent', title: 'Recently watched channels', kind: 'live', items: rch, more: { screen: 'live', cat: '__recent' } });
      } else if (sec.id === 'recentVod') {
        const rv = cap((S.recentVod || []).filter((x) => !x.torrentItem), n);
        if (rv.length) rows.push({ key: 'rv', title: 'Recently watched films and series', kind: 'rv', items: rv });
      } else if (sec.id === 'favs') {
        const favs = cap(itemsIn('live', '__fav'), n);
        if (favs.length) rows.push({ key: 'fav', title: 'Favourite channels', kind: 'live', items: favs, more: { screen: 'live', cat: '__fav' } });
      } else if (sec.id === 'langs') {
        // the rows chosen for each language (Settings > Home and languages), newest first
        for (const id of S.myLangs) {
          const lang = langById(id);
          if (!lang) continue;
          const parts = langRowsFor(id);
          if (parts.includes('live')) {
            const ch = cap(langItems('live', id).filter(ok('live')), n);
            if (ch.length) rows.push({ key: 'll-' + id, title: `${lang.name} channels`, kind: 'live', items: ch, more: { screen: 'live', lang: id } });
          }
          if (parts.includes('films')) this.langVodRows(rows, 'movie', id, lang, n);
          if (parts.includes('series')) this.langVodRows(rows, 'series', id, lang, n);
        }
      } else if (sec.id === 'pins') {
        for (const pin of S.pins) {
          const cat = C.cats[pin.kind].find((c) => c.id === pin.cat);
          if (!cat || needsPin(pin.kind, pin.cat)) continue;
          const items = cap(pin.kind === 'live' ? itemsIn('live', pin.cat) : newestAll(`pin-${pin.kind}-${pin.cat}`, itemsIn(pin.kind, pin.cat)), n);
          if (items.length) rows.push({ key: `pin-${pin.kind}-${pin.cat}`, title: pin.kind === 'live' ? cat.name : `New in ${cat.name}`, kind: pin.kind, items, pinned: true,
            more: { screen: pin.kind === 'movie' ? 'movies' : pin.kind, cat: pin.cat } });
        }
      } else if (sec.id === 'newFilms') {
        const m = cap(newestAll('movies', C.movie.filter(ok('movie'))), n);
        if (m.length) rows.push({ key: 'movies', title: 'Recently added films', kind: 'movie', items: m, more: { screen: 'movies' } });
      } else if (sec.id === 'newSeries') {
        const m = cap(newestAll('series', C.series.filter(ok('series'))), n);
        if (m.length) rows.push({ key: 'series', title: 'Recently added series', kind: 'series', items: m, more: { screen: 'series' } });
      } else if (sec.id === 'sport') {
        const sports = C.cats.live.find((c) => /sport/i.test(c.name));
        if (sports && !needsPin('live', sports.id)) {
          const on = cap(itemsIn('live', sports.id), n);
          if (on.length) rows.push({ key: 'sport', title: 'Sport channels', kind: 'live', items: on, more: { screen: 'live', cat: sports.id } });
        }
      }
    }
    this.cuPool = [];
    return rows;
  }

  tilesHtml(r, a, b) {
    let h = '';
    for (let i = a; i < b; i++) h += this.tile(r.kind, r.items[i], i).replace('<button ', `<button data-ri="${i}" `);
    return h;
  }

  // Keep a window of tiles around index idx in this row (see WIN above).
  windowRow(rowEl, idx) {
    const r = this.rowData[+rowEl.dataset.row];
    if (!r) return;
    const n = r.items.length;
    if (!((idx - r.from < EDGE && r.from > 0) || (r.to - idx <= EDGE && r.to < n))) return;
    const track = rowEl.querySelector('.row-track'), pad = track.firstElementChild;
    if (!r.step) {
      const a = track.querySelector('[data-ri]'), b = a && a.nextElementSibling;
      if (!a || !b) return;
      r.step = b.offsetLeft - a.offsetLeft; r.gap = r.step - a.offsetWidth;
    }
    const from = Math.max(0, idx - WIN), to = Math.min(n, idx + WIN + 1);
    for (const t of [...track.querySelectorAll('[data-ri]')]) { const i = +t.dataset.ri; if ((i < from || i >= to) && t !== document.activeElement) t.remove(); }
    if (from < r.from) pad.insertAdjacentHTML('afterend', this.tilesHtml(r, from, Math.min(r.from, to)));
    if (to > r.to) track.insertAdjacentHTML('beforeend', this.tilesHtml(r, Math.max(r.to, from), to));
    r.from = from; r.to = to;
    pad.hidden = from === 0;
    pad.style.width = from ? (from * r.step - r.gap) + 'px' : '';
    patchNowSlots(rowEl);
  }

  tile(kind, it, i) {
    if (kind === 'live') {
      return `<button class="f tile ch-tile" data-k="live" data-id="${esc(it.id)}">
        <span class="ct-top">${logo(it, 'sm')}<span class="ct-num">${it.num}</span>${isFav('live', it.id) ? icon('heartFill', 'favmark') : ''}</span>
        <span class="ct-name">${esc(it.name)}</span>
        ${nowSlot(it, 'tile')}</button>`;
    }
    if (kind === 'cont') {
      // same poster size as the other rows (the whole picture, nothing cropped), with progress on it
      const left = it.dur > 0 ? `${Math.max(1, Math.round((it.dur - it.pos) / 60000))} min left` : `From ${Math.floor(it.pos / 60000)} min`;
      return `<button class="f tile poster-tile cont-tile" data-k="cont" data-i="${i}">
        ${poster({ name: it.title, img: it.poster })}${it.dur > 0 ? progressBar(it.pos / it.dur, 'over') : ''}
        <span class="pt-cap"><b>${esc(it.title)}</b><small>${esc(it.sub ? it.sub.replace(/^Season (\d+), episode (\d+)$/, 'S$1 E$2') + ' · ' : '')}${left}</small></span></button>`;
    }
    if (kind === 'cu') {
      return `<button class="f tile cu-tile" data-k="cu" data-i="${i}">
        <span class="ct-top">${logo(it.ch, 'sm')}<span class="ct-chname">${esc(it.ch.name)}</span></span>
        <span class="ct-name">${esc(it.t)}</span>
        <span class="ct-now">${hhmm(it.s)}–${hhmm(it.e)}</span>
        <span class="cu-badge">${icon('history')}Catch-up</span></button>`;
    }
    if (kind === 'rv') {
      return `<button class="f tile poster-tile" data-k="rv" data-i="${i}">
        ${poster({ name: it.title, img: it.poster })}<span class="pt-cap"><b>${esc(it.title)}</b><small>${esc(it.sub || (it.kind === 'movie' ? 'Film' : ''))}</small></span></button>`;
    }
    return `<button class="f tile poster-tile" data-k="${kind}" data-id="${esc(it.id)}">
      ${poster(it)}<span class="pt-cap"><b>${esc(it.name)}</b><small>${it.year || ''}${it.rating ? ' ' : ''}${stars(it.rating)}</small></span></button>`;
  }

  render() {
    const ch = this.heroChannel();
    this.hero = ch;
    this.rowData = this.rows();
    const hour = new Date().getHours();
    const greet = hour < 5 ? 'Good night' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
    const layout = this.layout = this.params.layout || setting('homeLayout') || 'rows';
    this.view.classList.toggle('home-compact', layout === 'compact');
    const bb = layout === 'billboard';
    this.view.classList.toggle('home-bb', bb);
    const topbar = `
        <header class="topbar">
          <div class="searchbar" data-group="top">
            <button class="f search-field" id="home-search">${icon('search')}<span>Search channels, films, series and what’s on</span></button>
            <button class="f mic-btn" id="home-mic" aria-label="Voice search">${icon('mic')}</button>
          </div>
          ${update.available ? `<button class="f update-pill" id="home-update">${icon('download')}<span>${update.ready ? 'Update ready' : 'Update available'}</span></button>` : ''}
          <div class="topbar-right"><span class="greet">${greet}</span><span class="clock" data-clock>${hhmm(now())}</span></div>
        </header>`;
    this.view.innerHTML = `
      ${bb ? `<section class="bb" id="bb"><div class="bb-bg" id="bb-bg"></div><div class="bb-video" id="hero-video"></div>${topbar}<div class="bb-body" id="bb-body"></div></section>` : ''}
      <div class="home-scroll${bb ? ' bb-rows' : ''}" data-scroll="y"><div class="home-track">
        ${bb ? '' : topbar}
        ${this.top(ch)}
        ${ch && layout === 'hero' ? `<section class="hero" data-group="hero">
          <div class="hero-video" id="hero-video"><div class="preview-msg" hidden></div></div>
          <div class="hero-info">
            <p class="hero-kicker">${S.recentLive[0] ? 'Pick up where you left off' : 'On now'}</p>
            <div class="hero-ch">${logo(ch, 'md')}<div><b>${esc(ch.name)}</b><small>Channel ${ch.num}</small></div></div>
            ${nowSlot(ch, 'hero')}
            <div class="hero-actions">
              <button class="f btn primary" id="hero-watch">${icon('play')}Watch now</button>
              <button class="f btn" id="hero-guide">${icon('guide')}TV guide</button>
              ${ch.arch ? `<button class="f btn" id="hero-over">${icon('history')}Start over</button>` : ''}
            </div>
          </div>
        </section>` : ''}
        ${this.rowData.map((r, ri) => `<section class="row row-${r.kind}" data-row="${ri}">
          <h2>${esc(r.title)}${r.pinned ? icon('pin', 'pinmark') : ''}<small>${r.items.length > 12 ? r.items.length.toLocaleString() : ''}</small><span class="row-hint" hidden>${icon('back')}Back: start of row, then menu</span></h2>
          <div class="row-clip" data-scroll="x" data-pad="40" data-anchor="start"><div class="row-track" data-group="row${ri}"><i class="row-pad" hidden></i>${this.tilesHtml(r, (r.from = 0), (r.to = Math.min(r.items.length, 2 * WIN + 2)))}</div></div></section>`).join('')}
        ${!this.rowData.length ? `<section class="empty"><h2>Add a playlist to get started</h2><p>Open Settings and add your Xtream login or M3U link.</p></section>` : ''}
      </div></div>`;
  }

  bind() {
    const v = this.view;
    v.querySelector('#home-search').onclick = () => this.app.go('search', { keyboard: true });
    v.querySelector('#home-mic').onclick = () => this.app.openVoice();
    const up = v.querySelector('#home-update'); if (up) up.onclick = () => installUpdate();
    // a new build: the button is added where it belongs, without redrawing Home (focus stays put)
    this.onUpd = () => {
      const b = this.view.querySelector('#home-update');
      if (b) { b.lastChild.textContent = update.ready ? 'Update ready' : 'Update available'; return; }
      const host = this.view.querySelector('.topbar');
      if (!host) return;
      const nb = document.createElement('button');
      nb.className = 'f update-pill'; nb.id = 'home-update';
      nb.innerHTML = `${icon('download')}<span>${update.ready ? 'Update ready' : 'Update available'}</span>`;
      nb.onclick = () => installUpdate();
      host.insertBefore(nb, host.querySelector('.topbar-right'));
    };
    document.addEventListener('update-available', this.onUpd);
    const w = v.querySelector('#hero-watch'); if (w) w.onclick = () => this.watch(this.hero);
    v.querySelectorAll('.shortcut').forEach((b) => { b.onclick = () => (b.dataset.go === 'search' ? this.app.go('search', {}) : this.app.go(b.dataset.go, {})); });
    const sp = v.querySelector('#spot-play');
    if (sp) sp.onclick = () => {
      const c = this.rowData.find((r) => r.kind === 'cont');
      if (sp.dataset.k === 'cont' && c) this.open('cont', null, c.items[0], c); else if (this.hero) this.watch(this.hero);
    };
    this.onProg = () => this.redrawWhenStill(1200);
    document.addEventListener('progress-changed', this.onProg);
    const g = v.querySelector('#hero-guide'); if (g) g.onclick = () => this.app.go('guide', { ch: this.hero.id });
    const o = v.querySelector('#hero-over'); if (o) o.onclick = () => { const nn = nowNext(this.hero); if (nn && nn.now) playCatchup(this.hero, nn.now, C.live, () => this.app.reload()); else this.watch(this.hero); };
    prefetchNow(this.rowData.flatMap((r) => (r.kind === 'live' ? r.items.slice(0, 12) : [])));
    v.addEventListener('click', (e) => {
      const t = e.target.closest('.tile');
      if (!t) return;
      const row = this.rowData[+t.closest('[data-row]').dataset.row];
      if (t.dataset.k === 'more') { const m = row.more; this.app.go(m.screen, { lang: m.lang, cat: m.cat }); return; }
      this.open(t.dataset.k, t.dataset.id, t.dataset.i != null ? row.items[+t.dataset.i] : null, row);
    });
    v.addEventListener('focused', (e) => {
      // rows are endless: add the next tiles when focus gets near the last one shown
      const tile = e.target.closest('.tile');
      const rowEl = tile && tile.closest('[data-row]');
      if (rowEl && tile.dataset.k !== 'more') {
        const r = this.rowData[+rowEl.dataset.row];
        const idx = +tile.dataset.ri || 0;
        // once you're a few tiles in, show how to get back
        const hint = rowEl.querySelector('.row-hint');
        if (hint) hint.hidden = idx < 5;
        for (const h of v.querySelectorAll('.row-hint')) if (h !== hint) h.hidden = true;
        if (r) this.windowRow(rowEl, idx);
      }
      if (this.layout === 'billboard') this.bbFocus(tile, rowEl);
      // clicking with the mouse shouldn't move the page
      if (window.__pointerFocus && Date.now() - window.__pointerFocus < 400) return;
      // focusing the hero region keeps the page at the top; rows scroll the page
      const inHero = e.target.closest('.hero, .topbar');
      const scroller = v.querySelector('.home-scroll');
      const tr = scroller.firstElementChild;
      if (inHero) {
        if (tr._off) { tr._off = 0; tr.style.transform = ''; clearTimeout(this.previewTimer); this.previewTimer = setTimeout(() => this.startPreview(), 350); }
      } else {
        const sec = e.target.closest('.row');
        if (sec) {
          // first row sits under the hero; later rows scroll to just below the top edge
          // (with the billboard every row slides up to the same line, like a shelf)
          const y = this.layout === 'billboard' ? sec.offsetTop - 18 : sec.dataset.row === '0' ? 0 : Math.max(0, sec.offsetTop - 64);
          if (this.layout !== 'billboard') {
            if (y && !tr._off) { clearTimeout(this.previewTimer); stopPreview(); }
            if (!y && tr._off) { clearTimeout(this.previewTimer); this.previewTimer = setTimeout(() => this.startPreview(), 350); }
          }
          tr._off = -y; tr.style.transform = y ? `translate3d(0,${-y}px,0)` : '';
        }
      }
    });
    // Trackpad (Mac): rows keep loading while you scroll them; the hero preview pauses when scrolled away
    v.addEventListener('wheelscrolled', (e) => {
      if (e.detail.axis === 'x') {
        const rowEl = e.target.closest('[data-row]');
        const track = e.target.firstElementChild;
        const r = rowEl && this.rowData[+rowEl.dataset.row];
        if (r && r.step) this.windowRow(rowEl, Math.round((-e.detail.off + e.target.clientWidth / 2) / r.step));
        return;
      }
      clearTimeout(this.previewTimer);
      if (e.detail.off < -200) stopPreview();
      else this.previewTimer = setTimeout(() => { const tr = v.querySelector('.home-track'); if (!tr._off || tr._off > -200) this.startPreview(); }, 400);
    });
    // live preview in the hero
    if (this.layout === 'hero') this.previewTimer = setTimeout(() => this.startPreview(), 500);
    if (this.layout === 'billboard') this.bbShow(null);
    // a preview that won't play: put the picture back
    this.onPvFail = () => { if (this.bbPreviewing) { this.bbPreviewing = false; stopPreview(); this.view.classList.remove('bb-live'); } };
    document.addEventListener('preview-failed', this.onPvFail);
    this.onPvReady = () => { if (this.bbPreviewing) this.view.classList.add('bb-live'); };
    document.addEventListener('preview-ready', this.onPvReady);
    this.onYt = (e) => {
      const m = e.data;
      if (!m || !m.yt || !this.ytWant) return;
      // shown a moment after it starts, once the player's start-up overlay has gone
      if (m.ev === 'playing' && m.id === this.ytWant.id && this.bbKey === this.ytWant.key) {
        const w = this.ytWant;
        clearTimeout(this.ytShowT);
        this.ytShowT = setTimeout(() => { if (this.ytWant === w) this.view.classList.add('bb-trailer'); }, 700);   // a moment for the first frames
      }
      if (m.ev === 'ended' && m.id === this.ytWant.id) this.view.classList.remove('bb-trailer');
      // this one can't play outside YouTube: the next candidate
      if (m.ev === 'error' && m.id === this.ytWant.id) {
        const w = this.ytWant;
        this.view.classList.remove('bb-trailer');
        if (++w.n < w.list.length) { w.id = w.list[w.n]; const f = this.view.querySelector('#bb-yt'); if (f && f.contentWindow) f.contentWindow.postMessage({ cmd: 'play', id: w.id, start: 0 }, '*'); }
      }
    };
    window.addEventListener('message', this.onYt);
    // something else starts playing (a film here, or VLC/MX), or the app is put away: the trailer stops
    // VLC/MX opening or the app going into the background: the trailer player is removed outright,
    // not just told to stop, so nothing in it can keep sounding behind the other player
    this.onMediaStart = (e) => {
      if (!(e.type === 'app-hidden' || (e.detail && e.detail.full))) return;
      clearTimeout(this.bbPrevTimer); clearTimeout(this.bbTimer); this.ytStop(true);
      if (e.type === 'app-hidden' || (e.detail && e.detail.external)) { const f = this.view.querySelector('#bb-yt'); if (f) { f.src = 'about:blank'; f.remove(); } this.bbKey = '~'; }
    };
    document.addEventListener('media-start', this.onMediaStart);
    document.addEventListener('app-hidden', this.onMediaStart);
    if (this.layout === 'billboard' && setting('preview') && setting('autoPreview') !== false) this.ytFrame();   // warm up the player now
  }

  // A language's films or series: only the categories chosen in Settings > Languages,
  // newest year first (2026, 2025, 2024 …), as one row or one row per category.
  langVodRows(rows, kind, id, lang, n) {
    const pr = langPrefs(id);
    const picked = kind === 'movie' ? pr.movieCats : pr.seriesCats;
    const ok = (it) => !needsPin(kind, it.cat);
    const cap = (list) => (n > 0 ? list.slice(0, n) : list);
    const word = kind === 'movie' ? 'films' : 'series';
    const screen = kind === 'movie' ? 'movies' : 'series';
    // Chosen categories that still exist, plus any newer-year category of the language that has
    // appeared since (choosing 2025 and 2024 last year should bring in 2026 when it arrives).
    let cats = langCatList(kind, id);
    if (picked) {
      const still = C.cats[kind].filter((c) => picked.includes(c.id));
      if (still.length) {
        const top = Math.max(0, ...still.map((c) => catYear(c.name)));
        const newer = top ? cats.filter((c) => !picked.includes(c.id) && catYear(c.name) > top) : [];
        cats = [...newer, ...still].map((c, i) => ({ c, i, y: catYear(c.name) })).sort((a, b) => (b.y - a.y) || (a.i - b.i)).map((x) => x.c);
      }
    }
    cats = cats.filter((c) => !needsPin(kind, c.id));
    const inCat = (c) => newestAll(`c-${kind}-${c.id}`, itemsIn(kind, c.id).filter(ok));
    if (pr.split) {
      for (const c of cats) {
        const items = cap(inCat(c));
        if (items.length) rows.push({ key: `lc-${kind}-${c.id}`, title: c.name, kind, items, more: { screen, cat: c.id } });
      }
      return;
    }
    let items;
    if (pr.order === 'year') {
      const seen = new Set();
      items = [];
      for (const c of cats) for (const it of inCat(c)) if (!seen.has(it.id)) { seen.add(it.id); items.push(it); }
      // titles tagged with the language in other categories come after (only when all categories are used)
      if (!picked) for (const it of newestAll(`lt-${kind}-${id}`, langItems(kind, id).filter(ok))) if (!seen.has(it.id)) { seen.add(it.id); items.push(it); }
    } else {
      const ids = new Set(cats.map((c) => c.id));
      items = newestAll(`la-${kind}-${id}-${picked ? picked.join('.') : 'all'}`, (picked ? C[kind].filter((it) => ids.has(it.cat)) : langItems(kind, id)).filter(ok));
    }
    items = cap(items);
    if (items.length) rows.push({ key: `l${kind[0]}-${id}`, title: `${lang.name} ${word}`, kind, items, more: { screen, lang: id } });
  }

  // The area under the search bar, depending on Settings > Home and languages > Home screen style.
  top(ch) {
    const L = this.layout;
    if (L === 'shortcuts') {
      const items = [['live', 'live', 'Live TV'], ['guide', 'guide', 'TV guide'], ['movies', 'film', 'Films'], ['series', 'series', 'Series'], ['favourites', 'heart', 'Favourites'], ['search', 'search', 'Search']];
      return `<section class="shortcuts" data-group="sc">${items.map(([go, ic, l]) => `<button class="f shortcut" data-go="${go}">${icon(ic)}<span>${l}</span></button>`).join('')}</section>`;
    }
    if (L === 'spotlight') {
      const c = this.rowData.find((r) => r.kind === 'cont');
      const it = c && c.items[0];
      if (it) {
        return `<section class="spotlight" data-group="spot"><button class="f spot-card" id="spot-play" data-k="cont">
          ${poster({ name: it.title, img: it.poster }, true)}
          <span class="spot-info"><small>Continue watching</small><b>${esc(it.title)}</b><span>${esc(it.sub || '')}</span>
          ${it.dur > 0 ? progressBar(it.pos / it.dur) : ''}<em>${icon('play')}Resume</em></span></button></section>`;
      }
      if (ch) {
        return `<section class="spotlight" data-group="spot"><button class="f spot-card live" id="spot-play" data-k="live">
          <span class="spot-logo">${logo(ch, 'lg')}</span>
          <span class="spot-info"><small>Your last channel</small><b>${esc(ch.name)}</b>${nowSlot(ch, 'best')}<em>${icon('play')}Watch</em></span></button></section>`;
      }
    }
    return '';
  }


  // ---------- billboard: the top of the screen shows whatever is focused ----------
  bbFocus(tile, rowEl) {
    clearTimeout(this.bbTimer);
    const key = tile ? `${tile.dataset.k}|${tile.dataset.id || tile.dataset.i}|${rowEl && rowEl.dataset.row}` : '';
    if (key === this.bbKey) return;
    // moving on: whatever plays up there stops at once (cheap), but the banner itself is only
    // redrawn once the remote has been still for a moment, so moving never waits for it
    clearTimeout(this.bbPrevTimer); clearTimeout(this.bbInfoTimer);
    this.ytStop();
    if (this.bbPreviewing) { stopPreview(); this.bbPreviewing = false; this.view.classList.remove('bb-live'); }
    this.bbKey = '~';
    const settle = () => {
      const idle = performance.now() - (window.__lastNav || 0);
      if (idle < 260) { this.bbTimer = setTimeout(settle, 270 - idle); return; }
      this.bbShow(tile, rowEl, key);
    };
    this.bbTimer = setTimeout(settle, tile ? 140 : 0);
  }

  bbItem(tile, rowEl) {
    if (!tile) {
      const first = this.rowData[0];
      if (first && first.items[0]) return { kind: first.kind, it: first.items[0], row: first };
      return this.hero ? { kind: 'live', it: this.hero } : null;
    }
    const row = this.rowData[+rowEl.dataset.row];
    const k = tile.dataset.k;
    if (k === 'more') return { kind: 'more', row };
    if (k === 'live' || k === 'movie' || k === 'series') return { kind: k, it: C.byId[k].get(tile.dataset.id), row };
    return { kind: k, it: row.items[+tile.dataset.i], row };
  }

  bbShow(tile, rowEl, key = '') {
    const box = this.view.querySelector('#bb-body'), bg = this.view.querySelector('#bb-bg');
    if (!box) return;
    this.bbKey = key;
    clearTimeout(this.bbPrevTimer); clearTimeout(this.bbInfoTimer);
    if (this.bbPreviewing) { stopPreview(); this.bbPreviewing = false; this.view.classList.remove('bb-live'); }
    this.ytStop();
    const x = this.bbItem(tile, rowEl);
    if (!x || (!x.it && x.kind !== 'more')) { box.innerHTML = ''; bg.innerHTML = ''; return; }
    const { kind, it, row } = x;
    let kicker = '', title = '', meta = '', extra = '', img = '', art = '';
    if (kind === 'live') {
      const nn = nowNext(it), cur = nn && nn.now, nxt = nn && nn.next;
      kicker = `<span class="bb-live-dot"></span>Live · Channel ${it.num}`;
      title = esc(it.name);
      meta = cur ? `<b>${esc(cur.t)}</b>` : '<span class="muted">No guide information</span>';
      extra = cur ? `<div class="bb-time"><span>${hhmm(cur.s)}</span>${progressBar(cur.pct)}<span>${hhmm(cur.e)}</span></div>${nxt ? `<p class="bb-next">Next ${hhmm(nxt.s)} · ${esc(nxt.t)}</p>` : ''}` : '';
      const t = tint(it.name);
      art = `<span class="bb-glow" style="--la:${t.a};--lb:${t.b}"></span><span class="bb-logo">${logo(it, 'lg')}</span>`;
    } else if (kind === 'cu') {
      kicker = `${icon('history')}Catch-up · ${esc(it.ch.name)}`;
      title = esc(it.t);
      meta = `${hhmm(it.s)}–${hhmm(it.e)}`;
      art = `<span class="bb-logo">${logo(it.ch, 'lg')}</span>`;
    } else if (kind === 'more') {
      kicker = 'See all';
      title = esc(row.title);
      meta = `${row.items.length.toLocaleString()} titles`;
    } else {
      const vod = kind === 'cont' || kind === 'rv';
      const name = vod ? it.title : it.name;
      img = vod ? it.poster : it.img;
      const cat = !vod && catOf(kind, it.cat);
      kicker = kind === 'cont' ? 'Continue watching' : kind === 'rv' ? 'Watched recently' : `${kind === 'movie' ? 'Film' : 'Series'}${cat ? ' · ' + esc(cat.name) : ''}`;
      title = esc(name);
      const bits = [];
      if (it.year) bits.push(`<span>${it.year}</span>`);
      if (it.rating) bits.push(`<span class="bb-rate">${icon('starFill')}${(+it.rating).toFixed(1)}</span>`);
      if (it.genre) bits.push(`<span>${esc(String(it.genre).split(/[,/]/).slice(0, 2).join(' · '))}</span>`);
      if (vod && it.sub) bits.push(`<span>${esc(it.sub)}</span>`);
      meta = bits.join('<i class="bb-dot"></i>');
      if (kind === 'cont' && it.dur > 0) extra = `<div class="bb-time">${progressBar(it.pos / it.dur)}<span>${Math.max(1, Math.round((it.dur - it.pos) / 60000))} min left</span></div>`;
      extra += `<p class="bb-plot" id="bb-plot">${esc(it.plot || '')}</p>`;
      art = img ? artworkImage(img, 64, 'bb-blur') + artworkImage(img, 320, 'bb-poster') : '';
    }
    box.innerHTML = `<div class="bb-in"><p class="bb-kicker">${kicker}</p><h1 class="bb-title${title.length > 28 ? ' long' : ''}">${title}</h1><div class="bb-meta">${meta}</div>${extra}</div>`;
    bg.innerHTML = art ? `<div class="bb-art${img ? ' has-img' : ''}">${art}</div>` : '';
    // films: fetch the synopsis and the wide picture once you stay on one, then play it (like Netflix)
    if (kind === 'movie' && it) {
      this.bbInfoTimer = setTimeout(() => {
        vodInfo(it.id).then((inf) => {
          if (!inf || this.bbKey !== key) return;
          const p = this.view.querySelector('#bb-plot'); if (p && inf.plot && !it.plot) p.textContent = inf.plot;
          if (inf.backdrop) {
            const a = this.view.querySelector('#bb-bg .bb-art');
            if (a) { const im = new Image(); im.className = 'bb-wide'; im.alt = ''; im.dataset.original = directImageUrl(inf.backdrop, 960); im.onerror = () => window.__lumenImageError(im); im.onload = () => { if (this.bbKey === key) { a.appendChild(im); a.classList.add('wide'); } }; resolveArtwork(inf.backdrop, 960).then(src => { if (a.isConnected && this.bbKey === key) im.src = src; }); }
          }
        }).catch(() => {});
      }, 450);
    }
    const auto = setting('preview') && setting('autoPreview') !== false;
    const playIn = (fn) => {
      this.bbPrevTimer = setTimeout(async () => {
        if (this.bbKey !== key || !this.app.current() || this.app.current().ctl !== this) return;
        const vb = this.view.querySelector('#hero-video');
        const r = vb && rectOf(vb);
        if (!r) return;
        try { if (await fn(r) === false || this.bbKey !== key) return; } catch (e) { return; }
        // the picture stays until the video actually shows, so there's never a black gap
        this.bbPreviewing = true;
      }, 450);
    };
    // films and series: the trailer from YouTube (nothing plays if there isn't one)
    if (auto && (kind === 'movie' || kind === 'series' || kind === 'cont' || kind === 'rv') && it) {
      const k = kind === 'cont' || kind === 'rv' ? (String(it.key || '').startsWith('movie:') || it.kind === 'movie' ? 'movie' : 'series') : kind;
      const id = kind === 'cont' || kind === 'rv' ? (k === 'movie' ? String(it.key || '').replace(/^movie:/, '') || it.id : it.seriesId) : it.id;
      if (id && !needsPin(k, it.cat)) {
        trailerOf(k, id, kind === 'movie' || kind === 'series' ? it : null).then((list) => {
          if (!list || !list.length || this.bbKey !== key) return;
          // a short wait so passing over tiles doesn't start trailers; the player itself is already warm
          this.bbPrevTimer = setTimeout(() => { if (this.bbKey === key) this.ytPlay(list, key); }, 250);
        });
        // look up the next tiles' trailers too, so they're ready when you get there
        if (tile && rowEl && (kind === 'movie' || kind === 'series')) {
          let n = tile.nextElementSibling;
          for (let j = 0; j < 1 && n; j++, n = n.nextElementSibling) if (n.dataset.id && n.dataset.k === kind) trailerOf(kind, n.dataset.id);
        }
      }
    }
    // channels: after a moment, the live picture plays up there
    if (auto && kind === 'live' && it && !needsPin('live', it.cat)) playIn(async (r) => { preview(it, r); return true; });
  }

  // ---------- trailer frame (YouTube's own player, kept loaded) ----------
  ytFrame() {
    let f = this.view.querySelector('#bb-yt');
    if (f || !this.view.querySelector('#bb')) return f;
    f = document.createElement('iframe');
    f.id = 'bb-yt'; f.className = 'bb-yt';
    f.setAttribute('allow', 'autoplay; encrypted-media');
    f.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
    f.tabIndex = -1;
    // Android loads the app from a file, which YouTube won't play under; give it a web address
    f.src = ytPageUrl();
    this.view.querySelector('#bb').insertBefore(f, this.view.querySelector('#bb .topbar'));
    return f;
  }
  ytPlay(list, key) {
    // never start a trailer under a film, or while the app is in the background
    if (document.hidden || document.body.classList.contains('playing') || this.app.current()?.ctl !== this) return;
    const f = this.ytFrame();
    if (!f || !f.contentWindow) return;
    this.ytWant = { id: list[0], list, n: 0, key };
    f.contentWindow.postMessage({ cmd: 'play', id: list[0], start: 0 }, '*');
  }
  ytStop(always = false) {
    if (!this.ytWant && !always) return;
    this.ytWant = null;
    this.view.classList.remove('bb-trailer');
    const f = this.view.querySelector('#bb-yt');
    if (f && f.contentWindow) f.contentWindow.postMessage({ cmd: 'stop' }, '*');
  }

  startPreview() {
    const box = this.view.querySelector('#hero-video');
    if (!box || !this.hero || needsPin('live', this.hero.cat)) return;
    const r = rectOf(box);
    if (r) preview(this.hero, r);
  }

  async watch(ch) {
    if (!(await this.app.ensureUnlocked('live', ch.cat))) return;
    playLive(ch, C.live, () => this.app.reload());
  }

  async open(kind, id, data, row) {
    if ((kind === 'cont' || kind === 'rv') && data.torrentItem) {
      return; // Resolve a fresh Debrid URL; saved playback links may have expired.
    }
    if (kind === 'live') {
      const ch = C.byId.live.get(id);
      if (!(await this.app.ensureUnlocked('live', ch.cat))) return;
      playLive(ch, row.items, () => this.app.reload());
    } else if (kind === 'cont') {
      const url = data.key.startsWith('movie:') ? movieUrl({ id: data.key.slice(6), ext: data.ext, url: data.url }) : episodeUrl({ id: data.key.slice(3), ext: data.ext, url: data.url });
      playVod({ ...data, url }, data.key, () => this.app.reload());
    } else if (kind === 'rv') {
      if (data.seriesId) this.app.go('detail', { kind: 'series', id: data.seriesId });
      else this.app.go('detail', { kind: 'movie', id: data.id });
    } else if (kind === 'cu') {
      playCatchup(data.ch, data, C.live, () => this.app.reload());
    } else {
      this.app.go('detail', { kind, id });
    }
  }

  onKey(k, e) {
    // Back in a row scrolled along: straight to the row's first tile (it may not be built yet)
    if (k === 'back') {
      const t = document.activeElement && document.activeElement.closest('.tile[data-ri]');
      if (!t || +t.dataset.ri === 0) return false;
      const rowEl = t.closest('[data-row]');
      const r = this.rowData[+rowEl.dataset.row];
      const track = rowEl.querySelector('.row-track');
      if (r.from > 0) {
        for (const x of [...track.querySelectorAll('[data-ri]')]) x.remove();
        track.insertAdjacentHTML('beforeend', this.tilesHtml(r, 0, Math.min(r.items.length, 2 * WIN + 2)));
        r.from = 0; r.to = Math.min(r.items.length, 2 * WIN + 2);
        const pad = track.firstElementChild; pad.hidden = true; pad.style.width = '';
      }
      const first = track.querySelector('[data-ri="0"]');
      if (first) { focus(first); return true; }
      return false;
    }
    if (k !== 'hold') return false;   // ≡ Menu stays search everywhere; hold OK opens a tile's options
    const t = document.activeElement && document.activeElement.closest('.tile');
    if (!t || t.dataset.k === 'more') return false;
    const row = this.rowData[+t.closest('[data-row]').dataset.row];
    const kind = t.dataset.k;
    if (kind === 'live' || kind === 'movie' || kind === 'series') {
      const item = C.byId[kind].get(t.dataset.id);
      itemActions(kind, item, this.app, { list: row.items, row }).then((changed) => { if (changed) this.app.reload(); });
      return true;
    }
    if (kind === 'cont') {
      const d = row.items[+t.dataset.i];
      if (d.torrentItem) return true;
      itemActions(d.key.startsWith('movie:') ? 'movie' : 'episode', d, this.app, { resumeKey: d.key }).then((c) => { if (c) this.app.reload(); });
      return true;
    }
    return false;
  }

  focus() {
    const r = this.params.restore;
    if (r && r.row != null) {
      const rowEl = this.view.querySelector(`[data-row="${r.row}"]`);
      if (rowEl) {
        const row = this.rowData[+r.row];
        if (row && r.ri >= row.to) {   // further along than the first window: build the window there first
          const track = rowEl.querySelector('.row-track');
          for (const t of [...track.querySelectorAll('[data-ri]')]) t.remove();
          row.from = row.to = Math.min(r.ri, row.items.length);
          const a = Math.max(0, r.ri - WIN), b = Math.min(row.items.length, r.ri + WIN + 1);
          track.insertAdjacentHTML('beforeend', this.tilesHtml(row, a, b)); row.from = a; row.to = b;
          const t0 = track.querySelector('[data-ri]'), t1 = t0 && t0.nextElementSibling;
          if (t0 && t1) { row.step = t1.offsetLeft - t0.offsetLeft; row.gap = row.step - t0.offsetWidth; }
          const pad = track.firstElementChild; pad.hidden = !a; pad.style.width = a && row.step ? (a * row.step - row.gap) + 'px' : '';
        }
        const t = rowEl.querySelector(`[data-ri="${r.ri}"]`);
        if (t) { focus(t); return; }
      }
    }
    if (r && r.sel) {
      const t = this.view.querySelector(r.sel);
      if (t) { focus(t); return; }
    }
    focus((this.layout === 'billboard' && this.view.querySelector('.tile')) || this.view.querySelector('#spot-play') || this.view.querySelector('#hero-watch') || this.view.querySelector('.shortcut') || this.view.querySelector('.tile') || this.view.querySelector('#home-search'));
  }

  save() {
    const a = document.activeElement;
    if (!a || !this.view.contains(a)) return null;
    if (a.id) return { sel: '#' + a.id };
    const row = a.closest('[data-row]');
    if (row && a.dataset.ri != null) return { row: row.dataset.row, ri: +a.dataset.ri };
    return null;
  }

  // Guide answers arrived: refresh the now/next text in place; add the catch-up row once its data is in.
  onEpg() {
    patchNowSlots(this.view);
    if (!this.view.querySelector('.row-cu') && this.cuPool && this.cuPool.length && this.cuPool.every(hasProgs) && !this.cuTried) {
      this.cuTried = true;
      if (this.rows().some((r) => r.kind === 'cu')) this.redrawWhenStill(4000);
    }
  }

  // Redraw Home only once the remote has been still for a moment, never under a moving finger
  // (a redraw while you're moving makes the focus jump back).
  redrawWhenStill(still) {
    clearTimeout(this.redrawT);
    const tick = () => {
      if (!this.app.current() || this.app.current().ctl !== this) return;
      const idle = performance.now() - (window.__lastNav || 0);
      if (idle < still || document.body.classList.contains('playing') || document.querySelector('#overlays *')) { this.redrawT = setTimeout(tick, Math.max(300, still - idle)); return; }
      this.app.reload();
    };
    tick();
  }

  destroy() {
    clearTimeout(this.bbTimer); clearTimeout(this.bbPrevTimer); clearTimeout(this.bbInfoTimer); document.removeEventListener('preview-failed', this.onPvFail); document.removeEventListener('preview-ready', this.onPvReady); window.removeEventListener('message', this.onYt); this.ytStop(true); document.removeEventListener('media-start', this.onMediaStart); document.removeEventListener('app-hidden', this.onMediaStart);
    document.removeEventListener('progress-changed', this.onProg); clearTimeout(this.redrawT); clearTimeout(this.previewTimer); stopPreview(); document.removeEventListener('update-available', this.onUpd); }
}

// rect of an element in stage coordinates
export function rectOf(node) {
  const stage = document.getElementById('stage');
  const s = stage.getBoundingClientRect();
  const r = node.getBoundingClientRect();
  const k = s.width / 1920;
  if (!r.width) return null;
  return { x: Math.round((r.left - s.left) / k), y: Math.round((r.top - s.top) / k), w: Math.round(r.width / k), h: Math.round(r.height / k) };
}
