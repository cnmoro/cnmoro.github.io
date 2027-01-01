# Desktop utilities

A static page, no build step: OCR, text to JSON, speech to text and denoising, all in the browser.
Serve the repository root over HTTP to try it (`python3 -m http.server`), then open `/utils/`.

| File | What it is |
|---|---|
| `app.js`, `index.html`, `style.css` | the page |
| `*-worker.js` | one Web Worker per engine |
| `md-tables.js` | turns the HTML tables in the OCR markdown into pipe tables |
| `wasm/*.wasm` | built by `native/build.sh` from pinned upstream commits and `native/patches` |
| `diar-worker.js`, `speakers.js` | speaker labels: run the diarizer, match its output to the words by time |
| `model/` | Nemotron-3-Diarization, int8, in parts (`native/build.sh model` remakes it) |
| `denoiser.js` | port of the signal processing in fast-dpdfnet-vst2 `src/denoiser.h` |
| `vendor/` | ONNX Runtime Web 1.22.0 (`ort.wasm.min.mjs` and its wasm) and the DPDFNet model |
