// Data sources share one shape:
//   info() -> {title, counts:{media,images,videos,threads,first,last}, boards:[{board,media,threads,name}], years:[{y,n}]}
//   items({offset,limit,kind,board,q,order,since,total}) -> {offset, total?, items:[[id,url,ts,kind,board,thumb,thumbTs,mime,length,role,thread]]}
//   seek({ts,...filter}) -> {offset}
//   threads({offset,limit,board,q,order,total}) -> {total?, threads:[{id,title?,url?,ts,board,...}]}
//   thread(id) -> {title, posts:[{no,name,subject,date,text,media:[{url,thumb}]}]}
//   report({fail,ok})

export class RemoteSource {
  constructor(api, id) { this.api = api.replace(/\/$/, ''); this.id = id; this.kind = 'remote'; }
  async _get(path, params = {}) {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== '' && v !== null && v !== false).map(([k, v]) => [k, v === true ? '1' : String(v)]));
    const r = await fetch(`${this.api}/s/${encodeURIComponent(this.id)}${path}?${qs}`);
    const j = await r.json().catch(() => ({ error: 'Bad response' }));
    if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
    return j;
  }
  async info() { const j = await this._get(''); this.title = j.title; return j; }
  items(p) { return this._get('/items', p); }
  seek(p) { return this._get('/seek', p); }
  threads(p) { return this._get('/threads', p); }
  thread(id) { return this._get('/thread', { id }); }
  report(p) {
    return fetch(`${this.api}/s/${encodeURIComponent(this.id)}/report`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(p), keepalive: true }).catch(() => {});
  }
}

export async function listRemote(api) {
  const r = await fetch(api.replace(/\/$/, '') + '/sources', { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return (await r.json()).sources;
}

export class LocalSource {
  constructor() {
    this.kind = 'local'; this.id = 'local'; this.seq = 0; this.wait = new Map();
    this.worker = new Worker(new URL('./sql/worker.js', import.meta.url), { type: 'module' });
    this.worker.onmessage = e => {
      const m = e.data;
      if (m.type === 'progress') return this.onprogress?.(m);
      const w = this.wait.get(m.id); if (!w) return; this.wait.delete(m.id);
      m.ok ? w.ok(m.result) : w.bad(new Error(m.error));
    };
  }
  call(op, args) { const id = ++this.seq; return new Promise((ok, bad) => { this.wait.set(id, { ok, bad }); this.worker.postMessage({ id, op, args }); }); }
  load(file) { return this.call('load', { file }); }
  info() { return this.call('info'); }
  items(p) { return this.call('items', p); }
  seek(p) { return this.call('seek', p); }
  threads(p) { return this.call('threads', p); }
  thread(id) { return this.call('thread', { id }); }
  report(p) { return this.call('report', p); }
  setBase(base) { return this.call('setBase', { base }); }
  setTitle(title) { return this.call('setTitle', { title }); }
  exportRows(p) { return this.call('exportRows', p); }
}

// A million deterministic fake items, for measuring the grid without touching the network.
export class SyntheticSource {
  constructor(n = 1_000_000, pool = []) { this.n = n; this.kind = 'synthetic'; this.id = 'synthetic'; this.pool = pool; this.title = `Synthetic · ${n.toLocaleString('en-US')} items`; }
  async info() {
    const years = []; for (let y = 2004; y <= 2015; y++) years.push({ y: String(y), n: Math.round(this.n / 12) });
    return { title: this.title, counts: { media: this.n, images: this.n, videos: 0, threads: 0, first: '20040101', last: '20151231' }, boards: [], years };
  }
  _ts(i) { const t = Date.UTC(2004, 0, 1) + (i / this.n) * (Date.UTC(2015, 11, 31) - Date.UTC(2004, 0, 1)); const d = new Date(t); return d.toISOString().replace(/\D/g, '').slice(0, 14); }
  async items({ offset = 0, limit = 200, total }) {
    const items = [];
    for (let i = offset; i < Math.min(this.n, offset + limit); i++) {
      const p = this.pool.length ? this.pool[i % this.pool.length] : null;
      items.push([i + 1, p ? p[1] : `synthetic:${i}`, this._ts(i), 'image', 'b' + (i % 7), p ? p[5] : '', p ? p[6] : '', 'image/jpeg', 0, 'media', '']);
    }
    await new Promise(r => setTimeout(r, 15));
    return { offset, items, total: total ? this.n : undefined };
  }
  async seek({ ts }) { const y = Number(String(ts).slice(0, 4)), m = Number(String(ts).slice(4, 6) || 1); const t = Date.UTC(y, m - 1, 1); const f = (t - Date.UTC(2004, 0, 1)) / (Date.UTC(2015, 11, 31) - Date.UTC(2004, 0, 1)); return { offset: Math.max(0, Math.min(this.n - 1, Math.floor(f * this.n))) }; }
  async threads() { return { total: 0, threads: [] }; }
  async thread() { return { title: '', posts: [] }; }
  report() {}
}
