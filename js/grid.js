// Virtual media grid. Only the tiles on screen exist in the DOM; items arrive in
// pages from the source; images load lazily from the archive with a small
// concurrency cap; anything that fails is hidden and reported.
import { h, candidates, tsDate, fileName } from './util.js';

const PAGE = 200;
const MAX_SPACER = 12_000_000;       // stay well under browser max element height
const IN_FLIGHT = 14;                // concurrent media requests to the archive

export class VirtualGrid {
  constructor(root, { source, filter = {}, onOpen, onStats, design }) {
    this.root = root; this.source = source; this.onOpen = onOpen; this.onStats = onStats;
    this.design = design || { layout: 'mosaic', density: 180, gap: 3, captions: false, live: false };
    this.scroller = h('div', { class: 'vg-scroller', tabindex: '0' });
    this.spacer = h('div', { class: 'vg-spacer' });
    this.stage = h('div', { class: 'vg-stage' });
    this.scroller.append(this.stage, this.spacer);
    root.append(this.scroller);
    this.tiles = new Map(); this.free = [];
    this.pages = new Map(); this.pending = new Map(); this.pageQueue = [];
    this.hidden = [];                 // sorted server offsets hidden locally (broken)
    this.failIds = []; this.okIds = [];
    this.loadQueue = new Set(); this.inflight = 0;
    this.stats = { loaded: 0, failed: 0, rescued: 0, pagesFetched: 0, pageMs: 0 };
    this.lastScroll = 0; this.velocity = 0;
    this.outcomes = []; this.offline = false;   // detects "the archive isn't answering this browser"

    this.scroller.addEventListener('scroll', () => this._onScroll(), { passive: true });
    this.ro = new ResizeObserver(() => { this._measure(); this.render(); });
    this.ro.observe(this.scroller);
    this.reportTimer = setInterval(() => this._flushReports(), 5000);
    this.setFilter(filter);
  }
  destroy() { this.ro.disconnect(); clearInterval(this.reportTimer); this._flushReports(); this.root.innerHTML = ''; this.destroyed = true; }

  async setFilter(filter) {
    this.filter = { kind: 'media', order: 'old', ...filter };
    this.since = Date.now();
    this.pages.clear(); this.pending.clear(); this.pageQueue = []; this.hidden = [];
    for (const t of this.tiles.values()) this._recycle(t);
    this.tiles.clear();
    this.total = null;
    const gen = this.gen = (this.gen || 0) + 1;
    const first = await this._fetchPage(0, true);
    if (gen !== this.gen) return;
    this.total = first?.total ?? 0;
    this._measure(); this.scroller.scrollTop = 0; this.render();
    this.onStats?.(this);
  }
  setDesign(d) { this.design = { ...this.design, ...d }; this.root.dataset.layout = this.design.layout; this._measure(); this.render(); }

  // ---------- geometry ----------
  get count() { return Math.max(0, (this.total || 0) - this.hidden.length); }
  _measure() {
    const W = this.scroller.clientWidth || 1, d = this.design, gap = d.layout === 'index' ? 0 : d.gap;
    this.gap = gap;
    if (d.layout === 'index') { this.cols = W > 900 ? 2 : 1; this.tileW = (W - (this.cols - 1) * 1) / this.cols; this.rowH = 76; }
    else {
      const target = d.layout === 'cinema' ? Math.max(320, d.density * 2.6) : d.layout === 'wall' ? d.density * 1.5 : d.density;
      this.cols = Math.max(1, Math.round((W + gap) / (target + gap)));
      this.tileW = (W - gap * (this.cols - 1)) / this.cols;
      const ratio = d.layout === 'cinema' ? 9 / 16 : d.layout === 'wall' ? 3 / 4 : 1;
      this.rowH = Math.round(this.tileW * ratio) + gap + (d.captions ? 34 : 0);
    }
    this.rows = Math.ceil(this.count / this.cols);
    const real = this.rows * this.rowH;
    this.scale = real > MAX_SPACER ? real / MAX_SPACER : 1;
    this.viewH = this.scroller.clientHeight;
    this.stage.style.height = this.viewH + 'px';
    this.spacer.style.height = Math.max(0, Math.ceil(real / this.scale) - this.viewH) + 'px';
  }
  get virtualTop() { return this.scroller.scrollTop * this.scale; }
  scrollToIndex(i, smooth = false) {
    const row = Math.floor(i / this.cols);
    this.scroller.scrollTo({ top: (row * this.rowH) / this.scale, behavior: smooth ? 'smooth' : 'auto' });
  }
  firstVisibleIndex() { return Math.floor(this.virtualTop / this.rowH) * this.cols; }

  // ---------- index mapping (hide broken without shifting server offsets) ----------
  toOffset(d) { let s = d; for (let k = 0; k < this.hidden.length && this.hidden[k] <= s; k++) s++; return s; }
  toDisplay(off) { let lo = 0, hi = this.hidden.length; while (lo < hi) { const m = (lo + hi) >> 1; if (this.hidden[m] < off) lo = m + 1; else hi = m; } return off - lo; }
  hideOffset(off) {
    let lo = 0, hi = this.hidden.length; while (lo < hi) { const m = (lo + hi) >> 1; if (this.hidden[m] < off) lo = m + 1; else hi = m; }
    if (this.hidden[lo] === off) return;
    this.hidden.splice(lo, 0, off);
    this._measure(); this.render(); this.onStats?.(this);
  }

  // ---------- paging ----------
  itemAt(d) {
    const off = this.toOffset(d);
    const page = this.pages.get(Math.floor(off / PAGE));
    return page ? page[off % PAGE] : undefined;
  }
  async getItem(d) {
    const off = this.toOffset(d);
    const p = Math.floor(off / PAGE);
    if (!this.pages.has(p)) await this._fetchPage(p);
    return { item: this.pages.get(p)?.[off % PAGE], offset: off };
  }
  _fetchPage(p, withTotal = false) {
    if (this.pages.has(p)) return Promise.resolve(null);
    if (this.pending.has(p)) return this.pending.get(p);
    const gen = this.gen, t0 = performance.now();
    const pr = this.source.items({ ...this.filter, offset: p * PAGE, limit: PAGE, since: this.since, total: withTotal })
      .then(r => {
        if (gen !== this.gen) return null;
        this.pages.set(p, r.items);
        this.stats.pagesFetched++; this.stats.pageMs += performance.now() - t0;
        if (this.pages.size > 400) { const keep = Math.floor(this.virtualTop / this.rowH * this.cols / PAGE); for (const k of this.pages.keys()) if (Math.abs(k - keep) > 60) this.pages.delete(k); }
        return r;
      })
      .catch(e => { console.warn('page', p, e); return null; })
      .finally(() => { this.pending.delete(p); if (gen === this.gen) this._schedule(); });
    this.pending.set(p, pr);
    return pr;
  }

  // ---------- render ----------
  _onScroll() {
    const now = performance.now(), top = this.scroller.scrollTop;
    this.velocity = Math.abs(top - (this._lastTop ?? top)) / Math.max(1, now - (this._lastT ?? now));
    this._lastTop = top; this._lastT = now;
    clearTimeout(this._settle);
    this._settle = setTimeout(() => { this.velocity = 0; this._schedule(); }, 140);
    this._schedule();
  }
  _schedule() { if (!this._raf) this._raf = requestAnimationFrame(() => { this._raf = 0; this.render(); }); }
  render() {
    if (this.total == null || this.destroyed) return;
    const vt = this.virtualTop, rowH = this.rowH, cols = this.cols;
    const over = this.velocity > 3 ? 1 : 3;
    const r0 = Math.max(0, Math.floor(vt / rowH) - over);
    const r1 = Math.min(this.rows - 1, Math.ceil((vt + this.viewH) / rowH) + over);
    const d0 = r0 * cols, d1 = Math.min(this.count - 1, (r1 + 1) * cols - 1);
    for (const [d, t] of this.tiles) if (d < d0 || d > d1) { this._recycle(t); this.tiles.delete(d); }
    const want = new Set();
    for (let d = d0; d <= d1; d++) {
      const off = this.toOffset(d), p = Math.floor(off / PAGE);
      if (!this.pages.has(p)) want.add(p);
      let t = this.tiles.get(d);
      if (!t) { t = this._tile(); this.tiles.set(d, t); }
      const row = Math.floor(d / cols), col = d % cols;
      const x = col * (this.tileW + (this.design.layout === 'index' ? 1 : this.gap));
      const y = row * rowH - vt;
      t.el.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0)`;
      if (t.w !== this.tileW || t.hgt !== rowH) { t.el.style.width = this.tileW + 'px'; t.el.style.height = (rowH - (this.design.layout === 'index' ? 1 : this.gap)) + 'px'; t.w = this.tileW; t.hgt = rowH; }
      t.d = d; t.off = off;
      const item = this.pages.get(p)?.[off % PAGE];
      if (item ? t.item?.[0] !== item[0] : t.item) this._fill(t, item);
    }
    // fetch missing pages, nearest first, at most 3 at a time
    if (want.size) {
      const mid = Math.floor(this.toOffset(d0 + (d1 - d0) / 2) / PAGE);
      const list = [...want].sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid));
      for (const p of list) { if (this.pending.size >= 3) break; if (this.velocity < 8 || p === mid) this._fetchPage(p); }
    }
    this._pumpLoads();
    this.onStats?.(this, true);
  }
  _tile() {
    const t = this.free.pop();
    if (t) { this.stage.append(t.el); return t; }
    const el = h('figure', { class: 'vg-tile' });
    const tile = { el, item: null, img: null };
    el.addEventListener('click', () => tile.item && this.onOpen?.(tile.d, tile.item));
    this.stage.append(el);
    return tile;
  }
  _recycle(t) {
    if (t.media) { t.media.onload = t.media.onerror = null; t.media.removeAttribute('src'); if (t.media.load && t.media.tagName === 'VIDEO') t.media.load(); }
    this.loadQueue.delete(t);
    if (t.loading) { t.loading = false; this.inflight--; }
    t.el.remove(); t.item = null; t.media = null; t.el.innerHTML = ''; t.el.className = 'vg-tile';
    this.free.push(t);
  }
  _fill(t, item) {
    if (t.media) { t.media.onload = t.media.onerror = null; t.media.removeAttribute('src'); }
    if (t.loading) { t.loading = false; this.inflight--; }
    this.loadQueue.delete(t);
    t.el.innerHTML = ''; t.item = item || null; t.media = null; t.tries = 0;
    t.el.className = 'vg-tile' + (item ? ' is-waiting' : ' is-empty');
    if (!item) return;
    const [id, url, ts, kind, board] = item;
    if (String(url).startsWith('synthetic:')) {
      t.el.className = 'vg-tile is-synth';
      t.el.style.setProperty('--h', (id * 47) % 360);
      t.el.append(h('span', { class: 'vg-synth' }, '#' + id.toLocaleString('en-US')));
      return;
    }
    if (kind === 'video') t.el.classList.add('is-video');
    if (this.design.layout === 'index' || this.design.captions) {
      t.el.append(h('figcaption', {}, h('b', {}, fileName(url)), h('span', {}, [tsDate(ts), board ? '/' + board + '/' : ''].filter(Boolean).join(' · '))));
    }
    t.urls = candidates(item, { thumb: true, live: this.design.live });
    this.loadQueue.add(t);
  }
  _pumpLoads() {
    if (this.velocity > 1.5) return;                     // flinging: don't start new loads
    if (!this.loadQueue.size) return;
    const center = this.virtualTop + this.viewH / 2;
    const q = [...this.loadQueue].sort((a, b) => Math.abs(Math.floor(a.d / this.cols) * this.rowH - center) - Math.abs(Math.floor(b.d / this.cols) * this.rowH - center));
    for (const t of q) { if (this.inflight >= IN_FLIGHT) break; this.loadQueue.delete(t); this._load(t); }
  }
  _load(t) {
    const item = t.item; if (!item) return;
    const src = t.urls[t.tries];
    const isVid = item[3] === 'video' && !(item[5] && t.tries === 0);
    const el = isVid ? h('video', { muted: true, playsinline: true, preload: 'metadata', class: 'vg-media' }) : h('img', { class: 'vg-media', alt: '', decoding: 'async', referrerpolicy: 'no-referrer' });
    if (isVid) el.muted = true;
    t.media = el; t.loading = true; this.inflight++;
    const done = ok => {
      if (t.item !== item || !t.loading) return;
      t.loading = false; this.inflight--;
      this._outcome(ok);
      if (ok) {
        t.el.classList.remove('is-waiting'); t.el.classList.add('is-in');
        if (t.tries > 0) this.stats.rescued++;
        this.stats.loaded++;
        if (Math.random() < 0.2) this.okIds.push(item[0]);
      } else {
        el.remove();
        t.tries++;
        if (t.tries < t.urls.length && !this.offline) { this.loadQueue.add(t); }
        else if (this.offline) { t.el.classList.remove('is-waiting'); t.el.classList.add('is-lost'); t.lost = true; }
        else { this.stats.failed++; this.failIds.push(item[0]); this.hideOffset(t.off); }
      }
      this._pumpLoads();
      this.onStats?.(this, true);
    };
    if (isVid) { el.onloadeddata = () => done(true); el.onerror = () => done(false); el.addEventListener('mouseenter', () => el.play().catch(() => {})); el.addEventListener('mouseleave', () => el.pause()); }
    else { el.onload = () => done(el.naturalWidth > 1); el.onerror = () => done(false); }
    el.src = src;
    t.el.prepend(el);
  }
  // If most recent loads fail, the archive (or this network) is down: stop hiding and
  // reporting files, keep placeholders, and probe until it answers again.
  _outcome(ok) {
    this.outcomes.push(ok); if (this.outcomes.length > 30) this.outcomes.shift();
    const bad = this.outcomes.filter(x => !x).length;
    if (!this.offline && this.outcomes.length >= 12 && bad / this.outcomes.length > 0.75) {
      this.offline = true; this.failIds.length = 0;
      // un-hide what this session hid while the archive was failing
      this.hidden = []; this._measure(); this.render();
      this.onStats?.(this);
      this._probe();
    }
  }
  _probe() {
    clearTimeout(this._probeT);
    this._probeT = setTimeout(() => {
      const t = [...this.tiles.values()].find(x => x.item && x.urls?.length);
      if (!t) return this._probe();
      const img = new Image(); img.referrerPolicy = 'no-referrer';
      img.onload = () => { this.offline = false; this.outcomes = []; for (const x of this.tiles.values()) if (x.lost) { x.lost = false; this._fill(x, x.item); } this._pumpLoads(); this.onStats?.(this); };
      img.onerror = () => this._probe();
      img.src = t.urls[0] + (t.urls[0].includes('?') ? '&' : '?') + 'lzprobe=' + Date.now();
    }, 20000);
  }
  _flushReports() {
    if (this.offline) { this.failIds.length = 0; }
    if (!this.failIds.length && !this.okIds.length) return;
    const fail = this.failIds.splice(0, 200), ok = this.okIds.splice(0, 200);
    try { this.source.report?.({ fail, ok }); } catch {}
  }
}
