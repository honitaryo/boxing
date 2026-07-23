export const DEBUG = false;

export const CANVAS_W = 960;
export const CANVAS_H = 640;
export const WORLD_W = 1600;
export const WORLD_H = 1200;
export const TILE = 8;
export const AI_COUNT = 28;
export const PLAYER_SPEED = 2.2;
export const AI_SPEED = 0.9;
export const PUNCH_RANGE = 45;
export const PUNCH_COOLDOWN = 40;
export const STUN_DURATION = 90;
export const CAMERA_SMOOTH = 0.08;
export const MAX_ROUNDS = 5;

export const COLORS = {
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

export const PLAYER_BINDS = [
  { up: 'KeyW', down: 'KeyS', left: 'KeyA', right: 'KeyD', punch: 'Space', name: 'P1', color: COLORS.p1 },
  { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', punch: 'Enter', name: 'P2', color: COLORS.p2 },
  { up: 'KeyI', down: 'KeyK', left: 'KeyJ', right: 'KeyL', punch: 'KeyO', name: 'P3', color: COLORS.p3 },
  { up: 'KeyT', down: 'KeyG', left: 'KeyF', right: 'KeyH', punch: 'KeyY', name: 'P4', color: COLORS.p4 }
];
