class_name VRMenu
extends Node3D
## World-space menu: a SubViewport with real Controls drawn on a quad. Point with either controller, pull the trigger.

const PX := Vector2i(720, 1000)
const SIZE_M := Vector2(0.56, 0.56 * 1000.0 / 720.0)

var vp: SubViewport
var quad: MeshInstance3D
var rows: Array = []            # array of rows; row = array of specs {label:Callable|String, action:Callable, enabled:Callable, active:Callable, w:float, tone:Color}
var entries: Array = []         # {btn, spec}
var title_label: Label
var info_label: Label
var info_fn: Callable = func(): return ""
var shown := false
var lasers: Array = []
var dot: MeshInstance3D
var pressed := {"L": false, "R": false}
var last_pos := Vector2(-1, -1)
var acc := 0.0

const C_BG := Color(0.05, 0.075, 0.1, 0.97)
const C_BTN := Color(0.14, 0.22, 0.28)
const C_HOV := Color(0.22, 0.38, 0.49)
const C_OFF := Color(0.1, 0.14, 0.17)
const C_ON := Color(0.72, 0.2, 0.17)


func build(parent: Node, layout: Array) -> void:
	rows = layout
	vp = SubViewport.new()
	vp.size = PX
	vp.transparent_bg = true
	vp.render_target_update_mode = SubViewport.UPDATE_DISABLED
	vp.gui_embed_subwindows = true
	add_child(vp)

	var root := PanelContainer.new()
	root.size = Vector2(PX)
	root.add_theme_stylebox_override("panel", _box(C_BG, 36, Color(0.24, 0.36, 0.45), 4))
	vp.add_child(root)
	var margin := MarginContainer.new()
	for s in ["left", "right", "top", "bottom"]:
		margin.add_theme_constant_override("margin_" + s, 26)
	root.add_child(margin)
	var vb := VBoxContainer.new()
	vb.add_theme_constant_override("separation", 10)
	margin.add_child(vb)

	title_label = Label.new()
	title_label.text = "MONKE MOCAP"
	title_label.add_theme_font_size_override("font_size", 46)
	vb.add_child(title_label)
	info_label = Label.new()
	info_label.add_theme_font_size_override("font_size", 27)
	info_label.add_theme_color_override("font_color", Color(0.6, 0.72, 0.8))
	info_label.custom_minimum_size = Vector2(0, 118)
	vb.add_child(info_label)

	for row in rows:
		var hb := HBoxContainer.new()
		hb.add_theme_constant_override("separation", 10)
		hb.size_flags_vertical = Control.SIZE_EXPAND_FILL
		vb.add_child(hb)
		for spec in row:
			var b := Button.new()
			b.focus_mode = Control.FOCUS_NONE
			b.size_flags_horizontal = Control.SIZE_EXPAND_FILL
			b.size_flags_stretch_ratio = spec.get("w", 1.0)
			b.size_flags_vertical = Control.SIZE_EXPAND_FILL
			b.add_theme_font_size_override("font_size", spec.get("font", 30))
			b.clip_text = true
			b.pressed.connect(func(): spec["action"].call())
			hb.add_child(b)
			entries.append({"btn": b, "spec": spec})

	quad = MeshInstance3D.new()
	var qm := QuadMesh.new()
	qm.size = SIZE_M
	quad.mesh = qm
	var mat := StandardMaterial3D.new()
	mat.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
	mat.albedo_texture = vp.get_texture()
	mat.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
	mat.cull_mode = BaseMaterial3D.CULL_DISABLED
	mat.render_priority = 20
	mat.no_depth_test = false
	quad.material_override = mat
	add_child(quad)

	for i in 2:
		var l := MeshInstance3D.new()
		var cm := CylinderMesh.new()
		cm.top_radius = 0.002
		cm.bottom_radius = 0.002
		cm.height = 1.0
		l.mesh = cm
		var lm := StandardMaterial3D.new()
		lm.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
		lm.albedo_color = Color(0.49, 1.0, 0.69)
		l.material_override = lm
		l.visible = false
		parent.add_child(l)
		lasers.append(l)
	dot = MeshInstance3D.new()
	var sm := SphereMesh.new()
	sm.radius = 0.008
	sm.height = 0.016
	dot.mesh = sm
	var dm := StandardMaterial3D.new()
	dm.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
	dm.albedo_color = Color.WHITE
	dot.material_override = dm
	dot.visible = false
	parent.add_child(dot)
	hide_menu()
	refresh()


func _box(c: Color, r: int, border := Color(0, 0, 0, 0), bw := 0) -> StyleBoxFlat:
	var s := StyleBoxFlat.new()
	s.bg_color = c
	s.set_corner_radius_all(r)
	s.border_color = border
	s.set_border_width_all(bw)
	return s


func show_menu(head_pos: Vector3, head_q: Quaternion) -> void:
	var fwd: Vector3 = head_q * Vector3(0, 0, -1)
	fwd.y = 0.0
	fwd = fwd.normalized()
	var p := head_pos + fwd * 0.8
	p.y = head_pos.y - 0.06
	global_position = p
	look_at(Vector3(head_pos.x, p.y, head_pos.z), Vector3.UP, true)   # +Z of the quad faces the user
	visible = true
	shown = true
	vp.render_target_update_mode = SubViewport.UPDATE_ALWAYS
	refresh()


func hide_menu() -> void:
	visible = false
	shown = false
	if vp:
		vp.render_target_update_mode = SubViewport.UPDATE_DISABLED
	for l in lasers:
		l.visible = false
	if dot:
		dot.visible = false


func toggle(head_pos: Vector3, head_q: Quaternion) -> void:
	if shown:
		hide_menu()
	else:
		show_menu(head_pos, head_q)


func refresh() -> void:
	info_label.text = info_fn.call()
	for e in entries:
		var spec: Dictionary = e["spec"]
		var b: Button = e["btn"]
		var lab = spec["label"]
		b.text = lab.call() if lab is Callable else String(lab)
		var en: bool = spec["enabled"].call() if spec.has("enabled") else true
		var on: bool = spec["active"].call() if spec.has("active") else false
		b.disabled = not en
		var base: Color = (spec.get("tone", C_ON) if on else C_BTN) if en else C_OFF
		b.add_theme_stylebox_override("normal", _box(base, 22))
		b.add_theme_stylebox_override("hover", _box(base.lerp(Color.WHITE, 0.16), 22))
		b.add_theme_stylebox_override("pressed", _box(base.lerp(Color.WHITE, 0.3), 22))
		b.add_theme_stylebox_override("disabled", _box(C_OFF, 22))
		b.add_theme_color_override("font_disabled_color", Color(0.38, 0.45, 0.5))


func tick(dt: float) -> void:
	if not shown:
		return
	acc += dt
	if acc > 0.25:
		acc = 0.0
		refresh()


## ray -> pixel position on the panel (or null)
func ray_to_px(o: Vector3, d: Vector3) -> Variant:
	var xf := quad.global_transform
	var n := xf.basis.z.normalized()
	var denom := n.dot(d)
	if absf(denom) < 1e-5:
		return null
	var t := n.dot(xf.origin - o) / denom
	if t < 0.0 or t > 4.0:
		return null
	var p := o + d * t
	var l := xf.affine_inverse() * p
	if absf(l.x) > SIZE_M.x * 0.5 or absf(l.y) > SIZE_M.y * 0.5:
		return null
	return {"px": Vector2((l.x / SIZE_M.x + 0.5) * PX.x, (0.5 - l.y / SIZE_M.y) * PX.y), "point": p, "t": t}


## rays = {"L": {o,d,trigger}|null, "R": ...}
func pointer(rays: Dictionary) -> void:
	if not shown:
		return
	var shown_dot := false
	var idx := 0
	for h in ["L", "R"]:
		var l: MeshInstance3D = lasers[idx]
		idx += 1
		var r = rays.get(h)
		if r == null:
			l.visible = false
			continue
		var hit = ray_to_px(r["o"], r["d"])
		var length: float = hit["t"] if hit != null else 1.2
		l.visible = true
		var mid: Vector3 = r["o"] + r["d"] * (length * 0.5)
		var up := Vector3.UP if absf(r["d"].dot(Vector3.UP)) < 0.99 else Vector3.RIGHT
		l.global_transform = Transform3D(Basis.looking_at(r["d"], up) * Basis(Vector3.RIGHT, -PI / 2.0), mid)
		(l.mesh as CylinderMesh).height = length
		if hit != null:
			if not shown_dot:
				dot.global_position = hit["point"]
				dot.visible = true
				shown_dot = true
			var pos: Vector2 = hit["px"]
			var mm := InputEventMouseMotion.new()
			mm.position = pos
			mm.global_position = pos
			mm.relative = pos - last_pos
			mm.button_mask = MOUSE_BUTTON_MASK_LEFT if pressed[h] else 0
			vp.push_input(mm, true)
			last_pos = pos
			var down: bool = r["trigger"] > 0.6
			if down != pressed[h]:
				pressed[h] = down
				var mb := InputEventMouseButton.new()
				mb.position = pos
				mb.global_position = pos
				mb.button_index = MOUSE_BUTTON_LEFT
				mb.pressed = down
				mb.button_mask = MOUSE_BUTTON_MASK_LEFT if down else 0
				vp.push_input(mb, true)
		else:
			if pressed[h]:
				pressed[h] = false
	if not shown_dot:
		dot.visible = false
