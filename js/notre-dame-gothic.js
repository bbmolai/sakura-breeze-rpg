// 哥特西立面与双塔外观层：沿用原结构 ID / 支撑图 / HP
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// Merge static child meshes of a single rigid destructible piece grouped by material
// (preserves exact root object reference, transform, shadows, InstancedMesh children & physics colliders)
function mergeStaticPiece(rootObj) {
  if (!rootObj || !rootObj.children || rootObj.children.length === 0) return rootObj;

  rootObj.updateMatrixWorld(true);
  const invRootWorld = new THREE.Matrix4().copy(rootObj.matrixWorld).invert();
  const relMatrix = new THREE.Matrix4();

  const groups = new Map(); // material -> { mat, geos, castShadow, receiveShadow }
  const toRemove = [];
  let rootEligible = false;
  let rootMat = null;

  function pushMeshGeo(mesh, isRoot) {
    const geo = mesh.geometry;
    if (!geo || !geo.attributes || !geo.attributes.position || geo.attributes.position.count === 0) {
      return false;
    }
    const mat = mesh.material;
    if (!mat || Array.isArray(mat)) return false;

    const src = geo.index ? geo.toNonIndexed() : geo.clone();
    if (!isRoot) {
      relMatrix.multiplyMatrices(invRootWorld, mesh.matrixWorld);
      src.applyMatrix4(relMatrix);
    }
    if (!src.attributes.normal) {
      src.computeVertexNormals();
    }
    const posCount = src.attributes.position.count;
    if (!src.attributes.uv) {
      src.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(posCount * 2), 2));
    }
    // Keep strictly uniform (position, normal, uv) attributes so mergeGeometries never mismatches
    for (const attrName of Object.keys(src.attributes)) {
      if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv') {
        src.deleteAttribute(attrName);
      }
    }
    // Ensure non-interleaved standard Float32 BufferAttributes
    for (const attrName of ['position', 'normal', 'uv']) {
      const a = src.attributes[attrName];
      if (a && a.isInterleavedBufferAttribute) {
        const arr = new Float32Array(a.count * a.itemSize);
        for (let i = 0; i < a.count; i++) {
          arr[i * a.itemSize] = a.getX(i);
          if (a.itemSize > 1) arr[i * a.itemSize + 1] = a.getY(i);
          if (a.itemSize > 2) arr[i * a.itemSize + 2] = a.getZ(i);
        }
        src.setAttribute(attrName, new THREE.BufferAttribute(arr, a.itemSize));
      }
    }

    let bucket = groups.get(mat);
    if (!bucket) {
      bucket = { mat, geos: [], castShadow: false, receiveShadow: false };
      groups.set(mat, bucket);
    }
    bucket.geos.push(src);
    if (mesh.castShadow) bucket.castShadow = true;
    if (mesh.receiveShadow) bucket.receiveShadow = true;
    return true;
  }

  let eligibleCount = 0;
  if (rootObj.isMesh && !rootObj.isInstancedMesh) {
    if (pushMeshGeo(rootObj, true)) {
      rootEligible = true;
      rootMat = rootObj.material;
      eligibleCount++;
    }
  }

  const stack = [...rootObj.children];
  while (stack.length > 0) {
    const child = stack.pop();
    if (!child || child.isInstancedMesh || child.isLight || child.isSprite || child.isPoints) continue;
    if (child.isMesh && child.children.length === 0) {
      if (pushMeshGeo(child, false)) {
        toRemove.push(child);
        eligibleCount++;
      }
    } else {
      // Recurse if nested group/mesh has children; only collect leaf meshes to keep transforms exact
      if (child.isMesh && pushMeshGeo(child, false)) {
        // Detach its children safely before removal if needed; here gothic children are always flat leaves
        eligibleCount++;
      }
      for (let i = 0; i < child.children.length; i++) {
        stack.push(child.children[i]);
      }
    }
  }

  // Only rewrite if merging actually reduces draw calls!
  if (eligibleCount <= groups.size || toRemove.length === 0) {
    groups.forEach(b => b.geos.forEach(g => g.dispose()));
    return rootObj;
  }

  // Merge each material bucket
  const mergedList = [];
  let failed = false;
  groups.forEach(bucket => {
    const mergedGeo = bucket.geos.length === 1
      ? bucket.geos[0]
      : mergeGeometries(bucket.geos, false);
    if (!mergedGeo) {
      failed = true;
      return;
    }
    if (bucket.geos.length > 1) {
      bucket.geos.forEach(g => g.dispose());
    }
    mergedGeo.computeBoundingBox();
    mergedGeo.computeBoundingSphere();
    mergedList.push({
      mat: bucket.mat,
      geo: mergedGeo,
      castShadow: bucket.castShadow,
      receiveShadow: bucket.receiveShadow
    });
  });

  if (failed || mergedList.length === 0) {
    mergedList.forEach(m => m.geo.dispose());
    return rootObj;
  }

  // Remove absorbed child meshes from their parents
  for (let i = 0; i < toRemove.length; i++) {
    const c = toRemove[i];
    if (c.parent) c.parent.remove(c);
  }

  // Prefer placing root's own material bucket back onto rootObj if rootObj is a Mesh
  let rootBucketIdx = -1;
  if (rootObj.isMesh) {
    rootBucketIdx = mergedList.findIndex(b => b.mat === rootMat);
    if (rootBucketIdx < 0) rootBucketIdx = 0;
    const rb = mergedList[rootBucketIdx];
    rootObj.geometry = rb.geo;
    rootObj.material = rb.mat;
    rootObj.castShadow = rb.castShadow || rootObj.castShadow;
    rootObj.receiveShadow = rb.receiveShadow || rootObj.receiveShadow;
  }

  for (let i = 0; i < mergedList.length; i++) {
    if (i === rootBucketIdx) continue;
    const b = mergedList[i];
    const m = new THREE.Mesh(b.geo, b.mat);
    m.castShadow = b.castShadow;
    m.receiveShadow = b.receiveShadow;
    rootObj.add(m);
  }

  return rootObj;
}

export function installGothicFacade(destructible, { stone, trim, slate }) {
  const rawAdd = destructible.addStructure.bind(destructible);
  const add = (def) => {
    if (def && def.mesh) mergeStaticPiece(def.mesh);
    return rawAdd(def);
  };
  const wallMat = stone.clone();
  if (stone.map) { wallMat.map = stone.map.clone(); wallMat.map.repeat.set(1, 1); wallMat.map.needsUpdate = true; }
  const gold = new THREE.MeshStandardMaterial({ color: 0xd9a84e, metalness: 0.7, roughness: 0.35 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x3b3640, roughness: 0.9 });

  const extrude = (shape, depth) => {
    const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: 10 });
    const uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 0.22, uv.getY(i) * 0.22);
    return g;
  };
  // 以世界坐标摆放子物体
  const put = (parent, geo, mat, x, y, z) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z).sub(parent.position);
    m.receiveShadow = true;
    parent.add(m);
    return m;
  };
  const rect = (x0, y0, x1, y1, P = THREE.Shape) =>
    new P().moveTo(x0, y0).lineTo(x1, y0).lineTo(x1, y1).lineTo(x0, y1).lineTo(x0, y0);
  const arch = (p, cx, hw, y0, spring, k = 0.95) =>
    p.moveTo(cx - hw, y0).lineTo(cx - hw, spring)
      .quadraticCurveTo(cx - hw, spring + hw * k * 0.7, cx, spring + hw * k)
      .quadraticCurveTo(cx + hw, spring + hw * k * 0.7, cx + hw, spring)
      .lineTo(cx + hw, y0);
  const band = (cx, outer, inner, y0, spring, k) => {
    const s = arch(new THREE.Shape(), cx, outer, y0, spring, k);
    s.lineTo(cx + inner, y0).lineTo(cx + inner, spring)
      .quadraticCurveTo(cx + inner, spring + inner * k * 0.7, cx, spring + inner * k)
      .quadraticCurveTo(cx - inner, spring + inner * k * 0.7, cx - inner, spring)
      .lineTo(cx - inner, y0).lineTo(cx - outer, y0);
    return s;
  };

  const column = new THREE.CylinderGeometry(0.07, 0.09, 1, 6);
  const body = new THREE.CylinderGeometry(0.09, 0.19, 0.95, 6);
  const head = new THREE.SphereGeometry(0.11, 8, 6);
  const crown = new THREE.ConeGeometry(0.09, 0.14, 5);
  const niche = extrude(band(0, 0.29, 0.22, 0, 1.25, 1.2), 0.18);

  function portal(m, x) {
    const c = x === 0, o = c ? 3.45 : 2.75, step = c ? 0.3 : 0.25, S = 6.8;
    const bw = c ? 3.5 : 2.9, top = 10.2;
    const s = new THREE.Shape().moveTo(x - bw, S).lineTo(x - o, S)
      .quadraticCurveTo(x - o, S + o * 0.63, x, S + o * 0.9)
      .quadraticCurveTo(x + o, S + o * 0.63, x + o, S)
      .lineTo(x + bw, S).lineTo(x + bw, top).lineTo(x - bw, top).lineTo(x - bw, S);
    m.geometry.dispose();
    m.geometry = extrude(s, 0.85).translate(-m.position.x, -m.position.y, 8.6 - m.position.z);
    m.material = wallMat;
    for (let i = 0; i < 3; i++) {
      const a = o - step * i, z = 9.1 - 0.4 * i;
      put(m, extrude(band(x, a, a - step, 0.36, S, 0.9), 0.4), i % 2 ? stone : trim, 0, 0, z);
      for (const d of [-1, 1])
        put(m, column, trim, x + d * (a - 0.08), 3.58, z + 0.45).scale.set(1.2, 6.44, 1.2);
    }
    const i = o - step * 3;
    const tym = arch(new THREE.Shape(), x, i, S, S, 0.9);
    put(m, extrude(tym, 0.2), trim, 0, 0, 8.55);
    put(m, body, gold, x, S + 0.65, 8.85);
    put(m, head, gold, x, S + 1.22, 8.85);
  }

  function gable(g, x) {
    g.clear();
    if (g.isMesh) { g.geometry.dispose(); g.geometry = new THREE.BufferGeometry(); }
    const w = x === 0 ? 3.4 : 2.8;
    const s = new THREE.Shape().moveTo(x - w, 8.9).lineTo(x, 11.5).lineTo(x + w, 8.9)
      .lineTo(x + w - 0.45, 8.9).lineTo(x, 11.05).lineTo(x - w + 0.45, 8.9).lineTo(x - w, 8.9);
    put(g, extrude(s, 0.22), trim, 0, 0, 9.45);
    put(g, crown, gold, x, 11.85, 9.55).scale.set(2, 5, 2);
  }

  function kings(g, x) {
    while (g.children.length > 1) g.remove(g.children[g.children.length - 1]);
    const n = x === 0 ? 10 : 9, pitch = (x === 0 ? 6.8 : 5.6) / n;
    for (let j = 0; j < n; j++) {
      const px = x + (j - (n - 1) / 2) * pitch;
      put(g, niche, trim, px, 10.55, 9.25);
      put(g, body, stone, px, 11.15, 9.42);
      put(g, head, stone, px, 11.73, 9.42);
      put(g, crown, gold, px, 11.89, 9.42);
    }
    const w = x === 0 ? 6.9 : 5.7;
    for (const y of [10.45, 12.55, 12.95])
      put(g, new THREE.BoxGeometry(w, 0.16, 0.45), trim, x, y, 9.35);
    for (let j = 0; j <= 14; j++)
      put(g, column, trim, x - w / 2 + (w * j) / 14, 12.75, 9.45).scale.y = 0.4;
  }

  function upperWall(x, supports) {
    const c = x === 0, hw = c ? 4.4 : 3.1;
    const s = rect(x - hw, 12.9, x + hw, 24.35);
    s.holes.push(c ? new THREE.Path().absarc(0, 16.5, 4.0, 0, Math.PI * 2, true)
      : rect(x - 1.76, 13.33, x + 1.76, 19.47, THREE.Path));
    const m = new THREE.Mesh(extrude(s, 0.8).translate(-x, -18.6, -0.4), wallMat);
    m.position.set(x, 18.6, 8.15);
    m.castShadow = m.receiveShadow = true;
    if (!c) {
      for (const d of [-0.9, 0.9])
        put(m, extrude(band(x + d, 0.92, 0.74, 13.3, 17.3, 1.1), 0.3), trim, 0, 0, 8.3);
      put(m, new THREE.TorusGeometry(0.62, 0.13, 6, 20), trim, x, 19.0, 8.5);
      put(m, extrude(band(x, 2.3, 1.95, 13.3, 19.0, 0.95), 0.45), trim, 0, 0, 8.35);
    }
    add({ id: `west_wall_${c ? 'C' : x < 0 ? 'L' : 'R'}`, mesh: m, materialType: 'limestone', hp: 300,
      supports, blocksPlayer: false, halfExtents: new THREE.Vector3(hw, 5.72, 0.45),
      fractureSubCount: 4, noCollapseSplit: true });
  }

  function rose(m) {
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const spoke = put(m, column, trim, Math.cos(a) * 2.4, 16.5 + Math.sin(a) * 2.4, 8.5);
      spoke.scale.y = 3.25;
      spoke.rotation.z = a - Math.PI / 2;
      put(m, new THREE.TorusGeometry(0.5, 0.07, 6, 14), trim,
        Math.cos(a + 0.26) * 3.25, 16.5 + Math.sin(a + 0.26) * 3.25, 8.5);
    }
    for (const r of [0.8, 2.25]) put(m, new THREE.TorusGeometry(r, 0.11, 6, 36), trim, 0, 16.5, 8.55);
    put(m, extrude(band(0, 4.6, 4.2, 14, 17.5, 1.05), 0.5), trim, 0, 0, 8.55);
  }

  function chimeras(m, x) {
    const w = x === 0 ? 6.9 : 5.7;
    for (let j = 0; j < 6; j++) {
      const px = x - w / 2 + (w * (j + 0.5)) / 6;
      put(m, extrude(band(px, w / 12, w / 12 - 0.09, 20.6, 22.6, 1.3), 0.16), trim, 0, 0, 9.2);
    }
    for (const y of [20.55, 23.55]) put(m, new THREE.BoxGeometry(w, 0.22, 0.7), trim, x, y, 9.2);
    for (const d of [-1, 0, 1]) {
      const beast = put(m, crown, dark, x + d * (w / 2 - 0.4), 23.95, 9.45);
      beast.scale.set(2.6, 4, 2.6);
      beast.rotation.x = 0.5;
    }
  }

  // 钟楼四面实墙，每面两个高尖拱窗（可见铜钟）
  function towerWalls(m, level) {
    const cx = Math.sign(m.position.x) * 8.6, cz = 7.5;
    const half = Math.abs(m.position.x - cx), halfZ = Math.abs(m.position.z - cz), y = m.position.y;
    const h = level === 0 ? 7.6 : 6.8;
    const s = rect(-half, -h / 2, half, h / 2);
    const hw = half * 0.3;
    for (const d of [-1, 1])
      s.holes.push(arch(new THREE.Path(), d * half * 0.42, hw, -h / 2 + 0.8, h / 2 - 1.7, 1.3)
        .lineTo(d * half * 0.42 - hw, -h / 2 + 0.8));
    const geo = extrude(s, 0.45);
    for (let f = 0; f < 4; f++) {
      const r = (f * Math.PI) / 2, odd = f % 2, d = odd ? half : halfZ, k = odd ? halfZ / half : 1;
      const at2 = (o, u) => [cx + Math.sin(r) * o + Math.cos(r) * u, cz + Math.cos(r) * o - Math.sin(r) * u];
      const w = put(m, geo, wallMat, ...[at2(d - 0.45, 0)].flatMap(([x, z]) => [x, y, z])); w.rotation.y = r; w.scale.x = k;
      const c = put(m, new THREE.BoxGeometry(half * 2, 0.3, 0.3), trim, ...[at2(d + 0.1, 0)].flatMap(([x, z]) => [x, y + h / 2 - 0.15, z]));
      c.rotation.y = r; c.scale.x = k;
      for (const q of [-1, 1]) for (let j = 0; j < 4; j++) {
        const [x, z] = at2(d - 0.35, q * half * 0.42 * k);
        const sl = put(m, new THREE.BoxGeometry(hw * 2 * k, 0.1, 0.4), dark, x, y - h / 2 + 1.4 + j * 0.9, z);
        sl.rotation.set(0.5, r, 0, 'YXZ');
      }
    }
  }

  const slateM = (slate || trim).clone(); slateM.side = THREE.DoubleSide;
  const shell = trim.clone(); shell.side = THREE.DoubleSide;
  const walnut = new THREE.MeshStandardMaterial({ color: 0x8a5a34, roughness: 0.65 });
  const glow = new THREE.MeshStandardMaterial({ color: 0x6d7ff0, emissive: 0x5a3fc0, emissiveIntensity: 0.8, side: THREE.DoubleSide });
  const P = THREE.Path, V = (x, y, z) => new THREE.Vector3(x, y, z);
  const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
  const kid = (m, geo, mat, x = 0, y = 0, z = 0) => { const c = new THREE.Mesh(geo, mat); c.position.set(x, y, z); m.add(c); return c; };
  const at = (mat, geo, x, y, z) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = m.receiveShadow = true; return m; };
  const side = (shape, t) => extrude(shape, t).translate(0, 0, -t / 2).rotateY(Math.PI / 2);
  const extra = (id, mesh, supports, hx, hy, hz, isGrounded = false, solid = false) => add({ id, mesh, supports, isGrounded,
    materialType: 'limestone', hp: 300, blocksPlayer: solid, halfExtents: V(hx, hy, hz), noCollapseSplit: true });

  function aisle({ id, mesh }) {
    const { x, z } = mesh.position, s = Math.sign(x), tag = id.slice(-3), cy = 9.58;
    const sh = rect(-4, 5.16, 4, 14);
    sh.holes.push(rect(-2.58, 5.17, 2.58, 12.35, P));
    const m = at(wallMat, side(sh, 1).translate(0, -cy, 0), x, cy, z);
    for (const d of [-0.5, 0.5]) {
      for (const u of [-1.29, 1.29]) kid(m, side(band(u, 1.29, 1.1, 5.16, 9.9, 1.1), 0.2), trim, d, -cy);
      kid(m, side(band(0, 2.75, 2.45, 5.16, 10.2, 0.75), 0.25), trim, d, -cy);
      kid(m, new THREE.TorusGeometry(0.55, 0.11, 6, 18), trim, d, 11.35 - cy).rotation.y = Math.PI / 2;
    }
    kid(m, box(6.6, 0.3, 8), slateM, s * 10.75 - x, 14.8 - cy).rotation.z = -s * 0.25;
    extra(`aisle_shell_${tag}`, m, [`aisle_wall_${tag}`], 0.5, 4.42, 4);
    if (tag.endsWith('_0')) extra(`aisle_front_${tag}`, at(wallMat, box(1, 13.6, 4.9), x, 7.16, 4.4), [`aisle_wall_${tag}`], 0.5, 6.8, 2.45, true, true);
  }
  function buttress(m) {
    const { x, y, z } = m.position, s = Math.sign(x);
    const sh = new THREE.Shape().moveTo(s * 18.3, y - 4.5).quadraticCurveTo(s * 12, y + 0.4, s * 7.6, y + 0.7)
      .lineTo(s * 7.6, y + 1.7).lineTo(s * 18.3, y - 1.3).lineTo(s * 18.3, y - 4.5);
    sh.holes.push(new P().absarc(s * 16.6, y - 2.1, 0.55, 0, Math.PI * 2));
    m.geometry = extrude(sh, 0.6).translate(-x, -y, -0.3).rotateZ(-m.rotation.z);
  }
  function pinnacle(m) {
    m.geometry = new THREE.ConeGeometry(0.45, 4, 8);
    kid(m, box(1.1, 1.1, 1.1), trim, 0, -1.55);
    for (let j = 0; j < 12; j++) {
      const a = (j % 4) * Math.PI / 2, t = Math.floor(j / 4), r = 0.4 - t * 0.1;
      kid(m, crown, trim, Math.cos(a) * r, -0.5 + t * 0.8, Math.sin(a) * r).scale.setScalar(1.6);
    }
  }
  function pier(m) {
    const { width: w, height: h } = m.geometry.parameters;
    m.geometry = new THREE.CylinderGeometry(w * 0.36, w * 0.36, h, 8);
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI / 2;
      kid(m, column, trim, Math.cos(a) * w * 0.42, 0, Math.sin(a) * w * 0.42).scale.set(2.2, h, 2.2);
    }
    for (const d of [-1, 1])
      kid(m, new THREE.CylinderGeometry(w * (d > 0 ? 0.72 : 0.56), w * (d > 0 ? 0.48 : 0.7), 0.5, 8), trim, 0, d * (h / 2 - 0.25));
  }
  function arcade(m) {
    const { x, y } = m.position, s = Math.sign(x);
    kid(m, side(band(0, 4, 3.4, 7.8, 9, 0.95), 0.8), trim, 0, -y);
    for (const u of [-2.4, 0, 2.4]) kid(m, side(band(u, 1.2, 1, 12.9, 14, 1), 0.5), trim, 0, -y);
    for (const u of [-1.8, 1.8]) {
      const g = new THREE.ShapeGeometry(arch(new THREE.Shape(), u, 1.2, 15.6, 19, 1.2)).rotateY(Math.PI / 2);
      for (const d of [-0.5, 0.5]) {
        kid(m, g, glow, s * d, -y);
        kid(m, side(band(u, 1.4, 1.2, 15.6, 19, 1.2), 0.15), trim, s * d, -y);
      }
    }
  }
  function vault(m) {
    const cy = m.position.y, H = (x) => 19.6 + 4 * (1 - Math.pow(Math.abs(x) / 7.2, 1.7));
    const g = new THREE.PlaneGeometry(14.4, 8, 24, 1).rotateX(-Math.PI / 2), p = g.attributes.position;
    for (let i = 0; i < p.count; i++) p.setY(i, H(p.getX(i)) - cy);
    g.computeVertexNormals();
    m.geometry = g; m.material = shell;
    for (const [a, b] of [[-4, -4], [4, 4], [-4, 4], [4, -4], [0, 0]]) {
      const pts = Array.from({ length: 13 }, (_, i) => V(-7.2 + 1.2 * i, H(-7.2 + 1.2 * i) - cy - 0.15, a + (b - a) * i / 12));
      kid(m, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, 0.15, 5), trim);
    }
    kid(m, head, gold, 0, H(0) - cy - 0.3).scale.setScalar(4);
    if (Math.abs(m.position.z + 2) < 1) kid(m, g, shell, 0, 0, 6);
  }
  function crest(m) {
    for (let z = -3.5; z <= 3.5; z += 1)
      kid(m, crown, gold, 4.75, 0.55, z).rotation.z = -m.rotation.z, m.children.at(-1).scale.setScalar(2.4);
  }
  function apse({ id, mesh }) {
    const i = +id.slice(-1), { x, z } = mesh.position, cy = 10.18;
    const sh = rect(-1.85, 0.36, 1.85, 20);
    sh.holes.push(rect(-1.6, 5.56, 1.6, 16.04, P));
    const m = at(wallMat, extrude(sh, 0.5).translate(0, -cy, -0.25), x, cy, z);
    m.quaternion.copy(mesh.quaternion);
    kid(m, extrude(band(0, 1.65, 1.42, 5.56, 14, 0.95), 0.9).translate(0, 0, -0.45), trim, 0, -cy);
    kid(m, column, trim, 0, 10 - cy).scale.set(1.5, 9, 3);
    extra(`apse_wall_${i}`, m, [`apse_pier_${i}`, `apse_pier_${i + 1}`], 1.85, 9.8, 0.3);
    if (i === 0 || i === 3) {
      const s0 = i === 0 ? -1 : 1;
      for (let k = 0; k < 4; k++) {
        const t = (k + 0.5) / 4, f = at(wallMat, box(2.45, 15.6, 0.8), s0 * (13.4 - 7 * t), 8.16, -38 - 6.4 * t);
        f.rotation.y = Math.atan2(6.4, -s0 * 7);
        extra(`apse_flank_${i}_${k}`, f, [`apse_pier_${i === 0 ? 0 : 4}`], 1.2, 7.8, 0.4, true, true);
      }
    }
    if (i === 1) {
      const r = at(slateM, new THREE.CylinderGeometry(0.1, 11, 8, 12, 1, true, Math.PI / 2, Math.PI), 0, 23.6, -37.2);
      r.scale.z = 0.86;
      extra('apse_roof', r, ['apse_pier_1', 'apse_pier_2', 'apse_pier_3'], 7, 4, 4);
      dome();
    }
  }
  function transept(g, id) {
    const tag = id.slice('transept_gable_'.length), x = g.position.x, s = Math.sign(x), cy = 14.38;
    const sh = rect(-6.2, 8.96, 6.2, 19.8);
    sh.holes.push(new P().absarc(0, 13.8, 4.2, 0, Math.PI * 2, true));
    const m = at(wallMat, side(sh, 1).translate(0, -cy, 0), x, cy, -20);
    for (let i = 0; i < 12; i++) {
      const a = i * Math.PI / 6;
      const c = kid(m, column, trim, s * 0.55, 13.8 - cy + Math.sin(a) * 2.1, Math.cos(a) * 2.1);
      c.scale.y = 4.1; c.rotation.x = Math.PI / 2 - a;
    }
    for (const r of [0.8, 2.3, 4.2]) kid(m, new THREE.TorusGeometry(r, 0.15, 6, 36), trim, s * 0.55, 13.8 - cy).rotation.y = Math.PI / 2;
    for (const d of [-1, 1]) {
      kid(m, box(7.6, 19.4, 0.8), wallMat, s * 17.2 - x, 10.06 - cy, d * 5.7);
      kid(m, box(14, 0.3, 10.3), slateM, s * 14.2 - x, 23.9 - cy, d * 3.1).rotation.x = d * 0.92;
      kid(m, new THREE.CylinderGeometry(0.75, 0.75, 21, 8), wallMat, s * 0.3, 10.8 - cy, d * 6.2);
      kid(m, new THREE.ConeGeometry(0.85, 4.5, 8), slateM, s * 0.3, 23.5 - cy, d * 6.2);
    }
    for (let u = 8; u <= 21; u++) kid(m, crown, gold, s * u - x, 28.35 - cy, 0).scale.setScalar(2.4);
    extra(`transept_face_${tag}`, m, [`transept_wall_${tag}_lo`, `transept_pier_${tag}_0`, `transept_pier_${tag}_1`], 0.5, 5.42, 6.2);
  }
  function gableFace(m) {
    const sh = new THREE.Shape().moveTo(-6.2, 19.8).lineTo(0, 28.4).lineTo(6.2, 19.8).lineTo(-6.2, 19.8);
    sh.holes.push(new P().absarc(0, 22.8, 1.4, 0, Math.PI * 2, true));
    m.rotation.set(0, 0, 0);
    m.geometry = side(sh, 0.9).translate(0, -m.position.y, 0);
    m.material = wallMat;
    kid(m, new THREE.TorusGeometry(1.4, 0.18, 6, 24), trim, 0, 22.8 - m.position.y).rotation.y = Math.PI / 2;
    kid(m, crown, gold, 0, 28.9 - m.position.y).scale.set(3, 9, 3);
  }
  function spire(m, i) {
    const { radiusTop: a, radiusBottom: b, height: h } = m.geometry.parameters;
    if (i < 2) {
      m.geometry = new THREE.CylinderGeometry(b, b, 0.4, 8).translate(0, -h / 2, 0);
      for (let j = 0; j < 8; j++) {
        const t = j * Math.PI / 4, r = (a + b) / 2;
        kid(m, column, trim, Math.cos(t) * r, 0, Math.sin(t) * r).scale.set(2, h, 2);
        kid(m, crown, gold, Math.cos(t) * r, h / 2 + 0.5, Math.sin(t) * r).scale.set(2, 7, 2);
      }
      for (const y of [h / 2, h * 0.2]) kid(m, new THREE.TorusGeometry((a + b) / 2, 0.14, 6, 8), trim, 0, y).rotation.x = Math.PI / 2;
      kid(m, column, slateM, 0, 0, 0).scale.set(4, h, 4);
      if (i === 0) for (let j = 0; j < 12; j++) {
        const t = Math.PI / 4 + (j % 4) * Math.PI / 2, k = Math.floor(j / 4), r = b + 0.5 + k * 0.8;
        kid(m, body, gold, Math.cos(t) * r, -h / 2 - k * 0.9, Math.sin(t) * r);
      }
    } else for (let j = 0; j < 24; j++) {
      const t = (j % 4) * Math.PI / 2, f = Math.floor(j / 4) / 6, r = b + (a - b) * f + 0.08;
      kid(m, crown, gold, Math.cos(t) * r, -h / 2 + h * f, Math.sin(t) * r).scale.setScalar(1.8);
    }
  }
  for (const mt of [wallMat, stone, slate, slateM]) if (mt?.map) { mt.bumpMap = mt.map; mt.bumpScale = 0.04; }
  const flame = new THREE.MeshBasicMaterial({ color: 0xffd27a });
  function boxUV(m) {
    if (m.geometry?.type !== 'BoxGeometry') return;
    m.geometry = m.geometry.clone();
    const { width: w, height: h, depth: d } = m.geometry.parameters, uv = m.geometry.attributes.uv;
    [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]].forEach(([a, b], f) => {
      for (let i = f * 4; i < f * 4 + 4; i++) uv.setXY(i, uv.getX(i) * a * 0.22, uv.getY(i) * b * 0.22);
    });
    m.material = wallMat;
  }
  function dome() {
    const at3 = (a, t) => V(Math.cos(a) * 7.2 * t, 4 * (1 - t ** 1.7), -Math.sin(a) * 9.4 * t);
    const g = new THREE.PlaneGeometry(1, 1, 24, 8), uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) g.attributes.position.setXYZ(i, ...at3(uv.getX(i) * Math.PI, uv.getY(i)).toArray());
    g.computeVertexNormals();
    const m = at(shell, g, 0, 19.6, -38);
    for (let k = 0; k <= 6; k++) {
      const pts = Array.from({ length: 9 }, (_, j) => at3(k * Math.PI / 6, j / 8).add(V(0, -0.12, 0)));
      kid(m, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 16, 0.14, 5), trim);
    }
    kid(m, new THREE.RingGeometry(0.97, 1.1, 24, 1, 0, Math.PI).rotateX(-Math.PI / 2).scale(7.2, 1, 9.4), shell, 0, 0.1, 0);
    for (const d of [-1, 1]) kid(m, box(0.6, 4.6, 6.8), wallMat, d * 6.9, -2, -3.2).rotation.y = d * 0.124;
    extra('apse_dome', m, ['apse_pier_1', 'apse_pier_2', 'apse_pier_3'], 7, 2, 4.5);
  }
  function organ(supports) {
    const m = at(walnut, box(8.4, 0.7, 1.4), 0, 7.6, 5.8);
    const pipes = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.11, 0.11, 1, 8), gold, 29), o = new THREE.Object3D();
    for (let i = 0; i < 29; i++) {
      const u = (i - 14) * 0.27, h = 2.2 + 1.6 * Math.abs(Math.cos(u * 1.55));
      o.position.set(u, 0.8 + h / 2, -0.35); o.scale.set(1, h, 1); o.updateMatrix(); pipes.setMatrixAt(i, o.matrix);
    }
    m.add(pipes);
    kid(m, box(8.2, 0.5, 1.1), walnut, 0, 0.6, 0);
    for (const u of [-4.05, -1.95, 1.95, 4.05]) {
      kid(m, box(0.3, 4, 1), walnut, u, 2.3, 0);
      kid(m, crown, gold, u, 4.6, 0).scale.set(2.6, 4.5, 2.6);
    }
    extra('grand_organ', m, supports, 4.2, 0.4, 0.7);
  }
  function altar(m) {
    const { x, y, z } = m.position;
    [[6.4, 3.8], [5.4, 3.1], [4.4, 2.4]].forEach(([w, d], i) =>
      kid(m, box(w, 0.18, d), trim, 0, 0.45 + i * 0.18 - y, 0));
    for (const dx of [-1.9, 1.9]) for (const dz of [-0.9, 0.9]) {
      kid(m, column, gold, dx, 3 - y, dz).scale.set(1.6, 4.2, 1.6);
      kid(m, crown, gold, dx, 5.6 - y, dz).scale.set(2.4, 7, 2.4);
    }
    for (const dz of [-0.9, 0.9]) kid(m, side(band(0, 1.9, 1.65, 4.6, 5, 0.8), 0.14).rotateY(Math.PI / 2), gold, 0, -y, dz);
    kid(m, new THREE.ConeGeometry(2.2, 2.2, 8), gold, 0, 7.5 - y, 0).scale.z = 0.55;
  }
  function pew(m) {
    m.traverse((o) => { if (o.isMesh) o.material = walnut; });
    const b = new THREE.Box3().setFromObject(m), c = b.getCenter(V(0, 0, 0)), hd = (b.max.z - b.min.z) / 2;
    const sh = arch(new THREE.Shape(), 0, hd, b.min.y, b.max.y - 0.2, 0.9).lineTo(-hd, b.min.y);
    const g = side(sh, 0.09);
    for (const x of [b.min.x, b.max.x]) put(m, g, walnut, x, 0, c.z);
  }
  const ringArm = new THREE.TorusGeometry(0.36, 0.035, 5, 16, Math.PI), wax = new THREE.CylinderGeometry(0.035, 0.035, 0.24, 6);
  function candles(m) {
    const top = new THREE.Box3().setFromObject(m).max.y, { x, z } = m.position;
    put(m, ringArm, gold, x, top + 0.1, z).rotation.z = Math.PI;
    for (const d of [-0.36, -0.18, 0.18, 0.36]) {
      const y = top + 0.22 - (Math.abs(d) < 0.2 ? 0.2 : 0);
      put(m, wax, trim, x + d, y, z);
      put(m, head, flame, x + d, y + 0.2, z).scale.set(0.45, 0.8, 0.45);
    }
  }
  function crownRail(m) {
    const b = new THREE.Box3().setFromObject(m), c = b.getCenter(V(0, 0, 0));
    const hx = (b.max.x - b.min.x) / 2 - 0.15, hz = (b.max.z - b.min.z) / 2 - 0.15, y = b.max.y;
    for (const d of [-1, 1]) {
      put(m, box(hx * 2, 0.14, 0.2), trim, c.x, y + 0.9, c.z + d * hz);
      put(m, box(0.2, 0.14, hz * 2), trim, c.x + d * hx, y + 0.9, c.z);
      for (let j = 0; j <= 8; j++) {
        put(m, column, trim, c.x - hx + hx * j / 4, y + 0.45, c.z + d * hz).scale.y = 0.9;
        put(m, column, trim, c.x + d * hx, y + 0.45, c.z - hz + hz * j / 4).scale.y = 0.9;
      }
    }
  }
  function parapet(m) {
    m.geometry = box(0.5, 0.2, 2.1).translate(0, -0.42, -1);
    kid(m, box(0.68, 0.16, 2.1), trim, 0, 0.44, -1);
    for (let j = 0; j < 4; j++) kid(m, column, trim, 0, 0.02, -1.6 + j * 0.45).scale.set(1.8, 0.72, 1.8);
    kid(m, box(0.64, 1.15, 0.34), wallMat, 0, 0.05, -1.9);
  }

  function body3(def) {
    const { id, mesh } = def;
    if (/^(fb_pier|aisle_wall|transept_wall|transept_pier|apse_pier|west_pier|tower)/.test(id)) boxUV(mesh);
    if (id.startsWith('bridge_parapet_')) parapet(mesh);
    else if (id === 'high_altar_table') altar(mesh);
    else if (id.startsWith('candelabra_')) candles(mesh);
    else if (/^tower_\w+_crown$/.test(id)) crownRail(mesh);
    else if (id === 'west_gallery_C') { const sup = [...def.supports]; return () => organ(sup); }
    else if (id.startsWith('fb_arch_')) buttress(mesh);
    else if (id.startsWith('fb_pin_')) pinnacle(mesh);
    else if (id.startsWith('col_')) pier(mesh);
    else if (id.startsWith('clerestory_')) arcade(mesh);
    else if (id.startsWith('vault_')) vault(mesh);
    else if (id.startsWith('roof_0_')) crest(mesh);
    else if (/^spire_\d$/.test(id)) spire(mesh, +id.slice(-1));
    else if (id.startsWith('pew_')) pew(mesh);
    else if (id.startsWith('transept_gable_')) { gableFace(mesh); return () => transept(mesh, id); }
    else if (id.startsWith('aisle_win_')) return () => aisle(def);
    else if (id.startsWith('apse_win_')) return () => apse(def);
  }

  destructible.addStructure = (def) => {
    const { id, mesh } = def;
    let hit;
    if (id.startsWith('west_portal_arch_')) portal(mesh, Math.round(mesh.position.x * 10) / 10);
    else if (id.startsWith('west_portal_gable_'))
      gable(mesh, id.endsWith('left') ? -8.6 : id.endsWith('right') ? 8.6 : 0);
    else if (id.startsWith('west_gallery_')) kings(mesh, mesh.position.x);
    else if (id === 'west_rose_frame_ring') rose(mesh);
    else if (id.startsWith('west_chimera_')) chimeras(mesh, mesh.position.x);
    else if ((hit = id.match(/_p_([01])_0$/)) && Math.abs(mesh.position.z - 7.5) < 4) towerWalls(mesh, +hit[1]);
    const later = body3(def);
    const result = add(def);
    later?.();
    if (id.startsWith('west_gallery_')) upperWall(mesh.position.x, [id, ...def.supports]);
    return result;
  };
}

// 塞纳河三孔拱桥：卵石桥面 + 拱墙与拱圈
export function dressBridge(group, cobble, stone, trim) {
  const map = cobble.clone(); map.repeat.set(4, 1); map.wrapS = map.wrapT = THREE.RepeatWrapping; map.needsUpdate = true;
  const deck = new THREE.MeshStandardMaterial({ map, bumpMap: map, bumpScale: 0.04, color: 0xbdb8b0, roughness: 0.92 });
  group.traverse((o) => { if (o.userData.deck) o.material = deck; });
  const arches = [[50.5, 1], [60, 1.6], [69.5, 1]], base = -0.8;
  const sh = new THREE.Shape().moveTo(44, base);
  for (const [z, r] of arches) sh.lineTo(z - r, base).lineTo(z - r, -0.68).absarc(z, -0.68, r, Math.PI, 0, true).lineTo(z + r, base);
  sh.lineTo(76, base);
  for (let i = 16; i >= 0; i--) sh.lineTo(44 + i * 2, Math.max(base + 0.05, Math.sin(i / 16 * Math.PI) * 1.65 - 0.45));
  const wallGeo = new THREE.ExtrudeGeometry(sh, { depth: 0.4, bevelEnabled: false });
  const uv = wallGeo.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 0.22, uv.getY(i) * 0.22);
  wallGeo.rotateY(-Math.PI / 2);
  const wm = stone.clone(); wm.map = stone.map?.clone() ?? null; if (wm.map) { wm.map.repeat.set(1, 1); wm.map.needsUpdate = true; }
  for (const x of [4.55, -4.15]) {
    const w = new THREE.Mesh(wallGeo, wm); w.position.x = x; group.add(w);
    for (const [z, r] of arches) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(r, 0.13, 6, 28, Math.PI), trim);
      ring.position.set(x > 0 ? x : x - 0.4, -0.68, z); ring.rotation.y = Math.PI / 2; group.add(ring);
    }
  }
}
