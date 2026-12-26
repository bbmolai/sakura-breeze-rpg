// Haute-Couture Gothic Title Stage inside Real 3D Notre-Dame de Paris Nave
// Palette: Obsidian × Silver-Violet × Pale-Gold Chiaroscuro Cathedral
// Zero-build static ES Module for Three.js 0.169.0

import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';

const HERO_STAGE_POSE = Object.freeze({ x: 0, y: 0.78, z: -1.5, yaw: Math.PI });
const FLOOR_Y = 0.36;
const ROSE_CENTER = new THREE.Vector3(0, 16.5, 6.60);

function clamp01(v) {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : (v > 1 ? 1 : v);
}

function smoothstep(e0, e1, x) {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

function createSeededRand(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// =============================================================================
// 1. PROCEDURAL HIGH-RES TEXTURE GENERATORS
// =============================================================================

function configureTexture(tex, renderer, { srgb = true, repeat = false } = {}) {
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  if (repeat) {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
  } else {
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
  }
  const maxAniso = renderer?.capabilities?.getMaxAnisotropy
    ? Math.min(8, renderer.capabilities.getMaxAnisotropy())
    : 4;
  tex.anisotropy = maxAniso;
  tex.needsUpdate = true;
  return tex;
}

// 1024x1024 Engraved Celestial Astrolabe Outer Compass Ring (Roman Numerals I..XII, 360 ticks, filigree)
function createAstrolabeOuterTexture(renderer) {
  const size = 1024;
  const cv = document.createElement('canvas');
  cv.width = size;
  cv.height = size;
  const ctx = cv.getContext('2d');
  const cx = size * 0.5;
  const cy = size * 0.5;
  const R = size * 0.47;

  ctx.clearRect(0, 0, size, size);

  const silver = 'rgba(244, 240, 255, 0.98)';
  const silverSoft = 'rgba(214, 208, 242, 0.68)';
  const silverFaint = 'rgba(196, 188, 232, 0.34)';
  const paleGold = 'rgba(238, 214, 162, 0.96)';
  const paleGoldSoft = 'rgba(224, 196, 140, 0.58)';

  // Concentric precision astronomical rings (sharpened for razor clarity in overhead dive)
  const rings = [
    { r: R * 0.995, w: 2.8, col: silver },
    { r: R * 0.968, w: 1.4, col: silverSoft },
    { r: R * 0.915, w: 2.3, col: paleGold },
    { r: R * 0.892, w: 1.2, col: silverFaint },
    { r: R * 0.785, w: 2.4, col: silver },
    { r: R * 0.760, w: 1.2, col: paleGoldSoft },
    { r: R * 0.655, w: 1.6, col: silverSoft },
    { r: R * 0.520, w: 1.4, col: silverFaint }
  ];
  for (const ring of rings) {
    ctx.strokeStyle = ring.col;
    ctx.lineWidth = ring.w;
    ctx.beginPath();
    ctx.arc(cx, cy, ring.r, 0, Math.PI * 2);
    ctx.stroke();
  }

  // 360 degree precision compass ticks between outer rings
  for (let deg = 0; deg < 360; deg++) {
    const rad = (deg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const isCardinal = deg % 90 === 0;
    const isMajor = deg % 30 === 0;
    const isMed = deg % 5 === 0;

    const rOuter = R * 0.968;
    const rInner = isCardinal ? R * 0.892 : (isMajor ? R * 0.915 : (isMed ? R * 0.935 : R * 0.952));
    ctx.strokeStyle = isMajor ? paleGold : (isMed ? silver : silverFaint);
    ctx.lineWidth = isCardinal ? 3.2 : (isMajor ? 2.2 : (isMed ? 1.35 : 0.85));
    ctx.beginPath();
    ctx.moveTo(cx + cos * rInner, cy + sin * rInner);
    ctx.lineTo(cx + cos * rOuter, cy + sin * rOuter);
    ctx.stroke();

    // Inner degree scale ticks on R*0.76..0.785
    if (deg % 3 === 0) {
      const rA = R * 0.760;
      const rB = deg % 15 === 0 ? R * 0.735 : R * 0.748;
      ctx.strokeStyle = deg % 30 === 0 ? paleGold : silverFaint;
      ctx.lineWidth = deg % 30 === 0 ? 1.3 : 0.7;
      ctx.beginPath();
      ctx.moveTo(cx + cos * rA, cy + sin * rA);
      ctx.lineTo(cx + cos * rB, cy + sin * rB);
      ctx.stroke();
    }
  }

  // 12 Roman numerals (I..XII) engraved radially inside the main astrolabe band
  const romans = ['XII', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI'];
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '500 28px "Cormorant Garamond", "Cinzel", Georgia, "Times New Roman", serif';
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2 - Math.PI / 2;
    const nr = R * 0.840;
    ctx.save();
    ctx.translate(cx + Math.cos(a) * nr, cy + Math.sin(a) * nr);
    ctx.rotate(a + Math.PI / 2);
    ctx.fillStyle = i % 3 === 0 ? paleGold : silver;
    ctx.fillText(romans[i], 0, 0);
    ctx.restore();

    // Radial Gothic divider spokes between numerals
    const spokeA = a + Math.PI / 12;
    ctx.strokeStyle = silverFaint;
    ctx.lineWidth = 0.95;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(spokeA) * R * 0.785, cy + Math.sin(spokeA) * R * 0.785);
    ctx.lineTo(cx + Math.cos(spokeA) * R * 0.892, cy + Math.sin(spokeA) * R * 0.892);
    ctx.stroke();
  }

  // Eccentric celestial meridian ellipses & solstice arcs
  ctx.save();
  ctx.strokeStyle = silverFaint;
  ctx.lineWidth = 1.0;
  for (let k = 0; k < 3; k++) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate((k * Math.PI) / 3);
    ctx.beginPath();
    ctx.ellipse(0, 0, R * 0.755, R * 0.44, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();

  // 4 Cardinal Gothic Diamond Starburst Finials & 8 Intercardinal Pointers
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    const isCard = i % 2 === 0;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(a);

    // Fine sightline across ring
    ctx.strokeStyle = isCard ? paleGoldSoft : silverFaint;
    ctx.lineWidth = isCard ? 1.2 : 0.8;
    ctx.beginPath();
    ctx.moveTo(R * 0.52, 0);
    ctx.lineTo(R * 0.995, 0);
    ctx.stroke();

    // Diamond finial at R*0.915
    const dr = R * 0.915;
    const ds = isCard ? 12 : 6.5;
    ctx.fillStyle = isCard ? paleGold : silver;
    ctx.beginPath();
    ctx.moveTo(dr + ds * 1.45, 0);
    ctx.lineTo(dr, ds * 0.58);
    ctx.lineTo(dr - ds * 1.15, 0);
    ctx.lineTo(dr, -ds * 0.58);
    ctx.closePath();
    ctx.fill();

    // Small circular lunar node at R*0.655
    ctx.strokeStyle = isCard ? paleGold : silverSoft;
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.arc(R * 0.655, 0, isCard ? 6.5 : 4.0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  return configureTexture(new THREE.CanvasTexture(cv), renderer, { srgb: true });
}

// 1024x1024 Inner Counter-Rotating Gothic Starburst & Filigree Sigil
function createAstrolabeInnerTexture(renderer) {
  const size = 1024;
  const cv = document.createElement('canvas');
  cv.width = size;
  cv.height = size;
  const ctx = cv.getContext('2d');
  const cx = size * 0.5;
  const cy = size * 0.5;
  const R = size * 0.45;

  ctx.clearRect(0, 0, size, size);

  const silver = 'rgba(236, 230, 255, 0.92)';
  const silverSoft = 'rgba(206, 198, 244, 0.56)';
  const violetGlow = 'rgba(186, 168, 248, 0.44)';
  const paleGold = 'rgba(236, 212, 160, 0.90)';

  // Outer dotted orbital circle
  ctx.save();
  ctx.setLineDash([5, 9]);
  ctx.strokeStyle = silver;
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.arc(cx, cy, R * 0.94, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([2, 12]);
  ctx.strokeStyle = paleGold;
  ctx.beginPath();
  ctx.arc(cx, cy, R * 0.68, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // Solid delicate concentric rings
  [0.86, 0.62, 0.42, 0.24].forEach((f, idx) => {
    ctx.strokeStyle = idx % 2 === 0 ? silverSoft : violetGlow;
    ctx.lineWidth = idx === 0 ? 1.5 : 1.0;
    ctx.beginPath();
    ctx.arc(cx, cy, R * f, 0, Math.PI * 2);
    ctx.stroke();
  });

  // 12-point Gothic Star Dodecagram (3 interlaced squares)
  for (let sq = 0; sq < 3; sq++) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate((sq * Math.PI) / 6);
    ctx.strokeStyle = sq === 0 ? paleGold : silverSoft;
    ctx.lineWidth = sq === 0 ? 1.4 : 1.05;
    const s = R * 0.86;
    ctx.beginPath();
    for (let k = 0; k < 4; k++) {
      const a = (k * Math.PI) / 2;
      const px = Math.cos(a) * s;
      const py = Math.sin(a) * s;
      if (k === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.stroke();
    ctx.restore();
  }

  // 12 Gothic pointed rose petal arcs radiating from center
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(a);

    ctx.strokeStyle = i % 3 === 0 ? paleGold : silverSoft;
    ctx.lineWidth = 1.15;
    ctx.beginPath();
    ctx.moveTo(R * 0.24, 0);
    ctx.quadraticCurveTo(R * 0.56, R * 0.14, R * 0.86, 0);
    ctx.quadraticCurveTo(R * 0.56, -R * 0.14, R * 0.24, 0);
    ctx.stroke();

    // Small 4-point celestial star at R * 0.86
    const sx = R * 0.86;
    const ss = i % 3 === 0 ? 9 : 5.5;
    ctx.fillStyle = i % 3 === 0 ? paleGold : silver;
    ctx.beginPath();
    ctx.moveTo(sx + ss, 0);
    ctx.quadraticCurveTo(sx + ss * 0.18, ss * 0.18, sx, ss);
    ctx.quadraticCurveTo(sx - ss * 0.18, ss * 0.18, sx - ss, 0);
    ctx.quadraticCurveTo(sx - ss * 0.18, -ss * 0.18, sx, -ss);
    ctx.quadraticCurveTo(sx + ss * 0.18, -ss * 0.18, sx + ss, 0);
    ctx.fill();

    ctx.restore();
  }

  return configureTexture(new THREE.CanvasTexture(cv), renderer, { srgb: true });
}

// 1024x1024 High-Contrast Jet-Black Obsidian Gothic West Rose Tracery & Restrained Silver-Violet Glass
function createWestRoseTraceryTexture(renderer) {
  const size = 1024;
  const cv = document.createElement('canvas');
  cv.width = size;
  cv.height = size;
  const ctx = cv.getContext('2d');
  const cx = size * 0.5;
  const cy = size * 0.5;
  const R = size * 0.482;

  ctx.clearRect(0, 0, size, size);

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, R * 0.985, 0, Math.PI * 2);
  ctx.clip();

  // Deep obsidian base inside circular aperture
  ctx.fillStyle = '#07060d';
  ctx.fillRect(0, 0, size, size);

  // Restrained haute-couture silver-alabaster / champagne / pale-violet backlit stained glass
  // (Calibrated below white-clip so every jet-black Gothic stone mullion reads razor-sharp!)
  const radGrad = ctx.createRadialGradient(cx, cy, R * 0.02, cx, cy, R * 0.97);
  radGrad.addColorStop(0.0, 'rgba(232, 228, 244, 1.0)');
  radGrad.addColorStop(0.16, 'rgba(206, 198, 232, 0.98)');
  radGrad.addColorStop(0.46, 'rgba(164, 154, 206, 0.94)');
  radGrad.addColorStop(0.74, 'rgba(136, 126, 178, 0.90)');
  radGrad.addColorStop(0.90, 'rgba(176, 158, 130, 0.86)');
  radGrad.addColorStop(1.0, 'rgba(28, 24, 42, 0.95)');
  ctx.fillStyle = radGrad;
  ctx.fillRect(0, 0, size, size);

  // 12 faceted stained-glass sector tonal shifts (alabaster silver, smoky amethyst, muted antique champagne)
  const sectorCols = [
    'rgba(218, 212, 242, 0.24)',
    'rgba(216, 198, 166, 0.20)',
    'rgba(154, 146, 208, 0.24)'
  ];
  for (let i = 0; i < 12; i++) {
    const a0 = (i / 12) * Math.PI * 2;
    const a1 = ((i + 1) / 12) * Math.PI * 2;
    ctx.fillStyle = sectorCols[i % 3];
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, R * 0.95, a0, a1);
    ctx.closePath();
    ctx.fill();
  }

  // Subtle fine leaded diamond glass mosaic web behind main carved stone ribs
  ctx.strokeStyle = 'rgba(12, 10, 20, 0.62)';
  ctx.lineWidth = 2.4;
  for (const rRing of [0.30, 0.41, 0.50, 0.66, 0.82]) {
    ctx.beginPath();
    ctx.arc(cx, cy, R * rRing, 0, Math.PI * 2);
    ctx.stroke();
  }

  // BOLD JET-BLACK OBSIDIAN GOTHIC STONE TRACERY (high-contrast museum silhouette!)
  const stoneInk = 'rgba(4, 3, 9, 0.995)';
  const stoneDeep = 'rgba(7, 6, 14, 0.98)';
  const silverRim = 'rgba(222, 216, 242, 0.36)';

  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const aMid = a + Math.PI / 12;

    // 12 Heavy Primary Radial Stone Colonnettes
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(a);

    ctx.strokeStyle = stoneInk;
    ctx.lineWidth = 17;
    ctx.beginPath();
    ctx.moveTo(R * 0.16, 0);
    ctx.lineTo(R * 0.97, 0);
    ctx.stroke();

    // Sculpted Gothic colonnette capital flare at R*0.56
    ctx.fillStyle = stoneInk;
    ctx.beginPath();
    ctx.arc(R * 0.56, 0, 12.5, 0, Math.PI * 2);
    ctx.fill();

    // Ultra-subtle cool silver bevel edge along one flank of spoke
    ctx.strokeStyle = silverRim;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(R * 0.20, -8.5);
    ctx.lineTo(R * 0.92, -8.5);
    ctx.stroke();
    ctx.restore();

    // Gothic Pointed Petals, Quatrefoil Medallions & Double Outer Trefoil Cusps
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(aMid);

    // Bold inner lancet pointed petal arch
    ctx.strokeStyle = stoneInk;
    ctx.lineWidth = 13.5;
    ctx.beginPath();
    ctx.moveTo(R * 0.21, -R * 0.052);
    ctx.quadraticCurveTo(R * 0.44, -R * 0.125, R * 0.57, 0);
    ctx.quadraticCurveTo(R * 0.44, R * 0.125, R * 0.21, R * 0.052);
    ctx.stroke();

    // Central lead spine inside each petal
    ctx.strokeStyle = stoneDeep;
    ctx.lineWidth = 5.5;
    ctx.beginPath();
    ctx.moveTo(R * 0.21, 0);
    ctx.lineTo(R * 0.57, 0);
    ctx.stroke();

    // Bold outer Gothic rosette oculus medallion at R*0.74
    ctx.strokeStyle = stoneInk;
    ctx.lineWidth = 15.5;
    ctx.beginPath();
    ctx.arc(R * 0.74, 0, R * 0.116, 0, Math.PI * 2);
    ctx.stroke();

    // Crisp dark quatrefoil cusps carved inside each medallion
    ctx.strokeStyle = stoneInk;
    ctx.lineWidth = 7.2;
    for (let q = 0; q < 4; q++) {
      const qa = (q * Math.PI) / 2;
      ctx.beginPath();
      ctx.arc(R * 0.74 + Math.cos(qa) * R * 0.054, Math.sin(qa) * R * 0.054, R * 0.048, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.fillStyle = stoneInk;
    ctx.beginPath();
    ctx.arc(R * 0.74, 0, 7.5, 0, Math.PI * 2);
    ctx.fill();

    // Outer 24 secondary mullions & pointed trefoil arches around outer ring
    for (const side of [-1, 1]) {
      const subA = side * (Math.PI / 24);
      ctx.save();
      ctx.rotate(subA);
      ctx.strokeStyle = stoneInk;
      ctx.lineWidth = 11.0;
      ctx.beginPath();
      ctx.moveTo(R * 0.58, 0);
      ctx.lineTo(R * 0.96, 0);
      ctx.stroke();

      // Gothic outer trefoil cusp arch
      ctx.lineWidth = 8.5;
      ctx.beginPath();
      ctx.arc(R * 0.905, 0, R * 0.054, -Math.PI * 0.68, Math.PI * 0.68);
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();
  }

  // Heavy Concentric Carved Stone Tracery Rings
  const traceryRings = [
    { r: R * 0.968, w: 30, col: stoneInk },
    { r: R * 0.878, w: 12.5, col: stoneInk },
    { r: R * 0.585, w: 17.5, col: stoneInk },
    { r: R * 0.200, w: 16.0, col: stoneInk },
    { r: R * 0.112, w: 8.5, col: stoneDeep }
  ];
  for (const tr of traceryRings) {
    ctx.strokeStyle = tr.col;
    ctx.lineWidth = tr.w;
    ctx.beginPath();
    ctx.arc(cx, cy, tr.r, 0, Math.PI * 2);
    ctx.stroke();
  }

  // 12-petal center core rosette carving (keeps center sculpted, never a blank white blob!)
  ctx.strokeStyle = stoneInk;
  ctx.lineWidth = 5.5;
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * R * 0.035, cy + Math.sin(a) * R * 0.035);
    ctx.lineTo(cx + Math.cos(a) * R * 0.195, cy + Math.sin(a) * R * 0.195);
    ctx.stroke();
  }
  ctx.fillStyle = stoneInk;
  ctx.beginPath();
  ctx.arc(cx, cy, 13, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();

  return configureTexture(new THREE.CanvasTexture(cv), renderer, { srgb: true });
}

// 1024x1024 4-Variant Gilded Gothic Folio / Tarot Scripture Atlas (2x2 tiles)
function createGildedFolioAtlasTexture(renderer) {
  const size = 1024;
  const half = size * 0.5;
  const cv = document.createElement('canvas');
  cv.width = size;
  cv.height = size;
  const ctx = cv.getContext('2d');

  function drawDoubleBorder(ox, oy, strokeA, strokeB) {
    const pad1 = 22;
    const pad2 = 34;
    ctx.strokeStyle = strokeA;
    ctx.lineWidth = 3.0;
    ctx.strokeRect(ox + pad1, oy + pad1, half - pad1 * 2, half - pad1 * 2);

    ctx.strokeStyle = strokeB;
    ctx.lineWidth = 1.4;
    ctx.strokeRect(ox + pad2, oy + pad2, half - pad2 * 2, half - pad2 * 2);

    // 4 Corner Gothic diamonds
    const corners = [
      [ox + pad2, oy + pad2],
      [ox + half - pad2, oy + pad2],
      [ox + pad2, oy + half - pad2],
      [ox + half - pad2, oy + half - pad2]
    ];
    ctx.fillStyle = strokeA;
    for (const [x, y] of corners) {
      ctx.beginPath();
      ctx.moveTo(x, y - 9);
      ctx.lineTo(x + 9, y);
      ctx.lineTo(x, y + 9);
      ctx.lineTo(x - 9, y);
      ctx.closePath();
      ctx.fill();
    }
  }

  // --- Tile (0, 0): Obsidian & Pale-Gold Tarot Arcana ("XVII · L'ÉTOILE") ---
  {
    const ox = 0, oy = 0;
    const g = ctx.createLinearGradient(ox, oy, ox + half, oy + half);
    g.addColorStop(0, '#171524');
    g.addColorStop(0.5, '#0f0e18');
    g.addColorStop(1, '#1c182a');
    ctx.fillStyle = g;
    ctx.fillRect(ox, oy, half, half);

    drawDoubleBorder(ox, oy, '#dec48c', 'rgba(218, 206, 245, 0.55)');

    const cx = ox + half * 0.5;
    const cy = oy + half * 0.48;
    // Gothic pointed arch frame inside card
    ctx.strokeStyle = 'rgba(222, 196, 140, 0.72)';
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    ctx.moveTo(cx - 130, oy + 410);
    ctx.lineTo(cx - 130, oy + 195);
    ctx.quadraticCurveTo(cx - 130, oy + 100, cx, oy + 78);
    ctx.quadraticCurveTo(cx + 130, oy + 100, cx + 130, oy + 195);
    ctx.lineTo(cx + 130, oy + 410);
    ctx.closePath();
    ctx.stroke();

    // Central 8-point celestial star & orbital rings
    ctx.strokeStyle = 'rgba(226, 220, 248, 0.78)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(cx, cy, 86, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, 62, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = '#ead29c';
    ctx.beginPath();
    for (let i = 0; i < 16; i++) {
      const a = (i * Math.PI) / 8;
      const rr = i % 2 === 0 ? 74 : 18;
      const px = cx + Math.cos(a) * rr;
      const py = cy + Math.sin(a) * rr;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();

    // Roman numeral caption
    ctx.fillStyle = '#e5cf9c';
    ctx.font = '500 22px Georgia, serif';
    ctx.textAlign = 'center';
    ctx.fillText('XVII · L\'ÉTOILE', cx, oy + 452);
  }

  // --- Tile (1, 0): Smoked Antique Dark-Parchment Illuminated Gothic Scripture ---
  {
    const ox = half, oy = 0;
    const g = ctx.createLinearGradient(ox, oy, ox + half, oy + half);
    g.addColorStop(0, '#3e3844');
    g.addColorStop(0.55, '#2d2833');
    g.addColorStop(1, '#211d28');
    ctx.fillStyle = g;
    ctx.fillRect(ox, oy, half, half);

    // Deep burned-vellum edge vignette
    ctx.strokeStyle = 'rgba(10, 9, 16, 0.58)';
    ctx.lineWidth = 22;
    ctx.strokeRect(ox + 11, oy + 11, half - 22, half - 22);

    drawDoubleBorder(ox, oy, '#c7ab72', 'rgba(196, 188, 220, 0.42)');

    // Illuminated drop-cap box
    ctx.fillStyle = '#12101a';
    ctx.fillRect(ox + 56, oy + 62, 92, 92);
    ctx.strokeStyle = '#c8aa6e';
    ctx.lineWidth = 2.4;
    ctx.strokeRect(ox + 56, oy + 62, 92, 92);
    ctx.fillStyle = '#e5cf9c';
    ctx.font = '600 62px Georgia, serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', ox + 102, oy + 111);

    // Fine silver-parchment calligraphic ink lines simulating authentic antique Gothic manuscript
    ctx.strokeStyle = 'rgba(218, 206, 186, 0.52)';
    for (let row = 0; row < 16; row++) {
      const y = oy + 74 + row * 23;
      const startX = row < 4 ? ox + 168 : ox + 58;
      const endX = ox + half - 62 - ((row * 37) % 52);
      ctx.lineWidth = row % 5 === 0 ? 2.4 : 1.7;
      ctx.beginPath();
      ctx.moveTo(startX, y);
      for (let x = startX; x < endX; x += 14) {
        const wave = Math.sin(x * 0.14 + row * 2.1) * 2.4;
        ctx.lineTo(x + 7, y + wave);
      }
      ctx.stroke();
    }

    // Tarnished gold-leaf marginalia ornament at bottom
    ctx.strokeStyle = '#b6985e';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(ox + 110, oy + 450);
    ctx.lineTo(ox + half - 110, oy + 450);
    ctx.stroke();
  }

  // --- Tile (0, 1): Smoked Silver-Violet Celestial Chart Folio ---
  {
    const ox = 0, oy = half;
    const g = ctx.createLinearGradient(ox, oy, ox + half, oy + half);
    g.addColorStop(0, '#221f35');
    g.addColorStop(0.5, '#161425');
    g.addColorStop(1, '#26213c');
    ctx.fillStyle = g;
    ctx.fillRect(ox, oy, half, half);

    drawDoubleBorder(ox, oy, '#cfc6ea', 'rgba(218, 192, 138, 0.55)');

    const cx = ox + half * 0.5;
    const cy = oy + half * 0.5;
    ctx.strokeStyle = 'rgba(216, 210, 245, 0.65)';
    ctx.lineWidth = 1.4;
    for (const rr of [158, 118, 76, 38]) {
      ctx.beginPath();
      ctx.arc(cx, cy, rr, 0, Math.PI * 2);
      ctx.stroke();
    }
    // Crossed orbital ellipses + constellation nodes
    ctx.strokeStyle = 'rgba(226, 200, 146, 0.72)';
    ctx.beginPath();
    ctx.ellipse(cx, cy, 165, 68, 0.45, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(cx, cy, 165, 68, -0.45, 0, Math.PI * 2);
    ctx.stroke();

    const pts = [
      [-92, -64], [-28, -96], [42, -52], [96, 18], [34, 88], [-46, 74], [-102, 14]
    ];
    ctx.strokeStyle = 'rgba(240, 236, 255, 0.62)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    pts.forEach(([px, py], i) => {
      if (i === 0) ctx.moveTo(cx + px, cy + py);
      else ctx.lineTo(cx + px, cy + py);
    });
    ctx.closePath();
    ctx.stroke();

    ctx.fillStyle = '#f6eccd';
    for (const [px, py] of pts) {
      ctx.beginPath();
      ctx.arc(cx + px, cy + py, 5.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // --- Tile (1, 1): Smoked Silver-Slate Cathedral Organ Canticle ---
  {
    const ox = half, oy = half;
    const g = ctx.createLinearGradient(ox, oy, ox + half, oy + half);
    g.addColorStop(0, '#343044');
    g.addColorStop(0.5, '#262334');
    g.addColorStop(1, '#1b1827');
    ctx.fillStyle = g;
    ctx.fillRect(ox, oy, half, half);

    drawDoubleBorder(ox, oy, '#b9a682', 'rgba(202, 194, 232, 0.45)');

    // 5 Gothic musical staves with silver & tarnished-gold diamond neumes
    for (let st = 0; st < 5; st++) {
      const sy = oy + 84 + st * 76;
      ctx.strokeStyle = 'rgba(210, 204, 232, 0.44)';
      ctx.lineWidth = 1.3;
      for (let ln = 0; ln < 4; ln++) {
        ctx.beginPath();
        ctx.moveTo(ox + 60, sy + ln * 10);
        ctx.lineTo(ox + half - 60, sy + ln * 10);
        ctx.stroke();
      }
      // Diamond neumes
      for (let n = 0; n < 8; n++) {
        const nx = ox + 88 + n * 44;
        const ny = sy + ((n * 3 + st * 2) % 4) * 10;
        ctx.fillStyle = n % 3 === 0 ? '#d9be86' : '#cfc8e6';
        ctx.beginPath();
        ctx.moveTo(nx, ny - 6);
        ctx.lineTo(nx + 6.5, ny);
        ctx.lineTo(nx, ny + 6);
        ctx.lineTo(nx - 6.5, ny);
        ctx.closePath();
        ctx.fill();
      }
    }
  }

  return configureTexture(new THREE.CanvasTexture(cv), renderer, { srgb: true });
}

// 512x512 Carved Dark Obsidian Stone / Cathedral Door Texture
function createObsidianCarvedTexture(renderer) {
  const size = 512;
  const cv = document.createElement('canvas');
  cv.width = size;
  cv.height = size;
  const ctx = cv.getContext('2d');

  ctx.fillStyle = '#0d0c16';
  ctx.fillRect(0, 0, size, size);

  // Subtle smoked marble mineral striations
  const rng = createSeededRand(2026);
  for (let i = 0; i < 65; i++) {
    const x0 = rng() * size;
    const y0 = rng() * size;
    ctx.strokeStyle = i % 3 === 0
      ? 'rgba(155, 148, 192, 0.075)'
      : 'rgba(84, 78, 112, 0.08)';
    ctx.lineWidth = 0.8 + rng() * 2.2;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.bezierCurveTo(
      x0 + (rng() - 0.5) * 180, y0 + (rng() - 0.5) * 120,
      x0 + (rng() - 0.5) * 220, y0 + (rng() - 0.5) * 160,
      x0 + (rng() - 0.5) * 260, y0 + (rng() - 0.5) * 180
    );
    ctx.stroke();
  }

  // Subtle Gothic pointed-arch panel carving relief
  ctx.strokeStyle = 'rgba(182, 174, 212, 0.14)';
  ctx.lineWidth = 2.0;
  for (let col = 0; col < 4; col++) {
    const px = col * 128 + 14;
    const pw = 100;
    ctx.beginPath();
    ctx.moveTo(px, 470);
    ctx.lineTo(px, 130);
    ctx.quadraticCurveTo(px, 52, px + pw * 0.5, 34);
    ctx.quadraticCurveTo(px + pw, 52, px + pw, 130);
    ctx.lineTo(px + pw, 470);
    ctx.closePath();
    ctx.stroke();
  }

  return configureTexture(new THREE.CanvasTexture(cv), renderer, { srgb: true, repeat: true });
}

// 256x256 Soft Radial Bokeh / Candle Halo Texture
function createSoftHaloTexture(renderer) {
  const size = 256;
  const cv = document.createElement('canvas');
  cv.width = size;
  cv.height = size;
  const ctx = cv.getContext('2d');
  const cx = size * 0.5;
  const g = ctx.createRadialGradient(cx, cx, 0, cx, cx, cx);
  g.addColorStop(0.0, 'rgba(255, 250, 238, 1.0)');
  g.addColorStop(0.22, 'rgba(255, 224, 176, 0.68)');
  g.addColorStop(0.55, 'rgba(218, 175, 132, 0.18)');
  g.addColorStop(1.0, 'rgba(160, 120, 180, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return configureTexture(new THREE.CanvasTexture(cv), renderer, { srgb: true });
}

// =============================================================================
// 2. CUSTOM NAN-SAFE SHADER MATERIALS
// =============================================================================

// Custom NaN-sanitized obsidian reflector shader (compatible with Three.js r169 Reflector)
function createObsidianReflectorShader() {
  return {
    name: 'ObsidianCathedralReflectorShader',
    uniforms: {
      color: { value: null },
      tDiffuse: { value: null },
      textureMatrix: { value: null }
    },
    vertexShader: /* glsl */ `
      uniform mat4 textureMatrix;
      varying vec4 vUv;
      varying vec2 vLocalUv;
      void main() {
        vUv = textureMatrix * vec4(position, 1.0);
        vLocalUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 color;
      uniform sampler2D tDiffuse;
      varying vec4 vUv;
      varying vec2 vLocalUv;

      void main() {
        vec4 base = texture2DProj(tDiffuse, vUv);
        // NaN/Inf sanitization firewall for UnrealBloomPass
        if (!(base.r >= 0.0 && base.r < 65000.0)) base.r = 0.0;
        if (!(base.g >= 0.0 && base.g < 65000.0)) base.g = 0.0;
        if (!(base.b >= 0.0 && base.b < 65000.0)) base.b = 0.0;

        vec3 clamped = clamp(base.rgb, vec3(0.0), vec3(4.2));
        float lum = dot(clamped, vec3(0.2126, 0.7152, 0.0722));
        // Velvety obsidian mirror tint: preserves deep ink darks while keeping crisp silver-violet reflections
        vec3 reflected = clamped * (color * 2.15 + vec3(0.075, 0.070, 0.120));
        reflected += clamped * smoothstep(0.32, 1.85, lum) * vec3(0.20, 0.18, 0.28);

        // Seamless radial-box vignette into cathedral obsidian at reflector edges
        float edgeX = smoothstep(0.0, 0.085, vLocalUv.x) * (1.0 - smoothstep(0.915, 1.0, vLocalUv.x));
        float edgeY = smoothstep(0.0, 0.065, vLocalUv.y) * (1.0 - smoothstep(0.935, 1.0, vLocalUv.y));
        vec3 finalCol = mix(vec3(0.012, 0.012, 0.022), reflected, edgeX * edgeY);

        gl_FragColor = vec4(finalCol, 1.0);
      }
    `
  };
}

// Wet Dark Obsidian Marble Fresnel Glaze + Hairline Architectural Nave Inlay Grid
function createObsidianGlazeMaterial() {
  const uniforms = {
    uTime: { value: 0 },
    uIntroT: { value: 0 },
    uHoverBoost: { value: 0 },
    uEnterMix: { value: 0 }
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uIntroT;
      uniform float uHoverBoost;
      uniform float uEnterMix;
      varying vec3 vWorldPos;
      varying vec2 vUv;

      float hash21(vec2 p) {
        p = fract(p * vec2(234.34, 435.345));
        p += dot(p, p + 34.23);
        return fract(p.x * p.y);
      }

      float vnoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        float a = hash21(i);
        float b = hash21(i + vec2(1.0, 0.0));
        float c = hash21(i + vec2(0.0, 1.0));
        float d = hash21(i + vec2(1.0, 1.0));
        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
      }

      float fbm(vec2 p) {
        float v = 0.0;
        float amp = 0.5;
        for (int i = 0; i < 3; i++) {
          v += amp * vnoise(p);
          p = p * 2.03 + vec2(13.1, 7.7);
          amp *= 0.5;
        }
        return v;
      }

      void main() {
        vec3 viewVec = cameraPosition - vWorldPos;
        float dist = length(viewVec);
        vec3 V = dist > 0.0001 ? (viewVec / dist) : vec3(0.0, 1.0, 0.0);
        float ndv = clamp(V.y, 0.0, 0.9999);

        // Fresnel: looking straight down (intro dive) shows darker obsidian stone & crisp inlays;
        // grazing hero angle opens into liquid mirror reflections!
        float fresnel = pow(max(1.0 - ndv, 0.0001), 2.15);

        // Subtle dark Belgian obsidian marble veining
        vec2 wp = vWorldPos.xz;
        float n1 = fbm(wp * 0.24 + vec2(0.0, 1.3));
        float vein = 1.0 - smoothstep(0.0, 0.14, abs(sin(wp.x * 0.65 + wp.y * 0.42 + n1 * 4.2)));
        vec3 obsidianBase = mix(vec3(0.018, 0.017, 0.032), vec3(0.055, 0.050, 0.085), n1 * 0.65 + vein * 0.35);

        // Razor-fine inlaid silver & antique pale-gold architectural floor geometry
        float ax = abs(wp.x);
        float aisleLineOuter = 1.0 - smoothstep(0.006, 0.032, abs(ax - 2.24));
        float aisleLineInner = 1.0 - smoothstep(0.005, 0.022, abs(ax - 1.96));
        float colLine = 1.0 - smoothstep(0.008, 0.036, abs(ax - 6.28));

        // Monumental square architectural frame enclosing the foreground overhead-dive astrolabe (z = -10.5)
        float fgBoxX = (1.0 - smoothstep(0.006, 0.030, abs(ax - 5.15))) * step(-15.7, wp.y) * step(wp.y, -5.3);
        float fgBoxZ = (1.0 - smoothstep(0.006, 0.030, min(abs(wp.y + 5.35), abs(wp.y + 15.65)))) * step(ax, 5.20);
        float fgFrame = max(fgBoxX, fgBoxZ);

        // Transverse bay lines matching clustered Gothic columns (z = 2, -6, -14, -22, -30)
        float bayMod = abs(mod(wp.y + 6.0, 8.0) - 4.0);
        float bayLine = 1.0 - smoothstep(0.008, 0.034, abs(bayMod - 4.0));
        float subBayLine = (1.0 - smoothstep(0.005, 0.020, bayMod)) * 0.52;

        // Subtle diagonal architectural tile grid inside nave
        float tileX = (1.0 - smoothstep(0.004, 0.022, abs(mod(wp.x + 1.12, 2.24) - 1.12))) * 0.36;
        float tileZ = (1.0 - smoothstep(0.004, 0.022, abs(mod(wp.y + 1.0, 2.0) - 1.0))) * 0.30;

        float gridFade = 1.0 - smoothstep(7.0, 38.0, dist);
        float diveBoost = 1.0 + 0.42 * (1.0 - smoothstep(0.35, 0.85, uIntroT));
        float inlaySilver = max(max(aisleLineOuter, max(colLine, fgFrame)), max(bayLine, subBayLine)) * 0.78 + max(tileX, tileZ) * 0.38;
        float inlayGold = aisleLineInner * 0.62 + aisleLineOuter * bayLine * 1.1 + fgFrame * 0.28;

        vec3 inlayCol = vec3(0.84, 0.81, 0.96) * inlaySilver + vec3(0.92, 0.80, 0.56) * inlayGold;
        inlayCol *= gridFade * diveBoost * (0.82 + 0.22 * uIntroT + 0.26 * uHoverBoost);

        // Luminous Rose-Window floor sheen pool kissing central nave aisle
        float dDais = length((wp - vec2(0.0, -1.5)) * vec2(1.0, 0.72));
        float daisPool = exp(-dDais * dDais * 0.055) * (0.20 + 0.25 * uIntroT + 0.22 * uHoverBoost);
        float dNave = length((wp - vec2(0.0, -9.2)) * vec2(0.78, 0.36));
        float navePool = exp(-dNave * dNave * 0.042) * (0.14 + 0.20 * uIntroT + 0.16 * uHoverBoost);
        vec3 lightPool = vec3(0.42, 0.38, 0.68) * navePool + vec3(0.62, 0.54, 0.84) * daisPool;

        vec3 col = obsidianBase + inlayCol + lightPool * (0.28 + 0.42 * fresnel);

        // Seamless edge darkening so reflector boundary blends invisibly into side aisles
        float borderX = smoothstep(5.95, 6.85, ax);
        float borderZ = max(smoothstep(7.2, 8.8, wp.y), 1.0 - smoothstep(-28.8, -26.8, wp.y));
        float borderMask = clamp(max(borderX, borderZ), 0.0, 1.0);

        // Fog match (#06060d, density 0.0175)
        float fogF = 1.0 - exp(-0.0175 * 0.0175 * dist * dist);
        col = mix(col, vec3(0.024, 0.024, 0.051), clamp(fogF, 0.0, 1.0));

        float baseAlpha = mix(0.56, 0.22, fresnel);
        float alpha = mix(baseAlpha, 0.96, borderMask);
        alpha = max(alpha, clamp((inlaySilver + inlayGold) * 0.85 * gridFade, 0.0, 0.88));
        alpha *= (1.0 - smoothstep(0.62, 1.0, uEnterMix));

        gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.98));
      }
    `
  });

  return { mat, uniforms };
}

// Radial-Fading Luminous Engraved Astrolabe Sigil Material
function createAstrolabeSigilMaterial(tex, tintHex = 0xe8e2f8) {
  const uniforms = {
    uMap: { value: tex },
    uColor: { value: new THREE.Color(tintHex) },
    uTime: { value: 0 },
    uOpacity: { value: 0.72 },
    uHoverBoost: { value: 0 },
    uReveal: { value: 1.0 }
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.FrontSide,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform vec3 uColor;
      uniform float uTime;
      uniform float uOpacity;
      uniform float uHoverBoost;
      uniform float uReveal;
      varying vec2 vUv;
      varying vec3 vWorldPos;

      void main() {
        vec4 texel = texture2D(uMap, vUv);
        if (texel.a < 0.01) discard;

        vec2 p = vUv - 0.5;
        float r = length(p) * 2.0;
        // Soft radial vignette & reveal sweep from center outward
        float radialFade = 1.0 - smoothstep(0.86, 1.0, r);
        float revealMask = smoothstep(r - 0.14, r + 0.04, uReveal * 1.18);

        // Slow concentric celestial shimmer pulse traveling outward
        float wave = 0.88 + 0.12 * sin(r * 12.0 - uTime * 1.45);
        float dist = length(cameraPosition - vWorldPos);
        float distFade = exp(-0.0105 * 0.0105 * dist * dist);

        vec3 col = texel.rgb * uColor * (1.18 + uHoverBoost * 0.45) * wave;
        float alpha = texel.a * uOpacity * radialFade * revealMask * distFade;
        gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.96));
      }
    `
  });

  return { mat, uniforms };
}

// Flickering Cathedral Candle Flame Shader (teardrop sway + warm champagne-gold HDR)
function createCandleFlameMaterial() {
  const uniforms = {
    uTime: { value: 0 },
    uLit: { value: 1.0 },
    uSeed: { value: 0.0 }
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uLit;
      uniform float uSeed;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec3 pos = position;
        float tip = clamp(uv.y, 0.0, 1.0);
        float swayX = sin(uTime * 6.8 + uSeed * 17.3 + tip * 3.1) * 0.018 * tip;
        float swayZ = cos(uTime * 5.4 + uSeed * 11.7 + tip * 2.7) * 0.014 * tip;
        float stretch = 0.92 + 0.14 * sin(uTime * 11.2 + uSeed * 23.0);
        pos.x += swayX;
        pos.z += swayZ;
        pos.y *= stretch;
        pos *= max(uLit, 0.0001);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uLit;
      varying vec2 vUv;
      void main() {
        float y = clamp(vUv.y, 0.0, 1.0);
        // White-champagne hot core -> warm amber-gold mid -> soft rose-violet tip
        vec3 core = vec3(1.55, 1.42, 1.12);
        vec3 mid = vec3(1.38, 0.86, 0.36);
        vec3 tip = vec3(0.85, 0.42, 0.28);
        vec3 col = mix(core, mid, smoothstep(0.18, 0.62, y));
        col = mix(col, tip, smoothstep(0.62, 0.98, y));
        float alpha = smoothstep(0.0, 0.16, y) * (1.0 - smoothstep(0.55, 1.0, y)) * clamp(uLit, 0.0, 1.0);
        gl_FragColor = vec4(col, alpha);
      }
    `
  });

  return { mat, uniforms };
}

// Volumetric Multi-Layer West Rose God-Ray Shader (NaN-guarded Fresnel + animated cathedral dust streaks)
function createGothicGodRayMaterial(tintHex = 0xcfc8ff, baseOpacity = 0.18) {
  const uniforms = {
    uColor: { value: new THREE.Color(tintHex) },
    uTime: { value: 0 },
    uOpacity: { value: baseOpacity },
    uBoost: { value: 1.0 }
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
        vec3 nw = mat3(modelMatrix) * normal;
        float nwLen = length(nw);
        vNormalW = nwLen > 0.0001 ? (nw / nwLen) : vec3(0.0, 1.0, 0.0);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uTime;
      uniform float uOpacity;
      uniform float uBoost;
      varying vec2 vUv;
      varying vec3 vNormalW;
      varying vec3 vPosW;

      void main() {
        vec3 vv = cameraPosition - vPosW;
        float vLen = length(vv);
        vec3 V = vLen > 0.0001 ? (vv / vLen) : vec3(0.0, 1.0, 0.0);
        float nLen = length(vNormalW);
        vec3 N = nLen > 0.0001 ? (vNormalW / nLen) : vec3(0.0, 1.0, 0.0);

        float edgeFade = pow(max(abs(dot(N, V)), 0.0001), 2.05);
        // Gentle emergence below Rose Window rim so black Gothic tracery stays razor-sharp, fading softly to floor
        float lenFade = smoothstep(0.0, 0.34, vUv.y) * (1.0 - smoothstep(0.72, 0.98, vUv.y));
        float topIntensity = 0.62 + 0.48 * pow(max(vUv.y, 0.0001), 1.3);

        // Distinct architectural light-shaft striations slicing through cathedral incense
        float ang = vUv.x * 6.2831853;
        float rays1 = 0.60 + 0.40 * sin(ang * 7.0 + uTime * 0.22);
        float rays2 = 0.70 + 0.30 * cos(ang * 13.0 - uTime * 0.16 + vUv.y * 4.5);
        float dustDrift = 0.86 + 0.14 * sin(vUv.y * 14.0 - uTime * 0.75 + ang * 3.0);

        float alpha = edgeFade * lenFade * rays1 * rays2 * dustDrift * uOpacity * uBoost;
        vec3 col = uColor * topIntensity * (0.98 + 0.18 * uBoost);
        gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.32));
      }
    `
  });

  return { mat, uniforms };
}

// Feathered Volumetric Cross-Plane Light Curtain Sheet (creates crisp visible sunbeam streaks!)
function createLightCurtainMaterial(tintHex = 0xdad2ff, baseOpacity = 0.15) {
  const uniforms = {
    uColor: { value: new THREE.Color(tintHex) },
    uTime: { value: 0 },
    uOpacity: { value: baseOpacity },
    uPhase: { value: 0 }
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uTime;
      uniform float uOpacity;
      uniform float uPhase;
      varying vec2 vUv;

      void main() {
        float edgeX = smoothstep(0.0, 0.26, vUv.x) * (1.0 - smoothstep(0.74, 1.0, vUv.x));
        float edgeY = smoothstep(0.0, 0.32, vUv.y) * (1.0 - smoothstep(0.84, 1.0, vUv.y));
        float streak1 = pow(max(0.5 + 0.5 * sin(vUv.x * 22.0 + uPhase + sin(uTime * 0.25) * 0.7), 0.0001), 2.4);
        float streak2 = pow(max(0.5 + 0.5 * sin(vUv.x * 37.0 - uPhase * 1.3 + vUv.y * 1.4), 0.0001), 3.0);
        float shimmer = 0.75 + 0.25 * sin(vUv.y * 9.0 - uTime * 0.55 + uPhase);
        float alpha = edgeX * edgeY * (0.28 + 0.55 * streak1 + 0.32 * streak2) * shimmer * uOpacity;
        vec3 col = uColor * (1.0 + 0.35 * vUv.y);
        gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.36));
      }
    `
  });

  return { mat, uniforms };
}

// Interior Backlit West Rose Window Filigree (Jet-Black Tracery + Restrained Silver-Violet Glass)
function createRoseWindowFiligreeMaterial(tex) {
  const uniforms = {
    uMap: { value: tex },
    uTime: { value: 0 },
    uRadiance: { value: 1.0 },
    uOpacity: { value: 0.98 }
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: true,
    side: THREE.FrontSide,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform float uTime;
      uniform float uRadiance;
      uniform float uOpacity;
      varying vec2 vUv;

      void main() {
        vec4 texel = texture2D(uMap, vUv);
        vec2 p = vUv - 0.5;
        float r = length(p) * 2.0;
        if (r > 0.992 || texel.a < 0.05) discard;

        // Restrained breathing cathedral glass: dark obsidian mullions stay jet-black ink (~0.01),
        // stained-glass petals glow cleanly from within (+12% internal radiance) without washing out!
        float pulse = 0.96 + 0.04 * sin(uTime * 1.1);
        float lum = dot(texel.rgb, vec3(0.299, 0.587, 0.114));
        float glassMask = smoothstep(0.14, 0.44, lum);
        vec3 obsidianRib = texel.rgb * 0.10 + vec3(0.005, 0.004, 0.010);
        vec3 litGlass = texel.rgb * (0.86 + 0.40 * uRadiance) * (1.06 - r * 0.22) * pulse;
        litGlass += vec3(0.13, 0.11, 0.23) * uRadiance * (1.0 - r * 0.32);

        vec3 col = mix(obsidianRib, litGlass, glassMask);
        float edgeMask = 1.0 - smoothstep(0.955, 0.992, r);
        gl_FragColor = vec4(col, clamp(edgeMask * uOpacity, 0.0, 1.0));
      }
    `
  });

  return { mat, uniforms };
}

// Whisper-Soft Narrow Rim Mie Aura (11.6m plane, rapid exponential falloff -> zero white disc or hard edge!)
function createRoseCoronaMaterial() {
  const uniforms = {
    uTime: { value: 0 },
    uStrength: { value: 0.65 }
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.FrontSide,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uStrength;
      varying vec2 vUv;

      void main() {
        vec2 p = (vUv - 0.5) * 2.0;
        float r = length(p);
        if (r > 1.0) discard;

        // Rose aperture radius 3.92m sits at r = 0.676 on the 11.6m plane.
        // Keep interior strictly clear and decay rapidly outside the stone torus rim so the obsidian vault stays deep!
        float rimDist = max(r - 0.676, 0.0);
        float innerCutout = smoothstep(0.60, 0.685, r);
        float tightRim = exp(-rimDist * rimDist * 68.0) * 0.28;
        float softMist = exp(-r * r * 4.8) * exp(-rimDist * 7.5) * 0.16;

        float ang = atan(p.y, p.x);
        float ray12 = pow(max(0.5 + 0.5 * cos(ang * 12.0 + uTime * 0.07), 0.0001), 6.0);
        float rays = ray12 * 0.10 * exp(-rimDist * 9.5);

        float edgeFade = pow(max(1.0 - smoothstep(0.68, 0.98, r), 0.0001), 1.8);
        vec3 rimCol = vec3(0.80, 0.76, 1.00);
        vec3 outerCol = vec3(0.42, 0.36, 0.74);
        vec3 goldHint = vec3(0.86, 0.76, 0.56);
        vec3 col = mix(rimCol, outerCol, smoothstep(0.67, 0.94, r));
        col += goldHint * ray12 * 0.12 * exp(-rimDist * 10.0);

        float alpha = (tightRim + softMist + rays) * innerCutout * edgeFade * uStrength;
        gl_FragColor = vec4(col * (0.78 + 0.16 * uStrength), clamp(alpha, 0.0, 0.24));
      }
    `
  });

  return { mat, uniforms };
}

// Cathedral Ground Mist Ribbon Shader (drifting translucent incense ribbons around column bases)
function createGroundMistMaterial() {
  const uniforms = {
    uTime: { value: 0 },
    uOpacity: { value: 0.28 },
    uHoverBoost: { value: 0 }
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uOpacity;
      uniform float uHoverBoost;
      varying vec2 vUv;
      varying vec3 vWorldPos;

      float hash21(vec2 p) {
        p = fract(p * vec2(127.1, 311.7));
        p += dot(p, p + 19.19);
        return fract(p.x * p.y);
      }

      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
          mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }

      void main() {
        vec2 p = vUv * 2.0 - 1.0;
        float rad = length(p);
        if (rad > 1.0) discard;

        vec2 flow1 = vUv * vec2(3.2, 2.4) + vec2(uTime * 0.055, -uTime * 0.025);
        vec2 flow2 = vUv * vec2(5.6, 4.0) - vec2(uTime * 0.040, uTime * 0.032);
        float wisp = noise(flow1) * 0.62 + noise(flow2) * 0.38;
        wisp = smoothstep(0.24, 0.82, wisp);

        float radialSoft = pow(max(1.0 - rad, 0.0001), 1.85);
        // Stronger cool silver-violet glow when mist passes near central nave light shafts
        float axisGlow = exp(-vWorldPos.x * vWorldPos.x * 0.045);
        vec3 darkMist = vec3(0.14, 0.13, 0.24);
        vec3 litMist = vec3(0.56, 0.52, 0.78);
        vec3 col = mix(darkMist, litMist, axisGlow * (0.68 + 0.25 * uHoverBoost));

        float dist = length(cameraPosition - vWorldPos);
        float fogF = 1.0 - exp(-0.0175 * 0.0175 * dist * dist);
        col = mix(col, vec3(0.024, 0.024, 0.051), clamp(fogF, 0.0, 0.85));

        float alpha = wisp * radialSoft * uOpacity;
        gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.42));
      }
    `
  });

  return { mat, uniforms };
}

// =============================================================================
// 3. 72 GENUINE 3D SWIRLING CURVED GILDED GOTHIC FOLIOS VORTEX (InstancedMesh)
// =============================================================================

function createSwirlingFoliosVortex(atlasTex) {
  const FOLIO_COUNT = 72;
  const rng = createSeededRand(1482);

  // Genuine subdivided 3D page geometry (6x8 grid) refined to couture folio proportions
  const baseGeo = new THREE.PlaneGeometry(0.41, 0.57, 6, 8);
  const instGeo = new THREE.InstancedBufferGeometry();
  instGeo.index = baseGeo.index;
  instGeo.attributes.position = baseGeo.attributes.position;
  instGeo.attributes.normal = baseGeo.attributes.normal;
  instGeo.attributes.uv = baseGeo.attributes.uv;
  instGeo.instanceCount = FOLIO_COUNT;

  const aOrbit = new Float32Array(FOLIO_COUNT * 4); // radius, baseAngle, angularSpeed, verticalSpeed
  const aPhase = new Float32Array(FOLIO_COUNT * 4); // ySeed, flutterPhase, scale, variantIndex
  const aTilt = new Float32Array(FOLIO_COUNT * 4);  // pitchBase, rollBase, zCenter, xBias

  for (let i = 0; i < FOLIO_COUNT; i++) {
    // 72% ride the graceful right / upper-right cathedral vault spiral (clears both left title & Rose Window face!),
    // 28% drift lazily along outer left/right Gothic column depth bays for lush 3D parallax!
    const isHeroStream = i < 52;
    const radius = isHeroStream ? (1.45 + rng() * 2.55) : (4.85 + rng() * 1.45);
    const baseAngle = isHeroStream
      ? (-0.35 + rng() * 1.85)
      : (rng() * Math.PI * 2);
    const angularSpeed = (isHeroStream ? 0.13 : 0.08) + rng() * 0.13;
    const verticalSpeed = (isHeroStream ? 0.026 : 0.018) + rng() * 0.020;

    const ySeed = rng();
    const flutterPhase = rng() * Math.PI * 2;
    const scale = (isHeroStream ? 0.68 : 0.78) + rng() * 0.58;
    const variantIndex = Math.floor(rng() * 4);

    const pitchBase = (rng() - 0.5) * 1.15;
    const rollBase = (rng() - 0.5) * 1.35;
    const zCenter = isHeroStream ? (-9.5 + rng() * 11.5) : (-14.5 + rng() * 13.5);
    const xBias = isHeroStream ? (3.35 + rng() * 1.65) : (i % 2 === 0 ? 1.2 : -1.2);

    aOrbit.set([radius, baseAngle, angularSpeed, verticalSpeed], i * 4);
    aPhase.set([ySeed, flutterPhase, scale, variantIndex], i * 4);
    aTilt.set([pitchBase, rollBase, zCenter, xBias], i * 4);
  }

  instGeo.setAttribute('aOrbit', new THREE.InstancedBufferAttribute(aOrbit, 4));
  instGeo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(aPhase, 4));
  instGeo.setAttribute('aTilt', new THREE.InstancedBufferAttribute(aTilt, 4));

  const uniforms = {
    uAtlas: { value: atlasTex },
    uTime: { value: 0 },
    uPhaseTime: { value: 0 },
    uReveal: { value: 1.0 },
    uHoverBoost: { value: 0.0 },
    uMouseNdc: { value: new THREE.Vector2(0, 0) },
    uEnterMix: { value: 0.0 }
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    side: THREE.DoubleSide,
    transparent: false,
    depthWrite: true,
    vertexShader: /* glsl */ `
      attribute vec4 aOrbit;
      attribute vec4 aPhase;
      attribute vec4 aTilt;

      uniform float uTime;
      uniform float uPhaseTime;
      uniform float uReveal;
      uniform float uHoverBoost;
      uniform vec2 uMouseNdc;
      uniform float uEnterMix;

      varying vec2 vAtlasUv;
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      varying float vVariant;
      varying float vShimmer;

      mat3 rotY(float a) {
        float c = cos(a), s = sin(a);
        return mat3(c, 0.0, s, 0.0, 1.0, 0.0, -s, 0.0, c);
      }
      mat3 rotX(float a) {
        float c = cos(a), s = sin(a);
        return mat3(1.0, 0.0, 0.0, 0.0, c, -s, 0.0, s, c);
      }
      mat3 rotZ(float a) {
        float c = cos(a), s = sin(a);
        return mat3(c, -s, 0.0, s, c, 0.0, 0.0, 0.0, 1.0);
      }

      void main() {
        float radius = aOrbit.x;
        float baseAngle = aOrbit.y;
        float angSpd = aOrbit.z;
        float vSpd = aOrbit.w;

        float ySeed = aPhase.x;
        float flPhase = aPhase.y;
        float baseScale = aPhase.z;
        float variant = aPhase.w;
        vVariant = variant;

        // 2x2 Atlas sub-tile UV lookup (1.5% inset prevents linear filtering bleed across tiles)
        vec2 insetUv = mix(vec2(0.015), vec2(0.985), uv);
        float colIdx = mod(variant, 2.0);
        float rowIdx = floor(variant * 0.5);
        vAtlasUv = (insetUv + vec2(colIdx, 1.0 - rowIdx)) * 0.5;

        // Seamless looping helical ascent from nave floor mist toward the glowing West Rose Window
        float life = fract(ySeed + uPhaseTime * vSpd);
        float revealGate = smoothstep(ySeed * 0.72, ySeed * 0.72 + 0.24, uReveal);
        float lifeScale = smoothstep(0.0, 0.13, life) * (1.0 - smoothstep(0.84, 1.0, life));
        float enterScale = 1.0 - smoothstep(0.45, 1.0, uEnterMix);
        float finalScale = baseScale * lifeScale * revealGate * enterScale;

        // Genuine wind-blown paper curvature + flutter wave in local page coordinates
        vec3 localPos = position;
        float ux = uv.x - 0.5;
        float uy = uv.y - 0.5;
        float flutterFreq = 2.6 + mod(flPhase, 1.8);
        float arch = (ux * ux) * (0.28 + 0.12 * sin(uTime * 1.4 + flPhase));
        float wave = sin(uv.y * 5.6 - uPhaseTime * flutterFreq + flPhase) * 0.075 * (0.45 + abs(ux));
        float cornerLift = sin(uv.x * 4.2 + uTime * 2.1 + flPhase * 1.7) * 0.032 * uy;
        localPos.z += arch + wave + cornerLift;

        // Approximate bent normal for realistic light-catching paper sheen
        float dzdx = 2.0 * ux * 0.34;
        float dzdy = cos(uv.y * 5.6 - uPhaseTime * flutterFreq + flPhase) * 0.32 * (0.45 + abs(ux));
        vec3 bentNRaw = vec3(-dzdx, -dzdy, 1.0);
        float bentNLen = length(bentNRaw);
        vec3 bentN = bentNLen > 0.0001 ? (bentNRaw / bentNLen) : vec3(0.0, 0.0, 1.0);

        // Graceful aerodynamic tumble rotation
        float yaw = baseAngle + uPhaseTime * angSpd * 1.6 + sin(uTime * 0.75 + flPhase) * 0.65;
        float pitch = aTilt.x + sin(uTime * 1.1 + flPhase * 1.3) * 0.42;
        float roll = aTilt.y + cos(uTime * 0.92 + flPhase * 0.8) * 0.38;
        mat3 R = rotY(yaw) * rotX(pitch) * rotZ(roll);

        vec3 rotatedPos = R * (localPos * finalScale);
        vec3 rotNRaw = R * bentN;
        float rotNLen = length(rotNRaw);
        vNormalW = rotNLen > 0.0001 ? (rotNRaw / rotNLen) : vec3(0.0, 1.0, 0.0);

        // Helical trajectory rising smoothly along the mid-right & upper-right cathedral vault
        float angle = baseAngle + uPhaseTime * angSpd + life * 1.95;
        float height = mix(1.65, 19.6, life);
        float funnel = mix(1.0, 0.72, smoothstep(0.35, 1.0, life));
        float wx = cos(angle) * radius * funnel + aTilt.w * (1.0 - life * 0.22);
        float wz = mix(aTilt.z, 3.6, smoothstep(0.25, 1.0, life)) + sin(angle) * radius * 0.45;

        // Safe keep-out cylinder around Gemini's sanctuary dais (0, 0.8..3.6, -1.5)
        vec2 toHero = vec2(wx, wz + 1.5);
        float heroDist = length(toHero);
        if (height < 3.8 && heroDist < 2.25) {
          vec2 pushDir = heroDist > 0.01 ? (toHero / heroDist) : vec2(1.0, 0.0);
          wx = pushDir.x * 2.25;
          wz = -1.5 + pushDir.y * 2.25;
        }

        // Strict keep-out around the West Rose Window face (0, 16.5) so folios frame rather than block the filigree!
        vec2 toRoseFace = vec2(wx, height - 16.5);
        float roseFaceDist = length(toRoseFace);
        if (roseFaceDist < 4.55) {
          vec2 pushR = roseFaceDist > 0.01 ? (toRoseFace / roseFaceDist) : vec2(1.0, 0.25);
          if (abs(pushR.x) < 0.45) {
            pushR.x = pushR.x < 0.0 ? -0.82 : 0.88;
          }
          float pLen = length(pushR);
          pushR = pLen > 0.0001 ? (pushR / pLen) : vec2(1.0, 0.0);
          wx = pushR.x * 4.55;
          height = 16.5 + pushR.y * 4.55;
        }

        // Clamp safely inside nave colonnade walls
        wx = clamp(wx, -6.5, 6.5);
        wz = clamp(wz, -15.5, 5.4);

        // Subtle interactive mouse 3D parallax + hover uplift
        wx += uMouseNdc.x * (0.38 + life * 0.42);
        height += uMouseNdc.y * 0.28 + uHoverBoost * 0.35 * sin(life * 3.14159);

        vec3 worldCenter = vec3(wx, height, wz);
        vec4 wp = modelMatrix * vec4(worldCenter + rotatedPos, 1.0);
        vWorldPos = wp.xyz;
        vShimmer = 0.5 + 0.5 * sin(uTime * 2.2 + flPhase * 3.0);

        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uAtlas;
      uniform float uHoverBoost;

      varying vec2 vAtlasUv;
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      varying float vVariant;
      varying float vShimmer;

      void main() {
        vec4 texel = texture2D(uAtlas, vAtlasUv);

        float nLen = length(vNormalW);
        vec3 N = nLen > 0.0001 ? (vNormalW / nLen) : vec3(0.0, 1.0, 0.0);
        if (!gl_FrontFacing) N = -N;

        vec3 vv = cameraPosition - vWorldPos;
        float dist = length(vv);
        vec3 V = dist > 0.0001 ? (vv / dist) : vec3(0.0, 1.0, 0.0);

        // Primary light from West Rose Window (0, 16.5, 7.6) + secondary low warm candlelight
        vec3 toRose = vec3(0.0, 16.5, 7.6) - vWorldPos;
        float rLen = length(toRose);
        vec3 L = rLen > 0.0001 ? (toRose / rLen) : vec3(0.0, 1.0, 0.0);

        // Soft paper translucency wrap lighting + front/back contrast
        float ndl = dot(N, L);
        float wrapDiff = clamp((ndl + 0.55) / 1.55, 0.0, 1.0);
        float backTrans = pow(max(clamp(-ndl, 0.0, 1.0), 0.0001), 1.6) * 0.42;

        // Shimmering metallic pale-gold / silver-leaf specular glint when fluttering pages catch the Rose beam
        vec3 Hraw = L + V;
        float hLen = length(Hraw);
        vec3 H = hLen > 0.0001 ? (Hraw / hLen) : vec3(0.0, 1.0, 0.0);
        float spec = pow(max(clamp(dot(N, H), 0.0, 0.9999), 0.0001), 22.0);
        float rim = pow(max(1.0 - clamp(abs(dot(N, V)), 0.0, 0.9999), 0.0001), 2.8);

        // Recto shows smoked gilded parchment/obsidian; verso deeper gilded obsidian
        vec3 albedo = gl_FrontFacing ? (texel.rgb * 0.86) : (texel.rgb * vec3(0.52, 0.48, 0.62));
        vec3 roseLight = vec3(0.84, 0.80, 0.98) * (0.36 + 0.62 * wrapDiff + backTrans * 0.72);
        vec3 warmFill = vec3(0.24, 0.18, 0.12) * clamp(1.0 - vWorldPos.y * 0.08, 0.0, 1.0);

        vec3 col = albedo * (roseLight + warmFill);
        // Luminous antique gold-leaf & silver rim glint so dark folios catch cathedral light crisply (+20%)
        col += vec3(1.28, 1.12, 0.86) * spec * (0.72 + 0.44 * vShimmer + 0.36 * uHoverBoost);
        col += vec3(0.84, 0.78, 1.14) * rim * (0.38 + 0.28 * uHoverBoost);

        // Match title-screen cathedral obsidian exponential fog (#06060d, density 0.0175)
        float fogF = 1.0 - exp(-0.0175 * 0.0175 * dist * dist);
        col = mix(col, vec3(0.024, 0.024, 0.051), clamp(fogF, 0.0, 0.92));

        gl_FragColor = vec4(col, 1.0);
      }
    `
  });

  const mesh = new THREE.Mesh(instGeo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 4;
  return { mesh, uniforms };
}

// =============================================================================
// 4. 240 SHIMMERING CATHEDRAL INCENSE EMBERS & SILVER-VIOLET-GOLD DUST MOTES
// =============================================================================

function createCathedralDustMotes() {
  const COUNT = 240;
  const rng = createSeededRand(9012);

  const positions = new Float32Array(COUNT * 3);
  const colors = new Float32Array(COUNT * 3);
  const meta = new Float32Array(COUNT * 4); // size, speed, phase, driftAmp

  const palette = [
    new THREE.Color(0xf4f2ff), // Silver-white (45%)
    new THREE.Color(0xcab8ff), // Pale-violet (35%)
    new THREE.Color(0xf0d69e)  // Antique pale-gold (20%)
  ];

  for (let i = 0; i < COUNT; i++) {
    positions[i * 3 + 0] = (rng() - 0.5) * 14.2;
    positions[i * 3 + 1] = 0.55 + rng() * 18.2;
    positions[i * 3 + 2] = -18.5 + rng() * 25.2;

    const rCol = rng();
    const c = rCol < 0.45 ? palette[0] : (rCol < 0.80 ? palette[1] : palette[2]);
    colors[i * 3 + 0] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;

    meta[i * 4 + 0] = 2.4 + rng() * 4.4;       // delicate micro-stardust pixel size
    meta[i * 4 + 1] = 0.14 + rng() * 0.28;     // upward drift speed
    meta[i * 4 + 2] = rng() * Math.PI * 2;     // twinkle/sway phase
    meta[i * 4 + 3] = 0.22 + rng() * 0.55;     // horizontal swirl amplitude
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
  geo.setAttribute('aMeta', new THREE.BufferAttribute(meta, 4));

  const uniforms = {
    uTime: { value: 0 },
    uPhaseTime: { value: 0 },
    uOpacity: { value: 0.92 },
    uHoverBoost: { value: 0 },
    uMouseNdc: { value: new THREE.Vector2(0, 0) },
    uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) }
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      attribute vec3 aColor;
      attribute vec4 aMeta;

      uniform float uTime;
      uniform float uPhaseTime;
      uniform float uHoverBoost;
      uniform vec2 uMouseNdc;
      uniform float uPixelRatio;

      varying vec3 vColor;
      varying float vAlpha;

      void main() {
        float sizePx = aMeta.x;
        float speed = aMeta.y;
        float phase = aMeta.z;
        float amp = aMeta.w;

        vec3 p = position;
        float spanY = 18.4;
        float yNorm = fract((p.y - 0.5 + uPhaseTime * speed) / spanY);
        p.y = 0.5 + yNorm * spanY;
        p.x += sin(uTime * 0.55 + phase + yNorm * 5.0) * amp + uMouseNdc.x * 0.35;
        p.z += cos(uTime * 0.48 + phase * 1.3 + yNorm * 4.2) * amp * 0.7;

        vec4 mvPos = modelViewMatrix * vec4(p, 1.0);
        float zDist = max(-mvPos.z, 1.0);

        float twinkle = 0.55 + 0.45 * sin(uTime * (2.2 + speed * 4.0) + phase * 5.0);
        float endFade = smoothstep(0.0, 0.12, yNorm) * (1.0 - smoothstep(0.85, 1.0, yNorm));
        // Stronger illumination inside the central god-ray corridor
        float rayBoost = 0.65 + 0.55 * exp(-p.x * p.x * 0.05);

        vColor = aColor * (1.05 + 0.35 * uHoverBoost) * rayBoost;
        vAlpha = twinkle * endFade;

        gl_PointSize = clamp(sizePx * uPixelRatio * (9.2 / zDist), 1.2, 8.5);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uOpacity;
      varying vec3 vColor;
      varying float vAlpha;

      void main() {
        vec2 c = gl_PointCoord - 0.5;
        float d = length(c) * 2.0;
        if (d > 1.0) discard;
        float soft = pow(max(1.0 - d, 0.0001), 2.8);
        float core = 1.0 - smoothstep(0.0, 0.38, d);
        vec3 col = vColor * (0.82 + core * 0.65);
        gl_FragColor = vec4(col, clamp(soft * vAlpha * uOpacity, 0.0, 0.92));
      }
    `
  });

  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.renderOrder = 5;
  return { points, uniforms };
}

// =============================================================================
// 5. MAIN EXPORT: createTitleStage(scene, renderer)
// =============================================================================

export function createTitleStage(scene, renderer) {
  const titleStageGroup = new THREE.Group();
  titleStageGroup.name = 'gothic_title_stage';
  scene.add(titleStageGroup);

  // Shared high-resolution procedural textures
  const astrolabeOuterTex = createAstrolabeOuterTexture(renderer);
  const astrolabeInnerTex = createAstrolabeInnerTexture(renderer);
  const westRoseFiligreeTex = createWestRoseTraceryTexture(renderer);
  const folioAtlasTex = createGildedFolioAtlasTexture(renderer);
  const obsidianCarvedTex = createObsidianCarvedTexture(renderer);
  const haloSpriteTex = createSoftHaloTexture(renderer);

  // ---------------------------------------------------------------------------
  // A. REAL-TIME PLANAR MIRROR FLOOR (Reflector) + OBSIDIAN FRESNEL GLAZE
  // ---------------------------------------------------------------------------
  const mirrorW = 13.8;
  const mirrorL = 38.0;
  const mirrorZ = -10.0;
  const mirrorGeo = new THREE.PlaneGeometry(mirrorW, mirrorL);

  let reflector = null;
  let fallbackMirrorMesh = null;
  try {
    reflector = new Reflector(mirrorGeo, {
      clipBias: 0.003,
      textureWidth: 1024,
      textureHeight: 1024,
      color: 0x5a5870,
      shader: createObsidianReflectorShader()
    });
    reflector.rotation.x = -Math.PI / 2;
    reflector.position.set(0, 0.368, mirrorZ);
    reflector.name = 'title_nave_reflector';
    titleStageGroup.add(reflector);
  } catch (err) {
    // Clean dark polished marble fallback if WebGL context lacks Reflector support
    const fbMat = new THREE.MeshStandardMaterial({
      color: 0x161426,
      roughness: 0.14,
      metalness: 0.72
    });
    fallbackMirrorMesh = new THREE.Mesh(mirrorGeo, fbMat);
    fallbackMirrorMesh.rotation.x = -Math.PI / 2;
    fallbackMirrorMesh.position.set(0, 0.368, mirrorZ);
    titleStageGroup.add(fallbackMirrorMesh);
  }

  // Translucent wet obsidian Fresnel marble glaze with architectural inlaid silver-gold lines
  const { mat: glazeMat, uniforms: glazeUniforms } = createObsidianGlazeMaterial();
  const glazeMesh = new THREE.Mesh(new THREE.PlaneGeometry(mirrorW, mirrorL), glazeMat);
  glazeMesh.rotation.x = -Math.PI / 2;
  glazeMesh.position.set(0, 0.371, mirrorZ);
  glazeMesh.renderOrder = 1;
  titleStageGroup.add(glazeMesh);

  // Seamless dark obsidian side-aisle & deep-nave floor shrouds (hides bright cream gameplay marble outside |x| > 6.9)
  const aisleShroudMat = new THREE.MeshStandardMaterial({
    color: 0x090812,
    roughness: 0.36,
    metalness: 0.24
  });
  [-10.35, 10.35].forEach(sx => {
    const shroud = new THREE.Mesh(new THREE.PlaneGeometry(6.95, 44.0), aisleShroudMat);
    shroud.rotation.x = -Math.PI / 2;
    shroud.position.set(sx, 0.366, -12.0);
    titleStageGroup.add(shroud);
  });
  const rearShroud = new THREE.Mesh(new THREE.PlaneGeometry(27.8, 19.0), aisleShroudMat);
  rearShroud.rotation.x = -Math.PI / 2;
  rearShroud.position.set(0, 0.366, -38.0);
  titleStageGroup.add(rearShroud);

  // ---------------------------------------------------------------------------
  // B. HIGH-RES ENGRAVED CELESTIAL ASTROLABE FLOOR SIGILS (2 Focal Zones)
  // ---------------------------------------------------------------------------
  const astrolabes = [];

  function addAstrolabeAssembly(zPos, outerRadius, innerRadius, rotSign) {
    const outerShader = createAstrolabeSigilMaterial(astrolabeOuterTex, 0xeae4f8);
    const outerMesh = new THREE.Mesh(new THREE.PlaneGeometry(outerRadius * 2, outerRadius * 2), outerShader.mat);
    outerMesh.rotation.x = -Math.PI / 2;
    outerMesh.position.set(0, 0.376, zPos);
    outerMesh.renderOrder = 2;
    titleStageGroup.add(outerMesh);

    const innerShader = createAstrolabeSigilMaterial(astrolabeInnerTex, 0xd8c8f5);
    const innerMesh = new THREE.Mesh(new THREE.PlaneGeometry(innerRadius * 2, innerRadius * 2), innerShader.mat);
    innerMesh.rotation.x = -Math.PI / 2;
    innerMesh.position.set(0, 0.380, zPos);
    innerMesh.renderOrder = 2;
    titleStageGroup.add(innerMesh);

    astrolabes.push({
      outerMesh,
      innerMesh,
      outerUniforms: outerShader.uniforms,
      innerUniforms: innerShader.uniforms,
      rotSign
    });
  }

  // 1. Focal Sanctuary Dais Astrolabe directly under Gemini (z = -1.5)
  addAstrolabeAssembly(-1.5, 3.65, 3.05, 1.0);
  // 2. Secondary Larger Foreground Grand Astrolabe for the Opening Overhead Dive (z = -10.5)
  addAstrolabeAssembly(-10.5, 5.25, 4.35, -1.0);

  // Hairline silver-gold central nave meridian axis bridging the two astrolabes
  const meridianMat = new THREE.MeshBasicMaterial({
    color: 0xd8cce8,
    transparent: true,
    opacity: 0.34,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.FrontSide
  });
  const meridianLine = new THREE.Mesh(new THREE.PlaneGeometry(0.032, 9.2), meridianMat);
  meridianLine.rotation.x = -Math.PI / 2;
  meridianLine.position.set(0, 0.377, -6.0);
  meridianLine.renderOrder = 2;
  titleStageGroup.add(meridianLine);

  // ---------------------------------------------------------------------------
  // C. 3-TIER STEPPED OBSIDIAN & SILVER SANCTUARY DAIS (0, 0.36..0.78, -1.5)
  //    Radius: 2.05m -> 1.65m -> 1.25m (fits cleanly between pews at x = ±2.25)
  // ---------------------------------------------------------------------------
  const daisGroup = new THREE.Group();
  daisGroup.position.set(0, FLOOR_Y, -1.5);
  titleStageGroup.add(daisGroup);

  const daisStoneTex = obsidianCarvedTex.clone();
  daisStoneTex.repeat.set(3, 1);
  daisStoneTex.needsUpdate = true;

  const obsidianStoneMat = new THREE.MeshStandardMaterial({
    map: daisStoneTex,
    color: 0x1a1826,
    roughness: 0.26,
    metalness: 0.34
  });
  const obsidianTopMat = new THREE.MeshStandardMaterial({
    color: 0x12111d,
    roughness: 0.16,
    metalness: 0.48
  });
  const silverGoldTrimMat = new THREE.MeshStandardMaterial({
    color: 0xe6d7b8,
    emissive: 0xb8a3d8,
    emissiveIntensity: 0.42,
    roughness: 0.22,
    metalness: 0.88
  });
  const silverInlayMat = new THREE.MeshStandardMaterial({
    color: 0xd8d2ec,
    emissive: 0x9b8cd6,
    emissiveIntensity: 0.35,
    roughness: 0.24,
    metalness: 0.85
  });

  const tiers = [
    { rTop: 2.00, rBot: 2.05, h: 0.14, yBase: 0.00, trimMat: silverGoldTrimMat },
    { rTop: 1.60, rBot: 1.65, h: 0.14, yBase: 0.14, trimMat: silverInlayMat },
    { rTop: 1.22, rBot: 1.25, h: 0.14, yBase: 0.28, trimMat: silverGoldTrimMat } // Top at y = 0.36 + 0.42 = 0.78!
  ];

  tiers.forEach((t, idx) => {
    // Beveled circular obsidian step drum
    const drum = new THREE.Mesh(
      new THREE.CylinderGeometry(t.rTop, t.rBot, t.h, 64),
      [obsidianStoneMat, obsidianTopMat, obsidianStoneMat]
    );
    drum.position.y = t.yBase + t.h * 0.5;
    drum.receiveShadow = true;
    drum.castShadow = true;
    daisGroup.add(drum);

    // Thin inlaid metallic silver-gold upper rim torus
    const topRim = new THREE.Mesh(new THREE.TorusGeometry(t.rTop + 0.004, 0.013, 10, 72), t.trimMat);
    topRim.rotation.x = Math.PI / 2;
    topRim.position.y = t.yBase + t.h - 0.006;
    daisGroup.add(topRim);

    // Subtle recessed base collar ring
    const baseRim = new THREE.Mesh(new THREE.TorusGeometry(t.rBot + 0.005, 0.009, 8, 72), silverInlayMat);
    baseRim.rotation.x = Math.PI / 2;
    baseRim.position.y = t.yBase + 0.009;
    daisGroup.add(baseRim);

    // Carved Gothic vertical silver flutes around Tier 2 riser
    if (idx === 1) {
      const fluteGeo = new THREE.BoxGeometry(0.022, t.h * 0.82, 0.028);
      for (let f = 0; f < 16; f++) {
        const a = (f / 16) * Math.PI * 2;
        const flute = new THREE.Mesh(fluteGeo, silverInlayMat);
        flute.position.set(Math.sin(a) * (t.rTop + 0.016), t.yBase + t.h * 0.5, Math.cos(a) * (t.rTop + 0.016));
        flute.rotation.y = a;
        daisGroup.add(flute);
      }
    }
  });

  // Inner concentric gold inlay + miniature engraved celestial star disc flush on top platform (y = 0.783)
  const innerTopRing = new THREE.Mesh(new THREE.TorusGeometry(0.96, 0.008, 8, 64), silverGoldTrimMat);
  innerTopRing.rotation.x = Math.PI / 2;
  innerTopRing.position.y = 0.421;
  daisGroup.add(innerTopRing);

  const daisTopSigil = createAstrolabeSigilMaterial(astrolabeInnerTex, 0xe8d9b8);
  daisTopSigil.uniforms.uOpacity.value = 0.52;
  const daisTopDisc = new THREE.Mesh(new THREE.PlaneGeometry(2.24, 2.24), daisTopSigil.mat);
  daisTopDisc.rotation.x = -Math.PI / 2;
  daisTopDisc.position.y = 0.423;
  daisTopDisc.renderOrder = 2;
  daisGroup.add(daisTopDisc);

  // ---------------------------------------------------------------------------
  // D. 12 PERIMETER FLICKERING VOTIVE CANDLES (Progressive Ignition 0.15 -> 0.55)
  //    Amphitheater height profile: clear front sightline (-Z), sweeping taller around flanks & back!
  // ---------------------------------------------------------------------------
  const candles = [];
  const standMat = new THREE.MeshStandardMaterial({
    color: 0x2a2736,
    roughness: 0.34,
    metalness: 0.78
  });
  const waxMatBase = new THREE.MeshStandardMaterial({
    color: 0xf0e7d6,
    emissive: 0xffb862,
    emissiveIntensity: 0.18,
    roughness: 0.72,
    metalness: 0.02
  });

  // 6 symmetric pairs (12 candles total), angle 0° = -Z (facing camera), 180° = +Z (behind Gemini)
  const pairAnglesDeg = [30, 56, 84, 112, 140, 166];
  const standHeights = [0.12, 0.22, 0.34, 0.46, 0.56, 0.64];
  const waxHeights = [0.18, 0.22, 0.26, 0.28, 0.31, 0.34];

  // Teardrop flame geometry shared by all 12 candles
  const flameGeo = new THREE.ConeGeometry(0.032, 0.125, 10, 4, true);
  flameGeo.translate(0, 0.062, 0);

  pairAnglesDeg.forEach((deg, pairIdx) => {
    [-1, 1].forEach((sideSign, sideIdx) => {
      const idx = pairIdx * 2 + sideIdx;
      const rad = (deg * Math.PI) / 180;
      const r = 1.88; // Strictly inside Tier 1 (r = 2.00) & safely clear of pews (x = ±2.25)
      const cx = Math.sin(rad) * r * sideSign;
      const cz = -Math.cos(rad) * r; // -Z is front toward camera

      const cGroup = new THREE.Group();
      cGroup.position.set(cx, 0.14, cz); // Stands cleanly atop Tier 1 ledge (world y = 0.50)

      const sH = standHeights[pairIdx];
      const wH = waxHeights[pairIdx];

      // Sculpted Gothic candlestick base, slender fluted stem & catch-cup dish
      const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.072, 0.045, 12), standMat);
      foot.position.y = 0.022;
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.020, sH, 8), standMat);
      stem.position.y = 0.04 + sH * 0.5;
      const dish = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.026, 0.028, 12), silverGoldTrimMat);
      dish.position.y = 0.04 + sH;

      // Beeswax pillar candle
      const waxMat = waxMatBase.clone();
      const wax = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.040, wH, 12), waxMat);
      wax.position.y = 0.052 + sH + wH * 0.5;

      // Animated GLSL teardrop flame
      const flameY = 0.052 + sH + wH + 0.008;
      const flameShader = createCandleFlameMaterial();
      flameShader.uniforms.uSeed.value = idx * 1.37 + 0.5;
      const flameMesh = new THREE.Mesh(flameGeo, flameShader.mat);
      flameMesh.position.y = flameY;
      flameMesh.renderOrder = 6;

      // Soft additive warm golden halo sprite around flame
      const haloMat = new THREE.SpriteMaterial({
        map: haloSpriteTex,
        color: 0xffd28e,
        transparent: true,
        opacity: 0.65,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      });
      const haloSprite = new THREE.Sprite(haloMat);
      haloSprite.position.y = flameY + 0.055;
      haloSprite.scale.set(0.54, 0.54, 1);
      haloSprite.renderOrder = 6;

      cGroup.add(foot, stem, dish, wax, flameMesh, haloSprite);
      daisGroup.add(cGroup);

      // Progressive pair ignition thresholds spanning introT: 0.15 -> 0.55
      const igniteStart = 0.15 + (pairIdx / 5) * 0.30 + sideIdx * 0.018;
      candles.push({
        pairIdx,
        seed: idx * 1.73 + 0.4,
        igniteStart,
        igniteEnd: igniteStart + 0.085,
        waxMat,
        flameUniforms: flameShader.uniforms,
        haloMat,
        haloSprite
      });
    });
  });

  // ---------------------------------------------------------------------------
  // E. OBSIDIAN SANCTUARY PORTAL DOORS (Seals open West Portals at z = 7.2)
  //    Prevents exterior daylight plaza/trees leaking behind Gemini during Title Screen!
  // ---------------------------------------------------------------------------
  const portalDoorUniforms = {
    uMap: { value: obsidianCarvedTex },
    uTime: { value: 0 },
    uHoverBoost: { value: 0 },
    uEnterMix: { value: 0 }
  };
  const portalDoorMat = new THREE.ShaderMaterial({
    uniforms: portalDoorUniforms,
    transparent: true,
    depthWrite: true,
    side: THREE.FrontSide,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform float uTime;
      uniform float uHoverBoost;
      uniform float uEnterMix;
      varying vec2 vUv;
      varying vec3 vWorldPos;

      void main() {
        vec3 tex = texture2D(uMap, vec2(vUv.x * 4.5, vUv.y * 1.35)).rgb;
        // Deep velvet obsidian sanctuary doors with soft perimeter vignette melting into Gothic stone shadows
        vec3 rawDoor = tex * vec3(0.18, 0.17, 0.25) + vec3(0.007, 0.006, 0.012);
        float vigX = smoothstep(0.0, 0.28, vUv.x) * (1.0 - smoothstep(0.72, 1.0, vUv.x));
        float vigY = smoothstep(0.0, 0.22, vUv.y) * (1.0 - smoothstep(0.76, 1.0, vUv.y));
        vec3 baseCol = mix(vec3(0.006, 0.006, 0.012), rawDoor, vigX * vigY * 0.85);

        // Delicate central cathedral portal seam glowing subtly on hover & opening radiantly on Enter!
        float centerDist = abs(vWorldPos.x);
        float seamWidth = 0.045 + uEnterMix * 1.85;
        float seamGlow = exp(-(centerDist * centerDist) / max(seamWidth * seamWidth, 0.0004));
        float archV = smoothstep(0.0, 0.14, vUv.y) * (1.0 - smoothstep(0.72, 1.0, vUv.y));
        float seamPower = (0.14 + uHoverBoost * 0.28 + uEnterMix * 1.45) * archV;
        vec3 seamCol = mix(vec3(0.84, 0.78, 1.05), vec3(1.15, 1.04, 0.85), uEnterMix);
        vec3 col = baseCol + seamCol * seamGlow * seamPower;

        float dist = length(cameraPosition - vWorldPos);
        float fogF = 1.0 - exp(-0.0175 * 0.0175 * dist * dist);
        col = mix(col, vec3(0.024, 0.024, 0.051), clamp(fogF, 0.0, 0.88));

        float alpha = 1.0 - smoothstep(0.52, 1.0, uEnterMix);
        gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
      }
    `
  });
  // Faces -Z (toward camera inside nave) at z = 7.20 (cleanly behind Grand Organ z=6.5, inside West Facade z=8.0)
  const portalDoorMesh = new THREE.Mesh(new THREE.PlaneGeometry(23.5, 7.6), portalDoorMat);
  portalDoorMesh.rotation.y = Math.PI;
  portalDoorMesh.position.set(0, 4.15, 7.20);
  titleStageGroup.add(portalDoorMesh);

  // ---------------------------------------------------------------------------
  // F. HERO BACKLIT WEST ROSE WINDOW SPANDREL, 3D FRAME, FILIGREE, RING CORONA & GOD-RAYS
  //    Cleanly positioned at z = 6.32..6.63 in front of z = 6.65 piers -> ZERO square wall clipping!
  // ---------------------------------------------------------------------------
  // (a) Carved Dark Obsidian Spandrel Mask Wall fitted flush to central bay (x = ±5.6, y = 12.3..21.8)
  const spandrelShape = new THREE.Shape();
  spandrelShape.moveTo(-5.6, -4.2);
  spandrelShape.lineTo(5.6, -4.2);
  spandrelShape.lineTo(5.6, 5.3);
  spandrelShape.lineTo(-5.6, 5.3);
  spandrelShape.closePath();
  const roseAperture = new THREE.Path();
  roseAperture.absarc(0, 0, 3.92, 0, Math.PI * 2, true);
  spandrelShape.holes.push(roseAperture);

  const spandrelTex = obsidianCarvedTex.clone();
  spandrelTex.repeat.set(0.28, 0.28);
  spandrelTex.needsUpdate = true;

  const spandrelGeo = new THREE.ShapeGeometry(spandrelShape, 64);
  const spandrelMat = new THREE.MeshStandardMaterial({
    map: spandrelTex,
    color: 0x0b0a14,
    roughness: 0.74,
    metalness: 0.14,
    side: THREE.FrontSide
  });
  const spandrelMesh = new THREE.Mesh(spandrelGeo, spandrelMat);
  spandrelMesh.rotation.y = Math.PI; // Face -Z toward nave camera
  spandrelMesh.position.set(0, 16.5, 6.63);
  titleStageGroup.add(spandrelMesh);

  // Sculpted 3D Dark Obsidian Stone Circular Rose Frame Torus (front face at z = 6.36) + Silver Inner Bevel
  const roseFrameStoneMat = new THREE.MeshStandardMaterial({
    color: 0x0d0c16,
    roughness: 0.52,
    metalness: 0.28
  });
  const roseFrameTorus = new THREE.Mesh(new THREE.TorusGeometry(4.02, 0.22, 16, 72), roseFrameStoneMat);
  roseFrameTorus.position.set(0, 16.5, 6.58);
  titleStageGroup.add(roseFrameTorus);

  const roseFrameSilverRim = new THREE.Mesh(new THREE.TorusGeometry(3.82, 0.032, 10, 72), silverInlayMat);
  roseFrameSilverRim.position.set(0, 16.5, 6.54);
  titleStageGroup.add(roseFrameSilverRim);

  // (b) Jet-Black Gothic Tracery & Restrained Silver-Violet Glass Disc at z = 6.60 (nested inside 3D torus!)
  const roseFiligree = createRoseWindowFiligreeMaterial(westRoseFiligreeTex);
  const roseFiligreeMesh = new THREE.Mesh(new THREE.CircleGeometry(3.94, 64), roseFiligree.mat);
  roseFiligreeMesh.rotation.y = Math.PI; // Face -Z toward nave camera
  roseFiligreeMesh.position.copy(ROSE_CENTER);
  roseFiligreeMesh.renderOrder = 2;
  titleStageGroup.add(roseFiligreeMesh);

  // (c) Whisper-Soft Narrow Rim Mie Aura at z = 6.32 (11.6m plane -> zero white disc or hard edge!)
  const roseCorona = createRoseCoronaMaterial();
  const roseCoronaMesh = new THREE.Mesh(new THREE.PlaneGeometry(11.6, 11.6), roseCorona.mat);
  roseCoronaMesh.rotation.y = Math.PI;
  roseCoronaMesh.position.set(0, 16.5, 6.32);
  roseCoronaMesh.renderOrder = 3;
  titleStageGroup.add(roseCoronaMesh);

  // Multi-layered Volumetric God-Ray Cones emerging cleanly from z = 6.26 without washing out rose tracery
  const godRayLayers = [];
  const raySpecs = [
    // 1. Primary Hero Central Nave Beam bathing Gemini & Sanctuary Dais
    { from: [0, 16.2, 6.26], to: [0, 0.36, -6.5], rTop: 3.1, rBot: 6.0, hex: 0xc2b8f6, op: 0.135 },
    // 2. Concentrated Sculpting Pearl-Violet Backlight Core directly over Gemini
    { from: [0, 16.0, 6.26], to: [0, 0.65, -1.5], rTop: 1.7, rBot: 3.3, hex: 0xe2daf8, op: 0.125 },
    // 3. Sweeping Right-Aisle Diagonal Shaft illuminating the swirling gilded pages vortex
    { from: [1.5, 16.0, 6.26], to: [5.6, 0.36, -11.5], rTop: 1.55, rBot: 4.5, hex: 0xb2a6f2, op: 0.120 },
    // 4. Restrained Left-Aisle Counter Shaft grazing left columns without washing out typography
    { from: [-1.5, 16.0, 6.26], to: [-5.1, 0.36, -10.5], rTop: 1.4, rBot: 4.0, hex: 0x959ee0, op: 0.080 },
    // 5. Long Pale-Gold Cathedral Reach Shaft kissing the foreground astrolabe on the mirror floor
    { from: [0, 15.6, 6.26], to: [0, 0.36, -15.5], rTop: 2.1, rBot: 6.3, hex: 0xdecda8, op: 0.095 }
  ];

  const upVec = new THREE.Vector3(0, 1, 0);
  for (const rs of raySpecs) {
    const fromV = new THREE.Vector3(...rs.from);
    const toV = new THREE.Vector3(...rs.to);
    const dir = new THREE.Vector3().subVectors(fromV, toV);
    const len = dir.length();
    const mid = new THREE.Vector3().addVectors(fromV, toV).multiplyScalar(0.5);

    const geo = new THREE.CylinderGeometry(rs.rTop, rs.rBot, len, 28, 1, true);
    const { mat, uniforms } = createGothicGodRayMaterial(rs.hex, rs.op);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(mid);
    mesh.quaternion.setFromUnitVectors(upVec, dir.clone().normalize());
    mesh.renderOrder = 4;
    titleStageGroup.add(mesh);
    godRayLayers.push({ uniforms, baseOp: rs.op });
  }

  // 3 Volumetric Cross-Plane Light-Curtain Ribbons for sharp visible sunbeam shafts
  const lightCurtains = [];
  const curtainSpecs = [
    { from: [0.0, 15.8, 6.38], to: [0.2, 0.4, -5.8], w: 6.4, roll: 0.0, hex: 0xd6cefa, op: 0.105, phase: 0.4 },
    { from: [1.1, 15.8, 6.38], to: [4.4, 0.4, -10.2], w: 5.6, roll: 0.55, hex: 0xbfb2f8, op: 0.105, phase: 2.1 },
    { from: [-0.8, 15.8, 6.38], to: [-2.8, 0.4, -9.2], w: 4.8, roll: -0.52, hex: 0xe2d2b4, op: 0.075, phase: 4.3 }
  ];
  for (const cs of curtainSpecs) {
    const fromV = new THREE.Vector3(...cs.from);
    const toV = new THREE.Vector3(...cs.to);
    const dir = new THREE.Vector3().subVectors(fromV, toV);
    const len = dir.length();
    const mid = new THREE.Vector3().addVectors(fromV, toV).multiplyScalar(0.5);

    const geo = new THREE.PlaneGeometry(cs.w, len, 1, 1);
    const { mat, uniforms } = createLightCurtainMaterial(cs.hex, cs.op);
    uniforms.uPhase.value = cs.phase;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(mid);
    mesh.quaternion.setFromUnitVectors(upVec, dir.clone().normalize());
    mesh.rotateY(cs.roll);
    mesh.renderOrder = 4;
    titleStageGroup.add(mesh);
    lightCurtains.push({ uniforms, baseOp: cs.op });
  }

  // ---------------------------------------------------------------------------
  // G. 72 SWIRLING 3D GILDED GOTHIC FOLIOS / TAROT SCRIPTURE PAGES VORTEX
  // ---------------------------------------------------------------------------
  const foliosVortex = createSwirlingFoliosVortex(folioAtlasTex);
  titleStageGroup.add(foliosVortex.mesh);

  // ---------------------------------------------------------------------------
  // H. CATHEDRAL GROUND MIST RIBBONS (y = 0.45..1.6) + 240 INCENSE EMBERS
  // ---------------------------------------------------------------------------
  const mistShader = createGroundMistMaterial();
  const mistRibbons = [];
  const mistRng = createSeededRand(31415);
  const mistGeo = new THREE.PlaneGeometry(1, 1);

  const mistSpots = [
    // Curling around left & right Gothic column bases (x = ±6.4..±7.8)
    [-6.2, 0.85,  1.2, 6.2, 2.2], [ 6.2, 0.90,  1.4, 6.4, 2.3],
    [-6.6, 0.78, -5.8, 7.0, 2.0], [ 6.6, 0.82, -5.6, 7.0, 2.1],
    [-6.4, 0.92,-13.6, 7.6, 2.4], [ 6.4, 0.88,-13.8, 7.6, 2.3],
    [-6.8, 0.95,-21.2, 8.2, 2.5], [ 6.8, 0.95,-21.0, 8.2, 2.5],
    // Soft low wisps curling behind the Sanctuary Dais & Organ base (keeps front mirror clear!)
    [-3.1, 0.62,  2.8, 6.6, 1.8], [ 3.1, 0.65,  2.6, 6.6, 1.8],
    [ 0.0, 0.75,  4.4, 9.2, 2.1], [-4.2, 0.58, -1.6, 5.2, 1.6],
    [ 4.2, 0.60, -1.8, 5.2, 1.6], [-4.8, 0.56, -9.2, 5.8, 1.5],
    [ 4.8, 0.58, -9.4, 5.8, 1.5], [-4.4, 0.68,-16.8, 6.4, 1.7],
    [ 4.4, 0.66,-17.0, 6.4, 1.7], [ 0.0, 0.52,  1.2, 5.8, 1.4]
  ];

  mistSpots.forEach(([mx, my, mz, mw, mh], i) => {
    const m = new THREE.Mesh(mistGeo, mistShader.mat);
    m.scale.set(mw, mh, 1);
    m.position.set(mx, my, mz);
    // Gentle angled ribbon orientation facing into nave camera
    m.rotation.set(-0.22 + (mistRng() - 0.5) * 0.18, (mistRng() - 0.5) * 0.55, 0);
    m.renderOrder = 3;
    titleStageGroup.add(m);
    mistRibbons.push({
      mesh: m,
      baseX: mx,
      baseY: my,
      phase: i * 1.13 + mistRng() * 3.14
    });
  });

  const dustMotes = createCathedralDustMotes();
  titleStageGroup.add(dustMotes.points);

  // ---------------------------------------------------------------------------
  // I. DEDICATED TITLE LIGHTING RIG (Strictly <= 3 Lights inside titleStageGroup)
  // ---------------------------------------------------------------------------
  // Light 1: Tight silver-pearl West Rose Backlight focused squarely on Gemini & Dais (avoids blue sheen on pews!)
  const roseSpotLight = new THREE.SpotLight(0xddd6f6, 54.0, 34, Math.PI / 5.4, 0.68, 1.3);
  roseSpotLight.position.set(0, 15.6, 6.2);
  roseSpotLight.target.position.set(0, 1.35, -1.5);
  roseSpotLight.castShadow = false;
  titleStageGroup.add(roseSpotLight);
  titleStageGroup.add(roseSpotLight.target);

  // Light 2: Soft Sculpted Pearl Key / Face Fill Light near Gemini (never muddy/pitch-black!)
  const heroPearlKey = new THREE.PointLight(0xf3ebff, 7.2, 12.0, 1.5);
  heroPearlKey.position.set(-1.55, 3.05, -4.35);
  heroPearlKey.castShadow = false;
  titleStageGroup.add(heroPearlKey);

  // Light 3: Warm Flickering Nave Sanctuary Candlelight kissing Dais steps & lower silhouette
  const candleWarmLight = new THREE.PointLight(0xffcc84, 5.0, 11.5, 1.65);
  candleWarmLight.position.set(0.38, 1.38, -1.25);
  candleWarmLight.castShadow = false;
  titleStageGroup.add(candleWarmLight);

  // ---------------------------------------------------------------------------
  // J. LIFECYCLE & SMOOTH ANIMATION UPDATE
  // ---------------------------------------------------------------------------
  let isVisible = true;
  let folioPhaseTime = 0;
  let dustPhaseTime = 0;
  let smoothMouseX = 0;
  let smoothMouseY = 0;
  let smoothHover = 0;

  function setVisible(bool) {
    isVisible = !!bool;
    titleStageGroup.visible = isVisible;
    // Explicitly toggle Reflector visibility so gameplay pays 0 reflection pass cost!
    if (reflector) reflector.visible = isVisible;
    if (fallbackMirrorMesh) fallbackMirrorMesh.visible = isVisible;
    if (!isVisible) {
      roseSpotLight.intensity = 0;
      heroPearlKey.intensity = 0;
      candleWarmLight.intensity = 0;
    }
  }

  function getHeroStagePose() {
    return {
      x: HERO_STAGE_POSE.x,
      y: HERO_STAGE_POSE.y,
      z: HERO_STAGE_POSE.z,
      yaw: HERO_STAGE_POSE.yaw
    };
  }

  function update(dt, now, state = {}) {
    if (!isVisible || state.active === false) return;

    const safeDt = Math.min(0.05, Math.max(0, Number.isFinite(dt) ? dt : 0.016));
    const t = Number.isFinite(now) ? now : (performance.now() * 0.001);

    const introT = clamp01(state.introT ?? 1);
    const hoverTarget = clamp01(state.hoverBoost ?? 0);
    const atriumMix = clamp01(state.atriumMix ?? 0);
    const enterMix = clamp01(state.enterMix ?? 0);
    const targetMx = Math.max(-1, Math.min(1, Number.isFinite(state.mouseNdcX) ? state.mouseNdcX : 0));
    const targetMy = Math.max(-1, Math.min(1, Number.isFinite(state.mouseNdcY) ? state.mouseNdcY : 0));

    // Smoothly damp interactive inputs so cursor/hover response feels silk-fluid
    const damp = Math.min(1, safeDt * 6.5);
    smoothHover += (hoverTarget - smoothHover) * damp;
    smoothMouseX += (targetMx - smoothMouseX) * damp;
    smoothMouseY += (targetMy - smoothMouseY) * damp;

    // Integrated phase accumulators (prevents any shader phase jump when hoverBoost changes speed!)
    folioPhaseTime += safeDt * (1.0 + smoothHover * 0.85 + enterMix * 1.4);
    dustPhaseTime += safeDt * (1.0 + smoothHover * 0.65 + enterMix * 0.9);

    // Master graceful dissolve factor when entering gameplay (enterMix: 0 -> 1)
    const enterFade = 1.0 - smoothstep(0.35, 1.0, enterMix);
    const enterPulse = enterMix > 0.001 && enterMix < 0.999 ? Math.sin(enterMix * Math.PI) : 0;

    // 1. Update Obsidian Fresnel Glaze
    glazeUniforms.uTime.value = t;
    glazeUniforms.uIntroT.value = introT;
    glazeUniforms.uHoverBoost.value = smoothHover;
    glazeUniforms.uEnterMix.value = enterMix;

    // 2. Counter-rotate Engraved Celestial Astrolabe Sigils (crisp & prominent from t=0 overhead dive!)
    const astroReveal = 0.68 + 0.32 * smoothstep(0.0, 0.36, introT);
    const diveClarityBoost = 1.0 + 0.34 * (1.0 - smoothstep(0.38, 0.82, introT));
    const astroOpacityBase = (0.76 + 0.16 * smoothstep(0.0, 0.5, introT)) * enterFade;
    for (let i = 0; i < astrolabes.length; i++) {
      const a = astrolabes[i];
      const rotSpeedMult = 1.0 + smoothHover * 0.65;
      a.outerMesh.rotation.z += safeDt * 0.026 * a.rotSign * rotSpeedMult;
      a.innerMesh.rotation.z -= safeDt * 0.040 * a.rotSign * rotSpeedMult;

      const fgBoost = i === 1 ? diveClarityBoost : 1.0;
      a.outerUniforms.uTime.value = t;
      a.outerUniforms.uReveal.value = astroReveal;
      a.outerUniforms.uHoverBoost.value = smoothHover;
      a.outerUniforms.uOpacity.value = Math.min(0.96, astroOpacityBase * fgBoost);

      a.innerUniforms.uTime.value = t;
      a.innerUniforms.uReveal.value = astroReveal;
      a.innerUniforms.uHoverBoost.value = smoothHover;
      a.innerUniforms.uOpacity.value = Math.min(0.88, astroOpacityBase * 0.84 * fgBoost);
    }
    daisTopSigil.uniforms.uTime.value = t;
    daisTopSigil.uniforms.uHoverBoost.value = smoothHover;
    daisTopSigil.uniforms.uOpacity.value = 0.56 * astroReveal * enterFade;
    daisTopDisc.rotation.z -= safeDt * 0.032;
    meridianMat.opacity = 0.44 * astroReveal * diveClarityBoost * (1.0 + smoothHover * 0.35) * enterFade;

    // 3. Progressive Ignition & Organic Flickering of 12 Perimeter Votive Candles (introT: 0.15 -> 0.55)
    let litSum = 0;
    for (let i = 0; i < candles.length; i++) {
      const c = candles[i];
      const rawIgnite = smoothstep(c.igniteStart, c.igniteEnd, introT);
      // Subtle golden ignition flare overshoot settling smoothly to 1.0
      const flare = rawIgnite > 0.01 && rawIgnite < 0.99 ? Math.sin(rawIgnite * Math.PI) * 0.36 : 0;
      const flicker = 0.88 + 0.08 * Math.sin(t * 7.4 + c.seed * 5.0) + 0.05 * Math.sin(t * 14.2 + c.seed * 11.0);
      const lit = (rawIgnite + flare) * flicker * enterFade;
      litSum += rawIgnite;

      c.flameUniforms.uTime.value = t;
      c.flameUniforms.uLit.value = lit;
      c.waxMat.emissiveIntensity = 0.04 + lit * 0.34;
      c.haloMat.opacity = clamp01(lit * (0.58 + smoothHover * 0.18));
      const hScale = 0.44 + lit * 0.18;
      c.haloSprite.scale.set(hScale, hScale, 1);
    }
    const candleFraction = litSum / candles.length;

    // 4. Sanctuary Portal Doors (subtle seam glow + luminous enter opening)
    portalDoorUniforms.uTime.value = t;
    portalDoorUniforms.uHoverBoost.value = smoothHover;
    portalDoorUniforms.uEnterMix.value = enterMix;

    // 5. West Rose Window Filigree, Ring Corona & Volumetric God-Rays (bloom dramatically 0.45 -> 0.85!)
    const roseBloom = smoothstep(0.42, 0.86, introT);
    const rayIntensity = (0.22 + 0.78 * roseBloom) * (1.0 + smoothHover * 0.32 + enterPulse * 0.40) * enterFade;

    roseFiligree.uniforms.uTime.value = t;
    roseFiligree.uniforms.uRadiance.value = (0.30 + 0.72 * roseBloom) * (1.0 + smoothHover * 0.24 + enterPulse * 0.30);
    roseFiligree.uniforms.uOpacity.value = 0.98 * enterFade;

    roseCorona.uniforms.uTime.value = t;
    roseCorona.uniforms.uStrength.value = (0.20 + 0.62 * roseBloom) * (1.0 + smoothHover * 0.32 + enterPulse * 0.35) * enterFade;

    for (let i = 0; i < godRayLayers.length; i++) {
      const gr = godRayLayers[i];
      gr.uniforms.uTime.value = t;
      gr.uniforms.uOpacity.value = gr.baseOp * rayIntensity;
      gr.uniforms.uBoost.value = 1.0 + smoothHover * 0.28;
    }
    for (let i = 0; i < lightCurtains.length; i++) {
      const lc = lightCurtains[i];
      lc.uniforms.uTime.value = t;
      lc.uniforms.uOpacity.value = lc.baseOp * rayIntensity;
    }

    // 6. 3D Swirling Gilded Folios Vortex (unfurls across introT: 0.35 -> 0.88)
    const folioReveal = smoothstep(0.32, 0.86, introT);
    foliosVortex.uniforms.uTime.value = t;
    foliosVortex.uniforms.uPhaseTime.value = folioPhaseTime;
    foliosVortex.uniforms.uReveal.value = folioReveal;
    foliosVortex.uniforms.uHoverBoost.value = smoothHover;
    foliosVortex.uniforms.uMouseNdc.value.set(smoothMouseX, smoothMouseY);
    foliosVortex.uniforms.uEnterMix.value = enterMix;

    // 7. Cathedral Ground Mist Ribbons & 240 Incense Embers
    mistShader.uniforms.uTime.value = t;
    mistShader.uniforms.uOpacity.value = (0.18 + 0.14 * roseBloom) * enterFade;
    mistShader.uniforms.uHoverBoost.value = smoothHover;
    for (let i = 0; i < mistRibbons.length; i++) {
      const mr = mistRibbons[i];
      mr.mesh.position.x = mr.baseX + Math.sin(t * 0.22 + mr.phase) * 0.55;
      mr.mesh.position.y = mr.baseY + Math.cos(t * 0.30 + mr.phase) * 0.08;
    }

    dustMotes.uniforms.uTime.value = t;
    dustMotes.uniforms.uPhaseTime.value = dustPhaseTime;
    dustMotes.uniforms.uOpacity.value = (0.45 + 0.50 * roseBloom) * enterFade;
    dustMotes.uniforms.uHoverBoost.value = smoothHover;
    dustMotes.uniforms.uMouseNdc.value.set(smoothMouseX, smoothMouseY);
    if (renderer?.getPixelRatio) {
      dustMotes.uniforms.uPixelRatio.value = Math.min(renderer.getPixelRatio(), 2);
    }

    // 8. Dedicated Title Lighting Rig (3 lights: Tight Rose Backlight, Sculpted Pearl Key, Warm Candle Fill)
    const candleFlicker = 0.90 + 0.07 * Math.sin(t * 6.3) + 0.04 * Math.sin(t * 13.7 + 1.1);
    roseSpotLight.intensity = (18.0 + 36.0 * roseBloom) * (1.0 + smoothHover * 0.24 + enterPulse * 0.32) * enterFade;
    // Slight sculptural key shift when Atrium drawer opens so Gemini stays luminously modeled
    heroPearlKey.position.x = -1.55 + atriumMix * 0.45 + smoothMouseX * 0.28;
    heroPearlKey.position.y = 3.05 + smoothMouseY * 0.14;
    heroPearlKey.intensity = (4.2 + 3.4 * smoothstep(0.15, 0.75, introT)) * (1.0 + smoothHover * 0.14) * enterFade;
    candleWarmLight.intensity = 5.2 * candleFraction * candleFlicker * enterFade;
  }

  return {
    group: titleStageGroup,
    setVisible,
    getHeroStagePose,
    update
  };
}
