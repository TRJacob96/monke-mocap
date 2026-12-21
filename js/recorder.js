// Take recording / playback / persistence / export.
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/GLTFExporter.js';
import * as SkeletonUtils from 'three/addons/SkeletonUtils.js';

// ---------- IndexedDB ----------
const DB = 'monke-mocap', STORE = 'takes';
const open = () => new Promise((res, rej) => {
  const r = indexedDB.open(DB, 1);
  r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' });
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
const tx = async (mode, fn) => { const db = await open(); return new Promise((res, rej) => { const t = db.transaction(STORE, mode); const out = fn(t.objectStore(STORE)); t.oncomplete = () => res(out.result); t.onerror = () => rej(t.error); }); };
export const dbAll = () => tx('readonly', (s) => s.getAll()).catch(() => []);
export const dbPut = (t) => tx('readwrite', (s) => s.put(t)).catch((e) => console.warn('save failed', e));
export const dbDel = (id) => tx('readwrite', (s) => s.delete(id)).catch(() => {});

export class Recorder {
  constructor(rig) {
    this.rig = rig;
    this.takes = [];
    this.state = 'idle';         // idle | countdown | recording | playing | paused
    this.fps = 30;
    this.count = 0; this.acc = 0; this.cd = 0;
    this.cur = null;             // take being recorded
    this.sel = -1;               // selected take index
    this.t = 0;                  // playback time
    this.loop = true;
    this.onChange = () => {};
    this.onFinished = null;
  }

  async load() { this.takes = (await dbAll()).sort((a, b) => a.created - b.created); this.sel = this.takes.length - 1; this.onChange(); }

  get selected() { return this.takes[this.sel] || null; }
  get duration() { return this.state === 'recording' ? this.count / this.fps : (this.selected?.count ?? 0) / (this.selected?.fps ?? 30); }

  startCountdown(sec = 3) { if (this.state !== 'idle') return; this.state = 'countdown'; this.cd = sec; this.onChange(); }

  startRecording() {
    this.state = 'recording';
    this.cur = { id: `take_${Date.now()}`, name: `Take ${String(this.takes.length + 1).padStart(3, '0')}`, created: Date.now(), fps: this.fps, scale: this.rig.scale, frameSize: this.rig.frameSize, bones: this.rig.animBones.map((b) => b.name), frames: new Float32Array(this.rig.frameSize * this.fps * 30), count: 0 };
    this.count = 0; this.acc = 0;
    this.onChange();
  }

  stopRecording() {
    if (this.state === 'countdown') { this.state = 'idle'; this.onChange(); return null; }
    if (this.state !== 'recording') return null;
    const c = this.cur; this.cur = null;
    this.state = 'idle';
    if (c.count < 2) { this.onChange(); return null; }
    c.frames = c.frames.slice(0, c.count * c.frameSize);
    c.duration = c.count / c.fps;
    this.takes.push(c); this.sel = this.takes.length - 1;
    dbPut(c);
    this.onChange();
    return c;
  }

  toggleRecord() { if (this.state === 'idle' || this.state === 'paused') { this.stopPlayback(); this.startCountdown(3); } else this.stopRecording(); }

  /** call every frame *after* the rig has been solved */
  tick(dt) {
    if (this.state === 'countdown') {
      this.cd -= dt;
      if (this.cd <= 0) this.startRecording();
    } else if (this.state === 'recording') {
      this.acc += dt;
      const step = 1 / this.fps;
      while (this.acc >= step) {
        this.acc -= step;
        const c = this.cur, n = c.frameSize;
        if ((c.count + 1) * n > c.frames.length) { const nf = new Float32Array(c.frames.length * 2); nf.set(c.frames); c.frames = nf; }
        this.rig.getFrame(this.rig.tmpFrame); c.frames.set(this.rig.tmpFrame, c.count * n); c.count++;
        this.count = c.count;
      }
    }
  }

  /** playback: returns true if it drove the rig this frame */
  playTick(dt) {
    const t = this.selected;
    if (this.state !== 'playing' || !t) return false;
    this.t += dt;
    const dur = t.count / t.fps;
    if (this.t >= dur) { if (this.loop) this.t %= dur; else { this.t = dur; this.state = 'paused'; this.onChange(); } }
    this.rig.setFrameLerp(t.frames, t.count, this.t, t.fps);
    return true;
  }

  scrub(t) { const k = this.selected; if (!k) return; this.t = t; this.rig.setFrameLerp(k.frames, k.count, t, k.fps); }
  play() { if (!this.selected || this.state === 'recording' || this.state === 'countdown') return; this.state = 'playing'; this.rig.setScale(this.selected.scale); this.onChange(); }
  pause() { if (this.state === 'playing') { this.state = 'paused'; this.onChange(); } }
  togglePlay() { this.state === 'playing' ? this.pause() : this.play(); }
  stopPlayback() { if (this.state === 'playing' || this.state === 'paused') { this.state = 'idle'; this.onChange(); } }
  select(i) { if (!this.takes.length) return; this.sel = (i + this.takes.length) % this.takes.length; this.t = 0; this.onChange(); }

  async remove(i) { const t = this.takes[i]; if (!t) return; await dbDel(t.id); this.takes.splice(i, 1); this.sel = Math.min(this.sel, this.takes.length - 1); this.state = 'idle'; this.onChange(); }
  rename(i, name) { const t = this.takes[i]; if (t) { t.name = name; dbPut(t); this.onChange(); } }

  // ---------- export ----------
  buildClip(take, root) {
    const n = take.frameSize, N = take.count, fps = take.fps;
    const times = new Float32Array(N); for (let i = 0; i < N; i++) times[i] = i / fps;
    const tracks = [];
    const byName = new Map(); root.traverse((o) => { if (o.isBone) byName.set(o.name, o); });
    take.bones.forEach((name, bi) => {
      const v = new Float32Array(N * 4);
      for (let f = 0; f < N; f++) for (let k = 0; k < 4; k++) v[f * 4 + k] = take.frames[f * n + bi * 4 + k];
      tracks.push(new THREE.QuaternionKeyframeTrack(`${name}.quaternion`, times, v));
    });
    const po = take.bones.length * 4;
    const pv = new Float32Array(N * 3);
    for (let f = 0; f < N; f++) for (let k = 0; k < 3; k++) pv[f * 3 + k] = take.frames[f * n + po + k];
    tracks.push(new THREE.VectorKeyframeTrack(`${take.bones[0]}.position`, times, pv));
    // stretch (scale) tracks only if the arms actually stretched
    const so = po + 3, sNames = [this.rig.arm.L.upper, this.rig.arm.R.upper, this.rig.arm.L.hand, this.rig.arm.R.hand].map((b) => b.name);
    sNames.forEach((name, si) => {
      let varies = false; const v = new Float32Array(N * 3);
      for (let f = 0; f < N; f++) { const y = take.frames[f * n + so + si]; if (Math.abs(y - 1) > 1e-3) varies = true; v[f * 3] = 1; v[f * 3 + 1] = y; v[f * 3 + 2] = 1; }
      if (varies) tracks.push(new THREE.VectorKeyframeTrack(`${name}.scale`, times, v));
    });
    return new THREE.AnimationClip(take.name.replace(/\s+/g, '_'), -1, tracks);
  }

  async exportGLB(take, { withMesh = true } = {}) {
    const clone = SkeletonUtils.clone(this.rig.root);
    clone.name = 'MonkeRig';
    clone.position.set(0, 0, 0); clone.quaternion.identity();
    clone.scale.setScalar(take.scale);
    // restore rest pose so the file's bind pose is clean
    const restMap = this.rig.rest, byName = new Map();
    restMap.forEach((r, b) => byName.set(b.name, r));
    clone.traverse((o) => { if (o.isBone && byName.has(o.name)) { const r = byName.get(o.name); o.quaternion.copy(r.q); o.position.copy(r.p); o.scale.copy(r.s); } });
    clone.updateMatrixWorld(true);
    clone.traverse((o) => { if (o.isSkinnedMesh) { o.layers.set(0); } });
    const clip = this.buildClip(take, clone);
    const exporter = new GLTFExporter();
    const buf = await exporter.parseAsync(clone, { binary: true, animations: [clip], onlyVisible: false, maxTextureSize: 1024 });
    return new Blob([buf], { type: 'model/gltf-binary' });
  }

  exportJSON(take) {
    const frames = []; const n = take.frameSize;
    for (let f = 0; f < take.count; f++) frames.push(Array.from(take.frames.subarray(f * n, (f + 1) * n), (x) => +x.toFixed(5)));
    return new Blob([JSON.stringify({ format: 'monke-mocap-v1', name: take.name, fps: take.fps, rigScale: take.scale, bones: take.bones, layout: 'quat(xyzw) per bone, torso position xyz, scaleY x4 (upperArmL, upperArmR, handL, handR)', frames })], { type: 'application/json' });
  }
}

export function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
}
