// Stage 4+ Combat System (with Electro Gemini 雷·星穹 Full Kit):
// - Electro Gemini [1]: 4-hit ranged homing electro orbs + chain lightning + mini thunder-star,
//   Tap/Hold-E ground-reticle 天穹落雷 with 0.85s paralyze & 6s 感电雷印 procs,
//   and Q 星穹煌雷炮 (1.0s levitating charge -> 2.5s steerable sweeping sustained beam + overload finale + dash-cancel)
// - Forms 2-5 (haruka/rin/hizuki/mio) preserved 100% intact
// - Dynamic multi-map enemies (Notre-Dame Cathedral Colossus & Gargoyle Sentinels + Sakura Town enemies)
// - Real-physics structural destruction hooks (without triggering combat BGM)

import * as THREE from 'three';
import {
  CHARACTER_DEFS,
  getActiveMapId,
  getActiveMapDef,
  getActiveEnemySpawns,
  getWalkableFloorY
} from './config.js';
import { gameState, getCharStats, healWholeParty, saveProgress } from './state.js';
import { AudioFX } from './audio.js';
import { createVFXManager } from './vfx.js';

export const BURST_CHARGE_DUR = 1.00;
export const BURST_BEAM_DUR = 2.50;
const BURST_BEAM_MAX_LEN = 27.0;
const BURST_TICK_INTERVAL = 0.15;
const HOLD_E_THRESHOLD = 0.20;

function createBossTelegraphTexture() {
  const cv = document.createElement('canvas');
  cv.width = 256;
  cv.height = 256;
  const ctx = cv.getContext('2d');
  const cx = 128, cy = 128;
  ctx.clearRect(0, 0, 256, 256);

  ctx.strokeStyle = 'rgba(255, 195, 110, 0.95)';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(cx, cy, 120, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(244, 63, 94, 0.9)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(cx, cy, 108, 0, Math.PI * 2);
  ctx.stroke();

  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    ctx.strokeStyle = i % 2 === 0 ? 'rgba(255,215,130,0.9)' : 'rgba(244,63,94,0.8)';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * 108, cy + Math.sin(a) * 108);
    ctx.lineTo(cx + Math.cos(a) * 120, cy + Math.sin(a) * 120);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function normalizeAngleDelta(delta) {
  let d = delta;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

export function createCombatSystem(scene, hooks) {
  const vfx = createVFXManager(scene);
  const enemies = [];
  const projectiles = [];
  const pendingEvents = [];
  const telegraphTex = createBossTelegraphTexture();
  const aimReticle = vfx.createElectroAimReticle();
  const beamController = vfx.createElectroBeamController();

  function clampToMapBounds(x, z, maxZOverride = null) {
    const b = getActiveMapDef().bounds || { minX: -94, maxX: 94, minZ: -94, maxZ: 72 };
    const maxZ = maxZOverride !== null ? Math.min(b.maxZ, maxZOverride) : b.maxZ;
    return {
      x: Math.max(b.minX, Math.min(b.maxX, x)),
      z: Math.max(b.minZ, Math.min(maxZ, z))
    };
  }

  function emitWorldImpact(payload) {
    if (!hooks.onWorldImpact) return null;
    const res = hooks.onWorldImpact(payload);
    if (res && res.energyGain > 0) {
      const { st } = getCharStats(gameState.activeCharId);
      if (st) st.energy = Math.min(100, st.energy + res.energyGain);
      hooks.updateHUD && hooks.updateHUD();
    }
    return res;
  }

  function disposeEnemyGroup(en) {
    scene.remove(en.group);
    const markSet = new Set();
    if (en.electroMarkMesh) {
      en.electroMarkMesh.traverse(obj => markSet.add(obj));
    }
    en.group.traverse(obj => {
      if (markSet.has(obj)) return;
      if (obj.isMesh) {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) {
          if (Array.isArray(obj.material)) obj.material.forEach(m => m.dispose());
          else obj.material.dispose();
        }
      }
    });
  }

  // Dynamically clear & rebuild enemies for the active map (Notre-Dame / Sakura Town)
  function rebuildEnemiesForMap(mapId = getActiveMapId()) {
    while (enemies.length > 0) {
      disposeEnemyGroup(enemies.pop());
    }
    while (projectiles.length > 0) {
      const proj = projectiles.pop();
      vfx.removeElectroOrbVisual(proj.mesh);
    }
    pendingEvents.length = 0;
    aimReticle.hide();

    const spawns = getActiveEnemySpawns(mapId);
    spawns.forEach((sp, idx) => {
      const g = new THREE.Group();
      let body = null;
      const bodyGroup = new THREE.Group();
      g.add(bodyGroup);

      let shieldOrbit = null;
      let bossHalo = null;
      let coreCrystal = null;
      let telegraphOuter = null;
      let telegraphFill = null;
      let wings = null;
      let baseEmissiveHex = sp.isBoss ? 0xe11d48 : sp.color;
      let baseEmissiveInt = sp.isBoss ? 1.55 : 0.22;

      const isFloatingSprite = sp.name.includes('浮游灵') || sp.name.includes('星灵');

      if (sp.isBoss && sp.isCathedralBoss) {
        // Regal gilded-limestone & glowing stained-glass-core Cathedral Colossus
        const limestoneMat = new THREE.MeshStandardMaterial({ color: 0xd8cab2, roughness: 0.80, metalness: 0.08 });
        const darkStoneMat = new THREE.MeshStandardMaterial({ color: 0x8d8271, roughness: 0.85, metalness: 0.08 });
        const gildedMat = new THREE.MeshStandardMaterial({
          color: 0xf6c34f,
          emissive: 0xd97706,
          emissiveIntensity: 0.72,
          roughness: 0.24,
          metalness: 0.84
        });
        const stainedCoreMat = new THREE.MeshStandardMaterial({
          color: 0x60a5fa,
          emissive: 0x3b82f6,
          emissiveIntensity: 1.45,
          roughness: 0.16,
          metalness: 0.15
        });
        const roseGlassMat = new THREE.MeshStandardMaterial({
          color: 0xf472b6,
          emissive: 0xdb2777,
          emissiveIntensity: 1.25,
          roughness: 0.18,
          metalness: 0.12
        });
        baseEmissiveHex = 0x3b82f6;
        baseEmissiveInt = 1.45;

        // Luminous stained-glass heart crystal
        coreCrystal = new THREE.Mesh(new THREE.OctahedronGeometry(1.16, 0), stainedCoreMat);
        coreCrystal.scale.set(0.95, 1.42, 0.95);
        coreCrystal.position.y = 2.75;
        coreCrystal.castShadow = true;
        body = coreCrystal;
        bodyGroup.add(coreCrystal);

        // Carved limestone torso buttress frame + gilded rose collar
        const torsoLower = new THREE.Mesh(new THREE.CylinderGeometry(1.05, 0.72, 1.35, 8), limestoneMat);
        torsoLower.position.y = 1.45;
        torsoLower.castShadow = true;
        torsoLower.receiveShadow = true;
        bodyGroup.add(torsoLower);

        const cageRing = new THREE.Mesh(new THREE.TorusGeometry(1.52, 0.18, 8, 16), gildedMat);
        cageRing.rotation.x = Math.PI / 2;
        cageRing.position.y = 2.75;
        cageRing.castShadow = true;
        bodyGroup.add(cageRing);

        // Twin architectural flying-buttress shoulder pauldrons
        [-1, 1].forEach(side => {
          const pauldron = new THREE.Mesh(new THREE.BoxGeometry(0.95, 1.45, 1.15), limestoneMat);
          pauldron.position.set(side * 1.62, 3.25, 0);
          pauldron.rotation.z = side * -0.22;
          pauldron.castShadow = true;
          const finial = new THREE.Mesh(new THREE.ConeGeometry(0.32, 0.92, 4), gildedMat);
          finial.position.set(side * 1.78, 4.30, 0);
          finial.rotation.z = side * -0.14;
          const wingRib = new THREE.Mesh(new THREE.BoxGeometry(0.28, 2.35, 1.32), darkStoneMat);
          wingRib.position.set(side * 2.08, 2.75, -0.35);
          wingRib.rotation.z = side * 0.16;
          wingRib.rotation.y = side * -0.24;
          wingRib.castShadow = true;
          bodyGroup.add(pauldron, finial, wingRib);
        });

        // Sculpted crowned Gothic helm
        const headHelm = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.74, 0.98, 6), limestoneMat);
        headHelm.position.set(0, 4.02, 0.18);
        headHelm.castShadow = true;
        const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.76, 0.62, 0.42, 8), gildedMat);
        crown.position.set(0, 4.62, 0.18);
        bodyGroup.add(headHelm, crown);

        [-0.25, 0.25].forEach(ex => {
          const eye = new THREE.Mesh(
            new THREE.BoxGeometry(0.22, 0.09, 0.12),
            new THREE.MeshStandardMaterial({ color: 0xfef3c7, emissive: 0xf59e0b, emissiveIntensity: 1.95 })
          );
          eye.position.set(ex, 4.04, 0.80);
          eye.rotation.z = ex > 0 ? 0.16 : -0.16;
          bodyGroup.add(eye);
        });

        // Grand Rose-Window gilded halo behind crown
        bossHalo = new THREE.Group();
        bossHalo.position.set(0, 4.82, -0.32);
        const haloOuter = new THREE.Mesh(new THREE.TorusGeometry(1.48, 0.09, 8, 36), gildedMat);
        const haloInner = new THREE.Mesh(new THREE.TorusGeometry(1.06, 0.055, 8, 28), roseGlassMat);
        const haloCore = new THREE.Mesh(new THREE.TorusGeometry(0.68, 0.04, 8, 24), stainedCoreMat);
        bossHalo.add(haloOuter, haloInner, haloCore);
        for (let r = 0; r < 8; r++) {
          const a = (r / 8) * Math.PI * 2;
          const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.055, 1.44, 0.04), gildedMat);
          spoke.position.set(Math.cos(a) * 0.72, Math.sin(a) * 0.72, 0);
          spoke.rotation.z = a + Math.PI / 2;
          bossHalo.add(spoke);
        }
        bodyGroup.add(bossHalo);

        // 4 floating Cathedral lancet shield tablets
        shieldOrbit = new THREE.Group();
        shieldOrbit.position.y = 2.65;
        for (let s = 0; s < 4; s++) {
          const a = (s / 4) * Math.PI * 2;
          const sg = new THREE.Group();
          const slab = new THREE.Mesh(new THREE.BoxGeometry(1.22, 2.05, 0.28), limestoneMat);
          slab.castShadow = true;
          slab.receiveShadow = true;
          const frame = new THREE.Mesh(new THREE.BoxGeometry(1.30, 0.18, 0.34), gildedMat);
          frame.position.y = 0.96;
          const inlay = new THREE.Mesh(
            new THREE.BoxGeometry(0.46, 1.32, 0.31),
            s % 2 === 0 ? stainedCoreMat : roseGlassMat
          );
          const spire = new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.62, 4), gildedMat);
          spire.position.y = 1.32;
          sg.add(slab, frame, inlay, spire);
          sg.position.set(Math.cos(a) * 2.75, 0, Math.sin(a) * 2.75);
          sg.rotation.y = -a + Math.PI / 2;
          shieldOrbit.add(sg);
        }
        bodyGroup.add(shieldOrbit);

        telegraphOuter = new THREE.Mesh(
          new THREE.PlaneGeometry(12.6, 12.6),
          new THREE.MeshBasicMaterial({
            map: telegraphTex,
            color: new THREE.Color(0xfcd34d).multiplyScalar(1.25),
            transparent: true,
            opacity: 0,
            side: THREE.DoubleSide,
            blending: THREE.AdditiveBlending,
            depthWrite: false
          })
        );
        telegraphOuter.rotation.x = -Math.PI / 2;
        telegraphOuter.position.y = 0.16;
        g.add(telegraphOuter);

        telegraphFill = new THREE.Mesh(
          new THREE.CircleGeometry(6.1, 36),
          new THREE.MeshBasicMaterial({
            color: 0xf59e0b,
            transparent: true,
            opacity: 0,
            side: THREE.DoubleSide,
            depthWrite: false
          })
        );
        telegraphFill.rotation.x = -Math.PI / 2;
        telegraphFill.position.y = 0.14;
        g.add(telegraphFill);
      } else if (sp.isBoss) {
        // Sakura Town World Boss: 镇守樱灵 · 绯月魔像
        const basaltMat = new THREE.MeshStandardMaterial({ color: 0x2d2438, roughness: 0.78, metalness: 0.22 });
        const runeGoldMat = new THREE.MeshStandardMaterial({
          color: 0xfbbf24,
          emissive: 0xf59e0b,
          emissiveIntensity: 1.15,
          roughness: 0.25,
          metalness: 0.72
        });
        const crimsonCoreMat = new THREE.MeshStandardMaterial({
          color: 0xfb7185,
          emissive: 0xe11d48,
          emissiveIntensity: 1.55,
          roughness: 0.16,
          metalness: 0.15
        });

        coreCrystal = new THREE.Mesh(new THREE.OctahedronGeometry(1.18, 0), crimsonCoreMat);
        coreCrystal.scale.set(0.95, 1.35, 0.95);
        coreCrystal.position.y = 2.65;
        coreCrystal.castShadow = true;
        body = coreCrystal;
        bodyGroup.add(coreCrystal);

        const cageRing = new THREE.Mesh(new THREE.TorusGeometry(1.48, 0.18, 8, 12), basaltMat);
        cageRing.rotation.x = Math.PI / 2;
        cageRing.position.y = 2.65;
        cageRing.castShadow = true;
        bodyGroup.add(cageRing);

        const headMask = new THREE.Mesh(new THREE.OctahedronGeometry(0.75, 0), basaltMat);
        headMask.scale.set(1.1, 0.85, 0.9);
        headMask.position.set(0, 3.85, 0.22);
        headMask.castShadow = true;
        bodyGroup.add(headMask);

        [-0.26, 0.26].forEach(ex => {
          const eye = new THREE.Mesh(
            new THREE.BoxGeometry(0.22, 0.09, 0.12),
            new THREE.MeshStandardMaterial({ color: 0xfef08a, emissive: 0xfde047, emissiveIntensity: 1.9 })
          );
          eye.position.set(ex, 3.9, 0.82);
          eye.rotation.z = ex > 0 ? 0.18 : -0.18;
          bodyGroup.add(eye);
        });

        bossHalo = new THREE.Group();
        bossHalo.position.set(0, 4.72, -0.15);
        const haloMain = new THREE.Mesh(new THREE.TorusGeometry(1.18, 0.075, 8, 32), runeGoldMat);
        const haloSub = new THREE.Mesh(new THREE.TorusGeometry(0.86, 0.045, 8, 28), crimsonCoreMat);
        bossHalo.add(haloMain, haloSub);
        bodyGroup.add(bossHalo);

        shieldOrbit = new THREE.Group();
        shieldOrbit.position.y = 2.55;
        for (let s = 0; s < 4; s++) {
          const a = (s / 4) * Math.PI * 2;
          const sg = new THREE.Group();
          const slab = new THREE.Mesh(new THREE.BoxGeometry(1.18, 1.95, 0.26), basaltMat);
          slab.castShadow = true;
          slab.receiveShadow = true;
          const inlay = new THREE.Mesh(new THREE.BoxGeometry(0.42, 1.25, 0.30), s % 2 === 0 ? runeGoldMat : crimsonCoreMat);
          const topGem = new THREE.Mesh(new THREE.OctahedronGeometry(0.22, 0), runeGoldMat);
          topGem.position.y = 1.08;
          sg.add(slab, inlay, topGem);
          sg.position.set(Math.cos(a) * 2.55, 0, Math.sin(a) * 2.55);
          sg.rotation.y = -a + Math.PI / 2;
          shieldOrbit.add(sg);
        }
        bodyGroup.add(shieldOrbit);

        telegraphOuter = new THREE.Mesh(
          new THREE.PlaneGeometry(12.6, 12.6),
          new THREE.MeshBasicMaterial({
            map: telegraphTex,
            color: new THREE.Color(0xffb48a).multiplyScalar(1.3),
            transparent: true,
            opacity: 0,
            side: THREE.DoubleSide,
            blending: THREE.AdditiveBlending,
            depthWrite: false
          })
        );
        telegraphOuter.rotation.x = -Math.PI / 2;
        telegraphOuter.position.y = 0.16;
        g.add(telegraphOuter);

        telegraphFill = new THREE.Mesh(
          new THREE.CircleGeometry(6.1, 36),
          new THREE.MeshBasicMaterial({
            color: 0xf43f5e,
            transparent: true,
            opacity: 0,
            side: THREE.DoubleSide,
            depthWrite: false
          })
        );
        telegraphFill.rotation.x = -Math.PI / 2;
        telegraphFill.position.y = 0.14;
        g.add(telegraphFill);
      } else if (sp.isGargoyle) {
        // Winged Gothic limestone sentinel (圣殿石像守卫)
        const gargStoneMat = new THREE.MeshStandardMaterial({
          color: sp.color || 0xd6c7b2,
          emissive: 0x3b3126,
          emissiveIntensity: 0.16,
          roughness: 0.80,
          metalness: 0.08
        });
        const darkTrimMat = new THREE.MeshStandardMaterial({
          color: 0xb99652,
          emissive: 0x78350f,
          emissiveIntensity: 0.34,
          roughness: 0.34,
          metalness: 0.72
        });
        baseEmissiveHex = 0x3b3126;
        baseEmissiveInt = 0.16;

        body = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.34, 1.12, 7), gargStoneMat);
        body.position.y = 1.24;
        body.rotation.x = 0.18;
        body.castShadow = true;
        bodyGroup.add(body);

        const chestCrest = new THREE.Mesh(new THREE.OctahedronGeometry(0.24, 0), darkTrimMat);
        chestCrest.position.set(0, 1.38, 0.42);
        bodyGroup.add(chestCrest);

        // Crouched stone lower talons/perch taper
        const baseTail = new THREE.Mesh(new THREE.ConeGeometry(0.38, 0.74, 6), gargStoneMat);
        baseTail.rotation.x = Math.PI + 0.18;
        baseTail.position.set(0, 0.62, -0.08);
        baseTail.castShadow = true;
        bodyGroup.add(baseTail);

        // Horned Gothic gargoyle head
        const head = new THREE.Mesh(new THREE.DodecahedronGeometry(0.36, 0), gargStoneMat);
        head.scale.set(0.95, 0.92, 1.18);
        head.position.set(0, 1.98, 0.18);
        head.castShadow = true;
        bodyGroup.add(head);

        [-1, 1].forEach(side => {
          const horn = new THREE.Mesh(new THREE.ConeGeometry(0.085, 0.46, 5), darkTrimMat);
          horn.position.set(side * 0.24, 2.30, 0.02);
          horn.rotation.z = side * -0.42;
          horn.rotation.x = -0.35;
          bodyGroup.add(horn);

          const eye = new THREE.Mesh(
            new THREE.BoxGeometry(0.11, 0.06, 0.08),
            new THREE.MeshStandardMaterial({ color: 0xfef08a, emissive: 0xf59e0b, emissiveIntensity: 1.75 })
          );
          eye.position.set(side * 0.14, 2.02, 0.50);
          bodyGroup.add(eye);
        });

        // Sculpted pointed Gothic stone wings
        wings = [];
        [-1, 1].forEach(side => {
          const wingPivot = new THREE.Group();
          wingPivot.position.set(side * 0.36, 1.56, -0.18);

          const upperBlade = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.58, 0.11), gargStoneMat);
          upperBlade.position.set(side * 0.42, 0.32, -0.08);
          upperBlade.rotation.z = side * 0.52;
          upperBlade.castShadow = true;

          const spar = new THREE.Mesh(new THREE.BoxGeometry(1.06, 0.09, 0.14), darkTrimMat);
          spar.position.set(side * 0.46, 0.56, -0.06);
          spar.rotation.z = side * 0.58;

          const outerPinion = new THREE.Mesh(new THREE.ConeGeometry(0.32, 1.05, 4), gargStoneMat);
          outerPinion.position.set(side * 0.92, 0.28, -0.14);
          outerPinion.rotation.z = side * -1.18;
          outerPinion.scale.set(0.32, 1.0, 1.0);
          outerPinion.castShadow = true;

          wingPivot.add(upperBlade, spar, outerPinion);
          wingPivot.rotation.y = side * -0.35;
          bodyGroup.add(wingPivot);
          wings.push({ pivot: wingPivot, side });
        });

        // Subtle antique bronze sentinel collar ring
        const haloRing = new THREE.Mesh(new THREE.TorusGeometry(0.68, 0.032, 8, 24), darkTrimMat);
        haloRing.position.set(0, 1.88, -0.36);
        bodyGroup.add(haloRing);
        shieldOrbit = haloRing;
      } else if (isFloatingSprite) {
        const spriteMat = new THREE.MeshStandardMaterial({
          color: sp.color,
          emissive: 0x581c87,
          emissiveIntensity: 0.75,
          roughness: 0.22,
          metalness: 0.2,
          transparent: true,
          opacity: 0.88
        });
        baseEmissiveHex = 0x581c87;
        baseEmissiveInt = 0.75;

        body = new THREE.Mesh(new THREE.OctahedronGeometry(0.76, 1), spriteMat);
        body.scale.set(0.95, 1.18, 0.95);
        body.position.y = 1.25;
        body.castShadow = true;
        bodyGroup.add(body);

        const orbRing = new THREE.Mesh(
          new THREE.TorusGeometry(1.05, 0.04, 8, 24),
          new THREE.MeshStandardMaterial({ color: 0xe879f9, emissive: 0xc084fc, emissiveIntensity: 1.3 })
        );
        orbRing.rotation.x = Math.PI * 0.42;
        orbRing.position.y = 1.25;
        bodyGroup.add(orbRing);
        shieldOrbit = orbRing;

        [-0.24, 0.24].forEach(ex => {
          const eye = new THREE.Mesh(
            new THREE.SphereGeometry(0.11, 8, 8),
            new THREE.MeshStandardMaterial({ color: 0xfef08a, emissive: 0xfde047, emissiveIntensity: 1.6 })
          );
          eye.position.set(ex, 1.32, 0.66);
          bodyGroup.add(eye);
        });
      } else {
        const jellyMat = new THREE.MeshStandardMaterial({
          color: sp.color,
          emissive: sp.color,
          emissiveIntensity: 0.18,
          roughness: 0.16,
          metalness: 0.04,
          transparent: true,
          opacity: 0.76
        });
        baseEmissiveHex = sp.color;
        baseEmissiveInt = 0.18;

        body = new THREE.Mesh(new THREE.SphereGeometry(0.86, 18, 14), jellyMat);
        body.scale.set(1.06, 0.78, 1.06);
        body.position.y = 0.66;
        body.castShadow = true;
        bodyGroup.add(body);

        const innerCore = new THREE.Mesh(
          new THREE.SphereGeometry(0.38, 12, 10),
          new THREE.MeshStandardMaterial({
            color: 0xffffff,
            emissive: sp.color,
            emissiveIntensity: 0.85,
            roughness: 0.2
          })
        );
        innerCore.position.y = 0.62;
        bodyGroup.add(innerCore);

        [-0.27, 0.27].forEach(ex => {
          const eye = new THREE.Mesh(new THREE.SphereGeometry(0.105, 8, 8), new THREE.MeshBasicMaterial({ color: 0x1e1b2e }));
          eye.position.set(ex, 0.76, 0.76);
          const dot = new THREE.Mesh(new THREE.SphereGeometry(0.036, 6, 6), new THREE.MeshBasicMaterial({ color: 0xffffff }));
          dot.position.set(ex - 0.03, 0.80, 0.84);
          bodyGroup.add(eye, dot);
        });

        if (sp.name.includes('樱灵')) {
          const flowerGroup = new THREE.Group();
          flowerGroup.position.set(0, 1.34, 0.05);
          const pMat = new THREE.MeshStandardMaterial({ color: 0xffcce2, emissive: 0xff85b8, emissiveIntensity: 0.35, roughness: 0.5 });
          for (let p = 0; p < 5; p++) {
            const a = (p / 5) * Math.PI * 2;
            const pet = new THREE.Mesh(new THREE.SphereGeometry(0.14, 8, 6), pMat);
            pet.scale.set(1, 0.45, 1.3);
            pet.position.set(Math.cos(a) * 0.16, 0, Math.sin(a) * 0.16);
            flowerGroup.add(pet);
          }
          const centerDot = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6), new THREE.MeshStandardMaterial({ color: 0xfde047, emissive: 0xfbbf24, emissiveIntensity: 0.6 }));
          flowerGroup.add(centerDot);
          bodyGroup.add(flowerGroup);
        } else if (sp.name.includes('水')) {
          const crownDrop = new THREE.Mesh(
            new THREE.ConeGeometry(0.16, 0.36, 8),
            new THREE.MeshStandardMaterial({ color: 0xbae6fd, emissive: 0x38bdf8, emissiveIntensity: 0.9, transparent: true, opacity: 0.85 })
          );
          crownDrop.position.set(0, 1.48, 0);
          const miniRing = new THREE.Mesh(
            new THREE.TorusGeometry(0.28, 0.03, 6, 16),
            new THREE.MeshStandardMaterial({ color: 0x7dd3fc, emissive: 0x38bdf8, emissiveIntensity: 1.1 })
          );
          miniRing.rotation.x = Math.PI / 2;
          miniRing.position.y = 1.34;
          bodyGroup.add(crownDrop, miniRing);
        } else {
          const leafMat = new THREE.MeshStandardMaterial({ color: 0x86efac, emissive: 0x22c55e, emissiveIntensity: 0.25, roughness: 0.65 });
          [-1, 1].forEach(side => {
            const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.16, 8, 6), leafMat);
            leaf.scale.set(0.6, 0.28, 1.5);
            leaf.position.set(side * 0.16, 1.38, 0);
            leaf.rotation.z = side * -0.42;
            leaf.rotation.y = side * 0.35;
            bodyGroup.add(leaf);
          });
        }
      }

      if (!sp.isBoss) {
        telegraphOuter = new THREE.Mesh(
          new THREE.RingGeometry(2.05, 2.35, 24),
          new THREE.MeshBasicMaterial({ color: 0xfb7185, side: THREE.DoubleSide, transparent: true, opacity: 0, depthWrite: false })
        );
        telegraphOuter.rotation.x = -Math.PI / 2;
        telegraphOuter.position.y = 0.14;
        g.add(telegraphOuter);

        telegraphFill = new THREE.Mesh(
          new THREE.CircleGeometry(2.1, 24),
          new THREE.MeshBasicMaterial({ color: 0xf43f5e, side: THREE.DoubleSide, transparent: true, opacity: 0, depthWrite: false })
        );
        telegraphFill.rotation.x = -Math.PI / 2;
        telegraphFill.position.y = 0.12;
        g.add(telegraphFill);
      }

      // Hovering Electro Mark (感电雷印) sigil attached to enemy
      const electroMarkMesh = vfx.createElectroMarkVisual();
      const markHeight = sp.isBoss ? (sp.isCathedralBoss ? 5.9 : 5.6) : (sp.isGargoyle ? 2.75 : (isFloatingSprite ? 2.45 : 2.0));
      electroMarkMesh.position.y = markHeight;
      g.add(electroMarkMesh);

      const y = getWalkableFloorY(sp.x, sp.z, mapId);
      g.position.set(sp.x, y, sp.z);
      scene.add(g);

      enemies.push({
        ...sp,
        homeX: sp.x,
        homeZ: sp.z,
        hp: sp.maxHp,
        group: g,
        bodyGroup,
        body,
        shieldOrbit,
        bossHalo,
        coreCrystal,
        wings,
        baseEmissiveHex,
        baseEmissiveInt,
        isFloatingSprite,
        telegraphOuter,
        telegraphFill,
        electroMarkMesh,
        markHeight,
        hitHeight: sp.isBoss ? (sp.isCathedralBoss ? 2.7 : 2.5) : (sp.isGargoyle ? 1.35 : (isFloatingSprite ? 1.3 : 0.85)),
        alive: true,
        respawnTimer: 0,
        attackTimer: 1.5,
        telegraph: 0,
        hitFlash: 0,
        kbVx: 0,
        kbVz: 0,
        hitSquash: 0,
        paralyzeTimer: 0,
        electroMarkTimer: 0,
        electroMarkCooldown: 0,
        paralyzeSparkTimer: 0,
        provokedTimer: 0,
        phaseOffset: idx * 1.37
      });
    });
  }

  // Build initial active map's enemies at startup
  rebuildEnemiesForMap(getActiveMapId());

  function getEnemyCenterPos(en, out = new THREE.Vector3()) {
    return out.set(en.group.position.x, en.group.position.y + en.hitHeight, en.group.position.z);
  }

  function getForwardYaw(player) {
    const camYaw = hooks.getCameraYaw ? hooks.getCameraYaw() : (player.yaw + Math.PI);
    return camYaw + Math.PI;
  }

  function findBestTarget(originPos, preferredYaw, maxRange = 20.0) {
    const fwdX = Math.sin(preferredYaw);
    const fwdZ = Math.cos(preferredYaw);
    let best = null;
    let bestScore = Infinity;
    for (const en of enemies) {
      if (!en.alive) continue;
      const dx = en.group.position.x - originPos.x;
      const dz = en.group.position.z - originPos.z;
      const dist = Math.hypot(dx, dz);
      if (dist > maxRange) continue;
      const dot = dist > 0.01 ? (dx * fwdX + dz * fwdZ) / dist : 1;
      // Favor enemies roughly in front of the player/camera while keeping very close threats lockable
      const anglePenalty = (1 - Math.max(-0.4, dot)) * 6.5;
      const score = dist + anglePenalty;
      if (score < bestScore) {
        bestScore = score;
        best = en;
      }
    }
    return best;
  }

  function getMuzzleWorldPos(player, playerGroup, out = new THREE.Vector3()) {
    if (hooks.getScepterTipWorldPos) {
      const tip = hooks.getScepterTipWorldPos(out);
      if (tip) return tip;
    }
    const yaw = player ? player.yaw : 0;
    return out.set(
      playerGroup.position.x + Math.sin(yaw) * 0.85,
      playerGroup.position.y + 1.35,
      playerGroup.position.z + Math.cos(yaw) * 0.85
    );
  }

  function damageSingleEnemy(en, sourcePos, mult, energyGain, color, impactCfg = {}) {
    if (!en || !en.alive) return { hit: false, crit: false };
    const { atk, crit, st } = getCharStats(gameState.activeCharId);
    const isCrit = Math.random() < crit;
    const dmg = Math.round(atk * mult * (0.92 + Math.random() * 0.16) * (isCrit ? 1.65 : 1.0));
    en.hp = Math.max(0, en.hp - dmg);
    en.hitFlash = 0.16;
    en.hitSquash = 1.0;
    en.provokedTimer = Math.max(en.provokedTimer || 0, 5.5);

    if (!impactCfg.silentHitAudio) AudioFX.hit(isCrit);
    AudioFX.markCombatActivity(2.0);
    vfx.spawnHitSparkVFX(en.group.position, color, isCrit, impactCfg.sparkCount ?? null);
    const label = impactCfg.tag
      ? `${impactCfg.tag} ${dmg}`
      : (isCrit ? `💥 ${dmg}!` : `${dmg}`);
    hooks.showFloatingText(en.group.position, label, isCrit ? '#fde047' : color, isCrit ? 23 : 18);

    if (impactCfg.applyElectroMark) {
      en.electroMarkTimer = Math.max(en.electroMarkTimer, impactCfg.electroMarkDur ?? 6.0);
    }
    if (impactCfg.paralyzeDur && en.alive) {
      en.paralyzeTimer = Math.max(en.paralyzeTimer, en.isBoss ? impactCfg.paralyzeDur * 0.65 : impactCfg.paralyzeDur);
      en.telegraph = 0;
      en.telegraphOuter.material.opacity = 0;
      en.telegraphFill.material.opacity = 0;
    }

    if (!en.isBoss && (impactCfg.knockback ?? 6.2) > 0) {
      const dx = en.group.position.x - sourcePos.x;
      const dz = en.group.position.z - sourcePos.z;
      const len = Math.hypot(dx, dz) || 1;
      const impulse = impactCfg.knockback ?? 6.2;
      en.kbVx = (dx / len) * impulse;
      en.kbVz = (dz / len) * impulse;
    }

    if (energyGain > 0) {
      st.energy = Math.min(100, st.energy + energyGain);
    }

    // Trigger Electro Mark (感电雷印) bonus chain arc when hit by Electro normal attacks!
    if (impactCfg.canTriggerElectroMark && en.alive && en.electroMarkTimer > 0 && en.electroMarkCooldown <= 0) {
      en.electroMarkCooldown = 0.24;
      const markBonus = Math.round(atk * 0.42 * (0.94 + Math.random() * 0.12));
      en.hp = Math.max(0, en.hp - markBonus);
      st.energy = Math.min(100, st.energy + 6);
      AudioFX.electroChain();
      hooks.showFloatingText(en.group.position, `⚡ 感电 +${markBonus}`, '#e879f9', 16);

      // Jump a bonus chain lightning arc to a nearby enemy within 8.5m!
      let neighbor = null;
      let bestDist = 8.5;
      for (const other of enemies) {
        if (!other.alive || other === en) continue;
        const d = Math.hypot(other.group.position.x - en.group.position.x, other.group.position.z - en.group.position.z);
        if (d < bestDist) {
          bestDist = d;
          neighbor = other;
        }
      }
      if (neighbor) {
        const p1 = getEnemyCenterPos(en);
        const p2 = getEnemyCenterPos(neighbor);
        vfx.spawnChainArcVFX(p1, p2, { thickness: 0.048, jitter: 0.36, duration: 0.24, color: 0xe879f9 });
        damageSingleEnemy(neighbor, en.group.position, 0.55, 4, '#d8b4fe', {
          knockback: 2.2,
          sparkCount: 5,
          silentHitAudio: true
        });
      }
    }

    if (en.hp <= 0 && en.alive) {
      en.alive = false;
      en.group.visible = false;
      en.respawnTimer = en.isBoss ? 45 : 22;
      en.kbVx = 0;
      en.kbVz = 0;
      en.paralyzeTimer = 0;
      en.electroMarkTimer = 0;
      en.electroMarkMesh.visible = false;
      gameState.gems += en.gems;
      gameState.coins += en.coins;
      gameState.expBooks += en.isBoss ? 6 : 1;
      vfx.spawnExplorationFountainVFX(en.group.position, 0xfde047, en.isBoss ? 0xfb7185 : 0xfff5d6);
      AudioFX.chest();
      hooks.showToast(`击败 ${en.name}！获得 ✦${en.gems} 星辉石、${en.coins} 星辰币`);
      saveProgress();
      hooks.updateHUD();
    }

    if (!impactCfg.skipImpactFeedback) {
      const hitstop = isCrit ? (impactCfg.critHitstop ?? 0.036) : (impactCfg.hitstop ?? 0.0);
      const shake = isCrit ? (impactCfg.critShake ?? 0.12) : (impactCfg.shake ?? 0.045);
      if (hitstop > 0 || shake > 0) {
        hooks.onHitImpact && hooks.onHitImpact({ hitstop, shake, shakeDur: impactCfg.shakeDur ?? 0.14 });
      }
    }

    return { hit: true, crit: isCrit };
  }

  function dealDamageInRadius(centerPos, radius, mult, energyGain, color, impactCfg = {}) {
    const { st } = getCharStats(gameState.activeCharId);
    let hitAny = false;
    let anyCrit = false;

    enemies.forEach(en => {
      if (!en.alive) return;
      const dist = Math.hypot(en.group.position.x - centerPos.x, en.group.position.z - centerPos.z);
      if (dist <= radius + (en.isBoss ? 2.1 : 0.7)) {
        const res = damageSingleEnemy(en, centerPos, mult, 0, color, {
          ...impactCfg,
          skipImpactFeedback: true
        });
        if (res.hit) hitAny = true;
        if (res.crit) anyCrit = true;
      }
    });

    if (hitAny) {
      if (energyGain > 0) st.energy = Math.min(100, st.energy + energyGain);
      const hitstop = anyCrit ? (impactCfg.critHitstop ?? 0.042) : (impactCfg.hitstop ?? 0.0);
      const shake = anyCrit ? (impactCfg.critShake ?? 0.14) : (impactCfg.shake ?? 0.06);
      hooks.onHitImpact && hooks.onHitImpact({ hitstop, shake, shakeDur: impactCfg.shakeDur ?? 0.16 });
    }
    return hitAny;
  }

  // Cancel active Burst Q beam cleanly (on Shift Dash, form switch, or modal open)
  function cancelBurstBeam(player) {
    if (!player || !player.burstState) return false;
    player.burstState = null;
    player.burstTimer = 0;
    player.burstTickTimer = 0;
    AudioFX.stopBeamLoop();
    beamController.update({ state: null });
    hooks.onCombatAtmosphere && hooks.onCombatAtmosphere({ dimTarget: 0, beamLightIntensity: 0 });
    return true;
  }

  function cancelSkillEAim(player) {
    if (!player) return false;
    const wasAiming = player.aimingE || player.eKeyDown;
    player.eKeyDown = false;
    player.aimingE = false;
    player.aimEHoldTime = 0;
    AudioFX.stopAimLoop();
    aimReticle.hide();
    return wasAiming;
  }

  function triggerJumpOrGlide(player) {
    AudioFX.init();
    if (player.burstState) return;
    if (player.onGround) {
      player.vy = 11.4;
      player.onGround = false;
      player.gliding = false;
      AudioFX.jumpGlide(false);
    } else if (!player.gliding && player.stamina > 8) {
      player.gliding = true;
      AudioFX.jumpGlide(true);
    } else {
      player.gliding = false;
    }
  }

  function triggerDash(player, playerGroup) {
    AudioFX.init();
    // Right-click / Shift cancels Hold-E aiming cleanly without spending stamina
    if (player.aimingE) {
      cancelSkillEAim(player);
      hooks.showToast('已取消天穹落雷瞄准');
      return;
    }
    // Shift Dash cleanly interrupts Burst Q beam for high-agency combat mobility!
    if (player.burstState) {
      cancelBurstBeam(player);
      hooks.showFloatingText(playerGroup.position, '⚡ 闪避中断', '#e879f9', 16);
    }

    if (player.stamina < 18 || player.dashTimer > 0) return;
    player.stamina = Math.max(0, player.stamina - 18);
    player.dashTimer = 0.24;
    player.invulnTimer = 0.36;
    AudioFX.dash();
    vfx.spawnRingVFX(playerGroup.position, 0x9be2ff, 2.2, 0.26);

    let triggeredPerfect = false;
    enemies.forEach(en => {
      if (en.alive && en.telegraph > 0.08) {
        const dist = Math.hypot(en.group.position.x - playerGroup.position.x, en.group.position.z - playerGroup.position.z);
        if (dist < (en.isBoss ? 7.8 : 4.4)) {
          triggeredPerfect = true;
          const st = gameState.chars[gameState.activeCharId];
          st.energy = Math.min(100, st.energy + 25);
          hooks.showFloatingText(playerGroup.position, '✨ 极限闪避! +25能量', '#fde047', 19);
        }
      }
    });

    if (triggeredPerfect) {
      AudioFX.perfectDodge();
      vfx.spawnPerfectDodgeVFX(playerGroup.position);
      hooks.onPerfectDodge && hooks.onPerfectDodge();
    }
  }

  // Spawn a homing ranged Electro Orb projectile
  function spawnElectroOrbProjectile({ origin, targetEnemy, fallbackDir, lateralArc = 0, mult = 0.95, energyGain = 8, scale = 1.0 }) {
    const visual = vfx.createElectroOrbVisual(scale);
    visual.position.copy(origin);
    const vel = fallbackDir.clone().normalize().multiplyScalar(25.0);
    if (lateralArc !== 0) {
      const right = new THREE.Vector3(-fallbackDir.z, 0, fallbackDir.x).normalize();
      vel.addScaledVector(right, lateralArc * 9.0);
    }
    vel.y += 1.4;
    projectiles.push({
      mesh: visual,
      pos: origin.clone(),
      vel,
      target: targetEnemy,
      mult,
      energyGain,
      age: 0,
      maxAge: 0.95,
      sparkTimer: 0
    });
  }

  // ===========================================================================
  // NORMAL ATTACK: Electro Gemini 4-Hit Ranged Catalyst vs Forms 2-5 Slash
  // ===========================================================================
  function triggerAttack(player, playerGroup) {
    AudioFX.init();
    if (player.burstState || player.aimingE) return;
    if (player.attackTimer > 0.04) return;
    const { def } = getCharStats(gameState.activeCharId);

    // === ELECTRO GEMINI: 4-Hit Ranged Catalyst (Homing Orbs -> Twin Orbs -> Chain Arc -> Mini Thunder-Star) ===
    if (def.id === 'gemini') {
      const step = player.comboStep % 4;
      player.comboStep = (step + 1) % 4;
      player.comboResetTimer = 1.65;
      player.attackPoseStep = step;
      player.attackPoseDur = step === 3 ? 0.52 : (step === 2 ? 0.38 : 0.34);
      player.attackPoseTimer = player.attackPoseDur;
      player.attackTimer = step === 3 ? 0.36 : (step === 2 ? 0.27 : 0.23);

      const aimYaw = getForwardYaw(player);
      const target = findBestTarget(playerGroup.position, aimYaw, 20.0);
      if (target) {
        player.yaw = Math.atan2(
          target.group.position.x - playerGroup.position.x,
          target.group.position.z - playerGroup.position.z
        );
      } else {
        player.yaw = aimYaw;
      }

      const muzzle = getMuzzleWorldPos(player, playerGroup);
      const fwdDir = target
        ? getEnemyCenterPos(target).sub(muzzle).normalize()
        : new THREE.Vector3(Math.sin(player.yaw), -0.02, Math.cos(player.yaw)).normalize();

      AudioFX.electroOrb(step);

      if (step === 0) {
        // Hit 1: Crisp single homing Purple Electro Orb
        spawnElectroOrbProjectile({ origin: muzzle, targetEnemy: target, fallbackDir: fwdDir, mult: 0.96, energyGain: 8, scale: 1.0 });
        vfx.spawnHitSparkVFX(muzzle.clone().setY(muzzle.y - 0.9), 0xe879f9, false, 5);
      } else if (step === 1) {
        // Hit 2: Twin arcing homing Purple Electro Orbs
        spawnElectroOrbProjectile({ origin: muzzle, targetEnemy: target, fallbackDir: fwdDir, lateralArc: -1.0, mult: 0.64, energyGain: 5, scale: 0.88 });
        spawnElectroOrbProjectile({ origin: muzzle, targetEnemy: target, fallbackDir: fwdDir, lateralArc: 1.0, mult: 0.64, energyGain: 5, scale: 0.88 });
      } else if (step === 2) {
        // Hit 3: Instantaneous jagged Purple Chain Lightning Arc jumping up to 3 enemies!
        AudioFX.electroChain();
        if (target) {
          const hitPos = getEnemyCenterPos(target);
          vfx.spawnChainArcVFX(muzzle, hitPos, { thickness: 0.062, jitter: 0.42, duration: 0.25, color: 0xe879f9 });
          damageSingleEnemy(target, playerGroup.position, 1.24, 10, '#e879f9', {
            knockback: 4.5,
            canTriggerElectroMark: true,
            hitstop: 0.018,
            shake: 0.055
          });
          emitWorldImpact({ type: 'blast', origin: hitPos, radius: 2.4, damage: 85, impulse: 12 });

          // Jump up to 2 secondary enemies within 8.5m
          const visited = new Set([target]);
          let curSource = target;
          for (let j = 0; j < 2; j++) {
            let nextEn = null;
            let bestD = 8.5;
            for (const cand of enemies) {
              if (!cand.alive || visited.has(cand)) continue;
              const d = Math.hypot(cand.group.position.x - curSource.group.position.x, cand.group.position.z - curSource.group.position.z);
              if (d < bestD) {
                bestD = d;
                nextEn = cand;
              }
            }
            if (!nextEn) break;
            visited.add(nextEn);
            vfx.spawnChainArcVFX(getEnemyCenterPos(curSource), getEnemyCenterPos(nextEn), {
              thickness: 0.048,
              jitter: 0.38,
              duration: 0.25,
              color: 0xc084fc
            });
            damageSingleEnemy(nextEn, curSource.group.position, 0.86, 4, '#d8b4fe', {
              knockback: 3.5,
              canTriggerElectroMark: true,
              silentHitAudio: true,
              skipImpactFeedback: true
            });
            curSource = nextEn;
          }
        } else {
          // Empty-ground free-fire purple chain lightning whip straight ahead!
          const aimDir = new THREE.Vector3(Math.sin(player.yaw), -0.02, Math.cos(player.yaw)).normalize();
          const maxLen = 11.5;
          let endPt;
          const hitRes = hooks.raycastDestructible && hooks.raycastDestructible(muzzle, aimDir, maxLen);
          if (hitRes && hitRes.point) {
            endPt = hitRes.point.clone();
          } else {
            const clamped = clampToMapBounds(
              playerGroup.position.x + Math.sin(player.yaw) * maxLen,
              playerGroup.position.z + Math.cos(player.yaw) * maxLen
            );
            endPt = new THREE.Vector3(clamped.x, getWalkableFloorY(clamped.x, clamped.z) + 0.4, clamped.z);
          }
          vfx.spawnChainArcVFX(muzzle, endPt, { thickness: 0.060, jitter: 0.46, duration: 0.25, color: 0xe879f9 });
          vfx.spawnHitSparkVFX(endPt.clone().setY(endPt.y - 0.8), 0xe879f9, false, 7);
          emitWorldImpact({ type: 'blast', origin: endPt, radius: 2.4, damage: 85, impulse: 12 });
        }
      } else {
        // Hit 4 (Finisher): Mini falling Purple Sky Thunder-Star with crisp AoE shock!
        let dropPos;
        if (target) {
          dropPos = target.group.position.clone();
        } else {
          const clamped = clampToMapBounds(
            playerGroup.position.x + Math.sin(player.yaw) * 8.5,
            playerGroup.position.z + Math.cos(player.yaw) * 8.5
          );
          dropPos = new THREE.Vector3(clamped.x, getWalkableFloorY(clamped.x, clamped.z), clamped.z);
        }
        vfx.spawnMiniThunderStarVFX(dropPos);
        pendingEvents.push({
          delay: 0.14,
          fn: () => {
            AudioFX.electroStar && AudioFX.electroStar();
            dealDamageInRadius(dropPos, 3.8, 1.58, 12, '#e879f9', {
              hitstop: 0.032,
              critHitstop: 0.042,
              shake: 0.095,
              critShake: 0.14,
              knockback: 7.2,
              canTriggerElectroMark: true
            });
            emitWorldImpact({ type: 'blast', origin: dropPos, radius: 4.0, damage: 120, impulse: 16 });
            hooks.updateHUD();
          }
        });
      }
      hooks.updateHUD();
      return;
    }

    // === FORMS 2-5: Existing 3-hit melee crescent combo untouched ===
    const step = player.comboStep % 3;
    player.comboStep = (player.comboStep + 1) % 3;
    player.attackTimer = 0.28;
    AudioFX.slash(step);
    vfx.spawnSlashVFX(playerGroup.position, player.yaw, step, def);
    const mult = step === 2 ? 1.45 : (step === 1 ? 1.15 : 1.0);
    dealDamageInRadius(playerGroup.position, step === 2 ? 4.2 : 3.8, mult, 9, def.color, {
      hitstop: step === 2 ? 0.032 : 0.0,
      critHitstop: 0.040,
      shake: step === 2 ? 0.09 : 0.04,
      critShake: 0.13,
      knockback: step === 2 ? 9.2 : 5.8
    });
    emitWorldImpact({ type: 'blast', origin: playerGroup.position, radius: 4.0, damage: 80, impulse: 12 });
  }

  // ===========================================================================
  // SKILL E: Gemini Tap/Hold 天穹落雷 vs Forms 2-5 Skill E
  // ===========================================================================
  function executeGeminiThunderstrike(player, playerGroup, targetPos) {
    const { def, st } = getCharStats('gemini');
    if (st.skillCdLeft > 0) return;
    st.skillCdLeft = def.skillCd;
    player.skillAnimTimer = 0.68;
    player.skillAnimDur = 0.68;
    player.skillPoseType = 'thunder';

    const dx = targetPos.x - playerGroup.position.x;
    const dz = targetPos.z - playerGroup.position.z;
    if (Math.hypot(dx, dz) > 0.35) {
      player.yaw = Math.atan2(dx, dz);
    }

    const strikePos = targetPos.clone();
    strikePos.y = getWalkableFloorY(strikePos.x, strikePos.z);

    AudioFX.thunderStrike();
    vfx.spawnThunderstrikeVFX(strikePos);
    hooks.showFloatingText(playerGroup.position, `⚡ ${def.skillName}`, '#c4b5fd', 19);

    pendingEvents.push({
      delay: 0.16,
      fn: () => {
        hooks.onLightningFlash && hooks.onLightningFlash(strikePos, 1.05);
        hooks.onHitImpact && hooks.onHitImpact({ hitstop: 0.032, shake: 0.17, shakeDur: 0.24 });
        const hitAny = dealDamageInRadius(strikePos, 5.2, 2.95, 24, '#c4b5fd', {
          hitstop: 0.036,
          critHitstop: 0.044,
          shake: 0.16,
          critShake: 0.20,
          knockback: 7.5,
          paralyzeDur: 0.85,
          applyElectroMark: true,
          electroMarkDur: 6.0
        });
        if (!hitAny) {
          // Small ambient resonance energy refund on empty-ground practice strike
          st.energy = Math.min(100, st.energy + 8);
        }
        emitWorldImpact({ type: 'blast', origin: strikePos, radius: 6.2, damage: 260, impulse: 24 });
        hooks.updateHUD();
      }
    });
    hooks.updateHUD();
  }

  function onSkillEPress(player, playerGroup) {
    AudioFX.init();
    const { def, st } = getCharStats(gameState.activeCharId);
    if (def.id !== 'gemini') {
      triggerSkillE(player, playerGroup);
      return;
    }
    if (player.burstState || st.skillCdLeft > 0) return;
    player.eKeyDown = true;
    player.aimEHoldTime = 0;
    player.aimingE = false;
  }

  function onSkillERelease(player, playerGroup) {
    if (!player.eKeyDown) return;
    const wasAiming = player.aimingE;
    const aimedPos = player.aimEWorldPos.clone();
    cancelSkillEAim(player);

    if (gameState.activeCharId !== 'gemini' || player.burstState) return;
    const { st } = getCharStats('gemini');
    if (st.skillCdLeft > 0) return;

    if (wasAiming) {
      executeGeminiThunderstrike(player, playerGroup, aimedPos);
    } else {
      // Quick tap: smart-lock nearest enemy within 22m, or 8.5m ahead if no enemy
      const prefYaw = getForwardYaw(player);
      const target = findBestTarget(playerGroup.position, prefYaw, 22.0);
      let pos;
      if (target) {
        pos = target.group.position.clone();
      } else {
        const clamped = clampToMapBounds(
          playerGroup.position.x + Math.sin(prefYaw) * 8.5,
          playerGroup.position.z + Math.cos(prefYaw) * 8.5
        );
        pos = new THREE.Vector3(clamped.x, getWalkableFloorY(clamped.x, clamped.z), clamped.z);
      }
      executeGeminiThunderstrike(player, playerGroup, pos);
    }
  }

  // Instant Skill E (HUD button click or forms 2-5)
  function triggerSkillE(player, playerGroup) {
    AudioFX.init();
    const { def, st } = getCharStats(gameState.activeCharId);
    if (st.skillCdLeft > 0 || player.burstState) return;

    if (def.id === 'gemini') {
      cancelSkillEAim(player);
      const prefYaw = getForwardYaw(player);
      const target = findBestTarget(playerGroup.position, prefYaw, 22.0);
      let pos;
      if (target) {
        pos = target.group.position.clone();
      } else {
        const clamped = clampToMapBounds(
          playerGroup.position.x + Math.sin(prefYaw) * 8.5,
          playerGroup.position.z + Math.cos(prefYaw) * 8.5
        );
        pos = new THREE.Vector3(clamped.x, getWalkableFloorY(clamped.x, clamped.z), clamped.z);
      }
      executeGeminiThunderstrike(player, playerGroup, pos);
      return;
    }

    // === FORMS 2-5 untouched ===
    st.skillCdLeft = def.skillCd;
    if (player) {
      player.skillAnimTimer = 0.65;
      player.skillPoseType = 'cast';
    }
    AudioFX.skill();
    vfx.spawnSkillVFX(playerGroup.position, def, false);
    hooks.showFloatingText(playerGroup.position, def.skillName, def.color, 19);
    hooks.onHitImpact && hooks.onHitImpact({ hitstop: 0.0, shake: 0.10, shakeDur: 0.20 });

    if (def.id === 'rin') {
      CHARACTER_DEFS.forEach(c => {
        if (gameState.chars[c.id].unlocked) {
          const info = getCharStats(c.id);
          info.st.hp = Math.min(info.maxHp, info.st.hp + Math.round(info.maxHp * 0.30));
        }
      });
      hooks.showFloatingText(playerGroup.position, '💚 碧海星愈 +30% HP', '#4ade80', 17);
      dealDamageInRadius(playerGroup.position, 6.6, 1.75, 18, def.color, { hitstop: 0.032, shake: 0.12, knockback: 8.5 });
    } else if (def.id === 'mio') {
      dealDamageInRadius(playerGroup.position, 6.8, 2.6, 28, def.color, { hitstop: 0.035, shake: 0.14, knockback: 8.5 });
    } else if (def.id === 'hizuki') {
      dealDamageInRadius(playerGroup.position, 7.0, 2.7, 22, def.color, { hitstop: 0.035, shake: 0.14, knockback: 9.5 });
    } else {
      dealDamageInRadius(playerGroup.position, 6.4, 2.2, 20, def.color, { hitstop: 0.032, shake: 0.12, knockback: 8.5 });
    }
    emitWorldImpact({ type: 'blast', origin: playerGroup.position, radius: 6.0, damage: 220, impulse: 20 });
    hooks.updateHUD();
  }

  // ===========================================================================
  // BURST Q: Temporary UNLIMITED ENERGY (∞) — Instant back-to-back casting across all 5 forms!
  // ===========================================================================
  function triggerSkillQ(player, playerGroup) {
    AudioFX.init();
    const { def, st } = getCharStats(gameState.activeCharId);
    if (player.burstState) return;
    // Temporary unlimited Burst Q energy mode
    st.energy = 100;

    if (def.id === 'gemini') {
      cancelSkillEAim(player);
      st.energy = 100;

      // Retain 25% full-party heal per user specification
      CHARACTER_DEFS.forEach(c => {
        if (gameState.chars[c.id].unlocked) {
          const info = getCharStats(c.id);
          info.st.hp = Math.min(info.maxHp, info.st.hp + Math.round(info.maxHp * 0.25));
        }
      });
      hooks.showFloatingText(playerGroup.position, '⚡ 星穹煌雷恢复 +25% HP', '#c4b5fd', 18);

      const prefYaw = getForwardYaw(player);
      const target = findBestTarget(playerGroup.position, prefYaw, 26.0);
      const initYaw = target
        ? Math.atan2(target.group.position.x - playerGroup.position.x, target.group.position.z - playerGroup.position.z)
        : prefYaw;

      player.burstState = 'charge';
      player.burstTimer = 0;
      player.burstTickTimer = 0;
      player.burstYaw = initYaw;
      player.yaw = initYaw;
      player.gliding = false;
      player.attackTimer = 0;
      player.skillAnimTimer = 0;

      AudioFX.beamCharge();
      hooks.showBurstBanner(`杰米妮 · ${def.burstName}！`);
      vfx.spawnMagicCircleVFX(playerGroup.position, def, 4.4, 0.95);
      hooks.updateHUD();
      return;
    }

    // === FORMS 2-5 untouched (energy kept at 100 in temporary unlimited Burst Q mode) ===
    st.energy = 100;
    if (player) {
      player.skillAnimTimer = 0.98;
      player.skillPoseType = 'burst';
    }
    AudioFX.burst();
    hooks.showBurstBanner(`杰米妮 · ${def.burstName}！`);
    vfx.spawnSkillVFX(playerGroup.position, def, true);
    hooks.onHitImpact && hooks.onHitImpact({ hitstop: 0.044, shake: 0.24, shakeDur: 0.30 });

    if (def.id === 'rin') {
      CHARACTER_DEFS.forEach(c => {
        if (gameState.chars[c.id].unlocked) {
          const info = getCharStats(c.id);
          info.st.hp = Math.min(info.maxHp, info.st.hp + Math.round(info.maxHp * 0.50));
        }
      });
      dealDamageInRadius(playerGroup.position, 13.5, 3.9, 0, def.color, { hitstop: 0.042, shake: 0.22, knockback: 12.0 });
    } else if (def.id === 'hizuki') {
      dealDamageInRadius(playerGroup.position, 14.0, 6.2, 0, def.color, { hitstop: 0.045, shake: 0.24, knockback: 13.0 });
    } else if (def.id === 'mio') {
      dealDamageInRadius(playerGroup.position, 13.5, 6.5, 0, def.color, { hitstop: 0.045, shake: 0.24, knockback: 12.0 });
    } else {
      dealDamageInRadius(playerGroup.position, 13.0, 4.8, 0, def.color, { hitstop: 0.042, shake: 0.22, knockback: 12.0 });
    }
    emitWorldImpact({ type: 'blast', origin: playerGroup.position, radius: 11.0, damage: 320, impulse: 32 });
    hooks.updateHUD();
  }

  // Test all alive enemies inside the sustained beam capsule [origin -> origin + dir * length]
  function dealBeamLineDamage(origin, yaw, length, mult, isFinisher = false) {
    const dirX = Math.sin(yaw);
    const dirZ = Math.cos(yaw);
    let hitAny = false;
    let anyCrit = false;

    enemies.forEach(en => {
      if (!en.alive) return;
      const ex = en.group.position.x - origin.x;
      const ez = en.group.position.z - origin.z;
      const proj = ex * dirX + ez * dirZ;
      if (proj < -0.8 || proj > length + 1.8) return;
      const clamped = Math.max(0, Math.min(length, proj));
      const perp = Math.hypot(ex - dirX * clamped, ez - dirZ * clamped);
      const hitWidth = (isFinisher ? 2.8 : 2.25) + (en.isBoss ? 1.85 : 0.72);
      if (perp <= hitWidth) {
        const res = damageSingleEnemy(en, origin, mult, 0, isFinisher ? '#fde047' : '#c4b5fd', {
          knockback: isFinisher ? 11.5 : 2.6,
          applyElectroMark: true,
          electroMarkDur: 6.0,
          paralyzeDur: isFinisher ? 0.75 : 0.22,
          sparkCount: isFinisher ? 12 : 5,
          silentHitAudio: !isFinisher,
          skipImpactFeedback: true,
          tag: isFinisher ? '⚡ 过载' : null
        });
        if (res.hit) hitAny = true;
        if (res.crit) anyCrit = true;
      }
    });

    if (hitAny && isFinisher) {
      hooks.onHitImpact && hooks.onHitImpact({
        hitstop: anyCrit ? 0.045 : 0.036,
        shake: 0.24,
        shakeDur: 0.28
      });
    } else if (hitAny) {
      AudioFX.hit(anyCrit);
      hooks.onHitImpact && hooks.onHitImpact({ hitstop: 0, shake: 0.065, shakeDur: 0.12 });
    }
  }

  function traceBeamTerrainLength(origin, yaw) {
    const dirX = Math.sin(yaw);
    const dirZ = Math.cos(yaw);
    let len = BURST_BEAM_MAX_LEN;
    for (let d = 2.0; d <= BURST_BEAM_MAX_LEN; d += 1.2) {
      const sx = origin.x + dirX * d;
      const sz = origin.z + dirZ * d;
      const floorH = getWalkableFloorY(sx, sz);
      if (floorH > origin.y + 0.35) {
        len = Math.max(2.5, d);
        break;
      }
    }
    const tipX = origin.x + dirX * len;
    const tipZ = origin.z + dirZ * len;
    const tipGround = getWalkableFloorY(tipX, tipZ);
    const impactPos = new THREE.Vector3(tipX, Math.max(tipGround, origin.y - 0.9), tipZ);
    return { len, impactPos };
  }

  // Per-frame update for Electro projectiles, pending strikes, Hold-E reticle, and Burst Q beam
  function updateElectroCombat(dt, now, player, playerGroup, camYaw, keys) {
    // 1. Combo reset & pose timers
    if (player.comboResetTimer > 0) {
      player.comboResetTimer = Math.max(0, player.comboResetTimer - dt);
      if (player.comboResetTimer <= 0) player.comboStep = 0;
    }
    if (player.attackPoseTimer > 0) {
      player.attackPoseTimer = Math.max(0, player.attackPoseTimer - dt);
    }

    // 2. Pending timed strike events (dt-scaled, pause-safe)
    for (let i = pendingEvents.length - 1; i >= 0; i--) {
      pendingEvents[i].delay -= dt;
      if (pendingEvents[i].delay <= 0) {
        const ev = pendingEvents.splice(i, 1)[0];
        ev.fn();
      }
    }

    // 3. Homing Electro Orb projectiles
    for (let i = projectiles.length - 1; i >= 0; i--) {
      const p = projectiles[i];
      p.age += dt;
      let hit = false;

      if (p.target && p.target.alive) {
        const dest = getEnemyCenterPos(p.target);
        const toTarget = dest.sub(p.pos);
        const dist = toTarget.length();
        if (dist < (p.target.isBoss ? 2.1 : 1.05)) {
          hit = true;
          damageSingleEnemy(p.target, playerGroup.position, p.mult, p.energyGain, '#c4b5fd', {
            knockback: 3.6,
            canTriggerElectroMark: true,
            sparkCount: 6,
            shake: 0.035,
            critShake: 0.08
          });
          hooks.updateHUD();
        } else {
          const desiredVel = toTarget.normalize().multiplyScalar(28.0);
          p.vel.lerp(desiredVel, Math.min(1, dt * 11.5));
        }
      } else {
        // Check opportunistic collision with any enemy along free-fire flight path
        for (const en of enemies) {
          if (!en.alive) continue;
          const dist = getEnemyCenterPos(en).distanceTo(p.pos);
          if (dist < (en.isBoss ? 2.1 : 1.15)) {
            hit = true;
            damageSingleEnemy(en, playerGroup.position, p.mult, p.energyGain, '#c4b5fd', {
              knockback: 3.6,
              canTriggerElectroMark: true,
              sparkCount: 6,
              shake: 0.035,
              critShake: 0.08
            });
            hooks.updateHUD();
            break;
          }
        }
      }

      if (!hit) {
        const prevPos = p.pos.clone();
        const nextPos = prevPos.clone().addScaledVector(p.vel, dt);
        const stepVec = nextPos.clone().sub(prevPos);
        const stepDist = stepVec.length();

        if (stepDist > 0.001 && hooks.raycastDestructible) {
          const stepDir = stepVec.clone().divideScalar(stepDist);
          const structHit = hooks.raycastDestructible(prevPos, stepDir, stepDist);
          if (structHit && structHit.point) {
            const hitPt = structHit.point;
            vfx.spawnHitSparkVFX(hitPt.clone().setY(hitPt.y - 0.8), 0xe879f9, false, 7);
            emitWorldImpact({
              type: 'blast',
              origin: hitPt,
              radius: 2.3,
              damage: 72,
              impulse: 11
            });
            hit = true;
          }
        }

        if (!hit) {
          p.pos.copy(nextPos);
          p.mesh.position.copy(p.pos);
          if (p.mesh.userData.ring) {
            p.mesh.userData.ring.rotation.z += dt * 13;
            p.mesh.userData.ring.rotation.y += dt * 9;
          }
          if (p.mesh.userData.ring2) {
            p.mesh.userData.ring2.rotation.x -= dt * 11;
            p.mesh.userData.ring2.rotation.z -= dt * 8;
          }
          p.sparkTimer -= dt;
          if (p.sparkTimer <= 0) {
            p.sparkTimer = 0.038;
            vfx.spawnElectroTrailSpark(p.pos, Math.random() > 0.45);
          }

          const floorH = getWalkableFloorY(p.pos.x, p.pos.z);
          if (p.pos.y <= floorH + 0.12 || p.age >= p.maxAge) {
            vfx.spawnHitSparkVFX(new THREE.Vector3(p.pos.x, Math.max(floorH, p.pos.y - 0.8), p.pos.z), 0xa78bfa, false, 5);
            hit = true;
          }
        }
      }

      if (hit) {
        vfx.removeElectroOrbVisual(p.mesh);
        projectiles.splice(i, 1);
      }
    }

    // 4. Hold-E Ground Reticle Aiming State
    if (player.eKeyDown && gameState.activeCharId === 'gemini' && !player.burstState) {
      player.aimEHoldTime += dt;
      if (player.aimEHoldTime >= HOLD_E_THRESHOLD) {
        if (!player.aimingE) {
          player.aimingE = true;
          AudioFX.electroAim();
        }
        if (hooks.computeGroundAimPoint) {
          const res = hooks.computeGroundAimPoint(playerGroup, enemies);
          if (res && res.pos) {
            player.aimEWorldPos.copy(res.pos);
            aimReticle.show(player.aimEWorldPos, !!res.snapped);
            const dx = res.pos.x - playerGroup.position.x;
            const dz = res.pos.z - playerGroup.position.z;
            if (Math.hypot(dx, dz) > 0.4) {
              const targetYaw = Math.atan2(dx, dz);
              player.yaw += normalizeAngleDelta(targetYaw - player.yaw) * Math.min(1, dt * 12);
            }
          }
        }
      }
    }
    aimReticle.update(dt, now);

    // 5. Burst Q「星穹煌雷炮」1.0s Levitating Single-Hand Charge -> 2.5s Steerable Colossal Purple Lightning Torrent
    if (player.burstState) {
      const hoverLift = hooks.getHoverLift ? hooks.getHoverLift() : (player.burstState === 'charge' ? 0.85 : 1.08);
      const fwdOffset = player.burstState === 'beam' ? 0.42 : 0.32;
      const muzzleOrigin = hooks.getRightPalmWorldPos
        ? hooks.getRightPalmWorldPos(player.burstYaw, fwdOffset, new THREE.Vector3())
        : new THREE.Vector3(
            playerGroup.position.x + Math.sin(player.burstYaw) * 1.05,
            playerGroup.position.y + 1.38 + hoverLift,
            playerGroup.position.z + Math.cos(player.burstYaw) * 1.05
          );
      const casterGroundPos = new THREE.Vector3(
        playerGroup.position.x,
        getWalkableFloorY(playerGroup.position.x, playerGroup.position.z),
        playerGroup.position.z
      );

      if (player.burstState === 'charge') {
        player.burstTimer += dt;
        player.yaw = player.burstYaw;
        player.burstTurnRate = 0;
        const prog = Math.min(1, player.burstTimer / BURST_CHARGE_DUR);
        beamController.update({
          state: 'charge',
          timer: player.burstTimer,
          duration: BURST_CHARGE_DUR,
          origin: muzzleOrigin,
          casterGroundPos,
          yaw: player.burstYaw,
          dt,
          now
        });
        hooks.onCombatAtmosphere && hooks.onCombatAtmosphere({
          dimTarget: 0.86 * prog,
          beamLightIntensity: 6.5 + prog * 16.0,
          beamLightPos: muzzleOrigin
        });

        if (player.burstTimer >= BURST_CHARGE_DUR) {
          player.burstState = 'beam';
          player.burstTimer = 0;
          player.burstTickTimer = 0;
          AudioFX.startBeamLoop();
          hooks.onLightningFlash && hooks.onLightningFlash(muzzleOrigin, 1.35);
          hooks.onHitImpact && hooks.onHitImpact({ hitstop: 0.036, shake: 0.32, shakeDur: 0.34 });
        }
      } else if (player.burstState === 'beam') {
        player.burstTimer += dt;

        // Smooth interactive beam steering: follow camera aim direction AND/OR A/D keys at weighty 1.58 rad/s
        const prevYaw = player.burstYaw;
        const keyTurn = ((keys && (keys['KeyA'] || keys['ArrowLeft'])) ? 1 : 0) - ((keys && (keys['KeyD'] || keys['ArrowRight'])) ? 1 : 0);
        const maxStep = 1.58 * dt;
        if (keyTurn !== 0) {
          player.burstYaw += keyTurn * maxStep;
        } else if (typeof camYaw === 'number') {
          const desiredYaw = camYaw + Math.PI;
          const diff = normalizeAngleDelta(desiredYaw - player.burstYaw);
          const step = Math.max(-maxStep, Math.min(maxStep, diff * Math.min(1, dt * 6.5)));
          player.burstYaw += step;
        }
        player.burstTurnRate = dt > 0.0001 ? normalizeAngleDelta(player.burstYaw - prevYaw) / dt : 0;
        player.yaw = player.burstYaw;

        const { len, impactPos } = traceBeamTerrainLength(muzzleOrigin, player.burstYaw);
        player.burstBeamLen = len;
        player.burstImpactPos.copy(impactPos);

        beamController.update({
          state: 'beam',
          timer: player.burstTimer,
          duration: BURST_BEAM_DUR,
          origin: muzzleOrigin,
          casterGroundPos,
          yaw: player.burstYaw,
          length: len,
          impactPos,
          dt,
          now,
          getFloorY: getWalkableFloorY,
          onSkyBolt: bPos => {
            hooks.onLightningFlash && hooks.onLightningFlash(bPos, 0.78);
            hooks.onHitImpact && hooks.onHitImpact({ hitstop: 0, shake: 0.095, shakeDur: 0.14 });
            AudioFX.electroChain();
          }
        });
        hooks.onCombatAtmosphere && hooks.onCombatAtmosphere({
          dimTarget: 0.84,
          beamLightIntensity: 24.0 + Math.sin(now * 48) * 4.5,
          beamLightPos: muzzleOrigin
        });

        // Rapid sustained multi-hit ticks every 0.15s
        player.burstTickTimer -= dt;
        if (player.burstTickTimer <= 0) {
          player.burstTickTimer = BURST_TICK_INTERVAL;
          dealBeamLineDamage(muzzleOrigin, player.burstYaw, len, 0.46, false);
          emitWorldImpact({
            type: 'beam',
            origin: muzzleOrigin,
            yaw: player.burstYaw,
            length: len,
            radius: 3.4,
            damage: 145,
            impulse: 28
          });
          hooks.onHitImpact && hooks.onHitImpact({ hitstop: 0, shake: 0.055, shakeDur: 0.12 });
          hooks.updateHUD();
        }

        if (player.burstTimer >= BURST_BEAM_DUR) {
          // Final Cataclysmic Purple Overload Detonation along the full beam axis!
          AudioFX.stopBeamLoop();
          AudioFX.beamOverload();
          beamController.spawnOverloadDetonation(muzzleOrigin, player.burstYaw, len, getWalkableFloorY);
          const ovDirX = Math.sin(player.burstYaw);
          const ovDirZ = Math.cos(player.burstYaw);
          for (let k = 1; k <= 5; k++) {
            const dist = (k / 5) * len;
            const bx = muzzleOrigin.x + ovDirX * dist;
            const bz = muzzleOrigin.z + ovDirZ * dist;
            emitWorldImpact({
              type: 'blast',
              origin: new THREE.Vector3(bx, getWalkableFloorY(bx, bz) + 1.2, bz),
              radius: 6.5,
              damage: 340,
              impulse: 36
            });
          }
          hooks.onLightningFlash && hooks.onLightningFlash(impactPos, 1.45);
          dealBeamLineDamage(muzzleOrigin, player.burstYaw, len, 1.85, true);
          hooks.onHitImpact && hooks.onHitImpact({ hitstop: 0.042, shake: 0.30, shakeDur: 0.32 });

          player.burstState = null;
          player.burstTimer = 0;
          player.burstTickTimer = 0;
          player.burstTurnRate = 0;
          beamController.update({ state: null });
          hooks.onCombatAtmosphere && hooks.onCombatAtmosphere({ dimTarget: 0, beamLightIntensity: 0 });
          hooks.updateHUD();
        }
      }
    }
  }

  function updateVFX(dt) {
    vfx.update(dt);
  }

  function updateEnemies(dt, now, player, playerGroup) {
    let activeBoss = null;
    let inAggro = false;
    enemies.forEach(en => {
      if (!en.alive) {
        en.respawnTimer -= dt;
        if (en.respawnTimer <= 0) {
          en.alive = true;
          en.hp = en.maxHp;
          en.paralyzeTimer = 0;
          en.provokedTimer = 0;
          en.electroMarkTimer = 0;
          en.electroMarkMesh.visible = false;
          en.group.position.set(en.homeX, getWalkableFloorY(en.homeX, en.homeZ), en.homeZ);
          en.group.visible = true;
        }
        return;
      }

      // Electro Mark (感电雷印) countdown & hovering overhead sigil animation
      if (en.electroMarkCooldown > 0) en.electroMarkCooldown = Math.max(0, en.electroMarkCooldown - dt);
      if (en.electroMarkTimer > 0) {
        en.electroMarkTimer = Math.max(0, en.electroMarkTimer - dt);
        en.electroMarkMesh.visible = true;
        en.electroMarkMesh.rotation.y += dt * 3.2;
        en.electroMarkMesh.position.y = en.markHeight + Math.sin(now * 5.0 + en.phaseOffset) * 0.12;
        const pulse = 0.92 + Math.sin(now * 8.0) * 0.12;
        en.electroMarkMesh.scale.setScalar(en.electroMarkTimer < 0.8 ? pulse * (en.electroMarkTimer / 0.8) : pulse);
      } else {
        en.electroMarkMesh.visible = false;
      }

      // Smooth velocity-decayed knockback
      if (Math.hypot(en.kbVx, en.kbVz) > 0.05) {
        const clampedKb = clampToMapBounds(
          en.group.position.x + en.kbVx * dt,
          en.group.position.z + en.kbVz * dt,
          getActiveMapId() === 'sakura_town' ? 58 : null
        );
        en.group.position.x = clampedKb.x;
        en.group.position.z = clampedKb.z;
        en.group.position.y = getWalkableFloorY(en.group.position.x, en.group.position.z);
        const kbDamp = Math.exp(-dt * 8.5);
        en.kbVx *= kbDamp;
        en.kbVz *= kbDamp;
      }

      // Hit flash & elastic hit squash recovery
      if (en.hitFlash > 0) {
        en.hitFlash = Math.max(0, en.hitFlash - dt);
        if (en.body && en.body.material && en.body.material.emissive) {
          en.body.material.emissive.setHex(en.hitFlash > 0 ? 0xffffff : en.baseEmissiveHex);
          en.body.material.emissiveIntensity = en.hitFlash > 0 ? 1.45 : en.baseEmissiveInt;
        }
      }
      if (en.hitSquash > 0) {
        en.hitSquash = Math.max(0, en.hitSquash - dt * 5.2);
      }

      const dx = playerGroup.position.x - en.group.position.x;
      const dz = playerGroup.position.z - en.group.position.z;
      const dist = Math.hypot(dx, dz);
      const aggro = en.aggroRadius ?? (en.isBoss ? 22 : 13);

      if (en.provokedTimer > 0) {
        en.provokedTimer = Math.max(0, en.provokedTimer - dt);
        // Clear provoke early if player fled far out of pursuit range
        if (dist > aggro + 16) en.provokedTimer = 0;
      }

      if (en.isBoss && dist < (en.aggroRadius ? Math.max(20, en.aggroRadius + 6) : 26)) activeBoss = en;
      const isEnemyEngaged = (dist < aggro) || (en.provokedTimer > 0 && dist < aggro + 16);
      if (isEnemyEngaged) inAggro = true;

      // Paralyze stagger (from 天穹落雷 / Burst Q): jitter in place with crackling electric sparks & skip attack/chase!
      if (en.paralyzeTimer > 0) {
        en.paralyzeTimer = Math.max(0, en.paralyzeTimer - dt);
        en.bodyGroup.position.x = Math.sin(now * 68 + en.phaseOffset) * 0.06;
        en.bodyGroup.position.z = Math.cos(now * 74 + en.phaseOffset) * 0.06;
        en.paralyzeSparkTimer -= dt;
        if (en.paralyzeSparkTimer <= 0) {
          en.paralyzeSparkTimer = 0.22;
          vfx.spawnElectroTrailSpark(getEnemyCenterPos(en), true);
        }
        return;
      } else {
        en.bodyGroup.position.x = 0;
        en.bodyGroup.position.z = 0;
      }

      // Ambient enemy animations
      if (en.isBoss) {
        const spinBoost = 1 + en.telegraph * 3.8;
        if (en.coreCrystal) en.coreCrystal.rotation.y += dt * 1.1 * spinBoost;
        if (en.shieldOrbit) en.shieldOrbit.rotation.y += dt * 0.72 * spinBoost;
        if (en.bossHalo) en.bossHalo.rotation.z -= dt * 0.9 * spinBoost;
        en.bodyGroup.position.y = Math.sin(now * 2.2) * 0.22;
      } else if (en.isGargoyle) {
        const flare = isEnemyEngaged ? 0.24 : 0.0;
        en.bodyGroup.position.y = Math.sin(now * 2.8 + en.phaseOffset) * 0.20 + flare;
        if (en.shieldOrbit) en.shieldOrbit.rotation.z += dt * (isEnemyEngaged ? 1.8 : 0.65);
        if (en.wings) {
          const flap = Math.sin(now * (isEnemyEngaged ? 6.2 : 2.6) + en.phaseOffset) * (isEnemyEngaged ? 0.24 : 0.11);
          en.wings.forEach(w => {
            w.pivot.rotation.y = w.side * (-0.35 + flap);
          });
        }
      } else if (en.isFloatingSprite) {
        en.bodyGroup.position.y = Math.sin(now * 3.0 + en.phaseOffset) * 0.24;
        if (en.shieldOrbit) en.shieldOrbit.rotation.z += dt * 1.8;
      } else {
        const hopSin = Math.sin(now * 3.6 + en.phaseOffset);
        const hopLift = Math.max(0, hopSin);
        en.bodyGroup.position.y = hopLift * 0.34;
        const hitSquish = Math.sin(en.hitSquash * Math.PI) * 0.28;
        const stretchY = 1.0 + hopLift * 0.18 - Math.max(0, -hopSin) * 0.14 - hitSquish;
        const stretchXZ = 1.0 / Math.sqrt(Math.max(0.55, stretchY));
        en.bodyGroup.scale.set(stretchXZ, stretchY, stretchXZ);
      }

      if (isEnemyEngaged) {
        en.group.rotation.y = Math.atan2(dx, dz);
        const atkRange = en.isBoss ? 5.6 : 2.5;
        if (dist > atkRange) {
          const spd = en.isBoss ? 4.4 : 4.0;
          en.group.position.x += (dx / dist) * spd * dt;
          en.group.position.z += (dz / dist) * spd * dt;
          en.group.position.y = getWalkableFloorY(en.group.position.x, en.group.position.z);
          en.telegraph = 0;
          en.telegraphOuter.material.opacity = 0;
          en.telegraphFill.material.opacity = 0;
        } else {
          en.attackTimer -= dt;
          const warnWindow = en.isBoss ? 0.90 : 0.75;
          if (en.attackTimer <= warnWindow && en.attackTimer > 0) {
            en.telegraph = 1 - en.attackTimer / warnWindow;
            en.telegraphOuter.material.opacity = 0.88;
            if (en.isBoss) en.telegraphOuter.rotation.z += dt * 1.4;
            en.telegraphFill.material.opacity = 0.18 + en.telegraph * 0.34;
            en.telegraphFill.scale.setScalar(0.12 + en.telegraph * 0.88);
          }
          if (en.attackTimer <= 0) {
            en.attackTimer = en.isBoss ? 2.65 : 2.1;
            en.telegraph = 0;
            en.telegraphOuter.material.opacity = 0;
            en.telegraphFill.material.opacity = 0;
            vfx.spawnRingVFX(en.group.position, 0xf43f5e, en.isBoss ? 6.8 : 3.2, 0.38);
            if (dist < atkRange + 1.4 && player.invulnTimer <= 0) {
              const active = getCharStats(gameState.activeCharId);
              // Stagger immunity & 60% damage reduction during Burst Q channeling
              const incoming = player.burstState ? Math.round(en.atk * 0.4) : en.atk;
              active.st.hp = Math.max(0, active.st.hp - incoming);
              hooks.showFloatingText(playerGroup.position, player.burstState ? `霸体 -${incoming}` : `-${incoming}`, '#fb7185', 20);
              hooks.onHitImpact && hooks.onHitImpact({ hitstop: 0.0, shake: en.isBoss ? 0.16 : 0.08, shakeDur: 0.16 });
              AudioFX.playerHurt();
              if (active.st.hp <= 0) {
                cancelBurstBeam(player);
                cancelSkillEAim(player);
                healWholeParty();
                const defSpawn = getActiveMapDef().defaultSpawn || { x: 0, z: 12 };
                playerGroup.position.set(defSpawn.x, getWalkableFloorY(defSpawn.x, defSpawn.z), defSpawn.z);
                hooks.showToast(`星穹之力暂竭，已返回${getActiveMapId() === 'notre_dame' ? '圣母院前广场' : '樱花广场'}并恢复满血！`);
              }
              hooks.updateHUD();
            }
          }
        }
      } else {
        en.telegraph = 0;
        en.telegraphOuter.material.opacity = 0;
        en.telegraphFill.material.opacity = 0;
      }
    });
    return { activeBoss, inAggro };
  }

  return {
    enemies,
    rebuildEnemiesForMap,
    vfx,
    spawnRingVFX: vfx.spawnRingVFX,
    spawnSlashVFX: vfx.spawnSlashVFX,
    triggerJumpOrGlide,
    triggerDash,
    triggerAttack,
    onSkillEPress,
    onSkillERelease,
    cancelSkillEAim,
    cancelBurstBeam,
    triggerSkillE,
    triggerSkillQ,
    updateElectroCombat,
    updateVFX,
    updateEnemies
  };
}
