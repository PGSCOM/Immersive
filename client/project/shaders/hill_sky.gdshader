// The evening sky over a web room's hilltop: the browser's own
// (web/room/public/scene.js, SKY_FS), so the hills fade into the same haze.
// Static, like sky.gdshader.

shader_type sky;

// Towards the sunset, in our world (WebPlace.sun).
uniform vec3 room_sun = vec3(-0.8142, 0.5428, 0.2063);
uniform vec3 east : source_color = vec3(0.70, 0.68, 0.54);
uniform vec3 sunset : source_color = vec3(0.83, 0.71, 0.49);
uniform vec3 middle : source_color = vec3(0.64, 0.64, 0.525);
uniform vec3 top : source_color = vec3(0.435, 0.522, 0.482);

void sky() {
	vec3 d = normalize(EYEDIR);
	float west = 0.5 + 0.5 * dot(normalize(d.xz + vec2(1e-5)), normalize(room_sun.xz));
	vec3 c = mix(mix(east, sunset, west), middle, smoothstep(0.02, 0.2, d.y));
	c = mix(c, top, smoothstep(0.14, 0.75, d.y));
	float n = fract(52.9829189 * fract(dot(FRAGCOORD.xy, vec2(0.06711056, 0.00583715))));
	COLOR = c + (n - 0.5) / 110.0;
}
