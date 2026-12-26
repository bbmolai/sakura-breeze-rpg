// Production PBR Streaming Asset Loader (Three.js r169 zero-build ES Module)
// - Shared GLTFLoader + KTX2Loader (./libs/basis/) + MeshoptDecoder (local with CDN fallback)
// - Manifest-driven priority streaming: ['cathedral', 'plaza', 'quays', 'skyline', 'props']
// - Unified PBR material & shadow normalization (aoMap uv1 channel wiring, live IBL envMapIntensity,
//   CSM material registration hook, node-name shadow suffixes)
// - Squared-distance LOD (_LOD0 / _LOD1 / _LOD2) with hysteresis + Y-axis billboarding _impostor cards
// - Graceful per-asset fallback (zero white screen, procedural replacement only after clean decode)
// - End-to-end KTX2 + Meshopt verification helper (verifyKtx2Meshopt)

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { QUALITY_PRESETS } from './config.js';

export const ZONE_PRIORITY = ['cathedral', 'plaza', 'quays', 'skyline', 'props'];
export const HIGH_PRIORITY_ZONES = ['cathedral', 'plaza'];
export const BACKGROUND_ZONES = ['quays', 'skyline', 'props'];

const MANIFEST_URL = './assets/models/manifest.json';
const LOD_HYSTERESIS = 0.10;
const DEFAULT_LOD_DISTANCES = [28, 62, 110];

const SHADOW_SUFFIX_STRIP_RE = /(?:_(?:noShadow|noCast(?:Shadow)?|noReceive(?:Shadow)?))+$/i;
const LOD_SUFFIX_RE = /^(.*?)_LOD([0-2])(?:\.\d+)?$/i;
const IMPOSTOR_SUFFIX_RE = /^(.*?)_impostor(?:\.\d+)?$/i;
const COLLIDER_PREFIX = 'COL_';

const NO_SHADOW_RE = /(?:^|_)noShadow(?:_|$|\.)/i;
const NO_CAST_RE = /(?:^|_)noCast(?:Shadow)?(?:_|$|\.)/i;
const NO_RECEIVE_RE = /(?:^|_)noReceive(?:Shadow)?(?:_|$|\.)/i;

function stripShadowSuffixes(name) {
  if (!name) return '';
  return name.replace(SHADOW_SUFFIX_STRIP_RE, '');
}

function isColliderNode(node) {
  return Boolean(node && typeof node.name === 'string' && node.name.startsWith(COLLIDER_PREFIX));
}

function hasColliderAncestor(node, stopAt) {
  let cur = node;
  while (cur) {
    if (isColliderNode(cur)) return true;
    if (cur === stopAt) break;
    cur = cur.parent;
  }
  return false;
}

const TEXTURE_SLOTS = [
  'map',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'aoMap',
  'emissiveMap',
  'alphaMap',
  'bumpMap',
  'displacementMap',
  'clearcoatMap',
  'clearcoatRoughnessMap',
  'clearcoatNormalMap',
  'sheenColorMap',
  'sheenRoughnessMap',
  'specularColorMap',
  'specularIntensityMap',
  'transmissionMap',
  'thicknessMap',
  'iridescenceMap',
  'iridescenceThicknessMap',
  'anisotropyMap',
  'lightMap'
];

const ANISO_SLOTS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap'];

// Module-level scratch objects to keep per-frame update() allocation-free
const _worldPos = new THREE.Vector3();
const _box = new THREE.Box3();
const _size = new THREE.Vector3();
const _center = new THREE.Vector3();
const _parentWorldQuat = new THREE.Quaternion();
const _invParentQuat = new THREE.Quaternion();
const _worldBillboardQuat = new THREE.Quaternion();
const _upAxis = new THREE.Vector3(0, 1, 0);

function toVec3Tuple(val, fallback = [0, 0, 0]) {
  if (Array.isArray(val) && val.length >= 3) {
    return [
      Number.isFinite(val[0]) ? val[0] : fallback[0],
      Number.isFinite(val[1]) ? val[1] : fallback[1],
      Number.isFinite(val[2]) ? val[2] : fallback[2]
    ];
  }
  if (val && typeof val === 'object') {
    return [
      Number.isFinite(val.x) ? val.x : fallback[0],
      Number.isFinite(val.y) ? val.y : fallback[1],
      Number.isFinite(val.z) ? val.z : fallback[2]
    ];
  }
  return fallback;
}

function resolveEntryUrl(entry) {
  if (!entry) return null;
  if (typeof entry === 'string') return entry;
  return entry.url || entry.path || entry.glb || entry.src || null;
}

function normalizeZoneEntries(zoneData) {
  if (!zoneData) return [];
  if (Array.isArray(zoneData)) return zoneData;
  if (Array.isArray(zoneData.entries)) return zoneData.entries;
  if (Array.isArray(zoneData.assets)) return zoneData.assets;
  if (Array.isArray(zoneData.items)) return zoneData.items;
  if (resolveEntryUrl(zoneData)) return [zoneData];
  return [];
}

function collectShadowFlags(mesh, stopAt) {
  let noShadow = false;
  let noCast = false;
  let noReceive = false;
  let isImpostor = false;

  let cur = mesh;
  while (cur) {
    const name = cur.name || '';
    if (name) {
      if (NO_SHADOW_RE.test(name)) noShadow = true;
      if (NO_CAST_RE.test(name)) noCast = true;
      if (NO_RECEIVE_RE.test(name)) noReceive = true;
      if (IMPOSTOR_SUFFIX_RE.test(stripShadowSuffixes(name))) isImpostor = true;
    }
    if (cur === stopAt) break;
    cur = cur.parent;
  }

  return { noShadow, noCast, noReceive, isImpostor };
}

function disposeMaterial(mat, disposedTextures) {
  if (!mat) return;
  for (let i = 0; i < TEXTURE_SLOTS.length; i++) {
    const tex = mat[TEXTURE_SLOTS[i]];
    if (tex && tex.isTexture && !disposedTextures.has(tex)) {
      disposedTextures.add(tex);
      try {
        tex.dispose();
      } catch (_err) {
        // Ignore already-disposed textures
      }
    }
  }
  try {
    mat.dispose();
  } catch (_err) {
    // Ignore already-disposed materials
  }
}

function disposeObject3D(rootObj) {
  if (!rootObj) return;
  const disposedGeos = new Set();
  const disposedMats = new Set();
  const disposedTextures = new Set();

  rootObj.traverse(obj => {
    if (obj.geometry && !disposedGeos.has(obj.geometry)) {
      disposedGeos.add(obj.geometry);
      try {
        obj.geometry.dispose();
      } catch (_err) {
        // Ignore
      }
    }
    if (obj.material) {
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (let i = 0; i < mats.length; i++) {
        const m = mats[i];
        if (m && !disposedMats.has(m)) {
          disposedMats.add(m);
          disposeMaterial(m, disposedTextures);
        }
      }
    }
  });
}

function countGeometryStats(geo) {
  if (!geo || !geo.attributes || !geo.attributes.position) {
    return { vertices: 0, triangles: 0 };
  }
  const vertices = geo.attributes.position.count || 0;
  const triangles = geo.index
    ? Math.floor(geo.index.count / 3)
    : Math.floor(vertices / 3);
  return { vertices, triangles };
}

export function createAssetLoader(scene, renderer, hooks = {}) {
  const root = new THREE.Group();
  root.name = 'PBRAssetStreamRoot';
  if (scene) scene.add(root);

  // Shared GLTF + KTX2 + Meshopt decoding stack
  const gltfLoader = new GLTFLoader();
  const ktx2Loader = new KTX2Loader();
  ktx2Loader.setTranscoderPath('./libs/basis/');
  ktx2Loader.setWorkerLimit(4);
  if (renderer) {
    try {
      ktx2Loader.detectSupport(renderer);
    } catch (err) {
      console.warn('[asset-loader] KTX2Loader.detectSupport failed:', err?.message || err);
    }
  }
  gltfLoader.setKTX2Loader(ktx2Loader);

  let meshoptDecoder = null;
  let meshoptSource = null;

  const decodersReadyPromise = (async () => {
    const candidates = [
      '../libs/basis/meshopt_decoder.module.js',
      'three/addons/libs/meshopt_decoder.module.js'
    ];
    for (let i = 0; i < candidates.length; i++) {
      const spec = candidates[i];
      try {
        const mod = await import(spec);
        const decoder = mod?.MeshoptDecoder || mod?.default || mod;
        if (decoder) {
          if (decoder.ready && typeof decoder.ready.then === 'function') {
            await decoder.ready;
          }
          gltfLoader.setMeshoptDecoder(decoder);
          meshoptDecoder = decoder;
          meshoptSource = spec;
          return decoder;
        }
      } catch (_err) {
        // Try next candidate
      }
    }
    console.warn('[asset-loader] MeshoptDecoder unavailable (local & CDN fallback failed).');
    return null;
  })();

  let disposed = false;
  let manifestData = null;
  let manifestPromise = null;
  let activeBuildId = null;
  let activeMapId = 'notre_dame';
  let qualityTier = 'high';
  let qualityLodScale = QUALITY_PRESETS?.high?.lodDistanceScale ?? 1.0;
  let envIntensityMult = 1.0;

  const mapGroups = new Map();
  const loadedEntryKeys = new Set();
  const inflightEntryPromises = new Map();
  const urlTemplateCache = new Map(); // url -> Promise<THREE.Object3D | null>
  const cachedTemplateScenes = new Set();
  const managedMaterialMap = new Map();
  const notifiedMaterials = new WeakSet();
  const skylineShadowMeshes = []; // { mesh, origCastShadow } toggled cleanly between High / Low
  const lodControllers = [];
  const impostorNodes = [];
  const scheduledHandles = new Set();

  const stats = {
    manifestLoaded: false,
    activeBuild: null,
    total: 0,
    loaded: 0,
    failed: 0,
    pending: 0,
    cacheHits: 0,
    uniqueUrlsLoaded: 0,
    collidersLoaded: 0,
    zones: {},
    lastError: null
  };

  function ensureZoneStats(zoneName) {
    if (!stats.zones[zoneName]) {
      stats.zones[zoneName] = { total: 0, loaded: 0, failed: 0 };
    }
    return stats.zones[zoneName];
  }

  function getOrCreateMapGroup(mapId) {
    const key = mapId || 'notre_dame';
    let grp = mapGroups.get(key);
    if (!grp) {
      grp = new THREE.Group();
      grp.name = `PBRAssetMap_${key}`;
      grp.visible = key === activeMapId;
      root.add(grp);
      mapGroups.set(key, grp);
    }
    return grp;
  }

  function getOrCreateZoneGroup(mapGroup, zoneName) {
    const groupName = `Zone_${zoneName}`;
    let zg = mapGroup.getObjectByName(groupName);
    if (!zg) {
      zg = new THREE.Group();
      zg.name = groupName;
      mapGroup.add(zg);
    }
    return zg;
  }

  function scheduleMicroYield() {
    return new Promise(resolve => {
      if (disposed) {
        resolve();
        return;
      }
      if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
        const record = { type: 'idle', id: null };
        record.id = window.requestIdleCallback(
          () => {
            scheduledHandles.delete(record);
            resolve();
          },
          { timeout: 120 }
        );
        scheduledHandles.add(record);
      } else {
        const record = { type: 'timeout', id: null };
        record.id = setTimeout(() => {
          scheduledHandles.delete(record);
          resolve();
        }, 16);
        scheduledHandles.add(record);
      }
    });
  }

  async function fetchManifest(forceReload = false) {
    if (manifestData && !forceReload) return manifestData;
    if (manifestPromise && !forceReload) return manifestPromise;

    manifestPromise = (async () => {
      try {
        const res = await fetch(MANIFEST_URL, { cache: 'no-cache' });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status} ${res.statusText}`);
        }
        const json = await res.json();
        manifestData = json;
        activeBuildId = json?.activeBuild || null;
        stats.manifestLoaded = true;
        stats.activeBuild = activeBuildId;
        return json;
      } catch (err) {
        stats.lastError = err?.message || String(err);
        console.warn('[asset-loader] Failed to fetch manifest.json; continuing with procedural world:', stats.lastError);
        return null;
      } finally {
        manifestPromise = null;
      }
    })();

    return manifestPromise;
  }

  function applyEntryTransform(wrapper, gltfScene, entry) {
    const tx = entry && typeof entry.transform === 'object' ? entry.transform : entry;

    // 1. Scale (uniform, array/object, and/or targetHeightMeters auto-normalization)
    const rawTargetHeight =
      entry.targetHeightMeters ??
      entry.targetHeight ??
      entry.targetSize ??
      tx.targetHeightMeters ??
      tx.targetHeight ??
      null;
    const hasTargetHeight = Number.isFinite(rawTargetHeight) && rawTargetHeight > 0;

    let sx = 1;
    let sy = 1;
    let sz = 1;
    const rawScale = tx.scale !== undefined ? tx.scale : entry.scale;
    if (typeof rawScale === 'number' && Number.isFinite(rawScale)) {
      sx = sy = sz = rawScale;
    } else if (rawScale) {
      [sx, sy, sz] = toVec3Tuple(rawScale, [1, 1, 1]);
    }

    gltfScene.scale.set(sx, sy, sz);
    gltfScene.updateMatrixWorld(true);

    if (hasTargetHeight) {
      _box.setFromObject(gltfScene);
      if (!_box.isEmpty()) {
        _box.getSize(_size);
        if (_size.y > 1e-4) {
          const factor = rawTargetHeight / _size.y;
          gltfScene.scale.multiplyScalar(factor);
          gltfScene.updateMatrixWorld(true);
        }
      }
    }

    // 2. Optional ground alignment / XZ centering inside local wrapper
    const alignFlag = entry.alignToGround ?? entry.groundAlign ?? tx.alignToGround ?? tx.groundAlign;
    const shouldAlignGround =
      alignFlag === true ||
      (hasTargetHeight && alignFlag !== false);
    const centerXZ = entry.centerXZ === true || tx.centerXZ === true;

    if (shouldAlignGround || centerXZ) {
      _box.setFromObject(gltfScene);
      if (!_box.isEmpty()) {
        _box.getCenter(_center);
        if (centerXZ) {
          gltfScene.position.x -= _center.x;
          gltfScene.position.z -= _center.z;
        }
        if (shouldAlignGround) {
          gltfScene.position.y -= _box.min.y;
        }
      }
    }

    // 3. Position on wrapper
    let px = 0;
    let py = 0;
    let pz = 0;
    const rawPos = tx.position !== undefined ? tx.position : entry.position;
    if (rawPos !== undefined) {
      [px, py, pz] = toVec3Tuple(rawPos, [0, 0, 0]);
    } else {
      px = Number.isFinite(tx.x) ? tx.x : (Number.isFinite(entry.x) ? entry.x : 0);
      py = Number.isFinite(tx.y) ? tx.y : (Number.isFinite(entry.y) ? entry.y : 0);
      pz = Number.isFinite(tx.z) ? tx.z : (Number.isFinite(entry.z) ? entry.z : 0);
    }
    wrapper.position.set(px, py, pz);

    // 4. Rotation on wrapper
    let rx = 0;
    let ry = 0;
    let rz = 0;
    const rawRot = tx.rotation !== undefined ? tx.rotation : entry.rotation;
    const rawRotDeg = tx.rotationDeg !== undefined ? tx.rotationDeg : entry.rotationDeg;
    if (rawRot !== undefined) {
      [rx, ry, rz] = toVec3Tuple(rawRot, [0, 0, 0]);
    } else if (rawRotDeg !== undefined) {
      const [dx, dy, dz] = toVec3Tuple(rawRotDeg, [0, 0, 0]);
      rx = THREE.MathUtils.degToRad(dx);
      ry = THREE.MathUtils.degToRad(dy);
      rz = THREE.MathUtils.degToRad(dz);
    } else if (Number.isFinite(tx.rotationY ?? entry.rotationY)) {
      ry = tx.rotationY ?? entry.rotationY;
    } else if (Number.isFinite(tx.yaw ?? entry.yaw)) {
      ry = tx.yaw ?? entry.yaw;
    } else if (Number.isFinite(tx.rotationYDeg ?? entry.rotationYDeg)) {
      ry = THREE.MathUtils.degToRad(tx.rotationYDeg ?? entry.rotationYDeg);
    }
    wrapper.rotation.set(rx, ry, rz);

    if (entry.visible === false) {
      wrapper.visible = false;
    }

    wrapper.updateMatrixWorld(true);
  }

  function extractColliders(assetRoot, entry, zoneName, entryMapId) {
    const colliderRoots = [];
    assetRoot.traverse(node => {
      if (node === assetRoot || !isColliderNode(node)) return;
      let p = node.parent;
      while (p && p !== assetRoot) {
        if (isColliderNode(p)) return;
        p = p.parent;
      }
      colliderRoots.push(node);
    });

    for (let i = 0; i < colliderRoots.length; i++) {
      const node = colliderRoots[i];
      node.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(node);

      node.visible = false;
      node.traverse(child => {
        child.visible = false;
        if (child.isMesh) {
          child.castShadow = false;
          child.receiveShadow = false;
        }
      });

      if (!box.isEmpty()) {
        stats.collidersLoaded += 1;
        if (typeof hooks.onColliderLoaded === 'function') {
          try {
            hooks.onColliderLoaded({
              box,
              name: node.name,
              entry,
              zone: zoneName,
              mapId: entryMapId,
              node
            });
          } catch (err) {
            console.warn('[asset-loader] hooks.onColliderLoaded threw:', err?.message || err);
          }
        }
      }
    }
  }

  function normalizeLoadedMaterialsAndShadows(assetRoot, entry) {
    const maxAniso = renderer?.capabilities?.getMaxAnisotropy
      ? Math.min(8, renderer.capabilities.getMaxAnisotropy())
      : 1;
    const entryEnvMult = Number.isFinite(entry?.envMapIntensity) ? entry.envMapIntensity : 1.0;

    assetRoot.traverse(obj => {
      if (!obj.isMesh) return;
      if (hasColliderAncestor(obj, assetRoot)) {
        obj.visible = false;
        obj.castShadow = false;
        obj.receiveShadow = false;
        return;
      }

      const mats = Array.isArray(obj.material)
        ? obj.material.filter(Boolean)
        : (obj.material ? [obj.material] : []);

      // Shadow flag resolution (node/ancestor suffix > explicit entry override > opaque default)
      const { noShadow, noCast, noReceive, isImpostor } = collectShadowFlags(obj, assetRoot);

      const isPureBlendedTransparent =
        mats.length > 0 &&
        mats.every(m => m.transparent === true && (m.opacity ?? 1) < 0.99 && !(m.alphaTest > 0));

      let castShadow = typeof entry?.castShadow === 'boolean'
        ? entry.castShadow
        : (!isPureBlendedTransparent && !isImpostor);
      let receiveShadow = typeof entry?.receiveShadow === 'boolean'
        ? entry.receiveShadow
        : !isImpostor;

      if (noShadow) {
        castShadow = false;
        receiveShadow = false;
      } else {
        if (noCast) castShadow = false;
        if (noReceive) receiveShadow = false;
      }

      obj.castShadow = castShadow;
      obj.receiveShadow = receiveShadow;

      if (entry?.__zone === 'skyline' && castShadow) {
        skylineShadowMeshes.push({ mesh: obj, origCastShadow: true });
        if (qualityTier === 'low') {
          obj.castShadow = false;
        }
      }

      // Material PBR normalization, AO uv1 wiring, IBL tracking, and CSM registration hook
      for (let i = 0; i < mats.length; i++) {
        const mat = mats[i];

        // AO uv1 wiring (Three.js r169 native Texture.channel API)
        if (mat.aoMap) {
          const geo = obj.geometry;
          const hadDistinctUv1 = Boolean(geo && geo.attributes && geo.attributes.uv1);
          if (geo && geo.attributes && geo.attributes.uv && !geo.attributes.uv1) {
            // Directly share BufferAttribute / InterleavedBufferAttribute cleanly with zero copy overhead
            geo.setAttribute('uv1', geo.attributes.uv);
          }
          if (mat.aoMap.channel !== 1) {
            // If aoMap shares a Texture instance with color/ORM maps on a mesh with pre-existing distinct uv1,
            // clone the lightweight Texture descriptor (same GPU source) so only aoMap switches to channel 1.
            const sharedWithPrimaryMap =
              mat.aoMap === mat.map ||
              mat.aoMap === mat.roughnessMap ||
              mat.aoMap === mat.metalnessMap ||
              mat.aoMap === mat.normalMap;
            if (hadDistinctUv1 && sharedWithPrimaryMap && typeof mat.aoMap.clone === 'function') {
              const aoClone = mat.aoMap.clone();
              aoClone.channel = 1;
              mat.aoMap = aoClone;
            } else {
              mat.aoMap.channel = 1;
            }
            mat.needsUpdate = true;
          }
        }

        // Prevent V=0 <-> V=1 mipmap/bilinear edge bleed on alpha-masked horizon rings & impostor cards
        // (keeps RepeatWrapping on wrapS for cylindrical 360° horizon rings while clamping wrapT everywhere!)
        const entryIdStr = String(entry?.id || '');
        const objNameStr = String(obj.name || '');
        const isHorizonOrImpostor =
          isImpostor ||
          mat.alphaTest > 0 ||
          entry?.billboard === false ||
          /horizon|impostor/i.test(entryIdStr) ||
          /horizon|impostor/i.test(objNameStr);
        if (isHorizonOrImpostor) {
          const isCylindricalRing = /horizon|ring/i.test(entryIdStr) || /horizon|ring/i.test(objNameStr);
          const clampMaps = [mat.map, mat.emissiveMap, mat.alphaMap];
          for (let c = 0; c < clampMaps.length; c++) {
            const ctex = clampMaps[c];
            if (!ctex || !ctex.isTexture) continue;
            let changed = false;
            if (ctex.wrapT !== THREE.ClampToEdgeWrapping) {
              ctex.wrapT = THREE.ClampToEdgeWrapping;
              changed = true;
            }
            if (!isCylindricalRing && ctex.wrapS !== THREE.ClampToEdgeWrapping) {
              ctex.wrapS = THREE.ClampToEdgeWrapping;
              changed = true;
            }
            if (changed && !ctex.isCompressedTexture) {
              ctex.needsUpdate = true;
            }
          }
        }

        // Sharp oblique filtering on PBR maps
        if (maxAniso > 1) {
          for (let s = 0; s < ANISO_SLOTS.length; s++) {
            const tex = mat[ANISO_SLOTS[s]];
            if (tex && tex.isTexture && (!tex.anisotropy || tex.anisotropy < maxAniso)) {
              tex.anisotropy = maxAniso;
            }
          }
        }

        // Track PBR materials for live time-of-day IBL scaling
        if ((mat.isMeshStandardMaterial || mat.isMeshPhysicalMaterial) && !managedMaterialMap.has(mat)) {
          const baseEnvIntensity =
            (Number.isFinite(mat.envMapIntensity) ? mat.envMapIntensity : 1.0) * entryEnvMult;
          managedMaterialMap.set(mat, {
            material: mat,
            baseEnvIntensity
          });
          mat.envMapIntensity = baseEnvIntensity * envIntensityMult;
        }

        // CSM material hook (deduplicated per material instance)
        if (!notifiedMaterials.has(mat)) {
          notifiedMaterials.add(mat);
          if (typeof hooks.onMaterialReady === 'function') {
            try {
              hooks.onMaterialReady(mat, obj, entry);
            } catch (err) {
              console.warn('[asset-loader] hooks.onMaterialReady threw:', err?.message || err);
            }
          }
        }
      }
    });
  }

  function registerLodsAndImpostors(assetRoot, mapGroup, entry) {
    const customDists = Array.isArray(entry?.lodDistances) ? entry.lodDistances : null;
    const allowBillboard = entry?.billboard !== false;
    const registeredImpostorSet = new Set();

    assetRoot.traverse(parent => {
      if (!parent.children || parent.children.length === 0) return;
      if (hasColliderAncestor(parent, assetRoot)) return;

      const groupsByStem = new Map();

      for (let i = 0; i < parent.children.length; i++) {
        const child = parent.children[i];
        const name = child.name || '';
        if (!name || isColliderNode(child)) continue;

        const cleanName = stripShadowSuffixes(name);

        const lodMatch = LOD_SUFFIX_RE.exec(cleanName);
        if (lodMatch) {
          const stem = lodMatch[1] || '__unnamed__';
          const level = Number(lodMatch[2]);
          if (!groupsByStem.has(stem)) groupsByStem.set(stem, []);
          groupsByStem.get(stem).push({ level, isImpostor: false, node: child });
          continue;
        }

        const impMatch = IMPOSTOR_SUFFIX_RE.exec(cleanName);
        if (impMatch) {
          const stem = impMatch[1] || '__unnamed__';
          if (!groupsByStem.has(stem)) groupsByStem.set(stem, []);
          groupsByStem.get(stem).push({ level: 3, isImpostor: true, node: child });
          if (allowBillboard && !registeredImpostorSet.has(child)) {
            registeredImpostorSet.add(child);
            impostorNodes.push({ node: child, mapGroup });
          }
        }
      }

      groupsByStem.forEach((items, stem) => {
        if (items.length < 2) return;

        items.sort((a, b) => a.level - b.level);

        // Anchor world center computed from finest LOD level
        const baseNode = items[0].node;
        baseNode.updateMatrixWorld(true);
        _box.setFromObject(baseNode);

        let radius = 2.0;
        const localAnchor = new THREE.Vector3();
        if (!_box.isEmpty()) {
          _box.getCenter(_center);
          _box.getSize(_size);
          radius = Math.max(1.0, _size.length() * 0.5);
          parent.worldToLocal(localAnchor.copy(_center));
        } else {
          localAnchor.copy(baseNode.position);
        }

        const baseBounds = [
          customDists?.[0] ?? Math.max(DEFAULT_LOD_DISTANCES[0], radius * 2.4),
          customDists?.[1] ?? Math.max(DEFAULT_LOD_DISTANCES[1], radius * 4.4),
          customDists?.[2] ?? Math.max(DEFAULT_LOD_DISTANCES[2], radius * 7.0)
        ];

        const thresholds = [];
        for (let i = 0; i < items.length - 1; i++) {
          const levelIdx = Math.min(items[i].level, baseBounds.length - 1);
          const candidate = baseBounds[levelIdx];
          const prev = i > 0 ? thresholds[i - 1] : 0;
          thresholds.push(Math.max(candidate, prev + 8));
        }

        for (let i = 0; i < items.length; i++) {
          items[i].node.visible = i === 0;
        }

        lodControllers.push({
          stem,
          parent,
          mapGroup,
          localAnchor,
          levels: items,
          thresholds,
          activeIndex: 0
        });
      });
    });

    // If manifest explicitly requests billboard: true on a single-card asset without an _impostor child name
    if (entry?.billboard === true && registeredImpostorSet.size === 0) {
      impostorNodes.push({ node: assetRoot, mapGroup });
    }
  }

  async function loadGltfSceneCached(url) {
    let templatePromise = urlTemplateCache.get(url);
    if (templatePromise) {
      stats.cacheHits += 1;
    } else {
      templatePromise = (async () => {
        const gltf = await gltfLoader.loadAsync(url);
        const sceneObj = gltf.scene || (gltf.scenes && gltf.scenes[0]);
        if (!sceneObj) {
          throw new Error('glTF contains no scene graph');
        }
        if (disposed) {
          disposeObject3D(sceneObj);
          return null;
        }
        cachedTemplateScenes.add(sceneObj);
        stats.uniqueUrlsLoaded += 1;
        return sceneObj;
      })().catch(err => {
        urlTemplateCache.delete(url);
        throw err;
      });
      urlTemplateCache.set(url, templatePromise);
    }

    const templateScene = await templatePromise;
    if (disposed || !templateScene) return null;
    // Clone scene graph cleanly while sharing decoded BufferGeometries, Materials & KTX2 Textures!
    return templateScene.clone(true);
  }

  async function loadAssetEntry(entry, zoneName, buildId) {
    const url = resolveEntryUrl(entry);
    if (!url) return null;

    const entryMapId = entry.mapId || 'notre_dame';
    const entryKey = `${buildId || 'default'}:${zoneName}:${entry.id || entry.name || url}`;

    if (loadedEntryKeys.has(entryKey)) {
      return null;
    }
    if (inflightEntryPromises.has(entryKey)) {
      return inflightEntryPromises.get(entryKey);
    }

    const zStats = ensureZoneStats(zoneName);
    stats.total += 1;
    stats.pending += 1;
    zStats.total += 1;

    const promise = (async () => {
      try {
        await decodersReadyPromise;
        if (disposed) return null;

        const gltfScene = await loadGltfSceneCached(url);
        if (disposed || !gltfScene) {
          return null;
        }

        const wrapper = new THREE.Group();
        wrapper.name = entry.id || entry.name || `Asset_${zoneName}`;
        wrapper.userData.manifestEntry = entry;
        wrapper.userData.zone = zoneName;
        wrapper.userData.mapId = entryMapId;
        wrapper.add(gltfScene);

        applyEntryTransform(wrapper, gltfScene, entry);

        const mapGroup = getOrCreateMapGroup(entryMapId);
        const zoneGroup = getOrCreateZoneGroup(mapGroup, zoneName);
        zoneGroup.add(wrapper);
        wrapper.updateMatrixWorld(true);

        extractColliders(wrapper, entry, zoneName, entryMapId);
        entry.__zone = zoneName;
        normalizeLoadedMaterialsAndShadows(wrapper, entry);
        registerLodsAndImpostors(wrapper, mapGroup, entry);

        loadedEntryKeys.add(entryKey);
        stats.loaded += 1;
        zStats.loaded += 1;

        // Only replace procedural geometry AFTER clean GLB decode & scene attachment
        if (Array.isArray(entry.replacesProceduralIds) && entry.replacesProceduralIds.length > 0) {
          if (typeof hooks.onReplaceProcedural === 'function') {
            try {
              hooks.onReplaceProcedural(entry.replacesProceduralIds, {
                entry,
                zone: zoneName,
                object: wrapper
              });
            } catch (err) {
              console.warn('[asset-loader] hooks.onReplaceProcedural threw:', err?.message || err);
            }
          }
        }

        if (typeof hooks.onAssetLoaded === 'function') {
          try {
            hooks.onAssetLoaded(entry, wrapper, zoneName);
          } catch (err) {
            console.warn('[asset-loader] hooks.onAssetLoaded threw:', err?.message || err);
          }
        }

        return wrapper;
      } catch (err) {
        stats.failed += 1;
        zStats.failed += 1;
        stats.lastError = `${url}: ${err?.message || err}`;
        console.warn(`[asset-loader] Fallback for "${entry.id || url}" (${zoneName}):`, err?.message || err);
        if (typeof hooks.onAssetFallback === 'function') {
          try {
            hooks.onAssetFallback(entry, err);
          } catch (_hookErr) {
            // Never allow fallback hook to throw unhandled rejections
          }
        }
        return null;
      } finally {
        stats.pending = Math.max(0, stats.pending - 1);
        inflightEntryPromises.delete(entryKey);
      }
    })();

    inflightEntryPromises.set(entryKey, promise);
    return promise;
  }

  function collectZonesOrdered(zonesObj) {
    if (!zonesObj || typeof zonesObj !== 'object') return [];
    const ordered = [];
    const seen = new Set();

    for (let i = 0; i < ZONE_PRIORITY.length; i++) {
      const z = ZONE_PRIORITY[i];
      if (zonesObj[z] !== undefined) {
        ordered.push(z);
        seen.add(z);
      }
    }
    const extraKeys = Object.keys(zonesObj);
    for (let i = 0; i < extraKeys.length; i++) {
      const z = extraKeys[i];
      if (!seen.has(z)) ordered.push(z);
    }
    return ordered;
  }

  function getZoneEntriesForMap(zonesObj, zoneName, mapId, includeLazy = false) {
    const raw = normalizeZoneEntries(zonesObj?.[zoneName]);
    const filtered = [];
    for (let i = 0; i < raw.length; i++) {
      const entry = raw[i];
      if (!entry || entry.enabled === false) continue;
      if (!includeLazy && entry.lazy === true) continue;
      if (!resolveEntryUrl(entry)) continue;
      const entryMap = entry.mapId || 'notre_dame';
      if (entryMap === mapId) {
        filtered.push(entry);
      }
    }
    return filtered;
  }

  const onDemandPromises = new Map();

  async function loadOnDemandEntry(entryId, mapId = activeMapId) {
    if (!entryId || disposed) return null;
    const cacheKey = `${mapId || 'notre_dame'}:${entryId}`;
    if (onDemandPromises.has(cacheKey)) {
      return onDemandPromises.get(cacheKey);
    }

    const promise = (async () => {
      await decodersReadyPromise;
      const manifest = manifestData || (await fetchManifest(false));
      if (disposed || !manifest) return null;
      const buildId = manifest.activeBuild;
      const zonesObj = manifest.builds?.[buildId]?.zones;
      if (!zonesObj) return null;

      let foundEntry = null;
      let foundZone = null;
      const ordered = collectZonesOrdered(zonesObj);
      for (let i = 0; i < ordered.length && !foundEntry; i++) {
        const z = ordered[i];
        const entries = getZoneEntriesForMap(zonesObj, z, mapId || 'notre_dame', true);
        for (let j = 0; j < entries.length; j++) {
          if (entries[j].id === entryId) {
            foundEntry = entries[j];
            foundZone = z;
            break;
          }
        }
      }
      if (!foundEntry) return null;
      const url = resolveEntryUrl(foundEntry);
      if (!url) return null;

      const sceneObj = await loadGltfSceneCached(url);
      if (disposed || !sceneObj) return null;

      foundEntry.__zone = foundZone;
      normalizeLoadedMaterialsAndShadows(sceneObj, foundEntry);
      sceneObj.updateMatrixWorld(true);
      return { entry: foundEntry, zone: foundZone, scene: sceneObj };
    })().catch(err => {
      onDemandPromises.delete(cacheKey);
      console.warn(`[asset-loader] On-demand load failed for "${entryId}":`, err?.message || err);
      return null;
    });

    onDemandPromises.set(cacheKey, promise);
    return promise;
  }

  async function streamBackgroundZones(zonesObj, bgZoneNames, mapId, buildId) {
    const CONCURRENCY = 3;
    for (let z = 0; z < bgZoneNames.length; z++) {
      if (disposed) return;
      const zoneName = bgZoneNames[z];
      const entries = getZoneEntriesForMap(zonesObj, zoneName, mapId);
      for (let i = 0; i < entries.length; i += CONCURRENCY) {
        if (disposed) return;
        await scheduleMicroYield();
        if (disposed) return;
        const batch = entries.slice(i, i + CONCURRENCY);
        await Promise.allSettled(batch.map(e => loadAssetEntry(e, zoneName, buildId)));
      }
    }
  }

  async function loadManifest(mapId = 'notre_dame', options = {}) {
    activeMapId = mapId || 'notre_dame';
    setMapVisible(activeMapId, false);

    await decodersReadyPromise;
    if (disposed) return getStats();

    const manifest = await fetchManifest(options.forceReload === true);
    if (disposed || !manifest) return getStats();

    const buildId = manifest.activeBuild;
    if (!buildId || !manifest.builds || !manifest.builds[buildId]) {
      return getStats();
    }

    activeBuildId = buildId;
    stats.activeBuild = buildId;
    const build = manifest.builds[buildId];
    const zonesObj = build.zones;
    if (!zonesObj || typeof zonesObj !== 'object') {
      return getStats();
    }

    const orderedZones = collectZonesOrdered(zonesObj);
    const highPriorityTasks = [];
    const backgroundZoneNames = [];

    for (let i = 0; i < orderedZones.length; i++) {
      const zoneName = orderedZones[i];
      if (HIGH_PRIORITY_ZONES.includes(zoneName)) {
        const entries = getZoneEntriesForMap(zonesObj, zoneName, activeMapId);
        for (let j = 0; j < entries.length; j++) {
          highPriorityTasks.push(loadAssetEntry(entries[j], zoneName, buildId));
        }
      } else {
        backgroundZoneNames.push(zoneName);
      }
    }

    // Load cathedral + plaza concurrently first
    if (highPriorityTasks.length > 0) {
      await Promise.allSettled(highPriorityTasks);
    }

    // Stream quays, skyline, props asynchronously with micro-yields so frame loop stays smooth
    if (!disposed && backgroundZoneNames.length > 0) {
      streamBackgroundZones(zonesObj, backgroundZoneNames, activeMapId, buildId).catch(err => {
        console.warn('[asset-loader] Background zone streaming warning:', err?.message || err);
      });
    }

    return getStats();
  }

  function setMapVisible(mapId, triggerLoadIfNeeded = true) {
    const nextMap = mapId || 'notre_dame';
    activeMapId = nextMap;
    mapGroups.forEach((group, key) => {
      group.visible = key === nextMap;
    });

    // If manifest is already loaded and the newly active map has unloaded entries, stream them smoothly
    if (triggerLoadIfNeeded && manifestData && activeBuildId && !disposed) {
      const build = manifestData.builds?.[activeBuildId];
      const zonesObj = build?.zones;
      if (zonesObj) {
        const ordered = collectZonesOrdered(zonesObj);
        let hasUnloaded = false;
        for (let i = 0; i < ordered.length && !hasUnloaded; i++) {
          const z = ordered[i];
          const entries = getZoneEntriesForMap(zonesObj, z, nextMap);
          for (let j = 0; j < entries.length; j++) {
            const url = resolveEntryUrl(entries[j]);
            const entryKey = `${activeBuildId}:${z}:${entries[j].id || entries[j].name || url}`;
            if (!loadedEntryKeys.has(entryKey) && !inflightEntryPromises.has(entryKey)) {
              hasUnloaded = true;
              break;
            }
          }
        }
        if (hasUnloaded) {
          loadManifest(nextMap).catch(() => {});
        }
      }
    }
  }

  function setEnvIntensity(mult) {
    if (!Number.isFinite(mult)) return;
    const clamped = Math.max(0, mult);
    if (Math.abs(clamped - envIntensityMult) < 1e-4) return;
    envIntensityMult = clamped;
    managedMaterialMap.forEach(record => {
      record.material.envMapIntensity = record.baseEnvIntensity * envIntensityMult;
    });
  }

  function applySkylineShadowTier() {
    const allowSkylineShadows = qualityTier !== 'low';
    for (let i = 0; i < skylineShadowMeshes.length; i++) {
      const rec = skylineShadowMeshes[i];
      if (rec && rec.mesh) {
        rec.mesh.castShadow = allowSkylineShadows ? rec.origCastShadow : false;
      }
    }
  }

  function setQuality(tier) {
    if (tier && typeof tier === 'object') {
      qualityTier = tier.id || qualityTier;
      if (Number.isFinite(tier.lodDistanceScale) && tier.lodDistanceScale > 0) {
        qualityLodScale = tier.lodDistanceScale;
      }
      applySkylineShadowTier();
      return;
    }
    const preset = QUALITY_PRESETS?.[tier];
    if (preset) {
      qualityTier = preset.id;
      qualityLodScale = preset.lodDistanceScale;
    } else if (tier === 'low') {
      qualityTier = 'low';
      qualityLodScale = 0.68;
    } else {
      qualityTier = 'high';
      qualityLodScale = 1.0;
    }
    applySkylineShadowTier();
  }

  function update(_dt, cameraPos) {
    if (disposed || !cameraPos) return;

    const scale = qualityLodScale;

    // 1. Distance-based LOD evaluation (squared distance + hysteresis, zero per-frame allocations)
    for (let i = 0; i < lodControllers.length; i++) {
      const ctrl = lodControllers[i];
      if (!ctrl.mapGroup.visible) continue;

      _worldPos.copy(ctrl.localAnchor).applyMatrix4(ctrl.parent.matrixWorld);
      const dx = cameraPos.x - _worldPos.x;
      const dy = cameraPos.y - _worldPos.y;
      const dz = cameraPos.z - _worldPos.z;
      const distSq = dx * dx + dy * dy + dz * dz;

      let idx = ctrl.activeIndex;
      while (idx < ctrl.levels.length - 1) {
        const upThresh = ctrl.thresholds[idx] * scale * (1 + LOD_HYSTERESIS);
        if (distSq > upThresh * upThresh) {
          idx++;
        } else {
          break;
        }
      }
      while (idx > 0) {
        const downThresh = ctrl.thresholds[idx - 1] * scale * (1 - LOD_HYSTERESIS);
        if (distSq < downThresh * downThresh) {
          idx--;
        } else {
          break;
        }
      }

      if (idx !== ctrl.activeIndex) {
        ctrl.levels[ctrl.activeIndex].node.visible = false;
        ctrl.levels[idx].node.visible = true;
        ctrl.activeIndex = idx;
      }
    }

    // 2. World +Y axis billboarding for active _impostor cards
    for (let i = 0; i < impostorNodes.length; i++) {
      const imp = impostorNodes[i];
      if (!imp.mapGroup.visible || !imp.node.visible) continue;

      imp.node.getWorldPosition(_worldPos);
      const dx = cameraPos.x - _worldPos.x;
      const dz = cameraPos.z - _worldPos.z;
      if (dx * dx + dz * dz <= 1e-6) continue;

      const worldYaw = Math.atan2(dx, dz);
      _worldBillboardQuat.setFromAxisAngle(_upAxis, worldYaw);
      if (imp.node.parent) {
        imp.node.parent.getWorldQuaternion(_parentWorldQuat);
        _invParentQuat.copy(_parentWorldQuat).invert();
        imp.node.quaternion.copy(_invParentQuat).multiply(_worldBillboardQuat);
      } else {
        imp.node.quaternion.copy(_worldBillboardQuat);
      }
    }
  }

  async function verifyKtx2Meshopt(options = {}) {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    await decodersReadyPromise;

    const manifest = manifestData || (await fetchManifest(false));
    const buildId = options.buildId || manifest?.activeBuild || activeBuildId;
    const build = buildId ? manifest?.builds?.[buildId] : null;
    const url =
      options.url ||
      build?.verification?.ktx2MeshoptTestUrl ||
      build?.verification?.url ||
      null;

    if (!url) {
      return {
        ok: false,
        url: null,
        meshes: 0,
        compressedTextures: 0,
        extensionsUsed: [],
        error: 'No verification.ktx2MeshoptTestUrl found in manifest.json'
      };
    }

    try {
      const gltf = await gltfLoader.loadAsync(url);
      const gltfScene = gltf.scene || (gltf.scenes && gltf.scenes[0]);
      const extensionsUsed = Array.isArray(gltf.parser?.json?.extensionsUsed)
        ? [...gltf.parser.json.extensionsUsed]
        : [];

      let meshes = 0;
      let vertices = 0;
      let triangles = 0;
      const allTextures = new Set();
      const compressedTexturesSet = new Set();

      if (gltfScene) {
        gltfScene.traverse(obj => {
          if (!obj.isMesh) return;
          meshes += 1;
          const gStats = countGeometryStats(obj.geometry);
          vertices += gStats.vertices;
          triangles += gStats.triangles;

          const mats = Array.isArray(obj.material)
            ? obj.material.filter(Boolean)
            : (obj.material ? [obj.material] : []);

          for (let i = 0; i < mats.length; i++) {
            const mat = mats[i];
            for (let s = 0; s < TEXTURE_SLOTS.length; s++) {
              const tex = mat[TEXTURE_SLOTS[s]];
              if (tex && tex.isTexture) {
                allTextures.add(tex);
                if (tex.isCompressedTexture) {
                  compressedTexturesSet.add(tex);
                }
              }
            }
          }
        });

        if (options.attach === true && !disposed) {
          const wrapper = new THREE.Group();
          wrapper.name = 'Verification_Ktx2Meshopt';
          wrapper.add(gltfScene);
          applyEntryTransform(wrapper, gltfScene, options);
          const mapGroup = getOrCreateMapGroup(options.mapId || activeMapId);
          mapGroup.add(wrapper);
          normalizeLoadedMaterialsAndShadows(wrapper, options);
        } else {
          disposeObject3D(gltfScene);
        }
      }

      const compressedTextures = compressedTexturesSet.size;
      const hasKtx2Ext = extensionsUsed.includes('KHR_texture_basisu');
      const hasMeshoptExt = extensionsUsed.includes('EXT_meshopt_compression');
      const ok = meshes > 0 && compressedTextures > 0;
      const durationMs = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0);

      return {
        ok,
        url,
        meshes,
        vertices,
        triangles,
        textures: allTextures.size,
        compressedTextures,
        extensionsUsed,
        hasKtx2Ext,
        hasMeshoptExt,
        meshoptLoaded: Boolean(meshoptDecoder),
        meshoptSource,
        durationMs,
        error: ok
          ? null
          : (meshes === 0 ? 'Decoded GLB contains 0 meshes' : 'Decoded GLB contains 0 CompressedTexture instances')
      };
    } catch (err) {
      const durationMs = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0);
      return {
        ok: false,
        url,
        meshes: 0,
        compressedTextures: 0,
        extensionsUsed: [],
        meshoptLoaded: Boolean(meshoptDecoder),
        meshoptSource,
        durationMs,
        error: err?.message || String(err)
      };
    }
  }

  function getStats() {
    const zonesCopy = {};
    const keys = Object.keys(stats.zones);
    for (let i = 0; i < keys.length; i++) {
      zonesCopy[keys[i]] = { ...stats.zones[keys[i]] };
    }
    return {
      manifestLoaded: stats.manifestLoaded,
      activeBuild: stats.activeBuild,
      currentMapId: activeMapId,
      qualityTier,
      qualityLodScale,
      envIntensityMult,
      total: stats.total,
      loaded: stats.loaded,
      failed: stats.failed,
      pending: stats.pending,
      cacheHits: stats.cacheHits,
      uniqueUrlsLoaded: stats.uniqueUrlsLoaded,
      collidersLoaded: stats.collidersLoaded,
      zones: zonesCopy,
      materialsManaged: managedMaterialMap.size,
      lodGroups: lodControllers.length,
      impostors: impostorNodes.length,
      meshoptLoaded: Boolean(meshoptDecoder),
      meshoptSource,
      lastError: stats.lastError
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;

    scheduledHandles.forEach(rec => {
      if (rec.type === 'idle' && typeof window !== 'undefined' && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(rec.id);
      } else {
        clearTimeout(rec.id);
      }
    });
    scheduledHandles.clear();

    disposeObject3D(root);
    cachedTemplateScenes.forEach(tpl => disposeObject3D(tpl));
    cachedTemplateScenes.clear();
    urlTemplateCache.clear();
    if (root.parent) {
      root.parent.remove(root);
    }

    mapGroups.clear();
    loadedEntryKeys.clear();
    inflightEntryPromises.clear();
    managedMaterialMap.clear();
    skylineShadowMeshes.length = 0;
    lodControllers.length = 0;
    impostorNodes.length = 0;

    try {
      ktx2Loader.dispose();
    } catch (_err) {
      // Ignore
    }
  }

  return {
    root,
    loadManifest,
    loadOnDemandEntry,
    setMapVisible,
    update,
    setEnvIntensity,
    setQuality,
    verifyKtx2Meshopt,
    getStats,
    dispose
  };
}
