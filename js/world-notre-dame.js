// 《巴黎圣母院 · 塞纳星穹圣殿》 Monumental Destructible 3D Open-World Map
// Full Exterior + Walkable Cathedral Interior + Real-World Rapier3D Rigid-Body Destruction
// Aesthetic: Paris Golden Oil-Painting × Shinkai Cinema Sacred Light

import * as THREE from 'three';
import { installGothicFacade, dressBridge } from './notre-dame-gothic.js';
import {
  NOTRE_DAME_CHESTS,
  NOTRE_DAME_WAYPOINTS,
  getTerrainHeight,
  getWalkableFloorY
} from './config.js';
import { gameState } from './state.js';
import { createGlowSpriteTexture, createGrassTexture } from './world-textures.js';
import { createAnimeCloudMaterial } from './world-shaders.js';
import {
  createCarvedWoodTexture,
  createCathedralFloorTexture,
  createGothicSlateRoofTexture,
  createLancetWindowTexture,
  createLimestoneAshlarTexture,
  createParvisCobbleTexture,
  createPointZeroTexture,
  createRoseWindowTexture,
  getRoseGodRayTint
} from './notre-dame-textures.js';
import {
  createNotreDameGroundMaterial,
  createSeineRiverMaterial,
  createTyndallGodRayMaterial,
  enhanceCathedralLimestoneMaterial
} from './notre-dame-shaders.js';
import { createPhysicsDestructionSystem } from './physics-destruction.js';

function smoothstep(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

function createSeededRand(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export function createNotreDameWorld(scene, hooks = {}) {
  const worldRoot = new THREE.Group();
  worldRoot.name = 'notre_dame_world';
  scene.add(worldRoot);

  const obstacles = []; // Static exterior props (trees, street lamps, etc.)
  const lampLights = [];
  const godRays = []; // { mesh, mat, uniforms, originalHex, originalOpacity, baseOpacity }
  const proceduralRegistry = new Map(); // proceduralId -> { root, visualGroup, kind }
  const hiddenProceduralIds = new Set(); // Track hidden procedural IDs so restoreCathedral() preserves GLB replacements
  const glbColliders = []; // Static AABB colliders extracted from GLB COL_ nodes ({ name, box })
  const glbColliderKeys = new Set();
  const cathedralGlassMats = [];
  const cathedralGlassMatSet = new Set();
  const pewRecords = [];
  const candelabraRecords = [];
  const lampRecords = [];
  const treeRecords = [];
  const skylineRecords = [];

  const destructible = createPhysicsDestructionSystem(worldRoot, {
    getFloorY: (x, z) => getWalkableFloorY(x, z, 'notre_dame'),
    onPieceDestroyed: (piece, isCascade) => {
      if (hooks.onPieceDestroyed) hooks.onPieceDestroyed(piece, isCascade);
    },
    onCascadeCollapse: (count, pos) => {
      if (hooks.onCascadeCollapse) hooks.onCascadeCollapse(count, pos);
    },
    onHeavyImpact: (pos, strength) => {
      if (hooks.onHeavyImpact) hooks.onHeavyImpact(pos, strength);
    }
  });

  // Shared Parisian procedural textures & materials
  const limestoneTex = createLimestoneAshlarTexture();
  const slateTex = createGothicSlateRoofTexture();
  const cobbleTex = createParvisCobbleTexture();
  const floorTex = createCathedralFloorTexture();
  const grassTex = createGrassTexture();
  const woodTex = createCarvedWoodTexture();
  const pointZeroTex = createPointZeroTexture();
  const glowSpriteTex = createGlowSpriteTexture();

  const roseWestTex = createRoseWindowTexture('west');
  const roseNorthTex = createRoseWindowTexture('north');
  const roseSouthTex = createRoseWindowTexture('south');
  const lancetWestTex = createLancetWindowTexture('west');
  const lancetNorthTex = createLancetWindowTexture('north');
  const lancetSouthTex = createLancetWindowTexture('south');

  const limestoneMat = new THREE.MeshStandardMaterial({
    map: limestoneTex,
    color: 0xf7ebd6,
    roughness: 0.84,
    metalness: 0.03
  });
  const limestoneWarmMat = new THREE.MeshStandardMaterial({
    map: limestoneTex,
    color: 0xedd9b8,
    roughness: 0.86,
    metalness: 0.02
  });
  const limestoneTrimMat = new THREE.MeshStandardMaterial({
    color: 0xe6d5ba,
    roughness: 0.78,
    metalness: 0.04
  });
  const darkStoneMat = new THREE.MeshStandardMaterial({
    color: 0x5c5b63,
    roughness: 0.88,
    metalness: 0.05
  });
  const slateRoofMat = new THREE.MeshStandardMaterial({
    map: slateTex,
    color: 0x9ab0c9,
    roughness: 0.62,
    metalness: 0.24
  });
  const gildedGoldMat = new THREE.MeshStandardMaterial({
    color: 0xf4cf6b,
    emissive: 0x8f6218,
    emissiveIntensity: 0.22,
    roughness: 0.28,
    metalness: 0.82
  });
  const bronzeBellMat = new THREE.MeshStandardMaterial({
    color: 0x947238,
    roughness: 0.38,
    metalness: 0.78
  });
  const woodMat = new THREE.MeshStandardMaterial({
    map: woodTex,
    color: 0x9c6d4a,
    roughness: 0.82,
    metalness: 0.04
  });
  const ironMat = new THREE.MeshStandardMaterial({
    color: 0x262b33,
    roughness: 0.45,
    metalness: 0.68
  });
  const marbleFloorMat = new THREE.MeshStandardMaterial({
    map: floorTex,
    color: 0xf7f2e8,
    roughness: 0.42,
    metalness: 0.08
  });
  // Shared lit window material (auto-warmed by renderer time-of-day system!)
  const windowMat = new THREE.MeshStandardMaterial({
    color: 0xffe4b5,
    emissive: 0xffb85c,
    emissiveIntensity: 0.22,
    roughness: 0.25,
    metalness: 0.08
  });

  function registerBox({
    id,
    w, h, d,
    x, y, z,
    rx = 0, ry = 0, rz = 0,
    mat = limestoneMat,
    materialType = 'limestone',
    hp = 200,
    isGrounded = false,
    supports = [],
    blocksPlayer = true,
    fractureSubCount = 3,
    linkedGodRay = null,
    debrisColor = null,
    shardPalette = null,
    noCollapseSplit = false
  }) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    mesh.position.set(x, y, z);
    mesh.rotation.set(rx, ry, rz);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return destructible.addStructure({
      id,
      mesh,
      materialType,
      hp,
      isGrounded,
      supports,
      blocksPlayer,
      halfExtents: new THREE.Vector3(w * 0.5, h * 0.5, d * 0.5),
      fractureSubCount,
      linkedGodRay,
      debrisColor,
      shardPalette,
      noCollapseSplit
    });
  }

  function addGodRayShaft({
    fromPos,
    toPos,
    topRadius = 2.4,
    botRadius = 4.2,
    tintHex = 0x6ea8ff,
    baseOpacity = 0.22
  }) {
    const dir = new THREE.Vector3().subVectors(toPos, fromPos);
    const len = dir.length();
    const mid = new THREE.Vector3().addVectors(fromPos, toPos).multiplyScalar(0.5);
    const geo = new THREE.CylinderGeometry(topRadius, botRadius, len, 20, 1, true);
    const { mat, uniforms } = createTyndallGodRayMaterial(tintHex);
    uniforms.uOpacity.value = baseOpacity;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(mid);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3().subVectors(fromPos, toPos).normalize());
    mesh.renderOrder = 3;
    worldRoot.add(mesh);

    const record = {
      mesh,
      mat,
      uniforms,
      originalHex: tintHex,
      originalOpacity: baseOpacity,
      baseOpacity
    };
    godRays.push(record);
    return record;
  }

  // ===========================================================================
  // 1. SHINKAI PARISIAN CUMULUS CLOUDS
  // ===========================================================================
  const clouds = [];
  const { mat: cloudMat, uniforms: cloudUniforms } = createAnimeCloudMaterial();
  const puffGeo = new THREE.SphereGeometry(1, 14, 10);
  const cloudRand = createSeededRand(1163);
  for (let i = 0; i < 16; i++) {
    const g = new THREE.Group();
    const defs = [
      [0, 1.4, 0, 6.2, 3.8, 4.6],
      [-5.6, 0.2, 0.8, 4.5, 2.7, 3.8],
      [5.8, 0.4, -0.6, 4.8, 2.9, 3.9],
      [-2.2, 2.6, -0.5, 4.2, 2.8, 3.4],
      [2.6, 2.1, 1.0, 3.9, 2.5, 3.2]
    ];
    for (const [px, py, pz, sx, sy, sz] of defs) {
      const m = new THREE.Mesh(puffGeo, cloudMat);
      m.position.set(px, py, pz);
      m.scale.set(sx, sy, sz);
      g.add(m);
    }
    const sc = 0.9 + cloudRand() * 0.7;
    g.scale.setScalar(sc);
    g.position.set((cloudRand() - 0.5) * 320, 64 + cloudRand() * 32, (cloudRand() - 0.5) * 300);
    worldRoot.add(g);
    clouds.push({ group: g, speed: 0.7 + (i % 4) * 0.25 });
  }

  // ===========================================================================
  // 2. PARISIAN ÎLE DE LA CITÉ TERRAIN, QUAYS, RIVER SEINE & 3-ARCH PONT BRIDGE
  // ===========================================================================
  // 100x240 segments gives exact 1.0m Z rows along z = 45, 46, 73, 74 so riverbed drops cleanly
  // behind the two-tier quay retaining walls without ever poking through lower quays or river stairs!
  const groundGeo = new THREE.PlaneGeometry(240, 240, 100, 240);
  groundGeo.rotateX(-Math.PI / 2);
  const gp = groundGeo.attributes.position;
  const gBlend = new Float32Array(gp.count * 4);

  for (let i = 0; i < gp.count; i++) {
    const vx = gp.getX(i);
    const vz = gp.getZ(i);
    gp.setY(i, getTerrainHeight(vx, vz, 'notre_dame'));
    // Cobblestone Parvis & paths vs lush Parisian riverside garden lawn
    const inParvis = (1 - smoothstep(23.5, 29.0, Math.abs(vx))) * smoothstep(-48, -42, vz) * (1 - smoothstep(42, 47, vz));
    const inSouthBank = (1 - smoothstep(32, 44, Math.abs(vx))) * smoothstep(71, 74.5, vz) * (1 - smoothstep(92, 98, vz));
    const cobbleW = Math.min(1, Math.max(inParvis, inSouthBank));
    const quayW = smoothstep(41, 46.5, vz) * (1 - smoothstep(47.5, 50, vz)) + smoothstep(71, 73.5, vz) * (1 - smoothstep(76.5, 79, vz));
    gBlend[i * 4 + 0] = cobbleW;
    gBlend[i * 4 + 1] = Math.min(1, quayW);
    gBlend[i * 4 + 2] = 0;
    gBlend[i * 4 + 3] = 0;
  }
  groundGeo.setAttribute('aBlend', new THREE.BufferAttribute(gBlend, 4));
  groundGeo.computeVertexNormals();
  const groundMesh = new THREE.Mesh(groundGeo, createNotreDameGroundMaterial(cobbleTex, grassTex));
  groundMesh.receiveShadow = true;
  worldRoot.add(groundMesh);

  // Outer Parisian urban ground apron extending seamlessly out to ±225m beneath the 360° horizon skyline ring
  // (1 merged BufferGeometry = 1 draw call, 12 triangles; leaves ONLY the east-west Seine corridor z ∈ [45.2, 73.8] open)
  {
    const apronRects = [
      [-225, 225, -225, -119], // Far North urban apron
      [-225, 225, 119, 225],   // Far South Left Bank apron
      [-225, -119, -119, 45.2], // Far West (North of Seine)
      [119, 225, -119, 45.2],   // Far East (North of Seine)
      [-225, -119, 73.8, 119],  // Far West (South of Seine)
      [119, 225, 73.8, 119]     // Far East (South of Seine)
    ];
    const posArr = [];
    const normArr = [];
    const uvArr = [];
    const idxArr = [];
    let vBase = 0;
    for (const [x0, x1, z0, z1] of apronRects) {
      const y = -0.025;
      posArr.push(x0, y, z0, x1, y, z0, x1, y, z1, x0, y, z1);
      normArr.push(0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0);
      uvArr.push(x0 * 0.08, z0 * 0.08, x1 * 0.08, z0 * 0.08, x1 * 0.08, z1 * 0.08, x0 * 0.08, z1 * 0.08);
      idxArr.push(vBase, vBase + 2, vBase + 1, vBase, vBase + 3, vBase + 2);
      vBase += 4;
    }
    const apronGeo = new THREE.BufferGeometry();
    apronGeo.setAttribute('position', new THREE.Float32BufferAttribute(posArr, 3));
    apronGeo.setAttribute('normal', new THREE.Float32BufferAttribute(normArr, 3));
    apronGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvArr, 2));
    apronGeo.setIndex(idxArr);
    const apronMat = new THREE.MeshStandardMaterial({
      map: cobbleTex,
      color: 0x9b9286,
      roughness: 0.92,
      metalness: 0.02
    });
    const apronMesh = new THREE.Mesh(apronGeo, apronMat);
    apronMesh.name = 'paris_outer_urban_apron';
    apronMesh.castShadow = false;
    apronMesh.receiveShadow = false;
    worldRoot.add(apronMesh);
  }

  // Shimmering River Seine corridor ribbon (strictly confined to east-west Seine channel z ∈ [42.5, 76.5],
  // flowing cleanly out to ±220m beneath the 360° skyline ring with ZERO sea leaking past the horizon!)
  const { mat: seineMat, uniforms: seineUniforms } = createSeineRiverMaterial();
  const seineMesh = new THREE.Mesh(new THREE.PlaneGeometry(440, 34, 88, 16), seineMat);
  seineMesh.rotation.x = -Math.PI / 2;
  seineMesh.position.set(0, -0.68, 59.5);
  worldRoot.add(seineMesh);

  // Stone quay embankment retaining walls flanking the Seine (z = 46.2 North & z = 72.8 South)
  // Registered in proceduralRegistry so build_v2 quays_seine_01 cleanly hides them (safe fallback if GLB fails!)
  [
    { qz: 46.2, wallId: 'quay_wall_north', sidePrefix: 'n' },
    { qz: 72.8, wallId: 'quay_wall_south', sidePrefix: 's' }
  ].forEach(({ qz, wallId, sidePrefix }) => {
    const quayWall = new THREE.Mesh(new THREE.BoxGeometry(118, 2.2, 1.8), limestoneWarmMat);
    quayWall.name = wallId;
    quayWall.userData.proceduralId = wallId;
    quayWall.position.set(0, -0.5, qz);
    quayWall.receiveShadow = true;
    worldRoot.add(quayWall);
    proceduralRegistry.set(wallId, { root: quayWall, visualGroup: quayWall, kind: 'quay_wall' });

    // Low decorative riverside stone parapet leaving wide opening for Pont bridge (|x| <= 4.6)
    [
      { px: -33, dir: 'w' },
      { px: 33, dir: 'e' }
    ].forEach(({ px, dir }) => {
      const copingId = `quay_coping_${sidePrefix}${dir}`;
      const coping = new THREE.Mesh(new THREE.BoxGeometry(56, 0.85, 0.72), limestoneTrimMat);
      coping.name = copingId;
      coping.userData.proceduralId = copingId;
      coping.position.set(px, 0.42, qz);
      coping.castShadow = true;
      coping.receiveShadow = true;
      worldRoot.add(coping);
      proceduralRegistry.set(copingId, { root: coping, visualGroup: coping, kind: 'quay_coping' });
    });
  });

  // Walkable 3-Arch Parisian Stone Bridge ("Pont de l'Étoile" across the Seine, z = 44..76)
  installGothicFacade(destructible, { stone: limestoneMat, trim: limestoneTrimMat, slate: slateRoofMat });
  const bridgeGroup = new THREE.Group();
  bridgeGroup.name = 'bridge_visual';
  bridgeGroup.userData.proceduralId = 'bridge_visual';
  const bridgeSegs = 16;
  for (let i = 0; i < bridgeSegs; i++) {
    const z0 = 44 + (i / bridgeSegs) * 32;
    const z1 = 44 + ((i + 1) / bridgeSegs) * 32;
    const zm = (z0 + z1) * 0.5;
    const y0 = Math.sin(((z0 - 44) / 32) * Math.PI) * 1.65;
    const y1 = Math.sin(((z1 - 44) / 32) * Math.PI) * 1.65;
    const ym = (y0 + y1) * 0.5;
    const slope = Math.atan2(y1 - y0, z1 - z0);
    const len = Math.hypot(z1 - z0, y1 - y0) + 0.12;
    const deck = new THREE.Mesh(new THREE.BoxGeometry(8.9, 0.55, len), limestoneWarmMat);
    deck.position.set(0, ym - 0.25, zm);
    deck.userData.deck = true;
    deck.rotation.x = -slope;
    deck.receiveShadow = true;
    deck.castShadow = true;
    bridgeGroup.add(deck);

    // Destructible stone bridge parapets on both sides!
    // Visual mesh registered in proceduralRegistry so build_v2 quays_bridge_01 hides duplicate railings
    // while keeping all 252 destructible Rapier physics entries 100% intact!
    if (i % 2 === 0) {
      [-4.15, 4.15].forEach((sideX, si) => {
        const parapetId = `bridge_parapet_${si}_${i}`;
        const piece = registerBox({
          id: parapetId,
          w: 0.52,
          h: 1.05,
          d: 3.7,
          x: sideX,
          y: ym + 0.52,
          z: zm + 1.0,
          mat: limestoneTrimMat,
          materialType: 'limestone',
          hp: 130,
          isGrounded: true,
          blocksPlayer: true,
          fractureSubCount: 3
        });
        if (piece && piece.mesh) {
          piece.mesh.name = parapetId;
          piece.mesh.userData.proceduralId = parapetId;
          proceduralRegistry.set(parapetId, { root: piece.mesh, visualGroup: piece.mesh, kind: 'bridge_parapet' });
        }
      });
    }
  }
  // Bridge stone arch piers descending into Seine riverbed
  [52.5, 67.5].forEach(pz => {
    const pier = new THREE.Mesh(new THREE.BoxGeometry(9.6, 4.2, 2.2), limestoneWarmMat);
    pier.position.set(0, -1.2, pz);
    pier.castShadow = true;
    pier.receiveShadow = true;
    bridgeGroup.add(pier);
  });
  worldRoot.add(bridgeGroup);
  proceduralRegistry.set('bridge_visual', { root: bridgeGroup, visualGroup: bridgeGroup, kind: 'bridge' });

  // Iconic Bronze Point Zéro des Routes de France medallion inlaid in Parvis (0, 0.04, 24)
  const pzMesh = new THREE.Mesh(
    new THREE.CircleGeometry(3.4, 32),
    new THREE.MeshStandardMaterial({
      map: pointZeroTex,
      transparent: true,
      roughness: 0.42,
      metalness: 0.55
    })
  );
  pzMesh.rotation.x = -Math.PI / 2;
  pzMesh.position.set(0, 0.035, 24);
  pzMesh.receiveShadow = true;
  worldRoot.add(pzMesh);

  // Subtle wide entry steps up to Notre-Dame plinth (z = 8.6..10.8, y = 0..0.36)
  for (let s = 0; s < 3; s++) {
    const step = new THREE.Mesh(new THREE.BoxGeometry(27.8, 0.14, 0.78), limestoneTrimMat);
    step.position.set(0, 0.07 + s * 0.115, 10.45 - s * 0.72);
    step.receiveShadow = true;
    step.castShadow = true;
    worldRoot.add(step);
  }

  // Cathedral Raised Limestone Plinth & Gothic Diamond Marble Floor (y = 0.36)
  const navePlinth = new THREE.Mesh(new THREE.BoxGeometry(27.6, 0.36, 55.4), marbleFloorMat);
  navePlinth.position.set(0, 0.18, -19.1);
  navePlinth.receiveShadow = true;
  worldRoot.add(navePlinth);

  const transeptPlinth = new THREE.Mesh(new THREE.BoxGeometry(43.2, 0.36, 12.4), marbleFloorMat);
  transeptPlinth.position.set(0, 0.18, -20.0);
  transeptPlinth.receiveShadow = true;
  worldRoot.add(transeptPlinth);

  // ===========================================================================
  // 3. MONUMENTAL DESTRUCTIBLE NOTRE-DAME DE PARIS CATHEDRAL
  //    Full Load-Bearing Support Graph: Ground Piers -> Arches/Galleries -> Rose/Towers/Vaults -> Roof/Spire
  // ===========================================================================

  // --- A. WEST FACADE (z = +8.0, facing South +Z onto the golden Parvis!) ---
  dressBridge(bridgeGroup, cobbleTex, limestoneMat, limestoneTrimMat);
  const westZ = 8.0;
  const pierXs = [-12.6, -4.6, 4.6, 12.6]; // Leaves 3 HUGE open walkable Gothic portals!
  const pierWidths = [2.4, 2.3, 2.3, 2.4];
  const tierHeights = [7.4, 5.2, 6.2, 5.2]; // y: 0.36 -> 7.76 -> 12.96 -> 19.16 -> 24.36

  pierXs.forEach((px, pi) => {
    let curY = 0.36;
    for (let t = 0; t < tierHeights.length; t++) {
      const th = tierHeights[t];
      const depth = 3.2 - t * 0.25;
      const w = pierWidths[pi] - t * 0.08;
      registerBox({
        id: `west_pier_${pi}_t${t}`,
        w,
        h: th,
        d: depth,
        x: px,
        y: curY + th * 0.5,
        z: westZ,
        mat: t % 2 === 0 ? limestoneMat : limestoneWarmMat,
        materialType: 'limestone',
        hp: t === 0 ? 480 : 340,
        isGrounded: t === 0,
        supports: t === 0 ? [] : [`west_pier_${pi}_t${t - 1}`],
        blocksPlayer: t === 0,
        fractureSubCount: 4,
        noCollapseSplit: t >= 2
      });
      curY += th;
    }
  });

  // 3 Recessed Gothic Pointed Portal Arch Heads (WIDE OPEN beneath y = 7.4!)
  const portalSpecs = [
    { key: 'left',   x: -8.6, w: 5.6, h: 2.3, supports: ['west_pier_0_t1', 'west_pier_1_t1'] },
    { key: 'center', x:  0.0, w: 6.9, h: 2.7, supports: ['west_pier_1_t1', 'west_pier_2_t1'] },
    { key: 'right',  x:  8.6, w: 5.6, h: 2.3, supports: ['west_pier_2_t1', 'west_pier_3_t1'] }
  ];
  portalSpecs.forEach(ps => {
    registerBox({
      id: `west_portal_arch_${ps.key}`,
      w: ps.w,
      h: ps.h,
      d: 2.6,
      x: ps.x,
      y: 7.4 + ps.h * 0.5,
      z: westZ + 0.15,
      mat: limestoneWarmMat,
      materialType: 'limestone',
      hp: 260,
      supports: ps.supports,
      blocksPlayer: false,
      fractureSubCount: 3
    });
    // Sculpted Gothic pointed triangular pediment flush atop portal lintel (zero crooked floating cones!)
    const gShape = new THREE.Shape();
    const hw = ps.w * 0.44;
    const gh = ps.h * 0.82;
    gShape.moveTo(-hw, 0);
    gShape.lineTo(hw, 0);
    gShape.lineTo(0, gh);
    gShape.closePath();
    const gGeo = new THREE.ExtrudeGeometry(gShape, {
      depth: 0.42,
      bevelEnabled: true,
      bevelThickness: 0.08,
      bevelSize: 0.08,
      bevelSegments: 2
    });
    gGeo.center();
    const gableGrp = new THREE.Group();
    gableGrp.position.set(ps.x, 7.4 + ps.h + gh * 0.46, westZ + 1.28);
    const gableMesh = new THREE.Mesh(gGeo, limestoneTrimMat);
    gableMesh.castShadow = true;
    gableMesh.receiveShadow = true;
    const finial = new THREE.Mesh(new THREE.OctahedronGeometry(0.24, 0), gildedGoldMat);
    finial.scale.set(0.7, 1.5, 0.7);
    finial.position.set(0, gh * 0.56, 0);
    gableGrp.add(gableMesh, finial);
    destructible.addStructure({
      id: `west_portal_gable_${ps.key}`,
      mesh: gableGrp,
      materialType: 'limestone',
      hp: 150,
      supports: [`west_portal_arch_${ps.key}`],
      blocksPlayer: false,
      halfExtents: new THREE.Vector3(hw * 0.85, gh * 0.46, 0.36),
      fractureSubCount: 2,
      noCollapseSplit: true
    });
  });

  // Gallery of Kings Frieze (horizontal richly carved band across West Facade at y = 11.4m)
  const galleryBays = [
    { id: 'west_gallery_L', x: -8.6, w: 5.7, supports: ['west_pier_0_t1', 'west_pier_1_t1'] },
    { id: 'west_gallery_C', x:  0.0, w: 6.9, supports: ['west_pier_1_t1', 'west_pier_2_t1'] },
    { id: 'west_gallery_R', x:  8.6, w: 5.7, supports: ['west_pier_2_t1', 'west_pier_3_t1'] }
  ];
  galleryBays.forEach(gb => {
    const grp = new THREE.Group();
    grp.position.set(gb.x, 11.5, westZ);
    const backing = new THREE.Mesh(new THREE.BoxGeometry(gb.w, 2.9, 2.5), limestoneMat);
    backing.castShadow = true;
    backing.receiveShadow = true;
    grp.add(backing);
    // Miniature gilded royal statue niches
    const nicheCnt = gb.w > 6 ? 7 : 5;
    for (let i = 0; i < nicheCnt; i++) {
      const nx = -gb.w * 0.40 + (i / Math.max(1, nicheCnt - 1)) * gb.w * 0.80;
      const stat = new THREE.Mesh(new THREE.BoxGeometry(0.32, 1.55, 0.34), i % 2 === 0 ? limestoneTrimMat : gildedGoldMat);
      stat.position.set(nx, -0.05, 1.32);
      grp.add(stat);
    }
    destructible.addStructure({
      id: gb.id,
      mesh: grp,
      materialType: 'limestone',
      hp: 260,
      supports: gb.supports,
      blocksPlayer: false,
      halfExtents: new THREE.Vector3(gb.w * 0.5, 1.45, 1.35),
      fractureSubCount: 3,
      noCollapseSplit: true
    });
  });

  // GREAT WEST ROSE WINDOW (x = 0, y = 16.5, z = +8, diameter 8.0m) + CHROMATIC TYNDALL GOD-RAY!
  const westRoseRay = addGodRayShaft({
    fromPos: new THREE.Vector3(0, 16.5, westZ - 0.5),
    toPos: new THREE.Vector3(0, 0.36, -12.5),
    topRadius: 3.1,
    botRadius: 5.2,
    tintHex: getRoseGodRayTint('west'),
    baseOpacity: 0.24
  });

  function buildDestructibleRoseWindow({
    prefix,
    cx, cy, cz,
    radius = 4.0,
    rotY = 0,
    variant = 'west',
    supports = [],
    linkedGodRay = null
  }) {
    const roseTex = variant === 'north' ? roseNorthTex : (variant === 'south' ? roseSouthTex : roseWestTex);
    const shardPal = variant === 'north'
      ? [0x9333ea, 0x3b82f6, 0xe11d48, 0xf5d0fe]
      : (variant === 'south' ? [0xf43f5e, 0xfbbf24, 0x10b981, 0xfde68a] : [0x2563eb, 0xf59e0b, 0xef4444, 0x60a5fa]);

    // Flush circular carved stone rose-window tracery ring framing the jewel stained glass cleanly!
    const ringMesh = new THREE.Mesh(new THREE.TorusGeometry(radius, 0.42, 10, 40), darkStoneMat);
    ringMesh.position.set(cx, cy, cz);
    ringMesh.rotation.y = rotY;
    ringMesh.castShadow = true;
    ringMesh.receiveShadow = true;
    destructible.addStructure({
      id: `${prefix}_frame_ring`,
      mesh: ringMesh,
      materialType: 'limestone',
      hp: 210,
      supports,
      blocksPlayer: false,
      halfExtents: Math.abs(Math.sin(rotY)) > 0.5
        ? new THREE.Vector3(0.45, radius * 0.98, radius * 0.98)
        : new THREE.Vector3(radius * 0.98, radius * 0.98, 0.45),
      fractureSubCount: 4,
      noCollapseSplit: true
    });

    // Main circular jewel stained-glass panel (destructible into sparkling colored glass shards!)
    const glassMat = new THREE.MeshStandardMaterial({
      map: roseTex,
      emissiveMap: roseTex,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 0.85,
      roughness: 0.14,
      metalness: 0.15,
      transparent: true,
      opacity: 0.94,
      side: THREE.DoubleSide
    });
    const glassMesh = new THREE.Mesh(new THREE.CircleGeometry(radius, 32), glassMat);
    glassMesh.position.set(cx, cy, cz);
    glassMesh.rotation.y = rotY;
    destructible.addStructure({
      id: `${prefix}_glass_main`,
      mesh: glassMesh,
      materialType: 'glass',
      hp: 85,
      supports,
      blocksPlayer: false,
      halfExtents: Math.abs(Math.sin(rotY)) > 0.5
        ? new THREE.Vector3(0.28, radius * 0.9, radius * 0.9)
        : new THREE.Vector3(radius * 0.9, radius * 0.9, 0.28),
      fractureSubCount: 12,
      linkedGodRay,
      shardPalette: shardPal
    });
  }

  buildDestructibleRoseWindow({
    prefix: 'west_rose',
    cx: 0, cy: 16.5, cz: westZ + 0.15,
    radius: 3.9,
    rotY: 0,
    variant: 'west',
    supports: ['west_gallery_C', 'west_pier_1_t2', 'west_pier_2_t2'],
    linkedGodRay: westRoseRay
  });

  // Grand Gallery of Chimeras / Upper Facade Bridges (y = 22.8m)
  [-8.6, 0.0, 8.6].forEach((bx, bi) => {
    registerBox({
      id: `west_chimera_${bi}`,
      w: bi === 1 ? 7.2 : 6.0,
      h: 2.6,
      d: 2.4,
      x: bx,
      y: 22.8,
      z: westZ,
      mat: limestoneTrimMat,
      materialType: 'limestone',
      hp: 250,
      supports: [`west_pier_${bi}_t3`, `west_pier_${bi + 1}_t3`],
      blocksPlayer: false,
      fractureSubCount: 3
    });
  });

  // Flanking Side Facade Glass Bays around West Rose Window
  [-8.6, 8.6].forEach((sx, si) => {
    const lMat = new THREE.MeshStandardMaterial({
      map: lancetWestTex,
      emissiveMap: lancetWestTex,
      emissive: 0xffffff,
      emissiveIntensity: 0.72,
      roughness: 0.18,
      transparent: true,
      opacity: 0.92,
      side: THREE.DoubleSide
    });
    const winMesh = new THREE.Mesh(new THREE.BoxGeometry(3.6, 6.2, 0.36), lMat);
    winMesh.position.set(sx, 16.4, westZ);
    destructible.addStructure({
      id: `west_side_win_${si}`,
      mesh: winMesh,
      materialType: 'glass',
      hp: 75,
      supports: [si === 0 ? 'west_gallery_L' : 'west_gallery_R'],
      blocksPlayer: false,
      halfExtents: new THREE.Vector3(1.8, 3.1, 0.25),
      fractureSubCount: 8,
      shardPalette: [0x3b82f6, 0xf59e0b, 0xef4444]
    });
  });

  // --- B. TWIN BELFRY TOWERS (North/Left x = -8.6, South/Right x = +8.6, y = 24.4 -> 40.2m!) ---
  [-8.6, 8.6].forEach((tx, ti) => {
    const tName = ti === 0 ? 'tower_N' : 'tower_S';
    const baseSupports = ti === 0
      ? ['west_pier_0_t3', 'west_pier_1_t3', 'west_chimera_0']
      : ['west_pier_2_t3', 'west_pier_3_t3', 'west_chimera_2'];

    const cornerOffsets = [[-2.5, -2.1], [2.5, -2.1], [-2.5, 2.1], [2.5, 2.1]];
    // Lower belfry shaft (y = 24.4..32.0) & Upper belfry (y = 32.0..38.8)
    [0, 1].forEach(lvl => {
      const ly = lvl === 0 ? 28.2 : 35.4;
      const lh = lvl === 0 ? 7.6 : 6.8;
      cornerOffsets.forEach(([ox, oz], ci) => {
        registerBox({
          id: `${tName}_p_${lvl}_${ci}`,
          w: 1.55,
          h: lh,
          d: 1.55,
          x: tx + ox,
          y: ly,
          z: westZ - 0.5 + oz,
          mat: limestoneMat,
          materialType: 'limestone',
          hp: 260,
          supports: lvl === 0 ? baseSupports : [`${tName}_p_0_${ci}`],
          blocksPlayer: false,
          fractureSubCount: 3,
          noCollapseSplit: true
        });
      });

      // Side connecting stone walls with tall louvered arches
      registerBox({
        id: `${tName}_beam_F_${lvl}`,
        w: 6.4,
        h: 1.35,
        d: 1.25,
        x: tx,
        y: ly + lh * 0.44,
        z: westZ + 1.6,
        mat: limestoneWarmMat,
        materialType: 'limestone',
        hp: 210,
        supports: [`${tName}_p_${lvl}_2`, `${tName}_p_${lvl}_3`],
        blocksPlayer: false,
        fractureSubCount: 2
      });
      registerBox({
        id: `${tName}_beam_B_${lvl}`,
        w: 6.4,
        h: 1.35,
        d: 1.25,
        x: tx,
        y: ly + lh * 0.44,
        z: westZ - 2.6,
        mat: limestoneWarmMat,
        materialType: 'limestone',
        hp: 210,
        supports: [`${tName}_p_${lvl}_0`, `${tName}_p_${lvl}_1`],
        blocksPlayer: false,
        fractureSubCount: 2
      });
    });

    // Hanging Monumental BRONZE CATHEDRAL BELL ("Emmanuel"!) inside each belfry tower!
    const bellGrp = new THREE.Group();
    bellGrp.position.set(tx, 31.2, westZ - 0.5);
    const bellBody = new THREE.Mesh(new THREE.CylinderGeometry(0.65, 1.48, 2.35, 16), bronzeBellMat);
    bellBody.castShadow = true;
    const bellCrown = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.65, 0.45, 12), gildedGoldMat);
    bellCrown.position.y = 1.35;
    bellGrp.add(bellBody, bellCrown);
    destructible.addStructure({
      id: `${tName}_bell`,
      mesh: bellGrp,
      materialType: 'bronze',
      hp: 320,
      supports: [`${tName}_beam_F_1`, `${tName}_beam_B_1`],
      blocksPlayer: false,
      halfExtents: new THREE.Vector3(1.3, 1.35, 1.3),
      fractureSubCount: 1,
      noCollapseSplit: true
    });

    // Tower Crown Roof Slab & 4 Corner Gothic Pinnacles (y = 39.2 -> 42.6m)
    registerBox({
      id: `${tName}_crown`,
      w: 7.2,
      h: 1.2,
      d: 6.4,
      x: tx,
      y: 39.3,
      z: westZ - 0.5,
      mat: limestoneTrimMat,
      materialType: 'limestone',
      hp: 260,
      supports: [`${tName}_p_1_0`, `${tName}_p_1_1`, `${tName}_p_1_2`, `${tName}_p_1_3`],
      blocksPlayer: false,
      fractureSubCount: 3
    });
    cornerOffsets.forEach(([ox, oz], ci) => {
      const fin = new THREE.Mesh(new THREE.ConeGeometry(0.68, 3.8, 4), limestoneTrimMat);
      fin.position.set(tx + ox, 41.8, westZ - 0.5 + oz);
      fin.rotation.y = Math.PI / 4;
      fin.castShadow = true;
      destructible.addStructure({
        id: `${tName}_pinnacle_${ci}`,
        mesh: fin,
        materialType: 'limestone',
        hp: 110,
        supports: [`${tName}_crown`],
        blocksPlayer: false,
        halfExtents: new THREE.Vector3(0.55, 1.9, 0.55),
        fractureSubCount: 1,
        noCollapseSplit: true
      });
    });
  });

  // --- C. WALKABLE GOTHIC NAVE INTERIOR: Clustered Columns, Vaults, Side Aisles, Double-Tier Flying Buttresses & Slate Roof ---
  const bayZs = [2.0, -6.0, -14.0, -22.0, -30.0, -38.0];
  bayZs.forEach((bz, bi) => {
    const isCrossing = bi === 2 || bi === 3;
    [-1, 1].forEach((sideSign, si) => {
      const sTag = si === 0 ? 'L' : 'R';
      const cx = sideSign * 7.2;

      // Clustered Gothic Nave Column (2 vertical drums supporting vault ribs & upper clerestory!)
      registerBox({
        id: `col_${sTag}_${bi}_0`,
        w: isCrossing ? 1.85 : 1.32,
        h: 7.4,
        d: isCrossing ? 1.85 : 1.32,
        x: cx,
        y: 0.36 + 3.7,
        z: bz,
        mat: limestoneMat,
        materialType: 'limestone',
        hp: isCrossing ? 420 : 280,
        isGrounded: true,
        blocksPlayer: true,
        fractureSubCount: 3,
        noCollapseSplit: true
      });
      registerBox({
        id: `col_${sTag}_${bi}_1`,
        w: isCrossing ? 1.65 : 1.18,
        h: 7.6,
        d: isCrossing ? 1.65 : 1.18,
        x: cx,
        y: 7.76 + 3.8,
        z: bz,
        mat: limestoneWarmMat,
        materialType: 'limestone',
        hp: isCrossing ? 360 : 240,
        supports: [`col_${sTag}_${bi}_0`],
        blocksPlayer: false,
        fractureSubCount: 3,
        noCollapseSplit: true
      });

      // Outer Side Aisle Wall Bays & Tall Stained-Glass Lancet Windows (skip transept wing opening at z = -14..-22!)
      const isTranseptOpening = bi === 2;
      if (!isTranseptOpening && bi < 5) {
        const wallZ = bz - 4.0;
        const wx = sideSign * 13.4;
        // Lower solid stone dado wall
        registerBox({
          id: `aisle_wall_${sTag}_${bi}`,
          w: 1.05,
          h: 4.8,
          d: 7.6,
          x: wx,
          y: 0.36 + 2.4,
          z: wallZ,
          mat: limestoneMat,
          materialType: 'limestone',
          hp: 250,
          isGrounded: true,
          blocksPlayer: true,
          fractureSubCount: 3
        });
        // Glowing Gothic stained-glass lancet window above dado wall
        const lTex = si === 0 ? lancetNorthTex : lancetSouthTex;
        const lMat = new THREE.MeshStandardMaterial({
          map: lTex,
          emissiveMap: lTex,
          emissive: 0xffffff,
          emissiveIntensity: 0.72,
          roughness: 0.16,
          transparent: true,
          opacity: 0.92,
          side: THREE.DoubleSide
        });
        const lMesh = new THREE.Mesh(new THREE.BoxGeometry(0.32, 7.2, 5.2), lMat);
        lMesh.position.set(wx, 8.76, wallZ);
        destructible.addStructure({
          id: `aisle_win_${sTag}_${bi}`,
          mesh: lMesh,
          materialType: 'glass',
          hp: 65,
          supports: [`aisle_wall_${sTag}_${bi}`],
          blocksPlayer: false,
          halfExtents: new THREE.Vector3(0.24, 3.6, 2.6),
          fractureSubCount: 9,
          shardPalette: si === 0 ? [0xa855f7, 0x3b82f6, 0xf43f5e] : [0xf59e0b, 0x10b981, 0xf43f5e]
        });
        // Upper clerestory wall strip supporting roof
        registerBox({
          id: `clerestory_${sTag}_${bi}`,
          w: 0.95,
          h: 6.4,
          d: 7.8,
          x: sideSign * 7.2,
          y: 18.2,
          z: wallZ,
          mat: limestoneWarmMat,
          materialType: 'limestone',
          hp: 220,
          supports: [`col_${sTag}_${bi}_1`, `col_${sTag}_${bi + 1}_1`],
          blocksPlayer: false,
          fractureSubCount: 3
        });

        // Iconic Double-Tier Parisian FLYING BUTTRESSES on outer perimeter (x = ±13.4 .. ±19.0)!
        if (bi !== 3) {
          const bpX = sideSign * 18.6;
          registerBox({
            id: `fb_pier_${sTag}_${bi}`,
            w: 1.55,
            h: 13.8,
            d: 1.65,
            x: bpX,
            y: 6.9,
            z: bz,
            mat: limestoneWarmMat,
            materialType: 'limestone',
            hp: 240,
            isGrounded: true,
            blocksPlayer: true,
            fractureSubCount: 3,
            noCollapseSplit: true
          });
          // Tall Gothic pinnacle crowning each outer flying buttress pier
          const pin = new THREE.Mesh(new THREE.ConeGeometry(0.62, 3.6, 4), limestoneTrimMat);
          pin.position.set(bpX, 15.6, bz);
          pin.rotation.y = Math.PI / 4;
          pin.castShadow = true;
          destructible.addStructure({
            id: `fb_pin_${sTag}_${bi}`,
            mesh: pin,
            materialType: 'limestone',
            hp: 100,
            supports: [`fb_pier_${sTag}_${bi}`],
            blocksPlayer: false,
            halfExtents: new THREE.Vector3(0.55, 1.8, 0.55),
            fractureSubCount: 1,
            noCollapseSplit: true
          });
          // Lower & Upper sweeping flying arch flyers bridging outer pier -> inner clerestory!
          [11.2, 16.0].forEach((fy, fi) => {
            registerBox({
              id: `fb_arch_${sTag}_${bi}_${fi}`,
              w: 11.4,
              h: 0.92,
              d: 0.88,
              x: sideSign * 12.9,
              y: fy,
              z: bz,
              rz: sideSign * -0.28,
              mat: limestoneTrimMat,
              materialType: 'limestone',
              hp: 150,
              supports: [`fb_pier_${sTag}_${bi}`, `col_${sTag}_${bi}_1`],
              blocksPlayer: false,
              fractureSubCount: 2,
              noCollapseSplit: true
            });
          });
        }
      }
    });

    // Intersecting Pointed Ogive Vault Rib & Pitched French Blue-Slate Roof Bays!
    if (bi < 5) {
      const bayZ = bz - 4.0;
      const ribSupports = [`col_L_${bi}_1`, `col_R_${bi}_1`, `col_L_${bi + 1}_1`, `col_R_${bi + 1}_1`];
      registerBox({
        id: `vault_${bi}`,
        w: 14.4,
        h: 1.15,
        d: 7.4,
        x: 0,
        y: 21.0,
        z: bayZ,
        mat: limestoneTrimMat,
        materialType: 'limestone',
        hp: 240,
        supports: ribSupports,
        blocksPlayer: false,
        fractureSubCount: 4
      });

      // Left & Right Steep Blue-Slate Gothic Roof Slabs
      [-1, 1].forEach((sSign, si) => {
        registerBox({
          id: `roof_${si}_${bi}`,
          w: 9.8,
          h: 0.68,
          d: 8.1,
          x: sSign * 3.8,
          y: 24.8,
          z: bayZ,
          rz: sSign * -0.78,
          mat: slateRoofMat,
          materialType: 'slate',
          hp: 190,
          supports: [`vault_${bi}`],
          blocksPlayer: false,
          fractureSubCount: 3
        });
      });
    }
  });

  // --- D. NORTH (Left x = -21.2) & SOUTH (Right x = +21.2) TRANSEPT ROSE WINDOWS + CHROMATIC GOD-RAYS ---
  const northRoseRay = addGodRayShaft({
    fromPos: new THREE.Vector3(-20.2, 13.8, -20.0),
    toPos: new THREE.Vector3(-2.5, 0.36, -18.5),
    topRadius: 3.1,
    botRadius: 5.5,
    tintHex: getRoseGodRayTint('north'),
    baseOpacity: 0.25
  });
  const southRoseRay = addGodRayShaft({
    fromPos: new THREE.Vector3(20.2, 13.8, -20.0),
    toPos: new THREE.Vector3(2.5, 0.36, -21.5),
    topRadius: 3.1,
    botRadius: 5.5,
    tintHex: getRoseGodRayTint('south'),
    baseOpacity: 0.25
  });

  [-1, 1].forEach((sideSign, si) => {
    const tag = si === 0 ? 'north' : 'south';
    const tx = sideSign * 21.0;
    // Flanking transept stone corner buttress piers
    [-25.6, -14.4].forEach((tz, ti) => {
      registerBox({
        id: `transept_pier_${tag}_${ti}`,
        w: 1.9,
        h: 21.5,
        d: 1.9,
        x: tx,
        y: 11.1,
        z: tz,
        mat: limestoneMat,
        materialType: 'limestone',
        hp: 360,
        isGrounded: true,
        blocksPlayer: true,
        fractureSubCount: 3,
        noCollapseSplit: true
      });
    });
    // Transept lower wall + upper gable
    registerBox({
      id: `transept_wall_${tag}_lo`,
      w: 1.2,
      h: 8.6,
      d: 11.4,
      x: tx,
      y: 4.66,
      z: -20.0,
      mat: limestoneWarmMat,
      materialType: 'limestone',
      hp: 290,
      isGrounded: true,
      blocksPlayer: true,
      fractureSubCount: 3
    });
    const tGable = new THREE.Mesh(new THREE.ConeGeometry(7.2, 7.6, 4), slateRoofMat);
    tGable.position.set(tx, 23.6, -20.0);
    tGable.rotation.y = Math.PI / 4;
    tGable.scale.set(0.32, 1.0, 1.35);
    tGable.castShadow = true;
    destructible.addStructure({
      id: `transept_gable_${tag}`,
      mesh: tGable,
      materialType: 'slate',
      hp: 190,
      supports: [`transept_pier_${tag}_0`, `transept_pier_${tag}_1`],
      blocksPlayer: false,
      halfExtents: new THREE.Vector3(1.5, 3.8, 5.2),
      fractureSubCount: 2,
      noCollapseSplit: true
    });

    buildDestructibleRoseWindow({
      prefix: `transept_rose_${tag}`,
      cx: tx - sideSign * 0.2,
      cy: 13.8,
      cz: -20.0,
      radius: 4.1,
      rotY: sideSign * -Math.PI * 0.5,
      variant: tag,
      supports: [`transept_wall_${tag}_lo`, `transept_pier_${tag}_0`, `transept_pier_${tag}_1`],
      linkedGodRay: si === 0 ? northRoseRay : southRoseRay
    });
  });

  // --- E. CURVED GOTHIC APSE / CHEVET (z = -38..-46.4) + HIGH ALTAR ---
  const apseAngles = [-0.65, -0.32, 0.0, 0.32, 0.65];
  apseAngles.forEach((ang, ai) => {
    const ax = Math.sin(ang) * 10.6;
    const az = -37.2 - Math.cos(ang) * 9.0;
    registerBox({
      id: `apse_pier_${ai}`,
      w: 1.5,
      h: 19.6,
      d: 1.5,
      x: ax,
      y: 10.16,
      z: az,
      ry: ang,
      mat: limestoneMat,
      materialType: 'limestone',
      hp: 300,
      isGrounded: true,
      blocksPlayer: true,
      fractureSubCount: 3,
      noCollapseSplit: true
    });
    if (ai < apseAngles.length - 1) {
      const aMid = (ang + apseAngles[ai + 1]) * 0.5;
      const wx = Math.sin(aMid) * 10.5;
      const wz = -37.2 - Math.cos(aMid) * 9.0;
      const lMat = new THREE.MeshStandardMaterial({
        map: lancetWestTex,
        emissiveMap: lancetWestTex,
        emissive: 0xffffff,
        emissiveIntensity: 0.78,
        roughness: 0.16,
        transparent: true,
        opacity: 0.94,
        side: THREE.DoubleSide
      });
      const wMesh = new THREE.Mesh(new THREE.BoxGeometry(3.3, 10.5, 0.3), lMat);
      wMesh.position.set(wx, 10.8, wz);
      wMesh.rotation.y = aMid;
      destructible.addStructure({
        id: `apse_win_${ai}`,
        mesh: wMesh,
        materialType: 'glass',
        hp: 70,
        supports: [`apse_pier_${ai}`, `apse_pier_${ai + 1}`],
        blocksPlayer: false,
        halfExtents: new THREE.Vector3(1.6, 5.2, 0.35),
        fractureSubCount: 8,
        shardPalette: [0x60a5fa, 0xfde047, 0xf43f5e]
      });
    }
  });
  // Gilded High Altar table & canopy at the heart of the choir
  registerBox({
    id: 'high_altar_table',
    w: 4.8,
    h: 1.35,
    d: 2.1,
    x: 0,
    y: 0.36 + 0.68,
    z: -39.5,
    mat: gildedGoldMat,
    materialType: 'bronze',
    hp: 260,
    isGrounded: true,
    blocksPlayer: true,
    fractureSubCount: 2
  });

  // --- F. 54m VIOLLET-LE-DUC CENTRAL SPIRE ("LA FLÈCHE", x = 0, z = -20.0, y = 28.5 -> 54.5m!) ---
  const crossingSupports = ['vault_2', 'vault_3', 'col_L_2_1', 'col_R_2_1', 'col_L_3_1', 'col_R_3_1'];
  const spireTiers = [
    { h: 5.5, rBot: 2.35, rTop: 1.95, y: 31.2, mat: slateRoofMat, type: 'slate' },
    { h: 6.2, rBot: 1.85, rTop: 1.25, y: 37.0, mat: slateRoofMat, type: 'slate' },
    { h: 7.4, rBot: 1.18, rTop: 0.56, y: 43.8, mat: slateRoofMat, type: 'slate' },
    { h: 5.8, rBot: 0.50, rTop: 0.14, y: 50.4, mat: gildedGoldMat, type: 'bronze' }
  ];
  spireTiers.forEach((st, si) => {
    const segMesh = new THREE.Mesh(new THREE.CylinderGeometry(st.rTop, st.rBot, st.h, 8), st.mat);
    segMesh.position.set(0, st.y, -20.0);
    segMesh.castShadow = true;
    destructible.addStructure({
      id: `spire_${si}`,
      mesh: segMesh,
      materialType: st.type,
      hp: 200 - si * 25,
      supports: si === 0 ? crossingSupports : [`spire_${si - 1}`],
      blocksPlayer: false,
      halfExtents: new THREE.Vector3(st.rBot * 0.85, st.h * 0.5, st.rBot * 0.85),
      fractureSubCount: si === 3 ? 1 : 2,
      noCollapseSplit: true
    });
  });
  // Gilded summit cross crowning La Flèche!
  const crossGrp = new THREE.Group();
  crossGrp.position.set(0, 54.4, -20.0);
  const vBar = new THREE.Mesh(new THREE.BoxGeometry(0.28, 2.8, 0.28), gildedGoldMat);
  const hBar = new THREE.Mesh(new THREE.BoxGeometry(1.65, 0.24, 0.24), gildedGoldMat);
  hBar.position.y = 0.55;
  crossGrp.add(vBar, hBar);
  destructible.addStructure({
    id: 'spire_cross',
    mesh: crossGrp,
    materialType: 'bronze',
    hp: 90,
    supports: ['spire_3'],
    blocksPlayer: false,
    halfExtents: new THREE.Vector3(0.85, 1.4, 0.35),
    fractureSubCount: 1,
    noCollapseSplit: true
  });

  // --- G. DESTRUCTIBLE INTERIOR PROPS: 16 Carved Walnut Pews + 8 Gilded Candelabra ---
  for (let row = 0; row < 8; row++) {
    const rz = 0.2 - row * 3.1;
    [-3.85, 3.85].forEach((px, side) => {
      const pewGrp = new THREE.Group();
      pewGrp.position.set(px, 0.36 + 0.52, rz);
      const seat = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.14, 0.72), woodMat);
      seat.position.y = -0.10;
      const back = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.88, 0.12), woodMat);
      back.position.set(0, 0.24, -0.32);
      const legL = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.65, 0.68), woodMat);
      legL.position.set(-1.42, -0.22, 0);
      const legR = legL.clone();
      legR.position.x = 1.42;
      pewGrp.add(seat, back, legL, legR);
      pewGrp.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
      destructible.addStructure({
        id: `pew_${side}_${row}`,
        mesh: pewGrp,
        materialType: 'wood',
        hp: 45,
        isGrounded: true,
        blocksPlayer: false,
        halfExtents: new THREE.Vector3(1.6, 0.52, 0.38),
        fractureSubCount: 3
      });
      pewRecords.push({
        id: `pew_${side}_${row}`,
        row,
        side,
        mesh: pewGrp,
        halfExtents: [1.6, 0.52, 0.38]
      });
    });
  }

  // 8 Tall Gilded Gothic Candelabra lining the central nave processional aisle
  const candlePts = [];
  for (let i = 0; i < 4; i++) {
    const cz = -1.5 - i * 8.0;
    [-5.8, 5.8].forEach((cx, si) => {
      const cGrp = new THREE.Group();
      cGrp.position.set(cx, 0.36 + 1.35, cz);
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.28, 2.5, 8), gildedGoldMat);
      const dish = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.14, 0.18, 10), gildedGoldMat);
      dish.position.y = 1.25;
      const flameMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xffe49e).multiplyScalar(1.65) });
      const flame = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 8), flameMat);
      flame.position.y = 1.52;
      cGrp.add(stem, dish, flame);
      destructible.addStructure({
        id: `candelabra_${si}_${i}`,
        mesh: cGrp,
        materialType: 'bronze',
        hp: 40,
        isGrounded: true,
        blocksPlayer: false,
        halfExtents: new THREE.Vector3(0.34, 1.35, 0.34),
        fractureSubCount: 2
      });
      candelabraRecords.push({
        id: `candelabra_${si}_${i}`,
        index: i,
        side: si,
        mesh: cGrp,
        halfExtents: [0.34, 1.35, 0.34]
      });
      candlePts.push(new THREE.Vector3(cx, 2.9, cz));
    });
  }
  // Subtle warm interior candlelight glow (only 2 point lights for crisp 60fps performance)
  [candlePts[1], candlePts[5]].forEach(pt => {
    const pl = new THREE.PointLight(0xffae58, 4.5 * 0.72, 26, 1.4);
    pl.castShadow = false;
    pl.position.copy(pt);
    worldRoot.add(pl);
    lampLights.push({ pointLight: pl, lightMult: 0.72, tintWithLampColor: true });
  });

  // ===========================================================================
  // 4. PARISIAN WROUGHT-IRON STREET LAMPS, SYCAMORE TREES & HAUSSMANN SKYLINE
  // ===========================================================================
  const lampCoords = [
    [-16, 20], [16, 20], [-16, 36], [16, 36],
    [-4.3, 44.5], [4.3, 44.5], [-4.3, 75.5], [4.3, 75.5],
    [-26, 10], [26, 10]
  ];
  lampCoords.forEach(([lx, lz], idx) => {
    const y = getWalkableFloorY(lx, lz, 'notre_dame');
    const lampId = `plaza_lamp_${String(idx).padStart(2, '0')}`;
    const g = new THREE.Group();
    g.name = lampId;
    g.userData.proceduralId = lampId;

    const visualGroup = new THREE.Group();
    visualGroup.name = `${lampId}_visual`;
    visualGroup.userData.proceduralId = lampId;

    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.19, 4.4, 8), ironMat);
    post.position.y = 2.2;
    post.castShadow = true;
    const bulbMat = new THREE.MeshStandardMaterial({
      color: 0xffe9c2,
      emissive: 0xffae58,
      emissiveIntensity: 1.1,
      roughness: 0.2
    });
    const lantern = new THREE.Mesh(new THREE.OctahedronGeometry(0.34, 1), bulbMat);
    lantern.position.y = 4.65;
    const cap = new THREE.Mesh(new THREE.ConeGeometry(0.42, 0.42, 6), ironMat);
    cap.position.y = 5.0;
    visualGroup.add(post, lantern, cap);

    const haloMat = new THREE.SpriteMaterial({
      map: glowSpriteTex,
      color: 0xffae58,
      transparent: true,
      opacity: 0.16,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const haloSprite = new THREE.Sprite(haloMat);
    haloSprite.scale.set(2.1, 2.1, 1);
    haloSprite.position.y = 4.65;
    g.add(visualGroup, haloSprite);

    // Lightweight non-shadow PointLights on the 4 main Parvis streetlamps so 2000K sodium lamps
    // illuminate wet post-rain granite cobbles on Rainy Night without impacting Title Screen nave!
    let pointLight = null;
    if (idx < 4) {
      pointLight = new THREE.PointLight(0xffae58, 4.5, 28, 1.5);
      pointLight.castShadow = false;
      pointLight.position.set(0, 4.55, 0);
      g.add(pointLight);
    }

    g.position.set(lx, y, lz);
    worldRoot.add(g);
    proceduralRegistry.set(lampId, { root: g, visualGroup, kind: 'lamp' });
    lampRecords.push({
      id: lampId,
      index: idx,
      group: g,
      visualGroup,
      height: 5.21,
      postHeight: 4.4,
      lanternY: 4.65,
      baseRadius: 0.19,
      hasPointLight: !!pointLight
    });
    obstacles.push({ x: lx, z: lz, r: 0.42 });
    lampLights.push({
      bulbMat,
      haloMat,
      haloSprite,
      pointLight,
      lightMult: 1.0,
      emissiveMult: 1.0,
      haloMult: 1.0,
      tintWithLampColor: true
    });
  });

  // Parisian Riverside Sycamore / Chestnut Trees
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5c4636, roughness: 0.92 });
  const leafPalette = [0x6e9d59, 0x86ad56, 0xc9a855];
  const treeSpots = [
    [-28, 30], [28, 30], [-36, 18], [36, 18], [-32, -8], [32, -8],
    [-34, -34], [34, -34], [-20, -52], [20, -52], [0, -58],
    [-20, 82], [20, 82], [-42, 78], [42, 78]
  ];
  treeSpots.forEach(([tx, tz], idx) => {
    const treeId = `tree_${String(idx).padStart(2, '0')}`;
    const g = new THREE.Group();
    g.name = treeId;
    g.userData.proceduralId = treeId;
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.44, 4.2, 8), trunkMat);
    trunk.position.y = 2.1;
    trunk.castShadow = true;
    const lMat = new THREE.MeshStandardMaterial({ color: leafPalette[idx % leafPalette.length], roughness: 0.85 });
    const c1 = new THREE.Mesh(new THREE.IcosahedronGeometry(2.6, 1), lMat);
    c1.position.set(0, 5.4, 0);
    c1.scale.set(1.15, 0.85, 1.1);
    c1.castShadow = true;
    const c2 = new THREE.Mesh(new THREE.IcosahedronGeometry(1.85, 1), lMat);
    c2.position.set(1.3, 4.6, 0.8);
    c2.castShadow = true;
    const c3 = new THREE.Mesh(new THREE.IcosahedronGeometry(1.75, 1), lMat);
    c3.position.set(-1.2, 4.8, -0.7);
    c3.castShadow = true;
    g.add(trunk, c1, c2, c3);
    g.position.set(tx, getTerrainHeight(tx, tz, 'notre_dame'), tz);
    worldRoot.add(g);
    proceduralRegistry.set(treeId, { root: g, visualGroup: g, kind: 'tree' });
    treeRecords.push({
      id: treeId,
      group: g,
      trunkHeight: 4.2,
      canopyRadius: 2.6,
      paletteIndex: idx % leafPalette.length
    });
    obstacles.push({ x: tx, z: tz, r: 0.72 });
  });

  // Distant Stylized Parisian Haussmann Limestone & Mansard-Roof Skyline Silhouette (360° horizon)
  const skylineRng = createSeededRand(1889);
  const mansardMat = new THREE.MeshStandardMaterial({ color: 0x3b4d63, roughness: 0.72, metalness: 0.18 });
  const haussSpecs = [];
  for (let i = -3; i <= 3; i++) haussSpecs.push({ x: i * 18, z: 98 + skylineRng() * 8, w: 15, h: 12 + skylineRng() * 6, d: 10 });
  for (let i = -2; i <= 2; i++) haussSpecs.push({ x: -78 - skylineRng() * 8, z: i * 24, w: 12, h: 11 + skylineRng() * 6, d: 18 });
  for (let i = -2; i <= 2; i++) haussSpecs.push({ x: 78 + skylineRng() * 8, z: i * 24, w: 12, h: 11 + skylineRng() * 6, d: 18 });
  haussSpecs.forEach((b, idx) => {
    const skyId = `skyline_${String(idx).padStart(2, '0')}`;
    const grp = new THREE.Group();
    grp.name = skyId;
    grp.userData.proceduralId = skyId;
    const body = new THREE.Mesh(new THREE.BoxGeometry(b.w, b.h, b.d), limestoneWarmMat);
    body.position.y = b.h * 0.5;
    const roof = new THREE.Mesh(new THREE.BoxGeometry(b.w + 0.6, 3.2, b.d + 0.6), mansardMat);
    roof.position.y = b.h + 1.5;
    const win = new THREE.Mesh(new THREE.BoxGeometry(b.w * 0.85, b.h * 0.62, b.d + 0.15), windowMat);
    win.position.y = b.h * 0.52;
    grp.add(body, roof, win);
    grp.position.set(b.x, 0, b.z);
    worldRoot.add(grp);
    proceduralRegistry.set(skyId, { root: grp, visualGroup: grp, kind: 'skyline' });
    skylineRecords.push({
      id: skyId,
      group: grp,
      size: [b.w, b.h, b.d],
      roofHeight: 3.2
    });
  });

  // ===========================================================================
  // 5. SUNLIT FLOATING CATHEDRAL DUST MOTES (CONFINED STRICTLY INSIDE NAVE!)
  // ===========================================================================
  const dustCount = 140;
  const motePositions = new Float32Array(dustCount * 3);
  const moteRng = createSeededRand(777);
  for (let i = 0; i < dustCount; i++) {
    // Strictly inside cathedral interior (x in [-10.5, 10.5], y in [1.2, 16.2], z in [-36, +3])
    // so dust motes NEVER float outdoors over the Parvis or appear as square stars in the sky!
    motePositions[i * 3 + 0] = (moteRng() - 0.5) * 21.0;
    motePositions[i * 3 + 1] = 1.2 + moteRng() * 15.0;
    motePositions[i * 3 + 2] = -36.0 + moteRng() * 39.0;
  }
  const moteGeo = new THREE.BufferGeometry();
  moteGeo.setAttribute('position', new THREE.BufferAttribute(motePositions, 3));
  const moteMat = new THREE.PointsMaterial({
    map: glowSpriteTex,
    color: 0xffeeb8,
    size: 0.24,
    transparent: true,
    opacity: 0.56,
    blending: THREE.AdditiveBlending,
    depthWrite: false
  });
  const motePoints = new THREE.Points(moteGeo, moteMat);
  worldRoot.add(motePoints);

  // ===========================================================================
  // 6. WAYPOINTS & TREASURE CHESTS
  // ===========================================================================
  const waypointMeshes = [];
  NOTRE_DAME_WAYPOINTS.forEach(wp => {
    const y = getWalkableFloorY(wp.x, wp.z, 'notre_dame');
    const g = new THREE.Group();
    const base = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.35, 0.36, 8), limestoneTrimMat);
    base.position.y = 0.18;
    const crystal = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.62, 0),
      new THREE.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x1494eb, emissiveIntensity: 1.45, roughness: 0.2 })
    );
    crystal.scale.set(0.75, 1.6, 0.75);
    crystal.position.y = 2.1;
    g.add(base, crystal);
    g.position.set(wp.x, y, wp.z);
    worldRoot.add(g);
    waypointMeshes.push({ wp, group: g, crystal });
  });

  const chestObjects = [];
  NOTRE_DAME_CHESTS.forEach(cd => {
    const y = getWalkableFloorY(cd.x, cd.z, 'notre_dame');
    const g = new THREE.Group();
    const box = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.85, 0.95), woodMat);
    box.position.y = 0.45;
    box.castShadow = true;
    const lid = new THREE.Mesh(new THREE.BoxGeometry(1.36, 0.26, 1.0), gildedGoldMat);
    lid.position.y = 0.96;
    const aura = new THREE.Mesh(
      new THREE.RingGeometry(0.8, 1.15, 16),
      new THREE.MeshBasicMaterial({ color: 0xfde047, side: THREE.DoubleSide, transparent: true, opacity: 0.72 })
    );
    aura.rotation.x = -Math.PI / 2;
    aura.position.y = 0.08;
    g.add(box, lid, aura);
    g.position.set(cd.x, y, cd.z);
    g.visible = !gameState.openedChests.includes(cd.id);
    worldRoot.add(g);
    chestObjects.push({ def: cd, group: g, aura, opened: gameState.openedChests.includes(cd.id) });
  });

  //Kick off Rapier3D WASM initialization immediately (non-blocking)
  destructible.initPhysics();

  function setActive(flag) {
    worldRoot.visible = !!flag;
    destructible.setActive(!!flag);
  }

  function updateWorld(dt, now) {
    seineUniforms.uTime.value = now;
    destructible.update(dt);

    const cloudsVisible = cloudMat.visible !== false;
    for (const c of clouds) {
      c.group.visible = cloudsVisible;
      if (cloudsVisible) {
        c.group.position.x += dt * c.speed;
        if (c.group.position.x > 170) c.group.position.x = -170;
      }
    }

    // Animate sunlit golden Tyndall god-ray shimmer across time-of-day:
    // [0] Golden Hour (1.30), [1] Afternoon (0.88), [2] Rainy Night (0.36)
    const timeFactor = gameState.timeMode === 0 ? 1.30 : (gameState.timeMode === 1 ? 0.88 : 0.36);
    for (const gr of godRays) {
      gr.uniforms.uTime.value = now;
      gr.uniforms.uOpacity.value = gr.baseOpacity * timeFactor;
    }

    // Gently float dust motes inside the cathedral nave
    const mp = moteGeo.attributes.position;
    for (let i = 0; i < dustCount; i++) {
      let y = mp.getY(i) + Math.sin(now * 0.6 + i) * dt * 0.25;
      if (y > 16.5) y = 1.2;
      if (y < 1.0) y = 16.0;
      mp.setY(i, y);
    }
    mp.needsUpdate = true;

    waypointMeshes.forEach((wm, i) => {
      wm.crystal.rotation.y += dt * 1.5;
      wm.crystal.position.y = 2.1 + Math.sin(now * 2.2 + i) * 0.22;
      const unlocked = gameState.unlockedWaypoints.includes(wm.wp.id);
      wm.crystal.material.color.setHex(unlocked ? 0x38bdf8 : 0x94a3b8);
      wm.crystal.material.emissive.setHex(unlocked ? 0x1494eb : 0x1e293b);
      wm.crystal.material.emissiveIntensity = unlocked ? 1.45 : 0.2;
    });

    chestObjects.forEach((ch, i) => {
      if (!ch.opened) {
        ch.aura.rotation.z += dt * 1.4;
        ch.aura.scale.setScalar(1 + Math.sin(now * 3 + i) * 0.12);
      }
    });
  }

  function hideProceduralById(id, hidden = true) {
    if (!id) return false;

    // Support prefix wildcards like "quay_coping_*", "bridge_parapet_*", "skyline_*"
    if (typeof id === 'string' && id.endsWith('*')) {
      const prefix = id.slice(0, -1);
      let matched = false;
      proceduralRegistry.forEach((entry, key) => {
        if (key.startsWith(prefix)) {
          if (entry && entry.visualGroup) {
            entry.visualGroup.visible = !hidden;
            destructible.setPieceExternallyHidden?.(key, hidden);
            if (hidden) hiddenProceduralIds.add(key);
            else hiddenProceduralIds.delete(key);
            matched = true;
          }
        }
      });
      return matched;
    }

    const entry = proceduralRegistry.get(id);
    if (entry && entry.visualGroup) {
      entry.visualGroup.visible = !hidden;
      destructible.setPieceExternallyHidden?.(id, hidden);
      if (hidden) hiddenProceduralIds.add(id);
      else hiddenProceduralIds.delete(id);
      return true;
    }
    const obj = worldRoot.getObjectByName(id);
    if (obj) {
      obj.visible = !hidden;
      destructible.setPieceExternallyHidden?.(id, hidden);
      if (hidden) hiddenProceduralIds.add(id);
      else hiddenProceduralIds.delete(id);
      return true;
    }
    return false;
  }

  function reapplyHiddenProcedurals() {
    hiddenProceduralIds.forEach(id => {
      destructible.setPieceExternallyHidden?.(id, true);
      const entry = proceduralRegistry.get(id);
      if (entry && entry.visualGroup) {
        entry.visualGroup.visible = false;
      } else {
        const obj = worldRoot.getObjectByName(id);
        if (obj) obj.visible = false;
      }
    });
  }

  function attachCathedralGlb(glbWrapper) {
    if (!glbWrapper) return { attached: 0, glassMats: 0 };
    let attached = 0;
    const ndNodes = [];
    glbWrapper.traverse(node => {
      if (node.name && node.name.startsWith('ND_') && !node.name.includes('__frag_')) {
        ndNodes.push(node);
      }
      if (node.isMesh && node.material) {
        const mats = Array.isArray(node.material) ? node.material : [node.material];
        for (let i = 0; i < mats.length; i++) {
          const m = mats[i];
          if (!m) continue;
          if (m.name && m.name.startsWith('Cathedral_StainedGlass') && !cathedralGlassMatSet.has(m)) {
            cathedralGlassMatSet.add(m);
            // Daytime exterior: dark reflective glass reflecting 2K sky HDRI; night emissive driven by renderer.js
            m.envMapIntensity = Math.max(m.envMapIntensity || 1.0, 1.45);
            cathedralGlassMats.push(m);
          }
        }
      }
    });

    for (let i = 0; i < ndNodes.length; i++) {
      const node = ndNodes[i];
      const pid = node.name.slice(3);
      if (destructible.attachVisualNode(pid, node)) {
        attached += 1;
      }
    }
    reapplyHiddenProcedurals();
    return { attached, glassMats: cathedralGlassMats.length };
  }

  function attachCathedralFragmentsGlb(fragScene) {
    if (!fragScene) return { pieces: 0, shards: 0 };
    const grouped = new Map();
    const fragRe = /^ND_(.+)__frag_(\d+)$/;

    fragScene.traverse(node => {
      if (!node.name) return;
      const m = fragRe.exec(node.name);
      if (!m) return;
      const pid = m[1];
      const idx = parseInt(m[2], 10);
      if (!grouped.has(pid)) grouped.set(pid, []);
      grouped.get(pid).push({ idx, node });
    });

    let piecesAttached = 0;
    let totalShards = 0;
    grouped.forEach((items, pid) => {
      items.sort((a, b) => a.idx - b.idx);
      const nodes = items.map(it => it.node);
      if (destructible.attachFragments(pid, nodes)) {
        piecesAttached += 1;
        totalShards += nodes.length;
      }
    });
    return { pieces: piecesAttached, shards: totalShards };
  }

  function registerGlbCollider(box, name = 'COL_unnamed') {
    if (!box || box.isEmpty()) return false;
    const key = [
      name,
      Math.round(box.min.x * 100),
      Math.round(box.min.y * 100),
      Math.round(box.min.z * 100),
      Math.round(box.max.x * 100),
      Math.round(box.max.y * 100),
      Math.round(box.max.z * 100)
    ].join('|');
    if (glbColliderKeys.has(key)) return false;
    glbColliderKeys.add(key);
    glbColliders.push({
      name: String(name || 'COL_unnamed'),
      box: box.clone()
    });
    return true;
  }

  // Solid circle-vs-AABB collision solver for GLB COL_ static colliders (quays, bridge balustrades, Haussmann facades)
  // Uses 18cm foot clearance so below-foot retaining ledges don't snag upper-quay walking while waist-high walls block cleanly.
  function resolveGlbCollisions(nx, nz, playerY, playerRadius = 0.50) {
    if (glbColliders.length === 0) return { x: nx, z: nz };
    let x = nx;
    let z = nz;
    const rSq = playerRadius * playerRadius;

    for (let pass = 0; pass < 2; pass++) {
      let pushed = false;
      for (let i = 0; i < glbColliders.length; i++) {
        const b = glbColliders[i].box;
        if (playerY + 1.65 < b.min.y || playerY + 0.18 > b.max.y) continue;
        const cx = Math.max(b.min.x, Math.min(x, b.max.x));
        const cz = Math.max(b.min.z, Math.min(z, b.max.z));
        const dx = x - cx;
        const dz = z - cz;
        const dSq = dx * dx + dz * dz;
        if (dSq < rSq) {
          pushed = true;
          const d = Math.sqrt(dSq);
          if (d > 0.0005) {
            const push = playerRadius - d;
            x += (dx / d) * push;
            z += (dz / d) * push;
          } else {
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
      if (!pushed) break;
    }

    return { x, z };
  }

  function getGlbColliders() {
    return glbColliders.map(c => ({
      name: c.name,
      min: [
        Math.round(c.box.min.x * 1000) / 1000,
        Math.round(c.box.min.y * 1000) / 1000,
        Math.round(c.box.min.z * 1000) / 1000
      ],
      max: [
        Math.round(c.box.max.x * 1000) / 1000,
        Math.round(c.box.max.y * 1000) / 1000,
        Math.round(c.box.max.z * 1000) / 1000
      ]
    }));
  }

  function exportWorldLayout() {
    const round6 = v => {
      const r = Math.round(v * 1e6) / 1e6;
      return Object.is(r, -0) ? 0 : r;
    };
    const tmpPos = new THREE.Vector3();
    const worldPosOf = obj => {
      obj.updateWorldMatrix(true, false);
      obj.getWorldPosition(tmpPos);
      return [round6(tmpPos.x), round6(tmpPos.y), round6(tmpPos.z)];
    };

    const lamps = lampRecords.map(l => ({
      id: l.id,
      index: l.index,
      position: worldPosOf(l.group),
      rotationY: round6(l.group.rotation.y),
      height: l.height,
      postHeight: l.postHeight,
      lanternY: l.lanternY,
      baseRadius: l.baseRadius,
      hasPointLight: l.hasPointLight
    }));

    const trees = treeRecords.map(t => ({
      id: t.id,
      position: worldPosOf(t.group),
      trunkHeight: t.trunkHeight,
      canopyRadius: t.canopyRadius,
      paletteIndex: t.paletteIndex
    }));

    const skyline = skylineRecords.map(s => ({
      id: s.id,
      position: worldPosOf(s.group),
      size: s.size.map(round6),
      roofHeight: s.roofHeight
    }));

    const pews = pewRecords.map(p => ({
      id: p.id,
      row: p.row,
      side: p.side,
      position: worldPosOf(p.mesh),
      halfExtents: p.halfExtents.map(round6)
    }));

    const candelabra = candelabraRecords.map(c => ({
      id: c.id,
      index: c.index,
      side: c.side,
      position: worldPosOf(c.mesh),
      halfExtents: c.halfExtents.map(round6)
    }));

    const waypoints = waypointMeshes.map(wm => ({
      id: wm.wp.id,
      name: wm.wp.name,
      region: wm.wp.region,
      position: worldPosOf(wm.group)
    }));

    const chests = chestObjects.map(ch => ({
      id: ch.def.id,
      position: worldPosOf(ch.group),
      gems: ch.def.gems,
      coins: ch.def.coins
    }));

    const terrainSamples = [];
    for (let x = -60; x <= 60; x += 6) {
      for (let z = -64; z <= 88; z += 6) {
        terrainSamples.push({
          x,
          z,
          terrainY: round6(getTerrainHeight(x, z, 'notre_dame')),
          walkableY: round6(getWalkableFloorY(x, z, 'notre_dame'))
        });
      }
    }

    return {
      schemaVersion: 1,
      unit: 'meter',
      upAxis: '+Y',
      referenceCharacterHeightMeters: 1.65,
      lamps,
      trees,
      skyline,
      bridge: {
        zStart: 44,
        zEnd: 76,
        width: 8.4,
        deckWidth: 8.9,
        archCentersZ: [50.5, 60.0, 69.5],
        archRadii: [1.0, 1.6, 1.0],
        pierZs: [52.5, 67.5],
        archProfileFormula: 'sin(((z-44)/32)*PI)*1.65'
      },
      seine: {
        zMin: 46.0,
        zMax: 73.0,
        waterY: round6(seineMesh.position.y),
        northQuayZ: 45.2,
        southQuayZ: 73.2,
        quayWallZs: [46.2, 72.8],
        xMin: -95,
        xMax: 95
      },
      plinth: {
        y: 0.36,
        naveBounds: { minX: -13.8, maxX: 13.8, minZ: -46.8, maxZ: 8.6 },
        transeptBounds: { minX: -21.6, maxX: 21.6, minZ: -26.2, maxZ: -13.8 },
        entryRamp: { minX: -13.8, maxX: 13.8, zStart: 8.6, zEnd: 10.8, yStart: 0.36, yEnd: 0.0 },
        pointZero: {
          position: worldPosOf(pzMesh),
          radius: 3.4
        }
      },
      pews,
      candelabra,
      waypoints,
      chests,
      terrainSamples
    };
  }

  return {
    root: worldRoot,
    setActive,
    obstacles,
    lampLights,
    windowMat,
    cathedralGlassMats,
    cloudMat,
    cloudUniforms,
    oceanMat: seineMat,
    oceanUniforms: seineUniforms,
    waypointMeshes,
    chestObjects,
    destructible,
    updateWorld,
    hideProceduralById,
    reapplyHiddenProcedurals,
    attachCathedralGlb,
    attachCathedralFragmentsGlb,
    enhanceCathedralLimestoneMaterial,
    registerGlbCollider,
    resolveGlbCollisions,
    getGlbColliders,
    exportWorldLayout
  };
}
