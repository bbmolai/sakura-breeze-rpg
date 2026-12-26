// Procedural seamless Canvas textures for Sakura Breeze Town
// Balanced albedos tailored for Three.js r169 SRGBColorSpace + ACESFilmicToneMapping

import * as THREE from 'three';

function finalizeTexture(canvas, repeatX = 1, repeatY = 1, isSRGB = true) {
  const tex = new THREE.CanvasTexture(canvas);
  if (isSRGB) tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

// 1. Warm Japanese Plaza Flagstone Paving (subtle limestone tiles + fine mortar seams)
export function createPlazaTileTexture() {
  const cv = document.createElement('canvas');
  cv.width = 512;
  cv.height = 512;
  const ctx = cv.getContext('2d');

  // Mortar base
  ctx.fillStyle = '#b4a89b';
  ctx.fillRect(0, 0, 512, 512);

  const rows = 8;
  const cols = 4;
  const cellW = 512 / cols;
  const cellH = 512 / rows;

  // Deterministic pseudo-random helper
  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (let r = 0; r < rows; r++) {
    const offset = (r % 2) * (cellW * 0.5);
    for (let c = -1; c <= cols; c++) {
      const x = c * cellW + offset;
      const y = r * cellH;
      const shade = Math.floor((rand() - 0.5) * 16);
      const cr = Math.min(232, Math.max(196, 214 + shade));
      const cg = Math.min(220, Math.max(186, 202 + shade));
      const cb = Math.min(208, Math.max(174, 190 + shade));

      ctx.fillStyle = `rgb(${cr},${cg},${cb})`;
      ctx.beginPath();
      ctx.roundRect(x + 3, y + 3, cellW - 6, cellH - 6, 5);
      ctx.fill();

      // Subtle warm top-left bevel highlight
      ctx.strokeStyle = 'rgba(255, 250, 242, 0.28)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x + 4.5, y + 4.5, cellW - 9, cellH - 9);

      // Gentle stone grain speckles
      for (let s = 0; s < 14; s++) {
        const sx = x + 6 + rand() * (cellW - 12);
        const sy = y + 6 + rand() * (cellH - 12);
        ctx.fillStyle = rand() > 0.5 ? 'rgba(255,252,245,0.14)' : 'rgba(120,108,96,0.12)';
        ctx.fillRect(sx, sy, 2 + rand() * 3, 2);
      }
    }
  }

  return finalizeTexture(cv, 1, 1, true);
}

// 2. Painterly Soft Anime Meadow Grass Texture
export function createGrassTexture() {
  const cv = document.createElement('canvas');
  cv.width = 512;
  cv.height = 512;
  const ctx = cv.getContext('2d');

  ctx.fillStyle = '#5fb36a';
  ctx.fillRect(0, 0, 512, 512);

  let seed = 4242;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // Soft watercolor mottling patches (wrapped across edges for seamlessness)
  for (let i = 0; i < 65; i++) {
    const x = rand() * 512;
    const y = rand() * 512;
    const rad = 28 + rand() * 56;
    const col = rand() > 0.5 ? 'rgba(126, 206, 120, 0.24)' : 'rgba(66, 148, 92, 0.22)';
    for (const ox of [-512, 0, 512]) {
      for (const oy of [-512, 0, 512]) {
        const g = ctx.createRadialGradient(x + ox, y + oy, 2, x + ox, y + oy, rad);
        g.addColorStop(0, col);
        g.addColorStop(1, 'rgba(95, 179, 106, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(x + ox, y + oy, rad, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // Delicate stylized grass brushstrokes
  ctx.lineCap = 'round';
  for (let i = 0; i < 420; i++) {
    const x = rand() * 512;
    const y = rand() * 512;
    const len = 8 + rand() * 14;
    const tilt = (rand() - 0.5) * 6;
    ctx.strokeStyle = rand() > 0.45 ? 'rgba(154, 224, 142, 0.28)' : 'rgba(54, 132, 78, 0.24)';
    ctx.lineWidth = 1.6 + rand() * 1.4;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + tilt, y - len);
    ctx.stroke();
  }

  return finalizeTexture(cv, 1, 1, true);
}

// 3. Soft Coastal Beach Sand with Gentle Wind Ripples
export function createSandTexture() {
  const cv = document.createElement('canvas');
  cv.width = 512;
  cv.height = 512;
  const ctx = cv.getContext('2d');

  ctx.fillStyle = '#e5cf9e';
  ctx.fillRect(0, 0, 512, 512);

  // Subtle horizontal coastal wind ripples
  for (let y = 0; y < 512; y += 16) {
    ctx.strokeStyle = 'rgba(255, 245, 218, 0.26)';
    ctx.lineWidth = 5;
    ctx.beginPath();
    for (let x = 0; x <= 512; x += 16) {
      const wy = y + Math.sin((x / 512) * Math.PI * 4 + y * 0.15) * 3.5;
      if (x === 0) ctx.moveTo(x, wy);
      else ctx.lineTo(x, wy);
    }
    ctx.stroke();

    ctx.strokeStyle = 'rgba(196, 168, 118, 0.18)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    for (let x = 0; x <= 512; x += 16) {
      const wy = y + 5 + Math.sin((x / 512) * Math.PI * 4 + y * 0.15) * 3.5;
      if (x === 0) ctx.moveTo(x, wy);
      else ctx.lineTo(x, wy);
    }
    ctx.stroke();
  }

  // Fine sand sparkle speckles
  let seed = 9001;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 600; i++) {
    ctx.fillStyle = rand() > 0.5 ? 'rgba(255,250,235,0.22)' : 'rgba(180,150,104,0.18)';
    ctx.fillRect(rand() * 512, rand() * 512, 2, 2);
  }

  return finalizeTexture(cv, 1, 1, true);
}

// 4. Japanese Kawara Roof Tile Texture (tinted per house color)
export function createRoofTileTexture(baseHex = '#4b5c78') {
  const cv = document.createElement('canvas');
  cv.width = 256;
  cv.height = 256;
  const ctx = cv.getContext('2d');

  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, 256, 256);

  const tileW = 32;
  const tileH = 32;
  for (let r = 0; r < 8; r++) {
    const y = r * tileH;
    // Horizontal tile row shadow
    const grad = ctx.createLinearGradient(0, y, 0, y + tileH);
    grad.addColorStop(0, 'rgba(255, 255, 255, 0.14)');
    grad.addColorStop(0.65, 'rgba(0, 0, 0, 0.04)');
    grad.addColorStop(1, 'rgba(15, 20, 35, 0.34)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, y, 256, tileH);

    // Scalloped kawara ridges
    for (let c = 0; c < 8; c++) {
      const x = c * tileW;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x + 2, y);
      ctx.lineTo(x + 2, y + tileH);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(12, 16, 28, 0.28)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x + tileW * 0.5, y + tileH - 3, tileW * 0.45, 0, Math.PI);
      ctx.stroke();
    }
  }

  return finalizeTexture(cv, 3, 2, true);
}

// 5. Weathered Cedar Wood Planks (for pier, shrine deck, benches)
export function createWoodPlankTexture() {
  const cv = document.createElement('canvas');
  cv.width = 256;
  cv.height = 256;
  const ctx = cv.getContext('2d');

  ctx.fillStyle = '#a4774e';
  ctx.fillRect(0, 0, 256, 256);

  const planks = 8;
  const ph = 256 / planks;
  for (let i = 0; i < planks; i++) {
    const y = i * ph;
    const tone = ((i * 37) % 18) - 9;
    ctx.fillStyle = `rgb(${164 + tone}, ${118 + tone}, ${78 + Math.floor(tone * 0.7)})`;
    ctx.fillRect(0, y + 1, 256, ph - 2);

    // Wood grain lines
    ctx.strokeStyle = 'rgba(72, 42, 22, 0.16)';
    ctx.lineWidth = 1.2;
    for (let g = 0; g < 4; g++) {
      ctx.beginPath();
      ctx.moveTo(0, y + 5 + g * 6);
      ctx.bezierCurveTo(85, y + 3 + g * 6, 170, y + 8 + g * 6, 256, y + 5 + g * 6);
      ctx.stroke();
    }
    // Plank gap seam
    ctx.fillStyle = 'rgba(54, 32, 16, 0.55)';
    ctx.fillRect(0, y, 256, 2);
  }

  return finalizeTexture(cv, 2, 6, true);
}

// 6. Ancient Ruins Celestial Star-Rune Altar Texture (transparent emissive overlay)
export function createRuinsRuneTexture() {
  const cv = document.createElement('canvas');
  cv.width = 512;
  cv.height = 512;
  const ctx = cv.getContext('2d');
  const cx = 256, cy = 256;

  ctx.clearRect(0, 0, 512, 512);

  // Outer celestial concentric circles
  ctx.strokeStyle = 'rgba(136, 206, 255, 0.85)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(cx, cy, 228, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(196, 148, 255, 0.72)';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.arc(cx, cy, 206, 0, Math.PI * 2);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(cx, cy, 132, 0, Math.PI * 2);
  ctx.stroke();

  // 8-point astrolabe star & radial runes
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const x1 = cx + Math.cos(a) * 132;
    const y1 = cy + Math.sin(a) * 132;
    const x2 = cx + Math.cos(a) * 228;
    const y2 = cy + Math.sin(a) * 228;
    ctx.strokeStyle = i % 2 === 0 ? 'rgba(136, 206, 255, 0.78)' : 'rgba(216, 180, 254, 0.65)';
    ctx.lineWidth = i % 2 === 0 ? 3 : 2;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();

    // Small diamond node along outer ring
    const nx = cx + Math.cos(a) * 217;
    const ny = cy + Math.sin(a) * 217;
    ctx.fillStyle = '#e0f2fe';
    ctx.beginPath();
    ctx.arc(nx, ny, 4.5, 0, Math.PI * 2);
    ctx.fill();
  }

  // Intersecting 4-pointed star polygon inside
  ctx.strokeStyle = 'rgba(186, 230, 253, 0.9)';
  ctx.lineWidth = 3;
  for (let rot = 0; rot < 2; rot++) {
    ctx.beginPath();
    for (let i = 0; i <= 4; i++) {
      const a = (i / 4) * Math.PI * 2 + rot * (Math.PI / 4);
      const px = cx + Math.cos(a) * 130;
      const py = cy + Math.sin(a) * 130;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

// 7. Soft Warm Lantern Glow Halo Sprite
export function createGlowSpriteTexture() {
  const cv = document.createElement('canvas');
  cv.width = 128;
  cv.height = 128;
  const ctx = cv.getContext('2d');
  const grad = ctx.createRadialGradient(64, 64, 4, 64, 64, 64);
  grad.addColorStop(0.0, 'rgba(255, 246, 215, 1.0)');
  grad.addColorStop(0.28, 'rgba(255, 208, 124, 0.72)');
  grad.addColorStop(0.62, 'rgba(255, 165, 76, 0.24)');
  grad.addColorStop(1.0, 'rgba(255, 145, 60, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
