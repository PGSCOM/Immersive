# Web rooms

A room for talking and working together that people join from a phone, a
laptop or a headset. One Node server (18 or later, nothing to install), one link.

```bash
node web/room/server.js
```

It prints the addresses to open. Someone opens a room, then shares the link
or the six-digit PIN (Room button). The first time on another device the
browser warns about the certificate: the server made it itself. Browsers only
give the microphone to secure pages, so the network address is always https.
An antivirus that checks web traffic (Kaspersky, for one) may block that page
instead of warning: continue from its details, or use `--tunnel`, whose
certificate is a public one.

| Option | |
| --- | --- |
| `--port N` | Default 19830 (TCP; TLS and plain on the same port, plain only for this computer). |
| `--tunnel` | A public https address for people elsewhere, through Cloudflare's quick tunnels. Needs a recent `cloudflared`; the address is shown once Cloudflare has published it. Anyone with the link can get in, and Cloudflare relays the traffic. |
| `--no-discovery` | Do not answer headsets looking for rooms (UDP 19821). |

## What people can do

- Talk: your shadow on the floor grows while you are heard. Tap to talk, or
  hold (also the space bar). Listening needs no microphone permission.
- Raise a hand: hands queue in order.
- Share a screen, a window or a tab (laptops; phones have no such thing).
  Anyone opens it close up, zooms in, or freezes it to read.
- Draw on a shared whiteboard, with a finger too. Each undoes only their own.
- Ask the room a question: people walk to a side to answer.
- Focus together: a timer, microphones off, a chime at the end.
- Say what you are working on, chat, see who has talked how much.
- The host locks the room or removes someone. Anyone silences someone for
  themselves.

After a dropped connection you come back to your seat for two minutes. A room
holds 16 people and nothing is written to disk.

## Headsets

The Room tab lists web rooms on the network; else type the server's address
and the PIN. A headset sees browsers' screens on the cloth, and other
headsets' PC screens. Browsers do not see headsets' PC screens: those are
streamed by the PC over UDP, which browsers cannot receive. Share from the
PC's own browser instead.

## Files

`server.js` (pages, TLS, discovery), `rooms.js` (the room), `ws.js`
(WebSocket), `cert.js` (the certificate). `public/` is the page: `app.js`
drives `scene.js` (WebGL), `era.js` (the place and people), `voice.js` +
`worklets.js`, `share.js`, `board.js`, `net.js`, `clock.js`. `era-glb.js`
writes the same place for the headset (`client/project/place/era.glb`); run it
after changing `era.js`.

## Tests

```bash
# Node 22 or later (they use its WebSocket)
node web/room/test.js            # the server, over real sockets
node web/room/browser_test.js    # two real browsers (needs Chrome)
node web/room/headset_test.js    # the Godot client and a phone (GODOT=path)
```

Messages: "Web rooms" in [docs/PROTOCOL.md](../../docs/PROTOCOL.md).
