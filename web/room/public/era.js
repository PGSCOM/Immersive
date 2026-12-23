// The place and the people, as triangles: an old threshing floor on a hilltop
// at evening. Shared by the browser (scene.js) and the headset (../era-glb.js
// writes it to a .glb for Godot). Metres, y up, north is -z, floor at y = 0.

export const FLOOR_R = 9;
export const DYES = [
  ['Madder', '#8c4a3a'], ['Weld', '#b08d3e'], ['Woad', '#3f6274'], ['Walnut', '#5a4433'],
  ['Lichen', '#7c8a5a'], ['Iron', '#3b4240'], ['Chalk', '#cfc8b0'], ['Clay', '#b0785a']];
export const HATS = ['Straw hat', 'Beret', 'Scarf', 'Flat cap', 'Hood', 'Bun'];
// What each hat is made of; null: the cloak's own cloth.
export const HAT_TINTS = ['#c9ae78', '#3b4240', '#a5614c', '#6d5844', null, '#43342a'];
export const SHADOW = '#3d4235';
export const CLOTH = '#cfc8b0';

// The low sun stands in the west: a shadow runs east and a little north,
// this many metres per metre of height.
export const SUN_RUN = [1.5, -0.38];

export const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
export const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

// The same place every time, on every device.
function seeded(seed) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// Flat-shaded triangles: 9 numbers a corner (position, normal, colour).
class Mesh {
  constructor() { this.v = []; }

  // `inside`: a point the face looks away from; none = the face looks up.
  tri(a, b, c, col, inside) {
    const u = b.map((v, i) => v - a[i]);
    const w = c.map((v, i) => v - a[i]);
    let n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const len = Math.hypot(...n);
    if (len < 1e-9) return;
    n = n.map((v) => v / len);
    const out = inside ? n[0] * (a[0] - inside[0]) + n[1] * (a[1] - inside[1]) + n[2] * (a[2] - inside[2]) : n[1];
    if (out < 0) {
      n = n.map((v) => -v);
      [b, c] = [c, b];
    }
    for (const p of [a, b, c]) this.v.push(...p, ...n, ...col);
  }

  quad(a, b, c, d, col, inside) {
    this.tri(a, b, c, col, inside);
    this.tri(a, c, d, col, inside);
  }

  // Rings of [radius, y] around the axis at (x, z).
  lathe(profile, sides, col, { x = 0, z = 0, lean = [0, 0] } = {}) {
    const at = ([r, y], i) => {
      const a = i / sides * Math.PI * 2;
      return [x + lean[0] * y + r * Math.cos(a), y, z + lean[1] * y + r * Math.sin(a)];
    };
    for (let k = 0; k + 1 < profile.length; k++) {
      const mid = (profile[k][1] + profile[k + 1][1]) / 2;
      // A brim's top looks up and its underside down: away from the ring's middle.
      const inR = Math.min(profile[k][0], profile[k + 1][0]) * 0.5;
      for (let i = 0; i < sides; i++) {
        const a = (i + 0.5) / sides * Math.PI * 2;
        const flat = Math.abs(profile[k][1] - profile[k + 1][1]) < 0.012;
        const inside = flat ? [x + inR * Math.cos(a), mid + (profile[k][0] < profile[k + 1][0] ? 1 : -1), z + inR * Math.sin(a)]
          : [x + lean[0] * mid, mid, z + lean[1] * mid];
        this.quad(at(profile[k], i), at(profile[k], i + 1), at(profile[k + 1], i + 1), at(profile[k + 1], i), col, inside);
      }
    }
  }

  // A box by its centre, size and heading.
  box(cx, cy, cz, sx, sy, sz, yaw, col) {
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    const p = (i, j, k) => {
      const lx = i * sx / 2;
      const lz = k * sz / 2;
      return [cx + lx * c + lz * s, cy + j * sy / 2, cz - lx * s + lz * c];
    };
    const o = [cx, cy, cz];
    for (const d of [-1, 1]) {
      this.quad(p(d, -1, -1), p(d, 1, -1), p(d, 1, 1), p(d, -1, 1), col, o);
      this.quad(p(-1, d, -1), p(1, d, -1), p(1, d, 1), p(-1, d, 1), col, o);
      this.quad(p(-1, -1, d), p(1, -1, d), p(1, 1, d), p(-1, 1, d), col, o);
    }
  }

  // A tapering branch from a to b.
  limb(a, b, ra, rb, sides, col) {
    const d = b.map((v, i) => v - a[i]);
    const len = Math.hypot(...d);
    const t = d.map((v) => v / len);
    const up = Math.abs(t[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    let u = [t[1] * up[2] - t[2] * up[1], t[2] * up[0] - t[0] * up[2], t[0] * up[1] - t[1] * up[0]];
    const ul = Math.hypot(...u);
    u = u.map((v) => v / ul);
    const w = [t[1] * u[2] - t[2] * u[1], t[2] * u[0] - t[0] * u[2], t[0] * u[1] - t[1] * u[0]];
    const ring = (o, r, i) => {
      const an = i / sides * Math.PI * 2;
      return o.map((v, k) => v + r * (Math.cos(an) * u[k] + Math.sin(an) * w[k]));
    };
    const mid = a.map((v, i) => (v + b[i]) / 2);
    for (let i = 0; i < sides; i++) this.quad(ring(a, ra, i), ring(a, ra, i + 1), ring(b, rb, i + 1), ring(b, rb, i), col, mid);
  }

  // The shadow of everything from corner `from` on, laid on the ground.
  cast(from) {
    const col = rgb(SHADOW);
    const n = this.v.length;
    for (let i = from; i < n; i += 27) {
      const p = [0, 9, 18].map((o) => {
        const y = Math.max(this.v[i + o + 1], 0);
        return [this.v[i + o] + SUN_RUN[0] * y, 0.012, this.v[i + o + 2] + SUN_RUN[1] * y];
      });
      this.tri(p[0], p[1], p[2], col);
    }
  }

  done() { return new Float32Array(this.v); }
}

export function place() {
  const m = new Mesh();
  const rnd = seeded(7);
  const polar = (r, a, y = 0) => [r * Math.cos(a), y, r * Math.sin(a)];
  const stones = ['#8b8468', '#7f795f', '#979073'].map(rgb);
  const joint = rgb('#6a664f');

  // Bedding under the stones, then rings of flags round the centre stone.
  for (let i = 0; i < 48; i++) {
    m.tri([0, -0.03, 0], polar(9.6, i / 48 * Math.PI * 2, -0.03), polar(9.6, (i + 1) / 48 * Math.PI * 2, -0.03), joint);
  }
  for (let i = 0; i < 12; i++) {
    m.tri([0, 0, 0], polar(0.6, i / 12 * Math.PI * 2), polar(0.6, (i + 1) / 12 * Math.PI * 2), rgb('#a39b7c'));
  }
  const edges = [0.64, 1.45, 2.3, 3.2, 4.15, 5.15, 6.2, 7.3, 8.2, 9.0];
  for (let k = 0; k + 1 < edges.length; k++) {
    const r0 = edges[k] + 0.025;
    const r1 = edges[k + 1] - 0.025;
    const n = Math.round(Math.PI * (r0 + r1) / (0.95 + 0.12 * k));
    const turn = rnd() * 6;
    const cuts = Array.from({ length: n }, (_, i) => turn + (i + (rnd() - 0.5) * 0.34) / n * Math.PI * 2);
    for (let i = 0; i < n; i++) {
      const gap = 0.025 / r1;
      const a0 = cuts[i] + gap;
      const a1 = (i + 1 < n ? cuts[i + 1] : cuts[0] + Math.PI * 2) - gap;
      const col = mix(stones[Math.floor(rnd() * 3)], joint, rnd() * 0.22);
      const parts = Math.max(1, Math.round((a1 - a0) * r1 / 0.5));
      for (let j = 0; j < parts; j++) {
        const b0 = a0 + (a1 - a0) * j / parts;
        const b1 = a0 + (a1 - a0) * (j + 1) / parts;
        m.quad(polar(r0, b0), polar(r1, b0), polar(r1, b1), polar(r0, b1), col);
      }
    }
  }

  // Grass: level round the floor, falling away and breaking into slopes.
  const green = ['#85835a', '#7a7b53', '#8f8b60'].map(rgb);
  const far = rgb('#66735a');
  const radii = [9.55, 12, 16, 21, 28, 40, 62];
  const around = 44;
  const lift = radii.map((r) => Array.from({ length: around }, () => (r < 17 ? -0.01 : -(r - 16) * 0.16 + (rnd() - 0.5) * r * 0.05)));
  for (let k = 0; k + 1 < radii.length; k++) {
    for (let i = 0; i < around; i++) {
      const p = (kk, ii) => polar(radii[kk], (ii % around + kk * 0.5) / around * Math.PI * 2, lift[kk][ii % around]);
      const col = () => mix(green[Math.floor(rnd() * 3)], far, k / radii.length);
      m.tri(p(k, i), p(k + 1, i), p(k, i + 1), col());
      m.tri(p(k, i + 1), p(k + 1, i), p(k + 1, i + 1), col());
    }
  }

  // Three ranges of hills, each paler than the one in front.
  for (const [r, low, high, hex] of [[80, 3, 9, '#3f5148'], [140, 9, 20, '#5e7164'], [220, 20, 36, '#82907b']]) {
    const n = 56;
    const phase = rnd() * 9;
    const top = Array.from({ length: n }, (_, i) => {
      const a = i / n * Math.PI * 2;
      const wave = 0.5 + 0.28 * Math.sin(a * 3 + phase) + 0.2 * Math.sin(a * 7 + phase * 2) + (rnd() - 0.5) * 0.18;
      return low + (high - low) * wave;
    });
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const a = i / n * Math.PI * 2;
      const b = (i + 1) / n * Math.PI * 2;
      m.quad(polar(r, a, -26), polar(r, b, -26), polar(r * 1.12, b, top[j]), polar(r * 1.12, a, top[i]),
        mix(rgb(hex), rgb('#82907b'), rnd() * 0.12), [0, -400, 0]);
    }
  }

  // The rim: a low dry-stone wall, open to the south where the path comes in.
  let from = m.v.length;
  const blocks = 58;
  for (let i = 0; i < blocks; i++) {
    const a = (i + 0.5) / blocks * Math.PI * 2;
    if (Math.abs(a - Math.PI / 2) < 1.6 / 9.25) continue;
    const h = 0.4 + rnd() * 0.1;
    m.box(9.28 * Math.cos(a), h / 2 - 0.02, 9.28 * Math.sin(a), 0.5, h, 0.94, -a + (rnd() - 0.5) * 0.06,
      mix(stones[Math.floor(rnd() * 3)], joint, rnd() * 0.35));
  }
  // The path.
  for (let i = 0; i < 9; i++) {
    const x = (rnd() - 0.5) * 0.7;
    const z = 9.9 + i * 0.8;
    const w = 0.45 + rnd() * 0.3;
    m.quad([x - w, 0.004, z - 0.32], [x + w, 0.004, z - 0.3], [x + w * 0.9, 0.004, z + 0.32], [x - w * 0.9, 0.004, z + 0.3], stones[i % 3]);
  }

  // The poles the cloth hangs from, with its crossbar.
  const wood = rgb('#5a4433');
  for (const x of [-3.42, 3.42]) m.limb([x, -0.1, -8.66], [x, 5.2, -8.66], 0.075, 0.06, 7, wood);
  m.limb([-3.7, 4.82, -8.66], [3.7, 4.82, -8.66], 0.045, 0.045, 6, wood);

  // The stone hut, north-west.
  const hut = [-12.6, -9.4];
  const wall = rgb('#8d866b');
  m.box(hut[0], 0.95, hut[1], 4, 1.9, 3, 0.35, wall);
  const c = Math.cos(0.35);
  const s = Math.sin(0.35);
  const h = (x, y, z) => [hut[0] + x * c + z * s, y, hut[1] - x * s + z * c];
  const mid = h(0, 1.9, 0);
  const tile = rgb('#7a5a47');
  m.quad(h(-2.2, 1.8, 1.75), h(2.2, 1.8, 1.75), h(2.2, 2.75, 0), h(-2.2, 2.75, 0), tile, mid);
  m.quad(h(-2.2, 1.8, -1.75), h(2.2, 1.8, -1.75), h(2.2, 2.75, 0), h(-2.2, 2.75, 0), mix(tile, joint, 0.3), mid);
  for (const x of [-2, 2]) m.tri(h(x, 1.9, -1.5), h(x, 1.9, 1.5), h(x, 2.68, 0), wall, mid);
  m.quad(h(0.2, 0, 1.52), h(1.05, 0, 1.52), h(1.05, 1.55, 1.52), h(0.2, 1.55, 1.52), rgb('#33372f'), mid);

  // A bare almond tree, north-east.
  const bark = rgb('#4b4236');
  const grow = (a, dir, len, r, depth) => {
    const b = a.map((v, i) => v + dir[i] * len);
    m.limb(a, b, r, r * 0.68, depth > 2 ? 6 : 4, bark);
    if (depth === 0) return;
    const n = depth > 2 ? 3 : 2;
    const spin = rnd() * 6.28;
    for (let i = 0; i < n; i++) {
      const an = spin + (i + rnd() * 0.5) / n * 6.28;
      const d = [dir[0] * 0.75 + Math.cos(an) * 0.62, dir[1] * 0.75 + 0.18, dir[2] * 0.75 + Math.sin(an) * 0.62];
      const l = Math.hypot(...d);
      grow(b, d.map((v) => v / l), len * (0.66 + rnd() * 0.16), r * 0.66, depth - 1);
    }
  };
  grow([12, -0.1, -5.5], [0.08, 0.99, 0.06], 1.35, 0.17, 5);
  m.cast(from);
  return m.done();
}

// A person, in parts: cloak and hats stand on the floor under a head at
// HEAD_Y; the head and the hats are drawn round the head's own centre.
export const HEAD_Y = 1.55;

export function people() {
  const grey = [1, 1, 1];
  const part = (build) => {
    const m = new Mesh();
    build(m);
    return m.done();
  };
  const dark = rgb('#1d241f');
  const hats = [
    // Straw hat
    (m) => m.lathe([[0.265, 0.035], [0.15, 0.062], [0.13, 0.16], [0.07, 0.185], [0, 0.187]], 12, grey),
    // Beret, over one ear
    (m) => m.lathe([[0.125, 0.05], [0.178, 0.09], [0.15, 0.14], [0.03, 0.155], [0.012, 0.19], [0, 0.19]], 12, grey, { lean: [0.22, 0] }),
    // Scarf: over the crown, knotted behind
    (m) => {
      m.lathe([[0.131, -0.005], [0.138, 0.06], [0.1, 0.13], [0, 0.15]], 10, grey);
      m.limb([0, -0.02, 0.125], [0.03, -0.2, 0.2], 0.05, 0.015, 5, grey);
      m.limb([0, -0.02, 0.125], [-0.04, -0.16, 0.19], 0.045, 0.012, 5, grey);
    },
    // Flat cap: its peak forward
    (m) => {
      m.lathe([[0.132, 0.045], [0.15, 0.08], [0.125, 0.125], [0, 0.145]], 12, grey, { lean: [0, -0.15] });
      m.box(0, 0.052, -0.155, 0.17, 0.018, 0.1, 0, [0.82, 0.82, 0.82]);
    },
    // Hood: open at the face
    (m) => {
      const ring = [[0.17, -0.16], [0.16, 0.02], [0.115, 0.13], [0.02, 0.21]];
      for (let k = 0; k < 3; k++) {
        for (let i = 0; i < 12; i++) {
          const at = ([r, y], j) => {
            const a = Math.PI * (-0.27 + 1.54 * j / 12);
            return [r * Math.cos(a), y, r * Math.sin(a) + (k === 2 && y > 0.2 ? 0.05 : 0.02)];
          };
          m.quad(at(ring[k], i), at(ring[k], i + 1), at(ring[k + 1], i + 1), at(ring[k + 1], i), grey, [0, 0, 0]);
        }
      }
    },
    // Hair up in a bun
    (m) => {
      m.lathe([[0.128, 0.03], [0.13, 0.075], [0.088, 0.128], [0, 0.142]], 10, grey);
      m.lathe([[0, 0.12], [0.055, 0.14], [0.062, 0.18], [0.035, 0.215], [0, 0.222]], 8, grey, { z: 0.035 });
    },
  ];
  return {
    cloak: part((m) => m.lathe([[0.38, 0.1], [0.33, 0.5], [0.27, 1.05], [0.22, 1.28], [0.075, 1.4], [0.06, 1.46]], 12, grey)),
    head: part((m) => {
      m.lathe([[0, -0.13], [0.07, -0.112], [0.112, -0.045], [0.12, 0.03], [0.092, 0.095], [0, 0.125]], 9, grey);
      const tip = [0, -0.022, -0.152];
      m.tri([-0.02, -0.035, -0.105], [0.02, -0.035, -0.105], tip, [0.9, 0.88, 0.86], [0, 0, 0]);
      m.tri([-0.02, -0.035, -0.105], [0, 0.03, -0.11], tip, [0.95, 0.94, 0.92], [0.05, 0, 0]);
      m.tri([0.02, -0.035, -0.105], [0, 0.03, -0.11], tip, [0.95, 0.94, 0.92], [-0.05, 0, 0]);
      for (const x of [-0.045, 0.045]) m.box(x, 0.022, -0.107, 0.018, 0.026, 0.012, -x * 6, dark);
    }),
    hand: part((m) => m.lathe([[0, -0.055], [0.035, -0.035], [0.042, 0.01], [0.022, 0.05], [0, 0.058]], 8, grey)),
    hats: hats.map(part),
  };
}

// A person's shadow, seen flat: [along 0..1, half width]. It runs as long as
// they are heard, and never wider.
export const SHADOW_SHAPE = [[0, 0.34], [0.08, 0.38], [0.6, 0.26], [0.74, 0.2], [0.8, 0.075], [0.83, 0.12], [0.91, 0.14], [0.97, 0.09], [1, 0]];
