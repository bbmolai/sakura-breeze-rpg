// Pro Web Audio API Mixing Engine for Sakura Breeze Town
// - Loads real AI-generated audio assets (Google Flow Music BGM + ElevenLabs SFX) from ./audio/
// - Automatic leading-silence trimmer on decoded SFX buffers for crisp zero-lag action response
// - Master DynamicsCompressor bus (prevents clipping during thunderbolt + beam + crit stacks)
// - Separate persisted BGM & SFX volume buses + smooth BGM ducking during thunderstrikes & Burst Q
// - Seamless 3-track BGM crossfader (Day/Dusk Sakura Breeze <-> Starry Night <-> Combat/Boss Storm)
// - Subtle pitch/rate randomization so rapid combos and impacts stay organic

import { AUDIO_ASSETS } from './config.js';
import { gameState } from './state.js';

const AUDIO_PREFS_KEY = 'sakura_breeze_audio_prefs_v1';
const BGM_MASTER_SCALE = 0.90; // Global -10% BGM trim so exploration & combat music sit comfortably under SFX

// Trim leading silence from tight transient SFX, keep gentle attack swells intact
const NO_TRIM_KEYS = new Set(['beamCharge', 'electroAim', 'beamLoop', 'gacha']);

const BGM_LABELS = {
  day: '樱风海滨 · 昼',
  night: '星夜潮声 · 夜',
  combat: '紫雷星穹 · 战'
};

function loadAudioPrefs() {
  try {
    const raw = localStorage.getItem(AUDIO_PREFS_KEY);
    if (!raw) return { bgmVolume: 0.62, sfxVolume: 0.88, muted: false, combatBgmEnabled: true };
    const p = JSON.parse(raw);
    return {
      bgmVolume: typeof p.bgmVolume === 'number' ? Math.max(0, Math.min(1, p.bgmVolume)) : 0.62,
      sfxVolume: typeof p.sfxVolume === 'number' ? Math.max(0, Math.min(1, p.sfxVolume)) : 0.88,
      muted: !!p.muted,
      combatBgmEnabled: p.combatBgmEnabled !== false
    };
  } catch (e) {
    return { bgmVolume: 0.62, sfxVolume: 0.88, muted: false, combatBgmEnabled: true };
  }
}

function saveAudioPrefs(prefs) {
  try {
    localStorage.setItem(AUDIO_PREFS_KEY, JSON.stringify(prefs));
  } catch (e) {
    // Ignore storage quota errors
  }
}

// Trim leading near-silence from an AudioBuffer so combat SFX fires on frame 0 with zero lag
function trimLeadingSilence(ctx, buffer, threshold = 0.012, maxTrimSec = 0.42) {
  const sr = buffer.sampleRate;
  const maxScan = Math.min(buffer.length - 1, Math.floor(maxTrimSec * sr));
  let firstNonSilent = 0;
  let found = false;

  for (let i = 0; i < maxScan; i++) {
    for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
      if (Math.abs(buffer.getChannelData(ch)[i]) > threshold) {
        firstNonSilent = Math.max(0, i - Math.floor(sr * 0.003)); // keep 3ms pre-transient room
        found = true;
        break;
      }
    }
    if (found) break;
  }

  if (!found || firstNonSilent < Math.floor(sr * 0.008)) return buffer;
  const newLen = Math.max(1, buffer.length - firstNonSilent);
  const trimmed = ctx.createBuffer(buffer.numberOfChannels, newLen, sr);
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    trimmed.getChannelData(ch).set(buffer.getChannelData(ch).subarray(firstNonSilent));
  }
  return trimmed;
}

const initialPrefs = loadAudioPrefs();

export const AudioFX = {
  ctx: null,
  compressor: null,
  masterGain: null,
  sfxBus: null,
  bgmBus: null,
  bgmDuckGain: null,

  muted: initialPrefs.muted,
  bgmVolume: initialPrefs.bgmVolume,
  sfxVolume: initialPrefs.sfxVolume,
  combatBgmEnabled: initialPrefs.combatBgmEnabled,

  sfxBuffers: {},
  sfxLoading: false,
  sfxLoadedCount: 0,
  sfxTotalCount: Object.keys(AUDIO_ASSETS.sfx).length,

  bgmTracks: {},
  bgmInitialized: false,
  activeBgmKey: null,
  desiredBgmKey: 'day',
  bgmHoldCombatTimer: 0,
  bgmDuckHoldTimer: 0,
  bgmDuckLevel: 1.0,
  bgmDuckTarget: 1.0,
  bgmStateListener: null,

  beamLoopHandle: null,
  aimLoopHandle: null,
  lastStoneSfxMs: 0,
  lastGlassSfxMs: 0,
  lastCollapseSfxMs: 0,

  init() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) {
        this.ctx = new AC();
        this.compressor = this.ctx.createDynamicsCompressor();
        this.compressor.threshold.value = -9;
        this.compressor.knee.value = 14;
        this.compressor.ratio.value = 5.5;
        this.compressor.attack.value = 0.004;
        this.compressor.release.value = 0.18;

        this.masterGain = this.ctx.createGain();
        this.sfxBus = this.ctx.createGain();
        this.bgmBus = this.ctx.createGain();
        this.bgmDuckGain = this.ctx.createGain();

        this.sfxBus.connect(this.masterGain);
        this.bgmBus.connect(this.bgmDuckGain);
        this.bgmDuckGain.connect(this.masterGain);
        this.masterGain.connect(this.compressor);
        this.compressor.connect(this.ctx.destination);

        this.applyBusGains();
      }
    }

    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }

    if (!this.sfxLoading) {
      this.preloadAllSfx();
    }
    if (!this.bgmInitialized) {
      this.initBgmTracks();
    }
    this.ensureActiveBgmPlaying();
  },

  applyBusGains() {
    if (!this.ctx || !this.masterGain) return;
    const t = this.ctx.currentTime;
    const masterVal = this.muted ? 0.0001 : 1.0;
    this.masterGain.gain.setTargetAtTime(masterVal, t, 0.025);
    this.sfxBus.gain.setTargetAtTime(this.sfxVolume, t, 0.025);
    this.bgmBus.gain.setTargetAtTime(this.bgmVolume * BGM_MASTER_SCALE, t, 0.04);
  },

  persistAudioPrefs() {
    saveAudioPrefs({
      bgmVolume: this.bgmVolume,
      sfxVolume: this.sfxVolume,
      muted: this.muted,
      combatBgmEnabled: this.combatBgmEnabled
    });
  },

  setMuted(flag) {
    this.muted = !!flag;
    this.persistAudioPrefs();
    this.applyBusGains();
    this.syncFallbackBgmVolumes();
  },

  setBgmVolume(val) {
    this.bgmVolume = Math.max(0, Math.min(1, Number(val)));
    this.persistAudioPrefs();
    this.applyBusGains();
    this.syncFallbackBgmVolumes();
  },

  setSfxVolume(val) {
    this.sfxVolume = Math.max(0, Math.min(1, Number(val)));
    this.persistAudioPrefs();
    this.applyBusGains();
  },

  setCombatBgmEnabled(flag) {
    this.combatBgmEnabled = !!flag;
    if (!this.combatBgmEnabled) {
      this.bgmHoldCombatTimer = 0;
    }
    this.persistAudioPrefs();
  },

  getSettings() {
    return {
      muted: this.muted,
      bgmVolume: this.bgmVolume,
      sfxVolume: this.sfxVolume,
      combatBgmEnabled: this.combatBgmEnabled,
      activeBgmKey: this.activeBgmKey || this.desiredBgmKey,
      activeBgmLabel: BGM_LABELS[this.activeBgmKey || this.desiredBgmKey] || '樱风海滨 · 昼'
    };
  },

  getDebugStatus() {
    const bgmReady = {};
    Object.entries(this.bgmTracks).forEach(([k, tr]) => {
      bgmReady[k] = {
        ready: !!tr.ready,
        playing: !!(tr.el && !tr.el.paused),
        gain: Number((tr.currentMix || 0).toFixed(2))
      };
    });
    return {
      ctxState: this.ctx ? this.ctx.state : 'uninitialized',
      muted: this.muted,
      bgmVolume: this.bgmVolume,
      sfxVolume: this.sfxVolume,
      sfxLoadedCount: this.sfxLoadedCount,
      sfxTotalCount: this.sfxTotalCount,
      loadedSfxKeys: Object.keys(this.sfxBuffers),
      activeBgmKey: this.activeBgmKey,
      bgmTracks: bgmReady
    };
  },

  onBgmStateChange(fn) {
    this.bgmStateListener = fn;
  },

  async preloadAllSfx() {
    if (this.sfxLoading || !this.ctx) return;
    this.sfxLoading = true;
    const entries = Object.entries(AUDIO_ASSETS.sfx);
    await Promise.all(
      entries.map(async ([key, url]) => {
        try {
          const res = await fetch(encodeURI(url));
          if (!res.ok) return;
          const ct = res.headers.get('content-type') || '';
          if (ct.includes('text/html')) return;
          const arr = await res.arrayBuffer();
          const decoded = await this.ctx.decodeAudioData(arr);
          this.sfxBuffers[key] = NO_TRIM_KEYS.has(key)
            ? decoded
            : trimLeadingSilence(this.ctx, decoded);
          this.sfxLoadedCount = Object.keys(this.sfxBuffers).length;
        } catch (e) {
          // Asset missing or unreadable — skip silently without spamming errors
        }
      })
    );
  },

  initBgmTracks() {
    this.bgmInitialized = true;
    Object.entries(AUDIO_ASSETS.bgm).forEach(([key, url]) => {
      const el = new Audio();
      el.src = encodeURI(url);
      el.loop = true;
      el.preload = 'auto';
      el.crossOrigin = 'anonymous';
      el.volume = 1.0;

      const track = {
        key,
        el,
        gainNode: null,
        usingWebAudio: false,
        ready: false,
        failed: false,
        currentMix: 0,
        targetMix: 0
      };

      el.addEventListener('canplay', () => {
        track.ready = true;
        this.ensureActiveBgmPlaying();
      });
      el.addEventListener('error', () => {
        track.failed = true;
      });

      if (this.ctx && this.bgmBus) {
        try {
          const srcNode = this.ctx.createMediaElementSource(el);
          const g = this.ctx.createGain();
          g.gain.value = 0.0;
          srcNode.connect(g);
          g.connect(this.bgmBus);
          track.gainNode = g;
          track.usingWebAudio = true;
        } catch (e) {
          track.usingWebAudio = false;
          el.volume = 0.0;
        }
      } else {
        el.volume = 0.0;
      }

      this.bgmTracks[key] = track;
    });
  },

  syncFallbackBgmVolumes() {
    Object.values(this.bgmTracks).forEach(tr => {
      if (!tr.usingWebAudio && tr.el) {
        tr.el.volume = this.muted ? 0 : Math.max(0, Math.min(1, tr.currentMix * this.bgmVolume * BGM_MASTER_SCALE * this.bgmDuckLevel));
      }
    });
  },

  ensureActiveBgmPlaying() {
    if (!this.bgmInitialized) return;
    const key = this.desiredBgmKey || 'day';
    const tr = this.bgmTracks[key];
    if (!tr || tr.failed) return;
    if (tr.el.paused && (gameState.started || this.activeBgmKey)) {
      const p = tr.el.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    }
  },

  markCombatActivity(duration = 2.0) {
    if (!this.combatBgmEnabled) return;
    this.bgmHoldCombatTimer = Math.max(this.bgmHoldCombatTimer, Math.min(2.4, duration));
  },

  duckBgm(targetLevel = 0.30, holdSeconds = 0.75) {
    this.bgmDuckTarget = Math.min(this.bgmDuckTarget, Math.max(0.18, targetLevel));
    this.bgmDuckHoldTimer = Math.max(this.bgmDuckHoldTimer, holdSeconds);
  },

  // Called per-frame from main.js to drive smooth BGM crossfades and thunder ducking
  // Combat BGM ONLY plays when actively drawing monster aggro or engaged in combat, fading back within ~2s after combat ends!
  update(dt, { timeMode = 0, inAggro = false, inBurst = false, started = false } = {}) {
    if (!this.bgmInitialized) return;

    if (this.bgmHoldCombatTimer > 0) {
      this.bgmHoldCombatTimer = Math.max(0, this.bgmHoldCombatTimer - dt);
    }

    // Hold BGM ducked during Burst Q storm, then breathe back up smoothly
    if (inBurst) {
      this.bgmDuckTarget = 0.28;
      this.bgmDuckHoldTimer = Math.max(this.bgmDuckHoldTimer, 0.35);
    } else if (this.bgmDuckHoldTimer > 0) {
      this.bgmDuckHoldTimer = Math.max(0, this.bgmDuckHoldTimer - dt);
    } else {
      this.bgmDuckTarget = 1.0;
    }

    const duckRate = this.bgmDuckTarget < this.bgmDuckLevel ? 9.5 : 1.8;
    this.bgmDuckLevel += (this.bgmDuckTarget - this.bgmDuckLevel) * Math.min(1, dt * duckRate);
    if (this.ctx && this.bgmDuckGain) {
      this.bgmDuckGain.gain.setTargetAtTime(this.bgmDuckLevel, this.ctx.currentTime, 0.04);
    }

    // Decide desired BGM track: STRICTLY enter combat BGM only on live enemy aggro or active hit/hurt exchange!
    let nextKey = (timeMode === 2) ? 'night' : 'day';
    if (started && this.combatBgmEnabled && (inAggro || this.bgmHoldCombatTimer > 0)) {
      nextKey = 'combat';
    }
    // Graceful fallback if combat track isn't loaded yet
    if (this.bgmTracks[nextKey] && this.bgmTracks[nextKey].failed) {
      nextKey = this.bgmTracks.day && !this.bgmTracks.day.failed ? 'day' : nextKey;
    }

    if (nextKey !== this.desiredBgmKey) {
      this.desiredBgmKey = nextKey;
    }

    if (started && this.activeBgmKey !== nextKey) {
      this.activeBgmKey = nextKey;
      if (this.bgmStateListener) {
        this.bgmStateListener(nextKey, BGM_LABELS[nextKey] || '樱风海滨 · 昼');
      }
    }

    // Crossfade track gains smoothly over ~1.8s
    const fadeSpeed = 0.65;
    Object.values(this.bgmTracks).forEach(tr => {
      if (tr.failed) return;
      const isActive = started && tr.key === this.desiredBgmKey;
      tr.targetMix = isActive ? 1.0 : 0.0;

      if (isActive && tr.el.paused && this.ctx && this.ctx.state === 'running') {
        const p = tr.el.play();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }

      if (tr.currentMix < tr.targetMix) {
        tr.currentMix = Math.min(tr.targetMix, tr.currentMix + dt * fadeSpeed);
      } else if (tr.currentMix > tr.targetMix) {
        tr.currentMix = Math.max(tr.targetMix, tr.currentMix - dt * fadeSpeed);
      }

      if (tr.usingWebAudio && tr.gainNode && this.ctx) {
        tr.gainNode.gain.setTargetAtTime(tr.currentMix, this.ctx.currentTime, 0.05);
      } else {
        tr.el.volume = this.muted ? 0 : Math.max(0, Math.min(1, tr.currentMix * this.bgmVolume * BGM_MASTER_SCALE * this.bgmDuckLevel));
      }

      // Pause silent inactive tracks to save CPU
      if (!isActive && tr.currentMix <= 0.005 && !tr.el.paused) {
        tr.el.pause();
      }
    });
  },

  // Play a decoded SFX buffer with optional pitch randomization, gain, & duration cap
  playSfx(key, { vol = 0.9, rate = 1.0, jitter = 0.05, maxDur = 0 } = {}) {
    if (this.muted || !this.ctx || !this.sfxBus) return false;
    const buf = this.sfxBuffers[key];
    if (!buf) return false;
    try {
      const t = this.ctx.currentTime;
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      const pitchVar = jitter > 0 ? (1 + (Math.random() - 0.5) * 2 * jitter) : 1;
      src.playbackRate.value = Math.max(0.5, Math.min(2.0, rate * pitchVar));

      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(Math.max(0.001, vol), t);
      if (maxDur > 0 && maxDur < buf.duration) {
        gain.gain.setValueAtTime(Math.max(0.001, vol), t + Math.max(0.02, maxDur - 0.08));
        gain.gain.exponentialRampToValueAtTime(0.0008, t + maxDur);
      }

      src.connect(gain);
      gain.connect(this.sfxBus);
      src.start(t);
      if (maxDur > 0 && maxDur < buf.duration) {
        src.stop(t + maxDur + 0.02);
      }
      return true;
    } catch (e) {
      return false;
    }
  },

  // Start a smoothly looping buffer handle (used for Burst Q sustained lightning beam & Hold-E aim hum)
  startLoopHandle(key, { vol = 0.85, fadeIn = 0.08, loopStartFrac = 0.10, loopEndFrac = 0.88 } = {}) {
    if (this.muted || !this.ctx || !this.sfxBus) return null;
    const buf = this.sfxBuffers[key];
    if (!buf) return null;
    try {
      const t = this.ctx.currentTime;
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      if (buf.duration > 0.6) {
        src.loopStart = buf.duration * loopStartFrac;
        src.loopEnd = buf.duration * loopEndFrac;
      }

      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(vol, t + fadeIn);

      src.connect(gain);
      gain.connect(this.sfxBus);
      src.start(t);
      return { src, gain };
    } catch (e) {
      return null;
    }
  },

  stopLoopHandle(handle, fadeOut = 0.16) {
    if (!handle || !this.ctx) return;
    try {
      const t = this.ctx.currentTime;
      handle.gain.gain.cancelScheduledValues(t);
      handle.gain.gain.setValueAtTime(Math.max(0.001, handle.gain.gain.value), t);
      handle.gain.gain.exponentialRampToValueAtTime(0.0008, t + fadeOut);
      handle.src.stop(t + fadeOut + 0.03);
    } catch (e) {
      // Ignore already stopped sources
    }
  },

  // Minimal clean fallback tone ONLY if an audio file has not been generated yet
  tone(freq, dur, type = 'sine', vol = 0.05, slide = null) {
    if (this.muted || !this.ctx || !this.sfxBus) return;
    try {
      const t = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t);
      if (slide) osc.frequency.exponentialRampToValueAtTime(Math.max(20, slide), t + dur);
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(vol, t + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0008, t + dur);
      osc.connect(gain);
      gain.connect(this.sfxBus);
      osc.start(t);
      osc.stop(t + dur + 0.02);
    } catch (e) {}
  },

  // ===========================================================================
  // GAMEPLAY SOUND EVENT API (18+ bespoke ElevenLabs SFX cues)
  // ===========================================================================

  electroOrb(step = 0) {
    const rates = [0.96, 1.04, 1.12, 0.92];
    if (!this.playSfx('electroOrb', { vol: 0.78, rate: rates[step % 4], jitter: 0.04 })) {
      this.tone(540 + step * 80, 0.10, 'triangle', 0.04, 240);
    }
  },

  electroChain() {
    if (!this.playSfx('electroChain', { vol: 0.72, rate: 1.0, jitter: 0.09 })) {
      this.tone(920, 0.10, 'triangle', 0.035, 360);
    }
  },

  electroStar() {
    if (!this.playSfx('electroStar', { vol: 0.88, rate: 1.0, jitter: 0.04 })) {
      this.tone(300, 0.20, 'triangle', 0.05, 90);
    }
  },

  electroAim() {
    this.stopAimLoop();
    this.aimLoopHandle = this.startLoopHandle('electroAim', {
      vol: 0.62,
      fadeIn: 0.12,
      loopStartFrac: 0.15,
      loopEndFrac: 0.85
    });
    if (!this.aimLoopHandle) {
      this.tone(360, 0.16, 'sine', 0.035, 520);
    }
  },

  stopAimLoop() {
    if (this.aimLoopHandle) {
      this.stopLoopHandle(this.aimLoopHandle, 0.12);
      this.aimLoopHandle = null;
    }
  },

  thunderStrike() {
    this.stopAimLoop();
    this.duckBgm(0.32, 0.85);
    if (!this.playSfx('thunderStrike', { vol: 1.05, rate: 1.0, jitter: 0.04 })) {
      this.tone(180, 0.35, 'triangle', 0.07, 45);
    }
  },

  beamCharge() {
    this.stopAimLoop();
    this.duckBgm(0.28, 1.15);
    if (!this.playSfx('beamCharge', { vol: 0.94, rate: 0.94, jitter: 0.02, maxDur: 1.15 })) {
      this.tone(220, 0.95, 'triangle', 0.05, 860);
    }
  },

  startBeamLoop() {
    this.stopBeamLoop();
    this.duckBgm(0.26, 2.5);
    // Ignition punch + continuous roaring purple lightning cannon loop
    this.playSfx('thunderStrike', { vol: 0.68, rate: 1.12, jitter: 0.03, maxDur: 0.85 });
    this.beamLoopHandle = this.startLoopHandle('beamLoop', {
      vol: 0.96,
      fadeIn: 0.07,
      loopStartFrac: 0.12,
      loopEndFrac: 0.86
    });
  },

  stopBeamLoop() {
    if (this.beamLoopHandle) {
      this.stopLoopHandle(this.beamLoopHandle, 0.16);
      this.beamLoopHandle = null;
    }
  },

  beamOverload() {
    this.stopBeamLoop();
    this.duckBgm(0.30, 0.90);
    if (!this.playSfx('beamOverload', { vol: 1.05, rate: 1.0, jitter: 0.03 })) {
      this.tone(160, 0.36, 'triangle', 0.06, 48);
    }
  },

  slash(step = 0) {
    const rate = 0.94 + (step % 3) * 0.08;
    if (!this.playSfx('slash', { vol: 0.82, rate, jitter: 0.05 })) {
      this.tone(360 + step * 95, 0.12, 'triangle', 0.05, 160);
    }
  },

  hit(crit = false) {
    this.markCombatActivity(2.0);
    if (crit) {
      if (!this.playSfx('hitCrit', { vol: 0.88, rate: 1.0, jitter: 0.05 })) {
        this.tone(680, 0.12, 'triangle', 0.05, 220);
      }
    } else {
      if (!this.playSfx('hit', { vol: 0.72, rate: 1.0, jitter: 0.08 })) {
        this.tone(420, 0.10, 'triangle', 0.04, 180);
      }
    }
  },

  skill() {
    this.duckBgm(0.55, 0.45);
    if (!this.playSfx('skill', { vol: 0.90, rate: 1.0, jitter: 0.04 })) {
      this.tone(520, 0.30, 'triangle', 0.06, 860);
    }
  },

  burst() {
    this.duckBgm(0.35, 1.1);
    if (!this.playSfx('burst', { vol: 0.98, rate: 1.0, jitter: 0.03 })) {
      this.tone(440, 0.45, 'triangle', 0.06, 880);
    }
  },

  dash() {
    if (!this.playSfx('dash', { vol: 0.42, rate: 1.06, jitter: 0.04, maxDur: 0.34 })) {
      this.tone(360, 0.10, 'sine', 0.025, 620);
    }
  },

  perfectDodge() {
    this.duckBgm(0.40, 0.55);
    if (!this.playSfx('perfectDodge', { vol: 0.94, rate: 1.0, jitter: 0.02 })) {
      this.tone(1180, 0.32, 'sine', 0.05, 1760);
    }
  },

  jumpGlide(isGlide = false) {
    const rate = isGlide ? 1.12 : 0.94;
    if (!this.playSfx('jumpGlide', { vol: isGlide ? 0.78 : 0.62, rate, jitter: 0.04 })) {
      this.tone(isGlide ? 480 : 320, 0.16, 'sine', 0.04, isGlide ? 680 : 500);
    }
  },

  playerHurt() {
    this.markCombatActivity(2.2);
    if (!this.playSfx('playerHurt', { vol: 0.85, rate: 1.0, jitter: 0.05 })) {
      this.tone(180, 0.16, 'triangle', 0.05, 85);
    }
  },

  chest() {
    if (!this.playSfx('chest', { vol: 0.88, rate: 1.0, jitter: 0.02 })) {
      this.tone(659, 0.28, 'sine', 0.05, 1046);
    }
  },

  resonanceSwitch() {
    if (!this.playSfx('resonanceSwitch', { vol: 0.82, rate: 1.0, jitter: 0.04 })) {
      this.tone(587, 0.18, 'triangle', 0.04, 880);
    }
  },

  gacha(r5 = false) {
    this.duckBgm(0.45, 1.2);
    if (!this.playSfx('gacha', { vol: r5 ? 0.98 : 0.84, rate: r5 ? 1.04 : 0.95, jitter: 0.02 })) {
      this.tone(523, 0.35, 'triangle', 0.05, 1046);
    }
  },

  // Architectural Destruction Audio (never triggers combat BGM on empty destruction!)
  stoneShatter(intensity = 1.0) {
    const now = performance.now();
    if (now - this.lastStoneSfxMs < 90) return;
    this.lastStoneSfxMs = now;
    const v = Math.max(0.32, Math.min(1.05, 0.72 * intensity));
    if (!this.playSfx('stoneShatter', { vol: v, rate: 0.96, jitter: 0.12 })) {
      this.tone(110, 0.22, 'triangle', 0.05 * intensity, 42);
    }
  },

  glassShatter(intensity = 1.0) {
    const now = performance.now();
    if (now - this.lastGlassSfxMs < 100) return;
    this.lastGlassSfxMs = now;
    const v = Math.max(0.38, Math.min(1.0, 0.76 * intensity));
    if (!this.playSfx('glassShatter', { vol: v, rate: 1.02, jitter: 0.10 })) {
      this.tone(1820, 0.18, 'triangle', 0.04 * intensity, 760);
    }
  },

  collapseRumble(intensity = 1.0) {
    const now = performance.now();
    if (now - this.lastCollapseSfxMs < 450) return;
    this.lastCollapseSfxMs = now;
    this.duckBgm(0.42, 1.05);
    const v = Math.max(0.45, Math.min(1.08, 0.88 * intensity));
    if (!this.playSfx('collapseRumble', { vol: v, rate: 0.95, jitter: 0.08 })) {
      this.tone(68, 0.55, 'sawtooth', 0.05 * intensity, 34);
    }
  },

  // ===========================================================================
  // GOTHIC CATHEDRAL TITLE SCREEN SYNTHESIZED AUDIO (Pure Web Audio API)
  // ===========================================================================

  // Subtle crystalline celesta/harp overtone shimmer for hover & Atrium drawer shifts
  cathedralChime(step = -1) {
    if (this.muted) return;
    const nowMs = performance.now();
    if (this._lastCathedralChimeMs && nowMs - this._lastCathedralChimeMs < 75) return;
    this._lastCathedralChimeMs = nowMs;

    // Never force AudioContext creation on passive hover before first user gesture
    if (!this.ctx || !this.sfxBus || this.ctx.state !== 'running') return;

    try {
      const t = this.ctx.currentTime;
      const notes = [587.33, 659.25, 783.99, 880.0, 1046.5]; // D5, E5, G5, A5, C6
      const idx = step >= 0
        ? (step % notes.length)
        : Math.floor(Math.random() * notes.length);
      const baseFreq = notes[idx];

      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(3400, t);
      filter.frequency.exponentialRampToValueAtTime(1150, t + 0.72);
      filter.Q.value = 0.7;

      const bus = this.ctx.createGain();
      bus.gain.setValueAtTime(0.0008, t);
      bus.gain.linearRampToValueAtTime(0.082, t + 0.011);
      bus.gain.exponentialRampToValueAtTime(0.0006, t + 0.82);

      filter.connect(bus);
      bus.connect(this.sfxBus);

      // Crystalline fundamental + delicate slightly-detuned bell overtone + airy fifth echo
      const partials = [
        { freq: baseFreq, type: 'sine', amp: 0.62, delay: 0, dur: 0.78 },
        { freq: baseFreq * 2.003, type: 'triangle', amp: 0.22, delay: 0.004, dur: 0.52 },
        { freq: baseFreq * 3.007, type: 'sine', amp: 0.09, delay: 0.008, dur: 0.34 },
        { freq: baseFreq * 1.5, type: 'sine', amp: 0.16, delay: 0.095, dur: 0.68 }
      ];

      partials.forEach(p => {
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = p.type;
        osc.frequency.setValueAtTime(p.freq, t + p.delay);
        g.gain.setValueAtTime(0.0005, t + p.delay);
        g.gain.linearRampToValueAtTime(p.amp, t + p.delay + 0.012);
        g.gain.exponentialRampToValueAtTime(0.0005, t + p.delay + p.dur);
        osc.connect(g);
        g.connect(filter);
        osc.start(t + p.delay);
        osc.stop(t + p.delay + p.dur + 0.04);
      });
    } catch (e) {}
  },

  // Deep resonant Notre-Dame Bourdon cathedral bell + airy starlight harmonic swell
  cathedralEnter() {
    if (this.muted) return;
    if (!this.ctx) this.init();
    if (!this.ctx || !this.sfxBus) return;
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }

    try {
      const t = this.ctx.currentTime;
      this.duckBgm(0.52, 1.45);

      // 1. Deep Bourdon Cathedral Bell (D3 strike = 146.83 Hz with authentic bell minor-third partial)
      const bellFilter = this.ctx.createBiquadFilter();
      bellFilter.type = 'lowpass';
      bellFilter.frequency.setValueAtTime(2400, t);
      bellFilter.frequency.exponentialRampToValueAtTime(760, t + 2.6);
      bellFilter.Q.value = 0.85;

      const bellMaster = this.ctx.createGain();
      bellMaster.gain.setValueAtTime(0.001, t);
      bellMaster.gain.linearRampToValueAtTime(0.24, t + 0.018);
      bellMaster.gain.exponentialRampToValueAtTime(0.0008, t + 2.95);
      bellFilter.connect(bellMaster);
      bellMaster.connect(this.sfxBus);

      const f0 = 146.83; // D3 Bourdon strike
      const bellPartials = [
        { ratio: 0.5,   amp: 0.52, dur: 2.85, type: 'sine' },     // Hum (D2)
        { ratio: 1.0,   amp: 0.68, dur: 2.55, type: 'sine' },     // Prime (D3)
        { ratio: 1.189, amp: 0.36, dur: 1.95, type: 'sine' },     // Minor third tierce (F3)
        { ratio: 1.498, amp: 0.28, dur: 1.65, type: 'triangle' }, // Fifth quint (A3)
        { ratio: 2.002, amp: 0.24, dur: 1.45, type: 'sine' },     // Nominal octave (D4)
        { ratio: 2.756, amp: 0.12, dur: 0.95, type: 'sine' }      // Shimmer upper partial
      ];

      bellPartials.forEach(p => {
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = p.type;
        osc.frequency.setValueAtTime(f0 * p.ratio, t);
        g.gain.setValueAtTime(0.0005, t);
        g.gain.linearRampToValueAtTime(p.amp, t + 0.014);
        g.gain.exponentialRampToValueAtTime(0.0005, t + p.dur);
        osc.connect(g);
        g.connect(bellFilter);
        osc.start(t);
        osc.stop(t + p.dur + 0.05);
      });

      // 2. Ethereal Starlight Harmonic Swell (slow-blooming open fifth/ninth veil)
      const swellFilter = this.ctx.createBiquadFilter();
      swellFilter.type = 'bandpass';
      swellFilter.frequency.setValueAtTime(720, t);
      swellFilter.frequency.exponentialRampToValueAtTime(2100, t + 0.95);
      swellFilter.frequency.exponentialRampToValueAtTime(980, t + 2.35);
      swellFilter.Q.value = 0.65;

      const swellMaster = this.ctx.createGain();
      swellMaster.gain.setValueAtTime(0.0006, t);
      swellMaster.gain.linearRampToValueAtTime(0.095, t + 0.42);
      swellMaster.gain.exponentialRampToValueAtTime(0.0006, t + 2.45);
      swellFilter.connect(swellMaster);
      swellMaster.connect(this.sfxBus);

      const chord = [293.66, 440.0, 587.33, 659.25, 880.0]; // D4, A4, D5, E5, A5
      chord.forEach((freq, i) => {
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = i % 2 === 0 ? 'sine' : 'triangle';
        osc.frequency.setValueAtTime(freq * 0.997, t + 0.04 * i);
        osc.frequency.linearRampToValueAtTime(freq, t + 0.55 + 0.04 * i);
        g.gain.setValueAtTime(0.0005, t + 0.04 * i);
        g.gain.linearRampToValueAtTime(0.22 / (1 + i * 0.22), t + 0.46 + 0.04 * i);
        g.gain.exponentialRampToValueAtTime(0.0005, t + 2.35);
        osc.connect(g);
        g.connect(swellFilter);
        osc.start(t + 0.04 * i);
        osc.stop(t + 2.42);
      });

      // 3. Soft Airy Nave Breath (band-filtered silk wind shimmer)
      if (!this._cathedralAirBuffer) {
        const len = Math.floor(this.ctx.sampleRate * 1.9);
        const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
        const data = buf.getChannelData(0);
        let prev = 0;
        for (let i = 0; i < len; i++) {
          const white = Math.random() * 2 - 1;
          prev = (prev + 0.08 * white) / 1.08;
          data[i] = prev * 2.2;
        }
        this._cathedralAirBuffer = buf;
      }

      const airSrc = this.ctx.createBufferSource();
      airSrc.buffer = this._cathedralAirBuffer;
      const airFilter = this.ctx.createBiquadFilter();
      airFilter.type = 'bandpass';
      airFilter.frequency.setValueAtTime(640, t);
      airFilter.frequency.exponentialRampToValueAtTime(1850, t + 0.72);
      airFilter.frequency.exponentialRampToValueAtTime(820, t + 1.85);
      airFilter.Q.value = 1.4;

      const airGain = this.ctx.createGain();
      airGain.gain.setValueAtTime(0.0005, t);
      airGain.gain.linearRampToValueAtTime(0.055, t + 0.36);
      airGain.gain.exponentialRampToValueAtTime(0.0005, t + 1.88);

      airSrc.connect(airFilter);
      airFilter.connect(airGain);
      airGain.connect(this.sfxBus);
      airSrc.start(t);
      airSrc.stop(t + 1.9);
    } catch (e) {}
  }
};
