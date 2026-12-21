class_name Httpd
extends Node
## Tiny built-in web server so exported takes can be downloaded from a phone/PC on the same Wi-Fi
## (e.g. straight into Prisma 3D's phone). Serves user://exports.

const PORT := 8080
var server := TCPServer.new()
var clients: Array = []
var running := false
var export_dir := ""


func start() -> bool:
	if running:
		return true
	export_dir = ProjectSettings.globalize_path("user://exports")
	if server.listen(PORT) != OK:
		return false
	running = true
	return true


func urls() -> PackedStringArray:
	var out := PackedStringArray()
	for a in IP.get_local_addresses():
		if a.begins_with("192.168.") or a.begins_with("10.") or (a.begins_with("172.") and int(a.split(".")[1]) in range(16, 32)):
			out.append("http://%s:%d" % [a, PORT])
	return out


func _process(_dt: float) -> void:
	if not running:
		return
	while server.is_connection_available():
		clients.append({"peer": server.take_connection(), "buf": "", "t": 0.0})
	for c in clients.duplicate():
		var p: StreamPeerTCP = c["peer"]
		p.poll()
		if p.get_status() != StreamPeerTCP.STATUS_CONNECTED:
			clients.erase(c)
			continue
		var n := p.get_available_bytes()
		if n > 0:
			c["buf"] += p.get_utf8_string(n)
		c["t"] += _dt
		if "\r\n\r\n" in c["buf"] or c["t"] > 5.0:
			_respond(p, c["buf"])
			p.disconnect_from_host()
			clients.erase(c)


func _respond(p: StreamPeerTCP, req: String) -> void:
	var line := req.split("\r\n")[0].split(" ")
	var path := "/"
	if line.size() >= 2:
		path = String(line[1]).uri_decode()
	if path == "/" or path == "/index.html":
		var rows := ""
		var files := Array(DirAccess.get_files_at(export_dir))
		files.sort()
		files.reverse()
		for f in files:
			var sz := FileAccess.get_file_as_bytes(export_dir + "/" + f).size()
			rows += "<li><a href=\"/%s\" download>%s</a> <small>(%d KB)</small></li>" % [String(f).uri_encode(), f, sz / 1024]
		if rows == "":
			rows = "<li>No exports yet — open the Monke Mocap menu in VR and press Export.</li>"
		var html := "<!DOCTYPE html><meta name=viewport content='width=device-width,initial-scale=1'><title>Monke Mocap takes</title><body style='font:18px system-ui;margin:24px;background:#0d141a;color:#e6eef4'><h1>🦍 Monke Mocap takes</h1><ul style='line-height:2.2'>%s</ul><style>a{color:#7dffb0}</style>" % rows
		_send(p, 200, "text/html; charset=utf-8", html.to_utf8_buffer())
		return
	var fname := path.trim_prefix("/").get_file()
	var full := export_dir + "/" + fname
	if FileAccess.file_exists(full):
		var mime := "model/gltf-binary" if fname.ends_with(".glb") else "application/json"
		_send(p, 200, mime, FileAccess.get_file_as_bytes(full), fname)
	else:
		_send(p, 404, "text/plain", "not found".to_utf8_buffer())


func _send(p: StreamPeerTCP, code: int, mime: String, body: PackedByteArray, attach := "") -> void:
	var h := "HTTP/1.1 %d %s\r\nContent-Type: %s\r\nContent-Length: %d\r\nConnection: close\r\nAccess-Control-Allow-Origin: *\r\n" % [code, "OK" if code == 200 else "Not Found", mime, body.size()]
	if attach != "":
		h += "Content-Disposition: attachment; filename=\"%s\"\r\n" % attach
	h += "\r\n"
	p.put_data(h.to_utf8_buffer())
	var off := 0
	while off < body.size():
		var chunk := body.slice(off, off + 65536)
		p.put_data(chunk)
		off += chunk.size()
