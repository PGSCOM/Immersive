## One other person in a multiplayer room, as this headset shows them: an
## avatar (a head wearing a headset, a torso, two hands and their name), their
## voice from where their head is, and the screens they share, streamed
## straight from their PC (a watch-only connection, protocol.h
## HELLO_FLAG_WATCH; the PC sends watchers an MJPEG copy of their screens):
## the room only carries where to connect and the code.
##
## Room places this node at their seat; everything under it is in their own
## room frame, exactly as they sent it.
## Their screens can be grabbed by the bar and moved closer: from then on that
## screen stays where it was put, here only.

extends Node3D
class_name Participant

const NetworkClientScript := preload("res://scripts/network_client.gd")
const ScreenPanelScript := preload("res://scripts/screen_panel.gd")

## A received pose is eased toward over this long (hides the 30 Hz steps).
const POSE_SMOOTH_S := 0.06
## The torso turns after the head, slowly.
const TORSO_SMOOTH_S := 0.5
const WATCH_RETRY_S := 5.0
## Their PC's host drops a silent watcher after 10 s: probe like main.gd.
const PROBE_INTERVAL_S := 2.0
const VOICE_RATE := 16000
## Voice queued past this is dropped, so a burst after a stall never lags.
const VOICE_MAX := 4800
## Silence pushed ahead of a sentence (the queue had run dry): it absorbs the
## jitter of the packets behind it.
const VOICE_CUSHION := 960
## A pose packet: flags, then position + rotation (7 floats) of the head and
## of the left and right hands. Flag bit 0 / 1: that hand is tracked.
const POSE_FLOATS := 22
const POSE_LIMIT_M := 50.0
## Screens of one person shown at most, and the widest one (a web room's cloth).
const MAX_SCREENS := 8
const WIDEST := 7.0
const CODEC_NAMES := {0: "H.264", 1: "HEVC", 2: "MJPEG", 3: "AV1"}

## The cloaks' dyes and what the hats are made of ("": the cloak's cloth), as
## era.js has them.
const DYES := ["8c4a3a", "b08d3e", "3f6274", "5a4433", "7c8a5a", "3b4240", "cfc8b0", "b0785a"]
const HAT_TINTS := ["c9ae78", "3b4240", "a5614c", "6d5844", "", "43342a"]

var peer_id := 0
var display_name := "…"
var tone := Color.WHITE
var mic_on := true
## When their last voice packet came in, for "speaking".
var _voice_at_ms := -100000

var _head: Node3D
var _torso: Node3D
var _hands: Array[Node3D] = []
var _label: Label3D
var _voice: AudioStreamPlayer3D
var _voice_pb: AudioStreamGeneratorPlayback
var _voice_capacity := 0
var _voice_skips := 0
var _posed := false
var _target_head := Transform3D.IDENTITY
var _target_hands: Array[Transform3D] = [Transform3D.IDENTITY, Transform3D.IDENTITY]
var _hand_seen: Array[bool] = [false, false]
var _torso_yaw := 0.0

## What to watch, as they sent it: {ip, port, code, cert}, or {} (not
## sharing). cert: their PC's certificate, which the watch connection must
## find ("" from older versions: any, still encrypted).
var _share := {}
var _net: Node = null
var _retry_s := 0.0
## Their PC turned us away: wait for a new share (a new code) before trying again.
var _refused := false
var _probe_s := 0.0
var _probe_id := 0
var _panels := {}            ## monitor id -> ScreenPanel
## Monitor id -> where we put that screen by hand (local transform): kept when
## the stream comes back (their PC's watch code changes whenever someone
## leaves the room, and every watcher reconnects).
var _moved := {}
var _layouts := {}           ## monitor id -> {xform, w, curve}
var _decoders := {}          ## monitor id -> SoftwareVideoDecoder
## Their whiteboard, replayed here (made when they first draw or show it),
## and where they have it ({on, x, w, guests}).
var _board: Whiteboard = null
var _board_info := {}
## What we drew on their board (they let us), not yet sent to them.
var _guest_ink: Array = []
## Monitor id -> its size: screens that come through a web room as pictures
## (web_frame()), not from their PC.
var _web := {}
## In a web room everyone wears a cloak and a hat (web/room/public/era.js):
## which ones, whether their hand is up, and whether they lost the connection.
var hat := -1
var dye := 0
var hand_up := false
var away := false
var task := ""
## -1 / 0 / 1: their side of the question on the floor (web rooms).
var stance := 0
var _cloak: MeshInstance3D = null
var _web_head: MeshInstance3D = null
var _web_hat: MeshInstance3D = null
var _shadow: MeshInstance3D = null
var _call := 0.0           ## how far their shadow has grown, 0..1
## What we see and hear of them (Room.pref(), the menu's Permissions page).
var see_board := true
var see_screens := true
var hear := true

## Received, for the test harness: pose and voice packets.
var poses_in := 0
var voice_in := 0

func _ready() -> void:
	_build_avatar()
	_build_voice()

func _exit_tree() -> void:
	_stop_watching()

func _process(delta: float) -> void:
	_ease_avatar(delta)
	_update_watch(delta)
	for mid in _decoders:
		VideoDecoder.show_on(_decoders[mid], _panels.get(mid))
	for p in _panels.values() + ([_board] if _board else []):
		if p.is_dragging():
			p.set_meta("moved", true)  # put somewhere by hand: theirs no longer moves it
	if not _guest_ink.is_empty():
		get_parent().draw_on(peer_id, _guest_ink)
		_guest_ink = []

## What we see and hear of them: their whiteboard, their screens (off: not
## even downloaded) and their voice.
func set_seen(board: bool, screens: bool, voice: bool) -> void:
	see_board = board
	hear = voice
	if screens != see_screens:
		see_screens = screens
		_stop_watching()
		_retry_s = 0.0
	_place_board(_board_info)

# ---------------------------------------------------------------------------
# What the room says about them
# ---------------------------------------------------------------------------

## Their colour (Room keeps it in step with the seats).
func set_tone(color: Color) -> void:
	tone = color
	_paint()

## Their profile (untrusted, from the network): name, microphone, what to
## watch and where their shared screens hang.
func set_profile(p: Dictionary) -> void:
	display_name = str(p.get("name", "")).strip_edges().left(32)
	if display_name.is_empty():
		display_name = "Someone"
	var mic = p.get("mic", true)
	mic_on = mic if typeof(mic) == TYPE_BOOL else true
	task = str(p.get("task", "")).strip_edges().left(80)
	stance = clampi(int(_num(p.get("stance"), 0.0)), -1, 1)
	if p.has("hat"):
		_dress(int(_num(p.get("hat"), 0.0)), int(_num(p.get("dye"), 0.0)))
	_name_label()
	var share := {}
	var s = p.get("share", {})
	if typeof(s) == TYPE_DICTIONARY and watchable_ip(str(s.get("ip", ""))):
		var port := _num(s.get("port"), 0.0)
		var code := _num(s.get("code"), 0.0)
		if port >= 1 and port <= 65535 and code >= 1 and code <= 0x7FFFFFFF:
			var cert = s.get("cert", "")
			if typeof(cert) != TYPE_STRING or cert.length() > 4096 \
					or not cert.begins_with("-----BEGIN CERTIFICATE-----") \
					or X509Certificate.new().load_from_string(cert) != OK:
				cert = ""
			share = {"ip": str(s.ip), "port": int(port), "code": int(code), "cert": cert}
	if share != _share:
		_stop_watching()
		_share = share
		_refused = false
		_retry_s = 0.0
	_place_board(p.get("board", {}))
	_layouts.clear()
	var screens = p.get("screens", [])
	if typeof(screens) == TYPE_ARRAY:
		for sc in screens.slice(0, 8):
			if typeof(sc) != TYPE_DICTIONARY:
				continue
			var t: Variant = _xform(sc.get("x", []))
			if t == null:
				continue
			_layouts[int(_num(sc.get("id"), -1.0))] = {"xform": t,
				"w": clampf(_num(sc.get("w"), 1.6), 0.4, WIDEST), "curve": clampf(_num(sc.get("c"), 0.0), 0.0, 1.0)}
	for mid in _web.keys():
		if not _layouts.has(mid):
			_drop_screen(mid)  # they stopped sharing it
	_place_screens()

## Whether a PC to watch may be at `ip` (from the network: anyone in the room
## could name any address, and every headset would connect there): an IPv4
## address of a local network or a VPN: 10/8, 172.16/12, 192.168/16, 100.64/10
## (CGNAT: Tailscale) or link-local 169.254/16. Never loopback (over USB that
## is our own PC), a public address, multicast or broadcast.
static func watchable_ip(ip: String) -> bool:
	if not ip.is_valid_ip_address() or ip.count(".") != 3:
		return false
	var o := Array(ip.split(".")).map(func(v): return int(v))
	return o[0] == 10 or (o[0] == 172 and o[1] >= 16 and o[1] <= 31) or (o[0] == 192 and o[1] == 168) \
		or (o[0] == 100 and o[1] >= 64 and o[1] <= 127) or (o[0] == 169 and o[1] == 254 and o[3] != 255)

## 12 numbers from the network (basis columns, origin) as a placement, or null.
static func _xform(x: Variant) -> Variant:
	if typeof(x) != TYPE_ARRAY or x.size() != 12 or x.any(func(v): return typeof(v) != TYPE_INT and typeof(v) != TYPE_FLOAT):
		return null
	var t := Transform3D(Vector3(x[0], x[1], x[2]), Vector3(x[3], x[4], x[5]),
		Vector3(x[6], x[7], x[8]), Vector3(x[9], x[10], x[11]))
	if not t.is_finite() or t.origin.length() > POSE_LIMIT_M or absf(t.basis.determinant()) < 0.01:
		return null
	return t.orthonormalized()

## Their whiteboard where they have it, shown while theirs is.
func _place_board(b: Variant) -> void:
	_board_info = b if typeof(b) == TYPE_DICTIONARY else {}
	var at: Variant = _xform(_board_info.get("x", []))
	if at != null and _board_info.get("on", false) == true and see_board:
		_ensure_board()
		if not _board.visible:
			_board.set_shown(true)
		if not _board.get_meta("moved", false):
			_board.transform = at
			_board.set_panel_width(clampf(_num(_board_info.get("w"), 1.2), Whiteboard.MIN_WIDTH, Whiteboard.MAX_WIDTH))
	elif _board and _board.visible:
		_board.set_shown(false)

## Ink on their board, as [[author, op], …] (Room._take_ink); our own comes
## back to nobody, it is on our copy already.
func apply_ink(inked: Array) -> void:
	_ensure_board()
	var me := _my_id()
	for pair in inked:
		if typeof(pair) == TYPE_ARRAY and pair.size() == 2 and typeof(pair[0]) == TYPE_INT and pair[0] != me:
			_board.apply_ink(pair[1], pair[0])

## Their board as it is now (Room._take_board): `first` empties our copy
## (and drops what we drew and have not sent), then it is rebuilt as theirs
## is, our own strokes on it too (they took them).
func apply_board(inked: Array, first: bool) -> void:
	_ensure_board()
	if first:
		_board.reset()
		_guest_ink.clear()
	for pair in inked:
		if typeof(pair) == TYPE_ARRAY and pair.size() == 2 and typeof(pair[0]) == TYPE_INT:
			_board.apply_ink(pair[1], pair[0])

## They show a whiteboard; we see it here; they let us draw on it.
func shows_board() -> bool:
	return _board_info.get("on", false) == true

func board_shown() -> bool:
	return _board != null and _board.visible

func board_node() -> Whiteboard:
	return _board

func may_draw() -> bool:
	var guests = _board_info.get("guests", [])
	return typeof(guests) == TYPE_ARRAY and guests.has(_my_id())

## Our own id in the room.
func _my_id() -> int:
	var r := get_parent() as Room
	return r.my_id() if r else multiplayer.get_unique_id()

func _ensure_board() -> void:
	if _board == null:
		_board = Whiteboard.new()
		_board.name = "Board"
		# What we draw here is ours under our peer id, as the owner replays it.
		_board.local_author = _my_id()
		add_child(_board)
		# What we draw on it (when they let us: main.gd only lets the pointer
		# draw then) goes to them.
		_board.ink.connect(func(op: Array): _guest_ink.append(op))

## A number from the network, or `default` for anything else.
static func _num(v: Variant, default: float) -> float:
	return float(v) if typeof(v) == TYPE_INT or typeof(v) == TYPE_FLOAT else default

func set_pose(d: PackedFloat32Array) -> void:
	var u := unpack_pose(d)
	if u.is_empty():
		return
	poses_in += 1
	_target_head = u.head
	for i in 2:
		_hand_seen[i] = u.seen[i]
		if u.seen[i]:
			_target_hands[i] = u.hands[i]
	if not _posed:
		_posed = true
		_head.transform = _target_head
		_torso_yaw = _yaw_of(_target_head.basis)

## [flags, head, left hand, right hand] as POSE_FLOATS floats; a hand that is
## null is left out (its flag bit clear).
static func pack_pose(head: Transform3D, left: Variant, right: Variant) -> PackedFloat32Array:
	var d := PackedFloat32Array()
	d.resize(POSE_FLOATS)
	var flags := 0
	var parts: Array = [head, left if left != null else Transform3D.IDENTITY,
		right if right != null else Transform3D.IDENTITY]
	for i in 3:
		var t: Transform3D = parts[i]
		var q := t.basis.get_rotation_quaternion()
		var o := 1 + 7 * i
		d[o] = t.origin.x
		d[o + 1] = t.origin.y
		d[o + 2] = t.origin.z
		d[o + 3] = q.x
		d[o + 4] = q.y
		d[o + 5] = q.z
		d[o + 6] = q.w
	if left != null:
		flags |= 1
	if right != null:
		flags |= 2
	d[0] = flags
	return d

## {head, hands: [left, right], seen: [bool, bool]}, or {} for a malformed packet.
static func unpack_pose(d: PackedFloat32Array) -> Dictionary:
	if d.size() != POSE_FLOATS:
		return {}
	var parts: Array[Transform3D] = []
	for i in 3:
		var o := 1 + 7 * i
		var at := Vector3(d[o], d[o + 1], d[o + 2])
		var q := Quaternion(d[o + 3], d[o + 4], d[o + 5], d[o + 6])
		if not at.is_finite() or at.length() > POSE_LIMIT_M or not q.is_finite() or q.length() < 0.5:
			return {}
		parts.append(Transform3D(Basis(q.normalized()), at))
	var flags := int(d[0])
	return {"head": parts[0], "hands": [parts[1], parts[2]], "seen": [(flags & 1) != 0, (flags & 2) != 0]}

func push_voice(pcm: PackedByteArray) -> void:
	if not _voice_pb or pcm.size() < 2 or pcm.size() > 4096:
		return
	voice_in += 1
	_voice_at_ms = Time.get_ticks_msec()
	if not hear:
		return
	var frames := Room.decode_voice(pcm)
	var queued := _voice_capacity - _voice_pb.get_frames_available()
	if queued + frames.size() > VOICE_MAX:
		return
	# Ran dry since the last packet (a new sentence, or a gap): cushion first.
	if _voice_pb.get_skips() != _voice_skips:
		_voice_skips = _voice_pb.get_skips()
		if queued <= 0:
			var hush := PackedVector2Array()
			hush.resize(VOICE_CUSHION)
			_voice_pb.push_buffer(hush)
	if _voice_pb.get_frames_available() >= frames.size():
		_voice_pb.push_buffer(frames)

func is_speaking() -> bool:
	return Time.get_ticks_msec() - _voice_at_ms < 300

# ---------------------------------------------------------------------------
# Their screens
# ---------------------------------------------------------------------------

## Their head, chest and hands, and the corners and centre of what they show.
func occluder_points() -> Array:
	if not visible:
		return []
	var out := [_head.global_position, _torso.global_position]
	for h in _hands:
		if h.visible:
			out.append(h.global_position)
	var shown := remote_panels()
	if _board and _board.visible:
		shown.append(_board)
	for p in shown:
		for uv in [Vector2(0, 0), Vector2(1, 0), Vector2(0, 1), Vector2(1, 1), Vector2(0.5, 0.5)]:
			out.append(p.to_global(p.local_point(uv.x, uv.y)))
	return out

func remote_panels() -> Array:
	return _panels.values().filter(func(p): return is_instance_valid(p) and p.visible)

## "" (not sharing), "hidden" (we turned them off), "connecting", "live" (n
## screens), "refused", "unreachable".
func watch_state() -> String:
	if _share.is_empty() and _layouts.is_empty():
		return ""
	if not see_screens:
		return "hidden"
	if _share.is_empty():  # through the web room
		return "live" if not _panels.is_empty() else "connecting"
	if _refused:
		return "refused"
	if _net == null:
		return "unreachable" if _retry_s > 0.0 else "connecting"
	return "live" if not _panels.is_empty() else "connecting"

func _update_watch(delta: float) -> void:
	if _share.is_empty() or _refused or not see_screens:
		return
	if _net == null:
		_retry_s -= delta
		if _retry_s > 0.0:
			return
		_net = NetworkClientScript.new()
		_net.name = "Watch"
		add_child(_net)
		_net.disconnected_from_host.connect(_on_watch_lost)
		_net.connection_rejected.connect(func(_reason: int): _refused = true)
		_net.stream_started.connect(_on_stream_started)
		_net.stream_stopped.connect(_on_stream_stopped)
		_net.video_frame_received.connect(func(mid: int, data: PackedByteArray, _w: int, _h: int):
			if _decoders.has(mid):
				_decoders[mid].submit(data))
		if get_parent() is Room:
			_net.watch_label = get_parent().my_name
		_net.connect_to_server(_share.ip, _share.port, 0, false, 0, _share.code, _share.cert)
		print("[Room] watching %s's screens at %s:%d" % [display_name, _share.ip, _share.port])
		return
	_probe_s += delta
	if _probe_s >= PROBE_INTERVAL_S:
		_probe_s = 0.0
		_probe_id += 1
		_net.send_latency_probe(_probe_id, Time.get_ticks_usec())

func _on_watch_lost() -> void:
	_stop_watching()
	_retry_s = WATCH_RETRY_S

func _stop_watching() -> void:
	if _net:
		_net.disconnect_from_server()
		_net.queue_free()
		_net = null
	for mid in _panels.keys():
		_drop_screen(mid)

## A picture of a screen someone shares from a browser: [screen, w, h, JPEG]
## (web/room/public/share.js). Returns whether we took it.
func web_frame(d: PackedByteArray) -> bool:
	if not see_screens or d.size() < 8:
		return false
	var mid := d[0]
	var size := Vector2i(d.decode_u16(1), d.decode_u16(3))
	if not _layouts.has(mid) or size.x < 1 or size.y < 1 or size.x > 8192 or size.y > 8192:
		return false
	if _web.get(mid) != size:
		_web[mid] = size
		_on_stream_started(mid, size.x, size.y, SoftwareVideoDecoder.CODEC_MJPEG)
	if _decoders.has(mid):
		_decoders[mid].submit(d.slice(5))
	return true

func _on_stream_started(mid: int, w: int, h: int, codec: int) -> void:
	if not _panels.has(mid) and _panels.size() >= MAX_SCREENS:
		return
	_close_decoder(mid)
	var p: MeshInstance3D = _panels.get(mid)
	if p == null:
		p = MeshInstance3D.new()
		p.script = ScreenPanelScript
		p.set_meta("monitor_id", mid)
		p.max_width = WIDEST
		add_child(p)
		_panels[mid] = p
		if _moved.has(mid):
			p.transform = _moved[mid]
			p.set_meta("moved", true)
	p.set_resolution(w, h, codec)
	_place_screens()
	var sw := SoftwareVideoDecoder.new()
	if sw.open(codec, w, h):  # MJPEG: the copy a host sends its watchers
		_decoders[mid] = sw
	else:
		p.set_placeholder_text("%s shares this in %s, which this headset cannot show." %
			[display_name, CODEC_NAMES.get(codec, "a codec")])

func _on_stream_stopped(mid: int) -> void:
	for m in (_panels.keys() if mid < 0 else [mid]):
		_drop_screen(m)

func _drop_screen(mid: int) -> void:
	_close_decoder(mid)
	if is_instance_valid(_panels.get(mid)):
		if _panels[mid].get_meta("moved", false):
			_moved[mid] = _panels[mid].transform
		_panels[mid].queue_free()
	_panels.erase(mid)
	_web.erase(mid)

func _close_decoder(mid: int) -> void:
	if _decoders.has(mid):
		_decoders[mid].close()
		_decoders.erase(mid)

## Each screen where they have it, unless it was moved by hand here (then it
## only takes their width and curve). One with no layout yet stays hidden (it
## would sit on the floor at their seat).
func _place_screens() -> void:
	for mid in _panels:
		var p: MeshInstance3D = _panels[mid]
		var moved: bool = p.get_meta("moved", false)
		if not moved:
			p.visible = _layouts.has(mid)
		if not _layouts.has(mid):
			continue
		var l: Dictionary = _layouts[mid]
		if p.get_meta("curve", -1.0) != l.curve:
			p.set_meta("curve", l.curve)
			p.set_curvature(l.curve > 0.001, l.curve)
		var w: float = l.w
		if _web.has(mid):  # a tall window fits its cloth too, as the browsers hang it
			w = minf(w, w * 0.6 * _web[mid].x / _web[mid].y)
		if absf(p.panel_width - w) > 0.001:
			p.set_panel_width(w)
		if not moved:
			p.transform = l.xform

## Centre pixel of each screen they share, and their board, for the test harness.
func debug_lines() -> Array:
	var out := []
	if _board:
		out.append("[Immersive-2][TEST] remote board peer=%s shown=%s strokes=%d" % [display_name,
			_board.visible, _board.stroke_count()])
	for mid in _panels:
		var img: Image = _panels[mid].screen_image
		if img and not img.is_empty():
			out.append("[Immersive-2][TEST] remote panel peer=%s mon=%d %dx%d center=%s" % [display_name,
				mid, img.get_width(), img.get_height(),
				img.get_pixel(img.get_width() / 2, img.get_height() / 2).to_html(false)])
	return out

# ---------------------------------------------------------------------------
# Avatar
# ---------------------------------------------------------------------------

func _build_avatar() -> void:
	_head = Node3D.new()
	add_child(_head)
	var skull := SphereMesh.new()
	skull.radius = 0.1
	skull.height = 0.225
	_head.add_child(_part(skull, "skin"))
	# The headset they wear: a rounded visor over the eyes and a strap that
	# rises towards the back of the head.
	var visor := CapsuleMesh.new()
	visor.radius = 0.05
	visor.height = 0.2
	var v := _part(visor, "gear")
	v.transform = Transform3D(Basis(Vector3.BACK, PI / 2.0) * Basis.from_scale(Vector3(1.0, 1.0, 0.72)),
		Vector3(0.0, 0.018, -0.074))
	_head.add_child(v)
	var strap := TorusMesh.new()
	strap.inner_radius = 0.096
	strap.outer_radius = 0.118
	strap.ring_segments = 12
	var st := _part(strap, "gear")
	st.transform = Transform3D(Basis(Vector3.RIGHT, deg_to_rad(-9.0)) * Basis.from_scale(Vector3(1.0, 0.75, 1.0)),
		Vector3(0.0, 0.026, 0.004))
	_head.add_child(st)

	# A bust: rounded shoulders over a chest that narrows to the waist, flatter
	# front to back. It hangs under the head and turns after it (_ease_avatar).
	_torso = Node3D.new()
	add_child(_torso)
	var shoulders := CapsuleMesh.new()
	shoulders.radius = 0.075
	shoulders.height = 0.4
	var sh := _part(shoulders, "cloth")
	sh.transform = Transform3D(Basis(Vector3.BACK, PI / 2.0), Vector3(0.0, -0.035, 0.0))
	_torso.add_child(sh)
	var chest := CylinderMesh.new()
	chest.top_radius = 0.165
	chest.bottom_radius = 0.1
	chest.height = 0.36
	var ch := _part(chest, "cloth")
	# Its top edge stays inside the shoulders (no seam shows).
	ch.transform = Transform3D(Basis.from_scale(Vector3(1.0, 1.0, 0.45)), Vector3(0.0, -0.215, 0.0))
	_torso.add_child(ch)

	for i in 2:
		var hand := Node3D.new()
		hand.visible = false
		add_child(hand)
		# A mitten: a flattened capsule along the pointing direction.
		var mitt := CapsuleMesh.new()
		mitt.radius = 0.042
		mitt.height = 0.135
		var m := _part(mitt, "skin")
		m.transform = Transform3D(Basis(Vector3.RIGHT, PI / 2.0) * Basis.from_scale(Vector3(1.0, 1.0, 0.62)),
			Vector3(0.0, 0.0, 0.015))
		hand.add_child(m)
		_hands.append(hand)

	_label = Label3D.new()
	_label.billboard = BaseMaterial3D.BILLBOARD_ENABLED
	_label.font_size = 48
	_label.pixel_size = 0.0024  # ~11 cm tall: readable from the next seat
	_label.outline_size = 12
	_label.outline_modulate = Color(UiTheme.GROUND, 0.75)
	_label.text = display_name
	add_child(_label)
	_paint()

func _name_label() -> void:
	if _label:
		var bits := [display_name + (" (away)" if away else "")]
		if hand_up:
			bits.append("hand up")
		if not task.is_empty():
			bits.append(task)
		_label.text = "\n".join(bits)

## What the room says of them besides their profile.
func set_presence(is_away: bool, has_hand_up: bool) -> void:
	if is_away != away or has_hand_up != hand_up:
		away = is_away
		hand_up = has_hand_up
		_name_label()

## The cloak and hat they chose, instead of the headset bust.
func _dress(new_hat: int, new_dye: int) -> void:
	new_hat = clampi(new_hat, 0, HAT_TINTS.size() - 1)
	new_dye = clampi(new_dye, 0, DYES.size() - 1)
	if not _head or (new_hat == hat and new_dye == dye):
		return
	if _cloak == null:
		for mi in _head.find_children("*", "MeshInstance3D", true, false) + _torso.find_children("*", "MeshInstance3D", true, false):
			mi.visible = false
		_cloak = _web_part(self, "cloak")
		_web_head = _web_part(_head, "head")
		_web_hat = _web_part(_head, "hat0")
		_shadow = _web_part(self, "shadow")
		_label.vertical_alignment = VERTICAL_ALIGNMENT_BOTTOM
		_shadow.material_override = WebPlace.material(Color("3d4235"), 0.0)
		for i in 2:
			var mitt: MeshInstance3D = _hands[i].get_child(0)
			mitt.mesh = WebPlace.part("hand")
			mitt.transform = Transform3D.IDENTITY
			mitt.remove_meta("role")
	hat = new_hat
	dye = new_dye
	var cloth := Color(DYES[dye])
	var skin := cloth.lerp(Color("d9c3a0"), 0.72)
	_web_hat.mesh = WebPlace.part("hat%d" % hat)
	_cloak.material_override = WebPlace.material(cloth)
	_web_head.material_override = WebPlace.material(skin)
	_web_hat.material_override = WebPlace.material(cloth.darkened(0.14) if HAT_TINTS[hat].is_empty() else Color(HAT_TINTS[hat]))
	for i in 2:
		_hands[i].get_child(0).material_override = _web_head.material_override

func _web_part(under: Node3D, what: String) -> MeshInstance3D:
	var mi := MeshInstance3D.new()
	mi.mesh = WebPlace.part(what)
	mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	under.add_child(mi)
	return mi

## The cloak stands on the floor under the head; a raised hand lifts the
## hat; the shadow reaches further while they are heard.
func _ease_web(delta: float) -> void:
	_cloak.transform = Transform3D(Basis(Vector3.UP, _torso_yaw).scaled(Vector3(1.0, maxf(0.55, _head.position.y / 1.55), 1.0)),
		Vector3(_head.position.x, 0.0, _head.position.z))
	_web_hat.position.y = lerpf(_web_hat.position.y, 0.14 if hand_up else 0.0, 1.0 - exp(-delta / 0.12))
	_call = lerpf(_call, 1.0 if is_speaking() else 0.0, 1.0 - exp(-delta / (0.09 if is_speaking() else 0.4)))
	_shadow.transform = Transform3D(Basis(Vector3.UP, atan2(0.38, 1.5)).scaled_local(Vector3(lerpf(2.4, 6.0, _call), 1.0, 1.0)),
		Vector3(_head.position.x, 0.02, _head.position.z))
	_label.position.y += 0.1 + _web_hat.position.y

## A mesh part; its material is set by _paint() from the role ("skin", "gear", "cloth").
func _part(mesh: Mesh, role: String) -> MeshInstance3D:
	var mi := MeshInstance3D.new()
	mi.mesh = mesh
	mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	mi.set_meta("role", role)
	return mi

func _paint() -> void:
	if not _head:
		return
	var mats := {"skin": _mat(tone, 0.85), "gear": _mat(UiTheme.SURFACE, 0.3),
		"cloth": _mat(tone.lerp(UiTheme.GROUND, 0.42), 0.95)}
	for mi in find_children("*", "MeshInstance3D", true, false):
		if mi.has_meta("role"):
			mi.material_override = mats[mi.get_meta("role")]

static func _mat(c: Color, roughness: float) -> StandardMaterial3D:
	var m := StandardMaterial3D.new()
	m.albedo_color = c
	m.roughness = roughness
	return m

func _ease_avatar(delta: float) -> void:
	if not _posed:
		visible = false
		return
	visible = true
	var k := 1.0 - exp(-delta / POSE_SMOOTH_S)
	_head.transform = _head.transform.interpolate_with(_target_head, k).orthonormalized()
	for i in 2:
		var hand := _hands[i]
		if _hand_seen[i] and not hand.visible:
			hand.transform = _target_hands[i]  # back in view: no sweep from where it vanished
		hand.visible = _hand_seen[i]
		if hand.visible:
			hand.transform = hand.transform.interpolate_with(_target_hands[i], k).orthonormalized()
	_torso_yaw = lerp_angle(_torso_yaw, _yaw_of(_head.basis), 1.0 - exp(-delta / TORSO_SMOOTH_S))
	var turn := Basis(Vector3.UP, _torso_yaw)
	_torso.transform = Transform3D(turn, _head.position + Vector3(0.0, -0.16, 0.0) + turn * Vector3(0.0, 0.0, 0.05))
	_label.position = _head.position + Vector3(0.0, 0.24, 0.0)
	if _cloak:
		_ease_web(delta)
	# Brighter while they talk: who is speaking, seen from anywhere.
	_label.modulate = UiTheme.INK if is_speaking() else Color(UiTheme.INK_2, 0.85)

## The heading (yaw) the basis faces, level.
static func _yaw_of(b: Basis) -> float:
	var fwd := -b.z
	return atan2(-fwd.x, -fwd.z) if Vector2(fwd.x, fwd.z).length_squared() > 1e-6 else 0.0

func _build_voice() -> void:
	var gen := AudioStreamGenerator.new()
	gen.mix_rate = VOICE_RATE
	gen.buffer_length = 0.5
	_voice = AudioStreamPlayer3D.new()
	_voice.stream = gen
	_voice.unit_size = 3.0  # full voice within a seat or so, softer further away
	_voice.max_db = 3.0
	_head.add_child(_voice)
	_voice.play()
	_voice_pb = _voice.get_stream_playback()
	_voice_capacity = _voice_pb.get_frames_available()
	_voice_skips = _voice_pb.get_skips()
