// Writing the selected ranges to a new file.
//
// "exact": decodes and re-encodes, so a cut lands on the frame you chose.
// "copy":  moves the compressed packets over untouched. No quality loss and very fast,
//          but a part can only start on a keyframe.
import {
  Output, Mp4OutputFormat, WebMOutputFormat, MkvOutputFormat,
  VideoSampleSink, AudioBufferSink, VideoSampleSource, AudioBufferSource,
  EncodedPacketSink, EncodedVideoPacketSource, EncodedAudioPacketSource,
  canEncodeVideo, canEncodeAudio,
} from 'mediabunny';

const KEY = { verifyKeyPackets: true };

// The WebAssembly AAC encoder (FFmpeg's) can loop forever on audio with stretches of
// exact digital silence. Noise at about -90 dB, far below hearing, keeps it out of that
// state; should it still stall, the export is redone with Opus audio.
const DITHER = 4e-5;
const STALL_SECONDS = 20;

export class AudioStalled extends Error {}

// Set once the WebAssembly encoder is registered; from then on it is the AAC encoder.
let wasmAac = false;

function guard(promise, seconds) {
  let timer;
  const stalled = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new AudioStalled('The audio encoder stopped responding.')), seconds * 1000);
  });
  return Promise.race([promise, stalled]).finally(() => clearTimeout(timer));
}

function dithered(buffer) {
  const out = new AudioBuffer({
    numberOfChannels: buffer.numberOfChannels, length: buffer.length, sampleRate: buffer.sampleRate,
  });
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c).slice();
    for (let i = 0; i < data.length; i++) data[i] += DITHER * (Math.random() - Math.random());
    out.copyToChannel(data, c);
  }
  return out;
}

function abortIfAsked(signal) {
  if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
}

/** Container and codecs for this file and mode. */
export async function planExport(media, mode) {
  if (mode === 'copy') {
    const codecs = [await media.video.getCodec(), media.audio && (await media.audio.getCodec())].filter(Boolean);
    const fits = (format) => codecs.every((c) => format.getSupportedCodecs().includes(c));
    const fromMatroska = /matroska|webm/i.test((await media.input.getFormat()).name);
    const order = fromMatroska
      ? [new WebMOutputFormat(), new Mp4OutputFormat(), new MkvOutputFormat()]
      : [new Mp4OutputFormat(), new WebMOutputFormat(), new MkvOutputFormat()];
    const Format = (order.find(fits) || order[2]).constructor;
    const sample = new Format();
    return { mode, Format, extension: sample.fileExtension, mime: sample.mimeType };
  }

  const width = (await media.video.getCodedWidth()) & ~1;
  const height = (await media.video.getCodedHeight()) & ~1;
  const sourceCodec = await media.video.getCodec();
  // H.264 needs more bits than the newer codecs for the same picture.
  const factor = ['hevc', 'av1', 'vp9'].includes(sourceCodec) ? 1.6 : 1.15;
  const floor = width * height * Math.min(media.fps, 60) * 0.07;
  const bitrate = Math.round(Math.min(80e6, Math.max(5e5, media.bitrate * factor, floor)));

  let codec = null;
  for (const candidate of ['avc', 'vp9', 'av1', 'vp8']) {
    if (await canEncodeVideo(candidate, { width, height, bitrate })) {
      codec = candidate;
      break;
    }
  }
  if (!codec) throw new Error('This browser cannot encode video at this size. Use the instant mode instead.');
  const Format = codec === 'avc' ? Mp4OutputFormat : WebMOutputFormat;
  const sample = new Format();
  return { mode, Format, codec, bitrate, width, height, extension: sample.fileExtension, mime: sample.mimeType };
}

/**
 * For the instant mode: where each part will really begin (the keyframe at or before the
 * requested start). Parts that then overlap are joined.
 */
export async function snapToKeyframes(media, ranges) {
  const sink = new EncodedPacketSink(media.video);
  const out = [];
  for (const [a, b] of ranges) {
    const key = (await sink.getKeyPacket(media.origin + a + 1e-4, KEY)) || (await sink.getFirstKeyPacket(KEY));
    const start = Math.max(0, key.timestamp - media.origin);
    const last = out[out.length - 1];
    if (last && start <= last.end) last.end = Math.max(last.end, b);
    else out.push({ start, end: b, key });
  }
  return out;
}

/** The part widened to whole frames: from the frame on screen at `a` to the last one starting before `b`. */
async function frameBounds(packets, from, to) {
  const options = { metadataOnly: true };
  const first = await packets.getPacket(from + 1e-3, options);
  const last = await packets.getPacket(to - 1e-3, options);
  const start = first ? first.timestamp : from;
  const end = last && last.duration > 0 ? last.timestamp + last.duration : to;
  return [start, Math.max(end, start + 1e-3)];
}

export async function exportRanges(media, ranges, plan, target, { onProgress, onFail, signal }) {
  const output = new Output({ format: new plan.Format(plan.formatOptions), target });
  try {
    let wasmAudio = false;
    if (plan.mode === 'copy') await copyParts(media, ranges, output, onProgress, signal);
    else wasmAudio = await encodeParts(media, ranges, plan, output, onProgress, signal);
    await (wasmAudio ? guard(output.finalize(), STALL_SECONDS * 3) : output.finalize());
  } catch (error) {
    onFail?.();
    // A stalled encoder never finishes cancelling, so do not wait on it for long.
    await Promise.race([output.cancel().catch(() => {}), new Promise((r) => setTimeout(r, 2000))]);
    throw error;
  }
}

async function copyParts(media, ranges, output, onProgress, signal) {
  const { video, audio } = media;
  const parts = await snapToKeyframes(media, ranges);
  const total = parts.reduce((sum, p) => sum + p.end - p.start, 0);

  const videoOut = new EncodedVideoPacketSource(await video.getCodec());
  output.addVideoTrack(videoOut, { rotation: await video.getRotation() });
  let audioOut = null;
  if (audio) {
    const codec = await audio.getCodec();
    if (!output.format.getSupportedCodecs().includes(codec)) {
      throw new Error('The audio of this file cannot be copied. Use the exact mode.');
    }
    audioOut = new EncodedAudioPacketSource(codec);
    output.addAudioTrack(audioOut);
  }
  await output.start();

  let videoMeta = { decoderConfig: await video.getDecoderConfig() };
  let audioMeta = audio && { decoderConfig: await audio.getDecoderConfig() };
  const videoSink = new EncodedPacketSink(video);
  const audioSink = audio && new EncodedPacketSink(audio);
  let offset = 0;
  let done = 0;
  let sequence = 0;
  let audioEnd = 0;

  for (const part of parts) {
    const from = part.key.timestamp;
    const to = media.origin + part.end;

    // Video packets come in decoding order. Frames shown before the end can depend on
    // ones shown after it, so those are held back until it is clear they are needed.
    const packets = [];
    let held = [];
    for await (const packet of videoSink.packets(part.key, undefined, KEY)) {
      abortIfAsked(signal);
      if (packet.timestamp < from) continue; // leading frames of an open GOP
      if (packet.timestamp >= to - 1e-4) {
        if (packet.type === 'key' || held.length > 24) break;
        held.push(packet);
        continue;
      }
      packets.push(...held, packet);
      held = [];
    }
    // Keeping a later reference frame must not leave a gap in front of it.
    const newest = packets.reduce((max, p) => Math.max(max, p.timestamp), from);
    packets.push(...held.filter((p) => p.timestamp < newest));
    const length = packets.reduce((end, p) => Math.max(end, p.timestamp + p.duration - from), 0);

    const writeVideo = async () => {
      for (const packet of packets) {
        abortIfAsked(signal);
        await videoOut.add(packet.clone({ timestamp: offset + packet.timestamp - from, sequenceNumber: sequence++ }), videoMeta);
        videoMeta = undefined;
        onProgress?.((done + Math.max(0, packet.timestamp - from)) / total);
      }
    };

    const writeAudio = async () => {
      if (!audio) return;
      let packet = (await audioSink.getPacket(from)) || (await audioSink.getFirstPacket());
      while (packet && packet.timestamp + packet.duration / 2 < from + length) {
        abortIfAsked(signal);
        if (packet.timestamp + packet.duration / 2 >= from) {
          const timestamp = Math.max(audioEnd, offset + packet.timestamp - from);
          await audioOut.add(packet.clone({ timestamp }), audioMeta);
          audioMeta = undefined;
          audioEnd = timestamp + packet.duration;
        }
        packet = await audioSink.getNextPacket(packet);
      }
    };

    await Promise.all([writeVideo(), writeAudio()]);
    offset += length;
    done += part.end - part.start;
  }
}

async function encodeParts(media, ranges, plan, output, onProgress, signal) {
  const { video, audio, origin } = media;
  const total = ranges.reduce((sum, [a, b]) => sum + b - a, 0);

  const odd = plan.width !== (await video.getCodedWidth()) || plan.height !== (await video.getCodedHeight());
  const videoOut = new VideoSampleSource({
    codec: plan.codec,
    bitrate: plan.bitrate,
    keyFrameInterval: 2,
    sizeChangeBehavior: 'contain',
    ...(odd ? { transform: { width: plan.width, height: plan.height, fit: 'fill' } } : {}),
  });
  output.addVideoTrack(videoOut, { rotation: await video.getRotation() });

  let audioOut = null;
  let sampleRate = 0;
  let channels = 0;
  let wasmAudio = false;
  if (audio) {
    // What the decoder delivers can differ from what the header says (HE-AAC).
    const first = await new AudioBufferSink(audio).getBuffer(await audio.getFirstTimestamp());
    sampleRate = first?.buffer.sampleRate || (await audio.getSampleRate());
    channels = first?.buffer.numberOfChannels || (await audio.getNumberOfChannels());
    const codec = plan.audioCodec || (plan.codec === 'avc' ? 'aac' : 'opus');
    const outRate = codec === 'aac' && (sampleRate === 44100 || sampleRate === 48000) ? sampleRate : 48000;
    const outChannels = Math.min(2, channels);
    const bitrate = outChannels > 1 ? 192000 : 128000;
    if (codec === 'aac' && !wasmAac && !(await canEncodeAudio('aac', { sampleRate: outRate, numberOfChannels: outChannels, bitrate }))) {
      // Chrome on Linux and Firefox have no AAC encoder of their own.
      const { registerAacEncoder } = await import('./vendor/mediabunny-aac-encoder.min.mjs');
      registerAacEncoder();
      wasmAac = true;
    }
    wasmAudio = codec === 'aac' && wasmAac;
    const transform = {};
    if (outRate !== sampleRate) transform.sampleRate = outRate;
    if (outChannels !== channels) transform.numberOfChannels = outChannels;
    audioOut = new AudioBufferSource({ codec, bitrate, ...(Object.keys(transform).length ? { transform } : {}) });
    output.addAudioTrack(audioOut);
  }
  await output.start();

  const addAudio = (buffer) =>
    wasmAudio ? guard(audioOut.add(dithered(buffer)), STALL_SECONDS) : audioOut.add(buffer);
  const videoSink = new VideoSampleSink(video);
  const audioSink = audio && new AudioBufferSink(audio);
  let offset = 0;

  const packetSink = new EncodedPacketSink(video);
  let covered = -Infinity;
  for (const [a, b] of ranges) {
    let [from, to] = await frameBounds(packetSink, origin + a, origin + b);
    from = Math.max(from, covered); // two parts must not share a frame
    covered = Math.max(covered, to);
    if (to - from < 1e-3) continue;
    const length = to - from;

    const writeVideo = async () => {
      let first = true;
      for await (const sample of videoSink.samples(from + 1e-4, to - 1e-4)) {
        try {
          abortIfAsked(signal);
          const start = Math.max(sample.timestamp, from);
          const end = Math.min(sample.timestamp + sample.duration, to);
          sample.setTimestamp(offset + start - from);
          sample.setDuration(Math.max(end - start, 1e-4));
          await videoOut.add(sample, first ? { keyFrame: true } : undefined);
          first = false;
          onProgress?.((offset + end - from) / total);
        } finally {
          sample.close();
        }
      }
    };

    // Audio is written as one unbroken stream, with exactly as many samples as the
    // part is long, so that it stays in step with the picture however many cuts there are.
    const writeAudio = async () => {
      if (!audio) return;
      const frames = Math.round((offset + length) * sampleRate) - Math.round(offset * sampleRate);
      let written = 0;
      const silence = async (count) => {
        while (count > 0) {
          const n = Math.min(count, sampleRate);
          await addAudio(new AudioBuffer({ numberOfChannels: channels, length: n, sampleRate }));
          count -= n;
          written += n;
        }
      };
      for await (const { buffer, timestamp } of audioSink.buffers(from, to)) {
        abortIfAsked(signal);
        let at = Math.round((timestamp - from) * sampleRate);
        if (Math.abs(at - written) <= 2) at = written;
        if (at > written) await silence(Math.min(at, frames) - written);
        const skip = Math.max(0, written - at);
        const count = Math.min(buffer.length - skip, frames - written);
        if (count <= 0) continue;
        if (skip === 0 && count === buffer.length && buffer.numberOfChannels === channels) {
          await addAudio(buffer);
        } else {
          const slice = new AudioBuffer({ numberOfChannels: channels, length: count, sampleRate });
          for (let c = 0; c < channels; c++) {
            const data = buffer.getChannelData(Math.min(c, buffer.numberOfChannels - 1));
            slice.copyToChannel(data.subarray(skip, skip + count), c);
          }
          await addAudio(slice);
        }
        written += count;
      }
      await silence(frames - written);
    };

    await Promise.all([writeVideo(), writeAudio()]);
    offset += length;
  }
  return wasmAudio;
}
