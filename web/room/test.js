'use strict';
// node web/room/test.js: the room server, driven over real sockets.

const assert = require('assert');
const http = require('http');
const https = require('https');
const { spawn } = require('child_process');
const path = require('path');

const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });

class Client {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.ws.binaryType = 'arraybuffer';
    this.got = [];
    this.bin = [];
    this.ws.onmessage = (e) => (typeof e.data === 'string' ? this.got.push(JSON.parse(e.data)) : this.bin.push(Buffer.from(e.data)));
    this.opened = new Promise((ok, no) => { this.ws.onopen = ok; this.ws.onerror = no; });
    this.closed = new Promise((ok) => { this.ws.onclose = ok; });
  }

  send(m) { this.ws.send(m instanceof Uint8Array ? m : JSON.stringify(m)); }

  async next(t, test = () => true) {
    for (let i = 0; i < 200; i += 1) {
      const at = this.got.findIndex((m) => m.t === t && test(m));
      if (at >= 0) return this.got.splice(at, 1)[0];
      await wait(10);
    }
    throw new Error(`no "${t}" came; got ${JSON.stringify(this.got).slice(0, 400)}`);
  }

  async join(how, name) {
    await this.opened;
    this.send({ t: 'join', name, ...how });
    return this;
  }
}

async function main() {
  const child = spawn(process.execPath, [path.join(__dirname, 'server.js'), '--port', '0', '--no-discovery']);
  process.on('exit', () => child.kill());
  child.stderr.pipe(process.stderr);
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  for (let i = 0; i < 300 && !/localhost:\d+/.test(out); i += 1) await wait(20);
  const port = /localhost:(\d+)/.exec(out)[1];
  const url = `ws://localhost:${port}/ws`;
  const get = (mod, base, p, opts = {}) => new Promise((ok, no) => {
    mod.get(`${base}:${port}${p}`, opts, (r) => { r.resume(); ok(r); }).on('error', no);
  });

  // The page, over http here and over TLS with our own certificate.
  assert.equal((await get(http, 'http://127.0.0.1', '/')).statusCode, 200);
  assert.equal((await get(https, 'https://127.0.0.1', '/', { rejectUnauthorized: false })).statusCode, 200);
  assert.equal((await get(http, 'http://127.0.0.1', '/..%2fserver.js')).statusCode, 404);
  assert.equal((await get(http, 'http://127.0.0.1', '/%')).statusCode, 404);

  const ana = await new Client(url).join({ create: true }, 'Ana\u0007');
  const a = await ana.next('in');
  assert.match(a.pin, /^\d{6}$/);
  assert.equal(a.host, a.id);

  // By link and by PIN; each hears of the other, with a seat of their own.
  const ben = await new Client(url).join({ code: a.code, profile: { hat: 2 } }, 'Ben');
  const b = await ben.next('in');
  assert.equal(b.people[0].profile.name, 'Ana');
  assert.notDeepEqual(b.seat, a.seat);
  assert.equal((await ana.next('joined')).profile.hat, 2);
  const cleo = await new Client(url).join({ pin: a.pin }, 'Cleo');
  const c = await cleo.next('in');
  await ana.next('joined');

  // Voice and poses carry the sender the server knows, not the one claimed.
  const voice = Buffer.alloc(3 + 640);
  voice[0] = 1;
  voice.writeUInt16LE(99, 1);
  ben.send(voice);
  await wait(100);
  assert.equal(ana.bin.length, 1);
  assert.equal(ana.bin[0].readUInt16LE(1), b.id);
  assert.equal(ben.bin.length, 0);
  ben.send(Buffer.from([2, 0, 0, 1, 2]));      // a short pose
  ben.send(Buffer.alloc(3 + 4000, 1));         // a voice packet that is too long
  await wait(100);
  assert.equal(ana.bin.length, 1);

  // A slow viewer gets the newest frame once they have shown the last one.
  const frame = (n) => Buffer.from([3, 0, 0, 0, 16, 0, 9, 0, 0xff, 0xd8, n, 0]);
  ben.send({ t: 'profile', p: { name: 'Ben', screens: [{ id: 0 }] } });
  for (const n of [1, 2, 3]) ben.send(frame(n));
  await wait(100);
  assert.deepEqual(ana.bin.slice(1).map((f) => f[10]), [1]);
  ana.send({ t: 'ack', id: b.id });
  await wait(100);
  assert.deepEqual(ana.bin.slice(1).map((f) => f[10]), [1, 3]);

  // A profile for one person (how to watch a PC) reaches nobody else.
  cleo.got.length = 0;
  ana.send({ t: 'profile', to: [b.id], p: { share: { code: 5 } } });
  assert.equal((await ben.next('profile')).p.share.code, 5);
  await wait(50);
  assert.ok(!cleo.got.some((m) => m.t === 'profile'));

  // Hands wait in order; the question and the timer reach everyone.
  cleo.send({ t: 'hand', up: true });
  await ana.next('room', (m) => m.hands.length === 1);
  ben.send({ t: 'hand', up: true });
  assert.deepEqual((await ana.next('room', (m) => m.hands.length === 2)).hands, [c.id, b.id]);
  ben.send({ t: 'question', text: 'Remote work?' });
  assert.equal((await ana.next('room', (m) => m.question)).question.yes, 'Yes');
  ben.send({ t: 'focus', minutes: 25 });
  assert.ok((await ana.next('room', (m) => m.focus > 0)).focus > 24 * 60000);

  // A dropped connection keeps the person; coming back is the same one.
  ben.ws.close();
  await ana.next('away', (m) => m.id === b.id);
  const ben2 = await new Client(url).join({ code: a.code, key: b.key }, 'Ben');
  assert.equal((await ben2.next('in')).id, b.id);
  assert.equal((await ana.next('joined', (m) => m.id === b.id)).back, true);

  // Only the host removes, and the old link and PIN go with them.
  ben2.send({ t: 'remove', id: c.id });
  await wait(50);
  assert.ok(!cleo.got.some((m) => m.t === 'no'));
  ana.send({ t: 'remove', id: c.id });
  await cleo.next('no');
  const link = await ben2.next('room', (m) => m.code !== a.code);
  assert.match((await (await new Client(url).join({ code: a.code }, 'Cleo')).next('no')).why, /link/);
  assert.match((await (await new Client(url).join({ pin: a.pin }, 'Cleo')).next('no')).why, /PIN/);

  // Locked: nobody new. The host leaves: the next one is host.
  ana.send({ t: 'lock', on: true });
  await ben2.next('room', (m) => m.locked);
  assert.match((await (await new Client(url).join({ code: link.code }, 'Dan')).next('no')).why, /locked/);
  ana.send({ t: 'leave' });
  await ben2.next('left', (m) => m.id === a.id);
  await ben2.next('room', (m) => m.host === b.id);

  // Rubbish is ignored, guessing PINs is stopped.
  ben2.ws.send('{');
  ben2.send({ t: 'constructor' });
  ben2.send({ t: 'chat', text: 'still here' });
  assert.equal((await ben2.next('chat')).text, 'still here');
  let why = '';
  for (let i = 0; i < 6; i += 1) why = (await (await new Client(url).join({ pin: '000000' }, 'x')).next('no')).why;
  assert.match(why, /Too many/);

  // A flood closes only the flooder.
  const eve = await new Client(url).join({ create: true }, 'Eve');
  await eve.next('in');
  for (let i = 0; i < 900; i += 1) eve.send(voice);
  await eve.closed;
  ben2.send({ t: 'chat', text: 'fine' });
  await ben2.next('chat');

  console.log('RESULT fails=0');
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  console.log('RESULT fails=1');
  process.exit(1);
});
