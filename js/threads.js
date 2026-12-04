// Forum / board view: a paged list of threads and a reader that rebuilds posts.
import { h, tsDate, fileName, archived, debounce } from './util.js';

export class ThreadsView {
  constructor(root, { source, filter = {}, openMedia }) {
    this.root = root; this.source = source; this.openMedia = openMedia;
    this.list = h('div', { class: 'tv-list', role: 'list' });
    this.reader = h('article', { class: 'tv-reader' }, h('div', { class: 'tv-empty' }, h('p', {}, 'Pick a thread. Its posts are rebuilt from the archived page.')));
    root.append(h('div', { class: 'tv' }, this.list, this.reader));
    this.rows = []; this.offset = 0; this.done = false;
    this.list.addEventListener('scroll', debounce(() => { if (this.list.scrollTop + this.list.clientHeight > this.list.scrollHeight - 600) this.more(); }, 60), { passive: true });
    this.setFilter(filter);
  }
  destroy() { this.root.innerHTML = ''; }
  async setFilter(f) {
    this.filter = f; this.rows = []; this.offset = 0; this.done = false; this.list.innerHTML = ''; this.total = null;
    this.gen = (this.gen || 0) + 1;
    await this.more(true);
  }
  async more(first) {
    if (this.loading || this.done) return;
    this.loading = true; const gen = this.gen;
    try {
      const r = await this.source.threads({ board: this.filter.board, q: this.filter.q, offset: this.offset, limit: 120, total: !!first, order: this.filter.order === 'old' ? 'old' : 'new' });
      if (gen !== this.gen) return;
      if (first) { this.total = r.total; this.list.append(h('div', { class: 'tv-head' }, `${(r.total ?? 0).toLocaleString('en-US')} threads`)); }
      for (const t of r.threads) this.list.append(this._row(t));
      this.offset += r.threads.length;
      if (r.threads.length < 120) this.done = true;
      if (first && !r.threads.length) this.list.append(h('p', { class: 'tv-none' }, 'No thread pages were captured for this view.'));
    } catch (e) { this.list.append(h('p', { class: 'tv-none' }, 'Could not load threads: ' + e.message)); this.done = true; }
    finally { this.loading = false; }
  }
  _row(t) {
    const title = t.title || (t.thread ? `Thread ${t.thread.split(':').pop()}` : fileName(t.url || ''));
    const el = h('button', { class: 'tv-row' + (t.cached ? ' is-cached' : ''), role: 'listitem' },
      h('span', { class: 'tv-row-title' }, title),
      h('span', { class: 'tv-row-meta' }, [t.board && '/' + t.board + '/', tsDate(t.ts), t.posts ? t.posts + ' posts' : '', t.author].filter(Boolean).join(' · ')));
    el.addEventListener('click', () => { this.list.querySelectorAll('.is-active').forEach(x => x.classList.remove('is-active')); el.classList.add('is-active'); this.open(t, title, el); });
    return el;
  }
  async open(t, title, rowEl) {
    const token = this.token = Symbol();
    this.reader.innerHTML = '';
    this.reader.append(h('div', { class: 'tv-loading' }, h('span', {}, 'Rebuilding the thread from the archive'), h('i', {})));
    this.reader.classList.add('is-open'); this.root.classList.add('reading');
    let th;
    try { th = await this.source.thread(t.id); }
    catch (e) { if (token === this.token) this.reader.replaceChildren(h('p', { class: 'tv-none' }, e.message)); return; }
    if (token !== this.token) return;
    if (rowEl && th.label) rowEl.querySelector('.tv-row-title').textContent = th.label;
    const media = [];
    const head = h('header', { class: 'tv-thread-head' },
      h('button', { class: 'tv-back', onclick: () => { this.reader.classList.remove('is-open'); this.root.classList.remove('reading'); } }, '← Threads'),
      h('h2', {}, th.title && !/^\s*$/.test(th.title) ? th.title : title),
      h('p', {}, `${th.posts.length} posts${th.capture ? ' · captured ' + tsDate(th.capture) : ''}${t.url ? ' · ' : ''}`, t.url ? h('a', { href: `https://web.archive.org/web/${t.ts}/${t.url}`, target: '_blank', rel: 'noopener noreferrer' }, 'original capture ↗') : ''));
    const body = h('div', { class: 'tv-posts' });
    th.posts.forEach((p, i) => {
      const files = (p.media || []).map(m => {
        const idx = media.length;
        const kind = m.kind || (/\.(mp4|webm|flv|mov|m4v)(\.unknown)?$/i.test(m.url) ? 'video' : 'image');
        media.push([idx + 1, m.url, th.capture || t.ts || '2', kind, t.board || '', m.thumb || '', th.capture || t.ts || '', '', 0]);
        const img = h('img', { loading: 'lazy', alt: '', referrerpolicy: 'no-referrer', src: archived(m.thumb || m.url, th.capture || t.ts || '2') });
        img.onerror = () => { if (!img.dataset.r) { img.dataset.r = 1; img.src = archived(m.thumb || m.url, '2'); } else fig.remove(); };
        const fig = h('figure', { class: 'tv-file' + (kind === 'video' ? ' is-video' : ''), onclick: () => this.openMedia?.(media, idx) }, img);
        return fig;
      });
      const text = h('div', { class: 'tv-text' });
      for (const line of (p.text || '').split('\n')) text.append(h('p', { class: /^\s*>(?!>)/.test(line) ? 'q' : /^\s*>>\d+/.test(line) ? 'ref' : '' }, line || '\u00a0'));
      body.append(h('section', { class: 'tv-post' + (i === 0 ? ' is-op' : '') },
        h('div', { class: 'tv-post-meta' }, h('b', {}, p.name || 'Anonymous'), p.subject ? h('em', {}, p.subject) : null, h('span', {}, /^\d{14}$/.test(p.date) ? tsDate(p.date) : p.date || ''), p.no ? h('span', { class: 'no' }, 'No. ' + p.no) : null),
        files.length ? h('div', { class: 'tv-files' }, files) : null, text));
    });
    this.reader.replaceChildren(head, body);
    this.reader.scrollTop = 0;
  }
}
