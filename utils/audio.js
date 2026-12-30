// Decoding, recording and WAV writing, all in the browser.

// Any audio (or video) file the browser can play, as mono samples at `rate`.
export async function decodeAudio(blob, rate = 16000) {
  const ctx = new OfflineAudioContext(1, 1, rate);
  let buffer;
  try {
    buffer = await ctx.decodeAudioData(await blob.arrayBuffer());
  } catch {
    throw new Error('This browser cannot decode that file. Try WAV, MP3, M4A, OGG or WebM.');
  }
  return mono(buffer);
}

function mono(buffer) {
  const out = buffer.getChannelData(0).slice();
  for (let c = 1; c < buffer.numberOfChannels; c++) {
    const x = buffer.getChannelData(c);
    for (let i = 0; i < out.length; i++) out[i] += x[i];
  }
  if (buffer.numberOfChannels > 1) for (let i = 0; i < out.length; i++) out[i] /= buffer.numberOfChannels;
  return out;
}

export async function resample(samples, from, to) {
  if (from === to) return samples;
  const ctx = new OfflineAudioContext(1, Math.max(1, Math.ceil((samples.length * to) / from)), to);
  const buffer = ctx.createBuffer(1, samples.length, from);
  buffer.copyToChannel(samples, 0);
  const source = new AudioBufferSourceNode(ctx, { buffer });
  source.connect(ctx.destination);
  source.start();
  return (await ctx.startRendering()).getChannelData(0).slice();
}

// Records the microphone until stop(); onBlock gets each block of samples.
export async function record(onBlock, constraints = {}) {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('No microphone access here (the page must be on https).');
  return capture(await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, ...constraints } }), onBlock);
}

// The same for what the computer is playing, picked in the screen sharing dialog.
// onEnded is called if the user stops sharing from the browser's own controls.
export async function recordPlayback(onBlock, onEnded) {
  if (!navigator.mediaDevices?.getDisplayMedia) throw new Error('This browser cannot capture PC audio. Use Chrome or Edge on a computer.');
  const controller = window.CaptureController && new CaptureController();
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: true, // there is no audio-only dialog
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, suppressLocalAudioPlayback: false },
    systemAudio: 'include',
    ...(controller && { controller }),
  });
  // sharing a tab would switch to it, away from the text being written here
  try {
    controller?.setFocusBehavior('no-focus-change');
  } catch {
    // a whole screen has no focus to keep
  }
  const [audio] = stream.getAudioTracks();
  if (!audio) {
    stream.getTracks().forEach((t) => t.stop());
    throw new Error('No sound was shared. Keep “share audio” on in the dialog (Firefox and Safari cannot share sound).');
  }
  audio.addEventListener('ended', onEnded);
  return capture(stream, onBlock);
}

async function capture(stream, onBlock) {
  let ctx;
  try {
    ctx = new AudioContext();
    await ctx.audioWorklet.addModule(new URL('./capture-worklet.js', import.meta.url));
    await ctx.resume();
  } catch (error) {
    stream.getTracks().forEach((t) => t.stop());
    ctx?.close();
    throw error;
  }
  // one explicit channel: stereo input is mixed down, not cut to the left side
  const node = new AudioWorkletNode(ctx, 'capture', { numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit' });
  let flushed;
  const done = new Promise((resolve) => (flushed = resolve));
  node.port.onmessage = ({ data }) => (data ? onBlock(data) : flushed());
  ctx.createMediaStreamSource(stream).connect(node);
  return {
    sampleRate: ctx.sampleRate,
    async stop() {
      node.port.postMessage('flush');
      await Promise.race([done, new Promise((r) => setTimeout(r, 500))]);
      stream.getTracks().forEach((t) => t.stop());
      await ctx.close();
    },
  };
}

export function concat(blocks) {
  const out = new Float32Array(blocks.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const b of blocks) out.set(b, at), (at += b.length);
  return out;
}

// 16-bit mono WAV.
export function wavBlob(samples, rate) {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const tag = (at, s) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  tag(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  tag(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    view.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), true);
  }
  return new Blob([view], { type: 'audio/wav' });
}
