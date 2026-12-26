// Stage 3 World Builder — Shinkai x Genshin Coastal Anime Open World:
// - Seamless procedural textured multi-biome terrain + plaza stone curbs
// - Custom GLSL coastal ocean shader with depth gradient, shoreline foam & specular glitter
// - Japanese Machiya town houses (gable tiled roofs, lattice windows, noren, hanging lanterns, benches)
// - Sculpted tiered Sakura Fountain with ripple shader & continuous parabolic water spray particles
// - Stone-stepped North Shrine approach with stone lanterns (Tōrō), curved Myojin Torii, shrine veranda, shide & Ema rack
// - Plank-textured Pier with catenary rope railings & tip lantern + sweeping-beam East Cape Lighthouse
// - Timber-canvas Windmill & Celestial Star-Rune Ancient Ruins
// - Branching anime Sakura trees, 2400+ instanced wind-swaying grass & flower meadow, 300 3D tumbling petals & Shinkai clouds

import * as THREE from 'three';
import {
  CHEST_DEFS,
  SAKURA_SPOTS,
  WAYPOINTS,
  getTerrainHeight
} from './config.js';
import { gameState } from './state.js';
import {
  createGlowSpriteTexture,
  createGrassTexture,
  createPlazaTileTexture,
  createRoofTileTexture,
  createRuinsRuneTexture,
  createSandTexture,
  createWoodPlankTexture
} from './world-textures.js';
import {
  createAnimeCloudMaterial,
  createFountainWaterMaterial,
  createOceanMaterial,
  createTerrainMaterial,
  injectWindSway
} from './world-shaders.js';

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

// Deterministic RNG for consistent meadow placement & tree variety
function createSeededRand(seedInit) {
  let s = seedInit >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export function createWorld(scene) {
  const worldRoot = new THREE.Group();
  worldRoot.name = 'sakura_town_world';
  scene.add(worldRoot);

  const obstacles = []; // { x, z, r }
  const lampLights = [];
  const windTimeUniform = { value: 0 };

  let windmillBlades = null;
  let lighthouseBeamPivot = null;
  let lighthouseBeam = null;

  // Shared procedural textures & materials
  const plazaTex = createPlazaTileTexture();
  const grassTex = createGrassTexture();
  const sandTex = createSandTexture();
  const woodPlankTex = createWoodPlankTexture();
  const glowSpriteTex = createGlowSpriteTexture();
  const ruinsRuneTex = createRuinsRuneTexture();

  const windowMat = new THREE.MeshStandardMaterial({
    color: 0x9ec4dc,
    emissive: 0xffb85c,
    emissiveIntensity: 0.08,
    roughness: 0.25,
    metalness: 0.08
  });

  const sharedStoneMat = new THREE.MeshStandardMaterial({ color: 0xd8dde3, roughness: 0.86, metalness: 0.02 });
  const sharedDarkStoneMat = new THREE.MeshStandardMaterial({ color: 0x7b8594, roughness: 0.90, metalness: 0.03 });
  const sharedMossStoneMat = new THREE.MeshStandardMaterial({ color: 0x809488, roughness: 0.92, metalness: 0.02 });
  const sharedCedarMat = new THREE.MeshStandardMaterial({ color: 0x6f472e, roughness: 0.88 });
  const sharedDarkWoodMat = new THREE.MeshStandardMaterial({ color: 0x4b2f1f, roughness: 0.90 });
  const sharedWarmWoodMat = new THREE.MeshStandardMaterial({ color: 0x9e6c45, roughness: 0.86 });
  const sharedPlankMat = new THREE.MeshStandardMaterial({ map: woodPlankTex, roughness: 0.88 });
  const sharedVermilionMat = new THREE.MeshStandardMaterial({ color: 0xd62845, roughness: 0.72, metalness: 0.04 });
  const sharedGoldMat = new THREE.MeshStandardMaterial({ color: 0xedc868, roughness: 0.32, metalness: 0.72 });
  const sharedPlasterMat = new THREE.MeshStandardMaterial({ color: 0xf0e7db, roughness: 0.90 });

  // ===========================================================================
  // 1. SHINKAI TWO-TONE SOFT CUMULUS CLOUDS
  // ===========================================================================
  const clouds = [];
  const { mat: cloudMat, uniforms: cloudUniforms } = createAnimeCloudMaterial();
  const puffGeo = new THREE.SphereGeometry(1, 14, 10);
  const cloudRand = createSeededRand(2026);

  for (let i = 0; i < 18; i++) {
    const g = new THREE.Group();
    const puffDefs = [
      [0, 1.4, 0, 5.8, 3.8, 4.6],
      [-5.2, 0.2, 0.8, 4.4, 2.7, 3.8],
      [5.4, 0.4, -0.6, 4.7, 2.9, 3.9],
      [-2.2, 2.5, -0.5, 4.0, 2.8, 3.4],
      [2.6, 2.0, 1.0, 3.7, 2.5, 3.2],
      [-8.5, -0.4, 0.2, 3.0, 1.7, 2.6],
      [8.8, -0.3, -0.2, 3.2, 1.8, 2.6]
    ];
    for (const [px, py, pz, sx, sy, sz] of puffDefs) {
      const m = new THREE.Mesh(puffGeo, cloudMat);
      m.position.set(px, py, pz);
      m.scale.set(sx, sy, sz);
      g.add(m);
    }
    const sc = 0.85 + cloudRand() * 0.65;
    g.scale.setScalar(sc);
    g.position.set((cloudRand() - 0.5) * 320, 54 + cloudRand() * 28, (cloudRand() - 0.5) * 300);
    g.rotation.y = (cloudRand() - 0.5) * 0.8;
    worldRoot.add(g);
    clouds.push({ group: g, speed: 0.9 + (i % 4) * 0.35 });
  }

  // ===========================================================================
  // 2. MULTI-LAYER SMOOTH-BLENDED TERRAIN + PLAZA CURBS
  // ===========================================================================
  const terrainSize = 240;
  const terrainSegs = 128;
  const groundGeo = new THREE.PlaneGeometry(terrainSize, terrainSize, terrainSegs, terrainSegs);
  groundGeo.rotateX(-Math.PI / 2);

  const posAttr = groundGeo.attributes.position;
  const blendWeights = new Float32Array(posAttr.count * 4);

  for (let i = 0; i < posAttr.count; i++) {
    const vx = posAttr.getX(i);
    const vz = posAttr.getZ(i);
    const vy = getTerrainHeight(vx, vz);
    posAttr.setY(i, vy);

    const dPlaza = Math.hypot(vx, vz);

    // Smooth feathered biome weights (eliminates blocky vertex-color transitions)
    const plazaW = 1.0 - smoothstep(18.0, 21.2, dPlaza);
    const northSouthRoad = (1.0 - smoothstep(3.2, 5.1, Math.abs(vx))) * smoothstep(-68, -62, vz) * (1.0 - smoothstep(39, 44, vz));
    const eastWestRoad = (1.0 - smoothstep(3.0, 4.9, Math.abs(vz))) * smoothstep(-62, -56, vx) * (1.0 - smoothstep(52, 58, vx));
    const roadW = Math.min(1.0, Math.max(northSouthRoad, eastWestRoad));
    const sandW = smoothstep(37.5, 43.0, vz);
    const autumnW = smoothstep(3.2, 11.5, vy) * (1.0 - smoothstep(-10, 5, vz));

    blendWeights[i * 4 + 0] = plazaW;
    blendWeights[i * 4 + 1] = roadW;
    blendWeights[i * 4 + 2] = sandW;
    blendWeights[i * 4 + 3] = autumnW;
  }

  groundGeo.setAttribute('aBlend', new THREE.BufferAttribute(blendWeights, 4));
  groundGeo.computeVertexNormals();

  const groundMat = createTerrainMaterial(plazaTex, grassTex, sandTex);
  const groundMesh = new THREE.Mesh(groundGeo, groundMat);
  groundMesh.receiveShadow = true;
  worldRoot.add(groundMesh);

  // Low Decorative Stone Curbs ringing Sakura Plaza (leaving wide openings at 4 cardinal avenues)
  (function buildPlazaCurbs() {
    const curbRadius = 19.8;
    const curbSegs = 48;
    const curbGeo = new THREE.BoxGeometry(2.35, 0.24, 0.56);
    const curbMat = new THREE.MeshStandardMaterial({ color: 0xc8beb2, roughness: 0.88 });
    const dummy = new THREE.Object3D();
    const matrices = [];

    for (let i = 0; i < curbSegs; i++) {
      const ang = (i / curbSegs) * Math.PI * 2;
      const cx = Math.sin(ang) * curbRadius;
      const cz = Math.cos(ang) * curbRadius;
      // Leave generous openings for N/S/E/W roads
      if (Math.abs(cx) < 5.0 || Math.abs(cz) < 4.8) continue;
      const cy = getTerrainHeight(cx, cz);
      dummy.position.set(cx, cy + 0.08, cz);
      dummy.rotation.set(0, ang, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      matrices.push(dummy.matrix.clone());
    }

    const curbInst = new THREE.InstancedMesh(curbGeo, curbMat, matrices.length);
    curbInst.castShadow = true;
    curbInst.receiveShadow = true;
    matrices.forEach((m, idx) => curbInst.setMatrixAt(idx, m));
    curbInst.instanceMatrix.needsUpdate = true;
    worldRoot.add(curbInst);
  })();

  // ===========================================================================
  // 3. SHINKAI x GENSHIN COASTAL OCEAN SHADER
  // ===========================================================================
  const oceanWaterY = -0.82;
  const oceanGeo = new THREE.PlaneGeometry(540, 540, 112, 112);
  oceanGeo.rotateX(-Math.PI / 2);
  const oceanPos = oceanGeo.attributes.position;
  const waterDepths = new Float32Array(oceanPos.count);

  for (let i = 0; i < oceanPos.count; i++) {
    const ox = oceanPos.getX(i);
    const oz = oceanPos.getZ(i);
    // Estimate exact water depth vs island terrain (outside island bounds = deep open ocean)
    const inIsland = Math.abs(ox) < 118 && Math.abs(oz) < 118;
    const th = inIsland ? getTerrainHeight(ox, oz) : -4.8;
    waterDepths[i] = Math.max(0.0, oceanWaterY - th);
  }
  oceanGeo.setAttribute('aWaterDepth', new THREE.BufferAttribute(waterDepths, 1));

  const { mat: oceanMat, uniforms: oceanUniforms } = createOceanMaterial();
  const oceanMesh = new THREE.Mesh(oceanGeo, oceanMat);
  oceanMesh.position.y = oceanWaterY;
  oceanMesh.renderOrder = 2;
  worldRoot.add(oceanMesh);

  // ===========================================================================
  // 4. HELPERS: WARM LANTERN HALO REGISTRATION
  // ===========================================================================
  function registerLantern(parent, localPos, opts = {}) {
    const {
      radius = 0.24,
      haloSize = 2.6,
      withPointLight = false,
      lightDistance = 20,
      emissiveMult = 1.0,
      haloMult = 1.0,
      lightMult = 1.0,
      shape = 'sphere'
    } = opts;

    const bulbMat = new THREE.MeshStandardMaterial({
      color: 0xf7efe0,
      emissive: 0xffc663,
      emissiveIntensity: 0.0,
      roughness: 0.28
    });

    const bulbGeo = shape === 'cylinder'
      ? new THREE.CylinderGeometry(radius * 0.85, radius * 0.85, radius * 1.9, 10)
      : new THREE.SphereGeometry(radius, 10, 10);
    const bulb = new THREE.Mesh(bulbGeo, bulbMat);
    bulb.position.copy(localPos);
    parent.add(bulb);

    const haloMat = new THREE.SpriteMaterial({
      map: glowSpriteTex,
      color: 0xffcf7a,
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const haloSprite = new THREE.Sprite(haloMat);
    haloSprite.position.copy(localPos);
    haloSprite.scale.set(haloSize, haloSize, 1);
    haloSprite.visible = false;
    parent.add(haloSprite);

    let pointLight = null;
    if (withPointLight) {
      pointLight = new THREE.PointLight(0xffb454, 0, lightDistance, 1.5);
      pointLight.position.set(localPos.x, localPos.y - 0.15, localPos.z);
      pointLight.castShadow = false;
      parent.add(pointLight);
    }

    lampLights.push({ bulb, bulbMat, haloSprite, haloMat, pointLight, emissiveMult, haloMult, lightMult });
  }

  // ===========================================================================
  // 5. JAPANESE MACHIYA TOWN HOUSES (Double-pitched tile roofs, lattice windows, noren, lanterns, benches)
  // ===========================================================================
  function addTownHouse(x, z, rotY, roofHex, norenColor, withBench = false) {
    const y = getTerrainHeight(x, z);
    const g = new THREE.Group();

    const roofTex = createRoofTileTexture(roofHex);
    const roofMat = new THREE.MeshStandardMaterial({ map: roofTex, roughness: 0.78, metalness: 0.06 });

    // Stone foundation plinth
    const plinth = new THREE.Mesh(new THREE.BoxGeometry(7.6, 0.45, 6.4), sharedDarkStoneMat);
    plinth.position.y = 0.225;
    plinth.receiveShadow = true;
    g.add(plinth);

    // Lower dark cedar wainscot + upper warm plaster wall
    const lowerWall = new THREE.Mesh(new THREE.BoxGeometry(7.24, 1.45, 6.04), sharedDarkWoodMat);
    lowerWall.position.y = 1.12;
    lowerWall.castShadow = true;
    lowerWall.receiveShadow = true;
    g.add(lowerWall);

    const upperWall = new THREE.Mesh(new THREE.BoxGeometry(7.2, 3.1, 6.0), sharedPlasterMat);
    upperWall.position.y = 3.35;
    upperWall.castShadow = true;
    upperWall.receiveShadow = true;
    g.add(upperWall);

    // Exposed vertical cedar corner & facade beams
    [-3.58, -1.8, 1.8, 3.58].forEach(bx => {
      [-3.0, 3.0].forEach(bz => {
        if (Math.abs(bx) < 3.0 && bz < 0) return;
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.18, 4.5, 0.18), sharedCedarMat);
        post.position.set(bx, 2.65, bz);
        post.castShadow = true;
        g.add(post);
      });
    });

    // Horizontal timber tie beam & eave fascia
    const fascia = new THREE.Mesh(new THREE.BoxGeometry(7.6, 0.22, 6.4), sharedCedarMat);
    fascia.position.y = 4.82;
    g.add(fascia);

    // Classic Japanese Kirizuma Double-Pitched Gable Roof (left & right slopes + gable triangles + ridge)
    const slopeGeo = new THREE.BoxGeometry(8.5, 0.22, 4.55);
    const frontSlope = new THREE.Mesh(slopeGeo, roofMat);
    frontSlope.position.set(0, 5.72, 1.85);
    frontSlope.rotation.x = 0.46;
    frontSlope.castShadow = true;
    frontSlope.receiveShadow = true;
    g.add(frontSlope);

    const backSlope = new THREE.Mesh(slopeGeo, roofMat);
    backSlope.position.set(0, 5.72, -1.85);
    backSlope.rotation.x = -0.46;
    backSlope.castShadow = true;
    backSlope.receiveShadow = true;
    g.add(backSlope);

    // Gable triangular walls (left & right X ends)
    const gableShape = new THREE.Shape();
    gableShape.moveTo(-3.0, 0);
    gableShape.lineTo(3.0, 0);
    gableShape.lineTo(0, 1.82);
    gableShape.closePath();
    const gableGeo = new THREE.ExtrudeGeometry(gableShape, { depth: 7.12, bevelEnabled: false });
    gableGeo.rotateY(Math.PI / 2);
    gableGeo.translate(-3.56, 4.85, 0);
    const gableMesh = new THREE.Mesh(gableGeo, sharedPlasterMat);
    gableMesh.castShadow = true;
    g.add(gableMesh);

    // Ridge beam (棟) with subtle upward end ornaments
    const ridge = new THREE.Mesh(new THREE.BoxGeometry(8.7, 0.34, 0.42), sharedDarkWoodMat);
    ridge.position.y = 6.72;
    ridge.castShadow = true;
    g.add(ridge);

    // Lower storefront porch eave (庇)
    const porchRoof = new THREE.Mesh(new THREE.BoxGeometry(7.6, 0.16, 1.8), roofMat);
    porchRoof.position.set(0, 3.12, 3.62);
    porchRoof.rotation.x = 0.24;
    porchRoof.castShadow = true;
    g.add(porchRoof);

    // Exposed wooden eave rafters under porch
    for (let rx = -3.2; rx <= 3.2; rx += 0.8) {
      const rafter = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.08, 1.75), sharedWarmWoodMat);
      rafter.position.set(rx, 3.0, 3.58);
      rafter.rotation.x = 0.24;
      g.add(rafter);
    }

    // Storefront Shoji Lattice Window (left) & Upper Floor Window
    function addLatticeWindow(wx, wy, wz, w, h) {
      const pane = new THREE.Mesh(new THREE.PlaneGeometry(w, h), windowMat);
      pane.position.set(wx, wy, wz);
      g.add(pane);

      // Outer wooden frame
      const fThick = 0.09;
      const topB = new THREE.Mesh(new THREE.BoxGeometry(w + fThick, fThick, 0.1), sharedCedarMat);
      topB.position.set(wx, wy + h / 2, wz + 0.02);
      const botB = topB.clone();
      botB.position.y = wy - h / 2;
      const lB = new THREE.Mesh(new THREE.BoxGeometry(fThick, h + fThick, 0.1), sharedCedarMat);
      lB.position.set(wx - w / 2, wy, wz + 0.02);
      const rB = lB.clone();
      rB.position.x = wx + w / 2;
      g.add(topB, botB, lB, rB);

      // Shoji lattice grid bars
      const cols = Math.max(2, Math.round(w / 0.55));
      for (let c = 1; c < cols; c++) {
        const bar = new THREE.Mesh(new THREE.BoxGeometry(0.04, h, 0.05), sharedCedarMat);
        bar.position.set(wx - w / 2 + (c / cols) * w, wy, wz + 0.02);
        g.add(bar);
      }
      const hBar = new THREE.Mesh(new THREE.BoxGeometry(w, 0.04, 0.05), sharedCedarMat);
      hBar.position.set(wx, wy, wz + 0.02);
      g.add(hBar);
    }

    addLatticeWindow(-1.55, 1.65, 3.04, 2.35, 1.38);
    addLatticeWindow(0.0, 3.92, 3.04, 2.8, 0.92);

    // Traditional Shop Doorway + 4-Panel Fabric Noren (のれん)
    const doorPane = new THREE.Mesh(new THREE.PlaneGeometry(1.7, 2.15), windowMat);
    doorPane.position.set(1.55, 1.52, 3.04);
    g.add(doorPane);

    const norenPole = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 2.15, 6), sharedWarmWoodMat);
    norenPole.rotation.z = Math.PI / 2;
    norenPole.position.set(1.55, 2.68, 3.22);
    g.add(norenPole);

    const norenMat = new THREE.MeshStandardMaterial({ color: norenColor, roughness: 0.9, side: THREE.DoubleSide });
    for (let n = 0; n < 4; n++) {
      const cloth = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.72), norenMat);
      cloth.position.set(0.86 + n * 0.46, 2.32, 3.24);
      cloth.rotation.x = -0.06;
      g.add(cloth);
    }

    // Hanging Wafu Paper Lanterns under porch eaves
    [-2.85, 2.85].forEach(lx => {
      const cord = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.36, 5), sharedDarkWoodMat);
      cord.position.set(lx, 2.74, 4.18);
      g.add(cord);
      const capTop = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.05, 8), sharedDarkWoodMat);
      capTop.position.set(lx, 2.58, 4.18);
      const capBot = capTop.clone();
      capBot.position.y = 2.18;
      g.add(capTop, capBot);

      registerLantern(g, new THREE.Vector3(lx, 2.38, 4.18), {
        radius: 0.20,
        haloSize: 2.1,
        shape: 'cylinder',
        emissiveMult: 0.85,
        haloMult: 0.72
      });
    });

    // Porch Flower Box with Blooming Flowers
    const planter = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.36, 0.48), sharedWarmWoodMat);
    planter.position.set(-1.55, 0.62, 3.45);
    planter.castShadow = true;
    g.add(planter);

    const bushMat = new THREE.MeshStandardMaterial({ color: 0x4ca65f, roughness: 0.9 });
    const bloomCols = [0xff8fbd, 0xfff3b0, 0x7dd3fc];
    for (let f = 0; f < 5; f++) {
      const bx = -2.35 + f * 0.4;
      const bush = new THREE.Mesh(new THREE.DodecahedronGeometry(0.22, 0), bushMat);
      bush.position.set(bx, 0.88, 3.45);
      g.add(bush);
      const fl = new THREE.Mesh(
        new THREE.SphereGeometry(0.08, 6, 6),
        new THREE.MeshStandardMaterial({ color: bloomCols[f % 3], roughness: 0.7 })
      );
      fl.position.set(bx + 0.05, 1.05, 3.52);
      g.add(fl);
    }

    // Optional Wooden Street Bench outside storefront
    if (withBench) {
      const bench = new THREE.Group();
      const seat = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.1, 0.62), sharedWarmWoodMat);
      seat.position.y = 0.52;
      seat.castShadow = true;
      const back = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.42, 0.08), sharedWarmWoodMat);
      back.position.set(0, 0.82, -0.26);
      back.rotation.x = -0.15;
      bench.add(seat, back);
      [-0.85, 0.85].forEach(lx => {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.52, 0.52), sharedDarkWoodMat);
        leg.position.set(lx, 0.26, 0);
        bench.add(leg);
      });
      bench.position.set(-1.55, 0, 4.35);
      g.add(bench);
    }

    g.position.set(x, y, z);
    g.rotation.y = rotY;
    worldRoot.add(g);
    obstacles.push({ x, z, r: 4.3 });
  }

  // ===========================================================================
  // 6. CENTER SCULPTED TIERED SAKURA FOUNTAIN + DYNAMIC WATER SPRAY PARTICLES
  // ===========================================================================
  const { mat: fountainWaterMat, uniforms: fountainWaterUniforms } = createFountainWaterMaterial();
  const sprayCount = 72;
  const sprayGeo = new THREE.SphereGeometry(0.046, 6, 6);
  const sprayMat = new THREE.MeshStandardMaterial({
    color: 0xeaf9ff,
    emissive: 0x7dd3fc,
    emissiveIntensity: 0.72,
    transparent: true,
    opacity: 0.80,
    roughness: 0.12
  });
  const sprayMesh = new THREE.InstancedMesh(sprayGeo, sprayMat, sprayCount);
  const spraySeeds = [];
  const sprayDummy = new THREE.Object3D();

  (function buildFountain() {
    const g = new THREE.Group();
    const stoneClean = new THREE.MeshStandardMaterial({ color: 0xe8ecf1, roughness: 0.78, metalness: 0.02 });
    const stoneTrim = new THREE.MeshStandardMaterial({ color: 0xd5dce6, roughness: 0.84 });

    // Lower octagonal stepped plinth + rimmed basin wall
    const stepBase = new THREE.Mesh(new THREE.CylinderGeometry(4.35, 4.6, 0.28, 8), stoneTrim);
    stepBase.position.y = 0.14;
    stepBase.receiveShadow = true;
    g.add(stepBase);

    const outerBasin = new THREE.Mesh(new THREE.CylinderGeometry(3.85, 4.05, 0.72, 8), stoneClean);
    outerBasin.position.y = 0.62;
    outerBasin.castShadow = true;
    outerBasin.receiveShadow = true;
    g.add(outerBasin);

    // Molded coping rim ring around basin top
    const coping = new THREE.Mesh(new THREE.TorusGeometry(3.72, 0.19, 8, 8), stoneClean);
    coping.rotation.x = Math.PI / 2;
    coping.rotation.z = Math.PI / 8;
    coping.position.y = 0.96;
    coping.castShadow = true;
    g.add(coping);

    // Animated lower ripple water surface (sits cleanly above outerBasin top 0.98 inside coping rim)
    const lowerWater = new THREE.Mesh(new THREE.CircleGeometry(3.56, 24), fountainWaterMat);
    lowerWater.rotation.x = -Math.PI / 2;
    lowerWater.position.y = 1.01;
    g.add(lowerWater);

    // Central fluted stone pedestal
    const pedBase = new THREE.Mesh(new THREE.CylinderGeometry(0.85, 1.15, 0.55, 12), stoneTrim);
    pedBase.position.y = 1.12;
    g.add(pedBase);

    const pedCol = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.58, 1.35, 12), stoneClean);
    pedCol.position.y = 1.92;
    pedCol.castShadow = true;
    g.add(pedCol);

    // Mid scalloped lotus bowl
    const midBowl = new THREE.Mesh(new THREE.CylinderGeometry(1.75, 0.65, 0.48, 12), stoneClean);
    midBowl.position.y = 2.52;
    midBowl.castShadow = true;
    g.add(midBowl);

    const midWater = new THREE.Mesh(new THREE.CircleGeometry(1.56, 20), fountainWaterMat);
    midWater.rotation.x = -Math.PI / 2;
    midWater.position.y = 2.77;
    g.add(midWater);

    // Upper finial spire & sakura bud top
    const upperCol = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.34, 0.82, 10), stoneClean);
    upperCol.position.y = 3.16;
    upperCol.castShadow = true;
    g.add(upperCol);

    const upperBowl = new THREE.Mesh(new THREE.CylinderGeometry(0.75, 0.28, 0.28, 10), stoneClean);
    upperBowl.position.y = 3.60;
    g.add(upperBowl);

    const finial = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.28, 1),
      new THREE.MeshStandardMaterial({ color: 0xffcce2, emissive: 0xff85b8, emissiveIntensity: 0.32, roughness: 0.4 })
    );
    finial.scale.set(0.85, 1.35, 0.85);
    finial.position.y = 3.96;
    g.add(finial);

    // Initialize spray droplet arcs
    const r = createSeededRand(777);
    for (let i = 0; i < sprayCount; i++) {
      const isHighJet = i < 28;
      spraySeeds.push({
        angle: (i / (isHighJet ? 28 : 44)) * Math.PI * 2 + r() * 0.4,
        phase: r(),
        speed: isHighJet ? (0.72 + r() * 0.25) : (0.58 + r() * 0.24),
        startY: isHighJet ? 3.92 : 2.75,
        peakH: isHighJet ? (1.25 + r() * 0.45) : (0.55 + r() * 0.35),
        radiusMax: isHighJet ? (1.45 + r() * 0.4) : (2.65 + r() * 0.55),
        startR: isHighJet ? 0.12 : 1.35
      });
    }
    g.add(sprayMesh);

    worldRoot.add(g);
    obstacles.push({ x: 0, z: 0, r: 4.4 });
  })();

  // ===========================================================================
  // 7. STREET LAMPS & JAPANESE STONE LANTERNS (Tōrō)
  // ===========================================================================
  function addStreetLamp(x, z, withPointLight = false) {
    const y = getTerrainHeight(x, z);
    const g = new THREE.Group();

    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.32, 0.55, 8), sharedDarkStoneMat);
    base.position.y = 0.275;
    g.add(base);

    const pole = new THREE.Mesh(
      new THREE.CylinderGeometry(0.08, 0.12, 4.1, 8),
      new THREE.MeshStandardMaterial({ color: 0x2c3648, roughness: 0.55, metalness: 0.35 })
    );
    pole.position.y = 2.45;
    pole.castShadow = true;
    g.add(pole);

    // Wafu pagoda lantern hood
    const hood = new THREE.Mesh(new THREE.ConeGeometry(0.54, 0.34, 6), new THREE.MeshStandardMaterial({ color: 0x263142, roughness: 0.6 }));
    hood.position.y = 4.86;
    g.add(hood);

    registerLantern(g, new THREE.Vector3(0, 4.52, 0), {
      radius: 0.26,
      haloSize: 3.4,
      withPointLight,
      lightDistance: 23,
      shape: 'cylinder'
    });

    g.position.set(x, y, z);
    worldRoot.add(g);
  }

  function addStoneLantern(x, z) {
    const y = getTerrainHeight(x, z);
    const g = new THREE.Group();
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.46, 0.28, 6), sharedStoneMat);
    base.position.y = 0.14;
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.22, 1.05, 6), sharedStoneMat);
    shaft.position.y = 0.80;
    shaft.castShadow = true;
    const platform = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.26, 0.22, 6), sharedStoneMat);
    platform.position.y = 1.42;
    const roof = new THREE.Mesh(new THREE.ConeGeometry(0.62, 0.38, 6), sharedDarkStoneMat);
    roof.position.y = 2.08;
    roof.castShadow = true;
    const knob = new THREE.Mesh(new THREE.SphereGeometry(0.1, 6, 6), sharedDarkStoneMat);
    knob.position.y = 2.30;
    g.add(base, shaft, platform, roof, knob);

    registerLantern(g, new THREE.Vector3(0, 1.72, 0), {
      radius: 0.19,
      haloSize: 2.1,
      emissiveMult: 0.95,
      haloMult: 0.78,
      shape: 'cylinder'
    });

    g.position.set(x, y, z);
    worldRoot.add(g);
  }

  // ===========================================================================
  // 8. NORTH HILL: STONE STEPS, CURVED MYOJIN TORII & SHRINE WITH EMA RACK
  // ===========================================================================
  function addMyojinTorii(x, z, scale = 1.0) {
    const y = getTerrainHeight(x, z);
    const g = new THREE.Group();

    // Two tapered vermilion pillars with black granite base collars (亀腹)
    [-2.25, 2.25].forEach(px => {
      const baseStone = new THREE.Mesh(
        new THREE.CylinderGeometry(0.38 * scale, 0.46 * scale, 0.65 * scale, 10),
        sharedDarkStoneMat
      );
      baseStone.position.set(px * scale, 0.32 * scale, 0);
      g.add(baseStone);

      const p = new THREE.Mesh(
        new THREE.CylinderGeometry(0.26 * scale, 0.34 * scale, 5.45 * scale, 10),
        sharedVermilionMat
      );
      p.position.set(px * scale, 2.75 * scale, 0);
      p.rotation.z = px > 0 ? 0.03 : -0.03; // subtle traditional inward lean (転び)
      p.castShadow = true;
      p.receiveShadow = true;
      g.add(p);
    });

    // Lower penetrating tie-beam (貫) with wedged end tips
    const nuki = new THREE.Mesh(new THREE.BoxGeometry(6.0 * scale, 0.34 * scale, 0.42 * scale), sharedVermilionMat);
    nuki.position.y = 4.38 * scale;
    nuki.castShadow = true;
    g.add(nuki);

    // Central tablet plaque (額束)
    const gakuzuka = new THREE.Mesh(new THREE.BoxGeometry(0.75 * scale, 0.95 * scale, 0.24 * scale), sharedDarkWoodMat);
    gakuzuka.position.y = 4.92 * scale;
    g.add(gakuzuka);
    const plaqueGold = new THREE.Mesh(new THREE.BoxGeometry(0.56 * scale, 0.72 * scale, 0.27 * scale), sharedGoldMat);
    plaqueGold.position.y = 4.92 * scale;
    g.add(plaqueGold);

    // Signature Myojin Curved Upward Kasagi (微翘弧形笠木)
    const kasagiShape = new THREE.Shape();
    const hw = 3.7 * scale;
    kasagiShape.moveTo(-hw, 0.34 * scale);
    kasagiShape.quadraticCurveTo(0, -0.06 * scale, hw, 0.34 * scale);
    kasagiShape.lineTo(hw * 0.94, 0.02 * scale);
    kasagiShape.quadraticCurveTo(0, -0.34 * scale, -hw * 0.94, 0.02 * scale);
    kasagiShape.closePath();

    const kasagiGeo = new THREE.ExtrudeGeometry(kasagiShape, {
      depth: 0.72 * scale,
      bevelEnabled: true,
      bevelSize: 0.04 * scale,
      bevelThickness: 0.04 * scale,
      bevelSegments: 2
    });
    kasagiGeo.translate(0, 5.56 * scale, -0.36 * scale);
    const kasagi = new THREE.Mesh(kasagiGeo, new THREE.MeshStandardMaterial({ color: 0x1f2738, roughness: 0.75 }));
    kasagi.castShadow = true;
    g.add(kasagi);

    // Crimson under-lintel (島木) following the curve
    const shimaki = new THREE.Mesh(new THREE.BoxGeometry(6.2 * scale, 0.26 * scale, 0.54 * scale), sharedVermilionMat);
    shimaki.position.y = 5.30 * scale;
    g.add(shimaki);

    g.position.set(x, y, z);
    worldRoot.add(g);
  }

  (function buildShrineApproachAndHall() {
    // Stone staircase ascending from plaza edge (z = -22) up to shrine platform (z = -62)
    const stepGeo = new THREE.BoxGeometry(5.2, 0.24, 1.35);
    const stepMat = new THREE.MeshStandardMaterial({ color: 0xc8c2b8, roughness: 0.90 });
    const stepMatrices = [];
    const dummy = new THREE.Object3D();

    for (let sz = -22; sz >= -61; sz -= 1.45) {
      const sy = getTerrainHeight(0, sz);
      const syNext = getTerrainHeight(0, sz - 1.45);
      const pitch = Math.atan2(syNext - sy, 1.45);
      dummy.position.set(0, sy + 0.06, sz);
      dummy.rotation.set(-pitch * 0.65, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      stepMatrices.push(dummy.matrix.clone());
    }
    const stepInst = new THREE.InstancedMesh(stepGeo, stepMat, stepMatrices.length);
    stepInst.receiveShadow = true;
    stepMatrices.forEach((m, idx) => stepInst.setMatrixAt(idx, m));
    stepInst.instanceMatrix.needsUpdate = true;
    worldRoot.add(stepInst);

    // Two rows of Japanese Stone Lanterns (Tōrō) flanking the shrine steps
    [-25, -31, -39, -49, -58].forEach(lz => {
      addStoneLantern(-3.65, lz);
      addStoneLantern(3.65, lz);
    });

    // 3 Curved Myojin Torii Gates
    addMyojinTorii(0, -34, 1.0);
    addMyojinTorii(0, -44, 1.06);
    addMyojinTorii(0, -54, 1.14);

    // Hilltop Red-Maple Shrine Hall
    const sx = 0, sz = -70;
    const sy = getTerrainHeight(sx, sz);
    const g = new THREE.Group();
    const shrineRoofMat = new THREE.MeshStandardMaterial({
      map: createRoofTileTexture('#8b1a34'),
      roughness: 0.74,
      metalness: 0.08
    });

    // Raised wooden deck veranda (縁側) & front entry steps
    const stoneBase = new THREE.Mesh(new THREE.BoxGeometry(13.2, 1.0, 10.0), sharedDarkStoneMat);
    stoneBase.position.y = 0.5;
    stoneBase.receiveShadow = true;
    g.add(stoneBase);

    const veranda = new THREE.Mesh(new THREE.BoxGeometry(12.6, 0.36, 9.4), sharedPlankMat);
    veranda.position.y = 1.15;
    veranda.receiveShadow = true;
    g.add(veranda);

    for (let st = 0; st < 3; st++) {
      const stair = new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.28, 0.75), sharedCedarMat);
      stair.position.set(0, 0.24 + st * 0.34, 5.2 - st * 0.55);
      g.add(stair);
    }

    // Main Sanctuary Hall + Vermilion Gallery Columns
    const hall = new THREE.Mesh(new THREE.BoxGeometry(9.6, 4.4, 6.4), sharedPlasterMat);
    hall.position.y = 3.45;
    hall.castShadow = true;
    hall.receiveShadow = true;
    g.add(hall);

    [-4.6, -2.1, 2.1, 4.6].forEach(cx => {
      const col = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.24, 4.4, 10), sharedVermilionMat);
      col.position.set(cx, 3.45, 4.15);
      col.castShadow = true;
      g.add(col);
    });

    // Sweeping wide crimson double-pitched shrine roof + gold ridge caps
    const roofSlopeGeo = new THREE.BoxGeometry(13.8, 0.28, 6.3);
    const rFront = new THREE.Mesh(roofSlopeGeo, shrineRoofMat);
    rFront.position.set(0, 6.75, 2.35);
    rFront.rotation.x = 0.42;
    rFront.castShadow = true;
    g.add(rFront);

    const rBack = new THREE.Mesh(roofSlopeGeo, shrineRoofMat);
    rBack.position.set(0, 6.75, -2.35);
    rBack.rotation.x = -0.42;
    rBack.castShadow = true;
    g.add(rBack);

    const ridge = new THREE.Mesh(new THREE.BoxGeometry(14.2, 0.45, 0.58), sharedDarkWoodMat);
    ridge.position.y = 8.15;
    g.add(ridge);

    [-6.9, 6.9].forEach(gx => {
      const cap = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.55, 0.65), sharedGoldMat);
      cap.position.set(gx, 8.22, 0);
      g.add(cap);
    });

    // Braided Shimenawa Rope + Hanging White Paper Shide (白纸垂)
    const ropeMat = new THREE.MeshStandardMaterial({ color: 0xdec895, roughness: 0.95 });
    const shimenawa = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 4.4, 10), ropeMat);
    shimenawa.rotation.z = Math.PI / 2;
    shimenawa.position.set(0, 4.95, 4.25);
    g.add(shimenawa);

    const shideMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.85, side: THREE.DoubleSide });
    [-1.4, -0.5, 0.5, 1.4].forEach(sxOff => {
      const sTop = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 0.34), shideMat);
      sTop.position.set(sxOff, 4.65, 4.28);
      sTop.rotation.z = 0.22;
      const sBot = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 0.32), shideMat);
      sBot.position.set(sxOff + 0.08, 4.38, 4.28);
      sBot.rotation.z = -0.22;
      g.add(sTop, sBot);
    });

    // Offering Box (賽銭箱) & Hanging Bell Rope (鈴緒)
    const saisen = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.92, 0.95), sharedCedarMat);
    saisen.position.set(0, 1.75, 3.85);
    saisen.castShadow = true;
    g.add(saisen);

    const bell = new THREE.Mesh(new THREE.SphereGeometry(0.24, 10, 10), sharedGoldMat);
    bell.position.set(0, 4.55, 3.88);
    const suzuo = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 2.2, 8), sharedVermilionMat);
    suzuo.position.set(0, 3.45, 3.88);
    g.add(bell, suzuo);

    // Side Ema Wooden Prayer Plaque Rack (祈愿绘马架)
    const emaRack = new THREE.Group();
    [-1.1, 1.1].forEach(ex => {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.12, 2.1, 0.12), sharedCedarMat);
      post.position.set(ex, 1.05, 0);
      emaRack.add(post);
    });
    const emaRoof = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.12, 0.72), sharedDarkWoodMat);
    emaRoof.position.set(0, 2.12, 0);
    emaRack.add(emaRoof);
    const emaCols = [0xfde68a, 0xffd1e6, 0xbae6fd, 0xfed7aa];
    for (let row = 0; row < 2; row++) {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.05, 0.05), sharedCedarMat);
      bar.position.set(0, 1.55 - row * 0.42, 0);
      emaRack.add(bar);
      for (let col = 0; col < 7; col++) {
        const plaque = new THREE.Mesh(
          new THREE.BoxGeometry(0.22, 0.16, 0.03),
          new THREE.MeshStandardMaterial({ color: emaCols[(row * 7 + col) % 4], roughness: 0.8 })
        );
        plaque.position.set(-0.9 + col * 0.3, 1.40 - row * 0.42, 0.03);
        plaque.rotation.z = ((col % 3) - 1) * 0.08;
        emaRack.add(plaque);
      }
    }
    emaRack.position.set(7.6, 0, 3.2);
    emaRack.rotation.y = -0.35;
    g.add(emaRack);

    g.position.set(sx, sy, sz);
    worldRoot.add(g);
    obstacles.push({ x: sx, z: sz, r: 5.8 });
  })();

  // ===========================================================================
  // 9. SEASIDE WOODEN PIER (Planks, Catenary Rope Railings, Tip Lantern) & LIGHTHOUSE
  // ===========================================================================
  (function buildPier() {
    const g = new THREE.Group();
    const pier = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.46, 28), sharedPlankMat);
    pier.position.set(0, 0.47, 62);
    pier.castShadow = true;
    pier.receiveShadow = true;
    g.add(pier);

    const ropeMat = new THREE.MeshStandardMaterial({ color: 0xd8c298, roughness: 0.95 });
    const postZs = [49, 54, 59, 64, 69, 74];

    for (let idx = 0; idx < postZs.length; idx++) {
      const pz = postZs[idx];
      [-2.58, 2.58].forEach(px => {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.18, 3.2, 8), sharedCedarMat);
        post.position.set(px, 0.15, pz);
        post.castShadow = true;
        g.add(post);

        const cap = new THREE.Mesh(new THREE.SphereGeometry(0.16, 8, 8), sharedDarkWoodMat);
        cap.position.set(px, 1.78, pz);
        g.add(cap);

        // Draped catenary rope segment connecting to next post
        if (idx < postZs.length - 1) {
          const nz = postZs[idx + 1];
          const midZ = (pz + nz) * 0.5;
          const curve = new THREE.QuadraticBezierCurve3(
            new THREE.Vector3(px, 1.52, pz),
            new THREE.Vector3(px, 1.18, midZ),
            new THREE.Vector3(px, 1.52, nz)
          );
          const ropeGeo = new THREE.TubeGeometry(curve, 8, 0.036, 6, false);
          g.add(new THREE.Mesh(ropeGeo, ropeMat));
        }
      });
    }

    // Pier-tip Hanging Sea-Breeze Lantern Post
    const lampPost = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 3.6, 8), sharedCedarMat);
    lampPost.position.set(2.4, 2.45, 75.2);
    const lampArm = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.09, 0.09), sharedCedarMat);
    lampArm.position.set(1.9, 4.15, 75.2);
    g.add(lampPost, lampArm);

    registerLantern(g, new THREE.Vector3(1.45, 3.82, 75.2), {
      radius: 0.22,
      haloSize: 2.8,
      withPointLight: true,
      lightDistance: 16,
      lightMult: 0.65,
      shape: 'cylinder'
    });

    worldRoot.add(g);

    // Coastal Beach Parasols + Lounge Chairs
    [[-18, 47, 0xf47db0], [19, 46, 0x38b4ec], [32, 49, 0xedb428]].forEach(([px, pz, col]) => {
      const py = getTerrainHeight(px, pz);
      const pg = new THREE.Group();
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 2.8, 8), sharedStoneMat);
      pole.position.y = 1.4;
      pole.castShadow = true;
      const top = new THREE.Mesh(
        new THREE.ConeGeometry(2.15, 0.88, 10),
        new THREE.MeshStandardMaterial({ color: col, roughness: 0.85 })
      );
      top.position.y = 2.82;
      top.castShadow = true;
      pg.add(pole, top);

      // Wooden beach lounger beside parasol
      const chair = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.14, 1.85), sharedWarmWoodMat);
      chair.position.set(1.35, 0.26, 0.2);
      chair.rotation.x = -0.15;
      pg.add(chair);

      pg.position.set(px, py, pz);
      worldRoot.add(pg);
    });
  })();

  // East Cape Lighthouse with Observation Balcony & Sweeping Translucent Beam
  const lighthouseLampMat = new THREE.MeshStandardMaterial({
    color: 0xfff3c4,
    emissive: 0xffd566,
    emissiveIntensity: 0.65,
    roughness: 0.2
  });
  const lighthouseBeamMat = new THREE.MeshBasicMaterial({
    color: 0xffe49e,
    transparent: true,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    depthWrite: false
  });

  (function buildLighthouse() {
    const lx = 66, lz = 36;
    const ly = getTerrainHeight(lx, lz);
    const g = new THREE.Group();

    const base = new THREE.Mesh(new THREE.CylinderGeometry(3.1, 3.5, 1.2, 12), sharedDarkStoneMat);
    base.position.y = 0.6;
    g.add(base);

    const tower = new THREE.Mesh(
      new THREE.CylinderGeometry(1.75, 2.85, 13.5, 14),
      new THREE.MeshStandardMaterial({ color: 0xedf0f4, roughness: 0.82 })
    );
    tower.position.y = 7.4;
    tower.castShadow = true;
    tower.receiveShadow = true;
    g.add(tower);

    [4.6, 9.6].forEach(sy => {
      const rAt = h => 2.85 - ((h - 0.65) / 13.5) * 1.1;
      const stripe = new THREE.Mesh(
        new THREE.CylinderGeometry(rAt(sy + 1.1) + 0.06, rAt(sy - 1.1) + 0.06, 2.2, 14),
        sharedVermilionMat
      );
      stripe.position.y = sy;
      g.add(stripe);
    });

    // Observation Balcony Gallery + White Iron Railing
    const deck = new THREE.Mesh(new THREE.CylinderGeometry(2.55, 2.1, 0.4, 16), sharedStoneMat);
    deck.position.y = 14.15;
    g.add(deck);

    const railRing = new THREE.Mesh(new THREE.TorusGeometry(2.42, 0.05, 8, 24), sharedStoneMat);
    railRing.rotation.x = Math.PI / 2;
    railRing.position.y = 14.95;
    g.add(railRing);

    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.78, 6), sharedStoneMat);
      bar.position.set(Math.cos(a) * 2.42, 14.58, Math.sin(a) * 2.42);
      g.add(bar);
    }

    const lamp = new THREE.Mesh(new THREE.CylinderGeometry(1.38, 1.38, 2.1, 12), lighthouseLampMat);
    lamp.position.y = 15.2;
    g.add(lamp);

    const cap = new THREE.Mesh(new THREE.ConeGeometry(2.0, 2.1, 12), sharedVermilionMat);
    cap.position.y = 17.2;
    g.add(cap);

    // Sweeping Volumetric Light Cone (visible at Sunset & Starry Night)
    lighthouseBeamPivot = new THREE.Group();
    lighthouseBeamPivot.position.y = 15.2;
    const beamGeo = new THREE.ConeGeometry(6.8, 42, 20, 1, true);
    beamGeo.translate(0, -21, 0);
    beamGeo.rotateX(Math.PI / 2);
    lighthouseBeam = new THREE.Mesh(beamGeo, lighthouseBeamMat);
    lighthouseBeam.position.z = 1.2;
    lighthouseBeam.visible = false;
    lighthouseBeamPivot.add(lighthouseBeam);
    g.add(lighthouseBeamPivot);

    g.position.set(lx, ly, lz);
    worldRoot.add(g);
    obstacles.push({ x: lx, z: lz, r: 3.3 });
  })();

  // ===========================================================================
  // 10. WEST WINDMILL (Timber-Canvas Lattice Sails) & CELESTIAL STAR-RUNE RUINS
  // ===========================================================================
  const ruinsRuneMat = new THREE.MeshBasicMaterial({
    map: ruinsRuneTex,
    color: new THREE.Color(0xa8e0ff).multiplyScalar(1.35),
    transparent: true,
    opacity: 0.42,
    blending: THREE.AdditiveBlending,
    depthWrite: false
  });

  (function buildWindmillAndRuins() {
    const wx = -62, wz = -12;
    const wy = getTerrainHeight(wx, wz);
    const g = new THREE.Group();

    const stoneBase = new THREE.Mesh(new THREE.CylinderGeometry(3.5, 4.0, 2.6, 12), sharedStoneMat);
    stoneBase.position.y = 1.3;
    stoneBase.castShadow = true;
    stoneBase.receiveShadow = true;
    g.add(stoneBase);

    const body = new THREE.Mesh(new THREE.CylinderGeometry(2.3, 3.45, 9.2, 12), sharedPlasterMat);
    body.position.y = 6.9;
    body.castShadow = true;
    body.receiveShadow = true;
    g.add(body);

    // Timber belt trim & arched wooden door
    const belt = new THREE.Mesh(new THREE.TorusGeometry(3.45, 0.14, 8, 16), sharedCedarMat);
    belt.rotation.x = Math.PI / 2;
    belt.position.y = 2.62;
    g.add(belt);

    const door = new THREE.Mesh(new THREE.BoxGeometry(1.5, 2.2, 0.3), sharedCedarMat);
    door.position.set(0, 1.15, 3.62);
    g.add(door);

    const roof = new THREE.Mesh(
      new THREE.ConeGeometry(3.05, 3.4, 12),
      new THREE.MeshStandardMaterial({ map: createRoofTileTexture('#3a6fc4'), roughness: 0.78 })
    );
    roof.position.y = 13.1;
    roof.castShadow = true;
    g.add(roof);

    // Authentic Timber Frame + Cream Canvas Lattice Windmill Sails
    windmillBlades = new THREE.Group();
    windmillBlades.position.set(0, 10.2, 2.65);

    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.65, 10), sharedDarkWoodMat);
    hub.rotation.x = Math.PI / 2;
    windmillBlades.add(hub);

    const canvasMat = new THREE.MeshStandardMaterial({ color: 0xf4ebd0, roughness: 0.92, side: THREE.DoubleSide });
    for (let i = 0; i < 4; i++) {
      const wrap = new THREE.Group();
      wrap.rotation.z = (i * Math.PI) / 2;

      const spar = new THREE.Mesh(new THREE.BoxGeometry(0.18, 6.8, 0.16), sharedCedarMat);
      spar.position.y = 3.4;
      spar.castShadow = true;
      wrap.add(spar);

      const sailCanvas = new THREE.Mesh(new THREE.PlaneGeometry(1.15, 5.2), canvasMat);
      sailCanvas.position.set(0.66, 3.9, 0.04);
      sailCanvas.rotation.y = 0.14;
      sailCanvas.castShadow = true;
      wrap.add(sailCanvas);

      // Lattice crossbars across sail
      for (let r = 1.5; r <= 6.3; r += 1.2) {
        const rung = new THREE.Mesh(new THREE.BoxGeometry(1.25, 0.07, 0.08), sharedWarmWoodMat);
        rung.position.set(0.65, r, 0.06);
        wrap.add(rung);
      }

      windmillBlades.add(wrap);
    }
    g.add(windmillBlades);
    g.position.set(wx, wy, wz);
    worldRoot.add(g);
    obstacles.push({ x: wx, z: wz, r: 4.1 });

    // Ancient Ruins Altar (Boss Arena at x: -64, z: 24)
    const ax = -64, az = 24;
    const ay = getTerrainHeight(ax, az);

    const altarOuter = new THREE.Mesh(new THREE.CylinderGeometry(12.6, 13.6, 0.45, 16), sharedDarkStoneMat);
    altarOuter.position.set(ax, ay + 0.12, az);
    altarOuter.receiveShadow = true;
    worldRoot.add(altarOuter);

    const altarInner = new THREE.Mesh(new THREE.CylinderGeometry(11.4, 11.8, 0.28, 16), sharedStoneMat);
    altarInner.position.set(ax, ay + 0.44, az);
    altarInner.receiveShadow = true;
    worldRoot.add(altarInner);

    // Luminous Celestial Star-Rune Magic Circle Overlay
    const runePlane = new THREE.Mesh(new THREE.PlaneGeometry(20.5, 20.5), ruinsRuneMat);
    runePlane.rotation.x = -Math.PI / 2;
    runePlane.position.set(ax, ay + 0.61, az);
    worldRoot.add(runePlane);

    // Cracked & Moss-Tinted Ruined Columns + Fallen Stone Fragments
    for (let i = 0; i < 6; i++) {
      const ang = (i / 6) * Math.PI * 2;
      const px = ax + Math.cos(ang) * 11.2;
      const pz = az + Math.sin(ang) * 11.2;
      const h = 4.0 + (i % 3) * 1.45;
      const colGroup = new THREE.Group();

      const plinth = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.55, 1.9), sharedDarkStoneMat);
      plinth.position.y = 0.27;
      colGroup.add(plinth);

      const shaft = new THREE.Mesh(
        new THREE.CylinderGeometry(0.62, 0.78, h, 8),
        i % 2 === 0 ? sharedMossStoneMat : sharedDarkStoneMat
      );
      shaft.position.y = 0.45 + h / 2;
      shaft.castShadow = true;
      shaft.receiveShadow = true;
      colGroup.add(shaft);

      // Slanted broken top cap for weathered ruin silhouette
      const cap = new THREE.Mesh(new THREE.DodecahedronGeometry(0.68, 0), sharedMossStoneMat);
      cap.scale.set(1.0, 0.45, 1.0);
      cap.position.y = 0.45 + h;
      cap.rotation.set(0.35, i, 0.25);
      colGroup.add(cap);

      colGroup.position.set(px, ay, pz);
      worldRoot.add(colGroup);
      obstacles.push({ x: px, z: pz, r: 1.15 });
    }
  })();

  // Place Machiya Town Houses & Central Plaza Lamps
  addTownHouse(-16, -12, Math.PI * 0.12, '#8e4054', 0x435b8a, true);
  addTownHouse(16, -12, -Math.PI * 0.12, '#415b8c', 0xd66b93, true);
  addTownHouse(-18, 12, Math.PI * 0.38, '#7a523e', 0x528068, false);
  addTownHouse(18, 12, -Math.PI * 0.38, '#3f6b64', 0xc97648, false);
  addTownHouse(-26, -2, Math.PI * 0.5, '#7c4566', 0x3b6796, false);
  addTownHouse(26, -2, -Math.PI * 0.5, '#3b5882', 0xd67199, false);

  [
    [-8, -16, true], [8, -16, true],
    [-8, 16, true], [8, 16, true],
    [-18, 0, true], [18, 0, true],
    [-6, 32, false], [6, 32, false]
  ].forEach(([x, z, hasLight]) => addStreetLamp(x, z, hasLight));

  // ===========================================================================
  // 11. BRANCHING ANIME SAKURA TREES (Curved Split Limbs + Layered Wind-Sway Canopy)
  // ===========================================================================
  const barkMat = new THREE.MeshStandardMaterial({ color: 0x56392c, roughness: 0.94 });
  const canopyMats = [
    injectWindSway(new THREE.MeshStandardMaterial({ color: 0xf6a2c6, roughness: 0.86, metalness: 0.0 }), windTimeUniform, 0.08, 1.7, 0.0),
    injectWindSway(new THREE.MeshStandardMaterial({ color: 0xfbc7de, roughness: 0.84, metalness: 0.0 }), windTimeUniform, 0.09, 1.85, 0.0),
    injectWindSway(new THREE.MeshStandardMaterial({ color: 0xe688b2, roughness: 0.88, metalness: 0.0 }), windTimeUniform, 0.07, 1.6, 0.0)
  ];
  const canopyClusterGeo = new THREE.IcosahedronGeometry(1, 2);

  function addSakuraTree(x, z, scale = 1.0, seedIdx = 0) {
    const y = getTerrainHeight(x, z);
    if (y < -0.2) return;
    const r = createSeededRand(500 + seedIdx * 97);
    const g = new THREE.Group();

    // Gently leaning lower trunk
    const leanX = (r() - 0.5) * 0.25;
    const leanZ = (r() - 0.5) * 0.25;
    const trunkCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(leanX * 0.6 * scale, 1.45 * scale, leanZ * 0.6 * scale),
      new THREE.Vector3(leanX * scale, 2.75 * scale, leanZ * scale)
    ]);
    const trunk = new THREE.Mesh(new THREE.TubeGeometry(trunkCurve, 6, 0.30 * scale, 7, false), barkMat);
    trunk.castShadow = true;
    trunk.receiveShadow = true;
    g.add(trunk);

    // 3~4 outward curving branches + multi-layered sakura foliage clouds
    const branchCount = 4;
    const crownOrigin = new THREE.Vector3(leanX * scale, 2.6 * scale, leanZ * scale);

    for (let b = 0; b < branchCount; b++) {
      const ang = (b / branchCount) * Math.PI * 2 + r() * 0.55;
      const reach = (1.45 + r() * 0.65) * scale;
      const tipY = (3.75 + r() * 0.85) * scale;
      const tip = new THREE.Vector3(
        crownOrigin.x + Math.cos(ang) * reach,
        tipY,
        crownOrigin.z + Math.sin(ang) * reach
      );
      const mid = new THREE.Vector3(
        (crownOrigin.x + tip.x) * 0.5,
        crownOrigin.y + (tipY - crownOrigin.y) * 0.62,
        (crownOrigin.z + tip.z) * 0.5
      );
      const bCurve = new THREE.CatmullRomCurve3([crownOrigin, mid, tip]);
      const branchMesh = new THREE.Mesh(new THREE.TubeGeometry(bCurve, 5, 0.13 * scale, 6, false), barkMat);
      branchMesh.castShadow = true;
      g.add(branchMesh);

      // Billowing layered blossom puffs at each branch tip (squashed ellipsoids, not rigid balls)
      const puffMat = canopyMats[(seedIdx + b) % canopyMats.length];
      const puff = new THREE.Mesh(canopyClusterGeo, puffMat);
      const pr = (1.35 + r() * 0.45) * scale;
      puff.position.copy(tip).add(new THREE.Vector3(0, 0.32 * scale, 0));
      puff.scale.set(pr * 1.18, pr * 0.72, pr * 1.12);
      puff.rotation.y = r() * Math.PI;
      puff.castShadow = true;
      puff.receiveShadow = true;
      g.add(puff);
    }

    // Bright sunlit crown cap at the very top
    const topCap = new THREE.Mesh(canopyClusterGeo, canopyMats[1]);
    topCap.position.set(crownOrigin.x, 4.75 * scale, crownOrigin.z);
    topCap.scale.set(1.85 * scale, 1.05 * scale, 1.75 * scale);
    topCap.castShadow = true;
    topCap.receiveShadow = true;
    g.add(topCap);

    g.position.set(x, y, z);
    worldRoot.add(g);
    obstacles.push({ x, z, r: 0.72 * scale });
  }

  addSakuraTree(-11, -68, 1.55, 101);
  addSakuraTree(11, -68, 1.55, 102);
  SAKURA_SPOTS.forEach(([x, z], idx) => {
    addSakuraTree(x, z, 0.92 + (idx % 4) * 0.14, idx);
  });

  // ===========================================================================
  // 12. INSTANCED WIND-SWAYING GRASS MEADOW (2400+) & FLOWER CLUSTERS (540)
  // ===========================================================================
  (function buildInstancedMeadow() {
    const rand = createSeededRand(8888);

    // Crossed anime grass tuft geometry (2 intersecting tapered curved blades, vertex-colored root->tip)
    const bladePositions = [];
    const bladeNormals = [];
    const bladeColors = [];
    const cRoot = new THREE.Color(0x3b7d48);
    const cTip = new THREE.Color(0x88d47a);

    const bladeAngles = [0, Math.PI / 3, (2 * Math.PI) / 3];
    for (const a of bladeAngles) {
      const ca = Math.cos(a), sa = Math.sin(a);
      const w = 0.088;
      const h = 0.50;
      const bend = 0.07;
      // Explicit front + back triangles BOTH carrying upward (0,1,0) normal so FrontSide never flips normals dark!
      bladePositions.push(
        -w * ca, 0, -w * sa,
        w * ca, 0, w * sa,
        bend * sa, h, -bend * ca,
        w * ca, 0, w * sa,
        -w * ca, 0, -w * sa,
        bend * sa, h, -bend * ca
      );
      bladeNormals.push(
        0, 1, 0, 0, 1, 0, 0, 1, 0,
        0, 1, 0, 0, 1, 0, 0, 1, 0
      );
      bladeColors.push(
        cRoot.r, cRoot.g, cRoot.b,
        cRoot.r, cRoot.g, cRoot.b,
        cTip.r, cTip.g, cTip.b,
        cRoot.r, cRoot.g, cRoot.b,
        cRoot.r, cRoot.g, cRoot.b,
        cTip.r, cTip.g, cTip.b
      );
    }

    const grassGeo = new THREE.BufferGeometry();
    grassGeo.setAttribute('position', new THREE.Float32BufferAttribute(bladePositions, 3));
    grassGeo.setAttribute('normal', new THREE.Float32BufferAttribute(bladeNormals, 3));
    grassGeo.setAttribute('color', new THREE.Float32BufferAttribute(bladeColors, 3));

    const grassMat = injectWindSway(
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.90,
        side: THREE.FrontSide
      }),
      windTimeUniform,
      0.16,
      2.3,
      0.04
    );

    function isValidMeadowSpot(x, z) {
      if (z > 37.5) return false; // keep beach sand clean
      if (Math.hypot(x, z) < 21.5) return false; // keep plaza stone clean
      if (Math.abs(x) < 5.2 && z > -67 && z < 44) return false; // keep N/S avenue & shrine steps clean
      if (Math.abs(z) < 5.0 && x > -62 && x < 58) return false; // keep E/W avenue clean
      if (Math.hypot(x + 64, z - 24) < 14.5) return false; // keep boss altar stone clean
      const h = getTerrainHeight(x, z);
      if (h < 0.05) return false;
      for (const ob of obstacles) {
        if (Math.hypot(x - ob.x, z - ob.z) < ob.r + 0.85) return false;
      }
      return true;
    }

    const grassCount = 2400;
    const grassMesh = new THREE.InstancedMesh(grassGeo, grassMat, grassCount);
    grassMesh.receiveShadow = true;
    const dummy = new THREE.Object3D();
    let placedGrass = 0;
    let guard = 0;

    while (placedGrass < grassCount && guard < 18000) {
      guard++;
      const x = (rand() - 0.5) * 176;
      const z = -82 + rand() * 122;
      if (!isValidMeadowSpot(x, z)) continue;
      const y = getTerrainHeight(x, z);
      dummy.position.set(x, y - 0.03, z);
      dummy.rotation.set(0, rand() * Math.PI * 2, 0);
      const s = 0.72 + rand() * 0.78;
      dummy.scale.set(s, s * (0.85 + rand() * 0.45), s);
      dummy.updateMatrix();
      grassMesh.setMatrixAt(placedGrass++, dummy.matrix);
    }
    grassMesh.count = placedGrass;
    grassMesh.instanceMatrix.needsUpdate = true;
    worldRoot.add(grassMesh);

    // 540 Instanced Colorful Wildflower Clusters (dense in West Windmill Flower Sea + island meadow)
    const flowerGeo = new THREE.ConeGeometry(0.16, 0.14, 5);
    flowerGeo.rotateX(Math.PI);
    flowerGeo.translate(0, 0.42, 0);
    // Point normals mostly upward for luminous pastel anime flower look
    const fnAttr = flowerGeo.attributes.normal;
    for (let i = 0; i < fnAttr.count; i++) fnAttr.setXYZ(i, 0, 1, 0);

    const flowerMat = injectWindSway(
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.78 }),
      windTimeUniform,
      0.16,
      2.3,
      0.05
    );

    const flowerPalette = [
      new THREE.Color(0xff9cc8), // sakura pink
      new THREE.Color(0xfff5d6), // daisy cream
      new THREE.Color(0x88d4ff), // nemophila sky blue
      new THREE.Color(0xd5b4ff), // lavender bloom
      new THREE.Color(0xffe082)  // coastal buttercup
    ];

    const flowerCount = 540;
    const flowerMesh = new THREE.InstancedMesh(flowerGeo, flowerMat, flowerCount);
    let placedFlowers = 0;
    guard = 0;

    while (placedFlowers < flowerCount && guard < 9000) {
      guard++;
      // 55% concentrated in West Windmill Flower Sea, 45% scattered across hills
      const inWindmillMeadow = placedFlowers < flowerCount * 0.55;
      const x = inWindmillMeadow ? (-78 + rand() * 44) : ((rand() - 0.5) * 164);
      const z = inWindmillMeadow ? (-38 + rand() * 54) : (-76 + rand() * 114);
      if (!isValidMeadowSpot(x, z)) continue;
      const y = getTerrainHeight(x, z);
      dummy.position.set(x, y, z);
      dummy.rotation.set((rand() - 0.5) * 0.25, rand() * Math.PI * 2, (rand() - 0.5) * 0.25);
      const s = 0.78 + rand() * 0.65;
      dummy.scale.setScalar(s);
      dummy.updateMatrix();
      flowerMesh.setMatrixAt(placedFlowers, dummy.matrix);
      flowerMesh.setColorAt(placedFlowers, flowerPalette[placedFlowers % flowerPalette.length]);
      placedFlowers++;
    }
    flowerMesh.count = placedFlowers;
    flowerMesh.instanceMatrix.needsUpdate = true;
    if (flowerMesh.instanceColor) flowerMesh.instanceColor.needsUpdate = true;
    worldRoot.add(flowerMesh);
  })();

  // ===========================================================================
  // 13. TRUE 3D TUMBLING CURVED SAKURA PETALS (InstancedMesh replacing square Points)
  // ===========================================================================
  const petalCount = 300;
  const petalShape = new THREE.Shape();
  petalShape.moveTo(0, -0.14);
  petalShape.bezierCurveTo(0.11, -0.06, 0.13, 0.08, 0.04, 0.15);
  petalShape.lineTo(0, 0.10); // signature cherry-blossom top notch!
  petalShape.lineTo(-0.04, 0.15);
  petalShape.bezierCurveTo(-0.13, 0.08, -0.11, -0.06, 0, -0.14);

  const petalGeo = new THREE.ShapeGeometry(petalShape, 5);
  // Subtle 3D cup curvature across petal width
  const pPos = petalGeo.attributes.position;
  for (let i = 0; i < pPos.count; i++) {
    const px = pPos.getX(i);
    const py = pPos.getY(i);
    pPos.setZ(i, (px * px + py * py) * 1.4);
  }
  petalGeo.computeVertexNormals();

  const petalMat = new THREE.MeshStandardMaterial({
    color: 0xffd0e5,
    emissive: 0xff9ec7,
    emissiveIntensity: 0.22,
    roughness: 0.7,
    side: THREE.DoubleSide
  });
  const petalMesh = new THREE.InstancedMesh(petalGeo, petalMat, petalCount);
  const petalData = [];
  const petalDummy = new THREE.Object3D();
  const petalColors = [new THREE.Color(0xffc2de), new THREE.Color(0xffe0ef), new THREE.Color(0xffa8cf)];

  for (let i = 0; i < petalCount; i++) {
    petalData.push({
      x: (Math.random() - 0.5) * 130,
      y: 2 + Math.random() * 26,
      z: (Math.random() - 0.5) * 130,
      rx: Math.random() * Math.PI * 2,
      ry: Math.random() * Math.PI * 2,
      rz: Math.random() * Math.PI * 2,
      vrx: (Math.random() - 0.5) * 2.4,
      vry: (Math.random() - 0.5) * 2.1,
      vrz: (Math.random() - 0.5) * 2.0,
      fallSpd: 0.95 + Math.random() * 0.7,
      scale: 0.75 + Math.random() * 0.65,
      phase: Math.random() * Math.PI * 2
    });
    petalMesh.setColorAt(i, petalColors[i % petalColors.length]);
  }
  if (petalMesh.instanceColor) petalMesh.instanceColor.needsUpdate = true;
  worldRoot.add(petalMesh);

  // ===========================================================================
  // 14. WAYPOINTS & TREASURE CHESTS (Grounded accurately)
  // ===========================================================================
  const waypointMeshes = [];
  WAYPOINTS.forEach(wp => {
    const y = getTerrainHeight(wp.x, wp.z);
    const g = new THREE.Group();
    const base = new THREE.Mesh(
      new THREE.CylinderGeometry(1.1, 1.4, 0.42, 8),
      new THREE.MeshStandardMaterial({ color: 0xe1e7ef, roughness: 0.80, metalness: 0.04 })
    );
    base.position.y = 0.21;
    base.castShadow = true;
    base.receiveShadow = true;
    g.add(base);

    const crystal = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.85, 0),
      new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x1494eb,
        emissiveIntensity: 1.35,
        roughness: 0.18,
        metalness: 0.12
      })
    );
    crystal.position.y = 2.2;
    crystal.castShadow = true;
    g.add(crystal);

    g.position.set(wp.x, y, wp.z);
    worldRoot.add(g);
    waypointMeshes.push({ wp, group: g, crystal });
  });

  const chestObjects = [];
  CHEST_DEFS.forEach(cd => {
    const y = cd.id === 'c3' ? 0.72 : getTerrainHeight(cd.x, cd.z);
    const g = new THREE.Group();
    const box = new THREE.Mesh(
      new THREE.BoxGeometry(1.3, 0.85, 0.95),
      new THREE.MeshStandardMaterial({ color: 0xb05310, roughness: 0.78 })
    );
    box.position.y = 0.45;
    box.castShadow = true;
    box.receiveShadow = true;
    g.add(box);

    const lid = new THREE.Mesh(
      new THREE.BoxGeometry(1.36, 0.26, 1.0),
      new THREE.MeshStandardMaterial({ color: 0xf2b522, roughness: 0.45, metalness: 0.28 })
    );
    lid.position.y = 0.96;
    lid.castShadow = true;
    g.add(lid);

    const aura = new THREE.Mesh(
      new THREE.RingGeometry(0.8, 1.15, 16),
      new THREE.MeshBasicMaterial({ color: 0xfde047, side: THREE.DoubleSide, transparent: true, opacity: 0.7 })
    );
    aura.rotation.x = -Math.PI / 2;
    aura.position.y = 0.08;
    g.add(aura);

    g.position.set(cd.x, y, cd.z);
    const opened = gameState.openedChests.includes(cd.id);
    g.visible = !opened;
    worldRoot.add(g);
    chestObjects.push({ def: cd, group: g, aura, opened });
  });

  // ===========================================================================
  // 15. PER-FRAME WORLD ANIMATION
  // ===========================================================================
  function updateWorld(dt, now, playerPos) {
    windTimeUniform.value = now;
    oceanUniforms.uTime.value = now;
    fountainWaterUniforms.uTime.value = now;

    // Shinkai clouds drifting gently across sky
    for (const c of clouds) {
      c.group.position.x += dt * c.speed;
      if (c.group.position.x > 165) c.group.position.x = -165;
    }

    if (windmillBlades) windmillBlades.rotation.z -= dt * 0.72;
    if (lighthouseBeamPivot) lighthouseBeamPivot.rotation.y += dt * 0.42;

    // Parabolic fountain water spray droplets
    for (let i = 0; i < sprayCount; i++) {
      const s = spraySeeds[i];
      const t = (now * s.speed + s.phase) % 1.0;
      const r = s.startR + (s.radiusMax - s.startR) * t;
      const y = s.startY + 4.0 * s.peakH * t * (1 - t) - t * t * (s.startY - 0.98);
      sprayDummy.position.set(Math.cos(s.angle) * r, Math.max(0.95, y), Math.sin(s.angle) * r);
      const sc = 0.55 + Math.sin(t * Math.PI) * 0.7;
      sprayDummy.scale.setScalar(sc);
      sprayDummy.updateMatrix();
      sprayMesh.setMatrixAt(i, sprayDummy.matrix);
    }
    sprayMesh.instanceMatrix.needsUpdate = true;

    // 3D tumbling sakura petals drifting softly around player
    for (let i = 0; i < petalCount; i++) {
      const p = petalData[i];
      p.x += (Math.sin(now * 0.9 + p.phase) * 0.9 + 0.85) * dt;
      p.y -= p.fallSpd * dt;
      p.z += Math.cos(now * 0.75 + p.phase) * 0.65 * dt;
      p.rx += p.vrx * dt;
      p.ry += p.vry * dt;
      p.rz += p.vrz * dt;

      if (p.y < 0.25) {
        p.x = playerPos.x + (Math.random() - 0.5) * 90;
        p.y = 18 + Math.random() * 14;
        p.z = playerPos.z + (Math.random() - 0.5) * 90;
      }

      petalDummy.position.set(p.x, p.y, p.z);
      petalDummy.rotation.set(p.rx, p.ry, p.rz);
      petalDummy.scale.setScalar(p.scale);
      petalDummy.updateMatrix();
      petalMesh.setMatrixAt(i, petalDummy.matrix);
    }
    petalMesh.instanceMatrix.needsUpdate = true;

    waypointMeshes.forEach((wm, i) => {
      wm.crystal.rotation.y += dt * 1.5;
      wm.crystal.position.y = 2.2 + Math.sin(now * 2.2 + i) * 0.22;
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

  function setActive(flag) {
    worldRoot.visible = !!flag;
  }

  return {
    root: worldRoot,
    setActive,
    obstacles,
    lampLights,
    windowMat,
    cloudMat,
    cloudUniforms,
    oceanMat,
    oceanUniforms,
    lighthouseLampMat,
    lighthouseBeamMat,
    lighthouseBeam,
    ruinsRuneMat,
    waypointMeshes,
    chestObjects,
    updateWorld
  };
}
