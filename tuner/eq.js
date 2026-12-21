// Single source of truth for the EQ math. The app uses one set of RBJ cookbook
// biquads everywhere: Web Audio BiquadFilterNodes for the live preview, the same
// coefficients for the drawn response curve and the peak readout, and the same
// direct-form II transposed biquads when rendering the WAV in the browser.

export const F_MIN = 20;
export const F_MAX = 20000;
export const GAIN_LIMIT = 18;
export const Q_MIN = 0.3;
export const Q_MAX = 12;
export const MAX_BANDS = 8;
export const VOL_MIN = -24;   // master output volume range, dB
export const VOL_MAX = 24;
export const PEAK_TARGET_DB = -1; // target for the Normalize button

// Web Audio shelves are slope-1 (S = 1), which is the Q = 1/sqrt(2) shelf.
export const SHELF_Q = Math.SQRT1_2;
// Web Audio takes Q in dB for lowpass/highpass. This value = Butterworth (no resonance).
const HP_LP_Q_DB = 20 * Math.log10(SHELF_Q);

export const TYPES = {
  bell:      { label: 'Bell',       gain: true,  q: true  },
  lowshelf:  { label: 'Low shelf',  gain: true,  q: false },
  highshelf: { label: 'High shelf', gain: true,  q: false },
  lowcut:    { label: 'Low cut',    gain: false, q: false },
  highcut:   { label: 'High cut',   gain: false, q: false },
};

export function defaultBands() {
  return [
    // Starting point for a boomy low voice: a bell cut where the fundamental / proximity bump usually sits.
    { type: 'bell', freq: 105, gain: -6, q: 1.2, enabled: true },
  ];
}

export function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

export function normalizeBand(raw) {
  const b = raw && typeof raw === 'object' ? raw : {};
  const type = Object.hasOwn(TYPES, b.type) ? b.type : 'bell';
  const spec = TYPES[type];
  let freq = Number(b.freq);
  if (!Number.isFinite(freq)) freq = type === 'bell' ? 1000 : 100;
  let q = Number(b.q);
  if (!Number.isFinite(q)) q = 1;
  let gain = Number(b.gain);
  if (!Number.isFinite(gain)) gain = 0;
  return {
    type,
    freq: clamp(freq, F_MIN, F_MAX),
    gain: spec.gain ? clamp(gain, -GAIN_LIMIT, GAIN_LIMIT) : 0,
    q: spec.q ? clamp(q, Q_MIN, Q_MAX) : type === 'bell' ? 1 : SHELF_Q,
    enabled: b.enabled !== false,
  };
}

// Biquad coefficients (RBJ cookbook, normalized so a0 = 1), matching Web Audio.
export function biquadCoeffs(type, freq, gainDb, q, sampleRate) {
  const w0 = (2 * Math.PI * clamp(freq, 1, sampleRate * 0.49)) / sampleRate;
  const cos = Math.cos(w0);
  const sin = Math.sin(w0);
  let b0, b1, b2, a0, a1, a2;

  if (type === 'bell') {
    const A = Math.pow(10, gainDb / 40);
    const alpha = sin / (2 * q);
    b0 = 1 + alpha * A;
    b1 = -2 * cos;
    b2 = 1 - alpha * A;
    a0 = 1 + alpha / A;
    a1 = -2 * cos;
    a2 = 1 - alpha / A;
  } else if (type === 'lowshelf' || type === 'highshelf') {
    const A = Math.pow(10, gainDb / 40);
    const alpha = (sin / 2) * Math.SQRT2; // S = 1
    const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
    if (type === 'lowshelf') {
      b0 = A * (A + 1 - (A - 1) * cos + twoSqrtAAlpha);
      b1 = 2 * A * (A - 1 - (A + 1) * cos);
      b2 = A * (A + 1 - (A - 1) * cos - twoSqrtAAlpha);
      a0 = A + 1 + (A - 1) * cos + twoSqrtAAlpha;
      a1 = -2 * (A - 1 + (A + 1) * cos);
      a2 = A + 1 + (A - 1) * cos - twoSqrtAAlpha;
    } else {
      b0 = A * (A + 1 + (A - 1) * cos + twoSqrtAAlpha);
      b1 = -2 * A * (A - 1 + (A + 1) * cos);
      b2 = A * (A + 1 + (A - 1) * cos - twoSqrtAAlpha);
      a0 = A + 1 - (A - 1) * cos + twoSqrtAAlpha;
      a1 = 2 * (A - 1 - (A + 1) * cos);
      a2 = A + 1 - (A - 1) * cos - twoSqrtAAlpha;
    }
  } else {
    // lowcut (highpass) / highcut (lowpass), Q = 1/sqrt(2)
    const alpha = sin / (2 * SHELF_Q);
    if (type === 'lowcut') {
      b0 = (1 + cos) / 2;
      b1 = -(1 + cos);
      b2 = (1 + cos) / 2;
    } else {
      b0 = (1 - cos) / 2;
      b1 = 1 - cos;
      b2 = (1 - cos) / 2;
    }
    a0 = 1 + alpha;
    a1 = -2 * cos;
    a2 = 1 - alpha;
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

export function bandResponseDb(band, freqs, sampleRate) {
  const { b0, b1, b2, a1, a2 } = biquadCoeffs(band.type, band.freq, band.gain, band.q, sampleRate);
  const out = new Float64Array(freqs.length);
  for (let i = 0; i < freqs.length; i++) {
    const w = (2 * Math.PI * freqs[i]) / sampleRate;
    const cos1 = Math.cos(w), sin1 = Math.sin(w);
    const cos2 = Math.cos(2 * w), sin2 = Math.sin(2 * w);
    const nr = b0 + b1 * cos1 + b2 * cos2;
    const ni = -(b1 * sin1 + b2 * sin2);
    const dr = 1 + a1 * cos1 + a2 * cos2;
    const di = -(a1 * sin1 + a2 * sin2);
    out[i] = 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di));
  }
  return out;
}

// Total EQ response in dB at each frequency, summed over enabled bands.
export function totalResponseDb(bands, freqs, sampleRate) {
  const total = new Float64Array(freqs.length);
  for (const band of bands) {
    if (!band.enabled) continue;
    const r = bandResponseDb(band, freqs, sampleRate);
    for (let i = 0; i < freqs.length; i++) total[i] += r[i];
  }
  return total;
}

// Parameters for a Web Audio BiquadFilterNode.
export function webAudioParams(band) {
  switch (band.type) {
    case 'bell':
      return { type: 'peaking', frequency: band.freq, gain: band.gain, Q: band.q };
    case 'lowshelf':
      return { type: 'lowshelf', frequency: band.freq, gain: band.gain, Q: 1 };
    case 'highshelf':
      return { type: 'highshelf', frequency: band.freq, gain: band.gain, Q: 1 };
    case 'lowcut':
      return { type: 'highpass', frequency: band.freq, gain: 0, Q: HP_LP_Q_DB };
    case 'highcut':
      return { type: 'lowpass', frequency: band.freq, gain: 0, Q: HP_LP_Q_DB };
    default:
      throw new Error(`unknown band type: ${band.type}`);
  }
}
