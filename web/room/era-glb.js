#!/usr/bin/env node
'use strict';
// Writes the browser's place and people for the headset, so both stand in the
// same one. Run it after changing public/era.js:  node web/room/era-glb.js

const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, '..', '..', 'client', 'project', 'place', 'era.glb');

import('./public/era.js').then(({ place, people, SHADOW_SHAPE }) => {
  const parts = people();
  const shadow = [];
  for (let i = 0; i + 1 < SHADOW_SHAPE.length; i++) {
    const [[x0, w0], [x1, w1]] = [SHADOW_SHAPE[i], SHADOW_SHAPE[i + 1]];
    for (const [x, z] of [[x0, -w0], [x0, w0], [x1, w1], [x0, -w0], [x1, w1], [x1, -w1]]) shadow.push(x, 0, z, 0, 1, 0, 1, 1, 1);
  }
  const all = { place: place(), cloak: parts.cloak, head: parts.head, hand: parts.hand, shadow: new Float32Array(shadow) };
  parts.hats.forEach((h, i) => { all[`hat${i}`] = h; });

  const g = { asset: { version: '2.0', generator: 'era-glb.js' }, scene: 0, scenes: [{ nodes: [] }], nodes: [], meshes: [],
    accessors: [], bufferViews: [], buffers: [] };
  const chunks = [];
  let size = 0;
  const view = (buf, accessor) => {
    g.bufferViews.push({ buffer: 0, byteOffset: size, byteLength: buf.length, target: 34962 });
    g.accessors.push({ bufferView: g.bufferViews.length - 1, ...accessor });
    chunks.push(buf);
    size += buf.length;
    return g.accessors.length - 1;
  };
  for (const [name, v] of Object.entries(all)) {
    const n = v.length / 9;
    const pos = new Float32Array(n * 3);
    const nrm = new Float32Array(n * 3);
    const col = new Uint8Array(n * 4).fill(255);   // as painted: era.gdshader reads it so
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 3; k++) {
        pos[i * 3 + k] = v[i * 9 + k];
        nrm[i * 3 + k] = v[i * 9 + 3 + k];
        col[i * 4 + k] = Math.round(v[i * 9 + 6 + k] * 255);
        min[k] = Math.min(min[k], pos[i * 3 + k]);
        max[k] = Math.max(max[k], pos[i * 3 + k]);
      }
    }
    const attributes = {
      POSITION: view(Buffer.from(pos.buffer), { componentType: 5126, count: n, type: 'VEC3', min, max }),
      NORMAL: view(Buffer.from(nrm.buffer), { componentType: 5126, count: n, type: 'VEC3' }),
      COLOR_0: view(Buffer.from(col.buffer), { componentType: 5121, normalized: true, count: n, type: 'VEC4' }),
    };
    g.meshes.push({ name, primitives: [{ attributes }] });
    g.scenes[0].nodes.push(g.nodes.length);
    g.nodes.push({ name, mesh: g.meshes.length - 1 });
  }
  g.buffers.push({ byteLength: size });
  const pad = (b, fill) => Buffer.concat([b, Buffer.alloc((4 - b.length % 4) % 4, fill)]);
  const json = pad(Buffer.from(JSON.stringify(g)), 0x20);
  const bin = pad(Buffer.concat(chunks), 0);
  const u32 = (...n) => { const b = Buffer.alloc(n.length * 4); n.forEach((x, i) => b.writeUInt32LE(x, i * 4)); return b; };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, Buffer.concat([u32(0x46546c67, 2, 28 + json.length + bin.length), u32(json.length, 0x4e4f534a), json, u32(bin.length, 0x004e4942), bin]));
  process.stdout.write(`${OUT}: ${Math.round((28 + json.length + bin.length) / 1024)} KB\n`);
});
