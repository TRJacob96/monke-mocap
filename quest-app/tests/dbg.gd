extends SceneTree
func _init():
	var m = load("res://main.tscn").instantiate()
	root.add_child(m)
	for i in 3: await process_frame
	var rig: MonkeRig = m.rig
	var n: Node = rig.skel
	while n != rig:
		print(n.name, " ", n.get_class(), " ", n.transform)
		n = n.get_parent()
	for mi in rig.skin_meshes: print(mi.name, " ", mi.transform, " skel ", mi.get_node(mi.skeleton).name)
	quit()
