# Video cutter

A static page, no build step: mark the parts of a video to keep and save them as one file.
Everything runs in the browser, and after the first visit it also works with no connection.
Serve the repository root over HTTP to try it (`python3 -m http.server`), then open `/video-cutter/`.

| File | What it is |
|---|---|
| `app.js`, `index.html`, `style.css` | the page |
| `timeline.js` | the canvas timeline |
| `media.js` | opening files with Mediabunny (WebCodecs) |
| `export.js` | writing the selected parts: exact (re-encode) or instant (packet copy) |
| `convert.js` | ffmpeg.wasm, for formats or codecs the browser cannot read |
| `sw.js` | offline copy; bump `CACHE` when anything in `vendor/` changes |
| `vendor/` | mediabunny and @mediabunny/aac-encoder 1.66.8, @ffmpeg/ffmpeg and @ffmpeg/core 0.13.0 |

Notes:

- The AAC encoder used where the browser has none (Chrome on Linux, Firefox) is FFmpeg's, and
  it can loop forever on stretches of exact digital silence. `export.js` adds inaudible noise to
  avoid that and falls back to Opus audio if it stalls anyway. The same reason is behind
  `-aac_coder fast` in `convert.js`.
- Formats that have to be converted by ffmpeg are held in memory, so very large ones can fail.
