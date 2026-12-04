// Ambient scenery: drifting ash and a few embers rising, plus film grain.
// Canvas only; pauses when the tab is hidden or motion is off.
export class Scenery {
  constructor(canvas, { density = 1 } = {}) {
    this.c = canvas; this.x = canvas.getContext('2d'); this.density = density;
    this.p = []; this.t = 0;
    this.resize = () => { const d = Math.min(2, devicePixelRatio || 1); this.dpr = d; this.w = canvas.clientWidth; this.h = canvas.clientHeight; canvas.width = this.w * d; canvas.height = this.h * d; this.x.setTransform(d, 0, 0, d, 0, 0); this._seed(); };
    addEventListener('resize', this.resize); this.resize();
    this.grain = this._grain();
    this.loop = this.loop.bind(this); this.raf = requestAnimationFrame(this.loop);
  }
  _seed() {
    const n = Math.round(Math.min(160, (this.w * this.h) / 9000) * this.density);
    this.p = Array.from({ length: n }, () => this._one(true));
  }
  _one(any) {
    const ember = Math.random() < 0.14;
    return { x: Math.random() * this.w, y: any ? Math.random() * this.h : this.h + 10, r: ember ? 0.8 + Math.random() * 1.6 : 0.6 + Math.random() * 2.2,
      vy: -(ember ? 0.25 + Math.random() * 0.6 : 0.08 + Math.random() * 0.3), vx: (Math.random() - 0.5) * 0.15, ph: Math.random() * 6.28, ember, life: Math.random() };
  }
  _grain() {
    const g = document.createElement('canvas'); g.width = g.height = 160;
    const gx = g.getContext('2d'), d = gx.createImageData(160, 160);
    for (let i = 0; i < d.data.length; i += 4) { const v = Math.random() * 255; d.data[i] = d.data[i + 1] = d.data[i + 2] = v; d.data[i + 3] = 14; }
    gx.putImageData(d, 0, 0); return g;
  }
  loop(ts) {
    this.raf = requestAnimationFrame(this.loop);
    if (document.hidden || document.documentElement.dataset.motion === 'off') return;
    const { x, w, h } = this; this.t = ts / 1000;
    x.clearRect(0, 0, w, h);
    const light = document.documentElement.classList.contains('is-light');
    for (const p of this.p) {
      p.y += p.vy; p.x += p.vx + Math.sin(this.t * 0.6 + p.ph) * 0.18; p.life += 0.0015;
      if (p.y < -10) Object.assign(p, this._one(false));
      const a = Math.min(1, (h - p.y) / (h * 0.25)) * Math.min(1, p.y / (h * 0.4));
      if (p.ember) { x.fillStyle = `rgba(${light ? '170,60,30' : '236,120,60'},${0.55 * a * (0.6 + 0.4 * Math.sin(this.t * 3 + p.ph))})`; }
      else x.fillStyle = light ? `rgba(60,50,40,${0.22 * a})` : `rgba(220,210,195,${0.16 * a})`;
      x.beginPath(); x.arc(p.x, p.y, p.r, 0, 6.283); x.fill();
    }
    x.save(); x.globalCompositeOperation = light ? 'multiply' : 'screen';
    const ox = (Math.random() * 160) | 0, oy = (Math.random() * 160) | 0;
    x.fillStyle = x.createPattern(this.grain, 'repeat'); x.translate(-ox, -oy); x.fillRect(0, 0, w + 160, h + 160); x.restore();
  }
  destroy() { cancelAnimationFrame(this.raf); removeEventListener('resize', this.resize); }
}

// The landing wall: columns of real archived pictures drifting upward at different
// speeds, mostly asleep in monochrome; now and then one comes back to life.
export class Wall {
  constructor(el, urls) {
    this.el = el; this.cols = []; this.urls = urls.slice();
    const n = Math.max(3, Math.min(9, Math.round(innerWidth / 210)));
    el.style.setProperty('--cols', n);
    for (let i = 0; i < n; i++) {
      const col = document.createElement('div'); col.className = 'wall-col';
      const track = document.createElement('div'); track.className = 'wall-track';
      const pick = [];
      for (let k = 0; k < 9; k++) pick.push(this.urls[(i * 7 + k * 3) % this.urls.length]);
      for (const u of [...pick, ...pick]) {
        const f = document.createElement('div'); f.className = 'wall-pic';
        const img = new Image(); img.alt = ''; img.decoding = 'async'; img.referrerPolicy = 'no-referrer';
        img.onload = () => f.classList.add('in'); img.onerror = () => f.classList.add('dead');
        img.src = u; f.append(img); track.append(f);
      }
      col.append(track); el.append(col);
      this.cols.push({ track, y: Math.random() * 400, v: 0.12 + (i % 3) * 0.07 + Math.random() * 0.05 });
    }
    this.loop = this.loop.bind(this); this.raf = requestAnimationFrame(this.loop);
    this.wake = setInterval(() => this._wake(), 1400);
  }
  loop() {
    this.raf = requestAnimationFrame(this.loop);
    if (document.hidden || document.documentElement.dataset.motion === 'off') return;
    for (const c of this.cols) {
      const half = c.track.scrollHeight / 2 || 1;
      c.y = (c.y + c.v) % half;
      c.track.style.transform = `translate3d(0,${-c.y}px,0)`;
    }
  }
  _wake() {
    if (document.documentElement.dataset.motion === 'off') return;
    const pics = this.el.querySelectorAll('.wall-pic.in:not(.alive)');
    const vis = [...pics].filter(p => { const r = p.getBoundingClientRect(); return r.top > 60 && r.bottom < innerHeight - 60; });
    const p = vis[(Math.random() * vis.length) | 0]; if (!p) return;
    p.classList.add('alive'); setTimeout(() => p.classList.remove('alive'), 3800);
  }
  destroy() { cancelAnimationFrame(this.raf); clearInterval(this.wake); this.el.innerHTML = ''; }
}
