// The streaming processor of fast-dpdfnet-vst2 (src/denoiser.h) for a whole 16 kHz recording: a 320-point
// STFT with 160-sample hops around the DPDFNet ONNX model. The model takes many frames per call.
import { filterBank, initialErb, initialSpec } from './denoise-constants.js';

const N = 320, HOP = 160, BINS = 161, FRAMES = 100;
const DELAY = 320; // samples from input to output

const STATES = {
  erb_c0_buf: [1, 1, 2, 32], df_c0_buf: [1, 2, 2, 96], h_enc: [1, 1, 256], h_erb: [2, 1, 256], h_df: [2, 1, 256],
  df_convp_buf: [1, 64, 4, 96], mask_spec_buf: [1, 2, 161, 2], coefs_buf: [1, 2, 96, 5, 2], df_spec_buf: [1, 4, 161, 2],
};

const window_ = new Float32Array(N);
const cos = new Float32Array(N), sin = new Float32Array(N);
for (let i = 0; i < N; i++) {
  window_[i] = Math.sin((Math.PI / 2) * Math.sin((Math.PI * (i + 0.5)) / N) ** 2);
  cos[i] = Math.cos((2 * Math.PI * i) / N);
  sin[i] = Math.sin((2 * Math.PI * i) / N);
}

export async function denoise(ort, session, samples, onProgress) {
  const total = Math.ceil((samples.length + DELAY) / HOP);
  const out = new Float32Array(total * HOP);
  const erb = Float32Array.from(initialErb), spec = Float32Array.from(initialSpec);
  const tail = new Float32Array(HOP), overlap = new Float32Array(HOP), frame = new Float32Array(N);
  let states = {};
  for (const [name, dims] of Object.entries(STATES)) {
    states[name] = new ort.Tensor('float32', new Float32Array(dims.reduce((a, b) => a * b)), dims);
  }

  for (let first = 0; first < total; first += FRAMES) {
    const T = Math.min(FRAMES, total - first);
    const erbFeat = new Float32Array(T * 32), specFeat = new Float32Array(2 * T * 96), scaled = new Float32Array(T * BINS * 2);

    for (let t = 0; t < T; t++) {
      const at = (first + t) * HOP;
      for (let i = 0; i < HOP; i++) {
        const x = at + i < samples.length ? samples[at + i] : 0;
        frame[i] = tail[i] * window_[i];
        frame[i + HOP] = x * window_[i + HOP];
        tail[i] = x;
      }
      const bands = new Float64Array(32);
      for (let k = 0; k < BINS; k++) {
        let re = 0, im = 0;
        for (let n = 0, p = 0; n < N; n++) {
          re += frame[n] * cos[p];
          im -= frame[n] * sin[p];
          p += k;
          if (p >= N) p -= N;
        }
        re /= N;
        im /= N;
        const power = re * re + im * im;
        scaled[(t * BINS + k) * 2] = re;
        scaled[(t * BINS + k) * 2 + 1] = im;
        for (let b = 0; b < 32; b++) bands[b] += power * filterBank[k * 32 + b];
        if (k < 96) {
          spec[k] = 0.98 * spec[k] + 0.02 * Math.sqrt(power);
          const scale = 1 / Math.sqrt(spec[k] + 1e-12);
          specFeat[t * 96 + k] = re * scale;
          specFeat[(T + t) * 96 + k] = im * scale;
        }
      }
      for (let b = 0; b < 32; b++) {
        const level = 10 * Math.log10(bands[b] + 1e-10);
        erb[b] = 0.98 * erb[b] + 0.02 * level;
        erbFeat[t * 32 + b] = (level - erb[b]) * 0.025;
      }
    }

    const result = await session.run({
      erb_feat: new ort.Tensor('float32', erbFeat, [1, 1, T, 32]),
      spec_feat: new ort.Tensor('float32', specFeat, [1, 2, T, 96]),
      spec_scaled: new ort.Tensor('float32', scaled, [1, T, BINS, 2]),
      ...states,
    });
    for (const name of Object.keys(STATES)) states[name] = result[`${name}_out`];

    const clean = result.spec_e.data;
    for (let t = 0; t < T; t++) {
      // inverse transform of a real signal from bins 0..160, both halves of the frame
      const base = t * BINS * 2;
      for (let n = 0; n < N; n++) {
        let v = clean[base] + (n & 1 ? -clean[base + 2 * HOP] : clean[base + 2 * HOP]);
        for (let k = 1, p = n; k < HOP; k++) {
          v += 2 * (clean[base + 2 * k] * cos[p] - clean[base + 2 * k + 1] * sin[p]);
          p += n;
          if (p >= N) p -= N;
        }
        frame[n] = v;
      }
      const at = (first + t) * HOP;
      for (let i = 0; i < HOP; i++) {
        out[at + i] = overlap[i] + (frame[i] * window_[i]) / N;
        overlap[i] = (frame[i + HOP] * window_[i + HOP]) / N;
      }
    }
    onProgress?.((first + T) / total);
  }
  return out.slice(DELAY, DELAY + samples.length);
}
