import * as THREE from 'three';
import { Rig } from './rig.js';
import { loadWorld } from './world.js';
import { Input } from './input.js';
import { Locomotion, MODES } from './locomotion.js';
import { Recorder, download } from './recorder.js';
import { VRMenu, HUD } from './vrui.js';

const $ = (id) => document.getElementById(id);
const { Vector3, Quaternion } = THREE;
const params = new URLSearchParams(location.search);
const MODE_LABEL = { monke: 'Monke (hand push)', walk: 'Walk (stick)', fly: 'Fly (stick)' };

// ------------------------------------------------------------------ settings
const cfg = Object.assign({ scale: 0.7, color: '#ffffff', mode: 'monke', fps: 30, hx: 0, hy: 0, hz: 0, spawn: 0 }, JSON.parse(localStorage.getItem('monke-cfg') || '{}'));
const saveCfg = () => localStorage.setItem('monke-cfg', JSON.stringify(cfg));

// ------------------------------------------------------------------ renderer / scene
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: !!params.get('shot') });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
$('stage').appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(65, innerWidth / innerHeight, 0.05, 1500);
const dolly = new THREE.Group(); dolly.name = 'dolly'; scene.add(dolly);
scene.add(camera);

// sky
const sky = new THREE.Mesh(new THREE.SphereGeometry(700, 24, 12), new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, fog: false,
  vertexShader: 'varying vec3 p; void main(){ p=normalize(position); gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }',
  fragmentShader: 'varying vec3 p; void main(){ float h=clamp(p.y*1.4+0.1,0.,1.); vec3 c=mix(vec3(.82,.9,.95),vec3(.28,.56,.86),pow(h,.7)); if(p.y<0.) c=mix(vec3(.82,.9,.95),vec3(.25,.3,.28),clamp(-p.y*3.,0.,1.)); gl_FragColor=vec4(c,1.); }',
}));
scene.add(sky);
const hemi = new THREE.HemisphereLight(0xffffff, 0x8a9a80, 2.1); hemi.layers.enable(3); scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff4e0, 1.5); sun.position.set(30, 60, 20); sun.layers.enable(3); scene.add(sun);

// ------------------------------------------------------------------ load
const setLoad = (p, msg) => { $('loadbar').style.width = `${Math.round(p * 100)}%`; $('loadmsg').textContent = msg; };
let rig, world, input, loco, rec, menu, hud;
let spawns = [];

async function boot() {
  setLoad(0.02, 'Loading Gorilla Tag rig…');
  rig = await Rig.load('assets/monke.glb');
  scene.add(rig.root);
  rig.setScale(cfg.scale); rig.setColor(cfg.color); rig.setHandOffset(cfg.hx, cfg.hy, cfg.hz);
  setLoad(0.08, 'Loading Gorilla Tag map (23 MB)…');
  if (params.get('map') !== '0') {
    world = await loadWorld('assets/map.glb', (p) => setLoad(0.08 + p * 0.7, `Loading Gorilla Tag map… ${Math.round(p * 100)}%`));
    setLoad(0.9, 'Building collision…');
    scene.add(world.object);
  } else {
    // flat test ground
    const g = new THREE.Mesh(new THREE.PlaneGeometry(200, 200).rotateX(-Math.PI / 2), new THREE.MeshLambertMaterial({ color: 0x6b8f55 }));
    scene.add(g);
    const { Collider } = await import('./world.js');
    const { MeshBVH } = await import('three-mesh-bvh');
    const geo = new THREE.PlaneGeometry(200, 200).rotateX(-Math.PI / 2);
    world = { object: g, collider: new Collider(new MeshBVH(geo)), bounds: new THREE.Box3(new THREE.Vector3(-100, 0, -100), new THREE.Vector3(100, 10, 100)) };
  }
  input = new Input(renderer, scene, dolly, camera);
  loco = new Locomotion(dolly, world.collider, input);
  loco.setMode(MODES.includes(cfg.mode) ? cfg.mode : 'monke');
  rec = new Recorder(rig); rec.fps = cfg.fps;
  menu = new VRMenu(scene, camera); hud = new HUD(camera);
  await rec.load();
  findSpawns();
  buildMenu();
  buildDOM();
  input.onSelect = (r) => { if (menu.visible) menu.click(input.rayOf(r.hand)); };
  loco.spawn.copy(spawns[cfg.spawn]?.pos || spawns[0].pos);
  loco.respawn();
  rig.resetToRest();
  setLoad(1, 'Ready');
  $('loading').classList.add('done');
  setupXRButton();
  renderer.setAnimationLoop(frame);
  window.__app = { THREE, menu, hud, mon, rig, world, loco, rec, input, renderer, scene, camera, dolly, cfg, setMonitor, orbit };
  window.__ready = true;
}

function findSpawns() {
  const defs = [['Forest meadow', -34, 10], ['Stump top', 3, -13], ['Forest south', -20, 40], ['Canyon floor', -5, -70], ['Forest north', -15, -22]];
  spawns = [];
  for (const [name, x, z] of defs) {
    const y = world.collider.groundY(x, (world.bounds.max.y || 60) + 5, z);
    if (y !== null) spawns.push({ name, pos: new Vector3(x, y + 0.05, z) });
  }
  if (!spawns.length) spawns.push({ name: 'Origin', pos: new Vector3(0, 2, 0) });
}

// ------------------------------------------------------------------ monitor (selfie screen, avatar only)
const mon = { on: false, rt: null, cam: null, mesh: null, acc: 0 };
function setMonitor(on) {
  mon.on = on;
  if (on && !mon.mesh) {
    mon.rt = new THREE.WebGLRenderTarget(512, 640, { colorSpace: THREE.SRGBColorSpace });
    mon.cam = new THREE.PerspectiveCamera(38, 512 / 640, 0.1, 30); mon.cam.layers.set(3);
    mon.mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.9 * 640 / 512), new THREE.MeshBasicMaterial({ map: mon.rt.texture, side: THREE.DoubleSide, toneMapped: false }));
    mon.mesh.scale.x = -1;   // mirrored, like a selfie screen
    const frameM = new THREE.Mesh(new THREE.PlaneGeometry(0.96, 0.96 * 640 / 512 + 0.06), new THREE.MeshBasicMaterial({ color: 0x0b1015, side: THREE.DoubleSide }));
    frameM.position.z = -0.004; mon.mesh.add(frameM);
    scene.add(mon.mesh);
    placeMonitor();
  }
  if (mon.mesh) mon.mesh.visible = on;
  menu?.dirty !== undefined && (menu.dirty = true);
  refreshDOM();
}
function placeMonitor() {
  const head = input.headPos.clone();
  const f = new Vector3(0, 0, -1).applyQuaternion(input.headQuat); f.y = 0; f.normalize();
  mon.mesh.position.copy(head).addScaledVector(f, 2.0); mon.mesh.position.y = head.y - 0.1;
  mon.mesh.lookAt(head.x, mon.mesh.position.y, head.z);
  mon.mesh.updateMatrixWorld(true);
  // camera sits where the screen is, so the avatar sees itself "in the mirror"
  mon.cam.position.copy(mon.mesh.position); mon.cam.position.y += 0.05;
}
function renderMonitor(dt) {
  if (!mon.on || !mon.mesh) return;
  mon.acc += dt; if (mon.acc < 1 / 24) return; mon.acc = 0;
  const target = rig.head.getWorldPosition(new Vector3()); target.y -= 0.18 * rig.scale;
  mon.cam.position.y = THREE.MathUtils.lerp(mon.cam.position.y, target.y + 0.05, 0.2);
  mon.cam.lookAt(target);
  mon.cam.updateMatrixWorld(true);
  const xr = renderer.xr.enabled; renderer.xr.enabled = false;
  const bg = scene.background; scene.background = null;
  sky.visible = false; mon.mesh.visible = false; menu.mesh.visible = false;
  const col = new THREE.Color(); renderer.getClearColor(col); const a = renderer.getClearAlpha();
  renderer.setClearColor(0x16222c, 1);
  const rt = renderer.getRenderTarget();
  renderer.setRenderTarget(mon.rt); renderer.clear(); renderer.render(scene, mon.cam);
  renderer.setRenderTarget(rt);
  renderer.setClearColor(col, a);
  sky.visible = true; mon.mesh.visible = true; menu.mesh.visible = menu.visible;
  scene.background = bg; renderer.xr.enabled = xr;
}

// ------------------------------------------------------------------ desktop orbit camera
const orbit = { az: 0, pol: 1.25, dist: 3.4, face: false, auto: true };
let drag = null;
renderer.domElement.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY }; renderer.domElement.setPointerCapture(e.pointerId); });
renderer.domElement.addEventListener('pointerup', () => (drag = null));
renderer.domElement.addEventListener('pointermove', (e) => { if (!drag) return; orbit.az -= (e.clientX - drag.x) * 0.006; orbit.pol = THREE.MathUtils.clamp(orbit.pol - (e.clientY - drag.y) * 0.005, 0.2, 1.75); drag = { x: e.clientX, y: e.clientY }; });
renderer.domElement.addEventListener('wheel', (e) => { orbit.dist = THREE.MathUtils.clamp(orbit.dist * (1 + Math.sign(e.deltaY) * 0.1), 1, 14); e.preventDefault(); }, { passive: false });
addEventListener('resize', () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); });
addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  if (e.code === 'KeyR') rec?.toggleRecord();
  if (e.code === 'KeyP') rec?.togglePlay();
  if (e.code === 'KeyG') input && (input.sim.demo = !input.sim.demo);
});

function updateDesktopCamera() {
  if (renderer.xr.isPresenting) return;
  const target = (orbit.focus || rig.head).getWorldPosition(new Vector3());
  const off = new Vector3(Math.sin(orbit.az) * Math.sin(orbit.pol), Math.cos(orbit.pol), Math.cos(orbit.az) * Math.sin(orbit.pol)).multiplyScalar(orbit.dist);
  camera.position.copy(target).add(off); camera.lookAt(target);
  // the avatar walks "away from camera" (or faces it, for previewing the face)
  const wantYaw = orbit.az + (orbit.face ? Math.PI : 0);
  let d = Math.atan2(Math.sin(wantYaw - input.sim.yaw), Math.cos(wantYaw - input.sim.yaw));
  input.sim.yaw += d * 0.15;
}

// ------------------------------------------------------------------ frame loop
let last = performance.now(), domAcc = 0;
const stat = { fps: 0, n: 0, t: 0 };
function frame() {
  const now = performance.now();
  const dt = Math.min((now - last) / 1000, 0.1); last = now;
  stat.n++; stat.t += dt; if (stat.t > 0.5) { stat.fps = Math.round(stat.n / stat.t); stat.n = 0; stat.t = 0; }
  const xr = renderer.xr.isPresenting;

  input.update(dt);
  handleButtons(xr);
  if (!xr) updateDesktopCamera();
  loco.update(dt);
  input.refresh();
  const pose = input.getPose();
  if (xr && loco.mode === 'monke') { pose.L.pos.copy(loco.handWorld.L); pose.R.pos.copy(loco.handWorld.R); }

  if (!rec.playTick(dt)) {
    if (rec.state !== 'paused') rig.solve(pose, dt);
  }
  rec.tick(dt);

  // HUD + menu
  if (rec.state === 'countdown') hud.set(String(Math.ceil(rec.cd)), '#ffd60a', true);
  else if (rec.state === 'recording') hud.set(`● ${fmt(rec.count / rec.fps)}`, '#ff3b30');
  else if (rec.state === 'playing') hud.set(`▶ ${fmt(rec.t)}`, '#32d74b');
  else if (autoFit.t > 0) hud.set(`T-POSE ${Math.ceil(autoFit.t)}`, '#64d2ff', false);
  else hud.set('');
  if (autoFit.t > 0) { autoFit.t -= dt; if (autoFit.t <= 0) doAutoFit(pose); }
  if (xr) menu.update({ L: input.rayOf('L'), R: input.rayOf('R') }, dt);

  renderMonitor(dt);
  renderer.render(scene, camera);

  domAcc += dt; if (domAcc > 0.15) { domAcc = 0; refreshDOM(); }
}

// ------------------------------------------------------------------ controller shortcuts
function handleButtons(xr) {
  if (!xr) return;
  const e = input.edge;
  if (e.R.A) rec.toggleRecord();
  if (e.R.B) menu.toggle(input.headPos, input.headQuat);
  if (e.L.A) rec.togglePlay();
  if (e.L.B) cycleMode();
  if (e.L.stick && input.s.R.stick) loco.respawn();
}
function cycleMode() { cfg.mode = loco.cycleMode(); saveCfg(); menu.dirty = true; refreshDOM(); }

// ------------------------------------------------------------------ auto-fit
const autoFit = { t: 0 };
function doAutoFit(pose) {
  const span = pose.L.pos.distanceTo(pose.R.pos);
  const saved = rig.scale; rig.setScale(1); rig.resetToRest();
  const wp = (b) => b.getWorldPosition(new Vector3());
  const rigSpan = wp(rig.arm.L.upper).distanceTo(wp(rig.arm.R.upper)) + 2 * (wp(rig.arm.L.fore).distanceTo(wp(rig.arm.L.upper)) + wp(rig.arm.L.hand).distanceTo(wp(rig.arm.L.fore)));
  const s = THREE.MathUtils.clamp((span - 0.1) / rigSpan, 0.35, 1.2);
  setScale(Number.isFinite(s) && span > 0.6 ? s : saved);
}
function setScale(s) { cfg.scale = +s.toFixed(3); rig.setScale(cfg.scale); saveCfg(); menu.dirty = true; refreshDOM(); }

// ------------------------------------------------------------------ VR menu
function buildMenu() {
  const B = (label, x, y, w, h, action, o = {}) => ({ label: typeof label === 'function' ? label : () => label, x, y, w, h, action, ...o });
  const cur = () => rec.selected;
  menu.title = () => 'MONKE MOCAP';
  menu.lines = () => [
    rec.state === 'recording' ? `● RECORDING  ${fmt(rec.count / rec.fps)}` : rec.state === 'countdown' ? `Starting in ${Math.ceil(rec.cd)}…` : rec.state === 'playing' ? `▶ Playing  ${fmt(rec.t)} / ${fmt(rec.duration)}` : 'Ready',
    `${rec.takes.length} take${rec.takes.length === 1 ? '' : 's'} saved · rig scale ${cfg.scale.toFixed(2)}`,
  ];
  menu.setLayout([
    B(() => (rec.state === 'recording' || rec.state === 'countdown' ? '■  STOP' : '●  RECORD'), 36, 230, 318, 90, () => rec.toggleRecord(), { active: () => rec.state === 'recording' || rec.state === 'countdown' }),
    B(() => (rec.state === 'playing' ? '❚❚  PAUSE' : '▶  PLAY TAKE'), 366, 230, 318, 90, () => rec.togglePlay(), { enabled: () => !!cur() && rec.state !== 'recording' && rec.state !== 'countdown', active: () => rec.state === 'playing', tone: '#1f7a52' }),
    B('◀', 36, 338, 130, 90, () => rec.select(rec.sel - 1), { enabled: () => rec.takes.length > 1 }),
    B(() => (cur() ? `${cur().name}  ·  ${fmt(cur().count / cur().fps)}` : 'no takes yet'), 178, 338, 364, 90, () => {}, { enabled: () => false, font: 28 }),
    B('▶', 554, 338, 130, 90, () => rec.select(rec.sel + 1), { enabled: () => rec.takes.length > 1 }),
    B('⬇  Export .glb', 36, 446, 318, 90, () => exportTake(cur(), 'glb'), { enabled: () => !!cur() }),
    B('🗑  Delete take', 366, 446, 318, 90, () => rec.remove(rec.sel), { enabled: () => !!cur() }),
    B(() => `Move: ${MODE_LABEL[loco.mode].split(' ')[0]}`, 36, 554, 318, 90, cycleMode),
    B('⟲  Respawn', 366, 554, 318, 90, () => loco.respawn()),
    B('−', 36, 662, 130, 90, () => setScale(Math.max(0.35, cfg.scale - 0.05))),
    B('Auto-fit (T-pose)', 178, 662, 364, 90, () => { menu.hide(); autoFit.t = 4; }, { font: 28 }),
    B('+', 554, 662, 130, 90, () => setScale(Math.min(1.2, cfg.scale + 0.05))),
    B(() => `Monitor: ${mon.on ? 'ON' : 'off'}`, 36, 770, 318, 90, () => { setMonitor(!mon.on); }, { active: () => mon.on, tone: '#1f7a52' }),
    B(() => `Spot: ${spawns[cfg.spawn]?.name ?? '-'}`, 366, 770, 318, 90, () => { cfg.spawn = (cfg.spawn + 1) % spawns.length; saveCfg(); loco.spawn.copy(spawns[cfg.spawn].pos); loco.respawn(); }, { font: 28 }),
    B('Close menu  (B)', 36, 878, 648, 70, () => menu.hide(), { font: 28 }),
  ]);
}

// ------------------------------------------------------------------ export
async function exportTake(take, kind) {
  if (!take) return;
  try {
    const base = `monke_${take.name.replace(/\s+/g, '_').toLowerCase()}`;
    if (kind === 'json') download(rec.exportJSON(take), `${base}.json`);
    else { flash('Building .glb…'); download(await rec.exportGLB(take), `${base}.glb`); flash(`Exported ${base}.glb`); }
  } catch (err) { console.error(err); flash(`Export failed: ${err.message}`); }
}
let flashT = 0;
function flash(msg) { $('toast').textContent = msg; $('toast').classList.add('show'); clearTimeout(flashT); flashT = setTimeout(() => $('toast').classList.remove('show'), 4000); }

// ------------------------------------------------------------------ DOM UI
const fmt = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
function buildDOM() {
  $('btnRec').onclick = () => rec.toggleRecord();
  $('btnPlay').onclick = () => rec.togglePlay();
  $('btnStopPlay').onclick = () => { rec.stopPlayback(); };
  $('scrub').oninput = (e) => { rec.pause(); rec.scrub(+e.target.value * (rec.selected.count / rec.selected.fps)); };
  $('mode').innerHTML = MODES.map((m) => `<option value="${m}">${MODE_LABEL[m]}</option>`).join('');
  $('mode').value = loco.mode; $('mode').onchange = (e) => { loco.setMode(e.target.value); cfg.mode = e.target.value; saveCfg(); };
  $('scale').value = cfg.scale; $('scale').oninput = (e) => setScale(+e.target.value);
  $('color').value = cfg.color; $('color').oninput = (e) => { cfg.color = e.target.value; rig.setColor(cfg.color); saveCfg(); };
  $('fps').value = cfg.fps; $('fps').onchange = (e) => { cfg.fps = +e.target.value; rec.fps = cfg.fps; saveCfg(); };
  for (const k of ['hx', 'hy', 'hz']) { $(k).value = cfg[k]; $(k).oninput = () => { cfg[k] = +$(k).value; rig.setHandOffset(cfg.hx, cfg.hy, cfg.hz); $(k + 'v').textContent = cfg[k] + '°'; saveCfg(); }; $(k + 'v').textContent = cfg[k] + '°'; }
  $('spawn').innerHTML = spawns.map((s, i) => `<option value="${i}">${s.name}</option>`).join('');
  $('spawn').value = cfg.spawn; $('spawn').onchange = (e) => { cfg.spawn = +e.target.value; saveCfg(); loco.spawn.copy(spawns[cfg.spawn].pos); loco.respawn(); };
  $('btnMonitor').onclick = () => setMonitor(!mon.on);
  $('btnFit').onclick = () => { autoFit.t = 4; flash('Hold your arms out in a T-pose…'); };
  $('face').onchange = (e) => (orbit.face = e.target.checked);
  $('demo').onchange = (e) => (input.sim.demo = e.target.checked);
  rec.onChange = () => { refreshDOM(true); menu.dirty = true; };
  refreshDOM(true);
}

let lastListKey = '';
function refreshDOM(force) {
  if (!rec) return;
  const st = rec.state;
  $('status').textContent = st === 'recording' ? `● REC ${fmt(rec.count / rec.fps)}` : st === 'countdown' ? `Recording in ${Math.ceil(rec.cd)}…` : st === 'playing' ? `▶ ${fmt(rec.t)}` : st === 'paused' ? 'Paused' : 'Idle';
  $('status').className = st;
  $('btnRec').textContent = st === 'recording' || st === 'countdown' ? '■ Stop (R)' : '● Record (R)';
  $('btnRec').classList.toggle('on', st === 'recording' || st === 'countdown');
  $('btnPlay').textContent = st === 'playing' ? '❚❚ Pause (P)' : '▶ Play (P)';
  $('btnPlay').disabled = !rec.selected || st === 'recording' || st === 'countdown';
  $('btnMonitor').textContent = mon.on ? 'Monitor: on' : 'Monitor: off';
  $('fpsRead').textContent = `${stat.fps} fps`;
  $('scaleV').textContent = cfg.scale.toFixed(2);
  $('mode').value = loco.mode;
  const t = rec.selected;
  $('scrub').disabled = !t || st === 'recording';
  if (t && (st === 'playing')) $('scrub').value = Math.min(1, rec.t / (t.count / t.fps));
  const key = JSON.stringify([rec.takes.map((x) => [x.id, x.name, x.count]), rec.sel]);
  if (force || key !== lastListKey) {
    lastListKey = key;
    const el = $('takes'); el.innerHTML = '';
    if (!rec.takes.length) el.innerHTML = '<div class="empty">No takes yet. Press ● Record (or A in VR).</div>';
    rec.takes.forEach((tk, i) => {
      const d = document.createElement('div'); d.className = 'take' + (i === rec.sel ? ' sel' : '');
      d.innerHTML = `<div class="tn"><b></b><span>${fmt(tk.count / tk.fps)} · ${tk.fps} fps · ${tk.count} frames</span></div><div class="ta"><button data-a="sel">Select</button><button data-a="glb" class="pri">.glb</button><button data-a="json">.json</button><button data-a="del" class="dng">✕</button></div>`;
      d.querySelector('b').textContent = tk.name;
      d.querySelector('b').ondblclick = () => { const n = prompt('Rename take', tk.name); if (n) rec.rename(i, n); };
      d.onclick = (ev) => {
        const a = ev.target.dataset?.a;
        if (a === 'glb') exportTake(tk, 'glb'); else if (a === 'json') exportTake(tk, 'json');
        else if (a === 'del') { if (confirm(`Delete ${tk.name}?`)) rec.remove(i); }
        else { rec.stopPlayback(); rec.select(i); }
      };
      el.appendChild(d);
    });
  }
}

// ------------------------------------------------------------------ XR entry
async function setupXRButton() {
  const btn = $('btnVR');
  if (!navigator.xr) { btn.textContent = 'VR not available in this browser'; btn.disabled = true; return; }
  const ok = await navigator.xr.isSessionSupported('immersive-vr').catch(() => false);
  if (!ok) { btn.textContent = 'VR not supported on this device'; btn.disabled = true; return; }
  btn.textContent = '🥽 Enter VR';
  btn.onclick = async () => {
    if (renderer.xr.isPresenting) { renderer.xr.getSession().end(); return; }
    try {
      const session = await navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor', 'bounded-floor'] });
      await renderer.xr.setSession(session);
    } catch (e) { flash(`Could not start VR: ${e.message}`); }
  };
  renderer.xr.addEventListener('sessionstart', () => {
    btn.textContent = 'Exit VR'; document.body.classList.add('invr');
    dolly.add(camera); camera.position.set(0, 0, 0);
    loco.setMode(MODES.includes(cfg.mode) ? cfg.mode : 'monke');
    loco.respawn();
    setTimeout(() => menu.show(input.headPos, input.headQuat), 600);
  });
  renderer.xr.addEventListener('sessionend', () => {
    btn.textContent = '🥽 Enter VR'; document.body.classList.remove('invr');
    scene.add(camera); menu.hide();
    renderer.setSize(innerWidth, innerHeight);
    flash('Back on desktop: your takes are below — download the .glb for Prisma 3D.');
  });
}

boot().catch((e) => { console.error(e); $('loadmsg').textContent = `Error: ${e.message}`; $('loadmsg').style.color = '#ff6b6b'; });
