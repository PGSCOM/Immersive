## Where a web room happens: the hilltop floor its browsers draw
## (place/era.glb, written by web/room/era-glb.js from the same geometry), and
## over the cloth what the room is on: the question people answer by walking
## to a side, and how long the focus lasts. Child of Room, in the room frame.

extends Node3D
class_name WebPlace

const SCENE := preload("res://place/era.glb")
const SHADER := preload("res://shaders/era.gdshader")
## Towards the sun, in the room frame (scene.js SUN).
const SUN := Vector3(-0.8142, 0.5428, 0.2063)

## The same in our world, once we have a seat (Room._take_seat()): materials
## made after that use it.
static var sun := SUN
static var _meshes := {}   ## name -> Mesh, from the .glb

var _ground: MeshInstance3D
var _title: Label3D
var _sides: Array[Label3D] = []

func _ready() -> void:
	_ground = MeshInstance3D.new()
	_ground.mesh = part("place")
	_ground.material_override = material(Color.WHITE)
	_ground.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	add_child(_ground)
	_title = _label(150, Vector3(0.0, 5.75, -8.6))
	_title.font = UiTheme.display_font()
	for x in [-4.6, 4.6]:
		var l := _label(130, Vector3(x, 2.6, -8.6))
		l.modulate = Color("f1ecdb")  # in front of the dark hills
		_sides.append(l)

## A mesh of the .glb by name: "place", "cloak", "head", "hand", "shadow", "hat0"...
static func part(what: String) -> Mesh:
	if _meshes.is_empty():
		var s := SCENE.instantiate()
		for n in s.get_children():
			_meshes[str(n.name)] = n.mesh
		s.free()
	return _meshes.get(what)

static func material(tint: Color, lit := 1.0) -> ShaderMaterial:
	var m := ShaderMaterial.new()
	m.shader = SHADER
	m.set_shader_parameter("tint", Vector3(tint.r, tint.g, tint.b))
	m.set_shader_parameter("lit", lit)
	m.set_shader_parameter("room_sun", sun)
	return m

func _label(size: int, at: Vector3) -> Label3D:
	var l := Label3D.new()
	l.font_size = size
	l.pixel_size = 0.0035
	l.outline_size = 0
	l.modulate = Color("1d241f")
	l.position = at
	l.width = 1900.0
	l.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	l.vertical_alignment = VERTICAL_ALIGNMENT_BOTTOM
	add_child(l)
	return l

## In passthrough the real room is the ground.
func set_ground_shown(on: bool) -> void:
	_ground.visible = on

## `question` as the server gives it ({text, no, yes} or null), `counts`
## [no, not sure, yes], minutes of focus left (0: none).
func show_topic(question: Variant, counts: Array, minutes: int) -> void:
	var asked := typeof(question) == TYPE_DICTIONARY
	var lines := []
	if asked:
		lines.append(str(question.get("text", "")).left(140))
	if minutes > 0:
		lines.append("Focus: %d min left" % minutes)
	_title.text = "\n".join(lines)
	for i in 2:
		_sides[i].text = "%s  %d" % [str(question.get(["no", "yes"][i], "")).left(24), counts[i * 2]] if asked else ""
