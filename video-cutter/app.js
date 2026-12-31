import { CanvasSink, BufferTarget, StreamTarget } from 'mediabunny';
import { MIN_RANGE, mergeRanges, totalLength, formatTime, formatSize } from './ranges.js';
import { openMedia, canPlay, remuxForPreview } from './media.js';
import { convertToMp4 } from './convert.js';
import { planExport, exportRanges, snapToKeyframes, AudioStalled } from './export.js';
import { Timeline } from './timeline.js';

const $ = (id) => document.getElementById(id);
const video = $('video');

let file = null;
let media = null;      // what gets cut: the file itself, or its converted copy
let previewUrl = null;
let ranges = [];
let pending = null;    // start of the part being marked
let snaps = [];        // instant mode: [keyframe, requested start] per part
let loading = null;    // AbortController
let saving = null;     // AbortController
let unsaved = false;
let selection = false; // "play selection" is running
let stopAt = null;     // end of the single part being previewed
let seekTarget = null;
let planned = null;    // Promise of the export plan

const timeline = new Timeline($('timeline'), $('overview'), {
  grab: () => stopPlayback(),
  seek: (t) => seek(t),
  edge(index, side, t) {
    const range = ranges[index];
    range[side] = side ? Math.max(t, range[0] + MIN_RANGE) : Math.min(t, range[1] - MIN_RANGE);
    unsaved = true;
    seek(range[side]);
    renderRanges();
  },
  edgeEnd() {
    ranges = mergeRanges(ranges);
    changed();
  },
});

const mode = () => document.querySelector('input[name="mode"]:checked').value;
const duration = () => media?.duration || 0;
const now = () => seekTarget ?? video.currentTime;

// ── Loading ──────────────────────────────────────────────────────────────────

function status(text, fraction) {
  $('loadStatus').textContent = text;
  $('loadBar').hidden = fraction === undefined;
  if (fraction !== undefined) $('loadBar').value = fraction;
}

async function prepare(source, signal) {
  const onProgress = (p) => signal.aborted || ($('loadBar').hidden = false, $('loadBar').value = p);
  status('Reading the file…');
  const direct = await openMedia(source).catch(() => null);
  if (direct?.videoOk && direct.audioOk) {
    if (await canPlay(source)) return { media: direct, preview: source };
    try {
      status('Preparing a preview…', 0);
      const preview = await remuxForPreview(direct, { onProgress });
      if (await canPlay(preview)) return { media: direct, preview };
    } catch (error) {
      console.warn('preview remux', error);
    }
  }
  signal.throwIfAborted();
  const accepts = async (blob) => {
    const m = await openMedia(blob).catch(() => null);
    return Boolean(m?.videoOk && m.audioOk && (await canPlay(blob)));
  };
  const converted = await convertToMp4(source, {
    accepts,
    signal,
    onStatus: (text) => status(text),
    onProgress,
  });
  return { media: await openMedia(converted), preview: converted, converted: true };
}

async function load(next) {
  if (saving) return;
  if (ranges.length && unsaved && !confirm('Discard the parts you selected?')) return;
  loading?.abort();
  const controller = (loading = new AbortController());
  close();
  file = next;
  $('drop').hidden = true;
  $('loading').hidden = false;
  try {
    const result = await prepare(next, controller.signal);
    if (controller.signal.aborted) return;
    await open(result);
  } catch (error) {
    if (controller.signal.aborted) return;
    console.error(error);
    close();
    $('drop').hidden = false;
    $('dropError').textContent = 'Could not open ' + next.name + ': ' + error.message;
  } finally {
    if (loading === controller) {
      loading = null;
      $('loading').hidden = true;
    }
  }
}

async function open(result) {
  media = result.media;
  previewUrl = URL.createObjectURL(result.preview);
  video.src = previewUrl;
  const width = await media.video.getDisplayWidth();
  const height = await media.video.getDisplayHeight();
  const codec = ((await media.video.getCodec()) || '').toUpperCase().replace('AVC', 'H.264');

  const thumbHeight = 78 * Math.min(window.devicePixelRatio || 1, 2);
  const sink = new CanvasSink(media.video, {
    width: Math.round(thumbHeight * Math.min(2.3, Math.max(0.45, width / height))),
    height: Math.round(thumbHeight),
    fit: 'cover',
  });
  const origin = media.origin;
  timeline.reset(media.duration, width / height, async (t) => (await sink.getCanvas(origin + t))?.canvas || null);

  $('info').textContent = [
    file.name,
    width + '×' + height,
    codec + (result.converted ? ' (converted)' : ''),
    Math.round(media.fps * 100) / 100 + ' fps',
    formatTime(media.duration, 0),
    formatSize(file.size),
  ].join(' · ');
  $('editor').hidden = false;
  document.body.classList.add('editing');
  replan();
  changed(false);
  updateTime();
}

function close() {
  stopPlayback();
  video.removeAttribute('src');
  video.load();
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = null;
  media?.input.dispose();
  media = null;
  file = null;
  ranges = [];
  pending = null;
  snaps = [];
  unsaved = false;
  seekTarget = null;
  timeline.reset(0, 16 / 9, null);
  $('editor').hidden = true;
  $('dropError').textContent = '';
  $('saveStatus').textContent = '';
  $('download').hidden = true;
  document.body.classList.remove('editing');
}

// ── Playback ─────────────────────────────────────────────────────────────────

function seek(t) {
  t = Math.min(duration(), Math.max(0, t));
  // One seek at a time; the latest request wins.
  if (video.seeking) seekTarget = t;
  else {
    seekTarget = null;
    video.currentTime = t;
  }
  timeline.setPlayhead(t, false);
  updateTime(t);
}

video.addEventListener('seeked', () => {
  if (seekTarget !== null) {
    const t = seekTarget;
    seekTarget = null;
    video.currentTime = t;
  }
});

function updateTime(t = now()) {
  $('time').textContent = formatTime(t) + ' / ' + formatTime(duration());
  if (pending !== null) $('mark').textContent = '■ Set end · ' + formatTime(Math.abs(t - pending));
}

function stopPlayback() {
  selection = false;
  stopAt = null;
  video.pause();
}

function togglePlay() {
  if (!media) return;
  if (video.paused) {
    selection = false;
    stopAt = null;
    video.play().catch(() => {});
  } else stopPlayback();
}

function playSelection() {
  if (!ranges.length) return;
  stopPlayback();
  selection = true;
  seek(ranges[0][0]);
  video.play().catch(() => {});
}

function tick() {
  if (!media || video.paused) return;
  let t = now();
  if (stopAt !== null && t >= stopAt) {
    video.pause();
    seek(stopAt);
    stopAt = null;
    return;
  }
  if (selection && !video.seeking && seekTarget === null) {
    const part = ranges.find(([, b]) => t < b - 0.01);
    if (!part) {
      stopPlayback();
      return;
    }
    if (t < part[0] - 0.01) {
      seek(part[0]);
      t = part[0];
    }
  }
  timeline.setPlayhead(t, true);
  updateTime(t);
  requestAnimationFrame(tick);
}

video.addEventListener('play', () => {
  $('play').textContent = '❚❚ Pause';
  requestAnimationFrame(tick);
});
video.addEventListener('pause', () => {
  $('play').textContent = '▶ Play';
  timeline.setPlayhead(now(), false);
  updateTime();
});
video.addEventListener('ended', () => (selection = false));
video.addEventListener('timeupdate', () => {
  if (!media || seekTarget !== null) return;
  timeline.setPlayhead(video.currentTime, false);
  updateTime();
});
video.addEventListener('click', togglePlay);

// ── Parts ────────────────────────────────────────────────────────────────────

function setStart() {
  if (!media) return;
  pending = now();
  changed(false);
}

function setEnd() {
  if (!media) return;
  if (pending === null) {
    $('hint').textContent = 'Set a start first.';
    return;
  }
  const t = now();
  const a = Math.min(pending, t);
  const b = Math.max(pending, t);
  if (b - a < MIN_RANGE) {
    $('hint').textContent = 'Move the playhead away from the start first.';
    return;
  }
  pending = null;
  ranges = mergeRanges([...ranges, [a, b]]);
  changed();
}

function cancelMark() {
  pending = null;
  changed(false);
}

let snapRequest = 0;
async function updateSnaps() {
  const request = ++snapRequest;
  let next = [];
  if (media && mode() === 'copy' && ranges.length) {
    const parts = await snapToKeyframes(media, ranges);
    // Show how far before each requested start the file will really begin.
    next = ranges.flatMap(([a]) => {
      const part = parts.find((p) => a >= p.start - 1e-3 && a <= p.end + 1e-3);
      return part && a - part.start > 0.05 ? [[part.start, a]] : [];
    });
  }
  if (request !== snapRequest) return;
  snaps = next;
  timeline.set({ snaps });
  renderRanges();
}

function renderRanges() {
  const list = $('parts');
  list.replaceChildren(
    ...ranges.map(([a, b], index) => {
      const item = document.createElement('li');
      const label = document.createElement('button');
      label.className = 'part';
      label.title = 'Go to the start of this part';
      label.textContent = formatTime(a) + ' → ' + formatTime(b);
      label.onclick = () => {
        stopPlayback();
        seek(a);
        timeline.setPlayhead(a, true);
      };
      const length = document.createElement('span');
      length.className = 'length';
      length.textContent = formatTime(b - a);
      const snap = snaps.find((s) => Math.abs(s[1] - a) < 1e-6);
      if (snap) {
        const note = document.createElement('em');
        note.textContent = ' starts at ' + formatTime(snap[0]);
        length.append(note);
      }
      const play = document.createElement('button');
      play.textContent = '▶';
      play.setAttribute('aria-label', 'Play part ' + (index + 1));
      play.onclick = () => {
        stopPlayback();
        stopAt = b;
        seek(a);
        video.play().catch(() => {});
      };
      const remove = document.createElement('button');
      remove.textContent = '✕';
      remove.setAttribute('aria-label', 'Remove part ' + (index + 1));
      remove.onclick = () => {
        stopPlayback();
        ranges.splice(index, 1);
        changed();
      };
      item.append(label, length, play, remove);
      return item;
    }),
  );
  $('empty').hidden = ranges.length > 0;
  $('playSelection').disabled = !ranges.length;
  $('save').disabled = !ranges.length || Boolean(saving);
  $('save').textContent = ranges.length
    ? 'Save video · ' + ranges.length + (ranges.length > 1 ? ' parts · ' : ' part · ') + formatTime(totalLength(ranges))
    : 'Save video';
}

function changed(edited = true) {
  if (edited) {
    unsaved = ranges.length > 0;
    $('saveStatus').textContent = '';
    $('download').hidden = true;
  }
  $('mark').classList.toggle('recording', pending !== null);
  $('mark').textContent = pending === null ? '● Set start' : '■ Set end';
  $('cancelMark').hidden = pending === null;
  $('hint').textContent = '';
  timeline.set({ ranges, pending });
  updateTime();
  renderRanges();
  updateSnaps();
}

// ── Saving ───────────────────────────────────────────────────────────────────

function replan() {
  if (!media) return;
  planned = planExport(media, mode());
  planned.then(
    (plan) => {
      $('format').textContent = plan.extension.slice(1).toUpperCase() +
        (plan.mode === 'copy' ? ' · streams copied as they are' : ' · ' + plan.codec.toUpperCase().replace('AVC', 'H.264') +
          ' at about ' + Math.round(plan.bitrate / 1e5) / 10 + ' Mbit/s');
    },
    (error) => ($('format').textContent = error.message),
  );
}

async function save() {
  if (!media || !ranges.length || saving) return;
  stopPlayback();
  const controller = (saving = new AbortController());
  const parts = ranges.map((r) => [...r]);
  const source = media;
  $('download').hidden = true;
  $('saveStatus').textContent = '';
  $('save').disabled = true;
  document.body.classList.add('saving');
  try {
    const plan = await planned;
    const name = file.name.replace(/\.[^.]+$/, '') + '-cut' + plan.extension;

    // Where possible, write straight into the file the user picks, however large.
    let handle = null;
    if (window.showSaveFilePicker) {
      try {
        handle = await showSaveFilePicker({
          suggestedName: name,
          types: [{ description: 'Video', accept: { [plan.mime.split(';')[0]]: [plan.extension] } }],
        });
      } catch (error) {
        if (error.name === 'AbortError') return;
      }
    }

    const started = performance.now();
    $('saveProgress').hidden = false;
    $('saveBar').value = 0;
    $('saveStatus').textContent = 'Saving…';
    let painted = 0;
    let target;
    const attempt = async (extra) => {
      let failed = false;
      let writable = null;
      if (handle) {
        writable = await handle.createWritable();
        target = new StreamTarget(new WritableStream({
          write: (chunk) => writable.write(chunk),
          // Aborting leaves whatever was there before untouched.
          close: () => (failed ? writable.abort() : writable.close()),
          abort: () => writable.abort(),
        }), { chunked: true });
      } else target = new BufferTarget();
      const options = { ...plan, ...extra, formatOptions: { fastStart: handle ? false : 'in-memory' } };
      try {
        await exportRanges(source, parts, options, target, {
          signal: controller.signal,
          onFail: () => (failed = true),
          onProgress(fraction) {
            const time = performance.now();
            if (time - painted < 100) return;
            painted = time;
            $('saveBar').value = fraction;
            const elapsed = (time - started) / 1000;
            const left = fraction > 0.02 && elapsed > 2 ? ' · about ' + formatTime((elapsed / fraction) * (1 - fraction), 0) + ' left' : '';
            $('saveStatus').textContent = 'Saving… ' + Math.floor(fraction * 100) + '%' + left;
          },
        });
      } catch (error) {
        if (failed && error instanceof AudioStalled) await writable?.abort().catch(() => {});
        throw error;
      }
    };

    let note = '';
    try {
      await attempt();
    } catch (error) {
      if (!(error instanceof AudioStalled) || controller.signal.aborted) throw error;
      console.warn(error);
      $('saveStatus').textContent = 'The audio encoder stalled. Starting again with Opus audio…';
      await attempt({ audioCodec: 'opus' });
      note = ' The audio is in Opus format.';
    }

    unsaved = false;
    if (handle) {
      const saved = await handle.getFile();
      $('saveStatus').textContent = 'Saved ' + handle.name + ' (' + formatSize(saved.size) + ').' + note;
    } else {
      const blob = new Blob([target.buffer], { type: plan.mime });
      const link = $('download');
      if (link.href.startsWith('blob:')) URL.revokeObjectURL(link.href);
      link.href = URL.createObjectURL(blob);
      link.download = name;
      link.textContent = 'Download again';
      link.hidden = false;
      link.click();
      $('saveStatus').textContent = 'Saved ' + name + ' (' + formatSize(blob.size) + ') to your downloads.' + note;
    }
  } catch (error) {
    if (!controller.signal.aborted) console.error(error);
    $('saveStatus').textContent = controller.signal.aborted
      ? 'Cancelled.'
      : 'Could not save: ' + error.message + (mode() === 'exact' ? ' You can also try the instant mode.' : '');
  } finally {
    saving = null;
    $('saveProgress').hidden = true;
    document.body.classList.remove('saving');
    renderRanges();
  }
}

// ── Wiring ───────────────────────────────────────────────────────────────────

const pick = () => $('file').click();
$('choose').onclick = pick;
$('another').onclick = pick;
$('file').onchange = () => {
  const next = $('file').files[0];
  $('file').value = '';
  if (next) load(next);
};
$('cancelLoad').onclick = () => {
  loading?.abort();
  loading = null;
  close();
  $('loading').hidden = true;
  $('drop').hidden = false;
};

addEventListener('dragover', (e) => {
  e.preventDefault();
  document.body.classList.add('dragging');
});
addEventListener('dragleave', (e) => !e.relatedTarget && document.body.classList.remove('dragging'));
addEventListener('drop', (e) => {
  e.preventDefault();
  document.body.classList.remove('dragging');
  const next = e.dataTransfer.files[0];
  if (next) load(next);
});

$('play').onclick = togglePlay;
$('mark').onclick = () => (pending === null ? setStart() : setEnd());
$('cancelMark').onclick = cancelMark;
$('playSelection').onclick = playSelection;
for (const button of document.querySelectorAll('[data-step]')) {
  button.onclick = () => {
    stopPlayback();
    const step = button.dataset.step;
    const amount = step.endsWith('f') ? parseFloat(step) / media.fps : parseFloat(step);
    seek(now() + amount);
    timeline.setPlayhead(now(), true);
  };
}
$('zoomIn').onclick = () => timeline.zoom(2);
$('zoomOut').onclick = () => timeline.zoom(0.5);
$('zoomFit').onclick = () => timeline.fit();
for (const radio of document.querySelectorAll('input[name="mode"]')) {
  radio.onchange = () => {
    replan();
    changed();
  };
}
$('save').onclick = save;
$('cancelSave').onclick = () => saving?.abort();

addEventListener('keydown', (e) => {
  if (!media || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.target.matches('input, textarea, select')) return;
  if (e.key === ' ' && e.target.matches('button, a')) return; // the button handles it
  const step = (amount) => {
    stopPlayback();
    seek(now() + amount);
    timeline.setPlayhead(now(), true);
  };
  const actions = {
    ' ': togglePlay,
    k: togglePlay,
    i: setStart,
    o: setEnd,
    m: () => (pending === null ? setStart() : setEnd()),
    Escape: cancelMark,
    ArrowLeft: () => step(e.shiftKey ? -10 : -1),
    ArrowRight: () => step(e.shiftKey ? 10 : 1),
    ',': () => step(-1 / media.fps),
    '.': () => step(1 / media.fps),
    Home: () => step(-duration()),
    End: () => step(duration()),
    '+': () => timeline.zoom(2),
    '=': () => timeline.zoom(2),
    '-': () => timeline.zoom(0.5),
  };
  const action = actions[e.key.length === 1 ? e.key.toLowerCase() : e.key];
  if (!action) return;
  e.preventDefault();
  action();
});

addEventListener('beforeunload', (e) => {
  if ((ranges.length && unsaved) || saving) e.preventDefault();
});

// ── Offline ──────────────────────────────────────────────────────────────────

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch((error) => console.warn('service worker', error));
  navigator.serviceWorker.ready.then(() => ($('offline').textContent = '✓ Saved for offline use'));
}

$('choose').disabled = false;
