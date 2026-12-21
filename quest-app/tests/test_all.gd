extends SceneTree

func _init():
	var m = load("res://main.tscn").instantiate()
	root.add_child(m)
	for i in 5: await process_frame
	var rig: MonkeRig = m.rig
	var out := []
	# ---- IK: hands hanging, palm to thigh (reference pose)
	var refL := rig.hand_map["L"].inverse() as Quaternion
	var refR := rig.hand_map["R"].inverse() as Quaternion
	var pose := {"head": {"pos": Vector3(0, 1.5, 0), "quat": Quaternion.IDENTITY},
		"L": {"pos": Vector3(-0.28, 0.9, -0.2), "quat": refL, "trigger": 0.0, "grip": 0.0, "thumb": 0.0},
		"R": {"pos": Vector3(0.28, 0.9, -0.2), "quat": refR, "trigger": 1.0, "grip": 1.0, "thumb": 1.0}}
	for i in 30: rig.solve(pose, 0.014)
	for s in ["L", "R"]:
		var tgt: Vector3 = pose[s]["pos"] + (pose[s]["quat"] as Quaternion) * Vector3(0, 0, 0.07)
		var got := rig.bone_world_pos(rig.arm[s]["hand"])
		out.append("wrist err %s = %.4f m (reach %s)" % [s, got.distance_to(tgt), got.distance_to(rig.bone_world_pos(rig.arm[s]["upper"]))])
		var want_q: Quaternion = rig.Y_PI * (rig.rest_q[rig.arm[s]["hand"]] as Quaternion)
		var gq := rig.bone_world_q(rig.arm[s]["hand"])
		out.append("hand rot err %s = %.4f rad" % [s, gq.angle_to(want_q)])
	var eye := rig.bone_world_pos(rig.head) + rig.bone_world_q(rig.head) * (rig.eye_local * rig.scale.x * rig.skel_k)
	out.append("eye vs HMD = %.4f m" % eye.distance_to(Vector3(0, 1.5, 0)))
	# far reach -> stretch
	pose["L"]["pos"] = Vector3(-1.6, 1.4, -0.3)
	rig.solve(pose, 0.014)
	var tgt2: Vector3 = pose["L"]["pos"] + (pose["L"]["quat"] as Quaternion) * Vector3(0, 0, 0.07)
	out.append("stretch wrist err = %.4f m, upper scale.y = %.3f" % [rig.bone_world_pos(rig.arm["L"]["hand"]).distance_to(tgt2), rig.skel.get_bone_pose_scale(rig.arm["L"]["upper"]).y])
	pose["L"]["pos"] = Vector3(-0.28, 0.9, -0.2)

	# ---- recorder: record 2 s of swinging hands, play, export
	var rec: Recorder = m.rec
	rec.start_recording()
	for f in 120:
		var ph := f * 0.1
		pose["L"]["pos"] = Vector3(-0.3, 0.9 + 0.1 * sin(ph), -0.25 - 0.3 * sin(ph))
		pose["R"]["pos"] = Vector3(0.3, 0.9 + 0.1 * cos(ph), -0.25 + 0.3 * sin(ph))
		rig.solve(pose, 1.0 / 60.0)
		rec.tick(1.0 / 60.0)
	rec.stop_recording()
	out.append("takes=%d frames=%d" % [rec.takes.size(), rec.takes[0]["count"]])
	var d: Dictionary = rec.takes[0]
	# playback determinism
	rig.set_frame(d["frames"].slice(20 * rig.frame_size, 21 * rig.frame_size))
	var p20 := rig.bone_world_pos(rig.arm["L"]["hand"])
	rig.set_frame_lerp(d["frames"], d["count"], 20.0 / d["fps"], d["fps"])
	out.append("playback frame20 hand diff = %.6f" % p20.distance_to(rig.bone_world_pos(rig.arm["L"]["hand"])))
	var path := rec.export_glb(d)
	out.append("export -> %s size=%d" % [path, FileAccess.get_file_as_bytes(path).size() if path != "" else -1])
	rec.export_json(d)

	# ---- locomotion (monke): fall, then drag hands back along the floor
	var loco: Loco = m.loco
	loco.set_mode("monke")
	loco.respawn(m.spawns[0]["pos"] + Vector3(0, 3, 0))
	var origin: XROrigin3D = m.origin
	var hold_head := func(): return origin.global_position + Vector3(0, 1.5, 0)
	for i in 250:
		loco.update(1.0 / 72.0, {"head_pos": hold_head.call(), "head_q": Quaternion.IDENTITY,
			"L": {"pos": origin.global_position + Vector3(-0.3, 1.2, -0.3), "sx": 0.0, "sy": 0.0, "stick": false},
			"R": {"pos": origin.global_position + Vector3(0.3, 1.2, -0.3), "sx": 0.0, "sy": 0.0, "stick": false}, "jump": false})
	var dbg_y := origin.global_position
	out.append("ray from 40 at origin xz: %s" % [loco.ground_y(dbg_y.x, 40, dbg_y.z)])
	var space := origin.get_world_3d().direct_space_state
	var rq := PhysicsRayQueryParameters3D.create(Vector3(dbg_y.x, 80, dbg_y.z), Vector3(dbg_y.x, -10, dbg_y.z), 1)
	rq.hit_back_faces = true
	out.append("ray detail %s" % [space.intersect_ray(rq)])
	out.append("landed y=%.3f grounded=%s (spawn ground %.3f)" % [origin.global_position.y, loco.grounded, loco.ground_y(-34, 80, 10) if loco.ground_y(-34, 80, 10) != null else -999.0])
	var gy = loco.ground_y(origin.global_position.x, 80, origin.global_position.z)
	var z0 := origin.global_position.z
	var x0 := origin.global_position.x
	var local_y := (gy as float) + 0.04 - origin.global_position.y
	for i in 40:
		var lz := -0.35 + i * 0.02
		loco.update(1.0 / 72.0, {"head_pos": hold_head.call(), "head_q": Quaternion.IDENTITY,
			"L": {"pos": origin.global_position + Vector3(-0.3, local_y, lz), "sx": 0.0, "sy": 0.0, "stick": false},
			"R": {"pos": origin.global_position + Vector3(0.3, local_y, lz), "sx": 0.0, "sy": 0.0, "stick": false}, "jump": false})
		# in real VR the hand's tracked position is independent of the origin; emulate by re-anchoring
	out.append("drag-back moved z by %.3f (hand drag 0.78 m; web test gave 0.78)" % (origin.global_position.z - z0))
	print("=== TEST RESULTS ===")
	for l in out: print(l)
	quit()
