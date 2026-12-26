// Offscreen watercolor-anime dual-world cartography generator & real-terrain scrolling minimap
// Supports both Notre-Dame de Paris ('notre_dame') and Sakura Breeze Town ('sakura_town')
// with separate cached 768x768 canvases and 1:1 geographical fidelity.

import {
  SAKURA_SPOTS,
  WAYPOINTS,
  getActiveMapId,
  getActiveWaypoints,
  getTerrainHeight
} from './config.js';

export const MAP_BOUNDS = {
  minX: -104,
  maxX: 104,
  minZ: -98,
  maxZ: 110,
  span: 208,
  size: 768
};

export const NOTRE_DAME_MAP_BOUNDS = {
  minX: -80,
  maxX: 80,
  minZ: -66,
  maxZ: 94,
  span: 160,
  size: 768
};

// Exact 3D Machiya town house footprints matching js/world.js
const TOWN_HOUSES = [
  { x: -16, z: -12, rotY: Math.PI * 0.12, roof: '#9b4a5e' },
  { x: 16, z: -12, rotY: -Math.PI * 0.12, roof: '#4d6b9c' },
  { x: -18, z: 12, rotY: Math.PI * 0.38, roof: '#8a604b' },
  { x: 18, z: 12, rotY: -Math.PI * 0.38, roof: '#497b72' },
  { x: -26, z: -2, rotY: Math.PI * 0.5, roof: '#8b5173' },
  { x: 26, z: -2, rotY: -Math.PI * 0.5, roof: '#476591' }
];

// Cleanly offset region titles guaranteed never to collide with waypoints, spawn, or boss marker
export const MAP_REGIONS = [
  { id: 'shrine', name: '红叶山顶神社', sub: 'NORTH SHRINE', x: -35, z: -74, icon: 'torii' },
  { id: 'plaza', name: '樱花商业街', sub: 'SAKURA PLAZA', x: 38, z: -26, icon: 'sakura' },
  { id: 'pier', name: '碧海栈桥', sub: 'SEASIDE PIER', x: 30, z: 68, icon: 'wave' },
  { id: 'ruins', name: '风车花海 · 古遗迹', sub: 'WINDMILL & RUINS', x: -62, z: -36, icon: 'windmill' },
  { id: 'lighthouse', name: '东海灯塔岬角', sub: 'EAST LIGHTHOUSE', x: 66, z: 12, icon: 'lighthouse' }
];

export const NOTRE_DAME_MAP_REGIONS = [
  { id: 'nd_apse', name: '圣坛与拱顶', sub: 'APSE & CHOIR', x: -34, z: -48, icon: 'cathedral' },
  { id: 'nd_garden', name: '飞扶壁花园', sub: 'FLYING BUTTRESSES', x: 40, z: -26, icon: 'star' },
  { id: 'nd_parvis_reg', name: '前广场 · 零点', sub: 'PARVIS POINT ZÉRO', x: -48, z: 20, icon: 'cathedral' },
  { id: 'nd_seine', name: '塞纳河石桥', sub: 'PONT & SEINE', x: 42, z: 60, icon: 'wave' },
  { id: 'nd_leftbank', name: '巴黎左岸林荫', sub: 'LEFT BANK QUAY', x: -42, z: 81, icon: 'sparkle' }
];

// Parisian sycamore riverside & garden tree canopy coordinates
const PARIS_TREE_SPOTS = [
  [-48, 36], [-38, 38], [-28, 39], [-18, 39],
  [18, 39], [28, 39], [38, 38], [48, 36],
  [-46, 12], [-42, 0], [-42, -16], [-38, -32], [-30, -44], [-20, -52],
  [22, -52], [32, -44], [38, -34], [42, -18], [44, 0], [46, 14],
  [26, -4], [28, -38], [-26, -6], [-28, -38],
  [-48, 79], [-36, 78], [-14, 78], [14, 78], [32, 78], [48, 79]
];

function getMapBounds(mapId = getActiveMapId()) {
  return mapId === 'notre_dame' ? NOTRE_DAME_MAP_BOUNDS : MAP_BOUNDS;
}

export function getMapRegions(mapId = getActiveMapId()) {
  return mapId === 'notre_dame' ? NOTRE_DAME_MAP_REGIONS : MAP_REGIONS;
}

function smoothstep(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function mixRGB(c1, c2, t) {
  return [
    c1[0] + (c2[0] - c1[0]) * t,
    c1[1] + (c2[1] - c1[1]) * t,
    c1[2] + (c2[2] - c1[2]) * t
  ];
}

export function worldToMapPx(x, z, size, mapId = getActiveMapId()) {
  const bounds = getMapBounds(mapId);
  const s = size ?? bounds.size;
  return {
    x: ((x - bounds.minX) / bounds.span) * s,
    y: ((z - bounds.minZ) / bounds.span) * s
  };
}

export function worldToMapPct(x, z, mapId = getActiveMapId()) {
  const bounds = getMapBounds(mapId);
  return {
    x: Math.max(3, Math.min(97, ((x - bounds.minX) / bounds.span) * 100)),
    y: Math.max(3, Math.min(97, ((z - bounds.minZ) / bounds.span) * 100))
  };
}

// Fast deterministic value noise for subtle watercolor paper & wave texture
function hash2(ix, iy) {
  let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263);
  n = (n ^ (n >>> 13)) * 1274126177;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

const cachedMapCanvases = {
  sakura_town: null,
  notre_dame: null
};

function drawSakuraTownMapCanvas() {
  const bounds = MAP_BOUNDS;
  const size = bounds.size;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  // 1. Per-pixel watercolor-anime bathymetry, terrain biomes, directional hillshade & elevation contours
  const img = ctx.createImageData(size, size);
  const data = img.data;
  const oceanY = -0.82;

  // Painterly Shinkai coastal cartography palette
  const colDeepSea = [28, 86, 134];
  const colMidSea = [48, 140, 182];
  const colShallow = [108, 212, 212];
  const colFoam = [238, 250, 254];
  const colSand = [238, 220, 188];
  const colGrassLow = [126, 194, 144];
  const colGrassHigh = [154, 208, 142];
  const colAutumn = [224, 142, 152];
  const colAutumnPeak = [238, 174, 166];
  const colPlaza = [234, 224, 210];
  const colRoad = [226, 214, 198];

  const invSize = 1 / size;
  const stepWorld = bounds.span * invSize;

  for (let py = 0; py < size; py++) {
    const wz = bounds.minZ + (py + 0.5) * stepWorld;
    for (let px = 0; px < size; px++) {
      const wx = bounds.minX + (px + 0.5) * stepWorld;
      let h = getTerrainHeight(wx, wz, 'sakura_town');

      // Keep inland rolling meadow above sea level (preserve exact real south beach coastline)
      if (wz < 39.5) {
        h = Math.max(0.18, h);
      }

      // Organic outer island coastal skirt around N/W/E edges (eliminates straight rectangular border cuts)
      const relX = wx / 98.0;
      const relZ = (wz + 12.0) / 92.0;
      const ang = Math.atan2(relZ, relX);
      const coveNoise = Math.sin(ang * 3.0 + 0.9) * 0.045 + Math.cos(ang * 5.0 - 0.6) * 0.028 + Math.sin(ang * 7.0 + 1.4) * 0.014;
      const edgeDist = Math.hypot(relX, relZ) + coveNoise;
      if (edgeDist > 0.86) {
        const dropT = smoothstep(0.86, 1.03, edgeDist);
        h = Math.min(h, lerp(h, -3.4, dropT));
      }

      // Subtle watercolor paper grain
      const grain = (hash2(px >> 1, py >> 1) - 0.5) * 6.0;

      let rgb;
      if (h < oceanY) {
        const depth = oceanY - h;
        if (depth < 0.16) {
          const ft = smoothstep(0.0, 0.16, depth);
          rgb = mixRGB(colFoam, colShallow, ft);
        } else if (depth < 0.72) {
          const st = smoothstep(0.16, 0.72, depth);
          rgb = mixRGB(colShallow, colMidSea, st);
        } else {
          const dt = smoothstep(0.72, 2.2, depth);
          rgb = mixRGB(colMidSea, colDeepSea, dt);
        }
        const wave = Math.sin(wx * 0.24 + wz * 0.12) * Math.cos(wz * 0.28 - wx * 0.08);
        const rippleLift = wave * (depth < 1.0 ? 5.5 : 3.2);
        rgb = [rgb[0] + rippleLift + grain * 0.6, rgb[1] + rippleLift + grain * 0.6, rgb[2] + rippleLift * 1.15 + grain * 0.6];
      } else {
        const hR = getTerrainHeight(wx + 1.4, wz, 'sakura_town');
        const hD = getTerrainHeight(wx, wz + 1.4, 'sakura_town');
        const gx = (hR - h) / 1.4;
        const gz = (hD - h) / 1.4;
        const shade = Math.max(-0.22, Math.min(0.22, (-gx * 0.58 - gz * 0.58) * 0.42));

        const dPlaza = Math.hypot(wx, wz);
        const plazaW = 1.0 - smoothstep(18.0, 21.0, dPlaza);
        const nsRoad = (1.0 - smoothstep(3.0, 4.8, Math.abs(wx))) * smoothstep(-66, -61, wz) * (1.0 - smoothstep(39, 44, wz));
        const ewRoad = (1.0 - smoothstep(2.9, 4.6, Math.abs(wz))) * smoothstep(-62, -56, wx) * (1.0 - smoothstep(52, 58, wx));
        const roadW = Math.min(1.0, Math.max(nsRoad, ewRoad));
        const sandW = smoothstep(37.5, 43.0, wz);
        const autumnW = smoothstep(3.0, 11.2, h) * (1.0 - smoothstep(-12, 4, wz));

        const elevT = smoothstep(0.0, 7.5, h);
        rgb = mixRGB(colGrassLow, colGrassHigh, elevT);

        if (autumnW > 0.001) {
          const mapleCol = mixRGB(colAutumn, colAutumnPeak, smoothstep(8.0, 14.5, h));
          rgb = mixRGB(rgb, mapleCol, autumnW * 0.88);
        }
        if (sandW > 0.001) {
          rgb = mixRGB(rgb, colSand, sandW);
        }
        if (roadW > 0.001) {
          rgb = mixRGB(rgb, colRoad, roadW * 0.92);
        }
        if (plazaW > 0.001) {
          rgb = mixRGB(rgb, colPlaza, plazaW * 0.96);
        }
        if (h > 1.2 && plazaW < 0.3) {
          const band = (h / 2.5) % 1;
          const distToLine = Math.min(band, 1 - band);
          const slope = Math.hypot(gx, gz);
          const lineThickness = Math.min(0.09, 0.025 + slope * 0.14);
          if (distToLine < lineThickness) {
            const ct = (1 - distToLine / lineThickness) * 0.24;
            rgb = mixRGB(rgb, [252, 246, 232], ct);
          }
        }
        if (h < oceanY + 0.22) {
          const shoreT = 1.0 - smoothstep(oceanY, oceanY + 0.22, h);
          rgb = mixRGB(rgb, colFoam, shoreT * 0.52);
        }

        const lightMult = 1.0 + shade;
        rgb = [
          rgb[0] * lightMult + grain,
          rgb[1] * lightMult + grain,
          rgb[2] * lightMult + grain
        ];
      }

      const idx = (py * size + px) * 4;
      data[idx] = Math.max(0, Math.min(255, rgb[0]));
      data[idx + 1] = Math.max(0, Math.min(255, rgb[1]));
      data[idx + 2] = Math.max(0, Math.min(255, rgb[2]));
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const pxPerMeter = size / bounds.span;
  const plazaCenter = worldToMapPx(0, 0, size, 'sakura_town');

  // 2. Decorative Plaza Curb Ring & Concentric Pavement Lines
  ctx.save();
  ctx.strokeStyle = 'rgba(176, 160, 146, 0.62)';
  ctx.lineWidth = 2.0;
  ctx.beginPath();
  ctx.arc(plazaCenter.x, plazaCenter.y, 19.8 * pxPerMeter, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(202, 186, 172, 0.48)';
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  ctx.arc(plazaCenter.x, plazaCenter.y, 11.2 * pxPerMeter, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // 3. North Shrine Stone Steps & 3 Myojin Torii Gates
  ctx.save();
  ctx.strokeStyle = 'rgba(165, 146, 134, 0.65)';
  ctx.lineWidth = 1.4;
  for (let sz = -23; sz >= -60; sz -= 2.4) {
    const sp = worldToMapPx(0, sz, size, 'sakura_town');
    ctx.beginPath();
    ctx.moveTo(sp.x - 2.6 * pxPerMeter, sp.y);
    ctx.lineTo(sp.x + 2.6 * pxPerMeter, sp.y);
    ctx.stroke();
  }
  [-34, -44, -54].forEach(tz => {
    const tp = worldToMapPx(0, tz, size, 'sakura_town');
    ctx.fillStyle = '#cf324c';
    ctx.fillRect(tp.x - 3.2 * pxPerMeter, tp.y - 1.5, 6.4 * pxPerMeter, 3.2);
  });

  const shP = worldToMapPx(0, -70, size, 'sakura_town');
  ctx.fillStyle = 'rgba(30, 20, 32, 0.22)';
  ctx.fillRect(shP.x - 6.6 * pxPerMeter + 2, shP.y - 4.4 * pxPerMeter + 2.5, 13.2 * pxPerMeter, 8.8 * pxPerMeter);
  ctx.fillStyle = '#9e2640';
  ctx.strokeStyle = '#f5d996';
  ctx.lineWidth = 1.2;
  ctx.fillRect(shP.x - 6.6 * pxPerMeter, shP.y - 4.4 * pxPerMeter, 13.2 * pxPerMeter, 8.8 * pxPerMeter);
  ctx.strokeRect(shP.x - 6.6 * pxPerMeter, shP.y - 4.4 * pxPerMeter, 13.2 * pxPerMeter, 8.8 * pxPerMeter);
  ctx.strokeStyle = '#f6dfa4';
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.moveTo(shP.x - 6.6 * pxPerMeter, shP.y);
  ctx.lineTo(shP.x + 6.6 * pxPerMeter, shP.y);
  ctx.stroke();
  ctx.restore();

  // 4. Seaside Wooden Pier Boardwalk (x = 0, z = 47..76)
  ctx.save();
  const pierTop = worldToMapPx(-2.8, 47.5, size, 'sakura_town');
  const pierW = 5.6 * pxPerMeter;
  const pierH = 28.5 * pxPerMeter;
  ctx.fillStyle = 'rgba(18, 42, 68, 0.26)';
  ctx.fillRect(pierTop.x + 2.5, pierTop.y + 2.5, pierW, pierH);
  ctx.fillStyle = '#b9895b';
  ctx.strokeStyle = '#6f482c';
  ctx.lineWidth = 1.2;
  ctx.fillRect(pierTop.x, pierTop.y, pierW, pierH);
  ctx.strokeRect(pierTop.x, pierTop.y, pierW, pierH);
  ctx.strokeStyle = 'rgba(92, 58, 34, 0.45)';
  ctx.lineWidth = 0.8;
  for (let pz = 50; pz <= 74; pz += 3) {
    const pp = worldToMapPx(0, pz, size, 'sakura_town');
    ctx.beginPath();
    ctx.moveTo(pierTop.x, pp.y);
    ctx.lineTo(pierTop.x + pierW, pp.y);
    ctx.stroke();
  }
  ctx.restore();

  // 5. Machiya Town Houses
  TOWN_HOUSES.forEach(h => {
    const hp = worldToMapPx(h.x, h.z, size, 'sakura_town');
    const rw = 8.0 * pxPerMeter;
    const rh = 6.2 * pxPerMeter;
    ctx.save();
    ctx.translate(hp.x, hp.y);
    ctx.rotate(-h.rotY);
    ctx.fillStyle = 'rgba(22, 26, 44, 0.22)';
    ctx.fillRect(-rw / 2 + 2, -rh / 2 + 2, rw, rh);
    ctx.fillStyle = h.roof;
    ctx.strokeStyle = 'rgba(255, 248, 240, 0.55)';
    ctx.lineWidth = 1.0;
    ctx.fillRect(-rw / 2, -rh / 2, rw, rh);
    ctx.strokeRect(-rw / 2, -rh / 2, rw, rh);
    ctx.strokeStyle = 'rgba(255, 240, 224, 0.62)';
    ctx.beginPath();
    ctx.moveTo(-rw / 2, 0);
    ctx.lineTo(rw / 2, 0);
    ctx.stroke();
    ctx.restore();
  });

  // 6. Central Sakura Fountain (0, 0)
  ctx.save();
  ctx.fillStyle = '#e7eef4';
  ctx.strokeStyle = 'rgba(130, 146, 168, 0.65)';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.arc(plazaCenter.x, plazaCenter.y, 4.3 * pxPerMeter, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#6dd6ef';
  ctx.beginPath();
  ctx.arc(plazaCenter.x, plazaCenter.y, 3.2 * pxPerMeter, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ff9ec9';
  ctx.beginPath();
  ctx.arc(plazaCenter.x, plazaCenter.y, 1.0 * pxPerMeter, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // 7. Ancient Star-Rune Ruins Altar (-64, 24)
  const ruinsP = worldToMapPx(-64, 24, size, 'sakura_town');
  ctx.save();
  ctx.fillStyle = 'rgba(92, 102, 124, 0.62)';
  ctx.strokeStyle = 'rgba(168, 224, 255, 0.85)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(ruinsP.x, ruinsP.y, 12.2 * pxPerMeter, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.strokeStyle = 'rgba(186, 236, 255, 0.72)';
  ctx.lineWidth = 1.0;
  for (let tri = 0; tri < 2; tri++) {
    ctx.beginPath();
    for (let k = 0; k < 3; k++) {
      const a = (k / 3) * Math.PI * 2 + (tri * Math.PI) / 3;
      const rx = ruinsP.x + Math.cos(a) * 8.6 * pxPerMeter;
      const ry = ruinsP.y + Math.sin(a) * 8.6 * pxPerMeter;
      if (k === 0) ctx.moveTo(rx, ry);
      else ctx.lineTo(rx, ry);
    }
    ctx.closePath();
    ctx.stroke();
  }
  ctx.restore();

  // 8. West Windmill (-62, -12)
  const wmP = worldToMapPx(-62, -12, size, 'sakura_town');
  ctx.save();
  ctx.fillStyle = '#f3ece2';
  ctx.strokeStyle = '#3b6fc4';
  ctx.lineWidth = 2.0;
  ctx.beginPath();
  ctx.arc(wmP.x, wmP.y, 3.8 * pxPerMeter, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.strokeStyle = '#6f482c';
  ctx.lineWidth = 1.8;
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2 + 0.55;
    ctx.beginPath();
    ctx.moveTo(wmP.x, wmP.y);
    ctx.lineTo(wmP.x + Math.cos(a) * 6.4 * pxPerMeter, wmP.y + Math.sin(a) * 6.4 * pxPerMeter);
    ctx.stroke();
  }
  ctx.restore();

  // 9. East Cape Lighthouse (66, 36)
  const lhP = worldToMapPx(66, 36, size, 'sakura_town');
  ctx.save();
  const beamGrad = ctx.createRadialGradient(lhP.x, lhP.y, 2, lhP.x, lhP.y, 14 * pxPerMeter);
  beamGrad.addColorStop(0, 'rgba(255, 232, 168, 0.55)');
  beamGrad.addColorStop(1, 'rgba(255, 232, 168, 0)');
  ctx.fillStyle = beamGrad;
  ctx.beginPath();
  ctx.arc(lhP.x, lhP.y, 14 * pxPerMeter, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#f4f7fb';
  ctx.strokeStyle = '#d62845';
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.arc(lhP.x, lhP.y, 3.4 * pxPerMeter, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#ffd566';
  ctx.beginPath();
  ctx.arc(lhP.x, lhP.y, 1.3 * pxPerMeter, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // 10. Watercolor Sakura Tree Canopies
  SAKURA_SPOTS.forEach(([sx, sz], idx) => {
    const sp = worldToMapPx(sx, sz, size, 'sakura_town');
    const r = (3.4 + (idx % 3) * 0.55) * pxPerMeter;
    ctx.save();
    ctx.fillStyle = 'rgba(24, 48, 38, 0.14)';
    ctx.beginPath();
    ctx.arc(sp.x + 1.4, sp.y + 1.8, r, 0, Math.PI * 2);
    ctx.fill();

    const grad = ctx.createRadialGradient(sp.x - r * 0.25, sp.y - r * 0.25, r * 0.12, sp.x, sp.y, r);
    grad.addColorStop(0, 'rgba(255, 232, 244, 0.88)');
    grad.addColorStop(0.55, 'rgba(255, 174, 210, 0.78)');
    grad.addColorStop(1, 'rgba(235, 128, 176, 0.28)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(sp.x, sp.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  });

  // 11. Subtle Coastal Cartography Graticule & Soft Edge Vignette
  ctx.save();
  ctx.strokeStyle = 'rgba(255, 250, 240, 0.10)';
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 6]);
  ctx.beginPath();
  ctx.arc(plazaCenter.x, plazaCenter.y, 68 * pxPerMeter, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  const vig = ctx.createRadialGradient(size * 0.5, size * 0.5, size * 0.36, size * 0.5, size * 0.5, size * 0.68);
  vig.addColorStop(0, 'rgba(14, 28, 52, 0)');
  vig.addColorStop(1, 'rgba(14, 28, 52, 0.32)');
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, size, size);
  ctx.restore();

  return canvas;
}

// Exquisite Parisian architectural watercolor map for Notre-Dame de Paris (Île de la Cité)
function drawNotreDameMapCanvas() {
  const bounds = NOTRE_DAME_MAP_BOUNDS;
  const size = bounds.size;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const pxPerMeter = size / bounds.span;
  const wp = (x, z) => worldToMapPx(x, z, size, 'notre_dame');

  // 1. Per-pixel Parisian parchment-limestone island, turquoise-cerulean Seine & manicured lawns
  const img = ctx.createImageData(size, size);
  const data = img.data;

  const colSeineDeep = [30, 102, 148];
  const colSeineMid = [54, 152, 186];
  const colSeineShallow = [118, 212, 218];
  const colFoam = [238, 249, 252];
  const colStoneBase = [234, 224, 202];
  const colParvisGold = [243, 229, 194];
  const colLawnLow = [122, 178, 128];
  const colLawnHigh = [152, 198, 138];
  const colPromenade = [218, 206, 184];

  const invSize = 1 / size;
  const stepWorld = bounds.span * invSize;

  for (let py = 0; py < size; py++) {
    const wz = bounds.minZ + (py + 0.5) * stepWorld;
    for (let px = 0; px < size; px++) {
      const wx = bounds.minX + (px + 0.5) * stepWorld;

      // Gentle poetic river-curve perturbation outside walkable core for painterly watercolor banks
      const bend = Math.sin(wx * 0.032) * 1.15;
      const inMainCore = Math.abs(wx) < 52 && wz > -54 && wz < 44;
      const hReal = getTerrainHeight(wx, wz, 'notre_dame');
      let h = hReal;
      if (!inMainCore && wz >= 43 && wz <= 76) {
        const effZ = wz + bend * 0.35;
        h = getTerrainHeight(wx, effZ, 'notre_dame');
      }

      const grain = (hash2(px >> 1, py >> 1) - 0.5) * 6.0;
      const washNoise = Math.sin(wx * 0.14 + wz * 0.09) * Math.cos(wz * 0.13 - wx * 0.11);

      let rgb;
      if (h < -0.18) {
        const depth = -h;
        if (depth < 0.48) {
          rgb = mixRGB(colFoam, colSeineShallow, smoothstep(0.18, 0.48, depth));
        } else if (depth < 1.35) {
          rgb = mixRGB(colSeineShallow, colSeineMid, smoothstep(0.48, 1.35, depth));
        } else {
          rgb = mixRGB(colSeineMid, colSeineDeep, smoothstep(1.35, 2.45, depth));
        }
        // Flowing river current brushstrokes along east-west Seine axis
        const stream = Math.sin(wx * 0.32 + Math.sin(wz * 0.45) * 1.4) * Math.cos(wz * 0.62);
        const ripple = stream * (depth < 1.0 ? 7.5 : 4.2);
        rgb = [
          rgb[0] + ripple + grain * 0.55,
          rgb[1] + ripple + grain * 0.55,
          rgb[2] + ripple * 1.2 + grain * 0.55
        ];
      } else {
        // Warm sunlit Parisian cobblestone island & Left Bank base
        rgb = mixRGB(colStoneBase, colPromenade, 0.25 + washNoise * 0.15);

        // Golden Parvis Notre-Dame square (x in [-24..24], z in [9..44])
        const parvisX = 1.0 - smoothstep(19.0, 24.5, Math.abs(wx));
        const parvisZ = smoothstep(8.2, 10.5, wz) * (1.0 - smoothstep(42.0, 45.2, wz));
        const parvisW = parvisX * parvisZ;
        if (parvisW > 0.001) {
          rgb = mixRGB(rgb, colParvisGold, parvisW * 0.92);
        }

        // Lush Parisian riverside lawns (Square Jean-XXIII east/west/north gardens around Cathedral)
        const cathedralFootprint =
          (Math.abs(wx) < 16.5 && wz > -49.5 && wz < 10.5) ||
          (Math.abs(wx) < 23.5 && wz > -28.0 && wz < -12.0);
        if (!cathedralFootprint) {
          const eastLawn = smoothstep(20.5, 24.0, wx) * (1.0 - smoothstep(48.0, 52.5, wx)) * smoothstep(-48, -42, wz) * (1.0 - smoothstep(24, 30, wz));
          const westLawn = smoothstep(-50.5, -46.5, wx) * (1.0 - smoothstep(-23.0, -20.0, wx)) * smoothstep(-48, -42, wz) * (1.0 - smoothstep(24, 30, wz));
          const apseLawn = (1.0 - smoothstep(22, 28, Math.abs(wx))) * smoothstep(-62, -57, wz) * (1.0 - smoothstep(-48.5, -45.5, wz));
          const leftBankLawn = smoothstep(75.5, 78.0, wz) * (1.0 - smoothstep(82.0, 84.5, wz)) * smoothstep(8.0, 12.0, Math.abs(wx));
          const lawnW = Math.min(1.0, Math.max(eastLawn, westLawn, apseLawn, leftBankLawn));
          if (lawnW > 0.001) {
            const lawnCol = mixRGB(colLawnLow, colLawnHigh, 0.5 + washNoise * 0.5);
            rgb = mixRGB(rgb, lawnCol, lawnW * 0.88);
          }
        }

        // Soft cream limestone rim right above the Seine embankments
        if (h < 0.05 && (wz > 42 || Math.abs(wx) > 54 || wz < -64)) {
          rgb = mixRGB(rgb, [246, 240, 224], 0.55);
        }

        // Subtle subtle warm northwest Parisian morning gradient across Île de la Cité
        const sunGrad = Math.max(-0.07, Math.min(0.08, (-wx * 0.0008 - wz * 0.0007)));
        const mult = 1.0 + sunGrad;
        rgb = [
          rgb[0] * mult + grain,
          rgb[1] * mult + grain,
          rgb[2] * mult + grain
        ];
      }

      const idx = (py * size + px) * 4;
      data[idx] = Math.max(0, Math.min(255, rgb[0]));
      data[idx + 1] = Math.max(0, Math.min(255, rgb[1]));
      data[idx + 2] = Math.max(0, Math.min(255, rgb[2]));
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  // 2. Crisp carved limestone Seine quay embankment borders & cobblestone street lines
  ctx.save();
  ctx.strokeStyle = 'rgba(136, 118, 92, 0.72)';
  ctx.lineWidth = 2.6;
  const qNorthL = wp(-57.5, 45.8);
  const qNorthR = wp(57.5, 45.8);
  const qSouthL = wp(-80, 73.2);
  const qSouthR = wp(80, 73.2);
  ctx.beginPath();
  ctx.moveTo(qNorthL.x, qNorthL.y);
  ctx.lineTo(qNorthR.x, qNorthR.y);
  ctx.moveTo(qSouthL.x, qSouthL.y);
  ctx.lineTo(qSouthR.x, qSouthR.y);
  ctx.stroke();

  // Island quay perimeter hairline (west/north/east edges)
  ctx.strokeStyle = 'rgba(148, 130, 102, 0.56)';
  ctx.lineWidth = 2.0;
  const islandTL = wp(-57.5, -67.5);
  const islandTR = wp(57.5, -67.5);
  ctx.beginPath();
  ctx.moveTo(qNorthL.x, qNorthL.y);
  ctx.lineTo(islandTL.x, islandTL.y);
  ctx.lineTo(islandTR.x, islandTR.y);
  ctx.lineTo(qNorthR.x, qNorthR.y);
  ctx.stroke();

  // Soft golden gravel walkways encircling Notre-Dame
  ctx.strokeStyle = 'rgba(202, 180, 140, 0.65)';
  ctx.lineWidth = 4.2;
  ctx.strokeRect(
    wp(-24, -50).x,
    wp(-24, -50).y,
    48 * pxPerMeter,
    92 * pxPerMeter
  );

  // Subtle decorative Parvis paving grid lines
  ctx.strokeStyle = 'rgba(182, 158, 116, 0.34)';
  ctx.lineWidth = 0.9;
  for (let gx = -20; gx <= 20; gx += 4) {
    const a = wp(gx, 10.5);
    const b = wp(gx, 42);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  for (let gz = 12; gz <= 40; gz += 4) {
    const a = wp(-22, gz);
    const b = wp(22, gz);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  ctx.restore();

  // 3. Delicate Haussmann limestone & blue-slate mansard skyline blocks (Left Bank)
  const leftBankBlocks = [
    { x: -64, z: 85, w: 20, h: 11 },
    { x: -40, z: 86, w: 22, h: 10 },
    { x: -16, z: 86, w: 18, h: 10 },
    { x: 18, z: 86, w: 20, h: 10 },
    { x: 42, z: 86, w: 22, h: 10 },
    { x: 66, z: 85, w: 20, h: 11 }
  ];
  leftBankBlocks.forEach(b => {
    const p = wp(b.x, b.z);
    const rw = b.w * pxPerMeter;
    const rh = b.h * pxPerMeter;
    ctx.save();
    ctx.fillStyle = 'rgba(28, 36, 56, 0.16)';
    ctx.fillRect(p.x - rw / 2 + 2.5, p.y - rh / 2 + 2.5, rw, rh);
    ctx.fillStyle = '#536782';
    ctx.strokeStyle = '#efe5cf';
    ctx.lineWidth = 1.6;
    ctx.fillRect(p.x - rw / 2, p.y - rh / 2, rw, rh);
    ctx.strokeRect(p.x - rw / 2, p.y - rh / 2, rw, rh);
    // Warm sunlit mansard ridge highlight
    ctx.strokeStyle = 'rgba(232, 214, 178, 0.55)';
    ctx.lineWidth = 1.0;
    ctx.beginPath();
    ctx.moveTo(p.x - rw / 2 + 3, p.y);
    ctx.lineTo(p.x + rw / 2 - 3, p.y);
    ctx.stroke();
    ctx.restore();
  });

  // 4. Golden Point Zéro Star Medallion at (0, 24)
  const pzCenter = wp(0, 24);
  ctx.save();
  ctx.fillStyle = 'rgba(255, 232, 166, 0.42)';
  ctx.beginPath();
  ctx.arc(pzCenter.x, pzCenter.y, 4.4 * pxPerMeter, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#d4a64a';
  ctx.strokeStyle = '#fff3cd';
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  ctx.arc(pzCenter.x, pzCenter.y, 2.5 * pxPerMeter, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // 8-point compass rose star
  ctx.fillStyle = '#fff8e0';
  ctx.beginPath();
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    const rad = (i % 2 === 0 ? 2.15 : 0.72) * pxPerMeter;
    const sx = pzCenter.x + Math.cos(a) * rad;
    const sy = pzCenter.y + Math.sin(a) * rad;
    if (i === 0) ctx.moveTo(sx, sy);
    else ctx.lineTo(sx, sy);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // 5. Walkable 3-Arch Pont Stone Bridge (|x| <= 4.35, z = 44..76)
  ctx.save();
  const brTop = wp(-4.4, 44);
  const brW = 8.8 * pxPerMeter;
  const brH = 32.0 * pxPerMeter;
  // Soft shadow cast southeast across River Seine
  ctx.fillStyle = 'rgba(12, 42, 68, 0.30)';
  ctx.fillRect(brTop.x + 5, brTop.y + 3, brW, brH);

  // Cream Parisian bridge deck
  const deckGrad = ctx.createLinearGradient(brTop.x, brTop.y, brTop.x + brW, brTop.y);
  deckGrad.addColorStop(0, '#cfc0a2');
  deckGrad.addColorStop(0.22, '#efe3c6');
  deckGrad.addColorStop(0.78, '#ede0c2');
  deckGrad.addColorStop(1, '#c5b494');
  ctx.fillStyle = deckGrad;
  ctx.fillRect(brTop.x, brTop.y, brW, brH);

  // Carved stone parapets & 3-arch pier pilasters
  ctx.strokeStyle = '#7e6c52';
  ctx.lineWidth = 1.6;
  ctx.strokeRect(brTop.x, brTop.y, brW, brH);
  ctx.strokeStyle = 'rgba(126, 108, 82, 0.45)';
  ctx.lineWidth = 1.0;
  [54.5, 65.5].forEach(pz => {
    const pp = wp(0, pz);
    ctx.beginPath();
    ctx.moveTo(brTop.x - 2.2, pp.y);
    ctx.lineTo(brTop.x + brW + 2.2, pp.y);
    ctx.stroke();
  });
  // Warm golden bridge lamp globes
  [48, 54.5, 65.5, 72].forEach(lz => {
    [-4.3, 4.3].forEach(lx => {
      const lp = wp(lx, lz);
      ctx.fillStyle = '#ffe299';
      ctx.beginPath();
      ctx.arc(lp.x, lp.y, 1.9, 0, Math.PI * 2);
      ctx.fill();
    });
  });
  ctx.restore();

  // 6. Monumental Cruciform Notre-Dame de Paris Architectural Floorplan
  ctx.save();
  const drawCrossPath = (ox, oy) => {
    ctx.beginPath();
    // Main limestone plinth (nave + twin towers + apse)
    const pTL = wp(-13.8, -40.0);
    const pTR = wp(13.8, -40.0);
    const pBR = wp(13.8, 8.6);
    const pBL = wp(-13.8, 8.6);
    const tL1 = wp(-21.6, -26.2);
    const tL2 = wp(-21.6, -13.8);
    const tR1 = wp(21.6, -26.2);
    const tR2 = wp(21.6, -13.8);
    const apseC = wp(0, -39.5);
    ctx.moveTo(pBL.x + ox, pBL.y + oy);
    ctx.lineTo(pBR.x + ox, pBR.y + oy);
    ctx.lineTo(wp(13.8, -13.8).x + ox, wp(13.8, -13.8).y + oy);
    ctx.lineTo(tR2.x + ox, tR2.y + oy);
    ctx.lineTo(tR1.x + ox, tR1.y + oy);
    ctx.lineTo(wp(13.8, -26.2).x + ox, wp(13.8, -26.2).y + oy);
    ctx.lineTo(pTR.x + ox, pTR.y + oy);
    ctx.arc(apseC.x + ox, apseC.y + oy, 13.8 * pxPerMeter, 0, Math.PI, true);
    ctx.lineTo(pTL.x + ox, pTL.y + oy);
    ctx.lineTo(wp(-13.8, -26.2).x + ox, wp(-13.8, -26.2).y + oy);
    ctx.lineTo(tL1.x + ox, tL1.y + oy);
    ctx.lineTo(tL2.x + ox, tL2.y + oy);
    ctx.lineTo(wp(-13.8, -13.8).x + ox, wp(-13.8, -13.8).y + oy);
    ctx.closePath();
  };

  // Directional soft shadow under Cathedral massif
  drawCrossPath(5.5, 6.0);
  ctx.fillStyle = 'rgba(26, 30, 48, 0.24)';
  ctx.fill();

  // Wide West Facade entry steps
  const stepTL = wp(-13.8, 8.6);
  ctx.fillStyle = '#ddd0b6';
  ctx.strokeStyle = 'rgba(130, 114, 92, 0.65)';
  ctx.lineWidth = 1.0;
  ctx.fillRect(stepTL.x, stepTL.y, 27.6 * pxPerMeter, 2.3 * pxPerMeter);
  ctx.strokeRect(stepTL.x, stepTL.y, 27.6 * pxPerMeter, 2.3 * pxPerMeter);

  // Raised cream limestone plinth deck
  drawCrossPath(0, 0);
  ctx.fillStyle = '#ece2cc';
  ctx.fill();
  ctx.strokeStyle = '#9a876a';
  ctx.lineWidth = 1.6;
  ctx.stroke();

  // 5 pairs of architectural Flying Buttresses protruding along nave & choir
  const buttressZs = [2, -6, -14, -26, -34];
  buttressZs.forEach(bz => {
    [-1, 1].forEach(side => {
      const a = wp(side * 12.8, bz);
      const b = wp(side * 19.6, bz);
      ctx.strokeStyle = '#998468';
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();

      ctx.fillStyle = '#f6eedc';
      ctx.strokeStyle = '#7d6b52';
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.arc(b.x, b.y, 1.55 * pxPerMeter, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    });
  });

  // Radiating apse flying buttresses (chevet)
  [-2.35, -1.9, -1.57, -1.24, -0.79].forEach(ang => {
    const pIn = wp(Math.cos(ang) * 12.6, -38.5 + Math.sin(ang) * 12.6);
    const pOut = wp(Math.cos(ang) * 18.2, -38.5 + Math.sin(ang) * 18.2);
    ctx.strokeStyle = '#998468';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(pIn.x, pIn.y);
    ctx.lineTo(pOut.x, pOut.y);
    ctx.stroke();
    ctx.fillStyle = '#f6eedc';
    ctx.beginPath();
    ctx.arc(pOut.x, pOut.y, 1.2 * pxPerMeter, 0, Math.PI * 2);
    ctx.fill();
  });

  // Blue-slate Gothic Cruciform Roof (Nave + Transepts + Apse Chevet)
  const naveRoofTL = wp(-9.8, -38.5);
  ctx.fillStyle = '#405672';
  ctx.strokeStyle = '#e7d7b3';
  ctx.lineWidth = 1.2;
  ctx.fillRect(naveRoofTL.x, naveRoofTL.y, 19.6 * pxPerMeter, 44.5 * pxPerMeter);
  ctx.strokeRect(naveRoofTL.x, naveRoofTL.y, 19.6 * pxPerMeter, 44.5 * pxPerMeter);

  const tranRoofTL = wp(-20.4, -24.8);
  ctx.fillStyle = '#48607e';
  ctx.fillRect(tranRoofTL.x, tranRoofTL.y, 40.8 * pxPerMeter, 9.6 * pxPerMeter);
  ctx.strokeRect(tranRoofTL.x, tranRoofTL.y, 40.8 * pxPerMeter, 9.6 * pxPerMeter);

  // Polygonal Apse blue-slate roof cap
  const apseRoofC = wp(0, -38.5);
  ctx.fillStyle = '#3b516c';
  ctx.beginPath();
  ctx.arc(apseRoofC.x, apseRoofC.y, 9.8 * pxPerMeter, Math.PI, 0, false);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Warm sunlit pitched roof ridge lines & intersecting ogive vault ribs
  ctx.strokeStyle = '#f4dfa4';
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.moveTo(wp(0, 6.0).x, wp(0, 6.0).y);
  ctx.lineTo(wp(0, -47.5).x, wp(0, -47.5).y);
  ctx.moveTo(wp(-20.2, -20.0).x, wp(-20.2, -20.0).y);
  ctx.lineTo(wp(20.2, -20.0).x, wp(20.2, -20.0).y);
  ctx.stroke();

  // Subtle ribbed vault X-bays inside Nave roof
  ctx.strokeStyle = 'rgba(244, 223, 164, 0.34)';
  ctx.lineWidth = 0.9;
  [2, -6, -14, -28, -36].forEach(bz => {
    const a = wp(-9.4, bz);
    const b = wp(9.4, bz - 6.8);
    const c = wp(9.4, bz);
    const d = wp(-9.4, bz - 6.8);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.moveTo(c.x, c.y);
    ctx.lineTo(d.x, d.y);
    ctx.stroke();
  });

  // Twin Gothic Belfry Towers (West Facade x = +-9, z = +5..+9)
  [-9.0, 9.0].forEach(tx => {
    const tw = 8.4 * pxPerMeter;
    const th = 7.4 * pxPerMeter;
    const tc = wp(tx, 6.2);
    ctx.fillStyle = 'rgba(20, 24, 38, 0.25)';
    ctx.fillRect(tc.x - tw / 2 + 2.2, tc.y - th / 2 + 2.2, tw, th);
    ctx.fillStyle = '#f2e6cc';
    ctx.strokeStyle = '#8b775a';
    ctx.lineWidth = 1.4;
    ctx.fillRect(tc.x - tw / 2, tc.y - th / 2, tw, th);
    ctx.strokeRect(tc.x - tw / 2, tc.y - th / 2, tw, th);

    // Recessed slate belfry inner deck & 4 corner pinnacles
    ctx.fillStyle = '#60748d';
    ctx.fillRect(tc.x - tw * 0.28, tc.y - th * 0.28, tw * 0.56, th * 0.56);
    ctx.fillStyle = '#fff4d8';
    [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([sx, sy]) => {
      ctx.beginPath();
      ctx.arc(tc.x + sx * tw * 0.42, tc.y + sy * th * 0.42, 1.8, 0, Math.PI * 2);
      ctx.fill();
    });
  });

  // Central Rose Window jewel accents (West Facade, North & South Transepts)
  [
    { x: 0, z: 8.2, col: '#c084fc' },
    { x: -20.8, z: -20, col: '#60a5fa' },
    { x: 20.8, z: -20, col: '#fb7185' }
  ].forEach(rw => {
    const rp = wp(rw.x, rw.z);
    const rg = ctx.createRadialGradient(rp.x, rp.y, 1, rp.x, rp.y, 5.2);
    rg.addColorStop(0, '#fff7dc');
    rg.addColorStop(0.5, rw.col);
    rg.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = rg;
    ctx.beginPath();
    ctx.arc(rp.x, rp.y, 5.2, 0, Math.PI * 2);
    ctx.fill();
  });

  // Gilded Crossing Spire (La Flèche) starburst at (0, -20)
  const spC = wp(0, -20);
  const spireHalo = ctx.createRadialGradient(spC.x, spC.y, 1, spC.x, spC.y, 11 * pxPerMeter);
  spireHalo.addColorStop(0, 'rgba(255, 224, 130, 0.72)');
  spireHalo.addColorStop(1, 'rgba(255, 224, 130, 0)');
  ctx.fillStyle = spireHalo;
  ctx.beginPath();
  ctx.arc(spC.x, spC.y, 11 * pxPerMeter, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#fde68a';
  ctx.strokeStyle = '#78350f';
  ctx.lineWidth = 1.0;
  ctx.beginPath();
  ctx.arc(spC.x, spC.y, 2.2 * pxPerMeter, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();

  // 7. Watercolor Parisian Sycamore Trees along quays, lawns & Left Bank
  PARIS_TREE_SPOTS.forEach(([tx, tz], idx) => {
    const tp = wp(tx, tz);
    const r = (2.8 + (idx % 3) * 0.55) * pxPerMeter;
    ctx.save();
    ctx.fillStyle = 'rgba(24, 42, 34, 0.16)';
    ctx.beginPath();
    ctx.arc(tp.x + 1.4, tp.y + 1.8, r, 0, Math.PI * 2);
    ctx.fill();

    const grad = ctx.createRadialGradient(tp.x - r * 0.25, tp.y - r * 0.25, r * 0.1, tp.x, tp.y, r);
    const isGolden = idx % 4 === 0;
    grad.addColorStop(0, isGolden ? 'rgba(218, 232, 152, 0.90)' : 'rgba(166, 218, 154, 0.90)');
    grad.addColorStop(0.58, isGolden ? 'rgba(154, 194, 112, 0.80)' : 'rgba(104, 168, 114, 0.80)');
    grad.addColorStop(1, 'rgba(72, 128, 86, 0.28)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(tp.x, tp.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  });

  // 8. Architectural Cartography Graticule & Soft Parisian Vignette
  ctx.save();
  ctx.strokeStyle = 'rgba(255, 246, 224, 0.12)';
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 6]);
  ctx.beginPath();
  ctx.arc(wp(0, 0).x, wp(0, 0).y, 58 * pxPerMeter, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  const vig = ctx.createRadialGradient(size * 0.5, size * 0.5, size * 0.36, size * 0.5, size * 0.5, size * 0.69);
  vig.addColorStop(0, 'rgba(18, 26, 46, 0)');
  vig.addColorStop(1, 'rgba(18, 26, 46, 0.30)');
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, size, size);
  ctx.restore();

  return canvas;
}

export function getIslandMapCanvas(mapId = getActiveMapId()) {
  const key = mapId === 'notre_dame' ? 'notre_dame' : 'sakura_town';
  if (cachedMapCanvases[key]) return cachedMapCanvases[key];
  const cv = key === 'notre_dame' ? drawNotreDameMapCanvas() : drawSakuraTownMapCanvas();
  cachedMapCanvases[key] = cv;
  return cv;
}

// Render real-terrain scrolling circular minimap with camera-FOV vision cone
export function renderRealMinimap(
  miniCtx,
  miniCanvas,
  playerGroup,
  player,
  camYaw,
  unlockedWaypoints,
  chestObjects,
  enemies,
  mapId = getActiveMapId()
) {
  const activeKey = mapId === 'notre_dame' ? 'notre_dame' : 'sakura_town';
  const bounds = getMapBounds(activeKey);
  const waypoints = getActiveWaypoints(activeKey);

  const w = miniCanvas.width;
  const h = miniCanvas.height;
  const cx = w * 0.5;
  const cy = h * 0.5;
  const radius = Math.min(cx, cy);

  const mapCanvas = getIslandMapCanvas(activeKey);
  const px = playerGroup.position.x;
  const pz = playerGroup.position.z;

  // Slightly closer zoom on Notre-Dame so towers, Parvis, flying buttresses & Seine bridge stay crisp
  const viewHalfMeters = activeKey === 'notre_dame' ? 46 : 56;
  const pxPerMeterMap = bounds.size / bounds.span;
  const miniPxPerMeter = radius / viewHalfMeters;

  miniCtx.clearRect(0, 0, w, h);
  miniCtx.save();

  miniCtx.beginPath();
  miniCtx.arc(cx, cy, radius, 0, Math.PI * 2);
  miniCtx.clip();

  // Water backdrop for out-of-bounds edges
  miniCtx.fillStyle = activeKey === 'notre_dame' ? '#1e658e' : '#1d5686';
  miniCtx.fillRect(0, 0, w, h);

  const playerMap = worldToMapPx(px, pz, bounds.size, activeKey);
  const srcHalf = viewHalfMeters * pxPerMeterMap;
  miniCtx.drawImage(
    mapCanvas,
    playerMap.x - srcHalf,
    playerMap.y - srcHalf,
    srcHalf * 2,
    srcHalf * 2,
    0,
    0,
    w,
    h
  );

  // Soft translucent white Camera-FOV Vision Cone
  miniCtx.save();
  miniCtx.translate(cx, cy);
  miniCtx.rotate(-camYaw);
  const coneRadius = radius * 0.72;
  const coneSpread = 0.50;
  const coneGrad = miniCtx.createRadialGradient(0, 0, 2, 0, 0, coneRadius);
  coneGrad.addColorStop(0, 'rgba(255, 255, 255, 0.34)');
  coneGrad.addColorStop(0.55, 'rgba(220, 240, 255, 0.16)');
  coneGrad.addColorStop(1, 'rgba(220, 240, 255, 0.0)');
  miniCtx.fillStyle = coneGrad;
  miniCtx.beginPath();
  miniCtx.moveTo(0, 0);
  miniCtx.arc(0, 0, coneRadius, -Math.PI / 2 - coneSpread, -Math.PI / 2 + coneSpread);
  miniCtx.closePath();
  miniCtx.fill();
  miniCtx.restore();

  const maxDrawR = radius - 8;

  // Waypoint crystal diamonds
  waypoints.forEach(wpItem => {
    const dx = (wpItem.x - px) * miniPxPerMeter;
    const dz = (wpItem.z - pz) * miniPxPerMeter;
    if (Math.hypot(dx, dz) < maxDrawR) {
      const unlocked = unlockedWaypoints.includes(wpItem.id);
      miniCtx.save();
      miniCtx.translate(cx + dx, cy + dz);
      miniCtx.fillStyle = unlocked ? '#56d2ff' : 'rgba(180, 194, 214, 0.85)';
      miniCtx.strokeStyle = 'rgba(16, 26, 48, 0.85)';
      miniCtx.lineWidth = 1.6;
      miniCtx.beginPath();
      miniCtx.moveTo(0, -6.5);
      miniCtx.lineTo(5, 0);
      miniCtx.lineTo(0, 6.5);
      miniCtx.lineTo(-5, 0);
      miniCtx.closePath();
      miniCtx.fill();
      miniCtx.stroke();
      miniCtx.restore();
    }
  });

  // Unopened chests (delicate champagne-gold diamonds)
  chestObjects.forEach(ch => {
    if (ch.opened) return;
    const dx = (ch.def.x - px) * miniPxPerMeter;
    const dz = (ch.def.z - pz) * miniPxPerMeter;
    if (Math.hypot(dx, dz) < maxDrawR) {
      miniCtx.save();
      miniCtx.translate(cx + dx, cy + dz);
      miniCtx.rotate(Math.PI / 4);
      miniCtx.fillStyle = '#f8df8c';
      miniCtx.strokeStyle = 'rgba(24, 22, 36, 0.72)';
      miniCtx.lineWidth = 1.2;
      miniCtx.fillRect(-3.2, -3.2, 6.4, 6.4);
      miniCtx.strokeRect(-3.2, -3.2, 6.4, 6.4);
      miniCtx.restore();
    }
  });

  // Active enemies & Boss
  enemies.forEach(en => {
    if (!en.alive) return;
    const dx = (en.group.position.x - px) * miniPxPerMeter;
    const dz = (en.group.position.z - pz) * miniPxPerMeter;
    if (Math.hypot(dx, dz) < maxDrawR) {
      miniCtx.save();
      miniCtx.fillStyle = en.isBoss ? '#fb4f6e' : '#ff8ca8';
      miniCtx.strokeStyle = 'rgba(20, 16, 32, 0.8)';
      miniCtx.lineWidth = 1.5;
      miniCtx.beginPath();
      miniCtx.arc(cx + dx, cy + dz, en.isBoss ? 6.2 : 3.8, 0, Math.PI * 2);
      miniCtx.fill();
      miniCtx.stroke();
      miniCtx.restore();
    }
  });

  // Crisp Sakura-Pearl Player Arrow (player.yaw = Math.PI faces North/-Z -> up)
  miniCtx.save();
  miniCtx.translate(cx, cy);
  miniCtx.rotate(Math.PI - player.yaw);
  miniCtx.shadowColor = 'rgba(18, 22, 42, 0.65)';
  miniCtx.shadowBlur = 4;
  miniCtx.fillStyle = '#fff5fa';
  miniCtx.strokeStyle = activeKey === 'notre_dame' ? '#f4d58d' : '#ff6aa8';
  miniCtx.lineWidth = 2.0;
  miniCtx.beginPath();
  miniCtx.moveTo(0, -9.5);
  miniCtx.lineTo(7.2, 7.2);
  miniCtx.lineTo(0, 3.6);
  miniCtx.lineTo(-7.2, 7.2);
  miniCtx.closePath();
  miniCtx.fill();
  miniCtx.stroke();
  miniCtx.restore();

  // Subtle inner rim vignette for crystal lens polish
  const rimGrad = miniCtx.createRadialGradient(cx, cy, radius * 0.78, cx, cy, radius);
  rimGrad.addColorStop(0, 'rgba(15, 23, 44, 0)');
  rimGrad.addColorStop(1, 'rgba(15, 23, 44, 0.36)');
  miniCtx.fillStyle = rimGrad;
  miniCtx.fillRect(0, 0, w, h);

  miniCtx.restore();
}
