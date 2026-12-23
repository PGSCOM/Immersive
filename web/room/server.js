#!/usr/bin/env node
'use strict';
// Web rooms: people on phones, laptops and headsets in one place, by a link.
//   node web/room/server.js [--port N] [--tunnel]
// See README.md next to this file.

const dgram = require('dgram');
const dns = require('dns').promises;
const fs = require('fs');
const http = require('http');
const https = require('https');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { certificate } = require('./cert');
const rooms = require('./rooms');
const { accept } = require('./ws');

const DISCOVERY_PORT = 19821;        // room.gd: PORT + 1
const REQUEST_MAGIC = 0x3f324d49;    // "IM2?"
const REPLY_MAGIC = 0x21324d49;      // "IM2!"
const FLAG_PIN = 0x01;
const FLAG_WEB = 0x04;
const PUBLIC = path.join(__dirname, 'public');
const FONTS = path.join(__dirname, '..', 'client', 'fonts');
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml', '.txt': 'text/plain', '.webmanifest': 'application/manifest+json' };

const args = process.argv.slice(2);
const portArg = args.indexOf('--port');
const port = portArg < 0 ? 19830 : Number(args[portArg + 1]);
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  process.stderr.write('[Room] --port takes a number\n');
  process.exit(1);
}
const log = (m) => process.stdout.write(`[Room] ${m}\n`);

const isLoopback = (a) => a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
const lanAddresses = () => Object.values(os.networkInterfaces()).flat()
  .filter((a) => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')).map((a) => a.address)
  .sort((a, b) => b.startsWith('192.168.') - a.startsWith('192.168.'));

let tunnelUrl = '';

// Where others can open this server, best first: what a page on localhost
// shows as the link to send.
function origins() {
  return [tunnelUrl, ...lanAddresses().map((ip) => `https://${ip}:${server.address().port}`)].filter(Boolean);
}

function onRequest(req, res) {
  const headers = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-cache',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' blob: data:; connect-src 'self' ws: wss:; frame-ancestors 'none'" };
  let name;
  try {
    name = decodeURIComponent(req.url.split('?')[0]);
  } catch (_) {
    name = '';
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, headers).end();
    return;
  }
  // Only a page on this PC needs them; others already have an address that works.
  if (name === '/origins') {
    const local = isLoopback(req.socket.remoteAddress) && /^(localhost|127\.0\.0\.1)(:|$)/.test(req.headers.host || '');
    res.writeHead(200, { ...headers, 'Content-Type': 'application/json' }).end(JSON.stringify(local ? origins() : []));
    return;
  }
  const [root, rel] = name.startsWith('/fonts/') ? [FONTS, name.slice(6)] : [PUBLIC, name === '/' ? '/index.html' : name];
  const file = path.join(root, path.normalize(rel));
  if (!file.startsWith(root + path.sep)) {
    res.writeHead(404, headers).end();
    return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, headers).end('Not found');
      return;
    }
    res.writeHead(200, { ...headers, 'Content-Type': `${TYPES[path.extname(file)] || 'application/octet-stream'}; charset=utf-8` });
    res.end(data);
  });
}

// A page of another site must not join in this one's name. Headsets send no Origin.
function sameOrigin(req) {
  const { origin } = req.headers;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch (_) {
    return false;
  }
}

function onUpgrade(req, socket) {
  socket.on('error', () => socket.destroy());
  if (req.url !== '/ws' || !sameOrigin(req)) {
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    return;
  }
  const ws = accept(req, socket, rooms.MAX_MESSAGE);
  // Through the tunnel everyone comes from this PC: count them by the
  // address the tunnel names (it overwrites what they send).
  if (ws) rooms.connect(ws, (isLoopback(socket.remoteAddress) && req.headers['cf-connecting-ip']) || socket.remoteAddress);
}

// One port for both: TLS for the network, plain http for this PC itself
// (browsers trust localhost with the microphone, and tunnels end here).
const plain = http.createServer((req, res) => {
  if (isLoopback(req.socket.remoteAddress)) return onRequest(req, res);
  const host = String(req.headers.host || '').replace(/[^\w.:[\]-]/g, '');
  return res.writeHead(308, { Location: `https://${host}/` }).end();
});
plain.on('upgrade', (req, socket) => {
  if (isLoopback(socket.remoteAddress)) onUpgrade(req, socket);
  else socket.destroy(); // never a voice or a PIN in the clear
});
const secure = https.createServer(certificate(lanAddresses()), onRequest);
secure.on('upgrade', onUpgrade);
for (const s of [plain, secure]) s.on('clientError', (_, socket) => socket.destroy());
secure.on('tlsClientError', (_, socket) => socket.destroy());

const server = net.createServer((socket) => {
  socket.on('error', () => socket.destroy());
  socket.setTimeout(15000, () => socket.destroy()); // http and ws set their own later
  socket.once('data', (first) => {
    socket.pause();
    socket.setTimeout(0);
    socket.unshift(first);
    (first[0] === 0x16 ? secure : plain).emit('connection', socket);
    process.nextTick(() => socket.resume());
  });
});

// Headsets on this network list the rooms open here (host_discovery.gd).
function answerDiscovery() {
  const udp = dgram.createSocket({ type: 'udp4', reuseAddr: false });
  udp.on('error', (err) => {
    log(`headsets will not list these rooms by themselves (UDP ${DISCOVERY_PORT}: ${err.code}); type this PC's address there`);
    udp.close();
  });
  udp.on('message', (req, from) => {
    if (req.length < 5 || req.readUInt32LE(0) !== REQUEST_MAGIC) return;
    for (const r of rooms.listing().slice(0, 8)) {
      const reply = Buffer.alloc(73);
      reply.writeUInt32LE(REPLY_MAGIC, 0);
      reply[4] = 1;
      reply.writeUInt16LE(server.address().port, 5);
      reply[7] = r.people;
      reply[8] = FLAG_PIN | FLAG_WEB;
      reply.write(r.name, 9, 63);
      udp.send(reply, from.port, from.address);
    }
  });
  udp.bind(DISCOVERY_PORT);
}

// Whether Cloudflare has published the tunnel's name, asked of its own name
// servers: any other would remember a "no" and keep saying it for minutes.
async function published(host) {
  const ns = await dns.resolveNs('trycloudflare.com');
  const at = new dns.Resolver({ timeout: 3000, tries: 1 });
  at.setServers(await dns.resolve4(ns[0]));
  for (const end = Date.now() + 60000; Date.now() < end; await new Promise((r) => { setTimeout(r, 2000); })) {
    if (await at.resolve4(host).catch(() => null)) return true;
  }
  return false;
}

// --tunnel: a public https address through Cloudflare's free quick tunnels, for
// people on other networks. Only when asked: it puts this server on the internet.
function openTunnel() {
  const child = spawn('cloudflared', ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${server.address().port}`],
    { stdio: ['ignore', 'ignore', 'pipe'] });
  child.on('error', () => log('--tunnel needs cloudflared: https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/'));
  let seen = '';
  let found = '';
  child.stderr.on('data', (d) => {
    if (found) return;
    seen = (seen + d).slice(-8192);
    const url = /https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/.exec(seen);
    if (!url) return;
    [found] = url;
    log('Making the public address: up to a minute');
    published(new URL(found).host).catch(() => true).then((ok) => { // no name servers to ask from here: take its word
      if (child.exitCode !== null) return;
      if (!ok) {
        log(`Cloudflare gave the address ${found} but has not published it. Update cloudflared and try again.`);
        return;
      }
      tunnelUrl = found;
      log(`From anywhere:   ${tunnelUrl}`);
    });
  });
  child.on('exit', () => {
    if (found) log('the tunnel closed: only this network can join now');
    tunnelUrl = '';
  });
  process.on('exit', () => child.kill());
}

server.on('error', (err) => {
  log(err.code === 'EADDRINUSE' ? `port ${port} is in use: is the room server running already? (--port N for another)` : err.message);
  process.exit(1);
});
server.listen(port, () => {
  log(`On this PC:      http://localhost:${server.address().port}`);
  for (const ip of lanAddresses()) log(`On this network: https://${ip}:${server.address().port}`);
  log('Browsers warn once about the network address: its certificate is this PC\'s own.');
  if (!args.includes('--no-discovery')) answerDiscovery();
  if (args.includes('--tunnel')) openTunnel();
});
process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
