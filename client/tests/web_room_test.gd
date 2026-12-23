extends SceneTree
## The headset's side of web/room/headset_test.js, which starts it (and the
## server, and plays the phone): the real client in a web room must show the
## phone's person, hear them, hang their screen, take their ink, and answer.

var fails := 0

func check(cond: bool, what: String) -> void:
	print(("ok   " if cond else "FAIL ") + what)
	if not cond:
		fails += 1

func until(test: Callable, seconds := 12.0) -> bool:
	var end := Time.get_ticks_msec() + int(seconds * 1000)
	while Time.get_ticks_msec() < end:
		if test.call():
			return true
		await process_frame
	return false

func _initialize() -> void:
	_run()

func _run() -> void:
	var main: Node = load("res://scenes/main.tscn").instantiate()
	main.name = "Main"
	root.add_child(main)
	await process_frame
	var room: Room = main.room
	check(await until(func(): return room.state == Room.State.IN), "in the web room")
	check(await until(func(): return room._people.size() == 1), "the phone is there")
	if room._people.is_empty():
		print("RESULT fails=%d" % (fails + 1))
		quit(1)
		return
	var p: Participant = room._people.values()[0]
	check(p.display_name == "Marta" and p.hat == 2 and p.dye == 2, "dressed as they chose -> %s %d %d" % [p.display_name, p.hat, p.dye])
	check(await until(func(): return p._panels.size() == 1 and p._panels[0].visible), "their screen hangs")
	var cloth: Vector3 = room.to_local(p._panels[0].global_position) if p._panels.has(0) else Vector3.ZERO
	check(cloth.distance_to(Vector3(0, 2.9, -8.55)) < 0.05 and p._panels.has(0) and absf(p._panels[0].panel_width - 6.2) < 0.01,
		"on the cloth, full size -> %s" % cloth)
	check(await until(func(): return p.is_speaking()), "their voice is heard")
	check(await until(func(): return main.whiteboard.stroke_count() == 2), "what they draw lands on our board -> %d" % main.whiteboard.stroke_count())
	check(await until(func(): return p.hand_up), "their hand is up")
	check(await until(func(): return typeof(room.web_info.get("question")) == TYPE_DICTIONARY), "a question is on the floor")
	room.raise_hand(true)
	check(await until(func(): return room.hand_is_up()), "ours goes up")
	await create_timer(1.0).timeout
	check(room._profile.get("stance", 0) == 0, "standing still answers nothing")
	for a in OS.get_cmdline_user_args():
		if a.begins_with("--shot="):
			main.whiteboard.visible = false
			main.ui_overlay.set_shown(false)
			# From behind our seat, as the browser looks: both people and the cloth.
			main.set_process(false)
			main.xr_camera.look_at_from_position(room.to_global(Vector3(1.5, 2.6, 7.5)), room.to_global(Vector3(0, 1.7, -6)))
			await create_timer(0.5).timeout
			root.get_texture().get_image().save_png(a.get_slice("=", 1))
	# Three metres to the right of the floor's middle.
	main.xr_origin.global_position += room.to_global(Vector3(3, 0, 0)) - Vector3(main.xr_camera.global_position.x, room.global_position.y, main.xr_camera.global_position.z)
	check(await until(func(): return room._profile.get("stance", 0) == 1), "walking to the right answers yes")
	await create_timer(0.5).timeout
	room.leave()
	check(room.transform == Transform3D.IDENTITY and room.web_place == null, "leaving puts our own place back")
	await create_timer(0.3).timeout
	print("RESULT fails=%d" % fails)
	main.queue_free()
	await process_frame
	quit(1 if fails else 0)
