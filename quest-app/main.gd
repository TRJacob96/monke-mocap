extends Node3D
## Monke Mocap (Quest APK). Gorilla Tag rig + map, VR menu, mocap recorder, .glb export.

const MODE_LABEL := {"monke": "Monke", "walk": "Walk", "fly": "Fly"}

var origin: XROrigin3D
var cam: XRCamera3D
var ctrl := {}     # "L"/"R" -> grip controller
var aim := {}      # "L"/"R" -> aim controller (laser)
var rig: MonkeRig
var loco: Loco
var rec: Recorder
var menu: VRMenu
var httpd: Httpd
var map_root: Node3D
var spawns: Array = []
var cfg := {"scale": 0.7, "color": Color.WHITE, "mode": "monke", "spawn": 0, "hx": 0.0, "hy": 0.0, "hz": 0.0}
var xr_on := false
var hud: Label3D
var toast_t := 0.0
var toast_text := ""
var auto_fit_t := 0.0
var prev_btn := {"L": {}, "R": {}}
var mon := {"on": false}
var thumb := {"L": 0.0, "R": 0.0}
var last_pose := {}
var menu_opened := false
var boot_t := 0.0


func _ready() -> void:
	_load_cfg()
	_setup_xr()
	_setup_environment()
	_setup_world()
	_setup_rig()
	_setup_hud()
	rec = Recorder.new(rig)
	rec.changed.connect(func(): if menu: menu.refresh())
	rec.load_all()
	loco = Loco.new(origin)
	loco.set_mode(cfg["mode"])
	_find_spawns()
	loco.spawn = spawns[clampi(cfg["spawn"], 0, spawns.size() - 1)]["pos"]
	loco.respawn()
	httpd = Httpd.new()
	add_child(httpd)
	_setup_menu()
	_setup_monitor()
	rig.reset_to_rest()
	print("Monke Mocap ready. XR=", xr_on, " spawns=", spawns.size(), " takes=", rec.takes.size())


# ------------------------------------------------------------------ setup
func _setup_xr() -> void:
	origin = XROrigin3D.new()
	add_child(origin)
	cam = XRCamera3D.new()
	cam.near = 0.05
	cam.far = 1500.0
	origin.add_child(cam)
	for pair in [["L", "left_hand"], ["R", "right_hand"]]:
		var g := XRController3D.new()
		g.tracker = pair[1]
		g.pose = "grip"
		origin.add_child(g)
		ctrl[pair[0]] = g
		var a := XRController3D.new()
		a.tracker = pair[1]
		a.pose = "aim"
		origin.add_child(a)
		aim[pair[0]] = a
	var xr := XRServer.find_interface("OpenXR")
	if xr and xr.is_initialized():
		xr_on = true
		get_viewport().use_xr = true
		DisplayServer.window_set_vsync_mode(DisplayServer.VSYNC_DISABLED)
		var rates = xr.get_available_display_refresh_rates()
		if rates.size() > 0:
			xr.display_refresh_rate = rates.max() if rates.max() <= 90.0 else 90.0
		xr.render_target_size_multiplier = 1.0


func _setup_environment() -> void:
	var we := WorldEnvironment.new()
	var env := Environment.new()
	env.background_mode = Environment.BG_SKY
	var sky := Sky.new()
	var sm := ProceduralSkyMaterial.new()
	sm.sky_top_color = Color(0.28, 0.56, 0.86)
	sm.sky_horizon_color = Color(0.82, 0.9, 0.95)
	sm.ground_horizon_color = Color(0.82, 0.9, 0.95)
	sm.ground_bottom_color = Color(0.25, 0.3, 0.28)
	sky.sky_material = sm
	sky.radiance_size = Sky.RADIANCE_SIZE_32
	env.sky = sky
	env.ambient_light_source = Environment.AMBIENT_SOURCE_COLOR
	env.ambient_light_color = Color(0.85, 0.88, 0.9)
	env.ambient_light_energy = 0.9
	we.environment = env
	add_child(we)
	var sun := DirectionalLight3D.new()
	sun.rotation_degrees = Vector3(-55, 35, 0)
	sun.light_energy = 0.9
	add_child(sun)


func _setup_world() -> void:
	map_root = (load("res://assets/map.glb") as PackedScene).instantiate()
	add_child(map_root)
	# collision from all opaque geometry (one trimesh, both sides solid)
	var faces := PackedVector3Array()
	for mi in map_root.find_children("*", "MeshInstance3D", true, false):
		var m: MeshInstance3D = mi
		var mat := m.get_active_material(0)
		if mat is BaseMaterial3D and (mat as BaseMaterial3D).transparency != BaseMaterial3D.TRANSPARENCY_DISABLED:
			continue
		var xf := m.global_transform
		var f := m.mesh.get_faces()
		if xf.is_equal_approx(Transform3D.IDENTITY):
			faces.append_array(f)
		else:
			for v in f:
				faces.append(xf * v)
	var shape := ConcavePolygonShape3D.new()
	shape.backface_collision = true
	shape.set_faces(faces)
	var body := StaticBody3D.new()
	body.collision_layer = 1
	var cs := CollisionShape3D.new()
	cs.shape = shape
	body.add_child(cs)
	add_child(body)


func _setup_rig() -> void:
	rig = MonkeRig.new()
	add_child(rig)
	rig.setup((load("res://assets/monke.glb") as PackedScene).instantiate())
	rig.set_rig_scale(cfg["scale"])
	rig.set_color(cfg["color"])
	rig.set_hand_offset(cfg["hx"], cfg["hy"], cfg["hz"])


func _setup_hud() -> void:
	hud = Label3D.new()
	hud.position = Vector3(-0.16, 0.13, -0.6)
	hud.pixel_size = 0.0007
	hud.font_size = 90
	hud.outline_size = 24
	hud.no_depth_test = true
	hud.render_priority = 100
	hud.modulate = Color(1, 0.23, 0.19)
	hud.visible = false
	cam.add_child(hud)


func _find_spawns() -> void:
	var defs := [["Forest meadow", -34.0, 10.0], ["Stump top", 3.0, -13.0], ["Forest south", -20.0, 40.0], ["Canyon floor", -5.0, -70.0], ["Forest north", -15.0, -22.0]]
	for d in defs:
		var y = loco.ground_y(d[1], 80.0, d[2])
		if y != null:
			spawns.append({"name": d[0], "pos": Vector3(d[1], y + 0.05, d[2])})
	if spawns.is_empty():
		spawns.append({"name": "Origin", "pos": Vector3(0, 2, 0)})


func _setup_menu() -> void:
	menu = VRMenu.new()
	add_child(menu)
	var tone_green := Color(0.12, 0.48, 0.32)
	var cur := func(): return rec.selected()
	var has_take := func(): return not rec.selected().is_empty()
	menu.info_fn = func():
		var s: String = "Ready"
		match rec.state:
			"recording": s = "RECORDING  %s" % _fmt(rec.count / float(rec.fps))
			"countdown": s = "Starting in %d..." % ceili(rec.cd)
			"playing": s = "Playing  %s / %s" % [_fmt(rec.t), _fmt(rec.duration())]
			"paused": s = "Paused"
		var url := ""
		if httpd and httpd.running and not httpd.urls().is_empty():
			url = "\nTakes online: " + httpd.urls()[0]
		return "%s\n%d takes saved | rig scale %.2f%s" % [s, rec.takes.size(), cfg["scale"], url]
	var rows := [
		[{"label": func(): return "STOP" if rec.is_busy_recording() else "RECORD", "action": func(): rec.toggle_record(), "active": func(): return rec.is_busy_recording(), "font": 36},
		 {"label": func(): return "PAUSE" if rec.state == "playing" else "PLAY TAKE", "action": func(): rec.toggle_play(),
			"enabled": func(): return has_take.call() and not rec.is_busy_recording(), "active": func(): return rec.state == "playing", "tone": tone_green, "font": 36}],
		[{"label": "<", "w": 0.5, "action": func(): rec.select(rec.sel - 1), "enabled": func(): return rec.takes.size() > 1},
		 {"label": func(): var c: Dictionary = cur.call(); return "%s  %s" % [c["name"], _fmt(c["count"] / float(c["fps"]))] if not c.is_empty() else "no takes yet", "w": 1.6, "action": func(): pass, "enabled": func(): return false, "font": 28},
		 {"label": ">", "w": 0.5, "action": func(): rec.select(rec.sel + 1), "enabled": func(): return rec.takes.size() > 1}],
		[{"label": "Export .glb", "action": func(): _export(), "enabled": func(): return has_take.call()},
		 {"label": "Delete take", "action": func(): rec.remove(rec.sel), "enabled": func(): return has_take.call()}],
		[{"label": func(): return "Move: " + MODE_LABEL[loco.mode], "action": func(): _cycle_mode()},
		 {"label": "Respawn", "action": func(): loco.respawn()}],
		[{"label": "-", "w": 0.5, "action": func(): _set_scale(maxf(0.35, cfg["scale"] - 0.05))},
		 {"label": "Auto-fit (T-pose)", "w": 1.6, "action": func(): menu.hide_menu(); auto_fit_t = 4.0, "font": 28},
		 {"label": "+", "w": 0.5, "action": func(): _set_scale(minf(1.2, cfg["scale"] + 0.05))}],
		[{"label": func(): return "Monitor: " + ("ON" if mon["on"] else "off"), "action": func(): _set_monitor(not mon["on"]), "active": func(): return mon["on"], "tone": tone_green},
		 {"label": func(): return "Spot: " + String(spawns[cfg["spawn"]]["name"]), "action": func(): _next_spawn(), "font": 26}],
		[{"label": "X-", "action": func(): _trim("hx", -15.0), "font": 26}, {"label": "X+", "action": func(): _trim("hx", 15.0), "font": 26},
		 {"label": "Y-", "action": func(): _trim("hy", -15.0), "font": 26}, {"label": "Y+", "action": func(): _trim("hy", 15.0), "font": 26},
		 {"label": "Z-", "action": func(): _trim("hz", -15.0), "font": 26}, {"label": "Z+", "action": func(): _trim("hz", 15.0), "font": 26}],
		[{"label": "Close menu  (B)", "action": func(): menu.hide_menu(), "font": 26}],
	]
	menu.build(self, rows)


func _setup_monitor() -> void:
	var vp := SubViewport.new()
	vp.size = Vector2i(512, 640)
	vp.render_target_update_mode = SubViewport.UPDATE_DISABLED
	add_child(vp)
	var c := Camera3D.new()
	c.cull_mask = 2
	c.fov = 38
	var env := Environment.new()
	env.background_mode = Environment.BG_COLOR
	env.background_color = Color(0.09, 0.13, 0.17)
	env.ambient_light_source = Environment.AMBIENT_SOURCE_COLOR
	env.ambient_light_color = Color(0.9, 0.9, 0.9)
	c.environment = env
	vp.add_child(c)
	var q := MeshInstance3D.new()
	var qm := QuadMesh.new()
	qm.size = Vector2(0.9, 0.9 * 640.0 / 512.0)
	q.mesh = qm
	var m := StandardMaterial3D.new()
	m.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
	m.albedo_texture = vp.get_texture()
	m.cull_mode = BaseMaterial3D.CULL_DISABLED
	q.material_override = m
	q.scale.x = -1.0
	q.visible = false
	add_child(q)
	mon["vp"] = vp
	mon["cam"] = c
	mon["quad"] = q


# ------------------------------------------------------------------ actions
func _fmt(sec: float) -> String:
	return "%d:%04.1f" % [int(sec) / 60, fmod(sec, 60.0)]


func _load_cfg() -> void:
	var f := ConfigFile.new()
	if f.load("user://settings.cfg") == OK:
		for k in cfg.keys():
			cfg[k] = f.get_value("s", k, cfg[k])


func _save_cfg() -> void:
	var f := ConfigFile.new()
	for k in cfg.keys():
		f.set_value("s", k, cfg[k])
	f.save("user://settings.cfg")


func toast(text: String, secs := 4.0) -> void:
	toast_text = text
	toast_t = secs


func _cycle_mode() -> void:
	cfg["mode"] = loco.cycle_mode()
	_save_cfg()
	menu.refresh()
	toast("Movement: " + MODE_LABEL[loco.mode], 2.0)


func _set_scale(s: float) -> void:
	cfg["scale"] = snappedf(s, 0.01)
	rig.set_rig_scale(cfg["scale"])
	_save_cfg()
	menu.refresh()


func _trim(k: String, d: float) -> void:
	cfg[k] = wrapf(cfg[k] + d, -180.0, 180.0)
	rig.set_hand_offset(cfg["hx"], cfg["hy"], cfg["hz"])
	_save_cfg()
	toast("Wrist trim  X %d  Y %d  Z %d" % [cfg["hx"], cfg["hy"], cfg["hz"]], 2.0)


func _next_spawn() -> void:
	cfg["spawn"] = (cfg["spawn"] + 1) % spawns.size()
	loco.spawn = spawns[cfg["spawn"]]["pos"]
	loco.respawn()
	_save_cfg()
	menu.refresh()


func _set_monitor(on: bool) -> void:
	mon["on"] = on
	mon["quad"].visible = on
	mon["vp"].render_target_update_mode = SubViewport.UPDATE_ALWAYS if on else SubViewport.UPDATE_DISABLED
	if on:
		var head := cam.global_position
		var f: Vector3 = cam.global_basis * Vector3(0, 0, -1)
		f.y = 0.0
		f = f.normalized()
		var p := head + f * 2.0
		p.y = head.y - 0.1
		(mon["quad"] as Node3D).global_position = p
		(mon["quad"] as Node3D).look_at(Vector3(head.x, p.y, head.z), Vector3.UP, true)
		(mon["quad"] as Node3D).scale.x = -1.0
		(mon["cam"] as Camera3D).global_position = p + Vector3(0, 0.05, 0)
	menu.refresh()


func _export() -> void:
	var d := rec.selected()
	if d.is_empty():
		return
	toast("Exporting...", 2.0)
	var path := rec.export_glb(d)
	rec.export_json(d)
	if path == "":
		toast("Export failed", 5.0)
		return
	# best effort: also copy to the public Downloads folder
	var dl := OS.get_system_dir(OS.SYSTEM_DIR_DOWNLOADS)
	if dl != "":
		DirAccess.copy_absolute(path, dl + "/" + path.get_file())
	httpd.start()
	var u := httpd.urls()
	menu.refresh()
	toast("Saved %s\nOpen %s on your phone/PC (same Wi-Fi)" % [path.get_file(), u[0] if not u.is_empty() else "http://<quest-ip>:8080"], 9.0)


func _do_auto_fit() -> void:
	var span: float = last_pose["L"]["pos"].distance_to(last_pose["R"]["pos"])
	if span < 0.6:
		toast("Hold both controllers out to the sides", 3.0)
		return
	var saved := rig.scale.x
	rig.set_rig_scale(1.0)
	var uL := rig.bone_world_pos(rig.arm["L"]["upper"])
	var uR := rig.bone_world_pos(rig.arm["R"]["upper"])
	var reach := 0.0
	for s in ["L", "R"]:
		var a: Dictionary = rig.arm[s]
		reach += rig.bone_world_pos(a["upper"]).distance_to(rig.bone_world_pos(a["fore"])) + rig.bone_world_pos(a["fore"]).distance_to(rig.bone_world_pos(a["hand"]))
	var rig_span := uL.distance_to(uR) + reach
	var s := clampf((span - 0.1) / rig_span, 0.35, 1.2)
	rig.set_rig_scale(saved)
	_set_scale(s)
	toast("Rig scale set to %.2f" % cfg["scale"], 3.0)


# ------------------------------------------------------------------ frame
func _hand_state(h: String) -> Dictionary:
	var c: XRController3D = ctrl[h]
	var a: XRController3D = aim[h]
	var st := {"has": c.get_has_tracking_data()}
	var xf := c.global_transform
	st["pos"] = xf.origin
	st["quat"] = xf.basis.get_rotation_quaternion()
	st["trigger"] = c.get_float("trigger")
	st["grip"] = c.get_float("grip")
	var v := c.get_vector2("primary")
	st["sx"] = v.x
	st["sy"] = v.y
	st["stick"] = c.is_button_pressed("primary_click")
	st["A"] = c.is_button_pressed("ax_button")
	st["B"] = c.is_button_pressed("by_button")
	var touched: bool = c.is_button_pressed("primary_touch") or c.is_button_pressed("ax_touch") or c.is_button_pressed("by_touch") or st["A"] or st["B"] or st["stick"]
	thumb[h] = lerpf(thumb[h], 1.0 if touched else 0.0, 0.4)
	st["thumb"] = thumb[h]
	var axf := a.global_transform
	st["ray_o"] = axf.origin
	st["ray_d"] = (axf.basis * Vector3(0, 0, -1)).normalized()
	return st


func _edge(h: String, k: String, cur: bool) -> bool:
	var was: bool = prev_btn[h].get(k, false)
	prev_btn[h][k] = cur
	return cur and not was


var pose_checked := false
var pose_check_t := 0.0


## The default action map names its pose actions grip_pose / aim_pose; make sure our controllers are bound to a pose that exists.
func _fix_pose_names() -> void:
	var all_ok := true
	for h in ["L", "R"]:
		var tr := XRServer.get_tracker("left_hand" if h == "L" else "right_hand") as XRPositionalTracker
		if tr == null:
			all_ok = false
			continue
		for pair in [[ctrl[h], "grip"], [aim[h], "aim"]]:
			var c: XRController3D = pair[0]
			if tr.has_pose(pair[1]):
				c.pose = pair[1]
			elif tr.has_pose(pair[1] + "_pose"):
				c.pose = pair[1] + "_pose"
			else:
				all_ok = false
	pose_checked = all_ok


func _process(dt: float) -> void:
	boot_t += dt
	if xr_on and not pose_checked:
		pose_check_t += dt
		if pose_check_t > 0.5:
			pose_check_t = 0.0
			_fix_pose_names()
	var L := _hand_state("L")
	var R := _hand_state("R")
	# buttons
	if _edge("R", "A", R["A"]):
		rec.toggle_record()
	if _edge("R", "B", R["B"]):
		menu.toggle(cam.global_position, cam.global_basis.get_rotation_quaternion())
	if _edge("L", "A", L["A"]):
		rec.toggle_play()
	if _edge("L", "B", L["B"]):
		_cycle_mode()
	var both_sticks: bool = _edge("L", "stick", L["stick"]) and R["stick"]
	if both_sticks:
		loco.respawn()
	if not menu_opened and boot_t > 1.5 and xr_on:
		menu_opened = true
		menu.show_menu(cam.global_position, cam.global_basis.get_rotation_quaternion())

	# locomotion (moves the XR origin), then re-read poses
	var head_q := cam.global_basis.get_rotation_quaternion()
	loco.update(dt, {"head_pos": cam.global_position, "head_q": head_q, "L": L, "R": R, "jump": R["A"]})
	L = _hand_state("L")
	R = _hand_state("R")
	var hand_l: Vector3 = L["pos"]
	var hand_r: Vector3 = R["pos"]
	if loco.mode == "monke":
		hand_l = loco.hand_world["L"]
		hand_r = loco.hand_world["R"]
	var pose := {
		"head": {"pos": cam.global_position, "quat": cam.global_basis.get_rotation_quaternion()},
		"L": {"pos": hand_l, "quat": L["quat"], "trigger": L["trigger"], "grip": L["grip"], "thumb": L["thumb"]},
		"R": {"pos": hand_r, "quat": R["quat"], "trigger": R["trigger"], "grip": R["grip"], "thumb": R["thumb"]},
	}
	last_pose = pose

	if not rec.play_tick(dt):
		if rec.state != "paused":
			rig.solve(pose, dt)
	rec.tick(dt)

	# overlays
	var txt := ""
	match rec.state:
		"countdown":
			txt = str(ceili(rec.cd))
			hud.modulate = Color(1, 0.84, 0.04)
		"recording":
			txt = "REC " + _fmt(rec.count / float(rec.fps))
			hud.modulate = Color(1, 0.23, 0.19)
		"playing":
			txt = "PLAY " + _fmt(rec.t)
			hud.modulate = Color(0.2, 0.84, 0.29)
	if auto_fit_t > 0.0:
		auto_fit_t -= dt
		txt = "T-POSE  %d" % ceili(auto_fit_t)
		hud.modulate = Color(0.39, 0.82, 1.0)
		if auto_fit_t <= 0.0:
			_do_auto_fit()
	if toast_t > 0.0:
		toast_t -= dt
		if txt == "":
			txt = toast_text
			hud.modulate = Color(0.9, 1, 0.92)
	hud.text = txt
	hud.visible = txt != ""

	menu.tick(dt)
	menu.pointer({
		"L": {"o": L["ray_o"], "d": L["ray_d"], "trigger": L["trigger"]} if L["has"] else null,
		"R": {"o": R["ray_o"], "d": R["ray_d"], "trigger": R["trigger"]} if R["has"] else null,
	})

	if mon["on"]:
		var target := rig.bone_world_pos(rig.head) - Vector3(0, 0.18 * rig.scale.x, 0)
		var mc: Camera3D = mon["cam"]
		mc.global_position.y = lerpf(mc.global_position.y, target.y + 0.05, 0.2)
		mc.look_at(target, Vector3.UP)
