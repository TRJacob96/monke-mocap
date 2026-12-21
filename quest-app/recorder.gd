class_name Recorder
extends RefCounted
## Take recording / playback / persistence / glTF export.

signal changed

var rig: MonkeRig
var takes: Array = []          # dictionaries
var state := "idle"            # idle | countdown | recording | playing | paused
var fps := 30
var count := 0
var acc := 0.0
var cd := 0.0
var cur: Dictionary = {}
var sel := -1
var t := 0.0
var loop := true

const DIR := "user://takes"
const OUT := "user://exports"


func _init(r: MonkeRig) -> void:
	rig = r
	DirAccess.make_dir_recursive_absolute(DIR)
	DirAccess.make_dir_recursive_absolute(OUT)


func load_all() -> void:
	takes.clear()
	for f in DirAccess.get_files_at(DIR):
		if f.ends_with(".take"):
			var fa := FileAccess.open(DIR + "/" + f, FileAccess.READ)
			if fa:
				var d = fa.get_var()
				if d is Dictionary and d.has("frames"):
					takes.append(d)
	takes.sort_custom(func(a, b): return a["created"] < b["created"])
	sel = takes.size() - 1
	changed.emit()


func selected() -> Dictionary:
	return takes[sel] if sel >= 0 and sel < takes.size() else {}


func duration() -> float:
	if state == "recording":
		return count / float(fps)
	var s := selected()
	return s["count"] / float(s["fps"]) if not s.is_empty() else 0.0


func is_busy_recording() -> bool:
	return state == "recording" or state == "countdown"


func toggle_record() -> void:
	if state == "idle" or state == "paused":
		stop_playback()
		state = "countdown"
		cd = 3.0
		changed.emit()
	else:
		stop_recording()


func start_recording() -> void:
	state = "recording"
	cur = {"id": "take_%d" % Time.get_unix_time_from_system(), "name": "Take %03d" % (takes.size() + 1), "created": Time.get_unix_time_from_system(),
		"fps": fps, "scale": rig.scale.x, "frame_size": rig.frame_size, "frames": PackedFloat32Array(), "count": 0}
	count = 0
	acc = 0.0
	changed.emit()


func stop_recording() -> void:
	if state == "countdown":
		state = "idle"
		changed.emit()
		return
	if state != "recording":
		return
	state = "idle"
	if cur["count"] >= 2:
		takes.append(cur)
		sel = takes.size() - 1
		_save(cur)
	cur = {}
	changed.emit()


func _save(d: Dictionary) -> void:
	var fa := FileAccess.open("%s/%s.take" % [DIR, d["id"]], FileAccess.WRITE)
	if fa:
		fa.store_var(d)


func tick(dt: float) -> void:
	if state == "countdown":
		cd -= dt
		if cd <= 0.0:
			start_recording()
	elif state == "recording":
		acc += dt
		var step := 1.0 / fps
		while acc >= step:
			acc -= step
			cur["frames"].append_array(rig.get_frame())
			cur["count"] += 1
			count = cur["count"]


## drives the rig during playback; returns true if it did
func play_tick(dt: float) -> bool:
	var s := selected()
	if state != "playing" or s.is_empty():
		return false
	t += dt
	var dur: float = s["count"] / float(s["fps"])
	if t >= dur:
		if loop:
			t = fmod(t, dur)
		else:
			t = dur
			state = "paused"
			changed.emit()
	rig.set_frame_lerp(s["frames"], s["count"], t, s["fps"])
	return true


func play() -> void:
	var s := selected()
	if s.is_empty() or is_busy_recording():
		return
	state = "playing"
	rig.set_rig_scale(s["scale"])
	changed.emit()


func pause() -> void:
	if state == "playing":
		state = "paused"
		changed.emit()


func toggle_play() -> void:
	if state == "playing":
		pause()
	else:
		play()


func stop_playback() -> void:
	if state == "playing" or state == "paused":
		state = "idle"
		changed.emit()


func select(i: int) -> void:
	if takes.is_empty():
		return
	sel = posmod(i, takes.size())
	t = 0.0
	changed.emit()


func remove(i: int) -> void:
	if i < 0 or i >= takes.size():
		return
	DirAccess.remove_absolute("%s/%s.take" % [DIR, takes[i]["id"]])
	takes.remove_at(i)
	sel = mini(sel, takes.size() - 1)
	state = "idle"
	changed.emit()


# ---------------------------------------------------------------- export
func file_base(d: Dictionary) -> String:
	return "monke_" + String(d["name"]).to_lower().replace(" ", "_")


## Writes <name>.glb (mesh + skeleton + animation clip). Returns the absolute path, or "" on failure.
func export_glb(d: Dictionary) -> String:
	var scene: Node = (load("res://assets/monke.glb") as PackedScene).instantiate()
	scene.name = "MonkeRig"
	if scene is Node3D:
		scene.scale = Vector3.ONE * float(d["scale"])
	var sk: Skeleton3D = scene.find_children("*", "Skeleton3D", true, false)[0]
	MonkeRig.normalize_scale(scene, sk)
	var n: int = d["frame_size"]
	var cnt: int = d["count"]
	var fr: PackedFloat32Array = d["frames"]
	var f_rate := float(d["fps"])
	var anim := Animation.new()
	anim.length = (cnt - 1) / f_rate
	anim.loop_mode = Animation.LOOP_NONE
	var skel_path := String(scene.get_path_to(sk))
	var ab: PackedInt32Array = rig.anim_bones
	for bi in ab.size():
		var bone_name := sk.get_bone_name(ab[bi])
		var tr := anim.add_track(Animation.TYPE_ROTATION_3D)
		anim.track_set_path(tr, NodePath("%s:%s" % [skel_path, bone_name]))
		for f in cnt:
			var o := f * n + bi * 4
			anim.rotation_track_insert_key(tr, f / f_rate, Quaternion(fr[o], fr[o + 1], fr[o + 2], fr[o + 3]).normalized())
	var po := ab.size() * 4
	var tp := anim.add_track(Animation.TYPE_POSITION_3D)
	anim.track_set_path(tp, NodePath("%s:%s" % [skel_path, sk.get_bone_name(ab[0])]))
	for f in cnt:
		var o := f * n + po
		anim.position_track_insert_key(tp, f / f_rate, Vector3(fr[o], fr[o + 1], fr[o + 2]))
	var so := po + 3
	for si in rig.scale_bones.size():
		var varies := false
		for f in cnt:
			if absf(fr[f * n + so + si] - 1.0) > 1e-3:
				varies = true
				break
		if varies:
			var ts := anim.add_track(Animation.TYPE_SCALE_3D)
			anim.track_set_path(ts, NodePath("%s:%s" % [skel_path, sk.get_bone_name(rig.scale_bones[si])]))
			for f in cnt:
				anim.scale_track_insert_key(ts, f / f_rate, Vector3(1, fr[f * n + so + si], 1))
	var lib := AnimationLibrary.new()
	lib.add_animation(String(d["name"]).replace(" ", "_"), anim)
	var ap := AnimationPlayer.new()
	ap.name = "AnimationPlayer"
	scene.add_child(ap)
	ap.owner = scene
	ap.add_animation_library("", lib)
	var doc := GLTFDocument.new()
	var state_ := GLTFState.new()
	var err := doc.append_from_scene(scene, state_)
	var path := "%s/%s.glb" % [OUT, file_base(d)]
	if err == OK:
		err = doc.write_to_filesystem(state_, path)
	scene.free()
	if err != OK:
		push_error("glTF export failed: %d" % err)
		return ""
	return ProjectSettings.globalize_path(path)


func export_json(d: Dictionary) -> String:
	var names: Array = []
	for b in rig.anim_bones:
		names.append(rig.skel.get_bone_name(b))
	var frames: Array = []
	var n: int = d["frame_size"]
	for f in d["count"]:
		var row: Array = []
		for k in n:
			row.append(snappedf(d["frames"][f * n + k], 0.00001))
		frames.append(row)
	var obj := {"format": "monke-mocap-v1", "name": d["name"], "fps": d["fps"], "rigScale": d["scale"], "bones": names,
		"layout": "quat(xyzw) per bone, torso position xyz, scaleY x4 (upperArmL, upperArmR, handL, handR)", "frames": frames}
	var path := "%s/%s.json" % [OUT, file_base(d)]
	var fa := FileAccess.open(path, FileAccess.WRITE)
	if fa == null:
		return ""
	fa.store_string(JSON.stringify(obj))
	return ProjectSettings.globalize_path(path)
