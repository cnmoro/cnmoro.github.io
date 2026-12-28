import * as ort from './vendor/ort.wasm.min.mjs';
import { fetchBytes, serve } from './load.js';
import { denoise } from './denoiser.js';

ort.env.wasm.numThreads = 1; // threads need cross-origin isolation, which GitHub Pages cannot send
ort.env.wasm.wasmPaths = new URL('./vendor/', import.meta.url).href;

let session = null;

async function load(progress) {
  if (session) return session;
  const model = await fetchBytes(new URL('./vendor/dpdfnet.onnx', import.meta.url), 8.7e6, (p) => progress({ load: p }));
  return (session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] }));
}

serve(async ({ samples }, progress) => {
  const s = await load(progress);
  const clean = await denoise(ort, s, samples, (p) => progress({ run: p }));
  return [clean, [clean.buffer]];
});
