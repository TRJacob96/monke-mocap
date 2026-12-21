# Monke Mocap – Quest APK

Native Quest app (Godot 4.4 + OpenXR). Gorilla Tag rig + map, in-VR menu, mocap recording.

## Install
Enable developer mode on the Quest, then:
    adb install -r build/monke-mocap.apk
(or sideload with SideQuest). Launch from Library -> Unknown Sources.

## Controls
- Right A: record (3 s countdown) / stop    - Right B: menu
- Left X: play last take                    - Left Y: cycle monke / walk / fly
- Both stick clicks: respawn
Menu: take list, export/delete, scale (Auto-fit), selfie monitor, spawn spots, wrist trim X/Y/Z.

## Export
Menu -> Export writes a .glb (animated rig, for Prisma 3D / Blender) + .json.
Open http://<quest-ip>:8080 on a phone/PC on the same Wi-Fi, or:
    adb pull /sdcard/Android/data/com.monkemocap.quest/files/exports

Status: tested headless (rig IK, export, locomotion); not yet tested on a real headset.
