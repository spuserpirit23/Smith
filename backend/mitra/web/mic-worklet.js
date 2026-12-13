// AudioWorklet: microphone (any sample rate) -> 16 kHz mono int16 frames of 20 ms (320 samples).
// Simple averaging decimator: fine for speech going to STT, cheap enough for phones.
class MicTo16k extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.acc = 0;
    this.n = 0;
    this.pos = 0;
    this.frame = new Int16Array(320);
    this.fill = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.acc += ch[i];
      this.n++;
      this.pos += 1;
      if (this.pos >= this.ratio) {
        this.pos -= this.ratio;
        let v = this.acc / this.n;
        this.acc = 0;
        this.n = 0;
        v = Math.max(-1, Math.min(1, v));
        this.frame[this.fill++] = v < 0 ? v * 32768 : v * 32767;
        if (this.fill === 320) {
          this.port.postMessage(this.frame.buffer, [this.frame.buffer]);
          this.frame = new Int16Array(320);
          this.fill = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor("mic-to-16k", MicTo16k);
