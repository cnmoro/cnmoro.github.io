import { fetchBytes, serve } from './load.js';
import { instantiate } from './wasi.js';

let engine = null;

async function load(progress) {
  if (engine) return engine;
  const bytes = await fetchBytes(new URL('./wasm/asr.wasm', import.meta.url), 45.7e6, (p) => progress({ load: p }));
  return (engine = await instantiate(bytes));
}

const events = (e, len) => JSON.parse(new TextDecoder().decode(new Uint8Array(e.memory.buffer, e.result_ptr(), len).slice()));

serve(async ({ type, lang, live, sampleRate, samples }, progress) => {
  const e = await load(progress);
  if (type === 'start') {
    if (e.start(lang === 'en' ? 0 : 1, live ? 1 : 0, sampleRate)) throw new Error(`Unsupported sample rate: ${sampleRate} Hz`);
    return [true];
  }
  if (type === 'finish') return [events(e, e.finish())];
  const ptr = e.alloc(samples.byteLength);
  new Float32Array(e.memory.buffer, ptr, samples.length).set(samples);
  const len = e.push(ptr, samples.length);
  const out = events(e, len);
  e.dealloc(ptr, samples.byteLength);
  return [out];
});
