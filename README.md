# Monke Mocap — Gorilla Tag motion capture for Prisma 3D

A WebXR app. Put on a Quest (or any WebXR headset), step into the real Gorilla Tag map as the real Gorilla Tag rig,
record your head + hand movement as a gorilla animation, and export it as a `.glb` (mesh + skeleton + animation)
to import into Prisma 3D.

## Run it
WebXR needs a secure context (https or localhost). Pick one:

**A. Host the folder (easiest for the headset).** Drag this whole folder onto Netlify Drop / Cloudflare Pages /
GitHub Pages. Open the https URL in the Quest Browser and press **Enter VR**.

**B. Local PC + Quest over USB.**
```bash
python3 -m http.server 8000          # in this folder, on your PC
adb reverse tcp:8000 tcp:8000        # Quest connected with USB debugging on
```
Then open `http://localhost:8000` in the Quest Browser.

Without a headset, the page runs as a desktop preview (orbit camera, demo arm swing, WASD) — same recorder and export.

## VR controls
| Input | Action |
|---|---|
| Right **A** | Record / stop (3-second countdown, HUD in view) |
| Right **B** | Open / close the menu (point with either controller, trigger to click) |
| Left **X** | Play / pause the selected take |
| Left **Y** | Cycle locomotion: Monke → Walk → Fly |
| Monke mode | Touch a surface with a hand and push — you move opposite to your hand, release to fling |
| Walk / Fly | Left stick moves, right stick snap-turns (Fly: right stick up/down = altitude) |
| Both stick clicks | Respawn |

Menu: record, play, pick take, export, delete, locomotion, respawn, rig scale −/+, **Auto-fit** (hold a T-pose for 4 s to size the
gorilla to your arm span), **Monitor** (a selfie screen that shows your gorilla), spawn spot (forest, stump top, canyon, …).

## Exporting
Takes are saved automatically in the browser (IndexedDB). Exit VR and the takes list is on the page:
**.glb** (rig + skeleton + animation clip) or **.json** (raw bone rotations). In VR the menu's *Export .glb* button also
tries to download directly.

## Notes
- Captured: torso position/rotation, head, shoulders, both arms (two-bone IK to your controllers), finger curl from
  trigger / grip / thumb. Arm stretch is exported as scale tracks only when it actually happened.
- If wrists look twisted in VR, adjust **Hand rotation trim** in the desktop side panel (saved).
- Map is merged into ~50 draw calls with Lambert shading for Quest performance.

## Layout
`index.html`, `js/` (rig IK, world+BVH collision, locomotion, recorder/exporter, VR menu), `assets/` (monke.glb, map.glb),
`vendor/` (three.js r170 and three-mesh-bvh, both MIT).
