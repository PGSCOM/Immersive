// The whiteboard, as client/project/scripts/whiteboard.gd keeps it: strokes by
// author, undo takes back the author's own last stroke or clear. The two must
// stay in step, or a headset and a browser end up with different boards.

const W = 1600;
const H = 1040;
const MAX_POINTS = 5000;
export const SLATE = '#0b0a09';
export const INKS = [['Bone', '#ece6dc'], ['Clay', '#e39a7f'], ['Sage', '#a9bf9c'], ['Ochre', '#d6b36e']];
export const ERASER = 56;

const num = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const at = (x, y) => [clamp(x, -100, W + 100), clamp(y, -100, H + 100)];

export class Board {
  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = W;
    this.canvas.height = H;
    this.g = this.canvas.getContext('2d');
    this.reset();
  }

  reset() {
    this.items = [];         // { author, colour, width, points, hidden } or { author, cleared }
    this.now = new Map();    // author -> the stroke they are drawing
    this.redraw();
  }

  apply(op, author) {
    if (!Array.isArray(op)) return false;
    if (op[0] === 'b' && op.length === 5 && typeof op[1] === 'string' && op.slice(2).every(num)) {
      const [x, y] = at(op[3], op[4]);
      const colour = `#${op[1].replace('#', '')}`;
      const s = { author, colour: /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(colour) ? colour : INKS[0][1],
        width: clamp(op[2], 1, ERASER), points: [[x, y]], hidden: false };
      this.items.push(s);
      this.now.set(author, s);
      this.line(s, 0);
      return true;
    }
    if (op[0] === 'p' && op.length === 3 && op.slice(1).every(num)) {
      const s = this.now.get(author);
      if (!s || s.points.length >= MAX_POINTS) return false;
      s.points.push(at(op[1], op[2]));
      this.line(s, s.points.length - 2);
      return true;
    }
    if (op[0] === 'u') {
      this.now.delete(author);
      const i = this.items.findLastIndex((s) => s.author === author);
      if (i >= 0) {
        const [last] = this.items.splice(i, 1);
        for (const s of last.cleared ?? []) s.hidden = false;
        this.redraw();
      }
      return true;
    }
    if (op[0] === 'c') {
      this.now.clear();
      const shown = this.items.filter((s) => s.points && !s.hidden);
      if (shown.length) {
        for (const s of shown) s.hidden = true;
        // Only the last clear can be taken back.
        this.items = [...shown, { author, cleared: shown }];
        this.redraw();
      }
      return true;
    }
    return false;
  }

  // The [author, op] pairs that rebuild it on an empty board.
  snapshot() {
    const out = [];
    for (const s of this.items) {
      if (s.cleared) out.push([s.author, ['c']]);
      else s.points.forEach(([x, y], i) => out.push([s.author, i ? ['p', x, y] : ['b', s.colour.slice(1), s.width, x, y]]));
    }
    return out;
  }

  line(s, from) {
    const { g } = this;
    g.strokeStyle = s.colour;
    g.lineWidth = s.width;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.beginPath();
    g.moveTo(...s.points[from]);
    if (s.points.length === 1) g.lineTo(s.points[0][0] + 0.5, s.points[0][1]);
    for (let i = from + 1; i < s.points.length; i++) g.lineTo(...s.points[i]);
    g.stroke();
    this.dirty = true;
  }

  redraw() {
    this.g.fillStyle = SLATE;
    this.g.fillRect(0, 0, W, H);
    for (const s of this.items) if (s.points && !s.hidden) this.line(s, 0);
    this.dirty = true;
  }
}
