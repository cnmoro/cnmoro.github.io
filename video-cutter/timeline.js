// The timeline: ruler, thumbnails, selected parts and playhead on a canvas,
// plus a small overview of the whole video for moving around when zoomed in.
import { formatTime } from './ranges.js';

const HEIGHT = 104;
const STRIP = 26;
const STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
const MIN_SPAN = 1;
const COLORS = { part: '#8ee66b', pending: '#ffb454', snap: '#6fb6ff' };

export class Timeline {
  constructor(canvas, overview, handlers) {
    this.canvas = canvas;
    this.overview = overview;
    this.handlers = handlers;
    this.cache = new Map();
    this.generation = 0;
    this.reset(0, 16 / 9, null);
    this.#listen();
    new ResizeObserver(() => this.redraw()).observe(canvas);
  }

  reset(duration, aspect, thumbnail) {
    this.duration = duration;
    this.aspect = aspect;
    this.thumbnail = thumbnail;
    this.thumbWidth = Math.round(Math.min(180, Math.max(34, (HEIGHT - STRIP) * aspect)));
    this.start = 0;
    this.span = duration;
    this.playhead = 0;
    this.ranges = [];
    this.pending = null;
    this.snaps = [];
    this.cache.clear();
    this.wanted = [];
    this.loading = false;
    this.generation++;
    this.redraw();
  }

  set(state) {
    Object.assign(this, state);
    this.redraw();
  }

  setPlayhead(t, follow) {
    this.playhead = t;
    if (follow && (t < this.start || t > this.start + this.span)) this.#view(t - this.span * 0.05, this.span);
    this.redraw();
  }

  /** factor > 1 zooms in, keeping the time at `anchor` where it is on screen. */
  zoom(factor, anchor = this.playhead) {
    const span = Math.min(this.duration, Math.max(Math.min(MIN_SPAN, this.duration), this.span / factor));
    const at = anchor >= this.start && anchor <= this.start + this.span ? (anchor - this.start) / this.span : 0.5;
    this.#view(anchor - at * span, span);
    this.redraw();
  }

  fit() {
    this.#view(0, this.duration);
    this.redraw();
  }

  get zoomed() {
    return this.span < this.duration - 1e-6;
  }

  #view(start, span) {
    this.span = span;
    this.start = Math.min(Math.max(0, start), Math.max(0, this.duration - span));
  }

  redraw() {
    if (this.queued) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      this.#draw();
      this.#drawOverview();
      this.#loadThumbnails();
    });
  }

  #context(canvas) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, width, height);
    return [g, width, height];
  }

  #x(t, width) {
    return ((t - this.start) / this.span) * width;
  }

  #draw() {
    const [g, width] = this.#context(this.canvas);
    if (!this.duration || !width) return;
    const scale = width / this.span;
    const strip = HEIGHT - STRIP;

    // Ruler
    const step = STEPS.find((s) => s * scale >= 74) || STEPS[STEPS.length - 1];
    g.fillStyle = '#8c97a8';
    g.strokeStyle = 'rgba(255,255,255,0.18)';
    g.font = '11px ui-monospace, Menlo, Consolas, monospace';
    g.textBaseline = 'middle';
    g.lineWidth = 1;
    for (let i = Math.ceil(this.start / step - 1e-6); i * step <= this.start + this.span + 1e-6; i++) {
      const x = Math.round(this.#x(i * step, width)) + 0.5;
      g.beginPath();
      g.moveTo(x, 17);
      g.lineTo(x, STRIP - 2);
      g.stroke();
      const label = formatTime(i * step, step < 1 ? 1 : 0);
      const w = g.measureText(label).width;
      g.fillText(label, Math.min(width - w, Math.max(0, x - w / 2)), 9);
    }

    // Thumbnails, on a grid fixed to the video so that panning reuses them.
    g.fillStyle = '#10141b';
    g.fillRect(0, STRIP, width, strip);
    const slot = this.thumbWidth / scale;
    this.wanted = [];
    for (let i = Math.floor(this.start / slot); i * slot < this.start + this.span; i++) {
      const t = Math.min(Math.max(0, this.duration - 0.05), (i + 0.5) * slot);
      const key = t.toFixed(2);
      let image = this.cache.get(key);
      if (image === undefined) {
        this.wanted.push(t);
        let best = Infinity;
        for (const [k, v] of this.cache) {
          if (v && Math.abs(k - t) < best) [best, image] = [Math.abs(k - t), v];
        }
      }
      if (!image) continue;
      const x = this.#x(i * slot, width);
      const w = Math.min(this.thumbWidth, this.#x(this.duration, width) - x);
      if (w > 0) g.drawImage(image, 0, 0, (image.width * w) / this.thumbWidth, image.height, x, STRIP, w, strip);
    }

    // Everything outside the selection is dimmed once there is a selection.
    const kept = this.pending === null ? this.ranges : [...this.ranges, this.#pendingRange()];
    if (kept.length) {
      g.fillStyle = 'rgba(6,8,11,0.66)';
      let from = 0;
      for (const [a, b] of [...kept].sort((p, q) => p[0] - q[0])) {
        if (a > from) g.fillRect(this.#x(from, width), STRIP, this.#x(a, width) - this.#x(from, width), strip);
        from = Math.max(from, b);
      }
      g.fillRect(this.#x(from, width), STRIP, width - this.#x(from, width), strip);
    }

    const block = ([a, b], color, handles) => {
      const x1 = this.#x(a, width);
      const x2 = Math.max(x1 + 2, this.#x(b, width));
      g.fillStyle = color + '2e';
      g.fillRect(x1, STRIP, x2 - x1, strip);
      g.fillStyle = color;
      g.fillRect(x1, STRIP, x2 - x1, 3);
      g.fillRect(x1, HEIGHT - 3, x2 - x1, 3);
      if (!handles) return;
      for (const [x, dir] of [[x1, 1], [x2, -1]]) {
        g.fillStyle = color;
        g.fillRect(dir > 0 ? x : x - 7, STRIP, 7, strip);
        g.fillStyle = 'rgba(0,0,0,0.45)';
        g.fillRect((dir > 0 ? x : x - 7) + 2.75, STRIP + strip / 2 - 9, 1.5, 18);
      }
    };

    // Instant mode: the extra bit kept in front of a part, back to the keyframe.
    for (const [from, to] of this.snaps) {
      g.fillStyle = COLORS.snap + '66';
      g.fillRect(this.#x(from, width), STRIP, this.#x(to, width) - this.#x(from, width), strip);
    }
    for (const range of this.ranges) block(range, COLORS.part, true);
    if (this.pending !== null) block(this.#pendingRange(), COLORS.pending, false);

    // Playhead
    const x = this.#x(this.playhead, width);
    if (x >= -1 && x <= width + 1) {
      g.fillStyle = '#fff';
      g.fillRect(Math.min(width - 2, Math.max(0, x - 1)), 14, 2, HEIGHT - 14);
      g.beginPath();
      g.moveTo(x - 6, 14);
      g.lineTo(x + 6, 14);
      g.lineTo(x, 24);
      g.fill();
    }
  }

  #pendingRange() {
    return [Math.min(this.pending, this.playhead), Math.max(this.pending, this.playhead)];
  }

  #drawOverview() {
    this.overview.style.visibility = this.zoomed ? 'visible' : 'hidden';
    const [g, width, height] = this.#context(this.overview);
    if (!this.duration || !this.zoomed) return;
    const x = (t) => (t / this.duration) * width;
    g.fillStyle = '#161b24';
    g.fillRect(0, 4, width, height - 8);
    g.fillStyle = COLORS.part;
    for (const [a, b] of this.ranges) g.fillRect(x(a), 4, Math.max(2, x(b) - x(a)), height - 8);
    g.fillStyle = '#fff';
    g.fillRect(x(this.playhead) - 1, 2, 2, height - 4);
    g.strokeStyle = '#e9edf3';
    g.lineWidth = 1.5;
    g.strokeRect(x(this.start) + 0.75, 1, Math.max(8, x(this.span)) - 1.5, height - 2);
  }

  async #loadThumbnails() {
    if (this.loading || !this.thumbnail) return;
    this.loading = true;
    const generation = this.generation;
    while (generation === this.generation && this.wanted.length) {
      const t = this.wanted.shift();
      const key = t.toFixed(2);
      if (this.cache.has(key)) continue;
      let image = null;
      try {
        image = await this.thumbnail(t);
      } catch (error) {
        console.warn('thumbnail', error);
      }
      if (generation !== this.generation) return;
      this.cache.set(key, image);
      if (this.cache.size > 500) this.cache.delete(this.cache.keys().next().value);
      this.redraw();
    }
    this.loading = false;
  }

  #listen() {
    const canvas = this.canvas;
    const pointers = new Map();
    let drag = null;
    let pinch = 0;

    const local = (e) => e.clientX - canvas.getBoundingClientRect().left;
    const time = (x) => Math.min(this.duration, Math.max(0, this.start + (x / canvas.clientWidth) * this.span));

    const handleAt = (x, y, tolerance) => {
      if (y < STRIP) return null;
      let best = null;
      this.ranges.forEach((range, index) => {
        for (const side of [0, 1]) {
          // Each handle is grabbed by the middle of its bar, which sits inside the part.
          const centre = this.#x(range[side], canvas.clientWidth) + (side ? -3.5 : 3.5);
          const distance = Math.abs(x - centre);
          if (distance <= tolerance && (!best || distance < best.distance)) best = { index, side, distance };
        }
      });
      return best;
    };

    const move = (x) => {
      // Dragging past either side scrolls the view.
      const width = canvas.clientWidth;
      if (this.zoomed && (x < 12 || x > width - 12)) this.#view(this.start + (x < 12 ? -1 : 1) * this.span * 0.02, this.span);
      const t = time(x);
      if (drag === 'scrub') this.handlers.seek(t);
      else this.handlers.edge(drag.index, drag.side, t);
      this.redraw();
    };

    canvas.addEventListener('pointerdown', (e) => {
      if (!this.duration || (e.pointerType === 'mouse' && e.button !== 0)) return;
      canvas.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, local(e));
      if (pointers.size === 2) {
        if (drag && drag !== 'scrub') this.handlers.edgeEnd();
        drag = null;
        const [a, b] = [...pointers.values()];
        pinch = Math.abs(a - b);
        return;
      }
      const y = e.clientY - canvas.getBoundingClientRect().top;
      drag = handleAt(local(e), y, e.pointerType === 'mouse' ? 7 : 18) || 'scrub';
      this.handlers.grab();
      if (drag === 'scrub') this.handlers.seek(time(local(e)));
      else this.handlers.edge(drag.index, drag.side, this.ranges[drag.index][drag.side]);
    });

    canvas.addEventListener('pointermove', (e) => {
      if (!pointers.has(e.pointerId)) {
        const y = e.clientY - canvas.getBoundingClientRect().top;
        canvas.style.cursor = handleAt(local(e), y, 7) ? 'ew-resize' : 'pointer';
        return;
      }
      pointers.set(e.pointerId, local(e));
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const gap = Math.abs(a - b);
        if (pinch > 10 && gap > 10) this.zoom(gap / pinch, time((a + b) / 2));
        pinch = gap;
      } else if (drag) {
        move(local(e));
      }
    });

    const release = (e) => {
      if (!pointers.delete(e.pointerId) || pointers.size) return;
      if (drag && drag !== 'scrub') this.handlers.edgeEnd();
      drag = null;
    };
    canvas.addEventListener('pointerup', release);
    canvas.addEventListener('pointercancel', release);

    canvas.addEventListener('wheel', (e) => {
      const zooming = e.ctrlKey || e.metaKey || e.altKey;
      if (!this.duration || (!zooming && !this.zoomed)) return;
      e.preventDefault();
      if (zooming) {
        this.zoom(Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.003)), time(local(e)));
      } else {
        const delta = (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) * (e.deltaMode ? 30 : 1);
        this.#view(this.start + (delta / canvas.clientWidth) * this.span, this.span);
        this.redraw();
      }
    }, { passive: false });

    let panning = false;
    const pan = (e) => {
      const rect = this.overview.getBoundingClientRect();
      this.#view(((e.clientX - rect.left) / rect.width) * this.duration - this.span / 2, this.span);
      this.redraw();
    };
    this.overview.addEventListener('pointerdown', (e) => {
      panning = true;
      this.overview.setPointerCapture(e.pointerId);
      pan(e);
    });
    this.overview.addEventListener('pointermove', (e) => panning && pan(e));
    this.overview.addEventListener('pointerup', () => (panning = false));
    this.overview.addEventListener('pointercancel', () => (panning = false));
  }
}
