import { serve } from './load.js';
import { instantiate } from './wasi.js';

// The model is one 101 MB file, kept in parts so that no file in the repository is too large.
const PARTS = 5;
const BYTES = 100894912;
const CACHE = 'diar-model-q8-1';

let engine = null;

async function wasmBytes() {
  // relaxed SIMD does the int8 products in one instruction on recent CPUs; older browsers get the plain build
  for (const name of ['diar-relaxed.wasm', 'diar.wasm']) {
    const res = await fetch(new URL('./wasm/' + name, import.meta.url));
    if (!res.ok) throw new Error(`Could not download ${name} (HTTP ${res.status})`);
    const bytes = await res.arrayBuffer();
    if (WebAssembly.validate(bytes)) return bytes;
  }
  throw new Error('This browser cannot run the speaker model (no WebAssembly SIMD).');
}

// One part, from the browser's cache when it has been downloaded before.
async function part(url) {
  const cache = await caches.open(CACHE).catch(() => null);
  const hit = await cache?.match(url);
  if (hit) return { res: hit, keep: null };
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not download the speaker model (HTTP ${res.status})`);
  return { res, keep: cache && ((data) => cache.put(url, new Response(data)).catch(() => {})) };
}

async function load(progress) {
  if (engine) return engine;
  const e = await instantiate(await wasmBytes());
  const ptr = e.model_alloc(BYTES);
  let at = 0;
  for (let i = 0; i < PARTS; i++) {
    const url = new URL(`./model/diar-q8.ndz.${i}`, import.meta.url);
    const { res, keep } = await part(url);
    const start = at;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (at + value.length > BYTES) throw new Error('The speaker model does not match this page. Reload and try again.');
      new Uint8Array(e.memory.buffer, ptr + at, value.length).set(value);
      at += value.length;
      progress({ load: Math.min(at / BYTES, 0.99) });
    }
    await keep?.(new Uint8Array(e.memory.buffer, ptr + start, at - start).slice());
  }
  if (at !== BYTES || e.model_load()) {
    await caches.delete(CACHE).catch(() => {});
    throw new Error('The speaker model arrived incomplete. Try again.');
  }
  return (engine = e);
}

const probs = (e, n) => {
  const out = new Float32Array(e.memory.buffer, e.result_ptr(), n).slice();
  return [out, [out.buffer]];
};

serve(async ({ type, preset, sampleRate, samples }, progress) => {
  const e = await load(progress);
  if (type === 'start') {
    if (e.start(sampleRate, preset)) throw new Error(`Speaker labels do not work at ${sampleRate} Hz.`);
    return [true];
  }
  if (type === 'finish') return probs(e, e.finish());
  const ptr = e.alloc(samples.byteLength);
  new Float32Array(e.memory.buffer, ptr, samples.length).set(samples);
  const n = e.push(ptr, samples.length);
  const out = probs(e, n);
  e.dealloc(ptr, samples.byteLength);
  return out;
});
