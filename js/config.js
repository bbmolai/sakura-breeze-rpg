// Core game configuration, world definitions, lighting themes, and terrain math

export const ACCOUNTS_DB_KEY = 'sakura_breeze_accounts_db_v1';
export const ACTIVE_ACC_KEY = 'sakura_breeze_active_account';
export const LEGACY_KEYS = ['sakura_breeze_openworld_v2', 'sakura_breeze_openworld_v1'];

// Official Gemini 3D FBX model & Mixamo locomotion animation manifest
export const GEMINI_ASSETS = {
  baseModel: './models/Female Basic Locomotion Pack/20261219221718_057a0286.fbx',
  targetHeight: 1.72,
  animations: {
    idle: './models/Female Basic Locomotion Pack/idle.fbx',
    walk: './models/Female Basic Locomotion Pack/walking.fbx',
    run: './models/Female Basic Locomotion Pack/running.fbx',
    jump: './models/Female Basic Locomotion Pack/jump.fbx',
    strafeLeft: './models/Female Basic Locomotion Pack/left strafe.fbx',
    strafeRight: './models/Female Basic Locomotion Pack/right strafe.fbx',
    sprint: './models/Fast Run.fbx',
    stop: './models/Run To Stop.fbx'
  },
  // Optional user-added Mixamo clips (silently probed; skipped without UI errors if absent)
  optionalAnimations: {
    attack: './models/attack.fbx',
    skill: './models/skill.fbx',
    glide: './models/glide.fbx'
  }
};

// Original AI-generated audio assets (Google Flow Music BGM + ElevenLabs SFX)
export const AUDIO_ASSETS = {
  bgm: {
    day: './audio/bgm_day_sakura.mp3',
    night: './audio/bgm_night_starlight.mp3',
    combat: './audio/bgm_combat_storm.mp3'
  },
  sfx: {
    electroOrb: './audio/sfx_electro_orb.mp3',
    electroChain: './audio/sfx_electro_chain.mp3',
    electroStar: './audio/sfx_electro_star.mp3',
    electroAim: './audio/sfx_electro_aim.mp3',
    thunderStrike: './audio/sfx_thunder_strike.mp3',
    beamCharge: './audio/sfx_beam_charge.mp3',
    beamLoop: './audio/sfx_beam_loop.mp3',
    beamOverload: './audio/sfx_beam_overload.mp3',
    slash: './audio/sfx_melee_slash.mp3',
    hit: './audio/sfx_hit_impact.mp3',
    hitCrit: './audio/sfx_hit_crit.mp3',
    skill: './audio/sfx_skill_cast.mp3',
    burst: './audio/sfx_burst_cast.mp3',
    dash: './audio/sfx_dash.mp3?v=3',
    perfectDodge: './audio/sfx_perfect_dodge.mp3',
    jumpGlide: './audio/sfx_jump_glide.mp3',
    playerHurt: './audio/sfx_player_hurt.mp3',
    chest: './audio/sfx_chest_unlock.mp3',
    resonanceSwitch: './audio/sfx_form_switch.mp3',
    gacha: './audio/sfx_gacha_reveal.mp3',
    stoneShatter: './audio/sfx_stone_shatter.mp3',
    glassShatter: './audio/sfx_glass_shatter.mp3',
    collapseRumble: './audio/sfx_collapse_rumble.mp3'
  }
};

// Multi-map world registry (default: Notre-Dame de Paris destructible cathedral!)
export const MAP_DEFS = {
  notre_dame: {
    id: 'notre_dame',
    name: '巴黎圣母院',
    subtitle: '塞纳星穹圣殿 · 真物理可破坏',
    defaultSpawn: { x: 0, y: 0, z: 34, yaw: Math.PI },
    defaultWaypoint: 'nd_parvis',
    bounds: { minX: -56, maxX: 56, minZ: -64, maxZ: 88 },
    destructible: true
  },
  sakura_town: {
    id: 'sakura_town',
    name: '樱风海滨小镇',
    subtitle: '樱花海岸 · 治愈开放岛屿',
    defaultSpawn: { x: 0, y: 0, z: 12, yaw: Math.PI },
    defaultWaypoint: 'plaza',
    bounds: { minX: -94, maxX: 94, minZ: -94, maxZ: 72 },
    destructible: false
  }
};

let activeMapId = 'notre_dame';

export function getActiveMapId() {
  return activeMapId;
}

export function setActiveMapId(id) {
  if (id && MAP_DEFS[id]) {
    activeMapId = id;
  }
  return activeMapId;
}

export function getActiveMapDef() {
  return MAP_DEFS[activeMapId] || MAP_DEFS.notre_dame;
}

// Gemini's 5 Starlight Resonance Forms (preserves legacy IDs for 100% save compatibility)
export const CHARACTER_DEFS = [
  {
    id: 'gemini',
    name: '雷 · 星穹',
    shortName: '星雷',
    title: '杰米妮 · 紫雷星穹形态',
    element: '雷 · 星穹',
    icon: 'bolt',
    weaponType: 'scepter',
    weaponName: '双子星辉法杖',
    vfxTheme: 'electro',
    rarity: 5,
    color: '#c084fc',
    hairColor: 0x8b5cf6,
    hairTipColor: 0xe879f9,
    outfitColor: 0xf1edfb,
    accentColor: 0x6d28d9,
    trimColor: 0xe879f9,
    rimTint: 0xd8b4fe,
    eyeTop: '#6d28d9',
    eyeBottom: '#c084fc',
    hairStyle: 'gemini',
    hasHalo: true,
    baseHp: 1360,
    baseAtk: 142,
    critRate: 0.32,
    skillName: '天穹落雷',
    skillDesc: '点按智能锁敌瞬发紫霄天雷，长按 E 展开紫雷瞄准纹阵手动选点！造成 295% 范围紫雷伤、麻痹敌阵并附加 6 秒「感电雷印」（普攻紫雷命中触发跳跃电链与回能）。',
    skillCd: 4.5,
    burstName: '星穹煌雷炮',
    burstDesc: '法杖化作紫电消散，杰米妮缓缓凌空浮起、单手笔直前伸于掌前凝聚高密度雷霆（1.0 秒），随后单手轰出持续 2.5 秒可转向扫射的庞大紫雷洪流！伴随天降紫雷雨，霸体减伤并恢复 25% 生命，收尾连环紫雷引爆（Shift 可提前中断）。',
    unlockedByDefault: true
  },
  {
    id: 'haruka',
    name: '樱风 · 剑舞',
    shortName: '樱风',
    title: '杰米妮 · 樱刃流风形态',
    element: '风 · 樱',
    icon: 'sakura',
    weaponType: 'katana',
    weaponName: '樱吹雪流风刃',
    vfxTheme: 'sakura',
    rarity: 4,
    color: '#ff7eb3',
    hairColor: 0xff8fbd,
    hairTipColor: 0xffd1e6,
    outfitColor: 0xf6eaf0,
    accentColor: 0x3b82f6,
    trimColor: 0xffd1e6,
    rimTint: 0xffb8d9,
    eyeTop: '#db2777',
    eyeBottom: '#f472b6',
    hairStyle: 'twintail',
    hasHalo: true,
    baseHp: 1100,
    baseAtk: 105,
    critRate: 0.22,
    skillName: '樱吹雪斩',
    skillDesc: '浮游樱刃回旋卷起花瓣龙卷，对周围敌人造成 220% 攻击力的清风樱刃伤害。',
    skillCd: 5,
    burstName: '万樱落华',
    burstDesc: '以樱纹法阵召唤漫天樱瓣飓风，对大范围敌人造成 480% 攻击力的华丽连斩！',
    unlockedByDefault: true
  },
  {
    id: 'rin',
    name: '碧海 · 星愈',
    shortName: '碧海',
    title: '杰米妮 · 潮汐治愈形态',
    element: '水 · 治愈',
    icon: 'wave',
    weaponType: 'chalice',
    weaponName: '碧海星穹仪',
    vfxTheme: 'ocean',
    rarity: 4,
    color: '#38bdf8',
    hairColor: 0x67d4ff,
    hairTipColor: 0xbae6fd,
    outfitColor: 0xdceef8,
    accentColor: 0x0284c7,
    trimColor: 0x7dd3fc,
    rimTint: 0x8be4ff,
    eyeTop: '#0369a1',
    eyeBottom: '#38bdf8',
    hairStyle: 'bob',
    hasHalo: true,
    baseHp: 1250,
    baseAtk: 92,
    critRate: 0.18,
    skillName: '潮汐水环',
    skillDesc: '展开治愈水纹星阵与晶莹气泡光幕，造成 175% 范围伤害并恢复 30% 最大生命值！',
    skillCd: 6,
    burstName: '碧海星穹',
    burstDesc: '唤起宁静星海浪潮与治愈水泡流光，造成 390% 范围伤害并恢复 50% 生命值！',
    unlockedByDefault: true
  },
  {
    id: 'hizuki',
    name: '绯月 · 业炎',
    shortName: '绯月',
    title: '杰米妮 · 神社红莲形态',
    element: '火 · 业炎',
    icon: 'flame',
    weaponType: 'halberd',
    weaponName: '绯月神薙长枪',
    vfxTheme: 'crimson',
    rarity: 5,
    color: '#fb7185',
    hairColor: 0xe11d48,
    hairTipColor: 0xfda4af,
    outfitColor: 0xf5f0f0,
    accentColor: 0xdc2626,
    trimColor: 0xfbbf24,
    rimTint: 0xffb3a7,
    eyeTop: '#9f1239',
    eyeBottom: '#fb7185',
    hairStyle: 'long',
    hasHalo: true,
    baseHp: 1320,
    baseAtk: 138,
    critRate: 0.30,
    skillName: '红莲突刺',
    skillDesc: '绯月长枪引燃赤金神火星阵横扫前方，造成 270% 攻击力的炽热爆发。',
    skillCd: 4.5,
    burstName: '鸟居业火',
    burstDesc: '展开神社绯月结界降下赤金星火洪流，对大范围敌人造成 620% 攻击力的毁灭打击！',
    unlockedByDefault: false
  },
  {
    id: 'mio',
    name: '紫电 · 疾影',
    shortName: '紫电',
    title: '杰米妮 · 雷星双刃形态',
    element: '雷 · 疾影',
    icon: 'bolt',
    weaponType: 'twinblades',
    weaponName: '紫电星陨双刃',
    vfxTheme: 'thunder',
    rarity: 5,
    color: '#c084fc',
    hairColor: 0xc4b5fd,
    hairTipColor: 0x818cf8,
    outfitColor: 0x1e1b4b,
    accentColor: 0xa855f7,
    trimColor: 0x93c5fd,
    rimTint: 0xd8b4fe,
    eyeTop: '#5b21b6',
    eyeBottom: '#c084fc',
    hairStyle: 'twintail',
    hasHalo: true,
    baseHp: 1180,
    baseAtk: 146,
    critRate: 0.35,
    skillName: '瞬雷闪',
    skillDesc: '紫电双刃召落细锐星雷斩裂敌阵，造成 260% 高暴击范围雷伤并额外获得能量。',
    skillCd: 4,
    burstName: '紫电星落',
    burstDesc: '展开雷星法阵引落多道天际星雷连斩，造成 650% 攻击力的高暴击范围雷电伤害！',
    unlockedByDefault: false
  }
];

export const WAYPOINTS = [
  { id: 'plaza', name: '樱花广场锚点', region: '樱花商业街广场', icon: 'sakura', x: 7, z: 7 },
  { id: 'shrine', name: '红叶神社锚点', region: '红叶山顶神社', icon: 'torii', x: 0, z: -60 },
  { id: 'pier', name: '碧海栈桥锚点', region: '碧海沙滩与栈桥', icon: 'wave', x: 0, z: 48 },
  { id: 'ruins', name: '风车遗迹锚点', region: '风车花海与古遗迹', icon: 'windmill', x: -48, z: 10 }
];

export const NOTRE_DAME_WAYPOINTS = [
  { id: 'nd_parvis', name: '圣母院前广场锚点', region: '圣母院前广场', icon: 'cathedral', x: 16, z: 22 },
  { id: 'nd_nave', name: '圣光玫瑰中殿锚点', region: '玫瑰光殿中殿', icon: 'sparkle', x: 5.4, z: -12 },
  { id: 'nd_bridge', name: '塞纳河石桥锚点', region: '塞纳河石桥南岸', icon: 'wave', x: 0, z: 74 },
  { id: 'nd_quay', name: '飞扶壁花园锚点', region: '东岸飞扶壁花园', icon: 'star', x: 30, z: -10 }
];

export const NOTRE_DAME_CHESTS = [
  { id: 'nd_c1', x: -16, z: 26, gems: 140, coins: 100 },
  { id: 'nd_c2', x: 0, z: -42.5, gems: 260, coins: 200 },
  { id: 'nd_c3', x: 26, z: -24, gems: 160, coins: 120 },
  { id: 'nd_c4', x: -24, z: 76, gems: 180, coins: 120 },
  { id: 'nd_c5', x: -32, z: -4, gems: 150, coins: 110 },
  { id: 'nd_c6', x: 9.8, z: -34, gems: 180, coins: 140 }
];

export const NOTRE_DAME_ENEMIES = [
  { name: '圣殿石像守卫', x: 34, z: 10, maxHp: 520, atk: 58, color: 0xd6c7b2, isBoss: false, isGargoyle: true, gems: 45, coins: 45 },
  { name: '圣殿石像守卫', x: -34, z: 6, maxHp: 520, atk: 58, color: 0xd6c7b2, isBoss: false, isGargoyle: true, gems: 45, coins: 45 },
  { name: '彩窗星灵', x: 18, z: 76, maxHp: 460, atk: 62, color: 0x818cf8, isBoss: false, gems: 50, coins: 50 },
  { name: '彩窗星灵', x: -24, z: -20, maxHp: 490, atk: 64, color: 0xc084fc, isBoss: false, gems: 55, coins: 55 },
  { name: '圣穹石像巨像 · 巴黎守护者', x: 0, z: -32, maxHp: 2800, atk: 120, color: 0xf59e0b, isBoss: true, isCathedralBoss: true, aggroRadius: 16, gems: 380, coins: 360 }
];

export function getActiveWaypoints(mapId = activeMapId) {
  return mapId === 'notre_dame' ? NOTRE_DAME_WAYPOINTS : WAYPOINTS;
}

export function getActiveChests(mapId = activeMapId) {
  return mapId === 'notre_dame' ? NOTRE_DAME_CHESTS : CHEST_DEFS;
}

export function getActiveEnemySpawns(mapId = activeMapId) {
  return mapId === 'notre_dame' ? NOTRE_DAME_ENEMIES : ENEMY_SPAWNS;
}

export const CHEST_DEFS = [
  { id: 'c1', x: -13, z: -6, gems: 120, coins: 80 },
  { id: 'c2', x: 21, z: -15, gems: 120, coins: 80 },
  { id: 'c3', x: 0, z: 73, gems: 180, coins: 120 },
  { id: 'c4', x: 34, z: 48, gems: 140, coins: 90 },
  { id: 'c5', x: 63, z: 41, gems: 200, coins: 150 },
  { id: 'c6', x: -8, z: -66, gems: 180, coins: 120 },
  { id: 'c7', x: 10, z: -48, gems: 120, coins: 80 },
  { id: 'c8', x: -56, z: -18, gems: 160, coins: 110 },
  { id: 'c9', x: -42, z: -30, gems: 140, coins: 90 },
  { id: 'c10', x: -74, z: 24, gems: 240, coins: 180 },
  { id: 'c11', x: 42, z: -14, gems: 140, coins: 90 },
  { id: 'c12', x: -24, z: 42, gems: 150, coins: 100 }
];

export const ENEMY_SPAWNS = [
  { name: '樱灵史莱姆', x: -34, z: -6, maxHp: 340, atk: 48, color: 0xff7eb3, isBoss: false, gems: 35, coins: 35 },
  { name: '碧水史莱姆', x: -24, z: 38, maxHp: 360, atk: 52, color: 0x38bdf8, isBoss: false, gems: 35, coins: 35 },
  { name: '清风史莱姆', x: 38, z: 18, maxHp: 350, atk: 50, color: 0x4ade80, isBoss: false, gems: 35, coins: 35 },
  { name: '暗影浮游灵', x: -46, z: -22, maxHp: 460, atk: 65, color: 0xa855f7, isBoss: false, gems: 50, coins: 50 },
  { name: '暗影浮游灵', x: 46, z: -18, maxHp: 460, atk: 65, color: 0xa855f7, isBoss: false, gems: 50, coins: 50 },
  { name: '海滨水灵', x: 30, z: 38, maxHp: 390, atk: 55, color: 0x0ea5e9, isBoss: false, gems: 40, coins: 40 },
  { name: '镇守樱灵 · 绯月魔像', x: -64, z: 24, maxHp: 2200, atk: 115, color: 0xf43f5e, isBoss: true, gems: 320, coins: 300 }
];

export const SAKURA_SPOTS = [
  [-12, -22], [12, -22], [-22, -24], [22, -24], [-10, 24], [10, 24],
  [-30, 18], [30, 18], [-34, -22], [34, -22], [-44, -36], [44, -36],
  [48, -8], [52, 12], [-44, 6], [-24, -46], [24, -46], [-16, -58], [16, -58],
  [36, 30], [-36, 34], [26, -34], [-26, 28], [46, -24], [-52, -28]
];

// 3-time-of-day Poly Haven CC0 2K HDRIs for PMREM IBL reflections & ambient lighting
// Ordered [0] Golden Hour (default), [1] Afternoon, [2] Rainy Night to preserve state.js (timeMode=0) & audio.js (timeMode===2)
export const HDRI_ASSETS = [
  { key: 'golden_hour', label: '黄金时刻', url: './assets/hdri/sunset_2k.hdr',    envIntensity: 0.48, rotationY: 1.1 },
  { key: 'afternoon',   label: '薄云午后', url: './assets/hdri/afternoon_2k.hdr', envIntensity: 0.66, rotationY: 0.4 },
  { key: 'rainy_night', label: '雨后夜',   url: './assets/hdri/night_2k.hdr',     envIntensity: 0.22, rotationY: 0.0 }
];

// Rendering quality presets (High: discrete GPU default; Low: integrated/software GPU default)
export const QUALITY_PRESETS = {
  high: {
    id: 'high',
    label: '高画质 (High)',
    gtao: true,
    gtaoSamples: 12,
    gtaoRadius: 0.90,
    smaa: true,
    csmCascades: 3,
    csmShadowMapSize: 2048,
    csmMaxFar: 135,
    bloomThreshold: 1.05,
    bloomStrength: 0.15,
    bloomRadius: 0.36,
    maxPixelRatio: 1.5,
    lodDistanceScale: 1.0,
    iblEnabled: true,
    cloudOctaves: 5
  },
  low: {
    id: 'low',
    label: '低画质 (Low)',
    gtao: false,
    gtaoSamples: 0,
    gtaoRadius: 0,
    smaa: false,
    csmCascades: 2,
    csmShadowMapSize: 1024,
    csmMaxFar: 90,
    bloomThreshold: 1.08,
    bloomStrength: 0.13,
    bloomRadius: 0.32,
    maxPixelRatio: 1.0,
    lodDistanceScale: 0.68,
    iblEnabled: true,
    cloudOctaves: 3
  }
};

// Phase 2 Parisian Atmosphere Themes ("巴黎初夏傍晚黄金时刻"):
// Calibrated for Three.js r169 Neutral ToneMapping + physical Sky.js Preetham scattering +
// unified height/distance aerial perspective fog + clamped Poly Haven 2K PMREM IBL + CSM.
// [0] 黄金时刻 (default, ~3500K, 10.64° southwest raking sun)
// [1] 薄云午后 (soft diffuse partly-cloudy sky, ~44.9° high sun, softer shadow contrast)
// [2] 雨后夜 (humid overcast post-rain Paris night, ~2000K sodium lamps #ff9338, wetness = 1.0, nearly starless)
export const TIME_THEMES = [
  {
    id: 'golden_hour',
    label: '黄金时刻',
    icon: 'sunset',
    // Physical Sky.js (Preetham) + calibrated linear radiance & warm Parisian golden-hour aerosol belt
    skyTurbidity: 8.8,
    skyRayleigh: 2.75,
    skyMieCoeff: 0.006,
    skyMieG: 0.80,
    skyExposure: 0.68,
    skyWarmth: 1.0,
    skyNightMix: 0.0,
    starOpacity: 0.0,
    // Legacy sky/fog fallback colors (kept for compatibility & storm blends)
    skyTop: 0x3b5894,
    skyMid: 0xb88f86,
    skyHorizon: 0xdfa888,
    fog: 0xc8a08a,
    fogDensity: 0.0040,
    // Unified height + distance aerial perspective fog parameters
    fogBaseHeight: 0.0,
    fogHeightFalloff: 0.036,
    fogDistDensity: 0.0046,
    fogMaxOpacity: 0.82,
    fogWarmth: 0.72,
    nightHorizonCol: 0x1a1724,
    // Procedural drifting noise cloud dome parameters (golden-apricot sunlit rims + warm mauve-slate bellies)
    cloudCoverage: 0.48,
    cloudDensity: 0.78,
    cloudSpeed: 0.011,
    cloudSunTint: 0xffb86e,
    cloudBaseCol: 0x5c4a6b,
    // Primary ~3500K raking sun (hypot(-92, 48) = 103.77, atan2(19.5, 103.77) = 10.64° strictly in 8°–14°)
    sunPos: [-92, 19.5, 48],
    sunCol: 0xffb16e,
    sunInt: 3.35,
    shadowSoftness: 0.0,
    hemiSky: 0xffd2b3,
    hemiGround: 0x4f485e,
    hemiInt: 0.12,
    envIntensity: 0.48,
    wetness: 0.0,
    sunGlowCol: 0xffb874,
    sunGlowStrength: 0.90,
    cloudCol: 0xffd9b3,
    cloudBottomCol: 0x8f748e,
    oceanCol: 0x26587e,
    oceanShallowCol: 0x4ca1ac,
    oceanFoamCol: 0xffe8d2,
    oceanEmissive: 0x2a1f36,
    lighthouseBeamOpacity: 0.12,
    runeOpacity: 0.68,
    // Restrained early-evening wrought-iron lamp & window warmth
    lampColor: 0xffae58,
    lampIntensity: 4.5,
    lampGlowOpacity: 0.16,
    lampBulbEmissive: 1.05,
    windowEmissive: 0.85,
    windowCol: 0xffe4b0,
    windowEmissiveCol: 0xffb154,
    playerFillCol: 0xffcfa0,
    playerFillInt: 0.85,
    moonRimCol: 0xffbe94,
    moonRimInt: 0.40,
    rimCol: 0xffc285,
    rimStrength: 0.48,
    rimPower: 2.8,
    charEmissive: 0.18,
    exposure: 1.02
  },
  {
    id: 'afternoon',
    label: '薄云午后',
    icon: 'sun',
    // Physical Sky.js (Preetham) calibrated to clean Parisian early-summer cerulean afternoon
    skyTurbidity: 4.4,
    skyRayleigh: 1.35,
    skyMieCoeff: 0.005,
    skyMieG: 0.76,
    skyExposure: 0.27,
    skyWarmth: 0.0,
    skyNightMix: 0.0,
    starOpacity: 0.0,
    // Legacy sky/fog fallback colors
    skyTop: 0x3a72af,
    skyMid: 0x72b0e8,
    skyHorizon: 0xb3dae9,
    fog: 0xb3dae9,
    fogDensity: 0.0032,
    // Soft airy pale-blue distance haze
    fogBaseHeight: 0.0,
    fogHeightFalloff: 0.028,
    fogDistDensity: 0.0034,
    fogMaxOpacity: 0.76,
    fogWarmth: 0.22,
    nightHorizonCol: 0x1a2233,
    // Broad bright translucent partly-cloudy afternoon veil
    cloudCoverage: 0.62,
    cloudDensity: 0.72,
    cloudSpeed: 0.009,
    cloudSunTint: 0xfffcf5,
    cloudBaseCol: 0x9bb2cc,
    // High soft sun (~44.9° elevation) + rich diffuse IBL for gentle soft shadows
    sunPos: [54, 72, 48],
    sunCol: 0xfff3de,
    sunInt: 2.35,
    shadowSoftness: 1.0,
    hemiSky: 0xdbeeff,
    hemiGround: 0x76889b,
    hemiInt: 0.18,
    envIntensity: 0.68,
    wetness: 0.0,
    sunGlowCol: 0xfff6e4,
    sunGlowStrength: 0.50,
    cloudCol: 0xfbfdff,
    cloudBottomCol: 0x9bb2cc,
    oceanCol: 0x1c79b8,
    oceanShallowCol: 0x52cfca,
    oceanFoamCol: 0xf4fbff,
    oceanEmissive: 0x0b3c5c,
    lighthouseBeamOpacity: 0.0,
    runeOpacity: 0.40,
    lampColor: 0xffd594,
    lampIntensity: 0.0,
    lampGlowOpacity: 0.0,
    lampBulbEmissive: 0.0,
    windowEmissive: 0.06,
    windowCol: 0xa7c7dd,
    windowEmissiveCol: 0xffe4a8,
    playerFillCol: 0xfff5e8,
    playerFillInt: 0.30,
    moonRimCol: 0xd8ecff,
    moonRimInt: 0.22,
    rimCol: 0xdceeff,
    rimStrength: 0.30,
    rimPower: 3.1,
    charEmissive: 0.16,
    exposure: 1.00
  },
  {
    id: 'rainy_night',
    label: '雨后夜',
    icon: 'moon',
    // Physical Sky.js + deep cool humid Parisian post-rain indigo-slate night sky (nearly starless)
    skyTurbidity: 10.0,
    skyRayleigh: 0.35,
    skyMieCoeff: 0.004,
    skyMieG: 0.72,
    skyExposure: 0.22,
    skyWarmth: 0.0,
    skyNightMix: 1.0,
    starOpacity: 0.015,
    // Deep cool humid indigo-slate zenith & mid-sky with restrained low-horizon sodium warmth
    skyTop: 0x060a16,
    skyMid: 0x0d1527,
    skyHorizon: 0x1b1922,
    fog: 0x1c191f,
    fogDensity: 0.0050,
    // Humid sodium-tinted ground mist + dark nocturnal distance fog
    fogBaseHeight: 0.0,
    fogHeightFalloff: 0.048,
    fogDistDensity: 0.0062,
    fogMaxOpacity: 0.86,
    fogWarmth: 0.48,
    nightHorizonCol: 0x221b1e,
    // Deep cool humid indigo-slate cloud deck with subtle low-horizon 2000K sodium under-bounce (h < 0.16 only)
    cloudCoverage: 0.62,
    cloudDensity: 0.58,
    cloudSpeed: 0.014,
    cloudSunTint: 0x472a1c,
    cloudBaseCol: 0x0b101d,
    // Low muted moon/sky bounce + rain-slicked Parvis cobblestones (wetness = 1.0)
    sunPos: [34, 62, 54],
    sunCol: 0x7c93b8,
    sunInt: 0.55,
    shadowSoftness: 0.45,
    hemiSky: 0x4b5c7d,
    hemiGround: 0x261f1e,
    hemiInt: 0.09,
    envIntensity: 0.22,
    wetness: 1.0,
    sunGlowCol: 0x9ab2d4,
    sunGlowStrength: 0.16,
    cloudCol: 0x192134,
    cloudBottomCol: 0x0b101d,
    oceanCol: 0x102642,
    oceanShallowCol: 0x204d63,
    oceanFoamCol: 0x8ea4bd,
    oceanEmissive: 0x0b1626,
    lighthouseBeamOpacity: 0.28,
    runeOpacity: 0.92,
    // ~2000K Parisian sodium-vapor streetlamps (#ff9338) with restrained photographic halos + wet cobble reflections
    lampColor: 0xff9338,
    lampIntensity: 14.5,
    lampGlowOpacity: 0.30,
    lampBulbEmissive: 1.95,
    windowEmissive: 1.65,
    windowCol: 0xffb76b,
    windowEmissiveCol: 0xff8c2b,
    playerFillCol: 0xffcfa0,
    playerFillInt: 2.2,
    moonRimCol: 0x8ca9d6,
    moonRimInt: 0.75,
    rimCol: 0xffb878,
    rimStrength: 0.48,
    rimPower: 2.8,
    charEmissive: 0.22,
    exposure: 0.96
  }
];

export function getTerrainHeight(x, z, mapId = activeMapId) {
  if (mapId === 'notre_dame') {
    // River Seine channel flows cleanly east-west between North (z=45.0) & South (z=74.0) embankments.
    // Beyond the Seine channel, solid Parisian urban ground (y = 0.0) extends out to the 360° skyline ring
    // so zero sea/ocean ever leaks past the Haussmann perimeter!
    if (z > 45.0 && z < 74.0) {
      const u = (z - 45.0) / 29.0;
      const bankSmooth = Math.sin(u * Math.PI);
      return -Math.pow(Math.max(0, bankSmooth), 0.42) * 2.45;
    }
    return 0.0;
  }

  // Beach slopes down to sea in the south (z > 42)
  if (z > 64) return -2.2;
  let h = 0;

  // North shrine hill (around x: 0, z: -68)
  const dShrine = Math.hypot(x - 0, z + 68);
  if (dShrine < 44) {
    h += Math.pow(Math.cos((dShrine / 44) * Math.PI * 0.5), 1.6) * 14.5;
  }

  // West windmill meadow hill (around x: -62, z: -12)
  const dWind = Math.hypot(x + 62, z + 12);
  if (dWind < 38) {
    h += Math.pow(Math.cos((dWind / 38) * Math.PI * 0.5), 1.5) * 7.8;
  }

  // East cape lighthouse cliff (around x: 66, z: 36)
  const dCape = Math.hypot(x - 66, z - 36);
  if (dCape < 26) {
    h += Math.pow(Math.cos((dCape / 26) * Math.PI * 0.5), 1.5) * 6.5;
  }

  // Gentle rolling undulation outside town plaza
  const dPlaza = Math.hypot(x, z);
  if (dPlaza > 26) {
    const blend = Math.min(1, (dPlaza - 26) / 22);
    h += (Math.sin(x * 0.05) * Math.cos(z * 0.05) * 1.1) * blend;
  }

  // Smooth transition to sandy beach and shallow water
  if (z > 40) {
    const t = Math.min(1, (z - 40) / 24);
    h = h * (1 - t) - t * 2.1;
  }

  // Keep central town plaza flat
  if (dPlaza < 24) {
    h *= Math.max(0, (dPlaza - 16) / 8);
  }
  return h;
}

// Phase 4 Seine Lower Quay & Stone Descent Staircases (synced 1:1 with blender/builders/quays.py)
export const NOTRE_DAME_SEINE_QUAYS = {
  lowerQuayY: -0.32,
  waterY: -0.68,
  bridgeClearX: 5.2,
  northLowerZ: [45.8, 49.6],
  southLowerZ: [69.4, 73.2],
  stairs: [
    // North-West & North-East stairs descending South (+Z) from upper quay (y=0.0) to lower quay (y=-0.32)
    { id: 'stair_nw', xMin: -16.0, xMax: -12.0, zTop: 45.2, zBot: 46.8, yTop: 0.0, yBot: -0.32 },
    { id: 'stair_ne', xMin: 12.0, xMax: 16.0, zTop: 45.2, zBot: 46.8, yTop: 0.0, yBot: -0.32 },
    // South-West & South-East stairs descending North (-Z) from upper quay (y=0.0) to lower quay (y=-0.32)
    { id: 'stair_sw', xMin: -16.0, xMax: -12.0, zTop: 73.8, zBot: 72.2, yTop: 0.0, yBot: -0.32 },
    { id: 'stair_se', xMin: 12.0, xMax: 16.0, zTop: 73.8, zBot: 72.2, yTop: 0.0, yBot: -0.32 }
  ]
};

// Returns exact walkable surface height including elevated Seaside Pier, Ruins Altar,
// Notre-Dame Cathedral plinth (0.36m with smooth entry step ramp), arched Pont stone bridge,
// Seine stone descent staircases (0.0 -> -0.32m), and walkable Lower Quay promenades (-0.32m)
export function getWalkableFloorY(x, z, mapId = activeMapId) {
  if (mapId === 'notre_dame') {
    // 1. Walkable 3-arch Pont stone bridge across the River Seine (z = 44..76)
    if (Math.abs(x) <= 4.35 && z >= 44 && z <= 76) {
      const t = (z - 44) / 32;
      return Math.sin(t * Math.PI) * 1.65;
    }
    // 2. 4 Symmetric Stone Descent Staircases (smooth linear ramp 0.0 <-> -0.32m, checked before lower quay!)
    const { stairs, lowerQuayY, bridgeClearX, northLowerZ, southLowerZ } = NOTRE_DAME_SEINE_QUAYS;
    for (let i = 0; i < stairs.length; i++) {
      const st = stairs[i];
      if (x >= st.xMin && x <= st.xMax) {
        const zLo = Math.min(st.zTop, st.zBot);
        const zHi = Math.max(st.zTop, st.zBot);
        if (z >= zLo && z <= zHi) {
          const span = st.zBot - st.zTop;
          const t = Math.max(0, Math.min(1, (z - st.zTop) / span));
          return st.yTop + (st.yBot - st.yTop) * t;
        }
      }
    }
    // 3. Walkable Lower Seine Quay Promenades (Berge de la Seine, y = -0.32m, dry above waterY = -0.68m)
    const absX = Math.abs(x);
    if (absX >= bridgeClearX && absX <= 76.0) {
      if ((z >= northLowerZ[0] && z <= northLowerZ[1]) || (z >= southLowerZ[0] && z <= southLowerZ[1])) {
        return lowerQuayY;
      }
    }
    // 4. Upper Seine Quay Promenades & retaining wall crest flanking the staircases (y = 0.0)
    if (absX <= 76.0 && ((z >= 42.0 && z < northLowerZ[0]) || (z > southLowerZ[1] && z <= 76.4))) {
      return 0.0;
    }
    // 5. Cathedral raised limestone plinth (nave + apse + transepts)
    const inMainPlinth = Math.abs(x) <= 13.8 && z >= -46.8 && z <= 8.6;
    const inTranseptPlinth = Math.abs(x) <= 21.6 && z >= -26.2 && z <= -13.8;
    if (inMainPlinth || inTranseptPlinth) {
      return 0.36;
    }
    // 6. Smooth wide West Facade entry step ramp (z = 8.6..10.8)
    if (Math.abs(x) <= 13.8 && z > 8.6 && z <= 10.8) {
      const t = 1 - (z - 8.6) / 2.2;
      return t * 0.36;
    }
    return Math.max(-0.5, getTerrainHeight(x, z, 'notre_dame'));
  }

  if (Math.abs(x) < 2.9 && z >= 46 && z <= 75) {
    return 0.72;
  }
  const baseH = Math.max(-0.4, getTerrainHeight(x, z, 'sakura_town'));
  const dAltar = Math.hypot(x + 64, z - 24);
  if (dAltar < 12.0) {
    const ay = getTerrainHeight(-64, 24, 'sakura_town');
    return Math.max(baseH, ay + 0.58);
  }
  return baseH;
}

export function getZoneInfo(x, z, mapId = activeMapId) {
  if (mapId === 'notre_dame') {
    if (z >= 44) return { name: '塞纳河石桥与左岸', icon: 'wave' };
    if (Math.abs(x) <= 14.5 && z >= -47 && z <= 9.0) return { name: '巴黎圣母院 · 玫瑰光殿', icon: 'cathedral' };
    if (Math.abs(x) <= 22.0 && z >= -27 && z <= -13) return { name: '巴黎圣母院 · 翼殿圣坛', icon: 'cathedral' };
    if (Math.abs(x) > 14.5 && z >= -46 && z <= 12) return { name: '飞扶壁圣殿花园', icon: 'star' };
    if (z > 9.0 && z < 44 && Math.abs(x) <= 28) return { name: '圣母院前广场 · 零点星标', icon: 'cathedral' };
    return { name: '巴黎塞纳林荫岸', icon: 'sparkle' };
  }

  if (z > 40) return { name: '碧海沙滩与栈桥', icon: 'wave' };
  if (z < -38 && Math.abs(x) < 42) return { name: '红叶山顶神社', icon: 'torii' };
  if (x < -34) return { name: '风车花海与古遗迹', icon: 'windmill' };
  if (x > 38) return { name: '东海灯塔岬角', icon: 'lighthouse' };
  return { name: '樱花商业街广场', icon: 'sakura' };
}

export function getZoneName(x, z) {
  return getZoneInfo(x, z).name;
}
