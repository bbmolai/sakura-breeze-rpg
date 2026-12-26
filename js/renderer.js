// Three.js 0.169.0 Photorealistic PBR Rendering & Phase 2 Parisian Atmosphere Pipeline:
// - Physical Preetham Sky.js + Humid Night/Storm/Title Extinction Dome + Drifting FBM Noise Cloud Dome
// - Horizon-sampled Unified Height Fog + Distance Aerial Perspective Fog (GLOBAL_ATMO_UNIFORMS)
// - 3-Time-of-Day Poly Haven 2K HDRI -> PMREM IBL with smooth zero-hitch 512x256 equirectangular crossfade
// - Khronos PBR Neutral ToneMapping default + selectable AgX / ACES Filmic for live comparison
// - Cascaded Shadow Maps (CSM: High 3x2048@135m / Low 2x1024@90m) with idempotent CSM + HeightFog chaining
// - Post-Processing: RenderPass -> GTAOPass (High) -> NaN-guarded UnrealBloomPass (>=1.05) -> OutputPass -> SMAAPass (High)
// - Auto GPU detection + runtime High/Low quality tier switching + live FPS/drawCall/triangle/atmosphere telemetry
// - Full preservation of Gothic Title Screen (titleAtmo) obsidian chiaroscuro & Reflector mirror floor

import * as THREE from 'three';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { CSM } from 'three/addons/csm/CSM.js';
import { Sky } from 'three/addons/objects/Sky.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { TIME_THEMES, HDRI_ASSETS, QUALITY_PRESETS } from './config.js';
import {
  GLOBAL_ATMO_UNIFORMS,
  computeSkyHorizonColors,
  createNoiseCloudDomeMaterial,
  injectHeightDistanceFog,
  patchPhysicalSkyMaterial
} from './world-shaders.js';

const SKY_OVERLAY_VERTEX_SHADER = /* glsl */ `
  varying vec3 vDir;
  void main() {
    float pLen = length(position);
    vDir = pLen > 0.0001 ? (position / pLen) : vec3(0.0, 1.0, 0.0);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SKY_OVERLAY_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uTopColor;
  uniform vec3 uMidColor;
  uniform vec3 uHorizonColor;
  uniform float uOverlayOpacity;
  uniform float uStarOpacity;
  uniform float uSodiumBounce;
  uniform float uTime;

  varying vec3 vDir;

  float hash31(vec3 p) {
    p = fract(p * vec3(443.8975, 397.2973, 491.1871));
    p += dot(p, p.yxz + 19.19);
    return fract((p.x + p.y) * p.z);
  }

  vec3 hash33(vec3 p) {
    p = fract(p * vec3(0.1031, 0.1030, 0.0973));
    p += dot(p, p.yxz + 33.33);
    return fract((p.xxy + p.yxx) * p.zyx);
  }

  float starLayer(vec3 dir, float scale, float threshold, float timeScale) {
    vec3 cell = floor(dir * scale);
    vec3 local = fract(dir * scale) - 0.5;
    float rnd = hash31(cell);
    if (rnd < threshold) return 0.0;
    vec3 jitter = (hash33(cell) - 0.5) * 0.55;
    float dist = length(local - jitter);
    float core = smoothstep(0.24, 0.02, dist);
    float twinkle = 0.70 + 0.30 * sin(uTime * (timeScale + rnd * 2.1) + rnd * 62.83);
    return core * core * twinkle;
  }

  void main() {
    float alpha = clamp(uOverlayOpacity, 0.0, 1.0);
    if (alpha <= 0.001) discard;

    float dLen = length(vDir);
    vec3 dir = dLen > 0.0001 ? (vDir / dLen) : vec3(0.0, 1.0, 0.0);
    float h = dir.y;

    // Seamless 3-stop nocturnal / storm / obsidian dome anchored cleanly to uHorizonColor at h = 0..0.02,
    // transitioning promptly into deep humid indigo-slate above h = 0.14 so zenith never turns brown-orange!
    float tMid = pow(max(smoothstep(0.01, 0.20, h), 0.0001), 0.82);
    float tTop = smoothstep(0.16, 0.78, h);
    vec3 sky = mix(uHorizonColor, uMidColor, tMid);
    sky = mix(sky, uTopColor, tTop);

    // Below-horizon continuity matching distant fog seam
    if (h < 0.0) {
      sky = mix(uHorizonColor * 0.86, uHorizonColor, smoothstep(-0.28, 0.0, h));
    }

    // Restrained low-horizon 2000K Parisian sodium city light-pollution bounce strictly confined to h < 0.14
    float bounceBand = smoothstep(0.0, 0.045, h) * smoothstep(0.14, 0.035, h);
    sky += vec3(0.055, 0.022, 0.006) * bounceBand * clamp(uSodiumBounce, 0.0, 1.0) * 0.22;

    // Nearly invisible stars on humid Rainy Night (uStarOpacity <= 0.02); restrained faint pinpoints on storm/title
    if (uStarOpacity > 0.002 && h > 0.12) {
      float horizonFade = smoothstep(0.14, 0.42, h);
      float s1 = starLayer(dir, 145.0, 0.990, 1.6);
      vec3 starTint = mix(vec3(0.84, 0.90, 1.0), vec3(1.0, 0.92, 0.84), hash31(floor(dir * 145.0) + 7.1));
      float s2 = starLayer(dir, 260.0, 0.992, 2.2);
      sky += starTint * s1 * 1.10 * uStarOpacity * horizonFade;
      sky += vec3(0.82, 0.88, 1.0) * s2 * 0.48 * uStarOpacity * horizonFade;
    }

    gl_FragColor = vec4(max(sky, vec3(0.0)), alpha);
  }
`;

const IBL_QUAD_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

// Lightweight linear HDR equirectangular copy / 2-texture crossfade shader
// Applies NaN/Inf firewall + hue-preserving soft-knee radiance rolloff so 72K sun spikes never flood PMREM IBL
const IBL_QUAD_MIX_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uTexA;
  uniform sampler2D uTexB;
  uniform float uMix;
  uniform float uSoftKnee;
  uniform float uMaxRadiance;
  varying vec2 vUv;

  vec3 sanitizeHdr(vec3 c) {
    if (!(c.r >= 0.0 && c.r < 1e7)) c.r = 0.0;
    if (!(c.g >= 0.0 && c.g < 1e7)) c.g = 0.0;
    if (!(c.b >= 0.0 && c.b < 1e7)) c.b = 0.0;
    float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
    if (lum > uSoftKnee) {
      float span = max(uMaxRadiance - uSoftKnee, 0.001);
      float excess = lum - uSoftKnee;
      float compressed = uSoftKnee + (span * excess) / (span + excess);
      c *= compressed / max(lum, 0.0001);
    }
    return clamp(c, 0.0, uMaxRadiance);
  }

  void main() {
    vec3 colA = sanitizeHdr(texture2D(uTexA, vUv).rgb);
    vec3 colB = sanitizeHdr(texture2D(uTexB, vUv).rgb);
    vec3 outCol = mix(colA, colB, clamp(uMix, 0.0, 1.0));
    gl_FragColor = vec4(outCol, 1.0);
  }
`;

const IBL_SOFT_KNEE = 4.5;
const IBL_MAX_RADIANCE = 12.0;

// CPU-side Float32Array soft-knee & NaN/Inf sanitizer run BEFORE HalfFloat conversion / GPU upload
// Prevents Poly Haven 72,558-radiance sun discs from overflowing float16 (max 65,504) into +Inf!
function sanitizeHdrFloatData(hdrTex, knee = IBL_SOFT_KNEE, maxRad = IBL_MAX_RADIANCE) {
  const data = hdrTex && hdrTex.image && hdrTex.image.data;
  if (!(data instanceof Float32Array)) return;
  const span = Math.max(maxRad - knee, 0.001);
  for (let i = 0; i < data.length; i += 4) {
    let r = data[i];
    let g = data[i + 1];
    let b = data[i + 2];
    if (!(r >= 0 && r < 1e7)) r = 0;
    if (!(g >= 0 && g < 1e7)) g = 0;
    if (!(b >= 0 && b < 1e7)) b = 0;
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (lum > knee) {
      const excess = lum - knee;
      const compressed = knee + (span * excess) / (span + excess);
      const scale = compressed / lum;
      r *= scale;
      g *= scale;
      b *= scale;
    }
    data[i] = r > maxRad ? maxRad : r;
    data[i + 1] = g > maxRad ? maxRad : g;
    data[i + 2] = b > maxRad ? maxRad : b;
  }
}

const TONE_MAPPING_MAP = {
  agx: THREE.AgXToneMapping,
  neutral: THREE.NeutralToneMapping,
  aces: THREE.ACESFilmicToneMapping
};

const DISCRETE_GPU_RE = /NVIDIA|RTX|GTX|Radeon\s*RX|Radeon\s*Pro|Arc\s*[AB]\d{3}|Apple\s*M\d/i;
const INTEGRATED_OR_SW_GPU_RE = /Intel|UHD|Iris|Radeon(?:\(TM\))?\s*(?:Graphics|Vega|\d{3}M|R[2-7]\b)|SwiftShader|llvmpipe|Microsoft\s*Basic|Mali|Adreno/i;

function detectGpuAndRecommendedTier(renderer) {
  let detectedGpu = 'Unknown GPU';
  try {
    const gl = renderer.getContext();
    if (gl) {
      const debugExt = gl.getExtension('WEBGL_debug_renderer_info');
      const unmasked = debugExt ? gl.getParameter(debugExt.UNMASKED_RENDERER_WEBGL) : null;
      const fallback = gl.getParameter(gl.RENDERER);
      const raw = String(unmasked || fallback || '').trim();
      if (raw) detectedGpu = raw;
    }
  } catch (_err) {
    // Ignore context query restrictions
  }

  let recommendedTier = 'high';
  if (DISCRETE_GPU_RE.test(detectedGpu)) {
    recommendedTier = 'high';
  } else if (INTEGRATED_OR_SW_GPU_RE.test(detectedGpu)) {
    recommendedTier = 'low';
  } else {
    const maxTex = renderer?.capabilities?.maxTextureSize || 4096;
    recommendedTier = maxTex >= 4096 ? 'high' : 'low';
  }

  return { detectedGpu, recommendedTier };
}

function getQualityPresetSafe(tier) {
  const key = tier === 'low' ? 'low' : 'high';
  const fromConfig = QUALITY_PRESETS && QUALITY_PRESETS[key];
  if (fromConfig) {
    return {
      ...fromConfig,
      csmShadowBias: fromConfig.csmShadowBias ?? (key === 'high' ? -0.00018 : -0.00022),
      csmShadowNormalBias: fromConfig.csmShadowNormalBias ?? (key === 'high' ? 0.018 : 0.022),
      cloudOctaves: fromConfig.cloudOctaves ?? (key === 'high' ? 5 : 3)
    };
  }
  return key === 'high'
    ? {
        id: 'high',
        label: '高画质 (High)',
        gtao: true,
        gtaoSamples: 16,
        gtaoRadius: 0.90,
        smaa: true,
        csmCascades: 3,
        csmShadowMapSize: 2048,
        csmMaxFar: 135,
        csmShadowBias: -0.00018,
        csmShadowNormalBias: 0.018,
        bloomThreshold: 1.05,
        bloomStrength: 0.15,
        bloomRadius: 0.36,
        maxPixelRatio: 2.0,
        lodDistanceScale: 1.0,
        iblEnabled: true,
        cloudOctaves: 5
      }
    : {
        id: 'low',
        label: '低画质 (Low)',
        gtao: false,
        gtaoSamples: 0,
        gtaoRadius: 0,
        smaa: false,
        csmCascades: 2,
        csmShadowMapSize: 1024,
        csmMaxFar: 90,
        csmShadowBias: -0.00022,
        csmShadowNormalBias: 0.022,
        bloomThreshold: 1.08,
        bloomStrength: 0.13,
        bloomRadius: 0.32,
        maxPixelRatio: 1.25,
        lodDistanceScale: 0.68,
        iblEnabled: true,
        cloudOctaves: 3
      };
}

function isCsmEligibleMaterial(mat) {
  if (!mat || typeof mat !== 'object') return false;
  if (
    mat.isShaderMaterial ||
    mat.isRawShaderMaterial ||
    mat.isMeshBasicMaterial ||
    mat.isMeshMatcapMaterial ||
    mat.isMeshNormalMaterial ||
    mat.isMeshDepthMaterial ||
    mat.isPointsMaterial ||
    mat.isSpriteMaterial ||
    mat.isLineBasicMaterial ||
    mat.isLineDashedMaterial
  ) {
    return false;
  }
  return !!(
    mat.isMeshStandardMaterial ||
    mat.isMeshPhysicalMaterial ||
    mat.isMeshPhongMaterial ||
    mat.isMeshLambertMaterial ||
    mat.isMeshToonMaterial
  );
}

function buildThemeState(theme, index = 0) {
  const hdriEntry = (HDRI_ASSETS && HDRI_ASSETS[index]) || null;
  return {
    skyTurbidity: theme.skyTurbidity ?? 8.8,
    skyRayleigh: theme.skyRayleigh ?? 2.75,
    skyMieCoeff: theme.skyMieCoeff ?? 0.006,
    skyMieG: theme.skyMieG ?? 0.80,
    skyExposure: theme.skyExposure ?? 0.68,
    skyWarmth: theme.skyWarmth ?? 0.0,
    skyNightMix: theme.skyNightMix ?? 0.0,
    skyTop: new THREE.Color(theme.skyTop),
    skyMid: new THREE.Color(theme.skyMid),
    skyHorizon: new THREE.Color(theme.skyHorizon),
    fog: new THREE.Color(theme.fog),
    fogDensity: theme.fogDensity ?? 0.0042,
    fogBaseHeight: theme.fogBaseHeight ?? 0.0,
    fogHeightFalloff: theme.fogHeightFalloff ?? 0.036,
    fogDistDensity: theme.fogDistDensity ?? theme.fogDensity ?? 0.0052,
    fogMaxOpacity: theme.fogMaxOpacity ?? 0.86,
    fogWarmth: theme.fogWarmth ?? 0.72,
    nightHorizonCol: new THREE.Color(theme.nightHorizonCol ?? 0x1a1724),
    cloudCoverage: theme.cloudCoverage ?? 0.46,
    cloudDensity: theme.cloudDensity ?? 0.62,
    cloudSpeed: theme.cloudSpeed ?? 0.011,
    cloudSunTint: new THREE.Color(theme.cloudSunTint ?? 0xffc68a),
    cloudBaseCol: new THREE.Color(theme.cloudBaseCol ?? 0x6f5f7a),
    sunCol: new THREE.Color(theme.sunCol),
    sunInt: theme.sunInt,
    shadowSoftness: theme.shadowSoftness ?? 0.0,
    hemiSky: new THREE.Color(theme.hemiSky),
    hemiGround: new THREE.Color(theme.hemiGround),
    hemiInt: theme.hemiInt,
    envIntensity: theme.envIntensity ?? (hdriEntry ? hdriEntry.envIntensity : 0.48),
    wetness: theme.wetness ?? 0.0,
    sunPos: new THREE.Vector3(...theme.sunPos),
    sunGlowCol: new THREE.Color(theme.sunGlowCol),
    sunGlowStrength: theme.sunGlowStrength,
    starOpacity: theme.starOpacity ?? 0.0,
    cloudCol: new THREE.Color(theme.cloudCol),
    cloudBottomCol: new THREE.Color(theme.cloudBottomCol ?? theme.cloudCol),
    oceanCol: new THREE.Color(theme.oceanCol),
    oceanShallowCol: new THREE.Color(theme.oceanShallowCol ?? 0x4ca1ac),
    oceanFoamCol: new THREE.Color(theme.oceanFoamCol ?? 0xffe8d2),
    oceanEmissive: new THREE.Color(theme.oceanEmissive),
    lighthouseBeamOpacity: theme.lighthouseBeamOpacity ?? 0.0,
    runeOpacity: theme.runeOpacity ?? 0.5,
    lampColor: new THREE.Color(theme.lampColor ?? 0xffae58),
    lampIntensity: theme.lampIntensity,
    lampGlowOpacity: theme.lampGlowOpacity,
    lampBulbEmissive: theme.lampBulbEmissive,
    windowEmissive: theme.windowEmissive,
    windowCol: new THREE.Color(theme.windowCol),
    windowEmissiveCol: new THREE.Color(theme.windowEmissiveCol),
    playerFillCol: new THREE.Color(theme.playerFillCol),
    playerFillInt: theme.playerFillInt,
    moonRimCol: new THREE.Color(theme.moonRimCol),
    moonRimInt: theme.moonRimInt,
    rimCol: new THREE.Color(theme.rimCol ?? 0xffc285),
    rimStrength: theme.rimStrength ?? 0.48,
    rimPower: theme.rimPower ?? 2.8,
    charEmissive: theme.charEmissive ?? 0.18,
    exposure: theme.exposure
  };
}

function copyThemeState(dst, src) {
  dst.skyTurbidity = src.skyTurbidity;
  dst.skyRayleigh = src.skyRayleigh;
  dst.skyMieCoeff = src.skyMieCoeff;
  dst.skyMieG = src.skyMieG;
  dst.skyExposure = src.skyExposure;
  dst.skyWarmth = src.skyWarmth;
  dst.skyNightMix = src.skyNightMix;
  dst.skyTop.copy(src.skyTop);
  dst.skyMid.copy(src.skyMid);
  dst.skyHorizon.copy(src.skyHorizon);
  dst.fog.copy(src.fog);
  dst.fogDensity = src.fogDensity;
  dst.fogBaseHeight = src.fogBaseHeight;
  dst.fogHeightFalloff = src.fogHeightFalloff;
  dst.fogDistDensity = src.fogDistDensity;
  dst.fogMaxOpacity = src.fogMaxOpacity;
  dst.fogWarmth = src.fogWarmth;
  dst.nightHorizonCol.copy(src.nightHorizonCol);
  dst.cloudCoverage = src.cloudCoverage;
  dst.cloudDensity = src.cloudDensity;
  dst.cloudSpeed = src.cloudSpeed;
  dst.cloudSunTint.copy(src.cloudSunTint);
  dst.cloudBaseCol.copy(src.cloudBaseCol);
  dst.sunCol.copy(src.sunCol);
  dst.sunInt = src.sunInt;
  dst.shadowSoftness = src.shadowSoftness;
  dst.hemiSky.copy(src.hemiSky);
  dst.hemiGround.copy(src.hemiGround);
  dst.hemiInt = src.hemiInt;
  dst.envIntensity = src.envIntensity;
  dst.wetness = src.wetness;
  dst.sunPos.copy(src.sunPos);
  dst.sunGlowCol.copy(src.sunGlowCol);
  dst.sunGlowStrength = src.sunGlowStrength;
  dst.starOpacity = src.starOpacity;
  dst.cloudCol.copy(src.cloudCol);
  dst.cloudBottomCol.copy(src.cloudBottomCol);
  dst.oceanCol.copy(src.oceanCol);
  dst.oceanShallowCol.copy(src.oceanShallowCol);
  dst.oceanFoamCol.copy(src.oceanFoamCol);
  dst.oceanEmissive.copy(src.oceanEmissive);
  dst.lighthouseBeamOpacity = src.lighthouseBeamOpacity;
  dst.runeOpacity = src.runeOpacity;
  dst.lampColor.copy(src.lampColor);
  dst.lampIntensity = src.lampIntensity;
  dst.lampGlowOpacity = src.lampGlowOpacity;
  dst.lampBulbEmissive = src.lampBulbEmissive;
  dst.windowEmissive = src.windowEmissive;
  dst.windowCol.copy(src.windowCol);
  dst.windowEmissiveCol.copy(src.windowEmissiveCol);
  dst.playerFillCol.copy(src.playerFillCol);
  dst.playerFillInt = src.playerFillInt;
  dst.moonRimCol.copy(src.moonRimCol);
  dst.moonRimInt = src.moonRimInt;
  dst.rimCol.copy(src.rimCol);
  dst.rimStrength = src.rimStrength;
  dst.rimPower = src.rimPower;
  dst.charEmissive = src.charEmissive;
  dst.exposure = src.exposure;
}

function lerpNum(a, b, t) {
  return a + (b - a) * t;
}

export function createRendererPipeline(container, hooks = {}) {
  const scene = new THREE.Scene();
  const initialTheme = TIME_THEMES[0];
  scene.fog = new THREE.FogExp2(initialTheme.fog, initialTheme.fogDensity);
  scene.environment = null;
  scene.environmentIntensity = initialTheme.envIntensity ?? 0.95;
  if (scene.environmentRotation) {
    scene.environmentRotation.set(0, HDRI_ASSETS?.[0]?.rotationY ?? 0.4, 0);
  }

  const camera = new THREE.PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.2, 460);

  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.info.autoReset = false;

  // Detect GPU capability and select initial quality tier
  const { detectedGpu, recommendedTier } = detectGpuAndRecommendedTier(renderer);
  const initialTier =
    hooks.initialQualityTier === 'high' || hooks.initialQualityTier === 'low'
      ? hooks.initialQualityTier
      : recommendedTier;
  let activeQualityTier = initialTier;
  let activeQualityPreset = getQualityPresetSafe(activeQualityTier);

  let toneMappingMode = 'neutral';
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, activeQualityPreset.maxPixelRatio));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = initialTheme.exposure;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  container.appendChild(renderer.domElement);

  function setToneMapping(mode) {
    const key = String(mode || '').toLowerCase();
    const mapped = TONE_MAPPING_MAP[key];
    if (mapped === undefined) return toneMappingMode;
    toneMappingMode = key;
    renderer.toneMapping = mapped;
    return toneMappingMode;
  }

  function getToneMapping() {
    return toneMappingMode;
  }

  // ===========================================================================
  // 1. POST-PROCESSING STACK: RenderPass -> GTAOPass -> UnrealBloomPass -> OutputPass -> SMAAPass
  // ===========================================================================
  const pixelRatio = renderer.getPixelRatio();
  const rtWidth = Math.max(1, Math.floor(window.innerWidth * pixelRatio));
  const rtHeight = Math.max(1, Math.floor(window.innerHeight * pixelRatio));
  const renderTarget = new THREE.WebGLRenderTarget(rtWidth, rtHeight, {
    type: THREE.HalfFloatType,
    samples: 0
  });

  const composer = new EffectComposer(renderer, renderTarget);
  composer.setPixelRatio(pixelRatio);
  composer.setSize(window.innerWidth, window.innerHeight);

  const renderPass = new RenderPass(scene, camera);

  // GTAOPass (High tier architectural corner AO at half resolution for 4x fill-rate speed; disabled on Low & Title Screen)
  const gtaoHalfW = Math.max(1, Math.floor(rtWidth * 0.5));
  const gtaoHalfH = Math.max(1, Math.floor(rtHeight * 0.5));
  const gtaoPass = new GTAOPass(scene, camera, gtaoHalfW, gtaoHalfH);
  const _origGtaoSetSize = gtaoPass.setSize.bind(gtaoPass);
  gtaoPass.setSize = (w, h) => _origGtaoSetSize(Math.max(1, Math.floor(w * 0.5)), Math.max(1, Math.floor(h * 0.5)));
  gtaoPass.output = GTAOPass.OUTPUT.Default;
  gtaoPass.blendIntensity = 1.0;
  // Guard pow(ao, scale) against ao == 0.0 NaNs on strict GPUs
  if (gtaoPass.gtaoMaterial && gtaoPass.gtaoMaterial.fragmentShader) {
    gtaoPass.gtaoMaterial.fragmentShader = gtaoPass.gtaoMaterial.fragmentShader.replace(
      'ao = pow(ao, scale);',
      'ao = pow(max(ao, 0.0001), scale);'
    );
    gtaoPass.gtaoMaterial.needsUpdate = true;
  }
  gtaoPass.updateGtaoMaterial({
    radius: activeQualityPreset.gtaoRadius || 0.90,
    distanceExponent: 1.35,
    thickness: 1.55,
    distanceFallOff: 0.9,
    samples: activeQualityPreset.gtaoSamples || 12,
    scale: 1.38
  });
  gtaoPass.updatePdMaterial({
    lumaPhi: 8,
    depthPhi: 2,
    normalPhi: 3,
    radius: 4,
    rings: 2,
    samples: 6
  });
  gtaoPass.enabled = !!activeQualityPreset.gtao;

  // Restrained selective UnrealBloomPass (High: threshold 1.05 / base strength 0.15)
  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(window.innerWidth, window.innerHeight),
    activeQualityPreset.bloomStrength,
    activeQualityPreset.bloomRadius,
    activeQualityPreset.bloomThreshold
  );

  // Global NaN/Inf firewall at Bloom high-pass entry so no imported 3D mesh can ever poison the blur pyramid
  if (bloomPass.materialHighPassFilter && bloomPass.materialHighPassFilter.fragmentShader) {
    bloomPass.materialHighPassFilter.fragmentShader = bloomPass.materialHighPassFilter.fragmentShader.replace(
      'vec4 texel = texture2D( tDiffuse, vUv );',
      `vec4 texel = texture2D( tDiffuse, vUv );
      if (!(texel.r >= 0.0 && texel.r < 65000.0)) texel.r = 0.0;
      if (!(texel.g >= 0.0 && texel.g < 65000.0)) texel.g = 0.0;
      if (!(texel.b >= 0.0 && texel.b < 65000.0)) texel.b = 0.0;`
    );
    bloomPass.materialHighPassFilter.needsUpdate = true;
  }

  const outputPass = new OutputPass();

  const smaaPass = new SMAAPass(rtWidth, rtHeight);
  smaaPass.enabled = !!activeQualityPreset.smaa;

  composer.addPass(renderPass);
  composer.addPass(gtaoPass);
  composer.addPass(bloomPass);
  composer.addPass(outputPass);
  composer.addPass(smaaPass);

  const bloomConfig = {
    enabled: true,
    intensityScale: 1.0
  };

  function setBloomConfig({ enabled, intensityScale } = {}) {
    if (typeof enabled === 'boolean') {
      bloomConfig.enabled = enabled;
      bloomPass.enabled = enabled;
    }
    if (typeof intensityScale === 'number' && Number.isFinite(intensityScale)) {
      bloomConfig.intensityScale = Math.max(0, Math.min(1.6, intensityScale));
    }
  }

  function getBloomConfig() {
    return { enabled: bloomConfig.enabled, intensityScale: bloomConfig.intensityScale };
  }

  // ===========================================================================
  // 2. PRIMARY LIGHTING RIG + CASCADED SHADOW MAPS (CSM) WITH SAFE onBeforeCompile CHAINING
  // ===========================================================================
  // Low-intensity hemisphere fill (0.15-0.20) so Poly Haven 2K PMREM IBL dominates ambient lighting
  const hemiLight = new THREE.HemisphereLight(initialTheme.hemiSky, initialTheme.hemiGround, initialTheme.hemiInt);
  scene.add(hemiLight);

  // Detached legacy sunLight reference (intensity 0, castShadow false, not added to scene)
  // kept solely for backwards API compatibility while CSM manages all directional sunlight cascades
  const sunLight = new THREE.DirectionalLight(initialTheme.sunCol, 0);
  sunLight.position.set(...initialTheme.sunPos);
  sunLight.castShadow = false;

  // Gentle nighttime player readability lights (prevents dark/muddy character face at night)
  const playerFillLight = new THREE.PointLight(0xffdfb8, 0, 7.5, 1.5);
  playerFillLight.castShadow = false;
  scene.add(playerFillLight);

  const moonRimLight = new THREE.DirectionalLight(0x8bbdff, 0);
  moonRimLight.castShadow = false;
  scene.add(moonRimLight);
  scene.add(moonRimLight.target);

  // Dynamic Electro Combat PointLight & dramatic purple tempest sky-dimming / lightning-flash state
  const electroCombatLight = new THREE.PointLight(0xd946ef, 0, 44, 1.35);
  electroCombatLight.castShadow = false;
  scene.add(electroCombatLight);

  // CSM state & non-destructive material chaining registry
  let csm = null;
  let csmGeneration = 0;
  let lastCsmFov = camera.fov;
  const trackedCsmMaterials = new Set();
  const originalCompileHooks = new WeakMap();
  const tmpSunDirNeg = new THREE.Vector3();
  const tmpSunColor = new THREE.Color();

  function syncCsmUniformHolder(holder) {
    if (!csm || !holder) return;
    // Mutate CSM_cascades.value IN-PLACE so even cached WebGLPrograms whose onBeforeCompile
    // does not re-run on High -> Low -> High toggles always upload exact csm.cascades Vector2 entries!
    csm.getExtendedBreaks(holder.CSM_cascades.value);
    holder.cameraNear.value = camera.near;
    holder.shadowFar.value = Math.min(camera.far, csm.maxFar);
  }

  function syncAllCsmUniformHolders() {
    if (!csm) return;
    for (const mat of trackedCsmMaterials) {
      const holder = mat && mat.userData && mat.userData.__csmUniforms;
      if (holder) syncCsmUniformHolder(holder);
    }
  }

  function updateCsmFrustumsSafe() {
    if (!csm) return;
    csm.updateFrustums();
    syncAllCsmUniformHolders();
  }

  function isInsideTitleStage(obj) {
    let p = obj;
    while (p) {
      if (p.name === 'gothic_title_stage') return true;
      p = p.parent;
    }
    return false;
  }

  let sky = null;
  let skyOverlayMesh = null;
  let cloudDomeMesh = null;
  let cloudDomeUniforms = null;

  function applyCsmToMaterial(mat) {
    if (!csm || !isCsmEligibleMaterial(mat)) return;

    mat.userData = mat.userData || {};

    // Chain unified height + distance aerial perspective fog ONCE before capturing CSM origCompile,
    // skipping sky/cloud/title-stage/fog:false materials so CSM & HeightFog live in ONE idempotent chain!
    if (
      !mat.userData.__csmHookInstalled &&
      !mat.userData.__hasHeightFog &&
      mat.fog !== false &&
      mat.userData.__skipHeightFog !== true
    ) {
      injectHeightDistanceFog(mat, GLOBAL_ATMO_UNIFORMS);
    }

    // Create ONE persistent per-material uniform holder & install chained hooks ONCE per material
    let holder = mat.userData.__csmUniforms;
    if (!holder) {
      holder = {
        CSM_cascades: { value: [] },
        cameraNear: { value: camera.near },
        shadowFar: { value: Math.min(camera.far, csm.maxFar) }
      };
      mat.userData.__csmUniforms = holder;
    }

    if (!originalCompileHooks.has(mat)) {
      const hasCustomCompile =
        typeof mat.onBeforeCompile === 'function' &&
        mat.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile &&
        !mat.onBeforeCompile.__isCsmChainedWrapper;
      const hasCustomCacheKey =
        typeof mat.customProgramCacheKey === 'function' &&
        mat.customProgramCacheKey !== THREE.Material.prototype.customProgramCacheKey &&
        !mat.customProgramCacheKey.__isCsmChainedCacheKey;

      originalCompileHooks.set(mat, {
        origOnBeforeCompile: hasCustomCompile ? mat.onBeforeCompile : null,
        origCacheKey: hasCustomCacheKey ? mat.customProgramCacheKey : null
      });
    }

    if (!mat.userData.__csmHookInstalled) {
      const saved = originalCompileHooks.get(mat);
      const origCompile = saved ? saved.origOnBeforeCompile : null;
      const origCacheKey = saved ? saved.origCacheKey : null;

      const chainedCompile = function (shader, rendererArg) {
        if (origCompile) {
          origCompile.call(this, shader, rendererArg);
        }
        syncCsmUniformHolder(holder);
        shader.uniforms.CSM_cascades = holder.CSM_cascades;
        shader.uniforms.cameraNear = holder.cameraNear;
        shader.uniforms.shadowFar = holder.shadowFar;
        if (csm) {
          csm.shaders.set(this, shader);
        }
      };
      chainedCompile.__isCsmChainedWrapper = true;
      mat.onBeforeCompile = chainedCompile;

      const chainedCacheKey = function () {
        const base = origCacheKey ? origCacheKey.call(this) : '';
        const tag = `csm${csm ? csm.cascades : 3}`;
        return base ? `${base}|${tag}` : tag;
      };
      chainedCacheKey.__isCsmChainedCacheKey = true;
      mat.customProgramCacheKey = chainedCacheKey;

      mat.userData.__csmHookInstalled = true;
    }

    if (mat.userData.__csmGeneration === csmGeneration) {
      syncCsmUniformHolder(holder);
      return;
    }

    mat.defines = mat.defines || {};
    mat.defines.USE_CSM = 1;
    mat.defines.CSM_CASCADES = csm.cascades;
    delete mat.defines.CSM_FADE;

    syncCsmUniformHolder(holder);
    if (!csm.shaders.has(mat)) {
      csm.shaders.set(mat, null);
    }

    mat.userData.__csmGeneration = csmGeneration;
    mat.needsUpdate = true;
    trackedCsmMaterials.add(mat);
  }

  function registerMaterial(mat) {
    if (!mat) return;
    if (Array.isArray(mat)) {
      for (let i = 0; i < mat.length; i++) {
        applyCsmToMaterial(mat[i]);
      }
      return;
    }
    applyCsmToMaterial(mat);
  }

  function syncSceneMaterials(root = scene) {
    if (!root || typeof root.traverse !== 'function') return;
    root.traverse(obj => {
      if (!obj.isMesh || !obj.material) return;
      const skipFog =
        obj === sky ||
        obj === skyOverlayMesh ||
        obj === cloudDomeMesh ||
        isInsideTitleStage(obj);
      if (skipFog) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (let i = 0; i < mats.length; i++) {
          if (mats[i]) {
            mats[i].userData = mats[i].userData || {};
            mats[i].userData.__skipHeightFog = true;
          }
        }
      }
      registerMaterial(obj.material);
    });
  }

  // Smooth 1.2s wall-clock time-of-day interpolation state (defined early so rebuildCSM can read sunPos/sunInt)
  const currentState = buildThemeState(initialTheme, 0);
  const fromState = buildThemeState(initialTheme, 0);
  const targetState = buildThemeState(initialTheme, 0);
  let fromTimeIndex = 0;
  let targetTimeIndex = 0;
  let transitionProgress = 1.0;
  let transitionStartMs = performance.now();
  const transitionDurationMs = 1200;
  const tempSunDir = new THREE.Vector3();

  function rebuildCSM(preset) {
    if (csm) {
      for (let i = 0; i < csm.lights.length; i++) {
        const l = csm.lights[i];
        if (l.shadow && l.shadow.map) {
          l.shadow.map.dispose();
          l.shadow.map = null;
        }
      }
      csm.remove();
      // Never call csm.dispose() directly: Three.js CSM.dispose() runs `delete material.onBeforeCompile`,
      // which would strip custom shaders from world-shaders.js / notre-dame-shaders.js / character.js!
      csm.shaders.clear();
      csm = null;
    }

    csmGeneration += 1;
    tmpSunDirNeg.copy(currentState.sunPos).negate().normalize();
    csm = new CSM({
      camera,
      parent: scene,
      cascades: preset.csmCascades,
      maxFar: preset.csmMaxFar,
      mode: 'practical',
      shadowMapSize: preset.csmShadowMapSize,
      shadowBias: preset.csmShadowBias,
      lightDirection: tmpSunDirNeg.clone(),
      lightIntensity: currentState.sunInt,
      lightNear: 1,
      lightFar: preset.id === 'high' ? 260 : 200,
      lightMargin: preset.id === 'high' ? 60 : 55
    });
    // Keep cascade fade off: avoids pow(0.0, 2.0) NaN edge cases & keeps single-tap shadow lookup fast
    csm.fade = false;

    for (let i = 0; i < csm.lights.length; i++) {
      const l = csm.lights[i];
      l.color.copy(currentState.sunCol);
      l.intensity = currentState.sunInt;
      l.shadow.bias = preset.csmShadowBias;
      l.shadow.normalBias = preset.csmShadowNormalBias;
    }
    lastCsmFov = camera.fov;

    for (const mat of trackedCsmMaterials) {
      applyCsmToMaterial(mat);
    }
    syncSceneMaterials(scene);
    updateCsmFrustumsSafe();
  }

  rebuildCSM(activeQualityPreset);

  // ===========================================================================
  // 3. 3-TIME-OF-DAY POLY HAVEN 2K IBL + SMOOTH 512x256 PMREM CROSSFADE
  // ===========================================================================
  const pmremGenerator = new THREE.PMREMGenerator(renderer);
  pmremGenerator.compileEquirectangularShader();

  const iblSlots = new Array((HDRI_ASSETS && HDRI_ASSETS.length) || 3).fill(null);
  let iblLoadedCount = 0;
  let iblFadeIn = 0;
  let blendPmremRT = null;
  let needsIblSnap = false;
  let lastIblBlendMs = 0;
  const IBL_BLEND_INTERVAL_MS = 55; // ~18 Hz during active 1.2s transition only

  // Reusable 512x256 equirectangular offscreen mix pipeline (zero per-frame allocations)
  const iblMixCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const iblMixScene = new THREE.Scene();
  const iblMixMaterial = new THREE.ShaderMaterial({
    vertexShader: IBL_QUAD_VERTEX_SHADER,
    fragmentShader: IBL_QUAD_MIX_FRAGMENT_SHADER,
    uniforms: {
      uTexA: { value: null },
      uTexB: { value: null },
      uMix: { value: 0.0 },
      uSoftKnee: { value: IBL_SOFT_KNEE },
      uMaxRadiance: { value: IBL_MAX_RADIANCE }
    },
    depthTest: false,
    depthWrite: false,
    toneMapped: false
  });
  const iblMixQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), iblMixMaterial);
  iblMixQuad.frustumCulled = false;
  iblMixScene.add(iblMixQuad);

  const blendEquirectRT = new THREE.WebGLRenderTarget(512, 256, {
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    generateMipmaps: false,
    depthBuffer: false,
    stencilBuffer: false
  });
  blendEquirectRT.texture.mapping = THREE.EquirectangularReflectionMapping;
  blendEquirectRT.texture.colorSpace = THREE.LinearSRGBColorSpace;

  function renderEquirectToTarget(texA, texB, mixFactor, dstRT) {
    const prevRT = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const prevToneMapping = renderer.toneMapping;

    iblMixMaterial.uniforms.uTexA.value = texA;
    iblMixMaterial.uniforms.uTexB.value = texB;
    iblMixMaterial.uniforms.uMix.value = mixFactor;

    renderer.toneMapping = THREE.NoToneMapping;
    renderer.autoClear = false;
    renderer.setRenderTarget(dstRT);
    renderer.render(iblMixScene, iblMixCamera);

    renderer.setRenderTarget(prevRT);
    renderer.autoClear = prevAutoClear;
    renderer.toneMapping = prevToneMapping;
  }

  function applyStaticIblSlot(slot) {
    if (!slot || !slot.pmremRT) return;
    scene.environment = slot.pmremRT.texture;
    if (scene.environmentRotation) {
      scene.environmentRotation.set(0, slot.rotationY, 0);
    }
    if (blendPmremRT) {
      blendPmremRT.dispose();
      blendPmremRT = null;
    }
    needsIblSnap = false;
  }

  function updateIblCrossfade(t, nowMs) {
    const fromSlot = iblSlots[fromTimeIndex];
    const targetSlot = iblSlots[targetTimeIndex];
    if (!fromSlot || !targetSlot || fromTimeIndex === targetTimeIndex) {
      if (targetSlot && scene.environment !== targetSlot.pmremRT.texture) {
        applyStaticIblSlot(targetSlot);
      }
      return;
    }
    if (nowMs - lastIblBlendMs < IBL_BLEND_INTERVAL_MS) return;
    lastIblBlendMs = nowMs;

    renderEquirectToTarget(
      fromSlot.smallEquirectRT.texture,
      targetSlot.smallEquirectRT.texture,
      t,
      blendEquirectRT
    );
    const nextBlend = pmremGenerator.fromEquirectangular(blendEquirectRT.texture);
    const oldBlend = blendPmremRT;
    blendPmremRT = nextBlend;
    scene.environment = nextBlend.texture;
    if (scene.environmentRotation) {
      scene.environmentRotation.set(0, lerpNum(fromSlot.rotationY, targetSlot.rotationY, t), 0);
    }
    if (oldBlend) oldBlend.dispose();
    needsIblSnap = true;
  }

  // Asynchronously stream, soft-knee sanitize, and pre-bake all 3 Poly Haven 2K HDRIs
  // Decode in 32-bit FloatType on WebGL2 so 72,558-radiance sun discs NEVER overflow HalfFloat (65,504 -> +Inf)!
  const rgbeLoader = new RGBELoader();
  const useFloatHdrDecode = !!renderer.capabilities.isWebGL2;
  rgbeLoader.setDataType(useFloatHdrDecode ? THREE.FloatType : THREE.HalfFloatType);

  if (Array.isArray(HDRI_ASSETS)) {
    HDRI_ASSETS.forEach((entry, idx) => {
      if (!entry || !entry.url) return;
      rgbeLoader.load(
        entry.url,
        hdrTex => {
          // 1. CPU-side soft-knee radiance compression (knee=4.5, cap=12.0) + NaN/Inf kill BEFORE HalfFloat upload
          sanitizeHdrFloatData(hdrTex, IBL_SOFT_KNEE, IBL_MAX_RADIANCE);

          hdrTex.mapping = THREE.EquirectangularReflectionMapping;
          // Use NearestFilter on FloatType source so WebGL2 never requires OES_texture_float_linear
          hdrTex.minFilter = useFloatHdrDecode ? THREE.NearestFilter : THREE.LinearFilter;
          hdrTex.magFilter = useFloatHdrDecode ? THREE.NearestFilter : THREE.LinearFilter;
          hdrTex.generateMipmaps = false;
          hdrTex.needsUpdate = true;

          // 2. Render into a sanitized 2K HalfFloat LinearFilter RT so PMREM gets crisp, Inf-free 2K reflections
          const hdrW = Math.min(2048, (hdrTex.image && hdrTex.image.width) || 2048);
          const hdrH = Math.min(1024, (hdrTex.image && hdrTex.image.height) || 1024);
          const sanitized2kRT = new THREE.WebGLRenderTarget(hdrW, hdrH, {
            type: THREE.HalfFloatType,
            minFilter: THREE.LinearFilter,
            magFilter: THREE.LinearFilter,
            generateMipmaps: false,
            depthBuffer: false,
            stencilBuffer: false
          });
          sanitized2kRT.texture.mapping = THREE.EquirectangularReflectionMapping;
          sanitized2kRT.texture.colorSpace = THREE.LinearSRGBColorSpace;
          renderEquirectToTarget(hdrTex, hdrTex, 0.0, sanitized2kRT);

          // Pre-bake full-res sanitized 2K PMREM cubeUV map for crisp reflections at rest
          const pmremRT = pmremGenerator.fromEquirectangular(sanitized2kRT.texture);

          // 3. Downsample once from sanitized 2K RT into 512x256 HalfFloat for fast smooth crossfade, then free 2K temps
          const smallEquirectRT = new THREE.WebGLRenderTarget(512, 256, {
            type: THREE.HalfFloatType,
            minFilter: THREE.LinearFilter,
            magFilter: THREE.LinearFilter,
            generateMipmaps: false,
            depthBuffer: false,
            stencilBuffer: false
          });
          smallEquirectRT.texture.mapping = THREE.EquirectangularReflectionMapping;
          smallEquirectRT.texture.colorSpace = THREE.LinearSRGBColorSpace;
          renderEquirectToTarget(sanitized2kRT.texture, sanitized2kRT.texture, 0.0, smallEquirectRT);

          sanitized2kRT.dispose();
          hdrTex.dispose();

          const slot = {
            key: entry.key || `hdri_${idx}`,
            pmremRT,
            smallEquirectRT,
            rotationY: Number.isFinite(entry.rotationY) ? entry.rotationY : 0,
            envIntensity: Number.isFinite(entry.envIntensity) ? entry.envIntensity : 0.58
          };
          iblSlots[idx] = slot;
          iblLoadedCount += 1;

          if (idx === targetTimeIndex && transitionProgress >= 1.0) {
            applyStaticIblSlot(slot);
          } else if (!scene.environment) {
            applyStaticIblSlot(slot);
          }
        },
        undefined,
        err => {
          console.warn(`[renderer] Failed to load HDRI "${entry.url}"; falling back cleanly:`, err?.message || err);
        }
      );
    });
  }

  // ===========================================================================
  // 4. COMBAT & GOTHIC TITLE SCREEN ATMOSPHERE CONTROLLERS
  // ===========================================================================
  const combatAtmo = {
    dimTarget: 0,
    dimCurrent: 0,
    beamLightTarget: 0,
    beamLightPos: new THREE.Vector3(),
    flashTimer: 0,
    flashDuration: 0.24,
    flashStrength: 0,
    flashPos: new THREE.Vector3(),
    dimTopColor: new THREE.Color(0x0b031a),
    dimMidColor: new THREE.Color(0x200840),
    dimHorColor: new THREE.Color(0x3a1163),
    dimFogColor: new THREE.Color(0x210a3b),
    dimCloudTop: new THREE.Color(0x3a1869),
    dimCloudBot: new THREE.Color(0x16062c),
    flashSkyColor: new THREE.Color(0xf5d0fe),
    tmpTop: new THREE.Color(),
    tmpMid: new THREE.Color(),
    tmpHor: new THREE.Color(),
    tmpFog: new THREE.Color(),
    tmpCloudTop: new THREE.Color(),
    tmpCloudBot: new THREE.Color()
  };

  // Haute-couture Gothic Title Screen obsidian x silver-violet chiaroscuro atmosphere overlay
  // Smoothly blends over active time-of-day state; weight === 0 restores exact gameplay lighting.
  const titleAtmo = {
    weight: 0,
    enterMix: 0,
    fogColor: new THREE.Color(0x06060d),
    fogDensity: 0.0175,
    skyTop: new THREE.Color(0x030308),
    skyMid: new THREE.Color(0x070611),
    skyHor: new THREE.Color(0x0d0b1a),
    hemiSky: new THREE.Color(0x3e3a5c),
    hemiGround: new THREE.Color(0x0b0a14),
    sunCol: new THREE.Color(0xc8beea),
    rimCol: new THREE.Color(0xdcd0ff),
    windowDarkColor: new THREE.Color(0x1f1d2e),
    windowSilverEmissive: new THREE.Color(0x6e6a8e),
    tmpRimCol: new THREE.Color(),
    worldCache: new WeakMap()
  };

  function getOrBuildTitleWorldCache(worldRefs) {
    const root = worldRefs && worldRefs.root;
    if (!root) return null;
    let cache = titleAtmo.worldCache.get(root);
    if (cache) return cache;

    const pointsEntries = [];
    const godRayEntries = [];
    const glassMatSet = new Set();
    const glassEntries = [];
    const waypointEntries = [];

    root.traverse(obj => {
      if (obj.isPoints) {
        pointsEntries.push({
          obj,
          origVisible: obj.visible,
          origOpacity: obj.material && typeof obj.material.opacity === 'number' ? obj.material.opacity : 1.0
        });
        return;
      }
      if (!obj.isMesh || !obj.material) return;

      // Original Notre-Dame chromatic Tyndall god-ray cones (west/north/south rose shafts)
      const mat = obj.material;
      if (
        mat.isShaderMaterial &&
        mat.blending === THREE.AdditiveBlending &&
        mat.uniforms &&
        mat.uniforms.uOpacity &&
        mat.uniforms.uColor &&
        obj.geometry &&
        obj.geometry.type === 'CylinderGeometry'
      ) {
        godRayEntries.push({
          obj,
          uniforms: mat.uniforms,
          origVisible: obj.visible
        });
        return;
      }

      // Stained-glass lancets/rose panels (emissiveMap) & glowing DoubleSide clerestory arcade glass
      const mats = Array.isArray(mat) ? mat : [mat];
      for (const m of mats) {
        if (!m || !m.isMeshStandardMaterial || glassMatSet.has(m)) continue;
        const isStainedGlass = !!m.emissiveMap;
        const isClerestoryGlow = !m.emissiveMap && m.side === THREE.DoubleSide && m.emissiveIntensity >= 0.5;
        if (isStainedGlass || isClerestoryGlow) {
          glassMatSet.add(m);
          glassEntries.push({
            mat: m,
            origColor: m.color.clone(),
            origEmissive: m.emissive.clone(),
            origEmissiveIntensity: m.emissiveIntensity
          });
        }
      }
    });

    if (Array.isArray(worldRefs.waypointMeshes)) {
      for (const wm of worldRefs.waypointMeshes) {
        if (wm && wm.group) {
          waypointEntries.push({ group: wm.group, origVisible: wm.group.visible });
        }
      }
    }

    cache = {
      pointsEntries,
      godRayEntries,
      glassEntries,
      waypointEntries,
      applied: false
    };
    titleAtmo.worldCache.set(root, cache);
    return cache;
  }

  function syncTitleWorldSuppression(worldRefs, tw) {
    const cache = getOrBuildTitleWorldCache(worldRefs);
    if (!cache) return;

    if (tw > 0.0001) {
      cache.applied = true;
      const keep = 1.0 - tw;

      for (let i = 0; i < cache.pointsEntries.length; i++) {
        const pe = cache.pointsEntries[i];
        pe.obj.visible = pe.origVisible && tw < 0.90;
        if (pe.obj.material && typeof pe.obj.material.opacity === 'number') {
          pe.obj.material.opacity = pe.origOpacity * keep;
        }
      }

      for (let i = 0; i < cache.godRayEntries.length; i++) {
        const ge = cache.godRayEntries[i];
        ge.obj.visible = ge.origVisible && tw < 0.94;
        ge.uniforms.uOpacity.value *= keep * keep;
      }

      for (let i = 0; i < cache.glassEntries.length; i++) {
        const gl = cache.glassEntries[i];
        gl.mat.color.copy(gl.origColor).lerp(titleAtmo.windowDarkColor, tw * 0.88);
        gl.mat.emissive.copy(gl.origEmissive).lerp(titleAtmo.windowSilverEmissive, tw * 0.90);
        gl.mat.emissiveIntensity = lerpNum(gl.origEmissiveIntensity, 0.07, tw);
      }

      for (let i = 0; i < cache.waypointEntries.length; i++) {
        const wp = cache.waypointEntries[i];
        wp.group.visible = wp.origVisible && tw < 0.35;
      }
    } else if (cache.applied) {
      cache.applied = false;

      for (let i = 0; i < cache.pointsEntries.length; i++) {
        const pe = cache.pointsEntries[i];
        pe.obj.visible = pe.origVisible;
        if (pe.obj.material && typeof pe.obj.material.opacity === 'number') {
          pe.obj.material.opacity = pe.origOpacity;
        }
      }

      for (let i = 0; i < cache.godRayEntries.length; i++) {
        const ge = cache.godRayEntries[i];
        ge.obj.visible = ge.origVisible;
      }

      for (let i = 0; i < cache.glassEntries.length; i++) {
        const gl = cache.glassEntries[i];
        gl.mat.color.copy(gl.origColor);
        gl.mat.emissive.copy(gl.origEmissive);
        gl.mat.emissiveIntensity = gl.origEmissiveIntensity;
      }

      for (let i = 0; i < cache.waypointEntries.length; i++) {
        const wp = cache.waypointEntries[i];
        wp.group.visible = wp.origVisible;
      }
    }
  }

  function setTitleAtmosphere(weight, enterMix = 0) {
    const w = Number.isFinite(weight) ? weight : 0;
    const em = Number.isFinite(enterMix) ? enterMix : 0;
    titleAtmo.weight = Math.max(0, Math.min(1, w));
    titleAtmo.enterMix = Math.max(0, Math.min(1, em));
  }

  function setCombatAtmosphere({ dimTarget = 0, beamLightIntensity = 0, beamLightPos = null } = {}) {
    combatAtmo.dimTarget = Math.max(0, Math.min(0.92, dimTarget));
    combatAtmo.beamLightTarget = Math.max(0, beamLightIntensity);
    if (beamLightPos) combatAtmo.beamLightPos.copy(beamLightPos);
  }

  function triggerLightningFlash(worldPos, strength = 1.0) {
    combatAtmo.flashDuration = 0.26;
    combatAtmo.flashTimer = combatAtmo.flashDuration;
    combatAtmo.flashStrength = Math.max(combatAtmo.flashStrength, Math.min(1.5, strength));
    if (worldPos) {
      combatAtmo.flashPos.copy(worldPos);
      combatAtmo.flashPos.y += 2.2;
    }
  }

  // ===========================================================================
  // 4B. PHYSICAL SKY.JS + HUMID NIGHT/STORM/TITLE EXTINCTION DOME + DRIFTING NOISE CLOUDS
  // ===========================================================================
  // Layer 1: Three.js Physical Preetham Sky (rendered pure during Golden Hour & Afternoon)
  sky = new Sky();
  sky.name = 'PhysicalPreethamSky';
  sky.scale.setScalar(420);
  sky.frustumCulled = false;
  sky.renderOrder = -10;
  if (sky.material) {
    sky.material.depthWrite = false;
    sky.material.fog = false;
    sky.material.userData = sky.material.userData || {};
    sky.material.userData.__skipHeightFog = true;
    const initSkyU = sky.material.uniforms;
    initSkyU.turbidity.value = currentState.skyTurbidity;
    initSkyU.rayleigh.value = currentState.skyRayleigh;
    initSkyU.mieCoefficient.value = currentState.skyMieCoeff;
    initSkyU.mieDirectionalG.value = currentState.skyMieG;
    initSkyU.sunPosition.value.copy(currentState.sunPos).normalize();
    patchPhysicalSkyMaterial(sky.material, GLOBAL_ATMO_UNIFORMS);
  }
  scene.add(sky);

  // Layer 2: Humid Rainy Night / Burst Q Storm / Gothic Title Extinction Overlay Dome
  // Opacity === 0 on pure Golden Hour & Afternoon so Sky.js renders completely untouched.
  const skyOverlayUniforms = {
    uTopColor: { value: new THREE.Color(initialTheme.skyTop) },
    uMidColor: { value: new THREE.Color(initialTheme.skyMid) },
    uHorizonColor: { value: new THREE.Color(initialTheme.nightHorizonCol ?? 0x261d1c) },
    uOverlayOpacity: { value: currentState.skyNightMix },
    uStarOpacity: { value: currentState.starOpacity },
    uSodiumBounce: { value: 0.0 },
    uTime: { value: 0.0 }
  };

  const skyOverlayMat = new THREE.ShaderMaterial({
    vertexShader: SKY_OVERLAY_VERTEX_SHADER,
    fragmentShader: SKY_OVERLAY_FRAGMENT_SHADER,
    uniforms: skyOverlayUniforms,
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
    fog: false
  });
  skyOverlayMat.userData = { __skipHeightFog: true };
  skyOverlayMesh = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 24), skyOverlayMat);
  skyOverlayMesh.name = 'SkyExtinctionOverlayDome';
  skyOverlayMesh.scale.setScalar(400);
  skyOverlayMesh.frustumCulled = false;
  skyOverlayMesh.renderOrder = -2;
  skyOverlayMesh.visible = currentState.skyNightMix > 0.001;
  scene.add(skyOverlayMesh);

  // Layer 3: Drifting Procedural FBM Noise Cloud Layer (5 octaves High / 3 Low, fades to 0 in Title Screen)
  const noiseCloudCreated = createNoiseCloudDomeMaterial();
  const cloudDomeMat = noiseCloudCreated.mat;
  cloudDomeUniforms = noiseCloudCreated.uniforms;
  cloudDomeUniforms.uCloudOctaves.value = activeQualityPreset.cloudOctaves ?? (activeQualityTier === 'low' ? 3 : 5);
  cloudDomeMesh = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 24), cloudDomeMat);
  cloudDomeMesh.name = 'ProceduralNoiseCloudDome';
  cloudDomeMesh.scale.setScalar(380);
  cloudDomeMesh.frustumCulled = false;
  cloudDomeMesh.renderOrder = -1;
  scene.add(cloudDomeMesh);

  function syncGlobalAtmoUniformsNow(dim = 0, tw = titleAtmo.weight) {
    tempSunDir.copy(currentState.sunPos).normalize();
    GLOBAL_ATMO_UNIFORMS.uSkyExposure.value = currentState.skyExposure;
    GLOBAL_ATMO_UNIFORMS.uSkyWarmth.value = currentState.skyWarmth;
    computeSkyHorizonColors({
      sunDir: tempSunDir,
      turbidity: currentState.skyTurbidity,
      rayleigh: currentState.skyRayleigh,
      mieCoeff: currentState.skyMieCoeff,
      mieG: currentState.skyMieG,
      skyExposure: currentState.skyExposure,
      skyWarmth: currentState.skyWarmth,
      nightMix: currentState.skyNightMix,
      nightHorizonColor: currentState.nightHorizonCol,
      stormDim: dim,
      outHorizon: GLOBAL_ATMO_UNIFORMS.uFogHorizonColor.value,
      outSunHorizon: GLOBAL_ATMO_UNIFORMS.uFogSunColor.value
    });
    const baseFogDensity = currentState.fogDistDensity * (1 + dim * 0.35);
    GLOBAL_ATMO_UNIFORMS.uFogSunDir.value.copy(tempSunDir);
    GLOBAL_ATMO_UNIFORMS.uFogDistDensity.value = baseFogDensity;
    GLOBAL_ATMO_UNIFORMS.uFogHeightFalloff.value = currentState.fogHeightFalloff;
    GLOBAL_ATMO_UNIFORMS.uFogBaseHeight.value = currentState.fogBaseHeight;
    GLOBAL_ATMO_UNIFORMS.uFogMaxOpacity.value = currentState.fogMaxOpacity;
    GLOBAL_ATMO_UNIFORMS.uFogWarmth.value = currentState.fogWarmth * Math.max(0.0, 1.0 - dim * 0.65);
    GLOBAL_ATMO_UNIFORMS.uFogTitleMix.value = tw;
    GLOBAL_ATMO_UNIFORMS.uFogTitleColor.value.copy(titleAtmo.fogColor);
    GLOBAL_ATMO_UNIFORMS.uFogTitleDensity.value = titleAtmo.fogDensity;
    GLOBAL_ATMO_UNIFORMS.uWetness.value = tw > 0.0001 ? currentState.wetness * (1.0 - tw) : currentState.wetness;
    return baseFogDensity;
  }

  // Seed GLOBAL_ATMO_UNIFORMS immediately from initial Golden Hour Preetham horizon so frame 0 matches Sky.js
  const initFogDensity = syncGlobalAtmoUniformsNow(0.0, 0.0);
  scene.fog.color.copy(GLOBAL_ATMO_UNIFORMS.uFogHorizonColor.value);
  scene.fog.density = initFogDensity;

  // Exclude Sky.js, extinction overlay, noise clouds, Reflector, additive god-rays, and non-depthWrite shaders
  // from GTAO G-buffer so sky/clouds NEVER pollute architectural ambient occlusion!
  gtaoPass.overrideVisibility = function () {
    const cache = this._visibilityCache;
    cache.clear();
    this.scene.traverse(obj => {
      cache.set(obj, obj.visible);
      if (!obj.visible) return;
      if (obj.isPoints || obj.isLine || obj.isSprite) {
        obj.visible = false;
        return;
      }
      if (
        obj === sky ||
        obj === skyOverlayMesh ||
        obj === cloudDomeMesh ||
        obj.name === 'title_nave_reflector' ||
        obj.name === 'paris_outer_urban_apron' ||
        (obj.name && /horizon|impostor/i.test(obj.name))
      ) {
        obj.visible = false;
        return;
      }
      if (obj.isMesh && obj.material) {
        const m = Array.isArray(obj.material) ? obj.material[0] : obj.material;
        if (
          m &&
          (m.blending === THREE.AdditiveBlending ||
            m.depthWrite === false ||
            (m.isShaderMaterial && m.transparent))
        ) {
          obj.visible = false;
        }
      }
    });
  };

  function resolveTimeIndex(indexOrKey) {
    if (typeof indexOrKey === 'string') {
      const key = indexOrKey.trim().toLowerCase();
      if (key === 'golden_hour' || key === 'sunset' || key === '黄金时刻') return 0;
      if (key === 'afternoon' || key === '薄云午后') return 1;
      if (key === 'rainy_night' || key === 'night' || key === '雨后夜') return 2;
      const found = TIME_THEMES.findIndex(th => th.id === key);
      if (found >= 0) return found;
      const parsed = Number(key);
      if (Number.isFinite(parsed)) {
        return ((Math.trunc(parsed) % TIME_THEMES.length) + TIME_THEMES.length) % TIME_THEMES.length;
      }
      return 0;
    }
    const num = Number.isFinite(indexOrKey) ? Math.trunc(indexOrKey) : 0;
    return ((num % TIME_THEMES.length) + TIME_THEMES.length) % TIME_THEMES.length;
  }

  function setTimeMode(index, immediate = false) {
    const normIdx = resolveTimeIndex(index);
    const theme = TIME_THEMES[normIdx];
    const next = buildThemeState(theme, normIdx);
    if (immediate || (normIdx === targetTimeIndex && transitionProgress >= 1.0)) {
      copyThemeState(currentState, next);
      copyThemeState(fromState, next);
      copyThemeState(targetState, next);
      fromTimeIndex = normIdx;
      targetTimeIndex = normIdx;
      transitionProgress = 1.0;
      const slot = iblSlots[normIdx];
      if (slot) applyStaticIblSlot(slot);
      syncGlobalAtmoUniformsNow(combatAtmo.dimCurrent, titleAtmo.weight);
      if (cloudDomeUniforms) {
        cloudDomeUniforms.uCloudCoverage.value = currentState.cloudCoverage;
        cloudDomeUniforms.uCloudDensity.value = currentState.cloudDensity;
        cloudDomeUniforms.uCloudSpeed.value = currentState.cloudSpeed;
        cloudDomeUniforms.uNightMix.value = currentState.skyNightMix;
      }
    } else {
      advanceTransitionToWallClock(performance.now(), false);
      copyThemeState(fromState, currentState);
      copyThemeState(targetState, next);
      fromTimeIndex = targetTimeIndex;
      targetTimeIndex = normIdx;
      transitionProgress = 0.0;
      transitionStartMs = performance.now();
      lastIblBlendMs = 0;
      needsIblSnap = true;
    }
    if (hooks.onTimeThemeApplied) {
      hooks.onTimeThemeApplied(normIdx, theme);
    }
    return normIdx;
  }

  // ===========================================================================
  // 5. QUALITY TIER RUNTIME SWITCHING & TELEMETRY
  // ===========================================================================
  const fpsTimestamps = [];
  let rollingFps = 60;
  let lastFrameDrawCalls = 0;
  let lastFrameTriangles = 0;

  function resetPerfWindow() {
    fpsTimestamps.length = 0;
  }

  function applyQualityPreset(tier) {
    const resolved = tier === 'low' ? 'low' : 'high';
    const nextPreset = getQualityPresetSafe(resolved);
    const tierChanged = resolved !== activeQualityTier;

    activeQualityTier = resolved;
    activeQualityPreset = nextPreset;

    const w = window.innerWidth;
    const h = window.innerHeight;
    const pr = Math.min(window.devicePixelRatio || 1, activeQualityPreset.maxPixelRatio);
    renderer.setPixelRatio(pr);
    renderer.setSize(w, h);
    composer.setPixelRatio(pr);
    composer.setSize(w, h);

    gtaoPass.enabled = !!activeQualityPreset.gtao && titleAtmo.weight <= 0.05;
    smaaPass.enabled = !!activeQualityPreset.smaa;
    if (cloudDomeUniforms) {
      cloudDomeUniforms.uCloudOctaves.value = activeQualityPreset.cloudOctaves ?? (resolved === 'low' ? 3 : 5);
    }

    if (tierChanged || !csm || csm.cascades !== activeQualityPreset.csmCascades) {
      rebuildCSM(activeQualityPreset);
    }

    resetPerfWindow();

    if (typeof hooks.onQualityTierChange === 'function') {
      hooks.onQualityTierChange(activeQualityTier, activeQualityPreset);
    }
    return activeQualityTier;
  }

  function setQualityTier(tier) {
    const resolved = tier === 'auto' ? recommendedTier : (tier === 'low' ? 'low' : 'high');
    return applyQualityPreset(resolved);
  }

  function getQualityTier() {
    return activeQualityTier;
  }

  function getQualityInfo() {
    return {
      tier: activeQualityTier,
      recommendedTier,
      detectedGpu,
      preset: activeQualityPreset
    };
  }

  function getPerfStats() {
    return {
      fps: Math.round(rollingFps * 10) / 10,
      drawCalls: lastFrameDrawCalls,
      triangles: lastFrameTriangles,
      qualityTier: activeQualityTier,
      recommendedTier,
      detectedGpu,
      toneMapping: toneMappingMode,
      iblLoadedCount,
      iblTotalCount: (HDRI_ASSETS && HDRI_ASSETS.length) || 0,
      csmCascades: csm ? csm.cascades : 0,
      gtaoActive: !!gtaoPass.enabled,
      smaaActive: !!smaaPass.enabled
    };
  }

  function getGlobalAtmoUniforms() {
    return GLOBAL_ATMO_UNIFORMS;
  }

  function getAtmoState() {
    // Advance wall-clock transition cleanly even if rAF was briefly throttled before a debug telemetry read
    if (transitionProgress < 1.0) {
      advanceTransitionToWallClock(performance.now(), false);
    }
    const theme = TIME_THEMES[targetTimeIndex] || TIME_THEMES[0];
    const sx = currentState.sunPos.x;
    const sy = currentState.sunPos.y;
    const sz = currentState.sunPos.z;
    const horizDist = Math.hypot(sx, sz);
    const sunElevationDeg = Math.round(((Math.atan2(sy, Math.max(horizDist, 1e-5)) * 180) / Math.PI) * 100) / 100;
    const sunAzimuthDeg = Math.round(((Math.atan2(sx, sz) * 180) / Math.PI) * 100) / 100;
    const fogHorizonHex = `#${GLOBAL_ATMO_UNIFORMS.uFogHorizonColor.value.getHexString()}`;
    const fogSunHorizonHex = `#${GLOBAL_ATMO_UNIFORMS.uFogSunColor.value.getHexString()}`;
    return {
      timeIndex: targetTimeIndex,
      timeId: theme.id,
      timeLabel: theme.label,
      transitionProgress: Math.round(transitionProgress * 1000) / 1000,
      sunElevationDeg,
      sunAzimuthDeg,
      sunPos: [
        Math.round(sx * 100) / 100,
        Math.round(sy * 100) / 100,
        Math.round(sz * 100) / 100
      ],
      sunColorHex: `#${currentState.sunCol.getHexString()}`,
      sunIntensity: Math.round(currentState.sunInt * 100) / 100,
      envIntensity: Math.round(scene.environmentIntensity * 100) / 100,
      wetness: Math.round(GLOBAL_ATMO_UNIFORMS.uWetness.value * 1000) / 1000,
      fogHorizonHex,
      fogSunHorizonHex,
      sky: {
        turbidity: Math.round(currentState.skyTurbidity * 100) / 100,
        rayleigh: Math.round(currentState.skyRayleigh * 100) / 100,
        mieCoefficient: Math.round(currentState.skyMieCoeff * 10000) / 10000,
        mieDirectionalG: Math.round(currentState.skyMieG * 1000) / 1000,
        exposure: Math.round(currentState.skyExposure * 1000) / 1000,
        warmth: Math.round(currentState.skyWarmth * 1000) / 1000,
        nightMix: Math.round(currentState.skyNightMix * 1000) / 1000,
        starOpacity: Math.round(currentState.starOpacity * 1000) / 1000
      },
      fog: {
        horizonHex: fogHorizonHex,
        sunHorizonHex: fogSunHorizonHex,
        distDensity: Math.round(GLOBAL_ATMO_UNIFORMS.uFogDistDensity.value * 100000) / 100000,
        heightFalloff: Math.round(GLOBAL_ATMO_UNIFORMS.uFogHeightFalloff.value * 10000) / 10000,
        baseHeight: Math.round(GLOBAL_ATMO_UNIFORMS.uFogBaseHeight.value * 100) / 100,
        maxOpacity: Math.round(GLOBAL_ATMO_UNIFORMS.uFogMaxOpacity.value * 1000) / 1000,
        warmth: Math.round(GLOBAL_ATMO_UNIFORMS.uFogWarmth.value * 1000) / 1000,
        titleMix: Math.round(GLOBAL_ATMO_UNIFORMS.uFogTitleMix.value * 1000) / 1000
      },
      clouds: {
        coverage: Math.round(cloudDomeUniforms.uCloudCoverage.value * 1000) / 1000,
        density: Math.round(cloudDomeUniforms.uCloudDensity.value * 1000) / 1000,
        speed: Math.round(cloudDomeUniforms.uCloudSpeed.value * 10000) / 10000,
        octaves: cloudDomeUniforms.uCloudOctaves.value,
        opacity: Math.round(cloudDomeUniforms.uOpacity.value * 1000) / 1000
      },
      lampColorHex: `#${currentState.lampColor.getHexString()}`,
      lampIntensity: Math.round(currentState.lampIntensity * 100) / 100,
      titleAtmoWeight: Math.round(titleAtmo.weight * 1000) / 1000
    };
  }

  // ===========================================================================
  // 6. PER-FRAME ATMOSPHERE, SKY.JS, UNIFIED FOG, CLOUDS, CSM & IBL SYNC
  // ===========================================================================
  function applyAtmosphereToScene(worldRefs, playerPos, cameraPos, now, characterRef, dt = 0.016) {
    // Smooth fade-in once first PMREM HDRI finishes decoding so boot frames never flash dark
    if (iblLoadedCount > 0 && iblFadeIn < 1) {
      iblFadeIn = Math.min(1, iblFadeIn + dt * 3.0);
    }

    // Smoothly step combat sky-dimming (Burst Q charge/beam) and crisp lightning flash (Skill E thunderstrike)
    const dimRate = combatAtmo.dimTarget > combatAtmo.dimCurrent ? 7.5 : 4.2;
    combatAtmo.dimCurrent += (combatAtmo.dimTarget - combatAtmo.dimCurrent) * Math.min(1, dt * dimRate);
    if (combatAtmo.flashTimer > 0) {
      combatAtmo.flashTimer = Math.max(0, combatAtmo.flashTimer - dt);
      if (combatAtmo.flashTimer <= 0) combatAtmo.flashStrength = 0;
    }
    const flashFrac = combatAtmo.flashTimer > 0
      ? Math.pow(Math.max(combatAtmo.flashTimer / combatAtmo.flashDuration, 0.0001), 1.8) * combatAtmo.flashStrength
      : 0;
    const dim = combatAtmo.dimCurrent;
    const tw = titleAtmo.weight;
    const em = titleAtmo.enterMix;
    const enterGlow = em > 0.0001 && em < 0.9999 ? Math.sin(em * Math.PI) : 0;

    // 1. Physical Three.js Sky.js (synced every frame to normalized sunPos + Preetham scattering params)
    // 2. Horizon-sampled Unified Height Fog + Distance Aerial Perspective (pixel-matched to Sky.js!)
    const baseFogDensity = syncGlobalAtmoUniformsNow(dim, tw);
    const skyU = sky.material.uniforms;
    skyU.turbidity.value = currentState.skyTurbidity;
    skyU.rayleigh.value = currentState.skyRayleigh;
    skyU.mieCoefficient.value = currentState.skyMieCoeff;
    skyU.mieDirectionalG.value = currentState.skyMieG;
    skyU.sunPosition.value.copy(tempSunDir);
    sky.position.copy(cameraPos);

    // Sync scene.fog so any unpatched transparent/basic objects match the exact sky horizon seam (or obsidian title)
    combatAtmo.tmpFog.copy(GLOBAL_ATMO_UNIFORMS.uFogHorizonColor.value);
    if (tw > 0.0001) {
      combatAtmo.tmpFog.lerp(titleAtmo.fogColor, tw);
    }
    scene.fog.color.copy(combatAtmo.tmpFog);
    scene.fog.density = tw > 0.0001 ? lerpNum(baseFogDensity, titleAtmo.fogDensity, tw) : baseFogDensity;

    // 3. Humid Rainy Night / Burst Q Storm / Gothic Title Extinction Overlay Dome
    // When nightMix === 0, dim === 0, flashFrac === 0, tw === 0 -> opacity === 0 (pure Sky.js renders directly!)
    let overlayAlpha = Math.max(0.0, Math.min(1.0, currentState.skyNightMix));
    combatAtmo.tmpTop.copy(currentState.skyTop);
    combatAtmo.tmpMid.copy(currentState.skyMid);
    combatAtmo.tmpHor.copy(currentState.nightHorizonCol);
    let overlayStars = currentState.starOpacity;
    let sodiumBounce = currentState.skyNightMix;

    if (dim > 0.001) {
      const stormAlpha = Math.min(0.90, dim * 0.88);
      const stormBlend = Math.min(0.92, dim * 0.90);
      combatAtmo.tmpTop.lerp(combatAtmo.dimTopColor, stormBlend);
      combatAtmo.tmpMid.lerp(combatAtmo.dimMidColor, Math.min(0.88, dim * 0.84));
      combatAtmo.tmpHor.lerp(combatAtmo.dimFogColor, Math.min(0.76, dim * 0.70));
      overlayAlpha = 1.0 - (1.0 - overlayAlpha) * (1.0 - stormAlpha);
      overlayStars = Math.min(0.42, overlayStars + dim * 0.34);
      sodiumBounce *= Math.max(0.0, 1.0 - dim * 0.75);
    }
    if (flashFrac > 0.005) {
      combatAtmo.tmpTop.lerp(combatAtmo.flashSkyColor, Math.min(0.42, flashFrac * 0.30));
      combatAtmo.tmpMid.lerp(combatAtmo.flashSkyColor, Math.min(0.48, flashFrac * 0.34));
      combatAtmo.tmpHor.lerp(combatAtmo.flashSkyColor, Math.min(0.38, flashFrac * 0.26));
      overlayAlpha = Math.max(overlayAlpha, Math.min(0.32, flashFrac * 0.22));
    }
    if (tw > 0.0001) {
      combatAtmo.tmpTop.lerp(titleAtmo.skyTop, tw);
      combatAtmo.tmpMid.lerp(titleAtmo.skyMid, tw);
      combatAtmo.tmpHor.lerp(titleAtmo.skyHor, tw);
      overlayAlpha = lerpNum(overlayAlpha, 1.0, tw);
      overlayStars = lerpNum(overlayStars, 0.38, tw);
      sodiumBounce *= (1.0 - tw);
    }

    skyOverlayUniforms.uTopColor.value.copy(combatAtmo.tmpTop);
    skyOverlayUniforms.uMidColor.value.copy(combatAtmo.tmpMid);
    skyOverlayUniforms.uHorizonColor.value.copy(combatAtmo.tmpHor);
    skyOverlayUniforms.uOverlayOpacity.value = overlayAlpha;
    skyOverlayUniforms.uStarOpacity.value = overlayStars;
    skyOverlayUniforms.uSodiumBounce.value = sodiumBounce;
    skyOverlayUniforms.uTime.value = now;
    skyOverlayMesh.position.copy(cameraPos);
    skyOverlayMesh.visible = overlayAlpha > 0.001;
    sky.visible = overlayAlpha < 0.999;

    // 4. Drifting Procedural Noise Cloud Layer (5 octaves High / 3 Low; fades cleanly to 0 during Title Screen!)
    const cloudOpacity = Math.max(0.0, (1.0 - tw) * (1.0 - dim * 0.22));
    combatAtmo.tmpCloudTop.copy(currentState.cloudSunTint).lerp(combatAtmo.dimCloudTop, dim * 0.78);
    combatAtmo.tmpCloudBot.copy(currentState.cloudBaseCol).lerp(combatAtmo.dimCloudBot, dim * 0.82);
    if (flashFrac > 0.005) {
      combatAtmo.tmpCloudTop.lerp(combatAtmo.flashSkyColor, Math.min(0.45, flashFrac * 0.34));
    }
    cloudDomeUniforms.uTime.value = now;
    cloudDomeUniforms.uSunDir.value.copy(tempSunDir);
    cloudDomeUniforms.uCloudCoverage.value = currentState.cloudCoverage;
    cloudDomeUniforms.uCloudDensity.value = currentState.cloudDensity;
    cloudDomeUniforms.uCloudSpeed.value = currentState.cloudSpeed;
    cloudDomeUniforms.uCloudOctaves.value = activeQualityPreset.cloudOctaves ?? (activeQualityTier === 'low' ? 3 : 5);
    cloudDomeUniforms.uCloudSunTint.value.copy(combatAtmo.tmpCloudTop);
    cloudDomeUniforms.uCloudBaseCol.value.copy(combatAtmo.tmpCloudBot);
    cloudDomeUniforms.uNightMix.value = currentState.skyNightMix;
    cloudDomeUniforms.uOpacity.value = cloudOpacity;
    cloudDomeMesh.position.copy(cameraPos);
    cloudDomeMesh.visible = cloudOpacity > 0.002;

    // 5. ToneMapping Exposure, IBL, GTAO (with softer afternoon shadow presence), Bloom & SMAA
    const baseExposure = currentState.exposure * (1 - dim * 0.24) + flashFrac * 0.14;
    const titleExposure = 0.90 + enterGlow * 0.14;
    renderer.toneMappingExposure = tw > 0.0001 ? lerpNum(baseExposure, titleExposure, tw) : baseExposure;

    // PMREM IBL environmentIntensity (smoothly suppressed to ~0.14 during Gothic title screen!)
    const baseEnvInt = currentState.envIntensity * (1 - dim * 0.55) + flashFrac * 0.18;
    const targetEnvInt = tw > 0.0001 ? lerpNum(baseEnvInt, 0.14, tw) : baseEnvInt;
    scene.environmentIntensity = activeQualityPreset.iblEnabled ? targetEnvInt : 0;

    // GTAO enabled ONLY on High tier AND cleanly disabled during Gothic Title Screen Reflector!
    // Slightly gentler AO blend on partly-cloudy Afternoon (shadowSoftness -> 1.0) vs crisp Golden Hour (0.0)
    gtaoPass.enabled = !!activeQualityPreset.gtao && tw <= 0.05;
    gtaoPass.blendIntensity = lerpNum(1.0, 0.82, Math.max(0, Math.min(1, currentState.shadowSoftness)));
    smaaPass.enabled = !!activeQualityPreset.smaa;

    // Restrained photorealistic UnrealBloomPass (threshold >= 1.05 in gameplay, base strength 0.15 High / 0.13 Low)
    const presetBloomStrength = activeQualityPreset.bloomStrength;
    const presetBloomRadius = activeQualityPreset.bloomRadius;
    const presetBloomThreshold = activeQualityPreset.bloomThreshold;
    const gameplayBloom = presetBloomStrength + dim * 0.08 + Math.min(0.12, flashFrac * 0.12);
    const titleBloom = 0.25 + enterGlow * 0.10;
    const rawBloom = tw > 0.0001 ? lerpNum(gameplayBloom, titleBloom, tw) : gameplayBloom;

    bloomPass.enabled = bloomConfig.enabled && bloomConfig.intensityScale > 0.01;
    bloomPass.strength = bloomPass.enabled ? rawBloom * bloomConfig.intensityScale : 0;
    bloomPass.radius = tw > 0.0001 ? lerpNum(presetBloomRadius, 0.48, tw) : presetBloomRadius;
    bloomPass.threshold = tw > 0.0001 ? lerpNum(presetBloomThreshold, 0.94, tw) : presetBloomThreshold;

    // 6. Main directional sunlight via CSM cascades (sharp raking 3500K at Golden Hour, softer diffuse at Afternoon)
    tmpSunColor.copy(currentState.sunCol);
    if (tw > 0.0001) tmpSunColor.lerp(titleAtmo.sunCol, tw);
    const baseSunInt = currentState.sunInt * (1 - dim * 0.68) + flashFrac * 0.85;
    const finalSunInt = tw > 0.0001 ? lerpNum(baseSunInt, 0.22, tw) : baseSunInt;

    // Keep detached legacy sunLight synced for any external reader
    sunLight.color.copy(tmpSunColor);
    sunLight.position.set(
      playerPos.x + currentState.sunPos.x,
      playerPos.y + currentState.sunPos.y,
      playerPos.z + currentState.sunPos.z
    );

    // Pause CSM shadow map rendering during closed dark obsidian Title Screen (zero shader recompile!)
    const wantLiveShadows = tw <= 0.95;
    if (renderer.shadowMap.autoUpdate !== wantLiveShadows) {
      renderer.shadowMap.autoUpdate = wantLiveShadows;
      if (wantLiveShadows) renderer.shadowMap.needsUpdate = true;
    }

    if (csm) {
      csm.lightDirection.copy(currentState.sunPos).negate().normalize();
      for (let i = 0; i < csm.lights.length; i++) {
        const l = csm.lights[i];
        l.color.copy(tmpSunColor);
        l.intensity = finalSunInt;
      }
    }

    // Minimal hemisphere ambient fill so Poly Haven PMREM IBL & GTAO sculpt crevices naturally
    // Temporarily bridges ambient light before the first HDRI finishes loading
    const iblBridgeBoost = (1 - iblFadeIn) * (tw > 0.0001 ? 0.12 : 0.65);
    hemiLight.color.copy(currentState.hemiSky).lerp(combatAtmo.dimHorColor, dim * 0.52);
    hemiLight.groundColor.copy(currentState.hemiGround).lerp(combatAtmo.dimFogColor, dim * 0.45);
    if (tw > 0.0001) {
      hemiLight.color.lerp(titleAtmo.hemiSky, tw);
      hemiLight.groundColor.lerp(titleAtmo.hemiGround, tw);
    }
    const baseHemiInt = currentState.hemiInt * (1 - dim * 0.44) + flashFrac * 0.35 + iblBridgeBoost;
    hemiLight.intensity = tw > 0.0001 ? lerpNum(baseHemiInt, 0.20 + iblBridgeBoost * 0.4, tw) : baseHemiInt;

    // Dynamic Electro Combat PointLight (pure electric violet-magenta illumination on terrain & character)
    const flashLightInt = flashFrac * 36.0;
    const beamLightInt = combatAtmo.beamLightTarget;
    if (flashLightInt >= beamLightInt && flashLightInt > 0.05) {
      electroCombatLight.color.setHex(0xe879f9);
      electroCombatLight.intensity = flashLightInt;
      electroCombatLight.position.copy(combatAtmo.flashPos);
    } else if (beamLightInt > 0.05) {
      electroCombatLight.color.setHex(0xcf63f6);
      electroCombatLight.intensity = beamLightInt;
      electroCombatLight.position.copy(combatAtmo.beamLightPos);
    } else {
      electroCombatLight.intensity = 0;
    }

    // Subtle nighttime face fill & cool rim light following player
    // Dampened cleanly during Title Screen where titleStage provides dedicated sculpted sanctuary lights
    const camToPlayerX = cameraPos.x - playerPos.x;
    const camToPlayerZ = cameraPos.z - playerPos.z;
    const camDist = Math.hypot(camToPlayerX, camToPlayerZ) || 1;
    playerFillLight.color.copy(currentState.playerFillCol);
    playerFillLight.intensity = tw > 0.0001 ? lerpNum(currentState.playerFillInt, 0, tw) : currentState.playerFillInt;
    playerFillLight.position.set(
      playerPos.x + (camToPlayerX / camDist) * 1.9,
      playerPos.y + 2.15,
      playerPos.z + (camToPlayerZ / camDist) * 1.9
    );

    moonRimLight.color.copy(currentState.moonRimCol);
    moonRimLight.intensity = tw > 0.0001 ? lerpNum(currentState.moonRimInt, 0, tw) : currentState.moonRimInt;
    moonRimLight.target.position.set(playerPos.x, playerPos.y + 1.2, playerPos.z);
    moonRimLight.position.set(
      playerPos.x - (camToPlayerX / camDist) * 6.0,
      playerPos.y + 5.0,
      playerPos.z - (camToPlayerZ / camDist) * 6.0
    );
    moonRimLight.target.updateMatrixWorld();

    // 7. Sync world elements (retire legacy sphere-puff clouds to NoiseCloudDome, sync Seine/Ocean, 2000K sodium lamps, windows)
    if (worldRefs) {
      if (worldRefs.cloudUniforms) {
        worldRefs.cloudUniforms.uOpacity.value = 0.0;
      }
      if (worldRefs.cloudMat) {
        worldRefs.cloudMat.visible = false;
      }

      if (worldRefs.oceanUniforms) {
        worldRefs.oceanUniforms.uDeepColor.value.copy(currentState.oceanCol);
        worldRefs.oceanUniforms.uShallowColor.value.copy(currentState.oceanShallowCol);
        worldRefs.oceanUniforms.uFoamColor.value.copy(currentState.oceanFoamCol);
        worldRefs.oceanUniforms.uSunDir.value.copy(tempSunDir);
        worldRefs.oceanUniforms.uSunColor.value.copy(currentState.sunCol);
        worldRefs.oceanUniforms.uFogColor.value.copy(combatAtmo.tmpFog);
        worldRefs.oceanUniforms.uFogDensity.value = baseFogDensity;
      } else if (worldRefs.oceanMat) {
        worldRefs.oceanMat.color.copy(currentState.oceanCol);
        worldRefs.oceanMat.emissive.copy(currentState.oceanEmissive);
      }

      // Dampen gameplay lamps & windows cleanly during Gothic Title Screen so nave obsidian chiaroscuro stays pure!
      const titleGameplayKeep = tw > 0.0001 ? Math.max(0.0, 1.0 - tw) : 1.0;

      if (worldRefs.lampLights) {
        for (const lamp of worldRefs.lampLights) {
          if (lamp.bulbMat) {
            lamp.bulbMat.emissive.copy(currentState.lampColor);
            lamp.bulbMat.emissiveIntensity = currentState.lampBulbEmissive * (lamp.emissiveMult ?? 1.0) * titleGameplayKeep;
          }
          if (lamp.haloMat) {
            lamp.haloMat.color.copy(currentState.lampColor);
            lamp.haloMat.opacity = currentState.lampGlowOpacity * (lamp.haloMult ?? 1.0) * titleGameplayKeep;
          }
          if (lamp.haloSprite) {
            lamp.haloSprite.visible = currentState.lampGlowOpacity * titleGameplayKeep > 0.01;
          }
          if (lamp.pointLight) {
            lamp.pointLight.color.copy(currentState.lampColor);
            lamp.pointLight.intensity = currentState.lampIntensity * (lamp.lightMult ?? 1.0) * titleGameplayKeep;
          }
        }
      }
      if (worldRefs.windowMat) {
        worldRefs.windowMat.color.copy(currentState.windowCol);
        worldRefs.windowMat.emissive.copy(currentState.windowEmissiveCol);
        worldRefs.windowMat.emissiveIntensity = currentState.windowEmissive * titleGameplayKeep;
      }
      // Time-of-day realistic stained-glass emissive driver:
      // Afternoon (~0.06) & Golden Hour (~0.16): dark glossy exterior reflecting 2K HDRI sky;
      // Rainy Night (~0.82): soft warm nocturnal interior glow shining through lead mullions;
      // Title Screen: smoothly suppressed to obsidian chiaroscuro (~0.04).
      if (Array.isArray(worldRefs.cathedralGlassMats) && worldRefs.cathedralGlassMats.length > 0) {
        const dayEmissive = lerpNum(0.16, 0.06, Math.max(0, Math.min(1, currentState.shadowSoftness)));
        const targetGlassEm = lerpNum(dayEmissive, 0.82, Math.max(0, Math.min(1, currentState.skyNightMix)));
        const finalGlassEm = tw > 0.0001 ? lerpNum(targetGlassEm, 0.04, tw) : targetGlassEm;
        for (let gi = 0; gi < worldRefs.cathedralGlassMats.length; gi++) {
          const gm = worldRefs.cathedralGlassMats[gi];
          if (gm) gm.emissiveIntensity = finalGlassEm;
        }
      }
      if (worldRefs.lighthouseLampMat) {
        worldRefs.lighthouseLampMat.emissiveIntensity = (0.65 + currentState.lampBulbEmissive * 0.95) * titleGameplayKeep;
      }
      if (worldRefs.lighthouseBeamMat) {
        worldRefs.lighthouseBeamMat.opacity = currentState.lighthouseBeamOpacity * titleGameplayKeep;
        if (worldRefs.lighthouseBeam) {
          worldRefs.lighthouseBeam.visible = currentState.lighthouseBeamOpacity * titleGameplayKeep > 0.01;
        }
      }
      if (worldRefs.ruinsRuneMat) {
        worldRefs.ruinsRuneMat.opacity = currentState.runeOpacity;
      }

      // Suppress gameplay rainbow stained glass, chromatic god-rays, square dust motes & nave waypoint during Title Screen
      syncTitleWorldSuppression(worldRefs, tw);
    }

    // Sync time-of-day (and Title Screen obsidian chiaroscuro) Fresnel rim light and anime shadow lift on character
    if (characterRef && typeof characterRef.updateRimAtmosphere === 'function') {
      if (tw > 0.0001) {
        titleAtmo.tmpRimCol.copy(currentState.rimCol).lerp(titleAtmo.rimCol, tw);
        characterRef.updateRimAtmosphere(
          titleAtmo.tmpRimCol,
          lerpNum(currentState.rimStrength, 0.72, tw),
          lerpNum(currentState.rimPower, 2.65, tw),
          lerpNum(currentState.charEmissive, 0.24, tw)
        );
      } else {
        characterRef.updateRimAtmosphere(
          currentState.rimCol,
          currentState.rimStrength,
          currentState.rimPower,
          currentState.charEmissive
        );
      }
    }
  }

  function advanceTransitionToWallClock(nowMs = performance.now(), allowIblGpuWork = true) {
    if (transitionProgress < 1.0) {
      transitionProgress = Math.min(1.0, Math.max(0.0, (nowMs - transitionStartMs) / transitionDurationMs));
      // Smoothstep easing for cinematic Golden Hour / Afternoon / Rainy Night 1.2s shifts
      const t = transitionProgress * transitionProgress * (3 - 2 * transitionProgress);

      currentState.skyTurbidity = lerpNum(fromState.skyTurbidity, targetState.skyTurbidity, t);
      currentState.skyRayleigh = lerpNum(fromState.skyRayleigh, targetState.skyRayleigh, t);
      currentState.skyMieCoeff = lerpNum(fromState.skyMieCoeff, targetState.skyMieCoeff, t);
      currentState.skyMieG = lerpNum(fromState.skyMieG, targetState.skyMieG, t);
      currentState.skyExposure = lerpNum(fromState.skyExposure, targetState.skyExposure, t);
      currentState.skyWarmth = lerpNum(fromState.skyWarmth, targetState.skyWarmth, t);
      currentState.skyNightMix = lerpNum(fromState.skyNightMix, targetState.skyNightMix, t);
      currentState.skyTop.lerpColors(fromState.skyTop, targetState.skyTop, t);
      currentState.skyMid.lerpColors(fromState.skyMid, targetState.skyMid, t);
      currentState.skyHorizon.lerpColors(fromState.skyHorizon, targetState.skyHorizon, t);
      currentState.fog.lerpColors(fromState.fog, targetState.fog, t);
      currentState.fogDensity = lerpNum(fromState.fogDensity, targetState.fogDensity, t);
      currentState.fogBaseHeight = lerpNum(fromState.fogBaseHeight, targetState.fogBaseHeight, t);
      currentState.fogHeightFalloff = lerpNum(fromState.fogHeightFalloff, targetState.fogHeightFalloff, t);
      currentState.fogDistDensity = lerpNum(fromState.fogDistDensity, targetState.fogDistDensity, t);
      currentState.fogMaxOpacity = lerpNum(fromState.fogMaxOpacity, targetState.fogMaxOpacity, t);
      currentState.fogWarmth = lerpNum(fromState.fogWarmth, targetState.fogWarmth, t);
      currentState.nightHorizonCol.lerpColors(fromState.nightHorizonCol, targetState.nightHorizonCol, t);
      currentState.cloudCoverage = lerpNum(fromState.cloudCoverage, targetState.cloudCoverage, t);
      currentState.cloudDensity = lerpNum(fromState.cloudDensity, targetState.cloudDensity, t);
      currentState.cloudSpeed = lerpNum(fromState.cloudSpeed, targetState.cloudSpeed, t);
      currentState.cloudSunTint.lerpColors(fromState.cloudSunTint, targetState.cloudSunTint, t);
      currentState.cloudBaseCol.lerpColors(fromState.cloudBaseCol, targetState.cloudBaseCol, t);
      currentState.sunCol.lerpColors(fromState.sunCol, targetState.sunCol, t);
      currentState.sunInt = lerpNum(fromState.sunInt, targetState.sunInt, t);
      currentState.shadowSoftness = lerpNum(fromState.shadowSoftness, targetState.shadowSoftness, t);
      currentState.hemiSky.lerpColors(fromState.hemiSky, targetState.hemiSky, t);
      currentState.hemiGround.lerpColors(fromState.hemiGround, targetState.hemiGround, t);
      currentState.hemiInt = lerpNum(fromState.hemiInt, targetState.hemiInt, t);
      currentState.envIntensity = lerpNum(fromState.envIntensity, targetState.envIntensity, t);
      currentState.wetness = lerpNum(fromState.wetness, targetState.wetness, t);
      currentState.sunPos.lerpVectors(fromState.sunPos, targetState.sunPos, t);
      currentState.sunGlowCol.lerpColors(fromState.sunGlowCol, targetState.sunGlowCol, t);
      currentState.sunGlowStrength = lerpNum(fromState.sunGlowStrength, targetState.sunGlowStrength, t);
      currentState.starOpacity = lerpNum(fromState.starOpacity, targetState.starOpacity, t);
      currentState.cloudCol.lerpColors(fromState.cloudCol, targetState.cloudCol, t);
      currentState.cloudBottomCol.lerpColors(fromState.cloudBottomCol, targetState.cloudBottomCol, t);
      currentState.oceanCol.lerpColors(fromState.oceanCol, targetState.oceanCol, t);
      currentState.oceanShallowCol.lerpColors(fromState.oceanShallowCol, targetState.oceanShallowCol, t);
      currentState.oceanFoamCol.lerpColors(fromState.oceanFoamCol, targetState.oceanFoamCol, t);
      currentState.oceanEmissive.lerpColors(fromState.oceanEmissive, targetState.oceanEmissive, t);
      currentState.lighthouseBeamOpacity = lerpNum(fromState.lighthouseBeamOpacity, targetState.lighthouseBeamOpacity, t);
      currentState.runeOpacity = lerpNum(fromState.runeOpacity, targetState.runeOpacity, t);
      currentState.lampColor.lerpColors(fromState.lampColor, targetState.lampColor, t);
      currentState.lampIntensity = lerpNum(fromState.lampIntensity, targetState.lampIntensity, t);
      currentState.lampGlowOpacity = lerpNum(fromState.lampGlowOpacity, targetState.lampGlowOpacity, t);
      currentState.lampBulbEmissive = lerpNum(fromState.lampBulbEmissive, targetState.lampBulbEmissive, t);
      currentState.windowEmissive = lerpNum(fromState.windowEmissive, targetState.windowEmissive, t);
      currentState.windowCol.lerpColors(fromState.windowCol, targetState.windowCol, t);
      currentState.windowEmissiveCol.lerpColors(fromState.windowEmissiveCol, targetState.windowEmissiveCol, t);
      currentState.playerFillCol.lerpColors(fromState.playerFillCol, targetState.playerFillCol, t);
      currentState.playerFillInt = lerpNum(fromState.playerFillInt, targetState.playerFillInt, t);
      currentState.moonRimCol.lerpColors(fromState.moonRimCol, targetState.moonRimCol, t);
      currentState.moonRimInt = lerpNum(fromState.moonRimInt, targetState.moonRimInt, t);
      currentState.rimCol.lerpColors(fromState.rimCol, targetState.rimCol, t);
      currentState.rimStrength = lerpNum(fromState.rimStrength, targetState.rimStrength, t);
      currentState.rimPower = lerpNum(fromState.rimPower, targetState.rimPower, t);
      currentState.charEmissive = lerpNum(fromState.charEmissive, targetState.charEmissive, t);
      currentState.exposure = lerpNum(fromState.exposure, targetState.exposure, t);

      syncGlobalAtmoUniformsNow(combatAtmo.dimCurrent, titleAtmo.weight);
      if (cloudDomeUniforms) {
        cloudDomeUniforms.uCloudCoverage.value = currentState.cloudCoverage;
        cloudDomeUniforms.uCloudDensity.value = currentState.cloudDensity;
        cloudDomeUniforms.uCloudSpeed.value = currentState.cloudSpeed;
        cloudDomeUniforms.uNightMix.value = currentState.skyNightMix;
      }

      if (allowIblGpuWork) {
        if (transitionProgress < 1.0) {
          updateIblCrossfade(t, nowMs);
        } else {
          const targetSlot = iblSlots[targetTimeIndex];
          if (targetSlot) {
            applyStaticIblSlot(targetSlot);
          }
        }
      } else if (transitionProgress >= 1.0) {
        needsIblSnap = true;
      }
    } else if (allowIblGpuWork && needsIblSnap) {
      const targetSlot = iblSlots[targetTimeIndex];
      if (targetSlot) {
        applyStaticIblSlot(targetSlot);
      }
    }
  }

  function updateAtmosphere(dt, now, playerPos, worldRefs, characterRef) {
    advanceTransitionToWallClock(performance.now(), true);
    applyAtmosphereToScene(worldRefs, playerPos, camera.position, now, characterRef, dt);
  }

  function renderFrame() {
    const nowMs = performance.now();
    fpsTimestamps.push(nowMs);
    while (fpsTimestamps.length > 2 && nowMs - fpsTimestamps[0] > 750) {
      fpsTimestamps.shift();
    }
    if (fpsTimestamps.length >= 2) {
      const spanSec = (fpsTimestamps[fpsTimestamps.length - 1] - fpsTimestamps[0]) * 0.001;
      if (spanSec > 0.05) {
        rollingFps = (fpsTimestamps.length - 1) / spanSec;
      }
    }

    // Update CSM cascades before composer renders (recompute frustums on FOV shifts > 0.25 deg)
    camera.updateMatrixWorld();
    if (csm) {
      if (Math.abs(camera.fov - lastCsmFov) > 0.25) {
        lastCsmFov = camera.fov;
        updateCsmFrustumsSafe();
      }
      csm.update();
    }

    renderer.info.reset();
    composer.render();
    lastFrameDrawCalls = renderer.info.render.calls;
    lastFrameTriangles = renderer.info.render.triangles;
  }

  function handleResize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    const pr = Math.min(window.devicePixelRatio || 1, activeQualityPreset.maxPixelRatio);
    renderer.setPixelRatio(pr);
    renderer.setSize(w, h);
    composer.setPixelRatio(pr);
    composer.setSize(w, h);
    if (csm) {
      lastCsmFov = camera.fov;
      updateCsmFrustumsSafe();
    }
  }

  return {
    scene,
    camera,
    renderer,
    composer,
    gtaoPass,
    bloomPass,
    smaaPass,
    hemiLight,
    sunLight,
    getCsm: () => csm,
    registerMaterial,
    syncSceneMaterials,
    setTimeMode,
    setTitleAtmosphere,
    setCombatAtmosphere,
    triggerLightningFlash,
    setToneMapping,
    getToneMapping,
    setQualityTier,
    getQualityTier,
    getQualityInfo,
    getEnvIntensity: () => scene.environmentIntensity,
    getPerfStats,
    getGlobalAtmoUniforms,
    getAtmoState,
    setBloomConfig,
    getBloomConfig,
    updateAtmosphere,
    renderFrame,
    handleResize
  };
}
