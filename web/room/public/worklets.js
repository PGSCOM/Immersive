// Voice, on the audio thread: 16 kHz mono PCM in 20 ms packets, as the
// headsets send it (room.gd).

const RATE = 16000;
const PACKET = 320;
const GATE_RMS = 0.012;
const GATE_HOLD = 18;       // packets after the last loud one: ends of words are kept
const CUSHION = 960;        // 60 ms queued before a sentence starts
const LATEST = 4800;        // never more than 300 ms behind

class Ear extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(PACKET);
    this.n = 0;
    this.sum = 0;
    this.count = 0;
    this.phase = 0;
    this.open = 0;
  }

  process([input]) {
    const x = input[0];
    if (!x) return true;
    const step = sampleRate / RATE;
    for (let i = 0; i < x.length; i++) {
      this.sum += x[i];
      this.count += 1;
      this.phase += 1;
      if (this.phase < step) continue;
      this.phase -= step;
      this.buf[this.n] = this.sum / this.count;
      this.n += 1;
      this.sum = 0;
      this.count = 0;
      if (this.n === PACKET) this.flush();
    }
    return true;
  }

  flush() {
    this.n = 0;
    let e = 0;
    for (const v of this.buf) e += v * v;
    this.open = Math.sqrt(e / PACKET) > GATE_RMS ? GATE_HOLD : this.open - 1;
    if (this.open <= 0) return;
    const pcm = new Int16Array(PACKET);
    for (let i = 0; i < PACKET; i++) pcm[i] = Math.max(-32768, Math.min(32767, Math.round(this.buf[i] * 32767)));
    this.port.postMessage(pcm.buffer, [pcm.buffer]);
  }
}

class Mouth extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ring = new Float32Array(16384);
    this.read = 0;
    this.write = 0;
    this.playing = false;
    this.done = false;
    this.port.onmessage = ({ data }) => {
      if (data === 'end') {
        this.done = true;
        return;
      }
      for (const v of new Int16Array(data)) {
        this.ring[this.write % 16384] = v / 32768;
        this.write += 1;
      }
      if (this.write - this.read > LATEST) this.read = this.write - CUSHION;
    };
  }

  process(_, [output]) {
    const y = output[0];
    const step = RATE / sampleRate;
    if (!this.playing && this.write - this.read >= CUSHION) this.playing = true;
    // A short word: play what there is once nothing more comes.
    if (!this.playing && this.write - this.read > 1) {
      this.held = (this.held ?? 0) + y.length;
      if (this.held > sampleRate * 0.12) this.playing = true;
    } else this.held = 0;
    for (let i = 0; i < y.length && this.playing; i++) {
      const k = Math.floor(this.read);
      if (k + 1 >= this.write) {
        this.playing = false;
        this.read = this.write;
        break;
      }
      const f = this.read - k;
      y[i] = this.ring[k % 16384] * (1 - f) + this.ring[(k + 1) % 16384] * f;
      this.read += step;
    }
    return !this.done;
  }
}

registerProcessor('ear', Ear);
registerProcessor('mouth', Mouth);
