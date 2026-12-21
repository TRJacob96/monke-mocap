// Gorilla Tag rig: loads monke.glb, drives it from head + two hand poses (WebXR or simulated)
// with analytic two-bone arm IK, procedural finger curl, and frame capture/playback.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/GLTFLoader.js';

const { Vector3, Quaternion, Matrix4, Euler } = THREE;

const Y_PI = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI);
const tv = [new Vector3(), new Vector3(), new Vector3(), new Vector3(), new Vector3()];
const tq = [new Quaternion(), new Quaternion(), new Quaternion(), new Quaternion()];
const tm = new Matrix4();

// Controller "grip" frame (OpenXR): -Z along fingers, +Y out of the back of the hand.
// Reference = arm hanging, palm toward the thigh. In user space (user faces -Z, +X right).
function refQuat(side) {
  const y = new Vector3(side === 'L' ? -1 : 1, 0, 0);
  const z = new Vector3(0, 1, 0);
  const x = new Vector3().crossVectors(y, z);
  return new Quaternion().setFromRotationMatrix(tm.makeBasis(x, y, z));
}

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const find = (root, re) => { let r = null; root.traverse((o) => { if (!r && o.isBone && re.test(o.name)) r = o; }); return r; };

export class Rig {
  static async load(url, onProgress) {
    const gltf = await new GLTFLoader().loadAsync(url, onProgress);
    return new Rig(gltf);
  }

  constructor(gltf) {
    this.gltf = gltf;
    this.root = gltf.scene;
    this.root.name = 'MonkeRig';
    this.root.updateMatrixWorld(true);

    const f = (re) => find(this.root, re);
    this.torso = f(/^torso/);
    this.head = f(/^head/);
    this.arm = {};
    this.fingers = { L: [], R: [] };
    for (const s of ['L', 'R']) {
      this.arm[s] = {
        shoulder: f(new RegExp(`^shoulder\\.?${s}`)),
        upper: f(new RegExp(`^upper_arm\\.?${s}`)),
        fore: f(new RegExp(`^forearm\\.?${s}`)),
        hand: f(new RegExp(`^hand\\.?${s}`)),
      };
      for (const [name, re] of [['index', `^f_index_0([123])_${s}`], ['middle', `^f_middle_0([123])_${s}`], ['thumb', `^thumb_0([123])_${s}`]]) {
        const chain = [1, 2, 3].map((n) => f(new RegExp(re.replace('([123])', n))));
        this.fingers[s].push({ name, chain });
      }
    }

    // Everything that gets animated, in a fixed order (this is the recording layout).
    this.animBones = [this.torso, this.head];
    for (const s of ['L', 'R']) {
      const a = this.arm[s];
      this.animBones.push(a.shoulder, a.upper, a.fore, a.hand);
      for (const fg of this.fingers[s]) this.animBones.push(...fg.chain);
    }
    this.scaleBones = [this.arm.L.upper, this.arm.R.upper, this.arm.L.hand, this.arm.R.hand];
    this.frameSize = this.animBones.length * 4 + 3 + this.scaleBones.length;

    // Capture rest pose
    const wq = new Quaternion();
    this.rest = new Map();
    this.root.traverse((o) => {
      if (!o.isBone) return;
      o.getWorldQuaternion(wq);
      this.rest.set(o, { q: o.quaternion.clone(), p: o.position.clone(), s: o.scale.clone(), wq: wq.clone(), wp: o.getWorldPosition(new Vector3()) });
    });
    const R = (b) => this.rest.get(b);
    this.eyeRest = new Vector3(0, 0.13, 0.17);                     // eye relative to head pivot, rest world axes
    this.eyeLocal = this.eyeRest.clone().applyQuaternion(R(this.head).wq.clone().invert());
    this.neckLocal = R(this.head).wp.clone().sub(R(this.torso).wp).applyQuaternion(R(this.torso).wq.clone().invert());

    // hand rotation mapping + finger bend axes
    this.refQ = { L: refQuat('L'), R: refQuat('R') };
    this.handMap = {};
    this.fingerAxes = new Map();
    for (const s of ['L', 'R']) {
      this.handMap[s] = this.refQ[s].clone().invert();
      const worldAxis = new Vector3(0, 0, s === 'L' ? -1 : 1);
      for (const fg of this.fingers[s]) for (const b of fg.chain) this.fingerAxes.set(b, worldAxis.clone().applyQuaternion(R(b).wq.clone().invert()));
    }

    this.handOffset = new Quaternion();       // user tweakable (euler degrees set via setHandOffset)
    this.handOffsetEuler = new Euler();
    this.wristBack = 0.07;                    // grip origin -> wrist, meters (user space)
    this.bodyYaw = 0;
    this.lastYaw = 0;
    this.setScale(0.7);

    // Materials / layers
    this.skinMeshes = [];
    this.root.traverse((o) => {
      if (o.isSkinnedMesh) {
        this.skinMeshes.push(o);
        o.frustumCulled = false;
        o.layers.enable(3);
        if (o.material) { o.material.metalness = 0; o.material.roughness = 1; }
      }
    });
    this.furMaterial = this.skinMeshes.map((m) => m.material).find((m) => /GorillaTagColor/i.test(m.name)) || this.skinMeshes[0].material;
    this.curl = { L: [0.2, 0.2, 0.2], R: [0.2, 0.2, 0.2] };
    this.tmpFrame = new Float32Array(this.frameSize);
  }

  setScale(s) { this.root.scale.setScalar(s); this.root.updateMatrixWorld(true); }
  get scale() { return this.root.scale.x; }
  setColor(hex) { this.furMaterial.color.set(hex); }
  setHandOffset(dx, dy, dz) {
    this.handOffsetEuler.set(THREE.MathUtils.degToRad(dx), THREE.MathUtils.degToRad(dy), THREE.MathUtils.degToRad(dz), 'XYZ');
    this.handOffset.setFromEuler(this.handOffsetEuler);
  }

  resetToRest() {
    for (const [b, r] of this.rest) { b.quaternion.copy(r.q); b.position.copy(r.p); b.scale.copy(r.s); }
    this.root.updateMatrixWorld(true);
  }

  setWorldQuat(bone, q) {
    bone.parent.getWorldQuaternion(tq[3]);
    bone.quaternion.copy(tq[3].invert().multiply(q));
  }

  /**
   * pose = { head:{pos,quat}, L:{pos,quat,trigger,grip,thumb}, R:{...} } all in world space.
   * Hand quats/positions are controller *grip* poses.
   */
  solve(pose, dt) {
    const s = this.scale;
    const R = (b) => this.rest.get(b);
    const hq = pose.head.quat;

    // --- body yaw follows the head (damped), lean follows head pitch/roll slightly
    const fwd = tv[0].set(0, 0, -1).applyQuaternion(hq);
    let yaw = this.lastYaw;
    if (Math.abs(fwd.y) < 0.9) yaw = Math.atan2(-fwd.x, -fwd.z);
    else {   // looking nearly straight up/down: use head "up" instead
      const up = tv[0].set(0, 1, 0).applyQuaternion(hq);
      const sgn = fwd.y > 0 ? -1 : 1;
      yaw = Math.atan2(-up.x * sgn, -up.z * sgn);
    }
    this.lastYaw = yaw;
    const d = wrap(yaw - this.bodyYaw);
    this.bodyYaw = Math.abs(d) > 1.4 ? yaw : wrap(this.bodyYaw + d * (1 - Math.exp(-9 * Math.min(dt || 0.016, 0.1))));
    const e = new Euler().setFromQuaternion(hq, 'YXZ');
    const bodyQ = new Quaternion().setFromEuler(new Euler(THREE.MathUtils.clamp(e.x * 0.35, -0.6, 0.35), this.bodyYaw, THREE.MathUtils.clamp(e.z * 0.3, -0.4, 0.4), 'YXZ'));

    // --- head orientation, then head/torso placement so the rig's eyes sit exactly at the HMD
    const headQ = new Quaternion().copy(hq).multiply(Y_PI).multiply(R(this.head).wq);
    const eyeW = tv[1].copy(this.eyeLocal).multiplyScalar(s).applyQuaternion(headQ);
    const headPos = tv[2].copy(pose.head.pos).sub(eyeW);
    const torsoQ = new Quaternion().copy(bodyQ).multiply(Y_PI).multiply(R(this.torso).wq);
    const torsoPos = tv[3].copy(this.neckLocal).multiplyScalar(s).applyQuaternion(torsoQ).multiplyScalar(-1).add(headPos);
    this.setWorldQuat(this.torso, torsoQ);
    this.torso.position.copy(this.torso.parent.worldToLocal(tv[4].copy(torsoPos)));
    this.setWorldQuat(this.head, headQ);
    this.torso.updateWorldMatrix(true, true);

    // --- arms
    for (const side of ['L', 'R']) this.solveArm(side, pose[side], bodyQ);
    this.root.updateMatrixWorld(true);
  }

  solveArm(side, hp, bodyQ) {
    const a = this.arm[side];
    const R = (b) => this.rest.get(b);
    for (const b of [a.shoulder, a.upper, a.fore, a.hand]) { b.quaternion.copy(R(b).q); b.scale.set(1, 1, 1); }
    a.shoulder.updateWorldMatrix(true, true);

    const sh = a.upper.getWorldPosition(new Vector3());
    const elbowRest = a.fore.getWorldPosition(new Vector3());
    const wristRest = a.hand.getWorldPosition(new Vector3());
    const L1 = elbowRest.distanceTo(sh), L2 = wristRest.distanceTo(elbowRest);

    const wristTarget = new Vector3(0, 0, this.wristBack).applyQuaternion(hp.quat).add(hp.pos);
    const t = wristTarget.clone().sub(sh);
    let dist = t.length();
    const dir = t.clone().divideScalar(dist || 1);
    const maxReach = L1 + L2;
    let k = 1;
    if (dist > maxReach) { k = dist / maxReach; }
    dist = Math.max(dist, Math.abs(L1 - L2) + 1e-3);
    const l1 = L1 * k, l2 = L2 * k;
    const aa = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist);
    const hh = Math.sqrt(Math.max(l1 * l1 - aa * aa, 0));
    const sgn = side === 'L' ? -1 : 1;
    const pole = new Vector3(sgn * 0.7, -0.8, 0.45).applyQuaternion(bodyQ);
    pole.addScaledVector(dir, -pole.dot(dir)).normalize();
    const elbow = sh.clone().addScaledVector(dir, aa).addScaledVector(pole, hh);
    const wristFinal = sh.clone().addScaledVector(dir, dist);

    // upper arm
    const q = new Quaternion();
    const cur1 = elbowRest.clone().sub(sh).normalize();
    const want1 = elbow.clone().sub(sh).normalize();
    a.upper.getWorldQuaternion(q);
    q.premultiply(new Quaternion().setFromUnitVectors(cur1, want1));
    this.setWorldQuat(a.upper, q);
    if (k > 1.0005) a.upper.scale.set(1, k, 1);
    a.upper.updateWorldMatrix(true, true);

    // forearm
    const fpos = a.fore.getWorldPosition(new Vector3());
    const cur2 = a.hand.getWorldPosition(new Vector3()).sub(fpos).normalize();
    const want2 = wristFinal.clone().sub(fpos).normalize();
    a.fore.getWorldQuaternion(q);
    q.premultiply(new Quaternion().setFromUnitVectors(cur2, want2));
    this.setWorldQuat(a.fore, q);
    a.fore.updateWorldMatrix(true, true);

    // hand: controller orientation mapped onto the rig's rest hand frame
    const hq = new Quaternion().copy(hp.quat).multiply(this.handMap[side]).multiply(this.handOffset).multiply(Y_PI).multiply(R(a.hand).wq);
    this.setWorldQuat(a.hand, hq);
    if (k > 1.0005) a.hand.scale.set(1, 1 / k, 1);

    // fingers
    const c = this.curl[side];
    c[0] += ((hp.trigger ?? 0) * 0.85 + 0.12 - c[0]) * 0.5;   // index
    c[1] += ((hp.grip ?? 0) * 0.85 + 0.12 - c[1]) * 0.5;      // middle
    c[2] += ((hp.thumb ?? 0) * 0.7 + 0.08 - c[2]) * 0.5;      // thumb
    const ang = [[1.15, 1.35, 1.0], [1.15, 1.35, 1.0], [0.55, 0.6, 0.7]];
    this.fingers[side].forEach((fg, fi) => {
      fg.chain.forEach((b, j) => {
        b.quaternion.copy(R(b).q).multiply(tq[0].setFromAxisAngle(this.fingerAxes.get(b), ang[fi][j] * c[fi]));
      });
    });
  }

  // ---- recording layout -------------------------------------------------
  getFrame(out = new Float32Array(this.frameSize)) {
    let o = 0;
    for (const b of this.animBones) { b.quaternion.toArray(out, o); o += 4; }
    this.torso.position.toArray(out, o); o += 3;
    for (const b of this.scaleBones) out[o++] = b.scale.y;
    return out;
  }

  setFrame(arr, off = 0) {
    let o = off;
    for (const b of this.animBones) { b.quaternion.fromArray(arr, o); o += 4; }
    this.torso.position.fromArray(arr, o); o += 3;
    for (const b of this.scaleBones) b.scale.set(1, arr[o++], 1);
    this.root.updateMatrixWorld(true);
  }

  setFrameLerp(buf, count, t, fps) {
    const f = Math.min(Math.max(t * fps, 0), count - 1);
    const i = Math.floor(f), j = Math.min(i + 1, count - 1), u = f - i;
    const n = this.frameSize;
    const A = buf.subarray(i * n, (i + 1) * n), B = buf.subarray(j * n, (j + 1) * n);
    const out = this.tmpFrame;
    let o = 0;
    const qa = tq[0], qb = tq[1];
    for (let b = 0; b < this.animBones.length; b++, o += 4) {
      qa.fromArray(A, o); qb.fromArray(B, o); qa.slerp(qb, u); qa.toArray(out, o);
    }
    for (; o < n; o++) out[o] = A[o] + (B[o] - A[o]) * u;
    this.setFrame(out);
  }

  worldPos(bone) { return bone.getWorldPosition(new Vector3()); }
}
