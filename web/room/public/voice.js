// Our microphone out, everyone else's voice in from where they stand.

export class Voice {
  constructor(onPacket) {
    this.onPacket = onPacket;
    this.mouths = new Map();   // id -> { node, pan, gain }
    this.sending = false;
  }

  // From a tap: browsers keep a page silent until then.
  async start() {
    if (!this.ctx) {
      this.ctx = new AudioContext({ latencyHint: 'interactive' });
      this.ready = this.ctx.audioWorklet?.addModule('worklets.js');
    }
    // Not awaited: Safari only resolves it once sound really runs.
    this.ctx.resume().catch(() => {});
    await this.ready;
    this.loaded = true;
  }

  get asleep() { return Boolean(this.ctx) && this.ctx.state !== 'running'; }

  get canTalk() { return Boolean(navigator.mediaDevices?.getUserMedia); }

  // Asks for the microphone the first time only.
  async mic(on) {
    this.sending = on;
    if (on && !this.stream?.active) {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
      this.source?.disconnect();
      this.source = this.ctx.createMediaStreamSource(this.stream);
      if (!this.ear) {
        this.ear = new AudioWorkletNode(this.ctx, 'ear', { numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit' });
        this.ear.port.onmessage = ({ data }) => { if (this.sending) this.onPacket(new Uint8Array(data)); };
      }
      this.source.connect(this.ear);
    }
    for (const t of this.stream?.getAudioTracks() ?? []) t.enabled = this.sending;
  }

  hear(id, pcm) {
    if (!this.loaded) return;
    let m = this.mouths.get(id);
    if (!m) {
      const node = new AudioWorkletNode(this.ctx, 'mouth', { numberOfInputs: 0, outputChannelCount: [1] });
      const pan = new PannerNode(this.ctx, { panningModel: 'HRTF', distanceModel: 'inverse', refDistance: 4, rolloffFactor: 0.6 });
      const gain = new GainNode(this.ctx, { gain: 1 });
      node.connect(pan).connect(gain).connect(this.ctx.destination);
      m = { node, pan, gain };
      this.mouths.set(id, m);
    }
    const copy = pcm.slice().buffer;
    m.node.port.postMessage(copy, [copy]);
  }

  volume(id, v) {
    const m = this.mouths.get(id);
    if (m) m.gain.gain.value = v;
  }

  place(id, x, y, z) {
    const p = this.mouths.get(id)?.pan;
    if (!p) return;
    p.positionX.value = x;
    p.positionY.value = y;
    p.positionZ.value = z;
  }

  listen([x, y, z], [fx, fy, fz]) {
    const l = this.ctx?.listener;
    if (!l) return;
    if (l.positionX) {
      l.positionX.value = x;
      l.positionY.value = y;
      l.positionZ.value = z;
      l.forwardX.value = fx;
      l.forwardY.value = fy;
      l.forwardZ.value = fz;
    } else {               // Firefox
      l.setPosition(x, y, z);
      l.setOrientation(fx, fy, fz, 0, 1, 0);
    }
  }

  drop(id) {
    const m = this.mouths.get(id);
    if (!m) return;
    m.node.port.postMessage('end');
    m.gain.disconnect();
    this.mouths.delete(id);
  }

  stop() {
    for (const id of [...this.mouths.keys()]) this.drop(id);
    for (const t of this.stream?.getTracks() ?? []) t.stop();
    this.stream = null;
    this.sending = false;
  }

  // Two soft notes: a focus stretch is over.
  chime() {
    if (!this.ctx || this.asleep) return;
    [392, 523].forEach((f, i) => {
      const t = this.ctx.currentTime + i * 0.22;
      const o = new OscillatorNode(this.ctx, { frequency: f });
      const g = new GainNode(this.ctx, { gain: 0 });
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.12, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.9);
      o.connect(g).connect(this.ctx.destination);
      o.start(t);
      o.stop(t + 1);
    });
  }
}
