#!/usr/bin/env node
'use strict';
// A headset (the real Godot client, on this PC) and a phone (this script, over
// the same WebSocket the browser uses) in one web room:
//   node web/room/headset_test.js [folder for a screenshot]
// Needs Godot 4.7+ (GODOT=path, else `godot` on PATH). With a folder it opens
// a window and saves what the headset sees.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const root = path.join(__dirname, '..', '..');
const shots = process.argv[2];
// The phone (or headset) comes in over the network, so over TLS, as a real one does.
const lan = Object.values(os.networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal)?.address ?? '127.0.0.1';
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
let fails = 0;
function check(name, ok, more = '') {
  if (!ok) fails += 1;
  process.stdout.write(`${ok ? 'ok  ' : 'FAIL'} ${name} ${ok ? '' : more}\n`);
}
async function until(test, ms = 10000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(50)) if (test()) return true;
  return false;
}

const jpeg = fs.readFileSync(path.join(__dirname, 'test.jpg'));

async function main() {
  const server = spawn(process.execPath, [path.join(__dirname, 'server.js'), '--port', '0', '--no-discovery']);
  let godot;
  const late = setTimeout(() => { process.stderr.write('stuck: giving up\nRESULT fails=1\n'); server.kill(); godot?.kill(); process.exit(1); }, 90000);
  let live = 0;
  try {
    let out = '';
    server.stdout.on('data', (d) => { out += d; });
    server.stderr.pipe(process.stderr);
    await until(() => /localhost:\d+/.test(out));
    const port = /localhost:(\d+)/.exec(out)[1];

    const ws = new WebSocket(`ws://localhost:${port}/ws`);
    ws.binaryType = 'arraybuffer';
    const got = [];
    const bin = [];
    ws.onmessage = ({ data }) => (typeof data === 'string' ? got.push(JSON.parse(data)) : bin.push(Buffer.from(data)));
    await new Promise((r) => { ws.onopen = r; });
    const send = (m) => ws.send(JSON.stringify(m));
    const x = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 2.9, -8.55];
    send({ t: 'join', create: true, name: 'Marta', profile: { name: 'Marta', mic: true, hat: 2, dye: 2, task: 'On a phone', screens: [{ id: 0, x, w: 6.2, c: 0 }], board: {} } });
    await until(() => got.some((m) => m.t === 'in'));
    const me = got.find((m) => m.t === 'in');

    const args = ['--xr-mode', 'off', '--audio-driver', 'Dummy', ...(shots ? ['--rendering-driver', 'opengl3', '--resolution', '1280x800'] : ['--headless']),
      '--path', path.join(root, 'client', 'project'), '-s', path.join(root, 'client', 'tests', 'web_room_test.gd'), '--',
      `--im2-room=web:${lan}`, `--im2-room-port=${port}`, `--im2-room-pin=${me.pin}`, '--im2-name=Ana', '--im2-tone', '--im2-board', '--im2-board-open',
      ...(shots ? [`--shot=${path.join(shots, 'headset.png')}`] : [])];
    godot = spawn(process.env.GODOT || 'godot', args);
    let log = '';
    godot.stdout.on('data', (d) => { log += d; });
    godot.stderr.on('data', (d) => { log += d; });
    const gone = new Promise((r) => { godot.on('exit', r); godot.on('error', (e) => { log += e; r(1); }); });

    let k = 0;
    live = setInterval(() => {
      const yaw = me.seat[2];
      const pose = new Float32Array(22);
      pose.set([0, me.seat[0], 1.55, me.seat[1], 0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)]);
      pose[14] = 1;
      pose[21] = 1;
      ws.send(Buffer.concat([Buffer.from([2, 0, 0]), Buffer.from(pose.buffer)]));
      const pcm = Buffer.alloc(640);
      for (let i = 0; i < 320; i++) { k += 1; pcm.writeInt16LE(6000 * Math.sin(k * 0.08), i * 2); }
      ws.send(Buffer.concat([Buffer.from([1, 0, 0]), pcm]));
      if (k % 6400 === 320) {
        const head = Buffer.alloc(8);
        head[0] = 3;
        head.writeUInt16LE(640, 4);
        head.writeUInt16LE(360, 6);
        ws.send(Buffer.concat([head, jpeg]));
      }
    }, 33);

    const joined = await until(() => got.some((m) => m.t === 'joined'), 30000);
    const ana = got.find((m) => m.t === 'joined')?.id;
    check('the headset joins with the PIN', joined, log);
    if (joined) {
      check('its poses arrive', await until(() => bin.some((b) => b[0] === 2 && b.readUInt16LE(1) === ana && b.length === 91)));
      check('its voice arrives', await until(() => bin.some((b) => b[0] === 1 && b.readUInt16LE(1) === ana && b.length === 643)));
      check('its board and its ink arrive', await until(() => got.some((m) => m.t === 'profile' && m.p.board?.on) && got.some((m) => (m.t === 'board' || m.t === 'ink') && m.inked.length > 0)));
      const profile = got.findLast((m) => m.t === 'profile').p;
      check('with a hat and a cloak, and leave to draw', Number.isInteger(profile.hat) && Number.isInteger(profile.dye) && profile.board.guests.includes(me.id), JSON.stringify(profile));
      send({ t: 'draw', to: [ana], ops: [['b', 'e79a82', 5, 100, 100], ['p', 300, 300]] });
      send({ t: 'hand', up: true });
      send({ t: 'question', text: 'Ship on Friday?', no: 'No', yes: 'Yes' });
      const code = await gone;
      process.stdout.write(log.split(/\r?\n/).filter((l) => /^(ok|FAIL)|SCRIPT ERROR|Parse Error/.test(l)).map((l) => `  headset: ${l}\n`).join(''));
      check('the headset saw the phone', code === 0 && /RESULT fails=0/.test(log) && !/SCRIPT ERROR|SHADER ERROR/.test(log), log.slice(-3000));
      check('its hand went up', got.some((m) => m.t === 'room' && m.hands.includes(ana)));
      check('its answer counted', got.some((m) => m.t === 'profile' && m.p.stance === 1));
      check('it left', await until(() => got.some((m) => m.t === 'left' && m.id === ana)));
    }
  } finally {
    clearTimeout(late);
    clearInterval(live);
    server.kill();
    godot?.kill();
  }
}

main().catch((e) => { fails += 1; process.stderr.write(`${e.stack}\n`); }).finally(() => {
  process.stdout.write(`RESULT fails=${fails}\n`);
  process.exit(fails ? 1 : 0);
});
