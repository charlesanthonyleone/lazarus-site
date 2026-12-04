// Data source for an exported site: reads data/*.js chunk scripts (works from
// GitHub Pages, any static host, and even file:// because they are plain scripts).
const loaded = new Map();
window.LZ = window.LZ || {};
LZ.chunk = (n, rows) => { loaded.get('c' + n)?.ok(rows); };
LZ.posts = (n, map) => { loaded.get('p' + n)?.ok(map); };
LZ.threadList = rows => { loaded.get('threads')?.ok(rows); };
function script(key, src) {
  if (loaded.has(key)) return loaded.get(key).p;
  let ok, bad; const p = new Promise((a, b) => { ok = a; bad = b; });
  loaded.set(key, { p, ok, bad });
  const s = document.createElement('script'); s.src = src; s.onerror = () => bad(new Error('missing ' + src)); document.head.append(s);
  return p;
}

export class StaticSource {
  constructor(manifest, base = './') { this.m = manifest; this.base = base; this.kind = 'static'; this.id = 'static'; this.cache = new Map(); }
  async info() { return this.m.info; }
  chunk(n) { if (!this.cache.has(n)) this.cache.set(n, script('c' + n, `${this.base}data/items-${String(n).padStart(5, '0')}.js`)); return this.cache.get(n); }
  async all() { if (!this._all) this._all = Promise.all(Array.from({ length: this.m.chunks }, (_, i) => this.chunk(i))).then(a => a.flat()); return this._all; }
  _match(f) {
    const q = (f.q || '').toLowerCase();
    return r => (f.kind === 'image' || f.kind === 'video' ? r[3] === f.kind : true) && (!f.board || r[4] === f.board) && (!q || String(r[1]).toLowerCase().includes(q));
  }
  async _list(f) {
    const plain = (!f.kind || f.kind === 'media') && !f.board && !f.q;
    if (plain && f.order !== 'new') return null;
    const key = JSON.stringify([f.kind, f.board, f.q, f.order]);
    if (this._lk !== key) { const all = await this.all(); let l = all.filter(this._match(f)); if (f.order === 'new') l = l.slice().reverse(); this._lk = key; this._l = l; }
    return this._l;
  }
  async items(f) {
    const { offset = 0, limit = 200 } = f;
    const list = await this._list(f);
    let items;
    if (list) items = list.slice(offset, offset + limit);
    else {
      const cs = this.m.chunkSize, a = Math.floor(offset / cs), b = Math.floor((offset + limit - 1) / cs);
      const parts = []; for (let n = a; n <= Math.min(b, this.m.chunks - 1); n++) parts.push(...await this.chunk(n));
      items = parts.slice(offset - a * cs, offset - a * cs + limit);
    }
    return { offset, items, total: f.total ? (list ? list.length : this.m.total) : undefined };
  }
  async seek(f) {
    const ts = String(f.ts).padEnd(14, '0');
    const list = await this._list(f) || await this.all();
    let lo = 0, hi = list.length;
    if (f.order === 'new') { while (lo < hi) { const m = (lo + hi) >> 1; if (list[m][2] > ts.replace(/0+$/, '').padEnd(14, '9')) lo = m + 1; else hi = m; } }
    else while (lo < hi) { const m = (lo + hi) >> 1; if (list[m][2] < ts) lo = m + 1; else hi = m; }
    return { offset: lo };
  }
  async threads(f) {
    const all = this.m.threads ? await script('threads', `${this.base}data/threads.js`) : [];
    const q = (f.q || '').toLowerCase();
    let l = all.filter(t => (!f.board || t.board === f.board) && (!q || (t.title || t.url || '').toLowerCase().includes(q)));
    if (f.order !== 'old') l = l.slice().reverse();
    return { total: l.length, offset: f.offset || 0, threads: l.slice(f.offset || 0, (f.offset || 0) + (f.limit || 100)) };
  }
  async thread(id) {
    const n = this.m.postIndex?.[id];
    if (n !== undefined) { const map = await script('p' + n, `${this.base}data/posts-${String(n).padStart(5, '0')}.js`); if (map[id]) return map[id]; }
    if (this.m.api && this.m.sourceId) {
      const r = await fetch(`${this.m.api}/s/${encodeURIComponent(this.m.sourceId)}/thread?id=${encodeURIComponent(id)}`);
      if (r.ok) return r.json();
    }
    throw new Error('This thread was not included in the export. Open the original capture instead.');
  }
  report() {}
}
