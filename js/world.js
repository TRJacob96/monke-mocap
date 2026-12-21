// Loads the Gorilla Tag map, collapses ~690 meshes into one draw call per material (Quest-friendly),
// and builds a BVH collision mesh for locomotion.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/GLTFLoader.js';
import { MeshBVH } from 'three-mesh-bvh';

const { Vector3, Sphere, Box3, Ray } = THREE;

export async function loadWorld(url, onProgress) {
  const gltf = await new GLTFLoader().loadAsync(url, (e) => onProgress?.(e.total ? e.loaded / e.total : e.loaded / 23353656));
  const src = gltf.scene;
  src.updateMatrixWorld(true);

  const matCache = new Map();
  const toLambert = (m) => {
    if (matCache.has(m)) return matCache.get(m);
    const n = new THREE.MeshLambertMaterial({
      name: m.name, map: m.map, color: m.color ? m.color.clone() : 0xffffff, side: m.side,
      transparent: m.transparent, opacity: m.opacity, alphaTest: m.alphaTest,
      emissive: m.emissive ? m.emissive.clone() : 0x000000, emissiveMap: m.emissiveMap, emissiveIntensity: m.emissiveIntensity ?? 1,
    });
    if (n.map) { n.map.anisotropy = 4; }
    matCache.set(m, n);
    return n;
  };

  // group meshes by material
  const groups = new Map();
  src.traverse((o) => {
    if (!o.isMesh || !o.geometry?.attributes?.position) return;
    const mat = Array.isArray(o.material) ? o.material[0] : o.material;
    if (!groups.has(mat)) groups.set(mat, []);
    groups.get(mat).push(o);
  });

  const world = new THREE.Group();
  world.name = 'MapMerged';
  const colPos = [], colIdx = [];
  let colBase = 0;
  const v = new Vector3(), n = new Vector3();
  const nm = new THREE.Matrix3();

  for (const [mat, meshes] of groups) {
    let vc = 0, ic = 0;
    for (const m of meshes) {
      const g = m.geometry;
      vc += g.attributes.position.count;
      ic += g.index ? g.index.count : g.attributes.position.count;
    }
    const pos = new Float32Array(vc * 3), nor = new Float32Array(vc * 3), uv = new Float32Array(vc * 2);
    const idx = new Uint32Array(ic);
    let vo = 0, io = 0;
    for (const m of meshes) {
      const g = m.geometry, P = g.attributes.position, N = g.attributes.normal, U = g.attributes.uv;
      nm.getNormalMatrix(m.matrixWorld);
      const flip = m.matrixWorld.determinant() < 0;
      for (let i = 0; i < P.count; i++) {
        v.fromBufferAttribute(P, i).applyMatrix4(m.matrixWorld);
        pos[(vo + i) * 3] = v.x; pos[(vo + i) * 3 + 1] = v.y; pos[(vo + i) * 3 + 2] = v.z;
        if (N) { n.fromBufferAttribute(N, i).applyMatrix3(nm).normalize(); nor[(vo + i) * 3] = n.x; nor[(vo + i) * 3 + 1] = n.y; nor[(vo + i) * 3 + 2] = n.z; }
        else nor[(vo + i) * 3 + 1] = 1;
        if (U) { uv[(vo + i) * 2] = U.getX(i); uv[(vo + i) * 2 + 1] = U.getY(i); }
      }
      const cnt = g.index ? g.index.count : P.count;
      for (let i = 0; i < cnt; i += 3) {
        const a = g.index ? g.index.getX(i) : i, b = g.index ? g.index.getX(i + 1) : i + 1, c = g.index ? g.index.getX(i + 2) : i + 2;
        idx[io + i] = vo + a; idx[io + i + 1] = vo + (flip ? c : b); idx[io + i + 2] = vo + (flip ? b : c);
      }
      io += cnt; vo += P.count;
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geom.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    geom.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geom.setIndex(new THREE.BufferAttribute(idx, 1));
    geom.computeBoundingSphere();
    const mesh = new THREE.Mesh(geom, toLambert(mat));
    mesh.matrixAutoUpdate = false;
    world.add(mesh);

    if (!mat.transparent && !(mat.alphaTest > 0)) {   // opaque geometry is solid
      for (let i = 0; i < pos.length; i++) colPos.push(pos[i]);
      for (let i = 0; i < idx.length; i++) colIdx.push(idx[i] + colBase);
      colBase += vc;
    }
  }

  // free the original
  src.traverse((o) => { if (o.isMesh) o.geometry.dispose(); });

  const cg = new THREE.BufferGeometry();
  cg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(colPos), 3));
  cg.setIndex(new THREE.BufferAttribute(new Uint32Array(colIdx), 1));
  const bvh = new MeshBVH(cg, { maxLeafTris: 8 });
  const box = new Box3().setFromObject(world);
  return { object: world, collider: new Collider(bvh), bounds: box, triangles: colIdx.length / 3 };
}

const _t = new Vector3(), _d = new Vector3(), _s = new Sphere(), _ray = new Ray();

export class Collider {
  constructor(bvh) { this.bvh = bvh; this.normal = new Vector3(); }

  /** Push `center` out of any geometry. Returns true if it hit anything; this.normal = summed push direction. */
  resolveSphere(center, radius, iterations = 2) {
    let hit = false;
    this.normal.set(0, 0, 0);
    for (let it = 0; it < iterations; it++) {
      let moved = false;
      _s.center = center; _s.radius = radius;
      this.bvh.shapecast({
        intersectsBounds: (b) => b.intersectsSphere(_s),
        intersectsTriangle: (tri) => {
          tri.closestPointToPoint(center, _t);
          const d = _t.distanceTo(center);
          if (d < radius) {
            if (d < 1e-5) _d.copy(tri.getNormal(new Vector3())); else _d.subVectors(center, _t).divideScalar(d);
            const depth = radius - d;
            center.addScaledVector(_d, depth);
            this.normal.addScaledVector(_d, depth);
            moved = true;
          }
          return false;
        },
      });
      if (!moved) break;
      hit = true;
    }
    if (hit) this.normal.normalize();
    return hit;
  }

  /** y of the first surface below (x, yFrom, z), or null */
  groundY(x, yFrom, z) {
    _ray.origin.set(x, yFrom, z); _ray.direction.set(0, -1, 0);
    const h = this.bvh.raycastFirst(_ray, THREE.DoubleSide);
    return h ? h.point.y : null;
  }
}
