// Stage 5 UI Controller:
// - Unified geometric inline SVG icons (zero system emojis)
// - Real-terrain scrolling minimap & hand-painted watercolor island map modal with sidebar teleport list
// - Collapsible top-right More menu & default-collapsed bottom-left Controls Hint (H)
// - Immersive HUD-free Photo Mode (P) with time-of-day switcher & one-click PNG export
// - Crisp focus management (blur on modal/popover close & mouse clicks)

import {
  ACTIVE_ACC_KEY,
  CHARACTER_DEFS,
  CHEST_DEFS,
  NOTRE_DAME_CHESTS,
  TIME_THEMES,
  getActiveChests,
  getActiveEnemySpawns,
  getActiveMapDef,
  getActiveMapId,
  getActiveWaypoints,
  getWalkableFloorY,
  getZoneInfo
} from './config.js';
import {
  applySaveDataToState,
  buildSaveSnapshot,
  currentAccount,
  decodeSaveCode,
  encodeSaveCode,
  gameState,
  getCharStats,
  healWholeParty,
  readAccountsDB,
  resetGameState,
  saveProgress,
  setCurrentAccount,
  simpleHash,
  writeAccountsDB
} from './state.js';
import { AudioFX } from './audio.js';
import { svgIcon } from './icons.js';
import { BURST_BEAM_DUR, BURST_CHARGE_DUR } from './combat.js';
import {
  getIslandMapCanvas,
  getMapRegions,
  renderRealMinimap,
  worldToMapPct
} from './map-renderer.js';

const TOTAL_CHEST_COUNT = CHEST_DEFS.length + NOTRE_DAME_CHESTS.length;

const MAP_UI_COPY = {
  notre_dame: {
    docTitle: '巴黎圣母院 · 塞纳星穹圣殿 · 3D开放世界',
    eyebrowIcon: 'cathedral',
    eyebrow: 'CATHÉDRALE CÉLESTE · 塞纳星穹圣殿',
    headline: 'Notre-Dame',
    cnSubtitle: '巴黎圣母院',
    presence: 'PRESENCE IN THE NAVE · 巴黎圣母院中殿',
    ctaLabel: '踏入圣殿',
    sub: '步入塞纳河畔的曜石圣殿，在玫瑰花窗与星穹流光之下唤醒真物理坍塌世界。',
    mapTitle: '巴黎圣母院 · 手绘地图与传送锚点',
    summaryTitle: '圣殿探索概览',
    bossName: '圣穹石像巨像',
    healLabel: '返回圣母院前广场并满血恢复',
    healToast: '已返回圣母院前广场并恢复全形态生命值',
    welcomeToast: '欢迎来到巴黎圣母院 · 左键/E/Q 可轰碎圣殿触发真物理坍塌，按 R 复原'
  },
  sakura_town: {
    docTitle: '樱风海滨物语 · 二次元3D开放世界',
    eyebrowIcon: 'sparkle',
    eyebrow: 'SAKURA BREEZE SANCTUARY · 樱风海滨',
    headline: 'Sakura Breeze',
    cnSubtitle: '樱风海滨物语',
    presence: 'SAKURA BREEZE COAST · 樱风海滨小镇',
    ctaLabel: '踏入海滨',
    sub: '漫步樱花纷飞的治愈海滨小镇，随杰米妮在五大星穹共鸣形态间自由流转。',
    mapTitle: '樱风岛手绘地图与传送锚点',
    summaryTitle: '海岛探索概览',
    bossName: '绯月魔像',
    healLabel: '返回樱花广场并满血恢复',
    healToast: '已返回樱花广场并恢复全形态生命值',
    welcomeToast: '欢迎回到樱风海滨小镇 · 按 G 可使用星辉石进行星海祈愿'
  }
};

export function createUIController(ctx) {
  const floatingLayer = document.getElementById('floating-layer');
  const toastBox = document.getElementById('toast-box');
  const burstBanner = document.getElementById('burst-banner');
  const interactPrompt = document.getElementById('interact-prompt');
  const interactIcon = document.getElementById('interact-icon');
  const interactLabel = document.getElementById('interact-label');
  const combatModePill = document.getElementById('combat-mode-pill');
  const combatModeText = document.getElementById('combat-mode-text');
  const combatModeTrack = document.getElementById('combat-mode-track');
  const combatModeFill = document.getElementById('combat-mode-fill');
  const miniCanvas = document.getElementById('minimap-canvas');
  const miniCtx = miniCanvas.getContext('2d');

  const moreBtn = document.getElementById('btn-more-menu');
  const morePanel = document.getElementById('more-menu-panel');
  const settingsBgmName = document.getElementById('settings-bgm-name');
  const settingMuteToggle = document.getElementById('setting-mute-toggle');
  const settingBgmSlider = document.getElementById('setting-bgm-slider');
  const settingSfxSlider = document.getElementById('setting-sfx-slider');
  const settingBgmVal = document.getElementById('setting-bgm-val');
  const settingSfxVal = document.getElementById('setting-sfx-val');
  const settingCombatBgmToggle = document.getElementById('setting-combat-bgm-toggle');
  const settingFreelookToggle = document.getElementById('setting-freelook-toggle');
  const settingCamSensSlider = document.getElementById('setting-cam-sens-slider');
  const settingCamSensVal = document.getElementById('setting-cam-sens-val');
  const settingBloomToggle = document.getElementById('setting-bloom-toggle');
  const settingBloomSlider = document.getElementById('setting-bloom-slider');
  const settingBloomSliderWrap = document.getElementById('setting-bloom-slider-wrap');
  const settingBloomVal = document.getElementById('setting-bloom-val');
  const settingQualityBadge = document.getElementById('setting-quality-badge');
  const settingQualityDesc = document.getElementById('setting-quality-desc');
  const settingGpuHint = document.getElementById('setting-gpu-hint');
  const btnQualityHigh = document.getElementById('btn-quality-high');
  const btnQualityLow = document.getElementById('btn-quality-low');
  const settingsResetBtn = document.getElementById('btn-settings-reset');
  const hintToggleBtn = document.getElementById('btn-toggle-hint');
  const controlsDrawer = document.getElementById('controls-drawer');
  const photoShutter = document.getElementById('photo-shutter');
  const titleScreenEl = document.getElementById('title-screen');
  const titleCursorEl = document.getElementById('title-custom-cursor');
  const btnStartGame = document.getElementById('btn-start-game');
  const btnAtriumStart = document.getElementById('btn-atrium-start');
  const btnOpenAtrium = document.getElementById('btn-open-atrium');
  const btnCloseAtrium = document.getElementById('btn-close-atrium');
  const btnSkipIntro = document.getElementById('btn-skip-intro');

  let activeModal = null;
  let selectedModalCharId = 'gemini';
  let photoMode = false;
  let hintExpanded = false;
  let titleIntroPhase = 'diving';
  let atriumOpen = false;
  let titleEntering = false;
  let lastChimeMs = 0;
  let lastZoneIcon = '';
  let lastInteractIcon = '';
  let lastSkillEIcon = '';
  let lastDamagePct = -1;
  let lastDamageEngine = '';

  // Smooth custom Gothic reticle cursor state (desktop title screen only)
  const isFinePointer = !!(window.matchMedia && window.matchMedia('(pointer: fine)').matches);
  let cursorVisible = false;
  let cursorInitialized = false;
  let cursorTargetX = 0;
  let cursorTargetY = 0;
  let cursorX = 0;
  let cursorY = 0;

  function playCathedralChimeSafe(minGapMs = 160) {
    const nowMs = performance.now();
    if (nowMs - lastChimeMs < minGapMs) return;
    if (typeof AudioFX.cathedralChime !== 'function') return;
    if (!AudioFX.ctx || AudioFX.ctx.state !== 'running') return;
    lastChimeMs = nowMs;
    AudioFX.cathedralChime();
  }

  function hideTitleCursor() {
    if (!titleCursorEl) return;
    cursorVisible = false;
    titleCursorEl.classList.remove('visible', 'active', 'hovering', 'pressed');
  }

  function updateTitleCursor(dt) {
    if (!titleCursorEl || !isFinePointer) return;
    if (gameState.started || titleEntering || activeModal || !cursorVisible) {
      if (titleCursorEl.classList.contains('visible')) {
        titleCursorEl.classList.remove('visible', 'active', 'hovering', 'pressed');
      }
      return;
    }
    const safeDt = Math.max(0.001, Math.min(0.05, dt || 0.016));
    const lerpRate = 1 - Math.exp(-safeDt * 24);
    cursorX += (cursorTargetX - cursorX) * lerpRate;
    cursorY += (cursorTargetY - cursorY) * lerpRate;
    titleCursorEl.style.transform = `translate3d(${cursorX.toFixed(1)}px, ${cursorY.toFixed(1)}px, 0)`;
  }

  function setTitleIntroPhase(phase) {
    if (!phase) return;
    titleIntroPhase = phase;
    if (titleScreenEl && titleScreenEl.getAttribute('data-intro-phase') !== phase) {
      titleScreenEl.setAttribute('data-intro-phase', phase);
    }
  }

  function isAtriumOpen() {
    return atriumOpen;
  }

  function isTitleEntering() {
    return titleEntering;
  }

  function updateAtriumStats(mapId = getActiveMapId()) {
    const key = mapId === 'sakura_town' ? 'sakura_town' : 'notre_dame';
    const activeChests = getActiveChests(key);
    const openedOnMap = activeChests.filter(c => gameState.openedChests.includes(c.id)).length;
    const activeWaypoints = getActiveWaypoints(key);
    const unlockedOnMap = activeWaypoints.filter(w => gameState.unlockedWaypoints.includes(w.id)).length;
    const unlockedForms = CHARACTER_DEFS.filter(def => gameState.chars[def.id] && gameState.chars[def.id].unlocked).length;

    const statNumEl = document.getElementById('atrium-stat-number');
    const statLblEl = document.getElementById('atrium-stat-label');
    const gemsEl = document.getElementById('atrium-gems');
    const chestsEl = document.getElementById('atrium-chests');
    const waypointsEl = document.getElementById('atrium-waypoints');
    const formsEl = document.getElementById('atrium-forms');

    if (statNumEl) statNumEl.textContent = String(gameState.gems);
    if (statLblEl) statLblEl.textContent = '星辉石 · STARLIGHT';
    if (gemsEl) gemsEl.textContent = String(gameState.gems);
    if (chestsEl) chestsEl.textContent = `${openedOnMap} / ${activeChests.length}`;
    if (waypointsEl) waypointsEl.textContent = `${unlockedOnMap} / ${activeWaypoints.length}`;
    if (formsEl) formsEl.textContent = `${unlockedForms} / ${CHARACTER_DEFS.length}`;
  }

  function setAtriumOpen(flag, { silent = false } = {}) {
    const next = !!(flag && !gameState.started && !titleEntering);
    if (next && titleIntroPhase !== 'ready') {
      ctx.onSkipTitleIntro && ctx.onSkipTitleIntro();
    }
    const changed = next !== atriumOpen;
    atriumOpen = next;
    if (titleScreenEl) {
      titleScreenEl.classList.toggle('atrium-open', atriumOpen);
    }
    if (btnOpenAtrium) btnOpenAtrium.setAttribute('aria-expanded', String(atriumOpen));
    document.querySelectorAll('[data-atrium-toggle]').forEach(el => {
      el.setAttribute('aria-expanded', String(atriumOpen));
      el.classList.toggle('active', atriumOpen);
    });
    if (atriumOpen) {
      updateAtriumStats();
      updateAccountBadges();
    }
    if (changed) {
      if (!silent) {
        AudioFX.init();
        if (typeof AudioFX.cathedralChime === 'function') AudioFX.cathedralChime();
      }
      ctx.onTitleAtriumChange && ctx.onTitleAtriumChange(atriumOpen);
    }
  }

  function completeEnterGame() {
    titleEntering = false;
    atriumOpen = false;
    hideTitleCursor();
    const mapId = getActiveMapId();
    // Sync zone name & icon immediately BEFORE revealing #hud so frame 0 never flashes default placeholder text
    if (ctx.playerGroup) {
      const zone = getZoneInfo(ctx.playerGroup.position.x, ctx.playerGroup.position.z, mapId);
      const zoneNameEl = document.getElementById('zone-name');
      if (zoneNameEl) zoneNameEl.textContent = zone.name;
      if (zone.icon !== lastZoneIcon) {
        lastZoneIcon = zone.icon;
        setSlotIcon(document.getElementById('zone-icon'), zone.icon);
      }
    }
    if (titleScreenEl) {
      titleScreenEl.classList.remove('entering', 'atrium-open');
      titleScreenEl.classList.add('hidden');
    }
    const hudEl = document.getElementById('hud');
    if (hudEl) hudEl.classList.remove('hidden');
    updateHUD();
    syncTimeModeUI(gameState.timeMode);
    const copy = MAP_UI_COPY[mapId === 'sakura_town' ? 'sakura_town' : 'notre_dame'];
    showToast(copy.welcomeToast);
  }

  function triggerStartGame() {
    if (gameState.started || titleEntering) return;
    titleEntering = true;
    closeAllModals();
    hideTitleCursor();
    AudioFX.init();
    if (typeof AudioFX.cathedralEnter === 'function') AudioFX.cathedralEnter();
    AudioFX.ensureActiveBgmPlaying();
    if (titleScreenEl) {
      titleScreenEl.classList.add('entering');
    }
    ctx.onTitleHoverChange && ctx.onTitleHoverChange(true);
    if (ctx.onBeginEnterGame) {
      ctx.onBeginEnterGame();
    } else {
      gameState.started = true;
      ctx.onStartGame && ctx.onStartGame();
      completeEnterGame();
    }
  }

  function hydrateIcons(root = document) {
    root.querySelectorAll('[data-ico]').forEach(slot => {
      const name = slot.getAttribute('data-ico');
      if (name) slot.innerHTML = svgIcon(name);
    });
  }

  function setSlotIcon(el, iconName) {
    if (!el) return;
    el.setAttribute('data-ico', iconName);
    el.innerHTML = svgIcon(iconName);
  }

  function blurActiveElement() {
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
  }

  // Hydrate all static inline SVG icons immediately
  hydrateIcons(document);

  // Prevent lingering focus outlines after pointer clicks on HUD buttons (keyboard Tab still shows :focus-visible)
  document.addEventListener('click', e => {
    if (e.detail > 0) {
      const btn = e.target && e.target.closest ? e.target.closest('button') : null;
      if (btn && !btn.matches('.acc-input')) {
        btn.blur();
      }
    }
  });

  function isAnyModalOpen() {
    return !!activeModal;
  }

  function isPhotoMode() {
    return photoMode;
  }

  function isMoreMenuOpen() {
    return !!(morePanel && !morePanel.hidden);
  }

  function openMoreMenu(focusFirst = false) {
    if (!morePanel || !moreBtn) return;
    morePanel.hidden = false;
    moreBtn.setAttribute('aria-expanded', 'true');
    if (focusFirst) {
      const firstItem = morePanel.querySelector('[role="menuitem"]');
      if (firstItem) firstItem.focus({ preventScroll: true });
    }
  }

  function closeMoreMenu(restoreFocus = false) {
    if (!morePanel || !moreBtn || morePanel.hidden) return;
    morePanel.hidden = true;
    moreBtn.setAttribute('aria-expanded', 'false');
    if (restoreFocus) {
      moreBtn.focus({ preventScroll: true });
    } else {
      blurActiveElement();
    }
  }

  function toggleControlsHint(forceState) {
    if (!controlsDrawer || !hintToggleBtn) return;
    hintExpanded = typeof forceState === 'boolean' ? forceState : !hintExpanded;
    controlsDrawer.classList.toggle('expanded', hintExpanded);
    controlsDrawer.setAttribute('aria-hidden', String(!hintExpanded));
    hintToggleBtn.setAttribute('aria-expanded', String(hintExpanded));
  }

  function syncTimeModeUI(modeIndex, themeObj) {
    const idx = ((modeIndex % TIME_THEMES.length) + TIME_THEMES.length) % TIME_THEMES.length;
    const theme = themeObj || TIME_THEMES[idx];
    const timeIconEl = document.getElementById('time-icon');
    const timeLabelEl = document.getElementById('time-label');
    if (timeIconEl) setSlotIcon(timeIconEl, theme.icon || 'sunset');
    if (timeLabelEl) timeLabelEl.textContent = theme.label;

    const timeBtnEl = document.getElementById('btn-time');
    if (timeBtnEl) {
      timeBtnEl.title = `切换时段：黄金时刻 / 薄云午后 / 雨后夜（当前：${theme.label}）`;
    }

    document.querySelectorAll('[data-photo-time]').forEach(btn => {
      const val = Number(btn.getAttribute('data-photo-time'));
      const active = val === idx;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  function syncPhotoFramingLabel(inCloseup) {
    const lbl = document.getElementById('photo-framing-label');
    const btn = document.getElementById('btn-photo-framing');
    if (lbl) lbl.textContent = inCloseup ? '广角巡游' : '写真构图';
    if (btn) btn.classList.toggle('active', !!inCloseup);
    const closeupBtn = document.getElementById('btn-closeup');
    if (closeupBtn) closeupBtn.classList.toggle('active-pill', !!inCloseup);
  }

  function enterPhotoMode() {
    if (photoMode) return;
    closeAllModals();
    closeMoreMenu(false);
    photoMode = true;
    document.body.classList.add('photo-mode');
    syncTimeModeUI(gameState.timeMode);
    if (ctx.getCloseupState) syncPhotoFramingLabel(ctx.getCloseupState());
    if (ctx.onPhotoModeChange) ctx.onPhotoModeChange(true);
    blurActiveElement();
  }

  function exitPhotoMode() {
    if (!photoMode) return;
    photoMode = false;
    document.body.classList.remove('photo-mode');
    if (ctx.onPhotoModeChange) ctx.onPhotoModeChange(false);
    blurActiveElement();
  }

  function togglePhotoMode() {
    if (photoMode) exitPhotoMode();
    else enterPhotoMode();
  }

  function capturePhotoPNG() {
    if (!ctx.onCaptureScreenshot) return;
    AudioFX.init();
    AudioFX.chest();
    const dataUrl = ctx.onCaptureScreenshot();
    if (!dataUrl) {
      showToast('截图导出失败，请重试');
      return;
    }

    // Brief subtle camera shutter flash
    if (photoShutter) {
      photoShutter.classList.add('flash');
      requestAnimationFrame(() => {
        requestAnimationFrame(() => photoShutter.classList.remove('flash'));
      });
    }

    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `sakura-breeze-${stamp}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    showToast('已保存高清 PNG 海报截图');
  }

  function showFloatingText(worldPos, text, color = '#ffffff', size = 20) {
    if (photoMode) return;
    const v = worldPos.clone();
    v.y += 1.6;
    v.project(ctx.camera);
    if (v.z > 1) return;
    const sx = (v.x * 0.5 + 0.5) * window.innerWidth;
    const sy = (-v.y * 0.5 + 0.5) * window.innerHeight;
    const el = document.createElement('div');
    el.className = 'dmg-num';
    el.textContent = text;
    el.style.left = (sx + (Math.random() - 0.5) * 26) + 'px';
    el.style.top = sy + 'px';
    el.style.color = color;
    el.style.fontSize = size + 'px';
    floatingLayer.appendChild(el);
    setTimeout(() => el.remove(), 860);
  }

  function showToast(msg) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    toastBox.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.28s';
      setTimeout(() => el.remove(), 300);
    }, 2400);
  }

  function showBurstBanner(text) {
    burstBanner.textContent = text;
    burstBanner.classList.add('show');
    setTimeout(() => burstBanner.classList.remove('show'), 1200);
  }

  function syncMapUI(mapId = getActiveMapId()) {
    const key = mapId === 'sakura_town' ? 'sakura_town' : 'notre_dame';
    const copy = MAP_UI_COPY[key];
    document.title = copy.docTitle;

    if (titleScreenEl) {
      titleScreenEl.setAttribute('data-title-map', key);
    }

    const eyeIco = document.getElementById('title-eyebrow-icon');
    const eyeTxt = document.getElementById('title-eyebrow-text');
    const headline = document.getElementById('title-main-text');
    const cnSub = document.getElementById('title-cn-subtitle');
    const presence = document.getElementById('title-presence-label');
    const sub = document.getElementById('title-sub-text');
    const ctaLabelEl = btnStartGame ? btnStartGame.querySelector('.cta-label') : null;
    if (eyeIco) setSlotIcon(eyeIco, copy.eyebrowIcon);
    if (eyeTxt) eyeTxt.textContent = copy.eyebrow;
    if (headline) headline.textContent = copy.headline;
    if (cnSub) cnSub.textContent = copy.cnSubtitle;
    if (presence) presence.textContent = copy.presence;
    if (sub) sub.textContent = copy.sub;
    if (ctaLabelEl && copy.ctaLabel) ctaLabelEl.textContent = copy.ctaLabel;

    document.querySelectorAll('[data-select-map]').forEach(btn => {
      const active = btn.getAttribute('data-select-map') === key;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });

    const integrityPill = document.getElementById('cathedral-integrity-pill');
    if (integrityPill) {
      integrityPill.classList.toggle('hidden', key !== 'notre_dame');
    }

    const mapTitle = document.getElementById('map-modal-title');
    if (mapTitle) mapTitle.textContent = copy.mapTitle;
    const summaryTitle = document.getElementById('map-summary-title');
    if (summaryTitle) summaryTitle.textContent = copy.summaryTitle;
    const legendBoss = document.getElementById('map-legend-boss-name');
    if (legendBoss) legendBoss.textContent = copy.bossName;
    const bossTitleEl = document.getElementById('boss-title');
    if (bossTitleEl) {
      const bossDef = getActiveEnemySpawns(key).find(e => e.isBoss);
      bossTitleEl.textContent = bossDef ? bossDef.name : copy.bossName;
    }
    const healLabel = document.getElementById('btn-heal-all-label');
    if (healLabel) healLabel.textContent = copy.healLabel;

    updateAtriumStats(key);

    if (activeModal === 'modal-map') {
      renderWorldMapModal();
    }
  }

  function updateCathedralIntegrity(stats) {
    if (!stats) return;
    const pill = document.getElementById('cathedral-integrity-pill');
    const pctEl = document.getElementById('cathedral-damage-pct');
    const barEl = document.getElementById('cathedral-damage-bar');
    if (!pill || !pctEl || !barEl) return;

    const pct = Math.max(0, Math.min(100, Math.round(stats.destructionPct || 0)));
    const engine = stats.engine || '';
    if (pct === lastDamagePct && engine === lastDamageEngine) return;
    lastDamagePct = pct;
    lastDamageEngine = engine;

    pctEl.textContent = `圣殿损毁 ${pct}%`;
    barEl.style.width = `${pct}%`;
    pill.classList.toggle('has-damage', pct > 0 && pct < 35);
    pill.classList.toggle('heavy-damage', pct >= 35);
    const engineNote = engine === 'rapier3d-wasm' ? 'Rapier3D WASM' : (engine === 'js-fallback' ? 'JS物理兜底' : '物理初始化中');
    pill.title = `已击毁 ${stats.destroyedCount || 0}/${stats.totalCount || 0} 个承重构件 · 碎片 ${stats.activeDebris || 0} · ${engineNote}`;
  }

  function updateHUD() {
    const mapId = getActiveMapId();
    const activeChests = getActiveChests(mapId);
    const openedOnMap = activeChests.filter(c => gameState.openedChests.includes(c.id)).length;
    document.getElementById('ui-gems').textContent = gameState.gems;
    document.getElementById('ui-coins').textContent = gameState.coins;
    document.getElementById('ui-chests').textContent = `${openedOnMap}/${activeChests.length}`;

    const active = getCharStats(gameState.activeCharId);
    document.getElementById('ui-active-name').textContent = `杰米妮 · ${active.def.name} · Lv.${active.st.level}`;
    document.getElementById('ui-active-hp').textContent = `${Math.ceil(active.st.hp)} / ${active.maxHp}`;
    document.getElementById('player-hp-fill').style.width = `${Math.max(0, Math.min(100, (active.st.hp / active.maxHp) * 100))}%`;

    // Sync active form's SVG icon on E skill medallion
    const formIco = active.def.icon || 'star';
    if (formIco !== lastSkillEIcon) {
      lastSkillEIcon = formIco;
      setSlotIcon(document.getElementById('skill-e-icon'), formIco);
    }

    const cdEl = document.getElementById('skill-e-cd');
    if (active.st.skillCdLeft > 0) {
      cdEl.style.display = 'flex';
      cdEl.textContent = active.st.skillCdLeft.toFixed(1);
    } else {
      cdEl.style.display = 'none';
    }
    const qBtn = document.getElementById('btn-skill-q');
    document.getElementById('skill-q-energy').textContent = '∞';
    qBtn.classList.add('burst-ready');

    // Right-side sleek Starlight Resonance Crest Column
    const partyList = document.getElementById('party-list');
    const cards = CHARACTER_DEFS.map((def, idx) => {
      const info = getCharStats(def.id);
      const isActive = gameState.activeCharId === def.id;
      const unlocked = info.st.unlocked;
      const pct = Math.max(0, Math.min(100, (info.st.hp / info.maxHp) * 100));

      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'party-card' + (isActive ? ' active' : '') + (!unlocked ? ' locked' : '');
      card.style.setProperty('--form-color', def.color);
      card.title = unlocked ? `${def.name}（快捷键 ${idx + 1}）` : `${def.name}（祈愿解锁）`;
      card.innerHTML = `
        <span class="party-emblem">${svgIcon(def.icon || 'star')}</span>
        <span class="party-info">
          <span class="party-name-row">
            <span>${def.shortName || def.name}</span>
            <span class="party-key">${unlocked ? (idx + 1) : svgIcon('lock')}</span>
          </span>
          <span class="party-hp-bar"><span class="party-hp-fill" style="width:${unlocked ? pct : 0}%"></span></span>
        </span>
      `;
      card.addEventListener('click', () => ctx.onSwitchChar(idx));
      return card;
    });
    partyList.replaceChildren(...cards);
    updateAtriumStats(mapId);
  }

  function updateDynamicHUD(playerGroup, player, activeBoss, currentInteractable, chestObjects, enemies) {
    if (photoMode) return;

    const bossBar = document.getElementById('boss-bar');
    if (activeBoss) {
      bossBar.classList.add('active');
      document.getElementById('boss-hp-text').textContent = `${Math.ceil(activeBoss.hp)} / ${activeBoss.maxHp}`;
      document.getElementById('boss-hp-fill').style.width = `${(activeBoss.hp / activeBoss.maxHp) * 100}%`;
    } else {
      bossBar.classList.remove('active');
    }

    const mapId = getActiveMapId();
    const zone = getZoneInfo(playerGroup.position.x, playerGroup.position.z, mapId);
    document.getElementById('zone-name').textContent = zone.name;
    if (zone.icon !== lastZoneIcon) {
      lastZoneIcon = zone.icon;
      setSlotIcon(document.getElementById('zone-icon'), zone.icon);
    }

    document.getElementById('stamina-fill').style.width = `${player.stamina}%`;

    // Sleek dynamic combat pill for Hold-E thunder reticle & Burst Q charge/sweep beam
    if (combatModePill) {
      if (player.burstState === 'charge') {
        const pct = Math.min(100, (player.burstTimer / BURST_CHARGE_DUR) * 100);
        combatModePill.classList.add('visible');
        combatModeText.textContent = '星穹煌雷炮 · 浮空单手聚雷中...';
        combatModeTrack.style.display = 'block';
        combatModeFill.style.width = `${pct.toFixed(1)}%`;
      } else if (player.burstState === 'beam') {
        const pct = Math.max(0, (1 - player.burstTimer / BURST_BEAM_DUR) * 100);
        combatModePill.classList.add('visible');
        combatModeText.textContent = '星穹煌雷炮 · 移动视角 / A·D 扫射 · Shift 闪避中断';
        combatModeTrack.style.display = 'block';
        combatModeFill.style.width = `${pct.toFixed(1)}%`;
      } else if (player.aimingE) {
        combatModePill.classList.add('visible');
        combatModeText.textContent = '天穹落雷瞄准中 · 移动选点 · 松开 E 劈落 / 右键取消';
        combatModeTrack.style.display = 'none';
      } else {
        combatModePill.classList.remove('visible');
      }
    }

    if (currentInteractable && !player.burstState) {
      const nextIco = currentInteractable.icon || (currentInteractable.type === 'chest' ? 'chest' : 'waypoint');
      if (nextIco !== lastInteractIcon) {
        lastInteractIcon = nextIco;
        setSlotIcon(interactIcon, nextIco);
      }
      interactLabel.textContent = currentInteractable.label;
      interactPrompt.classList.add('visible');
    } else {
      interactPrompt.classList.remove('visible');
    }

    const camYaw = ctx.getCameraYaw ? ctx.getCameraYaw() : 0;
    renderRealMinimap(
      miniCtx,
      miniCanvas,
      playerGroup,
      player,
      camYaw,
      gameState.unlockedWaypoints,
      chestObjects,
      enemies,
      mapId
    );

    const activeInfo = getCharStats(gameState.activeCharId);
    const cdEl = document.getElementById('skill-e-cd');
    if (activeInfo.st.skillCdLeft > 0) {
      cdEl.style.display = 'flex';
      cdEl.textContent = activeInfo.st.skillCdLeft.toFixed(1);
    } else {
      cdEl.style.display = 'none';
    }
    document.getElementById('skill-q-energy').textContent = '∞';
    document.getElementById('btn-skill-q').classList.add('burst-ready');
  }

  function closeAllModals() {
    document.querySelectorAll('.modal-backdrop').forEach(m => m.classList.remove('open'));
    activeModal = null;
    blurActiveElement();
  }

  function toggleModal(id) {
    closeMoreMenu(false);
    if (photoMode) exitPhotoMode();
    if (activeModal === id) {
      closeAllModals();
      return;
    }
    closeAllModals();
    hideTitleCursor();
    ctx.onModalOpen && ctx.onModalOpen();
    activeModal = id;
    document.getElementById(id).classList.add('open');
    if (id === 'modal-map') renderWorldMapModal();
    if (id === 'modal-char') renderCharModal(gameState.activeCharId);
    if (id === 'modal-gacha') updateGachaModal();
    if (id === 'modal-account') renderAccountModal();
    if (id === 'modal-model') updateModelUI();
    if (id === 'modal-settings') syncSettingsUI();
  }

  function teleportToWaypoint(wp) {
    const unlocked = gameState.unlockedWaypoints.includes(wp.id);
    if (!unlocked) {
      showToast('请先走近该锚点按 F 激活后再传送');
      return;
    }
    const tx = wp.x + 2;
    const tz = wp.z + 2;
    const ty = getWalkableFloorY(tx, tz, getActiveMapId());
    ctx.playerGroup.position.set(tx, ty + 0.15, tz);
    ctx.player.vy = 0;
    ctx.player.onGround = true;
    ctx.player.gliding = false;
    if (ctx.spawnTeleportVFX) ctx.spawnTeleportVFX(ctx.playerGroup.position);
    else ctx.spawnRingVFX(ctx.playerGroup.position, 0x38bdf8, 5.5, 0.5);
    AudioFX.skill();
    closeAllModals();
    showToast(`已传送至 ${wp.name}`);
  }

  function renderWorldMapModal() {
    const mapId = getActiveMapId();
    const waypoints = getActiveWaypoints(mapId);
    const chests = getActiveChests(mapId);
    const enemySpawns = getActiveEnemySpawns(mapId);
    const regions = getMapRegions(mapId);

    // 1. Copy crisp cached watercolor map onto modal canvas
    const mapCanvas = document.getElementById('world-map-canvas');
    if (mapCanvas) {
      const mctx = mapCanvas.getContext('2d');
      mctx.clearRect(0, 0, mapCanvas.width, mapCanvas.height);
      mctx.drawImage(getIslandMapCanvas(mapId), 0, 0, mapCanvas.width, mapCanvas.height);
    }

    // 2. Update exploration summary sidebar
    const px = ctx.playerGroup.position.x;
    const pz = ctx.playerGroup.position.z;
    const zInfo = getZoneInfo(px, pz, mapId);
    const zoneNowEl = document.getElementById('map-zone-now');
    if (zoneNowEl) zoneNowEl.textContent = `当前位于：${zInfo.name}`;
    const wpUnlockedCount = waypoints.filter(w => gameState.unlockedWaypoints.includes(w.id)).length;
    const chOpenedCount = chests.filter(c => gameState.openedChests.includes(c.id)).length;
    const wpCountEl = document.getElementById('map-wp-count');
    if (wpCountEl) wpCountEl.textContent = `${wpUnlockedCount}/${waypoints.length}`;
    const chCountEl = document.getElementById('map-chest-count');
    if (chCountEl) chCountEl.textContent = `${chOpenedCount}/${chests.length}`;

    // 3. Build strictly non-overlapping overlay markers
    const overlay = document.getElementById('world-map-overlay');
    const nodes = [];

    // Region titles at calm offset positions well clear of all waypoints & spawn
    regions.forEach(reg => {
      const pct = worldToMapPct(reg.x, reg.z, mapId);
      const tag = document.createElement('div');
      tag.className = 'map-region-tag';
      tag.style.left = `${pct.x}%`;
      tag.style.top = `${pct.y}%`;
      tag.innerHTML = `${svgIcon(reg.icon)}<span>${reg.name}</span>`;
      nodes.push(tag);
    });

    // Subtle unopened chest diamonds
    chests.forEach(ch => {
      if (gameState.openedChests.includes(ch.id)) return;
      const pct = worldToMapPct(ch.x, ch.z, mapId);
      const dot = document.createElement('div');
      dot.className = 'map-chest-dot';
      dot.style.left = `${pct.x}%`;
      dot.style.top = `${pct.y}%`;
      nodes.push(dot);
    });

    // Boss arena marker
    const bossDef = enemySpawns.find(e => e.isBoss);
    if (bossDef) {
      const bp = worldToMapPct(bossDef.x, bossDef.z, mapId);
      const bNode = document.createElement('div');
      bNode.className = 'map-boss-node';
      bNode.style.left = `${bp.x}%`;
      bNode.style.top = `${bp.y}%`;
      bNode.title = bossDef.name;
      bNode.innerHTML = svgIcon('boss');
      nodes.push(bNode);
    }

    // 4 compact crystal waypoint nodes on map canvas (hover-synced with sidebar list)
    const wpNodeMap = new Map();
    waypoints.forEach(wp => {
      const unlocked = gameState.unlockedWaypoints.includes(wp.id);
      const pct = worldToMapPct(wp.x, wp.z, mapId);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'map-wp-node ' + (unlocked ? 'unlocked' : 'locked');
      btn.style.left = `${pct.x}%`;
      btn.style.top = `${pct.y}%`;
      btn.title = unlocked ? `点击传送至 ${wp.name}` : `${wp.name}（未激活，走近按 F 激活）`;
      btn.setAttribute('aria-label', wp.name);
      btn.innerHTML = svgIcon(unlocked ? 'waypoint' : 'lock');
      btn.addEventListener('click', () => teleportToWaypoint(wp));
      wpNodeMap.set(wp.id, btn);
      nodes.push(btn);
    });

    // Player live marker with smart collision-avoiding "当前" micro-chip
    const pp = worldToMapPct(px, pz, mapId);
    let nearestWp = null;
    let nearestDist = Infinity;
    waypoints.forEach(wp => {
      const d = Math.hypot(wp.x - px, wp.z - pz);
      if (d < nearestDist) {
        nearestDist = d;
        nearestWp = wp;
      }
    });

    // Offset "当前" chip away from nearest waypoint so they never touch
    let chipStyle = 'top: 26px; left: 50%; transform: translateX(-50%);';
    if (nearestWp && nearestDist < 22) {
      const dx = px - nearestWp.x;
      const dz = pz - nearestWp.z;
      const horiz = dx <= 0 ? 'right: 26px;' : 'left: 26px;';
      const vert = dz >= 0 ? 'top: 14px;' : 'bottom: 14px;';
      chipStyle = `${horiz} ${vert}`;
    }

    const pNode = document.createElement('div');
    pNode.className = 'map-player-node';
    pNode.style.left = `${pp.x}%`;
    pNode.style.top = `${pp.y}%`;
    const arrowDeg = ((Math.PI - ctx.player.yaw) * 180) / Math.PI;
    pNode.innerHTML = `
      <div class="map-player-ring">
        <div class="map-player-arrow" style="transform: rotate(${arrowDeg.toFixed(1)}deg);"></div>
      </div>
      <div class="map-player-chip" style="${chipStyle}">当前</div>
    `;
    nodes.push(pNode);

    overlay.replaceChildren(...nodes);

    // 4. Dedicated Right-Side Quick-Teleport List (hover highlights matching canvas pin)
    const tpList = document.getElementById('map-tp-list');
    const tpItems = waypoints.map(wp => {
      const unlocked = gameState.unlockedWaypoints.includes(wp.id);
      const dist = Math.round(Math.hypot(wp.x - px, wp.z - pz));
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'map-tp-item ' + (unlocked ? 'unlocked' : 'locked');
      item.innerHTML = `
        <span class="map-tp-ico">${svgIcon(wp.icon || 'waypoint')}</span>
        <span class="map-tp-text">
          <div class="map-tp-name">${wp.name}</div>
          <div class="map-tp-sub">${wp.region} · 距 ${dist}m</div>
        </span>
        <span class="map-tp-badge ${unlocked ? 'on' : 'off'}">${unlocked ? '传送' : '未激活'}</span>
      `;
      const pinEl = wpNodeMap.get(wp.id);
      if (pinEl) {
        item.addEventListener('mouseenter', () => pinEl.classList.add('highlighted'));
        item.addEventListener('mouseleave', () => pinEl.classList.remove('highlighted'));
      }
      item.addEventListener('click', () => teleportToWaypoint(wp));
      return item;
    });
    tpList.replaceChildren(...tpItems);
  }

  function renderCharModal(charId) {
    selectedModalCharId = charId;
    const tabs = document.getElementById('char-tabs');
    const tabBtns = CHARACTER_DEFS.map(def => {
      const st = gameState.chars[def.id];
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'char-tab' + (def.id === charId ? ' active' : '');
      b.style.setProperty('--form-color', def.color);
      b.innerHTML = `
        <span class="party-emblem" style="--form-color:${def.color};">${svgIcon(def.icon || 'star')}</span>
        <div style="flex:1;min-width:0;">
          <div style="font-size:13px;font-weight:700;display:flex;align-items:center;gap:5px;">
            <span>${def.name}</span>
            ${st.unlocked ? '' : `<span class="ico-slot" style="opacity:0.7;">${svgIcon('lock')}</span>`}
          </div>
          <div style="font-size:11px;color:var(--muted);">${'★'.repeat(def.rarity)} · Lv.${st.level}</div>
        </div>
      `;
      b.addEventListener('click', () => renderCharModal(def.id));
      return b;
    });
    tabs.replaceChildren(...tabBtns);

    const info = getCharStats(charId);
    const detail = document.getElementById('char-detail');
    const lvCostCoins = info.st.level * 60;
    const wpCostCoins = info.st.weaponLv * 80;
    detail.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
        <div>
          <div style="font-size:20px;font-weight:800;color:${info.def.color};display:flex;align-items:center;gap:8px;">
            <span class="ico-slot">${svgIcon(info.def.icon || 'star')}</span>
            <span>${info.def.name}</span>
          </div>
          <div style="font-size:12px;color:var(--muted);margin-top:2px;">${info.def.title} · 星武：${info.def.weaponName || '双子星杖'} · 共鸣阶位：${info.st.constellation} 阶</div>
        </div>
        <div style="display:inline-flex;align-items:center;gap:10px;font-size:12px;color:var(--gold);">
          <span style="display:inline-flex;align-items:center;gap:4px;">${svgIcon('book')} 经验书 ${gameState.expBooks}</span>
          <span style="display:inline-flex;align-items:center;gap:4px;color:var(--sky);">${svgIcon('coin')} 星辰币 ${gameState.coins}</span>
        </div>
      </div>
      <div class="stat-grid">
        <div class="stat-box"><span>形态生命值</span><b>${info.maxHp}</b></div>
        <div class="stat-box"><span>星穹攻击力</span><b>${info.atk}</b></div>
        <div class="stat-box"><span>暴击率</span><b>${Math.round(info.crit * 100)}%</b></div>
        <div class="stat-box"><span>浮游星武强化</span><b>+${info.st.weaponLv}</b></div>
      </div>
      <div style="font-size:12px;line-height:1.75;color:var(--text-soft);background:rgba(14,21,42,0.42);padding:11px 13px;border-radius:12px;border:1px solid rgba(255,255,255,0.08);">
        <div><b style="color:var(--sakura);">[E] ${info.def.skillName}：</b>${info.def.skillDesc}</div>
        <div style="margin-top:5px;"><b style="color:var(--gold);">[Q] ${info.def.burstName}：</b>${info.def.burstDesc}</div>
      </div>
      <div class="action-row">
        ${info.st.unlocked ? `
          <button id="btn-char-deploy" type="button" class="btn-action blue">${gameState.activeCharId === charId ? `${svgIcon('check')} 当前共鸣形态` : '切换为此共鸣形态'}</button>
          <button id="btn-char-lvup" type="button" class="btn-action" ${gameState.expBooks < 2 || gameState.coins < lvCostCoins ? 'disabled' : ''}>提升形态等级（书×2 + ${lvCostCoins} 币）</button>
          <button id="btn-char-wpup" type="button" class="btn-action" ${gameState.coins < wpCostCoins ? 'disabled' : ''}>强化浮游星武（${wpCostCoins} 币）</button>
        ` : `
          <button id="btn-goto-gacha" type="button" class="btn-action">${svgIcon('gacha')} 前往星海祈愿觉醒该形态</button>
        `}
      </div>
    `;

    const deployBtn = document.getElementById('btn-char-deploy');
    if (deployBtn) {
      deployBtn.addEventListener('click', () => {
        gameState.activeCharId = charId;
        ctx.applyCharacterAppearance();
        ctx.triggerResonancePulse && ctx.triggerResonancePulse();
        ctx.spawnResonanceSwitchVFX && ctx.spawnResonanceSwitchVFX(ctx.playerGroup.position, info.def);
        AudioFX.resonanceSwitch();
        updateHUD();
        renderCharModal(charId);
      });
    }
    const lvBtn = document.getElementById('btn-char-lvup');
    if (lvBtn) {
      lvBtn.addEventListener('click', () => {
        if (gameState.expBooks < 2 || gameState.coins < lvCostCoins) return;
        gameState.expBooks -= 2;
        gameState.coins -= lvCostCoins;
        info.st.level += 1;
        info.st.hp = getCharStats(charId).maxHp;
        AudioFX.chest();
        saveProgress();
        updateHUD();
        renderCharModal(charId);
        showToast(`${info.def.name} 升至 Lv.${info.st.level}`);
      });
    }
    const wpBtn = document.getElementById('btn-char-wpup');
    if (wpBtn) {
      wpBtn.addEventListener('click', () => {
        if (gameState.coins < wpCostCoins) return;
        gameState.coins -= wpCostCoins;
        info.st.weaponLv += 1;
        AudioFX.skill();
        saveProgress();
        updateHUD();
        renderCharModal(charId);
        showToast(`${info.def.name} 的星武强化至 +${info.st.weaponLv}`);
      });
    }
    const goGacha = document.getElementById('btn-goto-gacha');
    if (goGacha) goGacha.addEventListener('click', () => toggleModal('modal-gacha'));
  }

  function updateGachaModal() {
    document.getElementById('gacha-gems').textContent = gameState.gems;
    document.getElementById('gacha-pity').textContent = Math.max(1, 20 - gameState.pity);
  }

  function doGacha(times) {
    const cost = times * 160;
    if (gameState.gems < cost) {
      showToast(`星辉石不足（需要 ${cost}），去开宝箱或击败怪物收集吧`);
      return;
    }
    AudioFX.init();
    gameState.gems -= cost;
    const results = [];
    let got5 = false;

    for (let i = 0; i < times; i++) {
      gameState.pity += 1;
      const roll = Math.random();
      if (gameState.pity >= 20 || roll < 0.08) {
        gameState.pity = 0;
        got5 = true;
        const pool5 = ['hizuki', 'mio'];
        const pick = pool5[Math.floor(Math.random() * pool5.length)];
        const def = CHARACTER_DEFS.find(c => c.id === pick);
        const st = gameState.chars[pick];
        let sub = '';
        if (!st.unlocked) {
          st.unlocked = true;
          st.hp = getCharStats(pick).maxHp;
          sub = '新共鸣形态觉醒';
        } else {
          st.constellation += 1;
          sub = `共鸣阶位 +1（现 ${st.constellation} 阶）`;
        }
        results.push({ rarity: 5, title: `★★★★★ ${def.name}`, sub });
      } else if (roll < 0.30 || (times === 10 && i === 9 && !results.some(r => r.rarity >= 4))) {
        const pool4 = ['haruka', 'rin'];
        const pick = pool4[Math.floor(Math.random() * pool4.length)];
        const def = CHARACTER_DEFS.find(c => c.id === pick);
        gameState.chars[pick].constellation += 1;
        results.push({ rarity: 4, title: `★★★★ ${def.name}`, sub: `共鸣阶位 +1（现 ${gameState.chars[pick].constellation} 阶）` });
      } else {
        const isBook = Math.random() < 0.55;
        if (isBook) {
          gameState.expBooks += 3;
          results.push({ rarity: 3, title: '★★★ 冒险经验书×3', sub: '形态等级材料' });
        } else {
          gameState.coins += 120;
          results.push({ rarity: 3, title: '★★★ 星辰币×120', sub: '浮游星武强化资金' });
        }
      }
    }

    AudioFX.gacha(got5);
    saveProgress();
    updateHUD();
    updateGachaModal();

    const box = document.getElementById('gacha-results');
    const cards = results.map(r => {
      const card = document.createElement('div');
      card.className = 'gacha-item r' + r.rarity;
      card.innerHTML = `<div style="margin-bottom:4px;">${r.title}</div><div style="font-size:11px;opacity:0.9;">${r.sub}</div>`;
      return card;
    });
    box.replaceChildren(...cards);
    if (got5) showToast('✦ 星芒降临！觉醒 5★ 限定共鸣形态');
  }

  function updateAccountBadges() {
    const tName = document.getElementById('title-acc-name');
    const tMeta = document.getElementById('title-acc-meta');
    const hName = document.getElementById('hud-acc-name');
    const cLabel = document.getElementById('acc-current-label');
    if (tName) tName.textContent = currentAccount;
    if (tMeta) tMeta.textContent = `✦ ${gameState.gems} · 宝箱 ${gameState.openedChests.length}/${TOTAL_CHEST_COUNT}`;
    if (hName) hName.textContent = currentAccount.slice(0, 10);
    if (cLabel) cLabel.textContent = currentAccount;
    updateAtriumStats();
  }

  function renderAccountModal() {
    updateAccountBadges();
    const box = document.getElementById('acc-list-box');
    const db = readAccountsDB();
    const names = Object.keys(db);
    if (!names.length) {
      const empty = document.createElement('div');
      empty.style.cssText = 'font-size:12px;color:var(--muted);line-height:1.6;';
      empty.textContent = '暂无已注册账号，在左侧输入账号名与密码即可立即创建并绑定当前存档。';
      box.replaceChildren(empty);
      return;
    }

    const rows = names.map(name => {
      const entry = db[name];
      const sv = entry && entry.save ? entry.save : {};
      const chests = Array.isArray(sv.openedChests) ? sv.openedChests.length : 0;
      const row = document.createElement('div');
      row.className = 'acc-item' + (name === currentAccount ? ' current' : '');

      const infoWrap = document.createElement('div');
      const titleLine = document.createElement('div');
      titleLine.style.cssText = 'font-weight:700;color:#fff;display:flex;align-items:center;gap:5px;';
      titleLine.innerHTML = `${svgIcon('account')}<span></span>`;
      titleLine.querySelector('span').textContent = name;
      if (name === currentAccount) {
        const curTag = document.createElement('span');
        curTag.style.cssText = 'color:var(--mint);font-size:11px;margin-left:2px;';
        curTag.textContent = '(当前)';
        titleLine.appendChild(curTag);
      }
      const metaLine = document.createElement('div');
      metaLine.style.cssText = 'font-size:11px;color:var(--muted);margin-top:2px;';
      metaLine.textContent = `✦ ${sv.gems || 0} · 宝箱 ${chests}/${TOTAL_CHEST_COUNT} · ${sv.savedAt || '刚刚'}`;
      infoWrap.append(titleLine, metaLine);
      row.appendChild(infoWrap);

      if (name !== currentAccount) {
        const swBtn = document.createElement('button');
        swBtn.type = 'button';
        swBtn.className = 'pill-btn subtle';
        swBtn.textContent = '切换';
        swBtn.addEventListener('click', () => {
          document.getElementById('acc-username').value = name;
          if (!entry.passHash) {
            saveProgress();
            setCurrentAccount(name);
            applySaveDataToState(entry.save);
            ctx.syncWorldFromState();
            saveProgress();
            renderAccountModal();
            showToast(`已切换至账号「${name}」并加载存档`);
          } else {
            document.getElementById('acc-passcode').focus();
            showToast(`请输入账号「${name}」的密码后点击登录切换`);
          }
        });
        row.appendChild(swBtn);
      }
      return row;
    });
    box.replaceChildren(...rows);
  }

  function updateModelUI() {
    const statusEl = document.getElementById('model-status-text');
    const clipsEl = document.getElementById('model-clips-box');
    const ms = ctx.customModelState;
    if (!statusEl || !clipsEl) return;
    if (!ms.active) {
      statusEl.textContent = '内置「杰米妮 · 星穹紫耀」程序化模型';
      clipsEl.textContent = '尚未导入外部模型。可直接把 Tripo / VRoid / Mixamo 导出的 .glb/.fbx 文件拖进游戏画面，或点击上方按钮选择文件。';
      return;
    }
    statusEl.textContent = `外部 3D 模型：${ms.name}（${ms.clips.length} 段骨骼动画）`;
    if (ms.clips.length === 0) {
      clipsEl.innerHTML = '<span class="txt-gold">检测到 0 段骨骼动画</span>（已自动启用程序化律动与攻击动作）。';
    } else {
      const mapSummary = ['idle', 'walk', 'run', 'sprint', 'stop', 'jump', 'glide', 'strafeLeft', 'strafeRight', 'attack', 'skill']
        .filter(k => ms.mapped[k])
        .map(k => `<span class="txt-mint">${k} → ${ms.mapped[k]}</span>`)
        .join(' · ');
      const pills = ms.clips.map((c, idx) =>
        `<button type="button" class="pill-btn subtle" data-preview-clip="${idx}" style="margin:3px 4px 3px 0;height:25px;font-size:11px;">${svgIcon('play')}<span>${c.name || ('Clip ' + (idx + 1))}</span></button>`
      ).join('');
      clipsEl.innerHTML = (mapSummary ? `<div style="margin-bottom:6px;font-size:11px;">自动映射：${mapSummary}</div>` : '') + `<div style="display:flex;flex-wrap:wrap;">${pills}</div>`;
      clipsEl.querySelectorAll('[data-preview-clip]').forEach(btn => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.getAttribute('data-preview-clip'));
          ctx.onPreviewClip(idx);
        });
      });
    }
  }

  function updateCameraModeBadge(freeLookMode, isLocked) {
    const ico = document.getElementById('cam-mode-ico');
    const lbl = document.getElementById('cam-mode-label');
    const sub = document.getElementById('cam-mode-sub');
    const btn = document.getElementById('btn-cam-mode');
    if (ico) setSlotIcon(ico, freeLookMode ? 'crosshair' : 'orbit');
    if (lbl) lbl.textContent = freeLookMode ? (isLocked ? '自由视角（已锁定）' : '自由视角（点击画面）') : '拖拽视角';
    if (sub) sub.textContent = freeLookMode ? '按住 Alt 呼出鼠标 · Tab 切回拖拽' : '点击或按 Tab 切换自由鼠标视角';
    if (btn) btn.classList.toggle('active-item', !!freeLookMode);
    if (settingFreelookToggle) settingFreelookToggle.checked = !!freeLookMode;
  }

  function updateLoadingProgress(visible, text, pct) {
    const el = document.getElementById('model-loader-pill');
    const txt = document.getElementById('model-loader-text');
    const bar = document.getElementById('model-loader-bar');
    if (!el) return;
    if (visible) {
      el.classList.add('visible');
      if (txt && text) txt.textContent = text;
      if (bar && typeof pct === 'number') bar.style.width = `${Math.max(5, Math.min(100, pct))}%`;
    } else {
      if (bar) bar.style.width = '100%';
      setTimeout(() => el.classList.remove('visible'), 260);
    }
  }

  // ===========================================================================
  // EVENT BINDINGS (Gothic Editorial Title Screen + Gameplay HUD)
  // ===========================================================================
  [btnStartGame, btnAtriumStart].forEach(btn => {
    if (!btn) return;
    btn.addEventListener('click', () => triggerStartGame());
    btn.addEventListener('mouseenter', () => {
      if (gameState.started || titleEntering) return;
      ctx.onTitleHoverChange && ctx.onTitleHoverChange(true);
      playCathedralChimeSafe(180);
    });
    btn.addEventListener('mouseleave', () => {
      if (titleEntering) return;
      ctx.onTitleHoverChange && ctx.onTitleHoverChange(false);
    });
  });

  if (btnOpenAtrium) {
    btnOpenAtrium.addEventListener('click', () => setAtriumOpen(true));
    btnOpenAtrium.addEventListener('mouseenter', () => playCathedralChimeSafe(220));
  }
  if (btnCloseAtrium) {
    btnCloseAtrium.addEventListener('click', () => setAtriumOpen(false));
  }
  document.querySelectorAll('[data-atrium-toggle]').forEach(btn => {
    btn.addEventListener('click', () => setAtriumOpen(!atriumOpen));
  });
  document.querySelectorAll('[data-open-modal]').forEach(btn => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-open-modal');
      if (!targetId) return;
      AudioFX.init();
      toggleModal(targetId);
    });
  });

  if (btnSkipIntro) {
    btnSkipIntro.addEventListener('click', e => {
      e.stopPropagation();
      AudioFX.init();
      if (typeof AudioFX.cathedralChime === 'function') AudioFX.cathedralChime();
      ctx.onSkipTitleIntro && ctx.onSkipTitleIntro();
    });
  }

  // Click anywhere on title backdrop/3D canvas during intro dive smoothly fast-forwards to ready
  if (titleScreenEl) {
    titleScreenEl.addEventListener('click', e => {
      if (gameState.started || titleEntering || activeModal) return;
      if (titleIntroPhase === 'ready') return;
      const hitInteractive = e.target && e.target.closest
        ? e.target.closest('button, a, input, textarea, .gothic-atrium, .gothic-topbar')
        : null;
      if (hitInteractive) return;
      AudioFX.init();
      ctx.onSkipTitleIntro && ctx.onSkipTitleIntro();
    });
  }

  // Smooth custom Gothic reticle cursor tracking (desktop title screen only; auto-hides in modals/inputs/gameplay)
  if (titleCursorEl && isFinePointer) {
    window.addEventListener('mousemove', e => {
      if (gameState.started || titleEntering || activeModal) {
        hideTitleCursor();
        return;
      }
      const target = e.target;
      if (target && target.closest && target.closest('input, textarea, select, .modal-backdrop.open')) {
        hideTitleCursor();
        return;
      }
      cursorTargetX = e.clientX;
      cursorTargetY = e.clientY;
      if (!cursorInitialized) {
        cursorX = cursorTargetX;
        cursorY = cursorTargetY;
        cursorInitialized = true;
        titleCursorEl.style.transform = `translate3d(${cursorX.toFixed(1)}px, ${cursorY.toFixed(1)}px, 0)`;
      }
      cursorVisible = true;
      titleCursorEl.classList.add('visible');
      const isInteractive = !!(target && target.closest && target.closest('button, a, [role="tab"], [role="button"]'));
      titleCursorEl.classList.toggle('hovering', isInteractive);
    }, { passive: true });

    window.addEventListener('mousedown', () => {
      if (!cursorVisible || gameState.started || titleEntering || activeModal) return;
      titleCursorEl.classList.add('pressed');
    }, { passive: true });

    window.addEventListener('mouseup', () => {
      titleCursorEl.classList.remove('pressed');
    }, { passive: true });

    document.addEventListener('mouseleave', hideTitleCursor);
    window.addEventListener('blur', hideTitleCursor);
  }

  // Dual-world switcher buttons (Title screen & World Map modal)
  document.querySelectorAll('[data-select-map]').forEach(btn => {
    btn.addEventListener('click', () => {
      const targetMapId = btn.getAttribute('data-select-map');
      if (targetMapId && ctx.onSwitchMap) {
        AudioFX.init();
        if (!gameState.started && typeof AudioFX.cathedralChime === 'function') {
          AudioFX.cathedralChime();
        } else {
          AudioFX.resonanceSwitch();
        }
        ctx.onSwitchMap(targetMapId);
      }
    });
  });

  // Notre-Dame one-click Time-Rewind restore button
  const restoreCathedralBtn = document.getElementById('btn-restore-cathedral');
  if (restoreCathedralBtn) {
    restoreCathedralBtn.addEventListener('click', () => {
      ctx.onRestoreCathedral && ctx.onRestoreCathedral();
    });
  }

  document.getElementById('btn-time').addEventListener('click', () => {
    gameState.timeMode = (gameState.timeMode + 1) % TIME_THEMES.length;
    ctx.onTimeModeChange(gameState.timeMode, false);
    saveProgress();
  });

  function syncSettingsUI() {
    const cfg = AudioFX.getSettings();
    const bgmPct = Math.round(cfg.bgmVolume * 100);
    const sfxPct = Math.round(cfg.sfxVolume * 100);
    if (settingsBgmName) settingsBgmName.textContent = cfg.activeBgmLabel;
    if (settingMuteToggle) settingMuteToggle.checked = !!cfg.muted;
    if (settingBgmSlider) settingBgmSlider.value = String(bgmPct);
    if (settingSfxSlider) settingSfxSlider.value = String(sfxPct);
    if (settingBgmVal) settingBgmVal.textContent = `${bgmPct}%`;
    if (settingSfxVal) settingSfxVal.textContent = `${sfxPct}%`;
    if (settingCombatBgmToggle) settingCombatBgmToggle.checked = cfg.combatBgmEnabled !== false;

    const freeLook = ctx.getFreeLookMode ? !!ctx.getFreeLookMode() : false;
    if (settingFreelookToggle) settingFreelookToggle.checked = freeLook;

    const sens = ctx.getCameraSensitivity ? ctx.getCameraSensitivity() : 1.0;
    if (settingCamSensSlider) settingCamSensSlider.value = String(Math.round(sens * 100));
    if (settingCamSensVal) settingCamSensVal.textContent = `${sens.toFixed(2)}x`;

    const bloom = ctx.getBloomConfig ? ctx.getBloomConfig() : { enabled: true, intensityScale: 1.0 };
    const bloomPct = Math.round((bloom.intensityScale ?? 1.0) * 100);
    if (settingBloomToggle) settingBloomToggle.checked = !!bloom.enabled;
    if (settingBloomSlider) settingBloomSlider.value = String(bloomPct);
    if (settingBloomVal) settingBloomVal.textContent = `${bloomPct}%`;
    if (settingBloomSliderWrap) settingBloomSliderWrap.classList.toggle('disabled', !bloom.enabled);

    const qInfo = ctx.getQualityInfo ? ctx.getQualityInfo() : null;
    if (qInfo) {
      const isHigh = qInfo.tier !== 'low';
      if (settingQualityBadge) {
        settingQualityBadge.textContent = isHigh ? '高画质 High' : '低画质 Low';
      }
      if (btnQualityHigh) {
        btnQualityHigh.classList.toggle('active', isHigh);
        btnQualityHigh.setAttribute('aria-checked', String(isHigh));
      }
      if (btnQualityLow) {
        btnQualityLow.classList.toggle('active', !isHigh);
        btnQualityLow.setAttribute('aria-checked', String(!isHigh));
      }
      if (settingQualityDesc) {
        settingQualityDesc.textContent = isHigh
          ? '高画质：3 级 CSM 级联阴影（2048）+ GTAO 墙角环境光遮蔽 + SMAA 抗锯齿'
          : '低画质：2 级 CSM 阴影（1024）· 关闭 GTAO / SMAA 并精简渲染倍率以提升帧率';
      }
      if (settingGpuHint) {
        const rawGpu = String(qInfo.detectedGpu || 'Unknown GPU');
        const shortGpu = rawGpu.length > 52 ? `${rawGpu.slice(0, 49)}...` : rawGpu;
        const recLabel = qInfo.recommendedTier === 'low' ? '低画质' : '高画质';
        const modeTag = qInfo.preference === 'auto' ? '自动推荐' : '手动指定';
        settingGpuHint.textContent = `显卡检测：${shortGpu}（默认推荐：${recLabel} · ${modeTag}）`;
      }
    }
  }

  AudioFX.onBgmStateChange((_key, label) => {
    if (settingsBgmName && label) settingsBgmName.textContent = label;
  });
  syncSettingsUI();

  if (settingMuteToggle) {
    settingMuteToggle.addEventListener('change', e => {
      AudioFX.init();
      AudioFX.setMuted(e.target.checked);
      syncSettingsUI();
      showToast(AudioFX.muted ? '已开启静音' : '已恢复声音');
    });
  }

  if (settingBgmSlider) {
    settingBgmSlider.addEventListener('input', e => {
      AudioFX.init();
      const v = Number(e.target.value) / 100;
      if (AudioFX.muted && v > 0) AudioFX.setMuted(false);
      AudioFX.setBgmVolume(v);
      syncSettingsUI();
    });
  }

  if (settingSfxSlider) {
    settingSfxSlider.addEventListener('input', e => {
      AudioFX.init();
      const v = Number(e.target.value) / 100;
      if (AudioFX.muted && v > 0) AudioFX.setMuted(false);
      AudioFX.setSfxVolume(v);
      syncSettingsUI();
    });
    settingSfxSlider.addEventListener('change', () => {
      AudioFX.resonanceSwitch();
    });
  }

  if (settingCombatBgmToggle) {
    settingCombatBgmToggle.addEventListener('change', e => {
      AudioFX.init();
      AudioFX.setCombatBgmEnabled(e.target.checked);
      syncSettingsUI();
      showToast(e.target.checked ? '已开启：接敌吸引仇恨时自动切入战斗音乐' : '已关闭战斗音乐自动切换（始终保持昼夜探索曲）');
    });
  }

  if (settingFreelookToggle) {
    settingFreelookToggle.addEventListener('change', e => {
      const cur = ctx.getFreeLookMode ? !!ctx.getFreeLookMode() : false;
      if (e.target.checked !== cur && ctx.onToggleCameraMode) {
        ctx.onToggleCameraMode();
      }
      syncSettingsUI();
    });
  }

  if (settingCamSensSlider) {
    settingCamSensSlider.addEventListener('input', e => {
      const sens = Number(e.target.value) / 100;
      ctx.setCameraSensitivity && ctx.setCameraSensitivity(sens);
      syncSettingsUI();
    });
  }

  if (settingBloomToggle) {
    settingBloomToggle.addEventListener('change', e => {
      ctx.setBloomConfig && ctx.setBloomConfig({ enabled: e.target.checked });
      syncSettingsUI();
    });
  }

  if (settingBloomSlider) {
    settingBloomSlider.addEventListener('input', e => {
      const scale = Number(e.target.value) / 100;
      ctx.setBloomConfig && ctx.setBloomConfig({ intensityScale: scale });
      syncSettingsUI();
    });
  }

  [btnQualityHigh, btnQualityLow].forEach(btn => {
    if (!btn) return;
    btn.addEventListener('click', () => {
      const nextTier = btn.getAttribute('data-quality-tier');
      if (!nextTier || !ctx.setQualityTier) return;
      const applied = ctx.setQualityTier(nextTier);
      syncSettingsUI();
      showToast(
        applied === 'high'
          ? '已切换至「高画质 High」：开启 3 级 CSM + GTAO + SMAA'
          : '已切换至「低画质 Low」：2 级 CSM + 关闭 GTAO/SMAA 以提升帧率'
      );
    });
  });

  if (settingsResetBtn) {
    settingsResetBtn.addEventListener('click', () => {
      AudioFX.init();
      AudioFX.setMuted(false);
      AudioFX.setBgmVolume(0.62);
      AudioFX.setSfxVolume(0.88);
      AudioFX.setCombatBgmEnabled(true);
      ctx.setCameraSensitivity && ctx.setCameraSensitivity(1.0);
      ctx.setBloomConfig && ctx.setBloomConfig({ enabled: true, intensityScale: 1.0 });
      ctx.setQualityTier && ctx.setQualityTier('auto');
      syncSettingsUI();
      showToast('已恢复全部默认音频、视角与画面设置');
    });
  }

  document.getElementById('btn-closeup').addEventListener('click', () => {
    const inCloseup = ctx.onToggleCloseup(false);
    syncPhotoFramingLabel(inCloseup);
  });

  document.getElementById('btn-photo').addEventListener('click', () => togglePhotoMode());

  // Photo Mode dock buttons
  document.querySelectorAll('[data-photo-time]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.getAttribute('data-photo-time'));
      gameState.timeMode = idx;
      ctx.onTimeModeChange(idx, false);
      saveProgress();
    });
  });

  document.getElementById('btn-photo-framing').addEventListener('click', () => {
    const inCloseup = ctx.onToggleCloseup(true);
    syncPhotoFramingLabel(inCloseup);
  });

  document.getElementById('btn-photo-reset').addEventListener('click', () => {
    ctx.onResetPhotoView && ctx.onResetPhotoView();
    syncPhotoFramingLabel(true);
  });

  document.getElementById('btn-photo-capture').addEventListener('click', capturePhotoPNG);
  document.getElementById('btn-photo-exit').addEventListener('click', exitPhotoMode);

  // Top-right collapsible More dropdown menu (accessible click + keyboard navigation + light-dismiss)
  if (moreBtn && morePanel) {
    moreBtn.addEventListener('click', e => {
      e.stopPropagation();
      if (isMoreMenuOpen()) closeMoreMenu(false);
      else openMoreMenu(e.detail === 0);
    });

    moreBtn.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        openMoreMenu(true);
      }
    });

    morePanel.addEventListener('keydown', e => {
      const items = [...morePanel.querySelectorAll('[role="menuitem"]')];
      const idx = items.indexOf(document.activeElement);
      if (e.key === 'Escape') {
        e.preventDefault();
        closeMoreMenu(true);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        items[(idx + 1) % items.length].focus({ preventScroll: true });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        items[(idx - 1 + items.length) % items.length].focus({ preventScroll: true });
      } else if (e.key === 'Home') {
        e.preventDefault();
        items[0].focus({ preventScroll: true });
      } else if (e.key === 'End') {
        e.preventDefault();
        items[items.length - 1].focus({ preventScroll: true });
      } else if (e.key === 'Tab') {
        closeMoreMenu(false);
      }
    });

    document.addEventListener('pointerdown', e => {
      if (!isMoreMenuOpen()) return;
      if (!morePanel.contains(e.target) && !moreBtn.contains(e.target)) {
        closeMoreMenu(false);
      }
    });
  }

  // Bottom-left collapsible controls hint
  if (hintToggleBtn) {
    hintToggleBtn.addEventListener('click', () => toggleControlsHint());
  }
  const hintGuideBtn = document.getElementById('btn-hint-guide');
  if (hintGuideBtn) {
    hintGuideBtn.addEventListener('click', () => {
      toggleControlsHint(false);
      toggleModal('modal-help');
    });
  }

  // Primary navigation & More menu items
  document.getElementById('minimap-btn').addEventListener('click', () => toggleModal('modal-map'));
  document.getElementById('btn-open-map').addEventListener('click', () => toggleModal('modal-map'));
  document.getElementById('btn-open-char').addEventListener('click', () => toggleModal('modal-char'));
  document.getElementById('btn-open-gacha').addEventListener('click', () => toggleModal('modal-gacha'));
  document.getElementById('btn-open-help').addEventListener('click', () => toggleModal('modal-help'));
  document.getElementById('btn-open-account').addEventListener('click', () => toggleModal('modal-account'));
  document.getElementById('btn-title-account').addEventListener('click', () => toggleModal('modal-account'));
  document.getElementById('btn-open-settings').addEventListener('click', () => { AudioFX.init(); toggleModal('modal-settings'); });
  const titleSettingsBtn = document.getElementById('btn-title-settings');
  if (titleSettingsBtn) {
    titleSettingsBtn.addEventListener('click', () => { AudioFX.init(); toggleModal('modal-settings'); });
  }
  document.getElementById('btn-open-model').addEventListener('click', () => toggleModal('modal-model'));

  const camModeBtn = document.getElementById('btn-cam-mode');
  if (camModeBtn) {
    camModeBtn.addEventListener('click', () => {
      closeMoreMenu(false);
      ctx.onToggleCameraMode && ctx.onToggleCameraMode();
    });
  }

  // Custom 3D model controls
  document.getElementById('btn-import-glb').addEventListener('click', () => {
    document.getElementById('input-glb-file').click();
  });
  document.getElementById('input-glb-file').addEventListener('change', e => {
    if (e.target.files && e.target.files.length) ctx.onImportModelFiles(e.target.files);
    e.target.value = '';
  });
  document.getElementById('btn-flip-model').addEventListener('click', () => ctx.onFlipModel());
  document.getElementById('model-scale-range').addEventListener('input', e => {
    const val = Number(e.target.value) || 1.0;
    document.getElementById('model-scale-val').textContent = val.toFixed(2) + 'x';
    ctx.onModelScale(val);
  });
  document.getElementById('btn-reset-model').addEventListener('click', () => ctx.onResetModel());

  // Account & save controls
  document.getElementById('btn-acc-login').addEventListener('click', () => {
    const uname = document.getElementById('acc-username').value.trim();
    const pass = document.getElementById('acc-passcode').value.trim();
    if (!uname) { showToast('请先输入账号名'); return; }
    if (pass.length < 4) { showToast('请输入至少 4 位密码以保护账号'); return; }
    const db = readAccountsDB();
    const hash = simpleHash(uname + ':' + pass);
    if (db[uname]) {
      if (db[uname].passHash && db[uname].passHash !== hash) {
        showToast('密码不正确，请重新输入');
        return;
      }
      saveProgress();
      setCurrentAccount(uname);
      db[uname].passHash = hash;
      applySaveDataToState(db[uname].save);
      writeAccountsDB(db);
      ctx.syncWorldFromState();
      saveProgress();
      renderAccountModal();
      showToast(`欢迎回来，${uname}！已恢复你的存档`);
    } else {
      setCurrentAccount(uname);
      const snap = buildSaveSnapshot();
      db[uname] = { passHash: hash, save: snap };
      writeAccountsDB(db);
      try { localStorage.setItem(ACTIVE_ACC_KEY, uname); } catch (e) {}
      updateAccountBadges();
      renderAccountModal();
      showToast(`账号「${uname}」注册成功，当前进度已绑定保存`);
    }
    document.getElementById('acc-passcode').value = '';
  });

  document.getElementById('btn-acc-save-now').addEventListener('click', () => {
    saveProgress();
    renderAccountModal();
    showToast(`账号「${currentAccount}」进度已保存`);
  });

  document.getElementById('btn-copy-code').addEventListener('click', () => {
    const snap = buildSaveSnapshot();
    const code = encodeSaveCode(snap);
    const inp = document.getElementById('acc-code-input');
    inp.value = code;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(code)
        .then(() => showToast('存档码已复制，粘贴到任意设备即可恢复进度'))
        .catch(() => {
          inp.select();
          document.execCommand('copy');
          showToast('存档码已复制到剪贴板');
        });
    } else {
      inp.select();
      document.execCommand('copy');
      showToast('存档码已复制到剪贴板');
    }
  });

  document.getElementById('btn-restore-code').addEventListener('click', () => {
    const raw = document.getElementById('acc-code-input').value.trim();
    if (!raw) { showToast('请先粘贴存档码'); return; }
    try {
      const data = decodeSaveCode(raw);
      if (!data || !data.chars) throw new Error('invalid');
      if (data.account) setCurrentAccount(data.account);
      applySaveDataToState(data);
      ctx.syncWorldFromState();
      saveProgress();
      renderAccountModal();
      showToast(`已成功恢复「${currentAccount}」的存档进度`);
    } catch (e) {
      showToast('存档码格式无效，请检查是否复制完整');
    }
  });

  document.getElementById('btn-export-json').addEventListener('click', () => {
    const snap = buildSaveSnapshot();
    const blob = new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sakura-save-${currentAccount}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('已下载本地存档备份文件 (.json)');
  });

  document.getElementById('btn-import-json-trigger').addEventListener('click', () => {
    document.getElementById('input-import-json').click();
  });

  document.getElementById('input-import-json').addEventListener('change', e => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(String(reader.result || ''));
        if (!data || !data.chars) throw new Error('invalid');
        if (data.account) setCurrentAccount(data.account);
        applySaveDataToState(data);
        ctx.syncWorldFromState();
        saveProgress();
        renderAccountModal();
        showToast(`已导入「${currentAccount}」的存档文件`);
      } catch (err) {
        showToast('存档文件格式不正确');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  });

  // Combat & action buttons
  interactPrompt.addEventListener('click', () => ctx.onInteract());
  document.getElementById('btn-attack').addEventListener('click', () => ctx.onAttack());
  document.getElementById('btn-dash').addEventListener('click', () => ctx.onDash());
  document.getElementById('btn-glide').addEventListener('click', () => ctx.onJumpOrGlide());
  document.getElementById('btn-skill-e').addEventListener('click', () => ctx.onSkillE());
  document.getElementById('btn-skill-q').addEventListener('click', () => ctx.onSkillQ());
  document.getElementById('btn-pull-1').addEventListener('click', () => doGacha(1));
  document.getElementById('btn-pull-10').addEventListener('click', () => doGacha(10));

  document.getElementById('btn-heal-all').addEventListener('click', () => {
    const mapId = getActiveMapId();
    const mapDef = getActiveMapDef();
    const sp = mapDef.defaultSpawn || { x: 0, z: mapId === 'notre_dame' ? 34 : 12, yaw: Math.PI };
    healWholeParty();
    const y = getWalkableFloorY(sp.x, sp.z, mapId);
    ctx.playerGroup.position.set(sp.x, y + 0.15, sp.z);
    ctx.player.yaw = typeof sp.yaw === 'number' ? sp.yaw : Math.PI;
    ctx.player.vy = 0;
    ctx.player.onGround = true;
    ctx.player.gliding = false;
    closeAllModals();
    updateHUD();
    showToast(MAP_UI_COPY[mapId === 'sakura_town' ? 'sakura_town' : 'notre_dame'].healToast);
  });

  document.getElementById('btn-reset-save').addEventListener('click', () => {
    resetGameState(true);
    ctx.syncWorldFromState();
    saveProgress();
    closeAllModals();
    showToast(`账号「${currentAccount}」存档已重置，重新开启旅程`);
  });

  document.querySelectorAll('.close-btn').forEach(btn => {
    btn.addEventListener('click', closeAllModals);
  });

  document.querySelectorAll('.modal-backdrop').forEach(bd => {
    bd.addEventListener('click', e => {
      if (e.target === bd) closeAllModals();
    });
  });

  return {
    isAnyModalOpen,
    isPhotoMode,
    isMoreMenuOpen,
    closeMoreMenu,
    toggleControlsHint,
    enterPhotoMode,
    exitPhotoMode,
    togglePhotoMode,
    capturePhotoPNG,
    syncTimeModeUI,
    syncSettingsUI,
    syncPhotoFramingLabel,
    syncMapUI,
    updateCathedralIntegrity,
    closeAllModals,
    toggleModal,
    showFloatingText,
    showToast,
    showBurstBanner,
    updateHUD,
    updateDynamicHUD,
    updateAccountBadges,
    updateAtriumStats,
    updateModelUI,
    updateCameraModeBadge,
    updateLoadingProgress,
    setTitleIntroPhase,
    isAtriumOpen,
    isTitleEntering,
    setAtriumOpen,
    updateTitleCursor,
    triggerStartGame,
    completeEnterGame,
    getSelectedModalCharId: () => selectedModalCharId
  };
}
