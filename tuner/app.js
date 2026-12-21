import {
  TYPES, F_MIN, F_MAX, GAIN_LIMIT, Q_MIN, Q_MAX, MAX_BANDS, SHELF_Q,
  VOL_MIN, VOL_MAX, PEAK_TARGET_DB,
  defaultBands, normalizeBand, clamp, bandResponseDb, totalResponseDb, webAudioParams, biquadCoeffs,
} from './eq.js';

// ---------- constants & state ----------

const PALETTE = ['#ffb454', '#ff8a9b', '#8be28b', '#6fb6ff', '#c99bff', '#ffd166', '#4fd8cf', '#f7916b'];
const FFT_N = 2048;
const FFT_HOP = 1024;
const SMOOTH_OCT = 1 / 6;     // display smoothing of the spectrum, in octaves
const SPEC_TOP_DB = 6;        // 0 dB = strongest point of the smoothed clip spectrum, with 6 dB headroom
const SPEC_RANGE = 66;        // dB shown from top to bottom of the graph
const SPEC_FLOOR_DB = SPEC_TOP_DB - SPEC_RANGE;
const REF_MIN_HZ = 60;        // ignore sub-bass rumble when choosing the 0 dB reference
const FONT_MONO = 'ui-monospace, "SF Mono", "Cascadia Mono", Consolas, monospace';
const FONT_SANS = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const EQ_PAD = { l: 44, r: 12, t: 12, b: 24 };
const FREQ_TICKS = [20, 30, 50, 100, 200, 300, 500, 1000, 2000, 3000, 5000, 10000, 20000];
const FREQ_TICKS_NARROW = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000];
const DB_TICKS = [-18, -12, -6, 0, 6, 12, 18];

const state = {
  info: null,
  bands: defaultBands(),
  selected: 0,
  bypassed: false,
  loop: true,
  volume: 0,                  // master output gain, dB (applies to preview and export)
  eqPeak: null,               // linear peak of the clip after EQ, before master volume
  duration: 0,
  sampleRate: 48000,
  audio: null,
  analysis: null,
  cols: null,
  dirty: true,
  hover: -1,
  dragging: null,
  scrubbing: null,
  lastExportUrl: null,
  loading: false,
};

const $ = (id) => document.getElementById(id);
const eqCanvas = $('eqCanvas');
const waveCanvas = $('waveCanvas');

// ---------- small helpers ----------

function roundFreq(f) { return f >= 1000 ? Math.round(f) : Math.round(f * 10) / 10; }
function roundGain(g) { return Math.round(g * 10) / 10; }
function roundQ(q) { return Math.round(q * 100) / 100; }
function inputFreq(f) { return String(roundFreq(f)); }

function freqLabel(f) {
  if (f >= 1000) {
    const k = f / 1000;
    return `${k >= 10 ? k.toFixed(1) : k.toFixed(2)} kHz`;
  }
  return `${f < 100 ? f.toFixed(1) : Math.round(f)} Hz`;
}
function gainLabel(g) { return `${g > 0 ? '+' : ''}${g.toFixed(1)} dB`; }
function formatTime(t) {
  const v = Math.max(0, t);
  const m = Math.floor(v / 60);
  const s = v - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}
function formatBytes(n) {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}
function showFatal(msg) {
  const el = $('fatal');
  el.textContent = msg;
  el.hidden = false;
}
function hideFatal() {
  const el = $('fatal');
  el.hidden = true;
  el.textContent = '';
}
function paletteColor(i) { return PALETTE[((i % PALETTE.length) + PALETTE.length) % PALETTE.length]; }

// Canvas pointerdown calls preventDefault() to avoid text selection, which also keeps
// focus in a band input; drop it explicitly so Space / B / Delete keep working.
function blurActiveField() {
  const el = document.activeElement;
  if (el && el !== document.body && /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) el.blur();
}

function fitCanvas(canvas) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const W = Math.max(1, Math.round(w * dpr));
  const H = Math.max(1, Math.round(h * dpr));
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

// ---------- graph geometry ----------

function eqRect(w, h) {
  return {
    x: EQ_PAD.l,
    y: EQ_PAD.t,
    w: Math.max(10, w - EQ_PAD.l - EQ_PAD.r),
    h: Math.max(10, h - EQ_PAD.t - EQ_PAD.b),
  };
}
function xToFreq(x, r) {
  const t = clamp((x - r.x) / r.w, 0, 1);
  return F_MIN * Math.pow(F_MAX / F_MIN, t);
}
function freqToX(f, r) {
  return r.x + (Math.log(clamp(f, F_MIN, F_MAX) / F_MIN) / Math.log(F_MAX / F_MIN)) * r.w;
}
function gainToY(db, r) {
  return r.y + (1 - (clamp(db, -GAIN_LIMIT, GAIN_LIMIT) + GAIN_LIMIT) / (2 * GAIN_LIMIT)) * r.h;
}
function yToGain(y, r) {
  return clamp(((1 - (y - r.y) / r.h) * 2 - 1) * GAIN_LIMIT, -GAIN_LIMIT, GAIN_LIMIT);
}
function specY(db, r) {
  return r.y + clamp((SPEC_TOP_DB - db) / SPEC_RANGE, 0, 1) * r.h;
}
function handlePos(band, r) {
  const hasGain = TYPES[band.type].gain;
  return {
    x: clamp(freqToX(band.freq, r), r.x + 8, r.x + r.w - 8),
    y: gainToY(hasGain ? band.gain : 0, r),
  };
}
function hitBand(px, py, r) {
  let best = -1;
  let bestD = 15;
  // Check the selected band first so stacked handles prefer it.
  const order = [];
  for (let i = 0; i < state.bands.length; i++) if (i !== state.selected) order.push(i);
  if (state.selected >= 0 && state.selected < state.bands.length) order.unshift(state.selected);
  for (const i of order) {
    const b = state.bands[i];
    if (!b.enabled) continue;
    const p = handlePos(b, r);
    const d = Math.hypot(px - p.x, py - p.y);
    if (d <= bestD) { best = i; bestD = d; }
  }
  return best;
}
function eqPoint(e) {
  const rect = eqCanvas.getBoundingClientRect();
  return { x: e.clientX - rect.left, y: e.clientY - rect.top };
}

// ---------- spectrum analysis (full clip + per-frame) ----------

function makeFFT(n) {
  const levels = Math.log2(n);
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < levels; b++) r |= ((i >> b) & 1) << (levels - 1 - b);
    rev[i] = r;
  }
  const cosT = new Float64Array(n / 2);
  const sinT = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    const a = (2 * Math.PI * i) / n;
    cosT[i] = Math.cos(a);
    sinT[i] = -Math.sin(a);
  }
  return function fft(re, im) {
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        const tr = re[i]; re[i] = re[j]; re[j] = tr;
        const ti = im[i]; im[i] = im[j]; im[j] = ti;
      }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const wr = cosT[k], wi = sinT[k];
          const a = i + j, b = a + half;
          const xr = re[b], xi = im[b];
          const tr = xr * wr - xi * wi;
          const ti = xr * wi + xi * wr;
          re[b] = re[a] - tr; im[b] = im[a] - ti;
          re[a] += tr; im[a] += ti;
        }
      }
    }
  };
}

// Integrals of a piecewise-constant power spectrum over fractional bin positions.
function specIntegral(prefix, power, B, x) {
  if (x <= 0) return x * power[0];
  if (x >= B) return prefix[B] + (x - B) * power[B - 1];
  const i = Math.floor(x);
  return prefix[i] + (x - i) * power[i];
}
function bandPower(prefix, power, B, lo, hi) {
  if (hi <= lo) hi = lo + 1e-6;
  return (specIntegral(prefix, power, B, hi) - specIntegral(prefix, power, B, lo)) / (hi - lo);
}

function analyze(buffer) {
  const sr = buffer.sampleRate;
  const chs = buffer.numberOfChannels;
  const len = buffer.length;
  const mono = new Float32Array(len);
  for (let c = 0; c < chs; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < len; i++) mono[i] += d[i] / chs;
  }

  // Waveform buckets for the seek strip.
  const peakN = 2048;
  const peakMin = new Float32Array(peakN);
  const peakMax = new Float32Array(peakN);
  let maxAbs = 1e-6;
  for (let i = 0; i < len; i++) {
    const b = Math.min(peakN - 1, Math.floor((i / len) * peakN));
    const v = mono[i];
    if (v < peakMin[b]) peakMin[b] = v;
    if (v > peakMax[b]) peakMax[b] = v;
    const av = Math.abs(v);
    if (av > maxAbs) maxAbs = av;
  }

  const n = FFT_N;
  const B = n / 2 + 1;
  const hop = FFT_HOP;
  const nFrames = Math.max(1, Math.floor(Math.max(0, len - n) / hop) + 1);
  const frames = new Float32Array(nFrames * B);
  const avgPower = new Float64Array(B);
  const fft = makeFFT(n);
  const win = new Float64Array(n);
  for (let i = 0; i < n; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let f = 0; f < nFrames; f++) {
    const start = f * hop;
    for (let i = 0; i < n; i++) {
      const s = start + i < len ? mono[start + i] : 0;
      re[i] = s * win[i];
      im[i] = 0;
    }
    fft(re, im);
    const base = f * B;
    for (let k = 0; k < B; k++) {
      const p = re[k] * re[k] + im[k] * im[k];
      frames[base + k] = p;
      avgPower[k] += p;
    }
  }
  for (let k = 0; k < B; k++) avgPower[k] /= nFrames;

  const avgPrefix = new Float64Array(B + 1);
  for (let k = 0; k < B; k++) avgPrefix[k + 1] = avgPrefix[k] + avgPower[k];

  // Reference power = peak of the smoothed whole-clip spectrum, so the curve tops out at 0 dB.
  const bph = n / sr;
  const loRatio = Math.pow(2, -SMOOTH_OCT);
  const hiRatio = Math.pow(2, SMOOTH_OCT);
  let refPower = 1e-20;
  for (let i = 0; i < 600; i++) {
    const f = REF_MIN_HZ * Math.pow(F_MAX / REF_MIN_HZ, i / 599);
    const p = bandPower(avgPrefix, avgPower, B, f * loRatio * bph, f * hiRatio * bph);
    if (p > refPower) refPower = p;
  }

  return {
    sr, B, binsPerHz: bph, nFrames, frames, avgPower, avgPrefix, refPower,
    peaks: { n: peakN, min: peakMin, max: peakMax, maxAbs },
  };
}

// Column layout for the current graph width: frequencies and whole-clip spectrum.
function ensureColumns(r) {
  const cols = Math.max(2, Math.round(r.w));
  const key = `${cols}:${state.sampleRate}`;
  if (state.cols && state.cols.key === key) return state.cols;
  const an = state.analysis;
  const freqs = new Float64Array(cols);
  for (let i = 0; i < cols; i++) freqs[i] = xToFreq(r.x + (i / (cols - 1)) * r.w, r);
  const avgDb = new Float64Array(cols);
  const liveDb = new Float64Array(cols).fill(SPEC_FLOOR_DB);
  if (an) {
    const loRatio = Math.pow(2, -SMOOTH_OCT);
    const hiRatio = Math.pow(2, SMOOTH_OCT);
    for (let i = 0; i < cols; i++) {
      const f = freqs[i] * an.binsPerHz;
      const p = bandPower(an.avgPrefix, an.avgPower, an.B, f * loRatio, f * hiRatio);
      avgDb[i] = 10 * Math.log10(Math.max(p / an.refPower, 1e-12));
    }
  }
  state.cols = {
    key, cols, freqs, avgDb, liveDb,
    liveIdx: -1,
    livePower: null,
    livePrefix: new Float64Array(an ? an.B + 1 : 0),
    fresh: true,
  };
  return state.cols;
}

// Compute the "now" (current playhead frame) spectrum; smoothing differs for attack/release.
function updateLive(force = false) {
  const cols = state.cols;
  const an = state.analysis;
  if (!cols || !an) return;
  const t = clamp(currentTime(), 0, state.duration || an.nFrames * FFT_HOP / an.sr);
  const idx = clamp(Math.round((t * an.sr - FFT_N / 2) / FFT_HOP), 0, an.nFrames - 1);
  const B = an.B;
  if (idx !== cols.liveIdx || !cols.livePower) {
    cols.liveIdx = idx;
    const power = an.frames.subarray(idx * B, (idx + 1) * B);
    cols.livePower = power;
    const pref = cols.livePrefix;
    pref[0] = 0;
    for (let k = 0; k < B; k++) pref[k + 1] = pref[k] + power[k];
  }
  const power = cols.livePower;
  const loRatio = Math.pow(2, -SMOOTH_OCT);
  const hiRatio = Math.pow(2, SMOOTH_OCT);
  const bph = an.binsPerHz;
  const total = cols.cols;
  for (let i = 0; i < total; i++) {
    const f = cols.freqs[i] * bph;
    const p = bandPower(cols.livePrefix, power, B, f * loRatio, f * hiRatio);
    const db = Math.max(SPEC_FLOOR_DB, 10 * Math.log10(Math.max(p / an.refPower, 1e-12)));
    if (force) cols.liveDb[i] = db;
    else cols.liveDb[i] += (db - cols.liveDb[i]) * (db > cols.liveDb[i] ? 0.6 : 0.22);
  }
}

// ---------- drawing: equalizer graph ----------

function traceCurve(ctx, values, r, yMap, cols, xFrom = 0, xTo = cols - 1) {
  const n = cols - 1;
  ctx.beginPath();
  for (let i = xFrom; i <= xTo; i++) {
    const x = r.x + (i / n) * r.w;
    const y = yMap(values[i]);
    if (i === xFrom) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
}

function drawEq() {
  const { ctx, w, h } = fitCanvas(eqCanvas);
  const r = eqRect(w, h);

  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, '#0e1218');
  bg.addColorStop(1, '#0a0d12');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // --- grid ---
  const ticks = r.w < 430 ? FREQ_TICKS_NARROW : FREQ_TICKS;
  ctx.lineWidth = 1;
  for (const f of ticks) {
    const x = Math.round(freqToX(f, r)) + 0.5;
    ctx.strokeStyle = f === 1000 || f === 100 ? 'rgba(255,255,255,0.075)' : 'rgba(255,255,255,0.045)';
    ctx.beginPath(); ctx.moveTo(x, r.y); ctx.lineTo(x, r.y + r.h); ctx.stroke();
  }
  for (const db of DB_TICKS) {
    const y = Math.round(gainToY(db, r)) + 0.5;
    ctx.strokeStyle = db === 0 ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.05)';
    ctx.beginPath(); ctx.moveTo(r.x, y); ctx.lineTo(r.x + r.w, y); ctx.stroke();
  }

  // --- data (clipped to plot) ---
  ctx.save();
  ctx.beginPath();
  ctx.rect(r.x, r.y, r.w, r.h);
  ctx.clip();

  const cols = ensureColumns(r);
  if (cols.fresh) { cols.fresh = false; updateLive(true); }
  const n = cols.cols - 1;

  // whole-clip spectrum
  if (state.analysis) {
    traceCurve(ctx, cols.avgDb, r, (db) => specY(db, r), cols.cols);
    ctx.lineTo(r.x + r.w, r.y + r.h);
    ctx.lineTo(r.x, r.y + r.h);
    ctx.closePath();
    const sg = ctx.createLinearGradient(0, r.y, 0, r.y + r.h);
    sg.addColorStop(0, 'rgba(124,150,196,0.30)');
    sg.addColorStop(0.55, 'rgba(124,150,196,0.10)');
    sg.addColorStop(1, 'rgba(124,150,196,0.015)');
    ctx.fillStyle = sg;
    ctx.fill();
    traceCurve(ctx, cols.avgDb, r, (db) => specY(db, r), cols.cols);
    ctx.strokeStyle = 'rgba(140,164,204,0.55)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // live ("now") spectrum
  if (state.analysis) {
    traceCurve(ctx, cols.liveDb, r, (db) => specY(db, r), cols.cols);
    ctx.lineTo(r.x + r.w, r.y + r.h);
    ctx.lineTo(r.x, r.y + r.h);
    ctx.closePath();
    const lg = ctx.createLinearGradient(0, r.y, 0, r.y + r.h);
    lg.addColorStop(0, 'rgba(92,200,255,0.16)');
    lg.addColorStop(1, 'rgba(92,200,255,0.02)');
    ctx.fillStyle = lg;
    ctx.fill();
    traceCurve(ctx, cols.liveDb, r, (db) => specY(db, r), cols.cols);
    ctx.strokeStyle = 'rgba(112,210,255,0.9)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  // EQ response
  const enabled = state.bands.filter((b) => b.enabled);
  const sr = state.sampleRate;
  const resp = totalResponseDb(enabled, cols.freqs, sr);
  const yZero = gainToY(0, r);
  const yEq = (db) => gainToY(db, r);

  // Area fill only makes sense for bell/shelf curves; steep cuts would flood half the plot.
  const hasCut = enabled.some((b) => b.type === 'lowcut' || b.type === 'highcut');
  if (!hasCut) {
    traceCurve(ctx, resp, r, yEq, cols.cols);
    ctx.lineTo(r.x + r.w, yZero);
    ctx.lineTo(r.x, yZero);
    ctx.closePath();
    ctx.fillStyle = state.bypassed ? 'rgba(140,150,168,0.06)' : 'rgba(255,180,84,0.13)';
    ctx.fill();
  }

  if (state.selected >= 0 && state.selected < state.bands.length && enabled.length > 1) {
    const sel = state.bands[state.selected];
    if (sel.enabled) {
      const solo = bandResponseDb(sel, cols.freqs, sr);
      traceCurve(ctx, solo, r, yEq, cols.cols);
      ctx.strokeStyle = paletteColor(state.selected) + '99';
      ctx.lineWidth = 1.1;
      ctx.setLineDash([4, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  traceCurve(ctx, resp, r, yEq, cols.cols);
  if (state.bypassed) {
    ctx.strokeStyle = 'rgba(150,162,182,0.75)';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([6, 5]);
  } else {
    ctx.strokeStyle = '#ffb454';
    ctx.lineWidth = 2.3;
    ctx.shadowColor = 'rgba(255,180,84,0.55)';
    ctx.shadowBlur = 10;
  }
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.shadowBlur = 0;

  ctx.restore(); // plot clip

  // --- axes labels ---
  ctx.fillStyle = '#69758a';
  ctx.font = `500 10.5px ${FONT_MONO}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'right';
  for (const db of [-12, -6, 0, 6, 12]) {
    const y = gainToY(db, r);
    ctx.fillText(db > 0 ? `+${db}` : `${db}`, r.x - 9, y);
  }
  ctx.textBaseline = 'alphabetic';
  for (const f of ticks) {
    const x = freqToX(f, r);
    const label = f >= 1000 ? `${f / 1000}k` : `${f}`;
    if (f === F_MIN) { ctx.textAlign = 'left'; }
    else if (f === F_MAX) { ctx.textAlign = 'right'; }
    else { ctx.textAlign = 'center'; }
    ctx.fillText(label, x, r.y + r.h + 16);
  }

  // plot frame
  ctx.strokeStyle = 'rgba(255,255,255,0.07)';
  ctx.lineWidth = 1;
  ctx.strokeRect(r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1);

  // --- handles ---
  for (let i = 0; i < state.bands.length; i++) {
    const b = state.bands[i];
    if (!b.enabled) continue;
    const color = paletteColor(i);
    const p = handlePos(b, r);
    const selected = i === state.selected;
    const isCut = b.type === 'lowcut' || b.type === 'highcut';

    if (selected) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 16, 0, Math.PI * 2);
      ctx.fillStyle = color + '2b';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(p.x, p.y, 12, 0, Math.PI * 2);
      ctx.strokeStyle = color + 'aa';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    if (isCut) {
      const d = 8.5;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y - d);
      ctx.lineTo(p.x + d, p.y);
      ctx.lineTo(p.x, p.y + d);
      ctx.lineTo(p.x - d, p.y);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      ctx.strokeStyle = '#0b0d12';
      ctx.lineWidth = 2;
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 7, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.strokeStyle = '#0b0d12';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(p.x, p.y, 2.2, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(11,13,18,0.55)';
      ctx.fill();
    }
  }

  // --- tooltip for the selected band ---
  if (state.selected >= 0 && state.selected < state.bands.length) {
    const b = state.bands[state.selected];
    if (b.enabled) {
      const spec = TYPES[b.type];
      const text = b.type === 'bell'
        ? `${freqLabel(b.freq)} · ${gainLabel(b.gain)} · Q ${b.q.toFixed(2)}`
        : spec.gain
          ? `${spec.label} · ${freqLabel(b.freq)} · ${gainLabel(b.gain)}`
          : `${spec.label} · ${freqLabel(b.freq)}`;
      const color = paletteColor(state.selected);
      ctx.font = `600 11.5px ${FONT_MONO}`;
      const tw = ctx.measureText(text).width;
      const bw = tw + 18;
      const bh = 23;
      const p = handlePos(b, r);
      let bx = clamp(p.x - bw / 2, r.x + 4, r.x + r.w - bw - 4);
      let by = p.y - 18 - bh;
      if (by < r.y + 4) by = p.y + 18;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(bx, by, bw, bh, 7); else ctx.rect(bx, by, bw, bh);
      ctx.fillStyle = 'rgba(11,14,19,0.93)';
      ctx.fill();
      ctx.strokeStyle = color + '80';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = '#eef2f7';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, bx + 9, by + bh / 2 + 0.5);
    }
  }

  // --- bypass pill ---
  if (state.bypassed) {
    const text = 'BYPASSED · hearing original';
    ctx.font = `600 11px ${FONT_SANS}`;
    const tw = ctx.measureText(text).width;
    const bw = tw + 18, bh = 23;
    const bx = r.x + r.w - bw - 10, by = r.y + 10;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(bx, by, bw, bh, 7); else ctx.rect(bx, by, bw, bh);
    ctx.fillStyle = 'rgba(11,14,19,0.9)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,180,84,0.55)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#ffb454';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, bx + 9, by + bh / 2 + 0.5);
  }
}

// ---------- drawing: waveform / seek strip ----------

function drawWave() {
  const { ctx, w, h } = fitCanvas(waveCanvas);
  ctx.clearRect(0, 0, w, h);
  const an = state.analysis;
  if (!an) return;
  const pk = an.peaks;
  const n = pk.n;
  const mid = h / 2;
  const amp = (h / 2 - 5) / pk.maxAbs;
  const t = currentTime();
  const prog = state.duration > 0 ? clamp(t / state.duration, 0, 1) : 0;
  const playedX = prog * w;

  for (let x = 0; x < w; x++) {
    const b0 = Math.min(n - 1, Math.floor((x / w) * n));
    const b1 = Math.max(b0 + 1, Math.min(n, Math.floor(((x + 1) / w) * n)));
    let mn = 0, mx = 0;
    for (let b = b0; b < b1; b++) {
      if (pk.min[b] < mn) mn = pk.min[b];
      if (pk.max[b] > mx) mx = pk.max[b];
    }
    const top = mid - mx * amp;
    const bot = mid - mn * amp;
    ctx.fillStyle = x < playedX ? '#ffb454' : '#3c495c';
    ctx.fillRect(x, top, 1, Math.max(1, bot - top));
  }

  // playhead
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.fillRect(playedX - 0.5, 0, 1.5, h);
  ctx.beginPath();
  ctx.arc(playedX, 9, 4, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
}

// ---------- audio engine ----------

let audioCtx = null;

function getAudioContext() {
  if (!audioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    try {
      // Decode at 48 kHz so the session rate doesn't depend on the output device.
      audioCtx = new AC({ sampleRate: 48000, latencyHint: 'interactive' });
    } catch {
      audioCtx = new AC();
    }
  }
  return audioCtx;
}

function createEngine(buffer) {
  const ctx = getAudioContext();
  const a = {
    ctx, buffer,
    playing: false, offset: 0, source: null, startedAt: 0,
    chainIn: ctx.createGain(), dryGain: ctx.createGain(), wetGain: ctx.createGain(),
    master: ctx.createGain(), nodes: [], nodeKey: null,
  };
  a.chainIn.connect(a.dryGain);
  a.dryGain.connect(a.master);
  a.wetGain.connect(a.master);
  a.master.connect(ctx.destination);
  a.master.gain.value = Math.pow(10, state.volume / 20);
  const now = ctx.currentTime;
  a.dryGain.gain.setValueAtTime(state.bypassed ? 1 : 0, now);
  a.wetGain.gain.setValueAtTime(state.bypassed ? 0 : 1, now);
  a.chainIn.connect(a.wetGain); // replaced on first syncAudio()
  return a;
}

function disposeEngine(a) {
  if (!a) return;
  for (const n of [a.chainIn, a.dryGain, a.wetGain, a.master, ...a.nodes]) {
    try { n.disconnect(); } catch {}
  }
}

function setParam(param, value, now) {
  if (Math.abs(param.value - value) < 1e-9) return;
  param.setTargetAtTime(value, now, 0.012);
}

function rebuildChain(a, enabled) {
  a.chainIn.disconnect();
  for (const node of a.nodes) node.disconnect();
  a.nodes = [];
  a.chainIn.connect(a.dryGain);
  if (!enabled.length) {
    a.chainIn.connect(a.wetGain);
    return;
  }
  let prev = a.chainIn;
  for (const band of enabled) {
    const p = webAudioParams(band);
    const f = a.ctx.createBiquadFilter();
    f.type = p.type;
    f.frequency.value = p.frequency;
    f.gain.value = p.gain;
    f.Q.value = p.Q;
    prev.connect(f);
    a.nodes.push(f);
    prev = f;
  }
  prev.connect(a.wetGain);
}

function syncAudio() {
  const a = state.audio;
  schedulePeakUpdate();
  if (!a) return;
  const enabled = state.bands.filter((b) => b.enabled);
  const key = enabled.map((b) => b.type).join(',');
  if (key !== a.nodeKey) {
    rebuildChain(a, enabled);
    a.nodeKey = key;
    return;
  }
  const now = a.ctx.currentTime;
  enabled.forEach((b, i) => {
    const node = a.nodes[i];
    if (!node) return;
    const p = webAudioParams(b);
    setParam(node.frequency, p.frequency, now);
    setParam(node.gain, p.gain, now);
    setParam(node.Q, p.Q, now);
  });
}

function applyBypassGains(instant = false) {
  const a = state.audio;
  if (!a) return;
  const now = a.ctx.currentTime;
  const dry = state.bypassed ? 1 : 0;
  const wet = state.bypassed ? 0 : 1;
  if (instant) {
    a.dryGain.gain.value = dry;
    a.wetGain.gain.value = wet;
  } else {
    a.dryGain.gain.setTargetAtTime(dry, now, 0.015);
    a.wetGain.gain.setTargetAtTime(wet, now, 0.015);
  }
}

// ---------- master volume & peak meter ----------

// Direct-form II transposed biquads, in place. Same coefficients as the Web Audio
// preview filters, so the peak readout and the rendered WAV match what you hear.
function applyBiquads(x, coeffs) {
  const len = x.length;
  for (const k of coeffs) {
    let z1 = 0, z2 = 0;
    const { b0, b1, b2, a1, a2 } = k;
    for (let i = 0; i < len; i++) {
      const xi = x[i];
      const yi = b0 * xi + z1;
      z1 = b1 * xi - a1 * yi + z2;
      z2 = b2 * xi - a2 * yi;
      x[i] = yi;
    }
  }
}

function bandCoeffs(bands, sampleRate) {
  return bands.filter((b) => b.enabled).map((b) => biquadCoeffs(b.type, b.freq, b.gain, b.q, sampleRate));
}

// Peak sample of the whole clip after the enabled EQ bands (before master volume).
function computeEqPeak(buffer, bands) {
  const coeffs = bandCoeffs(bands, buffer.sampleRate);
  let peak = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const x = new Float32Array(buffer.getChannelData(c));
    applyBiquads(x, coeffs);
    for (let i = 0; i < x.length; i++) {
      const v = x[i] < 0 ? -x[i] : x[i];
      if (v > peak) peak = v;
    }
  }
  return peak;
}

// Offline render for the download: EQ bands in order, then master volume.
async function renderChannels(buffer, bands, volumeDb) {
  const coeffs = bandCoeffs(bands, buffer.sampleRate);
  const gain = Math.pow(10, volumeDb / 20);
  const len = buffer.length;
  const channels = [];
  let peak = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const x = new Float32Array(buffer.getChannelData(c));
    applyBiquads(x, coeffs);
    if (gain !== 1) for (let i = 0; i < len; i++) x[i] *= gain;
    for (let i = 0; i < len; i++) {
      const v = x[i] < 0 ? -x[i] : x[i];
      if (v > peak) peak = v;
    }
    channels.push(x);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return { channels, peak };
}

// 24-bit PCM RIFF/WAVE. Samples above full scale are clipped (the UI warns first).
function encodeWav24(channels, sampleRate) {
  const numCh = channels.length;
  const len = channels[0].length;
  const blockAlign = numCh * 3;
  const dataSize = len * blockAlign;
  const buf = new ArrayBuffer(44 + dataSize);
  const dv = new DataView(buf);
  const str = (off, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i)); };
  str(0, 'RIFF');
  dv.setUint32(4, 36 + dataSize, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);              // PCM
  dv.setUint16(22, numCh, true);
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * blockAlign, true);
  dv.setUint16(32, blockAlign, true);
  dv.setUint16(34, 24, true);
  str(36, 'data');
  dv.setUint32(40, dataSize, true);
  const SCALE = 8388607; // 2^23 - 1
  let off = 44;
  for (let i = 0; i < len; i++) {
    for (let c = 0; c < numCh; c++) {
      let s = channels[c][i];
      if (s > 1) s = 1; else if (s < -1) s = -1;
      let v = Math.round(s * SCALE);
      if (v < 0) v += 0x1000000;
      dv.setUint8(off, v & 0xff);
      dv.setUint8(off + 1, (v >> 8) & 0xff);
      dv.setUint8(off + 2, (v >> 16) & 0xff);
      off += 3;
    }
  }
  return new Blob([buf], { type: 'audio/wav' });
}

function sanitizeFileName(name) {
  const base = (state.info?.source || 'audio').replace(/\.[^.]+$/, '');
  let s = String(name ?? '').trim().replace(/\.wav$/i, '');
  s = s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').replace(/^[.\s]+|[.\s]+$/g, '');
  return (s || `${base}_tuned`).slice(0, 80);
}

let peakTimer = 0;
function schedulePeakUpdate() {
  clearTimeout(peakTimer);
  peakTimer = setTimeout(() => {
    const a = state.audio;
    if (!a) return;
    state.eqPeak = computeEqPeak(a.buffer, state.bands);
    updatePeakUI();
  }, 80);
}

function updatePeakUI() {
  const box = $('peakBox');
  const val = $('peakVal');
  if (state.eqPeak == null) {
    val.textContent = '—';
    box.classList.remove('hot', 'clip');
    return;
  }
  const peak = state.eqPeak * Math.pow(10, state.volume / 20);
  const db = 20 * Math.log10(Math.max(peak, 1e-9));
  const clipping = peak > 1.0001;
  const hot = !clipping && db > -1;
  const shown = `${db >= 0 ? '+' : '−'}${Math.abs(db).toFixed(1)} dBFS`;
  box.classList.toggle('clip', clipping);
  box.classList.toggle('hot', hot);
  val.textContent = clipping ? `${shown} · clips` : shown;
  box.title = `Highest sample after EQ and volume: ${shown}${clipping ? ' (clips above 0 dBFS)' : ''}`;
}

function setVolume(db, opts = {}) {
  let v = Number.isFinite(db) ? db : 0;
  v = roundGain(clamp(v, VOL_MIN, VOL_MAX));
  if (v === 0) v = 0; // drop -0
  state.volume = v;
  if (opts.from !== 'slider') $('volSlider').value = String(v);
  if (opts.from !== 'number') $('volInput').value = v.toFixed(1);
  const a = state.audio;
  if (a) setParam(a.master.gain, Math.pow(10, v / 20), a.ctx.currentTime);
  updatePeakUI();
}

// Pick the volume that puts the loudest post-EQ sample at PEAK_TARGET_DB.
function normalizeVolume() {
  if (state.eqPeak == null || state.eqPeak <= 0) return;
  const target = Math.pow(10, PEAK_TARGET_DB / 20);
  setVolume(20 * Math.log10(target / state.eqPeak));
}

function currentTime() {
  const a = state.audio;
  if (!a) return 0;
  if (!a.playing || !a.source) return a.offset;
  const raw = a.ctx.currentTime - a.startedAt;
  const t = state.loop ? raw % state.duration : Math.min(raw, state.duration);
  return clamp(t, 0, state.duration);
}

function stopSource() {
  const a = state.audio;
  if (!a || !a.source) return;
  const s = a.source;
  a.source = null;
  s.onended = null;
  try { s.stop(); } catch {}
  s.disconnect();
}

function startSource(offset) {
  const a = state.audio;
  if (!a) return;
  stopSource();
  let startAt = clamp(offset, 0, state.duration);
  if (startAt >= state.duration - 0.01) startAt = 0;
  const src = a.ctx.createBufferSource();
  src.buffer = a.buffer;
  src.loop = state.loop;
  src.connect(a.chainIn);
  src.start(0, startAt);
  a.source = src;
  a.startedAt = a.ctx.currentTime - startAt;
  a.playing = true;
  src.onended = () => {
    if (a.source !== src) return;
    a.source = null;
    a.playing = false;
    a.offset = 0;
    state.dirty = true;
    updateTransportUI();
  };
}

async function play() {
  const a = state.audio;
  if (!a || a.playing) return;
  if (a.ctx.state === 'suspended') {
    try { await a.ctx.resume(); } catch {}
  }
  if (a.playing) return;
  startSource(a.offset);
  updateTransportUI();
  state.dirty = true;
}

function pause() {
  const a = state.audio;
  if (!a || !a.playing) return;
  a.offset = currentTime();
  stopSource();
  a.playing = false;
  updateTransportUI();
  state.dirty = true;
}

function togglePlay() {
  const a = state.audio;
  if (!a) return;
  if (a.playing) pause(); else play();
}

function seekTo(t) {
  const a = state.audio;
  if (!a) return;
  t = clamp(t, 0, state.duration);
  a.offset = t;
  if (a.playing) startSource(t);
  updateLive(true);
  updateTransportUI();
  state.dirty = true;
}

function updateTransportUI() {
  const a = state.audio;
  const playing = !!(a && a.playing);
  const btn = $('playBtn');
  btn.classList.toggle('playing', playing);
  btn.setAttribute('aria-label', playing ? 'Pause (Space)' : 'Play (Space)');
  $('curTime').textContent = formatTime(currentTime());
}

// ---------- band list UI ----------

function typeOptions(current) {
  return Object.entries(TYPES)
    .map(([id, t]) => `<option value="${id}"${id === current ? ' selected' : ''}>${t.label}</option>`)
    .join('');
}

function renderBands() {
  const list = $('bandList');
  list.innerHTML = '';
  if (!state.bands.length) {
    const note = document.createElement('div');
    note.className = 'empty-note';
    note.textContent = 'No bands. Double-click the graph or use “+ Add band” to add one.';
    list.appendChild(note);
  }
  state.bands.forEach((b, i) => {
    const spec = TYPES[b.type];
    const color = paletteColor(i);
    const row = document.createElement('div');
    row.className = `band-row${i === state.selected ? ' selected' : ''}${b.enabled ? '' : ' off'}`;
    row.dataset.i = String(i);
    row.style.setProperty('--c', color);
    row.innerHTML = `
      <button class="band-tag" type="button" aria-pressed="${b.enabled}" title="${b.enabled ? 'Click to mute this band' : 'Click to enable this band'}">
        <span class="ball"></span>${i + 1}
      </button>
      <select class="b-type b-type-wrap" aria-label="Band ${i + 1} type">${typeOptions(b.type)}</select>
      <label class="b-field f-freq"><span>Freq</span><input class="b-freq" type="number" inputmode="decimal" min="${F_MIN}" max="${F_MAX}" step="any" value="${inputFreq(b.freq)}" aria-label="Band ${i + 1} frequency"><span class="unit">Hz</span></label>
      <label class="b-field f-gain${spec.gain ? '' : ' disabled'}"><span>Gain</span><input class="b-gain" type="number" inputmode="decimal" min="${-GAIN_LIMIT}" max="${GAIN_LIMIT}" step="0.1" value="${spec.gain ? b.gain.toFixed(1) : ''}" placeholder="—" aria-label="Band ${i + 1} gain"${spec.gain ? '' : ' disabled'}><span class="unit">dB</span></label>
      <label class="b-field f-q${spec.q ? '' : ' disabled'}"><span>Q</span><input class="b-q" type="number" inputmode="decimal" min="${Q_MIN}" max="${Q_MAX}" step="0.01" value="${spec.q ? b.q.toFixed(2) : ''}" placeholder="—" aria-label="Band ${i + 1} Q"${spec.q ? '' : ' disabled'}></label>
      <button class="b-del" type="button" title="Remove band" aria-label="Remove band ${i + 1}">×</button>
    `;
    list.appendChild(row);
  });
  $('addBand').disabled = state.bands.length >= MAX_BANDS;
}

function rowFor(i) {
  return $('bandList').querySelector(`.band-row[data-i="${i}"]`);
}

function updateRowInputs(i) {
  const row = rowFor(i);
  const b = state.bands[i];
  if (!row || !b) return;
  const spec = TYPES[b.type];
  row.querySelector('.b-freq').value = inputFreq(b.freq);
  if (spec.gain) row.querySelector('.b-gain').value = b.gain.toFixed(1);
  if (spec.q) row.querySelector('.b-q').value = b.q.toFixed(2);
}

function setSelected(i) {
  i = i >= 0 && i < state.bands.length ? i : -1;
  if (state.selected === i) return;
  state.selected = i;
  $('bandList').querySelectorAll('.band-row').forEach((row) => {
    row.classList.toggle('selected', Number(row.dataset.i) === i);
  });
  state.dirty = true;
}

function addBand(freq = 1000, gain = 0, type = 'bell') {
  if (state.bands.length >= MAX_BANDS) return;
  const band = normalizeBand({ type, freq, gain, q: type === 'bell' ? 1 : SHELF_Q, enabled: true });
  state.bands.push(band);
  state.selected = state.bands.length - 1;
  renderBands();
  syncAudio();
  state.dirty = true;
}

function removeBand(i) {
  if (i < 0 || i >= state.bands.length) return;
  state.bands.splice(i, 1);
  if (!state.bands.length) state.selected = -1;
  else if (state.selected > i) state.selected -= 1;
  else if (state.selected === i) state.selected = Math.min(i, state.bands.length - 1);
  state.dragging = null;
  renderBands();
  syncAudio();
  state.dirty = true;
}

function updateRowSelectedState(i) {
  const b = state.bands[i];
  const row = rowFor(i);
  if (!b || !row) return;
  row.classList.toggle('off', !b.enabled);
  const tag = row.querySelector('.band-tag');
  if (tag) {
    tag.setAttribute('aria-pressed', String(b.enabled));
    tag.title = b.enabled ? 'Click to mute this band' : 'Click to enable this band';
  }
}

function onBandListClick(e) {
  const row = e.target.closest('.band-row');
  if (!row) return;
  const i = Number(row.dataset.i);
  const b = state.bands[i];
  if (!b) return;

  if (e.target.closest('.b-del')) {
    removeBand(i);
    return;
  }
  if (e.target.closest('.band-tag')) {
    b.enabled = !b.enabled;
    updateRowSelectedState(i);
    syncAudio();
    state.dirty = true;
    return;
  }
  setSelected(i);
}

function onBandListFocusIn(e) {
  const row = e.target.closest('.band-row');
  if (row) setSelected(Number(row.dataset.i));
}

function onBandListInput(e) {
  const row = e.target.closest('.band-row');
  if (!row) return;
  const i = Number(row.dataset.i);
  const b = state.bands[i];
  if (!b) return;
  const v = parseFloat(e.target.value);
  if (!Number.isFinite(v)) return;
  if (e.target.classList.contains('b-freq')) b.freq = clamp(v, F_MIN, F_MAX);
  else if (e.target.classList.contains('b-gain') && TYPES[b.type].gain) b.gain = clamp(v, -GAIN_LIMIT, GAIN_LIMIT);
  else if (e.target.classList.contains('b-q') && TYPES[b.type].q) b.q = clamp(v, Q_MIN, Q_MAX);
  else return;
  state.dirty = true;
  syncAudio();
}

function onBandListChange(e) {
  const row = e.target.closest('.band-row');
  if (!row) return;
  const i = Number(row.dataset.i);
  const b = state.bands[i];
  if (!b) return;
  const t = e.target;

  if (t.classList.contains('b-type')) {
    const type = t.value;
    if (!Object.hasOwn(TYPES, type)) return;
    const keepGain = TYPES[type].gain && TYPES[b.type].gain;
    state.bands[i] = normalizeBand({
      type,
      freq: b.freq,
      gain: keepGain ? b.gain : 0,
      q: type === 'bell' ? (b.type === 'bell' ? b.q : 1) : SHELF_Q,
      enabled: b.enabled,
    });
    renderBands();
    syncAudio();
    state.dirty = true;
    return;
  }

  const v = parseFloat(t.value);
  if (t.classList.contains('b-freq')) {
    b.freq = roundFreq(clamp(Number.isFinite(v) ? v : b.freq, F_MIN, F_MAX));
    t.value = inputFreq(b.freq);
  } else if (t.classList.contains('b-gain') && TYPES[b.type].gain) {
    let g = roundGain(clamp(Number.isFinite(v) ? v : b.gain, -GAIN_LIMIT, GAIN_LIMIT));
    if (Math.abs(g) < 0.05) g = 0;
    b.gain = g;
    t.value = b.gain.toFixed(1);
  } else if (t.classList.contains('b-q') && TYPES[b.type].q) {
    b.q = roundQ(clamp(Number.isFinite(v) ? v : b.q, Q_MIN, Q_MAX));
    t.value = b.q.toFixed(2);
  } else {
    return;
  }
  state.dirty = true;
  syncAudio();
}

// ---------- graph interactions ----------

function onEqPointerDown(e) {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  blurActiveField();
  const p = eqPoint(e);
  const r = eqRect(eqCanvas.clientWidth, eqCanvas.clientHeight);
  const i = hitBand(p.x, p.y, r);
  if (i < 0) {
    setSelected(-1);
    return;
  }
  setSelected(i);
  const b = state.bands[i];
  state.dragging = { i, pointerId: e.pointerId, cut: !TYPES[b.type].gain };
  eqCanvas.style.cursor = 'grabbing';
  try { eqCanvas.setPointerCapture(e.pointerId); } catch {}
  e.preventDefault();
  state.dirty = true;
}

function onEqPointerMove(e) {
  const p = eqPoint(e);
  const r = eqRect(eqCanvas.clientWidth, eqCanvas.clientHeight);
  const drag = state.dragging;
  if (drag) {
    if (e.pointerId !== drag.pointerId) return;
    const b = state.bands[drag.i];
    if (!b) return;
    const prevF = b.freq, prevG = b.gain;
    b.freq = clamp(roundFreq(xToFreq(p.x, r)), F_MIN, F_MAX);
    if (!drag.cut) {
      let g = roundGain(yToGain(p.y, r));
      if (Math.abs(g) < 0.35) g = 0;
      b.gain = clamp(g, -GAIN_LIMIT, GAIN_LIMIT);
    }
    if (b.freq !== prevF || b.gain !== prevG) {
      syncAudio();
      updateRowInputs(drag.i);
    }
    state.dirty = true;
    return;
  }
  const i = hitBand(p.x, p.y, r);
  state.hover = i;
  eqCanvas.style.cursor = i >= 0 ? 'grab' : 'default';
}

function onEqPointerUp(e) {
  const drag = state.dragging;
  if (!drag || e.pointerId !== drag.pointerId) return;
  state.dragging = null;
  try { eqCanvas.releasePointerCapture(e.pointerId); } catch {}
  const p = eqPoint(e);
  const r = eqRect(eqCanvas.clientWidth, eqCanvas.clientHeight);
  state.hover = hitBand(p.x, p.y, r);
  eqCanvas.style.cursor = state.hover >= 0 ? 'grab' : 'default';
  state.dirty = true;
}

function onEqPointerLeave() {
  if (!state.dragging) {
    state.hover = -1;
    eqCanvas.style.cursor = 'default';
  }
}

function onEqWheel(e) {
  const p = eqPoint(e);
  const r = eqRect(eqCanvas.clientWidth, eqCanvas.clientHeight);
  const i = state.dragging ? state.dragging.i : hitBand(p.x, p.y, r);
  if (i < 0) return;
  const b = state.bands[i];
  if (!b || b.type !== 'bell') return;
  e.preventDefault();
  const factor = Math.exp(-e.deltaY * 0.0018);
  const q = roundQ(clamp(b.q * factor, Q_MIN, Q_MAX));
  if (q === b.q) return;
  b.q = q;
  setSelected(i);
  syncAudio();
  updateRowInputs(i);
  state.dirty = true;
}

function onEqDblClick(e) {
  const p = eqPoint(e);
  const r = eqRect(eqCanvas.clientWidth, eqCanvas.clientHeight);
  if (hitBand(p.x, p.y, r) >= 0) return;
  const f = clamp(roundFreq(xToFreq(p.x, r)), F_MIN, F_MAX);
  let g = roundGain(yToGain(p.y, r));
  if (Math.abs(g) < 0.35) g = 0;
  addBand(f, clamp(g, -GAIN_LIMIT, GAIN_LIMIT), 'bell');
}

// ---------- waveform interactions ----------

function waveFraction(e) {
  const rect = waveCanvas.getBoundingClientRect();
  return clamp((e.clientX - rect.left) / rect.width, 0, 1);
}

function onWavePointerDown(e) {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  const a = state.audio;
  if (!a) return;
  e.preventDefault();
  blurActiveField();
  try { waveCanvas.setPointerCapture(e.pointerId); } catch {}
  state.scrubbing = { pointerId: e.pointerId, wasPlaying: a.playing };
  if (a.playing) {
    stopSource();
    a.playing = false;
  }
  a.offset = waveFraction(e) * state.duration;
  updateLive(true);
  updateTransportUI();
  state.dirty = true;
}

function onWavePointerMove(e) {
  const sc = state.scrubbing;
  const a = state.audio;
  if (!sc || !a || e.pointerId !== sc.pointerId) return;
  a.offset = waveFraction(e) * state.duration;
  updateLive(true);
  updateTransportUI();
  state.dirty = true;
}

function onWavePointerUp(e) {
  const sc = state.scrubbing;
  if (!sc || e.pointerId !== sc.pointerId) return;
  state.scrubbing = null;
  try { waveCanvas.releasePointerCapture(e.pointerId); } catch {}
  const a = state.audio;
  if (sc.wasPlaying && a) play();
  else updateTransportUI();
}

// ---------- bypass / reset / loop ----------

function updateBypassUI() {
  $('bypassBtn').setAttribute('aria-pressed', String(state.bypassed));
  $('bypassLabel').textContent = state.bypassed ? 'Bypassed' : 'EQ on';
}

function setBypassed(v) {
  state.bypassed = !!v;
  updateBypassUI();
  applyBypassGains();
  state.dirty = true;
}

function resetBands() {
  state.bands = defaultBands();
  state.selected = state.bands.length ? 0 : -1;
  state.dragging = null;
  renderBands();
  syncAudio();
  state.dirty = true;
}

function onLoopToggle() {
  const a = state.audio;
  const loop = $('loopChk').checked;
  state.loop = loop;
  if (a && a.playing && a.source) {
    const t = currentTime();
    a.source.loop = loop;
    a.startedAt = a.ctx.currentTime - t;
  }
  state.dirty = true;
}

// ---------- export ----------

function setExportStatus(nodes, kind = '') {
  const el = $('exportStatus');
  el.className = `export-status${kind ? ' ' + kind : ''}`;
  el.textContent = '';
  for (const n of nodes) {
    if (n == null) continue;
    if (typeof n === 'string') el.appendChild(document.createTextNode(n));
    else el.appendChild(n);
  }
}

async function doExport() {
  const btn = $('exportBtn');
  if (btn.disabled) return;
  if (!state.audio) {
    setExportStatus(['Nothing is loaded yet — open an audio file first.'], 'err');
    return;
  }
  const filename = `${sanitizeFileName($('outName').value)}.wav`;
  btn.disabled = true;
  btn.textContent = 'Rendering…';
  setExportStatus(['Rendering in your browser…'], '');
  // Let the button state paint before the render loop starts.
  await new Promise((resolve) => setTimeout(resolve, 30));

  try {
    const started = performance.now();
    const buffer = state.audio.buffer;
    const { channels, peak } = await renderChannels(buffer, state.bands, state.volume);
    const blob = encodeWav24(channels, buffer.sampleRate);
    const elapsedMs = performance.now() - started;

    if (state.lastExportUrl) URL.revokeObjectURL(state.lastExportUrl);
    const url = URL.createObjectURL(blob);
    state.lastExportUrl = url;
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();

    const strong = document.createElement('strong');
    strong.textContent = filename;
    strong.style.fontFamily = 'var(--mono)';
    strong.style.fontWeight = '600';
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.textContent = 'Download again';
    const khz = `${Number((buffer.sampleRate / 1000).toFixed(1))} kHz`;
    const volTxt = state.volume !== 0 ? ` · vol ${state.volume > 0 ? '+' : ''}${state.volume.toFixed(1)} dB` : '';
    const clipTxt = peak > 1.0001 ? ' · peak above 0 dBFS was clipped' : '';
    setExportStatus([
      'Saved ', strong,
      ` — ${formatBytes(blob.size)} · 24-bit WAV ${khz} · rendered in ${(elapsedMs / 1000).toFixed(2)} s · EQ applied${volTxt}${clipTxt} · check your browser's Downloads `,
      link,
    ], 'ok');
  } catch (err) {
    setExportStatus([`Could not render: ${err.message || err}`], 'err');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Render & download';
  }
}

// ---------- source loading ----------

function baseNameOf(name) {
  return String(name).replace(/\.[^.]+$/, '') || 'audio';
}

function sourceMetaLine(info) {
  const dur = info.duration >= 60
    ? `${Math.floor(info.duration / 60)}m ${Math.round(info.duration % 60)}s`
    : `${info.duration.toFixed(1)} s`;
  const ch = info.channels === 1 ? 'mono' : info.channels === 2 ? 'stereo' : `${info.channels} ch`;
  const khz = `${Number((info.sampleRate / 1000).toFixed(1))} kHz`;
  const ext = (info.source.match(/\.([a-z0-9]+)$/i) || [, ''])[1].toUpperCase();
  return [dur, khz, ch, ext].filter(Boolean).join(' · ');
}

// Swap the loaded clip: rebuilds the audio engine, analysis and UI around a decoded buffer.
// Every opened file starts from the default band and 0 dB volume.
function applySource(name, buffer) {
  stopSource();
  disposeEngine(state.audio);
  state.audio = null;

  state.bands = defaultBands();
  state.selected = state.bands.length ? 0 : -1;
  state.bypassed = false;
  state.volume = 0;

  state.info = { source: name, duration: buffer.duration, sampleRate: buffer.sampleRate, channels: buffer.numberOfChannels };
  state.duration = buffer.duration;
  state.sampleRate = buffer.sampleRate;
  state.audio = createEngine(buffer);
  state.analysis = analyze(buffer);
  state.cols = null;
  state.dragging = null;
  state.hover = -1;
  state.scrubbing = null;
  state.eqPeak = computeEqPeak(buffer, state.bands);

  hideFatal();
  document.body.classList.add('has-audio');
  $('bypassBtn').disabled = false;
  $('resetBtn').disabled = false;
  updateBypassUI();
  $('srcName').textContent = name;
  const meta = sourceMetaLine(state.info);
  $('srcMeta').textContent = meta;
  $('srcMeta').title = meta;
  $('srcSep').hidden = !meta;
  $('durTime').textContent = formatTime(buffer.duration);
  $('outName').value = `${baseNameOf(name)}_tuned`;
  setExportStatus([], '');

  renderBands();
  syncAudio();
  setVolume(state.volume);
  applyBypassGains(true);
  updateLive(true);
  updateTransportUI();
  state.dirty = true;
}

async function loadFile(file) {
  if (!file || state.loading) return;
  state.loading = true;
  const openBtn = $('openBtn');
  const openBtn2 = $('openBtn2');
  const label1 = openBtn.textContent;
  const label2 = openBtn2.textContent;
  openBtn.disabled = true;
  openBtn2.disabled = true;
  openBtn.textContent = 'Decoding…';
  openBtn2.textContent = 'Decoding…';
  try {
    const ab = await file.arrayBuffer();
    let buffer;
    try {
      buffer = await getAudioContext().decodeAudioData(ab);
    } catch {
      throw new Error('This browser could not decode that file. Try WAV, MP3, M4A/AAC or OGG.');
    }
    applySource(file.name, buffer);
  } catch (err) {
    showFatal(`Could not open ${file.name}: ${err.message || err}`);
  } finally {
    state.loading = false;
    openBtn.disabled = false;
    openBtn2.disabled = false;
    openBtn.textContent = label1;
    openBtn2.textContent = label2;
  }
}

async function onPickFile(e) {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (file) await loadFile(file);
}

function dragHasFiles(e) {
  const dt = e.dataTransfer;
  return !!dt && Array.from(dt.types || []).includes('Files');
}

// ---------- main loop & boot ----------

function loop() {
  const a = state.audio;
  if (!a) {
    // Empty state: nothing to draw yet.
    state.dirty = false;
    requestAnimationFrame(loop);
    return;
  }
  if (a.playing) {
    updateLive(false);
    drawEq();
    drawWave();
    $('curTime').textContent = formatTime(currentTime());
  } else if (state.dirty) {
    drawEq();
    drawWave();
    $('curTime').textContent = formatTime(currentTime());
  }
  state.dirty = false;
  requestAnimationFrame(loop);
}

function wireEvents() {
  eqCanvas.addEventListener('pointerdown', onEqPointerDown);
  eqCanvas.addEventListener('pointermove', onEqPointerMove);
  eqCanvas.addEventListener('pointerup', onEqPointerUp);
  eqCanvas.addEventListener('pointercancel', onEqPointerUp);
  eqCanvas.addEventListener('pointerleave', onEqPointerLeave);
  eqCanvas.addEventListener('wheel', onEqWheel, { passive: false });
  eqCanvas.addEventListener('dblclick', onEqDblClick);

  waveCanvas.addEventListener('pointerdown', onWavePointerDown);
  waveCanvas.addEventListener('pointermove', onWavePointerMove);
  waveCanvas.addEventListener('pointerup', onWavePointerUp);
  waveCanvas.addEventListener('pointercancel', onWavePointerUp);

  $('openBtn').addEventListener('click', () => $('fileInput').click());
  $('openBtn2').addEventListener('click', () => $('fileInput').click());
  $('fileInput').addEventListener('change', onPickFile);

  // Opening a file by dropping it anywhere on the page.
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    if (!dragHasFiles(e)) return;
    e.preventDefault();
    dragDepth += 1;
    document.body.classList.add('dragging');
  });
  window.addEventListener('dragover', (e) => {
    if (!dragHasFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('dragleave', (e) => {
    if (!dragHasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) document.body.classList.remove('dragging');
  });
  window.addEventListener('drop', (e) => {
    if (!dragHasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove('dragging');
    const file = e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) loadFile(file);
  });

  $('playBtn').addEventListener('click', togglePlay);
  $('loopChk').addEventListener('change', onLoopToggle);
  $('bypassBtn').addEventListener('click', () => setBypassed(!state.bypassed));
  $('resetBtn').addEventListener('click', resetBands);
  $('addBand').addEventListener('click', () => addBand(1000, 0, 'bell'));
  $('exportBtn').addEventListener('click', doExport);
  $('outName').addEventListener('keydown', (e) => { if (e.key === 'Enter') doExport(); });

  $('volSlider').addEventListener('input', (e) => setVolume(parseFloat(e.target.value), { from: 'slider' }));
  $('volSlider').addEventListener('dblclick', () => setVolume(0));
  $('volInput').addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    if (Number.isFinite(v)) setVolume(v, { from: 'number' });
  });
  $('volInput').addEventListener('change', (e) => {
    const v = parseFloat(e.target.value);
    setVolume(Number.isFinite(v) ? v : state.volume);
  });
  $('volNormalize').addEventListener('click', normalizeVolume);

  $('bandList').addEventListener('click', onBandListClick);
  $('bandList').addEventListener('focusin', onBandListFocusIn);
  $('bandList').addEventListener('input', onBandListInput);
  $('bandList').addEventListener('change', onBandListChange);

  window.addEventListener('keydown', (e) => {
    const t = e.target;
    const tag = (t && t.tagName ? t.tagName : '').toLowerCase();
    const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || (t && t.isContentEditable);
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (!state.audio) return; // shortcuts only make sense once a file is loaded
    if (e.code === 'Space' && !typing) {
      e.preventDefault();
      togglePlay();
    } else if ((e.key === 'b' || e.key === 'B') && !typing) {
      e.preventDefault();
      setBypassed(!state.bypassed);
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && !typing && state.selected >= 0) {
      e.preventDefault();
      removeBand(state.selected);
    }
  });
}

function boot() {
  // Opens with no audio loaded; the UI stays in its empty state until a file is opened.
  state.loop = $('loopChk').checked;
  state.bypassed = false;
  document.body.classList.remove('has-audio');
  $('bypassBtn').disabled = true;
  $('resetBtn').disabled = true;
  wireEvents();

  const ro = new ResizeObserver(() => { state.dirty = true; });
  ro.observe(eqCanvas);
  ro.observe(waveCanvas);
  requestAnimationFrame(loop);
}

try {
  boot();
} catch (err) {
  console.error(err);
  showFatal(err && err.message ? err.message : String(err));
}
