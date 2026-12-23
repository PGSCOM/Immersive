'use strict';
// The server side of RFC 6455, enough for the room: text and binary messages,
// fragments, ping/pong, close. No dependencies (as in ../bridge).

const crypto = require('crypto');
const { EventEmitter } = require('events');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

// Emits 'message' (string or Buffer), 'pong' and, once, 'close'.
class WebSocket extends EventEmitter {
  constructor(socket, maxBytes) {
    super();
    this.socket = socket;
    this.max = maxBytes;
    this.open = true;
    this.buf = Buffer.alloc(0);
    this.parts = [];
    this.partsLen = 0;
    this.partsOp = 0;
    socket.setNoDelay(true);
    socket.setTimeout(0);
    socket.on('data', (d) => this.onData(d));
    socket.on('error', () => socket.destroy());
    socket.on('close', () => this.gone());
  }

  // Bytes handed over that have not left this process yet.
  get backlog() { return this.socket.writableLength; }

  send(data) {
    if (typeof data === 'string') this.frame(1, Buffer.from(data));
    else this.frame(2, data);
  }

  ping() { this.frame(9, Buffer.alloc(0)); }

  close(code = 1000, reason = '') {
    if (!this.open) return;
    const b = Buffer.alloc(2 + Buffer.byteLength(reason));
    b.writeUInt16BE(code, 0);
    b.write(reason, 2);
    this.frame(8, b);
    this.socket.end();
    // Someone who never closes their side does not keep ours.
    setTimeout(() => this.socket.destroy(), 2000).unref();
    this.gone();
  }

  gone() {
    if (!this.open) return;
    this.open = false;
    this.emit('close');
  }

  frame(op, data) {
    if (!this.open || !this.socket.writable) return;
    const n = data.length;
    const head = Buffer.alloc(n < 126 ? 2 : n < 65536 ? 4 : 10);
    head[0] = 0x80 | op;
    if (n < 126) head[1] = n;
    else if (n < 65536) { head[1] = 126; head.writeUInt16BE(n, 2); }
    else { head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2); }
    this.socket.cork();
    this.socket.write(head);
    this.socket.write(data);
    this.socket.uncork();
  }

  onData(chunk) {
    if (!this.open) return;
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    while (this.open && this.buf.length >= 2) {
      const b = this.buf;
      const op = b[0] & 15;
      const fin = (b[0] & 0x80) !== 0;
      let n = b[1] & 0x7f;
      let at = 2;
      if (n === 126) {
        if (b.length < 4) return;
        n = b.readUInt16BE(2);
        at = 4;
      } else if (n === 127) {
        if (b.length < 10) return;
        n = Number(b.readBigUInt64BE(2));
        at = 10;
      }
      // Clients must mask; control frames are short and whole.
      if (!(b[1] & 0x80) || (op >= 8 && (n > 125 || !fin))) return this.close(1002, 'protocol');
      if (n + this.partsLen > this.max) return this.close(1009, 'too big');
      if (b.length < at + 4 + n) return;
      const mask = b.subarray(at, at + 4);
      const data = Buffer.from(b.subarray(at + 4, at + 4 + n));
      for (let i = 0; i < n; i += 1) data[i] ^= mask[i & 3];
      this.buf = b.subarray(at + 4 + n);
      this.onFrame(op, fin, data);
    }
  }

  onFrame(op, fin, data) {
    if (op === 8) return this.close();
    if (op === 9) return this.frame(10, data);
    if (op === 10) return this.emit('pong');
    if (op > 2 || (op === 0) !== (this.partsOp !== 0)) return this.close(1002, 'protocol');
    if (op) this.partsOp = op;
    this.parts.push(data);
    this.partsLen += data.length;
    if (!fin) return;
    const whole = this.parts.length === 1 ? data : Buffer.concat(this.parts);
    const text = this.partsOp === 1;
    this.parts = [];
    this.partsLen = 0;
    this.partsOp = 0;
    this.emit('message', text ? whole.toString('utf8') : whole);
  }
}

// Answer an HTTP upgrade; null (and the socket closed) if it is not one.
function accept(req, socket, maxBytes) {
  const key = req.headers['sec-websocket-key'];
  if (!key || String(req.headers.upgrade).toLowerCase() !== 'websocket') {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    return null;
  }
  const hash = crypto.createHash('sha1').update(key + GUID).digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n'
    + `Connection: Upgrade\r\nSec-WebSocket-Accept: ${hash}\r\n\r\n`);
  return new WebSocket(socket, maxBytes);
}

module.exports = { accept };
