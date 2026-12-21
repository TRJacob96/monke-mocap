// Locomotion: "monke" (push off surfaces with your hands, Gorilla Tag style), "walk" (stick + gravity), "fly".
import * as THREE from 'three';
const { Vector3, Quaternion } = THREE;

export const MODES = ['monke', 'walk', 'fly'];
const HAND_R = 0.1, HEAD_R = 0.17, G = 9.8;

export class Locomotion {
  constructor(dolly, collider, input) {
    this.dolly = dolly; this.col = collider; this.input = input;
    this.mode = 'monke';
    this.vel = new Vector3();
    this.hist = [];
    this.prev = { L: null, R: null };
    this.touch = { L: false, R: false };
    this.handWorld = { L: new Vector3(), R: new Vector3() };   // resolved (visual) hand positions
    this.grounded = false;
    this.spawn = new Vector3();
    this.minY = -200;
    this.turnLatch = false;
  }

  setMode(m) { this.mode = m; this.vel.set(0, 0, 0); this.hist.length = 0; this.prev.L = this.prev.R = null; }
  cycleMode() { this.setMode(MODES[(MODES.indexOf(this.mode) + 1) % MODES.length]); return this.mode; }
  respawn(p = this.spawn) { this.dolly.position.copy(p); this.vel.set(0, 0, 0); this.hist.length = 0; this.prev.L = this.prev.R = null; this.dolly.updateMatrixWorld(true); }

  turn(angle, pivot) {
    const d = this.dolly;
    const q = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), angle);
    const off = d.position.clone().sub(pivot).applyQuaternion(q);
    d.position.copy(pivot).add(off);
    d.quaternion.premultiply(q);
    d.updateMatrixWorld(true);
    this.prev.L = this.prev.R = null;
  }

  update(dt) {
    dt = Math.min(dt, 0.05);
    const inp = this.input, d = this.dolly;
    const xr = inp.xr;
    const L = inp.s.L, R = inp.s.R;

    // ---- turning (snap)
    if (xr) {
      if (Math.abs(R.sx) > 0.7 && !this.turnLatch) { this.turnLatch = true; this.turn(-Math.sign(R.sx) * Math.PI / 6, inp.headPos); }
      else if (Math.abs(R.sx) < 0.3) this.turnLatch = false;
    }

    let mode = this.mode;
    if (!xr && mode === 'monke') mode = 'walk';   // desktop can't push off with hands

    d.updateMatrixWorld(true);
    const head = inp.headPos.clone();
    const handRaw = { L: inp.s.L.pos.clone(), R: inp.s.R.pos.clone() };

    if (mode === 'fly') {
      const mv = this.stickMove(xr, L);
      const sp = 4.0 * (inp.s.L.stick ? 2 : 1);
      const fwd = new Vector3(0, 0, -1).applyQuaternion(inp.headQuat);
      const right = new Vector3(1, 0, 0).applyQuaternion(inp.headQuat);
      const up = xr ? -R.sy : ((inp.sim.keys.has('Space') ? 1 : 0) - (inp.sim.keys.has('ShiftLeft') ? 1 : 0));
      const v = fwd.multiplyScalar(-mv.z).add(right.multiplyScalar(mv.x));
      v.y += (xr ? -up : up) * 0.9;
      d.position.addScaledVector(v, sp * dt);
      this.vel.set(0, 0, 0);
      this.handWorld.L.copy(handRaw.L).addScaledVector(v, sp * dt); this.handWorld.R.copy(handRaw.R).addScaledVector(v, sp * dt);
      this.grounded = false;
    } else if (mode === 'walk') {
      const mv = this.stickMove(xr, L);
      const yawQ = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), new THREE.Euler().setFromQuaternion(inp.headQuat, 'YXZ').y);
      const w = new Vector3(mv.x, 0, mv.z).applyQuaternion(yawQ);
      const sp = 2.8 * (inp.s.L.stick ? 1.8 : 1);
      this.vel.x = w.x * sp; this.vel.z = w.z * sp;
      this.vel.y -= G * dt;
      if (this.grounded && ((xr && R.A && inp.edge.R.A) || (!xr && inp.sim.keys.has('Space')))) this.vel.y = 4.6;
      const delta = this.vel.clone().multiplyScalar(dt);
      d.position.add(delta);
      head.add(delta);
      this.bodyCollide(head);
      this.handWorld.L.copy(handRaw.L).add(delta); this.handWorld.R.copy(handRaw.R).add(delta);
    } else {
      this.monke(dt, head, handRaw);
    }

    if (d.position.y < this.minY) this.respawn();
    d.updateMatrixWorld(true);
  }

  /** feet + head spheres: you stand at your real height. Returns total push applied to the dolly. */
  bodyCollide(head) {
    const d = this.dolly;
    const base = new Vector3(head.x, d.position.y, head.z);
    this.grounded = false;
    const headOff = Math.max(0.7, head.y - d.position.y - 0.2);
    for (const [off, r] of [[0.32, 0.3], [headOff, HEAD_R]]) {
      const c = base.clone(); c.y = d.position.y + off;
      const before = c.clone();
      if (this.col.resolveSphere(c, r, 3)) {
        const push = c.sub(before);
        d.position.add(push); base.add(new Vector3(push.x, 0, push.z)); head.add(push);
        const nrm = this.col.normal;
        if (nrm.y > 0.5) { this.grounded = true; if (this.vel.y < 0) this.vel.y = 0; }
        else if (nrm.y < -0.5) { if (this.vel.y > 0) this.vel.y = 0; }
        else { const vn = this.vel.dot(nrm); if (vn < 0) this.vel.addScaledVector(nrm, -vn); }
      }
    }
  }

  stickMove(xr, L) {
    if (xr) { const dz = 0.15; return new Vector3(Math.abs(L.sx) > dz ? L.sx : 0, 0, Math.abs(L.sy) > dz ? L.sy : 0); }
    return this.input.simMove ? this.input.simMove.clone() : new Vector3();
  }

  monke(dt, head, handRaw) {
    const d = this.dolly, inp = this.input;
    let n = 0; const sum = new Vector3();
    for (const h of ['L', 'R']) {
      const p = handRaw[h].clone();
      const local = d.worldToLocal(p.clone());
      const res = p.clone();
      const hit = this.col.resolveSphere(res, HAND_R, 2);
      const was = this.touch[h];
      this.touch[h] = hit;
      if (hit && was && this.prev[h]) {   // push starts on the 2nd contact frame (no teleport from a fast slap)
        const delta = local.clone().sub(this.prev[h]).applyQuaternion(d.quaternion).multiplyScalar(d.scale.x);
        if (delta.length() < 0.6) { sum.sub(delta); n++; }
      }
      this.prev[h] = local;
      this.handWorld[h].copy(res);
    }
    let move;
    if (n > 0) {
      move = sum.divideScalar(n);
      d.position.add(move);
      head.add(move);
      this.vel.copy(move).divideScalar(Math.max(dt, 1e-3));
      this.hist.push(this.vel.clone()); if (this.hist.length > 8) this.hist.shift();
      for (const h of ['L', 'R']) this.handWorld[h].copy(this.handWorld[h]);   // hands stay planted
    } else {
      if (this.hist.length) {
        const avg = new Vector3(); this.hist.forEach((v) => avg.add(v)); avg.divideScalar(this.hist.length);
        if (avg.length() > 9) avg.setLength(9);
        this.vel.copy(avg); this.hist.length = 0;
      }
      this.vel.y -= G * dt;
      this.vel.multiplyScalar(1 - 0.05 * dt);
      move = this.vel.clone().multiplyScalar(dt);
      d.position.add(move); head.add(move);
      for (const h of ['L', 'R']) this.handWorld[h].copy(handRaw[h]).add(move);
    }
    // stand at real height: feet + head spheres; friction when standing
    this.bodyCollide(head);
    if (this.grounded) { this.vel.x *= 0.85; this.vel.z *= 0.85; }
    // keep hands out of the surface they touch (visual)
    for (const h of ['L', 'R']) { const c = this.handWorld[h]; if (!this.touch[h]) this.col.resolveSphere(c, HAND_R, 1); }
  }
}
