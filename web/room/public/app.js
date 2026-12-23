// The room in a browser: a phone, a laptop, anything with a link.

import { Scene, hung, facing } from './scene.js';
import { Board, INKS, SLATE, ERASER } from './board.js';
import { Link, VOICE, POSE, FRAME } from './net.js';
import { Voice } from './voice.js';
import { Share, canShare } from './share.js';
import { DYES, HATS, HEAD_Y, FLOOR_R } from './era.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
};
const svg = (tag, attrs, ...kids) => {
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...kids);
  return e;
};
const phone = matchMedia('(pointer: coarse)').matches;
const still = matchMedia('(prefers-reduced-motion: reduce)');
const num = (v, d = 0) => (Number.isFinite(v) ? v : d);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private window */ } },
};

const REST = 2.4;            // metres of shadow for someone quiet
const CALL = 6;              // and for someone speaking
const LONGEST = 3;           // only the three most recent voices stretch at once
const TURN = 0.0042;         // radians a pixel of dragging
const WALK = 2.4;            // m/s
// Where pictures hang: [x, y, z, heading, metres wide].
const SCREEN_SPOTS = [[0, 2.9, -8.55, 0, 6.2], [-6.5, 2.3, -5.7, 0.86, 3.8], [6.5, 2.3, -5.7, -0.86, 3.8]];
const BOARD_SPOTS = [[-8.5, 1.75, -0.6, Math.PI / 2, 2.4], [8.5, 1.75, -0.6, -Math.PI / 2, 2.4], [-7.4, 1.75, 4.2, 2.09, 2.4], [7.4, 1.75, 4.2, -2.09, 2.4]];
const BOARD_RATIO = 1600 / 1040;

const scene = new Scene($('place'));
const link = new Link();
const voice = new Voice((pcm) => {
  me.heard = performance.now();
  me.talked += 0.02;
  link.bytes(VOICE, [], pcm);
});

const me = { id: 0, name: '', hat: 0, dye: 0, task: '', mic: false, stance: null,
  x: 0, y: HEAD_Y, z: 3.2, yaw: 0, pitch: 0, going: null, heard: -1e9, talked: 0, seat: [0, 3.2, 0] };
const people = new Map();     // id -> person (as `me`, plus profile, frames, board, muted)
const boards = new Map();     // owner id -> Board (ours under our own id)
let room = null;              // settings, as the server last gave them
let focusEnds = 0;
let share = null;
let shareSpot = -1;
let boardUp = null;           // { x, w } while our own board hangs
const synced = new Set();     // who has our board already
let inkOut = new Map();       // owner id -> ops not sent yet
let unread = 0;
let viewing = null;           // { key, kind: 'screen' | 'board', id }

// ---------------------------------------------------------------------------
// The way in
// ---------------------------------------------------------------------------

const invited = () => decodeURIComponent(location.hash.slice(1));

function choices(box, name, labels, chosen, look) {
  labels.forEach((label, i) => {
    const input = el('input', { type: 'radio', name, value: i, checked: i === chosen });
    if (look) input.setAttribute('aria-label', label);
    input.addEventListener('change', () => dress());
    box.append(el('label', { title: look ? label : '' }, input, look ? look(i) : label));
  });
}

function dress() {
  me.hat = Number(document.querySelector('[name=hat]:checked').value);
  me.dye = Number(document.querySelector('[name=dye]:checked').value);
  me.name = $('name').value.trim();
  scene.nameInShadow = me.name || 'Your name';
}

function wayIn() {
  me.name = store.get('im2.name') ?? '';
  me.hat = clamp(Number(store.get('im2.hat') ?? Math.floor(Math.random() * HATS.length)) || 0, 0, HATS.length - 1);
  me.dye = clamp(Number(store.get('im2.dye') ?? Math.floor(Math.random() * DYES.length)) || 0, 0, DYES.length - 1);
  $('name').value = me.name;
  choices($('hats'), 'hat', HATS, me.hat);
  choices($('dyes'), 'dye', DYES.map((d) => d[0]), me.dye,
    (i) => svg('svg', { viewBox: '0 0 40 40', preserveAspectRatio: 'none', 'aria-hidden': 'true' }, svg('path', { d: 'M8 0h32v40H0V8z', fill: DYES[i][1] })));
  $('name').addEventListener('input', dress);
  $('pin').addEventListener('input', askWhat);
  askWhat();
  dress();
  scene.people.set('me', me);
  // Text painted before the font came in is painted again.
  document.fonts?.load('700 96px Grotesk').then(() => { scene.labels.clear(); }).catch(() => {});
  if (!scene.works) note('This browser cannot draw the room (no WebGL 2). You can still talk, chat and see screens.');
  else if (!voice.canTalk) {
    note(isSecureContext ? 'This app\'s built-in browser may not let you talk. Open the link in Chrome or Safari.'
      : 'Open the https:// address: browsers only allow the microphone there.');
  }
}

function askWhat() {
  $('pin-field').hidden = Boolean(invited());
  $('enter').textContent = invited() || $('pin').value ? 'Join the room' : 'Open a room';
}

function note(text, bad = false) {
  $('join-note').textContent = text;
  $('join-note').classList.toggle('bad', bad);
}

$('join').addEventListener('submit', (e) => {
  e.preventDefault();
  dress();
  if (!me.name) return;
  store.set('im2.name', me.name);
  store.set('im2.hat', me.hat);
  store.set('im2.dye', me.dye);
  const pin = $('pin').value.replace(/\D/g, '');
  $('enter').disabled = true;
  note('Joining');
  // This tap is what lets the page make sound.
  voice.start().catch(() => note('This browser cannot play the voices.', true));
  const code = invited();
  try { link.key = sessionStorage.getItem(`im2.key.${code}`) ?? undefined; } catch { link.key = undefined; }
  // Not asked for yet: the key only tells the server it is us again.
  const want = code ? { code } : pin ? { pin } : { create: true };
  link.open({ ...want, name: me.name, profile: profile() });
});

// ---------------------------------------------------------------------------
// The room's messages
// ---------------------------------------------------------------------------

link.on('in', (m) => {
  const first = !room;
  me.id = m.id;
  me.seat = m.seat;
  try { sessionStorage.setItem(`im2.key.${m.code}`, m.key); } catch { /* private window */ }
  if (first) {
    [me.x, me.z, me.yaw] = m.seat;
    me.pitch = 0;
    scene.people.delete('me');
    scene.nameInShadow = '';
    $('entry').hidden = true;
    $('hud').hidden = false;
    $('enter').disabled = false;
    if (phone) navigator.wakeLock?.request('screen').catch(() => {});
  } else say('You are back in the room.');
  const here = new Set(m.people.map((p) => p.id));
  for (const id of [...people.keys()]) if (!here.has(id)) gone(id);
  for (const p of m.people) arrive(p);
  synced.clear();
  settings(m);
  $('chat').replaceChildren();
  for (const c of m.chat) chatLine(c);
  sayHello();
});

link.on('joined', (m) => {
  const known = people.has(m.id);
  arrive({ ...m, away: false });
  synced.delete(m.id);
  if (boardUp) syncBoard(m.id);
  share?.again();
  if (!known) say(`${people.get(m.id).name} is here.`);
  // Guests of our board are named one by one.
  if (boardUp) publish();
});

link.on('left', ({ id }) => {
  const p = people.get(id);
  if (p) say(`${p.name} left.`);
  gone(id);
});
link.on('away', ({ id }) => { const p = people.get(id); if (p) p.away = true; listPeople(); });
link.on('profile', (m) => { const p = people.get(m.from); if (p) wear(p, m.p); });
link.on('room', settings);
link.on('chat', (m) => {
  chatLine(m);
  if (m.id !== me.id && $('people').hidden) {
    unread += 1;
    say(`${m.name}: ${m.text}`);
  }
  labels();
});
link.on('ink', (m) => onInk(m.from, m.inked));
link.on('board', (m) => {
  const b = boardOf(m.from);
  if (m.first) b.reset();
  onInk(m.from, m.inked, true);
});
link.on('draw', (m) => {
  // A guest's strokes on our board: ours to keep and to pass on.
  if (!boardUp) return;
  const taken = m.ops.filter((op) => boardOf(me.id).apply(op, m.from)).map((op) => [m.from, op]);
  const to = [...synced].filter((id) => id !== m.from);
  if (taken.length && to.length) link.send('ink', { inked: taken, to });
});
link.on('lost', () => say('The connection dropped. Coming back…', true));
link.on('no', ({ why }) => {
  if (!room) {
    $('enter').disabled = false;
    note(why, true);
    if (invited()) {
      history.replaceState(null, '', location.pathname);
      askWhat();
    }
    return;
  }
  toEntrance(why);
});

link.on('bytes', (d) => {
  const from = d[1] | d[2] << 8;
  const p = people.get(from);
  if (!p) return;
  if (d[0] === VOICE) {
    p.heard = performance.now();
    p.talked += (d.length - 3) / 32000;
    if (!p.muted) voice.hear(from, d.subarray(3));
  } else if (d[0] === POSE) onPose(p, new DataView(d.buffer, d.byteOffset + 3, d.length - 3));
  else if (d[0] === FRAME) {
    const v = new DataView(d.buffer, d.byteOffset);
    p.next = { screen: d[3], w: v.getUint16(4, true), h: v.getUint16(6, true), jpeg: d.subarray(8) };
    showFrame(p);
  }
});

function arrive(m) {
  let p = people.get(m.id);
  if (!p) {
    p = { id: m.id, name: '', hat: 0, dye: 0, x: m.seat[0], y: HEAD_Y, z: m.seat[1], yaw: m.seat[2], pitch: 0, heard: -1e9, talked: 0,
      profile: {}, frames: new Map(), muted: false };
    p.to = { x: p.x, y: p.y, z: p.z, yaw: p.yaw, pitch: 0, hands: [] };
    people.set(m.id, p);
    scene.people.set(m.id, p);
  }
  p.away = m.away;
  wear(p, m.profile);
}

// Their profile comes from the network: nothing in it is taken as given.
function wear(p, raw) {
  const q = raw && typeof raw === 'object' ? raw : {};
  p.profile = q;
  p.name = String(q.name ?? 'Someone').slice(0, 32) || 'Someone';
  p.hat = clamp(Math.floor(num(q.hat, p.id % HATS.length)), 0, HATS.length - 1);
  p.dye = clamp(Math.floor(num(q.dye, p.id % DYES.length)), 0, DYES.length - 1);
  p.task = String(q.task ?? '').slice(0, 80);
  p.mic = q.mic === true;
  p.stance = [-1, 0, 1].includes(q.stance) ? q.stance : null;
  p.screens = (Array.isArray(q.screens) ? q.screens : []).slice(0, 4)
    .filter((s) => s && Number.isInteger(s.id) && placed(s.x))
    .map((s) => ({ id: s.id, x: s.x, w: clamp(num(s.w, 1.6), 0.4, 7) }));
  p.board = q.board && q.board.on === true && placed(q.board.x)
    ? { x: q.board.x, w: clamp(num(q.board.w, 1.2), 0.5, 3), draws: Array.isArray(q.board.guests) && q.board.guests.includes(me.id) } : null;
  for (const id of [...p.frames.keys()]) if (!p.screens.some((s) => s.id === id)) p.frames.delete(id);
  // Two people hung a screen in the same place: the one who came later moves.
  if (share && shareSpot >= 0 && p.id < me.id && p.screens.some((s) => near(s.x, SCREEN_SPOTS[shareSpot]))) {
    shareSpot = freeSpot(SCREEN_SPOTS, 'screens');
    publish();
  }
  hang();
  listPeople();
  tally();
}

const placed = (x) => Array.isArray(x) && x.length === 12 && x.every((v) => Number.isFinite(v) && Math.abs(v) < 60);
const near = (x, spot) => Math.hypot(x[9] - spot[0], x[11] - spot[2]) < 1.5;

function gone(id) {
  people.delete(id);
  scene.people.delete(id);
  boards.delete(id);
  synced.delete(id);
  voice.drop(id);
  hang();
  listPeople();
  tally();
}

function settings(m) {
  const before = room;
  room = { code: m.code, pin: String(m.pin), host: m.host, locked: m.locked, hands: m.hands, question: m.question };
  history.replaceState(null, '', `#${encodeURIComponent(m.code)}`);
  // The next hand in line: theirs is the floor.
  if (before && room.hands[0] === me.id && before.hands[0] !== me.id && before.hands.length > 1) {
    say('You are up.', true);
    navigator.vibrate?.(120);
  }
  const wasFocus = focusEnds > 0;
  focusEnds = m.focus > 0 ? performance.now() + m.focus : 0;
  if (focusEnds && !wasFocus && before) {
    setMic(false);
    say('Focus has started. Microphones are off.');
  }
  if (!focusEnds && wasFocus) focusOver();
  const asked = JSON.stringify(room.question);
  if (asked !== JSON.stringify(before?.question ?? null)) onQuestion(Boolean(before));
  for (const p of people.values()) p.hand = room.hands.includes(p.id);
  labels();
  listPeople();
  tally();
}

function focusOver() {
  focusEnds = 0;
  voice.chime();
  say('Focus is over. Welcome back.');
  labels();
}

// What the others need to know about us.
function profile() {
  return { name: me.name, mic: me.mic, hat: me.hat, dye: me.dye, task: me.task, stance: me.stance,
    screens: share && shareSpot >= 0 ? [{ id: 0, x: hung(...SCREEN_SPOTS[shareSpot].slice(0, 4)), w: SCREEN_SPOTS[shareSpot][4], c: 0 }] : [],
    board: boardUp ? { on: true, ...boardUp, guests: [...people.keys()] } : {} };
}

function publish() {
  link.hello = { ...link.hello, name: me.name, profile: profile() };
  link.send('profile', { p: profile() });
}

function sayHello() {
  publish();
  sendPose(true);
  if (boardUp) for (const id of people.keys()) syncBoard(id);
  share?.again();
  labels();
}

function toEntrance(why) {
  room = null;
  share?.stop();
  boardUp = null;
  voice.stop();
  me.mic = false;
  for (const id of [...people.keys()]) gone(id);
  boards.clear();
  synced.clear();
  inkOut.clear();
  link.key = undefined;
  me.stance = null;
  focusEnds = 0;
  closeView();
  for (const id of ['people', 'room']) openPanel(id, false);
  $('hud').hidden = true;
  $('entry').hidden = false;
  $('resume').hidden = true;
  history.replaceState(null, '', location.pathname);
  scene.people.set('me', me);
  scene.self = 'me';
  me.going = null;
  dress();
  askWhat();
  note(why);
  $('enter').focus();
}

// ---------------------------------------------------------------------------
// Moving and looking
// ---------------------------------------------------------------------------

function onPose(p, v) {
  if (v.byteLength !== 88) return;
  const f = Array.from({ length: 22 }, (_, i) => v.getFloat32(i * 4, true));
  if (!f.every(Number.isFinite) || Math.hypot(f[1], f[2], f[3]) > 50) return;
  const [x, y, z, qx, qy, qz, qw] = f.slice(1, 8);
  // Where the head's -z points.
  const fx = -2 * (qx * qz + qw * qy);
  const fy = -2 * (qy * qz - qw * qx);
  const fz = -(1 - 2 * (qx * qx + qy * qy));
  Object.assign(p.to, { x, y, z, yaw: Math.atan2(-fx, -fz), pitch: Math.asin(clamp(fy, -1, 1)),
    hands: [f[0] & 1 ? f.slice(8, 11) : null, f[0] & 2 ? f.slice(15, 18) : null] });
}

let poseSent = '';
let poseAt = 0;
function sendPose(force = false) {
  const t = performance.now();
  if (!force && t - poseAt < 66) return;
  const key = [me.x, me.z, me.yaw, me.pitch].map((v) => v.toFixed(3)).join();
  if (!force && key === poseSent && t - poseAt < 2000) return;
  poseSent = key;
  poseAt = t;
  const f = new Float32Array(22);
  const [sy, cy, sp, cp] = [Math.sin(me.yaw / 2), Math.cos(me.yaw / 2), Math.sin(me.pitch / 2), Math.cos(me.pitch / 2)];
  f.set([0, me.x, me.y, me.z, cy * sp, sy * cp, -sy * sp, cy * cp]);
  f[14] = 1;
  f[21] = 1;
  link.bytes(POSE, [], new Uint8Array(f.buffer));
}

const keys = new Set();
const typing = () => document.activeElement?.matches('input:not([type=checkbox], [type=range], [type=radio])');

addEventListener('keydown', (e) => {
  if (!room || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'Escape') {
    if (viewing) closeView();
    else for (const id of ['people', 'room']) openPanel(id, false);
    return;
  }
  if (typing()) return;
  if (e.code === 'Space' && !document.activeElement?.matches('button, input')) {
    e.preventDefault();
    if (!e.repeat) holdToTalk(true);
    return;
  }
  if (/^(Key[WASDQE]|Arrow(Up|Down|Left|Right))$/.test(e.code) && !viewing && !document.activeElement?.matches('input')) {
    keys.add(e.code);
    me.going = null;
  }
});
addEventListener('keyup', (e) => {
  keys.delete(e.code);
  if (e.code === 'Space') holdToTalk(false);
});
addEventListener('blur', () => { keys.clear(); holdToTalk(false); });

function move(dt) {
  let ahead = 0;
  let side = 0;
  const on = (...k) => k.some((c) => keys.has(c));
  if (on('KeyW', 'ArrowUp')) ahead += 1;
  if (on('KeyS', 'ArrowDown')) ahead -= 1;
  if (on('KeyA')) side -= 1;
  if (on('KeyD')) side += 1;
  if (on('KeyQ', 'ArrowLeft')) me.yaw += 1.6 * dt;
  if (on('KeyE', 'ArrowRight')) me.yaw -= 1.6 * dt;
  let dx = 0;
  let dz = 0;
  if (ahead || side) {
    const l = Math.hypot(ahead, side);
    dx = (-Math.sin(me.yaw) * ahead + Math.cos(me.yaw) * side) / l * WALK * dt;
    dz = (-Math.cos(me.yaw) * ahead - Math.sin(me.yaw) * side) / l * WALK * dt;
  } else if (me.going) {
    const gx = me.going[0] - me.x;
    const gz = me.going[1] - me.z;
    const far = Math.hypot(gx, gz);
    const step = still.matches ? far : Math.min(far, WALK * dt);
    if (far < 0.02) me.going = null;
    else {
      dx = gx / far * step;
      dz = gz / far * step;
    }
  }
  if (!dx && !dz) return;
  me.x += dx;
  me.z += dz;
  const r = Math.hypot(me.x, me.z);
  if (r > FLOOR_R - 0.8) {
    me.x *= (FLOOR_R - 0.8) / r;
    me.z *= (FLOOR_R - 0.8) / r;
  }
  if (room?.question) stand();
}

{
  const canvas = $('place');
  let down = null;
  canvas.addEventListener('pointerdown', (e) => {
    if (!room || down || e.button > 0) return;
    canvas.setPointerCapture(e.pointerId);
    down = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: 0 };
    document.activeElement?.blur();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!down || e.pointerId !== down.id) return;
    const dx = e.clientX - down.x;
    const dy = e.clientY - down.y;
    down.moved += Math.hypot(dx, dy);
    if (down.moved > 7) canvas.classList.add('dragging');
    me.yaw += dx * TURN;
    me.pitch = clamp(me.pitch + dy * TURN, -1.1, 1);
    down.x = e.clientX;
    down.y = e.clientY;
  });
  const up = (e) => {
    if (!down || e.pointerId !== down.id) return;
    canvas.classList.remove('dragging');
    if (e.type === 'pointerup' && down.moved <= 7) {
      const hit = scene.pick(e.clientX, e.clientY);
      if (hit?.floor) me.going = hit.floor;
      else if (hit?.key) openView(hit.key);
    }
    down = null;
  };
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
}

// ---------------------------------------------------------------------------
// Each frame
// ---------------------------------------------------------------------------

const ease = (dt, s) => 1 - Math.exp(-dt / s);
const turn = (a, b, k) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * k;
let last = performance.now();
let slow = 0;

function shadows(dt, now) {
  const all = [...people.values(), me];
  const loud = new Set(all.filter((p) => now - p.heard < 260).sort((a, b) => b.heard - a.heard).slice(0, LONGEST));
  for (const p of all) {
    const speaks = now - p.heard < 260;
    p.voice = (p.voice ?? 0) + ((speaks ? 1 : 0) - (p.voice ?? 0)) * ease(dt, speaks ? 0.06 : 0.3);
    p.stretch = (p.stretch ?? 0) + ((loud.has(p) ? 1 : 0) - (p.stretch ?? 0)) * ease(dt, loud.has(p) ? 0.09 : 0.4);
    p.reach = still.matches ? (speaks ? CALL : REST) : REST + (CALL - REST) * p.stretch;
    p.lift = (p.lift ?? 0) + ((p.hand ? 1 : 0) - (p.lift ?? 0)) * ease(dt, 0.12);
  }
}

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (viewing) {
    drawView();
    if (room) sendPose();
    slow += dt;
    if (slow > 0.5) every(now);
    return;
  }
  if (!room) {
    // The way in, seen from above: you, and your name in your shadow.
    const tall = innerWidth <= 760;
    me.x = 0;
    me.y = HEAD_Y;
    me.z = 0;
    me.reach = 6;
    me.yaw = Math.PI + (still.matches ? 0 : Math.sin(now / 2600) * 0.25);
    me.pitch = 0;
    me.body = me.yaw;
    me.lift = 0;
    scene.eye = tall ? [2.1, 6.2, 9.4] : [0.6, 4.1, 8];
    // Turned so that you stand in the middle of what the form leaves free.
    scene.yaw = tall ? 0 : Math.atan($('join').getBoundingClientRect().right / 2 / innerHeight);
    scene.pitch = tall ? -0.74 : -0.4;
    scene.draw();
    return;
  }
  move(dt);
  sendPose();
  const k = ease(dt, 0.09);
  for (const p of people.values()) {
    p.x += (p.to.x - p.x) * k;
    p.y += (p.to.y - p.y) * k;
    p.z += (p.to.z - p.z) * k;
    p.yaw = turn(p.yaw, p.to.yaw, k);
    p.pitch += (p.to.pitch - p.pitch) * k;
    p.body = turn(p.body ?? p.yaw, p.yaw, ease(dt, 0.4));
    p.hands = p.to.hands;
    voice.place(p.id, p.x, p.y, p.z);
  }
  shadows(dt, now);
  me.hand = room.hands.includes(me.id);
  scene.people.set(me.id, me);
  me.body = turn(me.body ?? me.yaw, me.yaw, ease(dt, 0.4));
  scene.self = me.id;
  // From over our own shoulder, further back on a narrow screen: everyone is
  // in view, and so is our shadow, which grows when the others hear us.
  const back = innerWidth < innerHeight ? 4.6 : 3;
  scene.eye = [me.x + Math.sin(me.yaw) * back, me.y + back * 0.3 - me.pitch * 1.2, me.z + Math.cos(me.yaw) * back];
  scene.eye[1] = Math.max(0.5, scene.eye[1]);
  scene.yaw = me.yaw;
  scene.pitch = me.pitch - 0.06;
  voice.listen([me.x, me.y, me.z], facing(me.yaw, 0));
  for (const [id, b] of boards) {
    const q = scene.pics.get(`board:${id}`);
    if (q && b.dirty) q.dirty = true;
    if (q) b.dirty = false;
  }
  scene.draw();
  slow += dt;
  if (slow > 0.5) every(now);
}

// Twice a second: clocks and who is talking.
function every(now) {
  slow = 0;
  if (!room) return;
  if (focusEnds) {
    const s = Math.ceil((focusEnds - now) / 1000);
    if (s <= 0) focusOver();
    else $('focus').textContent = `Focus: ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} left`;
  }
  if (!$('people').hidden) listPeople(now);
  $('resume').hidden = !voice.asleep;
}
// Behind another window the frames stop, the clocks must not.
setInterval(() => { if (document.hidden) every(performance.now()); }, 1000);

// ---------------------------------------------------------------------------
// Voice and hands
// ---------------------------------------------------------------------------

async function setMic(on) {
  if (on && !voice.canTalk) {
    say(isSecureContext ? 'This browser does not give pages the microphone. Open the link in Chrome or Safari.'
      : 'The microphone needs the https:// address.', true);
    return;
  }
  me.mic = on;
  labels();
  try {
    await voice.mic(on);
    // Turned off (or the room left) while the browser was still asking.
    if (!me.mic) voice.mic(false);
  } catch (e) {
    me.mic = false;
    say(e.name === 'NotAllowedError' ? 'The microphone is blocked for this page. Allow it in the browser\'s site settings.'
      : 'No microphone was found.', true);
  }
  labels();
  publish();
}

const holds = () => $('hold').checked;
let held = false;
let heldFrom = false;
function holdToTalk(on) {
  if (on === held || (on && !room)) return;
  held = on;
  if (on) heldFrom = me.mic;
  if (on || !heldFrom) setMic(on);
}

{
  const b = $('b-mic');
  b.addEventListener('click', () => { if (!holds()) setMic(!me.mic); });
  b.addEventListener('pointerdown', (e) => {
    if (!holds()) return;
    b.setPointerCapture(e.pointerId);
    holdToTalk(true);
  });
  for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(t, () => { if (holds()) holdToTalk(false); });
  b.addEventListener('keydown', (e) => { if (holds() && e.code === 'Space' && !e.repeat) holdToTalk(true); });
  b.addEventListener('contextmenu', (e) => e.preventDefault());
}
$('hold').addEventListener('change', () => { if (holds()) setMic(false); labels(); });
$('b-hand').addEventListener('click', () => link.send('hand', { up: !room.hands.includes(me.id) }));
$('resume').addEventListener('click', () => { voice.start(); $('resume').hidden = true; });

let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    hiddenAt = performance.now();
    return;
  }
  last = performance.now();
  if (!room) return;
  voice.ctx?.resume().catch(() => {});
  if (phone) {
    navigator.wakeLock?.request('screen').catch(() => {});
    // Out of a pocket: nobody should be heard by surprise.
    if (me.mic && performance.now() - hiddenAt > 4000) {
      setMic(false);
      say('Your microphone is off since you left this page.');
    }
  }
  for (const p of people.values()) showFrame(p);
});

// ---------------------------------------------------------------------------
// Screens and boards
// ---------------------------------------------------------------------------

function freeSpot(spots, what) {
  const used = [...people.values()].flatMap((p) => (what === 'screens' ? p.screens ?? [] : p.board ? [p.board] : []));
  const i = spots.findIndex((s) => !used.some((u) => near(u.x, s)));
  return i < 0 ? 0 : i;
}

$('b-screen').addEventListener('click', async () => {
  if (share) {
    share.stop();
    return;
  }
  const s = new Share({
    send: (w, h, jpeg) => {
      link.bytes(FRAME, [0, w & 255, w >> 8, h & 255, h >> 8], jpeg);
      hang();
      const q = scene.pics.get(`screen:${me.id}:0`);
      if (q) q.dirty = true;
    },
    backlog: () => (link.up ? link.backlog : Infinity),
    onEnd: () => {
      share = null;
      shareSpot = -1;
      hang();
      publish();
      labels();
    },
  });
  try {
    await s.start();
  } catch (e) {
    if (e.name !== 'NotAllowedError') say('This browser could not share the screen.', true);
    return;
  }
  if (!room) {
    s.stop();
    return;
  }
  share = s;
  shareSpot = freeSpot(SCREEN_SPOTS, 'screens');
  publish();
  labels();
  say('Everyone can see what you share.');
});

// One picture at a time: the next is asked for once this one is on the cloth.
async function showFrame(p) {
  if (p.decoding || !p.next || document.hidden) return;
  p.decoding = true;
  const f = p.next;
  p.next = null;
  try {
    const bmp = await createImageBitmap(new Blob([f.jpeg], { type: 'image/jpeg' }));
    let c = p.frames.get(f.screen);
    if (!c) {
      c = document.createElement('canvas');
      p.frames.set(f.screen, c);
    }
    if (c.width !== bmp.width || c.height !== bmp.height) {
      c.width = bmp.width;
      c.height = bmp.height;
    }
    c.getContext('2d', { alpha: false }).drawImage(bmp, 0, 0);
    bmp.close();
    hang();
    const q = scene.pics.get(`screen:${p.id}:${f.screen}`);
    if (q) q.dirty = true;
  } catch { /* a broken picture: the next one will do */ }
  p.decoding = false;
  link.send('ack', { id: p.id });
  if (p.next) showFrame(p);
}

// What hangs in the scene, from everyone's profiles.
function hang() {
  const want = new Map();
  let cloth = false;
  for (const p of people.values()) {
    for (const s of p.screens ?? []) {
      const c = p.frames.get(s.id);
      if (!c) continue;
      // Everything fits the spot it hangs in, whatever its shape.
      const h = Math.min(s.w * c.height / c.width, s.w * 0.6);
      want.set(`screen:${p.id}:${s.id}`, { x: s.x, w: h * c.width / c.height, h, source: c });
      cloth ||= near(s.x, SCREEN_SPOTS[0]);
    }
    if (p.board) want.set(`board:${p.id}`, { x: p.board.x, w: p.board.w, h: p.board.w / BOARD_RATIO, source: boardOf(p.id).canvas });
  }
  if (boardUp) want.set(`board:${me.id}`, { ...boardUp, h: boardUp.w / BOARD_RATIO, source: boardOf(me.id).canvas });
  // Ours too, but not a whole monitor: this page may be on it, and a picture
  // of a picture of itself is no use to anyone.
  for (const s of share?.canvas.width > 1 && share.surface !== 'monitor' ? profile().screens : []) {
    const c = share.canvas;
    const h = Math.min(s.w * c.height / c.width, s.w * 0.6);
    want.set(`screen:${me.id}:${s.id}`, { x: s.x, w: h * c.width / c.height, h, source: c });
    cloth ||= near(s.x, SCREEN_SPOTS[0]);
  }
  for (const key of [...scene.pics.keys()]) if (!want.has(key)) scene.pics.delete(key);
  for (const [key, q] of want) scene.pics.set(key, { dirty: true, ...scene.pics.get(key), ...q });
  scene.idle = !cloth;
  if (viewing && !want.has(viewing.key)) {
    const { kind } = viewing;
    closeView();
    say(kind === 'board' ? 'That board was taken down.' : 'That screen is no longer shared.');
  }
  labels();
}

function boardOf(id) {
  let b = boards.get(id);
  if (!b) {
    b = new Board();
    boards.set(id, b);
  }
  return b;
}

// Ink on `owner`'s board. Their own is author 0; ours is on our copy already
// (unless this is the whole board again).
function onInk(owner, inked, all = false) {
  if (!Array.isArray(inked)) return;
  const b = boardOf(owner);
  for (const pair of inked) {
    if (Array.isArray(pair) && Number.isInteger(pair[0]) && (all || pair[0] !== me.id)) b.apply(pair[1], pair[0]);
  }
}

const BATCH = 2000;
function syncBoard(id) {
  flushInk();
  const snap = boardOf(me.id).snapshot();
  for (let i = 0; i === 0 || i < snap.length; i += BATCH) link.send('board', { inked: snap.slice(i, i + BATCH), first: i === 0, to: [id] });
  synced.add(id);
}

function ink(owner, op) {
  if (!boardOf(owner).apply(op, owner === me.id ? 0 : me.id)) return;
  if (!inkOut.has(owner)) inkOut.set(owner, []);
  inkOut.get(owner).push(op);
}

function flushInk() {
  for (const [owner, ops] of inkOut) {
    if (owner !== me.id) link.send('draw', { ops, to: [owner] });
    else if (synced.size) link.send('ink', { inked: ops.map((op) => [0, op]), to: [...synced] });
  }
  inkOut = new Map();
}
setInterval(flushInk, 50);

$('b-board').addEventListener('click', () => {
  // One already hangs that we may draw on: that one. Else ours goes up.
  const theirs = [...people.values()].find((p) => p.board?.draws);
  if (!boardUp && !theirs) {
    const s = BOARD_SPOTS[freeSpot(BOARD_SPOTS, 'boards')];
    boardUp = { x: hung(...s.slice(0, 4)), w: s[4] };
    boardOf(me.id);
    publish();
    for (const id of people.keys()) syncBoard(id);
    hang();
    say(`${me.name}, your board is up: everyone can draw on it.`);
  }
  openView(`board:${boardUp ? me.id : theirs.id}`);
});

// ---------------------------------------------------------------------------
// Close-up: a screen to read or a board to draw on
// ---------------------------------------------------------------------------

const view = { zoom: 1, x: 0, y: 0, frozen: null, pen: 0, touches: new Map() };

function openView(key) {
  const q = scene.pics.get(key);
  if (!q) return;
  const [kind, id] = key.split(':');
  const own = Number(id) === me.id;
  const p = people.get(Number(id));
  viewing = { key, kind, id: Number(id), draws: kind === 'board' && (own || p?.board?.draws) };
  Object.assign(view, { zoom: 1, x: 0, y: 0, frozen: null });
  view.touches.clear();
  $('viewer').hidden = false;
  $('view').classList.toggle('draws', viewing.draws);
  $('view-title').textContent = own ? 'Your board' : `${p?.name ?? 'Someone'}'s ${kind}`;
  for (const t of ['inks', 'v-undo', 'v-clear']) $(t).hidden = !viewing.draws;
  $('v-freeze').hidden = kind === 'board';
  $('v-freeze').setAttribute('aria-pressed', 'false');
  $('v-freeze').textContent = 'Freeze';
  $('v-down').hidden = !(own && kind === 'board');
  $('v-close').focus({ preventScroll: true });
}

function closeView() {
  if (!viewing) return;
  viewing = null;
  $('viewer').hidden = true;
  view.frozen = null;
  last = performance.now();
}

// How the picture sits on the page: where its corner is, and its scale.
function fit(src) {
  const c = $('view');
  const k = Math.min(c.clientWidth / src.width, c.clientHeight / src.height) * view.zoom;
  return { k, x: (c.clientWidth - src.width * k) / 2 + view.x, y: (c.clientHeight - src.height * k) / 2 + view.y };
}

const viewed = () => view.frozen ?? (viewing && scene.pics.get(viewing.key)?.source);

function drawView() {
  const src = viewed();
  if (!src) return;
  const c = $('view');
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const w = Math.round(c.clientWidth * dpr);
  const h = Math.round(c.clientHeight * dpr);
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  }
  const g = c.getContext('2d', { alpha: false });
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = '#121713';
  g.fillRect(0, 0, w, h);
  const f = fit(src);
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, f.x, f.y, src.width * f.k, src.height * f.k);
}

function zoomAt(px, py, by) {
  const src = viewed();
  if (!src) return;
  const a = fit(src);
  const was = view.zoom;
  view.zoom = clamp(view.zoom * by, 1, 8);
  if (view.zoom === 1) {
    view.x = 0;
    view.y = 0;
    return;
  }
  // The point under the fingers stays under them.
  const r = view.zoom / was;
  const b = fit(src);
  view.x += px - (px - a.x) * r - b.x;
  view.y += py - (py - a.y) * r - b.y;
}

{
  const c = $('view');
  const at = (e) => { const r = c.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const onBoard = ([x, y]) => { const f = fit(viewed()); return [Math.round((x - f.x) / f.k), Math.round((y - f.y) / f.k)]; };
  let stroke = null;       // the pointer that draws, and its last point
  const begin = () => {
    if (!stroke?.wait) return;
    const pen = INKS[view.pen];
    ink(viewing.id, ['b', (pen ? pen[1] : SLATE).slice(1), pen ? 7 : ERASER, ...stroke.wait]);
    stroke.wait = null;
  };
  c.addEventListener('pointerdown', (e) => {
    if (!viewing || !viewed() || e.button > 0) return;
    c.setPointerCapture(e.pointerId);
    const p = at(e);
    view.touches.set(e.pointerId, p);
    if (view.touches.size > 1) {
      // A second finger: it was a pinch, not a stroke.
      if (stroke && !stroke.wait) ink(viewing.id, ['u']);
      stroke = null;
    } else if (viewing.draws) stroke = { id: e.pointerId, wait: onBoard(p), from: p };
  });
  c.addEventListener('pointermove', (e) => {
    const was = view.touches.get(e.pointerId);
    if (!was || !viewing || !viewed()) return;
    const p = at(e);
    const others = [...view.touches].filter(([id]) => id !== e.pointerId);
    view.touches.set(e.pointerId, p);
    if (others.length) {
      const o = others[0][1];
      view.x += (p[0] - was[0]) / 2;
      view.y += (p[1] - was[1]) / 2;
      zoomAt((p[0] + o[0]) / 2, (p[1] + o[1]) / 2, Math.hypot(p[0] - o[0], p[1] - o[1]) / Math.max(1, Math.hypot(was[0] - o[0], was[1] - o[1])));
    } else if (stroke?.id === e.pointerId) {
      if (stroke.wait && Math.hypot(p[0] - stroke.from[0], p[1] - stroke.from[1]) < 3) return;
      begin();
      for (const x of e.getCoalescedEvents?.() ?? [e]) ink(viewing.id, ['p', ...onBoard(at(x))]);
    } else if (!viewing.draws && view.zoom > 1) {
      view.x += p[0] - was[0];
      view.y += p[1] - was[1];
    }
  });
  const up = (e) => {
    view.touches.delete(e.pointerId);
    if (stroke?.id === e.pointerId) {
      if (e.type === 'pointerup' && viewing) begin();  // a tap leaves a dot
      stroke = null;
    }
  };
  c.addEventListener('pointerup', up);
  c.addEventListener('pointercancel', up);
  c.addEventListener('wheel', (e) => {
    e.preventDefault();
    zoomAt(...at(e), Math.exp(-e.deltaY * 0.0016));
  }, { passive: false });
  c.addEventListener('dblclick', (e) => { if (!viewing?.draws) zoomAt(...at(e), view.zoom > 1 ? 0.01 : 2.5); });
}

[...INKS, null].forEach((pen, i) => {
  const b = el('button', { type: 'button', className: pen ? '' : 'word' });
  b.setAttribute('aria-label', pen ? pen[0] : 'Eraser');
  b.setAttribute('aria-pressed', String(i === 0));
  b.append(pen ? svg('svg', { viewBox: '0 0 26 26', 'aria-hidden': 'true' }, svg('path', { d: 'M8 1h17v24H1V8z', fill: pen[1], stroke: '#1d241f', 'stroke-width': 2 })) : 'Eraser');
  b.addEventListener('click', () => {
    view.pen = i;
    [...$('inks').children].forEach((k, j) => k.setAttribute('aria-pressed', String(j === i)));
  });
  $('inks').append(b);
});
$('v-undo').addEventListener('click', () => ink(viewing.id, ['u']));
$('v-clear').addEventListener('click', () => { ink(viewing.id, ['c']); say('Cleared. Undo brings it back.'); });
$('v-fit').addEventListener('click', () => Object.assign(view, { zoom: 1, x: 0, y: 0 }));
$('v-close').addEventListener('click', closeView);
$('v-freeze').addEventListener('click', () => {
  const src = viewed();
  if (view.frozen || !src) view.frozen = null;
  else {
    view.frozen = document.createElement('canvas');
    view.frozen.width = src.width;
    view.frozen.height = src.height;
    view.frozen.getContext('2d').drawImage(src, 0, 0);
  }
  $('v-freeze').setAttribute('aria-pressed', String(Boolean(view.frozen)));
  $('v-freeze').textContent = view.frozen ? 'Go live' : 'Freeze';
});
$('v-down').addEventListener('click', () => {
  closeView();
  boardUp = null;
  boards.delete(me.id);
  synced.clear();
  inkOut.delete(me.id);
  publish();
  hang();
});

// ---------------------------------------------------------------------------
// The question on the floor
// ---------------------------------------------------------------------------

// Everyone starts in the middle and walks to a side.
function onQuestion(fresh) {
  const q = room.question;
  me.stance = q ? 0 : null;
  $('lean-range').value = 0;
  if (q && fresh) {
    const n = [...people.keys(), me.id].sort((a, b) => a - b).indexOf(me.id);
    me.going = [n % 2 ? 0.55 : -0.55, clamp(1.4 + n * 0.75, 0, 6.5)];
  }
  if (q) say(`Walk to a side: ${q.no} is on the left of the cloth, ${q.yes} on the right.`);
  publish();
}

const sideOf = (x) => (x < -1.6 ? -1 : x > 1.6 ? 1 : 0);
function stand() {
  const s = sideOf(me.x);
  if (s === me.stance) return;
  // Still on the way to the middle: not an answer yet.
  if (me.going && Math.abs(me.going[0]) < 0.6) return;
  me.stance = s;
  $('lean-range').value = s;
  publish();
  tally();
}
$('lean-range').addEventListener('input', () => {
  me.going = [Number($('lean-range').value) * 3.6 + (me.id % 3 - 1) * 0.5, me.z];
});

function tally() {
  const q = room?.question;
  $('question').hidden = !q;
  if (!q) return;
  $('q-text').textContent = q.text;
  $('lean-no').textContent = q.no;
  $('lean-yes').textContent = q.yes;
  const count = (v) => [me, ...people.values()].filter((p) => (p.stance ?? 0) === v).length;
  $('tally').textContent = `${q.no} ${count(-1)}, not sure ${count(0)}, ${q.yes} ${count(1)}`;
}

// ---------------------------------------------------------------------------
// Panels, chat, words
// ---------------------------------------------------------------------------

let sayTimer = 0;
function say(text, long = false) {
  $('says').textContent = text;
  $('says').hidden = false;
  clearTimeout(sayTimer);
  sayTimer = setTimeout(() => { $('says').hidden = true; }, long ? 7000 : 4000);
}

function openPanel(id, on) {
  if ($(id).hidden === !on) return;
  $(id).hidden = !on;
  $(`b-${id}`).setAttribute('aria-expanded', String(on));
  if (on) {
    openPanel(id === 'people' ? 'room' : 'people', false);
    if (id === 'people') {
      unread = 0;
      listPeople();
      $('chat').scrollTop = $('chat').scrollHeight;
    } else shareLink();
    labels();
  } else if ($(id).contains(document.activeElement)) $(`b-${id}`).focus();
}
for (const id of ['people', 'room']) {
  $(`b-${id}`).addEventListener('click', () => openPanel(id, $(id).hidden));
  $(id).querySelector('[data-close]').addEventListener('click', () => openPanel(id, false));
}

const icon = (b, name) => $(b).querySelector('use').setAttribute('href', `#i-${name}`);
const word = (b, text) => { $(b).querySelector('span').textContent = text; };

function labels() {
  if (!room) return;
  $('b-mic').setAttribute('aria-pressed', String(me.mic));
  icon('b-mic', me.mic ? 'mic' : 'mic-off');
  word('b-mic', holds() ? (me.mic ? 'Talking' : 'Hold') : me.mic ? 'Mute' : 'Talk');
  const up = room.hands.includes(me.id);
  $('b-hand').setAttribute('aria-pressed', String(up));
  word('b-hand', up ? 'Lower' : 'Hand');
  $('b-screen').hidden = !canShare();
  $('b-screen').setAttribute('aria-pressed', String(Boolean(share)));
  word('b-screen', share ? 'Stop' : 'Share');
  word('b-people', unread ? `${unread} new` : `People ${people.size + 1}`);
  const names = room.hands.map((id) => (id === me.id ? 'you' : people.get(id)?.name)).filter(Boolean);
  $('queue').hidden = !names.length;
  $('queue').textContent = `Hands up: ${names.slice(0, 4).join(', then ')}${names.length > 4 ? ` and ${names.length - 4} more` : ''}`;
  $('focus').hidden = !focusEnds;
  $('room-pin').textContent = `${room.pin.slice(0, 3)} ${room.pin.slice(3)}`;
  $('lock-row').hidden = room.host !== me.id;
  $('lock').checked = room.locked;
  $('ask-end').hidden = !room.question;
  $('focus-set').querySelector('[data-min="0"]').hidden = !focusEnds;
}

function clock(s) {
  return s < 1 ? '' : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
}

// Rows stay the same elements while the same people are here: a button must
// not be swapped under a finger.
const rows = new Map();
function listPeople(now = performance.now()) {
  if ($('people').hidden) return;
  const all = [me, ...people.values()];
  for (const [id, r] of rows) {
    if (all.some((p) => p.id === id)) continue;
    r.li.remove();
    rows.delete(id);
  }
  for (const p of all) {
    let r = rows.get(p.id);
    if (!r) {
      r = { dot: svg('path', { d: 'M4 0h10v14H0V4z' }), who: el('span', { className: 'who' }), time: el('time', { title: 'Time spoken' }), what: el('span', { className: 'what' }) };
      r.li = el('li', {}, svg('svg', { viewBox: '0 0 14 14', 'aria-hidden': 'true' }, r.dot), r.who, r.time, r.what);
      if (p !== me) {
        r.mute = el('button', { className: 'plain', type: 'button', textContent: 'Silence for me' });
        r.mute.addEventListener('click', () => {
          p.muted = !p.muted;
          listPeople();
        });
        r.out = el('button', { className: 'plain', type: 'button', textContent: 'Remove' });
        r.out.addEventListener('click', () => {
          if (r.sure) {
            link.send('remove', { id: p.id });
            return;
          }
          r.sure = true;
          setTimeout(() => { r.sure = false; listPeople(); }, 3000);
          listPeople();
        });
        r.acts = el('span', { className: 'acts', hidden: true }, r.mute, r.out);
        r.more = el('button', { className: 'plain', type: 'button', textContent: 'More' });
        r.more.setAttribute('aria-expanded', 'false');
        r.more.addEventListener('click', () => {
          r.acts.hidden = !r.acts.hidden;
          r.more.setAttribute('aria-expanded', String(!r.acts.hidden));
        });
        r.li.append(r.more, r.acts);
      }
      rows.set(p.id, r);
      $('list').append(r.li);
    }
    r.dot.setAttribute('fill', DYES[p.dye][1]);
    r.dot.setAttribute('stroke', '#e9e4d0');
    r.who.textContent = p.name + (p === me ? ' (you)' : '');
    r.time.textContent = clock(p.talked);
    r.more?.setAttribute('aria-label', `More about ${p.name}`);
    r.li.classList.toggle('talks', now - p.heard < 300);
    r.what.textContent = [p.away ? 'away' : '', p.task, p.id === room?.host ? 'host' : '', p.mic ? '' : 'muted'].filter(Boolean).join(', ');
    if (r.mute) {
      r.mute.textContent = p.muted ? 'Hear again' : 'Silence for me';
      r.out.hidden = room?.host !== me.id;
      r.out.textContent = r.sure ? 'Really remove?' : 'Remove';
    }
  }
}

function chatLine({ name, text }) {
  const c = $('chat');
  const end = c.scrollHeight - c.scrollTop - c.clientHeight < 60;
  c.append(el('li', {}, el('b', { textContent: name }), text));
  while (c.children.length > 200) c.firstChild.remove();
  if (end) c.scrollTop = c.scrollHeight;
}

$('say').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('say-text').value.trim();
  if (!text) return;
  if (!link.up) {
    say('Not connected: wait a moment and send it again.');
    return;
  }
  link.send('chat', { text });
  $('say-text').value = '';
});

// A page on this PC's localhost gives out the address others can open.
let origin = location.origin;
async function shareLink() {
  $('link').textContent = `${origin}/#${room.code}`;
  if (!/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) return;
  try {
    const [best] = await (await fetch('/origins')).json();
    if (best) origin = best;
  } catch { /* the address of this page then */ }
  if (room) $('link').textContent = `${origin}/#${room.code}`;
}
$('copy').addEventListener('click', async () => {
  await shareLink();
  const url = $('link').textContent;
  if (phone && navigator.share) {
    navigator.share({ url }).catch(() => {});
    return;
  }
  try {
    await navigator.clipboard.writeText(url);
    $('copy').textContent = 'Copied';
    setTimeout(() => { $('copy').textContent = 'Copy the link'; }, 2000);
  } catch {
    getSelection().selectAllChildren($('link'));
    say('Copy the selected link.');
  }
});

$('task-form').addEventListener('submit', (e) => { e.preventDefault(); $('task').blur(); });
$('task').addEventListener('change', () => {
  me.task = $('task').value.trim();
  publish();
});
$('ask').addEventListener('submit', (e) => {
  e.preventDefault();
  link.send('question', { text: $('ask-text').value, no: $('ask-no').value, yes: $('ask-yes').value });
  $('ask-text').value = '';
  openPanel('room', false);
});
$('ask-end').addEventListener('click', () => link.send('question', { text: '' }));
$('focus-set').addEventListener('click', (e) => {
  const min = e.target.dataset?.min;
  if (min !== undefined) link.send('focus', { minutes: Number(min) });
});
$('lock').addEventListener('change', () => link.send('lock', { on: $('lock').checked }));
$('leave').addEventListener('click', () => { link.leave(); toEntrance('You left the room.'); });
addEventListener('hashchange', () => { if (!room) askWhat(); });

// For the console and browser_test.js.
globalThis.im2 = { scene, link, voice, me, people, boards };

wayIn();
requestAnimationFrame(frame);
