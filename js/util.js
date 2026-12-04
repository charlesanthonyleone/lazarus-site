export const $ = (sel, el = document) => el.querySelector(sel);
export const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') for (const [sk, sv] of Object.entries(v)) sk.startsWith('--') ? el.style.setProperty(sk, sv) : (el.style[sk] = sv);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'text') el.textContent = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
};
export const fmt = n => (n == null ? '—' : Number(n).toLocaleString('en-US'));
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const tsDate = ts => {
  if (!ts || ts.length < 4) return '';
  const y = ts.slice(0, 4), m = Number(ts.slice(4, 6)), d = Number(ts.slice(6, 8));
  return m ? `${MONTHS[m - 1]} ${d ? d + ', ' : ''}${y}` : y;
};
export const fileName = u => { try { return decodeURIComponent(new URL(u).pathname.split('/').pop().replace(/\.unknown$/, '')) || u; } catch { return String(u).split('/').pop(); } };
export const host = u => { try { return new URL(u).host.replace(/^www\./, ''); } catch { return ''; } };
export const bytes = n => !n ? '' : n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(0) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
export const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

// Wayback URL helpers. im_ / id_ return the raw file without the archive toolbar.
export function archived(url, ts, kind = 'image') {
  if (!url) return '';
  if (!/^https?:/i.test(url)) return url;                       // relative / data / blob
  if (/^https?:\/\/web\.archive\.org\/web\//i.test(url)) return url;
  const flag = kind === 'video' ? 'id_' : 'im_';
  return `https://web.archive.org/web/${ts || '2'}${flag}/${url}`;
}
export function captureLink(url, ts) { return `https://web.archive.org/web/${ts || '*'}/${url}`; }
// Fallback chain for one media item: exact capture -> nearest/latest capture -> (optional) live original
export function candidates(item, { live = false, thumb = false } = {}) {
  const [, url, ts, kind, , turl, tts] = item;
  const out = [];
  const isRemote = /^https?:/i.test(url);
  if (thumb && turl) { out.push(archived(turl, tts || ts, 'image')); }
  if (!isRemote) { out.push(url); return out; }
  out.push(archived(url, ts, kind));
  out.push(archived(url, '2', kind));
  if (thumb && turl && !out.includes(archived(turl, '2'))) out.push(archived(turl, '2', 'image'));
  if (live) out.push(url);
  return [...new Set(out)];
}
