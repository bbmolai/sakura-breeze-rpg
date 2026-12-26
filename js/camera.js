// Dual-mode third-person camera:
// - Drag-orbit mode (default) + Genshin-style Pointer Lock free-look mode (Tab / HUD toggle, hold Alt to free cursor)
// - Terrain anti-clip elevation clamp, dynamic sprint FOV (58° -> 63°), smooth damping
// - Golden-ratio closeup portrait mode (V) & cinematic Notre-Dame Gothic nave / Sakura Town title choreography

import * as THREE from 'three';
import { getTerrainHeight } from './config.js';

function clamp01(v) {
  return v < 0 ? 0 : (v > 1 ? 1 : v);
}

function smoothstep01(t) {
  const x = clamp01(t);
  return x * x * (3 - 2 * x);
}

function quintic01(t) {
  const x = clamp01(t);
  return x * x * x * (x * (x * 6 - 15) + 10);
}

function cubicInOut01(t) {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) * 0.5;
}

export function createCameraController(camera, domElement, hooks) {
  const camCtrl = {
    yaw: 0,
    pitch: 0.25,
    dist: 6.4,
    dragging: false,
    lastX: 0,
    lastY: 0,
    inCloseup: false,
    freeLookMode: false,
    altHeld: false,
    sensitivity: 1.0
  };

  function setSensitivity(val) {
    if (typeof val === 'number' && Number.isFinite(val)) {
      camCtrl.sensitivity = Math.max(0.4, Math.min(2.2, val));
    }
  }

  function getSensitivity() {
    return camCtrl.sensitivity;
  }

  let downPos = { x: 0, y: 0 };
  const targetCamPos = new THREE.Vector3();
  const targetLookAt = new THREE.Vector3();
  const currentLookAt = new THREE.Vector3(0, 1.1, 12);
  let hasInitLookAt = false;
  let titleAngle = 0;
  let titleTime = 0;
  let titleSmoothMouseX = 0;
  let titleSmoothMouseY = 0;
  let titleSmoothHover = 0;
  let titleEnterCaptured = false;
  let titleCameraInitialized = false;
  const titleEnterStartPos = new THREE.Vector3();
  const titleEnterStartLook = new THREE.Vector3();
  let titleEnterStartFov = 57;
  const titlePosA = new THREE.Vector3();
  const titlePosB = new THREE.Vector3();
  const titleLookA = new THREE.Vector3();
  const titleLookB = new THREE.Vector3();
  let currentFov = 58;
  let shakeIntensity = 0;
  let shakeDuration = 0.2;
  let shakeTimer = 0;
  let prevBurstState = null;

  function addShake(intensity = 0.12, duration = 0.18) {
    shakeIntensity = Math.max(shakeIntensity, intensity);
    shakeDuration = Math.max(0.08, duration);
    shakeTimer = Math.max(shakeTimer, duration);
  }

  function isPointerLocked() {
    return document.pointerLockElement === domElement;
  }

  function notifyModeChange() {
    hooks.onCameraModeChange && hooks.onCameraModeChange(camCtrl.freeLookMode, isPointerLocked());
  }

  function requestLockSafe() {
    if (!camCtrl.freeLookMode || camCtrl.altHeld || !hooks.isGameplayActive()) return;
    if (isPointerLocked() || typeof domElement.requestPointerLock !== 'function') return;
    try {
      const p = domElement.requestPointerLock();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (e) {
      // Ignore user-gesture restrictions
    }
  }

  function releasePointerLock() {
    if (document.pointerLockElement && typeof document.exitPointerLock === 'function') {
      try {
        document.exitPointerLock();
      } catch (e) {
        // Ignore
      }
    }
    notifyModeChange();
  }

  function toggleFreeLookMode(showToast) {
    camCtrl.freeLookMode = !camCtrl.freeLookMode;
    if (camCtrl.freeLookMode) {
      requestLockSafe();
      showToast && showToast('已切换为「自由鼠标视角」（按住 Alt 临时呼出鼠标，Tab 切回拖拽）');
    } else {
      releasePointerLock();
      showToast && showToast('已切换回「鼠标拖拽视角」');
    }
    notifyModeChange();
  }

  function setAltCursorMode(held) {
    camCtrl.altHeld = held;
    if (!camCtrl.freeLookMode) return;
    if (held) {
      releasePointerLock();
    } else if (hooks.isGameplayActive()) {
      requestLockSafe();
    }
  }

  document.addEventListener('pointerlockchange', () => {
    notifyModeChange();
  });

  // Mouse camera drag + Pointer Lock free-look + click attack/dash
  domElement.addEventListener('mousedown', e => {
    if (!hooks.isGameplayActive()) return;
    hooks.onUserInteract && hooks.onUserInteract();
    const photoMode = !!(hooks.isPhotoMode && hooks.isPhotoMode());

    if (!photoMode && camCtrl.freeLookMode && !camCtrl.altHeld) {
      if (!isPointerLocked()) {
        requestLockSafe();
        return;
      }
      if (e.button === 0) hooks.onPrimaryClick && hooks.onPrimaryClick();
      else if (e.button === 2) hooks.onSecondaryClick && hooks.onSecondaryClick();
      return;
    }

    if (e.button === 0 || e.button === 2) {
      camCtrl.dragging = true;
      camCtrl.lastX = e.clientX;
      camCtrl.lastY = e.clientY;
      downPos = { x: e.clientX, y: e.clientY };
    }
  });

  window.addEventListener('mousemove', e => {
    const photoMode = !!(hooks.isPhotoMode && hooks.isPhotoMode());
    const sens = camCtrl.sensitivity || 1.0;
    if (!photoMode && isPointerLocked() && hooks.isGameplayActive()) {
      const dx = e.movementX || 0;
      const dy = e.movementY || 0;
      camCtrl.yaw -= dx * 0.0028 * sens;
      const minPitch = camCtrl.inCloseup ? -0.18 : -0.08;
      camCtrl.pitch = Math.max(minPitch, Math.min(1.12, camCtrl.pitch + dy * 0.0024 * sens));
      return;
    }
    if (!camCtrl.dragging) return;
    const dx = e.clientX - camCtrl.lastX;
    const dy = e.clientY - camCtrl.lastY;
    camCtrl.lastX = e.clientX;
    camCtrl.lastY = e.clientY;
    camCtrl.yaw -= dx * 0.0062 * sens;
    const minPitch = (photoMode || camCtrl.inCloseup) ? -0.22 : -0.06;
    camCtrl.pitch = Math.max(minPitch, Math.min(1.12, camCtrl.pitch + dy * 0.005 * sens));
  });

  window.addEventListener('mouseup', e => {
    if (camCtrl.dragging) {
      const moved = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
      camCtrl.dragging = false;
      const photoMode = !!(hooks.isPhotoMode && hooks.isPhotoMode());
      if (!photoMode && moved < 6 && hooks.isGameplayActive() && !isPointerLocked()) {
        if (e.button === 0) hooks.onPrimaryClick && hooks.onPrimaryClick();
        else if (e.button === 2) hooks.onSecondaryClick && hooks.onSecondaryClick();
      }
    }
  });

  domElement.addEventListener('contextmenu', e => e.preventDefault());

  domElement.addEventListener('wheel', e => {
    if (!hooks.isGameplayActive()) return;
    camCtrl.dist = Math.max(1.45, Math.min(16, camCtrl.dist + e.deltaY * 0.0055));
    camCtrl.inCloseup = camCtrl.dist <= 3.6;
  }, { passive: true });

  // Touch drag camera
  domElement.addEventListener('touchstart', e => {
    if (!hooks.isGameplayActive()) return;
    hooks.onUserInteract && hooks.onUserInteract();
    if (e.touches.length === 1) {
      camCtrl.dragging = true;
      camCtrl.lastX = e.touches[0].clientX;
      camCtrl.lastY = e.touches[0].clientY;
    }
  }, { passive: true });

  domElement.addEventListener('touchmove', e => {
    if (!camCtrl.dragging || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - camCtrl.lastX;
    const dy = e.touches[0].clientY - camCtrl.lastY;
    camCtrl.lastX = e.touches[0].clientX;
    camCtrl.lastY = e.touches[0].clientY;
    camCtrl.yaw -= dx * 0.007;
    camCtrl.pitch = Math.max(-0.06, Math.min(1.12, camCtrl.pitch + dy * 0.0055));
  }, { passive: true });

  domElement.addEventListener('touchend', () => {
    camCtrl.dragging = false;
  });

  function enterExplorationView(player, playerGroup, snapCamera = false) {
    const nearSakuraSpawn = Math.hypot(playerGroup.position.x, playerGroup.position.z - 12) < 2.5;
    const nearNotreDameSpawn = Math.hypot(playerGroup.position.x, playerGroup.position.z - 34) < 2.5;
    if ((nearSakuraSpawn || nearNotreDameSpawn) && Math.abs(player.yaw) < 0.15) {
      player.yaw = Math.PI;
    }
    camCtrl.yaw = player.yaw + Math.PI;
    camCtrl.pitch = nearNotreDameSpawn ? 0.14 : 0.24;
    camCtrl.dist = nearNotreDameSpawn ? 6.8 : 6.4;
    camCtrl.inCloseup = false;
    titleEnterCaptured = false;

    if (snapCamera) {
      const px = playerGroup.position.x;
      const py = playerGroup.position.y;
      const pz = playerGroup.position.z;
      const settleDist = camCtrl.dist + 1.45;
      const settlePitch = camCtrl.pitch + 0.04;
      const camX = px + Math.sin(camCtrl.yaw) * Math.cos(settlePitch) * settleDist;
      const camY = py + 1.48 + Math.sin(settlePitch) * settleDist + 0.55;
      const camZ = pz + Math.cos(camCtrl.yaw) * Math.cos(settlePitch) * settleDist;
      const safeY = Math.max(py + 1.15, getTerrainHeight(camX, camZ) + 0.85, camY);
      camera.position.set(camX, safeY, camZ);
      currentLookAt.set(px, py + 1.32, pz);
      hasInitLookAt = true;
      currentFov = 61;
      camera.fov = currentFov;
      camera.updateProjectionMatrix();
      camera.lookAt(currentLookAt);
    }
  }

  function resetTitleCamera() {
    titleEnterCaptured = false;
    titleCameraInitialized = false;
  }

  function toggleCloseupView(player, showToast) {
    if (!camCtrl.inCloseup && camCtrl.dist > 3.6) {
      // Golden-ratio front portrait framing (boots sit cleanly above bottom HP bar, scepter clears top HUD)
      camCtrl.dist = 3.05;
      camCtrl.pitch = 0.06;
      camCtrl.yaw = player.yaw;
      camCtrl.inCloseup = true;
      showToast && showToast('已切换至近景写真视角（滚轮拉近特写 · 拖拽 360° 赏鉴）');
    } else {
      camCtrl.dist = 6.4;
      camCtrl.pitch = 0.24;
      camCtrl.yaw = player.yaw + Math.PI;
      camCtrl.inCloseup = false;
      showToast && showToast('已恢复探索视角');
    }
    return camCtrl.inCloseup;
  }

  function resetPhotoView(player) {
    camCtrl.dist = 3.25;
    camCtrl.pitch = 0.06;
    camCtrl.yaw = player.yaw + 0.24;
    camCtrl.inCloseup = true;
  }

  // Haute-couture Gothic Notre-Dame nave choreography & Sakura Town title camera:
  // - 3.2s overhead astrolabe mirror dive -> low-angle symmetrical nave hero framing (Gemini + Grand Organ + West Rose Window)
  // - Living breathing + damped mouse 3D parallax + subtle CTA hover pull
  // - Stage 2 Atrium pan shifting nave axis & West Rose Window cleanly into screen-left
  // - Seamless 1.1s "Enter Sanctuary" forward fly-through along the central aisle
  function updateTitleCamera(dt, playerGroup, mapId = 'notre_dame', opts = {}) {
    const safeDt = Math.max(0.0001, Math.min(0.05, dt || 0.016));
    titleAngle += safeDt * 0.24;
    titleTime += safeDt;

    const introT = clamp01(typeof opts.introT === 'number' ? opts.introT : 1);
    const atriumMix = clamp01(typeof opts.atriumMix === 'number' ? opts.atriumMix : 0);
    const enterT = clamp01(typeof opts.enterT === 'number' ? opts.enterT : 0);
    const hoverBoost = clamp01(typeof opts.hoverBoost === 'number' ? opts.hoverBoost : 0);
    const rawMx = typeof opts.mouseNdcX === 'number' ? Math.max(-1, Math.min(1, opts.mouseNdcX)) : 0;
    const rawMy = typeof opts.mouseNdcY === 'number' ? Math.max(-1, Math.min(1, opts.mouseNdcY)) : 0;

    const mDamp = 1 - Math.exp(-safeDt * 3.8);
    titleSmoothMouseX += (rawMx - titleSmoothMouseX) * mDamp;
    titleSmoothMouseY += (rawMy - titleSmoothMouseY) * mDamp;
    titleSmoothHover += (hoverBoost - titleSmoothHover) * (1 - Math.exp(-safeDt * 4.8));

    if (mapId === 'notre_dame') {
      // Phase 4: Seamless 1.1s "Enter Sanctuary" forward fly-through along the nave
      if (enterT > 0.0001) {
        if (!titleEnterCaptured) {
          titleEnterStartPos.copy(camera.position);
          titleEnterStartLook.copy(currentLookAt);
          titleEnterStartFov = currentFov;
          titleEnterCaptured = true;
        }
        const e = cubicInOut01(enterT);
        titlePosB.set(0, 3.12, -4.4);
        titleLookB.set(0, 6.25, 13.5);
        const endFov = 65;

        camera.position.lerpVectors(titleEnterStartPos, titlePosB, e);
        camera.position.y += Math.sin(e * Math.PI) * 0.26;
        currentLookAt.lerpVectors(titleEnterStartLook, titleLookB, e);
        currentFov = titleEnterStartFov + (endFov - titleEnterStartFov) * e;
        camera.fov = currentFov;
        camera.updateProjectionMatrix();
        hasInitLookAt = true;
        camera.lookAt(currentLookAt);
        return titleAngle;
      }

      titleEnterCaptured = false;

      // Stage 1 Hero Ready <-> Stage 2 Atrium Left-Pan (looking along +Z: world -X is screen-right,
      // so shifting camera & lookAt toward -X glides Gemini & the West Rose Window cleanly to screen-left;
      // stepping back -1.15m Z and pitching lookAt slightly higher +1.55m Y guarantees generous top headroom
      // below #title-presence-label at both 1280x720 and 900x720!)
      const atr = quintic01(atriumMix);
      titlePosB.set(
        -1.65 * atr,
        2.32 + 0.40 * atr,
        -17.4 - 1.15 * atr
      );
      titleLookB.set(
        -6.85 * atr,
        6.80 + 1.55 * atr,
        5.5
      );
      const heroFov = 57 + 1.0 * atr;

      // Phase 1: 3.2s Overhead Nave & Etched Mirror Astrolabe Dive -> Symmetrical Nave Hero Composition
      titlePosA.set(0, 12.2, -23.5);
      titleLookA.set(0, 1.2, -3.5);
      const startFov = 62;

      const s = smoothstep01(introT);
      const ePos = 1 - Math.pow(1 - s, 2.15);
      const eLook = quintic01(clamp01((introT - 0.08) / 0.88));
      const eFov = quintic01(introT);

      camera.position.lerpVectors(titlePosA, titlePosB, ePos);
      // Graceful crane swoop low over the obsidian mirror floor mid-dive
      camera.position.y -= Math.sin(ePos * Math.PI) * 0.46 * (1 - atr);
      currentLookAt.lerpVectors(titleLookA, titleLookB, eLook);

      let targetFov = startFov + (heroFov - startFov) * eFov;

      // Phase 2: Living organic breathing + smooth damped cursor 3D parallax + CTA hover intimacy
      const liveWeight = quintic01(clamp01((introT - 0.42) / 0.58));
      const parallaxScale = liveWeight * (1 - atr * 0.42);

      const breathX = (Math.sin(titleTime * 0.36) * 0.14 + Math.cos(titleTime * 0.19) * 0.06) * liveWeight;
      const breathY = Math.sin(titleTime * 0.52) * 0.08 * liveWeight;
      const breathZ = Math.cos(titleTime * 0.29) * 0.11 * liveWeight;

      const pxOff = -titleSmoothMouseX * 0.70 * parallaxScale;
      const pyOff = titleSmoothMouseY * 0.32 * parallaxScale;
      const lxOff = -titleSmoothMouseX * 0.52 * parallaxScale;
      const lyOff = titleSmoothMouseY * 0.40 * parallaxScale;

      const hoverZ = titleSmoothHover * 0.65 * liveWeight * (1 - atr * 0.55);
      const hoverY = -titleSmoothHover * 0.07 * liveWeight;
      targetFov -= titleSmoothHover * 1.35 * liveWeight;

      camera.position.x += breathX + pxOff;
      camera.position.y += breathY + pyOff + hoverY;
      camera.position.z += breathZ + hoverZ;
      currentLookAt.x += lxOff + breathX * 0.28;
      currentLookAt.y += lyOff + breathY * 0.32;

      if (!titleCameraInitialized) {
        currentFov = targetFov;
        camera.fov = currentFov;
        camera.updateProjectionMatrix();
        titleCameraInitialized = true;
      } else if (Math.abs(currentFov - targetFov) > 0.02) {
        currentFov += (targetFov - currentFov) * Math.min(1, safeDt * 9);
        camera.fov = currentFov;
        camera.updateProjectionMatrix();
      }

      hasInitLookAt = true;
      camera.lookAt(currentLookAt);
      return titleAngle;
    }

    // Sakura Breeze Town scenic showcase with matching mouse parallax, Atrium left-shift & enter glide
    const px = playerGroup.position.x;
    const py = playerGroup.position.y;
    const pz = playerGroup.position.z;

    if (enterT > 0.0001) {
      if (!titleEnterCaptured) {
        titleEnterStartPos.copy(camera.position);
        titleEnterStartLook.copy(currentLookAt);
        titleEnterStartFov = currentFov;
        titleEnterCaptured = true;
      }
      const e = cubicInOut01(enterT);
      const expYaw = Math.PI;
      const expPitch = 0.24;
      const expDist = 6.4;
      titlePosB.set(
        px + Math.sin(expYaw) * Math.cos(expPitch) * expDist,
        py + 1.48 + Math.sin(expPitch) * expDist,
        pz + Math.cos(expYaw) * Math.cos(expPitch) * expDist
      );
      titleLookB.set(px, py + 1.28, pz);
      camera.position.lerpVectors(titleEnterStartPos, titlePosB, e);
      currentLookAt.lerpVectors(titleEnterStartLook, titleLookB, e);
      currentFov = titleEnterStartFov + (58 - titleEnterStartFov) * e;
      camera.fov = currentFov;
      camera.updateProjectionMatrix();
      hasInitLookAt = true;
      camera.lookAt(currentLookAt);
      return titleAngle;
    }

    titleEnterCaptured = false;
    const atr = quintic01(atriumMix);
    const targetFov = 48 - titleSmoothHover * 1.2;
    if (Math.abs(currentFov - targetFov) > 0.03) {
      currentFov += (targetFov - currentFov) * Math.min(1, safeDt * 7);
      camera.fov = currentFov;
      camera.updateProjectionMatrix();
    }

    // Looking along -Z: world +X is screen-right, so +X offset shifts Gemini into screen-left during Stage 2 Atrium!
    const swayX = Math.sin(titleAngle * 0.55) * 0.30;
    const pScale = 1 - atr * 0.45;
    camera.position.set(
      px - 0.70 + 1.55 * atr + swayX + titleSmoothMouseX * 0.42 * pScale,
      py + 1.12 + 0.08 * atr + titleSmoothMouseY * 0.20 * pScale,
      pz + 3.05 + 0.55 * atr - titleSmoothHover * 0.24
    );
    currentLookAt.set(
      px - 0.72 + 1.65 * atr + titleSmoothMouseX * 0.25 * pScale,
      py + 0.90 + 0.06 * atr + titleSmoothMouseY * 0.16 * pScale,
      pz
    );
    hasInitLookAt = true;
    titleCameraInitialized = true;
    camera.lookAt(currentLookAt);
    return titleAngle;
  }

  function updateExplorationCamera(dt, playerGroup, floorY, isSprinting = false, combatCam = null) {
    const px = playerGroup.position.x;
    const py = playerGroup.position.y;
    const pz = playerGroup.position.z;

    const burstState = combatCam && combatCam.burstState;
    const burstYaw = combatCam ? (combatCam.burstYaw || 0) : 0;
    const burstChargeProgress = combatCam ? Math.max(0, Math.min(1, combatCam.burstChargeProgress || 0)) : 0;
    const burstHoverLift = combatCam ? (combatCam.burstHoverLift || 0) : 0;
    const aimingE = !!(combatCam && combatCam.aimingE);

    // On transition from cinematic levitation charge -> single-hand beam release, align smoothly behind firing axis!
    if (prevBurstState === 'charge' && burstState === 'beam') {
      camCtrl.yaw = burstYaw + Math.PI;
      camCtrl.pitch = 0.21;
      currentFov = 68; // Crisp ignition FOV expansion punch!
      camera.fov = currentFov;
      camera.updateProjectionMatrix();
    }
    prevBurstState = burstState || null;

    // Dynamic FOV: cinematic 44° levitating charge closeup, 48° portrait, 58° explore, 63° sprint, 64° sweeping purple thunder torrent
    const desiredFov = burstState === 'charge'
      ? (47 - burstChargeProgress * 4.5)
      : (burstState === 'beam' ? 64 : (camCtrl.inCloseup ? 48 : (isSprinting ? 63 : 58)));
    if (Math.abs(desiredFov - currentFov) > 0.02) {
      currentFov += (desiredFov - currentFov) * (1 - Math.exp(-dt * 9));
      camera.fov = currentFov;
      camera.updateProjectionMatrix();
    }

    let camX, camY, camZ;
    let smoothRate = 10.5;

    if (burstState === 'charge') {
      // Act 1 (1.0s): Low-angle sweeping 3/4 right-front hero shot showcasing gradual levitation,
      // scepter vanishing, straight single-arm extension & violet lightning gathering right in front of her palm!
      const easeP = burstChargeProgress * burstChargeProgress * (3 - 2 * burstChargeProgress);
      const cYaw = burstYaw + 0.94 - easeP * 0.24;
      const cPitch = -0.05 + easeP * 0.04;
      const cDist = 4.10 - easeP * 0.52;
      const focusY = py + 1.16 + burstHoverLift * 0.88;
      camX = px + Math.sin(cYaw) * Math.cos(cPitch) * cDist;
      camY = focusY + Math.sin(cPitch) * cDist - 0.14;
      camZ = pz + Math.cos(cYaw) * Math.cos(cPitch) * cDist;
      targetLookAt.set(
        px + Math.sin(burstYaw) * (0.30 + easeP * 0.36),
        focusY + 0.08,
        pz + Math.cos(burstYaw) * (0.30 + easeP * 0.36)
      );
      smoothRate = 11.0;
    } else if (burstState === 'beam') {
      // Act 2 (2.5s): Epic 3/4 right-side-rear diagonal hero framing — levitating Gemini & straight outstretched right arm
      // clearly showcased on the left third while the colossal purple lightning torrent slashes diagonally across the screen!
      const bDist = 7.5;
      const bPitch = Math.max(0.12, Math.min(0.54, camCtrl.pitch));
      const rightX = Math.cos(camCtrl.yaw);
      const rightZ = -Math.sin(camCtrl.yaw);
      const levY = py + 1.48 + burstHoverLift * 0.84;
      camX = px + Math.sin(camCtrl.yaw) * Math.cos(bPitch) * bDist + rightX * 3.05;
      camY = levY + Math.sin(bPitch) * bDist;
      camZ = pz + Math.cos(camCtrl.yaw) * Math.cos(bPitch) * bDist + rightZ * 3.05;
      targetLookAt.set(
        px + Math.sin(burstYaw) * 8.6,
        py + 1.38 + burstHoverLift * 0.78,
        pz + Math.cos(burstYaw) * 8.6
      );
      smoothRate = 13.5;
    } else {
      // Standard explore / Hold-E aim / closeup portrait view
      const lookHeight = camCtrl.inCloseup
        ? (camCtrl.dist < 2.1 ? 1.24 : 0.72)
        : 1.28;
      const camAnchorY = camCtrl.inCloseup ? (py + lookHeight + 0.14) : (py + 1.48);
      const effDist = aimingE ? Math.max(camCtrl.dist, 7.2) : camCtrl.dist;
      const effPitch = aimingE ? Math.max(camCtrl.pitch, 0.34) : camCtrl.pitch;

      camX = px + Math.sin(camCtrl.yaw) * Math.cos(effPitch) * effDist;
      camY = camAnchorY + Math.sin(effPitch) * effDist;
      camZ = pz + Math.cos(camCtrl.yaw) * Math.cos(effPitch) * effDist;
      targetLookAt.set(px, py + lookHeight, pz);
    }

    // Terrain anti-clip protection (check both camera endpoint and midpoint against terrain height)
    const groundAtCam = getTerrainHeight(camX, camZ);
    const groundAtMid = getTerrainHeight((px + camX) * 0.5, (pz + camZ) * 0.5);
    const minSafeY = Math.max(floorY + 0.55, groundAtCam + 0.72, groundAtMid + 0.45);

    targetCamPos.set(camX, Math.max(minSafeY, camY), camZ);

    const smooth = 1 - Math.exp(-dt * smoothRate);
    camera.position.lerp(targetCamPos, smooth);

    if (!hasInitLookAt) {
      currentLookAt.copy(targetLookAt);
      hasInitLookAt = true;
    } else {
      currentLookAt.lerp(targetLookAt, smooth);
    }

    // Restrained damped micro-shake on heavy/crit combat impacts
    if (shakeTimer > 0) {
      shakeTimer = Math.max(0, shakeTimer - dt);
      const decay = shakeTimer / shakeDuration;
      const amp = shakeIntensity * decay * decay;
      const tNow = performance.now() * 0.055;
      camera.position.x += Math.sin(tNow * 1.7) * amp;
      camera.position.y += Math.cos(tNow * 2.3) * amp * 0.85;
      if (shakeTimer <= 0) shakeIntensity = 0;
    }

    camera.lookAt(currentLookAt);
  }

  return {
    camCtrl,
    isPointerLocked,
    setSensitivity,
    getSensitivity,
    addShake,
    toggleFreeLookMode,
    setAltCursorMode,
    releasePointerLock,
    enterExplorationView,
    resetTitleCamera,
    toggleCloseupView,
    resetPhotoView,
    updateTitleCamera,
    updateExplorationCamera
  };
}
