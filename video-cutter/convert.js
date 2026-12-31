// ffmpeg (WebAssembly) for the formats the browser cannot read by itself.
// Everything is served from this folder; the file never leaves the machine.

const COPYABLE = ['h264', 'hevc', 'vp8', 'vp9', 'av1'];
const CORE = new URL('./vendor/ffmpeg-core/', import.meta.url).href;

const seconds = (h, m, s) => h * 3600 + m * 60 + Number(s);

/**
 * Turns any file into an MP4 the browser can play and cut.
 * Tries to keep the video stream as it is (fast, lossless); re-encodes it when that
 * is not possible or when `accepts(blob)` rejects the result.
 */
export async function convertToMp4(file, { accepts, onStatus, onProgress, signal }) {
  const { FFmpeg } = await import('./vendor/ffmpeg/index.js');
  const ffmpeg = new FFmpeg();
  const abort = () => ffmpeg.terminate();
  signal?.addEventListener('abort', abort, { once: true });

  let lines = [];
  let duration = 0;
  ffmpeg.on('log', ({ message }) => {
    lines.push(message);
    if (lines.length > 400) lines.shift();
    const time = /time=(\d+):(\d+):([\d.]+)/.exec(message);
    if (time && duration) onProgress?.(Math.min(1, seconds(+time[1], +time[2], time[3]) / duration));
  });

  try {
    onStatus?.('Loading the converter (31 MB, only the first time)…');
    await ffmpeg.load({ coreURL: CORE + 'ffmpeg-core.js', wasmURL: CORE + 'ffmpeg-core.wasm' });
    await ffmpeg.createDir('/in');
    // WORKERFS reads the file on demand instead of copying it into memory.
    await ffmpeg.mount('WORKERFS', { blobs: [{ name: 'source', data: file }] }, '/in');

    lines = [];
    await ffmpeg.exec(['-hide_banner', '-i', '/in/source']);
    const info = lines.join('\n');
    const streams = info.split('\n').filter((l) => /Stream #/.test(l) && !/attached pic/.test(l));
    const videoLine = streams.find((l) => / Video: /.test(l));
    if (!videoLine) throw new Error('There is no video in this file.');
    const videoCodec = / Video: (\w+)/.exec(videoLine)[1];
    const audioCodec = / Audio: (\w+)/.exec(streams.find((l) => / Audio: /.test(l)) || '')?.[1];
    const length = /Duration: (\d+):(\d+):([\d.]+)/.exec(info);
    duration = length ? seconds(+length[1], +length[2], length[3]) : 0;

    const common = ['-hide_banner', '-fflags', '+genpts', '-i', '/in/source', '-map', '0:V:0', '-map', '0:a:0?', '-sn', '-dn'];
    // The default AAC search in FFmpeg can loop forever on some audio; "fast" cannot.
    const audio = audioCodec === 'aac' ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-aac_coder', 'fast', '-b:a', '192k'];
    const finish = ['-movflags', '+faststart', '-y', 'out.mp4'];

    const attempt = async (video) => {
      lines = [];
      const code = await ffmpeg.exec([...common, ...video, ...audio, ...finish]);
      if (code !== 0) return null;
      const data = await ffmpeg.readFile('out.mp4');
      await ffmpeg.deleteFile('out.mp4');
      return data.length ? new Blob([data], { type: 'video/mp4' }) : null;
    };

    // AVI has no proper presentation times, so copied B-frames would stutter.
    const isAvi = /Input #0, avi/.test(info);
    if (COPYABLE.includes(videoCodec) && !isAvi) {
      onStatus?.('Repacking the video (no quality loss)…');
      const blob = await attempt(['-c:v', 'copy', ...(videoCodec === 'hevc' ? ['-tag:v', 'hvc1'] : [])]);
      if (blob && (await accepts(blob))) return blob;
    }

    onStatus?.(`Converting from ${videoCodec.toUpperCase()}. This is the slow case; keep the tab open…`);
    onProgress?.(0);
    const blob = await attempt([
      '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '19', '-pix_fmt', 'yuv420p',
      '-vf', 'yadif=deint=interlaced,scale=trunc(iw*sar/2)*2:trunc(ih/2)*2,setsar=1',
    ]);
    if (blob && (await accepts(blob))) return blob;
    const reason = lines.filter((l) => /error|invalid|fail|memory|abort/i.test(l)).slice(-2).join(' ');
    throw new Error('This file could not be converted. ' + reason);
  } catch (error) {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    if (/memory|Aborted/i.test(String(error?.message || error))) {
      throw new Error('This file is too large to convert inside the browser.');
    }
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
    ffmpeg.terminate();
  }
}
