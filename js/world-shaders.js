// Custom GLSL shaders & Phase 2 Parisian Atmosphere Shader Core:
// - GLOBAL_ATMO_UNIFORMS singleton (height+distance fog, sky horizon colors, global wetness, title fallback)
// - computeSkyHorizonColors(): exact Preetham Sky.js scattering evaluator for pixel-matched horizon fog
// - injectHeightDistanceFog() & patchHeightDistanceFogShader(): CSM-safe analytical height+aerial fog injector
// - createNoiseCloudDomeMaterial(): slow-drifting layered FBM procedural sky clouds (5 octaves High / 3 Low)
// - Multi-layer Terrain Splat, Coastal Ocean (unified horizon fog), Fountain Ripple, Wind Sway, Anime Clouds
// Note: Every pow() & normalize() is strictly NaN-guarded for safe UnrealBloomPass compatibility.

import * as THREE from 'three';

// =============================================================================
// 0. GLOBAL ATMOSPHERE UNIFORMS, PREETHAM SKY HORIZON SAMPLER & UNIFIED HEIGHT FOG
// =============================================================================

export const GLOBAL_ATMO_UNIFORMS = {
  uWetness: { value: 0.0 },
  uSkyExposure: { value: 0.68 },
  uSkyWarmth: { value: 1.0 },
  uFogHorizonColor: { value: new THREE.Color(0xc8a08a) },
  uFogSunColor: { value: new THREE.Color(0xf9c890) },
  uFogSunDir: { value: new THREE.Vector3(-92, 19.5, 48).normalize() },
  uFogDistDensity: { value: 0.0046 },
  uFogHeightFalloff: { value: 0.036 },
  uFogBaseHeight: { value: 0.0 },
  uFogMaxOpacity: { value: 0.82 },
  uFogWarmth: { value: 0.72 },
  uFogTitleMix: { value: 0.0 },
  uFogTitleColor: { value: new THREE.Color(0x06060d) },
  uFogTitleDensity: { value: 0.0175 }
};

// Exact Three.js r169 Sky.js Preetham physical scattering constants
const SKY_PI = 3.141592653589793;
const SKY_E = 2.718281828459045;
const SKY_TOTAL_RAYLEIGH = [5.804542996261093e-6, 1.3562911419845635e-5, 3.0265902468824876e-5];
const SKY_MIE_CONST = [1.8399918514433978e14, 2.7798023919660528e14, 4.0790479543861094e14];
const SKY_CUTOFF_ANGLE = 1.6110731556870734;
const SKY_STEEPNESS = 1.5;
const SKY_EE = 1000.0;
const SKY_RAYLEIGH_ZENITH = 8.4e3;
const SKY_MIE_ZENITH = 1.25e3;
const SKY_THREE_OVER_16PI = 0.05968310365946075;
const SKY_ONE_OVER_4PI = 0.07957747154594767;
const SKY_ADD_BIAS = [0.0, 0.0003, 0.00075];

const _tmpNightHorizon = new THREE.Color(0x261d1c);
const _tmpNightWarm = new THREE.Color(0x3a251c);
const _tmpStormFog = new THREE.Color(0x210a3b);
const _tmpSodiumTint = new THREE.Color(0x4d2d1b);

function evaluatePreethamDirection(dx, dy, dz, sx, sy, sz, turbidity, rayleigh, mieCoeff, mieG, outArr) {
  const sunUpCos = Math.max(-1.0, Math.min(1.0, sy));
  const sunE = SKY_EE * Math.max(0.0, 1.0 - Math.pow(SKY_E, -((SKY_CUTOFF_ANGLE - Math.acos(sunUpCos)) / SKY_STEEPNESS)));
  const sunfade = 1.0 - Math.max(0.0, Math.min(1.0, 1.0 - Math.exp(sy / 450000.0)));
  const rayleighCoeff = Math.max(0.01, rayleigh - 1.0 * (1.0 - sunfade));

  const cMie = (0.2 * Math.max(1.0, turbidity)) * 10e-18;
  const mieScale = 0.434 * cMie * Math.max(0.0, mieCoeff);

  const zenithAngle = Math.acos(Math.max(0.0, Math.min(1.0, dy)));
  const zenithDeg = (zenithAngle * 180.0) / SKY_PI;
  const invOpt = 1.0 / (Math.cos(zenithAngle) + 0.15 * Math.pow(Math.max(93.885 - zenithDeg, 0.0001), -1.253));
  const sR = SKY_RAYLEIGH_ZENITH * invOpt;
  const sM = SKY_MIE_ZENITH * invOpt;

  const cosTheta = Math.max(-1.0, Math.min(1.0, dx * sx + dy * sy + dz * sz));
  const rPhase = SKY_THREE_OVER_16PI * (1.0 + Math.pow(cosTheta * 0.5 + 0.5, 2.0));
  const g = Math.max(-0.99, Math.min(0.99, mieG));
  const g2 = g * g;
  const mPhase = SKY_ONE_OVER_4PI * ((1.0 - g2) / Math.pow(Math.max(1.0 - 2.0 * g * cosTheta + g2, 0.0001), 1.5));
  const sunMix = Math.max(0.0, Math.min(1.0, Math.pow(Math.max(1.0 - sy, 0.0001), 5.0)));
  const expPow = 1.0 / (1.2 + 1.2 * sunfade);

  for (let i = 0; i < 3; i++) {
    const betaR = SKY_TOTAL_RAYLEIGH[i] * rayleighCoeff;
    const betaM = SKY_MIE_CONST[i] * mieScale;
    const fex = Math.exp(-(betaR * sR + betaM * sM));
    const betaSum = Math.max(betaR + betaM, 1e-12);
    const ratio = (betaR * rPhase + betaM * mPhase) / betaSum;
    let lin = Math.pow(Math.max(sunE * ratio * (1.0 - fex), 0.0001), 1.5);
    const term2 = Math.pow(Math.max(sunE * ratio * fex, 0.0001), 0.5);
    lin *= 1.0 + (term2 - 1.0) * sunMix;
    const l0 = 0.1 * fex;
    const tex = (lin + l0) * 0.04 + SKY_ADD_BIAS[i];
    const val = Math.pow(Math.max(tex, 0.0001), expPow);
    outArr[i] = Number.isFinite(val) && val > 0 ? val : 0.0;
  }
}

// Hue-preserving soft-knee luminance rolloff so Mie forward-scatter aureole keeps warm golden hue without white blowout
function softKneeCompressRgb(rgb, knee, maxLum) {
  const lum = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  if (lum > knee && lum > 1e-5) {
    const span = Math.max(maxLum - knee, 0.001);
    const excess = lum - knee;
    const compressed = knee + (span * excess) / (span + excess);
    const scale = compressed / lum;
    rgb[0] *= scale;
    rgb[1] *= scale;
    rgb[2] *= scale;
  }
  rgb[0] = Number.isFinite(rgb[0]) ? Math.max(0, Math.min(maxLum * 1.4, rgb[0])) : 0;
  rgb[1] = Number.isFinite(rgb[1]) ? Math.max(0, Math.min(maxLum * 1.4, rgb[1])) : 0;
  rgb[2] = Number.isFinite(rgb[2]) ? Math.max(0, Math.min(maxLum * 1.4, rgb[2])) : 0;
}

// Applies exact same scene-linear radiance calibration + early-summer golden-hour aerosol belt
// used by patchPhysicalSkyMaterial() so Sky.js and height+distance fog match pixel-for-pixel.
function applyPhysicalSkyCalibrationCpu(rgb, dy, cosTheta, skyExposure, skyWarmth) {
  const expScale = Math.max(0.05, Number.isFinite(skyExposure) ? skyExposure : 0.68);
  rgb[0] = Math.pow(Math.max(rgb[0], 0.0001), 1.85) * expScale;
  rgb[1] = Math.pow(Math.max(rgb[1], 0.0001), 1.85) * expScale;
  rgb[2] = Math.pow(Math.max(rgb[2], 0.0001), 1.85) * expScale;
  softKneeCompressRgb(rgb, 0.65, 1.02);

  const warm = Math.max(0.0, Math.min(1.0, Number.isFinite(skyWarmth) ? skyWarmth : 0.0));
  if (warm > 0.001) {
    const h = Math.max(dy, 0.0);
    const horBand = Math.exp(-h * 4.4);
    const midBand = Math.exp(-h * 1.9);
    const sunDot = Math.max(0.0, cosTheta);
    const sunSide = Math.pow(Math.max(sunDot, 0.0001), 2.0);
    const sunTight = Math.pow(Math.max(sunDot, 0.0001), 6.0);

    const gR = 0.64 + (1.26 - 0.64) * midBand;
    const gG = 0.62 + (0.88 - 0.62) * midBand;
    const gB = 0.86 + (0.66 - 0.86) * midBand;

    const horR = 0.66 + (0.95 - 0.66) * sunSide;
    const horG = 0.37 + (0.46 - 0.37) * sunSide;
    const horB = 0.25 + (0.17 - 0.25) * sunSide;

    const keepBase = 1.0 - horBand * 0.80;
    const addHor = horBand * 0.80;
    const mR = rgb[0] * gR * keepBase + horR * addHor + 0.95 * sunTight * 0.24;
    const mG = rgb[1] * gG * keepBase + horG * addHor + 0.46 * sunTight * 0.24;
    const mB = rgb[2] * gB * keepBase + horB * addHor + 0.17 * sunTight * 0.24;

    rgb[0] += (mR - rgb[0]) * warm;
    rgb[1] += (mG - rgb[1]) * warm;
    rgb[2] += (mB - rgb[2]) * warm;
    softKneeCompressRgb(rgb, 0.72, 0.96);
  }
}

/**
 * Calibrates Three.js physical Sky.js material for linear HDR EffectComposer + Neutral ToneMapping:
 * - Undoes Sky.js's built-in 1/2.4 gamma wash-out (preventing double-gamma milky cyan skies)
 * - Adds physically-inspired golden-hour horizon aerosol warmth & deep evening cobalt zenith (uSkyWarmth)
 * - Soft-knee compresses Mie glare so western skyline never blows out to #ffffff milk
 * - Matches computeSkyHorizonColors() identically for a zero-seam horizon!
 */
export function patchPhysicalSkyMaterial(skyMaterial, uniforms = GLOBAL_ATMO_UNIFORMS) {
  if (!skyMaterial || !skyMaterial.fragmentShader) return skyMaterial;
  skyMaterial.userData = skyMaterial.userData || {};
  if (skyMaterial.userData.__physicalSkyCalibrated) return skyMaterial;

  skyMaterial.uniforms.uSkyExposure = uniforms.uSkyExposure;
  skyMaterial.uniforms.uSkyWarmth = uniforms.uSkyWarmth;

  let fs = skyMaterial.fragmentShader;
  if (!fs.includes('uniform float uSkyExposure')) {
    fs = fs.replace(
      'uniform vec3 up;',
      `uniform vec3 up;
      uniform float uSkyExposure;
      uniform float uSkyWarmth;

      vec3 skySoftKnee(vec3 c, float knee, float maxLum) {
        float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
        if (lum > knee && lum > 0.0001) {
          float span = max(maxLum - knee, 0.001);
          float excess = lum - knee;
          float comp = knee + (span * excess) / (span + excess);
          c *= comp / lum;
        }
        return clamp(c, vec3(0.0), vec3(maxLum * 1.4));
      }`
    );
  }

  // Guard Sky.js internal pow/normalize calls against NaN for UnrealBloomPass safety
  fs = fs
    .replace(
      'vec3 direction = normalize( vWorldPosition - cameraPosition );',
      `vec3 skyDirRaw = vWorldPosition - cameraPosition;
      float skyDirLen = length( skyDirRaw );
      vec3 direction = skyDirLen > 0.0001 ? ( skyDirRaw / skyDirLen ) : vec3( 0.0, 1.0, 0.0 );`
    )
    .replace(
      'vec3 retColor = pow( texColor, vec3( 1.0 / ( 1.2 + ( 1.2 * vSunfade ) ) ) );',
      `vec3 retColor = pow( max( texColor, vec3( 0.0001 ) ), vec3( 1.0 / ( 1.2 + ( 1.2 * vSunfade ) ) ) );
      // Undo Sky.js built-in 1/2.4 gamma wash-out -> true scene-linear sky radiance + soft-knee Mie guard
      vec3 calSky = pow( max( retColor, vec3( 0.0001 ) ), vec3( 1.85 ) ) * max( uSkyExposure, 0.05 );
      calSky = skySoftKnee( calSky, 0.65, 1.02 );
      float calWarm = clamp( uSkyWarmth, 0.0, 1.0 );
      if ( calWarm > 0.001 ) {
        float sh = max( direction.y, 0.0 );
        float horBand = exp( -sh * 4.4 );
        float midBand = exp( -sh * 1.9 );
        float sDot = max( cosTheta, 0.0 );
        float sunSide = pow( max( sDot, 0.0001 ), 2.0 );
        float sunTight = pow( max( sDot, 0.0001 ), 6.0 );
        vec3 skyGrade = mix( vec3( 0.64, 0.62, 0.86 ), vec3( 1.26, 0.88, 0.66 ), midBand );
        vec3 horCol = mix( vec3( 0.66, 0.37, 0.25 ), vec3( 0.95, 0.46, 0.17 ), sunSide );
        vec3 warmSky = mix( calSky * skyGrade, horCol, horBand * 0.80 ) + vec3( 0.95, 0.46, 0.17 ) * sunTight * 0.24;
        calSky = mix( calSky, warmSky, calWarm );
        calSky = skySoftKnee( calSky, 0.72, 0.96 );
      }
      // Subtle crisp solar disc accent without blowing out the surrounding horizon haze
      calSky += vec3( 1.15, 0.88, 0.56 ) * sundisk * 0.60;
      retColor = calSky;`
    );

  skyMaterial.fragmentShader = fs;
  skyMaterial.userData.__physicalSkyCalibrated = true;
  skyMaterial.needsUpdate = true;
  return skyMaterial;
}

const _skyAwayRgb = [0, 0, 0];
const _skySunRgb = [0, 0, 0];

/**
 * Evaluates calibrated Three.js Sky.js Preetham atmospheric scattering at ~2.5° elevation
 * (away from sun for outHorizon; sun-azimuth forward-scatter haze for outSunHorizon),
 * blended cleanly with nightHorizonColor by nightMix and darkened by stormDim.
 */
export function computeSkyHorizonColors({
  sunDir,
  turbidity = 8.8,
  rayleigh = 2.75,
  mieCoeff = 0.006,
  mieG = 0.80,
  skyExposure,
  skyWarmth,
  nightMix = 0.0,
  nightHorizonColor = 0x221b1e,
  stormDim = 0.0,
  outHorizon = new THREE.Color(),
  outSunHorizon = new THREE.Color()
} = {}) {
  let sx = -0.8713;
  let sy = 0.1847;
  let sz = 0.4546;
  if (Array.isArray(sunDir) && sunDir.length >= 3) {
    sx = Number(sunDir[0]) || 0;
    sy = Number(sunDir[1]) || 0;
    sz = Number(sunDir[2]) || 0;
  } else if (sunDir && typeof sunDir === 'object') {
    sx = Number(sunDir.x) || 0;
    sy = Number(sunDir.y) || 0;
    sz = Number(sunDir.z) || 0;
  }
  const sLen = Math.hypot(sx, sy, sz);
  if (sLen > 1e-5) {
    sx /= sLen;
    sy /= sLen;
    sz /= sLen;
  } else {
    sx = 0;
    sy = 0.25;
    sz = 0.968;
  }

  // Fallback smoothly from live GLOBAL_ATMO_UNIFORMS if caller omits skyExposure/skyWarmth
  const resolvedExp = Number.isFinite(skyExposure)
    ? skyExposure
    : (Number.isFinite(GLOBAL_ATMO_UNIFORMS.uSkyExposure.value) ? GLOBAL_ATMO_UNIFORMS.uSkyExposure.value : 0.68);
  const resolvedWarm = Number.isFinite(skyWarmth)
    ? skyWarmth
    : (Number.isFinite(GLOBAL_ATMO_UNIFORMS.uSkyWarmth.value) ? GLOBAL_ATMO_UNIFORMS.uSkyWarmth.value : 0.0);

  // Horizontal unit azimuth toward sun (fallback to +Z if sun is near zenith)
  const hLen = Math.hypot(sx, sz);
  const hx = hLen > 1e-4 ? sx / hLen : 0.0;
  const hz = hLen > 1e-4 ? sz / hLen : 1.0;

  // Sample elevation ~2.5° above horizon to match Sky.js's visible skyline seam
  const elevRad = (2.5 * SKY_PI) / 180.0;
  const ce = Math.cos(elevRad);
  const se = Math.sin(elevRad);

  // Away from sun (opposite azimuth, 180°): exact base aerial perspective horizon
  const adx = -hx * ce;
  const adz = -hz * ce;
  evaluatePreethamDirection(adx, se, adz, sx, sy, sz, turbidity, rayleigh, mieCoeff, mieG, _skyAwayRgb);
  applyPhysicalSkyCalibrationCpu(_skyAwayRgb, se, adx * sx + se * sy + adz * sz, resolvedExp, resolvedWarm);

  // Toward sun azimuth (20° lateral offset + gentle luminance cap so fogSunHorizonHex stays warm apricot-gold, NEVER #ffffff)
  const azOff = (20.0 * SKY_PI) / 180.0;
  const ca = Math.cos(azOff);
  const sa = Math.sin(azOff);
  const tsx = (hx * ca - hz * sa) * ce;
  const tsz = (hx * sa + hz * ca) * ce;
  evaluatePreethamDirection(tsx, se, tsz, sx, sy, sz, turbidity, rayleigh, mieCoeff, mieG, _skySunRgb);
  applyPhysicalSkyCalibrationCpu(_skySunRgb, se, tsx * sx + se * sy + tsz * sz, resolvedExp, resolvedWarm);
  softKneeCompressRgb(_skySunRgb, 0.62, 0.82);
  _skySunRgb[0] = Math.min(0.95, _skySunRgb[0]);
  _skySunRgb[1] = Math.min(0.95, _skySunRgb[1]);
  _skySunRgb[2] = Math.min(0.95, _skySunRgb[2]);

  // Set directly in Three.js linear working color space to match calibrated Sky.js linear buffer output
  outHorizon.setRGB(_skyAwayRgb[0], _skyAwayRgb[1], _skyAwayRgb[2]);
  outSunHorizon.setRGB(_skySunRgb[0], _skySunRgb[1], _skySunRgb[2]);

  // Blend cleanly with humid night horizon color (subtle 2000K Parisian sodium city bounce)
  const nm = Math.max(0.0, Math.min(1.0, Number.isFinite(nightMix) ? nightMix : 0.0));
  if (nm > 0.0001) {
    if (nightHorizonColor instanceof THREE.Color) {
      _tmpNightHorizon.copy(nightHorizonColor);
    } else if (typeof nightHorizonColor === 'number' || typeof nightHorizonColor === 'string') {
      _tmpNightHorizon.set(nightHorizonColor);
    } else {
      _tmpNightHorizon.setHex(0x221b1e);
    }
    _tmpNightWarm.copy(_tmpNightHorizon).lerp(_tmpSodiumTint, 0.28);
    outHorizon.lerp(_tmpNightHorizon, nm);
    outSunHorizon.lerp(_tmpNightWarm, nm);
  }

  // Darken cleanly during Burst Q violet tempest storm dim
  const sd = Math.max(0.0, Math.min(1.0, Number.isFinite(stormDim) ? stormDim : 0.0));
  if (sd > 0.0001) {
    const stormMix = Math.min(0.76, sd * 0.70);
    outHorizon.lerp(_tmpStormFog, stormMix);
    outSunHorizon.lerp(_tmpStormFog, stormMix * 0.92);
  }

  return { horizon: outHorizon, sunHorizon: outSunHorizon };
}

// Shared GLSL snippet for unified analytical height fog + distance aerial perspective + sun inscattering + title fallback
export const ATMO_HEIGHT_FOG_UNIFORMS_GLSL = /* glsl */ `
uniform vec3 uFogHorizonColor;
uniform vec3 uFogSunColor;
uniform vec3 uFogSunDir;
uniform float uFogDistDensity;
uniform float uFogHeightFalloff;
uniform float uFogBaseHeight;
uniform float uFogMaxOpacity;
uniform float uFogWarmth;
uniform float uFogTitleMix;
uniform vec3 uFogTitleColor;
uniform float uFogTitleDensity;

vec3 applyAtmoHeightDistanceFog(vec3 baseRgb, vec3 worldPos) {
  vec3 toFrag = worldPos - cameraPosition;
  float atmoDist = length(toFrag);
  vec3 atmoRayDir = atmoDist > 0.0001 ? (toFrag / atmoDist) : vec3(0.0, 0.0, -1.0);

  // Closed-form exponential height density average along camera->fragment ray (symmetric & overflow-safe)
  float fh0 = max(cameraPosition.y - uFogBaseHeight, 0.0);
  float fh1 = max(worldPos.y - uFogBaseHeight, 0.0);
  float fFalloff = max(uFogHeightFalloff, 0.0005);
  float fa0 = min(fFalloff * fh0, 20.0);
  float fa1 = min(fFalloff * fh1, 20.0);
  float fda = fa1 - fa0;
  float heightFactor = abs(fda) > 0.001
    ? ((exp(-fa0) - exp(-fa1)) / fda)
    : exp(-0.5 * (fa0 + fa1));
  heightFactor = clamp(heightFactor, 0.0, 1.0);

  // Foreground clarity ramp (<= 6m stays crisp) + low ground height mist + aerial distance perspective
  float atmoDistEff = max(atmoDist - 6.0, 0.0);
  float dens = max(uFogDistDensity, 0.0);
  float distTerm = atmoDistEff * dens;
  float heightOpt = distTerm * 0.65 * heightFactor;
  float aerialOpt = distTerm > 0.0001 ? (pow(max(distTerm, 0.0001), 1.35) * 0.65) : 0.0;
  float atmoFogFactor = clamp(1.0 - exp(-(heightOpt + aerialOpt)), 0.0, clamp(uFogMaxOpacity, 0.0, 0.98));

  // Sun-azimuth forward-scatter horizon warmth vs cool aerial perspective away from sun
  float sunLen = length(uFogSunDir);
  vec3 atmoSunDir = sunLen > 0.0001 ? (uFogSunDir / sunLen) : vec3(0.0, 1.0, 0.0);
  float sunAlign = clamp(dot(atmoRayDir, atmoSunDir), 0.0, 1.0);
  float sunScatter = pow(max(sunAlign, 0.0001), 4.0) * clamp(uFogWarmth, 0.0, 1.0);
  vec3 atmoFogCol = mix(uFogHorizonColor, uFogSunColor, clamp(sunScatter, 0.0, 1.0));

  // Smooth fallback to Gothic Title Screen obsidian nave fog when uFogTitleMix > 0
  float tMix = clamp(uFogTitleMix, 0.0, 1.0);
  float titleFogFactor = clamp(1.0 - exp(-uFogTitleDensity * uFogTitleDensity * atmoDist * atmoDist), 0.0, 1.0);
  float finalFactor = mix(atmoFogFactor, titleFogFactor, tMix);
  vec3 finalCol = mix(atmoFogCol, uFogTitleColor, tMix);

  return mix(baseRgb, finalCol, clamp(finalFactor, 0.0, 1.0));
}
`;

export function bindGlobalAtmoUniforms(targetUniforms, uniforms = GLOBAL_ATMO_UNIFORMS) {
  targetUniforms.uWetness = uniforms.uWetness;
  targetUniforms.uFogHorizonColor = uniforms.uFogHorizonColor;
  targetUniforms.uFogSunColor = uniforms.uFogSunColor;
  targetUniforms.uFogSunDir = uniforms.uFogSunDir;
  targetUniforms.uFogDistDensity = uniforms.uFogDistDensity;
  targetUniforms.uFogHeightFalloff = uniforms.uFogHeightFalloff;
  targetUniforms.uFogBaseHeight = uniforms.uFogBaseHeight;
  targetUniforms.uFogMaxOpacity = uniforms.uFogMaxOpacity;
  targetUniforms.uFogWarmth = uniforms.uFogWarmth;
  targetUniforms.uFogTitleMix = uniforms.uFogTitleMix;
  targetUniforms.uFogTitleColor = uniforms.uFogTitleColor;
  targetUniforms.uFogTitleDensity = uniforms.uFogTitleDensity;
}

function isHeightFogEligibleMaterial(material) {
  if (!material || typeof material !== 'object') return false;
  if (material.fog === false) return false;
  if (material.userData && material.userData.__skipHeightFog === true) return false;
  if (
    material.isShaderMaterial ||
    material.isRawShaderMaterial ||
    material.isMeshBasicMaterial ||
    material.isMeshMatcapMaterial ||
    material.isMeshNormalMaterial ||
    material.isMeshDepthMaterial ||
    material.isPointsMaterial ||
    material.isSpriteMaterial ||
    material.isLineBasicMaterial ||
    material.isLineDashedMaterial
  ) {
    return false;
  }
  return !!(
    material.isMeshStandardMaterial ||
    material.isMeshPhysicalMaterial ||
    material.isMeshLambertMaterial ||
    material.isMeshPhongMaterial ||
    material.isMeshToonMaterial
  );
}

/**
 * Low-level idempotent shader patcher for unified height+distance fog.
 * Safely callable from injectHeightDistanceFog OR directly inside renderer.js CSM chainedCompile.
 */
export function patchHeightDistanceFogShader(shader, uniforms = GLOBAL_ATMO_UNIFORMS) {
  if (!shader || !shader.vertexShader || !shader.fragmentShader) return;
  bindGlobalAtmoUniforms(shader.uniforms, uniforms);

  if (
    !shader.vertexShader.includes('varying vec3 vAtmoWorldPos') &&
    shader.vertexShader.includes('#include <common>') &&
    shader.vertexShader.includes('#include <project_vertex>')
  ) {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vAtmoWorldPos;`
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vec4 atmoWp = vec4( transformed, 1.0 );
        #ifdef USE_BATCHING
          atmoWp = batchingMatrix * atmoWp;
        #endif
        #ifdef USE_INSTANCING
          atmoWp = instanceMatrix * atmoWp;
        #endif
        atmoWp = modelMatrix * atmoWp;
        vAtmoWorldPos = atmoWp.xyz;`
      );
  }

  if (
    !shader.fragmentShader.includes('applyAtmoHeightDistanceFog') &&
    shader.fragmentShader.includes('#include <common>') &&
    shader.fragmentShader.includes('#include <fog_fragment>')
  ) {
    const wetnessDecl = shader.fragmentShader.includes('uniform float uWetness')
      ? ''
      : 'uniform float uWetness;\n';
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vAtmoWorldPos;
        ${wetnessDecl}${ATMO_HEIGHT_FOG_UNIFORMS_GLSL}`
      )
      .replace(
        '#include <fog_fragment>',
        `#ifdef USE_FOG
          gl_FragColor.rgb = applyAtmoHeightDistanceFog(gl_FragColor.rgb, vAtmoWorldPos);
        #endif`
      );
  }
}

/**
 * Safely wraps MeshStandard/Physical/Lambert/Phong materials with unified height+distance fog.
 * Chains non-destructively with any pre-existing onBeforeCompile/customProgramCacheKey AND renderer.js CSM.
 */
export function injectHeightDistanceFog(material, uniforms = GLOBAL_ATMO_UNIFORMS) {
  if (!isHeightFogEligibleMaterial(material)) return material;
  material.userData = material.userData || {};
  if (material.userData.__hasHeightFog) return material;

  const prevCompile =
    typeof material.onBeforeCompile === 'function' &&
    material.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile &&
    !material.onBeforeCompile.__isHeightFogWrapper
      ? material.onBeforeCompile
      : null;

  const prevCacheKey =
    typeof material.customProgramCacheKey === 'function' &&
    material.customProgramCacheKey !== THREE.Material.prototype.customProgramCacheKey &&
    !material.customProgramCacheKey.__isHeightFogCacheKey
      ? material.customProgramCacheKey
      : null;

  const wrappedCompile = function (shader, rendererArg) {
    if (prevCompile) {
      prevCompile.call(this, shader, rendererArg);
    }
    patchHeightDistanceFogShader(shader, uniforms);
  };
  wrappedCompile.__isHeightFogWrapper = true;
  material.onBeforeCompile = wrappedCompile;

  const wrappedCacheKey = function () {
    const base = prevCacheKey ? prevCacheKey.call(this) : '';
    return base ? `${base}|hfog1` : 'hfog1';
  };
  wrappedCacheKey.__isHeightFogCacheKey = true;
  material.customProgramCacheKey = wrappedCacheKey;

  material.userData.__hasHeightFog = true;
  material.needsUpdate = true;
  return material;
}

// =============================================================================
// 1. PROCEDURAL DRIFTING NOISE CLOUD DOME (5 OCTAVES HIGH / 3 OCTAVES LOW)
// =============================================================================

export function createNoiseCloudDomeMaterial() {
  const uniforms = {
    uTime: { value: 0.0 },
    uSunDir: { value: new THREE.Vector3(-92, 19.5, 48).normalize() },
    uCloudCoverage: { value: 0.48 },
    uCloudDensity: { value: 0.78 },
    uCloudSpeed: { value: 0.011 },
    uCloudOctaves: { value: 5.0 },
    uCloudSunTint: { value: new THREE.Color(0xffb86e) },
    uCloudBaseCol: { value: new THREE.Color(0x5c4a6b) },
    uNightMix: { value: 0.0 },
    uOpacity: { value: 1.0 },
    uFogHorizonColor: GLOBAL_ATMO_UNIFORMS.uFogHorizonColor,
    uFogSunColor: GLOBAL_ATMO_UNIFORMS.uFogSunColor
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
    fog: false,
    vertexShader: /* glsl */ `
      varying vec3 vCloudDir;
      void main() {
        float pLen = length(position);
        vCloudDir = pLen > 0.0001 ? (position / pLen) : vec3(0.0, 1.0, 0.0);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform float uCloudCoverage;
      uniform float uCloudDensity;
      uniform float uCloudSpeed;
      uniform float uCloudOctaves;
      uniform vec3 uCloudSunTint;
      uniform vec3 uCloudBaseCol;
      uniform float uNightMix;
      uniform float uOpacity;
      uniform vec3 uFogHorizonColor;
      uniform vec3 uFogSunColor;

      varying vec3 vCloudDir;

      const mat2 CLOUD_ROT = mat2(0.80, -0.60, 0.60, 0.80);

      float cloudHash(vec2 p) {
        vec3 p3 = fract(vec3(p.xyx) * 0.1031);
        p3 += dot(p3, p3.yzx + 33.33);
        return fract((p3.x + p3.y) * p3.z);
      }

      float cloudNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        // C2 quintic Hermite curve eliminates grid/block artifacts completely
        vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
        float a = cloudHash(i);
        float b = cloudHash(i + vec2(1.0, 0.0));
        float c = cloudHash(i + vec2(0.0, 1.0));
        float d = cloudHash(i + vec2(1.0, 1.0));
        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
      }

      float cloudFbm(vec2 p, int maxOct) {
        float val = 0.0;
        float amp = 0.52;
        float norm = 0.0;
        for (int i = 0; i < 5; i++) {
          if (i >= maxOct) break;
          val += amp * cloudNoise(p);
          norm += amp;
          p = CLOUD_ROT * p * 2.04 + vec2(17.3, 9.7);
          amp *= 0.50;
        }
        return val / max(norm, 0.0001);
      }

      float sampleCloudField(vec2 p, vec2 drift, int octLimit, float coverage) {
        // Gentle domain warp for organic early-summer Paris altocumulus / cirrus-cumulus ribbons
        vec2 warp = vec2(
          cloudNoise(p * 0.52 + drift * 0.45),
          cloudNoise(p * 0.52 - drift * 0.35 + vec2(5.2, 1.3))
        );
        vec2 q = p + (warp - 0.5) * 0.92 + drift;
        float baseLayer = cloudFbm(q, octLimit);
        float wisp = cloudNoise(q * 1.95 - drift * 0.65);
        float raw = mix(baseLayer, baseLayer * 0.74 + wisp * 0.26, 0.34);
        // Normalize 5-octave FBM's natural [0.28, 0.74] bell curve into full [0..1] dynamic range
        // so cloud banks have crisp readable cores & feathery soft edges (never washed-out invisible mist!)
        float shaped = smoothstep(0.28, 0.74, raw);
        float lowEdge = clamp(1.0 - coverage * 0.92, 0.10, 0.80);
        float highEdge = min(lowEdge + 0.34, 0.99);
        return smoothstep(lowEdge, highEdge, shaped);
      }

      void main() {
        float dLen = length(vCloudDir);
        vec3 dir = dLen > 0.0001 ? (vCloudDir / dLen) : vec3(0.0, 1.0, 0.0);

        // Strictly upper hemisphere fade above horizon (zero clipping below 0.02)
        if (dir.y <= 0.015 || uOpacity <= 0.002) {
          discard;
        }

        float horizonFade = smoothstep(0.02, 0.16, dir.y);
        float zenithSoft = 1.0 - 0.06 * smoothstep(0.78, 1.0, dir.y);

        // Smooth curved planetary sky-dome projection (finite & perspective-accurate at horizon)
        float h = max(dir.y, 0.0);
        float denom = h + 0.15 * (1.0 - h * h);
        vec2 skyUv = (dir.xz / max(denom, 0.085)) * 1.05;

        // Slow drifting Parisian wind vector
        vec2 drift = vec2(uTime * uCloudSpeed * 1.35, uTime * uCloudSpeed * 0.48);
        int octLimit = int(clamp(uCloudOctaves + 0.5, 1.0, 5.0));
        int shadowOct = min(octLimit, 3);

        float cov = clamp(uCloudCoverage, 0.05, 0.95);
        float densField = sampleCloudField(skyUv, drift, octLimit, cov);
        float alpha = clamp(densField * clamp(uCloudDensity, 0.0, 1.0) * horizonFade * zenithSoft * clamp(uOpacity, 0.0, 1.0), 0.0, 0.90);
        if (alpha <= 0.003) {
          discard;
        }

        // Safe normalized sun direction
        float sLen = length(uSunDir);
        vec3 sunDir = sLen > 0.0001 ? (uSunDir / sLen) : vec3(0.0, 1.0, 0.0);

        // Directional sun-offset self-shadowing sample for sculpted 3D cloud tops vs shaded bellies
        vec2 sunStep = sunDir.xz * 0.24;
        float sunSample = sampleCloudField(skyUv + sunStep, drift, shadowOct, cov);
        float directLit = clamp(exp(-max(sunSample - densField, 0.0) * 4.2), 0.14, 1.0);
        float coreShadow = 1.0 - smoothstep(0.32, 0.94, densField) * 0.36;
        float litFactor = clamp(directLit * 0.76 + coreShadow * 0.24, 0.0, 1.0);

        // Henyey-Greenstein-inspired golden/silver-lining forward scatter along backlit cloud edges
        float sunCos = clamp(dot(dir, sunDir), -1.0, 1.0);
        float g = 0.66;
        float g2 = g * g;
        float hgDenom = max(1.0 + g2 - 2.0 * g * sunCos, 0.05);
        float hgPhase = (1.0 - g2) / (4.0 * 3.14159265 * pow(max(hgDenom, 0.0001), 1.5));
        float edgeMask = 1.0 - smoothstep(0.22, 0.88, densField);
        float nightMix = clamp(uNightMix, 0.0, 1.0);
        float forwardRim = clamp(hgPhase * 0.58, 0.0, 1.20) * edgeMask * (1.0 - nightMix * 0.96);

        // Rich sunlit cloud tops vs shaded undersides (vivid against calibrated linear sky!)
        vec3 cloudCol = mix(uCloudBaseCol, uCloudSunTint * 1.12, litFactor);
        cloudCol += uCloudSunTint * forwardRim * 0.52;

        // Rainy Night: keep upper/mid clouds cool deep humid Parisian indigo-slate (#0b101d -> #1a2438)
        // with ONLY a restrained low-horizon 2000K sodium under-bounce (strictly h < 0.16!)
        if (nightMix > 0.001) {
          vec3 coolNightEdge = uCloudBaseCol * 1.65 + vec3(0.012, 0.018, 0.032);
          vec3 nightCloud = mix(uCloudBaseCol, coolNightEdge, litFactor * 0.55);
          float lowSodiumBounce = exp(-h * 11.5) * (0.55 + 0.45 * edgeMask);
          nightCloud = mix(nightCloud, uCloudSunTint, clamp(lowSodiumBounce * 0.55, 0.0, 0.55));
          cloudCol = mix(cloudCol, nightCloud, nightMix);
        }

        // Melt only very low horizon clouds (dir.y < 0.18) smoothly into horizon haze so mid-sky clouds stay vivid
        float hazeBlend = (1.0 - smoothstep(0.02, 0.18, dir.y)) * 0.48;
        vec3 horizonMelt = mix(uFogHorizonColor, uFogSunColor, pow(max(clamp(sunCos, 0.0, 1.0), 0.0001), 3.0) * (1.0 - nightMix * 0.75));
        cloudCol = mix(cloudCol, horizonMelt, hazeBlend);

        // Keep cloud radiance cleanly bounded for crisp selective Bloom
        cloudCol = clamp(cloudCol, vec3(0.0), vec3(1.18));
        gl_FragColor = vec4(cloudCol, alpha);
      }
    `
  });
  mat.userData.__skipHeightFog = true;

  return { mat, uniforms };
}

// =============================================================================
// 2. MULTI-LAYER TERRAIN MATERIAL (SAKURA TOWN)
// =============================================================================
// Vertex attribute `aBlend`: vec4(plazaWeight, roadWeight, sandWeight, autumnHillWeight)
export function createTerrainMaterial(plazaTex, grassTex, sandTex) {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.93,
    metalness: 0.0
  });

  mat.customProgramCacheKey = () => 'sakura-terrain-splat-v1';
  mat.onBeforeCompile = shader => {
    shader.uniforms.uPlazaTex = { value: plazaTex };
    shader.uniforms.uGrassTex = { value: grassTex };
    shader.uniforms.uSandTex = { value: sandTex };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec4 aBlend;
        varying vec4 vBlend;
        varying vec3 vTerrainWorldPos;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vBlend = aBlend;
        vTerrainWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D uPlazaTex;
        uniform sampler2D uGrassTex;
        uniform sampler2D uSandTex;
        varying vec4 vBlend;
        varying vec3 vTerrainWorldPos;`
      )
      .replace(
        '#include <map_fragment>',
        `vec2 uvPlaza = vTerrainWorldPos.xz * 0.14;
        vec2 uvGrass = vTerrainWorldPos.xz * 0.075;
        vec2 uvSand  = vTerrainWorldPos.xz * 0.09;

        vec3 texPlaza = texture2D(uPlazaTex, uvPlaza).rgb;
        vec3 texGrass = texture2D(uGrassTex, uvGrass).rgb;
        vec3 texSand  = texture2D(uSandTex,  uvSand).rgb;

        // Subtle macro painterly meadow variation so wide grass slopes feel hand-painted
        float macroWave = sin(vTerrainWorldPos.x * 0.045) * cos(vTerrainWorldPos.z * 0.045);
        vec3 grassLush = texGrass * (0.94 + 0.08 * macroWave);
        // Warm autumn/moss tint for the north shrine hill
        vec3 hillTint = mix(grassLush * vec3(0.84, 0.93, 0.80), grassLush * vec3(1.06, 0.88, 0.72), 0.35);
        vec3 meadowCol = mix(grassLush, hillTint, clamp(vBlend.w, 0.0, 1.0));

        // Road stone slightly warmer and tighter-scaled than plaza flagstones
        vec3 roadCol = texture2D(uPlazaTex, vTerrainWorldPos.xz * 0.21).rgb * vec3(0.95, 0.92, 0.89);

        // Smooth feathering between biome zones (zero jagged polygon stripes)
        vec3 baseCol = meadowCol;
        baseCol = mix(baseCol, roadCol,  smoothstep(0.05, 0.95, vBlend.y));
        baseCol = mix(baseCol, texPlaza, smoothstep(0.05, 0.95, vBlend.x));
        baseCol = mix(baseCol, texSand,  smoothstep(0.05, 0.95, vBlend.z));

        // Subtle decorative concentric plaza stone inlay ring around fountain
        float rPlaza = length(vTerrainWorldPos.xz);
        float inlayRing = smoothstep(0.45, 0.0, abs(rPlaza - 10.5)) * vBlend.x;
        float inlayRing2 = smoothstep(0.55, 0.0, abs(rPlaza - 18.6)) * vBlend.x;
        baseCol = mix(baseCol, baseCol * vec3(0.86, 0.83, 0.80), (inlayRing + inlayRing2) * 0.55);

        diffuseColor.rgb *= baseCol;`
      );
  };

  return mat;
}

// =============================================================================
// 3. COASTAL OCEAN SHADER (UNIFIED GLOBAL_ATMO_UNIFORMS HORIZON HEIGHT+DIST FOG)
// =============================================================================
export function createOceanMaterial() {
  const uniforms = {
    uTime: { value: 0 },
    uShallowColor: { value: new THREE.Color(0x4ca1ac) },
    uDeepColor: { value: new THREE.Color(0x26587e) },
    uFoamColor: { value: new THREE.Color(0xffe8d2) },
    uSunDir: { value: new THREE.Vector3(-92, 19.5, 48).normalize() },
    uSunColor: { value: new THREE.Color(0xffb16e) },
    uFogColor: { value: new THREE.Color(0xe6a57e) },
    uFogDensity: { value: 0.0052 }
  };
  bindGlobalAtmoUniforms(uniforms, GLOBAL_ATMO_UNIFORMS);

  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      attribute float aWaterDepth;
      uniform float uTime;
      varying float vDepth;
      varying vec3 vWorldPos;
      varying float vWaveH;

      void main() {
        vDepth = aWaterDepth;
        vec3 pos = position;
        vec4 wp = modelMatrix * vec4(pos, 1.0);

        // Gentle layered coastal swells dampened near very shallow shoreline
        float swellScale = smoothstep(0.0, 2.5, aWaterDepth);
        float w1 = sin(wp.x * 0.14 + uTime * 1.45 + wp.z * 0.08) * 0.12;
        float w2 = cos(wp.z * 0.18 - uTime * 1.15 - wp.x * 0.06) * 0.09;
        float wave = (w1 + w2) * (0.35 + 0.65 * swellScale);
        pos.y += wave;
        vWaveH = wave;

        vec4 finalWorld = modelMatrix * vec4(pos, 1.0);
        vWorldPos = finalWorld.xyz;
        gl_Position = projectionMatrix * viewMatrix * finalWorld;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uShallowColor;
      uniform vec3 uDeepColor;
      uniform vec3 uFoamColor;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform float uWetness;
      ${ATMO_HEIGHT_FOG_UNIFORMS_GLSL}

      varying float vDepth;
      varying vec3 vWorldPos;
      varying float vWaveH;

      void main() {
        vec2 p = vWorldPos.xz;

        // Dual scrolling stylized anime ripple normal perturbation
        float r1 = sin(p.x * 0.55 + uTime * 1.7 + sin(p.y * 0.35 + uTime * 0.8));
        float r2 = cos(p.y * 0.62 - uTime * 1.4 + cos(p.x * 0.42 - uTime * 0.6));
        float r3 = sin((p.x + p.y) * 0.95 + uTime * 2.2);
        vec3 nRaw = vec3((r1 + r3 * 0.5) * 0.08, 1.0, (r2 - r3 * 0.5) * 0.08);
        float nLen = length(nRaw);
        vec3 n = nLen > 0.0001 ? (nRaw / nLen) : vec3(0.0, 1.0, 0.0);

        vec3 viewVec = cameraPosition - vWorldPos;
        float viewDist = length(viewVec);
        vec3 V = viewDist > 0.001 ? (viewVec / viewDist) : vec3(0.0, 1.0, 0.0);

        // Shallow turquoise -> deep coastal cerulean transition
        float depthT = smoothstep(0.08, 3.2, vDepth);
        vec3 waterCol = mix(uShallowColor, uDeepColor, depthT);

        // Subtle stylized caustic shimmer in shallow clear water
        float caustic = smoothstep(0.45, 0.95, (r1 * r2) * 0.5 + 0.5);
        waterCol += uShallowColor * caustic * (1.0 - depthT) * 0.24;

        // Fresnel sky sheen matching live Sky.js sampled horizon color
        float ndv = clamp(dot(n, V), 0.0, 0.9999);
        float fresnel = pow(max(1.0 - ndv, 0.0001), 3.4);
        vec3 skyRefl = mix(uFogHorizonColor, uShallowColor, 0.32);
        waterCol = mix(waterCol, skyRefl, fresnel * 0.46);

        // Crisp sun/moon glitter along reflection vector (zero-length guarded normalize)
        float lLen = length(uSunDir);
        vec3 L = lLen > 0.0001 ? (uSunDir / lLen) : vec3(0.0, 1.0, 0.0);
        vec3 hRaw = L + V;
        float hLen = length(hRaw);
        vec3 H = hLen > 0.0001 ? (hRaw / hLen) : vec3(0.0, 1.0, 0.0);
        float ndh = clamp(dot(n, H), 0.0, 0.9999);
        float specBroad = pow(max(ndh, 0.0001), 36.0) * 0.28;
        float specSparkle = smoothstep(0.982, 0.996, ndh) * (0.7 + 0.3 * r3) * 1.15;
        waterCol += uSunColor * (specBroad + specSparkle);

        // Animated coastal shoreline white foam bands
        float foamPhase = sin(vDepth * 7.5 - uTime * 2.6 + r1 * 1.4);
        float shoreLine = smoothstep(0.32, 0.02, vDepth);
        float waveBand = smoothstep(0.55, 0.92, foamPhase) * smoothstep(1.45, 0.15, vDepth);
        float foam = clamp(shoreLine * 0.85 + waveBand * 0.65, 0.0, 1.0);
        waterCol = mix(waterCol, uFoamColor, foam * 0.82);

        // Soft alpha fade right at the wet sand contact line
        float alpha = clamp(smoothstep(0.0, 0.35, vDepth) * 0.72 + 0.24 + foam * 0.35, 0.0, 0.95);

        // Unified horizon-sampled height + distance aerial perspective fog
        waterCol = applyAtmoHeightDistanceFog(waterCol, vWorldPos);

        gl_FragColor = vec4(waterCol, alpha);
      }
    `
  });

  return { mat, uniforms };
}

// =============================================================================
// 4. FOUNTAIN BASIN ANIMATED RIPPLE WATER SHADER
// =============================================================================
export function createFountainWaterMaterial() {
  const uniforms = {
    uTime: { value: 0 },
    uTint: { value: new THREE.Color(0x4fd1f5) },
    uRim: { value: new THREE.Color(0xe0f7ff) }
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uTint;
      uniform vec3 uRim;
      varying vec2 vUv;

      void main() {
        vec2 centered = (vUv - 0.5) * 2.0;
        float r = length(centered);
        float ring1 = sin(r * 22.0 - uTime * 4.5) * 0.5 + 0.5;
        float ring2 = sin(r * 13.0 - uTime * 3.1 + atan(centered.y, centered.x) * 3.0) * 0.5 + 0.5;
        float highlight = smoothstep(0.68, 0.96, ring1 * 0.7 + ring2 * 0.3);
        float centerFoam = smoothstep(0.32, 0.08, r) * 0.55;
        float edgeFoam = smoothstep(0.86, 0.98, r) * 0.35;

        vec3 col = mix(uTint * 0.78, uTint * 1.08, smoothstep(1.0, 0.0, r));
        col = mix(col, uRim, clamp(highlight * 0.38 + centerFoam + edgeFoam, 0.0, 0.9));
        gl_FragColor = vec4(col, 0.88);
      }
    `
  });

  return { mat, uniforms };
}

// =============================================================================
// 5. WIND-SWAYING FOLIAGE ENHANCER (INSTANCED GRASS/FLOWERS & SAKURA CANOPIES)
// =============================================================================
export function injectWindSway(material, windUniform, amplitude = 0.14, speed = 2.1, heightStart = 0.05) {
  material.customProgramCacheKey = () => `wind-sway-${amplitude.toFixed(2)}-${speed.toFixed(2)}`;
  material.onBeforeCompile = shader => {
    shader.uniforms.uWindTime = windUniform;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uWindTime;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        float swayMask = smoothstep(${heightStart.toFixed(3)}, ${(heightStart + 0.65).toFixed(3)}, position.y);
        #ifdef USE_INSTANCING
          vec3 wOrigin = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
        #else
          vec3 wOrigin = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        #endif
        float gust = sin(uWindTime * ${speed.toFixed(2)} + wOrigin.x * 0.22 + wOrigin.z * 0.18);
        float gust2 = cos(uWindTime * ${(speed * 0.73).toFixed(2)} + wOrigin.z * 0.28);
        transformed.x += gust * ${amplitude.toFixed(3)} * swayMask;
        transformed.z += gust2 * ${(amplitude * 0.65).toFixed(3)} * swayMask;`
      );
  };
  return material;
}

// =============================================================================
// 6. SHINKAI TWO-TONE SOFT CUMULUS CLOUD MATERIAL (LEGACY PUFFS COMPATIBILITY)
// =============================================================================
export function createAnimeCloudMaterial() {
  const uniforms = {
    uTopColor: { value: new THREE.Color(0xffffff) },
    uBottomColor: { value: new THREE.Color(0xc5def8) },
    uOpacity: { value: 0.92 }
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    fog: false,
    vertexShader: /* glsl */ `
      varying vec3 vNormalDir;
      varying vec3 vViewDir;
      void main() {
        vec3 nRaw = mat3(modelMatrix) * normal;
        float nLen = length(nRaw);
        vNormalDir = nLen > 0.0001 ? (nRaw / nLen) : vec3(0.0, 1.0, 0.0);
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vec3 vRaw = -mvPos.xyz;
        float vLen = length(vRaw);
        vViewDir = vLen > 0.0001 ? (vRaw / vLen) : vec3(0.0, 0.0, 1.0);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uTopColor;
      uniform vec3 uBottomColor;
      uniform float uOpacity;
      varying vec3 vNormalDir;
      varying vec3 vViewDir;

      void main() {
        float nLen = length(vNormalDir);
        vec3 n = nLen > 0.0001 ? (vNormalDir / nLen) : vec3(0.0, 1.0, 0.0);
        float vLen = length(vViewDir);
        vec3 v = vLen > 0.0001 ? (vViewDir / vLen) : vec3(0.0, 0.0, 1.0);
        float up = smoothstep(-0.35, 0.55, n.y);
        vec3 col = mix(uBottomColor, uTopColor, up);
        // Soft painterly edge feathering so cumulus puffs blend softly into the sky
        float edge = clamp(abs(dot(n, v)), 0.0, 1.0);
        float alpha = smoothstep(0.06, 0.52, edge) * uOpacity;
        gl_FragColor = vec4(col, alpha);
      }
    `
  });

  return { mat, uniforms };
}
