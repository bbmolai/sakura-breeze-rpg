// Gemini 3D FBX skeletal model auto-loader, Mixamo Root Motion stripper,
// anime soft-lit PBR + dynamic Fresnel rim light shader, locomotion state machine,
// floating 3D starlight halo & scepter choreography, and shimmering silk wind glider wings

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { CHARACTER_DEFS, GEMINI_ASSETS, getTerrainHeight } from './config.js';
import { gameState } from './state.js';

const WING_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  uniform float uTime;
  uniform float uSide;
  void main() {
    vUv = uv;
    vec3 pos = position;
    // Graceful feathered arch and subtle airborne silk flutter
    float span = uv.x;
    float wave = sin(uTime * 5.2 - span * 4.2 + uSide * 0.6) * 0.065 * span;
    pos.z += wave - span * span * 0.22;
    pos.y += sin(span * 3.14159) * 0.14 - span * span * 0.16;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
  }
`;

const WING_FRAGMENT_SHADER = /* glsl */ `
  varying vec2 vUv;
  uniform float uTime;
  uniform vec3 uPrimaryColor;
  uniform vec3 uSecondaryColor;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  void main() {
    // Wing silhouette: tapered feathered anime silk veil
    float x = vUv.x; // 0 = root near back, 1 = wingtip
    float y = vUv.y; // 0 = bottom trailing edge, 1 = top leading edge

    // Curved leading & scalloped feathered trailing edge (guard pow base > 0 to prevent GLSL NaN in Bloom)
    float safeX = max(x, 0.0001);
    float topEdge = 0.94 - pow(safeX, 1.8) * 0.24;
    float scallops = sin(x * 18.0) * 0.045 * smoothstep(0.15, 0.9, x);
    float botEdge = 0.08 + pow(safeX, 1.35) * 0.42 + scallops;

    float maskTop = smoothstep(topEdge + 0.05, topEdge - 0.04, y);
    float maskBot = smoothstep(botEdge - 0.05, botEdge + 0.07, y);
    float maskRoot = smoothstep(0.0, 0.12, x);
    float maskTip = smoothstep(1.0, 0.86, x);
    float alpha = maskTop * maskBot * maskRoot * maskTip;
    if (alpha < 0.02) discard;

    // Seamless violet -> cyan -> pearl-white tip gradient
    vec3 col = mix(uPrimaryColor, uSecondaryColor, smoothstep(0.08, 0.82, x));
    col = mix(col, vec3(0.95, 0.98, 1.0), smoothstep(0.68, 1.0, x) * 0.65);

    // Flowing diagonal starlight silk shimmer
    float flow = sin(x * 14.0 - uTime * 4.4 + y * 5.0) * 0.5 + 0.5;
    float vein = smoothstep(0.75, 1.0, sin((y - x * 0.28) * 24.0) * 0.5 + 0.5);
    col += mix(uSecondaryColor, vec3(1.0), 0.55) * (flow * 0.24 + vein * 0.18);

    // Subtle constellation stardust flecks
    vec2 cell = floor(vec2(x * 22.0, y * 10.0));
    vec2 local = fract(vec2(x * 22.0, y * 10.0)) - 0.5;
    float rnd = hash21(cell);
    if (rnd > 0.82) {
      float star = smoothstep(0.26, 0.02, length(local));
      float twinkle = 0.6 + 0.4 * sin(uTime * 5.0 + rnd * 40.0);
      col += vec3(1.15, 1.25, 1.45) * star * twinkle;
    }

    // Luminous silk edge rim
    float edgeGlow = (1.0 - smoothstep(0.0, 0.14, abs(y - topEdge))) + (1.0 - smoothstep(0.0, 0.12, abs(y - botEdge)));
    col += mix(uSecondaryColor, vec3(1.0), 0.5) * edgeGlow * 0.42;

    gl_FragColor = vec4(col, alpha * 0.84);
  }
`;

const faceTextureCache = {};

function getAnimeFaceTexture(def) {
  if (faceTextureCache[def.id]) return faceTextureCache[def.id];
  const cv = document.createElement('canvas');
  cv.width = 512;
  cv.height = 256;
  const ctx = cv.getContext('2d');

  ctx.fillStyle = '#fae2d4';
  ctx.fillRect(0, 0, 512, 256);

  const chinGrad = ctx.createLinearGradient(0, 140, 0, 256);
  chinGrad.addColorStop(0, 'rgba(255, 220, 200, 0)');
  chinGrad.addColorStop(1, 'rgba(244, 184, 165, 0.25)');
  ctx.fillStyle = chinGrad;
  ctx.fillRect(0, 140, 512, 116);

  const cx = 256, eyeY = 144, eyeOffset = 35;

  [-1, 1].forEach(side => {
    const bx = cx + side * 48;
    const by = 169;
    const bg = ctx.createRadialGradient(bx, by, 2, bx, by, 18);
    bg.addColorStop(0, 'rgba(255, 130, 175, 0.52)');
    bg.addColorStop(1, 'rgba(255, 130, 175, 0)');
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.ellipse(bx, by, 18, 10, 0, 0, Math.PI * 2);
    ctx.fill();
  });

  [-1, 1].forEach(side => {
    const ex = cx + side * eyeOffset;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.ellipse(ex, eyeY, 17, 19, 0, 0, Math.PI * 2);
    ctx.fill();

    const ig = ctx.createLinearGradient(ex, eyeY - 16, ex, eyeY + 17);
    ig.addColorStop(0, '#1e1b4b');
    ig.addColorStop(0.32, def.eyeTop || '#6d28d9');
    ig.addColorStop(0.82, def.eyeBottom || '#38bdf8');
    ig.addColorStop(1, '#e0f2fe');
    ctx.fillStyle = ig;
    ctx.beginPath();
    ctx.ellipse(ex, eyeY + 1, 12.5, 15.5, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#1e1038';
    ctx.beginPath();
    ctx.ellipse(ex, eyeY + 1, 5.2, 7.2, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(ex - 5, eyeY - 6, 4.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(ex + 5.5, eyeY + 6, 2.2, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = '#1e1b3a';
    ctx.lineWidth = 4.6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(ex, eyeY + 3, 18.5, Math.PI * 1.14, Math.PI * 1.86);
    ctx.stroke();

    ctx.strokeStyle = '#4c1d95';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(ex - 13, eyeY - 24);
    ctx.quadraticCurveTo(ex, eyeY - 29, ex + 13, eyeY - 23);
    ctx.stroke();
  });

  ctx.fillStyle = 'rgba(210, 145, 130, 0.6)';
  ctx.beginPath();
  ctx.arc(cx, 165, 1.8, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = '#c26d7a';
  ctx.lineWidth = 2.8;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(cx, 177, 8.5, 0.18 * Math.PI, 0.82 * Math.PI);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  faceTextureCache[def.id] = tex;
  return tex;
}

function createFourPointStar(size, depth, material) {
  const s = new THREE.Shape();
  const inner = size * 0.24;
  s.moveTo(0, size);
  s.quadraticCurveTo(inner * 0.55, inner * 0.55, size, 0);
  s.quadraticCurveTo(inner * 0.55, -inner * 0.55, 0, -size);
  s.quadraticCurveTo(-inner * 0.55, -inner * 0.55, -size, 0);
  s.quadraticCurveTo(-inner * 0.55, inner * 0.55, 0, size);
  const geo = new THREE.ExtrudeGeometry(s, {
    depth,
    bevelEnabled: true,
    bevelSize: depth * 0.35,
    bevelThickness: depth * 0.35,
    bevelSegments: 2
  });
  geo.center();
  return new THREE.Mesh(geo, material);
}

function hasRenderableMesh(obj) {
  let found = false;
  if (obj && obj.traverse) {
    obj.traverse(c => {
      if (c.isMesh || c.isSkinnedMesh) found = true;
    });
  }
  return found;
}

function matchClipName(clips, keywords) {
  for (const kw of keywords) {
    const found = clips.find(c => (c.name || '').toLowerCase().includes(kw));
    if (found) return found.name;
  }
  return null;
}

function normalizeBoneKey(name) {
  return String(name || '')
    .replace(/^.*\|/, '')
    .replace(/^mixamorig\d*[:_]?/i, '')
    .replace(/[^a-z0-9]/gi, '')
    .toLowerCase();
}

function buildBoneLookup(model) {
  const exact = new Set();
  const byKey = new Map();
  const objByName = new Map();
  model.traverse(obj => {
    if (obj.name) {
      exact.add(obj.name);
      if (!objByName.has(obj.name)) objByName.set(obj.name, obj);
      const key = normalizeBoneKey(obj.name);
      if (key && !byKey.has(key)) byKey.set(key, obj.name);
    }
  });
  return { exact, byKey, objByName };
}

// Normalizes Mixamo bone prefixes, strips X/Z Root Motion drift from Hips.position,
// and removes unwanted static Y-yaw / Z-tilt crookedness from Mixamo locomotion & idle clips.
function sanitizeAndLockClip(clip, model, clipRole = '') {
  const cloned = clip.clone();
  const lookup = model ? buildBoneLookup(model) : null;
  const role = String(clipRole || clip.name || '').toLowerCase();
  const isIdle = /\bidle\b|stand|breath|wait/.test(role);
  const isStop = /stop|brake/.test(role);
  const isLoco = /walk|run|sprint|jump/.test(role);
  const cleanedTracks = [];

  const qRest = new THREE.Quaternion();
  const qRestInv = new THREE.Quaternion();
  const qKey = new THREE.Quaternion();
  const qLocal = new THREE.Quaternion();
  const qNew = new THREE.Quaternion();
  const prevQ = new THREE.Quaternion();
  const euler = new THREE.Euler(0, 0, 0, 'YXZ');

  for (const track of cloned.tracks) {
    const dotIdx = track.name.lastIndexOf('.');
    if (dotIdx < 0) {
      cleanedTracks.push(track);
      continue;
    }
    let nodeName = track.name.slice(0, dotIdx);
    const propName = track.name.slice(dotIdx + 1);

    if (lookup && !lookup.exact.has(nodeName)) {
      const key = normalizeBoneKey(nodeName);
      if (lookup.byKey.has(key)) {
        nodeName = lookup.byKey.get(key);
        track.name = `${nodeName}.${propName}`;
      }
    }

    // Drop Mixamo bone .scale tracks to prevent 100x/0.01x unit-scale explosions across mixed FBX packs
    if (propName === 'scale') {
      continue;
    }

    const boneKey = normalizeBoneKey(nodeName);

    // Lock horizontal Root Motion (X/Z) on Hips/Root position track so locomotion stays anchored in-place
    if (propName === 'position' && (boneKey === 'hips' || boneKey === 'root')) {
      const vals = track.values;
      if (vals && vals.length >= 3) {
        const baseX = vals[0];
        const baseZ = vals[2];
        for (let i = 0; i < vals.length; i += 3) {
          vals[i] = baseX;
          vals[i + 2] = baseZ;
        }
      }
    }

    // Straighten unwanted Y-axis twist & Z-axis sideways lean in Mixamo clips
    // (fixes Run To Stop -43 deg Y twist, idle +14.8 deg contrapposto lean, and locomotion yaw bias)
    if (propName === 'quaternion' && track.values && track.values.length >= 4) {
      const isHips = boneKey === 'hips' || boneKey === 'root';
      const isSpineHead = boneKey === 'spine' || boneKey === 'spine1' || boneKey === 'spine2' || boneKey === 'neck' || boneKey === 'head';
      const isIdleLeg = isIdle && (boneKey === 'leftupleg' || boneKey === 'rightupleg' || boneKey === 'leftleg' || boneKey === 'rightleg');

      let stripMeanX = 0;
      let stripMeanY = 0;
      let stripMeanZ = 0;
      let scaleY = 1;
      let scaleZ = 1;

      if (isStop && isHips) {
        // Run To Stop twists Hips -43 deg on Y; keep only subtle athletic follow-through
        scaleY = 0.12;
        scaleZ = 0.35;
      } else if (isIdle && (isHips || isSpineHead)) {
        // Neutralize Mixamo Female Idle's heavy sideways contrapposto slant while keeping breathing
        stripMeanY = 0.92;
        stripMeanZ = 0.94;
      } else if (isIdleLeg) {
        // Straighten asymmetric cocked-hip stance legs into a balanced upright standing pose
        stripMeanX = 0.72;
        stripMeanY = 0.85;
        stripMeanZ = 0.90;
      } else if (isLoco && isHips) {
        // Remove directional yaw/lean offset in walk/run/sprint while keeping natural stride swing
        stripMeanY = 0.95;
        stripMeanZ = 0.85;
      }

      if (stripMeanX > 0 || stripMeanY > 0 || stripMeanZ > 0 || scaleY !== 1 || scaleZ !== 1) {
        const vals = track.values;
        const count = Math.floor(vals.length / 4);
        const targetObj = lookup && lookup.objByName.get(nodeName);
        if (targetObj && targetObj.quaternion) {
          qRest.copy(targetObj.quaternion).normalize();
        } else {
          qRest.identity();
        }
        qRestInv.copy(qRest).invert();

        // First pass: decode local animation Eulers relative to bind-pose rest quaternion
        const eulersX = new Float32Array(count);
        const eulersY = new Float32Array(count);
        const eulersZ = new Float32Array(count);
        let sumX = 0;
        let sumY = 0;
        let sumZ = 0;

        for (let k = 0; k < count; k++) {
          const i = k * 4;
          qKey.set(vals[i], vals[i + 1], vals[i + 2], vals[i + 3]).normalize();
          qLocal.copy(qRestInv).multiply(qKey).normalize();
          euler.setFromQuaternion(qLocal, 'YXZ');
          eulersX[k] = euler.x;
          eulersY[k] = euler.y;
          eulersZ[k] = euler.z;
          sumX += euler.x;
          sumY += euler.y;
          sumZ += euler.z;
        }

        const meanX = sumX / count;
        const meanY = sumY / count;
        const meanZ = sumZ / count;

        // Second pass: subtract crooked static bias, preserve live breathing/stride wave, maintain quat sign continuity
        for (let k = 0; k < count; k++) {
          const nx = eulersX[k] - meanX * stripMeanX;
          const ny = (eulersY[k] - meanY * stripMeanY) * scaleY;
          const nz = (eulersZ[k] - meanZ * stripMeanZ) * scaleZ;
          euler.set(nx, ny, nz, 'YXZ');
          qLocal.setFromEuler(euler);
          qNew.copy(qRest).multiply(qLocal).normalize();
          if (k > 0 && prevQ.dot(qNew) < 0) {
            qNew.negate();
          }
          prevQ.copy(qNew);
          const i = k * 4;
          vals[i] = qNew.x;
          vals[i + 1] = qNew.y;
          vals[i + 2] = qNew.z;
          vals[i + 3] = qNew.w;
        }
      }
    }

    cleanedTracks.push(track);
  }

  cloned.tracks = cleanedTracks;
  return cloned;
}

// Compute accurate world-space bounding box including SkinnedMesh bind/posed deformation
function computeExactModelBounds(root) {
  root.updateMatrixWorld(true);
  const totalBox = new THREE.Box3();
  const tempBox = new THREE.Box3();
  let foundSkinned = false;

  root.traverse(obj => {
    if (obj.isSkinnedMesh) {
      foundSkinned = true;
      if (obj.skeleton) obj.skeleton.update();
      obj.computeBoundingBox();
      if (obj.boundingBox && !obj.boundingBox.isEmpty()) {
        tempBox.copy(obj.boundingBox).applyMatrix4(obj.matrixWorld);
        totalBox.union(tempBox);
      }
    }
  });

  if (!foundSkinned || totalBox.isEmpty()) {
    totalBox.setFromObject(root);
  }
  return totalBox;
}

export function createCharacterController(scene, hooks = {}) {
  const notifyToast = msg => hooks.showToast && hooks.showToast(msg);
  const notifyModelUI = () => hooks.onModelStateChange && hooks.onModelStateChange();
  const notifyLoading = (visible, text, pct) => hooks.onLoadingProgress && hooks.onLoadingProgress(visible, text, pct);

  const playerGroup = new THREE.Group();
  const playerModel = {
    root: null,
    customGroup: null,
    head: null,
    faceMat: null,
    hairMat: null,
    hairTipMat: null,
    outfitMat: null,
    accentMat: null,
    trimMat: null,
    leftLeg: null,
    rightLeg: null,
    leftArm: null,
    rightArm: null,
    hairBackPivot: null,
    twinL: null,
    twinR: null,
    longBack: null,
    bobBack: null,
    ribbonPivot: null,
    haloGroup: null,
    haloStar: null,
    orbitStars: null,
    weaponMat: null,
    weaponStar: null,
    wings: null,
    wingL: null,
    wingR: null
  };

  // Shared real-time Fresnel rim uniforms updated smoothly by renderer.js atmosphere
  const animeRimUniforms = {
    uRimColor: { value: new THREE.Color(0xdceeff) },
    uRimStrength: { value: 0.34 },
    uRimPower: { value: 3.1 }
  };
  const activeFormRimTint = new THREE.Color(0xc4b5fd);
  const blendedRimTemp = new THREE.Color();
  let resonancePulseTimer = 0;
  const calibratedAnimeMats = [];

  const customModelState = {
    active: false,
    loading: false,
    name: '',
    model: null,
    scaleWrapper: null,
    rawModel: null,
    mixer: null,
    clips: [],
    actions: {},
    mapped: {
      idle: null,
      walk: null,
      run: null,
      sprint: null,
      stop: null,
      jump: null,
      glide: null,
      dash: null,
      strafeLeft: null,
      strafeRight: null,
      attack: null,
      skill: null
    },
    currentAction: null,
    currentState: 'idle',
    baseScale: 1.0,
    userScale: 1.0,
    flipY: 0,
    manualPreviewTimer: 0,
    regroundedAfterIdle: false,
    rigBones: null,
    rightSideSign: -1
  };

  // Smooth multi-phase full-body skeletal combat choreographer (applied strictly after mixer.update)
  // Drives torso twist/arch, shoulders, arms, forearms, head focus, and airborne Burst Q leg posture
  // using world-space shortest-arc & axis-angle deltas so Mixamo PreRotations never distort posture!
  const castPose = {
    weight: 0,
    mode: 'none',
    step: 0,
    phase: 0,
    bankSmooth: 0,
    hoverLift: 0,
    scepterAlpha: 1.0,
    wasInBurst: false
  };
  const _tmpBoneA = new THREE.Vector3();
  const _tmpBoneB = new THREE.Vector3();
  const _tmpCurDir = new THREE.Vector3();
  const _tmpTargetDir = new THREE.Vector3();
  const _tmpAxis = new THREE.Vector3();
  const _tmpGroupQ = new THREE.Quaternion();
  const _tmpParentQ = new THREE.Quaternion();
  const _tmpBoneQ = new THREE.Quaternion();
  const _tmpDeltaQ = new THREE.Quaternion();
  const _tmpDesiredQ = new THREE.Quaternion();

  function smooth01(t) {
    const c = Math.max(0, Math.min(1, t));
    return c * c * (3 - 2 * c);
  }

  function lerpVec3(out, ax, ay, az, bx, by, bz, t) {
    const k = Math.max(0, Math.min(1, t));
    return out.set(ax + (bx - ax) * k, ay + (by - ay) * k, az + (bz - az) * k);
  }

  function aimBoneTowardLocalDir(bone, childBone, targetLocalDir, weight) {
    if (!bone || !childBone || !bone.parent || weight <= 0.004) return;
    bone.getWorldPosition(_tmpBoneA);
    childBone.getWorldPosition(_tmpBoneB);
    _tmpCurDir.subVectors(_tmpBoneB, _tmpBoneA);
    if (_tmpCurDir.lengthSq() < 1e-6) return;
    _tmpCurDir.normalize();

    playerGroup.getWorldQuaternion(_tmpGroupQ);
    _tmpTargetDir.copy(targetLocalDir).normalize().applyQuaternion(_tmpGroupQ);

    _tmpDeltaQ.setFromUnitVectors(_tmpCurDir, _tmpTargetDir);
    bone.parent.getWorldQuaternion(_tmpParentQ);
    bone.getWorldQuaternion(_tmpBoneQ);
    _tmpDesiredQ.copy(_tmpDeltaQ).multiply(_tmpBoneQ);
    _tmpDesiredQ.premultiply(_tmpParentQ.invert()).normalize();
    bone.quaternion.slerp(_tmpDesiredQ, Math.min(1, weight));
    bone.updateMatrixWorld(true);
  }

  // Apply a clean world-axis-aligned Euler twist/pitch/roll delta relative to playerGroup
  // (immune to Mixamo bone-local PreRotation axes; safe for spine, neck, head, shoulders)
  function rotateBoneLocalAxes(bone, pitchX, yawY, rollZ, weight) {
    if (!bone || !bone.parent || weight <= 0.004) return;
    const p = pitchX * weight;
    const y = yawY * weight;
    const r = rollZ * weight;
    if (Math.abs(p) + Math.abs(y) + Math.abs(r) < 1e-4) return;

    playerGroup.getWorldQuaternion(_tmpGroupQ);
    bone.parent.getWorldQuaternion(_tmpParentQ);
    bone.getWorldQuaternion(_tmpBoneQ);

    _tmpDeltaQ.identity();
    if (Math.abs(y) > 1e-4) {
      _tmpAxis.set(0, 1, 0).applyQuaternion(_tmpGroupQ).normalize();
      _tmpDesiredQ.setFromAxisAngle(_tmpAxis, y);
      _tmpDeltaQ.premultiply(_tmpDesiredQ);
    }
    if (Math.abs(p) > 1e-4) {
      _tmpAxis.set(1, 0, 0).applyQuaternion(_tmpGroupQ).normalize();
      _tmpDesiredQ.setFromAxisAngle(_tmpAxis, p);
      _tmpDeltaQ.premultiply(_tmpDesiredQ);
    }
    if (Math.abs(r) > 1e-4) {
      _tmpAxis.set(0, 0, 1).applyQuaternion(_tmpGroupQ).normalize();
      _tmpDesiredQ.setFromAxisAngle(_tmpAxis, r);
      _tmpDeltaQ.premultiply(_tmpDesiredQ);
    }

    _tmpDesiredQ.copy(_tmpDeltaQ).multiply(_tmpBoneQ);
    _tmpDesiredQ.premultiply(_tmpParentQ.invert()).normalize();
    bone.quaternion.copy(_tmpDesiredQ);
    bone.updateMatrixWorld(true);
  }

  function applyUpperBodyCastingPose(dt, now, player) {
    const bones = customModelState.rigBones;
    if (!bones || !player) return;

    const isGemini = gameState.activeCharId === 'gemini';
    let targetMode = 'none';
    let targetWeight = 0;
    let phase = 0;
    let desiredHover = 0;

    if (player.burstState === 'charge') {
      targetMode = 'charge';
      targetWeight = 0.98;
      phase = Math.min(1, (player.burstTimer || 0) / 1.00);
      // Graceful continuous levitation rising smoothly off the ground up to ~1.06m
      const rise = smooth01(phase);
      desiredHover = 1.06 * rise + Math.sin(now * 4.6) * 0.03 * rise;
    } else if (player.burstState === 'beam') {
      targetMode = 'beam';
      targetWeight = 0.99;
      phase = Math.min(1, (player.burstTimer || 0) / 2.50);
      desiredHover = 1.08 + Math.sin(now * 5.2) * 0.042;
    } else if (player.aimingE) {
      targetMode = 'aimE';
      targetWeight = 0.90;
      phase = Math.min(1, (player.aimEHoldTime || 0) * 1.4);
      desiredHover = 0;
    } else if (player.skillAnimTimer > 0 && player.skillPoseType === 'thunder') {
      targetMode = 'thunder';
      const dur = player.skillAnimDur || 0.68;
      phase = Math.max(0, Math.min(1, 1 - player.skillAnimTimer / dur));
      // Smooth envelope: snappy entry, sustained impact hold, graceful release
      const fadeOut = phase > 0.72 ? (1 - (phase - 0.72) / 0.28) : 1.0;
      targetWeight = fadeOut * 0.95;
      desiredHover = phase < 0.28 ? Math.sin((phase / 0.28) * Math.PI) * 0.08 : 0;
    } else if (isGemini && player.attackPoseTimer > 0) {
      targetMode = 'attack';
      castPose.step = player.attackPoseStep || 0;
      const dur = player.attackPoseDur || (castPose.step === 3 ? 0.52 : 0.34);
      phase = Math.max(0, Math.min(1, 1 - player.attackPoseTimer / dur));
      const fadeOut = phase > 0.70 ? (1 - (phase - 0.70) / 0.30) : 1.0;
      targetWeight = fadeOut * 0.92;
      // 4th hit sky thunder-star gets a light, crisp aerial flourish lift!
      desiredHover = (castPose.step % 4 === 3 && phase < 0.55) ? Math.sin((phase / 0.55) * Math.PI) * 0.14 : 0;
    }

    if (targetWeight > 0.01) {
      castPose.mode = targetMode;
      castPose.phase = phase;
    }
    const rate = targetWeight > castPose.weight ? 16 : 7.5;
    castPose.weight += (targetWeight - castPose.weight) * Math.min(1, dt * rate);
    const hoverRate = desiredHover >= castPose.hoverLift ? 8.5 : 4.8;
    castPose.hoverLift += (desiredHover - castPose.hoverLift) * Math.min(1, dt * hoverRate);

    // Smooth steering bank rate during Burst Q sweep
    const rawBank = (player.burstState === 'beam' && player.burstTurnRate)
      ? Math.max(-1, Math.min(1, player.burstTurnRate / 1.5))
      : 0;
    castPose.bankSmooth += (rawBank - castPose.bankSmooth) * Math.min(1, dt * 10);

    if (castPose.weight <= 0.008) {
      castPose.weight = 0;
      return;
    }

    const rSign = customModelState.rightSideSign || -1;
    const lSign = -rSign;
    const w = castPose.weight;
    const u = castPose.phase;

    playerGroup.updateMatrixWorld(true);

    if (castPose.mode === 'charge') {
      // Iconic Single-Hand Levitating Sovereign Charge (1.0s):
      // Body gradually rises into mid-air, right arm raises & locks dead-straight forward,
      // left arm balances effortlessly behind, violet thunder gathers right in front of her outstretched palm!
      const raiseT = smooth01(Math.min(1, u / 0.44));
      const lockT = u < 0.40 ? 0 : smooth01((u - 0.40) / 0.60);
      const pulse = Math.sin(now * 36) * 0.016 * lockT;

      // Subtle proud 3/4 sovereign torso angle (right shoulder leads cleanly forward, eyes locked on palm)
      const spinePitch = -0.08 * smooth01(u);
      const spineYaw = rSign * (-0.22 * raiseT);
      rotateBoneLocalAxes(bones.spine, spinePitch * 0.42, spineYaw * 0.42, 0, w);
      rotateBoneLocalAxes(bones.spine2, spinePitch * 0.72, spineYaw * 0.72, 0, w);
      rotateBoneLocalAxes(bones.head, -0.05 * raiseT, -spineYaw * 0.95, 0, w);
      rotateBoneLocalAxes(bones.rightShoulder, 0, rSign * 0.14 * raiseT, 0, w);

      // Right arm smoothly lifts -> extends DEAD STRAIGHT forward (zero stiff elbow bend!)
      aimBoneTowardLocalDir(bones.rightArm, bones.rightForeArm,
        lerpVec3(_tmpTargetDir, rSign * 0.34, -0.42, 0.38, rSign * 0.04, 0.04 + pulse, 0.998, raiseT), w);
      aimBoneTowardLocalDir(bones.rightForeArm, bones.rightHand,
        lerpVec3(_tmpTargetDir, rSign * 0.24, -0.24, 0.62, rSign * 0.01, 0.04 + pulse, 0.999, raiseT), w);

      // Left arm relaxes gracefully down & slightly back-outward for an effortless sovereign silhouette
      aimBoneTowardLocalDir(bones.leftArm, bones.leftForeArm,
        lerpVec3(_tmpTargetDir, lSign * 0.32, -0.88, -0.08, lSign * 0.44, -0.80, -0.28, raiseT), w * 0.92);
      aimBoneTowardLocalDir(bones.leftForeArm, bones.leftHand,
        lerpVec3(_tmpTargetDir, lSign * 0.26, -0.90, -0.04, lSign * 0.36, -0.76, -0.20, raiseT), w * 0.92);

      // Weightless airborne floating leg silhouette (asymmetric graceful hovering pose)
      const legW = w * smooth01(Math.min(1, u / 0.58)) * 0.86;
      aimBoneTowardLocalDir(bones.rightUpLeg, bones.rightLeg, _tmpTargetDir.set(rSign * 0.09, -0.91, 0.36), legW);
      aimBoneTowardLocalDir(bones.rightLeg, bones.rightFoot, _tmpTargetDir.set(rSign * 0.06, -0.78, -0.60), legW);
      aimBoneTowardLocalDir(bones.leftUpLeg, bones.leftLeg, _tmpTargetDir.set(lSign * 0.11, -0.96, -0.18), legW);
      aimBoneTowardLocalDir(bones.leftLeg, bones.leftFoot, _tmpTargetDir.set(lSign * 0.08, -0.86, -0.48), legW);
    } else if (castPose.mode === 'beam') {
      // Single-Hand Colossal Thunder Release (2.5s):
      // Right arm locked dead-straight forward unleashing massive purple thunder torrent,
      // proud recoil arch + airy storm-blown left arm + smooth aerial banking while sweeping!
      const ignKick = Math.max(0, 1 - (player.burstTimer || 0) / 0.22);
      const vib = Math.sin(now * 54) * 0.014;
      const bank = castPose.bankSmooth;

      const bracePitch = -0.11 - ignKick * 0.10;
      const spineYaw = rSign * -0.24 + bank * 0.16;
      rotateBoneLocalAxes(bones.spine, bracePitch * 0.42, spineYaw * 0.42, -bank * 0.06, w);
      rotateBoneLocalAxes(bones.spine2, bracePitch * 0.72, spineYaw * 0.72, -bank * 0.05, w);
      rotateBoneLocalAxes(bones.head, 0.04 + ignKick * 0.05, -spineYaw * 0.90 + bank * 0.10, 0, w);
      rotateBoneLocalAxes(bones.rightShoulder, 0, rSign * 0.16, 0, w);

      // Single straight outstretched right arm firing massive lightning torrent with crisp recoil micro-tremor
      aimBoneTowardLocalDir(bones.rightArm, bones.rightForeArm,
        _tmpTargetDir.set(rSign * 0.03, 0.05 + vib + ignKick * 0.05, 0.998), w);
      aimBoneTowardLocalDir(bones.rightForeArm, bones.rightHand,
        _tmpTargetDir.set(rSign * 0.01, 0.05 + vib + ignKick * 0.04, 0.999), w);

      // Left arm swept gracefully back & outward by thunder-wind recoil
      aimBoneTowardLocalDir(bones.leftArm, bones.leftForeArm,
        _tmpTargetDir.set(lSign * (0.50 + ignKick * 0.08), -0.72, -0.44 - ignKick * 0.10), w * 0.94);
      aimBoneTowardLocalDir(bones.leftForeArm, bones.leftHand,
        _tmpTargetDir.set(lSign * 0.44, -0.68, -0.40), w * 0.94);

      // Weightless airborne leg drift trailing subtly against forward thunder recoil
      const legW = w * 0.88;
      aimBoneTowardLocalDir(bones.rightUpLeg, bones.rightLeg, _tmpTargetDir.set(rSign * 0.10, -0.92, 0.28 - ignKick * 0.14), legW);
      aimBoneTowardLocalDir(bones.rightLeg, bones.rightFoot, _tmpTargetDir.set(rSign * 0.06, -0.78, -0.62), legW);
      aimBoneTowardLocalDir(bones.leftUpLeg, bones.leftLeg, _tmpTargetDir.set(lSign * 0.12, -0.94, -0.28 - ignKick * 0.10), legW);
      aimBoneTowardLocalDir(bones.leftLeg, bones.leftFoot, _tmpTargetDir.set(lSign * 0.08, -0.82, -0.56), legW);
    } else if (castPose.mode === 'aimE') {
      // Poised storm-conductor stance while guiding ground thunder reticle
      const sway = Math.sin(now * 3.8) * 0.03;
      rotateBoneLocalAxes(bones.spine, 0.04, rSign * -0.14, 0, w);
      rotateBoneLocalAxes(bones.spine2, 0.04, rSign * -0.16, 0, w);
      rotateBoneLocalAxes(bones.head, 0.06, rSign * 0.24, 0, w);

      aimBoneTowardLocalDir(bones.rightArm, bones.rightForeArm, _tmpTargetDir.set(rSign * 0.24, 0.50 + sway, 0.83), w);
      aimBoneTowardLocalDir(bones.rightForeArm, bones.rightHand, _tmpTargetDir.set(rSign * 0.08, 0.56 + sway, 0.82), w);
      aimBoneTowardLocalDir(bones.leftArm, bones.leftForeArm, _tmpTargetDir.set(lSign * 0.42, -0.58, 0.46), w * 0.68);
      aimBoneTowardLocalDir(bones.leftForeArm, bones.leftHand, _tmpTargetDir.set(rSign * 0.16, -0.18, 0.72), w * 0.68);
    } else if (castPose.mode === 'thunder') {
      // 3-Phase Sky Thunderbolt Summon:
      // Phase 1 (0..0.24): Draw right hand high toward storm cloud & open chest skyward
      // Phase 2 (0.24..0.52): Sharp snap pull-down as the bolt slams into the ground!
      // Phase 3 (0.52..1.0): Command hold -> ease out
      const slamT = u < 0.22 ? 0 : smooth01((u - 0.22) / 0.24);

      const spinePitch = (-0.14 * (1 - slamT)) + (0.14 * slamT);
      const spineYaw = (rSign * -0.22 * (1 - slamT)) + (lSign * -0.20 * slamT);
      rotateBoneLocalAxes(bones.spine, spinePitch * 0.45, spineYaw * 0.45, 0, w);
      rotateBoneLocalAxes(bones.spine2, spinePitch * 0.75, spineYaw * 0.72, 0, w);
      rotateBoneLocalAxes(bones.head, (-0.20 * (1 - slamT)) + (0.04 * slamT), -spineYaw * 0.75, 0, w);

      aimBoneTowardLocalDir(bones.rightArm, bones.rightForeArm,
        lerpVec3(_tmpTargetDir, rSign * 0.20, 0.94, 0.26, rSign * 0.18, 0.08, 0.97, slamT), w);
      aimBoneTowardLocalDir(bones.rightForeArm, bones.rightHand,
        lerpVec3(_tmpTargetDir, rSign * 0.08, 0.97, 0.18, rSign * 0.04, -0.02, 0.99, slamT), w);
      aimBoneTowardLocalDir(bones.leftArm, bones.leftForeArm,
        lerpVec3(_tmpTargetDir, lSign * 0.56, -0.32, 0.42, lSign * 0.64, -0.36, -0.26, slamT), w * 0.72);
      aimBoneTowardLocalDir(bones.leftForeArm, bones.leftHand,
        lerpVec3(_tmpTargetDir, lSign * 0.34, -0.10, 0.68, lSign * 0.58, -0.32, -0.40, slamT), w * 0.65);
    } else if (castPose.mode === 'attack') {
      // Rhythmic 4-Hit Multi-Phase Electro Catalyst Choreography (Windup -> Release Snap -> Follow-through!)
      const st = castPose.step % 4;
      if (st === 0) {
        // Hit 1: Right-hand whip flick (windup right -> crisp diagonal cast forward-left)
        const snap = smooth01(Math.min(1, u / 0.34));
        const yawTwist = (rSign * -0.24 * (1 - snap)) + (lSign * -0.18 * snap);
        rotateBoneLocalAxes(bones.spine, 0.04 * snap, yawTwist * 0.45, 0, w);
        rotateBoneLocalAxes(bones.spine2, 0.06 * snap, yawTwist * 0.75, 0, w);
        rotateBoneLocalAxes(bones.head, 0, -yawTwist * 0.8, 0, w);

        aimBoneTowardLocalDir(bones.rightArm, bones.rightForeArm,
          lerpVec3(_tmpTargetDir, rSign * 0.74, 0.16, 0.32, rSign * 0.18, 0.20, 0.96, snap), w);
        aimBoneTowardLocalDir(bones.rightForeArm, bones.rightHand,
          lerpVec3(_tmpTargetDir, rSign * 0.32, 0.58, 0.56, lSign * 0.08, 0.26, 0.96, snap), w);
        aimBoneTowardLocalDir(bones.leftArm, bones.leftForeArm,
          lerpVec3(_tmpTargetDir, lSign * 0.34, -0.28, 0.66, lSign * 0.56, -0.40, 0.18, snap), w * 0.65);
      } else if (st === 1) {
        // Hit 2: Twin-arm cross-chest gather -> symmetrical wide conductor flourish releasing twin orbs!
        const open = smooth01(Math.min(1, u / 0.36));
        const pitch = -0.06 * (1 - open) + 0.09 * open;
        rotateBoneLocalAxes(bones.spine, pitch * 0.5, 0, 0, w);
        rotateBoneLocalAxes(bones.spine2, pitch * 0.8, 0, 0, w);

        aimBoneTowardLocalDir(bones.rightArm, bones.rightForeArm,
          lerpVec3(_tmpTargetDir, rSign * 0.24, -0.14, 0.88, rSign * 0.62, 0.22, 0.75, open), w);
        aimBoneTowardLocalDir(bones.rightForeArm, bones.rightHand,
          lerpVec3(_tmpTargetDir, lSign * 0.46, 0.18, 0.84, rSign * 0.46, 0.28, 0.84, open), w);
        aimBoneTowardLocalDir(bones.leftArm, bones.leftForeArm,
          lerpVec3(_tmpTargetDir, lSign * 0.24, -0.14, 0.88, lSign * 0.62, 0.22, 0.75, open), w);
        aimBoneTowardLocalDir(bones.leftForeArm, bones.leftHand,
          lerpVec3(_tmpTargetDir, rSign * 0.46, 0.18, 0.84, lSign * 0.46, 0.28, 0.84, open), w);
      } else if (st === 2) {
        // Hit 3: Coiled lightning-arrow lunge releasing razor chain lightning straight forward!
        const lunge = smooth01(Math.min(1, u / 0.28));
        const yawTwist = (rSign * -0.34 * (1 - lunge)) + (lSign * -0.24 * lunge);
        rotateBoneLocalAxes(bones.spine, 0.11 * lunge, yawTwist * 0.48, 0, w);
        rotateBoneLocalAxes(bones.spine2, 0.10 * lunge, yawTwist * 0.78, 0, w);
        rotateBoneLocalAxes(bones.head, -0.05 * lunge, -yawTwist * 0.85, 0, w);

        aimBoneTowardLocalDir(bones.rightArm, bones.rightForeArm,
          lerpVec3(_tmpTargetDir, rSign * 0.68, -0.08, -0.34, rSign * 0.10, 0.16, 0.98, lunge), w);
        aimBoneTowardLocalDir(bones.rightForeArm, bones.rightHand,
          lerpVec3(_tmpTargetDir, rSign * 0.18, 0.22, 0.86, rSign * 0.02, 0.14, 0.99, lunge), w);
        aimBoneTowardLocalDir(bones.leftArm, bones.leftForeArm,
          lerpVec3(_tmpTargetDir, lSign * 0.18, 0.16, 0.94, lSign * 0.66, -0.26, -0.38, lunge), w * 0.78);
        aimBoneTowardLocalDir(bones.leftForeArm, bones.leftHand,
          lerpVec3(_tmpTargetDir, lSign * 0.08, 0.18, 0.96, lSign * 0.56, -0.22, -0.48, lunge), w * 0.70);
      } else {
        // Hit 4 (Finisher): Light skyward leap summoning purple thunder-star -> decisive downward cast!
        const drop = u < 0.30 ? 0 : smooth01((u - 0.30) / 0.28);
        const pitch = -0.12 * (1 - drop) + 0.13 * drop;
        const yawTwist = (rSign * -0.18 * (1 - drop)) + (lSign * -0.18 * drop);
        rotateBoneLocalAxes(bones.spine, pitch * 0.48, yawTwist * 0.45, 0, w);
        rotateBoneLocalAxes(bones.spine2, pitch * 0.75, yawTwist * 0.72, 0, w);
        rotateBoneLocalAxes(bones.head, -0.16 * (1 - drop) + 0.06 * drop, -yawTwist * 0.75, 0, w);

        aimBoneTowardLocalDir(bones.rightArm, bones.rightForeArm,
          lerpVec3(_tmpTargetDir, rSign * 0.22, 0.90, 0.34, rSign * 0.16, 0.08, 0.97, drop), w);
        aimBoneTowardLocalDir(bones.rightForeArm, bones.rightHand,
          lerpVec3(_tmpTargetDir, rSign * 0.10, 0.94, 0.28, rSign * 0.04, 0.02, 0.99, drop), w);
        aimBoneTowardLocalDir(bones.leftArm, bones.leftForeArm,
          lerpVec3(_tmpTargetDir, lSign * 0.62, 0.14, 0.42, lSign * 0.66, -0.34, -0.20, drop), w * 0.72);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 1. Exquisite 3D Floating Starlight Regalia (attached to playerGroup)
  //    Shared with real Gemini FBX model: gold/violet/cyan halo, floating scepter,
  //    custom GLSL Starlight Silk Glider Wings, and wingtip stardust trail
  // ---------------------------------------------------------------------------
  const starlightGear = new THREE.Group();
  playerGroup.add(starlightGear);

  const goldMat = new THREE.MeshStandardMaterial({
    color: 0xf4d996,
    emissive: 0x6b4e16,
    emissiveIntensity: 0.22,
    roughness: 0.24,
    metalness: 0.78
  });
  const gemCyanMat = new THREE.MeshStandardMaterial({
    color: 0x7dd3fc,
    emissive: 0x38bdf8,
    emissiveIntensity: 1.45,
    roughness: 0.16,
    metalness: 0.15
  });
  const gemVioletMat = new THREE.MeshStandardMaterial({
    color: 0xc084fc,
    emissive: 0xa855f7,
    emissiveIntensity: 1.35,
    roughness: 0.18,
    metalness: 0.12
  });
  const pearlShaftMat = new THREE.MeshStandardMaterial({
    color: 0xe9e2fa,
    roughness: 0.28,
    metalness: 0.45
  });

  // Back Astrolabe Halo (refined layered gold + lavender/cyan celestial rings)
  const gearHalo = new THREE.Group();
  gearHalo.position.set(0, 1.32, -0.34);

  const haloGoldRing = new THREE.Mesh(new THREE.TorusGeometry(0.46, 0.011, 10, 48), goldMat);
  const haloInnerRing = new THREE.Mesh(
    new THREE.TorusGeometry(0.35, 0.009, 10, 40),
    new THREE.MeshStandardMaterial({
      color: 0x8be0ff,
      emissive: 0x38bdf8,
      emissiveIntensity: 1.35,
      transparent: true,
      opacity: 0.85,
      roughness: 0.2
    })
  );
  const haloArcRing = new THREE.Mesh(
    new THREE.TorusGeometry(0.54, 0.008, 8, 36, Math.PI * 1.45),
    new THREE.MeshStandardMaterial({
      color: 0xc084fc,
      emissive: 0x9333ea,
      emissiveIntensity: 1.25,
      transparent: true,
      opacity: 0.78
    })
  );
  // 4 cardinal diamond nodes on outer gold ring
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    const node = new THREE.Mesh(new THREE.OctahedronGeometry(0.032, 0), i % 2 === 0 ? gemCyanMat : gemVioletMat);
    node.position.set(Math.cos(a) * 0.46, Math.sin(a) * 0.46, 0);
    haloGoldRing.add(node);
  }
  const gearHaloCore = createFourPointStar(0.14, 0.018, gemCyanMat);
  gearHalo.add(haloGoldRing, haloInnerRing, haloArcRing, gearHaloCore);
  starlightGear.add(gearHalo);

  // Orbiting mini star motes (faceted bright gems so they sparkle from every angle)
  const gearOrbitMotes = new THREE.Group();
  gearOrbitMotes.position.set(0, 1.18, 0);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    const mote = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.042, 0),
      i % 2 === 0 ? gemCyanMat : gemVioletMat
    );
    mote.scale.set(0.8, 1.35, 0.8);
    mote.position.set(Math.cos(a) * 0.68, (i - 1) * 0.14, Math.sin(a) * 0.68);
    gearOrbitMotes.add(mote);
  }
  starlightGear.add(gearOrbitMotes);

  // Floating 3D Starlight Arsenal (5 distinct floating weapons switched cleanly per resonance form!)
  const scepterPivot = new THREE.Group();
  scepterPivot.position.set(0.52, 0.98, -0.18);
  const scepterModel = new THREE.Group();
  scepterModel.scale.setScalar(0.88);
  scepterPivot.add(scepterModel);

  const weaponMeshes = {};

  // Form 1: 星穹·紫耀 — Gemini Crescent Starlight Scepter
  const wpScepter = new THREE.Group();
  const staffRod = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.011, 1.18, 12), pearlShaftMat);
  staffRod.position.y = 0.02;
  const lowerFinial = new THREE.Mesh(new THREE.ConeGeometry(0.024, 0.14, 8), goldMat);
  lowerFinial.rotation.x = Math.PI;
  lowerFinial.position.y = -0.62;
  const collar1 = new THREE.Mesh(new THREE.TorusGeometry(0.026, 0.008, 8, 16), goldMat);
  collar1.rotation.x = Math.PI / 2;
  collar1.position.y = 0.56;
  const crescent = new THREE.Mesh(new THREE.TorusGeometry(0.125, 0.014, 10, 28, Math.PI * 1.38), goldMat);
  crescent.position.y = 0.72;
  crescent.rotation.z = -Math.PI * 0.19;
  const scepterCrystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.068, 0), gemCyanMat);
  scepterCrystal.position.y = 0.74;
  const scepterStar = createFourPointStar(0.115, 0.016, gemVioletMat);
  scepterStar.position.y = 0.74;
  const scepterOrbitRing = new THREE.Mesh(new THREE.TorusGeometry(0.165, 0.006, 8, 28), gemCyanMat);
  scepterOrbitRing.position.y = 0.74;
  scepterOrbitRing.rotation.x = Math.PI * 0.35;
  wpScepter.add(staffRod, lowerFinial, collar1, crescent, scepterCrystal, scepterStar, scepterOrbitRing);
  scepterModel.add(wpScepter);
  weaponMeshes.scepter = wpScepter;

  // Form 2: 樱风·剑舞 — Floating Sakura Wind Katana (樱吹雪流风刃)
  const wpKatana = new THREE.Group();
  const bladeMat = new THREE.MeshStandardMaterial({
    color: 0xffe4f0,
    emissive: 0xff7eb3,
    emissiveIntensity: 0.75,
    roughness: 0.18,
    metalness: 0.65
  });
  const katanaBlade = new THREE.Mesh(new THREE.BoxGeometry(0.036, 1.18, 0.012), bladeMat);
  katanaBlade.position.y = 0.28;
  const katanaTip = new THREE.Mesh(new THREE.ConeGeometry(0.024, 0.18, 4), bladeMat);
  katanaTip.position.y = 0.94;
  const katanaGuard = new THREE.Mesh(new THREE.TorusGeometry(0.075, 0.014, 8, 16), goldMat);
  katanaGuard.rotation.x = Math.PI / 2;
  katanaGuard.position.y = -0.32;
  const katanaHilt = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.022, 0.34, 8), new THREE.MeshStandardMaterial({ color: 0x4c1d4b, roughness: 0.7 }));
  katanaHilt.position.y = -0.50;
  const katanaRibbon = new THREE.Mesh(new THREE.PlaneGeometry(0.055, 0.42), new THREE.MeshStandardMaterial({ color: 0xffa8cf, emissive: 0xff7eb3, emissiveIntensity: 0.55, side: THREE.DoubleSide, transparent: true, opacity: 0.85 }));
  katanaRibbon.position.set(0.04, -0.78, -0.04);
  katanaRibbon.rotation.z = 0.25;
  wpKatana.add(katanaBlade, katanaTip, katanaGuard, katanaHilt, katanaRibbon);
  wpKatana.visible = false;
  scepterModel.add(wpKatana);
  weaponMeshes.katana = wpKatana;

  // Form 3: 碧海·星愈 — Floating Ocean Astrolabe Catalyst (碧海星穹仪)
  const wpChalice = new THREE.Group();
  const aquaCore = new THREE.Mesh(
    new THREE.IcosahedronGeometry(0.16, 1),
    new THREE.MeshStandardMaterial({ color: 0x7dd3fc, emissive: 0x38bdf8, emissiveIntensity: 1.5, roughness: 0.12, metalness: 0.15, transparent: true, opacity: 0.92 })
  );
  aquaCore.position.y = 0.32;
  const aquaRing1 = new THREE.Mesh(new THREE.TorusGeometry(0.26, 0.012, 8, 32), goldMat);
  aquaRing1.position.y = 0.32;
  const aquaRing2 = new THREE.Mesh(new THREE.TorusGeometry(0.32, 0.009, 8, 32), gemCyanMat);
  aquaRing2.position.y = 0.32;
  aquaRing2.rotation.x = Math.PI * 0.45;
  const aquaDrop = new THREE.Mesh(new THREE.ConeGeometry(0.05, 0.22, 8), gemCyanMat);
  aquaDrop.rotation.x = Math.PI;
  aquaDrop.position.y = -0.14;
  wpChalice.add(aquaCore, aquaRing1, aquaRing2, aquaDrop);
  wpChalice.visible = false;
  scepterModel.add(wpChalice);
  weaponMeshes.chalice = wpChalice;

  // Form 4: 绯月·业炎 — Crimson Shrine Naginata Spear (绯月神薙长枪)
  const wpHalberd = new THREE.Group();
  const spearShaft = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.014, 1.32, 10), new THREE.MeshStandardMaterial({ color: 0x7f1d2e, roughness: 0.55, metalness: 0.35 }));
  spearShaft.position.y = -0.02;
  const spearBlade = new THREE.Mesh(
    new THREE.ConeGeometry(0.068, 0.42, 4),
    new THREE.MeshStandardMaterial({ color: 0xffe4e6, emissive: 0xfb7185, emissiveIntensity: 1.15, roughness: 0.2, metalness: 0.65 })
  );
  spearBlade.scale.set(0.45, 1.0, 1.0);
  spearBlade.position.y = 0.84;
  const spearWingL = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.04, 0.018), goldMat);
  spearWingL.position.set(0, 0.64, 0);
  const spearSunGem = new THREE.Mesh(new THREE.OctahedronGeometry(0.058, 0), new THREE.MeshStandardMaterial({ color: 0xfde047, emissive: 0xf59e0b, emissiveIntensity: 1.6 }));
  spearSunGem.position.y = 0.64;
  wpHalberd.add(spearShaft, spearBlade, spearWingL, spearSunGem);
  wpHalberd.visible = false;
  scepterModel.add(wpHalberd);
  weaponMeshes.halberd = wpHalberd;

  // Form 5: 紫电·疾影 — Twin Crossed Thunder Starlight Daggers (紫电星陨双刃)
  const wpTwinBlades = new THREE.Group();
  const thunderBladeMat = new THREE.MeshStandardMaterial({
    color: 0xf3e8ff,
    emissive: 0xc084fc,
    emissiveIntensity: 1.35,
    roughness: 0.16,
    metalness: 0.6
  });
  [-1, 1].forEach(side => {
    const dg = new THREE.Group();
    const dBlade = new THREE.Mesh(new THREE.ConeGeometry(0.048, 0.78, 4), thunderBladeMat);
    dBlade.scale.set(0.42, 1.0, 1.0);
    dBlade.position.y = 0.24;
    const dGuard = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.028, 0.028), goldMat);
    dGuard.position.y = -0.16;
    const dHilt = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.018, 0.22, 8), new THREE.MeshStandardMaterial({ color: 0x1e1b4b, roughness: 0.6 }));
    dHilt.position.y = -0.28;
    dg.add(dBlade, dGuard, dHilt);
    dg.position.set(side * 0.14, 0.18, side * 0.04);
    dg.rotation.z = side * -0.28;
    wpTwinBlades.add(dg);
  });
  wpTwinBlades.visible = false;
  scepterModel.add(wpTwinBlades);
  weaponMeshes.twinblades = wpTwinBlades;

  starlightGear.add(scepterPivot);

  // Custom GLSL Translucent Starlight Silk Wind Glider Wings
  const wingUniformsL = {
    uTime: { value: 0 },
    uSide: { value: -1 },
    uPrimaryColor: { value: new THREE.Color(0x9b5cf6) },
    uSecondaryColor: { value: new THREE.Color(0x38bdf8) }
  };
  const wingUniformsR = {
    uTime: { value: 0 },
    uSide: { value: 1 },
    uPrimaryColor: { value: new THREE.Color(0x9b5cf6) },
    uSecondaryColor: { value: new THREE.Color(0x38bdf8) }
  };

  const starlightWings = new THREE.Group();
  starlightWings.position.set(0, 1.32, -0.18);
  starlightWings.visible = false;

  function buildSilkWing(side, uniforms) {
    const pivot = new THREE.Group();
    const mat = new THREE.ShaderMaterial({
      vertexShader: WING_VERTEX_SHADER,
      fragmentShader: WING_FRAGMENT_SHADER,
      uniforms,
      side: THREE.DoubleSide,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending
    });

    // Primary upper silk wing (1.72m wide feather veil)
    const geoMain = new THREE.PlaneGeometry(1.75, 0.88, 18, 8);
    // Anchor root edge at x = 0 so rotation & UV span x=[0..1] flow outward cleanly
    geoMain.translate(0.875, 0, 0);
    const meshMain = new THREE.Mesh(geoMain, mat);
    meshMain.scale.x = side;
    meshMain.rotation.z = side * 0.14;
    meshMain.position.set(side * 0.08, 0.06, -0.02);

    // Secondary lower trailing ribbon wing
    const geoSub = new THREE.PlaneGeometry(1.22, 0.50, 14, 6);
    geoSub.translate(0.61, 0, 0);
    const meshSub = new THREE.Mesh(geoSub, mat);
    meshSub.scale.x = side;
    meshSub.rotation.z = side * -0.18;
    meshSub.position.set(side * 0.06, -0.22, -0.06);

    // Slim gold wing-spine strut
    const spine = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.014, 1.35, 8), goldMat);
    spine.rotation.z = side * -Math.PI * 0.44;
    spine.position.set(side * 0.72, 0.24, -0.03);

    pivot.add(meshMain, meshSub, spine);
    return pivot;
  }

  const silkWingL = buildSilkWing(-1, wingUniformsL);
  const silkWingR = buildSilkWing(1, wingUniformsR);
  starlightWings.add(silkWingL, silkWingR);
  starlightGear.add(starlightWings);

  // Wingtip Stardust Trail Particles (active during gliding)
  const trailPool = [];
  const trailGeo = new THREE.OctahedronGeometry(0.045, 0);
  let trailSpawnAccum = 0;

  function spawnWingTrailParticle(worldPos, isAlt) {
    const def = CHARACTER_DEFS.find(c => c.id === gameState.activeCharId) || CHARACTER_DEFS[0];
    const colA = new THREE.Color(def.color || '#c084fc').multiplyScalar(1.45);
    const colB = new THREE.Color(def.trimColor || 0xe879f9).multiplyScalar(1.45);
    const mat = new THREE.MeshBasicMaterial({
      color: isAlt ? colB : colA,
      transparent: true,
      opacity: 0.9,
      depthWrite: false
    });
    const m = new THREE.Mesh(trailGeo, mat);
    m.position.copy(worldPos);
    m.position.x += (Math.random() - 0.5) * 0.22;
    m.position.y += (Math.random() - 0.5) * 0.16;
    m.position.z += (Math.random() - 0.5) * 0.22;
    scene.add(m);
    trailPool.push({ mesh: m, age: 0, life: 0.65 + Math.random() * 0.35, vy: 0.25 + Math.random() * 0.3 });
  }

  function updateWingTrail(dt, isGliding) {
    if (isGliding) {
      trailSpawnAccum += dt;
      while (trailSpawnAccum >= 0.045) {
        trailSpawnAccum -= 0.045;
        const leftTip = new THREE.Vector3(-1.55, 1.35, -0.35).applyMatrix4(playerGroup.matrixWorld);
        const rightTip = new THREE.Vector3(1.55, 1.35, -0.35).applyMatrix4(playerGroup.matrixWorld);
        spawnWingTrailParticle(leftTip, Math.random() > 0.45);
        spawnWingTrailParticle(rightTip, Math.random() > 0.45);
      }
    }
    for (let i = trailPool.length - 1; i >= 0; i--) {
      const p = trailPool[i];
      p.age += dt;
      const t = p.age / p.life;
      if (t >= 1) {
        scene.remove(p.mesh);
        p.mesh.material.dispose();
        trailPool.splice(i, 1);
      } else {
        p.mesh.position.y += p.vy * dt * 0.4;
        p.mesh.rotation.y += dt * 4.5;
        p.mesh.scale.setScalar(Math.max(0.05, 1 - t));
        p.mesh.material.opacity = (1 - t) * 0.88;
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 2. Built-in Procedural Fallback Character (hidden while real Gemini FBX loads/runs)
  // ---------------------------------------------------------------------------
  (function buildFallbackMesh() {
    const root = new THREE.Group();
    root.visible = false; // Stay hidden until fallback is needed
    playerModel.root = root;
    playerGroup.add(root);

    const customGroup = new THREE.Group();
    customGroup.visible = false;
    playerModel.customGroup = customGroup;
    playerGroup.add(customGroup);

    const skinMat = new THREE.MeshStandardMaterial({ color: 0xfae2d4, roughness: 0.85, metalness: 0.0 });
    const hairMat = new THREE.MeshStandardMaterial({ color: 0x8b5cf6, roughness: 0.55, metalness: 0.08 });
    const hairTipMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x1d68e8,
      emissiveIntensity: 0.45,
      roughness: 0.42
    });
    const outfitMat = new THREE.MeshStandardMaterial({ color: 0xeee9f8, roughness: 0.84, metalness: 0.02 });
    const accentMat = new THREE.MeshStandardMaterial({ color: 0x6d28d9, roughness: 0.65, metalness: 0.06 });
    const trimMat = new THREE.MeshStandardMaterial({
      color: 0x5cc8ff,
      emissive: 0x38bdf8,
      emissiveIntensity: 1.15,
      roughness: 0.3
    });
    const bootMat = new THREE.MeshStandardMaterial({ color: 0x221d4f, roughness: 0.52, metalness: 0.1 });
    const sockMat = new THREE.MeshStandardMaterial({ color: 0xedeff5, roughness: 0.88 });
    const weaponMat = new THREE.MeshStandardMaterial({
      color: 0xb77cff,
      emissive: 0x9333ea,
      emissiveIntensity: 1.25,
      roughness: 0.25
    });

    playerModel.hairMat = hairMat;
    playerModel.hairTipMat = hairTipMat;
    playerModel.outfitMat = outfitMat;
    playerModel.accentMat = accentMat;
    playerModel.trimMat = trimMat;
    playerModel.weaponMat = weaponMat;

    function makeLeg(sideX) {
      const pivot = new THREE.Group();
      pivot.position.set(sideX, 0.82, 0);
      const thigh = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.082, 0.34, 10), skinMat);
      thigh.position.y = -0.17;
      thigh.castShadow = true;
      pivot.add(thigh);
      const garter = new THREE.Mesh(new THREE.TorusGeometry(0.084, 0.015, 6, 12), trimMat);
      garter.rotation.x = Math.PI / 2;
      garter.position.y = -0.34;
      pivot.add(garter);
      const sock = new THREE.Mesh(new THREE.CylinderGeometry(0.082, 0.068, 0.26, 10), sockMat);
      sock.position.y = -0.47;
      pivot.add(sock);
      const boot = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.078, 0.22, 10), bootMat);
      boot.position.y = -0.71;
      boot.castShadow = true;
      pivot.add(boot);
      const foot = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.08, 0.22), bootMat);
      foot.position.set(0, -0.78, 0.04);
      pivot.add(foot);
      return pivot;
    }
    playerModel.leftLeg = makeLeg(-0.14);
    playerModel.rightLeg = makeLeg(0.14);
    root.add(playerModel.leftLeg, playerModel.rightLeg);

    const skirtGroup = new THREE.Group();
    skirtGroup.position.y = 0.94;
    const innerSkirt = new THREE.Mesh(new THREE.ConeGeometry(0.39, 0.44, 14), outfitMat);
    innerSkirt.position.y = -0.16;
    skirtGroup.add(innerSkirt);
    for (let i = 0; i < 10; i++) {
      const ang = (i / 10) * Math.PI * 2;
      const pleat = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.42, 0.04), accentMat);
      pleat.position.set(Math.sin(ang) * 0.27, -0.15, Math.cos(ang) * 0.27);
      pleat.rotation.y = ang;
      pleat.rotation.x = -0.38;
      pleat.castShadow = true;
      skirtGroup.add(pleat);
    }
    const hemRing = new THREE.Mesh(new THREE.TorusGeometry(0.365, 0.016, 6, 24), trimMat);
    hemRing.rotation.x = Math.PI / 2;
    hemRing.position.y = -0.35;
    skirtGroup.add(hemRing);
    root.add(skirtGroup);

    const ribbonPivot = new THREE.Group();
    ribbonPivot.position.set(0, 1.0, -0.22);
    const bowL = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.22, 6), accentMat);
    bowL.position.set(-0.11, 0, -0.02);
    bowL.rotation.z = Math.PI * 0.55;
    const bowR = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.22, 6), accentMat);
    bowR.position.set(0.11, 0, -0.02);
    bowR.rotation.z = -Math.PI * 0.55;
    const tailL = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.58, 0.02), accentMat);
    tailL.position.set(-0.08, -0.28, -0.06);
    tailL.rotation.x = 0.28;
    tailL.rotation.z = -0.14;
    const tailR = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.58, 0.02), accentMat);
    tailR.position.set(0.08, -0.28, -0.06);
    tailR.rotation.x = 0.28;
    tailR.rotation.z = 0.14;
    ribbonPivot.add(bowL, bowR, tailL, tailR);
    playerModel.ribbonPivot = ribbonPivot;
    root.add(ribbonPivot);

    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.21, 0.48, 12), outfitMat);
    torso.position.y = 1.23;
    torso.scale.z = 0.82;
    torso.castShadow = true;
    root.add(torso);

    const capeCollar = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.34, 0.16, 12, 1, true), accentMat);
    capeCollar.position.y = 1.43;
    root.add(capeCollar);

    const chestBrooch = createFourPointStar(0.11, 0.02, trimMat);
    chestBrooch.position.set(0, 1.36, 0.19);
    root.add(chestBrooch);

    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.075, 0.14, 8), skinMat);
    neck.position.y = 1.53;
    root.add(neck);

    const faceMat = new THREE.MeshStandardMaterial({
      map: getAnimeFaceTexture(CHARACTER_DEFS[0]),
      roughness: 0.88,
      metalness: 0.0,
      emissive: 0xffe4d6,
      emissiveIntensity: 0.08
    });
    playerModel.faceMat = faceMat;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.32, 20, 16), faceMat);
    head.position.y = 1.84;
    head.scale.set(0.98, 1.03, 0.94);
    head.rotation.y = -Math.PI / 2;
    head.castShadow = true;
    playerModel.head = head;
    root.add(head);

    const hairGroup = new THREE.Group();
    hairGroup.position.y = 1.84;
    root.add(hairGroup);

    const hairCap = new THREE.Mesh(new THREE.SphereGeometry(0.352, 18, 14, 0, Math.PI * 2, 0, Math.PI * 0.43), hairMat);
    hairCap.position.y = 0.04;
    hairCap.castShadow = true;
    hairGroup.add(hairCap);

    const hairBackDome = new THREE.Mesh(
      new THREE.SphereGeometry(0.348, 16, 12, Math.PI * 0.62, Math.PI * 0.76, Math.PI * 0.22, Math.PI * 0.68),
      hairMat
    );
    hairBackDome.rotation.y = Math.PI / 2;
    hairGroup.add(hairBackDome);

    [
      [-0.19, 0.16, 0.27, 0.068, 0.18, 0.24],
      [-0.09, 0.19, 0.31, 0.062, 0.15, 0.10],
      [0.0, 0.20, 0.32, 0.065, 0.14, 0.0],
      [0.09, 0.19, 0.31, 0.062, 0.15, -0.10],
      [0.19, 0.16, 0.27, 0.068, 0.18, -0.24]
    ].forEach(([bx, by, bz, br, bh, rz]) => {
      const bang = new THREE.Mesh(new THREE.ConeGeometry(br, bh, 7), hairMat);
      bang.position.set(bx, by, bz);
      bang.rotation.x = Math.PI + 0.12;
      bang.rotation.z = rz;
      hairGroup.add(bang);
    });

    [-1, 1].forEach(side => {
      const lock = new THREE.Mesh(new THREE.ConeGeometry(0.075, 0.46, 7), hairMat);
      lock.position.set(side * 0.29, -0.1, 0.13);
      lock.rotation.x = Math.PI - 0.1;
      lock.rotation.z = side * 0.12;
      hairGroup.add(lock);
    });

    const hairBackPivot = new THREE.Group();
    hairBackPivot.position.set(0, 0.02, -0.22);
    hairGroup.add(hairBackPivot);
    playerModel.hairBackPivot = hairBackPivot;

    function makeTwinTail(side) {
      const tg = new THREE.Group();
      tg.position.set(side * 0.32, 0.04, -0.05);
      const tie = new THREE.Mesh(new THREE.TorusGeometry(0.075, 0.02, 6, 12), trimMat);
      tie.rotation.y = Math.PI / 2;
      tg.add(tie);
      const upper = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.115, 0.56, 10), hairMat);
      upper.position.set(side * 0.09, -0.28, -0.06);
      upper.rotation.z = side * 0.18;
      upper.rotation.x = 0.14;
      upper.castShadow = true;
      tg.add(upper);
      const tip = new THREE.Mesh(new THREE.ConeGeometry(0.115, 0.48, 10), hairTipMat);
      tip.position.set(side * 0.18, -0.78, -0.13);
      tip.rotation.x = Math.PI + 0.14;
      tip.rotation.z = side * 0.18;
      tg.add(tip);
      return tg;
    }
    playerModel.twinL = makeTwinTail(-1);
    playerModel.twinR = makeTwinTail(1);
    hairBackPivot.add(playerModel.twinL, playerModel.twinR);

    const longBack = new THREE.Group();
    const drape = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.34, 0.92, 10), hairMat);
    drape.position.set(0, -0.46, -0.12);
    drape.scale.z = 0.45;
    drape.rotation.x = 0.18;
    drape.castShadow = true;
    const drapeTip = new THREE.Mesh(new THREE.ConeGeometry(0.32, 0.36, 10), hairTipMat);
    drapeTip.position.set(0, -1.06, -0.22);
    drapeTip.scale.z = 0.45;
    drapeTip.rotation.x = Math.PI + 0.18;
    longBack.add(drape, drapeTip);
    playerModel.longBack = longBack;
    hairBackPivot.add(longBack);

    const bobBack = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.34, 0.38, 12), hairMat);
    bobBack.position.set(0, -0.18, -0.02);
    playerModel.bobBack = bobBack;
    hairBackPivot.add(bobBack);

    function makeArm(sideX) {
      const pivot = new THREE.Group();
      pivot.position.set(sideX, 1.42, 0);
      const sleeve = new THREE.Mesh(new THREE.ConeGeometry(0.12, 0.34, 9), outfitMat);
      sleeve.position.y = -0.15;
      sleeve.rotation.x = Math.PI;
      pivot.add(sleeve);
      const cuff = new THREE.Mesh(new THREE.TorusGeometry(0.11, 0.016, 6, 12), trimMat);
      cuff.rotation.x = Math.PI / 2;
      cuff.position.y = -0.31;
      pivot.add(cuff);
      const forearm = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.048, 0.28, 8), skinMat);
      forearm.position.y = -0.38;
      pivot.add(forearm);
      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.055, 8, 8), skinMat);
      hand.position.y = -0.53;
      pivot.add(hand);
      return pivot;
    }
    playerModel.leftArm = makeArm(-0.27);
    playerModel.rightArm = makeArm(0.27);
    root.add(playerModel.leftArm, playerModel.rightArm);

    playerGroup.position.set(0, getTerrainHeight(0, 12), 12);
    scene.add(playerGroup);
  })();

  // ---------------------------------------------------------------------------
  // 3. Geometry Sanitizer + Anime Material Calibration + Fresnel Rim Light
  // ---------------------------------------------------------------------------
  function sanitizeGeometryForAnimeRendering(mesh) {
    const geo = mesh && mesh.geometry;
    if (!geo) return;

    const posAttr = geo.attributes.position;
    if (posAttr) {
      let dirty = false;
      for (let i = 0; i < posAttr.count; i++) {
        const x = posAttr.getX(i);
        const y = posAttr.getY(i);
        const z = posAttr.getZ(i);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
          posAttr.setXYZ(i, 0, 0, 0);
          dirty = true;
        }
      }
      if (dirty) posAttr.needsUpdate = true;
    }

    if (!geo.attributes.normal) {
      geo.computeVertexNormals();
    }
    const normAttr = geo.attributes.normal;
    if (normAttr) {
      let dirty = false;
      for (let i = 0; i < normAttr.count; i++) {
        const nx = normAttr.getX(i);
        const ny = normAttr.getY(i);
        const nz = normAttr.getZ(i);
        const lenSq = nx * nx + ny * ny + nz * nz;
        if (!Number.isFinite(lenSq) || lenSq < 1e-6) {
          normAttr.setXYZ(i, 0, 1, 0);
          dirty = true;
        } else if (Math.abs(lenSq - 1.0) > 0.05) {
          const inv = 1 / Math.sqrt(lenSq);
          normAttr.setXYZ(i, nx * inv, ny * inv, nz * inv);
          dirty = true;
        }
      }
      if (dirty) normAttr.needsUpdate = true;
    }

    const swAttr = geo.attributes.skinWeight;
    if (swAttr) {
      let dirty = false;
      for (let i = 0; i < swAttr.count; i++) {
        let w0 = swAttr.getX(i);
        let w1 = swAttr.getY(i);
        let w2 = swAttr.getZ(i);
        let w3 = swAttr.getW(i);
        if (!Number.isFinite(w0) || w0 < 0) { w0 = 0; dirty = true; }
        if (!Number.isFinite(w1) || w1 < 0) { w1 = 0; dirty = true; }
        if (!Number.isFinite(w2) || w2 < 0) { w2 = 0; dirty = true; }
        if (!Number.isFinite(w3) || w3 < 0) { w3 = 0; dirty = true; }
        const sum = w0 + w1 + w2 + w3;
        if (sum < 1e-5) {
          swAttr.setXYZW(i, 1, 0, 0, 0);
          dirty = true;
        } else if (Math.abs(sum - 1.0) > 0.01) {
          swAttr.setXYZW(i, w0 / sum, w1 / sum, w2 / sum, w3 / sum);
          dirty = true;
        }
      }
      if (dirty) swAttr.needsUpdate = true;
    }

    // Surgical Mixamo Auto-Rig Repair for Detached Back-Ribbon / Shoulder-Streamer Islands:
    // Mixamo proximity skinning accidentally binds the twin hanging back ribbons (separate mesh islands)
    // to LeftHandIndex1-3 / RightHandIndex1-3 / Hand / ForeArm so the ribbons swing with her hands when walking!
    // We detect ONLY those non-main ribbon islands automatically via welded-vertex topology and re-skin them
    // cleanly to torso bones (Spine2 -> Spine1 -> Spine -> Hips) while leaving her real arms & hands 100% untouched.
    repairDetachedRibbonSkinWeights(mesh);
  }

  function repairDetachedRibbonSkinWeights(mesh) {
    if (!mesh || !mesh.isSkinnedMesh || !mesh.skeleton || !mesh.skeleton.bones || !mesh.geometry) return;
    const geo = mesh.geometry;
    const posAttr = geo.attributes.position;
    const siAttr = geo.attributes.skinIndex;
    const swAttr = geo.attributes.skinWeight;
    if (!posAttr || !siAttr || !swAttr) return;

    const bones = mesh.skeleton.bones;
    const boneIdxByKey = {};
    const fingerBoneSet = new Set();
    for (let i = 0; i < bones.length; i++) {
      const k = normalizeBoneKey(bones[i].name);
      if (k && boneIdxByKey[k] === undefined) boneIdxByKey[k] = i;
      if (/hand(index|middle|ring|pinky|thumb)/.test(k)) {
        fingerBoneSet.add(i);
      }
    }
    if (fingerBoneSet.size === 0) return;

    const hipsIdx = boneIdxByKey.hips;
    const spineIdx = boneIdxByKey.spine ?? hipsIdx;
    const spine1Idx = boneIdxByKey.spine1 ?? spineIdx;
    const spine2Idx = boneIdxByKey.spine2 ?? spine1Idx;
    const lShoulderIdx = boneIdxByKey.leftshoulder ?? spine2Idx;
    const rShoulderIdx = boneIdxByKey.rightshoulder ?? spine2Idx;
    if (hipsIdx === undefined || spine2Idx === undefined) return;

    const vCount = posAttr.count;
    // Step 1: Weld coincident expanded vertices (1e-4 precision) to recover exact topological mesh islands
    const keyToWeld = new Map();
    const vertToWeld = new Int32Array(vCount);
    let weldCount = 0;
    for (let i = 0; i < vCount; i++) {
      const k = `${Math.round(posAttr.getX(i) * 1e4)},${Math.round(posAttr.getY(i) * 1e4)},${Math.round(posAttr.getZ(i) * 1e4)}`;
      let wid = keyToWeld.get(k);
      if (wid === undefined) {
        wid = weldCount++;
        keyToWeld.set(k, wid);
      }
      vertToWeld[i] = wid;
    }

    // Step 2: Build adjacency across triangles
    const adj = Array.from({ length: weldCount }, () => []);
    const idxAttr = geo.index;
    const triCount = idxAttr ? Math.floor(idxAttr.count / 3) : Math.floor(vCount / 3);
    for (let t = 0; t < triCount; t++) {
      const ia = idxAttr ? idxAttr.getX(t * 3) : (t * 3);
      const ib = idxAttr ? idxAttr.getX(t * 3 + 1) : (t * 3 + 1);
      const ic = idxAttr ? idxAttr.getX(t * 3 + 2) : (t * 3 + 2);
      const wa = vertToWeld[ia], wb = vertToWeld[ib], wc = vertToWeld[ic];
      if (wa !== wb) { adj[wa].push(wb); adj[wb].push(wa); }
      if (wb !== wc) { adj[wb].push(wc); adj[wc].push(wb); }
      if (wc !== wa) { adj[wc].push(wa); adj[wa].push(wc); }
    }

    // Step 3: Connected components via iterative BFS
    const compOfWeld = new Int32Array(weldCount);
    compOfWeld.fill(-1);
    const compSizes = [];
    const queue = [];
    for (let w = 0; w < weldCount; w++) {
      if (compOfWeld[w] !== -1) continue;
      const cid = compSizes.length;
      let size = 0;
      compOfWeld[w] = cid;
      queue.length = 0;
      queue.push(w);
      let head = 0;
      while (head < queue.length) {
        const cur = queue[head++];
        size++;
        const nbs = adj[cur];
        for (let j = 0; j < nbs.length; j++) {
          const nb = nbs[j];
          if (compOfWeld[nb] === -1) {
            compOfWeld[nb] = cid;
            queue.push(nb);
          }
        }
      }
      compSizes.push(size);
    }

    let mainCompId = 0;
    for (let c = 1; c < compSizes.length; c++) {
      if (compSizes[c] > compSizes[mainCompId]) mainCompId = c;
    }
    const mainSize = compSizes[mainCompId] || 1;

    // Step 4: Flag non-main islands that have mistaken finger-bone weights (exact signature of Mixamo ribbon bleed)
    const compHasFingerBleed = new Uint8Array(compSizes.length);
    const compMinY = new Float32Array(compSizes.length);
    const compMaxY = new Float32Array(compSizes.length);
    const compSumX = new Float32Array(compSizes.length);
    const compVertCnt = new Int32Array(compSizes.length);
    compMinY.fill(Infinity);
    compMaxY.fill(-Infinity);

    for (let i = 0; i < vCount; i++) {
      const cid = compOfWeld[vertToWeld[i]];
      if (cid === mainCompId || compSizes[cid] >= mainSize * 0.35) continue;
      const vx = posAttr.getX(i);
      const vy = posAttr.getY(i);
      if (vy < compMinY[cid]) compMinY[cid] = vy;
      if (vy > compMaxY[cid]) compMaxY[cid] = vy;
      compSumX[cid] += vx;
      compVertCnt[cid]++;

      if (!compHasFingerBleed[cid]) {
        const i0 = Math.round(siAttr.getX(i)), i1 = Math.round(siAttr.getY(i));
        const i2 = Math.round(siAttr.getZ(i)), i3 = Math.round(siAttr.getW(i));
        if (
          (fingerBoneSet.has(i0) && swAttr.getX(i) > 0.01) ||
          (fingerBoneSet.has(i1) && swAttr.getY(i) > 0.01) ||
          (fingerBoneSet.has(i2) && swAttr.getZ(i) > 0.01) ||
          (fingerBoneSet.has(i3) && swAttr.getW(i) > 0.01)
        ) {
          compHasFingerBleed[cid] = 1;
        }
      }
    }

    // Step 5: Re-skin ONLY those detected back-ribbon islands smoothly to torso/shoulder bones
    let fixedVerts = 0;
    for (let i = 0; i < vCount; i++) {
      const cid = compOfWeld[vertToWeld[i]];
      if (!compHasFingerBleed[cid]) continue;

      const minY = compMinY[cid];
      const spanY = Math.max(1e-4, compMaxY[cid] - minY);
      const yFrac = Math.max(0, Math.min(1, (posAttr.getY(i) - minY) / spanY));
      const isLeft = (compSumX[cid] / Math.max(1, compVertCnt[cid])) >= 0;
      const shoulderIdx = isLeft ? lShoulderIdx : rShoulderIdx;

      if (yFrac >= 0.72) {
        // Upper shoulder puff/cuff: anchored cleanly to Spine2 + Shoulder (zero Hand/ForeArm/Arm stretch!)
        const topT = smooth01((yFrac - 0.72) / 0.28);
        const wShoulder = 0.20 + topT * 0.22;
        const wSpine2 = 0.62 - topT * 0.04;
        const wSpine1 = 1.0 - wShoulder - wSpine2;
        siAttr.setXYZW(i, spine2Idx, shoulderIdx, spine1Idx, 0);
        swAttr.setXYZW(i, wSpine2, wShoulder, Math.max(0, wSpine1), 0);
      } else if (yFrac >= 0.36) {
        // Upper-mid hanging ribbon transitioning smoothly down the back
        const midT = smooth01((yFrac - 0.36) / 0.36);
        const wSpine2 = midT * 0.56;
        const wSpine1 = 0.38 + (1 - Math.abs(midT - 0.5) * 2) * 0.16;
        const wSpine = (1 - midT) * 0.42;
        const wHips = Math.max(0, 1.0 - wSpine2 - wSpine1 - wSpine);
        const s = wSpine2 + wSpine1 + wSpine + wHips;
        siAttr.setXYZW(i, spine2Idx, spine1Idx, spineIdx, hipsIdx);
        swAttr.setXYZW(i, wSpine2 / s, wSpine1 / s, wSpine / s, wHips / s);
      } else {
        // Lower hanging back ribbon tail: follows Hips & lower Spine gracefully behind her dress!
        const lowT = smooth01(yFrac / 0.36);
        const wHips = 0.78 - lowT * 0.36;
        const wSpine = 0.22 + lowT * 0.22;
        const wSpine1 = lowT * 0.14;
        const s = wHips + wSpine + wSpine1;
        siAttr.setXYZW(i, hipsIdx, spineIdx, spine1Idx, 0);
        swAttr.setXYZW(i, wHips / s, wSpine / s, wSpine1 / s, 0);
      }
      fixedVerts++;
    }

    if (fixedVerts > 0) {
      siAttr.needsUpdate = true;
      swAttr.needsUpdate = true;
    }
  }

  function convertToAnimeMaterial(origMat) {
    const map = origMat && origMat.map ? origMat.map : null;
    if (map) {
      map.colorSpace = THREE.SRGBColorSpace;
      map.anisotropy = 4;
      map.needsUpdate = true;
    }

    const mat = new THREE.MeshStandardMaterial({
      name: (origMat && origMat.name) || 'gemini_anime_mat',
      color: map ? new THREE.Color(0xffffff) : (origMat && origMat.color ? origMat.color.clone() : new THREE.Color(0xf4f0ff)),
      map,
      // Intentionally drop Tripo normalMap on smooth anime surfaces to prevent degenerate-UV tangent NaNs
      normalMap: null,
      alphaMap: origMat && origMat.alphaMap ? origMat.alphaMap : null,
      transparent: !!(origMat && origMat.transparent),
      alphaTest: origMat && origMat.alphaTest ? origMat.alphaTest : 0.0,
      roughness: 0.84,
      metalness: 0.03,
      // Shadow lift proportional to painted anime albedo keeps face clear & stockings rich
      emissive: new THREE.Color(0xfff6f0),
      emissiveMap: map,
      emissiveIntensity: 0.16,
      side: THREE.DoubleSide
    });

    mat.customProgramCacheKey = () => 'gemini-anime-fresnel-rim-v3';
    mat.onBeforeCompile = shader => {
      shader.uniforms.uRimColor = animeRimUniforms.uRimColor;
      shader.uniforms.uRimStrength = animeRimUniforms.uRimStrength;
      shader.uniforms.uRimPower = animeRimUniforms.uRimPower;

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform vec3 uRimColor;
          uniform float uRimStrength;
          uniform float uRimPower;`
        )
        .replace(
          '#include <dithering_fragment>',
          `if (!(gl_FragColor.r >= 0.0 && gl_FragColor.r < 65000.0)) gl_FragColor.r = 0.2;
          if (!(gl_FragColor.g >= 0.0 && gl_FragColor.g < 65000.0)) gl_FragColor.g = 0.2;
          if (!(gl_FragColor.b >= 0.0 && gl_FragColor.b < 65000.0)) gl_FragColor.b = 0.25;
          float nLen = length(normal);
          float vLen = length(vViewPosition);
          vec3 rimN = (nLen > 0.0001 && nLen < 1000.0) ? (normal / nLen) : vec3(0.0, 0.0, 1.0);
          vec3 rimV = (vLen > 0.0001 && vLen < 10000.0) ? (vViewPosition / vLen) : vec3(0.0, 0.0, 1.0);
          float rimDot = clamp(dot(rimN, rimV), 0.0, 0.9999);
          float rimFactor = pow(max(1.0 - rimDot, 0.0001), max(uRimPower, 0.5));
          float rimUpBias = smoothstep(-0.35, 0.65, rimN.y);
          vec3 rimLight = clamp(uRimColor * rimFactor * (0.42 + 0.58 * rimUpBias) * uRimStrength, 0.0, 1.8);
          gl_FragColor.rgb += rimLight;
          #include <dithering_fragment>`
        );
    };

    calibratedAnimeMats.push(mat);
    return mat;
  }

  function updateRimAtmosphere(rimCol, rimStrength, rimPower, charEmissive) {
    // Harmonize time-of-day atmospheric rim light with 28% active resonance form tint
    blendedRimTemp.copy(rimCol).lerp(activeFormRimTint, 0.28);
    animeRimUniforms.uRimColor.value.copy(blendedRimTemp);
    animeRimUniforms.uRimStrength.value = rimStrength + (resonancePulseTimer > 0 ? 0.35 * (resonancePulseTimer / 0.55) : 0);
    animeRimUniforms.uRimPower.value = rimPower;
    for (const m of calibratedAnimeMats) {
      m.emissiveIntensity = charEmissive;
    }
  }

  function triggerResonancePulse() {
    resonancePulseTimer = 0.55;
  }

  function applyCharacterAppearance() {
    const def = CHARACTER_DEFS.find(c => c.id === gameState.activeCharId) || CHARACTER_DEFS[0];

    // Update fallback model materials
    playerModel.faceMat.map = getAnimeFaceTexture(def);
    playerModel.faceMat.needsUpdate = true;
    playerModel.hairMat.color.setHex(def.hairColor);
    playerModel.hairTipMat.color.setHex(def.hairTipColor || def.hairColor);
    playerModel.outfitMat.color.setHex(def.outfitColor);
    playerModel.accentMat.color.setHex(def.accentColor);
    playerModel.trimMat.color.setHex(def.trimColor || 0x38bdf8);
    playerModel.trimMat.emissive.setHex(def.trimColor || 0x38bdf8);
    playerModel.weaponMat.color.set(def.color);
    playerModel.weaponMat.emissive.set(def.color);

    const hs = def.hairStyle || 'twintail';
    playerModel.twinL.visible = (hs === 'gemini' || hs === 'twintail');
    playerModel.twinR.visible = (hs === 'gemini' || hs === 'twintail');
    playerModel.longBack.visible = (hs === 'gemini' || hs === 'long');
    playerModel.bobBack.visible = (hs === 'bob');

    // Switch Gemini's floating 3D weapon silhouette + halo palette + rim tint + silk glider colors
    const wpType = def.weaponType || 'scepter';
    Object.entries(weaponMeshes).forEach(([k, meshGroup]) => {
      meshGroup.visible = (k === wpType);
    });

    activeFormRimTint.setHex(def.rimTint || 0xc4b5fd);
    const primaryCol = new THREE.Color(def.color);
    const secondaryCol = new THREE.Color(def.trimColor || 0x38bdf8);
    gemVioletMat.color.copy(primaryCol);
    gemVioletMat.emissive.copy(primaryCol);
    gemCyanMat.color.copy(secondaryCol);
    gemCyanMat.emissive.copy(secondaryCol);
    haloArcRing.material.color.copy(primaryCol);
    haloArcRing.material.emissive.copy(primaryCol);
    haloInnerRing.material.color.copy(secondaryCol);
    haloInnerRing.material.emissive.copy(secondaryCol);
    wingUniformsL.uPrimaryColor.value.copy(primaryCol);
    wingUniformsL.uSecondaryColor.value.copy(secondaryCol);
    wingUniformsR.uPrimaryColor.value.copy(primaryCol);
    wingUniformsR.uSecondaryColor.value.copy(secondaryCol);
  }

  // ---------------------------------------------------------------------------
  // 4. Animation Clip Management & Mixamo Locomotion State Machine
  // ---------------------------------------------------------------------------
  function crossfadeCustomAction(nextAction, duration = 0.18, options = {}) {
    if (!nextAction) return;
    const prev = customModelState.currentAction;
    if (prev === nextAction && !options.forceRestart) {
      if (options.timeScale !== undefined) nextAction.setEffectiveTimeScale(options.timeScale);
      return;
    }

    nextAction.reset();
    nextAction.enabled = true;
    nextAction.setEffectiveWeight(1);
    nextAction.setEffectiveTimeScale(options.timeScale ?? 1.0);
    if (options.once) {
      nextAction.setLoop(THREE.LoopOnce, 1);
      nextAction.clampWhenFinished = true;
    } else {
      nextAction.setLoop(THREE.LoopRepeat, Infinity);
      nextAction.clampWhenFinished = false;
    }
    nextAction.play();

    if (prev && prev !== nextAction) {
      prev.crossFadeTo(nextAction, duration, !options.once);
    }
    customModelState.currentAction = nextAction;
  }

  function remapCustomClips() {
    if (!customModelState.clips.length) {
      customModelState.mapped = {
        idle: null, walk: null, run: null, sprint: null, stop: null,
        jump: null, glide: null, dash: null, strafeLeft: null, strafeRight: null,
        attack: null, skill: null
      };
      return;
    }
    const clips = customModelState.clips;
    const findExactOrMatch = (exactName, keywords) => {
      const exact = clips.find(c => (c.name || '').toLowerCase() === exactName);
      return exact ? exact.name : matchClipName(clips, keywords);
    };

    customModelState.mapped = {
      idle: findExactOrMatch('idle', ['idle', 'stand', 'breath', 'wait', '待机']) || clips[0].name,
      walk: findExactOrMatch('walk', ['walking', 'walk', 'stride', 'slow', '走']),
      run: findExactOrMatch('run', ['running', 'run', 'jog', '跑']),
      sprint: findExactOrMatch('sprint', ['fast run', 'sprint', 'fast', '冲刺']),
      stop: findExactOrMatch('stop', ['run to stop', 'stop', 'brake', '急停']),
      jump: findExactOrMatch('jump', ['jump', 'leap', '跳']),
      glide: findExactOrMatch('glide', ['glide', 'float', 'fly', 'hover', '滑翔', '飘']),
      dash: findExactOrMatch('dash', ['dash', 'roll', 'dodge', 'evade', '闪避']),
      strafeLeft: findExactOrMatch('strafeleft', ['left strafe', 'strafeleft']),
      strafeRight: findExactOrMatch('straferight', ['right strafe', 'straferight']),
      attack: findExactOrMatch('attack', ['attack', 'slash', 'swing', 'punch', '普攻', '攻击']),
      skill: findExactOrMatch('skill', ['skill', 'magic', 'spell', 'cast', 'burst', '技能', '大招'])
    };

    if (!customModelState.mapped.walk) customModelState.mapped.walk = customModelState.mapped.run || customModelState.mapped.idle;
    if (!customModelState.mapped.run) customModelState.mapped.run = customModelState.mapped.walk || customModelState.mapped.idle;
    if (!customModelState.mapped.sprint) customModelState.mapped.sprint = customModelState.mapped.run || customModelState.mapped.idle;
  }

  function regroundCustomModel() {
    if (!customModelState.scaleWrapper || !customModelState.rawModel) return;
    const wrapper = customModelState.scaleWrapper;
    // Measure world min.y relative to playerGroup
    playerGroup.updateMatrixWorld(true);
    const box = computeExactModelBounds(customModelState.rawModel);
    if (!box.isEmpty()) {
      const groupWorldY = playerGroup.position.y;
      const footOffset = box.min.y - groupWorldY;
      // Nudge wrapper Y so soles touch y = 0 precisely (clamp crazy values if posed mid-jump)
      if (Math.abs(footOffset) < 0.65) {
        wrapper.position.y -= footOffset;
      }
    }
  }

  function registerExtraClip(clip, fallbackName, silent = false) {
    if (!clip || !customModelState.mixer) return false;
    const cleanName = (fallbackName || clip.name || 'Anim').replace(/\.(fbx|glb|gltf)$/i, '').trim() || ('Anim_' + (customModelState.clips.length + 1));
    const sanitized = sanitizeAndLockClip(clip, customModelState.rawModel, cleanName);
    sanitized.name = cleanName;

    const existIdx = customModelState.clips.findIndex(c => c.name === cleanName);
    if (existIdx >= 0) customModelState.clips.splice(existIdx, 1);
    customModelState.clips.push(sanitized);
    customModelState.actions[cleanName] = customModelState.mixer.clipAction(sanitized);

    remapCustomClips();

    // As soon as the dedicated idle clip lands, switch to it cleanly and lock exact ground contact
    if (cleanName.toLowerCase() === 'idle' && customModelState.currentState === 'idle') {
      crossfadeCustomAction(customModelState.actions[cleanName], 0.14, { forceRestart: true });
      customModelState.mixer.update(0.016);
      if (!customModelState.regroundedAfterIdle) {
        regroundCustomModel();
        customModelState.regroundedAfterIdle = true;
      }
    }

    if (!silent) notifyModelUI();
    return true;
  }

  function applyLoadedModelRoot(model, clips, displayName, silentToast = false) {
    if (!playerModel.customGroup || !model) {
      if (!silentToast) notifyToast('模型文件中未找到 3D 场景数据');
      return;
    }

    while (playerModel.customGroup.children.length > 0) {
      playerModel.customGroup.remove(playerModel.customGroup.children[0]);
    }
    calibratedAnimeMats.length = 0;

    // Sanitize degenerate AI-mesh normals/skinWeights & calibrate anime materials + Fresnel Rim Light
    model.traverse(obj => {
      if (obj.isMesh || obj.isSkinnedMesh) {
        sanitizeGeometryForAnimeRendering(obj);
        obj.castShadow = true;
        obj.receiveShadow = true;
        obj.frustumCulled = false;
        if (obj.material) {
          if (Array.isArray(obj.material)) {
            obj.material = obj.material.map(m => convertToAnimeMaterial(m));
          } else {
            obj.material = convertToAnimeMaterial(obj.material);
          }
        }
      }
    });

    const scaleWrapper = new THREE.Group();
    scaleWrapper.add(model);

    // Measure bind-pose bounds while detached at origin (0,0,0) so playerGroup position never pollutes center
    const box = computeExactModelBounds(scaleWrapper);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);

    const targetHeight = GEMINI_ASSETS.targetHeight || 1.72;
    const baseScale = size.y > 0.001 ? targetHeight / size.y : 1.0;
    scaleWrapper.scale.setScalar(baseScale);
    // Keep already-centered models anchored at exact X=0, Z=0 so trailing hair doesn't pull pivot off-axis
    const offX = Math.abs(center.x) > size.x * 0.28 ? -center.x * baseScale : 0;
    const offZ = Math.abs(center.z) > size.z * 0.35 ? -center.z * baseScale : 0;
    scaleWrapper.position.set(offX, -box.min.y * baseScale, offZ);

    playerModel.customGroup.add(scaleWrapper);

    playerModel.customGroup.scale.setScalar(customModelState.userScale);
    playerModel.customGroup.rotation.y = customModelState.flipY;
    playerModel.customGroup.visible = true;
    if (playerModel.root) playerModel.root.visible = false;

    customModelState.active = true;
    customModelState.name = displayName || 'Gemini_3D';
    customModelState.model = scaleWrapper;
    customModelState.scaleWrapper = scaleWrapper;
    customModelState.rawModel = model;
    customModelState.baseScale = baseScale;
    customModelState.clips = [];
    customModelState.actions = {};
    customModelState.currentAction = null;
    customModelState.currentState = 'idle';
    customModelState.manualPreviewTimer = 0;
    customModelState.regroundedAfterIdle = false;
    customModelState.mixer = new THREE.AnimationMixer(model);

    // Cache full Mixamo skeletal bone handles & measure exact anatomical right-side sign in bind pose
    const boneMap = {};
    model.traverse(obj => {
      if (obj.isBone || obj.type === 'Bone') {
        const k = normalizeBoneKey(obj.name);
        if (k && !boneMap[k]) boneMap[k] = obj;
      }
    });
    customModelState.rigBones = {
      hips: boneMap.hips || null,
      spine: boneMap.spine || null,
      spine1: boneMap.spine1 || null,
      spine2: boneMap.spine2 || boneMap.spine1 || null,
      neck: boneMap.neck || null,
      head: boneMap.head || null,
      rightShoulder: boneMap.rightshoulder || null,
      rightArm: boneMap.rightarm || null,
      rightForeArm: boneMap.rightforearm || null,
      rightHand: boneMap.righthand || null,
      leftShoulder: boneMap.leftshoulder || null,
      leftArm: boneMap.leftarm || null,
      leftForeArm: boneMap.leftforearm || null,
      leftHand: boneMap.lefthand || null,
      rightUpLeg: boneMap.rightupleg || null,
      rightLeg: boneMap.rightleg || null,
      rightFoot: boneMap.rightfoot || null,
      leftUpLeg: boneMap.leftupleg || null,
      leftLeg: boneMap.leftleg || null,
      leftFoot: boneMap.leftfoot || null
    };
    if (customModelState.rigBones.rightArm && customModelState.rigBones.leftArm) {
      scaleWrapper.updateMatrixWorld(true);
      const rPos = new THREE.Vector3();
      const lPos = new THREE.Vector3();
      customModelState.rigBones.rightArm.getWorldPosition(rPos);
      customModelState.rigBones.leftArm.getWorldPosition(lPos);
      customModelState.rightSideSign = rPos.x <= lPos.x ? -1 : 1;
    } else {
      customModelState.rightSideSign = -1;
    }

    const baseLabel = (displayName || '').replace(/\.(fbx|glb|gltf)$/i, '');
    (clips || []).forEach((c, idx) => {
      const nm = (c.name && c.name !== 'mixamo.com' && c.name !== 'Take 001')
        ? c.name
        : (clips.length === 1 && baseLabel ? `${baseLabel}_base` : ('Animation_' + (idx + 1)));
      const sanitized = sanitizeAndLockClip(c, model, nm);
      sanitized.name = nm;
      customModelState.clips.push(sanitized);
      customModelState.actions[nm] = customModelState.mixer.clipAction(sanitized);
    });

    remapCustomClips();
    if (customModelState.mapped.idle && customModelState.actions[customModelState.mapped.idle]) {
      crossfadeCustomAction(customModelState.actions[customModelState.mapped.idle], 0.05);
      customModelState.mixer.update(0.016);
      regroundCustomModel();
    }

    notifyModelUI();
    if (!silentToast) notifyToast(`已加载 3D 骨骼模型：${customModelState.name}`);
  }

  function applyLoadedGLTF(gltf, displayName) {
    const model = gltf.scene || (gltf.scenes && gltf.scenes[0]);
    applyLoadedModelRoot(model, gltf.animations || [], displayName);
  }

  // ---------------------------------------------------------------------------
  // 5. Automatic Startup Loader for Official Gemini FBX + Mixamo Pack
  // ---------------------------------------------------------------------------
  async function loadFBXFromUrl(url) {
    const safeUrl = encodeURI(url);
    const res = await fetch(safeUrl);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('text/html')) throw new Error('HTML fallback page');
    const buffer = await res.arrayBuffer();
    const loader = new FBXLoader();
    return loader.parse(buffer, safeUrl.slice(0, safeUrl.lastIndexOf('/') + 1));
  }

  async function autoLoadGeminiAssets() {
    if (location.protocol !== 'http:' && location.protocol !== 'https:') {
      if (playerModel.root) playerModel.root.visible = true;
      return;
    }

    customModelState.loading = true;
    notifyLoading(true, '正在唤醒杰米妮 3D 骨骼模型...', 12);

    try {
      const animEntries = Object.entries(GEMINI_ASSETS.animations);
      const totalSteps = 1 + animEntries.length;
      let doneSteps = 0;

      // Load base character mesh + idle animation in parallel for fastest first-frame showcase
      const basePromise = loadFBXFromUrl(GEMINI_ASSETS.baseModel).then(obj => {
        doneSteps++;
        notifyLoading(true, '已加载杰米妮高精度模型，正在融合骨骼动作...', Math.round((doneSteps / totalSteps) * 100));
        return obj;
      });

      const animPromises = animEntries.map(([key, url]) =>
        loadFBXFromUrl(url)
          .then(obj => {
            doneSteps++;
            notifyLoading(true, `正在装配动作包 (${doneSteps}/${totalSteps})...`, Math.round((doneSteps / totalSteps) * 100));
            return { key, obj };
          })
          .catch(() => {
            doneSteps++;
            return { key, obj: null };
          })
      );

      const baseObj = await basePromise;
      if (!hasRenderableMesh(baseObj)) {
        throw new Error('Base FBX has no renderable mesh');
      }

      applyLoadedModelRoot(baseObj, baseObj.animations || [], '杰米妮 · 星穹紫耀 (FBX)', true);

      // Attach all locomotion pack animations as they settle
      const loadedAnims = await Promise.all(animPromises);
      for (const { key, obj } of loadedAnims) {
        if (obj && obj.animations && obj.animations.length > 0) {
          registerExtraClip(obj.animations[0], key, true);
        }
      }

      // Ensure idle is active & perfectly grounded at y = 0
      if (customModelState.mapped.idle && customModelState.actions[customModelState.mapped.idle]) {
        crossfadeCustomAction(customModelState.actions[customModelState.mapped.idle], 0.12, { forceRestart: true });
        customModelState.mixer.update(0.016);
        regroundCustomModel();
      }

      notifyModelUI();
      notifyLoading(false, '准备就绪', 100);
      customModelState.loading = false;

      // Silently probe optional user-added combat/glide clips without showing UI error toasts
      // Only probe on non-file protocols; uses HEAD check to avoid parsing HTML 404 pages
      if (GEMINI_ASSETS.optionalAnimations) {
        Object.entries(GEMINI_ASSETS.optionalAnimations).forEach(async ([key, url]) => {
          try {
            const safeUrl = encodeURI(url);
            const headRes = await fetch(safeUrl, { method: 'HEAD' });
            if (!headRes.ok) return;
            const ct = headRes.headers.get('content-type') || '';
            if (ct.includes('text/html')) return;
            const obj = await loadFBXFromUrl(url);
            if (obj && obj.animations && obj.animations.length > 0) {
              registerExtraClip(obj.animations[0], key, false);
            }
          } catch (e) {
            // Optional clip absent — silently ignore
          }
        });
      }
    } catch (err) {
      console.warn('Auto-load Gemini FBX fallback triggered:', err);
      customModelState.loading = false;
      notifyLoading(false, '', 100);
      if (playerModel.root) playerModel.root.visible = true;
      notifyModelUI();
    }
  }

  // Manual file import & drag-and-drop handler (still fully preserved)
  function loadCustomModelFiles(fileList) {
    const files = Array.from(fileList || []).filter(f => /\.(glb|gltf|fbx)$/i.test(f.name));
    if (!files.length) return;

    const pendingAnimClips = [];

    files.forEach(file => {
      const isFBX = /\.fbx$/i.test(file.name);
      const reader = new FileReader();
      reader.onload = ev => {
        try {
          if (isFBX) {
            const fbxLoader = new FBXLoader();
            const fbxObj = fbxLoader.parse(ev.target.result, '');
            const hasMesh = hasRenderableMesh(fbxObj);
            const clips = fbxObj.animations || [];
            if (hasMesh && (!customModelState.active || files.length === 1 || !customModelState.model)) {
              applyLoadedModelRoot(fbxObj, clips, file.name);
              while (pendingAnimClips.length > 0) {
                const item = pendingAnimClips.shift();
                registerExtraClip(item.clip, item.name);
              }
            } else if (clips.length > 0) {
              if (customModelState.active && customModelState.mixer) {
                clips.forEach((c, idx) => registerExtraClip(c, clips.length === 1 ? file.name : `${file.name}_${idx + 1}`));
                notifyToast(`已追加骨骼动作：${file.name}`);
              } else {
                clips.forEach((c, idx) => pendingAnimClips.push({ clip: c, name: clips.length === 1 ? file.name : `${file.name}_${idx + 1}` }));
              }
            } else {
              notifyToast(`${file.name} 中未检测到网格或骨骼动画`);
            }
          } else {
            const loader = new GLTFLoader();
            loader.parse(ev.target.result, '', gltf => {
              const model = gltf.scene || (gltf.scenes && gltf.scenes[0]);
              if (hasRenderableMesh(model)) {
                applyLoadedGLTF(gltf, file.name);
                while (pendingAnimClips.length > 0) {
                  const item = pendingAnimClips.shift();
                  registerExtraClip(item.clip, item.name);
                }
              } else if (gltf.animations && gltf.animations.length && customModelState.mixer) {
                gltf.animations.forEach((c, idx) => registerExtraClip(c, gltf.animations.length === 1 ? file.name : `${file.name}_${idx + 1}`));
                notifyToast(`已追加骨骼动作：${file.name}`);
              }
            }, err => {
              console.error(err);
              notifyToast(`解析 ${file.name} 失败`);
            });
          }
        } catch (e) {
          console.error(e);
          notifyToast(`加载 ${file.name} 时发生异常`);
        }
      };
      reader.readAsArrayBuffer(file);
    });
  }

  function flipCustomModel() {
    customModelState.flipY = customModelState.flipY === 0 ? Math.PI : 0;
    if (playerModel.customGroup) playerModel.customGroup.rotation.y = customModelState.flipY;
    notifyToast('已翻转模型朝向 180°');
  }

  function setCustomModelScale(val) {
    customModelState.userScale = Number(val) || 1.0;
    if (playerModel.customGroup) playerModel.customGroup.scale.setScalar(customModelState.userScale);
  }

  function resetToBuiltInModel() {
    customModelState.active = false;
    customModelState.mixer = null;
    customModelState.currentAction = null;
    if (playerModel.customGroup) playerModel.customGroup.visible = false;
    if (playerModel.root) playerModel.root.visible = true;
    notifyModelUI();
    notifyToast('已切换为内置程序化备用模型');
  }

  function previewCustomClip(idx) {
    const clip = customModelState.clips[idx];
    if (clip && customModelState.actions[clip.name]) {
      crossfadeCustomAction(customModelState.actions[clip.name], 0.15, { forceRestart: true });
      customModelState.manualPreviewTimer = 2.5;
    }
  }

  // ---------------------------------------------------------------------------
  // 6. Floating Starlight Gear Choreography & Per-Frame Animation Update
  // ---------------------------------------------------------------------------
  function updateStarlightGear(dt, now, player, moving) {
    if (resonancePulseTimer > 0) resonancePulseTimer = Math.max(0, resonancePulseTimer - dt);

    // Back Astrolabe Halo: graceful celestial counter-rotation; during Burst Q detaches & unfolds
    // in front of Gemini as a 3-tier spinning Electromagnetic Accelerator Ring Array!
    const inBurstCharge = !!(player && player.burstState === 'charge');
    const inBurstBeam = !!(player && player.burstState === 'beam');
    const inBurst = inBurstCharge || inBurstBeam;
    const isAimingE = !!(player && player.aimingE);
    const isGemini = gameState.activeCharId === 'gemini';

    const skillBoost = Math.max(
      inBurstBeam ? 1.65 : (inBurstCharge ? 1.25 : 0),
      isAimingE ? 0.65 : 0,
      player && player.skillAnimTimer > 0 ? Math.min(1, player.skillAnimTimer / 0.45) : 0,
      resonancePulseTimer > 0 ? (resonancePulseTimer / 0.55) * 0.75 : 0
    );

    const liftY = castPose.hoverLift || 0;
    // Back Halo STAYS behind Gemini's upper shoulders during Burst Q, crowning gracefully without blocking her body or arm!
    const desiredHaloPos = inBurst
      ? new THREE.Vector3(0, 1.56 + liftY, -0.48)
      : new THREE.Vector3(0, 1.32 + liftY + Math.sin(now * 2.1) * 0.035, -0.34);
    const haloScale = inBurst ? (inBurstBeam ? 1.24 : 1.16) : (1.0 + skillBoost * 0.26);
    const haloDamp = 1 - Math.exp(-dt * (inBurst ? 9.5 : 8.5));

    gearHalo.position.lerp(desiredHaloPos, haloDamp);
    gearHalo.scale.lerp(new THREE.Vector3(haloScale, haloScale, haloScale), haloDamp);

    // Subtle dramatic ring depth expansion behind her back during Burst Q
    const ringSep = inBurst ? 0.65 : 0.0;
    haloGoldRing.position.z += ((-0.10 * ringSep) - haloGoldRing.position.z) * haloDamp;
    haloInnerRing.position.z += ((0.06 * ringSep) - haloInnerRing.position.z) * haloDamp;
    haloArcRing.position.z += ((0.18 * ringSep) - haloArcRing.position.z) * haloDamp;

    haloGoldRing.rotation.z = now * (0.45 + skillBoost * 2.6);
    haloInnerRing.rotation.z = -now * (0.85 + skillBoost * 3.4);
    haloArcRing.rotation.z = now * (0.62 + skillBoost * 3.0);
    gearHaloCore.rotation.z = -now * (1.4 + skillBoost * 2.8);
    gearHaloCore.scale.setScalar(1.0 + Math.sin(now * 3.4) * 0.08 + skillBoost * 0.25);

    // Orbiting mini star motes rise cleanly around her levitating body
    gearOrbitMotes.rotation.y = now * (1.2 + skillBoost * 4.2);
    gearOrbitMotes.position.y = (1.18 + liftY) + Math.sin(now * 2.4) * 0.08;

    // Floating Starlight Arsenal idle animations
    scepterCrystal.rotation.y = now * (2.2 + skillBoost * 4.0);
    scepterStar.rotation.z = -now * (1.8 + skillBoost * 3.2);
    scepterOrbitRing.rotation.z = now * (2.8 + skillBoost * 4.5);
    aquaCore.rotation.y = now * 1.8;
    aquaRing1.rotation.z = now * 1.4;
    aquaRing2.rotation.y = -now * 2.0;
    spearSunGem.rotation.y = now * 2.5;

    // Scepter Vanish on Burst Q Start -> Rematerialize gracefully after landing!
    const targetScepterAlpha = (inBurst && isGemini) ? 0.0 : 1.0;
    const scepterFadeRate = targetScepterAlpha < castPose.scepterAlpha ? 14.0 : 4.5;
    castPose.scepterAlpha += (targetScepterAlpha - castPose.scepterAlpha) * Math.min(1, dt * scepterFadeRate);
    if (inBurst && isGemini && !castPose.wasInBurst) {
      castPose.wasInBurst = true;
      // Burst of violet sparks where the scepter dissolves away
      const vanishPos = new THREE.Vector3();
      scepterCrystal.getWorldPosition(vanishPos);
      for (let i = 0; i < 8; i++) {
        spawnWingTrailParticle(vanishPos, i % 2 === 0);
      }
    } else if (!inBurst && castPose.wasInBurst) {
      castPose.wasInBurst = false;
    }
    scepterPivot.visible = castPose.scepterAlpha > 0.03;
    const scVis = Math.max(0.01, smooth01(castPose.scepterAlpha));
    scepterModel.scale.setScalar(0.88 * scVis);

    const targetPos = new THREE.Vector3(0.52, 0.98 + liftY + Math.sin(now * 2.5) * 0.055, -0.18);
    let targetRotX = moving ? 0.28 : 0.12;
    let targetRotY = 0;
    let targetRotZ = -0.22;

    if (inBurst) {
      // Scepter spins & rises slightly as it dissolves into pure violet light
      targetPos.set(0.62, 1.32 + liftY, -0.24);
      targetRotX = 0.05;
      targetRotY = now * 14.0;
      targetRotZ = -0.12;
    } else if (isAimingE) {
      // Hover elevated ahead-right channeling thunder reticle
      targetPos.set(-0.48, 1.62 + Math.sin(now * 7.5) * 0.05, 0.42);
      targetRotX = 0.26;
      targetRotY = now * 3.5;
      targetRotZ = 0.08;
    } else if (player && player.skillAnimTimer > 0) {
      if (isGemini && player.skillPoseType === 'thunder') {
        // Scepter rises skyward then slams forward-down synced with Gemini's pull-down!
        const dur = player.skillAnimDur || 0.68;
        const p = Math.max(0, Math.min(1, 1 - player.skillAnimTimer / dur));
        const slam = p < 0.22 ? 0 : smooth01((p - 0.22) / 0.24);
        targetPos.set(-0.44 * (1 - slam * 0.35), 2.04 - slam * 0.62, 0.36 + slam * 0.54);
        targetRotX = 0.05 + slam * (Math.PI * 0.46);
        targetRotY = now * 11.0;
        targetRotZ = 0.0;
      } else {
        const phase = (0.7 - player.skillAnimTimer) * 14.0;
        targetPos.set(Math.cos(phase) * 0.92, 1.52 + Math.sin(phase * 1.5) * 0.15, 0.35 + Math.sin(phase) * 0.55);
        targetRotX = Math.PI * 0.2;
        targetRotY = phase;
        targetRotZ = 0.45;
      }
    } else if (player && isGemini && player.attackPoseTimer > 0) {
      // Electro Catalyst 4-hit ranged firing choreography synced to Gemini's multi-phase arm swings
      const st = (player.attackPoseStep || 0) % 4;
      const dur = player.attackPoseDur || (st === 3 ? 0.52 : 0.34);
      const p = Math.max(0, Math.min(1, 1 - player.attackPoseTimer / dur));
      const snap = smooth01(Math.min(1, p / 0.35));
      if (st === 0) {
        targetPos.set(-0.56 + snap * 0.28, 1.30 + snap * 0.08, 0.42 + snap * 0.44);
        targetRotX = Math.PI * (0.28 + snap * 0.22);
        targetRotZ = -0.35 + snap * 0.45;
      } else if (st === 1) {
        targetPos.set(0.0, 1.42 + snap * 0.06, 0.52 + snap * 0.36);
        targetRotX = Math.PI * 0.46;
        targetRotZ = now * 9.0;
      } else if (st === 2) {
        targetPos.set(0.0, 1.36, 0.55 + snap * 0.50);
        targetRotX = Math.PI * 0.50;
        targetRotZ = 0.0;
      } else {
        const drop = p < 0.30 ? 0 : smooth01((p - 0.30) / 0.28);
        targetPos.set(-0.34, 1.98 + liftY - drop * 0.60, 0.44 + drop * 0.46);
        targetRotX = 0.10 + drop * (Math.PI * 0.42);
        targetRotY = now * 9.0;
        targetRotZ = 0.0;
      }
    } else if (player && player.attackTimer > 0) {
      // Forms 2-5 melee diagonal slash choreography untouched
      const t = 1.0 - Math.max(0, Math.min(1, player.attackTimer / 0.28));
      const sweep = (t - 0.5) * 2.2;
      const step = player.comboStep % 3;
      if (step === 0) {
        targetPos.set(0.65 - sweep * 0.72, 1.15 - sweep * 0.18, 0.95 + Math.cos(sweep) * 0.25);
        targetRotX = Math.PI * 0.45;
        targetRotZ = -0.8 + sweep * 1.3;
      } else if (step === 1) {
        targetPos.set(-0.65 + sweep * 0.75, 1.08 + sweep * 0.22, 0.98 + Math.cos(sweep) * 0.25);
        targetRotX = Math.PI * 0.45;
        targetRotZ = 0.85 - sweep * 1.35;
      } else {
        targetPos.set(Math.sin(t * Math.PI * 2) * 0.85, 1.26, 1.05 + Math.cos(t * Math.PI * 2) * 0.35);
        targetRotX = Math.PI * 0.52;
        targetRotZ = t * Math.PI * 2;
      }
    } else if (player && player.gliding) {
      targetPos.set(0.68, 1.08 + Math.sin(now * 3.0) * 0.05, -0.45);
      targetRotX = 0.55;
      targetRotZ = -0.35;
    }

    const activeAction = !!(player && (inBurst || isAimingE || player.attackTimer > 0 || player.attackPoseTimer > 0 || player.skillAnimTimer > 0));
    const damp = 1 - Math.exp(-dt * (activeAction ? 22 : 9));
    scepterPivot.position.lerp(targetPos, damp);
    scepterPivot.rotation.x += (targetRotX - scepterPivot.rotation.x) * damp;
    scepterPivot.rotation.y += (targetRotY - scepterPivot.rotation.y) * damp;
    scepterPivot.rotation.z += (targetRotZ - scepterPivot.rotation.z) * damp;

    // Starlight Silk Glider Wings
    const gliding = !!(player && player.gliding);
    starlightWings.visible = gliding;
    if (gliding) {
      wingUniformsL.uTime.value = now;
      wingUniformsR.uTime.value = now;
      const flap = Math.sin(now * 4.2) * 0.08;
      silkWingL.rotation.y = 0.22 + flap;
      silkWingR.rotation.y = -0.22 - flap;
    }
    updateWingTrail(dt, gliding);
  }

  function updateTitleIdle(dt, now, titleAngle) {
    updateStarlightGear(dt, now, null, false);
    if (customModelState.active && customModelState.mixer) {
      customModelState.mixer.update(dt);
    } else if (playerModel.root && playerModel.root.visible) {
      playerModel.root.position.y = Math.sin(now * 2.2) * 0.035;
    }
    playerGroup.rotation.y = Math.sin(titleAngle) * 0.14;
  }

  function updateCharacterAnimation(dt, now, player, keys, moving) {
    updateStarlightGear(dt, now, player, moving);

    playerGroup.rotation.y = player.yaw;

    // Update fallback procedural limbs only if fallback is visible
    if (playerModel.root && playerModel.root.visible) {
      if (player.gliding) {
        playerModel.root.rotation.x = 0.26;
        playerModel.leftLeg.rotation.x = 0.25;
        playerModel.rightLeg.rotation.x = 0.15;
        playerModel.leftArm.rotation.z = -0.35;
        playerModel.hairBackPivot.rotation.x = 0.45 + Math.sin(now * 6) * 0.08;
        playerModel.ribbonPivot.rotation.x = 0.55 + Math.sin(now * 7) * 0.1;
      } else if (moving && player.onGround) {
        playerModel.root.rotation.x = 0.08;
        playerModel.root.position.y = Math.abs(Math.sin(player.walkPhase)) * 0.07;
        playerModel.leftLeg.rotation.x = Math.sin(player.walkPhase) * 0.68;
        playerModel.rightLeg.rotation.x = -Math.sin(player.walkPhase) * 0.68;
        playerModel.leftArm.rotation.x = -Math.sin(player.walkPhase) * 0.55;
        playerModel.leftArm.rotation.z = -0.08;
        playerModel.hairBackPivot.rotation.x = 0.26 + Math.sin(player.walkPhase * 2) * 0.08;
        playerModel.ribbonPivot.rotation.x = 0.34 + Math.sin(player.walkPhase * 2) * 0.1;
      } else {
        playerModel.root.rotation.x *= 0.85;
        playerModel.root.position.y = Math.sin(now * 2.2) * 0.025;
        playerModel.leftLeg.rotation.x *= 0.85;
        playerModel.rightLeg.rotation.x *= 0.85;
        playerModel.leftArm.rotation.x *= 0.85;
        playerModel.leftArm.rotation.z = -0.06;
        playerModel.hairBackPivot.rotation.x = 0.06 + Math.sin(now * 2.1) * 0.04;
        playerModel.ribbonPivot.rotation.x = 0.08 + Math.sin(now * 2.6) * 0.05;
      }
      if (player.attackTimer > 0) {
        playerModel.rightArm.rotation.x = -1.75 + Math.sin(player.attackTimer * 24) * 1.45;
        playerModel.rightArm.rotation.z = 0.35;
      } else {
        playerModel.rightArm.rotation.x = moving && player.onGround
          ? Math.sin(player.walkPhase) * 0.45
          : playerModel.rightArm.rotation.x * 0.8;
        playerModel.rightArm.rotation.z *= 0.8;
      }
    }

    // Update real Gemini 3D Mixamo Skeleton State Machine
    if (customModelState.active && playerModel.customGroup) {
      if (customModelState.mixer) {
        customModelState.mixer.update(dt);

        if (customModelState.manualPreviewTimer > 0) {
          customModelState.manualPreviewTimer -= dt;
        } else {
          const m = customModelState.mapped;
          let desiredState = 'idle';
          let fadeDur = 0.18;
          let once = false;
          let timeScale = 1.0;

          if (player.skillAnimTimer > 0 && m.skill) {
            desiredState = 'skill';
            fadeDur = 0.12;
            once = true;
          } else if (player.attackTimer > 0 && m.attack) {
            desiredState = 'attack';
            fadeDur = 0.10;
            once = true;
          } else if (player.gliding) {
            desiredState = m.glide ? 'glide' : 'idle';
            fadeDur = 0.20;
            timeScale = m.glide ? 1.0 : 0.65;
          } else if (!player.onGround) {
            desiredState = m.jump ? 'jump' : 'idle';
            fadeDur = 0.12;
            once = true;
            timeScale = 1.05;
          } else if (moving || player.dashTimer > 0) {
            const isSprinting = player.dashTimer > 0 || player.sprinting;
            const isStrolling = player.strolling || player.moveHoldTime < 0.22;
            if (isSprinting && m.sprint) {
              desiredState = 'sprint';
              fadeDur = 0.15;
              timeScale = Math.max(0.95, Math.min(1.45, (player.currentSpeed || 14.5) / 13.8));
            } else if (isStrolling && m.walk) {
              desiredState = 'walk';
              fadeDur = 0.16;
              timeScale = Math.max(0.85, Math.min(1.3, (player.currentSpeed || 5.2) / 5.2));
            } else if (m.run) {
              desiredState = 'run';
              fadeDur = 0.16;
              timeScale = Math.max(0.85, Math.min(1.3, (player.currentSpeed || 10.2) / 10.2));
            } else {
              desiredState = 'walk';
              fadeDur = 0.16;
            }
          } else if (player.stopAnimTimer > 0 && m.stop) {
            desiredState = 'stop';
            fadeDur = 0.14;
            once = true;
            timeScale = 1.18;
          } else {
            desiredState = 'idle';
            fadeDur = 0.22;
          }

          const clipName = m[desiredState] || m.idle;
          if (clipName && customModelState.actions[clipName]) {
            const stateChanged = customModelState.currentState !== desiredState;
            customModelState.currentState = desiredState;
            crossfadeCustomAction(customModelState.actions[clipName], fadeDur, {
              once,
              timeScale,
              forceRestart: stateChanged && once
            });
          }
        }
      }

      // Expressive subtle physical pitch/hover polish on top of skeletal animation (zero sideways lean!)
      const isGemini = gameState.activeCharId === 'gemini';
      const targetPitch = player.gliding ? 0.24 : 0;
      const attackTwist = (!isGemini && player.attackTimer > 0)
        ? Math.sin((1 - player.attackTimer / 0.28) * Math.PI) * (player.comboStep % 2 === 0 ? 0.20 : -0.20)
        : 0;
      const targetHoverY = player.gliding
        ? Math.sin(now * 3.8) * 0.06
        : (castPose.hoverLift || 0);

      const bodyDamp = 1 - Math.exp(-dt * 14);
      playerModel.customGroup.rotation.x += (targetPitch - playerModel.customGroup.rotation.x) * bodyDamp;
      playerModel.customGroup.rotation.y += ((customModelState.flipY + attackTwist) - playerModel.customGroup.rotation.y) * bodyDamp;
      playerModel.customGroup.position.y += (targetHoverY - playerModel.customGroup.position.y) * bodyDamp;

      // Apply safe world-aligned multi-phase full-body casting choreography strictly AFTER mixer.update()
      applyUpperBodyCastingPose(dt, now, player);
    }
  }

  function getScepterTipWorldPos(out = new THREE.Vector3()) {
    playerGroup.updateMatrixWorld(true);
    scepterCrystal.getWorldPosition(out);
    return out;
  }

  // Exact world position right in front of Gemini's outstretched right palm for single-hand Burst Q!
  function getRightPalmWorldPos(aimYaw = 0, forwardOffset = 0.36, out = new THREE.Vector3()) {
    const bones = customModelState.rigBones;
    if (customModelState.active && bones && bones.rightHand) {
      playerGroup.updateMatrixWorld(true);
      bones.rightHand.getWorldPosition(out);
      out.x += Math.sin(aimYaw) * forwardOffset;
      out.y += 0.02;
      out.z += Math.cos(aimYaw) * forwardOffset;
      return out;
    }
    const liftY = castPose.hoverLift || 0;
    return out.set(
      playerGroup.position.x + Math.sin(aimYaw) * (0.85 + forwardOffset),
      playerGroup.position.y + 1.38 + liftY,
      playerGroup.position.z + Math.cos(aimYaw) * (0.85 + forwardOffset)
    );
  }

  function getHoverLift() {
    return castPose.hoverLift || 0;
  }

  applyCharacterAppearance();
  autoLoadGeminiAssets();

  return {
    playerGroup,
    playerModel,
    customModelState,
    getScepterTipWorldPos,
    getRightPalmWorldPos,
    getHoverLift,
    applyCharacterAppearance,
    triggerResonancePulse,
    updateRimAtmosphere,
    loadCustomModelFiles,
    flipCustomModel,
    setCustomModelScale,
    resetToBuiltInModel,
    previewCustomClip,
    updateTitleIdle,
    updateCharacterAnimation
  };
}
