// Full-screen image + video viewer: keyboard nav, wheel/pinch zoom, drag pan, swipe.
import { h, candidates, archived, captureLink, tsDate, fileName, host, bytes } from './util.js';

export class Viewer {
  constructor({ live = false } = {}) {
    this.live = live;
    this.el = h('div', { class: 'lv', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Media viewer', hidden: true });
    this.backdrop = h('div', { class: 'lv-backdrop' });
    this.stageEl = h('div', { class: 'lv-stage' });
    this.meta = h('div', { class: 'lv-meta' });
    this.count = h('div', { class: 'lv-count' });
    const btn = (cls, label, fn, txt) => h('button', { class: 'lv-btn ' + cls, 'aria-label': label, title: label, onclick: e => { e.stopPropagation(); fn(); } }, txt);
    this.prevBtn = btn('lv-prev', 'Previous (←)', () => this.step(-1), '‹');
    this.nextBtn = btn('lv-next', 'Next (→)', () => this.step(1), '›');
    this.el.append(this.backdrop, this.stageEl, this.prevBtn, this.nextBtn,
      h('div', { class: 'lv-top' }, this.count, h('div', { class: 'lv-tools' },
        btn('', 'Zoom out (−)', () => this.zoomBy(1 / 1.4), '−'), btn('', 'Zoom in (+)', () => this.zoomBy(1.4), '+'),
        btn('', 'Fit (0)', () => this.fit(), 'Fit'), btn('lv-close', 'Close (Esc)', () => this.close(), '✕'))),
      this.meta);
    document.body.append(this.el);
    this.el.addEventListener('click', e => { if (e.target === this.stageEl || e.target === this.backdrop) this.close(); });
    this.onKey = e => {
      if (this.el.hidden) return;
      const k = e.key;
      if (k === 'Escape') this.close();
      else if (k === 'ArrowRight' || k === 'j') this.step(1);
      else if (k === 'ArrowLeft' || k === 'k') this.step(-1);
      else if (k === '+' || k === '=') this.zoomBy(1.4);
      else if (k === '-') this.zoomBy(1 / 1.4);
      else if (k === '0') this.fit();
      else if (k === ' ' && this.video) { e.preventDefault(); this.video.paused ? this.video.play() : this.video.pause(); }
      else if (k === 'i') this.el.classList.toggle('no-meta');
      else return;
      e.preventDefault();
    };
    addEventListener('keydown', this.onKey);
    this._gestures();
  }
  // provider: {count: number, get(i): Promise<{item}>}
  async open(provider, index) {
    this.provider = provider; this.index = index;
    this.el.hidden = false; document.documentElement.classList.add('lv-open');
    requestAnimationFrame(() => this.el.classList.add('is-open'));
    this.lastFocus = document.activeElement;
    await this.show();
    this.el.focus?.();
  }
  close() {
    this.el.classList.remove('is-open');
    this._clear();
    setTimeout(() => { this.el.hidden = true; document.documentElement.classList.remove('lv-open'); }, 220);
    this.lastFocus?.focus?.();
    this.onclose?.(this.index);
  }
  step(n) {
    const c = this.provider.count;
    const i = this.index + n;
    if (i < 0 || i >= c) { this.stageEl.animate([{ transform: `translateX(${n * -14}px)` }, { transform: 'none' }], { duration: 220, easing: 'ease-out' }); return; }
    this.index = i; this.show(n);
  }
  _clear() { if (this.video) { this.video.pause(); this.video.removeAttribute('src'); this.video.load(); } this.video = null; this.img = null; }
  async show(dir = 0) {
    const token = this.token = Symbol();
    const { item } = await this.provider.get(this.index);
    if (token !== this.token) return;
    this._clear();
    this.stageEl.innerHTML = '';
    this.count.textContent = `${(this.index + 1).toLocaleString('en-US')} / ${this.provider.count.toLocaleString('en-US')}`;
    this.prevBtn.disabled = this.index <= 0; this.nextBtn.disabled = this.index >= this.provider.count - 1;
    if (!item) { this.stageEl.append(h('p', { class: 'lv-note' }, 'This item is still loading from the index…')); return; }
    this.item = item;
    const [id, url, ts, kind, board, turl, tts, mime, length] = item;
    const wrap = h('div', { class: 'lv-frame' + (dir ? ' from-' + (dir > 0 ? 'right' : 'left') : '') });
    this.stageEl.append(wrap);
    const full = candidates(item, { live: this.live });
    this.meta.innerHTML = '';
    this.meta.append(
      h('div', { class: 'lv-title' }, fileName(url)),
      h('div', { class: 'lv-sub' }, [tsDate(ts) && 'Captured ' + tsDate(ts), board && '/' + board + '/', bytes(length), host(url)].filter(Boolean).join('  ·  ')),
      h('div', { class: 'lv-links' },
        /^https?:/.test(url) ? h('a', { href: captureLink(url, ts), target: '_blank', rel: 'noopener noreferrer' }, 'Open on the Wayback Machine ↗') : null,
        h('a', { href: full[0], target: '_blank', rel: 'noopener noreferrer' }, 'Raw file ↗'),
        item[10] && this.onThread ? h('button', { class: 'lv-thread', onclick: () => { const t = item[10]; this.close(); this.onThread(t); } }, 'Open its thread →') : null));
    if (kind === 'video') {
      const v = h('video', { class: 'lv-video', controls: true, autoplay: true, playsinline: true, preload: 'auto' });
      let k = 0;
      v.onerror = () => { k++; if (k < full.length) v.src = full[k]; else wrap.replaceChildren(h('p', { class: 'lv-note' }, 'The archive has no playable copy of this video.')); };
      v.src = full[0];
      wrap.append(v); this.video = v;
      this.zoom = 1;
    } else {
      // show the thumbnail instantly (already cached by the grid), then swap in the full file
      const img = h('img', { class: 'lv-img', alt: fileName(url), draggable: 'false', referrerpolicy: 'no-referrer' });
      if (turl) { img.src = archived(turl, tts || ts); img.classList.add('is-thumb'); }
      const loader = new Image(); loader.referrerPolicy = 'no-referrer';
      let k = 0;
      loader.onload = () => { if (token !== this.token) return; img.src = loader.src; img.classList.remove('is-thumb'); this._size(img, loader.naturalWidth, loader.naturalHeight); this.fit(true); };
      loader.onerror = () => { k++; if (k < full.length) loader.src = full[k]; else if (!turl) wrap.replaceChildren(h('p', { class: 'lv-note' }, 'The archive has no copy of this file.')); else { img.classList.remove('is-thumb'); this._size(img, img.naturalWidth, img.naturalHeight); wrap.append(h('p', { class: 'lv-note lv-note-low' }, 'Only the thumbnail survived.')); } };
      img.onload = () => { if (img.classList.contains('is-thumb')) this._size(img, img.naturalWidth, img.naturalHeight); };
      loader.src = full[0];
      wrap.append(img); this.img = img;
      this.fit(true);
    }
    // warm the next item
    this.provider.get(this.index + 1).then(({ item: nx }) => { if (nx && nx[3] !== 'video') { const p = new Image(); p.referrerPolicy = 'no-referrer'; p.src = candidates(nx)[0]; } }).catch(() => {});
  }
  // Fit the picture to the stage; small survivors (thumbnails) are enlarged up to 3x.
  _size(img, nw, nh) {
    if (!nw || !nh) return;
    const r = this.stageEl.getBoundingClientRect();
    const s = Math.min(r.width / nw, r.height / nh, nw < 600 ? 3 : 1);
    img.style.width = Math.round(nw * s) + 'px'; img.style.height = Math.round(nh * s) + 'px';
  }
  // ---------- zoom / pan ----------
  fit(silent) { this.zoom = 1; this.px = 0; this.py = 0; this._apply(!silent); }
  zoomBy(f, cx, cy) {
    if (!this.img) return;
    const z = Math.min(12, Math.max(1, this.zoom * f));
    const r = this.stageEl.getBoundingClientRect();
    cx = (cx ?? r.left + r.width / 2) - (r.left + r.width / 2); cy = (cy ?? r.top + r.height / 2) - (r.top + r.height / 2);
    this.px = cx - (cx - this.px) * (z / this.zoom); this.py = cy - (cy - this.py) * (z / this.zoom);
    this.zoom = z; if (z === 1) { this.px = this.py = 0; }
    this._apply(true);
  }
  _apply(anim) {
    if (!this.img) return;
    this.img.style.transition = anim ? 'transform .18s ease-out' : 'none';
    this.img.style.transform = `translate(${this.px}px,${this.py}px) scale(${this.zoom})`;
    this.el.classList.toggle('is-zoomed', this.zoom > 1);
  }
  _gestures() {
    const s = this.stageEl;
    s.addEventListener('wheel', e => { if (!this.img) return; e.preventDefault(); this.zoomBy(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX, e.clientY); }, { passive: false });
    s.addEventListener('dblclick', e => { if (!this.img) return; this.zoom > 1 ? this.fit() : this.zoomBy(2.5, e.clientX, e.clientY); });
    const pts = new Map(); let start = null, pinch = null;
    s.addEventListener('pointerdown', e => {
      if (e.target.tagName === 'VIDEO') return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); s.setPointerCapture(e.pointerId);
      if (pts.size === 1) start = { x: e.clientX, y: e.clientY, px: this.px, py: this.py, t: performance.now() };
      if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), z: this.zoom }; }
    });
    s.addEventListener('pointermove', e => {
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 2 && pinch && this.img) {
        const [a, b] = [...pts.values()];
        const z = Math.min(12, Math.max(1, pinch.z * Math.hypot(a.x - b.x, a.y - b.y) / pinch.d));
        this.zoomBy(z / this.zoom, (a.x + b.x) / 2, (a.y + b.y) / 2);
      } else if (pts.size === 1 && start && this.zoom > 1) {
        this.px = start.px + e.clientX - start.x; this.py = start.py + e.clientY - start.y; this._apply(false);
      }
    });
    const up = e => {
      if (pts.size === 1 && start && this.zoom === 1) {
        const dx = e.clientX - start.x, dy = e.clientY - start.y, dt = performance.now() - start.t;
        if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5 && dt < 600) this.step(dx < 0 ? 1 : -1);
        else if (dy > 110 && Math.abs(dy) > Math.abs(dx) * 1.5 && dt < 600) this.close();
      }
      pts.delete(e.pointerId); if (pts.size < 2) pinch = null; if (!pts.size) start = null;
    };
    s.addEventListener('pointerup', up); s.addEventListener('pointercancel', up);
  }
}
