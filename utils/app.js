import { workerClient } from './rpc.js';
import { concat, decodeAudio, record, recordPlayback, resample, wavBlob } from './audio.js';
import { pipeTables } from './md-tables.js';

const $ = (id) => document.getElementById(id);
const ocr = workerClient(new URL('./ocr-worker.js', import.meta.url));
const asr = workerClient(new URL('./asr-worker.js', import.meta.url));
const dn = workerClient(new URL('./denoise-worker.js', import.meta.url));

function status(id, text, isError = false) {
  $(id).textContent = text;
  $(id).classList.toggle('error', isError);
}
const fail = (id) => (error) => status(id, error.message, true);
const percent = (p) => `${Math.round(p * 100)}%`;

async function copy(text, button) {
  const label = button.dataset.label ?? (button.dataset.label = button.textContent);
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied ✓';
  } catch {
    button.textContent = 'Copy failed';
  }
  setTimeout(() => (button.textContent = label), 1400);
}
document.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', () => copy($(b.dataset.copy).value, b)));

/* ---------- tabs ---------- */

const tabs = [...document.querySelectorAll('[data-tab]')];
let current = 'ocr';

function show(name) {
  current = tabs.some((t) => t.dataset.tab === name) ? name : 'ocr';
  for (const t of tabs) {
    const on = t.dataset.tab === current;
    t.setAttribute('aria-selected', on);
    $(t.dataset.tab).hidden = !on;
  }
  history.replaceState(null, '', `#${current}`);
  // the OCR engine is small: have it ready before the first paste
  if (current === 'ocr') ocr.call({ type: 'load' }).catch(fail('ocrStatus'));
}
tabs.forEach((t) => t.addEventListener('click', () => show(t.dataset.tab)));
addEventListener('hashchange', () => show(location.hash.slice(1)));

/* ---------- image to text ---------- */

let page = null;
let view = 'text';
let ocrRun = 0;

// grayscale as OpenCV computes it; transparency over white
async function toGray(blob) {
  const image = await createImageBitmap(blob).catch(() => {
    throw new Error('This browser cannot read that image.');
  });
  const scale = Math.min(1, Math.sqrt(16e6 / (image.width * image.height)));
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const ctx = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(image, 0, 0, width, height);
  const rgba = ctx.getImageData(0, 0, width, height).data;
  const gray = new Uint8Array(width * height);
  for (let i = 0; i < gray.length; i++) {
    gray[i] = (rgba[4 * i] * 4899 + rgba[4 * i + 1] * 9617 + rgba[4 * i + 2] * 1868 + 8192) >> 14;
  }
  return { gray, width, height };
}

function showText() {
  const text = page ? (page[view] ?? page.text) : '';
  $('ocrText').value = view === 'markdown' ? pipeTables(text) : text;
}

async function readImage(blob) {
  const run = ++ocrRun;
  show('ocr');
  page = null;
  showText();
  URL.revokeObjectURL($('ocrPreview').src);
  $('ocrPreview').src = URL.createObjectURL(blob);
  $('ocrGrid').hidden = false;
  status('ocrStatus', 'Reading…');
  try {
    const image = await toGray(blob);
    const started = performance.now();
    const result = await ocr.call({ type: 'ocr', ...image }, {
      transfer: [image.gray.buffer],
      onProgress: (p) => run === ocrRun && status('ocrStatus', p.load ? `Loading the OCR engine… ${percent(p.load)}` : 'Reading…'),
    });
    if (run !== ocrRun) return;
    page = result;
    showText();
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    status('ocrStatus', result.lines.length ? `${result.lines.length} lines in ${seconds} s` : 'No text found.');
  } catch (error) {
    if (run === ocrRun) fail('ocrStatus')(error);
  }
}

$('ocrPaste').addEventListener('click', async () => {
  try {
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find((t) => t.startsWith('image/'));
      if (type) return readImage(await item.getType(type));
    }
    status('ocrStatus', 'There is no image in the clipboard.', true);
  } catch {
    status('ocrStatus', 'The browser did not give access to the clipboard. Press Ctrl+V instead.', true);
  }
});
$('ocrOpen').addEventListener('click', () => $('ocrFile').click());
$('ocrFile').addEventListener('change', (e) => {
  if (e.target.files[0]) readImage(e.target.files[0]);
  e.target.value = '';
});
$('ocrView').addEventListener('click', (e) => {
  const chosen = e.target.dataset.view;
  if (!chosen) return;
  view = chosen;
  for (const b of $('ocrView').children) b.setAttribute('aria-pressed', b.dataset.view === view);
  showText();
});

/* ---------- text to JSON ---------- */

function encode() {
  const text = $('jsonIn').value;
  $('jsonOut').value = text ? JSON.stringify(text) : '';
}
function encodeAndCopy(text) {
  $('jsonIn').value = text;
  encode();
  navigator.clipboard.writeText($('jsonOut').value).then(
    () => status('jsonStatus', 'Encoded and copied to the clipboard.'),
    () => status('jsonStatus', 'Encoded. Press Copy to put it in the clipboard.'),
  );
}
$('jsonIn').addEventListener('input', () => {
  status('jsonStatus', '');
  encode();
});
$('jsonClear').addEventListener('click', () => {
  $('jsonIn').value = '';
  status('jsonStatus', '');
  encode();
  $('jsonIn').focus();
});
$('jsonPaste').addEventListener('click', async () => {
  try {
    const text = await navigator.clipboard.readText();
    if (text) encodeAndCopy(text);
    else status('jsonStatus', 'There is no text in the clipboard.', true);
  } catch {
    status('jsonStatus', 'The browser did not give access to the clipboard. Press Ctrl+V instead.', true);
  }
});

/* ---------- speech to text ---------- */

let lang = localStorage.getItem('utils.lang') ?? (navigator.language.startsWith('pt') ? 'pt' : 'en');
let asrJob = null; // {recorder?, cancelled}

function setLang(next) {
  lang = next;
  localStorage.setItem('utils.lang', lang);
  for (const b of $('asrLang').children) b.setAttribute('aria-pressed', b.dataset.lang === lang);
}
$('asrLang').addEventListener('click', (e) => e.target.dataset.lang && setLang(e.target.dataset.lang));
setLang(lang);

const finals = [];
function applyEvents(events) {
  for (const e of events) {
    if (e.type === 'final') {
      finals.push(e.text);
      $('asrPartial').textContent = '';
    } else {
      $('asrPartial').textContent = e.text;
    }
  }
  $('asrFinal').textContent = finals.join(' ');
  $('asrText').scrollTop = $('asrText').scrollHeight;
}
function clearTranscript() {
  finals.length = 0;
  $('asrFinal').textContent = $('asrPartial').textContent = '';
}
$('asrCopy').addEventListener('click', (e) => copy([...finals, $('asrPartial').textContent].join(' ').trim(), e.target));

const sources = { asrRecord: '● Record mic', asrSpeakers: '● Record PC audio' };

// mode: null, 'file', or the id of the button that is recording
function asrBusy(mode) {
  for (const [id, label] of Object.entries(sources)) {
    $(id).disabled = !!mode && mode !== id;
    $(id).classList.toggle('recording', mode === id);
    $(id).textContent = mode === id ? '■ Stop' : label;
  }
  $('asrOpen').disabled = !!mode;
  $('asrStop').hidden = mode !== 'file';
  for (const b of $('asrLang').children) b.disabled = !!mode;
}

const loading = (p) => p.load && status('asrStatus', `Downloading the speech model… ${percent(p.load)}`);

async function stopSpeech() {
  const job = asrJob;
  if (!job?.recorder || job.stopping) return;
  job.stopping = true;
  status('asrStatus', 'Finishing…');
  try {
    await job.recorder.stop();
    await job.sent;
    applyEvents(await asr.call({ type: 'finish' }));
    if (job.error) throw job.error;
    status('asrStatus', finals.length ? 'Done.' : 'No speech heard.');
  } catch (error) {
    fail('asrStatus')(error);
  }
  asrJob = null;
  asrBusy(null);
}

async function recordSpeech(source) {
  if (asrJob) return stopSpeech();
  const speakers = source === 'asrSpeakers';
  const job = (asrJob = {});
  asrBusy(source);
  clearTranscript();
  status('asrStatus', speakers ? 'Choose what to share…' : 'Starting the microphone…');
  try {
    // audio recorded while the model is still loading waits in the worker's queue
    const early = [];
    let feed = (block) => early.push(block);
    const onBlock = (block) => feed(block);
    job.recorder = await (speakers ? recordPlayback(onBlock, () => asrJob === job && stopSpeech()) : record(onBlock));
    let ready = false;
    status('asrStatus', 'Listening… (loading the model)');
    job.sent = asr.call({ type: 'start', lang, live: true, sampleRate: job.recorder.sampleRate }, { onProgress: loading }).then(() => {
      ready = true;
      if (!job.stopping) status('asrStatus', 'Listening…');
    });
    job.sent.catch((error) => (job.error = error));
    feed = (samples) => {
      job.sent = asr.call({ type: 'push', samples }, { transfer: [samples.buffer] }).then(applyEvents);
      job.sent.catch((error) => (job.error ??= error));
    };
    early.forEach(feed);
    if (ready) status('asrStatus', 'Listening…');
  } catch (error) {
    await job.recorder?.stop();
    asrJob = null;
    asrBusy(null);
    const denied = speakers ? 'Nothing was shared.' : 'Microphone permission was denied.';
    fail('asrStatus')(error.name === 'NotAllowedError' ? new Error(denied) : error);
  }
}

async function transcribeFile(blob) {
  show('s2t');
  if (asrJob) return status('asrStatus', 'Finish the current transcription first.', true);
  const job = (asrJob = {});
  asrBusy('file');
  clearTranscript();
  status('asrStatus', 'Decoding the audio…');
  try {
    const samples = await decodeAudio(blob);
    if (job.cancelled) return;
    await asr.call({ type: 'start', lang, live: false, sampleRate: 16000 }, { onProgress: loading });
    const step = 16000 * 2;
    for (let at = 0; at < samples.length && !job.cancelled; at += step) {
      status('asrStatus', `Transcribing… ${percent(at / samples.length)}`);
      const chunk = samples.slice(at, at + step);
      const events = await asr.call({ type: 'push', samples: chunk }, { transfer: [chunk.buffer] });
      if (job.cancelled) return;
      applyEvents(events);
    }
    if (job.cancelled) return;
    applyEvents(await asr.call({ type: 'finish' }));
    status('asrStatus', finals.length ? 'Done.' : 'No speech found.');
  } catch (error) {
    if (!job.cancelled) fail('asrStatus')(error);
  } finally {
    if (asrJob === job) {
      asrJob = null;
      asrBusy(null);
    }
  }
}

for (const id of Object.keys(sources)) $(id).addEventListener('click', () => recordSpeech(id));
$('asrOpen').addEventListener('click', () => $('asrFile').click());
$('asrFile').addEventListener('change', (e) => {
  if (e.target.files[0]) transcribeFile(e.target.files[0]);
  e.target.value = '';
});
$('asrStop').addEventListener('click', () => {
  if (!asrJob) return;
  asrJob.cancelled = true;
  asrJob = null;
  asrBusy(null);
  status('asrStatus', 'Cancelled.');
});

/* ---------- denoise ---------- */

let dnRecorder = null;
let dnWorking = false;

function dnButtons() {
  $('dnRecord').disabled = dnWorking;
  $('dnOpen').disabled = dnWorking || !!dnRecorder;
  $('dnRecord').classList.toggle('recording', !!dnRecorder);
  $('dnRecord').textContent = dnRecorder ? '■ Stop' : '● Record';
}

function setAudio(element, blob) {
  URL.revokeObjectURL(element.src);
  element.src = URL.createObjectURL(blob);
}

async function clean(load, name) {
  dnWorking = true;
  dnButtons();
  $('dnPlayers').hidden = true;
  status('dnStatus', 'Decoding the audio…');
  try {
    const samples = await load();
    if (!samples.length) throw new Error('There is no audio in it.');
    setAudio($('dnBefore'), wavBlob(samples, 16000));
    const started = performance.now();
    const out = await dn.call({ samples }, {
      onProgress: (p) => status('dnStatus', p.run !== undefined ? `Removing noise… ${percent(p.run)}` : `Loading the model… ${percent(p.load)}`),
    });
    const wav = wavBlob(out, 16000);
    setAudio($('dnAfter'), wav);
    $('dnDownload').href = $('dnAfter').src;
    $('dnDownload').download = `${name}-denoised.wav`;
    $('dnPlayers').hidden = false;
    status('dnStatus', `${(out.length / 16000).toFixed(1)} s of audio cleaned in ${((performance.now() - started) / 1000).toFixed(1)} s.`);
  } catch (error) {
    fail('dnStatus')(error);
  }
  dnWorking = false;
  dnButtons();
}

function cleanFile(blob) {
  show('denoise');
  if (dnWorking || dnRecorder) return status('dnStatus', 'Finish the current audio first.', true);
  return clean(() => decodeAudio(blob), (blob.name ?? 'audio').replace(/\.[^.]*$/, ''));
}

let dnBlocks = [];
let dnStarting = false;
$('dnRecord').addEventListener('click', async () => {
  if (dnStarting) return;
  if (dnRecorder) {
    const recorder = dnRecorder;
    dnRecorder = null;
    dnWorking = true;
    dnButtons();
    await recorder.stop();
    return clean(() => resample(concat(dnBlocks), recorder.sampleRate, 16000), 'recording');
  }
  dnStarting = true;
  try {
    dnBlocks = [];
    // the browser's own noise suppression off: the point is to hear the model's work
    dnRecorder = await record((b) => dnBlocks.push(b), { noiseSuppression: false, echoCancellation: false });
    $('dnPlayers').hidden = true;
    status('dnStatus', 'Recording…');
  } catch (error) {
    fail('dnStatus')(error.name === 'NotAllowedError' ? new Error('Microphone permission was denied.') : error);
  }
  dnStarting = false;
  dnButtons();
});
$('dnOpen').addEventListener('click', () => $('dnFile').click());
$('dnFile').addEventListener('change', (e) => {
  if (e.target.files[0]) cleanFile(e.target.files[0]);
  e.target.value = '';
});

/* ---------- paste and drop, anywhere on the page ---------- */

const isImage = (f) => f.type.startsWith('image/');
const isAudio = (f) => /^(audio|video)\//.test(f.type);

function takeFile(file) {
  if (isImage(file)) readImage(file);
  else if (isAudio(file)) (current === 'denoise' ? cleanFile : transcribeFile)(file);
  else return false;
  return true;
}

addEventListener('paste', (e) => {
  const file = [...e.clipboardData.files].find((f) => isImage(f) || isAudio(f));
  const typing = e.target.matches?.('textarea:not([readonly]), input');
  const text = e.clipboardData.getData('text/plain');
  // copying from office apps puts a picture next to the text: in a text box, the text wins
  if (file && !(typing && text)) {
    e.preventDefault();
    takeFile(file);
  } else if (current === 'json' && !typing && text) {
    e.preventDefault();
    encodeAndCopy(text);
  } else if (current === 'ocr' && !typing) {
    status('ocrStatus', 'There is no image in the clipboard.', true);
  }
});

let dragDepth = 0;
const hasFiles = (e) => e.dataTransfer?.types.includes('Files');
const highlight = (on) => document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('dragging', on && p.id !== 'json'));
addEventListener('dragenter', (e) => {
  if (hasFiles(e) && ++dragDepth) highlight(true);
});
addEventListener('dragleave', (e) => {
  if (hasFiles(e) && --dragDepth <= 0) highlight((dragDepth = 0));
});
addEventListener('dragover', (e) => hasFiles(e) && e.preventDefault());
addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  highlight((dragDepth = 0));
  const file = e.dataTransfer.files[0];
  if (file && !takeFile(file)) status(`${{ ocr: 'ocr', json: 'json', s2t: 'asr', denoise: 'dn' }[current]}Status`, 'That file type is not supported.', true);
});

show(location.hash.slice(1));
