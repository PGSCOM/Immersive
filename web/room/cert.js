'use strict';
// A self-signed certificate for this PC's network addresses. Browsers give the
// microphone only to https pages, and Node can make keys but not certificates,
// so the X.509 around the key is written here by hand.
// Kept in ~/.immersive2 so a browser asks about it only once.

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DAYS = 397; // Safari takes no longer-lived ones

function der(tag, ...parts) {
  const body = Buffer.concat(parts.map((p) => (Buffer.isBuffer(p) ? p : Buffer.from(p))));
  const n = body.length;
  const len = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255];
  return Buffer.concat([Buffer.from([tag, ...len]), body]);
}
const seq = (...p) => der(0x30, ...p);
const oid = (hex) => der(0x06, Buffer.from(hex, 'hex'));
const utc = (d) => der(0x17, `${d.toISOString().slice(2, 19).replace(/[-:T]/g, '')}Z`);
const extension = (id, value) => seq(oid(id), der(0x04, value));

function make(ips) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const algorithm = seq(oid('2a8648ce3d040302')); // ecdsa-with-SHA256
  const name = seq(der(0x31, seq(oid('550403'), der(0x0c, 'Immersive-2 room'))));
  const serial = crypto.randomBytes(12);
  serial[0] = (serial[0] & 0x7f) | 0x40; // positive, no leading zero
  const from = new Date(Date.now() - 864e5);
  const until = new Date(from.getTime() + DAYS * 864e5);
  const altNames = seq(der(0x82, 'localhost'), der(0x87, [127, 0, 0, 1]),
    ...ips.map((ip) => der(0x87, ip.split('.').map(Number))));
  const tbs = seq(
    der(0xa0, der(0x02, [2])), der(0x02, serial), algorithm, name, seq(utc(from), utc(until)), name,
    publicKey.export({ type: 'spki', format: 'der' }),
    der(0xa3, seq(
      extension('551d11', altNames),
      extension('551d13', seq()), // not a CA: it can vouch for nobody else
      extension('551d25', seq(oid('2b06010505070301'))), // serverAuth
    )),
  );
  const cert = seq(tbs, algorithm, der(0x03, [0], crypto.sign('sha256', tbs, privateKey)));
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    cert: `-----BEGIN CERTIFICATE-----\n${cert.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`,
  };
}

// The saved one while it is valid for every address of this PC, else a new one.
function certificate(ips, dir = path.join(os.homedir(), '.immersive2')) {
  const file = path.join(dir, 'room-cert.json');
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    const x = new crypto.X509Certificate(saved.cert);
    if (Date.parse(x.validTo) > Date.now() + 7 * 864e5 && ips.every((ip) => x.checkIP(ip))) return saved;
  } catch (_) {
    // none yet, or unreadable: make one
  }
  const made = make(ips);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(made), { mode: 0o600 });
  } catch (err) {
    process.stderr.write(`[Room] could not save the certificate (${err.message}): browsers will ask again next time\n`);
  }
  return made;
}

module.exports = { certificate, make };
