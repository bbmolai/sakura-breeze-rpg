// Persistent game state, local accounts DB, auto-save, and SAKURA1 save-code codec
// Preserves full backward compatibility with sakura_breeze_accounts_db_v1 & legacy saves

import {
  ACCOUNTS_DB_KEY,
  ACTIVE_ACC_KEY,
  CHARACTER_DEFS,
  LEGACY_KEYS
} from './config.js';

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

export function simpleHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

export function createDefaultState() {
  const chars = {};
  CHARACTER_DEFS.forEach(c => {
    chars[c.id] = {
      unlocked: c.unlockedByDefault,
      level: 1,
      weaponLv: 1,
      constellation: 0,
      hp: c.baseHp,
      energy: 100, // Temporary unlimited Burst Q energy mode
      skillCdLeft: 0
    };
  });
  return {
    started: false,
    activeMapId: 'notre_dame',
    activeCharId: 'gemini',
    gems: 1600,
    coins: 500,
    expBooks: 12,
    pity: 0,
    timeMode: 0,
    unlockedWaypoints: ['plaza', 'nd_parvis'],
    openedChests: [],
    playerPos: { x: 0, y: 0, z: 34, yaw: Math.PI },
    mapPositions: {
      notre_dame: { x: 0, y: 0, z: 34, yaw: Math.PI },
      sakura_town: { x: 0, y: 0, z: 12, yaw: Math.PI }
    },
    savedAt: null,
    chars
  };
}

export let gameState = createDefaultState();
export let currentAccount = '游客存档';

let playerPoseProvider = null;

export function setPlayerPoseProvider(fn) {
  playerPoseProvider = fn;
}

export function setCurrentAccount(name) {
  currentAccount = name;
}

export function resetGameState(keepStarted = true) {
  gameState = createDefaultState();
  gameState.started = keepStarted;
  return gameState;
}

export function readAccountsDB() {
  try {
    const raw = localStorage.getItem(ACCOUNTS_DB_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch (e) {
    // Storage unavailable or corrupted
  }
  return {};
}

export function writeAccountsDB(db) {
  try {
    localStorage.setItem(ACCOUNTS_DB_KEY, JSON.stringify(db));
  } catch (e) {
    // Storage quota or restricted mode
  }
}

export function applySaveDataToState(data) {
  const fresh = createDefaultState();
  fresh.started = gameState.started;
  if (data && data.chars) {
    fresh.gems = typeof data.gems === 'number' ? data.gems : 1600;
    fresh.coins = typeof data.coins === 'number' ? data.coins : 500;
    fresh.expBooks = typeof data.expBooks === 'number' ? data.expBooks : 12;
    fresh.pity = typeof data.pity === 'number' ? data.pity : 0;
    fresh.timeMode = typeof data.timeMode === 'number' ? data.timeMode : 0;
    fresh.activeMapId = (data.activeMapId === 'sakura_town' || data.activeMapId === 'notre_dame')
      ? data.activeMapId
      : 'notre_dame';
    if (Array.isArray(data.unlockedWaypoints) && data.unlockedWaypoints.length) {
      fresh.unlockedWaypoints = Array.from(new Set([...data.unlockedWaypoints, 'plaza', 'nd_parvis']));
    }
    if (Array.isArray(data.openedChests)) {
      fresh.openedChests = [...data.openedChests];
    }
    if (data.mapPositions && typeof data.mapPositions === 'object') {
      if (data.mapPositions.notre_dame && typeof data.mapPositions.notre_dame.x === 'number') {
        fresh.mapPositions.notre_dame = {
          x: data.mapPositions.notre_dame.x,
          y: data.mapPositions.notre_dame.y || 0,
          z: data.mapPositions.notre_dame.z,
          yaw: typeof data.mapPositions.notre_dame.yaw === 'number' ? data.mapPositions.notre_dame.yaw : Math.PI
        };
      }
      if (data.mapPositions.sakura_town && typeof data.mapPositions.sakura_town.x === 'number') {
        fresh.mapPositions.sakura_town = {
          x: data.mapPositions.sakura_town.x,
          y: data.mapPositions.sakura_town.y || 0,
          z: data.mapPositions.sakura_town.z,
          yaw: typeof data.mapPositions.sakura_town.yaw === 'number' ? data.mapPositions.sakura_town.yaw : Math.PI
        };
      }
    } else if (data.playerPos && typeof data.playerPos.x === 'number' && typeof data.playerPos.z === 'number') {
      // Legacy save migration: keep old Sakura Town coordinates safely under sakura_town!
      fresh.mapPositions.sakura_town = {
        x: data.playerPos.x,
        y: typeof data.playerPos.y === 'number' ? data.playerPos.y : 0,
        z: data.playerPos.z,
        yaw: typeof data.playerPos.yaw === 'number' ? data.playerPos.yaw : Math.PI
      };
    }
    fresh.playerPos = { ...fresh.mapPositions[fresh.activeMapId] };
    fresh.savedAt = data.savedAt || null;
    CHARACTER_DEFS.forEach(def => {
      if (data.chars[def.id]) {
        Object.assign(fresh.chars[def.id], data.chars[def.id]);
      }
      fresh.chars[def.id].energy = 100; // Temporary unlimited Burst Q energy mode
    });
    if (fresh.chars[data.activeCharId] && fresh.chars[data.activeCharId].unlocked) {
      fresh.activeCharId = data.activeCharId;
    }
  }
  gameState = fresh;
  return gameState;
}

export function buildSaveSnapshot() {
  const livePos = typeof playerPoseProvider === 'function' ? playerPoseProvider() : null;
  const pos = livePos || gameState.playerPos;
  const nowStr = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  gameState.savedAt = nowStr;
  gameState.playerPos = pos;
  if (!gameState.mapPositions) {
    gameState.mapPositions = {
      notre_dame: { x: 0, y: 0, z: 34, yaw: Math.PI },
      sakura_town: { x: 0, y: 0, z: 12, yaw: Math.PI }
    };
  }
  gameState.mapPositions[gameState.activeMapId || 'notre_dame'] = structuredClone(pos);
  return {
    account: currentAccount,
    activeMapId: gameState.activeMapId || 'notre_dame',
    activeCharId: gameState.activeCharId,
    gems: gameState.gems,
    coins: gameState.coins,
    expBooks: gameState.expBooks,
    pity: gameState.pity,
    timeMode: gameState.timeMode,
    unlockedWaypoints: [...gameState.unlockedWaypoints],
    openedChests: [...gameState.openedChests],
    playerPos: structuredClone(pos),
    mapPositions: structuredClone(gameState.mapPositions),
    savedAt: nowStr,
    chars: structuredClone(gameState.chars)
  };
}

export function loadSave() {
  try {
    const db = readAccountsDB();
    const lastAcc = localStorage.getItem(ACTIVE_ACC_KEY);
    if (lastAcc && db[lastAcc] && db[lastAcc].save) {
      currentAccount = lastAcc;
      applySaveDataToState(db[lastAcc].save);
      return;
    }
    // Migrate legacy v2/v1 save automatically if present
    for (const k of LEGACY_KEYS) {
      const raw = localStorage.getItem(k);
      if (raw) {
        const data = JSON.parse(raw);
        if (data && data.chars) {
          applySaveDataToState(data);
          db[currentAccount] = { passHash: '', save: buildSaveSnapshot() };
          writeAccountsDB(db);
          localStorage.setItem(ACTIVE_ACC_KEY, currentAccount);
          return;
        }
      }
    }
  } catch (e) {
    // Ignore parse errors and use default state
  }
}

export function saveProgress() {
  try {
    const db = readAccountsDB();
    const snap = buildSaveSnapshot();
    if (!db[currentAccount]) db[currentAccount] = { passHash: '', save: snap };
    else db[currentAccount].save = snap;
    writeAccountsDB(db);
    localStorage.setItem(ACTIVE_ACC_KEY, currentAccount);
    const statusEl = document.getElementById('acc-save-status');
    if (statusEl) statusEl.textContent = `已自动保存（${snap.savedAt}）`;
  } catch (e) {
    // Ignore storage failures
  }
}

export function getCharStats(id) {
  const def = CHARACTER_DEFS.find(c => c.id === id) || CHARACTER_DEFS[0];
  const st = gameState.chars[def.id];
  const maxHp = Math.round(def.baseHp * (1 + (st.level - 1) * 0.14) * (1 + st.constellation * 0.08));
  const atk = Math.round((def.baseAtk * (1 + (st.level - 1) * 0.15) + (st.weaponLv - 1) * 18) * (1 + st.constellation * 0.15));
  const crit = Math.min(0.85, def.critRate + (st.weaponLv - 1) * 0.02);
  return { def, st, maxHp, atk, crit };
}

export function healWholeParty() {
  CHARACTER_DEFS.forEach(c => {
    const info = getCharStats(c.id);
    info.st.hp = info.maxHp;
  });
}

export function encodeSaveCode(obj) {
  const json = JSON.stringify(obj);
  const bytes = utf8Encoder.encode(json);
  const chunks = [];
  for (let i = 0; i < bytes.length; i += 0x8000) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
  }
  return 'SAKURA1:' + btoa(chunks.join(''));
}

export function decodeSaveCode(code) {
  const clean = code.trim().replace(/^SAKURA1:/, '');
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return JSON.parse(utf8Decoder.decode(bytes));
}
