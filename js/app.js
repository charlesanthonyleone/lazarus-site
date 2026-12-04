import { h, fmt, $, candidates } from './util.js';
import { RemoteSource, LocalSource, SyntheticSource, listRemote } from './data.js';
import { SourceView } from './view.js';
import { Designer, applyDesign, DEFAULT_DESIGN } from './designer.js';
import { Scenery, Wall } from './scene.js';
import { exportSite } from './export.js';
import { FALLBACK_WALL } from './wall-fallback.js';

const CFG = window.LAZARUS_CONFIG || {};
const app = $('#app');
let API = CFG.api ? CFG.api.replace(/\/+$/, '').replace(/(?<!\/api)$/, '/api') : '';
let current = null, designer = null, local = null, wall = null;
const scenery = new Scenery($('#scenery'));

const loadDesign = key => { try { return { ...DEFAULT_DESIGN, ...JSON.parse(localStorage.getItem('lz:design:' + key) || '{}') }; } catch { return { ...DEFAULT_DESIGN }; } };
const saveDesign = (key, d) => { try { localStorage.setItem('lz:design:' + key, JSON.stringify(d)); } catch {} };
applyDesign(loadDesign('home'));

async function resolveApi() {
  if (API) return API;
  try { const r = await fetch('/api/health', { signal: AbortSignal.timeout(4000) }); if (r.ok) return (API = location.origin + '/api'); } catch {}
  return '';
}

function teardown() {
  current?.destroy(); current = null; designer?.destroy(); designer = null; wall?.destroy(); wall = null;
  app.innerHTML = ''; document.documentElement.classList.remove('in-source');
}

// ---------------------------------------------------------------- landing
async function landing() {
  teardown();
  applyDesign(loadDesign('home'));
  const wallEl = h('div', { class: 'wall', 'aria-hidden': 'true' });
  const input = h('input', { class: 'lp-input', type: 'text', inputmode: 'url', autocomplete: 'off', spellcheck: 'false', placeholder: 'web.archive.org/web/2009*/oldforum.net', 'aria-label': 'Wayback Machine link or site address' });
  const msg = h('p', { class: 'lp-msg', 'aria-live': 'polite' });
  const fileIn = h('input', { type: 'file', accept: '.sql,.txt,.sqlite,.db,.sqlite3', hidden: true, onchange: e => e.target.files[0] && openDump(e.target.files[0]) });
  const list = h('div', { class: 'lp-list' });
  const form = h('form', { class: 'lp-form', onsubmit: e => { e.preventDefault(); revive(input.value, msg); } },
    h('label', { class: 'lp-label', for: 'lp-in' }, 'Wayback link or site address'),
    h('div', { class: 'lp-field' }, Object.assign(input, { id: 'lp-in' }), h('button', { class: 'lp-go', type: 'submit' }, 'Revive', h('span', { 'aria-hidden': 'true' }, ' →'))),
    msg);
  app.append(
    wallEl,
    h('div', { class: 'lp-shade', 'aria-hidden': 'true' }),
    h('section', { class: 'lp' },
      h('div', { class: 'lp-top' }, h('span', { class: 'lp-brand' }, 'Lazarus'), h('span', { class: 'lp-kicker' }, 'Wayback Machine · forum dumps · image boards')),
      h('div', { class: 'lp-core' },
        h('h1', { class: 'lp-title' }, 'Lazarus'),
        h('p', { class: 'lp-lede' }, 'Paste a Wayback link or drop a forum database. The site comes back, rebuilt in your browser: every board, thread, picture and video, loading straight from the archive.'),
        form,
        h('p', { class: 'lp-alt' }, 'Or ', h('button', { class: 'lp-link', onclick: () => fileIn.click() }, 'open a database dump'), ' (phpBB, vBulletin, SMF, Wakaba, vichan, Kusaba, TinyIB · .sql or .sqlite). It is read on this computer and never uploaded.', fileIn)),
      h('div', { class: 'lp-revived' }, h('h2', {}, 'Revived'), list,
        h('p', { class: 'lp-bench' }, h('a', { href: '#/synthetic?n=1000000' }, 'Stress test: one million synthetic files'), ' · ', h('a', { href: '#/synthetic?n=100000' }, '100,000')))));
  // drag & drop anywhere
  const drop = h('div', { class: 'lp-drop', hidden: true }, h('p', {}, 'Drop the dump.'), h('span', {}, 'It stays on this computer.'));
  app.append(drop);
  let depth = 0;
  app.ondragenter = e => { if ([...e.dataTransfer.types].includes('Files')) { depth++; drop.hidden = false; } };
  app.ondragleave = () => { if (--depth <= 0) { depth = 0; drop.hidden = true; } };
  app.ondragover = e => e.preventDefault();
  app.ondrop = e => { e.preventDefault(); depth = 0; drop.hidden = true; const f = e.dataTransfer.files[0]; if (f) openDump(f); };

  const api = await resolveApi();
  let wallUrls = FALLBACK_WALL;
  if (api) {
    try {
      const sources = await listRemote(api);
      list.innerHTML = '';
      for (const s of sources) {
        list.append(h('a', { class: 'lp-src', href: '#/s/' + encodeURIComponent(s.id) },
          h('span', { class: 'lp-src-name' }, s.title || s.prefix),
          h('span', { class: 'lp-src-n' }, fmt(s.media), ' files'),
          h('span', { class: 'lp-src-st' }, s.status === 'ready' ? 'ready' : (s.note || s.status))));
      }
      if (!sources.length) list.append(h('p', { class: 'lp-none' }, 'Nothing revived on this index yet.'));
      const ws = sources.find(s => s.id === CFG.wallSource) || sources[0];
      if (ws) {
        const src = new RemoteSource(api, ws.id);
        const r = await src.items({ kind: 'image', board: ws.id === CFG.wallSource ? CFG.wallBoard : '', offset: Math.floor(Math.random() * 400), limit: 90 });
        const u = r.items.map(i => candidates(i, { thumb: true })[0]);
        if (u.length > 20) wallUrls = u;
      }
    } catch (e) { list.replaceChildren(h('p', { class: 'lp-none' }, 'The index server is offline. Dumps and the stress test still work.')); }
  } else list.replaceChildren(h('p', { class: 'lp-none' }, 'No index server configured. Dumps and the stress test still work here.'));
  wall = new Wall(wallEl, wallUrls);
}

async function revive(raw, msg) {
  const v = raw.trim();
  if (!v) { msg.textContent = 'Paste a Wayback Machine link or a site address first.'; return; }
  const api = await resolveApi();
  if (!api) { msg.textContent = 'This page has no index server. Wayback sites are listed by the index server; database dumps work without one.'; return; }
  let prefix = v.replace(/^https?:\/\/web\.archive\.org\/web\/[^/]+\//i, '').replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\*+$/, '');
  if (!prefix.includes('/')) prefix += '/';
  const id = prefix.replace(/[?#].*$/, '').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 60);
  msg.textContent = 'Looking in the index…';
  try {
    const sources = await listRemote(api);
    const hit = sources.find(s => s.id === id || prefix.toLowerCase().startsWith(s.prefix));
    if (hit) { location.hash = '#/s/' + encodeURIComponent(hit.id); return; }
    const key = localStorage.getItem('lz:key') || prompt('Indexing a new site uses the archive politely and is limited to the owner of this index.\n\nOwner key:');
    if (!key) { msg.textContent = 'Not indexed yet. Only the owner of this index can add new sites.'; return; }
    const r = await fetch(api + '/sources', { method: 'POST', headers: { 'content-type': 'application/json', 'x-lazarus-key': key }, body: JSON.stringify({ url: v }) });
    const j = await r.json();
    if (!r.ok) { if (r.status === 401) localStorage.removeItem('lz:key'); msg.textContent = j.error; return; }
    localStorage.setItem('lz:key', key);
    msg.textContent = j.started ? 'Listing captures from the Wayback Machine. Files appear as they are found.' : `Queued behind ${j.busy}.`;
    setTimeout(() => { location.hash = '#/s/' + encodeURIComponent(j.id); }, 900);
  } catch (e) { msg.textContent = 'Could not reach the index: ' + e.message; }
}

// ---------------------------------------------------------------- dumps
async function openDump(file) {
  teardown();
  const bar = h('i', { class: 'pv-bar' });
  const note = h('p', { class: 'pv-note' }, 'Starting the reader…');
  const panel = h('section', { class: 'pv' },
    h('p', { class: 'pv-kicker' }, 'Reading on this computer · nothing is uploaded'),
    h('h1', { class: 'pv-title' }, file.name),
    h('div', { class: 'pv-progress' }, bar), note);
  app.append(panel);
  local?.worker.terminate();
  local = new LocalSource();
  local.onprogress = m => { bar.style.transform = `scaleX(${Math.min(1, m.pct || 0)})`; note.textContent = m.phase === 'linking' ? 'Linking posts, threads and files…' : `${Math.round((m.pct || 0) * 100)}% read${m.rows ? ' · ' + fmt(m.rows) + ' rows' : ''}`; };
  let res;
  try { res = await local.load(file); }
  catch (e) { note.textContent = 'Could not read this file: ' + e.message; return; }
  privacyReview(file, res, panel);
}

function privacyReview(file, res, panel) {
  const PL = { phpbb: 'phpBB', vbulletin: 'vBulletin', smf: 'SMF', wakaba: 'Wakaba', vichan: 'vichan', kusaba: 'Kusaba', tinyib: 'TinyIB', unknown: 'an unknown schema' };
  const base = h('input', { class: 'pv-base', type: 'url', value: res.base || '', placeholder: 'http://oldforum.example.com/', 'aria-label': 'Original site address' });
  const tables = h('div', { class: 'pv-tables' });
  for (const t of res.report) {
    tables.append(h('div', { class: 'pv-table' },
      h('div', { class: 'pv-tname' }, h('b', {}, t.table), h('span', {}, fmt(t.rows) + ' rows')),
      t.noColumns ? h('p', { class: 'pv-warn' }, 'No column names in this dump (no CREATE TABLE); rows skipped.') : null,
      t.stripped.length ? h('p', { class: 'pv-stripped' }, h('span', {}, 'Removed '), ...t.stripped.map(c => h('s', {}, c))) : null,
      t.kept.length ? h('p', { class: 'pv-kept' }, h('span', {}, 'Kept '), t.kept.join(', ')) : null,
      t.ignored.length ? h('p', { class: 'pv-ignored' }, `${t.ignored.length} other columns not read`) : null));
  }
  const samples = h('div', { class: 'pv-samples' }, ...res.samples.map(s => h('blockquote', {}, h('cite', {}, [s.author || 'Anonymous', s.title].filter(Boolean).join(' — ')), h('p', {}, s.text))));
  const c = res.counts;
  panel.replaceChildren(
    h('p', { class: 'pv-kicker' }, 'Read on this computer · nothing was uploaded'),
    h('h1', { class: 'pv-title' }, res.sitename || file.name),
    h('p', { class: 'pv-lede' }, `Found ${PL[res.platform] || res.platform}: ${fmt(c.boards)} sections, ${fmt(c.threads)} threads, ${fmt(c.posts)} posts, ${fmt(c.media)} pictures and videos.`,
      ' Emails, IP addresses, password hashes, salts and session data were dropped while reading and never stored. Emails and IPs inside post text are blanked.'),
    h('div', { class: 'pv-grid' },
      h('div', {}, h('h2', {}, 'What was kept'), tables),
      h('div', {},
        h('h2', {}, 'How it will read'), samples.childNodes.length ? samples : h('p', { class: 'pv-ignored' }, 'No post text found.'),
        h('h2', {}, 'Original site address'),
        h('p', { class: 'pv-ignored' }, `${fmt(c.relative)} files use paths relative to the old site. Lazarus finds them on the Wayback Machine under this address.`),
        base,
        h('div', { class: 'pv-actions' },
          h('button', { class: 'lp-go', onclick: async () => { await local.setBase(base.value.trim()); await local.setTitle(res.sitename || file.name.replace(/\.[^.]+$/, '')); location.hash = '#/local'; } }, 'Revive it', h('span', { 'aria-hidden': 'true' }, ' →')),
          h('button', { class: 'lp-link', onclick: () => { local.worker.terminate(); local = null; location.hash = '#/'; landing(); } }, 'Cancel and forget the file')))));
}

// ---------------------------------------------------------------- source page
async function openSource(source, key) {
  teardown();
  document.documentElement.classList.add('in-source');
  const design = loadDesign(key);
  applyDesign(design);
  let info;
  try { info = await source.info(); }
  catch (e) { app.append(h('section', { class: 'pv' }, h('h1', { class: 'pv-title' }, 'Not found'), h('p', {}, e.message), h('a', { href: '#/' }, '← Back'))); return; }
  if (source.kind === 'local' && !info.title) info.title = 'Local dump';
  designer = new Designer({
    design,
    onChange: d => { saveDesign(key, d); current?.setDesign(d); },
    onExport: async d => {
      designer.exportNote.textContent = 'Starting…';
      try {
        const r = await exportSite({ source, info, design: d, api: API, onProgress: t => designer.exportNote.textContent = t });
        const a = h('a', { href: URL.createObjectURL(r.blob), download: (info.title || 'lazarus-site').replace(/[^a-z0-9]+/gi, '-').toLowerCase() + '-revived.zip' });
        document.body.append(a); a.click(); a.remove();
        designer.exportNote.textContent = `Exported ${fmt(r.items)} files${r.threads ? `, ${fmt(r.threads)} threads` : ''} · ${(r.bytes / 1048576).toFixed(1)} MB`;
      } catch (e) { designer.exportNote.textContent = 'Export failed: ' + e.message; }
    },
  });
  current = new SourceView(app, { source, info, design, designer, onHome: () => { location.hash = '#/'; } });
  window.__lz = current;
}

async function route() {
  const hash = location.hash || '#/';
  const [path, qs] = hash.slice(1).split('?');
  const params = new URLSearchParams(qs || '');
  if (path.startsWith('/s/')) {
    const api = await resolveApi();
    if (!api) { landing(); return; }
    await openSource(new RemoteSource(api, decodeURIComponent(path.slice(3))), path.slice(3));
    const at = Number(params.get('at'));
    if (at > 0 && current?.grid) setTimeout(() => current.grid.scrollToIndex(at), 400);
    return;
  }
  if (path === '/local') { if (!local) { location.hash = '#/'; return; } return openSource(local, 'local'); }
  if (path === '/synthetic') {
    const n = Math.min(5_000_000, Number(params.get('n')) || 1_000_000);
    let pool = [];
    if (params.get('real') === '1') { const api = await resolveApi(); if (api) { try { const r = await new RemoteSource(api, CFG.wallSource).items({ kind: 'image', board: CFG.wallBoard, limit: 400 }); pool = r.items; } catch {} } }
    return openSource(new SyntheticSource(n, pool), 'synthetic');
  }
  return landing();
}
addEventListener('hashchange', route);
route();
