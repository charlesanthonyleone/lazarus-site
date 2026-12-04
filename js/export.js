// Builds the downloadable static site. Contains links and text only; media stay on the archive.
import { Zip } from './zip.js';

const CHUNK = 5000;
const js = (fn, ...args) => `${fn}(${args.map(a => JSON.stringify(a)).join(',')});\n`;

export async function exportSite({ source, info, design, cap = 250000, api, onProgress }) {
  const zip = new Zip();
  const total = Math.min(cap, info.counts?.media || 0);
  const items = [];
  const step = 500;
  for (let off = 0; off < total; off += step) {
    const r = source.exportRows ? await source.exportRows({ offset: off, limit: Math.min(step, total - off) }) : await source.items({ kind: 'media', order: 'old', offset: off, limit: Math.min(step, total - off), since: 0 });
    items.push(...r.items);
    onProgress?.(`Collecting the index: ${items.length.toLocaleString('en-US')} of ${total.toLocaleString('en-US')}`);
    if (r.items.length < Math.min(step, total - off)) break;
  }
  const chunks = Math.ceil(items.length / CHUNK);
  for (let n = 0; n < chunks; n++) zip.add(`data/items-${String(n).padStart(5, '0')}.js`, js('LZ.chunk', n, items.slice(n * CHUNK, (n + 1) * CHUNK)));

  // threads
  let threads = [], postIndex = {};
  if (info.counts?.threads) {
    for (let off = 0; off < Math.min(info.counts.threads, 100000); off += 500) {
      const r = await source.threads({ offset: off, limit: 500, order: 'old' });
      threads.push(...r.threads.map(t => ({ id: t.id, title: t.title || '', url: t.url || '', ts: t.ts, board: t.board, posts: t.posts || 0, thread: t.thread || '' })));
      onProgress?.(`Collecting threads: ${threads.length.toLocaleString('en-US')}`);
      if (r.threads.length < 500) break;
    }
    zip.add('data/threads.js', js('LZ.threadList', threads));
    if (source.kind === 'local') {
      // full thread text is inside a local dump: ship it in files of 250 threads
      for (let i = 0, n = 0; i < threads.length; i += 250, n++) {
        const map = {};
        for (const t of threads.slice(i, i + 250)) { map[t.id] = await source.thread(t.id); postIndex[t.id] = n; }
        zip.add(`data/posts-${String(n).padStart(5, '0')}.js`, js('LZ.posts', n, map));
        onProgress?.(`Writing posts: ${Math.min(i + 250, threads.length).toLocaleString('en-US')} of ${threads.length.toLocaleString('en-US')} threads`);
      }
    }
  }
  const manifest = {
    version: 1, exportedAt: new Date().toISOString(), total: items.length, chunkSize: CHUNK, chunks,
    threads: threads.length, postIndex, design,
    api: source.kind === 'remote' ? api : '', sourceId: source.kind === 'remote' ? source.id : '',
    info: { ...info, counts: { ...info.counts, media: items.length, threads: threads.length } },
  };
  zip.add('data/manifest.js', `window.LZ_MANIFEST = ${JSON.stringify(manifest)};\n`);
  onProgress?.('Packing the viewer');
  const get = async p => new Uint8Array(await (await fetch(new URL(p, location.href))).arrayBuffer());
  zip.add('assets/lazarus.css', await get('css/lazarus.css'));
  zip.add('assets/lazarus-runtime.js', await get('runtime/lazarus-runtime.js'));
  const fonts = new Set(['Inter.woff2', 'GeistMono.woff2']);
  if (design.font === 'fraunces') fonts.add('Fraunces.woff2');
  for (const f of fonts) zip.add('fonts/' + f, await get('fonts/' + f));
  const title = (info.title || 'Revived site').replace(/[<>&"]/g, '');
  zip.add('index.html', `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><meta name="referrer" content="no-referrer">
<link rel="stylesheet" href="assets/lazarus.css"></head>
<body class="is-export"><canvas id="scenery" aria-hidden="true"></canvas><main id="app"></main>
<script src="data/manifest.js"></script><script src="assets/lazarus-runtime.js"></script>
</body></html>`);
  zip.add('README.txt', `${title}\n\nRebuilt with Lazarus on ${new Date().toDateString()}.\nOpen index.html, or upload this folder to GitHub Pages or any static host.\nNo images or videos are stored here: they load from the Internet Archive (web.archive.org) when viewed.\n${items.length.toLocaleString('en-US')} files indexed${threads.length ? `, ${threads.length.toLocaleString('en-US')} threads` : ''}.\n`);
  onProgress?.('Compressing');
  const blob = await zip.blob();
  return { blob, items: items.length, threads: threads.length, bytes: blob.size };
}
