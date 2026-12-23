// Our screen, as JPEG pictures of it: the same way a PC sends its screens to
// the headsets that watch it, so every device can show them.

const FPS_MS = 125;
const MAX_W = 1920;
const MAX_BYTES = 900 * 1024;    // the server takes 1 MB a message
const BUSY = 256 * 1024;         // this much unsent: the network is behind, skip one

export const canShare = () => Boolean(navigator.mediaDevices?.getDisplayMedia) && !matchMedia('(pointer: coarse)').matches;

export class Share {
  // send(w, h, jpeg bytes); backlog(): bytes not sent yet; onEnd().
  constructor({ send, backlog, onEnd }) {
    Object.assign(this, { send, backlog, onEnd });
  }

  async start() {
    this.stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { max: 10 } }, audio: false });
    const [track] = this.stream.getVideoTracks();
    track.contentHint = 'text';
    this.surface = track.getSettings().displaySurface;
    track.addEventListener('ended', () => this.stop());
    this.video = document.createElement('video');
    this.video.muted = true;
    this.video.srcObject = this.stream;
    await this.video.play();
    this.canvas = new OffscreenCanvas(1, 1);
    this.quality = 0.75;
    // A worker keeps time: this page's own timers slow down once another
    // window covers it, which is the normal case while sharing.
    this.clock = new Worker('clock.js');
    this.clock.postMessage(FPS_MS);
    this.clock.onmessage = () => this.tick();
  }

  // The next picture goes even if nothing changed (someone new is watching).
  again() { this.last = null; }

  async tick() {
    const { video } = this;
    if (this.busy || !video?.videoWidth || this.backlog() > BUSY) return;
    this.busy = true;
    try {
      const k = Math.min(1, MAX_W / video.videoWidth);
      const w = Math.round(video.videoWidth * k);
      const h = Math.round(video.videoHeight * k);
      if (this.canvas.width !== w || this.canvas.height !== h) {
        this.canvas.width = w;
        this.canvas.height = h;
      }
      this.canvas.getContext('2d', { alpha: false }).drawImage(video, 0, 0, w, h);
      const blob = await this.canvas.convertToBlob({ type: 'image/jpeg', quality: this.quality });
      if (blob.size > MAX_BYTES) {
        this.quality = Math.max(0.3, this.quality - 0.1);
        return;
      }
      const jpeg = new Uint8Array(await blob.arrayBuffer());
      // The same picture gives the same bytes: a still screen costs nothing.
      if (this.last?.length === jpeg.length && this.last.every((v, i) => v === jpeg[i])) return;
      this.last = jpeg;
      if (this.stream) this.send(w, h, jpeg);
    } finally {
      this.busy = false;
    }
  }

  stop() {
    if (!this.stream) return;
    for (const t of this.stream.getTracks()) t.stop();
    this.stream = null;
    this.video = null;
    this.clock?.terminate();
    this.onEnd();
  }
}
