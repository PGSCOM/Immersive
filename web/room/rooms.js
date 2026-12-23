'use strict';
// The rooms: who is in each one and what passes between them. The server
// relays; it does not record. Message list: docs/PROTOCOL.md, "Web rooms".

const crypto = require('crypto');

const MAX_PEOPLE = 16;
const MAX_ROOMS = 50;
const MAX_MESSAGE = 1024 * 1024;     // a screen frame is the largest thing sent
const MAX_TEXT = 256 * 1024;         // a whiteboard batch
const RESUME_MS = 120000;            // a locked phone keeps its seat this long
const PING_MS = 10000;
const CHAT_KEPT = 50;
const FRAME_ACK_MS = 4000;
// Past this much unsent, live things (voice, poses) are dropped, not queued:
// late speech is worse than missing speech.
const LIVE_BACKLOG = 48 * 1024;
const DEAD_BACKLOG = 8 * 1024 * 1024;

const VOICE = 1;
const POSE = 2;
const FRAME = 3;
const POSE_BYTES = 88;               // 22 floats, participant.gd::pack_pose()
const VOICE_BYTES = 2048;

// Two arcs facing the centre, open to the north where the screen hangs.
// [x, z, yaw]; north is -z, as in Godot.
const SEATS = [[3.2, [0, 35, -35, 70, -70, 105, -105]], [5.2, [18, -18, 0, 40, -40, 62, -62, 84, -84]]]
  .flatMap(([r, angles]) => angles.map((deg) => {
    const a = deg * Math.PI / 180;
    return [r * Math.sin(a), r * Math.cos(a), a].map((v) => Math.round(v * 1000) / 1000);
  }));

const token = (bytes) => crypto.randomBytes(bytes).toString('base64url');
const line = (v, max) => String(v ?? '').replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, ' ').trim().slice(0, max);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

const rooms = new Map();             // code -> Room
const wrongPins = new Map();         // address -> { n, until }

function newPin() {
  let pin;
  do pin = String(crypto.randomInt(100000, 1000000));
  while ([...rooms.values()].some((r) => r.pin === pin));
  return pin;
}

class Room {
  constructor() {
    this.people = new Map();         // id -> person
    this.nextId = 1;
    this.hands = [];                 // ids, first come first
    this.question = null;            // { text, no, yes }
    this.focusUntil = 0;
    this.chat = [];
    this.locked = false;
    this.newLink();
  }

  newLink() {
    rooms.delete(this.code);
    this.code = token(9);
    this.pin = newPin();
    rooms.set(this.code, this);
  }

  // The one who may lock and remove: whoever has been here longest.
  get host() {
    let first = null;
    for (const p of this.people.values()) {
      if (p.ws) return p;
      first ??= p;
    }
    return first;
  }

  tell(msg, except) {
    const text = JSON.stringify(msg);
    for (const p of this.people.values()) if (p !== except && p.ws) p.ws.send(text);
  }

  settings() {
    return { t: 'room', code: this.code, pin: this.pin, host: this.host?.id ?? 0, locked: this.locked,
      hands: this.hands, question: this.question, focus: Math.max(0, this.focusUntil - Date.now()) };
  }

  remove(p) {
    clearTimeout(p.goneTimer);
    this.people.delete(p.id);
    this.hands = this.hands.filter((id) => id !== p.id);
    if (this.people.size === 0) {
      rooms.delete(this.code);
      return;
    }
    this.tell({ t: 'left', id: p.id });
    this.tell(this.settings());
  }
}

function refuse(ws, why) {
  ws.send(JSON.stringify({ t: 'no', why }));
  ws.close(4000, 'refused');
}

// Which room this join is for: a new one, a link's code, or a PIN (headsets).
function find(msg, address) {
  if (msg.create === true) return rooms.size < MAX_ROOMS ? new Room() : 'This server is full.';
  if (msg.pin === undefined) {
    return rooms.get(String(msg.code)) || 'This room is closed, or its link has changed. Ask for a new one.';
  }
  const now = Date.now();
  for (const [a, w] of wrongPins) if (w.until < now) wrongPins.delete(a);
  const tries = wrongPins.get(address) || { n: 0, until: now + 60000 };
  if (tries.n >= 5) return 'Too many wrong PINs. Wait a minute, then try again.';
  const pin = String(msg.pin);
  const room = [...rooms.values()].find((r) => r.pin === pin);
  if (room) return room;
  tries.n += 1;
  wrongPins.set(address, tries);
  return 'Wrong PIN.';
}

function publicProfile(p) {
  return { ...p.profile, name: p.name };
}

// A new connection. `address`: who to count wrong PINs against.
function connect(ws, address) {
  let me = null;
  let room = null;
  let alive = true;
  const bucket = { n: 600, bytes: 8e6, at: Date.now() };
  const hello = setTimeout(() => ws.close(4001, 'no join'), 10000);
  const heart = setInterval(() => {
    if (!alive || ws.backlog > DEAD_BACKLOG) {
      ws.socket.destroy();
      return;
    }
    alive = false;
    ws.ping();
  }, PING_MS);

  // 200 messages and 4 MB a second, with room for a burst after a stall.
  function flooding(size) {
    const now = Date.now();
    const s = (now - bucket.at) / 1000;
    bucket.at = now;
    bucket.n = Math.min(600, bucket.n + s * 200) - 1;
    bucket.bytes = Math.min(8e6, bucket.bytes + s * 4e6) - size;
    return bucket.n < 0 || bucket.bytes < 0;
  }

  function join(msg) {
    const found = find(msg, address);
    if (typeof found === 'string') return refuse(ws, found);
    room = found;
    // Back after a dropped connection: the same person, in the same place.
    me = [...room.people.values()].find((p) => p.key === msg.key) || null;
    const back = me !== null;
    if (back) {
      clearTimeout(me.goneTimer);
      const old = me.ws;
      me.ws = ws;
      if (old) old.close(4002, 'joined elsewhere');
    } else {
      if (room.locked) return refuse(ws, 'This room is locked.');
      if (room.people.size >= MAX_PEOPLE) return refuse(ws, 'This room is full.');
      const taken = new Set([...room.people.values()].map((p) => p.seat));
      me = { id: room.nextId, key: token(12), seat: SEATS.findIndex((_, i) => !taken.has(i)), ws,
        profile: {}, pose: null, frames: new Map(), waiting: new Map(), sent: new Map(), goneTimer: null };
      room.nextId += 1;
      room.people.set(me.id, me);
    }
    me.name = line(msg.name, 32) || `Guest ${me.id}`;
    if (isObject(msg.profile)) me.profile = msg.profile;
    clearTimeout(hello);
    ws.send(JSON.stringify({ ...room.settings(), t: 'in', id: me.id, key: me.key, seat: SEATS[me.seat],
      chat: room.chat, people: [...room.people.values()].filter((p) => p !== me).map((p) => ({
        id: p.id, seat: SEATS[p.seat], away: !p.ws, profile: publicProfile(p) })) }));
    room.tell({ t: 'joined', id: me.id, seat: SEATS[me.seat], back, profile: publicProfile(me) }, me);
    room.tell(room.settings());
    me.waiting.clear();
    me.sent.clear();
    for (const p of room.people.values()) {
      if (p === me) continue;
      if (p.pose) ws.send(p.pose);
      for (const f of p.frames.values()) offerFrame(me, p, f);
    }
  }

  // One screen frame at a time per viewer: the next goes when they have shown
  // this one, and by then it is the newest, so a slow phone sees fewer, not older.
  function offerFrame(viewer, from, frame) {
    const at = viewer.sent.get(from.id);
    if (at && Date.now() - at < FRAME_ACK_MS) {
      viewer.waiting.set(from.id, frame);
      return;
    }
    viewer.sent.set(from.id, Date.now());
    viewer.waiting.delete(from.id);
    viewer.ws.send(frame);
  }

  function onBinary(data) {
    if (data.length < 3) return;
    data.writeUInt16LE(me.id, 1); // who it is from is ours to say
    const type = data[0];
    if (type === FRAME) {
      // [3, id, screen u8, w u16, h u16, JPEG]
      if (data.length < 12 || data[3] > 3 || data[8] !== 0xff || data[9] !== 0xd8) return;
      me.frames.set(data[3], data);
      for (const p of room.people.values()) if (p !== me && p.ws) offerFrame(p, me, data);
      return;
    }
    if (type === POSE) {
      if (data.length !== 3 + POSE_BYTES) return;
      me.pose = data;
    } else if (type !== VOICE || data.length > 3 + VOICE_BYTES || data.length % 2 === 0) {
      return;
    }
    for (const p of room.people.values()) {
      if (p !== me && p.ws && p.ws.backlog < LIVE_BACKLOG) p.ws.send(data);
    }
  }

  // To some people only (`to`: ids), or everyone else.
  function pass(msg, to) {
    const text = JSON.stringify({ ...msg, from: me.id });
    const ids = Array.isArray(to) ? to.slice(0, MAX_PEOPLE) : [...room.people.keys()];
    for (const id of new Set(ids)) {
      const p = room.people.get(id);
      if (p && p !== me && p.ws) p.ws.send(text);
    }
  }

  const handlers = {
    profile(m) {
      if (!isObject(m.p)) return;
      const p = m.p;
      if (Array.isArray(m.to)) {
        pass({ t: 'profile', p: { ...p, name: me.name } }, m.to);
        return;
      }
      me.name = line(p.name, 32) || me.name;
      me.profile = p;
      const shown = new Set((Array.isArray(p.screens) ? p.screens : []).map((s) => s?.id));
      for (const id of me.frames.keys()) if (!shown.has(id)) me.frames.delete(id);
      pass({ t: 'profile', p: publicProfile(me) });
    },
    ink(m) { if (Array.isArray(m.inked)) pass({ t: 'ink', inked: m.inked }, m.to); },
    board(m) { if (Array.isArray(m.inked)) pass({ t: 'board', inked: m.inked, first: m.first === true }, m.to); },
    draw(m) { if (Array.isArray(m.ops) && Array.isArray(m.to)) pass({ t: 'draw', ops: m.ops }, m.to); },
    chat(m) {
      const text = line(m.text, 500);
      if (!text) return;
      const said = { id: me.id, name: me.name, text, at: Date.now() };
      room.chat = [...room.chat, said].slice(-CHAT_KEPT);
      room.tell({ t: 'chat', ...said });
    },
    hand(m) {
      const up = m.up === true;
      if (up === room.hands.includes(me.id)) return;
      room.hands = up ? [...room.hands, me.id] : room.hands.filter((id) => id !== me.id);
      room.tell(room.settings());
    },
    question(m) {
      const text = line(m.text, 140);
      room.question = text ? { text, no: line(m.no, 24) || 'No', yes: line(m.yes, 24) || 'Yes' } : null;
      room.tell(room.settings());
    },
    focus(m) {
      const minutes = Number(m.minutes);
      room.focusUntil = minutes > 0 ? Date.now() + Math.min(minutes, 180) * 60000 : 0;
      room.tell(room.settings());
    },
    lock(m) {
      if (room.host !== me) return;
      room.locked = m.on === true;
      room.tell(room.settings());
    },
    // Out, and the link they know stops working.
    remove(m) {
      const p = room.people.get(m.id);
      if (room.host !== me || !p || p === me) return;
      const { ws: theirs } = p;
      p.ws = null;
      room.newLink();
      room.remove(p);
      if (theirs) refuse(theirs, 'You were removed from this room.');
    },
    ack(m) {
      me.sent.delete(m.id);
      const next = me.waiting.get(m.id);
      const from = room.people.get(m.id);
      if (next && from) offerFrame(me, from, next);
    },
    leave() {
      const gone = me;
      gone.ws = null;
      room.remove(gone);
      ws.close();
    },
  };

  ws.on('pong', () => { alive = true; });
  ws.on('message', (data) => {
    alive = true;
    if (flooding(data.length)) return ws.close(4003, 'too much');
    // Whoever was removed, or came back on another connection, is not heard here.
    if (me && me.ws !== ws) return undefined;
    if (typeof data !== 'string') return me ? onBinary(data) : undefined;
    if (data.length > MAX_TEXT) return ws.close(1009, 'too big');
    let msg;
    try {
      msg = JSON.parse(data);
    } catch (_) {
      return undefined;
    }
    if (!isObject(msg)) return undefined;
    if (!me) return msg.t === 'join' ? join(msg) : undefined;
    if (Object.hasOwn(handlers, msg.t)) handlers[msg.t](msg);
    return undefined;
  });
  ws.on('close', () => {
    clearTimeout(hello);
    clearInterval(heart);
    if (!me || me.ws !== ws) return;
    const gone = me;
    gone.ws = null;
    room.tell({ t: 'away', id: gone.id });
    room.tell(room.settings());
    gone.goneTimer = setTimeout(() => room.remove(gone), RESUME_MS);
    gone.goneTimer.unref();
  });
}

// For LAN discovery: what a headset lists.
function listing() {
  return [...rooms.values()].filter((r) => !r.locked).map((r) => ({ name: r.host?.name || 'Room', people: r.people.size }));
}

module.exports = { connect, listing, MAX_MESSAGE, SEATS, rooms };
