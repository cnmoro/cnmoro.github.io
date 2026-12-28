// Hands microphone samples (mono) to the page in blocks of about 100 ms.
class Capture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(Math.round(sampleRate / 10));
    this.used = 0;
    this.port.onmessage = () => {
      this.send();
      this.port.postMessage(null); // nothing more after this
      this.done = true;
    };
  }
  send() {
    if (this.used) this.port.postMessage(this.block.slice(0, this.used));
    this.used = 0;
  }
  process(inputs) {
    const x = inputs[0][0];
    if (x) {
      for (let i = 0; i < x.length; i++) {
        this.block[this.used++] = x[i];
        if (this.used === this.block.length) this.send();
      }
    }
    return !this.done;
  }
}
registerProcessor('capture', Capture);
