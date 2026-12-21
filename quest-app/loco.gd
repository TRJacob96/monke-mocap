class_name Loco
extends RefCounted
## Locomotion: "monke" (push off surfaces with your hands, Gorilla Tag style), "walk" (stick + gravity), "fly".

const MODES := ["monke", "walk", "fly"]
const HAND_R := 0.1
const HEAD_R := 0.17
const G := 9.8

var origin: XROrigin3D
var mode := "monke"
var vel := Vector3.ZERO
var hist: Array = []
var prev := {"L": null, "R": null}
var touch := {"L": false, "R": false}
var hand_world := {"L": Vector3.ZERO, "R": Vector3.ZERO}   # resolved (visual) hand positions
var grounded := false
var spawn := Vector3.ZERO
var min_y := -200.0
var turn_latch := false
var normal := Vector3.UP
var shapes := {}


func _init(o: XROrigin3D) -> void:
	origin = o


func set_mode(m: String) -> void:
	mode = m
	vel = Vector3.ZERO
	hist.clear()
	prev["L"] = null
	prev["R"] = null


func cycle_mode() -> String:
	set_mode(MODES[(MODES.find(mode) + 1) % MODES.size()])
	return mode


func respawn(p := spawn) -> void:
	origin.global_position = p
	vel = Vector3.ZERO
	hist.clear()
	prev["L"] = null
	prev["R"] = null


func turn(angle: float, pivot: Vector3) -> void:
	var q := Quaternion(Vector3.UP, angle)
	var off := q * (origin.global_position - pivot)
	origin.global_position = pivot + off
	origin.global_basis = Basis(q) * origin.global_basis
	prev["L"] = null
	prev["R"] = null


# ---------------------------------------------------------------- physics helpers
func _shape(r: float) -> SphereShape3D:
	if not shapes.has(r):
		var s := SphereShape3D.new()
		s.radius = r
		shapes[r] = s
	return shapes[r]


## Pushes `c` out of geometry. Returns {hit, pos}. `normal` = push direction.
func resolve_sphere(c: Vector3, r: float, iters := 2) -> Dictionary:
	var space := origin.get_world_3d().direct_space_state
	var q := PhysicsShapeQueryParameters3D.new()
	q.shape = _shape(r)
	q.collision_mask = 1
	var hit := false
	var nsum := Vector3.ZERO
	for it in iters:
		q.transform = Transform3D(Basis.IDENTITY, c)
		var res := space.collide_shape(q, 16)
		if res.is_empty():
			break
		var best := Vector3.ZERO
		for i in range(0, res.size() - 1, 2):
			var v: Vector3 = res[i + 1] - res[i]
			if v.length_squared() > best.length_squared():
				best = v
		if best.length_squared() < 1e-10:
			break
		c += best
		nsum += best
		hit = true
	normal = nsum.normalized() if hit else Vector3.UP
	return {"hit": hit, "pos": c}


func ground_y(x: float, y_from: float, z: float) -> Variant:
	var space := origin.get_world_3d().direct_space_state
	var rq := PhysicsRayQueryParameters3D.create(Vector3(x, y_from, z), Vector3(x, y_from - 400.0, z), 1)
	rq.hit_back_faces = true
	var r := space.intersect_ray(rq)
	return r["position"].y if not r.is_empty() else null


## Standing collision: feet + head spheres. `head` is moved with the origin.
func body_collide(head: Vector3) -> Vector3:
	var base := Vector3(head.x, origin.global_position.y, head.z)
	grounded = false
	var head_off := maxf(0.7, head.y - origin.global_position.y - 0.2)
	var total := Vector3.ZERO
	for pr in [[0.32, 0.3], [head_off, HEAD_R]]:
		var c := base
		c.y = origin.global_position.y + pr[0]
		var res := resolve_sphere(c, pr[1], 3)
		if res["hit"]:
			var push: Vector3 = res["pos"] - (Vector3(base.x, origin.global_position.y + pr[0], base.z))
			origin.global_position += push
			base += Vector3(push.x, 0, push.z)
			head += push
			total += push
			if normal.y > 0.5:
				grounded = true
				if vel.y < 0.0:
					vel.y = 0.0
			elif normal.y < -0.5:
				if vel.y > 0.0:
					vel.y = 0.0
			else:
				var vn := vel.dot(normal)
				if vn < 0.0:
					vel -= normal * vn
	return total


# ---------------------------------------------------------------- update
## inp: {head_pos, head_q, L:{pos,sx,sy,stick,A}, R:{...}, edge_A_R}
func update(dt: float, inp: Dictionary) -> void:
	dt = minf(dt, 0.05)
	var L: Dictionary = inp["L"]
	var R: Dictionary = inp["R"]
	var head: Vector3 = inp["head_pos"]
	var hand_raw := {"L": L["pos"], "R": R["pos"]}

	# snap turn
	if absf(R["sx"]) > 0.7 and not turn_latch:
		turn_latch = true
		turn(-signf(R["sx"]) * PI / 6.0, head)
		head = inp["head_pos"]  # (stale for this frame; harmless)
	elif absf(R["sx"]) < 0.3:
		turn_latch = false

	match mode:
		"fly":
			var mv := _stick(L)
			var sp := 4.0 * (2.0 if L["stick"] else 1.0)
			var hq: Quaternion = inp["head_q"]
			var v: Vector3 = (hq * Vector3(0, 0, -1)) * (-mv.z) + (hq * Vector3(1, 0, 0)) * mv.x
			v.y += R["sy"] * 0.9
			origin.global_position += v * sp * dt
			vel = Vector3.ZERO
			hand_world["L"] = hand_raw["L"] + v * sp * dt
			hand_world["R"] = hand_raw["R"] + v * sp * dt
			grounded = false
		"walk":
			var mv := _stick(L)
			var hq: Quaternion = inp["head_q"]
			var yaw := Basis(hq).get_euler(EULER_ORDER_YXZ).y
			var w := Quaternion(Vector3.UP, yaw) * Vector3(mv.x, 0, mv.z)
			var sp := 2.8 * (1.8 if L["stick"] else 1.0)
			vel.x = w.x * sp
			vel.z = w.z * sp
			vel.y -= G * dt
			if grounded and inp.get("jump", false):
				vel.y = 4.6
			var delta := vel * dt
			origin.global_position += delta
			head += delta
			body_collide(head)
			hand_world["L"] = hand_raw["L"] + delta
			hand_world["R"] = hand_raw["R"] + delta
		_:
			_monke(dt, head, hand_raw)
	if origin.global_position.y < min_y:
		respawn()


func _stick(s: Dictionary) -> Vector3:
	var dz := 0.15
	return Vector3(s["sx"] if absf(s["sx"]) > dz else 0.0, 0, -s["sy"] if absf(s["sy"]) > dz else 0.0)


func _monke(dt: float, head: Vector3, hand_raw: Dictionary) -> void:
	var n := 0
	var sum := Vector3.ZERO
	var inv := origin.global_transform.affine_inverse()
	for h in ["L", "R"]:
		var p: Vector3 = hand_raw[h]
		var local := inv * p
		var res := resolve_sphere(p, HAND_R, 2)
		var was: bool = touch[h]
		touch[h] = res["hit"]
		if res["hit"] and was and prev[h] != null:
			var delta: Vector3 = origin.global_basis * (local - (prev[h] as Vector3))
			if delta.length() < 0.6:
				sum -= delta
				n += 1
		prev[h] = local
		hand_world[h] = res["pos"]
	var move := Vector3.ZERO
	if n > 0:
		move = sum / float(n)
		origin.global_position += move
		head += move
		vel = move / maxf(dt, 1e-3)
		hist.append(vel)
		if hist.size() > 8:
			hist.pop_front()
	else:
		if not hist.is_empty():
			var avg := Vector3.ZERO
			for v in hist:
				avg += v
			avg /= float(hist.size())
			if avg.length() > 9.0:
				avg = avg.normalized() * 9.0
			vel = avg
			hist.clear()
		vel.y -= G * dt
		vel *= 1.0 - 0.05 * dt
		move = vel * dt
		origin.global_position += move
		head += move
		for h in ["L", "R"]:
			hand_world[h] = hand_raw[h] + move
	body_collide(head)
	if grounded:
		vel.x *= 0.85
		vel.z *= 0.85
	for h in ["L", "R"]:
		if not touch[h]:
			hand_world[h] = resolve_sphere(hand_world[h], HAND_R, 1)["pos"]
