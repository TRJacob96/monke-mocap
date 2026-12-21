// Unified head/hand pose + button source: real WebXR controllers, or a procedural desktop "gorilla walk" simulator.
import * as THREE from 'three';
const { Vector3, Quaternion, Matrix4, Euler } = THREE;

const blank = () => ({ present: false, trigger: 0, grip: 0, thumb: 0, sx: 0, sy: 0, A: false, B: false, stick: false, pos: new Vector3(), quat: new Quaternion(), has: false });

export class Input {
  constructor(renderer, scene, dolly, camera) {
    this.renderer = renderer; this.dolly = dolly; this.camera = camera;
    this.s = { L: blank(), R: blank() };
    this.edge = { L: { A: false, B: false, stick: false }, R: { A: false, B: false, stick: false } };
    this.prevBtn = { L: { A: false, B: false, stick: false }, R: { A: false, B: false, stick: false } };
    this.ctrl = {};
    this.onSelect = null;
    this.sim = { phase: 0, yaw: Math.PI, speed: 0, demo: true, keys: new Set(), handMode: 'gait' };
    for (let i = 0; i < 2; i++) {
      const ray = renderer.xr.getController(i), grip = renderer.xr.getControllerGrip(i);
      dolly.add(ray, grip);
      const rec = { ray, grip, hand: null, src: null };
      ray.addEventListener('connected', (e) => {
        rec.src = e.data; rec.hand = e.data.handedness === 'left' ? 'L' : e.data.handedness === 'right' ? 'R' : null;
        if (rec.hand) this.ctrl[rec.hand] = rec;
      });
      ray.addEventListener('disconnected', () => { if (rec.hand && this.ctrl[rec.hand] === rec) delete this.ctrl[rec.hand]; rec.src = null; });
      ray.addEventListener('selectstart', () => this.onSelect?.(rec));
      this[`rec${i}`] = rec;
    }
    this.headPos = new Vector3(); this.headQuat = new Quaternion();
    window.addEventListener('keydown', (e) => this.sim.keys.add(e.code));
    window.addEventListener('keyup', (e) => this.sim.keys.delete(e.code));
  }

  get xr() { return this.renderer.xr.isPresenting; }

  update(dt) {
    this.dolly.updateMatrixWorld(true);
    if (this.xr) this.updateXR(); else this.updateSim(dt);
    for (const h of ['L', 'R']) for (const k of ['A', 'B', 'stick']) {
      this.edge[h][k] = this.s[h][k] && !this.prevBtn[h][k];
      this.prevBtn[h][k] = this.s[h][k];
    }
  }

  refresh() { this.dolly.updateMatrixWorld(true); if (this.xr) this.updateXR(); else this.updateSim(0); }

  updateXR() {
    this.camera.matrixWorld.decompose(this.headPos, this.headQuat, new Vector3());
    for (const h of ['L', 'R']) {
      const st = this.s[h], rec = this.ctrl[h];
      st.present = !!rec;
      if (!rec) continue;
      const gp = rec.src?.gamepad;
      const b = gp?.buttons || [], ax = gp?.axes || [];
      st.trigger = b[0]?.value ?? 0; st.grip = b[1]?.value ?? 0;
      st.stick = !!b[3]?.pressed; st.A = !!b[4]?.pressed; st.B = !!b[5]?.pressed;
      st.sx = ax[2] ?? ax[0] ?? 0; st.sy = ax[3] ?? ax[1] ?? 0;
      const touched = [3, 4, 5].some((i) => b[i]?.touched || b[i]?.pressed);
      st.thumb += ((touched ? 1 : 0) - st.thumb) * 0.4;
      if (rec.grip.visible !== false) { rec.grip.matrixWorld.decompose(st.pos, st.quat, new Vector3()); st.has = true; }
    }
  }

  // ---------- desktop simulator ----------
  updateSim(dt) {
    const sim = this.sim, k = sim.keys;
    const mv = new Vector3((k.has('KeyD') ? 1 : 0) - (k.has('KeyA') ? 1 : 0), 0, (k.has('KeyS') ? 1 : 0) - (k.has('KeyW') ? 1 : 0));
    this.simMove = mv;
    const moving = mv.lengthSq() > 0;
    sim.speed += ((moving ? 1 : 0) - sim.speed) * Math.min(1, dt * 8);
    if (sim.demo || moving) sim.phase += dt * (2.2 + 4 * sim.speed);
    const head = new Vector3(0, 1.45 + Math.abs(Math.sin(sim.phase)) * 0.05 * sim.speed, 0);
    this.headPos.copy(head).add(this.dolly.position);
    this.headQuat.setFromEuler(new Euler(-0.15 * sim.speed + Math.sin(sim.phase * 0.5) * 0.03, sim.yaw, 0, 'YXZ'));
    const yawQ = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), sim.yaw);
    const refL = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(new Vector3(0, 0, -1), new Vector3(-1, 0, 0), new Vector3(0, 1, 0)));
    const refR = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(new Vector3(0, 0, 1), new Vector3(1, 0, 0), new Vector3(0, 1, 0)));
    for (const h of ['L', 'R']) {
      const st = this.s[h], sg = h === 'L' ? -1 : 1;
      const ph = sim.phase + (h === 'L' ? 0 : Math.PI);
      const amp = 0.18 + 0.32 * sim.speed;
      const local = new Vector3(sg * 0.3, -0.62 + Math.max(0, Math.cos(ph)) * 0.22 * (0.3 + sim.speed), -0.25 - Math.sin(ph) * amp);
      // gorilla stance: hands wide, a bit forward
      st.pos.copy(local).applyQuaternion(yawQ).add(this.headPos);
      const swing = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.sin(ph) * 0.5 * (0.3 + sim.speed));
      st.quat.copy(yawQ).multiply(swing).multiply(h === 'L' ? refL : refR);
      st.present = true; st.has = true;
      st.trigger = 0.5 + 0.5 * Math.sin(ph * 1.0); st.grip = 0.5 + 0.5 * Math.cos(ph); st.thumb = 0.3;
    }
  }

  getPose() {
    const p = { head: { pos: this.headPos.clone(), quat: this.headQuat.clone() } };
    for (const h of ['L', 'R']) { const s = this.s[h]; p[h] = { pos: s.pos.clone(), quat: s.quat.clone(), trigger: s.trigger, grip: s.grip, thumb: s.thumb }; }
    return p;
  }

  rayOf(h) {
    const rec = this.ctrl[h]; if (!rec) return null;
    rec.ray.updateMatrixWorld(true);
    const o = new Vector3().setFromMatrixPosition(rec.ray.matrixWorld);
    const d = new Vector3(0, 0, -1).transformDirection(rec.ray.matrixWorld);
    return { o, d };
  }
}
