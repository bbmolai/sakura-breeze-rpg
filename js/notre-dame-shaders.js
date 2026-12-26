// Custom GLSL shaders for 《巴黎圣母院 · 塞纳星穹圣殿》
// - Smooth-blended Parisian ground shader (Parvis granite cobbles, riverside lawn, stone quays)
//   with Phase 2 Rainy Night wetness (FBM rain-puddle patches + darkened wet cobbles + specular sodium gleam)
// - Shimmering Parisian River Seine water shader synced to GLOBAL_ATMO_UNIFORMS horizon height+distance fog
// - Additive Fresnel-faded chromatic Tyndall volumetric god-ray light shafts
// - NaN-guarded pow()/normalize() across all shaders for UnrealBloomPass safety!

import * as THREE from 'three';
import {
  ATMO_HEIGHT_FOG_UNIFORMS_GLSL,
  GLOBAL_ATMO_UNIFORMS,
  bindGlobalAtmoUniforms
} from './world-shaders.js';

export function createNotreDameGroundMaterial(cobbleTex, grassTex) {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.90,
    metalness: 0.02
  });

  mat.customProgramCacheKey = () => 'notre-dame-ground-splat-v2';
  mat.onBeforeCompile = shader => {
    shader.uniforms.uCobbleTex = { value: cobbleTex };
    shader.uniforms.uGrassTex = { value: grassTex };
    shader.uniforms.uWetness = GLOBAL_ATMO_UNIFORMS.uWetness;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec4 aBlend;
        varying vec4 vBlend;
        varying vec3 vNDWorldPos;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vBlend = aBlend;
        vNDWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D uCobbleTex;
        uniform sampler2D uGrassTex;
        uniform float uWetness;
        varying vec4 vBlend;
        varying vec3 vNDWorldPos;

        float ndHash21(vec2 p) {
          vec3 p3 = fract(vec3(p.xyx) * 0.1031);
          p3 += dot(p3, p3.yzx + 33.33);
          return fract((p3.x + p3.y) * p3.z);
        }

        float ndValueNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(ndHash21(i), ndHash21(i + vec2(1.0, 0.0)), u.x),
            mix(ndHash21(i + vec2(0.0, 1.0)), ndHash21(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }

        float ndPuddleFbm(vec2 p) {
          float v = 0.0;
          float a = 0.55;
          mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
          for (int i = 0; i < 3; i++) {
            v += a * ndValueNoise(p);
            p = rot * p * 2.05 + vec2(7.3, 13.1);
            a *= 0.48;
          }
          return v / 0.9966;
        }`
      )
      .replace(
        '#include <map_fragment>',
        `vec2 uvCobble = vNDWorldPos.xz * 0.16;
        vec2 uvGrass  = vNDWorldPos.xz * 0.09;

        vec3 texCobble = texture2D(uCobbleTex, uvCobble).rgb;
        vec3 texGrass  = texture2D(uGrassTex, uvGrass).rgb;
        // Soft sunlit warm Parisian garden lawn tint
        vec3 parkGrass = texGrass * vec3(0.88, 0.96, 0.80);
        // Subtle darker warm river embankment wet-stone tint
        vec3 quayStone = texCobble * vec3(0.86, 0.82, 0.77);

        vec3 baseCol = mix(parkGrass, texCobble, smoothstep(0.05, 0.95, vBlend.x));
        baseCol = mix(baseCol, quayStone, smoothstep(0.05, 0.95, vBlend.y));
        // Subtle warm golden inlay stripes across the Parvis Notre-Dame
        float stripX = smoothstep(0.32, 0.0, abs(mod(vNDWorldPos.x + 4.0, 8.0) - 4.0));
        float parvisZone = vBlend.x * step(10.0, vNDWorldPos.z) * step(vNDWorldPos.z, 42.0) * step(abs(vNDWorldPos.x), 24.0);
        baseCol = mix(baseCol, baseCol * vec3(1.06, 1.03, 0.96), stripX * parvisZone * 0.25);

        // Post-rain Parisian wetness: gently darken wet granite cobbles & puddle depressions
        float ndWetMap = clamp(uWetness, 0.0, 1.0);
        if (ndWetMap > 0.001) {
          float ndStoneW = clamp(vBlend.x + vBlend.y, 0.0, 1.0);
          float ndPuddleAl = smoothstep(0.42, 0.76, ndPuddleFbm(vNDWorldPos.xz * 0.13));
          float cobbleDark = mix(1.0, 0.72, ndWetMap * 0.75 * (0.85 + 0.25 * ndPuddleAl));
          float grassDark = mix(1.0, 0.84, ndWetMap * 0.65);
          baseCol *= mix(grassDark, cobbleDark, ndStoneW);
        }

        diffuseColor.rgb *= baseCol;`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        {
          float ndWetR = clamp(uWetness, 0.0, 1.0);
          if (ndWetR > 0.001) {
            float ndStoneMask = clamp(vBlend.x + vBlend.y, 0.0, 1.0);
            float ndPuddle = smoothstep(0.44, 0.75, ndPuddleFbm(vNDWorldPos.xz * 0.13));
            float ndMicro = 0.84 + 0.16 * ndPuddleFbm(vNDWorldPos.xz * 0.58);
            // Damp Parvis granite cobbles drop toward 0.22; shallow rainwater puddles drop to ~0.11 for crisp 2000K sodium gleam
            float cobbleTarget = mix(0.24, 0.11, ndPuddle) * ndMicro;
            float stoneRough = mix(roughnessFactor, cobbleTarget, ndWetR * 0.78);
            float grassRough = mix(roughnessFactor, 0.56, ndWetR * 0.52);
            roughnessFactor = clamp(mix(grassRough, stoneRough, ndStoneMask), 0.08, 1.0);
          }
        }`
      );
  };

  return mat;
}

export function createSeineRiverMaterial() {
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
      uniform float uTime;
      varying vec3 vWorldPos;
      void main() {
        vec3 pos = position;
        vec4 wp = modelMatrix * vec4(pos, 1.0);
        float w1 = sin(wp.x * 0.16 - uTime * 1.45 + wp.z * 0.12) * 0.065;
        float w2 = cos(wp.z * 0.22 + uTime * 1.05 - wp.x * 0.08) * 0.045;
        pos.y += w1 + w2;
        vec4 finalW = modelMatrix * vec4(pos, 1.0);
        vWorldPos = finalW.xyz;
        gl_Position = projectionMatrix * viewMatrix * finalW;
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

      varying vec3 vWorldPos;

      void main() {
        vec2 p = vWorldPos.xz;
        // Flowing river current drifting West -> East
        float r1 = sin(p.x * 0.52 - uTime * 1.85 + sin(p.y * 0.42 + uTime * 0.6));
        float r2 = cos(p.y * 0.75 + uTime * 1.15 - p.x * 0.18);
        float r3 = sin((p.x * 0.8 + p.y * 1.1) - uTime * 2.2);
        vec3 nRaw = vec3((r1 + r3 * 0.4) * 0.075, 1.0, (r2 - r3 * 0.4) * 0.075);
        float nLen = length(nRaw);
        vec3 n = nLen > 0.0001 ? (nRaw / nLen) : vec3(0.0, 1.0, 0.0);

        vec3 vv = cameraPosition - vWorldPos;
        float dist = length(vv);
        vec3 V = dist > 0.001 ? (vv / dist) : vec3(0.0, 1.0, 0.0);

        // Quay bank proximity gives gentle emerald shallow sheen & crisp white ripple line
        float bankDist = min(abs(p.y - 47.0), abs(p.y - 72.0));
        float edgeMask = step(46.0, p.y) * step(p.y, 73.0);
        float shallowT = edgeMask * (1.0 - smoothstep(0.0, 6.5, bankDist));
        vec3 waterCol = mix(uDeepColor, uShallowColor, shallowT * 0.78 + 0.12);

        // Grazing Fresnel reflects live Sky.js horizon & sun-side warm sky scatter
        float lLen = length(uSunDir);
        vec3 L = lLen > 0.0001 ? (uSunDir / lLen) : vec3(0.0, 1.0, 0.0);
        vec3 reflDir = reflect(-V, n);
        float reflSun = clamp(dot(reflDir, L), 0.0, 1.0);
        vec3 skyReflCol = mix(uFogHorizonColor, uFogSunColor, pow(max(reflSun, 0.0001), 3.0) * clamp(uFogWarmth, 0.0, 1.0));

        float ndv = clamp(dot(n, V), 0.0, 0.9999);
        float fresnel = pow(max(1.0 - ndv, 0.0001), 3.2);
        waterCol = mix(waterCol, mix(skyReflCol, uShallowColor, 0.28), fresnel * 0.54);

        vec3 hRaw = L + V;
        float hLen = length(hRaw);
        vec3 H = hLen > 0.0001 ? (hRaw / hLen) : vec3(0.0, 1.0, 0.0);
        float ndh = clamp(dot(n, H), 0.0, 0.9999);
        float spec = pow(max(ndh, 0.0001), 42.0) * 0.36;
        float sparkle = smoothstep(0.985, 0.997, ndh) * (0.7 + 0.3 * r3) * 1.10;
        waterCol += uSunColor * (spec + sparkle);

        // Subtle warm 2000K Parisian quay sodium reflection ripples on Rainy Night
        float wetNight = clamp(uWetness, 0.0, 1.0);
        if (wetNight > 0.001) {
          float quayGlow = edgeMask * exp(-bankDist * 0.22) * (0.45 + 0.55 * smoothstep(0.35, 0.95, r1 * 0.5 + 0.5));
          waterCol += vec3(1.0, 0.44, 0.12) * quayGlow * wetNight * 0.26;
        }

        float quayFoam = edgeMask * smoothstep(1.3, 0.0, bankDist) * (0.55 + 0.45 * sin(p.x * 0.9 - uTime * 2.5));
        waterCol = mix(waterCol, uFoamColor, quayFoam * 0.55);

        // Unified horizon-sampled height + distance aerial perspective fog (with titleAtmo fallback)
        waterCol = applyAtmoHeightDistanceFog(waterCol, vWorldPos);

        gl_FragColor = vec4(waterCol, 0.88);
      }
    `
  });

  return { mat, uniforms };
}

// Chromatic volumetric Tyndall god-ray light shaft streaming from Gothic Rose Windows!
export function createTyndallGodRayMaterial(tintHex = 0xffe4a8) {
  const uniforms = {
    uColor: { value: new THREE.Color(tintHex) },
    uTime: { value: 0 },
    uOpacity: { value: 0.22 }
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vNormalW;
      varying vec3 vPosW;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vPosW = wp.xyz;
        vec3 nwRaw = mat3(modelMatrix) * normal;
        float nwLen = length(nwRaw);
        vNormalW = nwLen > 0.0001 ? (nwRaw / nwLen) : vec3(0.0, 1.0, 0.0);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uTime;
      uniform float uOpacity;
      varying vec2 vUv;
      varying vec3 vNormalW;
      varying vec3 vPosW;

      void main() {
        vec3 vv = cameraPosition - vPosW;
        float vLen = length(vv);
        vec3 V = vLen > 0.001 ? (vv / vLen) : vec3(0.0, 1.0, 0.0);
        float nLen = length(vNormalW);
        vec3 N = nLen > 0.001 ? (vNormalW / nLen) : vec3(0.0, 1.0, 0.0);

        float edgeFade = pow(max(abs(dot(N, V)), 0.0001), 1.85);
        // Strongest near rose window (uv.y = 1.0), softly dissipating onto cathedral nave floor (uv.y = 0.0)
        float lenFade = smoothstep(0.0, 0.28, vUv.y) * smoothstep(1.0, 0.84, vUv.y);
        float dustShimmer = 0.82 + 0.18 * sin(vUv.y * 18.0 - uTime * 0.9 + vUv.x * 12.5);
        float alpha = edgeFade * lenFade * uOpacity * dustShimmer;
        gl_FragColor = vec4(uColor * (1.15 + 0.25 * vUv.y), clamp(alpha, 0.0, 0.45));
      }
    `
  });

  return { mat, uniforms };
}

/**
 * Enhances Blender-exported Cathedral_Limestone PBR material using its packed UV1 occlusionTexture:
 * - R channel: Cycles baked self/scene AO (handled natively by Three.js aoMap on uv1)
 * - G channel: Curvature / beveled arris edge-wear highlight (brightens worn limestone edges)
 * - B channel: Vertical Parisian rain streaks & lower 0..2.6m mossy damp weathering
 * - Plus GLOBAL_ATMO_UNIFORMS.uWetness post-rain darkening & gloss sheen on Rainy Night!
 * Idempotent and safely chains BEFORE renderer.js CSM + HeightFog hooks.
 */
export function enhanceCathedralLimestoneMaterial(mat) {
  if (!mat || (!mat.isMeshStandardMaterial && !mat.isMeshPhysicalMaterial)) return mat;
  if (!mat.aoMap) return mat;
  mat.userData = mat.userData || {};
  if (mat.userData.__cathedralWeatheringPatched) return mat;

  const prevCompile =
    typeof mat.onBeforeCompile === 'function' &&
    mat.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile
      ? mat.onBeforeCompile
      : null;
  const prevCacheKey =
    typeof mat.customProgramCacheKey === 'function' &&
    mat.customProgramCacheKey !== THREE.Material.prototype.customProgramCacheKey
      ? mat.customProgramCacheKey
      : null;

  mat.onBeforeCompile = function (shader, rendererArg) {
    if (prevCompile) prevCompile.call(this, shader, rendererArg);
    shader.uniforms.uWetness = GLOBAL_ATMO_UNIFORMS.uWetness;

    if (!shader.vertexShader.includes('varying vec3 vCathWPos')) {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vCathWPos;`
        )
        .replace(
          '#include <project_vertex>',
          `#include <project_vertex>
          vCathWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
        );
    }

    if (!shader.fragmentShader.includes('vCathWPos')) {
      const wetDecl = shader.fragmentShader.includes('uniform float uWetness')
        ? ''
        : 'uniform float uWetness;\n';
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vCathWPos;
          ${wetDecl}`
        )
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
          #ifdef USE_AOMAP
          {
            vec3 ndMask = texture2D(aoMap, vAoMapUv).rgb;
            // G: subtle sunlit pale chisel edge-wear on 2-5cm beveled limestone arrises
            float curvWear = smoothstep(0.28, 0.88, ndMask.g);
            diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.13, 1.11, 1.08), curvWear * 0.55);
            // B: vertical rainwater streaks + lower stone base moss/water stain (y < 2.6m)
            float weath = clamp(ndMask.b, 0.0, 1.0);
            float baseMossBand = 1.0 - smoothstep(0.35, 2.75, vCathWPos.y);
            vec3 rainCol = diffuseColor.rgb * vec3(0.76, 0.74, 0.71);
            vec3 mossCol = diffuseColor.rgb * vec3(0.58, 0.64, 0.50);
            vec3 stainCol = mix(rainCol, mossCol, baseMossBand * 0.72);
            diffuseColor.rgb = mix(diffuseColor.rgb, stainCol, weath * 0.62);
            // Rainy Night damp stone darkening
            float wetD = clamp(uWetness, 0.0, 1.0);
            diffuseColor.rgb *= mix(1.0, 0.80, wetD * (0.45 + 0.45 * weath));
          }
          #endif`
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
          {
            float wetR = clamp(uWetness, 0.0, 1.0);
            if (wetR > 0.001) {
              roughnessFactor = clamp(mix(roughnessFactor, roughnessFactor * 0.42, wetR * 0.65), 0.14, 1.0);
            }
          }`
        );
    }
  };

  mat.customProgramCacheKey = function () {
    const base = prevCacheKey ? prevCacheKey.call(this) : '';
    return base ? `${base}|ndweath1` : 'ndweath1';
  };

  mat.userData.__cathedralWeatheringPatched = true;
  mat.needsUpdate = true;
  return mat;
}
