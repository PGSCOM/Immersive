// Draws the place, the people and what hangs in it. WebGL 2, no library.

import { place, people, rgb, mix, DYES, HAT_TINTS, SHADOW, SHADOW_SHAPE, SUN_RUN, CLOTH, HEAD_Y, FLOOR_R } from './era.js';

const FOG = rgb('#a3a486');
const SUN = (() => {
  const v = [-SUN_RUN[0], 1, -SUN_RUN[1]];
  const l = Math.hypot(...v);
  return v.map((x) => x / l);
})();
const INK = '#1d241f';
const PAPER = '#f1ecdb';
const OCHRE = '#c2a45a';

const SOLID_VS = `#version 300 es
in vec3 a_pos; in vec3 a_nrm; in vec3 a_col;
uniform mat4 u_vp, u_model; uniform vec3 u_tint;
out vec3 v_w, v_n, v_c;
void main() {
  vec4 w = u_model * vec4(a_pos, 1.0);
  v_w = w.xyz; v_n = mat3(u_model) * a_nrm; v_c = a_col * u_tint;
  gl_Position = u_vp * w;
}`;
// A little noise keeps the long gradients from banding.
const NOISE = `float noise(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }`;
const SOLID_FS = `#version 300 es
precision highp float;
in vec3 v_w, v_n, v_c; uniform vec3 u_eye, u_sun, u_fog; uniform float u_lit; out vec4 o;
${NOISE}
void main() {
  vec3 n = normalize(v_n);
  if (dot(n, u_eye - v_w) < 0.0) n = -n;
  vec3 sky = mix(vec3(0.45, 0.43, 0.35), vec3(0.60, 0.67, 0.66), n.y * 0.5 + 0.5);
  vec3 light = sky * 0.92 + vec3(0.94, 0.81, 0.58) * max(dot(n, u_sun), 0.0) * 0.82;
  vec3 c = mix(v_c, v_c * light, u_lit);
  c = mix(c, u_fog, smoothstep(45.0, 250.0, distance(v_w, u_eye)) * 0.72);
  o = vec4(c + (noise(gl_FragCoord.xy) - 0.5) / 160.0, 1.0);
}`;
const SKY_VS = `#version 300 es
uniform mat4 u_inv; out vec3 v_d;
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  vec4 w = u_inv * vec4(p, 1.0, 1.0);
  v_d = w.xyz / w.w; gl_Position = vec4(p, 1.0, 1.0);
}`;
const SKY_FS = `#version 300 es
precision highp float;
in vec3 v_d; uniform vec3 u_eye; out vec4 o;
${NOISE}
void main() {
  vec3 d = normalize(v_d - u_eye);
  float west = 0.5 - 0.5 * normalize(d.xz + vec2(1e-5)).x;
  vec3 low = mix(vec3(0.70, 0.68, 0.54), vec3(0.83, 0.71, 0.49), west);
  vec3 c = mix(low, vec3(0.64, 0.64, 0.525), smoothstep(0.02, 0.2, d.y));
  c = mix(c, vec3(0.435, 0.522, 0.482), smoothstep(0.14, 0.75, d.y));
  o = vec4(c + (noise(gl_FragCoord.xy) - 0.5) / 110.0, 1.0);
}`;
const PIC_VS = `#version 300 es
uniform mat4 u_vp, u_model; out vec2 v_uv;
void main() {
  vec2 p = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  v_uv = vec2(p.x, 1.0 - p.y); gl_Position = u_vp * u_model * vec4(p - 0.5, 0.0, 1.0);
}`;
const PIC_FS = `#version 300 es
precision mediump float;
in vec2 v_uv; uniform sampler2D u_pic; out vec4 o;
void main() { o = texture(u_pic, v_uv); if (o.a < 0.02) discard; }`;

const mul = (a, b) => {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
};
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => a.map((v, i) => v - b[i]);
const unit = (a) => { const l = Math.hypot(...a) || 1; return a.map((v) => v / l); };
const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

// Position, heading, tilt and size as a matrix (forward is -z).
function pose(x, y, z, yaw = 0, pitch = 0, sx = 1, sy = sx, sz = sx) {
  const cy = Math.cos(yaw);
  const s = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  return new Float32Array([cy * sx, 0, -s * sx, 0, s * sp * sy, cp * sy, cy * sp * sy, 0,
    s * cp * sz, -sp * sz, cy * cp * sz, 0, x, y, z, 1]);
}

export const facing = (yaw, pitch) => [-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];

// The 12 numbers the protocol gives a hanging thing (basis columns, origin).
export function hung(x, y, z, yaw) {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  return [c, 0, -s, 0, 1, 0, s, 0, c, x, y, z].map((v) => Math.round(v * 1000) / 1000);
}

export class Scene {
  constructor(canvas) {
    this.canvas = canvas;
    this.people = new Map();   // id -> { x, y, z, yaw, pitch, hat, dye, name, voice 0..1, hand, hands, away }
    this.pics = new Map();     // key -> { x: 12 numbers, w, h, source (canvas), dirty }
    this.eye = [0, HEAD_Y, 3.2];
    this.yaw = 0;
    this.pitch = 0;
    this.self = 'me';          // us: no label over our own head
    this.nameInShadow = '';
    this.idle = true;          // nobody shares: the blank cloth hangs there
    this.textures = new Map(); // key -> { tex, source }
    this.labels = new Map();   // text -> canvas
    this.gl = canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'low-power' });
    if (!this.gl) return;
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.lost = true; });
    canvas.addEventListener('webglcontextrestored', () => { this.lost = false; this.init(); });
    this.init();
  }

  get works() { return Boolean(this.gl); }

  init() {
    const { gl } = this;
    this.textures.clear();
    const program = (vs, fs) => {
      const p = gl.createProgram();
      for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
        const s = gl.createShader(type);
        gl.shaderSource(s, src);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s));
        gl.attachShader(p, s);
      }
      ['a_pos', 'a_nrm', 'a_col'].forEach((n, i) => gl.bindAttribLocation(p, i, n));
      gl.linkProgram(p);
      const u = {};
      for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) {
        const { name } = gl.getActiveUniform(p, i);
        u[name] = gl.getUniformLocation(p, name);
      }
      return { p, u };
    };
    this.solid = program(SOLID_VS, SOLID_FS);
    this.sky = program(SKY_VS, SKY_FS);
    this.pic = program(PIC_VS, PIC_FS);
    const mesh = (data) => {
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      for (let i = 0; i < 3; i++) {
        gl.enableVertexAttribArray(i);
        gl.vertexAttribPointer(i, 3, gl.FLOAT, false, 36, i * 12);
      }
      return { vao, n: data.length / 9 };
    };
    const parts = people();
    this.mesh = { place: mesh(place()), cloak: mesh(parts.cloak), head: mesh(parts.head), hand: mesh(parts.hand), hats: parts.hats.map(mesh) };
    // The shadow lies along +x from the origin; its corners carry no light.
    const s = [];
    for (let i = 0; i + 1 < SHADOW_SHAPE.length; i++) {
      const [[x0, w0], [x1, w1]] = [SHADOW_SHAPE[i], SHADOW_SHAPE[i + 1]];
      for (const [x, z] of [[x0, -w0], [x0, w0], [x1, w1], [x0, -w0], [x1, w1], [x1, -w1]]) s.push(x, 0, z, 0, 1, 0, 1, 1, 1);
    }
    this.mesh.shadow = mesh(new Float32Array(s));
    this.mesh.cloth = mesh(new Float32Array([[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]]
      .flatMap(([x, y]) => [x, y, 0, 0, 0, 1, 1, 1, 1])));
    this.empty = gl.createVertexArray();
    this.aniso = gl.getExtension('EXT_texture_filter_anisotropic');
  }

  // The camera for this frame.
  look() {
    const { canvas } = this;
    const ratio = canvas.width / canvas.height;
    // Tall phones see a bit more up and down, wide desks no more than natural.
    this.fov = (ratio < 1 ? 68 : 54) * Math.PI / 180;
    const f = 1 / Math.tan(this.fov / 2);
    const near = 0.08;
    const far = 500;
    const proj = new Float32Array([f / ratio, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, 2 * far * near / (near - far), 0]);
    const fwd = facing(this.yaw, this.pitch);
    const right = unit(cross(fwd, [0, 1, 0]));
    const up = cross(right, fwd);
    const e = this.eye;
    const view = new Float32Array([right[0], up[0], -fwd[0], 0, right[1], up[1], -fwd[1], 0, right[2], up[2], -fwd[2], 0,
      -dot(right, e), -dot(up, e), dot(fwd, e), 1]);
    this.vp = mul(proj, view);
    this.axes = { fwd, right, up, tan: Math.tan(this.fov / 2), ratio };
    // From the far plane's corners back to the world, for the sky.
    const t = this.axes.tan;
    const d = (a, b) => [0, 1, 2].map((i) => right[i] * a * t * ratio + up[i] * b * t);
    this.inv = new Float32Array([...d(1, 0), 0, ...d(0, 1), 0, 0, 0, 0, 0, ...[0, 1, 2].map((i) => e[i] + fwd[i]), 1]);
  }

  draw() {
    const { gl, canvas } = this;
    if (!gl || this.lost) return;
    const dpr = Math.min(window.devicePixelRatio || 1, matchMedia('(pointer: coarse)').matches ? 1.75 : 2);
    const w = Math.round(canvas.clientWidth * dpr);
    const h = Math.round(canvas.clientHeight * dpr);
    if (w === 0 || h === 0) return;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    gl.viewport(0, 0, w, h);
    this.look();
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(this.sky.p);
    gl.uniformMatrix4fv(this.sky.u.u_inv, false, this.inv);
    gl.uniform3fv(this.sky.u.u_eye, this.eye);
    gl.bindVertexArray(this.empty);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.enable(gl.DEPTH_TEST);
    gl.clear(gl.DEPTH_BUFFER_BIT);

    const { u } = this.solid;
    gl.useProgram(this.solid.p);
    gl.uniformMatrix4fv(u.u_vp, false, this.vp);
    gl.uniform3fv(u.u_eye, this.eye);
    gl.uniform3fv(u.u_sun, SUN);
    gl.uniform3fv(u.u_fog, FOG);
    const put = (m, model, tint, lit = 1) => {
      gl.uniformMatrix4fv(u.u_model, false, model);
      gl.uniform3fv(u.u_tint, tint);
      gl.uniform1f(u.u_lit, lit);
      gl.bindVertexArray(m.vao);
      gl.drawArrays(gl.TRIANGLES, 0, m.n);
    };
    put(this.mesh.place, IDENTITY, [1, 1, 1]);
    if (this.idle) put(this.mesh.cloth, pose(0, 2.9, -8.6, 0, 0, 6.4, 3.6, 1), rgb(CLOTH), 0.55);

    const dir = Math.atan2(-SUN_RUN[1], SUN_RUN[0]);
    for (const p of this.people.values()) put(this.mesh.shadow, pose(p.x, 0.02, p.z, dir, 0, p.reach, 1, 1), rgb(SHADOW), 0);
    for (const p of this.people.values()) this.drawPerson(p, put);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.pic.p);
    gl.uniformMatrix4fv(this.pic.u.u_vp, false, this.vp);
    gl.bindVertexArray(this.empty);
    for (const [key, q] of this.pics) this.drawPic(key, q.source, q, q.dirty);
    for (const q of this.pics.values()) q.dirty = false;
    if (this.nameInShadow) this.drawShadowName(dir);
    this.drawLabels();
    for (const [key, t] of this.textures) {
      if (t.used) t.used = false;
      else {
        gl.deleteTexture(t.tex);
        this.textures.delete(key);
      }
    }
  }

  drawPerson(p, put) {
    const dye = rgb(DYES[p.dye]?.[1] ?? DYES[0][1]);
    const cloth = p.away ? mix(dye, FOG, 0.55) : dye;
    const tall = Math.max(0.55, p.y / HEAD_Y);
    put(this.mesh.cloak, pose(p.x, 0, p.z, p.body ?? p.yaw, 0, 1, tall, 1), cloth);
    put(this.mesh.head, pose(p.x, p.y, p.z, p.yaw, p.pitch), mix(cloth, rgb('#d9c3a0'), 0.72));
    // A raised hand lifts the hat.
    const f = facing(p.yaw, p.pitch + Math.PI / 2);
    const lift = 0.14 * (p.lift ?? 0);
    const tint = HAT_TINTS[p.hat] === null || !HAT_TINTS[p.hat] ? mix(cloth, [0, 0, 0], 0.14) : rgb(HAT_TINTS[p.hat]);
    put(this.mesh.hats[p.hat] ?? this.mesh.hats[0], pose(p.x + f[0] * lift, p.y + f[1] * lift, p.z + f[2] * lift, p.yaw, p.pitch), tint);
    for (const h of p.hands ?? []) if (h) put(this.mesh.hand, pose(h[0], h[1], h[2]), mix(cloth, rgb('#d9c3a0'), 0.72));
  }

  texture(key, source, dirty) {
    const { gl } = this;
    let t = this.textures.get(key);
    if (!t) {
      t = { tex: gl.createTexture() };
      this.textures.set(key, t);
      dirty = true;
    }
    t.used = true;
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    if (dirty || t.source !== source) {
      t.source = source;
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if (this.aniso) gl.texParameterf(gl.TEXTURE_2D, this.aniso.TEXTURE_MAX_ANISOTROPY_EXT, 4);
    }
  }

  quad(key, source, model, dirty = false) {
    const { gl } = this;
    this.texture(key, source, dirty);
    gl.uniformMatrix4fv(this.pic.u.u_model, false, model);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  drawPic(key, source, { x, w, h }, dirty) {
    if (!source || !source.width) return;
    this.quad(key, source, new Float32Array([x[0] * w, x[1] * w, x[2] * w, 0, x[3] * h, x[4] * h, x[5] * h, 0, x[6], x[7], x[8], 0, x[9], x[10], x[11], 1]), dirty);
  }

  // On the way in, your name lies in your own shadow.
  drawShadowName(dir) {
    const p = this.people.get('me');
    if (!p) return;
    const c = this.label(this.nameInShadow, 'shadow');
    const long = Math.min(p.reach * 0.56, 0.36 * c.width / c.height);
    const tall = long * c.height / c.width;
    const along = 0.42 + long / 2;
    const cs = Math.cos(dir);
    const sn = Math.sin(dir);
    // Flat on the ground: its x along the shadow, its top to the north.
    this.quad(`s:${this.nameInShadow}`, c, new Float32Array([cs * long, 0, -sn * long, 0, -sn * tall, 0, -cs * tall, 0, 0, 1, 0, 0,
      p.x + cs * along, 0.03, p.z - sn * along, 1]));
  }

  drawLabels() {
    const { right, up, fwd } = this.axes;
    const list = [];
    for (const [id, p] of this.people) {
      if (id === this.self || !p.name) continue;
      const at = [p.x, p.y + 0.4 + 0.14 * (p.lift ?? 0), p.z];
      const depth = dot(sub(at, this.eye), fwd);
      if (depth > 0.3) list.push({ at, depth, text: p.name + (p.away ? ' (away)' : ''), kind: p.voice > 0.05 ? 'voice' : 'name' });
    }
    list.sort((a, b) => b.depth - a.depth);
    for (const { at, depth, text, kind } of list) {
      const c = this.label(text, kind);
      // About as tall on screen from anywhere, a little smaller far away.
      const h = Math.max(0.13, 0.043 * depth ** 0.85 * (this.axes.ratio < 1 ? 1.15 : 1));
      const w = h * c.width / c.height;
      this.quad(`${kind}:${text}`, c, new Float32Array([right[0] * w, right[1] * w, right[2] * w, 0, up[0] * h, up[1] * h, up[2] * h, 0,
        fwd[0], fwd[1], fwd[2], 0, at[0], at[1], at[2], 1]));
    }
  }

  label(text, kind) {
    const key = `${kind}:${text}`;
    let c = this.labels.get(key);
    if (c) return c;
    if (this.labels.size > 80) this.labels.clear();
    c = document.createElement('canvas');
    const g = c.getContext('2d');
    const font = kind === 'shadow' ? '700 96px Grotesk, system-ui, sans-serif' : '600 44px system-ui, sans-serif';
    g.font = font;
    const pad = kind === 'shadow' ? 10 : 26;
    c.width = Math.ceil(g.measureText(text).width) + pad * 2;
    c.height = kind === 'shadow' ? 128 : 76;
    g.font = font;
    g.textBaseline = 'alphabetic';
    if (kind !== 'shadow') {
      g.fillStyle = kind === 'voice' ? OCHRE : INK;
      g.beginPath();
      g.moveTo(14, 0);
      g.lineTo(c.width, 0);
      g.lineTo(c.width, c.height);
      g.lineTo(0, c.height);
      g.lineTo(0, 14);
      g.fill();
    }
    g.fillStyle = kind === 'voice' ? INK : PAPER;
    // Centred on the letters themselves, not on the font's box.
    const m = g.measureText('Hx');
    g.fillText(text, pad, (c.height + m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2);
    this.labels.set(key, c);
    return c;
  }

  // What is under a point of the page: a picture, or a spot on the floor.
  pick(px, py) {
    if (!this.axes) return null;
    const r = this.canvas.getBoundingClientRect();
    const { fwd, right, up, tan, ratio } = this.axes;
    const a = ((px - r.left) / r.width * 2 - 1) * tan * ratio;
    const b = (1 - (py - r.top) / r.height * 2) * tan;
    const d = unit([0, 1, 2].map((i) => fwd[i] + right[i] * a + up[i] * b));
    let best = null;
    for (const [key, q] of this.pics) {
      const o = q.x.slice(9);
      const n = q.x.slice(6, 9);
      const t = dot(sub(o, this.eye), n) / dot(d, n);
      if (!(t > 0) || (best && t > best.t)) continue;
      const v = sub(this.eye.map((e, i) => e + d[i] * t), o);
      if (Math.abs(dot(v, q.x.slice(0, 3))) <= q.w / 2 && Math.abs(dot(v, q.x.slice(3, 6))) <= q.h / 2) best = { t, key };
    }
    const t = -this.eye[1] / d[1];
    if (t > 0 && (!best || t < best.t)) {
      const x = this.eye[0] + d[0] * t;
      const z = this.eye[2] + d[2] * t;
      const far = Math.hypot(x, z);
      const k = far > FLOOR_R - 0.9 ? (FLOOR_R - 0.9) / far : 1;
      if (far < 40) return { floor: [x * k, z * k] };
    }
    return best;
  }
}
