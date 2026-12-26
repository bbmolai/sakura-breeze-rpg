// Main entry point: bootstraps all ES modules, input controls, Electro Gemini aiming/burst hooks, physics & loop

import * as THREE from 'three';
import {
  CHARACTER_DEFS,
  MAP_DEFS,
  getActiveMapDef,
  getActiveMapId,
  getWalkableFloorY,
  setActiveMapId
} from './config.js';
import {
  gameState,
  healWholeParty,
  loadSave,
  saveProgress,
  setPlayerPoseProvider
} from './state.js';
import { AudioFX } from './audio.js';
import { createRendererPipeline } from './renderer.js';
import { createAssetLoader } from './asset-loader.js';
import { createWorld } from './world.js';
import { createNotreDameWorld } from './world-notre-dame.js';
import { enhanceCathedralLimestoneMaterial } from './notre-dame-shaders.js';
import { createTitleStage } from './title-stage.js';
import { createCharacterController } from './character.js';
import { createCameraController } from './camera.js';
import { createCombatSystem, BURST_CHARGE_DUR } from './combat.js';
import { createUIController } from './ui.js';

function boot() {
  loadSave();

  let ui = null;
  let cameraCtrl = null;

  // Restore persisted display & camera settings (sensitivity + Bloom + Quality Tier; separate from game save DB)
  const DISPLAY_PREFS_KEY = 'sakura_breeze_display_prefs_v1';
  function loadDisplayPrefs() {
    try {
      const raw = localStorage.getItem(DISPLAY_PREFS_KEY);
      if (!raw) return { camSensitivity: 1.0, bloomEnabled: true, bloomScale: 1.0, qualityTier: 'auto' };
      const p = JSON.parse(raw);
      const qPref = (p.qualityTier === 'high' || p.qualityTier === 'low' || p.qualityTier === 'auto')
        ? p.qualityTier
        : 'auto';
      return {
        camSensitivity: typeof p.camSensitivity === 'number' ? Math.max(0.4, Math.min(2.2, p.camSensitivity)) : 1.0,
        bloomEnabled: p.bloomEnabled !== false,
        bloomScale: typeof p.bloomScale === 'number' ? Math.max(0.2, Math.min(1.5, p.bloomScale)) : 1.0,
        qualityTier: qPref
      };
    } catch (e) {
      return { camSensitivity: 1.0, bloomEnabled: true, bloomScale: 1.0, qualityTier: 'auto' };
    }
  }
  const initDisplayPrefs = loadDisplayPrefs();
  let qualityTierPreference = initDisplayPrefs.qualityTier;

  const container = document.getElementById('game-container');
  const pipeline = createRendererPipeline(container, {
    initialQualityTier: initDisplayPrefs.qualityTier,
    onTimeThemeApplied: (idx, theme) => ui && ui.syncTimeModeUI(idx, theme)
  });

  // Production PBR streaming asset loader (KTX2 + Meshopt + priority zones + LOD + CSM + COL_ collider hooks)
  let cathedralFragmentsPromise = null;
  let cathedralFragmentsReady = false;

  function ensureCathedralFragmentsLoaded() {
    if (cathedralFragmentsReady) return Promise.resolve(true);
    if (cathedralFragmentsPromise) return cathedralFragmentsPromise;
    cathedralFragmentsPromise = assetLoader
      .loadOnDemandEntry('cathedral_fragments', 'notre_dame')
      .then(res => {
        if (res && res.scene) {
          notreDameWorld.attachCathedralFragmentsGlb?.(res.scene);
          cathedralFragmentsReady = true;
          return true;
        }
        cathedralFragmentsPromise = null;
        return false;
      })
      .catch(() => {
        cathedralFragmentsPromise = null;
        return false;
      });
    return cathedralFragmentsPromise;
  }

  const assetLoader = createAssetLoader(pipeline.scene, pipeline.renderer, {
    onMaterialReady: mat => {
      if (mat && mat.name === 'Cathedral_Limestone' && mat.aoMap) {
        enhanceCathedralLimestoneMaterial(mat);
      }
      pipeline.registerMaterial(mat);
    },
    onAssetLoaded: (entry, wrapper) => {
      if (entry && entry.cathedralDestructible) {
        notreDameWorld.attachCathedralGlb?.(wrapper);
      }
    },
    onReplaceProcedural: ids => {
      if (!Array.isArray(ids)) return;
      for (const id of ids) {
        notreDameWorld.hideProceduralById?.(id);
      }
    },
    onColliderLoaded: ({ box, name, mapId }) => {
      if ((mapId || 'notre_dame') === 'notre_dame') {
        notreDameWorld.registerGlbCollider?.(box, name);
      }
    }
  });
  assetLoader.setQuality(pipeline.getQualityTier());
  let lastSyncedAssetEnvScale = -1;

  // Ensure config's activeMapId matches persisted save before combat/worlds bootstrap
  const initialMapId = (gameState.activeMapId === 'sakura_town' || gameState.activeMapId === 'notre_dame')
    ? gameState.activeMapId
    : 'notre_dame';
  setActiveMapId(initialMapId);
  gameState.activeMapId = initialMapId;

  const sakuraWorld = createWorld(pipeline.scene);
  const notreDameWorld = createNotreDameWorld(pipeline.scene, {
    getFloorY: (x, z) => getWalkableFloorY(x, z, 'notre_dame'),
    onHeavyImpact: (_pos, power) => cameraCtrl && cameraCtrl.addShake(0.06 + power * 0.14, 0.22)
  });
  let activeWorld = initialMapId === 'sakura_town' ? sakuraWorld : notreDameWorld;
  sakuraWorld.setActive(initialMapId === 'sakura_town');
  notreDameWorld.setActive(initialMapId === 'notre_dame');

  // Haute-couture Gothic Title Screen 3D Stage (real Notre-Dame interior nave mirror, astrolabe, dais, god-rays, folios)
  const titleStage = createTitleStage(pipeline.scene, pipeline.renderer);
  titleStage.setVisible(initialMapId === 'notre_dame');

  const titleState = {
    introT: initialMapId === 'notre_dame' ? 0 : 1,
    introDuration: 3.2,
    introPhase: initialMapId === 'notre_dame' ? 'diving' : 'ready',
    introSkipActive: false,
    hasCompletedInitialIntro: initialMapId !== 'notre_dame',
    atriumOpen: false,
    atriumMix: 0,
    hoverTarget: 0,
    hoverBoost: 0,
    entering: false,
    enterT: 0,
    enterDuration: 1.1,
    mouseNdcX: 0,
    mouseNdcY: 0,
    stagedInNave: false,
    savedGameplayPose: null
  };

  // Initialize Rapier3D WASM physics asynchronously at boot (non-blocking)
  notreDameWorld.destructible.initPhysics();

  const player = {
    vx: 0,
    vy: 0,
    vz: 0,
    yaw: Math.PI,
    onGround: true,
    gliding: false,
    stamina: 100,
    dashTimer: 0,
    invulnTimer: 0,
    comboStep: 0,
    comboResetTimer: 0,
    attackTimer: 0,
    attackPoseTimer: 0,
    attackPoseDur: 0.34,
    attackPoseStep: 0,
    skillAnimTimer: 0,
    skillAnimDur: 0.68,
    skillPoseType: '',
    eKeyDown: false,
    aimingE: false,
    aimEHoldTime: 0,
    aimEWorldPos: new THREE.Vector3(),
    burstState: null,
    burstTimer: 0,
    burstTickTimer: 0,
    burstYaw: Math.PI,
    burstTurnRate: 0,
    burstBeamLen: 26,
    burstImpactPos: new THREE.Vector3(),
    walkPhase: 0,
    sprinting: false,
    strolling: false,
    currentSpeed: 0,
    moveHoldTime: 0,
    stopAnimTimer: 0,
    wasRunningFast: false
  };

  const character = createCharacterController(pipeline.scene, {
    showToast: msg => ui && ui.showToast(msg),
    onModelStateChange: () => {
      pipeline.syncSceneMaterials(playerGroup);
      ui && ui.updateModelUI();
    },
    onLoadingProgress: (visible, text, pct) => {
      if (ui) ui.updateLoadingProgress(visible, text, pct);
      else {
        const el = document.getElementById('model-loader-pill');
        const txt = document.getElementById('model-loader-text');
        const bar = document.getElementById('model-loader-bar');
        if (el) el.classList.toggle('visible', !!visible);
        if (txt && text) txt.textContent = text;
        if (bar && typeof pct === 'number') bar.style.width = `${Math.max(5, Math.min(100, pct))}%`;
      }
    }
  });
  const { playerGroup } = character;

  // Live cursor tracking for effortless Hold-E ground thunder-reticle aiming
  const aimRaycaster = new THREE.Raycaster();
  const mouseNdc = new THREE.Vector2(0, 0.04);
  let hasMouseMoved = false;
  window.addEventListener('mousemove', e => {
    mouseNdc.x = (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
    mouseNdc.y = -(e.clientY / Math.max(1, window.innerHeight)) * 2 + 1;
    hasMouseMoved = true;
  }, { passive: true });

  let hitstopTimer = 0;
  let bulletTimeTimer = 0;

  function computeGroundAimPoint(pGroup, enemiesList) {
    const mapId = getActiveMapId();
    const bounds = getActiveMapDef().bounds;
    const locked = cameraCtrl && cameraCtrl.isPointerLocked();
    const ndc = (locked || !hasMouseMoved) ? new THREE.Vector2(0, 0.06) : mouseNdc;
    aimRaycaster.setFromCamera(ndc, pipeline.camera);
    const ro = aimRaycaster.ray.origin;
    const rd = aimRaycaster.ray.direction;

    let hitPos = null;
    let prevDist = 2.5;
    for (let d = 3.0; d <= 36.0; d += 0.6) {
      const x = ro.x + rd.x * d;
      const y = ro.y + rd.y * d;
      const z = ro.z + rd.z * d;
      const floorY = getWalkableFloorY(x, z, mapId);
      if (y <= floorY) {
        // Binary refine intersection for crisp ground lock
        let lo = prevDist;
        let hi = d;
        for (let k = 0; k < 4; k++) {
          const mid = (lo + hi) * 0.5;
          const mx = ro.x + rd.x * mid;
          const my = ro.y + rd.y * mid;
          const mz = ro.z + rd.z * mid;
          if (my <= getWalkableFloorY(mx, mz, mapId)) hi = mid;
          else lo = mid;
        }
        const fx = ro.x + rd.x * hi;
        const fz = ro.z + rd.z * hi;
        hitPos = new THREE.Vector3(fx, getWalkableFloorY(fx, fz, mapId), fz);
        break;
      }
      prevDist = d;
    }

    if (!hitPos) {
      // Fallback: 11m forward along camera ground look direction
      const fwdYaw = (cameraCtrl ? cameraCtrl.camCtrl.yaw : 0) + Math.PI;
      const fx = pGroup.position.x + Math.sin(fwdYaw) * 11.0;
      const fz = pGroup.position.z + Math.cos(fwdYaw) * 11.0;
      hitPos = new THREE.Vector3(fx, getWalkableFloorY(fx, fz, mapId), fz);
    }

    // Clamp aiming radius cleanly to [2.6m .. 24.0m] around Gemini & within active map bounds
    const dx = hitPos.x - pGroup.position.x;
    const dz = hitPos.z - pGroup.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 24.0) {
      hitPos.x = pGroup.position.x + (dx / dist) * 24.0;
      hitPos.z = pGroup.position.z + (dz / dist) * 24.0;
    } else if (dist < 2.6 && dist > 0.01) {
      hitPos.x = pGroup.position.x + (dx / dist) * 2.6;
      hitPos.z = pGroup.position.z + (dz / dist) * 2.6;
    }
    hitPos.x = Math.max(bounds.minX, Math.min(bounds.maxX, hitPos.x));
    hitPos.z = Math.max(bounds.minZ, Math.min(bounds.maxZ, hitPos.z));
    hitPos.y = getWalkableFloorY(hitPos.x, hitPos.z, mapId);

    // Gentle magnetic snap onto alive enemies within 2.8m of the reticle
    let snapped = false;
    let bestD = 2.8;
    for (const en of enemiesList) {
      if (!en.alive) continue;
      const d = Math.hypot(en.group.position.x - hitPos.x, en.group.position.z - hitPos.z);
      if (d < bestD) {
        bestD = d;
        hitPos.copy(en.group.position);
        snapped = true;
      }
    }
    return { pos: hitPos, snapped };
  }

  const combat = createCombatSystem(pipeline.scene, {
    showFloatingText: (pos, text, color, size) => ui && ui.showFloatingText(pos, text, color, size),
    showToast: msg => ui && ui.showToast(msg),
    showBurstBanner: text => ui && ui.showBurstBanner(text),
    updateHUD: () => ui && ui.updateHUD(),
    getCameraYaw: () => (cameraCtrl ? cameraCtrl.camCtrl.yaw : Math.PI),
    getScepterTipWorldPos: out => character.getScepterTipWorldPos(out),
    getRightPalmWorldPos: (aimYaw, fwdOffset, out) => character.getRightPalmWorldPos(aimYaw, fwdOffset, out),
    getHoverLift: () => character.getHoverLift(),
    computeGroundAimPoint,
    onCombatAtmosphere: opts => pipeline.setCombatAtmosphere(opts),
    onLightningFlash: (pos, strength) => pipeline.triggerLightningFlash(pos, strength),
    onHitImpact: ({ hitstop = 0, shake = 0, shakeDur = 0.16 } = {}) => {
      if (hitstop > 0) hitstopTimer = Math.max(hitstopTimer, hitstop);
      if (shake > 0 && cameraCtrl) cameraCtrl.addShake(shake, shakeDur);
    },
    onPerfectDodge: () => {
      bulletTimeTimer = 0.25;
      cameraCtrl && cameraCtrl.addShake(0.08, 0.16);
    },
    onWorldImpact: payload => {
      if (getActiveMapId() !== 'notre_dame' || !payload) {
        return { destroyedCount: 0, energyGain: 0 };
      }
      ensureCathedralFragmentsLoaded();
      const ds = notreDameWorld.destructible;
      if (payload.type === 'beam') {
        const res = ds.applyBeamCorridor(
          payload.origin,
          payload.yaw,
          payload.length,
          payload.radius,
          payload.damage,
          payload.impulse
        );
        if (res.destroyed > 0) pipeline.syncSceneMaterials(notreDameWorld.root);
        return { destroyedCount: res.destroyed || 0, energyGain: res.energyGain || 0 };
      }
      const opts = { glassBonus: true };
      if (payload.dir) opts.dirBias = payload.dir;
      const res = ds.applyBlastImpulse(
        payload.origin,
        payload.radius,
        payload.damage,
        payload.impulse,
        opts
      );
      if (res.destroyed > 0) pipeline.syncSceneMaterials(notreDameWorld.root);
      return { destroyedCount: res.destroyed || 0, energyGain: res.energyGain || 0 };
    },
    raycastDestructible: (origin, dir, maxDist) => {
      if (getActiveMapId() !== 'notre_dame') return null;
      return notreDameWorld.destructible.raycastDestructible(origin, dir, maxDist);
    }
  });

  cameraCtrl = createCameraController(pipeline.camera, pipeline.renderer.domElement, {
    isGameplayActive: () => gameState.started && !(ui && ui.isAnyModalOpen()),
    isPhotoMode: () => !!(ui && ui.isPhotoMode()),
    onUserInteract: () => AudioFX.init(),
    onPrimaryClick: () => combat.triggerAttack(player, playerGroup),
    onSecondaryClick: () => combat.triggerDash(player, playerGroup),
    onCameraModeChange: (freeLook, locked) => ui && ui.updateCameraModeBadge(freeLook, locked)
  });

  function saveDisplayPrefs() {
    try {
      const bc = pipeline.getBloomConfig();
      localStorage.setItem(DISPLAY_PREFS_KEY, JSON.stringify({
        camSensitivity: cameraCtrl.getSensitivity(),
        bloomEnabled: bc.enabled,
        bloomScale: bc.intensityScale,
        qualityTier: qualityTierPreference
      }));
    } catch (e) {}
  }

  function applyQualityTier(pref) {
    const normalizedPref = (pref === 'high' || pref === 'low' || pref === 'auto') ? pref : 'auto';
    qualityTierPreference = normalizedPref;
    const applied = pipeline.setQualityTier(normalizedPref);
    assetLoader.setQuality(applied);
    saveDisplayPrefs();
    return applied;
  }

  cameraCtrl.setSensitivity(initDisplayPrefs.camSensitivity);
  pipeline.setBloomConfig({ enabled: initDisplayPrefs.bloomEnabled, intensityScale: initDisplayPrefs.bloomScale });

  // CRITICAL SAVE SAFETY: Always report Gemini's real gameplay pose (never the temporary nave dais title pose!)
  setPlayerPoseProvider(() => {
    if (!gameState.started && titleState.stagedInNave && titleState.savedGameplayPose) {
      const sp = titleState.savedGameplayPose;
      return {
        x: Number(sp.x.toFixed(2)),
        y: Number(sp.y.toFixed(2)),
        z: Number(sp.z.toFixed(2)),
        yaw: Number(sp.yaw.toFixed(3))
      };
    }
    return {
      x: Number(playerGroup.position.x.toFixed(2)),
      y: Number(playerGroup.position.y.toFixed(2)),
      z: Number(playerGroup.position.z.toFixed(2)),
      yaw: Number(player.yaw.toFixed(3))
    };
  });

  function syncTitleIntroPhase() {
    const nextPhase = titleState.introT < 0.58
      ? 'diving'
      : (titleState.introT < 0.95 ? 'revealing' : 'ready');
    if (nextPhase === 'ready') {
      titleState.hasCompletedInitialIntro = true;
    }
    titleState.introPhase = nextPhase;
    if (ui) ui.setTitleIntroPhase(nextPhase);
  }

  function skipTitleIntro(instant = false) {
    if (gameState.started || titleState.entering) return;
    if (instant) {
      titleState.introT = 1;
      titleState.introSkipActive = false;
      titleState.hasCompletedInitialIntro = true;
      syncTitleIntroPhase();
    } else if (titleState.introT < 1) {
      titleState.introSkipActive = true;
    }
  }

  function stageTitleHeroForMap(mapId) {
    if (gameState.started) return;
    if (mapId === 'notre_dame') {
      const heroPose = titleStage.getHeroStagePose();
      titleState.stagedInNave = true;
      playerGroup.position.set(heroPose.x, heroPose.y, heroPose.z);
      playerGroup.rotation.y = heroPose.yaw;
      titleStage.setVisible(true);
      pipeline.setTitleAtmosphere && pipeline.setTitleAtmosphere(1, 0);
      if (titleState.hasCompletedInitialIntro) {
        titleState.introT = 1;
        titleState.introSkipActive = false;
      }
      syncTitleIntroPhase();
    } else {
      titleState.stagedInNave = false;
      titleStage.setVisible(false);
      pipeline.setTitleAtmosphere && pipeline.setTitleAtmosphere(0, 0);
      if (titleState.savedGameplayPose) {
        const sp = titleState.savedGameplayPose;
        playerGroup.position.set(sp.x, sp.y, sp.z);
        player.yaw = sp.yaw;
        playerGroup.rotation.y = sp.yaw;
      }
      titleState.introT = 1;
      titleState.introSkipActive = false;
      syncTitleIntroPhase();
    }
  }

  function restoreGameplayPose(mapId = getActiveMapId()) {
    const defSpawn = MAP_DEFS[mapId].defaultSpawn;
    const sp = titleState.savedGameplayPose || (gameState.mapPositions && gameState.mapPositions[mapId]) || defSpawn;
    const bounds = MAP_DEFS[mapId].bounds;
    const maxZForPose = mapId === 'sakura_town' ? 76 : bounds.maxZ;
    const px = Math.max(bounds.minX, Math.min(bounds.maxX, typeof sp.x === 'number' ? sp.x : defSpawn.x));
    const pz = Math.max(bounds.minZ, Math.min(maxZForPose, typeof sp.z === 'number' ? sp.z : defSpawn.z));
    const fy = getWalkableFloorY(px, pz, mapId);
    const py = Math.max(fy, typeof sp.y === 'number' ? sp.y : fy);
    const pYaw = typeof sp.yaw === 'number' ? sp.yaw : defSpawn.yaw;

    titleState.stagedInNave = false;
    playerGroup.position.set(px, py, pz);
    player.yaw = pYaw;
    playerGroup.rotation.y = pYaw;
    player.vy = 0;
    player.onGround = true;
    player.gliding = false;
    player.currentSpeed = 0;
    gameState.playerPos = { x: px, y: py, z: pz, yaw: pYaw };
  }

  function beginEnterGameplay() {
    if (gameState.started || titleState.entering) return;
    titleState.entering = true;
    titleState.enterT = 0;
    titleState.introSkipActive = false;
    titleState.introT = 1;
    titleState.hasCompletedInitialIntro = true;
    titleState.enterDuration = getActiveMapId() === 'notre_dame' ? 1.1 : 0.65;
    syncTitleIntroPhase();
  }

  function finalizeEnterGameplay() {
    const mapId = getActiveMapId();
    const wasStagedInNave = titleState.stagedInNave;
    titleState.entering = false;
    titleState.enterT = 0;
    titleState.atriumOpen = false;
    titleState.atriumMix = 0;
    titleState.hoverTarget = 0;
    titleState.hoverBoost = 0;
    titleStage.setVisible(false);
    pipeline.setTitleAtmosphere && pipeline.setTitleAtmosphere(0, 0);
    restoreGameplayPose(mapId);
    gameState.started = true;
    if (mapId === 'notre_dame') {
      // On-demand lazy load of Cell Fracture shard pack only after entering Notre-Dame gameplay
      setTimeout(() => ensureCathedralFragmentsLoaded(), 350);
    }
    cameraCtrl.enterExplorationView(player, playerGroup, wasStagedInNave);
    ui.completeEnterGame();
  }

  let currentInteractable = null;

  function checkInteractables() {
    currentInteractable = null;
    const px = playerGroup.position.x;
    const pz = playerGroup.position.z;

    for (const ch of activeWorld.chestObjects) {
      if (ch.opened) continue;
      if (Math.hypot(ch.def.x - px, ch.def.z - pz) < 3.4) {
        currentInteractable = { type: 'chest', icon: 'chest', obj: ch, label: '[F] 开启闪光宝箱' };
        break;
      }
    }
    if (!currentInteractable) {
      for (const wm of activeWorld.waypointMeshes) {
        if (Math.hypot(wm.wp.x - px, wm.wp.z - pz) < 3.6) {
          const unlocked = gameState.unlockedWaypoints.includes(wm.wp.id);
          currentInteractable = {
            type: 'waypoint',
            icon: unlocked ? 'sparkle' : 'waypoint',
            obj: wm,
            label: unlocked ? '[F] 锚点共鸣（恢复全形态生命）' : `[F] 激活 ${wm.wp.name}`
          };
          break;
        }
      }
    }
    return currentInteractable;
  }

  function triggerInteract() {
    if (!currentInteractable || player.burstState) return;
    AudioFX.init();
    if (currentInteractable.type === 'chest') {
      const ch = currentInteractable.obj;
      ch.opened = true;
      ch.group.visible = false;
      if (!gameState.openedChests.includes(ch.def.id)) {
        gameState.openedChests.push(ch.def.id);
      }
      gameState.gems += ch.def.gems;
      gameState.coins += ch.def.coins;
      gameState.expBooks += 2;
      AudioFX.chest();
      combat.vfx.spawnExplorationFountainVFX(ch.group.position, 0xfde047, 0xfff5d6);
      ui.showToast(`开启宝箱！获得 ✦${ch.def.gems} 星辉石、${ch.def.coins} 星辰币、经验书×2`);
      saveProgress();
      ui.updateHUD();
    } else if (currentInteractable.type === 'waypoint') {
      const wp = currentInteractable.obj.wp;
      const isNew = !gameState.unlockedWaypoints.includes(wp.id);
      if (isNew) {
        gameState.unlockedWaypoints.push(wp.id);
        gameState.gems += 80;
        ui.showToast(`已激活 ${wp.name}！获得 ✦80 星辉石`);
      } else {
        ui.showToast('锚点共鸣完成，杰米妮全形态生命值已恢复');
      }
      healWholeParty();
      AudioFX.chest();
      combat.vfx.spawnExplorationFountainVFX(currentInteractable.obj.group.position, 0x38bdf8, 0xe0f2fe);
      saveProgress();
      ui.updateHUD();
    }
  }

  function switchCharByIndex(idx) {
    const def = CHARACTER_DEFS[idx];
    if (!def) return;
    if (!gameState.chars[def.id].unlocked) {
      ui.showToast(`共鸣形态「${def.name}」尚未觉醒，按 G 前往星海祈愿获取！`);
      return;
    }
    if (gameState.activeCharId === def.id) return;
    combat.cancelSkillEAim(player);
    combat.cancelBurstBeam(player);
    gameState.activeCharId = def.id;
    player.comboStep = 0;
    character.applyCharacterAppearance();
    character.triggerResonancePulse();
    combat.vfx.spawnResonanceSwitchVFX(playerGroup.position, def);
    AudioFX.resonanceSwitch();
    ui.showFloatingText(playerGroup.position, `✦ ${def.name}`, def.color, 18);
    saveProgress();
    ui.updateHUD();
  }

  function syncChestsVisibility() {
    [sakuraWorld, notreDameWorld].forEach(w => {
      w.chestObjects.forEach(ch => {
        ch.opened = gameState.openedChests.includes(ch.def.id);
        ch.group.visible = !ch.opened;
      });
    });
  }

  function restoreCathedral() {
    if (getActiveMapId() !== 'notre_dame') return;
    notreDameWorld.destructible.restoreAll();
    notreDameWorld.reapplyHiddenProcedurals?.();
    AudioFX.init();
    AudioFX.resonanceSwitch();
    combat.spawnRingVFX(playerGroup.position, 0xf4d58d, 9.0, 0.72);
    combat.vfx.spawnExplorationFountainVFX(playerGroup.position, 0xc084fc, 0xfef3c7);
    if (ui) {
      ui.updateCathedralIntegrity(notreDameWorld.destructible.getIntegrityStats());
      ui.showToast('✦ 时空回溯：巴黎圣母院已完美复原！');
    }
  }

  function switchMap(nextMapId, { saveCurrentPos = true, force = false, persist = true } = {}) {
    if (!nextMapId || !MAP_DEFS[nextMapId]) return;
    const prevMap = getActiveMapId();
    if (!force && nextMapId === prevMap) return;

    if (!gameState.mapPositions) {
      gameState.mapPositions = {
        notre_dame: { ...MAP_DEFS.notre_dame.defaultSpawn },
        sakura_town: { ...MAP_DEFS.sakura_town.defaultSpawn }
      };
    }

    if (saveCurrentPos && prevMap && MAP_DEFS[prevMap]) {
      if (!gameState.started && titleState.stagedInNave && titleState.savedGameplayPose && prevMap === 'notre_dame') {
        gameState.mapPositions[prevMap] = { ...titleState.savedGameplayPose };
      } else {
        gameState.mapPositions[prevMap] = {
          x: Number(playerGroup.position.x.toFixed(2)),
          y: Number(playerGroup.position.y.toFixed(2)),
          z: Number(playerGroup.position.z.toFixed(2)),
          yaw: Number(player.yaw.toFixed(3))
        };
      }
    }

    combat.cancelSkillEAim(player);
    combat.cancelBurstBeam(player);

    setActiveMapId(nextMapId);
    gameState.activeMapId = nextMapId;

    sakuraWorld.setActive(nextMapId === 'sakura_town');
    notreDameWorld.setActive(nextMapId === 'notre_dame');
    assetLoader.setMapVisible(nextMapId);
    activeWorld = nextMapId === 'sakura_town' ? sakuraWorld : notreDameWorld;
    currentInteractable = null;

    syncChestsVisibility();
    combat.rebuildEnemiesForMap(nextMapId);
    pipeline.syncSceneMaterials();

    const defSpawn = MAP_DEFS[nextMapId].defaultSpawn;
    const savedPose = gameState.mapPositions[nextMapId] || defSpawn;
    const bounds = MAP_DEFS[nextMapId].bounds;
    const maxZForPose = nextMapId === 'sakura_town' ? 76 : bounds.maxZ;
    const px = Math.max(bounds.minX, Math.min(bounds.maxX, typeof savedPose.x === 'number' ? savedPose.x : defSpawn.x));
    const pz = Math.max(bounds.minZ, Math.min(maxZForPose, typeof savedPose.z === 'number' ? savedPose.z : defSpawn.z));
    const fy = getWalkableFloorY(px, pz, nextMapId);
    const py = Math.max(fy, typeof savedPose.y === 'number' ? savedPose.y : fy);
    const pYaw = typeof savedPose.yaw === 'number' ? savedPose.yaw : defSpawn.yaw;

    titleState.savedGameplayPose = { x: px, y: py, z: pz, yaw: pYaw };
    playerGroup.position.set(px, py, pz);
    player.yaw = pYaw;
    playerGroup.rotation.y = pYaw;
    player.vy = 0;
    player.onGround = true;
    player.gliding = false;
    player.currentSpeed = 0;
    gameState.playerPos = { x: px, y: py, z: pz, yaw: pYaw };

    if (!gameState.started) {
      if (cameraCtrl) cameraCtrl.resetTitleCamera();
      stageTitleHeroForMap(nextMapId);
    } else {
      titleState.stagedInNave = false;
      titleStage.setVisible(false);
      pipeline.setTitleAtmosphere && pipeline.setTitleAtmosphere(0, 0);
      if (cameraCtrl) {
        cameraCtrl.enterExplorationView(player, playerGroup, true);
      }
    }

    if (ui) {
      ui.syncMapUI(nextMapId);
      ui.updateHUD();
      ui.updateCathedralIntegrity(notreDameWorld.destructible.getIntegrityStats());
      if (gameState.started && !force) {
        ui.showToast(`已切换至「${MAP_DEFS[nextMapId].name}」`);
      }
    }

    if (persist) {
      saveProgress();
    }
  }

  function syncWorldFromState() {
    combat.cancelSkillEAim(player);
    combat.cancelBurstBeam(player);
    syncChestsVisibility();
    character.applyCharacterAppearance();
    const safeTimeMode = Number.isFinite(gameState.timeMode) ? gameState.timeMode : 0;
    gameState.timeMode = pipeline.setTimeMode(safeTimeMode, true);
    if (ui) ui.syncTimeModeUI(gameState.timeMode);
    const targetMapId = (gameState.activeMapId === 'sakura_town' || gameState.activeMapId === 'notre_dame')
      ? gameState.activeMapId
      : 'notre_dame';
    switchMap(targetMapId, { saveCurrentPos: false, force: true, persist: false });
    if (ui) {
      ui.updateAccountBadges();
      ui.updateHUD();
      ui.updateCathedralIntegrity(notreDameWorld.destructible.getIntegrityStats());
    }
  }

  ui = createUIController({
    camera: pipeline.camera,
    playerGroup,
    player,
    getCameraYaw: () => cameraCtrl.camCtrl.yaw,
    getCloseupState: () => cameraCtrl.camCtrl.inCloseup,
    customModelState: character.customModelState,
    applyCharacterAppearance: character.applyCharacterAppearance,
    triggerResonancePulse: character.triggerResonancePulse,
    spawnRingVFX: combat.spawnRingVFX,
    spawnTeleportVFX: pos => combat.vfx.spawnExplorationFountainVFX(pos, 0x38bdf8, 0xe0f2fe),
    spawnResonanceSwitchVFX: (pos, def) => combat.vfx.spawnResonanceSwitchVFX(pos, def),
    syncWorldFromState,
    onSwitchChar: switchCharByIndex,
    onSwitchMap: mapId => switchMap(mapId),
    onRestoreCathedral: restoreCathedral,
    onStartGame: () => finalizeEnterGameplay(),
    onBeginEnterGame: () => beginEnterGameplay(),
    onSkipTitleIntro: () => skipTitleIntro(false),
    onTitleAtriumChange: isOpen => {
      titleState.atriumOpen = !!isOpen;
      if (isOpen && titleState.introT < 1) {
        skipTitleIntro(true);
      }
    },
    onTitleHoverChange: hovering => {
      titleState.hoverTarget = hovering ? 1 : 0;
    },
    onTimeModeChange: (mode, immediate) => pipeline.setTimeMode(mode, immediate),
    onToggleCloseup: silent => cameraCtrl.toggleCloseupView(player, silent ? null : msg => ui.showToast(msg)),
    onResetPhotoView: () => cameraCtrl.resetPhotoView(player),
    onPhotoModeChange: active => {
      if (active) {
        combat.cancelSkillEAim(player);
        combat.cancelBurstBeam(player);
        cameraCtrl.releasePointerLock();
        Object.keys(keys).forEach(k => { keys[k] = false; });
      }
    },
    onCaptureScreenshot: () => {
      pipeline.renderFrame();
      try {
        return pipeline.renderer.domElement.toDataURL('image/png');
      } catch (e) {
        return null;
      }
    },
    onToggleCameraMode: () => cameraCtrl.toggleFreeLookMode(msg => ui.showToast(msg)),
    getFreeLookMode: () => cameraCtrl.camCtrl.freeLookMode,
    getCameraSensitivity: () => cameraCtrl.getSensitivity(),
    setCameraSensitivity: val => { cameraCtrl.setSensitivity(val); saveDisplayPrefs(); },
    getBloomConfig: () => pipeline.getBloomConfig(),
    setBloomConfig: cfg => { pipeline.setBloomConfig(cfg); saveDisplayPrefs(); },
    getQualityInfo: () => ({
      ...pipeline.getQualityInfo(),
      preference: qualityTierPreference
    }),
    setQualityTier: tier => applyQualityTier(tier),
    onModalOpen: () => {
      combat.cancelSkillEAim(player);
      combat.cancelBurstBeam(player);
      cameraCtrl.releasePointerLock();
    },
    onImportModelFiles: files => character.loadCustomModelFiles(files),
    onFlipModel: () => character.flipCustomModel(),
    onModelScale: val => character.setCustomModelScale(val),
    onResetModel: () => character.resetToBuiltInModel(),
    onPreviewClip: idx => character.previewCustomClip(idx),
    onInteract: triggerInteract,
    onAttack: () => combat.triggerAttack(player, playerGroup),
    onDash: () => combat.triggerDash(player, playerGroup),
    onJumpOrGlide: () => combat.triggerJumpOrGlide(player),
    onSkillE: () => combat.triggerSkillE(player, playerGroup),
    onSkillQ: () => combat.triggerSkillQ(player, playerGroup)
  });

  // Keyboard bindings
  const keys = {};
  window.addEventListener('keydown', e => {
    const code = e.code;
    const isTyping = e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA');
    if (isTyping) {
      if (code === 'Escape' && ui.isAnyModalOpen()) ui.closeAllModals();
      return;
    }

    if (code === 'AltLeft' || code === 'AltRight') {
      cameraCtrl.setAltCursorMode(true);
      return;
    }

    keys[code] = true;
    if (!gameState.started) {
      if (code === 'Escape') {
        if (ui.isAnyModalOpen()) { ui.closeAllModals(); return; }
        if (ui.isAtriumOpen()) { ui.setAtriumOpen(false); return; }
        return;
      }
      if (ui.isAnyModalOpen() || titleState.entering) return;
      if (code === 'Enter') {
        if (e.target && e.target.tagName === 'BUTTON') return;
        e.preventDefault();
        ui.triggerStartGame();
        return;
      }
      if (code === 'Space' && titleState.introPhase !== 'ready') {
        e.preventDefault();
        skipTitleIntro(false);
        return;
      }
      return;
    }

    if (code === 'Escape') {
      if (player.aimingE) { combat.cancelSkillEAim(player); ui.showToast('已取消天穹落雷瞄准'); return; }
      if (ui.isAnyModalOpen()) { ui.closeAllModals(); return; }
      if (ui.isMoreMenuOpen()) { ui.closeMoreMenu(false); return; }
      if (ui.isPhotoMode()) { ui.exitPhotoMode(); return; }
      return;
    }
    if (code === 'KeyP') {
      if (!ui.isAnyModalOpen()) ui.togglePhotoMode();
      return;
    }
    if (ui.isPhotoMode()) return;

    if (code === 'Tab') {
      e.preventDefault();
      if (!ui.isAnyModalOpen()) cameraCtrl.toggleFreeLookMode(msg => ui.showToast(msg));
      return;
    }
    if (code === 'KeyM') { ui.toggleModal('modal-map'); return; }
    if (code === 'KeyC') { ui.toggleModal('modal-char'); return; }
    if (code === 'KeyG') { ui.toggleModal('modal-gacha'); return; }
    if (code === 'KeyH') {
      if (!ui.isAnyModalOpen()) ui.toggleControlsHint();
      return;
    }
    if (code === 'KeyU') { ui.toggleModal('modal-account'); return; }
    if (code === 'KeyN') { ui.toggleModal('modal-model'); return; }
    if (code === 'KeyO') { AudioFX.init(); ui.toggleModal('modal-settings'); return; }
    if (ui.isAnyModalOpen()) return;

    if (code === 'Space') {
      e.preventDefault();
      combat.triggerJumpOrGlide(player);
    } else if (code === 'ShiftLeft' || code === 'ShiftRight') {
      if (!e.repeat) combat.triggerDash(player, playerGroup);
    } else if (code === 'KeyJ') {
      combat.triggerAttack(player, playerGroup);
    } else if (code === 'KeyE') {
      if (!e.repeat) combat.onSkillEPress(player, playerGroup);
    } else if (code === 'KeyQ') {
      if (!e.repeat) combat.triggerSkillQ(player, playerGroup);
    } else if (code === 'KeyF') {
      triggerInteract();
    } else if (code === 'KeyR') {
      if (!e.repeat && getActiveMapId() === 'notre_dame') restoreCathedral();
    } else if (code === 'Digit1') { switchCharByIndex(0); }
    else if (code === 'Digit2') { switchCharByIndex(1); }
    else if (code === 'Digit3') { switchCharByIndex(2); }
    else if (code === 'Digit4') { switchCharByIndex(3); }
    else if (code === 'Digit5') { switchCharByIndex(4); }
    else if (code === 'KeyV') {
      const inCloseup = cameraCtrl.toggleCloseupView(player, msg => ui.showToast(msg));
      ui.syncPhotoFramingLabel(inCloseup);
    }
  });

  window.addEventListener('keyup', e => {
    keys[e.code] = false;
    if (e.code === 'KeyE') {
      combat.onSkillERelease(player, playerGroup);
    }
    if (e.code === 'AltLeft' || e.code === 'AltRight') {
      cameraCtrl.setAltCursorMode(false);
    }
  });

  window.addEventListener('blur', () => {
    Object.keys(keys).forEach(k => { keys[k] = false; });
    combat.cancelSkillEAim(player);
  });

  // Drag-and-drop custom GLB / FBX support
  window.addEventListener('dragover', e => { e.preventDefault(); });
  window.addEventListener('drop', e => {
    e.preventDefault();
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
      character.loadCustomModelFiles(e.dataTransfer.files);
    }
  });

  window.addEventListener('resize', () => pipeline.handleResize());
  window.addEventListener('beforeunload', () => { if (gameState.started) saveProgress(); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      combat.cancelSkillEAim(player);
      if (gameState.started) saveProgress();
    }
  });
  setInterval(() => { if (gameState.started) saveProgress(); }, 5000);

  syncWorldFromState();
  // Register all initialized world, title-stage, character & enemy materials cleanly with CSM
  pipeline.syncSceneMaterials();
  // Stream Phase 1 PBR manifest assets asynchronously for the initial map
  assetLoader.loadManifest(getActiveMapId()).catch(() => {});

  // Read-only / QA verification debug hook (benchmarks, AgX vs Neutral bake-off, KTX2+Meshopt verify, Phase 2 atmosphere)
  window.__PBR_DEBUG__ = {
    getPerfStats: () => pipeline.getPerfStats(),
    getAtmoState: () => pipeline.getAtmoState(),
    setQualityTier: tier => {
      const applied = applyQualityTier(tier);
      if (ui && ui.syncSettingsUI) ui.syncSettingsUI();
      return applied;
    },
    setToneMapping: mode => pipeline.setToneMapping(mode),
    setTimeMode: (idxOrKey, immediate = true) => {
      let resolvedKey = idxOrKey;
      if (typeof idxOrKey === 'string') {
        const k = idxOrKey.trim().toLowerCase();
        if (k === 'golden_hour' || k === 'sunset' || k === '黄金时刻') resolvedKey = 0;
        else if (k === 'afternoon' || k === '薄云午后') resolvedKey = 1;
        else if (k === 'rainy_night' || k === 'night' || k === '雨后夜') resolvedKey = 2;
      }
      const safeIdx = pipeline.setTimeMode(resolvedKey, immediate);
      gameState.timeMode = safeIdx;
      if (ui && ui.syncTimeModeUI) ui.syncTimeModeUI(safeIdx);
      return safeIdx;
    },
    getAssetStats: () => assetLoader.getStats(),
    getDestructionStats: () => notreDameWorld.destructible.getIntegrityStats(),
    ensureCathedralFragmentsLoaded: () => ensureCathedralFragmentsLoaded(),
    restoreCathedral: () => restoreCathedral(),
    getGlbColliders: () => notreDameWorld.getGlbColliders?.() || [],
    getWalkableFloorY: (x, z) => getWalkableFloorY(x, z, getActiveMapId()),
    getPlayerPose: () => ({
      x: Number(playerGroup.position.x.toFixed(3)),
      y: Number(playerGroup.position.y.toFixed(3)),
      z: Number(playerGroup.position.z.toFixed(3)),
      yaw: Number(player.yaw.toFixed(3))
    }),
    setPlayerPose: (x, z, yaw = player.yaw) => {
      const mapId = getActiveMapId();
      const bounds = MAP_DEFS[mapId].bounds;
      const cx = Math.max(bounds.minX, Math.min(bounds.maxX, Number(x) || 0));
      const cz = Math.max(bounds.minZ, Math.min(bounds.maxZ, Number(z) || 0));
      const fy = getWalkableFloorY(cx, cz, mapId);
      playerGroup.position.set(cx, fy, cz);
      if (Number.isFinite(yaw)) {
        player.yaw = yaw;
        playerGroup.rotation.y = yaw;
      }
      player.vy = 0;
      player.onGround = true;
      player.gliding = false;
      return { x: cx, y: fy, z: cz, yaw: player.yaw };
    },
    verifyKtx2Meshopt: opts => assetLoader.verifyKtx2Meshopt(opts),
    setCameraOrbit: (yaw, pitch, dist) => {
      if (Number.isFinite(yaw)) cameraCtrl.camCtrl.yaw = yaw;
      if (Number.isFinite(pitch)) cameraCtrl.camCtrl.pitch = Math.max(-0.42, Math.min(1.15, pitch));
      if (Number.isFinite(dist)) cameraCtrl.camCtrl.dist = Math.max(2.0, Math.min(28.0, dist));
      return {
        yaw: cameraCtrl.camCtrl.yaw,
        pitch: cameraCtrl.camCtrl.pitch,
        dist: cameraCtrl.camCtrl.dist
      };
    },
    getCamera: () => pipeline.camera
  };

  // Dev-only live layout export hook (NEVER attached without ?dev=1)
  if (new URLSearchParams(window.location.search).get('dev') === '1') {
    window.__DEV_EXPORT__ = {
      exportNotreDameLayout: () => notreDameWorld.destructible.exportLayout(),
      exportWorldLayout: () => notreDameWorld.exportWorldLayout()
    };
  }

  let lastTime = performance.now();

  function update(rawDt) {
    const now = performance.now() * 0.001;

    // Restrained Hitstop (30~45ms): pause gameplay physics briefly on heavy hits while camera shake & VFX stay live
    if (hitstopTimer > 0) {
      hitstopTimer = Math.max(0, hitstopTimer - rawDt);
      combat.updateVFX(rawDt * 0.35);
      const floorYH = getWalkableFloorY(playerGroup.position.x, playerGroup.position.z, getActiveMapId());
      if (gameState.started) {
        cameraCtrl.updateExplorationCamera(rawDt, playerGroup, floorYH, player.sprinting || player.dashTimer > 0, {
          burstState: player.burstState,
          burstYaw: player.burstYaw,
          burstChargeProgress: player.burstState === 'charge' ? (player.burstTimer / BURST_CHARGE_DUR) : 0,
          burstHoverLift: character.getHoverLift(),
          aimingE: player.aimingE
        });
      }
      pipeline.updateAtmosphere(rawDt, now, playerGroup.position, activeWorld, character);
      return;
    }

    // Perfect Dodge Bullet-Time (0.25s at 0.35x speed)
    let timeScale = 1.0;
    if (bulletTimeTimer > 0) {
      bulletTimeTimer = Math.max(0, bulletTimeTimer - rawDt);
      timeScale = 0.35;
    }
    const dt = rawDt * timeScale;
    const activeMapId = getActiveMapId();

    activeWorld.updateWorld(dt, now, playerGroup.position);
    assetLoader.update(rawDt, pipeline.camera.position);
    // Keep loaded PBR assets calibrated cleanly alongside scene.environmentIntensity (no double-dimming)
    const desiredAssetEnvScale = gameState.started ? 1.0 : 0.85;
    if (desiredAssetEnvScale !== lastSyncedAssetEnvScale) {
      lastSyncedAssetEnvScale = desiredAssetEnvScale;
      assetLoader.setEnvIntensity(desiredAssetEnvScale);
    }
    combat.updateVFX(rawDt * (bulletTimeTimer > 0 ? 0.55 : 1.0));

    // Haute-couture Gothic Title Screen choreography (Notre-Dame interior nave & Sakura Town)
    if (!gameState.started) {
      titleState.mouseNdcX = hasMouseMoved ? mouseNdc.x : 0;
      titleState.mouseNdcY = hasMouseMoved ? mouseNdc.y : 0;

      const targetAtrium = (titleState.atriumOpen && !titleState.entering) ? 1 : 0;
      titleState.atriumMix += (targetAtrium - titleState.atriumMix) * (1 - Math.exp(-rawDt * 4.8));
      const targetHover = titleState.entering ? 1 : titleState.hoverTarget;
      titleState.hoverBoost += (targetHover - titleState.hoverBoost) * (1 - Math.exp(-rawDt * 5.2));

      if (activeMapId === 'notre_dame') {
        if (!titleState.entering) {
          if (titleState.introSkipActive) {
            titleState.introT = Math.min(1, titleState.introT + rawDt * 5.8);
            if (titleState.introT >= 1) titleState.introSkipActive = false;
          } else if (titleState.introT < 1) {
            titleState.introT = Math.min(1, titleState.introT + rawDt / titleState.introDuration);
          }
          syncTitleIntroPhase();
        }

        let enterMix = 0;
        if (titleState.entering) {
          titleState.enterT = Math.min(1, titleState.enterT + rawDt / titleState.enterDuration);
          enterMix = titleState.enterT * titleState.enterT * (3 - 2 * titleState.enterT);
          if (titleState.enterT >= 1) {
            finalizeEnterGameplay();
            pipeline.updateAtmosphere(dt, now, playerGroup.position, activeWorld, character);
            return;
          }
        }

        const heroPose = titleStage.getHeroStagePose();
        titleState.stagedInNave = true;
        playerGroup.position.set(heroPose.x, heroPose.y, heroPose.z);

        const titleAngle = cameraCtrl.updateTitleCamera(rawDt, playerGroup, 'notre_dame', {
          introT: titleState.introT,
          atriumMix: titleState.atriumMix,
          enterT: titleState.enterT,
          mouseNdcX: titleState.mouseNdcX,
          mouseNdcY: titleState.mouseNdcY,
          hoverBoost: titleState.hoverBoost,
          now
        });

        character.updateTitleIdle(dt, now, titleAngle);
        // Keep Gemini facing -Z toward the nave camera (updateTitleIdle defaults to facing +Z)
        playerGroup.rotation.y = heroPose.yaw + Math.sin(titleAngle * 0.65) * 0.08;

        titleStage.setVisible(true);
        titleStage.update(rawDt, now, {
          introT: titleState.introT,
          hoverBoost: titleState.hoverBoost,
          atriumMix: titleState.atriumMix,
          enterMix,
          mouseNdcX: titleState.mouseNdcX,
          mouseNdcY: titleState.mouseNdcY,
          active: true
        });
        pipeline.setTitleAtmosphere && pipeline.setTitleAtmosphere(1 - enterMix, enterMix);
      } else {
        titleStage.setVisible(false);
        pipeline.setTitleAtmosphere && pipeline.setTitleAtmosphere(0, 0);

        if (titleState.entering) {
          titleState.enterT = Math.min(1, titleState.enterT + rawDt / titleState.enterDuration);
          if (titleState.enterT >= 1) {
            finalizeEnterGameplay();
            pipeline.updateAtmosphere(dt, now, playerGroup.position, activeWorld, character);
            return;
          }
        }

        const titleAngle = cameraCtrl.updateTitleCamera(rawDt, playerGroup, 'sakura_town', {
          introT: 1,
          atriumMix: titleState.atriumMix,
          enterT: titleState.enterT,
          mouseNdcX: titleState.mouseNdcX,
          mouseNdcY: titleState.mouseNdcY,
          hoverBoost: titleState.hoverBoost,
          now
        });
        character.updateTitleIdle(dt, now, titleAngle);
      }

      ui.updateTitleCursor(rawDt);
      pipeline.updateAtmosphere(dt, now, playerGroup.position, activeWorld, character);
      return;
    }

    // Skill Cooldowns
    CHARACTER_DEFS.forEach(c => {
      const st = gameState.chars[c.id];
      if (st.skillCdLeft > 0) st.skillCdLeft = Math.max(0, st.skillCdLeft - dt);
    });

    if (ui.isAnyModalOpen()) {
      pipeline.updateAtmosphere(dt, now, playerGroup.position, activeWorld, character);
      return;
    }

    // Update Electro projectiles, Hold-E reticle, and Burst Q beam state machine
    combat.updateElectroCombat(dt, now, player, playerGroup, cameraCtrl.camCtrl.yaw, keys);

    // Player Movement (locked gracefully in-place while channeling/sweeping Burst Q)
    const inBurst = !!player.burstState;
    let moveX = 0;
    let moveZ = 0;
    if (!inBurst) {
      if (keys['KeyW'] || keys['ArrowUp']) moveZ -= 1;
      if (keys['KeyS'] || keys['ArrowDown']) moveZ += 1;
      if (keys['KeyA'] || keys['ArrowLeft']) moveX -= 1;
      if (keys['KeyD'] || keys['ArrowRight']) moveX += 1;
    }

    const moving = moveX !== 0 || moveZ !== 0;
    const shiftHeld = !!(keys['ShiftLeft'] || keys['ShiftRight']);
    player.strolling = !!(keys['ControlLeft'] || keys['ControlRight']);
    player.sprinting = moving && shiftHeld && player.onGround && player.stamina > 2 && !player.strolling && !player.aimingE;

    let targetSpeed = 0;
    if (inBurst) {
      targetSpeed = 0;
      player.stamina = Math.min(100, player.stamina + dt * 16);
    } else if (player.dashTimer > 0) {
      player.dashTimer -= dt;
      targetSpeed = 21.5;
    } else if (player.gliding) {
      targetSpeed = moving ? 11.8 : 4.2;
      player.stamina = Math.max(0, player.stamina - dt * 11);
      if (player.stamina <= 0) player.gliding = false;
    } else if (player.sprinting) {
      targetSpeed = 14.5;
      player.stamina = Math.max(0, player.stamina - dt * 14);
    } else if (moving) {
      targetSpeed = (player.strolling || player.aimingE) ? 5.2 : 10.2;
      player.stamina = Math.min(100, player.stamina + dt * 18);
    } else {
      targetSpeed = 0;
      player.stamina = Math.min(100, player.stamina + dt * 22);
    }

    if (player.invulnTimer > 0) player.invulnTimer -= dt;
    if (player.attackTimer > 0) player.attackTimer -= dt;
    if (player.skillAnimTimer > 0) player.skillAnimTimer -= dt;

    if (moving || player.dashTimer > 0) {
      player.moveHoldTime += dt;
      player.stopAnimTimer = 0;
      if (player.moveHoldTime > 0.55 && !player.strolling && player.onGround) {
        player.wasRunningFast = true;
      }
    } else {
      if (player.wasRunningFast && player.onGround && player.attackTimer <= 0 && !inBurst) {
        player.stopAnimTimer = 0.46;
      }
      player.wasRunningFast = false;
      player.moveHoldTime = 0;
      if (player.stopAnimTimer > 0) player.stopAnimTimer = Math.max(0, player.stopAnimTimer - dt);
    }

    const accelRate = (moving || player.dashTimer > 0) ? 14 : 12;
    player.currentSpeed += (targetSpeed - player.currentSpeed) * Math.min(1, dt * accelRate);

    if (!inBurst && (moving || player.dashTimer > 0 || (player.gliding && player.currentSpeed > 0.4))) {
      const inputAngle = moving ? Math.atan2(moveX, moveZ) : 0;
      const targetYaw = moving ? (cameraCtrl.camCtrl.yaw + inputAngle) : player.yaw;
      let diff = targetYaw - player.yaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      if (!player.aimingE) {
        player.yaw += diff * Math.min(1, dt * 14);
      }

      const moveSpd = Math.max(player.currentSpeed, player.dashTimer > 0 ? 20 : 0);
      const moveHeading = player.aimingE ? targetYaw : player.yaw;
      const dx = Math.sin(moveHeading) * moveSpd * dt;
      const dz = Math.cos(moveHeading) * moveSpd * dt;
      const bounds = MAP_DEFS[activeMapId].bounds;
      const maxZClamp = activeMapId === 'sakura_town' ? 76 : bounds.maxZ;
      const prevX = playerGroup.position.x;
      const prevZ = playerGroup.position.z;
      let nx = Math.max(bounds.minX, Math.min(bounds.maxX, playerGroup.position.x + dx));
      let nz = Math.max(bounds.minZ, Math.min(maxZClamp, playerGroup.position.z + dz));

      if (activeMapId === 'sakura_town') {
        const onPierNext = Math.abs(nx) < 2.9 && nz >= 46 && nz <= 75;
        if (!onPierNext && nz > 60) nz = 60;
      } else if (activeMapId === 'notre_dame') {
        // Walkable 3-arch Pont stone bridge (|x| <= 4.1, z ∈ [44, 76]),
        // 4 stone staircases (x ∈ ±[12, 16], z ∈ [45.2, 46.8] / [72.2, 73.8]),
        // and walkable Lower Seine Quay promenades (|x| >= 5.2, North z ∈ [45.8, 49.6], South z ∈ [69.4, 73.2]).
        // Prevent falling into the Seine water channel (z ∈ (49.25, 69.75)) or bridge-abutment side gaps!
        const wasOnBridge = prevZ > 45.3 && prevZ < 73.7 && Math.abs(prevX) <= 4.35;
        if (wasOnBridge && Math.abs(nx) > 4.0) {
          nx = Math.sign(nx) * 4.0;
        }
        const onPontBridge = Math.abs(nx) <= 4.15 && nz >= 44.0 && nz <= 76.0;
        if (!onPontBridge) {
          // 1. Prevent walking into the open Seine water channel z ∈ (49.25, 69.75)
          if (nz > 49.25 && nz < 69.75) {
            if (prevZ <= 49.6) nz = 49.25;
            else if (prevZ >= 69.4) nz = 69.75;
            else nz = (nz - 49.25 < 69.75 - nz) ? 49.25 : 69.75;
          }
          // 2. Prevent walking off the inner ends of the lower quays into the bridge pier gap (|x| ∈ (4.15, 5.35))
          if (nz > 45.4 && nz < 73.6 && Math.abs(nx) < 5.35) {
            if (Math.abs(prevX) >= 5.15) {
              nx = Math.sign(prevX) * 5.35;
            } else if (prevZ <= 45.5) {
              nz = 45.4;
            } else if (prevZ >= 73.5) {
              nz = 73.6;
            } else {
              nx = (nx < 0 ? -1 : 1) * 5.35;
            }
          }
        }
      }

      for (const ob of activeWorld.obstacles) {
        const ox = nx - ob.x;
        const oz = nz - ob.z;
        const d = Math.hypot(ox, oz);
        if (d < ob.r + 0.55 && d > 0.001) {
          nx = ob.x + (ox / d) * (ob.r + 0.55);
          nz = ob.z + (oz / d) * (ob.r + 0.55);
        }
      }

      if (activeMapId === 'notre_dame') {
        const col = notreDameWorld.destructible.resolvePlayerCollision(nx, nz, playerGroup.position.y);
        nx = col.x;
        nz = col.z;
        const glbCol = notreDameWorld.resolveGlbCollisions(nx, nz, playerGroup.position.y);
        nx = glbCol.x;
        nz = glbCol.z;
        const pushScale = Math.min(1.4, moveSpd * 0.12);
        notreDameWorld.destructible.pushNearbyDebris(
          nx,
          playerGroup.position.y,
          nz,
          Math.sin(moveHeading) * pushScale,
          Math.cos(moveHeading) * pushScale
        );
      }

      playerGroup.position.x = nx;
      playerGroup.position.z = nz;
      player.walkPhase += dt * (player.dashTimer > 0 || player.sprinting ? 17 : 11);
    }

    // Gravity & Walkable Surface Floor (Terrain + Pier / Ruins / Cathedral Plinth / Pont Bridge)
    const floorY = getWalkableFloorY(playerGroup.position.x, playerGroup.position.z, activeMapId);

    if (!player.onGround && !inBurst) {
      const grav = player.gliding && player.vy < 0 ? 4.2 : 28.0;
      player.vy -= grav * dt;
      if (player.gliding && player.vy < -2.6) player.vy = -2.6;
      playerGroup.position.y += player.vy * dt;
      if (playerGroup.position.y <= floorY) {
        playerGroup.position.y = floorY;
        player.vy = 0;
        player.onGround = true;
        player.gliding = false;
      }
    } else {
      playerGroup.position.y = floorY;
      player.vy = 0;
      player.onGround = true;
    }

    character.updateCharacterAnimation(dt, now, player, keys, moving);
    cameraCtrl.updateExplorationCamera(dt, playerGroup, floorY, player.sprinting || player.dashTimer > 0, {
      burstState: player.burstState,
      burstYaw: player.burstYaw,
      burstChargeProgress: player.burstState === 'charge' ? (player.burstTimer / BURST_CHARGE_DUR) : 0,
      burstHoverLift: character.getHoverLift(),
      aimingE: player.aimingE
    });

    const { activeBoss, inAggro } = combat.updateEnemies(dt, now, player, playerGroup);
    const interactable = checkInteractables();
    if (activeMapId === 'notre_dame') {
      ui.updateCathedralIntegrity(notreDameWorld.destructible.getIntegrityStats());
    }
    ui.updateDynamicHUD(playerGroup, player, activeBoss, interactable, activeWorld.chestObjects, combat.enemies);

    AudioFX.update(rawDt, {
      timeMode: gameState.timeMode,
      inAggro: !!inAggro,
      inBurst: !!player.burstState,
      started: !!gameState.started
    });

    pipeline.updateAtmosphere(dt, now, playerGroup.position, activeWorld, character);
  }

  function animate() {
    requestAnimationFrame(animate);
    const now = performance.now();
    const dt = Math.min(0.05, (now - lastTime) / 1000);
    lastTime = now;
    update(dt);
    pipeline.renderFrame();
  }

  animate();
}

boot();
