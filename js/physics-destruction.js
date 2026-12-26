// Real-World 3D Rigid-Body Physics & Load-Bearing Structural Collapse Engine
// Powered by @dimforge/rapier3d-compat (WASM) — g = -9.81 m/s^2, true inertia tensors,
// friction, restitution, stacking, radial blast impulse & tipping torque.
// Includes an explicit Structural Support Graph (BFS from grounded foundations) so blowing
// out piers/columns/buttresses causes cascading real-physics upper-story collapses!
// Falls back cleanly to a pure-JS rigid-body solver ONLY if WASM cannot initialize offline.

import * as THREE from 'three';

const MATERIAL_PROPS = {
  limestone: { density: 2.4, friction: 0.72, restitution: 0.14, hpMult: 1.0, sound: 'stone', debrisColor: 0xd8cab2 },
  slate:     { density: 2.6, friction: 0.65, restitution: 0.16, hpMult: 0.75, sound: 'stone', debrisColor: 0x3b4d66 },
  bronze:    { density: 7.8, friction: 0.55, restitution: 0.22, hpMult: 1.4, sound: 'stone', debrisColor: 0xb68d40 },
  wood:      { density: 0.75, friction: 0.68, restitution: 0.20, hpMult: 0.45, sound: 'stone', debrisColor: 0x6b442a },
  glass:     { density: 2.5, friction: 0.35, restitution: 0.28, hpMult: 0.22, sound: 'glass', debrisColor: 0x80bfff }
};

const MAX_DYNAMIC_DEBRIS = 260;

export function createPhysicsDestructionSystem(parentGroup, callbacks = {}) {
  const debrisGroup = new THREE.Group();
  const dustGroup = new THREE.Group();
  parentGroup.add(debrisGroup);
  parentGroup.add(dustGroup);

  const pieces = new Map(); // id -> Piece
  const pieceList = [];
  const dynamicDebris = []; // { mesh, body, fallback, matType, halfExtents, age, settledTime, impactCool, scale, isTiny, colliderType }
  const dustPuffs = []; // { mesh, age, life, vx, vy, vz, maxScale }
  const collapseQueue = []; // { piece, delay, origin, strength }

  let RAPIER = null;
  let physWorld = null;
  let rapierReady = false;
  let rapierFailed = false;
  let rapierInitPromise = null;
  let active = true;
  let destroyedCount = 0;
  let energyCooldown = 0;
  let attachedVisualCount = 0;
  let attachedFragmentPieceCount = 0;
  let totalConvexHullSpawned = 0;

  const dustGeo = new THREE.IcosahedronGeometry(0.55, 1);
  const dustMats = {
    limestone: new THREE.MeshBasicMaterial({ color: 0xe6dcc8, transparent: true, opacity: 0.52, depthWrite: false }),
    slate: new THREE.MeshBasicMaterial({ color: 0x64748b, transparent: true, opacity: 0.48, depthWrite: false }),
    wood: new THREE.MeshBasicMaterial({ color: 0xb0967e, transparent: true, opacity: 0.46, depthWrite: false }),
    glass: new THREE.MeshBasicMaterial({ color: 0xe0f2fe, transparent: true, opacity: 0.42, depthWrite: false }),
    bronze: new THREE.MeshBasicMaterial({ color: 0xfde68a, transparent: true, opacity: 0.42, depthWrite: false })
  };

  // Pre-warm shared chunk geometries (scaled per spawned fragment)
  const chunkBoxGeo = new THREE.BoxGeometry(1, 1, 1);
  const shardGeo = new THREE.OctahedronGeometry(0.5, 0);

  function getGroundFloorAt(x, z) {
    if (callbacks.getFloorY) return callbacks.getFloorY(x, z);
    const inMainPlinth = Math.abs(x) <= 13.8 && z >= -46.8 && z <= 8.6;
    const inTranseptPlinth = Math.abs(x) <= 21.6 && z >= -26.2 && z <= -13.8;
    return (inMainPlinth || inTranseptPlinth) ? 0.36 : 0.0;
  }

  function buildStaticPhysicsBounds() {
    if (!RAPIER || !physWorld) return;
    // Main Île de la Cité cobblestone plane (y = 0)
    const groundBody = physWorld.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    physWorld.createCollider(
      RAPIER.ColliderDesc.cuboid(64, 0.5, 58).setTranslation(0, -0.5, -12).setFriction(0.75).setRestitution(0.12),
      groundBody
    );
    // Cathedral raised limestone plinth slab (y = 0.36)
    physWorld.createCollider(
      RAPIER.ColliderDesc.cuboid(13.8, 0.18, 27.7).setTranslation(0, 0.18, -19.1).setFriction(0.78).setRestitution(0.10),
      groundBody
    );
    // Transept raised plinth wings (y = 0.36)
    physWorld.createCollider(
      RAPIER.ColliderDesc.cuboid(21.6, 0.18, 6.2).setTranslation(0, 0.18, -20.0).setFriction(0.78).setRestitution(0.10),
      groundBody
    );
    // Riverbed floor + Left Bank Parisian quay
    physWorld.createCollider(
      RAPIER.ColliderDesc.cuboid(70, 0.5, 22).setTranslation(0, -2.9, 60).setFriction(0.7),
      groundBody
    );
    physWorld.createCollider(
      RAPIER.ColliderDesc.cuboid(70, 0.5, 22).setTranslation(0, -0.5, 95).setFriction(0.75),
      groundBody
    );
    // Arched Pont stone bridge deck (5 contiguous sloped/flat slabs matching the arch y = sin(((z-44)/32)*PI)*1.65)
    const bridgeZStart = 44.0;
    const bridgeSpan = 32.0;
    const bridgeSegs = 5;
    const bridgeHalfW = 4.35;
    const bridgeHalfThick = 0.25;
    const bridgeArchY = z => Math.sin(((z - bridgeZStart) / bridgeSpan) * Math.PI) * 1.65;
    for (let i = 0; i < bridgeSegs; i++) {
      const z0 = bridgeZStart + (i / bridgeSegs) * bridgeSpan;
      const z1 = bridgeZStart + ((i + 1) / bridgeSegs) * bridgeSpan;
      const y0 = bridgeArchY(z0);
      const y1 = bridgeArchY(z1);
      const dz = z1 - z0;
      const dy = y1 - y0;
      const segLen = Math.hypot(dz, dy);
      // Right-handed +X pitch: local +Z maps to (0, -sin(pitch), cos(pitch)), so pitch = -atan2(dy, dz)
      const pitch = -Math.atan2(dy, dz);
      const halfPitch = pitch * 0.5;
      // Offset center by local -Y * halfThick so the slab's top face sits seamlessly on the chord (z0,y0)->(z1,y1)
      const cy = (y0 + y1) * 0.5 - bridgeHalfThick * Math.cos(pitch);
      const cz = (z0 + z1) * 0.5 - bridgeHalfThick * Math.sin(pitch);
      const slabBody = physWorld.createRigidBody(
        RAPIER.RigidBodyDesc.fixed()
          .setTranslation(0, cy, cz)
          .setRotation({ x: Math.sin(halfPitch), y: 0, z: 0, w: Math.cos(halfPitch) })
      );
      physWorld.createCollider(
        RAPIER.ColliderDesc.cuboid(bridgeHalfW, bridgeHalfThick, segLen * 0.5)
          .setFriction(0.75)
          .setRestitution(0.12),
        slabBody
      );
    }
  }

  function registerFixedColliderForPiece(piece) {
    if (!RAPIER || !physWorld || !piece || piece.state === 'broken' || piece.state === 'falling') return;
    if (piece.colliderHandle !== null) return;
    const rbDesc = RAPIER.RigidBodyDesc.fixed()
      .setTranslation(piece.pos.x, piece.pos.y, piece.pos.z)
      .setRotation({ x: piece.quat.x, y: piece.quat.y, z: piece.quat.z, w: piece.quat.w });
    const rb = physWorld.createRigidBody(rbDesc);
    const colDesc = RAPIER.ColliderDesc.cuboid(
      Math.max(0.08, piece.halfExtents.x),
      Math.max(0.08, piece.halfExtents.y),
      Math.max(0.08, piece.halfExtents.z)
    ).setFriction(0.75).setRestitution(0.12);
    const col = physWorld.createCollider(colDesc, rb);
    piece.bodyHandle = rb.handle;
    piece.colliderHandle = col.handle;
  }

  function removeFixedColliderForPiece(piece) {
    if (!physWorld || piece.bodyHandle === null) return;
    try {
      const rb = physWorld.getRigidBody(piece.bodyHandle);
      if (rb) physWorld.removeRigidBody(rb);
    } catch (e) {}
    piece.bodyHandle = null;
    piece.colliderHandle = null;
  }

  async function initPhysics() {
    if (rapierReady || rapierFailed) return rapierReady;
    if (rapierInitPromise) return rapierInitPromise;
    rapierInitPromise = (async () => {
      try {
        const mod = await import('@dimforge/rapier3d-compat');
        const lib = mod.default || mod;
        if (typeof lib.init === 'function') {
          await lib.init();
        }
        RAPIER = lib;
        physWorld = new RAPIER.World({ x: 0.0, y: -9.81, z: 0.0 });
        buildStaticPhysicsBounds();
        for (const p of pieceList) {
          if (p.state === 'intact' || p.state === 'cracked') {
            registerFixedColliderForPiece(p);
          }
        }
        rapierReady = true;
        console.log('[Notre-Dame Physics] Rapier3D WASM initialized cleanly (g=-9.81 m/s²)');
        return true;
      } catch (err) {
        console.warn('[Notre-Dame Physics] Rapier3D unavailable, using JS rigid-body fallback:', err);
        rapierFailed = true;
        return false;
      }
    })();
    return rapierInitPromise;
  }

  function spawnDustCloud(pos, materialType = 'limestone', scale = 1.0, count = 2) {
    const baseMat = dustMats[materialType] || dustMats.limestone;
    for (let i = 0; i < count; i++) {
      if (dustPuffs.length > 90) {
        const old = dustPuffs.shift();
        dustGroup.remove(old.mesh);
        old.mesh.material.dispose();
      }
      const mat = baseMat.clone();
      const mesh = new THREE.Mesh(dustGeo, mat);
      mesh.position.set(
        pos.x + (Math.random() - 0.5) * 1.4 * scale,
        pos.y + (Math.random() - 0.25) * 1.0 * scale,
        pos.z + (Math.random() - 0.5) * 1.4 * scale
      );
      const startS = 0.55 * scale;
      mesh.scale.setScalar(startS);
      dustGroup.add(mesh);
      dustPuffs.push({
        mesh,
        age: 0,
        life: 0.95 + Math.random() * 0.75,
        vx: (Math.random() - 0.5) * 2.2,
        vy: 0.8 + Math.random() * 1.8,
        vz: (Math.random() - 0.5) * 2.2,
        maxScale: (2.4 + Math.random() * 1.9) * scale
      });
    }
  }

  function trimOldestDebrisIfNeeded() {
    while (dynamicDebris.length >= MAX_DYNAMIC_DEBRIS) {
      let removeIdx = -1;
      let bestScore = -1;
      for (let i = 0; i < dynamicDebris.length; i++) {
        const d = dynamicDebris[i];
        // Prefer removing tiny/older/settled fragments first so monumental fallen columns stay!
        const score = d.age + (d.isTiny ? 15 : 0) + (d.settledTime * 2.0);
        if (score > bestScore) {
          bestScore = score;
          removeIdx = i;
        }
      }
      if (removeIdx < 0) removeIdx = 0;
      const old = dynamicDebris.splice(removeIdx, 1)[0];
      debrisGroup.remove(old.mesh);
      if (old.mesh.material && !old.sharedMat) old.mesh.material.dispose();
      if (old.body && physWorld) {
        try { physWorld.removeRigidBody(old.body); } catch (e) {}
      }
    }
  }

  function extractHullPointsFromObject(rootObj, maxPoints = 96) {
    const raw = [];
    rootObj.updateMatrixWorld(true);
    const invRoot = new THREE.Matrix4().copy(rootObj.matrixWorld).invert();
    const rel = new THREE.Matrix4();
    const v = new THREE.Vector3();

    rootObj.traverse(obj => {
      if (!obj.isMesh || !obj.geometry || !obj.geometry.attributes || !obj.geometry.attributes.position) return;
      const posAttr = obj.geometry.attributes.position;
      rel.multiplyMatrices(invRoot, obj.matrixWorld);
      const count = posAttr.count;
      const step = count > maxPoints ? Math.max(1, Math.floor(count / maxPoints)) : 1;
      for (let i = 0; i < count; i += step) {
        v.fromBufferAttribute(posAttr, i).applyMatrix4(rel);
        if (Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)) {
          raw.push(v.x, v.y, v.z);
        }
      }
    });

    if (raw.length < 12) return null; // Need at least 4 non-coplanar vertices
    return new Float32Array(raw);
  }

  function spawnRigidDebrisPiece({
    mesh,
    pos,
    quat,
    halfExtents,
    materialType = 'limestone',
    linVel = { x: 0, y: 0, z: 0 },
    angVel = { x: 0, y: 0, z: 0 },
    sharedMat = false,
    isTiny = false,
    hullVertices = null
  }) {
    trimOldestDebrisIfNeeded();
    const mp = MATERIAL_PROPS[materialType] || MATERIAL_PROPS.limestone;
    mesh.position.copy(pos);
    mesh.quaternion.copy(quat);
    mesh.traverse(obj => {
      if (obj.isMesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
      }
    });
    debrisGroup.add(mesh);

    let body = null;
    let fallback = null;
    let colliderType = 'cuboid';
    if (rapierReady && RAPIER && physWorld) {
      const rbDesc = RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(pos.x, pos.y, pos.z)
        .setRotation({ x: quat.x, y: quat.y, z: quat.z, w: quat.w })
        .setLinvel(linVel.x, linVel.y, linVel.z)
        .setAngvel({ x: angVel.x, y: angVel.y, z: angVel.z })
        .setLinearDamping(0.24)
        .setAngularDamping(0.28);
      body = physWorld.createRigidBody(rbDesc);

      let colDesc = null;
      if (hullVertices && hullVertices.length >= 12 && typeof RAPIER.ColliderDesc.convexHull === 'function') {
        try {
          colDesc = RAPIER.ColliderDesc.convexHull(hullVertices);
          if (colDesc) {
            colliderType = 'convexHull';
            totalConvexHullSpawned += 1;
          }
        } catch (_err) {
          colDesc = null;
        }
      }
      if (!colDesc) {
        colDesc = RAPIER.ColliderDesc.cuboid(
          Math.max(0.08, halfExtents.x),
          Math.max(0.08, halfExtents.y),
          Math.max(0.08, halfExtents.z)
        );
      }
      colDesc
        .setDensity(mp.density)
        .setFriction(mp.friction)
        .setRestitution(mp.restitution);
      physWorld.createCollider(colDesc, body);
    } else {
      fallback = {
        vx: linVel.x,
        vy: linVel.y,
        vz: linVel.z,
        wx: angVel.x,
        wy: angVel.y,
        wz: angVel.z
      };
    }

    dynamicDebris.push({
      mesh,
      body,
      fallback,
      matType: materialType,
      halfExtents: halfExtents.clone(),
      age: 0,
      settledTime: 0,
      impactCool: 0.25,
      sharedMat,
      isTiny,
      colliderType
    });
  }

  function addStructure(def) {
    const {
      id,
      mesh,
      visualNode = null,
      fragments = null,
      materialType = 'limestone',
      hp = 200,
      isGrounded = false,
      supports = [],
      blocksPlayer = true,
      halfExtents = null,
      fractureSubCount = 3,
      linkedGodRay = null,
      debrisColor = null,
      shardPalette = null,
      noCollapseSplit = false
    } = def;

    parentGroup.add(mesh);
    mesh.updateMatrixWorld(true);

    // Derive exact world position, rotation, and box halfExtents if omitted
    const pos = mesh.position.clone();
    const quat = mesh.quaternion.clone();
    let he;
    if (halfExtents) {
      he = halfExtents instanceof THREE.Vector3
        ? halfExtents.clone()
        : new THREE.Vector3(halfExtents.x ?? halfExtents[0], halfExtents.y ?? halfExtents[1], halfExtents.z ?? halfExtents[2]);
    } else {
      const box = new THREE.Box3().setFromObject(mesh);
      const sz = new THREE.Vector3();
      box.getSize(sz);
      he = sz.multiplyScalar(0.5);
    }

    const aabb = new THREE.Box3(
      new THREE.Vector3(pos.x - he.x, pos.y - he.y, pos.z - he.z),
      new THREE.Vector3(pos.x + he.x, pos.y + he.y, pos.z + he.z)
    );

    const mp = MATERIAL_PROPS[materialType] || MATERIAL_PROPS.limestone;
    const effMaxHp = Math.max(20, hp);

    // Save pristine material colors so restoreAll() resets scorched cracks cleanly
    const origMats = [];
    mesh.traverse(obj => {
      if (obj.isMesh && obj.material && obj.material.color) {
        origMats.push({ mesh: obj, mat: obj.material, colorHex: obj.material.color.getHex() });
      }
    });

    const piece = {
      id,
      mesh,
      materialType,
      pos,
      quat,
      halfExtents: he,
      aabb,
      hp: effMaxHp,
      maxHp: effMaxHp,
      mass: Math.max(1, he.x * he.y * he.z * 8 * mp.density),
      isGrounded,
      supports: [...supports],
      blocksPlayer,
      state: 'intact', // 'intact' | 'cracked' | 'falling' | 'broken'
      bodyHandle: null,
      colliderHandle: null,
      fractureSubCount,
      linkedGodRay,
      debrisColor: debrisColor ?? mp.debrisColor,
      shardPalette,
      noCollapseSplit,
      origMats,
      joltTimer: 0,
      visualNode: null,
      origVisualPos: null,
      origVisualQuat: null,
      origVisualScale: null,
      fragments: null,
      externallyHidden: false
    };

    pieces.set(id, piece);
    pieceList.push(piece);
    if (visualNode) attachVisualNode(id, visualNode);
    if (Array.isArray(fragments) && fragments.length > 0) attachFragments(id, fragments);
    if (rapierReady) registerFixedColliderForPiece(piece);
    return piece;
  }

  function attachVisualNode(id, node) {
    const piece = pieces.get(id);
    if (!piece || !node) return false;

    const wasHidden = piece.externallyHidden || (!piece.mesh.visible && piece.state === 'intact');
    if (wasHidden) piece.externallyHidden = true;

    const hadVisual = !!piece.visualNode;
    piece.visualNode = node;
    piece.origVisualPos = node.position.clone();
    piece.origVisualQuat = node.quaternion.clone();
    piece.origVisualScale = node.scale.clone();

    // Hide procedural mesh cleanly; show high-detail GLB node whenever piece is intact & not externally hidden
    piece.mesh.visible = false;
    const shouldShow = (piece.state === 'intact' || piece.state === 'cracked') && !piece.externallyHidden;
    node.visible = shouldShow;
    if (!hadVisual) attachedVisualCount += 1;
    return true;
  }

  function attachFragments(id, fragNodes) {
    const piece = pieces.get(id);
    if (!piece || !Array.isArray(fragNodes) || fragNodes.length === 0) return false;

    const hadFrags = Array.isArray(piece.fragments) && piece.fragments.length > 0;
    const prepared = [];
    const tmpPos = new THREE.Vector3();
    const tmpQuat = new THREE.Quaternion();
    const tmpScale = new THREE.Vector3();
    const tmpBox = new THREE.Box3();
    const tmpSize = new THREE.Vector3();

    for (let i = 0; i < fragNodes.length; i++) {
      const node = fragNodes[i];
      if (!node) continue;
      node.updateWorldMatrix(true, true);
      node.matrixWorld.decompose(tmpPos, tmpQuat, tmpScale);
      tmpBox.setFromObject(node);
      if (!tmpBox.isEmpty()) {
        tmpBox.getSize(tmpSize);
      } else {
        tmpSize.set(0.4, 0.4, 0.4);
      }
      prepared.push({
        template: node,
        worldPos: tmpPos.clone(),
        worldQuat: tmpQuat.clone(),
        worldScale: tmpScale.clone(),
        halfExtents: new THREE.Vector3(
          Math.max(0.08, tmpSize.x * 0.5),
          Math.max(0.08, tmpSize.y * 0.5),
          Math.max(0.08, tmpSize.z * 0.5)
        ),
        hullVertices: null // Extracted lazily on first shatter for zero load hitch
      });
    }

    if (prepared.length === 0) return false;
    piece.fragments = prepared;
    if (!hadFrags) attachedFragmentPieceCount += 1;
    return true;
  }

  function setPieceExternallyHidden(id, hidden) {
    const piece = pieces.get(id);
    if (!piece) return false;
    piece.externallyHidden = !!hidden;
    const isAlive = piece.state === 'intact' || piece.state === 'cracked';
    if (piece.visualNode) {
      piece.mesh.visible = false;
      piece.visualNode.visible = isAlive && !piece.externallyHidden;
    } else {
      piece.mesh.visible = isAlive && !piece.externallyHidden;
    }
    return true;
  }

  function releaseLinkedGodRay(piece) {
    if (!piece.linkedGodRay) return;
    // When stained glass shatters, light shaft turns into blazing unfiltered golden sunbeam!
    const gr = piece.linkedGodRay;
    if (gr.uniforms && gr.uniforms.uColor) {
      gr.uniforms.uColor.value.setHex(0xfff5d6);
    }
    if (gr.uniforms && gr.uniforms.uOpacity) {
      gr.baseOpacity = Math.min(0.42, (gr.baseOpacity || 0.22) * 1.48);
    }
  }

  function shatterPiece(piece, origin, impulseStrength = 16, dirBias = null, isCascade = false) {
    if (!piece || piece.state === 'broken' || piece.state === 'falling') return false;
    piece.state = isCascade ? 'falling' : 'broken';
    piece.hp = 0;
    destroyedCount++;

    removeFixedColliderForPiece(piece);
    piece.mesh.visible = false;
    if (piece.visualNode) piece.visualNode.visible = false;
    releaseLinkedGodRay(piece);

    const mp = MATERIAL_PROPS[piece.materialType] || MATERIAL_PROPS.limestone;
    const isGlass = piece.materialType === 'glass';
    const subCount = isCascade
      ? (piece.noCollapseSplit ? 1 : Math.min(2, piece.fractureSubCount))
      : Math.max(2, isGlass ? 9 : piece.fractureSubCount);

    // Trigger audio & energy recharge hook
    if (callbacks.onPieceDestroyed) {
      callbacks.onPieceDestroyed(piece, isCascade);
    }

    // Spawn dust burst at fractured center
    spawnDustCloud(piece.pos, piece.materialType, isGlass ? 0.65 : (Math.max(piece.halfExtents.x, piece.halfExtents.y) * 0.48), isGlass ? 1 : (isCascade ? 2 : 3));

    const outDir = new THREE.Vector3().subVectors(piece.pos, origin);
    const dist = outDir.length();
    if (dist > 0.001) outDir.divideScalar(dist);
    else outDir.set((Math.random() - 0.5), 0.35, (Math.random() - 0.5)).normalize();
    if (dirBias) {
      outDir.lerp(dirBias, 0.55).normalize();
    }

    // Phase 5: Spawn authentic pre-cut Blender Cell Fracture shards with Rapier convexHull colliders!
    if (Array.isArray(piece.fragments) && piece.fragments.length > 0) {
      const baseScale = isGlass ? 0.46 : 0.72;
      const maxSpawn = isCascade
        ? Math.min(piece.fragments.length, isGlass ? 8 : 6)
        : Math.min(piece.fragments.length, isGlass ? 14 : 12);
      const stride = piece.fragments.length > maxSpawn
        ? (piece.fragments.length / maxSpawn)
        : 1;

      for (let k = 0; k < maxSpawn; k++) {
        const fragIdx = Math.min(piece.fragments.length - 1, Math.floor(k * stride));
        const frag = piece.fragments[fragIdx];
        if (!frag || !frag.template) continue;

        if (!frag.hullVertices) {
          frag.hullVertices = extractHullPointsFromObject(frag.template, 72);
        }

        const shardMesh = frag.template.clone(true);
        shardMesh.visible = true;
        shardMesh.scale.copy(frag.worldScale);

        const spawnPos = frag.worldPos.clone();
        const floorY = getGroundFloorAt(spawnPos.x, spawnPos.z);
        if (spawnPos.y < floorY + frag.halfExtents.y * 0.55) {
          spawnPos.y = floorY + frag.halfExtents.y * 0.55;
        }

        const shardOut = new THREE.Vector3().subVectors(spawnPos, origin);
        const sDist = shardOut.length();
        if (sDist > 0.01) shardOut.divideScalar(sDist);
        else shardOut.copy(outDir);
        if (dirBias) shardOut.lerp(dirBias, 0.45).normalize();

        const blastSpeed = (isCascade ? 2.4 : (impulseStrength * 0.38)) * (0.65 + Math.random() * 0.65) * baseScale;
        const upLoft = isCascade
          ? (0.35 + Math.random() * 1.45)
          : (1.8 + Math.random() * 3.8) * (isGlass ? 1.15 : 0.85);

        spawnRigidDebrisPiece({
          mesh: shardMesh,
          pos: spawnPos,
          quat: frag.worldQuat,
          halfExtents: frag.halfExtents,
          materialType: piece.materialType,
          linVel: {
            x: shardOut.x * blastSpeed + (Math.random() - 0.5) * 3.0,
            y: upLoft + Math.max(0, shardOut.y) * blastSpeed * 0.40,
            z: shardOut.z * blastSpeed + (Math.random() - 0.5) * 3.0
          },
          angVel: {
            x: (Math.random() - 0.5) * (isGlass ? 12.0 : 4.8),
            y: (Math.random() - 0.5) * (isGlass ? 12.0 : 3.6),
            z: (Math.random() - 0.5) * (isGlass ? 12.0 : 4.8)
          },
          sharedMat: true,
          isTiny: isGlass || frag.halfExtents.length() < 0.55,
          hullVertices: frag.hullVertices
        });
      }
      return true;
    }

    if (isCascade && piece.noCollapseSplit) {
      // Drop the entire massive architectural block/bell/column segment intact under real gravity!
      const srcMesh = piece.visualNode || piece.mesh;
      const clone = srcMesh.clone(true);
      clone.visible = true;
      const tipSign = Math.random() > 0.5 ? 1 : -1;
      spawnRigidDebrisPiece({
        mesh: clone,
        pos: piece.pos,
        quat: piece.quat,
        halfExtents: piece.halfExtents,
        materialType: piece.materialType,
        linVel: {
          x: outDir.x * 2.2 + (Math.random() - 0.5) * 1.4,
          y: 0.4 + Math.random() * 1.2,
          z: outDir.z * 2.2 + (Math.random() - 0.5) * 1.4
        },
        angVel: {
          x: (Math.random() - 0.5) * 2.2,
          y: (Math.random() - 0.5) * 1.2,
          z: tipSign * (0.9 + Math.random() * 1.4)
        },
        sharedMat: true,
        isTiny: false
      });
      return true;
    }

    // Sub-divide into real physical tumbling masonry chunks or sparkling stained-glass shards!
    const baseScale = isGlass ? 0.42 : 0.72;
    const chunkBaseMat = piece.origMats.length && !isGlass
      ? piece.origMats[0].mat
      : null;

    for (let i = 0; i < subCount; i++) {
      const rx = (Math.random() - 0.5) * 1.65;
      const ry = (Math.random() - 0.5) * 1.65;
      const rz = (Math.random() - 0.5) * 1.65;
      const spawnPos = new THREE.Vector3(
        piece.pos.x + rx * Math.min(1.4, piece.halfExtents.x),
        Math.max(getGroundFloorAt(piece.pos.x, piece.pos.z) + 0.35, piece.pos.y + ry * Math.min(1.4, piece.halfExtents.y)),
        piece.pos.z + rz * Math.min(1.4, piece.halfExtents.z)
      );

      let chunkHe;
      let mesh;
      let sharedMat = false;
      if (isGlass) {
        const s = 0.24 + Math.random() * 0.36;
        chunkHe = new THREE.Vector3(s * 0.65, s * 0.9, 0.08);
        const pal = piece.shardPalette || [0x60a5fa, 0xc084fc, 0xf43f5e, 0xfbbf24, 0x34d399];
        const col = pal[i % pal.length];
        const gMat = new THREE.MeshStandardMaterial({
          color: col,
          emissive: col,
          emissiveIntensity: 0.55,
          roughness: 0.14,
          metalness: 0.2,
          transparent: true,
          opacity: 0.88
        });
        mesh = new THREE.Mesh(shardGeo, gMat);
        mesh.scale.set(s * 0.9, s * 1.25, 0.16);
      } else {
        const div = subCount <= 2 ? 0.58 : (0.40 + Math.random() * 0.18);
        chunkHe = new THREE.Vector3(
          Math.max(0.24, Math.min(1.65, piece.halfExtents.x * (div + Math.random() * 0.22))),
          Math.max(0.22, Math.min(1.65, piece.halfExtents.y * (div + Math.random() * 0.22))),
          Math.max(0.24, Math.min(1.65, piece.halfExtents.z * (div + Math.random() * 0.22)))
        );
        const mat = chunkBaseMat || new THREE.MeshStandardMaterial({
          color: piece.debrisColor,
          roughness: 0.88,
          metalness: piece.materialType === 'bronze' ? 0.65 : 0.04
        });
        sharedMat = !!chunkBaseMat;
        mesh = new THREE.Mesh(chunkBoxGeo, mat);
        mesh.scale.set(chunkHe.x * 2, chunkHe.y * 2, chunkHe.z * 2);
      }

      const blastSpeed = (isCascade ? 2.8 : (impulseStrength * 0.42)) * (0.65 + Math.random() * 0.65) * baseScale;
      const upLoft = isCascade ? (0.4 + Math.random() * 1.8) : (2.2 + Math.random() * 4.5) * (isGlass ? 1.15 : 0.85);
      const q = new THREE.Quaternion().setFromEuler(
        new THREE.Euler(Math.random() * 0.6, Math.random() * Math.PI, Math.random() * 0.6)
      );

      spawnRigidDebrisPiece({
        mesh,
        pos: spawnPos,
        quat: q,
        halfExtents: chunkHe,
        materialType: piece.materialType,
        linVel: {
          x: outDir.x * blastSpeed + (Math.random() - 0.5) * 4.0,
          y: upLoft + Math.max(0, outDir.y) * blastSpeed * 0.45,
          z: outDir.z * blastSpeed + (Math.random() - 0.5) * 4.0
        },
        angVel: {
          x: (Math.random() - 0.5) * (isGlass ? 14 : 5.8),
          y: (Math.random() - 0.5) * (isGlass ? 14 : 4.2),
          z: (Math.random() - 0.5) * (isGlass ? 14 : 5.8)
        },
        sharedMat,
        isTiny: isGlass || chunkHe.length() < 0.58
      });
    }
    return true;
  }

  // BFS Structural Load-Bearing Integrity Check:
  // Any intact piece unreachable from a still-intact `isGrounded` foundation loses support & collapses!
  function evaluateStructuralIntegrity(triggerOrigin) {
    const supported = new Set();
    const queue = [];

    for (const p of pieceList) {
      if (p.state === 'intact' || p.state === 'cracked') {
        if (p.isGrounded) {
          supported.add(p.id);
          queue.push(p.id);
        }
      }
    }

    // Build reverse dependency: supportId -> dependents[]
    const dependents = new Map();
    for (const p of pieceList) {
      if (p.state !== 'intact' && p.state !== 'cracked') continue;
      for (const sid of p.supports) {
        if (!dependents.has(sid)) dependents.set(sid, []);
        dependents.get(sid).push(p);
      }
    }

    // Also propagate via multi-support redundancy: a piece remains supported if ANY valid path reaches ground
    let head = 0;
    while (head < queue.length) {
      const sid = queue[head++];
      const deps = dependents.get(sid);
      if (!deps) continue;
      for (const dep of deps) {
        if (supported.has(dep.id)) continue;
        supported.add(dep.id);
        queue.push(dep.id);
      }
    }

    const unsupported = [];
    for (const p of pieceList) {
      if ((p.state === 'intact' || p.state === 'cracked') && !p.isGrounded && !supported.has(p.id)) {
        // Avoid double-queuing
        if (!collapseQueue.some(item => item.piece === p)) {
          unsupported.push(p);
        }
      }
    }

    // Stagger collapse cascade naturally from lower/closer unsupported pieces upward!
    unsupported.sort((a, b) => a.pos.y - b.pos.y);
    unsupported.forEach((p, idx) => {
      collapseQueue.push({
        piece: p,
        delay: 0.05 + Math.min(0.45, idx * 0.045),
        origin: triggerOrigin ? triggerOrigin.clone() : p.pos.clone().setY(p.pos.y - 2),
        strength: 8.5
      });
    });

    if (unsupported.length >= 2 && callbacks.onCascadeCollapse) {
      callbacks.onCascadeCollapse(unsupported.length, triggerOrigin || unsupported[0].pos);
    }
    return unsupported.length;
  }

  function applyDamageToPiece(piece, damage, origin, impulseStrength, dirBias = null) {
    if (!piece || (piece.state !== 'intact' && piece.state !== 'cracked')) return false;
    piece.hp = Math.max(0, piece.hp - damage);
    if (piece.hp <= 0) {
      return shatterPiece(piece, origin, impulseStrength, dirBias, false);
    } else {
      piece.state = 'cracked';
      piece.joltTimer = 0.14;
      // Subtle scorch/crack darkening tint on damaged masonry
      const hpFrac = piece.hp / piece.maxHp;
      const shade = 0.68 + hpFrac * 0.32;
      for (const om of piece.origMats) {
        if (om.mat && om.mat.color && om.mat !== piece.origMats[0].mat) continue;
        // Avoid mutating shared cathedral limestone material across undamaged walls!
      }
      if (piece.materialType === 'limestone' || piece.materialType === 'wood' || piece.materialType === 'slate') {
        spawnDustCloud(piece.pos, piece.materialType, 0.55, 1);
      }
      return false;
    }
  }

  function distToAABB(pt, aabb) {
    const cx = Math.max(aabb.min.x, Math.min(pt.x, aabb.max.x));
    const cy = Math.max(aabb.min.y, Math.min(pt.y, aabb.max.y));
    const cz = Math.max(aabb.min.z, Math.min(pt.z, aabb.max.z));
    return Math.hypot(pt.x - cx, pt.y - cy, pt.z - cz);
  }

  function applyBlastImpulse(center, radius, damage, impulseStrength = 18, options = {}) {
    if (!active) return { damaged: 0, destroyed: 0, energyGain: 0 };
    let damaged = 0;
    let destroyed = 0;

    // 1. Damage intact structures inside blast sphere
    for (const p of pieceList) {
      if (p.state !== 'intact' && p.state !== 'cracked') continue;
      const d = distToAABB(center, p.aabb);
      if (d <= radius) {
        const falloff = Math.max(0.28, 1.0 - d / Math.max(0.1, radius));
        const effDmg = damage * falloff * (options.glassBonus && p.materialType === 'glass' ? 2.4 : 1.0);
        const effImp = impulseStrength * falloff;
        damaged++;
        if (applyDamageToPiece(p, effDmg, center, effImp, options.dirBias || null)) {
          destroyed++;
        }
      }
    }

    // 2. Also kick existing live dynamic Rapier rubble flying dramatically!
    for (const d of dynamicDebris) {
      const mp = d.mesh.position;
      const dx = mp.x - center.x;
      const dy = mp.y - center.y;
      const dz = mp.z - center.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist > 0.01 && dist <= radius * 1.4) {
        const falloff = Math.max(0.2, 1.0 - dist / (radius * 1.4));
        const imp = impulseStrength * falloff * 0.45;
        if (d.body) {
          d.body.wakeUp();
          d.body.applyImpulse({
            x: (dx / dist) * imp,
            y: Math.max(0.4, (dy / dist) * imp * 0.7 + 1.8 * falloff),
            z: (dz / dist) * imp
          }, true);
        } else if (d.fallback) {
          d.fallback.vx += (dx / dist) * imp * 0.6;
          d.fallback.vy += Math.max(0.4, 2.2 * falloff);
          d.fallback.vz += (dz / dist) * imp * 0.6;
        }
      }
    }

    let cascaded = 0;
    if (destroyed > 0) {
      cascaded = evaluateStructuralIntegrity(center);
    }

    const totalBroken = destroyed + cascaded;
    let energyGain = 0;
    if (totalBroken > 0 && energyCooldown <= 0) {
      energyGain = Math.min(12, 4 + totalBroken * 2);
      energyCooldown = 0.25;
    }
    return { damaged, destroyed: totalBroken, energyGain };
  }

  function applyBeamCorridor(origin, yaw, length, radius, damage, impulseStrength = 26) {
    if (!active) return { damaged: 0, destroyed: 0, energyGain: 0 };
    const dirX = Math.sin(yaw);
    const dirZ = Math.cos(yaw);
    const dirBias = new THREE.Vector3(dirX, 0.22, dirZ).normalize();
    let damaged = 0;
    let destroyed = 0;
    const hitCenter = origin.clone();

    for (const p of pieceList) {
      if (p.state !== 'intact' && p.state !== 'cracked') continue;
      const dx = p.pos.x - origin.x;
      const dz = p.pos.z - origin.z;
      const proj = dx * dirX + dz * dirZ;
      if (proj < -1.0 || proj > length + 2.5) continue;
      const clamped = Math.max(0, Math.min(length, proj));
      const perpXZ = Math.hypot(dx - dirX * clamped, dz - dirZ * clamped);
      const pieceRadXZ = Math.max(p.halfExtents.x, p.halfExtents.z);
      // Allow beam to carve through low walls, columns, rose windows, and tall tower segments!
      const dy = Math.abs(p.pos.y - origin.y);
      const verticalReach = radius + p.halfExtents.y + 3.2;
      if (perpXZ <= radius + pieceRadXZ && dy <= verticalReach) {
        hitCenter.set(origin.x + dirX * clamped, origin.y, origin.z + dirZ * clamped);
        damaged++;
        if (applyDamageToPiece(p, damage, hitCenter, impulseStrength, dirBias)) {
          destroyed++;
        }
      }
    }

    // Kick loose rubble along beam axis
    for (const d of dynamicDebris) {
      const mp = d.mesh.position;
      const dx = mp.x - origin.x;
      const dz = mp.z - origin.z;
      const proj = dx * dirX + dz * dirZ;
      if (proj < 0 || proj > length) continue;
      const perpXZ = Math.hypot(dx - dirX * proj, dz - dirZ * proj);
      if (perpXZ <= radius * 1.6 && Math.abs(mp.y - origin.y) < radius + 3.0) {
        if (d.body) {
          d.body.wakeUp();
          d.body.applyImpulse({
            x: dirX * impulseStrength * 0.16,
            y: 0.9,
            z: dirZ * impulseStrength * 0.16
          }, true);
        }
      }
    }

    let cascaded = 0;
    if (destroyed > 0) {
      cascaded = evaluateStructuralIntegrity(hitCenter);
    }

    const totalBroken = destroyed + cascaded;
    let energyGain = 0;
    if (totalBroken > 0 && energyCooldown <= 0) {
      energyGain = Math.min(10, 4 + totalBroken);
      energyCooldown = 0.28;
    }
    return { damaged, destroyed: totalBroken, energyGain };
  }

  // Fast ray-AABB intersection for Electro Orbs & free-aim attacks hitting cathedral glass/columns/pews
  function raycastDestructible(origin, dir, maxDist = 4.0) {
    if (!active) return null;
    const invX = Math.abs(dir.x) > 1e-6 ? 1 / dir.x : 1e9;
    const invY = Math.abs(dir.y) > 1e-6 ? 1 / dir.y : 1e9;
    const invZ = Math.abs(dir.z) > 1e-6 ? 1 / dir.z : 1e9;
    let bestT = maxDist;
    let bestPiece = null;

    for (const p of pieceList) {
      if (p.state !== 'intact' && p.state !== 'cracked') continue;
      const b = p.aabb;
      const t1 = (b.min.x - origin.x) * invX;
      const t2 = (b.max.x - origin.x) * invX;
      const t3 = (b.min.y - origin.y) * invY;
      const t4 = (b.max.y - origin.y) * invY;
      const t5 = (b.min.z - origin.z) * invZ;
      const t6 = (b.max.z - origin.z) * invZ;
      const tmin = Math.max(Math.min(t1, t2), Math.min(t3, t4), Math.min(t5, t6));
      const tmax = Math.min(Math.max(t1, t2), Math.max(t3, t4), Math.max(t5, t6));
      if (tmax >= 0 && tmin <= tmax && tmin >= 0 && tmin < bestT) {
        bestT = tmin;
        bestPiece = p;
      }
    }
    if (!bestPiece) return null;
    return {
      piece: bestPiece,
      dist: bestT,
      point: origin.clone().addScaledVector(dir, bestT)
    };
  }

  // Live player collision against intact structural walls/columns/pews (automatically opens breaches!)
  function resolvePlayerCollision(nx, nz, playerY, playerRadius = 0.56) {
    if (!active) return { x: nx, z: nz };
    let x = nx;
    let z = nz;
    for (const p of pieceList) {
      if (!p.blocksPlayer || (p.state !== 'intact' && p.state !== 'cracked')) continue;
      const b = p.aabb;
      if (playerY + 1.65 < b.min.y || playerY + 0.15 > b.max.y) continue;
      const cx = Math.max(b.min.x, Math.min(x, b.max.x));
      const cz = Math.max(b.min.z, Math.min(z, b.max.z));
      const dx = x - cx;
      const dz = z - cz;
      const dSq = dx * dx + dz * dz;
      if (dSq < playerRadius * playerRadius) {
        const d = Math.sqrt(dSq);
        if (d > 0.0005) {
          const push = playerRadius - d;
          x += (dx / d) * push;
          z += (dz / d) * push;
        } else {
          // Push out along nearest box face if center landed inside AABB
          const dMinX = Math.abs(x - b.min.x);
          const dMaxX = Math.abs(b.max.x - x);
          const dMinZ = Math.abs(z - b.min.z);
          const dMaxZ = Math.abs(b.max.z - z);
          const m = Math.min(dMinX, dMaxX, dMinZ, dMaxZ);
          if (m === dMinX) x = b.min.x - playerRadius;
          else if (m === dMaxX) x = b.max.x + playerRadius;
          else if (m === dMinZ) z = b.min.z - playerRadius;
          else z = b.max.z + playerRadius;
        }
      }
    }
    return { x, z };
  }

  function pushNearbyDebris(px, py, pz, moveX, moveZ) {
    if (!active) return;
    if (Math.hypot(moveX, moveZ) < 0.01) return;
    for (const d of dynamicDebris) {
      if (!d.isTiny && d.halfExtents.length() > 1.2) continue;
      const mp = d.mesh.position;
      const dx = mp.x - px;
      const dz = mp.z - pz;
      const dist = Math.hypot(dx, dz);
      if (dist < 1.1 && Math.abs(mp.y - (py + 0.5)) < 1.1) {
        if (d.body) {
          d.body.wakeUp();
          d.body.applyImpulse({ x: moveX * 0.65, y: 0.25, z: moveZ * 0.65 }, true);
        } else if (d.fallback) {
          d.fallback.vx += moveX * 1.4;
          d.fallback.vz += moveZ * 1.4;
        }
      }
    }
  }

  function update(dt) {
    if (!active) return;
    const stepDt = Math.min(0.033, Math.max(0.001, dt));
    if (energyCooldown > 0) energyCooldown = Math.max(0, energyCooldown - stepDt);

    // 1. Drain staggered structural collapse cascade queue
    for (let i = collapseQueue.length - 1; i >= 0; i--) {
      const item = collapseQueue[i];
      item.delay -= stepDt;
      if (item.delay <= 0) {
        collapseQueue.splice(i, 1);
        if (item.piece.state === 'intact' || item.piece.state === 'cracked') {
          shatterPiece(item.piece, item.origin, item.strength, null, true);
        }
      }
    }

    // 2. Subtle jolt recovery on damaged-but-intact cracked structures
    for (const p of pieceList) {
      if (p.joltTimer > 0) {
        p.joltTimer = Math.max(0, p.joltTimer - stepDt);
        const s = p.joltTimer > 0 ? Math.sin(p.joltTimer * 70) * 0.045 : 0;
        if (p.visualNode && p.origVisualPos) {
          p.visualNode.position.set(p.origVisualPos.x + s, p.origVisualPos.y, p.origVisualPos.z + s * 0.6);
        } else {
          p.mesh.position.set(p.pos.x + s, p.pos.y, p.pos.z + s * 0.6);
        }
      }
    }

    // 3. Step Rapier3D WASM Physics World
    if (rapierReady && physWorld) {
      physWorld.timestep = stepDt;
      physWorld.step();
    }

    // 4. Sync dynamic debris meshes from Rapier rigid bodies (or JS fallback)
    for (const d of dynamicDebris) {
      d.age += stepDt;
      if (d.impactCool > 0) d.impactCool = Math.max(0, d.impactCool - stepDt);

      if (d.body) {
        const t = d.body.translation();
        const r = d.body.rotation();
        const v = d.body.linvel();
        d.mesh.position.set(t.x, t.y, t.z);
        d.mesh.quaternion.set(r.x, r.y, r.z, r.w);
        const speed = Math.hypot(v.x, v.y, v.z);
        if (speed < 0.28) d.settledTime += stepDt;
        else d.settledTime = 0;

        // Heavy ground-slam dust burst
        const fy = getGroundFloorAt(t.x, t.z);
        if (d.impactCool <= 0 && !d.isTiny && t.y - d.halfExtents.y <= fy + 0.35 && Math.abs(v.y) > 4.2) {
          d.impactCool = 0.6;
          spawnDustCloud(d.mesh.position, d.matType, Math.min(2.2, d.halfExtents.length() * 0.9), 2);
          if (callbacks.onHeavyImpact) callbacks.onHeavyImpact(d.mesh.position, Math.min(1.0, Math.abs(v.y) / 12));
        }
      } else if (d.fallback) {
        const f = d.fallback;
        f.vy -= 9.81 * stepDt;
        d.mesh.position.x += f.vx * stepDt;
        d.mesh.position.y += f.vy * stepDt;
        d.mesh.position.z += f.vz * stepDt;
        d.mesh.rotation.x += f.wx * stepDt;
        d.mesh.rotation.y += f.wy * stepDt;
        d.mesh.rotation.z += f.wz * stepDt;

        const fy = getGroundFloorAt(d.mesh.position.x, d.mesh.position.z);
        const minY = fy + Math.max(0.12, d.halfExtents.y * 0.72);
        if (d.mesh.position.y <= minY) {
          d.mesh.position.y = minY;
          if (Math.abs(f.vy) > 4.2 && d.impactCool <= 0 && !d.isTiny) {
            d.impactCool = 0.55;
            spawnDustCloud(d.mesh.position, d.matType, 1.1, 2);
            if (callbacks.onHeavyImpact) callbacks.onHeavyImpact(d.mesh.position, Math.min(1.0, Math.abs(f.vy) / 12));
          }
          f.vy = -f.vy * 0.16;
          f.vx *= 0.68;
          f.vz *= 0.68;
          f.wx *= 0.62;
          f.wy *= 0.62;
          f.wz *= 0.62;
          if (Math.abs(f.vy) < 0.35) f.vy = 0;
        }
      }
    }

    // 5. Update billowing limestone/mortar dust clouds
    for (let i = dustPuffs.length - 1; i >= 0; i--) {
      const puff = dustPuffs[i];
      puff.age += stepDt;
      const t = puff.age / puff.life;
      if (t >= 1) {
        dustGroup.remove(puff.mesh);
        puff.mesh.material.dispose();
        dustPuffs.splice(i, 1);
      } else {
        puff.mesh.position.x += puff.vx * stepDt * (1 - t * 0.6);
        puff.mesh.position.y += puff.vy * stepDt;
        puff.mesh.position.z += puff.vz * stepDt * (1 - t * 0.6);
        const sc = 0.6 + t * puff.maxScale;
        puff.mesh.scale.setScalar(sc);
        puff.mesh.material.opacity = Math.sin(t * Math.PI) * 0.46;
      }
    }
  }

  function restoreAll() {
    collapseQueue.length = 0;

    // Remove all live dynamic rigid-body debris
    while (dynamicDebris.length > 0) {
      const d = dynamicDebris.pop();
      debrisGroup.remove(d.mesh);
      if (d.mesh.material && !d.sharedMat) d.mesh.material.dispose();
      if (d.body && physWorld) {
        try { physWorld.removeRigidBody(d.body); } catch (e) {}
      }
    }

    // Remove all lingering dust puffs
    while (dustPuffs.length > 0) {
      const pf = dustPuffs.pop();
      dustGroup.remove(pf.mesh);
      pf.mesh.material.dispose();
    }

    // Restore every single architectural structure (GLB visualNode OR procedural mesh) & fixed Rapier collider
    for (const p of pieceList) {
      p.state = 'intact';
      p.hp = p.maxHp;
      p.joltTimer = 0;
      p.mesh.position.copy(p.pos);
      p.mesh.quaternion.copy(p.quat);
      if (p.visualNode) {
        p.mesh.visible = false;
        p.visualNode.visible = !p.externallyHidden;
        if (p.origVisualPos) p.visualNode.position.copy(p.origVisualPos);
        if (p.origVisualQuat) p.visualNode.quaternion.copy(p.origVisualQuat);
        if (p.origVisualScale) p.visualNode.scale.copy(p.origVisualScale);
      } else {
        p.mesh.visible = !p.externallyHidden;
      }
      for (const om of p.origMats) {
        if (om.mat && om.mat.color) om.mat.color.setHex(om.colorHex);
      }
      if (p.linkedGodRay && p.linkedGodRay.originalHex !== undefined && p.linkedGodRay.uniforms) {
        p.linkedGodRay.uniforms.uColor.value.setHex(p.linkedGodRay.originalHex);
        if (p.linkedGodRay.originalOpacity !== undefined) {
          p.linkedGodRay.baseOpacity = p.linkedGodRay.originalOpacity;
        }
      }
      if (rapierReady) registerFixedColliderForPiece(p);
    }

    destroyedCount = 0;
  }

  function getIntegrityStats() {
    const totalCount = pieceList.length;
    const pct = totalCount > 0 && destroyedCount > 0
      ? Math.min(100, Math.max(1, Math.round((destroyedCount / totalCount) * 100)))
      : 0;
    let activeConvexHull = 0;
    for (let i = 0; i < dynamicDebris.length; i++) {
      if (dynamicDebris[i].colliderType === 'convexHull') activeConvexHull++;
    }
    return {
      destroyedCount,
      totalCount,
      destructionPct: pct,
      activeDebris: dynamicDebris.length,
      activeConvexHull,
      totalConvexHullSpawned,
      attachedVisualCount,
      attachedFragmentPieceCount,
      engine: rapierReady ? 'rapier3d-wasm' : (rapierFailed ? 'js-fallback' : 'initializing')
    };
  }

  function setActive(flag) {
    active = !!flag;
    debrisGroup.visible = active;
    dustGroup.visible = active;
  }

  function exportLayout() {
    const round6 = v => {
      const r = Math.round(v * 1e6) / 1e6;
      return Object.is(r, -0) ? 0 : r;
    };
    const tmpPos = new THREE.Vector3();
    const tmpQuat = new THREE.Quaternion();
    const exportedPieces = pieceList.map(p => {
      p.mesh.updateWorldMatrix(true, false);
      p.mesh.getWorldPosition(tmpPos);
      p.mesh.getWorldQuaternion(tmpQuat);
      return {
        id: p.id,
        position: [round6(tmpPos.x), round6(tmpPos.y), round6(tmpPos.z)],
        quaternion: [round6(tmpQuat.x), round6(tmpQuat.y), round6(tmpQuat.z), round6(tmpQuat.w)],
        halfExtents: [round6(p.halfExtents.x), round6(p.halfExtents.y), round6(p.halfExtents.z)],
        materialType: p.materialType,
        hp: p.hp,
        supports: [...p.supports],
        isGrounded: !!p.isGrounded,
        blocksPlayer: !!p.blocksPlayer,
        fractureSubCount: p.fractureSubCount
      };
    });
    return {
      schemaVersion: 1,
      unit: 'meter',
      upAxis: '+Y',
      pieceCount: exportedPieces.length,
      pieces: exportedPieces
    };
  }

  return {
    initPhysics,
    addStructure,
    attachVisualNode,
    attachFragments,
    setPieceExternallyHidden,
    applyBlastImpulse,
    applyBeamCorridor,
    raycastDestructible,
    resolvePlayerCollision,
    pushNearbyDebris,
    update,
    restoreAll,
    getIntegrityStats,
    setActive,
    exportLayout
  };
}
