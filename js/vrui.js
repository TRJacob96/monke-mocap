// World-space canvas menu for VR: point with either controller, pull the trigger.
import * as THREE from 'three';
const { Vector3, Raycaster } = THREE;

const W = 720, H = 972;

export class VRMenu {
  constructor(scene, camera) {
    this.camera = camera; this.scene = scene;
    this.canvas = document.createElement('canvas'); this.canvas.width = W; this.canvas.height = H;
    this.ctx = this.canvas.getContext('2d');
    this.tex = new THREE.CanvasTexture(this.canvas); this.tex.colorSpace = THREE.SRGBColorSpace; this.tex.anisotropy = 4;
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.54, 0.54 * H / W), new THREE.MeshBasicMaterial({ map: this.tex, transparent: true, toneMapped: false }));
    this.mesh.renderOrder = 999; this.mesh.visible = false;
    scene.add(this.mesh);
    this.buttons = []; this.title = () => ''; this.lines = () => [];
    this.hover = null; this.dirty = true; this.visible = false; this.acc = 0;
    this.rc = new Raycaster();
    this.lasers = ['L', 'R'].map(() => {
      const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new Vector3(), new Vector3(0, 0, -1)]), new THREE.LineBasicMaterial({ color: 0x7dffb0 }));
      l.visible = false; l.frustumCulled = false; scene.add(l); return l;
    });
    this.dot = new THREE.Mesh(new THREE.SphereGeometry(0.008), new THREE.MeshBasicMaterial({ color: 0xffffff }));
    this.dot.visible = false; scene.add(this.dot);
  }

  setLayout(buttons) { this.buttons = buttons; this.dirty = true; }

  show(headPos, headQuat) {
    const fwd = new Vector3(0, 0, -1).applyQuaternion(headQuat); fwd.y = 0; fwd.normalize();
    this.mesh.position.copy(headPos).addScaledVector(fwd, 0.75); this.mesh.position.y = headPos.y - 0.08;
    this.mesh.lookAt(headPos.x, this.mesh.position.y + 0.02, headPos.z);
    this.mesh.visible = true; this.visible = true; this.dirty = true;
  }
  hide() { this.mesh.visible = false; this.visible = false; this.lasers.forEach((l) => (l.visible = false)); this.dot.visible = false; }
  toggle(headPos, headQuat) { this.visible ? this.hide() : this.show(headPos, headQuat); }

  hit(ray) {
    this.rc.set(ray.o, ray.d); this.rc.far = 4;
    const h = this.rc.intersectObject(this.mesh, false)[0];
    if (!h) return null;
    const x = h.uv.x * W, y = (1 - h.uv.y) * H;
    return { x, y, point: h.point, button: this.buttons.find((b) => b.enabled?.() !== false && x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) || null };
  }

  /** rays: {L:{o,d}|null, R:{...}|null} */
  update(rays, dt) {
    if (!this.visible) return;
    let hov = null; let shown = false;
    ['L', 'R'].forEach((h, i) => {
      const laser = this.lasers[i], r = rays[h];
      if (!r) { laser.visible = false; return; }
      const hit = this.hit(r);
      laser.visible = true;
      laser.position.copy(r.o); laser.quaternion.setFromUnitVectors(new Vector3(0, 0, -1), r.d);
      laser.scale.z = hit ? hit.point.distanceTo(r.o) : 1.2;
      if (hit && !shown) { this.dot.position.copy(hit.point); this.dot.visible = true; shown = true; }
      if (hit?.button) hov = hit.button;
    });
    if (!shown) this.dot.visible = false;
    if (hov !== this.hover) { this.hover = hov; this.dirty = true; }
    this.acc += dt; if (this.acc > 0.25) { this.acc = 0; this.dirty = true; }
    if (this.dirty) this.draw();
  }

  click(ray) {
    if (!this.visible || !ray) return false;
    const h = this.hit(ray);
    if (h?.button) { h.button.action(); this.dirty = true; return true; }
    return !!h;
  }

  draw() {
    this.dirty = false;
    const c = this.ctx;
    c.clearRect(0, 0, W, H);
    c.fillStyle = 'rgba(12,18,24,0.94)'; rr(c, 0, 0, W, H, 36); c.fill();
    c.strokeStyle = '#3d5568'; c.lineWidth = 4; rr(c, 2, 2, W - 4, H - 4, 36); c.stroke();
    c.fillStyle = '#e8f1f6'; c.font = '700 44px system-ui,sans-serif'; c.textAlign = 'left';
    c.fillText(this.title(), 36, 70);
    c.font = '500 28px system-ui,sans-serif'; c.fillStyle = '#9bb4c4';
    this.lines().forEach((ln, i) => c.fillText(ln, 36, 118 + i * 36));
    for (const b of this.buttons) {
      const on = b.active?.(), en = b.enabled?.() !== false, hov = this.hover === b;
      c.fillStyle = !en ? '#1a232b' : on ? (b.tone || '#b8322c') : hov ? '#38617d' : '#243745';
      rr(c, b.x, b.y, b.w, b.h, 22); c.fill();
      c.fillStyle = en ? '#fff' : '#566a78'; c.font = `600 ${b.font || 32}px system-ui,sans-serif`; c.textAlign = 'center';
      c.fillText(b.label(), b.x + b.w / 2, b.y + b.h / 2 + 11);
    }
    this.tex.needsUpdate = true;
  }
}

function rr(c, x, y, w, h, r) { c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); }

/** small head-locked status overlay: REC dot, timer, countdown */
export class HUD {
  constructor(camera) {
    this.canvas = document.createElement('canvas'); this.canvas.width = 512; this.canvas.height = 256;
    this.ctx = this.canvas.getContext('2d');
    this.tex = new THREE.CanvasTexture(this.canvas); this.tex.colorSpace = THREE.SRGBColorSpace;
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.2, 0.1), new THREE.MeshBasicMaterial({ map: this.tex, transparent: true, depthTest: false, toneMapped: false }));
    this.mesh.position.set(-0.14, 0.12, -0.6); this.mesh.renderOrder = 1000; this.mesh.visible = false;
    camera.add(this.mesh);
    this.last = '';
  }
  set(text, color = '#ff3b30', big = false) {
    const key = text + color + big;
    if (!text) { this.mesh.visible = false; this.last = ''; return; }
    this.mesh.visible = true;
    if (key === this.last) return;
    this.last = key;
    const c = this.ctx; c.clearRect(0, 0, 512, 256);
    c.fillStyle = 'rgba(0,0,0,0.55)'; rr(c, 0, 0, 512, 256, 40); c.fill();
    c.fillStyle = color; c.textAlign = 'center'; c.font = `800 ${big ? 150 : 84}px system-ui,sans-serif`;
    c.fillText(text, 256, big ? 180 : 156);
    this.tex.needsUpdate = true;
  }
}
