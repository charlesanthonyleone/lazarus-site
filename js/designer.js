// Live design controls. Everything is CSS variables + data attributes, so the
// exported site reproduces the exact look from the same settings object.
import { h } from './util.js';

export const THEMES = {
  nocturne: { name: 'Nocturne', bg: '#08090c', ink: '#ebe6dc', dim: '#8d887e', accent: '#c9a66b', line: '#22232a', tint: 'rgba(8,9,12,.72)' },
  ember:    { name: 'Ember',    bg: '#0e0907', ink: '#f4e8da', dim: '#9c8a7a', accent: '#e8643a', line: '#2a1d17', tint: 'rgba(14,9,7,.7)' },
  vellum:   { name: 'Vellum',   bg: '#eee8dc', ink: '#1c1814', dim: '#6f665b', accent: '#9a2f1d', line: '#d3cabb', tint: 'rgba(238,232,220,.78)' },
  signal:   { name: 'Signal',   bg: '#0a0f0e', ink: '#d9e8e0', dim: '#7c938a', accent: '#78d8ad', line: '#1a2522', tint: 'rgba(10,15,14,.72)' },
  lapis:    { name: 'Lapis',    bg: '#0b0e1d', ink: '#e7e9f6', dim: '#8a8fae', accent: '#f1c232', line: '#1f2440', tint: 'rgba(11,14,29,.72)' },
};
export const FONTS = {
  fraunces: { name: 'Fraunces', display: "'Fraunces', Georgia, serif" },
  inter: { name: 'Inter', display: "'Inter', system-ui, sans-serif" },
  mono: { name: 'Geist Mono', display: "'Geist Mono', ui-monospace, monospace" },
};
export const DEFAULT_DESIGN = { theme: 'nocturne', layout: 'mosaic', density: 180, gap: 3, radius: 0, font: 'fraunces', captions: false, motion: true, live: false };

export function applyDesign(d, root = document.documentElement) {
  const t = THEMES[d.theme] || THEMES.nocturne;
  const s = root.style;
  s.setProperty('--bg', t.bg); s.setProperty('--ink', t.ink); s.setProperty('--dim', t.dim);
  s.setProperty('--accent', d.accent || t.accent); s.setProperty('--line', t.line); s.setProperty('--tint', t.tint);
  s.setProperty('--display', (FONTS[d.font] || FONTS.fraunces).display);
  s.setProperty('--radius', d.radius + 'px'); s.setProperty('--gap', d.gap + 'px');
  root.dataset.theme = d.theme; root.dataset.motion = d.motion ? 'on' : 'off';
  root.classList.toggle('is-light', d.theme === 'vellum');
}

export class Designer {
  constructor({ design, onChange, onExport }) {
    this.d = { ...DEFAULT_DESIGN, ...design }; this.onChange = onChange;
    const row = (label, ...kids) => h('div', { class: 'ds-row' }, h('div', { class: 'ds-label' }, label), h('div', { class: 'ds-ctl' }, kids));
    const choice = (key, opts) => {
      const wrap = h('div', { class: 'ds-choice', role: 'radiogroup' });
      for (const [v, label] of opts) {
        const b = h('button', { class: 'ds-opt', role: 'radio', 'aria-checked': String(this.d[key] === v), onclick: () => { this.set({ [key]: v }); wrap.querySelectorAll('.ds-opt').forEach(x => x.setAttribute('aria-checked', String(x === b))); } }, label);
        wrap.append(b);
      }
      return wrap;
    };
    const slider = (key, min, max, step, unit = '') => {
      const out = h('output', {}, this.d[key] + unit);
      const r = h('input', { type: 'range', min, max, step, value: this.d[key], oninput: e => { out.textContent = e.target.value + unit; this.set({ [key]: Number(e.target.value) }); } });
      return [r, out];
    };
    const toggle = (key, label) => {
      const c = h('input', { type: 'checkbox', onchange: e => this.set({ [key]: e.target.checked }) }); c.checked = !!this.d[key];
      return h('label', { class: 'ds-toggle' }, c, h('span', {}, label));
    };
    const themes = h('div', { class: 'ds-themes' });
    for (const [k, t] of Object.entries(THEMES)) {
      const b = h('button', { class: 'ds-theme', 'aria-pressed': String(this.d.theme === k), style: { '--sw-bg': t.bg, '--sw-ink': t.ink, '--sw-ac': t.accent }, onclick: () => { this.set({ theme: k, accent: '' }); themes.querySelectorAll('.ds-theme').forEach(x => x.setAttribute('aria-pressed', String(x === b))); this.accent.value = t.accent; } },
        h('span', { class: 'ds-theme-sw' }, h('i', {}), h('i', {}), h('i', {})), h('span', {}, t.name));
      themes.append(b);
    }
    this.accent = h('input', { type: 'color', value: this.d.accent || THEMES[this.d.theme].accent, oninput: e => this.set({ accent: e.target.value }) });
    this.el = h('aside', { class: 'ds', 'aria-label': 'Designer', hidden: true },
      h('header', { class: 'ds-head' }, h('h3', {}, 'Designer'), h('button', { class: 'ds-x', 'aria-label': 'Close designer', onclick: () => this.toggle(false) }, '✕')),
      h('section', {}, h('div', { class: 'ds-label' }, 'Theme'), themes),
      row('Accent', this.accent),
      row('Layout', choice('layout', [['mosaic', 'Mosaic'], ['wall', 'Wall'], ['cinema', 'Cinema'], ['index', 'Index']])),
      row('Density', ...slider('density', 90, 360, 10, 'px')),
      row('Gap', ...slider('gap', 0, 16, 1, 'px')),
      row('Corners', ...slider('radius', 0, 18, 1, 'px')),
      row('Type', choice('font', Object.entries(FONTS).map(([k, f]) => [k, f.name]))),
      h('div', { class: 'ds-toggles' }, toggle('captions', 'Captions under files'), toggle('motion', 'Motion and scenery'), toggle('live', 'Also try the live web for missing files')),
      h('footer', { class: 'ds-foot' },
        h('p', {}, 'Export writes a static site: this design, the index of links, the viewer. No images or videos are inside; they keep loading from the archive.'),
        h('button', { class: 'ds-export', onclick: () => onExport?.(this.d) }, 'Export site (.zip)'),
        this.exportNote = h('p', { class: 'ds-note', 'aria-live': 'polite' })));
    document.body.append(this.el);
  }
  set(patch) { Object.assign(this.d, patch); applyDesign(this.d); this.onChange?.(this.d, patch); }
  toggle(on = this.el.hidden) { this.el.hidden = !on; document.documentElement.classList.toggle('ds-open', on); }
  destroy() { this.el.remove(); document.documentElement.classList.remove('ds-open'); }
}
