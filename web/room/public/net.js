// The connection to the room: joins, comes back by itself after a drop, and
// says so. Messages: docs/PROTOCOL.md, "Web rooms".

export const VOICE = 1;
export const POSE = 2;
export const FRAME = 3;

export class Link extends EventTarget {
  // `hello`: the join message without its t and key.
  open(hello) {
    this.hello = hello;
    this.over = false;
    this.tries = 0;
    this.dial();
  }

  dial() {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => ws.send(JSON.stringify({ ...this.hello, t: 'join', key: this.key }));
    ws.onmessage = ({ data }) => {
      if (typeof data !== 'string') {
        this.emit('bytes', new Uint8Array(data));
        return;
      }
      const m = JSON.parse(data);
      if (m.t === 'in') {
        this.tries = 0;
        this.key = m.key;
        this.hello = { ...this.hello, create: undefined, pin: undefined, code: m.code };
      }
      if (m.t === 'room') this.hello.code = m.code;
      if (m.t === 'no') this.over = true;
      this.emit(m.t, m);
    };
    ws.onclose = ({ code }) => {
      if (this.ws !== ws) return;
      if (code === 4002) {
        this.over = true;
        this.emit('no', { why: 'You joined from another tab.' });
      }
      if (this.over) return;
      if (!this.key && this.tries >= 2) {
        this.over = true;
        this.emit('no', { why: 'The room server does not answer.' });
        return;
      }
      this.emit('lost', {});
      this.retry = setTimeout(() => this.dial(), Math.min(8000, 400 * 2 ** this.tries));
      this.tries += 1;
    };
  }

  emit(name, detail) { this.dispatchEvent(new CustomEvent(name, { detail })); }

  on(name, fn) { this.addEventListener(name, (e) => fn(e.detail)); }

  get up() { return this.ws?.readyState === WebSocket.OPEN; }

  get backlog() { return this.ws?.bufferedAmount ?? 0; }

  send(t, fields) {
    if (this.up) this.ws.send(JSON.stringify({ ...fields, t }));
  }

  // `head`: bytes after the type and the sender (the server fills that in).
  bytes(type, head, body) {
    if (!this.up) return;
    const out = new Uint8Array(3 + head.length + body.length);
    out[0] = type;
    out.set(head, 3);
    out.set(body, 3 + head.length);
    this.ws.send(out);
  }

  leave() {
    this.over = true;
    clearTimeout(this.retry);
    this.send('leave');
    this.ws?.close();
  }
}
