// One revived site: hero band, sections, gallery (virtual grid), threads, viewer, timeline.
import { h, fmt, tsDate, debounce, candidates } from './util.js';
import { VirtualGrid } from './grid.js';
import { Viewer } from './viewer.js';
import { ThreadsView } from './threads.js';

export class SourceView {
  constructor(root, { source, info, design, onHome, designer, readonly = false }) {
    this.root = root; this.source = source; this.info = info; this.design = design; this.designer = designer;
    this.filter = { kind: 'media', board: '', q: '', order: 'old' };
    this.tab = 'gallery';
    const c = info.counts || {};
    const years = (info.years || []).filter(y => y.y && y.y > '1990');
    const span = c.first ? `${String(c.first).slice(0, 4)} – ${String(c.last).slice(0, 4)}` : '';

    this.heroArt = h('div', { class: 'sv-hero-art', 'aria-hidden': 'true' });
    this.hero = h('header', { class: 'sv-hero' },
      this.heroArt,
      h('div', { class: 'sv-hero-text' },
        h('a', { class: 'sv-mark', href: '#/', onclick: e => { if (onHome) { e.preventDefault(); onHome(); } } }, 'Lazarus'),
        h('h1', { class: 'sv-title' }, info.title || info.prefix || 'Untitled site'),
        h('p', { class: 'sv-facts' },
          h('span', {}, h('b', {}, fmt(c.media)), ' files'),
          c.videos ? h('span', {}, h('b', {}, fmt(c.videos)), ' videos') : null,
          c.threads ? h('span', {}, h('b', {}, fmt(c.threads)), ' threads') : null,
          span ? h('span', {}, span) : null,
          info.status && info.status !== 'ready' ? h('span', { class: 'sv-status' }, info.note || info.status) : null)));

    // controls
    this.searchIn = h('input', { class: 'sv-search', type: 'search', placeholder: 'Search file names', 'aria-label': 'Search', oninput: debounce(e => this.setFilter({ q: e.target.value.trim() }), 350) });
    const tabBtn = (id, label) => h('button', { class: 'sv-tab', 'data-tab': id, 'aria-selected': String(id === this.tab), onclick: () => this.setTab(id) }, label);
    this.kindSel = h('div', { class: 'sv-kinds' }, ...[['media', 'Everything'], ['image', 'Images'], ['video', 'Video']].map(([k, l]) => h('button', { class: 'sv-kind', 'aria-pressed': String(k === 'media'), onclick: e => { this.kindSel.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b === e.currentTarget))); this.setFilter({ kind: k }); } }, l)));
    this.orderBtn = h('button', { class: 'sv-order', onclick: () => { this.setFilter({ order: this.filter.order === 'old' ? 'new' : 'old' }); this.orderBtn.textContent = this.filter.order === 'old' ? 'Oldest first' : 'Newest first'; } }, 'Oldest first');
    this.boards = h('nav', { class: 'sv-boards', 'aria-label': 'Sections' });
    const allB = h('button', { class: 'sv-board', 'aria-pressed': 'true', onclick: () => this.pickBoard('', allB) }, 'All sections');
    this.boards.append(allB);
    for (const b of (info.boards || []).slice(0, 80)) {
      if (!b.board || (!b.media && !b.threads)) continue;
      const btn = h('button', { class: 'sv-board', 'aria-pressed': 'false', title: b.name || b.board, onclick: () => this.pickBoard(b.board, btn) }, (b.name && b.name !== b.board ? b.name : '/' + b.board + '/'), h('small', {}, fmt(b.media || b.threads)));
      this.boards.append(btn);
    }
    this.bar = h('div', { class: 'sv-bar' },
      h('div', { class: 'sv-tabs', role: 'tablist' }, tabBtn('gallery', 'Gallery'), c.threads ? tabBtn('threads', 'Threads') : null),
      this.kindSel, this.orderBtn, this.searchIn,
      designer ? h('button', { class: 'sv-design', onclick: () => designer.toggle() }, 'Design') : null);
    this.count = h('div', { class: 'sv-count', 'aria-live': 'polite' });
    this.timeline = h('div', { class: 'sv-time', 'aria-label': 'Jump to year' });
    const maxN = Math.max(1, ...years.map(y => y.n));
    for (const y of years) this.timeline.append(h('button', { class: 'sv-year', 'data-y': y.y, title: `${y.y}: ${fmt(y.n)} files`, style: { '--w': Math.max(0.08, y.n / maxN) }, onclick: () => this.jumpYear(y.y) }, h('span', {}, y.y), h('i', {})));
    this.main = h('div', { class: 'sv-main' });
    this.health = h('div', { class: 'sv-health' });
    root.append(h('div', { class: 'sv' + (readonly ? ' is-readonly' : '') }, this.hero, h('div', { class: 'sv-controls' }, this.bar, this.boards), h('div', { class: 'sv-body' }, this.main, this.timeline), h('footer', { class: 'sv-foot' }, this.count, this.health)));
    this.viewer = new Viewer({ live: design.live });
    this.viewer.onThread = async id => { this.setTab('threads'); await new Promise(r => setTimeout(r, 50)); this.threads.open({ id, board: '', ts: '' }, 'Thread'); };
    this.viewer.onclose = i => { if (this.tab === 'gallery' && this.viewerFromGrid) this.grid?.scrollToIndex(i); };
    this.mountGallery();
    this._heroArt();
  }
  destroy() { this.grid?.destroy(); this.threads?.destroy(); this.viewer.el.remove(); removeEventListener('keydown', this.viewer.onKey); this.root.innerHTML = ''; clearInterval(this.heroTimer); }

  async _heroArt() {
    // a slow-moving band of the site's own pictures
    try {
      const r = await this.source.items({ kind: 'image', offset: Math.floor(Math.random() * Math.max(1, Math.min(5000, (this.info.counts?.images || 1) - 40))), limit: 40, board: this.filter.board });
      const urls = r.items.filter(i => !String(i[1]).startsWith('synthetic:')).map(i => candidates(i, { thumb: true })[0]);
      if (!urls.length) { this.hero.classList.add('no-art'); return; }
      const track = h('div', { class: 'sv-hero-track' });
      for (const u of [...urls, ...urls]) {
        const img = h('img', { src: u, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', decoding: 'async' });
        img.onerror = () => img.remove(); img.onload = () => img.classList.add('in');
        track.append(img);
      }
      this.heroArt.append(track);
    } catch { this.hero.classList.add('no-art'); }
  }
  mountGallery() {
    this.main.innerHTML = '';
    this.grid = new VirtualGrid(this.main, {
      source: this.source, filter: this.filter, design: this.design,
      onOpen: d => { this.viewerFromGrid = true; this.viewer.open({ get count() { return grid.count; }, get: i => grid.getItem(i) }, d); },
      onStats: (g, fromRender) => this._stats(g, fromRender),
    });
    const grid = this.grid;
    this.main.dataset.layout = this.design.layout;
    let collapsed = false;
    this.grid.scroller.addEventListener('scroll', () => {
      const c = this.grid.scroller.scrollTop > 30;
      if (c !== collapsed) { collapsed = c; this.root.firstChild.classList.toggle('is-scrolled', c); }
    }, { passive: true });
  }
  mountThreads() {
    this.main.innerHTML = '';
    this.threads = new ThreadsView(this.main, { source: this.source, filter: this.filter, openMedia: (list, i) => { this.viewerFromGrid = false; this.viewer.open({ count: list.length, get: async k => ({ item: list[k] }) }, i); } });
    this.root.firstChild.classList.add('is-scrolled');
  }
  setTab(t) {
    if (t === this.tab) return;
    this.tab = t;
    this.bar.querySelectorAll('.sv-tab').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === t)));
    this.root.firstChild.dataset.tab = t;
    this.grid?.destroy(); this.grid = null; this.threads?.destroy(); this.threads = null;
    this.searchIn.placeholder = t === 'gallery' ? 'Search file names' : 'Search threads';
    this.count.textContent = t === 'gallery' ? '' : 'Threads are rebuilt from archived pages on demand';
    t === 'gallery' ? this.mountGallery() : this.mountThreads();
  }
  pickBoard(b, btn) {
    this.boards.querySelectorAll('.sv-board').forEach(x => x.setAttribute('aria-pressed', String(x === btn)));
    this.setFilter({ board: b });
  }
  setFilter(p) {
    Object.assign(this.filter, p);
    if (this.grid) this.grid.setFilter(this.filter);
    if (this.threads) this.threads.setFilter(this.filter);
  }
  setDesign(d) { this.design = d; this.viewer.live = d.live; this.grid?.setDesign(d); }
  async jumpYear(y) {
    if (!this.grid) this.setTab('gallery');
    const { offset } = await this.source.seek({ ...this.filter, ts: y, since: this.grid.since });
    this.grid.scrollToIndex(this.grid.toDisplay(offset));
  }
  _stats(g, fromRender) {
    const now = performance.now();
    if (fromRender && now - (this._lastStat || 0) < 250) return;
    this._lastStat = now;
    const first = g.firstVisibleIndex();
    const it = g.itemAt(Math.min(g.count - 1, first + g.cols));
    const yr = it?.[2]?.slice(0, 4);
    if (yr && yr !== this._yr) { this._yr = yr; this.timeline.querySelectorAll('.sv-year').forEach(b => b.classList.toggle('is-here', b.dataset.y === yr)); }
    this.count.textContent = g.count ? `${fmt(Math.min(g.count, first + 1))}–${fmt(Math.min(g.count, first + Math.ceil(g.viewH / g.rowH + 1) * g.cols))} of ${fmt(g.count)}${it ? '  ·  ' + tsDate(it[2]) : ''}` : (g.total === 0 ? 'Nothing here for this view.' : 'Loading the index…');
    const s = g.stats;
    if (g.offline) { this.health.textContent = 'The archive is not answering this browser right now. Nothing is being hidden; retrying every 20 s.'; this.health.classList.add('is-warn'); return; }
    this.health.classList.remove('is-warn');
    this.health.textContent = [`${fmt(s.loaded)} loaded`, s.rescued ? `${fmt(s.rescued)} rescued from another capture` : '', g.hidden.length ? `${fmt(g.hidden.length)} dead files hidden` : ''].filter(Boolean).join('  ·  ');
  }
}
