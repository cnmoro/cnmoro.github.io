// Opening a video with Mediabunny, and checking what the browser can do with it.
import {
  Input, ALL_FORMATS, BlobSource, Output, BufferTarget, StreamTarget, Mp4OutputFormat, Conversion,
} from 'mediabunny';

export async function openMedia(blob) {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) });
  if (!(await input.canRead())) throw new Error('unknown container');
  const video = await input.getPrimaryVideoTrack();
  if (!video) throw new Error('no video track');
  const audio = await input.getPrimaryAudioTrack();
  const origin = await video.getFirstTimestamp();
  const end = await video.computeDuration();
  const stats = await video.computePacketStats(240);
  return {
    blob, input, video, audio, origin,
    duration: end - origin,
    fps: stats.averagePacketRate || 30,
    bitrate: stats.averageBitrate || 0,
    videoOk: (await video.getCodec()) !== null && (await video.canDecode()),
    audioOk: !audio || ((await audio.getCodec()) !== null && (await audio.canDecode())),
  };
}

/** True when a <video> element shows a picture for this blob. */
export function canPlay(blob, timeout = 12000) {
  return new Promise((resolve) => {
    const el = document.createElement('video');
    const url = URL.createObjectURL(blob);
    const done = (ok) => {
      clearTimeout(timer);
      el.removeAttribute('src');
      el.load();
      URL.revokeObjectURL(url);
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), timeout);
    el.muted = true;
    el.preload = 'auto';
    el.onloadeddata = () => done(el.videoWidth > 0);
    el.onerror = () => done(false);
    el.src = url;
  });
}

/**
 * An MP4 copy for the player, for containers that decode but that <video> cannot open
 * (MPEG-TS, some MKV). Packets are copied where possible. Written to the browser's
 * private disk space when there is one, so the size of the file is not an issue.
 */
export async function remuxForPreview(media, { onProgress } = {}) {
  let handle = null;
  try {
    const root = await navigator.storage.getDirectory();
    handle = await root.getFileHandle('video-cutter-preview.mp4', { create: true });
  } catch {
    handle = null;
  }
  const target = handle ? new StreamTarget(await handle.createWritable(), { chunked: true }) : new BufferTarget();
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: handle ? false : 'in-memory' }), target });
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(media.blob) });
  const conversion = await Conversion.init({ input, output, tracks: 'primary', showWarnings: false });
  if (!conversion.isValid) throw new Error('cannot remux');
  conversion.onProgress = onProgress;
  await conversion.execute();
  input.dispose();
  return handle ? handle.getFile() : new Blob([target.buffer], { type: 'video/mp4' });
}
