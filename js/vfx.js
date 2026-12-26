// Stage 4+ High-Craft Anime VFX Engine (js/vfx.js):
// - Electro Starlight Gemini Suite: Homing electro orbs, jagged chain lightning arcs,
//   4th-hit sky thunder-star, Hold-E ground thunder reticle, multi-stage 天穹落雷 thunderbolt + crater,
//   enemy 感电雷印 floating sigil, and volumetric-style GLSL 星穹煌雷炮 sustained beam + helical arcs
// - Full compatibility with forms 2-5: crescent slashes, 512px themed magic circles, petals/bubbles/embers/bolts
// Note: Every custom GLSL shader guards pow() & normalize() to stay 100% NaN-safe for UnrealBloomPass.

import * as THREE from 'three';

const SLASH_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SLASH_FRAGMENT_SHADER = /* glsl */ `
  uniform float uProgress;
  uniform vec3 uPrimaryColor;
  uniform vec3 uCoreColor;
  varying vec2 vUv;

  void main() {
    float x = vUv.x;
    float y = vUv.y;

    float endTaper = sin(clamp(x, 0.0, 1.0) * 3.14159265);
    float radialMask = smoothstep(0.0, 0.42, y) * smoothstep(1.0, 0.86, y);

    float head = uProgress * 1.45;
    float tail = max(0.0, uProgress * 1.35 - 0.58);
    float sweep = smoothstep(tail, tail + 0.26, x) * smoothstep(head + 0.06, head - 0.12, x);

    float lifeFade = 1.0 - smoothstep(0.55, 1.0, uProgress);
    float alpha = endTaper * radialMask * sweep * lifeFade;
    if (alpha < 0.015) discard;

    float edgeHighlight = pow(max(y, 0.0001), 2.4);
    vec3 col = mix(uPrimaryColor * 1.15, uCoreColor * 1.55, edgeHighlight * 0.82);

    gl_FragColor = vec4(col, alpha * 0.92);
  }
`;

// Volumetric-feeling Starlight Violet-Blue Sustained Lightning Beam Shader (100% NaN-safe)
const BEAM_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vViewNormal;
  varying vec3 vViewPos;
  void main() {
    vUv = uv;
    vViewNormal = normalize(normalMatrix * normal);
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vViewPos = -mvPos.xyz;
    gl_Position = projectionMatrix * mvPos;
  }
`;

const BEAM_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uIntensity;
  uniform float uIsCore;
  uniform vec3 uColorA;
  uniform vec3 uColorB;
  varying vec2 vUv;
  varying vec3 vViewNormal;
  varying vec3 vViewPos;

  void main() {
    // Cylinder UV: vUv.y runs along beam length [0 muzzle .. 1 tip], vUv.x wraps circumference
    float along = vUv.y;
    float around = vUv.x * 6.2831853;

    // Soft root & distant tip taper
    float lenMask = smoothstep(0.0, 0.04, along) * smoothstep(1.0, 0.90, along);

    // View-space facing factor gives crisp volumetric core & silky outer plasma falloff
    float nLen = length(vViewNormal);
    float vLen = length(vViewPos);
    vec3 N = (nLen > 0.0001) ? (vViewNormal / nLen) : vec3(0.0, 0.0, 1.0);
    vec3 V = (vLen > 0.0001) ? (vViewPos / vLen) : vec3(0.0, 0.0, 1.0);
    float facing = abs(dot(N, V));

    // High-voltage electric lightning plasma veins tearing along the beam shaft
    float flow1 = sin(along * 38.0 - uTime * 46.0 + sin(around * 3.0 + along * 14.0) * 1.6) * 0.5 + 0.5;
    float flow2 = sin(along * 74.0 - uTime * 68.0 - around * 5.0) * 0.5 + 0.5;
    float helix = sin(around * 3.0 + along * 28.0 - uTime * 36.0) * 0.5 + 0.5;
    float boltCrack = pow(max(sin(around * 4.0 - along * 44.0 + uTime * 52.0) * 0.5 + 0.5, 0.0001), 4.0);
    float energy = clamp(flow1 * 0.48 + flow2 * 0.28 + helix * 0.34 + boltCrack * 0.55, 0.0, 1.45);

    float radialFalloff;
    vec3 col;
    float alpha;
    if (uIsCore > 0.5) {
      radialFalloff = pow(max(facing, 0.0001), 0.68);
      col = mix(uColorB, vec3(1.0, 0.96, 1.0), 0.66 + energy * 0.26) * (1.72 + energy * 0.42);
      alpha = lenMask * radialFalloff * (0.88 + flow1 * 0.12) * uIntensity;
    } else {
      radialFalloff = pow(max(facing, 0.0001), 1.48);
      vec3 bandCol = mix(uColorA, uColorB, smoothstep(0.20, 0.82, helix + boltCrack * 0.45));
      col = bandCol * (1.28 + energy * 0.68) + vec3(1.0, 0.86, 1.0) * boltCrack * 0.55;
      alpha = lenMask * radialFalloff * (0.36 + energy * 0.46) * uIntensity;
    }

    if (alpha < 0.01) discard;
    gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.96));
  }
`;

// Build a tapered curved crescent mesh in XZ plane centered at origin
function createCrescentSlashGeometry(innerR, outerR, arcAngle, segs = 28) {
  const positions = [];
  const uvs = [];
  const indices = [];

  for (let i = 0; i <= segs; i++) {
    const u = i / segs;
    const ang = -arcAngle * 0.5 + u * arcAngle;
    const taper = Math.sin(u * Math.PI);
    const curInner = outerR - (outerR - innerR) * (0.22 + 0.78 * taper);
    const sa = Math.sin(ang);
    const ca = Math.cos(ang);

    positions.push(sa * curInner, 0, ca * curInner);
    uvs.push(u, 0);

    positions.push(sa * outerR, 0, ca * outerR);
    uvs.push(u, 1);

    if (i < segs) {
      const base = i * 2;
      indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

// Build a 4-pointed star flat geometry for hit sparks & cosmic motes
function createStarSparkGeometry(size = 0.22) {
  const s = new THREE.Shape();
  const inner = size * 0.22;
  s.moveTo(0, size);
  s.quadraticCurveTo(inner * 0.5, inner * 0.5, size, 0);
  s.quadraticCurveTo(inner * 0.5, -inner * 0.5, 0, -size);
  s.quadraticCurveTo(-inner * 0.5, -inner * 0.5, -size, 0);
  s.quadraticCurveTo(-inner * 0.5, inner * 0.5, 0, size);
  return new THREE.ShapeGeometry(s, 4);
}

// Build curved sakura petal geometry for Sakura skill vortex
function createVfxPetalGeometry() {
  const s = new THREE.Shape();
  s.moveTo(0, -0.15);
  s.bezierCurveTo(0.11, -0.06, 0.13, 0.08, 0.04, 0.16);
  s.lineTo(0, 0.10);
  s.lineTo(-0.04, 0.16);
  s.bezierCurveTo(-0.13, 0.08, -0.11, -0.06, 0, -0.15);
  return new THREE.ShapeGeometry(s, 4);
}

// Cached 512x512 procedural high-craft Magic Circle CanvasTextures per resonance theme
const magicCircleCache = {};
let electroReticleTexCache = null;
let scorchCraterTexCache = null;
let stormCloudTexCache = null;

function getStormCloudTexture() {
  if (stormCloudTexCache) return stormCloudTexCache;
  const cv = document.createElement('canvas');
  cv.width = 512;
  cv.height = 512;
  const ctx = cv.getContext('2d');
  const cx = 256, cy = 256;
  ctx.clearRect(0, 0, 512, 512);

  // Soft painterly billowing thundercloud puffs with zero polygonal silhouette
  const puffs = [
    [0, 0, 195, 'rgba(34, 10, 68, 0.78)'],
    [-78, -28, 138, 'rgba(26, 7, 54, 0.72)'],
    [82, -22, 142, 'rgba(42, 13, 82, 0.72)'],
    [-46, 56, 130, 'rgba(30, 8, 62, 0.68)'],
    [60, 48, 128, 'rgba(48, 16, 92, 0.65)'],
    [0, -64, 122, 'rgba(22, 6, 46, 0.66)']
  ];
  puffs.forEach(([ox, oy, rad, col]) => {
    const g = ctx.createRadialGradient(cx + ox, cy + oy, rad * 0.08, cx + ox, cy + oy, rad);
    g.addColorStop(0.0, col);
    g.addColorStop(0.55, col.replace(/[\d.]+\)$/, '0.35)'));
    g.addColorStop(1.0, 'rgba(22, 6, 46, 0.0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx + ox, cy + oy, rad, 0, Math.PI * 2);
    ctx.fill();
  });

  // Subtle interior electric-violet cloud lightning illumination
  const coreG = ctx.createRadialGradient(cx, cy, 8, cx, cy, 128);
  coreG.addColorStop(0.0, 'rgba(232, 121, 249, 0.52)');
  coreG.addColorStop(0.45, 'rgba(147, 51, 234, 0.24)');
  coreG.addColorStop(1.0, 'rgba(147, 51, 234, 0.0)');
  ctx.fillStyle = coreG;
  ctx.beginPath();
  ctx.arc(cx, cy, 128, 0, Math.PI * 2);
  ctx.fill();

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  stormCloudTexCache = tex;
  return tex;
}

function getElectroReticleTexture() {
  if (electroReticleTexCache) return electroReticleTexCache;
  const cv = document.createElement('canvas');
  cv.width = 512;
  cv.height = 512;
  const ctx = cv.getContext('2d');
  const cx = 256, cy = 256;
  ctx.clearRect(0, 0, 512, 512);

  // Translucent high-voltage amethyst-purple radial zone aura
  const bg = ctx.createRadialGradient(cx, cy, 24, cx, cy, 244);
  bg.addColorStop(0.0, 'rgba(250, 232, 255, 0.34)');
  bg.addColorStop(0.45, 'rgba(168, 85, 247, 0.20)');
  bg.addColorStop(0.88, 'rgba(217, 70, 239, 0.28)');
  bg.addColorStop(1.0, 'rgba(147, 51, 234, 0.0)');
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.arc(cx, cy, 244, 0, Math.PI * 2);
  ctx.fill();

  // Outer perimeter ring + segmented dashed compass arc
  ctx.strokeStyle = '#d8b4fe';
  ctx.lineWidth = 4.6;
  ctx.beginPath();
  ctx.arc(cx, cy, 232, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = '#e879f9';
  ctx.lineWidth = 2.8;
  ctx.setLineDash([20, 12]);
  ctx.beginPath();
  ctx.arc(cx, cy, 206, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  // Inner sharp 8-point Electro Star
  ctx.strokeStyle = '#fdf4ff';
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  for (let i = 0; i <= 16; i++) {
    const a = (i / 16) * Math.PI * 2 - Math.PI / 2;
    const r = i % 2 === 0 ? 174 : 78;
    if (i === 0) ctx.moveTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    else ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
  }
  ctx.stroke();

  // 4 cardinal lightning chevron brackets
  for (let i = 0; i < 4; i++) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate((i * Math.PI) / 2);
    ctx.strokeStyle = '#f5d0fe';
    ctx.lineWidth = 3.8;
    ctx.beginPath();
    ctx.moveTo(0, -242);
    ctx.lineTo(0, -196);
    ctx.moveTo(-14, -214);
    ctx.lineTo(0, -196);
    ctx.lineTo(14, -214);
    ctx.stroke();
    ctx.restore();
  }

  // Central impact crosshair dot
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(cx, cy, 10, 0, Math.PI * 2);
  ctx.fill();

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  electroReticleTexCache = tex;
  return tex;
}

function getScorchCraterTexture() {
  if (scorchCraterTexCache) return scorchCraterTexCache;
  const cv = document.createElement('canvas');
  cv.width = 256;
  cv.height = 256;
  const ctx = cv.getContext('2d');
  const cx = 128, cy = 128;
  ctx.clearRect(0, 0, 256, 256);

  // Darkened charred center + glowing amethyst-magenta lightning fracture veins
  const g = ctx.createRadialGradient(cx, cy, 4, cx, cy, 118);
  g.addColorStop(0.0, 'rgba(253, 244, 255, 0.94)');
  g.addColorStop(0.20, 'rgba(192, 38, 211, 0.78)');
  g.addColorStop(0.56, 'rgba(38, 12, 68, 0.64)');
  g.addColorStop(1.0, 'rgba(24, 6, 46, 0.0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(cx, cy, 118, 0, Math.PI * 2);
  ctx.fill();

  // Radiating branching ground lightning cracks
  for (let i = 0; i < 12; i++) {
    let ang = (i / 12) * Math.PI * 2 + (i % 2) * 0.14;
    let r = 8;
    ctx.strokeStyle = i % 2 === 0 ? 'rgba(245, 208, 254, 0.94)' : 'rgba(217, 70, 239, 0.88)';
    ctx.lineWidth = i % 2 === 0 ? 2.8 : 1.9;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(ang) * r, cy + Math.sin(ang) * r);
    for (let s = 1; s <= 5; s++) {
      r = 12 + s * 20;
      ang += ((i * 7 + s * 13) % 5 - 2) * 0.11;
      ctx.lineTo(cx + Math.cos(ang) * r, cy + Math.sin(ang) * r);
    }
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  scorchCraterTexCache = tex;
  return tex;
}

function getMagicCircleTexture(theme, primaryHex, trimHex) {
  if (magicCircleCache[theme]) return magicCircleCache[theme];
  const cv = document.createElement('canvas');
  cv.width = 512;
  cv.height = 512;
  const ctx = cv.getContext('2d');
  const cx = 256, cy = 256;

  ctx.clearRect(0, 0, 512, 512);

  const bg = ctx.createRadialGradient(cx, cy, 18, cx, cy, 240);
  bg.addColorStop(0.0, 'rgba(255,255,255,0.22)');
  bg.addColorStop(0.55, 'rgba(255,255,255,0.08)');
  bg.addColorStop(0.92, 'rgba(255,255,255,0.16)');
  bg.addColorStop(1.0, 'rgba(255,255,255,0.0)');
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.arc(cx, cy, 240, 0, Math.PI * 2);
  ctx.fill();

  const pCol = new THREE.Color(primaryHex).getStyle();
  const tCol = new THREE.Color(trimHex).getStyle();

  ctx.strokeStyle = pCol;
  ctx.lineWidth = 4.5;
  ctx.beginPath();
  ctx.arc(cx, cy, 232, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = tCol;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.arc(cx, cy, 212, 0, Math.PI * 2);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(cx, cy, 146, 0, Math.PI * 2);
  ctx.stroke();

  const tickCount = theme === 'sakura' ? 20 : 24;
  for (let i = 0; i < tickCount; i++) {
    const a = (i / tickCount) * Math.PI * 2;
    const r1 = 212;
    const r2 = i % 2 === 0 ? 232 : 223;
    ctx.strokeStyle = i % 2 === 0 ? '#ffffff' : tCol;
    ctx.lineWidth = i % 2 === 0 ? 2.5 : 1.5;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
    ctx.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2);
    ctx.stroke();
  }

  if (theme === 'sakura') {
    for (let i = 0; i < 5; i++) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate((i / 5) * Math.PI * 2);
      ctx.strokeStyle = i % 2 === 0 ? '#ffffff' : pCol;
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.moveTo(0, -28);
      ctx.bezierCurveTo(64, -78, 72, -162, 14, -196);
      ctx.lineTo(0, -172);
      ctx.lineTo(-14, -196);
      ctx.bezierCurveTo(-72, -162, -64, -78, 0, -28);
      ctx.stroke();
      ctx.restore();
    }
  } else if (theme === 'ocean') {
    for (let r = 68; r <= 185; r += 36) {
      ctx.strokeStyle = r === 140 ? '#ffffff' : tCol;
      ctx.lineWidth = 2.4;
      ctx.setLineDash([14, 10]);
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      ctx.strokeStyle = '#e0f7ff';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * 48, cy + Math.sin(a) * 48);
      ctx.lineTo(cx + Math.cos(a) * 204, cy + Math.sin(a) * 204);
      ctx.stroke();
    }
  } else if (theme === 'crimson') {
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const aNext = ((i + 3) / 8) * Math.PI * 2;
      ctx.strokeStyle = i % 2 === 0 ? tCol : pCol;
      ctx.lineWidth = 3.0;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * 202, cy + Math.sin(a) * 202);
      ctx.lineTo(cx + Math.cos(aNext) * 202, cy + Math.sin(aNext) * 202);
      ctx.stroke();
    }
  } else if (theme === 'thunder' || theme === 'electro') {
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    for (let i = 0; i <= 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const r = i % 2 === 0 ? 206 : 112;
      if (i === 0) ctx.moveTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
      else ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    }
    ctx.stroke();
  } else {
    for (let rot = 0; rot < 2; rot++) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(rot * (Math.PI / 4));
      ctx.strokeStyle = rot === 0 ? '#ffffff' : tCol;
      ctx.lineWidth = rot === 0 ? 3.4 : 2.6;
      const rOuter = rot === 0 ? 205 : 178;
      const rInner = 46;
      ctx.beginPath();
      ctx.moveTo(0, -rOuter);
      ctx.quadraticCurveTo(rInner * 0.5, -rInner * 0.5, rOuter, 0);
      ctx.quadraticCurveTo(rInner * 0.5, rInner * 0.5, 0, rOuter);
      ctx.quadraticCurveTo(-rInner * 0.5, rInner * 0.5, -rOuter, 0);
      ctx.quadraticCurveTo(-rInner * 0.5, -rInner * 0.5, 0, -rOuter);
      ctx.stroke();
      ctx.restore();
    }
  }

  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const nx = cx + Math.cos(a) * 222;
    const ny = cy + Math.sin(a) * 222;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(nx, ny, i % 2 === 0 ? 5.5 : 3.2, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  magicCircleCache[theme] = tex;
  return tex;
}

// Helper: build a jagged lightning TubeGeometry between two 3D points
function createJaggedBoltGeometry(start, end, { segs = 10, jitter = 0.42, radius = 0.055, radialSegs = 5 } = {}) {
  const pts = [];
  const dir = new THREE.Vector3().subVectors(end, start);
  const len = dir.length();
  const up = Math.abs(dir.y / (len || 1)) > 0.92 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const sideA = new THREE.Vector3().crossVectors(dir, up).normalize();
  const sideB = new THREE.Vector3().crossVectors(dir, sideA).normalize();

  for (let i = 0; i <= segs; i++) {
    const frac = i / segs;
    const p = new THREE.Vector3().lerpVectors(start, end, frac);
    if (i > 0 && i < segs) {
      const env = Math.sin(frac * Math.PI);
      const oA = (Math.random() - 0.5) * 2 * jitter * env;
      const oB = (Math.random() - 0.5) * 2 * jitter * env;
      p.addScaledVector(sideA, oA).addScaledVector(sideB, oB);
    }
    pts.push(p);
  }
  const curve = new THREE.CatmullRomCurve3(pts);
  return new THREE.TubeGeometry(curve, segs * 2, radius, radialSegs, false);
}

// Helper: build helical jagged lightning TubeGeometry wrapping along local +Z [0 .. length]
function createBeamHelixGeometry(length, turns, baseRadius, phase, jitter = 0.16, tubeRadius = 0.048) {
  const segs = Math.max(14, Math.min(34, Math.round(length * 1.15)));
  const pts = [];
  for (let i = 0; i <= segs; i++) {
    const frac = i / segs;
    const z = 0.25 + frac * Math.max(0.5, length - 0.35);
    const ang = phase + frac * turns * Math.PI * 2;
    const r = baseRadius * (0.62 + 0.55 * Math.sin(frac * Math.PI * 0.85)) + (Math.random() - 0.5) * jitter;
    pts.push(new THREE.Vector3(
      Math.cos(ang) * r + (Math.random() - 0.5) * jitter * 0.45,
      Math.sin(ang) * r + (Math.random() - 0.5) * jitter * 0.45,
      z
    ));
  }
  const curve = new THREE.CatmullRomCurve3(pts);
  return new THREE.TubeGeometry(curve, segs, tubeRadius, 5, false);
}

export function createVFXManager(scene) {
  const activeEffects = [];

  // Shared lightweight geometries (reused across all combat!)
  const slashGeo0 = createCrescentSlashGeometry(1.15, 2.45, Math.PI * 0.88);
  const slashGeo1 = createCrescentSlashGeometry(1.15, 2.65, Math.PI * 0.96);
  const slashGeo2 = createCrescentSlashGeometry(1.25, 3.25, Math.PI * 1.18);
  const starGeo = createStarSparkGeometry(0.18);
  const petalGeo = createVfxPetalGeometry();
  const bubbleGeo = new THREE.SphereGeometry(0.16, 10, 8);
  const emberGeo = new THREE.OctahedronGeometry(0.09, 0);
  const orbCoreGeo = new THREE.SphereGeometry(0.15, 12, 10);
  const orbShellGeo = new THREE.SphereGeometry(0.27, 12, 10);
  const orbRingGeo = new THREE.TorusGeometry(0.28, 0.016, 6, 20);
  const cloudPuffGeo = new THREE.SphereGeometry(1.0, 12, 10);
  const pillarGeo = new THREE.CylinderGeometry(1.0, 1.0, 1.0, 24, 1, true);
  const circlePlaneGeo = new THREE.PlaneGeometry(2, 2);

  function trackEffect(mesh, duration, updateFn, disposeGeo = false) {
    scene.add(mesh);
    activeEffects.push({ mesh, age: 0, duration, updateFn, disposeGeo });
  }

  function disposeObjectResources(obj, disposeGeo) {
    if (!obj) return;
    obj.traverse(child => {
      if (disposeGeo && child.geometry) child.geometry.dispose();
      if (child.material) {
        if (Array.isArray(child.material)) child.material.forEach(m => m && m.dispose());
        else child.material.dispose();
      }
    });
  }

  // 1. Curved Tapered Crescent Slash Ribbon (used by forms 2-5)
  function spawnSlashVFX(pos, yaw, comboStep = 0, def = null) {
    const primary = new THREE.Color((def && def.color) || '#a855f7');
    const core = new THREE.Color((def && def.trimColor) || 0xe0f2fe).lerp(new THREE.Color(0xffffff), 0.48);
    const geo = comboStep === 2 ? slashGeo2 : (comboStep === 1 ? slashGeo1 : slashGeo0);

    const uniforms = {
      uProgress: { value: 0 },
      uPrimaryColor: { value: primary },
      uCoreColor: { value: core }
    };

    const mat = new THREE.ShaderMaterial({
      vertexShader: SLASH_VERTEX_SHADER,
      fragmentShader: SLASH_FRAGMENT_SHADER,
      uniforms,
      side: THREE.DoubleSide,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    });

    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(pos.x, pos.y + 1.08, pos.z);
    mesh.rotation.order = 'YXZ';
    mesh.rotation.y = yaw;

    if (comboStep === 0) {
      mesh.rotation.z = 0.34;
      mesh.rotation.x = 0.08;
    } else if (comboStep === 1) {
      mesh.rotation.z = -0.38;
      mesh.rotation.x = -0.06;
    } else {
      mesh.rotation.z = 0.04;
      mesh.rotation.x = 0.0;
    }

    trackEffect(mesh, comboStep === 2 ? 0.30 : 0.23, (m, t) => {
      uniforms.uProgress.value = t;
      const sc = 0.92 + t * 0.24;
      m.scale.set(sc, 1, sc);
    });

    if (comboStep === 2) {
      spawnHitSparkVFX(
        new THREE.Vector3(pos.x + Math.sin(yaw) * 1.9, pos.y + 1.1, pos.z + Math.cos(yaw) * 1.9),
        primary,
        false,
        6
      );
    }
  }

  // 2. Crisp 4-Pointed Starburst + Radiating Stardust Sparks on Hit
  function spawnHitSparkVFX(pos, color, isCrit = false, count = null) {
    const baseCol = new THREE.Color(isCrit ? 0xfde047 : color).multiplyScalar(1.38);
    const flashMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0xffffff).lerp(baseCol, 0.35).multiplyScalar(1.5),
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const flash = new THREE.Mesh(starGeo, flashMat);
    flash.position.set(pos.x, pos.y + 0.95, pos.z);
    const maxFlash = isCrit ? 3.2 : 2.1;
    trackEffect(flash, 0.22, (m, t) => {
      m.rotation.y += 0.14;
      m.rotation.z += 0.22;
      const s = maxFlash * Math.sin(t * Math.PI);
      m.scale.setScalar(Math.max(0.05, s));
      m.material.opacity = 1 - t;
    });

    const sparkCount = count ?? (isCrit ? 12 : 7);
    for (let i = 0; i < sparkCount; i++) {
      const ang = (i / sparkCount) * Math.PI * 2 + Math.random() * 0.5;
      const spd = (isCrit ? 4.2 : 2.8) + Math.random() * 2.4;
      const vy = 1.6 + Math.random() * 2.6;
      const mat = new THREE.MeshBasicMaterial({
        color: i % 2 === 0 ? baseCol : new THREE.Color(0xfff5d6).multiplyScalar(1.35),
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.92,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      });
      const m = new THREE.Mesh(i % 2 === 0 ? starGeo : emberGeo, mat);
      m.position.set(pos.x, pos.y + 0.9 + Math.random() * 0.4, pos.z);
      const vx = Math.cos(ang) * spd;
      const vz = Math.sin(ang) * spd;
      trackEffect(m, 0.36 + Math.random() * 0.2, (obj, t, dt) => {
        obj.position.x += vx * dt * (1 - t * 0.65);
        obj.position.z += vz * dt * (1 - t * 0.65);
        obj.position.y += (vy - 7.5 * t) * dt;
        obj.rotation.y += dt * 7;
        obj.rotation.x += dt * 5;
        obj.scale.setScalar(Math.max(0.05, (isCrit ? 0.95 : 0.72) * (1 - t)));
        obj.material.opacity = (1 - t) * 0.95;
      });
    }
  }

  // 3. Ground Constellation / Sakura / Wave Magic Circle
  function spawnMagicCircleVFX(pos, def, radius = 5.0, duration = 1.15) {
    const theme = (def && def.vfxTheme) || 'cosmic';
    const tex = getMagicCircleTexture(theme, (def && def.color) || '#a855f7', (def && def.trimColor) || 0x38bdf8);
    const tint = new THREE.Color((def && def.color) || '#a855f7').lerp(new THREE.Color(0xffffff), 0.32).multiplyScalar(1.28);

    const mat = new THREE.MeshBasicMaterial({
      map: tex,
      color: tint,
      transparent: true,
      opacity: 0.0,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });

    const mesh = new THREE.Mesh(circlePlaneGeo, mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(pos.x, pos.y + 0.14, pos.z);

    trackEffect(mesh, duration, (m, t, dt) => {
      const pop = Math.min(1, t / 0.16);
      const easeOut = 1 - Math.pow(1 - pop, 3);
      const s = radius * (0.45 + 0.55 * easeOut);
      m.scale.set(s, s, 1);
      m.rotation.z += dt * 0.85;
      const fadeIn = Math.min(1, t / 0.14);
      const fadeOut = 1 - Math.max(0, (t - 0.62) / 0.38);
      m.material.opacity = fadeIn * fadeOut * 0.88;
    });
  }

  // 4. Vertical Translucent Light Pillar
  function spawnLightPillarVFX(pos, color, trimColor, radius = 2.6, height = 7.5, duration = 0.85) {
    const mat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(color).lerp(new THREE.Color(trimColor), 0.4).multiplyScalar(1.22),
      transparent: true,
      opacity: 0.0,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const mesh = new THREE.Mesh(pillarGeo, mat);
    mesh.position.set(pos.x, pos.y + height * 0.5, pos.z);

    trackEffect(mesh, duration, (m, t, dt) => {
      const rScale = radius * (0.35 + t * 0.85);
      const hScale = height * (0.6 + Math.sin(t * Math.PI) * 0.5);
      m.scale.set(rScale, hScale, rScale);
      m.rotation.y += dt * 2.6;
      const env = Math.sin(t * Math.PI);
      m.material.opacity = env * 0.28;
    });
  }

  // 5. Crisp Sky-to-Ground Zigzag Bolt (shared by form 5 & mini strikes)
  function spawnLightningBolt(origin, color = '#a78bfa', height = 10.5, radius = 0.055, duration = 0.28) {
    const top = new THREE.Vector3(origin.x, origin.y + height, origin.z);
    const bot = new THREE.Vector3(origin.x, origin.y, origin.z);
    const boltGeo = createJaggedBoltGeometry(top, bot, { segs: 9, jitter: 0.58, radius });
    const boltMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(color).lerp(new THREE.Color(0xffffff), 0.65).multiplyScalar(1.62),
      transparent: true,
      opacity: 0.96,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const bolt = new THREE.Mesh(boltGeo, boltMat);
    trackEffect(bolt, duration, (m, t) => {
      m.material.opacity = (1 - t) * (0.65 + 0.35 * Math.sin(t * 52));
    }, true);
  }

  // ===========================================================================
  // ELECTRO GEMINI (雷 · 星穹) BESPOKE VFX SUITE
  // ===========================================================================

  // A. Homing Electro Orb Mesh Factory (Pure Amethyst-Purple Lightning Orb)
  function createElectroOrbVisual(scale = 1.0) {
    const group = new THREE.Group();
    const coreMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0xfdf4ff).multiplyScalar(1.72),
      transparent: true,
      opacity: 0.98
    });
    const core = new THREE.Mesh(orbCoreGeo, coreMat);
    const shellMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0x9333ea).multiplyScalar(1.48),
      transparent: true,
      opacity: 0.58,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const shell = new THREE.Mesh(orbShellGeo, shellMat);
    const ringMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0xe879f9).multiplyScalar(1.56),
      transparent: true,
      opacity: 0.88,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const ring = new THREE.Mesh(orbRingGeo, ringMat);
    ring.rotation.x = Math.PI * 0.35;
    const ring2 = new THREE.Mesh(
      orbRingGeo,
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xc084fc).multiplyScalar(1.45),
        transparent: true,
        opacity: 0.72,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      })
    );
    ring2.rotation.y = Math.PI * 0.42;
    ring2.scale.setScalar(0.84);
    group.add(core, shell, ring, ring2);
    group.scale.setScalar(scale);
    group.userData = { ring, ring2, shell };
    scene.add(group);
    return group;
  }

  function removeElectroOrbVisual(group) {
    if (!group) return;
    scene.remove(group);
    // Do NOT dispose shared geometries, only per-instance materials
    group.traverse(child => {
      if (child.material) child.material.dispose();
    });
  }

  // Tiny electric spark trail drop behind flying purple electro orbs
  function spawnElectroTrailSpark(pos, isMagenta = false) {
    const mat = new THREE.MeshBasicMaterial({
      color: (isMagenta ? new THREE.Color(0xe879f9) : new THREE.Color(0xc084fc)).multiplyScalar(1.52),
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.88,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const m = new THREE.Mesh(starGeo, mat);
    m.position.copy(pos);
    m.position.x += (Math.random() - 0.5) * 0.14;
    m.position.y += (Math.random() - 0.5) * 0.14;
    m.position.z += (Math.random() - 0.5) * 0.14;
    trackEffect(m, 0.22, (obj, t) => {
      obj.rotation.z += 0.25;
      obj.scale.setScalar(Math.max(0.05, 0.62 * (1 - t)));
      obj.material.opacity = (1 - t) * 0.88;
    });
  }

  // B. Point-to-Point Jagged Purple Chain Lightning Arc (Normal Hit 3, Beam Forks & Electro Mark Proc!)
  function spawnChainArcVFX(startPos, endPos, { thickness = 0.048, jitter = 0.36, duration = 0.22, color = 0xc084fc } = {}) {
    const coreGeo = createJaggedBoltGeometry(startPos, endPos, { segs: 9, jitter, radius: thickness });
    const coreMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0xfdf4ff).multiplyScalar(1.85),
      transparent: true,
      opacity: 0.98,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const coreMesh = new THREE.Mesh(coreGeo, coreMat);
    trackEffect(coreMesh, duration, (m, t) => {
      m.material.opacity = (1 - t) * (0.72 + 0.28 * Math.sin(t * 58));
    }, true);

    const haloGeo = createJaggedBoltGeometry(startPos, endPos, { segs: 8, jitter: jitter * 1.25, radius: thickness * 2.25 });
    const haloMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(color).lerp(new THREE.Color(0xe879f9), 0.42).multiplyScalar(1.52),
      transparent: true,
      opacity: 0.68,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const haloMesh = new THREE.Mesh(haloGeo, haloMat);
    trackEffect(haloMesh, duration * 1.1, (m, t) => {
      m.material.opacity = (1 - t) * 0.68;
    }, true);
  }

  // C. Normal Attack 4th-Hit Finisher: Pure Purple Sky Thunder-Star Drop
  function spawnMiniThunderStarVFX(impactPos) {
    const dropGroup = new THREE.Group();
    const starMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0xfdf4ff).multiplyScalar(1.75),
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.96,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const starA = new THREE.Mesh(starGeo, starMat);
    const starB = new THREE.Mesh(starGeo, starMat);
    starB.rotation.y = Math.PI / 2;
    const aura = new THREE.Mesh(
      orbShellGeo,
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xc026d3).multiplyScalar(1.48),
        transparent: true,
        opacity: 0.60,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      })
    );
    dropGroup.add(starA, starB, aura);
    dropGroup.scale.setScalar(2.15);
    dropGroup.position.set(impactPos.x, impactPos.y + 7.2, impactPos.z);

    let struck = false;
    trackEffect(dropGroup, 0.34, (obj, t, dt) => {
      const dropT = Math.min(1, t / 0.42);
      const easeIn = dropT * dropT;
      obj.position.y = impactPos.y + 0.55 + (1 - easeIn) * 6.8;
      obj.rotation.y += dt * 11;
      obj.rotation.z += dt * 7;
      if (dropT >= 1 && !struck) {
        struck = true;
        spawnLightningBolt(impactPos, '#d946ef', 8.4, 0.078, 0.26);
        spawnRingVFX(impactPos, 0xe879f9, 4.4, 0.34);
        spawnRingVFX(impactPos, 0x9333ea, 3.2, 0.28);
        spawnHitSparkVFX(impactPos, 0xd8b4fe, false, 12);
      }
      if (t > 0.42) {
        const fade = 1 - (t - 0.42) / 0.58;
        obj.scale.setScalar(Math.max(0.05, 2.15 * fade));
      }
    });
  }

  // D. Skill E Hold-Aiming Pure Purple Ground Thunder Reticle Controller
  function createElectroAimReticle() {
    const group = new THREE.Group();
    group.visible = false;

    const ringMat = new THREE.MeshBasicMaterial({
      map: getElectroReticleTexture(),
      color: new THREE.Color(0xd8b4fe).multiplyScalar(1.45),
      transparent: true,
      opacity: 0.94,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const ringMesh = new THREE.Mesh(circlePlaneGeo, ringMat);
    ringMesh.rotation.x = -Math.PI / 2;
    ringMesh.position.y = 0.16;
    ringMesh.scale.set(5.0, 5.0, 1);

    // Violet skyward storm tether beam
    const tetherMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0xe879f9).multiplyScalar(1.45),
      transparent: true,
      opacity: 0.40,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const tether = new THREE.Mesh(pillarGeo, tetherMat);
    tether.scale.set(0.10, 14.0, 0.10);
    tether.position.y = 7.0;

    // Hovering amethyst diamond lock crystal
    const diamond = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.28, 0),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xfdf4ff).multiplyScalar(1.62),
        transparent: true,
        opacity: 0.94,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      })
    );
    diamond.position.y = 1.65;

    group.add(ringMesh, tether, diamond);
    scene.add(group);

    return {
      group,
      show(pos, locked = false) {
        group.visible = true;
        group.position.copy(pos);
        ringMat.color.setHex(locked ? 0xf5d0fe : 0xd8b4fe).multiplyScalar(locked ? 1.60 : 1.44);
      },
      hide() {
        group.visible = false;
      },
      update(dt, now) {
        if (!group.visible) return;
        ringMesh.rotation.z += dt * 1.45;
        const pulse = 4.9 + Math.sin(now * 8.5) * 0.24;
        ringMesh.scale.set(pulse, pulse, 1);
        diamond.rotation.y += dt * 4.5;
        diamond.position.y = 1.55 + Math.sin(now * 5.2) * 0.22;
        tetherMat.opacity = 0.30 + Math.sin(now * 10.0) * 0.12;
      }
    };
  }

  // E. Skill E「天穹落雷」Multi-Stage Dark-Amethyst Storm Cloud + Twin Jagged Purple Bolts + 6 Forks + Crater
  function spawnThunderstrikeVFX(impactPos) {
    const pos = impactPos.clone();

    // Stage 1 (0..0.16s): Heavy obsidian-purple storm cloud cluster overhead + tightening rune flash
    const cloudGroup = new THREE.Group();
    cloudGroup.position.set(pos.x, pos.y + 14.2, pos.z);
    const puffOffsets = [
      [0, 0, 0, 3.4, 0.85],
      [2.1, -0.15, 0.8, 2.4, 0.72],
      [-2.0, -0.1, 1.0, 2.5, 0.74],
      [0.8, 0.1, -1.9, 2.3, 0.68],
      [-1.4, 0.05, -1.5, 2.2, 0.66],
      [0.0, 0.45, 0.2, 2.6, 0.62]
    ];
    puffOffsets.forEach(([ox, oy, oz, sx, sy], idx) => {
      const pMat = new THREE.MeshBasicMaterial({
        color: idx === 0 ? 0x16072d : 0x2b0c52,
        transparent: true,
        opacity: 0.0,
        depthWrite: false
      });
      const puff = new THREE.Mesh(cloudPuffGeo, pMat);
      puff.position.set(ox, oy, oz);
      puff.scale.set(sx, sy, sx * 0.90);
      cloudGroup.add(puff);
    });
    const cloudCoreMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0xd946ef).multiplyScalar(1.65),
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const cloudCore = new THREE.Mesh(cloudPuffGeo, cloudCoreMat);
    cloudCore.position.set(0, -0.52, 0);
    cloudCore.scale.set(2.2, 0.38, 2.2);
    cloudGroup.add(cloudCore);

    trackEffect(cloudGroup, 1.25, (grp, t, dt) => {
      grp.rotation.y += dt * 1.25;
      const inEnv = Math.min(1, t / 0.14);
      const outEnv = 1 - Math.max(0, (t - 0.52) / 0.48);
      const env = inEnv * outEnv;
      grp.scale.setScalar(0.58 + inEnv * 0.56);
      grp.children.forEach((ch, idx) => {
        if (ch.material) {
          ch.material.opacity = idx === grp.children.length - 1 ? env * 0.82 : env * 0.70;
        }
      });
    });

    // Ground crisp purple target rune flash
    const runeMat = new THREE.MeshBasicMaterial({
      map: getElectroReticleTexture(),
      color: new THREE.Color(0xe879f9).multiplyScalar(1.62),
      transparent: true,
      opacity: 0.0,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const runeMesh = new THREE.Mesh(circlePlaneGeo, runeMat);
    runeMesh.rotation.x = -Math.PI / 2;
    runeMesh.position.set(pos.x, pos.y + 0.16, pos.z);
    trackEffect(runeMesh, 0.86, (m, t, dt) => {
      m.rotation.z += dt * 2.5;
      const s = t < 0.2 ? (5.6 - t * 3.0) : (5.0 + (t - 0.2) * 1.2);
      m.scale.set(s, s, 1);
      m.material.opacity = t < 0.2 ? (t / 0.2) * 0.96 : (1 - (t - 0.2) / 0.8) * 0.90;
    });

    // Stage 2 (t = 0.16s): Blazing lavender-white spine + electric purple sheath + magenta twist + 6 wild forks!
    const strikeTrigger = new THREE.Object3D();
    let hasStruck = false;
    trackEffect(strikeTrigger, 0.22, (_, t) => {
      if (hasStruck || t < 0.72) return;
      hasStruck = true;

      const skyTop = new THREE.Vector3(pos.x + (Math.random() - 0.5) * 0.7, pos.y + 14.4, pos.z + (Math.random() - 0.5) * 0.7);
      const groundHit = new THREE.Vector3(pos.x, pos.y + 0.05, pos.z);

      // Thick blazing lavender-white primary inner bolt
      const mainCoreGeo = createJaggedBoltGeometry(skyTop, groundHit, { segs: 13, jitter: 0.68, radius: 0.16, radialSegs: 6 });
      const mainCoreMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xfdf4ff).multiplyScalar(1.95),
        transparent: true,
        opacity: 1.0,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      });
      trackEffect(new THREE.Mesh(mainCoreGeo, mainCoreMat), 0.38, (m, tt) => {
        const flicker = 0.68 + 0.32 * Math.sin(tt * 76);
        m.material.opacity = Math.pow(1 - tt, 0.72) * flicker;
      }, true);

      // Wide intense royal-purple electric plasma sheath
      const sheathGeo = createJaggedBoltGeometry(skyTop, groundHit, { segs: 11, jitter: 0.88, radius: 0.42, radialSegs: 6 });
      const sheathMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(0x9333ea).lerp(new THREE.Color(0xe879f9), 0.48).multiplyScalar(1.62),
        transparent: true,
        opacity: 0.78,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      });
      trackEffect(new THREE.Mesh(sheathGeo, sheathMat), 0.45, (m, tt) => {
        m.material.opacity = (1 - tt) * 0.78;
      }, true);

      // Secondary twisting orchid-magenta arc hugging the main bolt
      const twistGeo = createJaggedBoltGeometry(skyTop, groundHit, { segs: 12, jitter: 1.22, radius: 0.085, radialSegs: 5 });
      const twistMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xe879f9).multiplyScalar(1.75),
        transparent: true,
        opacity: 0.90,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      });
      trackEffect(new THREE.Mesh(twistGeo, twistMat), 0.34, (m, tt) => {
        m.material.opacity = (1 - tt) * 0.90;
      }, true);

      // 6 branching purple lightning forks splitting outward down to the ground
      for (let f = 0; f < 6; f++) {
        const hFrac = 0.22 + f * 0.11 + Math.random() * 0.08;
        const branchStart = new THREE.Vector3().lerpVectors(skyTop, groundHit, hFrac);
        const ang = (f / 6) * Math.PI * 2 + Math.random() * 0.55;
        const spread = 2.2 + Math.random() * 3.1;
        const branchEnd = new THREE.Vector3(
          pos.x + Math.cos(ang) * spread,
          pos.y + (f % 2 === 0 ? 0.08 : 1.0 + Math.random() * 2.2),
          pos.z + Math.sin(ang) * spread
        );
        spawnChainArcVFX(branchStart, branchEnd, {
          thickness: 0.052,
          jitter: 0.52,
          duration: 0.32,
          color: f % 2 === 0 ? 0xe879f9 : 0xa855f7
        });
      }

      // Luminous pure-purple impact pillar & double shockwaves
      spawnLightPillarVFX(pos, 0x9333ea, 0xe879f9, 1.32, 13.0, 0.42);
      spawnRingVFX(pos, 0xf5d0fe, 5.8, 0.36);
      spawnRingVFX(pos, 0xa855f7, 6.8, 0.48);
      spawnHitSparkVFX(pos, 0xe879f9, true, 18);

      // Lingering glowing purple scorched electro crater decal on ground
      const craterMat = new THREE.MeshBasicMaterial({
        map: getScorchCraterTexture(),
        transparent: true,
        opacity: 0.94,
        side: THREE.DoubleSide,
        depthWrite: false
      });
      const crater = new THREE.Mesh(circlePlaneGeo, craterMat);
      crater.rotation.x = -Math.PI / 2;
      crater.rotation.z = Math.random() * Math.PI * 2;
      crater.position.set(pos.x, pos.y + 0.13, pos.z);
      crater.scale.set(3.7, 3.7, 1);
      trackEffect(crater, 2.0, (m, tt) => {
        m.material.opacity = (1 - Math.max(0, (tt - 0.35) / 0.65)) * 0.94;
      });
    });
  }

  // F. Enemy 感电雷印 Hovering Overhead Sigil Factory (Pure Electric Purple)
  function createElectroMarkVisual() {
    const group = new THREE.Group();
    group.visible = false;
    const outerRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.42, 0.026, 6, 20),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xc084fc).multiplyScalar(1.52),
        transparent: true,
        opacity: 0.90,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      })
    );
    outerRing.rotation.x = Math.PI / 2;

    const starMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0xe879f9).multiplyScalar(1.68),
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.96,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const starA = new THREE.Mesh(starGeo, starMat);
    const starB = new THREE.Mesh(starGeo, starMat);
    starB.rotation.y = Math.PI / 2;
    starA.scale.setScalar(1.48);
    starB.scale.setScalar(1.48);

    group.add(outerRing, starA, starB);
    return group;
  }

  // G. Burst Q「星穹煌雷炮」Cataclysmic Amethyst Purple Lightning Storm Beam Controller
  function createElectroBeamController() {
    const root = new THREE.Group();
    root.visible = false;
    scene.add(root);

    // 0. Overhead Soft Painterly Obsidian-Purple Storm Cloudbank hovering high above the battlefield
    const stormVortex = new THREE.Group();
    stormVortex.visible = false;
    const stormTex = getStormCloudTexture();
    const stormSpecs = [
      [0, 14.8, 7.5, 11.5, 0.85, false],
      [4.2, 15.2, 11.5, 9.5, 0.78, false],
      [-4.4, 15.0, 12.0, 9.8, 0.78, false],
      [0.4, 15.4, 17.5, 11.8, 0.82, false],
      [0, 14.2, 10.0, 7.2, 0.55, true],
      [0, 14.1, 16.5, 6.8, 0.50, true]
    ];
    stormSpecs.forEach(([ox, oy, oz, sz, baseOp, isGlowBelly], idx) => {
      const mat = new THREE.MeshBasicMaterial({
        map: stormTex,
        color: isGlowBelly ? new THREE.Color(0xd946ef).multiplyScalar(1.48) : new THREE.Color(0xffffff),
        transparent: true,
        opacity: baseOp,
        side: THREE.DoubleSide,
        blending: isGlowBelly ? THREE.AdditiveBlending : THREE.NormalBlending,
        depthWrite: false
      });
      const layer = new THREE.Mesh(circlePlaneGeo, mat);
      layer.rotation.x = Math.PI / 2;
      layer.rotation.z = idx * 1.15;
      layer.position.set(ox, oy, oz);
      layer.scale.set(sz, sz, 1);
      layer.userData = { baseX: ox, baseZ: oz, baseOp, isGlowBelly, idx };
      stormVortex.add(layer);
    });
    root.add(stormVortex);

    // 0b. Spinning Purple Storm Astrolabe Ring anchored cleanly on the GROUND beneath Gemini's levitating body!
    const casterRing = new THREE.Mesh(
      circlePlaneGeo,
      new THREE.MeshBasicMaterial({
        map: getElectroReticleTexture(),
        color: new THREE.Color(0xd946ef).multiplyScalar(1.38),
        transparent: true,
        opacity: 0.78,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      })
    );
    casterRing.rotation.x = -Math.PI / 2;
    casterRing.visible = false;
    casterRing.scale.set(2.8, 2.8, 1);
    scene.add(casterRing);

    // 1. Outstretched-Palm Thunder Singularity & crisp high-voltage concentric shock rings (no blown-out fog ball!)
    const muzzleGroup = new THREE.Group();
    root.add(muzzleGroup);

    const orbMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0xfdf4ff).multiplyScalar(1.52),
      transparent: true,
      opacity: 0.94,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const muzzleOrb = new THREE.Mesh(new THREE.SphereGeometry(0.14, 16, 14), orbMat);

    const orbAuraMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0x9333ea).multiplyScalar(1.36),
      transparent: true,
      opacity: 0.36,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const muzzleAura = new THREE.Mesh(new THREE.SphereGeometry(0.28, 16, 14), orbAuraMat);

    const focusRing0 = new THREE.Mesh(
      new THREE.TorusGeometry(0.36, 0.014, 8, 36),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xe879f9).multiplyScalar(1.44),
        transparent: true,
        opacity: 0.88,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      })
    );
    const focusRing1 = new THREE.Mesh(
      new THREE.TorusGeometry(0.58, 0.013, 8, 40),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0x9333ea).multiplyScalar(1.42),
        transparent: true,
        opacity: 0.82,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      })
    );
    focusRing1.position.z = 0.34;

    const focusRing2 = new THREE.Mesh(
      new THREE.TorusGeometry(0.30, 0.012, 8, 32),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xf5d0fe).multiplyScalar(1.48),
        transparent: true,
        opacity: 0.84,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      })
    );
    focusRing2.position.z = 0.72;

    // Electric purple blast shock cone flaring outward from palm
    const shockConeGeo = new THREE.ConeGeometry(0.92, 2.25, 24, 1, true);
    shockConeGeo.rotateX(-Math.PI / 2);
    shockConeGeo.translate(0, 0, 1.12);
    const shockConeMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0xa855f7).multiplyScalar(1.32),
      transparent: true,
      opacity: 0.28,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const shockCone = new THREE.Mesh(shockConeGeo, shockConeMat);

    // 14 converging pure-purple lightning needles drawn from the FORWARD hemisphere only (keeps Gemini's face 100% clear!)
    const chargeNeedles = [];
    const needleGeo = new THREE.BoxGeometry(0.032, 0.032, 0.78);
    for (let i = 0; i < 14; i++) {
      const nm = new THREE.Mesh(
        needleGeo,
        new THREE.MeshBasicMaterial({
          color: (i % 2 === 0 ? new THREE.Color(0xe879f9) : new THREE.Color(0xc084fc)).multiplyScalar(1.65),
          transparent: true,
          opacity: 0.88,
          blending: THREE.AdditiveBlending,
          depthWrite: false
        })
      );
      const phi = (i / 14) * Math.PI * 2;
      const fwdZ = 0.25 + (i % 4) * 0.22; // strictly ahead of muzzle so no needle ever passes across Gemini's face
      nm.userData = {
        dir: new THREE.Vector3(Math.cos(phi) * 0.88, Math.sin(phi) * 0.78, fwdZ).normalize(),
        phase: (i / 14)
      };
      muzzleGroup.add(nm);
      chargeNeedles.push(nm);
    }

    muzzleGroup.add(muzzleOrb, muzzleAura, focusRing0, focusRing1, focusRing2, shockCone);

    // 2. Beam Shaft Group (Pure Purple Cataclysm Plasma: Lavender-White Core + Electric Orchid Sheath + Deep Violet Aura)
    const shaftGroup = new THREE.Group();
    shaftGroup.visible = false;
    root.add(shaftGroup);

    const beamUnitCyl = new THREE.CylinderGeometry(1.0, 1.0, 1.0, 22, 1, true);
    beamUnitCyl.rotateX(Math.PI / 2);
    beamUnitCyl.translate(0, 0, 0.5);

    const coreUniforms = {
      uTime: { value: 0 },
      uIntensity: { value: 1.0 },
      uIsCore: { value: 1.0 },
      uColorA: { value: new THREE.Color(0xffffff) },
      uColorB: { value: new THREE.Color(0xf5d0fe) }
    };
    const coreMat = new THREE.ShaderMaterial({
      vertexShader: BEAM_VERTEX_SHADER,
      fragmentShader: BEAM_FRAGMENT_SHADER,
      uniforms: coreUniforms,
      transparent: true,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const coreMesh = new THREE.Mesh(beamUnitCyl, coreMat);

    const sheathUniforms = {
      uTime: { value: 0 },
      uIntensity: { value: 1.0 },
      uIsCore: { value: 0.0 },
      uColorA: { value: new THREE.Color(0x7e22ce) },
      uColorB: { value: new THREE.Color(0xe879f9) }
    };
    const sheathMat = new THREE.ShaderMaterial({
      vertexShader: BEAM_VERTEX_SHADER,
      fragmentShader: BEAM_FRAGMENT_SHADER,
      uniforms: sheathUniforms,
      transparent: true,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const sheathMesh = new THREE.Mesh(beamUnitCyl, sheathMat);

    const auraUniforms = {
      uTime: { value: 0 },
      uIntensity: { value: 0.52 },
      uIsCore: { value: 0.0 },
      uColorA: { value: new THREE.Color(0x581c87) },
      uColorB: { value: new THREE.Color(0xc084fc) }
    };
    const auraMat = new THREE.ShaderMaterial({
      vertexShader: BEAM_VERTEX_SHADER,
      fragmentShader: BEAM_FRAGMENT_SHADER,
      uniforms: auraUniforms,
      transparent: true,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const auraMesh = new THREE.Mesh(beamUnitCyl, auraMat);

    shaftGroup.add(coreMesh, sheathMesh, auraMesh);

    // 3. Central Jagged Lightning Spine + 5 Wild Crackling Purple Helical Arcs!
    const helixGroup = new THREE.Group();
    helixGroup.visible = false;
    root.add(helixGroup);

    const spineMesh = new THREE.Mesh(
      new THREE.BufferGeometry(),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xfdf4ff).multiplyScalar(1.65),
        transparent: true,
        opacity: 0.96,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      })
    );
    const spineMesh2 = new THREE.Mesh(
      new THREE.BufferGeometry(),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xe879f9).multiplyScalar(1.55),
        transparent: true,
        opacity: 0.92,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      })
    );
    helixGroup.add(spineMesh, spineMesh2);

    const helixMats = [
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xfdf4ff).multiplyScalar(1.88),
        transparent: true,
        opacity: 0.96,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      }),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xe879f9).multiplyScalar(1.70),
        transparent: true,
        opacity: 0.90,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      }),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xc084fc).multiplyScalar(1.65),
        transparent: true,
        opacity: 0.88,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      }),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xa855f7).multiplyScalar(1.60),
        transparent: true,
        opacity: 0.84,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      }),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xf5d0fe).multiplyScalar(1.75),
        transparent: true,
        opacity: 0.86,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      })
    ];
    const helixMeshes = helixMats.map(mat => {
      const m = new THREE.Mesh(new THREE.BufferGeometry(), mat);
      helixGroup.add(m);
      return m;
    });

    // 4. Beam Tip / Impact Purple Plasma Flare
    const impactFlare = new THREE.Group();
    impactFlare.visible = false;
    const impactCore = new THREE.Mesh(
      new THREE.SphereGeometry(0.78, 14, 12),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xf5d0fe).multiplyScalar(1.75),
        transparent: true,
        opacity: 0.88,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      })
    );
    const impactRing = new THREE.Mesh(
      new THREE.TorusGeometry(1.28, 0.052, 8, 28),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xd946ef).multiplyScalar(1.62),
        transparent: true,
        opacity: 0.82,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      })
    );
    impactFlare.add(impactCore, impactRing);
    root.add(impactFlare);

    let arcRefreshTimer = 0;
    let chargeArcTimer = 0;
    let groundForkTimer = 0;
    let skyBoltTimer = 0;
    let trailSparkTimer = 0;

    return {
      update({ state, timer, duration, origin, casterGroundPos = null, yaw, pitch = 0, length = 26, impactPos = null, dt = 0.016, now = 0, getFloorY = null, onSkyBolt = null }) {
        if (!state) {
          root.visible = false;
          stormVortex.visible = false;
          casterRing.visible = false;
          return;
        }
        root.visible = true;
        stormVortex.visible = true;
        casterRing.visible = true;
        root.position.copy(origin);
        root.rotation.order = 'YXZ';
        root.rotation.y = yaw;
        root.rotation.x = pitch;

        coreUniforms.uTime.value = now;
        sheathUniforms.uTime.value = now * 1.25;
        auraUniforms.uTime.value = now * 0.95;

        // Animate swirling painterly purple-black storm clouds overhead & ground-locked levitation rune beneath Gemini
        const stormFade = state === 'charge' ? Math.min(1, timer / 0.42) : 1.0;
        stormVortex.children.forEach(layer => {
          const ud = layer.userData;
          layer.rotation.z += dt * (ud.isGlowBelly ? -0.55 : 0.26);
          layer.position.x = ud.baseX + Math.sin(now * 1.8 + ud.idx * 1.3) * 0.45;
          if (ud.isGlowBelly) {
            layer.material.opacity = stormFade * ud.baseOp * (0.65 + Math.sin(now * 28 + ud.idx * 2.0) * 0.35);
          } else {
            layer.material.opacity = stormFade * ud.baseOp;
          }
        });
        if (casterGroundPos) {
          casterRing.position.set(casterGroundPos.x, casterGroundPos.y + 0.14, casterGroundPos.z);
        } else {
          casterRing.position.set(origin.x, Math.max(0.14, origin.y - 2.0), origin.z);
        }
        casterRing.rotation.z += dt * (state === 'beam' ? 3.8 : 2.2);
        const ringPulse = (state === 'beam' ? 3.15 : (1.8 + stormFade * 1.05)) + Math.sin(now * 14) * 0.12;
        casterRing.scale.set(ringPulse, ringPulse, 1);

        const dirX = Math.sin(yaw);
        const dirZ = Math.cos(yaw);

        if (state === 'charge') {
          const p = Math.min(1, timer / Math.max(0.1, duration));
          const ease = 1 - Math.pow(1 - p, 2.0);
          // Energy gathers gently while her arm rises (0..0.3), then compresses fiercely right in front of her outstretched palm!
          const gather = Math.min(1, Math.max(0, (p - 0.12) / 0.88));

          shaftGroup.visible = false;
          helixGroup.visible = false;
          impactFlare.visible = false;
          shockCone.visible = false;

          const orbS = 0.22 + gather * 1.15 + Math.sin(now * 46) * 0.08 * gather;
          muzzleOrb.scale.setScalar(orbS);
          muzzleAura.scale.setScalar(0.32 + gather * 1.25);
          orbMat.opacity = 0.50 + gather * 0.46;

          focusRing0.scale.setScalar(1.42 - ease * 0.46);
          focusRing1.scale.setScalar(1.60 - ease * 0.58);
          focusRing2.scale.setScalar(0.35 + gather * 0.65);
          focusRing0.rotation.z = now * (4.0 + ease * 8.2);
          focusRing1.rotation.z = -now * (3.0 + ease * 6.5);
          focusRing2.rotation.z = now * (5.4 + ease * 9.0);

          // Suck converging purple lightning needles from forward hemisphere cleanly into her palm singularity
          chargeNeedles.forEach(nm => {
            nm.visible = gather > 0.05;
            const cycle = (nm.userData.phase + p * 2.8) % 1;
            const dist = (1 - cycle) * 1.95 + 0.15;
            nm.position.copy(nm.userData.dir).multiplyScalar(dist);
            nm.lookAt(root.localToWorld(new THREE.Vector3(0, 0, 0)));
            nm.scale.set(0.85, 0.85, 0.35 + (1 - cycle) * 0.88);
            nm.material.opacity = Math.sin(cycle * Math.PI) * 0.88 * Math.min(1, gather * 2.2);
          });

          // Crackling suction purple lightning arcs leaping from surrounding air directly into her palm!
          chargeArcTimer -= dt;
          if (chargeArcTimer <= 0 && gather > 0.08) {
            chargeArcTimer = 0.068;
            const rightX = Math.cos(yaw);
            const rightZ = -Math.sin(yaw);
            const side = (Math.random() - 0.5) * 3.8;
            const fwd = 0.45 + Math.random() * 2.6;
            const srcPt = new THREE.Vector3(
              origin.x + dirX * fwd + rightX * side,
              origin.y + (Math.random() - 0.4) * 2.2,
              origin.z + dirZ * fwd + rightZ * side
            );
            spawnChainArcVFX(srcPt, origin, {
              thickness: 0.034,
              jitter: 0.36,
              duration: 0.15,
              color: Math.random() > 0.45 ? 0xe879f9 : 0xa855f7
            });
            // Rising levitation spark wisps from beneath her floating feet
            if (casterGroundPos && Math.random() > 0.45) {
              const ang = Math.random() * Math.PI * 2;
              const rr = 0.6 + Math.random() * 1.4;
              spawnElectroTrailSpark(new THREE.Vector3(
                casterGroundPos.x + Math.cos(ang) * rr,
                casterGroundPos.y + 0.25 + Math.random() * 1.2,
                casterGroundPos.z + Math.sin(ang) * rr
              ), true);
            }
          }
        } else if (state === 'beam') {
          const p = Math.min(1, timer / Math.max(0.1, duration));
          const rampIn = Math.min(1, timer / 0.09);
          const rampOut = p > 0.90 ? Math.max(0.12, (1 - p) / 0.10) : 1.0;
          const pulse = 1.0 + Math.sin(now * 56) * 0.09;
          const widthEnv = rampIn * rampOut * pulse;

          shaftGroup.visible = true;
          helixGroup.visible = true;
          impactFlare.visible = true;
          shockCone.visible = true;

          chargeNeedles.forEach(nm => { nm.visible = false; });

          // Tight high-voltage palm focus (rich violet, zero white fog blowout!)
          muzzleOrb.scale.setScalar(1.22 * widthEnv);
          muzzleAura.scale.setScalar(1.42 * widthEnv);
          focusRing0.scale.setScalar(1.28 * rampIn);
          focusRing1.scale.setScalar(1.42 * rampIn);
          focusRing2.scale.setScalar(1.24 * rampIn);
          focusRing0.rotation.z = now * 13.5;
          focusRing1.rotation.z = -now * 10.5;
          focusRing2.rotation.z = now * 16.0;
          shockCone.scale.set(widthEnv * 1.18, widthEnv * 1.18, 1.05 + Math.sin(now * 38) * 0.18);
          shockCone.rotation.z = now * 12.0;

          // Massive colossal single-hand purple lightning torrent proportions!
          coreMesh.scale.set(0.17 * widthEnv, 0.17 * widthEnv, length);
          sheathMesh.scale.set(0.60 * widthEnv, 0.60 * widthEnv, length);
          auraMesh.scale.set(1.12 * widthEnv, 1.12 * widthEnv, length);
          coreUniforms.uIntensity.value = 0.88 * rampIn * rampOut;
          sheathUniforms.uIntensity.value = 0.92 * rampIn * rampOut;
          auraUniforms.uIntensity.value = 0.44 * rampIn * rampOut;

          // Refresh TWIN central jagged lightning spines + 5 wild purple helical arcs every 0.04s!
          arcRefreshTimer -= dt;
          if (arcRefreshTimer <= 0) {
            arcRefreshTimer = 0.040;
            if (spineMesh.geometry) spineMesh.geometry.dispose();
            spineMesh.geometry = createJaggedBoltGeometry(
              new THREE.Vector3(0, 0, 0.15),
              new THREE.Vector3(0, 0, Math.max(1.5, length)),
              { segs: 18, jitter: 0.28 * widthEnv, radius: 0.068 * widthEnv, radialSegs: 5 }
            );
            if (spineMesh2.geometry) spineMesh2.geometry.dispose();
            spineMesh2.geometry = createJaggedBoltGeometry(
              new THREE.Vector3(0, 0, 0.15),
              new THREE.Vector3(0, 0, Math.max(1.5, length)),
              { segs: 15, jitter: 0.44 * widthEnv, radius: 0.052 * widthEnv, radialSegs: 5 }
            );
            const configs = [
              { turns: 3.8, r: 0.38 * widthEnv, phase: now * 19, jit: 0.18, tr: 0.050 },
              { turns: 2.6, r: 0.68 * widthEnv, phase: -now * 15 + 1.4, jit: 0.28, tr: 0.054 },
              { turns: 4.6, r: 0.96 * widthEnv, phase: now * 23 + 2.8, jit: 0.36, tr: 0.042 },
              { turns: 3.2, r: 1.18 * widthEnv, phase: -now * 17 + 4.3, jit: 0.40, tr: 0.036 },
              { turns: 5.4, r: 0.54 * widthEnv, phase: now * 27 + 5.4, jit: 0.24, tr: 0.034 }
            ];
            helixMeshes.forEach((m, idx) => {
              const cfg = configs[idx];
              if (m.geometry) m.geometry.dispose();
              m.geometry = createBeamHelixGeometry(length, cfg.turns, cfg.r, cfg.phase, cfg.jit, cfg.tr);
            });
          }

          // Wild branching purple lightning forks leaping OUT of the beam into the terrain!
          groundForkTimer -= dt;
          if (groundForkTimer <= 0 && length > 3.5) {
            groundForkTimer = 0.075;
            const dAlong = 2.4 + Math.random() * Math.max(1.0, length - 3.6);
            const sideSign = Math.random() > 0.5 ? 1 : -1;
            const rightX = Math.cos(yaw);
            const rightZ = -Math.sin(yaw);
            const startPt = new THREE.Vector3(
              origin.x + dirX * dAlong,
              origin.y + (Math.random() - 0.5) * 0.45,
              origin.z + dirZ * dAlong
            );
            const gx = startPt.x + rightX * sideSign * (1.4 + Math.random() * 2.6) + dirX * (Math.random() - 0.3) * 1.4;
            const gz = startPt.z + rightZ * sideSign * (1.4 + Math.random() * 2.6) + dirZ * (Math.random() - 0.3) * 1.4;
            const gy = getFloorY ? getFloorY(gx, gz) + 0.08 : Math.max(0, origin.y - 1.4);
            const endPt = new THREE.Vector3(gx, gy, gz);
            spawnChainArcVFX(startPt, endPt, {
              thickness: 0.044,
              jitter: 0.44,
              duration: 0.18,
              color: Math.random() > 0.4 ? 0xe879f9 : 0xa855f7
            });
            spawnHitSparkVFX(endPt, 0xe879f9, false, 3);
          }

          // Accompanying Cataclysm Sky-to-Ground Purple Thunderbolts slamming down along the sweep corridor!
          skyBoltTimer -= dt;
          if (skyBoltTimer <= 0 && length > 5.0) {
            skyBoltTimer = 0.24;
            const dBolt = 5.5 + Math.random() * Math.max(2.0, Math.min(length - 1.5, 17.5));
            const rightX = Math.cos(yaw);
            const rightZ = -Math.sin(yaw);
            const lat = (Math.random() - 0.5) * 4.8;
            const bx = origin.x + dirX * dBolt + rightX * lat;
            const bz = origin.z + dirZ * dBolt + rightZ * lat;
            const by = getFloorY ? getFloorY(bx, bz) : Math.max(0, origin.y - 1.4);
            const bPos = new THREE.Vector3(bx, by, bz);

            // Sharp crisp branched sky lightning bolt instead of thick blown-out white ribbon
            const skyTop = new THREE.Vector3(bx + (Math.random() - 0.5) * 1.4, by + 15.5, bz + (Math.random() - 0.5) * 1.4);
            spawnChainArcVFX(skyTop, bPos, { thickness: 0.085, jitter: 0.82, duration: 0.26, color: 0xe879f9 });
            spawnChainArcVFX(skyTop, bPos, { thickness: 0.16, jitter: 0.96, duration: 0.30, color: 0x9333ea });
            spawnRingVFX(bPos, 0xe879f9, 3.8, 0.32);
            spawnHitSparkVFX(bPos, 0xd8b4fe, true, 8);
            if (onSkyBolt) onSkyBolt(bPos);
          }

          // Tip / terrain impact plasma flare + periodic flying purple sparks
          impactFlare.position.set(0, 0, Math.max(1.2, length - 0.15));
          impactCore.scale.setScalar((1.05 + Math.sin(now * 44) * 0.25) * rampOut);
          impactRing.rotation.z = now * 13;
          impactRing.scale.setScalar((0.92 + Math.cos(now * 32) * 0.28) * rampOut);

          trailSparkTimer -= dt;
          if (trailSparkTimer <= 0 && impactPos) {
            trailSparkTimer = 0.075;
            spawnHitSparkVFX(impactPos, 0xe879f9, false, 5);
          }
        }
      },
      spawnOverloadDetonation(origin, yaw, length, getFloorY = null) {
        const dirX = Math.sin(yaw);
        const dirZ = Math.cos(yaw);
        // 5 cascading cataclysmic purple sky-to-ground thunder pillars & craters down the final sweep line!
        for (let i = 1; i <= 5; i++) {
          const dist = (i / 5) * Math.min(length, 23);
          const px = origin.x + dirX * dist;
          const pz = origin.z + dirZ * dist;
          const py = getFloorY ? getFloorY(px, pz) : Math.max(0, origin.y - 1.2);
          const p = new THREE.Vector3(px, py, pz);
          spawnLightningBolt(p, '#f5d0fe', 14.5, 0.13, 0.34);
          spawnLightningBolt(p, '#a855f7', 14.5, 0.28, 0.38);
          spawnLightPillarVFX(p, 0x9333ea, 0xe879f9, 1.35, 11.5, 0.38);
          spawnRingVFX(p, i % 2 === 0 ? 0xf5d0fe : 0xd946ef, 5.4, 0.42);
          spawnHitSparkVFX(p, 0xe879f9, i >= 4, 12);
          const up = new THREE.Vector3(p.x + (Math.random() - 0.5) * 3.0, p.y + 5.2, p.z + (Math.random() - 0.5) * 3.0);
          spawnChainArcVFX(p, up, { thickness: 0.062, jitter: 0.52, duration: 0.32, color: 0xe879f9 });
        }
      }
    };
  }

  // 6. Full Themed Skill E / Burst Q Multi-Layer VFX (kept intact for forms 2-5)
  function spawnSkillVFX(pos, def, isBurst = false) {
    const theme = (def && def.vfxTheme) || 'cosmic';
    const primary = new THREE.Color((def && def.color) || '#a855f7');
    const trim = new THREE.Color((def && def.trimColor) || 0x38bdf8);
    const radius = isBurst ? 8.8 : 4.8;
    const duration = isBurst ? 1.55 : 0.95;

    spawnMagicCircleVFX(pos, def, radius, duration);
    spawnLightPillarVFX(pos, primary, trim, isBurst ? 3.8 : 2.1, isBurst ? 11.5 : 6.2, isBurst ? 1.05 : 0.65);

    const pCount = isBurst ? 34 : 18;
    if (theme === 'sakura') {
      for (let i = 0; i < pCount; i++) {
        const startAng = (i / pCount) * Math.PI * 2;
        const startR = 0.8 + Math.random() * (isBurst ? 5.8 : 3.2);
        const speedY = 2.4 + Math.random() * 2.8;
        const mat = new THREE.MeshBasicMaterial({
          color: i % 2 === 0 ? new THREE.Color(0xffb8d9).multiplyScalar(1.25) : new THREE.Color(0xffe4f0).multiplyScalar(1.3),
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.92,
          depthWrite: false
        });
        const m = new THREE.Mesh(petalGeo, mat);
        m.position.set(pos.x, pos.y + 0.4, pos.z);
        trackEffect(m, duration, (obj, t, dt) => {
          const ang = startAng + t * (isBurst ? 7.2 : 5.4);
          const curR = startR * (0.45 + t * 0.95);
          obj.position.x = pos.x + Math.cos(ang) * curR;
          obj.position.z = pos.z + Math.sin(ang) * curR;
          obj.position.y += speedY * dt;
          obj.rotation.x += dt * 5.2;
          obj.rotation.y += dt * 4.5;
          obj.scale.setScalar(1.25 * (1 - t * 0.45));
          obj.material.opacity = Math.sin(t * Math.PI) * 0.95;
        });
      }
    } else if (theme === 'ocean') {
      for (let i = 0; i < pCount; i++) {
        const ang = Math.random() * Math.PI * 2;
        const dist = 0.6 + Math.random() * (isBurst ? 6.2 : 3.6);
        const mat = new THREE.MeshBasicMaterial({
          color: i % 3 === 0 ? new THREE.Color(0x86efac).multiplyScalar(1.3) : new THREE.Color(0x7dd3fc).multiplyScalar(1.35),
          transparent: true,
          opacity: 0.72,
          blending: THREE.AdditiveBlending,
          depthWrite: false
        });
        const m = new THREE.Mesh(i % 2 === 0 ? bubbleGeo : starGeo, mat);
        m.position.set(pos.x + Math.cos(ang) * dist, pos.y + 0.25 + Math.random() * 0.5, pos.z + Math.sin(ang) * dist);
        const rise = 2.0 + Math.random() * 2.4;
        const swayPhase = Math.random() * Math.PI * 2;
        trackEffect(m, duration, (obj, t, dt) => {
          obj.position.y += rise * dt;
          obj.position.x += Math.sin(t * 7 + swayPhase) * dt * 0.75;
          obj.scale.setScalar((0.7 + Math.sin(t * Math.PI) * 0.7) * (isBurst ? 1.25 : 1.0));
          obj.material.opacity = Math.sin(t * Math.PI) * 0.78;
        });
      }
    } else if (theme === 'crimson') {
      for (let i = 0; i < pCount; i++) {
        const ang = (i / pCount) * Math.PI * 2 + Math.random() * 0.3;
        const r = 0.7 + Math.random() * (isBurst ? 6.5 : 3.8);
        const mat = new THREE.MeshBasicMaterial({
          color: i % 2 === 0 ? new THREE.Color(0xfb7185).multiplyScalar(1.45) : new THREE.Color(0xfbbf24).multiplyScalar(1.5),
          transparent: true,
          opacity: 0.95,
          blending: THREE.AdditiveBlending,
          depthWrite: false
        });
        const m = new THREE.Mesh(emberGeo, mat);
        m.position.set(pos.x + Math.cos(ang) * r * 0.4, pos.y + 0.3, pos.z + Math.sin(ang) * r * 0.4);
        const outSpd = r * 1.15;
        const upSpd = 3.2 + Math.random() * 3.5;
        trackEffect(m, duration * 0.9, (obj, t, dt) => {
          obj.position.x += Math.cos(ang) * outSpd * dt * (1 - t * 0.5);
          obj.position.z += Math.sin(ang) * outSpd * dt * (1 - t * 0.5);
          obj.position.y += upSpd * dt;
          obj.rotation.x += dt * 6;
          obj.rotation.y += dt * 7;
          obj.scale.setScalar((1.2 + Math.sin(t * Math.PI)) * (1 - t * 0.7));
          obj.material.opacity = 1 - t;
        });
      }
    } else if (theme === 'thunder' || theme === 'electro') {
      const boltCount = isBurst ? 7 : 3;
      for (let b = 0; b < boltCount; b++) {
        const a = (b / boltCount) * Math.PI * 2 + Math.random() * 0.5;
        const dist = isBurst ? (2.2 + Math.random() * 5.2) : (1.5 + Math.random() * 2.5);
        setTimeout(() => {
          spawnLightningBolt(
            new THREE.Vector3(pos.x + Math.cos(a) * dist, pos.y, pos.z + Math.sin(a) * dist),
            '#c084fc'
          );
        }, b * 55);
      }
      spawnHitSparkVFX(pos, 0xc084fc, true, isBurst ? 18 : 10);
    } else {
      for (let i = 0; i < pCount; i++) {
        const startAng = (i / pCount) * Math.PI * 2;
        const r = 1.0 + Math.random() * (isBurst ? 6.4 : 3.5);
        const mat = new THREE.MeshBasicMaterial({
          color: i % 2 === 0 ? primary.clone().multiplyScalar(1.4) : trim.clone().multiplyScalar(1.45),
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.95,
          blending: THREE.AdditiveBlending,
          depthWrite: false
        });
        const m = new THREE.Mesh(starGeo, mat);
        m.position.set(pos.x, pos.y + 0.35, pos.z);
        const rise = 2.6 + Math.random() * 3.0;
        trackEffect(m, duration, (obj, t, dt) => {
          const ang = startAng + t * 4.8;
          const curR = r * (0.4 + t * 0.85);
          obj.position.x = pos.x + Math.cos(ang) * curR;
          obj.position.z = pos.z + Math.sin(ang) * curR;
          obj.position.y += rise * dt;
          obj.rotation.y += dt * 5;
          obj.rotation.z += dt * 4;
          obj.scale.setScalar((isBurst ? 1.35 : 1.0) * Math.sin(t * Math.PI));
          obj.material.opacity = Math.sin(t * Math.PI);
        });
      }
    }
  }

  // 7. Exploration Starlight Fountain (Chests & Waypoints)
  function spawnExplorationFountainVFX(pos, primaryHex = 0xfde047, secondaryHex = 0xfff5d6) {
    const pCol = new THREE.Color(primaryHex).multiplyScalar(1.42);
    const sCol = new THREE.Color(secondaryHex).multiplyScalar(1.45);
    spawnLightPillarVFX(pos, primaryHex, secondaryHex, 1.4, 6.0, 0.9);

    const count = 26;
    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2 + Math.random() * 0.3;
      const outSpd = 1.4 + Math.random() * 2.6;
      const vy = 4.6 + Math.random() * 3.2;
      const mat = new THREE.MeshBasicMaterial({
        color: i % 2 === 0 ? pCol : sCol,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      });
      const m = new THREE.Mesh(i % 2 === 0 ? starGeo : emberGeo, mat);
      m.position.set(pos.x, pos.y + 0.6, pos.z);
      const vx = Math.cos(ang) * outSpd;
      const vz = Math.sin(ang) * outSpd;
      trackEffect(m, 0.88 + Math.random() * 0.3, (obj, t, dt) => {
        obj.position.x += vx * dt;
        obj.position.z += vz * dt;
        obj.position.y += (vy - 9.2 * t) * dt;
        obj.rotation.y += dt * 6;
        obj.rotation.z += dt * 5;
        obj.scale.setScalar(Math.max(0.05, 1.05 * (1 - t)));
        obj.material.opacity = 1 - t;
      });
    }
  }

  // 8. Resonance Form Switch Veil
  function spawnResonanceSwitchVFX(pos, def) {
    const primary = new THREE.Color((def && def.color) || '#a855f7');
    const trim = new THREE.Color((def && def.trimColor) || 0x38bdf8);
    spawnMagicCircleVFX(pos, def, 2.35, 0.65);
    spawnLightPillarVFX(pos, primary, trim, 1.05, 3.6, 0.52);

    for (let i = 0; i < 12; i++) {
      const ang = (i / 12) * Math.PI * 2;
      const mat = new THREE.MeshBasicMaterial({
        color: i % 2 === 0 ? primary.clone().multiplyScalar(1.4) : trim.clone().multiplyScalar(1.45),
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      });
      const m = new THREE.Mesh(starGeo, mat);
      m.position.set(pos.x, pos.y + 0.3, pos.z);
      trackEffect(m, 0.58, (obj, t, dt) => {
        const a = ang + t * 5.2;
        const r = 0.72 + t * 0.55;
        obj.position.x = pos.x + Math.cos(a) * r;
        obj.position.z = pos.z + Math.sin(a) * r;
        obj.position.y = pos.y + 0.25 + t * 2.1;
        obj.rotation.y += dt * 6;
        obj.scale.setScalar(0.85 * Math.sin(t * Math.PI));
        obj.material.opacity = Math.sin(t * Math.PI);
      });
    }
  }

  // 9. Perfect Dodge Silver-Cyan Time Ripple
  function spawnPerfectDodgeVFX(pos) {
    const rippleGeo = new THREE.RingGeometry(0.4, 0.82, 32);
    const rippleMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0xbae6fd).multiplyScalar(1.5),
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const ripple = new THREE.Mesh(rippleGeo, rippleMat);
    ripple.rotation.x = -Math.PI / 2;
    ripple.position.set(pos.x, pos.y + 0.85, pos.z);
    trackEffect(ripple, 0.42, (m, t) => {
      const s = 1 + t * 5.2;
      m.scale.set(s, s, 1);
      m.material.opacity = (1 - t) * 0.9;
    }, true);
    spawnHitSparkVFX(pos, 0x7dd3fc, false, 10);
  }

  // 10. Crisp Additive Shockwave Ring
  function spawnRingVFX(pos, color, maxRadius = 4.2, duration = 0.42) {
    const ringGeo = new THREE.RingGeometry(0.45, 0.85, 28);
    const mat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(color).multiplyScalar(1.35),
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.88,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const mesh = new THREE.Mesh(ringGeo, mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(pos.x, pos.y + 0.35, pos.z);
    trackEffect(mesh, duration, (m, t) => {
      const s = 1 + t * maxRadius;
      m.scale.set(s, s, 1);
      m.material.opacity = (1 - t) * 0.85;
    }, true);
  }

  function update(dt) {
    for (let i = activeEffects.length - 1; i >= 0; i--) {
      const fx = activeEffects[i];
      fx.age += dt;
      const t = Math.min(1, fx.age / fx.duration);
      if (fx.age >= fx.duration) {
        scene.remove(fx.mesh);
        disposeObjectResources(fx.mesh, fx.disposeGeo);
        activeEffects.splice(i, 1);
      } else {
        fx.updateFn(fx.mesh, t, dt);
      }
    }
  }

  return {
    spawnSlashVFX,
    spawnHitSparkVFX,
    spawnMagicCircleVFX,
    spawnSkillVFX,
    spawnLightningBolt,
    createElectroOrbVisual,
    removeElectroOrbVisual,
    spawnElectroTrailSpark,
    spawnChainArcVFX,
    spawnMiniThunderStarVFX,
    createElectroAimReticle,
    spawnThunderstrikeVFX,
    createElectroMarkVisual,
    createElectroBeamController,
    spawnExplorationFountainVFX,
    spawnResonanceSwitchVFX,
    spawnPerfectDodgeVFX,
    spawnRingVFX,
    update
  };
}
