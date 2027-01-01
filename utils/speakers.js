// Who said what: speaker probabilities from the diarizer (8 per 10 ms) matched with the recognized words by time.

export const SPEAKERS = 8;
const FRAMES_PER_SECOND = 100;

export class SpeakerTimeline {
  constructor() {
    this.blocks = [];
    this.frames = 0;
  }

  // probs: Float32Array of whole rows, following on from the previous call
  add(probs) {
    if (!probs.length) return;
    this.blocks.push({ at: this.frames, probs });
    this.frames += probs.length / SPEAKERS;
  }

  get seconds() {
    return this.frames / FRAMES_PER_SECOND;
  }

  // The speaker most active between two times, or -1 when nobody clearly is.
  speakerOf(start, end) {
    const from = Math.max(0, Math.floor(start * FRAMES_PER_SECOND));
    const to = Math.min(this.frames, Math.max(from + 1, Math.ceil(end * FRAMES_PER_SECOND)));
    if (to <= from) return -1;
    // the block holding `from`
    let lo = 0;
    for (let hi = this.blocks.length - 1; lo < hi;) {
      const mid = (lo + hi + 1) >> 1;
      if (this.blocks[mid].at <= from) lo = mid;
      else hi = mid - 1;
    }
    const sum = new Float64Array(SPEAKERS);
    for (let b = lo, f = from; f < to; b++) {
      const { at, probs } = this.blocks[b];
      for (const stop = Math.min(to, at + probs.length / SPEAKERS); f < stop; f++) {
        for (let s = 0; s < SPEAKERS; s++) sum[s] += probs[(f - at) * SPEAKERS + s];
      }
    }
    let best = 0;
    for (let s = 1; s < SPEAKERS; s++) if (sum[s] > sum[best]) best = s;
    return sum[best] / (to - from) >= 0.3 ? best : -1;
  }

  // Cuts the words into turns: [{ speaker, words }]. speaker is -1 where the diarizer has not got to yet.
  // `done` says no more probabilities will come, so a word the last frame cuts short is labelled too.
  turns(words, done) {
    const turns = [];
    let previous = -1;
    for (const word of words) {
      let speaker = -1;
      if (word.end <= this.seconds || (done && word.start < this.seconds)) {
        speaker = this.speakerOf(word.start, word.end);
        // a word in a gap or a murmur stays with whoever was talking
        if (speaker < 0) speaker = previous;
        previous = speaker;
      }
      const last = turns[turns.length - 1];
      if (last && last.speaker === speaker) last.words.push(word);
      else turns.push({ speaker, words: [word] });
    }
    // words before the first clear one belong to the first speaker heard
    if (turns.length > 1 && turns[0].speaker < 0 && done) {
      turns[1].words.unshift(...turns[0].words);
      turns.shift();
    }
    return turns;
  }
}
