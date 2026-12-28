import { fetchBytes, serve } from './load.js';
import { instantiate } from './wasi.js';

let engine = null;

async function load(progress) {
  if (engine) return engine;
  const bytes = await fetchBytes(new URL('./wasm/ocr.wasm', import.meta.url), 3.7e6, (p) => progress({ load: p }));
  const e = await instantiate(bytes);
  e.init();
  return (engine = e);
}

serve(async ({ type, gray, width, height }, progress) => {
  const e = await load(progress);
  if (type === 'load') return [true];
  progress({ run: true });
  const ptr = e.alloc(gray.length);
  new Uint8Array(e.memory.buffer, ptr, gray.length).set(gray);
  const len = e.ocr(ptr, width, height);
  const json = new TextDecoder().decode(new Uint8Array(e.memory.buffer, e.result_ptr(), len).slice());
  e.dealloc(ptr, gray.length);
  return [JSON.parse(json)];
});
