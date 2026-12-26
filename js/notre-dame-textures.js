// High-craft procedural Parisian PBR textures for Notre-Dame de Paris
// Aesthetic: Paris Golden Oil-Painting × Shinkai Cinema Sacred Light
// - Warm Lutetian cream-gold limestone ashlar masonry
// - French blue-slate scalloped gothic roofing
// - Parisian granite radial cobblestones & cathedral diamond marble flooring
// - 1024x1024 jewel Gothic Rose Window stained glass (West / North / South variants)
// - Pointed lancet stained glass, carved walnut oak & Point Zéro bronze medallion

import * as THREE from 'three';

function seededRand(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function finalizeTexture(cv, repeatX = 1, repeatY = 1) {
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

const texCache = {};

export function createLimestoneAshlarTexture() {
  if (texCache.limestone) return texCache.limestone;
  const sz = 512;
  const cv = document.createElement('canvas');
  cv.width = sz;
  cv.height = sz;
  const ctx = cv.getContext('2d');
  const rng = seededRand(1163);

  // Warm Parisian Lutetian cream-gold limestone base
  ctx.fillStyle = '#ddd0b8';
  ctx.fillRect(0, 0, sz, sz);

  const rows = 8;
  const rowH = sz / rows;
  const cols = 4;
  const colW = sz / cols;

  for (let r = 0; r < rows; r++) {
    const offset = (r % 2) * (colW * 0.5);
    for (let c = -1; c <= cols; c++) {
      const bx = c * colW + offset;
      const by = r * rowH;
      const shade = 0.90 + rng() * 0.16;
      const warm = rng() * 14 - 5;
      const cr = Math.min(252, Math.max(170, Math.round(224 * shade + warm)));
      const cg = Math.min(242, Math.max(158, Math.round(210 * shade + warm * 0.6)));
      const cb = Math.min(218, Math.max(132, Math.round(182 * shade - warm * 0.2)));

      ctx.fillStyle = `rgb(${cr},${cg},${cb})`;
      ctx.fillRect(bx + 2, by + 2, colW - 4, rowH - 4);

      // Subtle bevel highlight top-left, soft mortar shadow bottom-right
      ctx.fillStyle = 'rgba(255, 248, 232, 0.26)';
      ctx.fillRect(bx + 2, by + 2, colW - 4, 3);
      ctx.fillStyle = 'rgba(128, 108, 86, 0.22)';
      ctx.fillRect(bx + 2, by + rowH - 5, colW - 4, 3);

      // Subtle natural stone pitting / ochre grain
      for (let g = 0; g < 18; g++) {
        const gx = bx + 4 + rng() * (colW - 8);
        const gy = by + 4 + rng() * (rowH - 8);
        const rad = 0.8 + rng() * 2.4;
        ctx.fillStyle = rng() > 0.45 ? 'rgba(150, 128, 102, 0.10)' : 'rgba(255, 250, 238, 0.12)';
        ctx.beginPath();
        ctx.arc(gx, gy, rad, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // Delicate mortar seams
  ctx.strokeStyle = 'rgba(122, 106, 86, 0.45)';
  ctx.lineWidth = 2.6;
  for (let r = 0; r <= rows; r++) {
    ctx.beginPath();
    ctx.moveTo(0, r * rowH);
    ctx.lineTo(sz, r * rowH);
    ctx.stroke();
  }
  for (let r = 0; r < rows; r++) {
    const offset = (r % 2) * (colW * 0.5);
    for (let c = 0; c <= cols; c++) {
      const x = (c * colW + offset) % sz;
      ctx.beginPath();
      ctx.moveTo(x, r * rowH);
      ctx.lineTo(x, (r + 1) * rowH);
      ctx.stroke();
    }
  }

  // Soft vertical weathering streaks (gentle centuries-old patina)
  for (let i = 0; i < 22; i++) {
    const sx = rng() * sz;
    const sw = 10 + rng() * 28;
    const grad = ctx.createLinearGradient(0, 0, 0, sz);
    grad.addColorStop(0, 'rgba(116, 100, 82, 0.10)');
    grad.addColorStop(0.5, 'rgba(116, 100, 82, 0.02)');
    grad.addColorStop(1, 'rgba(116, 100, 82, 0.08)');
    ctx.fillStyle = grad;
    ctx.fillRect(sx, 0, sw, sz);
  }

  texCache.limestone = finalizeTexture(cv, 1, 1);
  return texCache.limestone;
}

export function createGothicSlateRoofTexture() {
  if (texCache.slateRoof) return texCache.slateRoof;
  const sz = 512;
  const cv = document.createElement('canvas');
  cv.width = sz;
  cv.height = sz;
  const ctx = cv.getContext('2d');
  const rng = seededRand(1345);

  ctx.fillStyle = '#334257';
  ctx.fillRect(0, 0, sz, sz);

  const rows = 16;
  const cols = 12;
  const rw = sz / cols;
  const rh = sz / rows;

  for (let r = 0; r < rows; r++) {
    const off = (r % 2) * (rw * 0.5);
    for (let c = -1; c <= cols; c++) {
      const x = c * rw + off;
      const y = r * rh;
      const v = 0.84 + rng() * 0.28;
      const red = Math.round(52 * v + rng() * 6);
      const grn = Math.round(68 * v + rng() * 8);
      const blu = Math.round(92 * v + rng() * 10);

      ctx.fillStyle = `rgb(${red},${grn},${blu})`;
      ctx.beginPath();
      ctx.moveTo(x + 1, y);
      ctx.lineTo(x + rw - 1, y);
      ctx.lineTo(x + rw - 1, y + rh * 0.78);
      ctx.quadraticCurveTo(x + rw * 0.5, y + rh * 1.15, x + 1, y + rh * 0.78);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = 'rgba(20, 28, 42, 0.45)';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      ctx.fillStyle = 'rgba(182, 208, 238, 0.12)';
      ctx.fillRect(x + 3, y + 2, rw - 6, 2);
    }
  }

  texCache.slateRoof = finalizeTexture(cv, 3, 2);
  return texCache.slateRoof;
}

export function createParvisCobbleTexture() {
  if (texCache.cobble) return texCache.cobble;
  const sz = 512;
  const cv = document.createElement('canvas');
  cv.width = sz;
  cv.height = sz;
  const ctx = cv.getContext('2d');
  const rng = seededRand(2026);

  // Subtle warm mortar bed
  ctx.fillStyle = '#9c9284';
  ctx.fillRect(0, 0, sz, sz);

  const rows = 14;
  const cols = 10;
  const rh = sz / rows;
  const rw = sz / cols;

  for (let r = 0; r < rows; r++) {
    const off = (r % 2) * (rw * 0.5);
    for (let c = -1; c <= cols; c++) {
      const x = c * rw + off + 2;
      const y = r * rh + 2;
      const w = rw - 4;
      const h = rh - 4;
      const lum = 0.88 + rng() * 0.18;
      const tint = rng();
      const cr = Math.round((tint > 0.5 ? 214 : 196) * lum);
      const cg = Math.round((tint > 0.5 ? 202 : 190) * lum);
      const cb = Math.round((tint > 0.5 ? 182 : 178) * lum);

      ctx.fillStyle = `rgb(${cr},${cg},${cb})`;
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, 5);
      ctx.fill();

      ctx.fillStyle = 'rgba(255, 250, 240, 0.20)';
      ctx.fillRect(x + 3, y + 2, w - 6, 3);
      ctx.fillStyle = 'rgba(72, 64, 56, 0.18)';
      ctx.fillRect(x + 3, y + h - 4, w - 6, 2.5);
    }
  }

  texCache.cobble = finalizeTexture(cv, 1, 1);
  return texCache.cobble;
}

export function createCathedralFloorTexture() {
  if (texCache.cathedralFloor) return texCache.cathedralFloor;
  const sz = 512;
  const cv = document.createElement('canvas');
  cv.width = sz;
  cv.height = sz;
  const ctx = cv.getContext('2d');
  const rng = seededRand(1240);

  ctx.fillStyle = '#e5dbc8';
  ctx.fillRect(0, 0, sz, sz);

  const n = 4;
  const step = sz / n;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const dark = (x + y) % 2 === 1;
      const v = 0.94 + rng() * 0.10;
      if (dark) {
        ctx.fillStyle = `rgb(${Math.round(76 * v)}, ${Math.round(78 * v)}, ${Math.round(88 * v)})`;
      } else {
        ctx.fillStyle = `rgb(${Math.round(234 * v)}, ${Math.round(224 * v)}, ${Math.round(202 * v)})`;
      }
      ctx.fillRect(x * step, y * step, step, step);

      // Subtle marble veining
      ctx.strokeStyle = dark ? 'rgba(220, 210, 195, 0.12)' : 'rgba(130, 118, 102, 0.12)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x * step + rng() * step, y * step);
      ctx.quadraticCurveTo(x * step + step * 0.5, y * step + step * 0.5, x * step + rng() * step, (y + 1) * step);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(104, 96, 86, 0.35)';
      ctx.lineWidth = 2;
      ctx.strokeRect(x * step, y * step, step, step);
    }
  }

  texCache.cathedralFloor = finalizeTexture(cv, 6, 12);
  return texCache.cathedralFloor;
}

export function createCarvedWoodTexture() {
  if (texCache.wood) return texCache.wood;
  const sz = 256;
  const cv = document.createElement('canvas');
  cv.width = sz;
  cv.height = sz;
  const ctx = cv.getContext('2d');
  const rng = seededRand(887);

  ctx.fillStyle = '#5c3b28';
  ctx.fillRect(0, 0, sz, sz);
  for (let i = 0; i < 90; i++) {
    const y = rng() * sz;
    const h = 1 + rng() * 3.5;
    ctx.fillStyle = rng() > 0.5 ? 'rgba(120, 78, 48, 0.25)' : 'rgba(42, 24, 14, 0.24)';
    ctx.fillRect(0, y, sz, h);
  }
  texCache.wood = finalizeTexture(cv, 1, 1);
  return texCache.wood;
}

// High-detail 1024x1024 Jewel Gothic Rose Window stained glass (West / North / South)
const ROSE_PALETTES = {
  west: {
    core: '#ffe08a',
    inner: ['#2563eb', '#3b82f6', '#eab308', '#1d4ed8'],
    mid: ['#dc2626', '#2563eb', '#f59e0b', '#0ea5e9'],
    outer: ['#1e3a8a', '#b91c1c', '#0284c7', '#d97706'],
    rim: '#172554',
    godRayHex: 0x6ea8ff
  },
  north: {
    core: '#f5d0fe',
    inner: ['#7e22ce', '#9333ea', '#e11d48', '#4f46e5'],
    mid: ['#a855f7', '#2563eb', '#db2777', '#6366f1'],
    outer: ['#581c87', '#1d4ed8', '#be123c', '#3730a3'],
    rim: '#2e1065',
    godRayHex: 0xc084fc
  },
  south: {
    core: '#fde68a',
    inner: ['#e11d48', '#f59e0b', '#10b981', '#dc2626'],
    mid: ['#f43f5e', '#fbbf24', '#0ea5e9', '#ea580c'],
    outer: ['#9f1239', '#b45309', '#047857', '#1d4ed8'],
    rim: '#4c0519',
    godRayHex: 0xff94b4
  }
};

export function getRoseGodRayTint(variant = 'west') {
  return (ROSE_PALETTES[variant] || ROSE_PALETTES.west).godRayHex;
}

export function createRoseWindowTexture(variant = 'west') {
  const key = `rose_${variant}`;
  if (texCache[key]) return texCache[key];

  const pal = ROSE_PALETTES[variant] || ROSE_PALETTES.west;
  const sz = 1024;
  const cv = document.createElement('canvas');
  cv.width = sz;
  cv.height = sz;
  const ctx = cv.getContext('2d');
  const cx = sz * 0.5;
  const cy = sz * 0.5;
  const R = sz * 0.48;

  ctx.clearRect(0, 0, sz, sz);

  // Dark carved stone outer casing circle
  ctx.fillStyle = '#3b3634';
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.fill();

  // Jewel luminous glass backdrop radial gradient
  const bg = ctx.createRadialGradient(cx, cy, 12, cx, cy, R * 0.94);
  bg.addColorStop(0, pal.core);
  bg.addColorStop(0.28, pal.inner[0]);
  bg.addColorStop(0.65, pal.mid[1]);
  bg.addColorStop(1, pal.rim);
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.arc(cx, cy, R * 0.94, 0, Math.PI * 2);
  ctx.fill();

  // Ring 3 (Outer 24 trefoil jewel lancet petals)
  const nOuter = 24;
  for (let i = 0; i < nOuter; i++) {
    const a0 = (i / nOuter) * Math.PI * 2;
    const a1 = ((i + 1) / nOuter) * Math.PI * 2;
    const amid = (a0 + a1) * 0.5;
    ctx.fillStyle = pal.outer[i % pal.outer.length];
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.91, a0 + 0.015, a1 - 0.015);
    ctx.arc(cx, cy, R * 0.64, a1 - 0.015, a0 + 0.015, true);
    ctx.closePath();
    ctx.fill();

    // Glowing jewel medallion inside each outer petal
    const mx = cx + Math.cos(amid) * R * 0.80;
    const my = cy + Math.sin(amid) * R * 0.80;
    ctx.fillStyle = pal.mid[(i + 1) % pal.mid.length];
    ctx.beginPath();
    ctx.arc(mx, my, R * 0.068, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#1f1b1d';
    ctx.lineWidth = 6;
    ctx.stroke();

    ctx.fillStyle = pal.core;
    ctx.beginPath();
    ctx.arc(mx, my, R * 0.022, 0, Math.PI * 2);
    ctx.fill();
  }

  // Ring 2 (12 iconic wide Gothic petal arches)
  const nMid = 12;
  for (let i = 0; i < nMid; i++) {
    const a0 = (i / nMid) * Math.PI * 2;
    const a1 = ((i + 1) / nMid) * Math.PI * 2;
    const amid = (a0 + a1) * 0.5;
    ctx.fillStyle = pal.mid[i % pal.mid.length];
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.61, a0 + 0.022, a1 - 0.022);
    ctx.arc(cx, cy, R * 0.30, a1 - 0.022, a0 + 0.022, true);
    ctx.closePath();
    ctx.fill();

    // Pointed petal highlight diamond
    const px = cx + Math.cos(amid) * R * 0.46;
    const py = cy + Math.sin(amid) * R * 0.46;
    ctx.fillStyle = pal.inner[(i + 2) % pal.inner.length];
    ctx.beginPath();
    ctx.arc(px, py, R * 0.075, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#221d1f';
    ctx.lineWidth = 7;
    ctx.stroke();

    ctx.fillStyle = 'rgba(255, 250, 224, 0.85)';
    ctx.beginPath();
    ctx.arc(px, py, R * 0.026, 0, Math.PI * 2);
    ctx.fill();
  }

  // Ring 1 (Inner 12 radiating spokes)
  for (let i = 0; i < 12; i++) {
    const a0 = (i / 12) * Math.PI * 2;
    const a1 = ((i + 1) / 12) * Math.PI * 2;
    ctx.fillStyle = pal.inner[i % pal.inner.length];
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, R * 0.28, a0 + 0.03, a1 - 0.03);
    ctx.closePath();
    ctx.fill();
  }

  // Stone tracery concentric rings & radial mullions
  const strokeRings = [R * 0.94, R * 0.63, R * 0.30, R * 0.13];
  strokeRings.forEach((rr, idx) => {
    ctx.strokeStyle = idx === 0 ? '#50473f' : '#2a2425';
    ctx.lineWidth = idx === 0 ? 18 : 13;
    ctx.beginPath();
    ctx.arc(cx, cy, rr, 0, Math.PI * 2);
    ctx.stroke();
  });

  ctx.strokeStyle = '#2a2425';
  ctx.lineWidth = 10;
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * (i % 2 === 0 ? R * 0.13 : R * 0.63), cy + Math.sin(a) * (i % 2 === 0 ? R * 0.13 : R * 0.63));
    ctx.lineTo(cx + Math.cos(a) * R * 0.95, cy + Math.sin(a) * R * 0.95);
    ctx.stroke();
  }

  // Radiant golden-pearl center medallion
  const cg = ctx.createRadialGradient(cx, cy, 4, cx, cy, R * 0.125);
  cg.addColorStop(0, '#ffffff');
  cg.addColorStop(0.55, pal.core);
  cg.addColorStop(1, pal.inner[2]);
  ctx.fillStyle = cg;
  ctx.beginPath();
  ctx.arc(cx, cy, R * 0.12, 0, Math.PI * 2);
  ctx.fill();

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  texCache[key] = tex;
  return tex;
}

export function createLancetWindowTexture(variant = 'west') {
  const key = `lancet_${variant}`;
  if (texCache[key]) return texCache[key];

  const pal = ROSE_PALETTES[variant] || ROSE_PALETTES.west;
  const w = 256;
  const h = 512;
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext('2d');

  ctx.fillStyle = '#1f1b24';
  ctx.fillRect(0, 0, w, h);

  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, pal.core);
  grad.addColorStop(0.24, pal.mid[0]);
  grad.addColorStop(0.58, pal.inner[0]);
  grad.addColorStop(1, pal.outer[0]);
  ctx.fillStyle = grad;
  ctx.fillRect(16, 16, w - 32, h - 32);

  // Stacked jewel diamonds along twin lancets
  for (let row = 0; row < 5; row++) {
    const cy = 96 + row * 82;
    [w * 0.31, w * 0.69].forEach((cx, col) => {
      ctx.fillStyle = pal.mid[(row + col) % pal.mid.length];
      ctx.beginPath();
      ctx.moveTo(cx, cy - 30);
      ctx.lineTo(cx + 26, cy);
      ctx.lineTo(cx, cy + 30);
      ctx.lineTo(cx - 26, cy);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#1e191e';
      ctx.lineWidth = 6;
      ctx.stroke();

      ctx.fillStyle = pal.core;
      ctx.beginPath();
      ctx.arc(cx, cy, 8, 0, Math.PI * 2);
      ctx.fill();
    });
  }

  // Ocular rose at top of mullion
  ctx.fillStyle = pal.core;
  ctx.beginPath();
  ctx.arc(w * 0.5, 58, 28, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#262124';
  ctx.lineWidth = 10;
  ctx.stroke();

  // Central stone mullion bar & frame
  ctx.fillStyle = '#262124';
  ctx.fillRect(w * 0.5 - 6, 86, 12, h - 86);
  ctx.strokeStyle = '#332d2b';
  ctx.lineWidth = 18;
  ctx.strokeRect(8, 8, w - 16, h - 16);

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  texCache[key] = tex;
  return tex;
}

export function createPointZeroTexture() {
  if (texCache.pointZero) return texCache.pointZero;
  const sz = 512;
  const cv = document.createElement('canvas');
  cv.width = sz;
  cv.height = sz;
  const ctx = cv.getContext('2d');
  const cx = sz * 0.5;
  const cy = sz * 0.5;
  const R = sz * 0.46;

  ctx.clearRect(0, 0, sz, sz);

  // Outer carved stone ring
  ctx.fillStyle = '#cfc3ad';
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#8b7346';
  ctx.lineWidth = 14;
  ctx.stroke();

  // Deep Parisian slate inlay circle
  ctx.fillStyle = '#323a46';
  ctx.beginPath();
  ctx.arc(cx, cy, R * 0.80, 0, Math.PI * 2);
  ctx.fill();

  // 8-point gilded bronze compass star (Point Zéro des Routes de France)
  ctx.fillStyle = '#d9b15f';
  ctx.strokeStyle = '#f6e095';
  ctx.lineWidth = 4;
  ctx.beginPath();
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2 - Math.PI / 2;
    const rad = i % 2 === 0 ? R * 0.72 : R * 0.24;
    const px = cx + Math.cos(a) * rad;
    const py = cy + Math.sin(a) * rad;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Central bronze medallion
  ctx.fillStyle = '#b4873e';
  ctx.beginPath();
  ctx.arc(cx, cy, R * 0.16, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#fef3c7';
  ctx.lineWidth = 5;
  ctx.stroke();

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  texCache.pointZero = tex;
  return tex;
}
