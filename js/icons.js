// Unified crisp geometric inline SVG icon library (1.5px stroke, Starlight x Japanese coastal aesthetic)
// Replaces all system emojis across HUD, menus, skills, map, and modals.

const ICON_PATHS = {
  // Currencies & Exploration
  star: '<path d="M12 2.5l2.15 6.35L20.5 11l-6.35 2.15L12 19.5l-2.15-6.35L3.5 11l6.35-2.15L12 2.5z"/><circle cx="18.5" cy="5.5" r="1" fill="currentColor" stroke="none"/>',
  coin: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.2l1.3 3.5 3.5 1.3-3.5 1.3L12 16.8l-1.3-3.5-3.5-1.3 3.5-1.3z"/>',
  chest: '<path d="M3.5 9.5A2.5 2.5 0 016 7h12a2.5 2.5 0 012.5 2.5V18a2 2 0 01-2 2h-13a2 2 0 01-2-2V9.5z"/><path d="M3.5 12h17"/><path d="M10 12v2.2a2 2 0 004 0V12"/><path d="M8 7V5.8A1.8 1.8 0 019.8 4h4.4A1.8 1.8 0 0116 5.8V7"/>',
  compass: '<circle cx="12" cy="12" r="9"/><polygon points="15.8,8.2 13.4,13.4 8.2,15.8 10.6,10.6"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/>',
  waypoint: '<path d="M12 2.5L17.5 11 12 21.5 6.5 11 12 2.5z"/><circle cx="12" cy="11" r="2"/>',
  mapPin: '<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 1113 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.2"/>',

  // Resonance Forms & Elements
  sakura: '<path d="M12 3.2c1.8 2.2 1.8 5.2 0 7.2-1.8-2-1.8-5 0-7.2z"/><path d="M20.4 9.3c-1.5 2.4-4.4 3.3-6.9 2.2 1.3-2.3 4.2-3.3 6.9-2.2z"/><path d="M17.2 19.2c-2.7-.7-4.5-3.1-4.2-5.9 2.6.6 4.4 3.1 4.2 5.9z"/><path d="M6.8 19.2c-.2-2.8 1.6-5.3 4.2-5.9.3 2.8-1.5 5.2-4.2 5.9z"/><path d="M3.6 9.3c2.7-1.1 5.6-.1 6.9 2.2-2.5 1.1-5.4.2-6.9-2.2z"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/>',
  wave: '<path d="M2.5 10.5c2.2-2.6 4.8-2.6 7 0s4.8 2.6 7 0c1.4-1.6 3.1-2.2 5-1.5"/><path d="M2.5 15.5c2.2-2.6 4.8-2.6 7 0s4.8 2.6 7 0c1.4-1.6 3.1-2.2 5-1.5"/><circle cx="12" cy="6.2" r="1.3"/>',
  flame: '<path d="M12 2.8c2.6 3.4 5.8 6.4 5.8 10.4a5.8 5.8 0 11-11.6 0c0-2.5 1.3-4.8 2.8-6.6.3 1.4 1.1 2.4 2.1 2.8-.2-2.4.2-4.6.9-6.6z"/><path d="M12 19a2.5 2.5 0 01-2.5-2.5c0-1.5 1.1-2.6 2.5-3.9 1.4 1.3 2.5 2.4 2.5 3.9A2.5 2.5 0 0112 19z"/>',
  bolt: '<path d="M13.6 2.8L5.8 13h5.4l-1.2 8.2L18.4 11h-5.4l.6-8.2z"/>',
  resonance: '<circle cx="12" cy="12" r="7.5"/><ellipse cx="12" cy="12" rx="9.8" ry="3.8" transform="rotate(-28 12 12)"/><path d="M12 7.2l1.2 3.6L16.8 12l-3.6 1.2L12 16.8l-1.2-3.6L7.2 12l3.6-1.2z"/>',

  // World Landmarks
  torii: '<path d="M3.5 6.2c4.8 1.5 12.2 1.5 17 0"/><path d="M5 10.2h14"/><path d="M7.8 7.6v12.4"/><path d="M16.2 7.6v12.4"/><path d="M12 7.6v2.6"/>',
  windmill: '<path d="M12 12L4.8 4.8l2.4-1.4L12 10"/><path d="M12 12l7.2-7.2 1.4 2.4L14 12"/><path d="M12 12l7.2 7.2-2.4 1.4L12 14"/><path d="M12 12l-7.2 7.2-1.4-2.4L10 12"/><circle cx="12" cy="12" r="1.8"/>',
  lighthouse: '<path d="M9.5 20.5l1-11.5h3l1 11.5"/><path d="M7.5 20.5h9"/><path d="M9.6 9h4.8l-.8-3.8h-3.2z"/><path d="M12 3.2v2"/><path d="M16.5 7.2l3.8-1.4"/><path d="M7.5 7.2L3.7 5.8"/>',

  // Time & Atmosphere
  sun: '<circle cx="12" cy="12" r="4.2"/><path d="M12 2.8v2.2M12 19v2.2M4.8 4.8l1.6 1.6M17.6 17.6l1.6 1.6M2.8 12h2.2M19 12h2.2M4.8 19.2l1.6-1.6M17.6 6.4l1.6-1.6"/>',
  sunset: '<path d="M3 16.8h18"/><path d="M7 20h10"/><path d="M7.5 16.8a4.5 4.5 0 019 0"/><path d="M12 5.2v2.4M6.2 8.2l1.7 1.7M17.8 8.2l-1.7 1.7"/>',
  moon: '<path d="M19.5 14.5A7.5 7.5 0 019.5 4.5a7.8 7.8 0 1010 10z"/><path d="M17.5 5l.6 1.7 1.7.6-1.7.6-.6 1.7-.6-1.7-1.7-.6 1.7-.6z"/>',

  // Audio, Camera & View Controls
  volumeOn: '<path d="M4.5 9.5h3.5l4.8-4v13l-4.8-4H4.5z"/><path d="M16.2 8.8a4.5 4.5 0 010 6.4"/><path d="M18.8 6.4a8 8 0 010 11.2"/>',
  volumeOff: '<path d="M4.5 9.5h3.5l4.8-4v13l-4.8-4H4.5z"/><path d="M16.5 9.5l4.5 5M21 9.5l-4.5 5"/>',
  camera: '<path d="M4 8.5A2.2 2.2 0 016.2 6.3h2.1l1.4-2h4.6l1.4 2h2.1A2.2 2.2 0 0120 8.5v9a2.2 2.2 0 01-2.2 2.2H6.2A2.2 2.2 0 014 17.5z"/><circle cx="12" cy="12.8" r="3.4"/>',
  portrait: '<path d="M4.5 8V6a1.5 1.5 0 011.5-1.5h2M16 4.5h2A1.5 1.5 0 0119.5 6v2M19.5 16v2a1.5 1.5 0 01-1.5 1.5h-2M8 19.5H6A1.5 1.5 0 014.5 18v-2"/><circle cx="12" cy="10.2" r="2.4"/><path d="M8.4 16.5c.7-2 2.1-3 3.6-3s2.9 1 3.6 3"/>',
  crosshair: '<circle cx="12" cy="12" r="6.5"/><path d="M12 2.8v3.2M12 18v3.2M2.8 12h3.2M18 12h3.2"/><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none"/>',
  orbit: '<ellipse cx="12" cy="12" rx="9" ry="4.4" transform="rotate(-20 12 12)"/><circle cx="12" cy="12" r="2.4"/><path d="M18.8 7.5l1.6 2.1-2.5.4"/>',

  // Menus & Utility
  gacha: '<path d="M15.8 3.2l1.3 3.6 3.6 1.3-3.6 1.3-1.3 3.6-1.3-3.6-3.6-1.3 3.6-1.3z"/><path d="M12.5 11.5L4 20"/><path d="M8.5 11.5L4 16"/><path d="M12.5 15.5L8 20"/>',
  more: '<circle cx="6.2" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="17.8" cy="12" r="1.5" fill="currentColor" stroke="none"/><rect x="2.5" y="6.5" width="19" height="11" rx="5.5"/>',
  menuGrid: '<path d="M4.5 7h15M4.5 12h15M4.5 17h10"/>',
  account: '<circle cx="12" cy="8.5" r="3.6"/><path d="M5.2 19.5c.9-3.6 3.4-5.4 6.8-5.4s5.9 1.8 6.8 5.4"/>',
  cube: '<path d="M12 3l7.5 4.2v9.6L12 21l-7.5-4.2V7.2z"/><path d="M12 12l7.5-4.8M12 12L4.5 7.2M12 12v9"/>',
  book: '<path d="M4.5 5.5h5.2a2.8 2.8 0 012.3 1.2 2.8 2.8 0 012.3-1.2h5.2v13.2h-5.2a2.5 2.5 0 00-2.3 1.1 2.5 2.5 0 00-2.3-1.1H4.5z"/><path d="M12 6.8v12.8"/>',
  keyboard: '<rect x="3" y="6.2" width="18" height="11.6" rx="2.4"/><path d="M6.8 10h1.4M10.8 10h2.4M15.8 10h1.4M7.2 14h9.6"/>',
  chevronDown: '<path d="M6.5 9.5L12 15l5.5-5.5"/>',
  chevronUp: '<path d="M6.5 14.5L12 9l5.5 5.5"/>',
  close: '<path d="M6.2 6.2l11.6 11.6M17.8 6.2L6.2 17.8"/>',
  lock: '<rect x="5.5" y="10.8" width="13" height="9.2" rx="2.2"/><path d="M8.5 10.8V8a3.5 3.5 0 017 0v2.8"/>',
  check: '<path d="M5 12.6l4.6 4.6L19 7.5"/>',

  // Combat & Actions
  sword: '<path d="M18.8 4.2L9.2 13.8"/><path d="M14.5 4.2h4.3v4.3"/><path d="M7.2 11.8l5 5"/><path d="M5.2 18.8l3.5-3.5"/>',
  dash: '<path d="M4 8.5h11.5a3 3 0 100-6"/><path d="M3 13.5h15a2.6 2.6 0 110 5.2"/><path d="M6 18.2h6.5"/>',
  wing: '<path d="M4 18.5C5.2 11 10.2 6 19.5 4.8c-.8 5.2-4.2 9.4-10.2 11.2"/><path d="M7.5 15.8c3.6-.3 6.8-2 9.2-4.8"/><path d="M4 18.5l4.2-1.4"/>',
  boss: '<path d="M4.5 17.5L3.5 7.5l4.5 3.2L12 4.5l4 6.2 4.5-3.2-1 10z"/><path d="M6 20h12"/>',

  // Modal Actions
  key: '<circle cx="8.2" cy="14.2" r="3.6"/><path d="M11 11.5l8.2-8.2M16.5 6l2.5 2.5M14 8.5l2 2"/>',
  save: '<path d="M5 4.5h11.5l3 3V19a1.5 1.5 0 01-1.5 1.5H5A1.5 1.5 0 013.5 19V6A1.5 1.5 0 015 4.5z"/><path d="M7.5 4.5v5h8v-5"/><rect x="7.5" y="13.2" width="9" height="7.3"/>',
  copy: '<rect x="8.5" y="8.5" width="11" height="11.5" rx="2"/><path d="M15.5 8.5V6a2 2 0 00-2-2H6a2 2 0 00-2 2v8a2 2 0 002 2h2.5"/>',
  download: '<path d="M12 4v11.2"/><path d="M7.5 11.2L12 15.8l4.5-4.6"/><path d="M4.5 19.5h15"/>',
  upload: '<path d="M12 15.8V4.5"/><path d="M7.5 8.8L12 4.2l4.5 4.6"/><path d="M4.5 19.5h15"/>',
  flip: '<path d="M17.5 7.5A7 7 0 005.5 10"/><path d="M17.5 4v3.5H14"/><path d="M6.5 16.5A7 7 0 0018.5 14"/><path d="M6.5 20v-3.5H10"/>',
  reset: '<path d="M4.5 12a7.5 7.5 0 112.4 5.5"/><path d="M4.5 6.8V12h5.2"/>',
  play: '<polygon points="7.5,5.2 18.8,12 7.5,18.8" fill="currentColor" stroke="none"/>',
  heal: '<path d="M12 4.5v15M4.5 12h15"/><circle cx="12" cy="12" r="9"/>',
  trash: '<path d="M4.5 7h15"/><path d="M9 7V5a1.2 1.2 0 011.2-1.2h3.6A1.2 1.2 0 0115 5v2"/><path d="M6.8 7l.8 12.2A1.6 1.6 0 009.2 20.6h5.6a1.6 1.6 0 001.6-1.4L17.2 7"/>',
  shutter: '<circle cx="12" cy="12" r="8.8"/><circle cx="12" cy="12" r="3.4"/><path d="M12 3.2l2.6 5.6M20.2 8.8l-5.8 1.2M18.2 18.4l-4.2-4.4M9.4 20.4l1.4-6M3.8 15.2l5.6-1.4M5.8 5.6l4.4 4.4"/>',
  sparkle: '<path d="M12 3l1.6 5.2L19 9.8l-5.4 1.6L12 16.8l-1.6-5.4L5 9.8l5.4-1.6z"/><path d="M18.5 15l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z"/>',
  settings: '<circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 01-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09a1.65 1.65 0 00-1-1.51 1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09a1.65 1.65 0 001.51-1 1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 012.83-2.83l.06.06a1.65 1.65 0 001.82.33H9a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 2.83l-.06.06a1.65 1.65 0 00-.33 1.82V9c0 .66.39 1.26 1 1.51H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z"/>',
  sliders: '<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2" fill="currentColor"/><circle cx="15" cy="12" r="2" fill="currentColor"/><circle cx="11" cy="18" r="2" fill="currentColor"/>',
  cathedral: '<path d="M4 21V9.5L6.5 4L9 9.5V21"/><path d="M15 21V9.5L17.5 4L20 9.5V21"/><path d="M9 12.5h6V21H9z"/><circle cx="12" cy="15.8" r="1.8"/><path d="M3 21h18"/>',
  rewind: '<path d="M4 12a8 8 0 102.6-5.9L4 8.5"/><path d="M4 4v4.5h4.5"/><path d="M12 8.8l.9 2.3 2.3.9-2.3.9-.9 2.3-.9-2.3-2.3-.9 2.3-.9z" fill="currentColor" stroke="none"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3.2 9h17.6M3.2 15h17.6"/><ellipse cx="12" cy="12" rx="4.2" ry="9"/>'
};

export function svgIcon(name, className = 'ui-ico') {
  const path = ICON_PATHS[name] || ICON_PATHS.star;
  return `<svg class="${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
}
