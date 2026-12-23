#!/usr/bin/env node
'use strict';
// Two real browsers in one room, with a made-up microphone and screen.
//   node web/room/browser_test.js [folder for screenshots]
// Needs Chrome or Chromium (CHROME=path if it is somewhere unusual).

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const chrome = [process.env.CHROME, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe']
  .find((p) => p && fs.existsSync(p));
const shots = process.argv[2];
// The phone (or headset) comes in over the network, so over TLS, as a real one does.
const lan = Object.values(os.networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal)?.address ?? '127.0.0.1';
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
let fails = 0;
function check(name, ok, more = '') {
  if (!ok) fails += 1;
  process.stdout.write(`${ok ? 'ok  ' : 'FAIL'} ${name} ${ok ? '' : more}\n`);
}

function firstLine(child, stream, re) {
  return new Promise((resolve, reject) => {
    let all = '';
    child[stream].on('data', (d) => {
      all += d;
      const m = re.exec(all);
      if (m) resolve(m[1]);
    });
    child.on('exit', () => reject(new Error(`ended early: ${all}`)));
  });
}

class Page {
  static async open(devtools, url, mobile) {
    const { webSocketDebuggerUrl } = await (await fetch(`http://${devtools}/json/new?about:blank`, { method: 'PUT' })).json();
    const p = new Page();
    p.errors = [];
    p.calls = new Map();
    p.n = 0;
    p.ws = new WebSocket(webSocketDebuggerUrl);
    await new Promise((r) => { p.ws.onopen = r; });
    p.ws.onmessage = ({ data }) => {
      const m = JSON.parse(data);
      if (m.id) p.calls.get(m.id)(m);
      if (m.method === 'Runtime.exceptionThrown') p.errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
      if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') p.errors.push(m.params.entry.text);
    };
    await p.call('Runtime.enable');
    await p.call('Log.enable');
    await p.call('Page.enable');
    await p.call('Emulation.setDeviceMetricsOverride', mobile ? { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }
      : { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    if (mobile) await p.call('Emulation.setTouchEmulationEnabled', { enabled: true });
    await p.call('Page.navigate', { url });
    if (!await p.until('document.readyState === "complete" && globalThis.im2')) throw new Error(`${url} did not load: ${await p.run('document.body.innerText')}\n${p.errors.join('\n')}`);
    return p;
  }

  call(method, params = {}) {
    this.n += 1;
    const id = this.n;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((r) => { this.calls.set(id, r); });
  }

  async run(expression) {
    const { result } = await this.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (result.exceptionDetails) throw new Error(`${expression}: ${result.exceptionDetails.exception?.description}`);
    return result.result.value;
  }

  async until(expression, ms = 8000) {
    for (const end = Date.now() + ms; Date.now() < end; await wait(100)) {
      if (await this.run(`Boolean(${expression})`).catch(() => false)) return true;
    }
    return false;
  }

  // Frames, and so pointer events and pictures, only run in the tab in front.
  front() { return this.call('Page.bringToFront'); }

  click(id) { return this.run(`document.getElementById('${id}').click()`); }

  async shot(name) {
    if (!shots) return;
    await this.front();
    await wait(300);
    const { result } = await this.call('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(result.data, 'base64'));
  }
}

async function main() {
  if (!chrome) throw new Error('no Chrome found (set CHROME)');
  const server = spawn(process.execPath, [path.join(__dirname, 'server.js'), '--port', '0', '--no-discovery'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'im2-chrome-'));
  let browser;
  const late = setTimeout(() => {
    process.stderr.write('stuck: giving up after 80 s\nRESULT fails=1\n');
    server.kill();
    browser?.kill();
    process.exit(1);
  }, 80000);
  try {
    const url = await firstLine(server, 'stdout', /(http:\/\/localhost:\d+)/);
    browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profileDir}`, '--no-first-run', '--no-sandbox', '--ignore-certificate-errors',
      '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=user-gesture-required', '--mute-audio',
      '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
    const devtools = await firstLine(browser, 'stderr', /ws:\/\/([\d.:]+)\//);

    const a = await Page.open(devtools, url, false);
    const name = (p, n) => p.run(`(() => { const i = document.getElementById('name'); i.value = ${JSON.stringify(n)}; i.dispatchEvent(new Event('input')); })()`);
    await name(a, 'Ana');
    await wait(400);
    await a.shot('join-desktop');
    await a.click('enter');
    check('a room opens by itself', await a.until('im2.me.id === 1 && location.hash.length > 5'));
    const code = await a.run('location.hash');
    let b = lan === '127.0.0.1' ? null : await Page.open(devtools, `https://${lan}:${new URL(url).port}/${code}`, true).catch((e) => {
      process.stdout.write(`SKIPPED over the network (an antivirus?): ${e.message.replace(/\s+/g, ' ').slice(0, 200)}\n`);
      return null;
    });
    if (b) check('over the network, on a secure page', await b.run('location.protocol === "https:" && isSecureContext'));
    else b = await Page.open(devtools, `${url}/${code}`, true);
    await name(b, 'Ben');
    await wait(400);
    await b.shot('join-phone');
    await b.click('enter');
    check('someone joins by the link', await a.until('im2.people.size === 1') && await b.until('[...im2.people.values()][0]?.name === "Ana"'));

    check('nobody is asked for the microphone to listen', await b.run('!im2.voice.stream'));
    await a.click('b-mic');
    check('a voice arrives', await b.until('im2.people.get(1).talked > 0.5'));
    const level = await b.run(`(async () => {
      const m = im2.voice.mouths.get(1); const an = im2.voice.ctx.createAnalyser(); m.node.connect(an);
      const d = new Float32Array(an.fftSize); let top = 0;
      for (let i = 0; i < 60; i++) { an.getFloatTimeDomainData(d); for (const v of d) top = Math.max(top, Math.abs(v)); await new Promise((r) => setTimeout(r, 50)); }
      return top; })()`);
    check('and is played', level > 0.01, `level ${level}`);
    check('their shadow grows', await b.until('im2.people.get(1).reach > 4', 4000));
    await a.click('b-mic');
    await wait(500);
    const before = await b.run('im2.people.get(1).talked');
    await wait(600);
    check('muted means nothing is sent', await b.run('im2.people.get(1).talked') === before);

    // Chrome's made-up screen says it is a whole monitor: make it a window.
    await a.run('(() => { const g = MediaStreamTrack.prototype.getSettings; MediaStreamTrack.prototype.getSettings = function () { return { ...g.call(this), displaySurface: "window" }; }; })()');
    await a.click('b-screen');
    check('a shared screen hangs on the cloth', await b.until('[...im2.scene.pics.keys()].some((k) => k.startsWith("screen:1:"))'));
    check('and on the sharer\'s own', await a.until('[...im2.scene.pics.keys()].some((k) => k.startsWith("screen:1:"))'));
    await b.shot('room-phone');

    await a.front();
    await a.click('b-board');
    await a.until('im2.scene.pics.has("board:1")');
    const mouse = (p, type, x, y) => p.call('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    await mouse(a, 'mousePressed', 400, 300);
    for (let i = 0; i <= 20; i++) await mouse(a, 'mouseMoved', 400 + i * 15, 300 + Math.sin(i / 3) * 80);
    await mouse(a, 'mouseReleased', 700, 300);
    await b.front();
    check('a stroke reaches the other board', await b.until('im2.boards.get(1)?.items.length === 1 && im2.boards.get(1).items[0].points.length > 10'));
    await b.click('b-board');
    const touch = (type, pts) => b.call('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y]) => ({ x, y })) });
    await touch('touchStart', [[120, 330]]);
    for (let i = 1; i <= 10; i++) await touch('touchMove', [[120 + i * 15, 330 + i * 6]]);
    await touch('touchEnd', []);
    check('a guest draws on it with a finger', await a.until('im2.boards.get(1).items.length === 2'));
    const ink = (p) => p.run('JSON.stringify(im2.boards.get(1).snapshot().map((i) => i[1]))');
    let [mine, theirs] = ['', ' '];
    for (let i = 0; i < 40 && mine !== theirs; i++) {  // a frame's ink may still be on its way
      await wait(100);
      [mine, theirs] = [await ink(a), await ink(b)];
    }
    check('both boards are the same', mine === theirs, `${mine}\n${theirs}`);
    await b.shot('board-phone');
    await b.click('v-undo');
    check('undo takes back only your own', await a.until('im2.boards.get(1).items.length === 1 && im2.boards.get(1).items[0].author === 0'));
    await a.click('v-close');
    await b.click('v-close');

    await b.run('document.getElementById("say-text").value = "Hello <b>all</b>"; document.getElementById("say").requestSubmit()');
    check('chat arrives as plain text', await a.until('document.getElementById("chat").textContent.includes("Hello <b>all</b>")'));
    await b.click('b-hand');
    check('a raised hand queues up', await a.until('document.getElementById("queue").textContent.includes("Ben")'));

    await a.run('document.getElementById("ask-text").value = "Ship on Friday?"; document.getElementById("ask").requestSubmit()');
    await b.until('!document.getElementById("question").hidden');
    await wait(2500);
    await b.run('(() => { const r = document.getElementById("lean-range"); r.value = 1; r.dispatchEvent(new Event("input")); })()');
    await wait(3000);
    check('an answer is counted for everyone', await a.until('document.getElementById("tally").textContent.includes("Yes 1")'), await a.run('document.getElementById("tally").textContent'));
    await a.shot('room-desktop');

    await a.run('document.getElementById("ask-end").click()');
    check('a question ends for everyone', await b.until('document.getElementById("question").hidden'));

    await b.run('(() => { const t = document.getElementById("task"); t.value = "Writing the docs"; t.dispatchEvent(new Event("input")); t.dispatchEvent(new Event("change")); document.getElementById("task-form").requestSubmit(); })()');
    await a.click('b-people');
    check('what someone works on shows by their name', await a.until('document.getElementById("list").textContent.includes("Writing the docs")'));

    await a.run('[...document.querySelectorAll("#list button")].find((x) => x.textContent === "Silence for me").click()');
    check('someone can be silenced for oneself', await a.until('im2.people.get(2).muted && document.getElementById("list").textContent.includes("Hear again")'));
    await a.run('[...document.querySelectorAll("#list button")].find((x) => x.textContent === "Hear again").click()');

    await b.click('b-mic');
    await b.until('im2.me.mic');
    await a.click('b-room');
    await a.run('document.querySelector("#focus-set [data-min=\\"15\\"]").click()');
    check('focus turns microphones off and counts down', await b.until('!im2.me.mic && /1[45]:\\d\\d/.test(document.getElementById("focus").textContent)'), await b.run('document.getElementById("focus").textContent'));
    await b.shot('focus-phone');
    await a.run('document.querySelector("#focus-set [data-min=\\"0\\"]").click()');
    check('and can be stopped', await b.until('document.getElementById("focus").hidden'));

    await a.front();
    await a.run('document.getElementById("hold").click()');
    const space = (type) => a.call('Input.dispatchKeyEvent', { type, code: 'Space', key: ' ', windowsVirtualKeyCode: 32 });
    await a.run('document.activeElement.blur()');
    await space('keyDown');
    const held = await a.until('im2.me.mic', 3000);
    await space('keyUp');
    check('hold to talk: on while the space bar is down', held && await a.until('!im2.me.mic', 3000));
    await a.run('document.getElementById("hold").click()');
    await a.shot('room-panel');

    const pin = (await a.run('document.getElementById("room-pin").textContent')).replace(/\D/g, '');
    const c = await Page.open(devtools, url, true);
    await c.call('Emulation.setDeviceMetricsOverride', { width: 844, height: 390, deviceScaleFactor: 2, mobile: true });
    await name(c, 'Cleo');
    await c.run(`(() => { const i = document.getElementById('pin'); i.value = '${pin === '111111' ? '222222' : '111111'}'; i.dispatchEvent(new Event('input')); })()`);
    await c.click('enter');
    check('a wrong PIN is refused, and says so', await c.until('document.getElementById("join-note").textContent.length > 5') && await c.run('im2.me.id !== 3'));
    await c.shot('join-landscape');
    await c.run(`(() => { const i = document.getElementById('pin'); i.value = '${pin}'; i.dispatchEvent(new Event('input')); })()`);
    await c.click('enter');
    check('the PIN lets someone in', await a.until('im2.people.size === 2'));
    await c.shot('room-landscape');
    await a.click('b-people');
    await a.run('[...document.querySelectorAll("#list li")].find((l) => l.textContent.includes("Cleo")).querySelectorAll("button")[2].click()');
    await a.run('[...document.querySelectorAll("#list button")].find((x) => x.textContent === "Really remove?").click()');
    check('the host removes someone', await a.until('im2.people.size === 1') && await c.until('!document.getElementById("entry").hidden'));
    // Whoever is removed cannot walk back in: the PIN and the link changed.
    await c.click('enter');
    check('and the old PIN no longer works', await c.until('/wrong pin/i.test(document.getElementById("join-note").textContent)'));
    const next = (await a.run('document.getElementById("room-pin").textContent')).replace(/\D/g, '');
    await a.click('lock');
    await wait(300);
    await c.run(`(() => { const i = document.getElementById('pin'); i.value = '${next}'; i.dispatchEvent(new Event('input')); })()`);
    await c.click('enter');
    check('a locked room takes nobody', await c.until('/lock/i.test(document.getElementById("join-note").textContent)'), await c.run('document.getElementById("join-note").textContent'));
    await a.click('lock');

    await b.front();
    await b.run('im2.link.ws.close()');
    check('a dropped connection comes back as the same person', await b.until('im2.link.up && im2.me.id === 2') && await a.until('im2.people.size === 1 && !im2.people.get(2).away'));
    await b.click('leave');
    check('leaving takes them off the floor', await a.until('im2.people.size === 0') && await b.run('!document.getElementById("entry").hidden'));
    await a.front();
    const fps = await a.run('new Promise((r) => { let n = 0; const t = performance.now(); const f = () => { n += 1; if (performance.now() - t > 1000) r(n); else requestAnimationFrame(f); }; f(); })');
    process.stdout.write(`frames in a second: ${fps}\n`);
    check('no errors in either page', a.errors.length + b.errors.length + c.errors.length === 0, [...a.errors, ...b.errors, ...c.errors].join('\n'));
  } finally {
    clearTimeout(late);
    server.kill();
    browser?.kill();
    await wait(500);
    try { fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 5 }); } catch { /* Windows still holds it: the system's temp folder */ }
  }
}

main().catch((e) => {
  fails += 1;
  process.stderr.write(`${e.stack}\n`);
}).finally(() => {
  process.stdout.write(`RESULT fails=${fails}\n`);
  process.exit(fails ? 1 : 0);
});
