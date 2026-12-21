class_name MonkeRig
extends Node3D
## Gorilla Tag rig: drives monke.glb from head + two hand poses with analytic two-bone arm IK,
## procedural finger curl, and frame capture / playback. (Port of the WebXR version's rig.js.)

const Y_PI := Quaternion(Vector3.UP, PI)
const EYE_REST := Vector3(0.0, 0.092, 0.12)        # eye position relative to the head pivot, in rest-pose axes (rig units)
const WRIST_BACK := 0.07                            # grip origin -> wrist, metres (user space)

var skel: Skeleton3D
var inst: Node
var torso := -1
var head := -1
var arm := {}                       # "L"/"R" -> {shoulder, upper, fore, hand}
var fingers := {"L": [], "R": []}   # side -> [[b1,b2,b3] x3]  (index, middle, thumb)
var anim_bones := PackedInt32Array()
var scale_bones := PackedInt32Array()
var frame_size := 0

var rest_q := {}                    # bone -> Quaternion (rest rotation in skeleton space)
var rest_p := {}                    # bone -> Vector3 (rest origin in skeleton space)
var rest_local_q := {}
var rest_local_p := {}
var eye_local := Vector3.ZERO
var neck_local := Vector3.ZERO
var hand_map := {}
var finger_axes := {}
var hand_offset := Quaternion.IDENTITY
var curl := {"L": [0.2, 0.2, 0.2], "R": [0.2, 0.2, 0.2]}
var skel_k := 1.0
var body_yaw := 0.0
var last_yaw := 0.0
var fur_material: BaseMaterial3D
var skin_meshes: Array = []


func setup(scene_root: Node) -> void:
	inst = scene_root
	add_child(inst)
	skel = inst.find_children("*", "Skeleton3D", true, false)[0]
	torso = _find(r"^torso")
	head = _find(r"^head")
	for s in ["L", "R"]:
		arm[s] = {
			"shoulder": _find(r"^shoulder\.?" + s),
			"upper": _find(r"^upper_arm\.?" + s),
			"fore": _find(r"^forearm\.?" + s),
			"hand": _find(r"^hand\.?" + s),
		}
		for f in [[r"^f_index_0%d_" + s, 0], [r"^f_middle_0%d_" + s, 1], [r"^thumb_0%d_" + s, 2]]:
			fingers[s].append([_find(f[0] % 1), _find(f[0] % 2), _find(f[0] % 3)])
	anim_bones.append(torso)
	anim_bones.append(head)
	for s in ["L", "R"]:
		var a = arm[s]
		for k in ["shoulder", "upper", "fore", "hand"]:
			anim_bones.append(a[k])
		for chain in fingers[s]:
			for b in chain:
				anim_bones.append(b)
	scale_bones = PackedInt32Array([arm["L"]["upper"], arm["R"]["upper"], arm["L"]["hand"], arm["R"]["hand"]])
	frame_size = anim_bones.size() * 4 + 3 + scale_bones.size()

	# the importer bakes the rig's 1.41x scale onto the Skeleton3D node (slightly non-uniform): make it uniform
	normalize_scale(inst, skel)
	skel_k = skel.global_transform.basis.get_scale().y
	skel.reset_bone_poses()
	for i in skel.get_bone_count():
		var g := skel.get_bone_global_rest(i)
		rest_q[i] = g.basis.get_rotation_quaternion()
		rest_p[i] = g.origin
		var l := skel.get_bone_rest(i)
		rest_local_q[i] = l.basis.get_rotation_quaternion()
		rest_local_p[i] = l.origin
	eye_local = (rest_q[head] as Quaternion).inverse() * EYE_REST
	neck_local = (rest_q[torso] as Quaternion).inverse() * ((rest_p[head] as Vector3) - (rest_p[torso] as Vector3))

	# controller grip frame (OpenXR: -Z along fingers, +Y out of the back of the hand) with the arm hanging, palm to the thigh
	for s in ["L", "R"]:
		var y := Vector3(-1 if s == "L" else 1, 0, 0)
		var z := Vector3.UP
		var x := y.cross(z)
		var ref := Basis(x, y, z).get_rotation_quaternion()
		hand_map[s] = ref.inverse()
		var wax := Vector3(0, 0, -1 if s == "L" else 1)
		for chain in fingers[s]:
			for b in chain:
				finger_axes[b] = (rest_q[b] as Quaternion).inverse() * wax

	for m in inst.find_children("*", "MeshInstance3D", true, false):
		skin_meshes.append(m)
		m.layers = 1 | 2                       # layer 2 = selfie monitor
		m.extra_cull_margin = 4.0
		for si in m.get_surface_override_material_count():
			var mat = m.get_active_material(si)
			if mat is BaseMaterial3D:
				mat.metallic = 0.0
				mat.roughness = 1.0
				if "GorillaTagColor" in String(mat.resource_name) or fur_material == null:
					fur_material = mat
	for m in skin_meshes:
		var mat = m.get_active_material(0)
		if mat is BaseMaterial3D and "GorillaTag" in String(mat.resource_name):
			fur_material = mat


## Makes every ancestor of `sk` (below `root_node`) uniformly scaled, so bone rotations stay rotations.
static func normalize_scale(root_node: Node, sk: Node3D) -> void:
	var n: Node = sk
	while n != null and n != root_node:
		if n is Node3D:
			var sc: Vector3 = (n as Node3D).transform.basis.get_scale()
			if not (is_equal_approx(sc.x, sc.y) and is_equal_approx(sc.y, sc.z)):
				var b: Basis = (n as Node3D).transform.basis
				(n as Node3D).transform.basis = Basis(b.x / sc.x, b.y / sc.y, b.z / sc.y) * sc.y
		n = n.get_parent()


func _find(pattern: String) -> int:
	var re := RegEx.create_from_string(pattern)
	for i in skel.get_bone_count():
		if re.search(skel.get_bone_name(i)):
			return i
	push_error("bone not found: " + pattern)
	return -1


func set_rig_scale(s: float) -> void:
	scale = Vector3.ONE * s


func set_color(c: Color) -> void:
	if fur_material:
		fur_material.albedo_color = c


func set_hand_offset(dx: float, dy: float, dz: float) -> void:
	hand_offset = Quaternion.from_euler(Vector3(deg_to_rad(dx), deg_to_rad(dy), deg_to_rad(dz)))


func reset_to_rest() -> void:
	skel.reset_bone_poses()


# ---------------------------------------------------------------- helpers
func _skel_q() -> Quaternion:
	return skel.global_transform.basis.get_rotation_quaternion()


func bone_world_pos(i: int) -> Vector3:
	return skel.global_transform * skel.get_bone_global_pose(i).origin


func bone_world_q(i: int) -> Quaternion:
	return _skel_q() * skel.get_bone_global_pose(i).basis.get_rotation_quaternion()


func set_bone_world_q(i: int, q: Quaternion) -> void:
	var p := skel.get_bone_parent(i)
	var pq := _skel_q()
	if p >= 0:
		pq = bone_world_q(p)
	skel.set_bone_pose_rotation(i, pq.inverse() * q)


# ---------------------------------------------------------------- solve
## pose = {head:{pos,quat}, L:{pos,quat,trigger,grip,thumb}, R:{...}}  (world space)
func solve(pose: Dictionary, dt: float) -> void:
	var s := scale.x
	var hq: Quaternion = pose["head"]["quat"]

	# body yaw follows the head (damped); lean follows head pitch/roll a little
	var fwd := hq * Vector3(0, 0, -1)
	var yaw := last_yaw
	if absf(fwd.y) < 0.9:
		yaw = atan2(-fwd.x, -fwd.z)
	else:
		var up := hq * Vector3(0, 1, 0)
		var sg := -1.0 if fwd.y > 0.0 else 1.0
		yaw = atan2(-up.x * sg, -up.z * sg)
	last_yaw = yaw
	var d := wrapf(yaw - body_yaw, -PI, PI)
	if absf(d) > 1.4:
		body_yaw = yaw
	else:
		body_yaw = wrapf(body_yaw + d * (1.0 - exp(-9.0 * minf(maxf(dt, 0.001), 0.1))), -PI, PI)
	var e := Basis(hq).get_euler(EULER_ORDER_YXZ)
	var body_q := Quaternion.from_euler(Vector3(clampf(e.x * 0.35, -0.6, 0.35), body_yaw, clampf(e.z * 0.3, -0.4, 0.4)))

	# head orientation, then place torso so the rig's eyes sit exactly at the HMD
	var head_q: Quaternion = hq * Y_PI * (rest_q[head] as Quaternion)
	var eye_w := head_q * (eye_local * s * skel_k)
	var head_pos: Vector3 = (pose["head"]["pos"] as Vector3) - eye_w
	var torso_q: Quaternion = body_q * Y_PI * (rest_q[torso] as Quaternion)
	var torso_pos: Vector3 = head_pos - torso_q * (neck_local * s * skel_k)
	set_bone_world_q(torso, torso_q)
	var tp := skel.get_bone_parent(torso)
	var parent_xf: Transform3D = skel.global_transform * skel.get_bone_global_pose(tp)
	skel.set_bone_pose_position(torso, parent_xf.affine_inverse() * torso_pos)
	set_bone_world_q(head, head_q)

	for side in ["L", "R"]:
		_solve_arm(side, pose[side], body_q)


func _solve_arm(side: String, hp: Dictionary, body_q: Quaternion) -> void:
	var a: Dictionary = arm[side]
	for k in ["shoulder", "upper", "fore", "hand"]:
		var b: int = a[k]
		skel.set_bone_pose_rotation(b, rest_local_q[b])
		skel.set_bone_pose_scale(b, Vector3.ONE)
	var sh := bone_world_pos(a["upper"])
	var elbow_rest := bone_world_pos(a["fore"])
	var wrist_rest := bone_world_pos(a["hand"])
	var l1 := elbow_rest.distance_to(sh)
	var l2 := wrist_rest.distance_to(elbow_rest)

	var hq: Quaternion = hp["quat"]
	var wrist_target: Vector3 = (hp["pos"] as Vector3) + hq * Vector3(0, 0, WRIST_BACK)
	var t := wrist_target - sh
	var dist := t.length()
	var dir := t / maxf(dist, 1e-6)
	var k := 1.0
	if dist > l1 + l2:
		k = dist / (l1 + l2)
	dist = maxf(dist, absf(l1 - l2) + 1e-3)
	var a1 := l1 * k
	var a2 := l2 * k
	var aa := (a1 * a1 - a2 * a2 + dist * dist) / (2.0 * dist)
	var hh := sqrt(maxf(a1 * a1 - aa * aa, 0.0))
	var sg := -1.0 if side == "L" else 1.0
	var pole: Vector3 = body_q * Vector3(sg * 0.7, -0.8, 0.45)
	pole = (pole - dir * pole.dot(dir)).normalized()
	var elbow := sh + dir * aa + pole * hh
	var wrist_final := sh + dir * dist

	# upper arm
	var q := bone_world_q(a["upper"])
	q = _from_to((elbow_rest - sh).normalized(), (elbow - sh).normalized()) * q
	set_bone_world_q(a["upper"], q)
	if k > 1.0005:
		skel.set_bone_pose_scale(a["upper"], Vector3(1, k, 1))

	# forearm
	var fpos := bone_world_pos(a["fore"])
	var cur2 := (bone_world_pos(a["hand"]) - fpos).normalized()
	var want2 := (wrist_final - fpos).normalized()
	q = _from_to(cur2, want2) * bone_world_q(a["fore"])
	set_bone_world_q(a["fore"], q)

	# hand: controller orientation mapped onto the rig's rest hand frame
	var hand_q: Quaternion = hq * (hand_map[side] as Quaternion) * hand_offset * Y_PI * (rest_q[a["hand"]] as Quaternion)
	set_bone_world_q(a["hand"], hand_q)
	if k > 1.0005:
		skel.set_bone_pose_scale(a["hand"], Vector3(1, 1.0 / k, 1))

	# fingers
	var c: Array = curl[side]
	c[0] += ((hp.get("trigger", 0.0) * 0.85 + 0.12) - c[0]) * 0.5
	c[1] += ((hp.get("grip", 0.0) * 0.85 + 0.12) - c[1]) * 0.5
	c[2] += ((hp.get("thumb", 0.0) * 0.7 + 0.08) - c[2]) * 0.5
	var ang := [[1.15, 1.35, 1.0], [1.15, 1.35, 1.0], [0.55, 0.6, 0.7]]
	for fi in 3:
		for j in 3:
			var b: int = fingers[side][fi][j]
			var rq: Quaternion = rest_local_q[b]
			skel.set_bone_pose_rotation(b, rq * Quaternion(finger_axes[b], ang[fi][j] * c[fi]))


static func _from_to(a: Vector3, b: Vector3) -> Quaternion:
	var d := a.dot(b)
	if d > 0.999999:
		return Quaternion.IDENTITY
	if d < -0.999999:
		var ax := a.cross(Vector3.RIGHT)
		if ax.length() < 1e-4:
			ax = a.cross(Vector3.UP)
		return Quaternion(ax.normalized(), PI)
	return Quaternion(a.cross(b).normalized(), acos(clampf(d, -1.0, 1.0)))


# ---------------------------------------------------------------- recording layout
func get_frame() -> PackedFloat32Array:
	var out := PackedFloat32Array()
	out.resize(frame_size)
	var o := 0
	for b in anim_bones:
		var q := skel.get_bone_pose_rotation(b)
		out[o] = q.x
		out[o + 1] = q.y
		out[o + 2] = q.z
		out[o + 3] = q.w
		o += 4
	var p := skel.get_bone_pose_position(torso)
	out[o] = p.x
	out[o + 1] = p.y
	out[o + 2] = p.z
	o += 3
	for b in scale_bones:
		out[o] = skel.get_bone_pose_scale(b).y
		o += 1
	return out


func set_frame(arr: PackedFloat32Array, off := 0) -> void:
	var o := off
	for b in anim_bones:
		skel.set_bone_pose_rotation(b, Quaternion(arr[o], arr[o + 1], arr[o + 2], arr[o + 3]).normalized())
		o += 4
	skel.set_bone_pose_position(torso, Vector3(arr[o], arr[o + 1], arr[o + 2]))
	o += 3
	for b in scale_bones:
		skel.set_bone_pose_scale(b, Vector3(1, arr[o], 1))
		o += 1


func set_frame_lerp(buf: PackedFloat32Array, count: int, t: float, fps: float) -> void:
	var f := clampf(t * fps, 0.0, float(count - 1))
	var i := int(floor(f))
	var j := mini(i + 1, count - 1)
	var u := f - i
	var n := frame_size
	var out := PackedFloat32Array()
	out.resize(n)
	var nb := anim_bones.size()
	for b in nb:
		var o := b * 4
		var qa := Quaternion(buf[i * n + o], buf[i * n + o + 1], buf[i * n + o + 2], buf[i * n + o + 3]).normalized()
		var qb := Quaternion(buf[j * n + o], buf[j * n + o + 1], buf[j * n + o + 2], buf[j * n + o + 3]).normalized()
		var q := qa.slerp(qb, u)
		out[o] = q.x
		out[o + 1] = q.y
		out[o + 2] = q.z
		out[o + 3] = q.w
	for o in range(nb * 4, n):
		out[o] = lerpf(buf[i * n + o], buf[j * n + o], u)
	set_frame(out)
