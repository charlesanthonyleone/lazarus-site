// Runs in a Web Worker. Reads a dropped .sql / .sqlite file locally with sql.js
// (SQLite compiled to WebAssembly). Nothing is uploaded anywhere.
import { DumpParser } from './dump-parser.js';
import { Mapper, guessBase, mediaKind } from './mappers.js';

let SQL, db, meta = { base: '' };
const post = (type, data) => self.postMessage({ type, ...data });

async function boot() {
  if (SQL) return;
  // sql-wasm.js is a UMD script; module workers cannot importScripts, so evaluate it globally.
  const code = await (await fetch(new URL('../../vendor/sql-wasm.js', import.meta.url))).text();
  (0, eval)(code + '\n;self.initSqlJs = initSqlJs;');
}

function freshDb() {
  db?.close();
  db = new SQL.Database();
  db.exec(`
    PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF;
    CREATE TABLE boards(id TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE board_alias(id TEXT PRIMARY KEY, uri TEXT);
    CREATE TABLE users(id TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE threads(id TEXT PRIMARY KEY, board TEXT, title TEXT, ts TEXT, author TEXT, first_post TEXT);
    CREATE TABLE posts(rid INTEGER PRIMARY KEY, ext TEXT UNIQUE, thread TEXT, board TEXT, ts TEXT, author TEXT, author_ref TEXT, subject TEXT, text TEXT);
    CREATE TABLE attach(post TEXT, path TEXT, name TEXT, mime TEXT, ts TEXT, length INTEGER, smf INTEGER);
    CREATE TABLE items(id INTEGER PRIMARY KEY, url TEXT, ts TEXT, kind TEXT, board TEXT, thumb_url TEXT, thread TEXT, post TEXT, rel INTEGER, broken_at INTEGER, mime TEXT, length INTEGER);
  `);
}

function makeSink() {
  const st = {
    board: db.prepare('INSERT OR REPLACE INTO boards VALUES(?,?)'),
    alias: db.prepare('INSERT OR REPLACE INTO board_alias VALUES(?,?)'),
    user: db.prepare('INSERT OR REPLACE INTO users VALUES(?,?)'),
    thread: db.prepare('INSERT INTO threads VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET board=coalesce(nullif(excluded.board,\'\'),board), title=coalesce(nullif(excluded.title,\'\'),title), ts=coalesce(nullif(excluded.ts,\'\'),ts), author=coalesce(nullif(excluded.author,\'\'),author), first_post=coalesce(excluded.first_post,first_post)'),
    post: db.prepare(`INSERT INTO posts(ext,thread,board,ts,author,author_ref,subject,text) VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(ext) DO UPDATE SET thread=excluded.thread, board=excluded.board, ts=excluded.ts, author=excluded.author, author_ref=excluded.author_ref,
      subject=coalesce(nullif(excluded.subject,''),subject), text=coalesce(nullif(excluded.text,''),text)`),
    postText: db.prepare(`INSERT INTO posts(ext,subject,text) VALUES(?,?,?) ON CONFLICT(ext) DO UPDATE SET subject=excluded.subject, text=excluded.text`),
    attach: db.prepare('INSERT INTO attach VALUES(?,?,?,?,?,?,?)'),
    item: db.prepare('INSERT INTO items(url,ts,kind,board,thumb_url,thread,post,rel) VALUES(?,?,?,?,?,?,?,?)'),
  };
  const media = (urls, p) => { for (const u of urls) st.item.run([u, p.ts || '', mediaKind(u), p.board || '', '', p.thread || '', p.ext || '', /^https?:/i.test(u) ? 0 : 1]); };
  return {
    st,
    board: (id, name) => st.board.run([String(id), String(name ?? id)]),
    boardAlias: (id, uri) => st.alias.run([String(id), String(uri)]),
    user: (id, name) => st.user.run([String(id), String(name ?? '')]),
    thread: t => st.thread.run([t.id, t.board || '', t.title || '', t.ts || '', t.author || '', t.firstPost || null]),
    post: p => {
      st.post.run([p.ext, p.thread, p.board || '', p.ts || '', p.author || '', p.authorRef || '', p.subject || '', p.text || '']);
      media(p.media || [], p);
      for (const f of p.files || []) st.item.run([f.path, p.ts || '', mediaKind(f.path), p.board || '', f.thumb || '', p.thread, p.ext, 1]);
    },
    postText: (ext, subject, text, m) => {
      st.postText.run([ext, subject, text]);
      if (m.length) media(m, { ext, ts: '', thread: '', board: '' });
    },
    attach: a => st.attach.run([a.post, a.path, a.name, a.mime, a.ts || '', Number(a.length) || 0, a.smf ? 1 : 0]),
  };
}

function finish(mapper) {
  // Resolve attachments and items against their posts (dumps list tables alphabetically).
  db.exec(`
    INSERT INTO items(url,ts,kind,board,thumb_url,thread,post,rel,mime,length)
      SELECT a.path, coalesce(nullif(a.ts,''), p.ts, ''), CASE WHEN a.mime LIKE 'video/%' OR lower(a.name) GLOB '*.mp4' OR lower(a.name) GLOB '*.webm' THEN 'video' ELSE 'image' END,
        coalesce(p.board,''), '', coalesce(p.thread,''), a.post, 1, a.mime, a.length
      FROM attach a LEFT JOIN posts p ON p.ext = a.post
      WHERE a.mime LIKE 'image/%' OR a.mime LIKE 'video/%' OR lower(a.name) GLOB '*.[jpgwbm][pinem][gfp]*' OR a.mime = '';
    UPDATE items SET ts = (SELECT ts FROM posts WHERE ext=items.post) WHERE ts='' AND post<>'';
    UPDATE items SET thread = (SELECT thread FROM posts WHERE ext=items.post) WHERE (thread='' OR thread IS NULL) AND post<>'';
    UPDATE items SET board = (SELECT board FROM posts WHERE ext=items.post) WHERE (board='' OR board IS NULL) AND post<>'';
    UPDATE posts SET board = (SELECT board FROM threads WHERE id=posts.thread) WHERE board='' OR board IS NULL;
    UPDATE items SET board = (SELECT board FROM threads WHERE id=items.thread) WHERE board='' OR board IS NULL;
    UPDATE posts SET author = (SELECT name FROM users WHERE id=posts.author_ref) WHERE (author='' OR author IS NULL) AND author_ref<>'';
    DELETE FROM posts WHERE thread IS NULL;
    -- threads that only exist through posts (or SMF topics without titles)
    INSERT OR IGNORE INTO threads(id,board,title,ts,author) SELECT thread, board, subject, min(ts), author FROM posts GROUP BY thread;
    UPDATE threads SET title = (SELECT subject FROM posts WHERE thread=threads.id ORDER BY ts LIMIT 1) WHERE title='' OR title IS NULL;
    UPDATE threads SET ts = (SELECT min(ts) FROM posts WHERE thread=threads.id) WHERE ts='' OR ts IS NULL;
    UPDATE threads SET author = (SELECT author FROM posts WHERE thread=threads.id ORDER BY ts LIMIT 1) WHERE author='' OR author IS NULL;
    INSERT OR IGNORE INTO boards SELECT DISTINCT board, board FROM threads WHERE board<>'';
    UPDATE items SET board = coalesce((SELECT uri FROM board_alias WHERE id=items.board), board);
    UPDATE threads SET board = coalesce((SELECT uri FROM board_alias WHERE id=threads.board), board);
    UPDATE posts SET board = coalesce((SELECT uri FROM board_alias WHERE id=posts.board), board);
    CREATE INDEX ix_i_ts ON items(ts, id); CREATE INDEX ix_i_board ON items(board, ts, id); CREATE INDEX ix_i_kind ON items(kind, ts, id);
    CREATE INDEX ix_p_thread ON posts(thread, ts); CREATE INDEX ix_t_board ON threads(board, ts);
  `);
  // kusaba stores board ids in paths: {board:bN}
  db.exec(`UPDATE items SET url = replace(url, '{board:'||board||'}', board), thumb_url = replace(thumb_url, '{board:'||board||'}', board) WHERE url LIKE '{board:%'`);
  const one = sql => db.exec(sql)[0]?.values[0][0] ?? 0;
  const platform = Object.entries(mapper.platformVotes).sort((a, b) => b[1] - a[1])[0]?.[0] || 'unknown';
  meta.platform = platform;
  meta.base = guessBase(mapper.config, platform);
  const report = [...mapper.report.values()].map(r => ({ table: r.table, role: r.role, rows: r.rows, kept: [...r.kept], stripped: [...r.stripped], ignored: [...r.ignored], noColumns: !!r.noColumns }));
  const samples = db.exec(`SELECT p.author, p.ts, substr(p.text,1,400), t.title FROM posts p LEFT JOIN threads t ON t.id=p.thread WHERE length(p.text)>20 ORDER BY random() LIMIT 3`)[0]?.values || [];
  return {
    platform, base: meta.base, sitename: mapper.config.sitename || '',
    counts: { boards: one('SELECT count(*) FROM boards'), threads: one('SELECT count(*) FROM threads'), posts: one('SELECT count(*) FROM posts'), media: one('SELECT count(*) FROM items'), relative: one('SELECT count(*) FROM items WHERE rel=1') },
    report, samples: samples.map(([author, ts, text, title]) => ({ author, ts, text, title })),
  };
}

async function loadDump(file) {
  freshDb();
  const mapper = new Mapper(null);
  const sink = makeSink(); mapper.sink = sink;
  const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  const isSqlite = new TextDecoder().decode(head).startsWith('SQLite format 3');
  db.exec('BEGIN');
  if (isSqlite) {
    const src = new SQL.Database(new Uint8Array(await file.arrayBuffer()));
    const tables = src.exec("SELECT name FROM sqlite_master WHERE type='table'")[0]?.values.map(v => v[0]) || [];
    let done = 0;
    for (const t of tables) {
      if (!mapper.wantTable(t)) continue;
      const stmt = src.prepare(`SELECT * FROM "${t.replace(/"/g, '""')}"`);
      const cols = stmt.getColumnNames(); let batch = [];
      while (stmt.step()) { batch.push(stmt.get()); if (batch.length >= 2000) { mapper.rows(t, cols, batch); batch = []; } }
      if (batch.length) mapper.rows(t, cols, batch);
      stmt.free(); done++;
      post('progress', { phase: 'reading', pct: done / tables.length, note: t });
    }
    src.close();
  } else {
    const parser = new DumpParser({ wantTable: t => mapper.wantTable(t), onRows: (t, c, r) => mapper.rows(t, c, r) });
    const reader = file.stream().pipeThrough(new TextDecoderStream('utf-8')).getReader();
    let read = 0, lastTick = 0, chars = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      parser.push(value); chars += value.length; read = Math.min(file.size, chars);
      if (performance.now() - lastTick > 200) { lastTick = performance.now(); post('progress', { phase: 'reading', pct: read / file.size, rows: parser.stats.rows }); }
    }
    parser.end();
  }
  db.exec('COMMIT');
  post('progress', { phase: 'linking', pct: 1 });
  return finish(mapper);
}

// ---------- query API (same shape as the remote index) ----------
function where(p) {
  const w = ['1=1'], a = [];
  if (p.kind === 'image' || p.kind === 'video') { w.push('kind=?'); a.push(p.kind); }
  if (p.board) { w.push('board=?'); a.push(p.board); }
  if (p.thread) { w.push('thread=?'); a.push(p.thread); }
  if (p.q) { w.push('lower(url) LIKE ?'); a.push('%' + String(p.q).toLowerCase() + '%'); }
  w.push('broken_at IS NULL OR broken_at > ?'.replace(/^/, '(') + ')'); a.push(p.since || 0);
  return { sql: w.join(' AND '), a };
}
const rowsOf = (sql, a) => { const r = db.exec(sql, a)[0]; return r ? r.values : []; };
const resolve = u => (!u ? '' : /^https?:/i.test(u) ? u : meta.base ? new URL(u.replace(/^\/+/, ''), meta.base).href : u);

const api = {
  info() {
    const c = db.exec(`SELECT count(*), sum(kind='image'), sum(kind='video'), min(nullif(ts,'')), max(ts) FROM items`)[0].values[0];
    const boards = rowsOf(`SELECT b.id, b.name, (SELECT count(*) FROM items i WHERE i.board=b.id), (SELECT count(*) FROM threads t WHERE t.board=b.id) FROM boards b ORDER BY 3 DESC, 4 DESC LIMIT 300`).map(([board, name, media, threads]) => ({ board, name, media, threads }));
    const years = rowsOf(`SELECT substr(ts,1,4) y, count(*) FROM items WHERE ts<>'' GROUP BY y ORDER BY y`).map(([y, n]) => ({ y, n }));
    const threads = rowsOf('SELECT count(*) FROM threads')[0][0];
    return { id: 'local', title: meta.title, platform: meta.platform, base: meta.base, status: 'ready', counts: { media: c[0], images: c[1] || 0, videos: c[2] || 0, threads, first: c[3], last: c[4] }, boards, years };
  },
  count(p) { const { sql, a } = where(p); return { total: rowsOf(`SELECT count(*) FROM items WHERE ${sql}`, a)[0][0] }; },
  items(p) {
    const { sql, a } = where(p);
    const ord = p.order === 'new' ? 'ts DESC, id DESC' : 'ts ASC, id ASC';
    const rows = rowsOf(`SELECT id,url,ts,kind,board,thumb_url,mime,length,thread FROM items WHERE ${sql} ORDER BY ${ord} LIMIT ? OFFSET ?`, [...a, p.limit || 200, p.offset || 0]);
    const out = { offset: p.offset || 0, items: rows.map(r => [r[0], resolve(r[1]), r[2], r[3], r[4], resolve(r[5]), '', r[6] || '', r[7] || 0, 'media', r[8]]) };
    if (p.total) out.total = api.count(p).total;
    return out;
  },
  seek(p) { const { sql, a } = where(p); const ts = String(p.ts).replace(/\D/g, ''); return { offset: rowsOf(`SELECT count(*) FROM items WHERE ${sql} AND ts ${p.order === 'new' ? '>' : '<'} ?`, [...a, p.order === 'new' ? ts.padEnd(14, '9') : ts.padEnd(14, '0')])[0][0] }; },
  threads(p) {
    const w = ['1=1'], a = [];
    if (p.board) { w.push('t.board=?'); a.push(p.board); }
    if (p.q) { w.push('lower(t.title) LIKE ?'); a.push('%' + String(p.q).toLowerCase() + '%'); }
    const rows = rowsOf(`SELECT t.id, t.title, t.ts, t.board, t.author, (SELECT count(*) FROM posts WHERE thread=t.id) FROM threads t WHERE ${w.join(' AND ')} ORDER BY t.ts ${p.order === 'old' ? 'ASC' : 'DESC'} LIMIT ? OFFSET ?`, [...a, p.limit || 100, p.offset || 0]);
    const total = p.total ? rowsOf(`SELECT count(*) FROM threads t WHERE ${w.join(' AND ')}`, a)[0][0] : undefined;
    return { total, offset: p.offset || 0, threads: rows.map(([id, title, ts, board, author, n]) => ({ id, title, ts, board, author, posts: n, cached: true })) };
  },
  thread(p) {
    const t = rowsOf('SELECT title, board FROM threads WHERE id=?', [p.id])[0];
    const posts = rowsOf('SELECT ext, author, subject, ts, text FROM posts WHERE thread=? ORDER BY ts, rid LIMIT 3000', [p.id]);
    const media = new Map();
    for (const [post, url, thumb, kind] of rowsOf('SELECT post, url, thumb_url, kind FROM items WHERE thread=?', [p.id])) {
      if (!media.has(post)) media.set(post, []);
      media.get(post).push({ url: resolve(url), thumb: resolve(thumb), kind });
    }
    return { title: t?.[0] || '', posts: posts.map(([ext, name, subject, ts, text]) => ({ no: ext.split(/[:p]/).pop(), name, subject, date: ts, text, media: media.get(ext) || [] })) };
  },
  setBase(p) { meta.base = String(p.base || ''); if (meta.base && !/\/$/.test(meta.base)) meta.base += '/'; return { base: meta.base }; },
  setTitle(p) { meta.title = String(p.title || ''); return { ok: true }; },
  report(p) { for (const id of p.fail || []) db.run('UPDATE items SET broken_at=? WHERE id=?', [Date.now(), id]); return { ok: true }; },
  exportRows(p) {
    const rows = rowsOf(`SELECT id,url,ts,kind,board,thumb_url,mime,length,thread FROM items WHERE broken_at IS NULL ORDER BY ts, id LIMIT ? OFFSET ?`, [p.limit, p.offset]);
    return { items: rows.map(r => [r[0], resolve(r[1]), r[2], r[3], r[4], resolve(r[5]), '', r[6] || '', r[7] || 0, 'media', r[8]]) };
  },
};

self.onmessage = async e => {
  const { id, op, args } = e.data;
  try {
    await boot();
    if (!SQL) SQL = await self.initSqlJs({ locateFile: f => new URL('../../vendor/' + f, import.meta.url).href });
    let result;
    if (op === 'load') { meta = { base: '', title: args.file.name.replace(/\.(sql|sqlite|db|gz)$/i, '') }; result = await loadDump(args.file); }
    else result = api[op](args || {});
    self.postMessage({ id, ok: true, result });
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err?.message || err) });
  }
};
