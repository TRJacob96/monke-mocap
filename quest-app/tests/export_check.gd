extends SceneTree
func _init():
	var m = load("res://main.tscn").instantiate()
	root.add_child(m)
	for i in 3: await process_frame
	var rig: MonkeRig = m.rig
	var rec: Recorder = m.rec
	rig.set_rig_scale(0.7)
	var pose := {"head": {"pos": Vector3(0, 1.5, 0), "quat": Quaternion.IDENTITY},
		"L": {"pos": Vector3.ZERO, "quat": rig.hand_map["L"].inverse(), "trigger": 0.0, "grip": 0.0, "thumb": 0.0},
		"R": {"pos": Vector3.ZERO, "quat": rig.hand_map["R"].inverse(), "trigger": 0.0, "grip": 0.0, "thumb": 0.0}}
	rec.takes.clear()
	rec.fps = 30
	rec.start_recording()
	for f in 90:
		var ph := f * 0.12
		pose["head"]["pos"] = Vector3(0.3 * sin(ph * 0.3), 1.5, -0.1 * f * 0.03)
		pose["head"]["quat"] = Quaternion.from_euler(Vector3(0.1 * sin(ph), 0.5 * sin(ph * 0.5), 0))
		pose["L"]["pos"] = pose["head"]["pos"] + Vector3(-0.3, -0.6 + 0.1 * sin(ph), -0.25 - 0.3 * sin(ph))
		pose["R"]["pos"] = pose["head"]["pos"] + Vector3(0.3, -0.6 + 0.1 * cos(ph), -0.25 + 0.3 * sin(ph))
		pose["L"]["trigger"] = 0.5 + 0.5 * sin(ph)
		rig.solve(pose, 1.0 / 30.0)
		rec.tick(1.0 / 30.0)
	rec.stop_recording()
	var d: Dictionary = rec.takes[0]
	var path := rec.export_glb(d)
	var res := {"path": path, "scale": d["scale"], "samples": []}
	for f in [0, 25, 60, 88]:
		rig.set_frame(d["frames"].slice(f * rig.frame_size, (f + 1) * rig.frame_size))
		res["samples"].append({"f": f, "handL": rig.bone_world_pos(rig.arm["L"]["hand"]), "handR": rig.bone_world_pos(rig.arm["R"]["hand"]), "head": rig.bone_world_pos(rig.head), "torso": rig.bone_world_pos(rig.torso), "fingerL": rig.bone_world_pos(rig.fingers["L"][0][2])})
	var fa := FileAccess.open("/tmp/claude-0/s/763617347488/scratchpad/godot_expect.json", FileAccess.WRITE)
	fa.store_string(JSON.stringify(res))
	print("export done ", path)
	quit()
