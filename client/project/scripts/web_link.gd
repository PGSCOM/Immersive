## The connection to a web room (web/room/server.js): one WebSocket that
## everything of the room goes through, for phones, laptops and headsets
## alike. Messages: docs/PROTOCOL.md, "Web rooms". Room says what they mean;
## this dials, joins, and comes back by itself (to the same seat) after a drop.

extends RefCounted
class_name WebLink

## A JSON message.
signal message(m: Dictionary)
## A binary one: kind (VOICE, POSE, FRAME), who from, what is left of it.
signal bytes(kind: int, from: int, data: PackedByteArray)
## The connection dropped; it is being dialled again.
signal lost
## It will not come back: refused (`why` says it), or nobody answered (`why`
## empty).
signal over(why: String)

const PORT := 19830
const VOICE := 1
const POSE := 2
const FRAME := 3
## No answer to the first dial after this: no web room there.
const ANSWER_MS := 4000
const RETRY_MAX_MS := 8000
## The largest message is one picture of a shared screen (1 MB).
const INBOUND := 4 << 20
## Past this much unsent, live things (voice, poses) are dropped, not queued.
const LIVE_BACKLOG := 48 * 1024

var url := ""
var _hello := {}
var _ws: WebSocketPeer = null
var _said := false
var _joined := false
var _done := false
var _dial_ms := 0
var _retry_ms := 0
var _tries := 0

## Join the room with `pin` on the server at ip:port. TLS on the network, its
## certificate not checked (it is the server's own; the same trust as a room a
## headset opens); this machine itself is reached without.
func open(ip: String, port: int, pin: int, name: String, profile: Dictionary) -> void:
	url = "%s://%s:%d/ws" % ["ws" if ip.begins_with("127.") else "wss", ip, port]
	_hello = {"t": "join", "pin": str(pin), "name": name, "profile": profile}
	_dial()

func _dial() -> void:
	_ws = WebSocketPeer.new()
	_ws.inbound_buffer_size = INBOUND
	_ws.outbound_buffer_size = 1 << 20
	_ws.max_queued_packets = 4096
	_said = false
	_dial_ms = Time.get_ticks_msec()
	if _ws.connect_to_url(url, TLSOptions.client_unsafe() if url.begins_with("wss") else null) != OK:
		_ws = null
		_dropped()

func is_up() -> bool:
	return _ws != null and _said and _ws.get_ready_state() == WebSocketPeer.STATE_OPEN

func send(m: Dictionary) -> void:
	if is_up():
		_ws.send_text(JSON.stringify(m))

func send_bytes(kind: int, data: PackedByteArray) -> void:
	if is_up() and _ws.get_current_outbound_buffered_amount() < LIVE_BACKLOG:
		# The sender's id is the server's to fill in.
		_ws.send(PackedByteArray([kind, 0, 0]) + data)

func leave() -> void:
	_done = true
	if _ws:
		send({"t": "leave"})
		_ws.close()
		_ws.poll()
		_ws = null

func poll() -> void:
	if _done:
		return
	if _ws == null:
		if Time.get_ticks_msec() >= _retry_ms:
			_dial()
		return
	_ws.poll()
	match _ws.get_ready_state():
		WebSocketPeer.STATE_OPEN:
			if not _said:
				_said = true
				send(_hello)
			# Leaving in the middle of a message ends the loop.
			while _ws and _ws.get_available_packet_count() > 0:
				_take(_ws.get_packet(), _ws.was_string_packet())
		WebSocketPeer.STATE_CLOSED:
			_ws = null
			_dropped()
		WebSocketPeer.STATE_CONNECTING:
			if Time.get_ticks_msec() - _dial_ms > ANSWER_MS:
				_ws = null
				_dropped()

func _take(d: PackedByteArray, is_text: bool) -> void:
	if not is_text:
		if d.size() > 3:
			bytes.emit(d[0], d.decode_u16(1), d.slice(3))
		return
	var m = JSON.parse_string(d.get_string_from_utf8())
	if typeof(m) != TYPE_DICTIONARY:
		return
	match m.get("t"):
		"in":
			_joined = true
			_tries = 0
			_hello.erase("pin")
			_hello.code = m.get("code", "")
			_hello.key = m.get("key", "")
		"room":
			_hello.code = m.get("code", "")
		"no":
			_done = true
			over.emit(str(m.get("why", "")).left(200))
			return
	message.emit(m)

func _dropped() -> void:
	if _done:
		return
	if not _joined:
		_done = true
		over.emit("")
		return
	_retry_ms = Time.get_ticks_msec() + mini(RETRY_MAX_MS, 400 << mini(_tries, 5))
	_tries += 1
	lost.emit()
