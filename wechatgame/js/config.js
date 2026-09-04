const DEBUG = false;

/** 设计参考分辨率（UI 比例基准） */
const CANVAS_W = 960;
const CANVAS_H = 640;
/** 已不使用：地图按手机宽高分别缩放铺满 */
const MOBILE_VIEW_BOOST = 1;
/** 机器人 / 树木等相对地图的视觉放大倍率 */
const MOBILE_ENTITY_SCALE = 1.35;
/** 机器人相对当前实体缩放的额外倍率 */
const ROBOT_SCALE = 1.5;
const WORLD_W = 1600;
const WORLD_H = 1200;
const TILE = 8;
const AI_COUNT = 28;
const PLAYER_SPEED = 2.2;
const AI_SPEED = 0.9;
const PUNCH_RANGE = 45;
const PUNCH_COOLDOWN = 40;
const STUN_DURATION = 90;
const CAMERA_SMOOTH = 0.08;
const MAX_ROUNDS = 5;
/** 线上联机人数上限 */
const MAX_ONLINE_PLAYERS = 4;
/**
 * 微信云开发环境 ID（在开发者工具「云开发」控制台复制）
 * 留空则使用当前小游戏关联的默认环境
 */
const CLOUD_ENV = 'cloud1-d6ghk37yic2ec6222';

const COLORS = {
  grass1: '#243a18', grass2: '#2f4b20', grass3: '#3a5a28',
  grass4: '#466833', grass5: '#52753c', grassBlade: '#6a8f4a',
  dirt: '#5c4a32', dirtLight: '#6b5a40',
  treeTrunk: '#3d2818', treeTrunkLight: '#6a4a30', treeBark: '#2a1a10',
  treeLeaf1: '#163a14', treeLeaf2: '#1f5220', treeLeaf3: '#2d6b2d',
  treeLeaf4: '#3d8b3d', treeLeafHi: '#7cbc5a', treeLeafGlow: 'rgba(120,200,90,0.18)',
  rock: '#6b6b6b', rockLight: '#8a8a8a',
  robotBody: '#b8b8b8', robotDark: '#7a7a7a', robotEye: '#ff4444',
  robotEyeDead: '#444444',
  p1: '#ff6b6b', p2: '#4ecdc4', p3: '#ffe66d', p4: '#a78bfa',
  shadow: 'rgba(0,0,0,0.35)',
  expose: 'rgba(255,80,80,0.55)'
};

const PLAYER_BINDS = [
  { up: 'KeyW', down: 'KeyS', left: 'KeyA', right: 'KeyD', punch: 'Space', name: 'P1', color: COLORS.p1 },
  { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', punch: 'Enter', name: 'P2', color: COLORS.p2 },
  { up: 'KeyI', down: 'KeyK', left: 'KeyJ', right: 'KeyL', punch: 'KeyO', name: 'P3', color: COLORS.p3 },
  { up: 'KeyT', down: 'KeyG', left: 'KeyF', right: 'KeyH', punch: 'KeyY', name: 'P4', color: COLORS.p4 }
];

/**
 * 皮肤市场：机器人配色皮肤。
 * 仅「本地玩家自己」应用皮肤；对手玩家与 NPC 一律使用默认配色（见 COLORS.robot*），
 * 故其他玩家看到你仍是默认皮肤——本方皮肤仅自己可见。
 * price=0 表示默认拥有。
 */
const SKINS = [
  {
    id: 'default',
    name: '原厂白',
    desc: '经典灰白机壳',
    price: 0,
    colors: { body: '#b8b8b8', dark: '#7a7a7a', mid: '#7a7a7a', hi: '#d0d0d0', eye: '#ff4444' }
  },
  {
    id: 'crimson',
    name: '赤焰红',
    desc: '勇敢无畏的机甲',
    price: 120,
    colors: { body: '#e94560', dark: '#7a1c2c', mid: '#a4283c', hi: '#ff8f9f', eye: '#ffe66d' }
  },
  {
    id: 'cobalt',
    name: '深海蓝',
    desc: '冷静的深海利刃',
    price: 120,
    colors: { body: '#3a6ea5', dark: '#1b3a63', mid: '#2a5280', hi: '#9fdcff', eye: '#ffe66d' }
  },
  {
    id: 'emerald',
    name: '翡翠绿',
    desc: '迅捷的丛林猎手',
    price: 150,
    colors: { body: '#2f9e63', dark: '#145c36', mid: '#207a49', hi: '#a8ecc4', eye: '#ff4444' }
  },
  {
    id: 'obsidian',
    name: '曜石黑',
    desc: '暗夜行者涂装',
    price: 180,
    colors: { body: '#3a3a44', dark: '#18181e', mid: '#2a2a33', hi: '#9aa0b4', eye: '#39ff88' }
  },
  {
    id: 'gold',
    name: '鎏金尊',
    desc: '荣耀黄金战甲',
    price: 220,
    colors: { body: '#d4af37', dark: '#8a6d00', mid: '#b8962a', hi: '#fff4c4', eye: '#ff4444' }
  }
];


module.exports = {
  DEBUG, CANVAS_W, CANVAS_H, MOBILE_VIEW_BOOST, MOBILE_ENTITY_SCALE, ROBOT_SCALE,
  WORLD_W, WORLD_H, TILE, AI_COUNT, PLAYER_SPEED, AI_SPEED, PUNCH_RANGE,
  PUNCH_COOLDOWN, STUN_DURATION, CAMERA_SMOOTH, MAX_ROUNDS, MAX_ONLINE_PLAYERS,
  CLOUD_ENV, COLORS, PLAYER_BINDS, SKINS
};
