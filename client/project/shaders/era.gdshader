// The hilltop of a web room and the people on it, lit as web/room/public/
// scene.js lights them (same sun, same sky, same distance haze), so everyone
// sees the same evening. Worked out in display values, as the browser does.

shader_type spatial;
render_mode unshaded, cull_disabled, shadows_disabled;

uniform vec3 tint = vec3(1.0);
uniform float lit = 1.0;
uniform bool haze = true;
// Towards the sun, in our world: the room turns about our seat, and its sun
// with it (WebPlace.sun).
uniform vec3 room_sun = vec3(-0.8142, 0.5428, 0.2063);

const vec3 HAZE = vec3(0.639, 0.643, 0.525);

varying vec3 at;
varying vec3 paint;

void vertex() {
	paint = COLOR.rgb;
	at = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz;
}

void fragment() {
	vec3 n = normalize((INV_VIEW_MATRIX * vec4(NORMAL, 0.0)).xyz);
	vec3 sun = normalize(room_sun);
	vec3 sky = mix(vec3(0.45, 0.43, 0.35), vec3(0.60, 0.67, 0.66), n.y * 0.5 + 0.5);
	vec3 light = sky * 0.92 + vec3(0.94, 0.81, 0.58) * max(dot(n, sun), 0.0) * 0.82;
	vec3 c = paint * tint;
	c = mix(c, c * light, lit);
	if (haze) {
		c = mix(c, HAZE, smoothstep(45.0, 250.0, distance(at, CAMERA_POSITION_WORLD)) * 0.72);
	}
	c = clamp(c, 0.0, 1.0);
	ALBEDO = OUTPUT_IS_SRGB ? c : pow(c, vec3(2.2));
}
