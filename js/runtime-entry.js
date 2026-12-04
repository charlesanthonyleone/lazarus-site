// Entry for exported sites (bundled to web/runtime/lazarus-runtime.js by esbuild).
import { StaticSource } from './static-source.js';
import { SourceView } from './view.js';
import { applyDesign, DEFAULT_DESIGN } from './designer.js';
import { Scenery } from './scene.js';

const m = window.LZ_MANIFEST;
const design = { ...DEFAULT_DESIGN, ...(m.design || {}) };
applyDesign(design);
document.title = m.info.title + ' · revived';
const src = new StaticSource(m);
if (design.motion) new Scenery(document.getElementById('scenery'), { density: 0.5 });
new SourceView(document.getElementById('app'), { source: src, info: m.info, design, readonly: true });
