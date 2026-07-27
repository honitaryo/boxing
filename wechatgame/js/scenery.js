const { createOffscreenCanvas } = require('./platform');
/**
 * 关卡场景：程序化像素贴图 / 地板装饰 / 道具绘制
 * 不依赖外部图片，风格统一且可缓存
 */
const { WORLD_W, WORLD_H } = require('./config');
const { hash2 } = require('./utils');
const spriteCache = new Map();

function makeCanvas(w, h) {
  return createOffscreenCanvas(w, h);
}

function px(ctx, x, y, w, h, color) {
  ctx.fillStyle = color;
  ctx.fillRect(x | 0, y | 0, w | 0, h | 0);
}

/** 缓存精灵，按 kind+size 复用 */
function getPropSprite(kind, size = 32) {
  const key = kind + ':' + size;
  if (spriteCache.has(key)) return spriteCache.get(key);
  const c = buildPropSprite(kind, size);
  spriteCache.set(key, c);
  return c;
}

function buildPropSprite(kind, size) {
  const c = makeCanvas(size * 2, size * 2);
  const ctx = c.getContext('2d');
  const cx = size, cy = size;
  const s = size / 32;

  switch (kind) {
    case 'bench': {
      px(ctx, cx - 22 * s, cy - 2 * s, 44 * s, 6 * s, '#6b4a2e');
      px(ctx, cx - 20 * s, cy - 8 * s, 40 * s, 6 * s, '#8a6340');
      px(ctx, cx - 18 * s, cy + 4 * s, 5 * s, 10 * s, '#4a3220');
      px(ctx, cx + 13 * s, cy + 4 * s, 5 * s, 10 * s, '#4a3220');
      break;
    }
    case 'rack': {
      px(ctx, cx - 18 * s, cy - 28 * s, 6 * s, 40 * s, '#555');
      px(ctx, cx + 12 * s, cy - 28 * s, 6 * s, 40 * s, '#555');
      px(ctx, cx - 18 * s, cy - 24 * s, 36 * s, 4 * s, '#777');
      px(ctx, cx - 18 * s, cy - 8 * s, 36 * s, 4 * s, '#777');
      for (let i = 0; i < 3; i++) {
        const y = cy - 20 * s + i * 8 * s;
        px(ctx, cx - 14 * s, y, 28 * s, 3 * s, '#333');
        px(ctx, cx - 16 * s, y - 2 * s, 5 * s, 7 * s, '#222');
        px(ctx, cx + 11 * s, y - 2 * s, 5 * s, 7 * s, '#222');
      }
      break;
    }
    case 'bag': {
      px(ctx, cx - 2 * s, cy - 36 * s, 4 * s, 10 * s, '#666');
      px(ctx, cx - 10 * s, cy - 26 * s, 20 * s, 36 * s, '#8b3a2a');
      px(ctx, cx - 8 * s, cy - 24 * s, 16 * s, 8 * s, '#a04835');
      px(ctx, cx - 8 * s, cy + 4 * s, 16 * s, 4 * s, '#5a2018');
      break;
    }
    case 'mat': {
      px(ctx, cx - 28 * s, cy - 18 * s, 56 * s, 36 * s, '#2a2a38');
      px(ctx, cx - 26 * s, cy - 16 * s, 52 * s, 32 * s, '#3a3a4a');
      px(ctx, cx - 24 * s, cy - 2 * s, 48 * s, 2 * s, '#4a4a5a');
      break;
    }
    case 'pillar': {
      px(ctx, cx - 10 * s, cy - 40 * s, 20 * s, 52 * s, '#4a4a52');
      px(ctx, cx - 8 * s, cy - 38 * s, 6 * s, 48 * s, '#6a6a72');
      px(ctx, cx - 12 * s, cy + 10 * s, 24 * s, 6 * s, '#3a3a42');
      break;
    }
    case 'bars': {
      px(ctx, cx - 20 * s, cy - 30 * s, 40 * s, 4 * s, '#333');
      px(ctx, cx - 20 * s, cy + 10 * s, 40 * s, 4 * s, '#333');
      for (let i = 0; i < 5; i++) {
        px(ctx, cx - 16 * s + i * 8 * s, cy - 28 * s, 3 * s, 40 * s, '#555');
      }
      break;
    }
    case 'counter': {
      px(ctx, cx - 20 * s, cy - 8 * s, 40 * s, 18 * s, '#5a3a22');
      px(ctx, cx - 20 * s, cy - 12 * s, 40 * s, 6 * s, '#7a5235');
      px(ctx, cx - 18 * s, cy - 10 * s, 36 * s, 2 * s, '#9a6a45');
      break;
    }
    case 'lantern': {
      px(ctx, cx - 1 * s, cy - 28 * s, 2 * s, 8 * s, '#444');
      px(ctx, cx - 8 * s, cy - 20 * s, 16 * s, 18 * s, '#c45c2a');
      px(ctx, cx - 6 * s, cy - 18 * s, 12 * s, 12 * s, '#e87840');
      px(ctx, cx - 4 * s, cy - 14 * s, 8 * s, 6 * s, '#ffd080');
      break;
    }
    case 'machine': {
      px(ctx, cx - 22 * s, cy - 24 * s, 44 * s, 36 * s, '#5a6a7a');
      px(ctx, cx - 18 * s, cy - 20 * s, 16 * s, 12 * s, '#2a3a4a');
      px(ctx, cx + 2 * s, cy - 18 * s, 14 * s, 8 * s, '#8a9aaa');
      px(ctx, cx - 14 * s, cy + 2 * s, 8 * s, 8 * s, '#e94560');
      px(ctx, cx + 4 * s, cy + 2 * s, 8 * s, 8 * s, '#4ade80');
      px(ctx, cx - 20 * s, cy - 28 * s, 8 * s, 6 * s, '#777');
      break;
    }
    case 'crate': {
      px(ctx, cx - 16 * s, cy - 14 * s, 32 * s, 28 * s, '#8a6235');
      px(ctx, cx - 14 * s, cy - 12 * s, 28 * s, 24 * s, '#a07845');
      px(ctx, cx - 16 * s, cy - 2 * s, 32 * s, 3 * s, '#6a4828');
      px(ctx, cx - 2 * s, cy - 14 * s, 3 * s, 28 * s, '#6a4828');
      break;
    }
    case 'pipe': {
      px(ctx, cx - 24 * s, cy - 6 * s, 48 * s, 12 * s, '#6a7a6a');
      px(ctx, cx - 24 * s, cy - 4 * s, 48 * s, 4 * s, '#8a9a8a');
      px(ctx, cx - 8 * s, cy - 10 * s, 6 * s, 8 * s, '#555');
      px(ctx, cx + 6 * s, cy - 10 * s, 6 * s, 8 * s, '#555');
      break;
    }
    case 'conveyor': {
      px(ctx, cx - 36 * s, cy - 8 * s, 72 * s, 16 * s, '#3a3a42');
      px(ctx, cx - 34 * s, cy - 6 * s, 68 * s, 12 * s, '#4a4a55');
      for (let i = 0; i < 6; i++) {
        px(ctx, cx - 30 * s + i * 12 * s, cy - 4 * s, 4 * s, 8 * s, '#2a2a32');
      }
      break;
    }
    case 'barrier': {
      px(ctx, cx - 20 * s, cy - 6 * s, 40 * s, 14 * s, '#c45c12');
      px(ctx, cx - 18 * s, cy - 4 * s, 36 * s, 4 * s, '#e8d040');
      px(ctx, cx - 18 * s, cy + 2 * s, 36 * s, 4 * s, '#e8d040');
      break;
    }
    case 'rubble': {
      px(ctx, cx - 14 * s, cy - 4 * s, 18 * s, 12 * s, '#6a6a60');
      px(ctx, cx - 2 * s, cy - 8 * s, 14 * s, 14 * s, '#7a7a70');
      px(ctx, cx + 4 * s, cy, 12 * s, 8 * s, '#5a5a50');
      break;
    }
    case 'ring_post': {
      px(ctx, cx - 6 * s, cy - 36 * s, 12 * s, 44 * s, '#c0c0c8');
      px(ctx, cx - 4 * s, cy - 34 * s, 4 * s, 40 * s, '#e8e8f0');
      px(ctx, cx - 8 * s, cy + 6 * s, 16 * s, 6 * s, '#444');
      break;
    }
    case 'fountain': {
      px(ctx, cx - 20 * s, cy - 4 * s, 40 * s, 14 * s, '#5a7a8a');
      px(ctx, cx - 12 * s, cy - 16 * s, 24 * s, 14 * s, '#6a8a9a');
      px(ctx, cx - 4 * s, cy - 28 * s, 8 * s, 14 * s, '#7a9aaa');
      px(ctx, cx - 10 * s, cy - 8 * s, 20 * s, 8 * s, '#a0d0e8');
      break;
    }
    case 'bush': {
      px(ctx, cx - 14 * s, cy - 8 * s, 28 * s, 18 * s, '#2d5a28');
      px(ctx, cx - 10 * s, cy - 14 * s, 20 * s, 14 * s, '#3d7a38');
      px(ctx, cx - 6 * s, cy - 18 * s, 12 * s, 10 * s, '#4d9a48');
      break;
    }
    case 'sign': {
      px(ctx, cx - 2 * s, cy - 8 * s, 4 * s, 20 * s, '#666');
      px(ctx, cx - 16 * s, cy - 28 * s, 32 * s, 18 * s, '#e8e0d0');
      px(ctx, cx - 14 * s, cy - 26 * s, 28 * s, 14 * s, '#c04040');
      break;
    }
    case 'seat': {
      px(ctx, cx - 18 * s, cy - 4 * s, 36 * s, 10 * s, '#4a2030');
      px(ctx, cx - 16 * s, cy - 12 * s, 32 * s, 8 * s, '#6a3045');
      break;
    }
    case 'tatami': {
      px(ctx, cx - 28 * s, cy - 18 * s, 56 * s, 36 * s, '#c8b878');
      px(ctx, cx - 26 * s, cy - 16 * s, 52 * s, 32 * s, '#d8c888');
      px(ctx, cx - 26 * s, cy - 2 * s, 52 * s, 2 * s, '#a89858');
      px(ctx, cx - 2 * s, cy - 16 * s, 2 * s, 32 * s, '#a89858');
      break;
    }
    default: {
      px(ctx, cx - 12 * s, cy - 12 * s, 24 * s, 24 * s, '#666');
    }
  }
  return c;
}

/** 绘制道具到世界层（带锚点） */
function drawProp(ctx, prop) {
  if (prop.kind === 'button' || prop.kind === 'exit') return;
  const size = Math.max(24, Math.min(48, (prop.r || 16) * 1.6));
  const spr = getPropSprite(prop.kind || 'crate', size);
  const ax = spr.width / 2;
  const ay = spr.height * 0.72;
  ctx.drawImage(spr, prop.x - ax, prop.y - ay);
}

/**
 * 关卡特色地板装饰（在色块地面之上）
 */
function decorateFloor(ctx, style) {
  switch (style) {
    case 'grass':
      decoratePlaza(ctx);
      break;
    case 'rubber':
      decorateGym(ctx);
      break;
    case 'concrete':
      decoratePrison(ctx);
      break;
    case 'wood':
      decorateSushi(ctx);
      break;
    case 'metal':
      decorateFactory(ctx);
      break;
    case 'ruin':
      decorateBombs(ctx);
      break;
    case 'ring':
      decorateBoxing(ctx);
      break;
    default:
      break;
  }
}

function decoratePlaza(ctx) {
  // 石板小路
  ctx.fillStyle = '#5c4a32';
  for (let i = 0; i < 5; i++) {
    ctx.beginPath();
    ctx.ellipse(200 + i * 300, 150 + i * 180, 80, 50, i * 0.5, 0, Math.PI * 2);
    ctx.fill();
  }
  // 中央广场环
  ctx.strokeStyle = 'rgba(200,180,120,0.35)';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(WORLD_W / 2, WORLD_H / 2, 160, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(200,180,120,0.2)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(WORLD_W / 2, WORLD_H / 2, 120, 0, Math.PI * 2);
  ctx.stroke();
}

function decorateGym(ctx) {
  // 橡胶地垫网格
  const mw = 140, mh = 100;
  for (let y = 80; y < WORLD_H - 80; y += mh + 12) {
    for (let x = 80; x < WORLD_W - 80; x += mw + 12) {
      const alt = ((x / (mw + 12)) | 0) % 2 === ((y / (mh + 12)) | 0) % 2;
      ctx.fillStyle = alt ? 'rgba(40,40,55,0.55)' : 'rgba(50,50,70,0.45)';
      ctx.fillRect(x, y, mw, mh);
      ctx.strokeStyle = 'rgba(80,80,100,0.4)';
      ctx.lineWidth = 2;
      ctx.strokeRect(x, y, mw, mh);
    }
  }
  // 墙边线
  ctx.fillStyle = 'rgba(233,69,96,0.35)';
  ctx.fillRect(40, 40, WORLD_W - 80, 8);
  ctx.fillRect(40, WORLD_H - 48, WORLD_W - 80, 8);
  ctx.fillStyle = 'rgba(255,255,255,0.12)';
  ctx.fillRect(40, 52, WORLD_W - 80, 3);
}

function decoratePrison(ctx) {
  // 混凝土砖缝
  ctx.strokeStyle = 'rgba(0,0,0,0.25)';
  ctx.lineWidth = 1;
  for (let y = 0; y < WORLD_H; y += 48) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(WORLD_W, y);
    ctx.stroke();
  }
  for (let x = 0; x < WORLD_W; x += 64) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, WORLD_H);
    ctx.stroke();
  }
  // 警戒线区域
  ctx.fillStyle = 'rgba(200,160,40,0.12)';
  ctx.fillRect(0, 0, WORLD_W, 70);
  ctx.fillRect(0, WORLD_H - 70, WORLD_W, 70);
  // 走廊条纹
  for (let i = 0; i < 8; i++) {
    ctx.fillStyle = i % 2 ? 'rgba(255,200,40,0.15)' : 'rgba(30,30,35,0.2)';
    ctx.fillRect(WORLD_W / 2 - 40, 100 + i * 120, 80, 40);
  }
}

function decorateSushi(ctx) {
  // 木纹地板
  for (let y = 0; y < WORLD_H; y += 28) {
    const shade = ((y / 28) | 0) % 2 ? 'rgba(0,0,0,0.08)' : 'rgba(255,220,160,0.06)';
    ctx.fillStyle = shade;
    ctx.fillRect(0, y, WORLD_W, 28);
  }
  // 榻榻米区
  const mats = [
    [180, 320], [420, 320], [660, 320], [900, 320], [1140, 320],
    [180, 520], [420, 520], [660, 520], [900, 520], [1140, 520],
    [180, 720], [420, 720], [660, 720], [900, 720], [1140, 720]
  ];
  for (const [x, y] of mats) {
    ctx.fillStyle = 'rgba(200,180,100,0.35)';
    ctx.fillRect(x, y, 200, 140);
    ctx.strokeStyle = 'rgba(120,100,50,0.45)';
    ctx.lineWidth = 2;
    ctx.strokeRect(x, y, 200, 140);
    ctx.beginPath();
    ctx.moveTo(x + 100, y);
    ctx.lineTo(x + 100, y + 140);
    ctx.moveTo(x, y + 70);
    ctx.lineTo(x + 200, y + 70);
    ctx.stroke();
  }
  // 吧台区深色地板
  ctx.fillStyle = 'rgba(40,25,18,0.4)';
  ctx.fillRect(200, 120, 900, 100);
}

function decorateFactory(ctx) {
  // 金属格栅感
  ctx.strokeStyle = 'rgba(0,0,0,0.2)';
  ctx.lineWidth = 1;
  for (let y = 0; y < WORLD_H; y += 32) {
    for (let x = 0; x < WORLD_W; x += 32) {
      ctx.strokeRect(x, y, 32, 32);
    }
  }
  // 黄黑警示带
  const bands = [
    [0, 200, WORLD_W, 24],
    [0, WORLD_H / 2 - 12, WORLD_W, 24],
    [0, WORLD_H - 220, WORLD_W, 24]
  ];
  for (const [x, y, w, h] of bands) {
    for (let i = 0; i < w; i += 28) {
      ctx.fillStyle = (i / 28 | 0) % 2 ? '#c9a227' : '#1a1a1a';
      ctx.fillRect(x + i, y, 28, h);
    }
  }
}

function decorateBombs(ctx) {
  // 焦土 / 碎裂沥青
  for (let i = 0; i < 40; i++) {
    const x = hash2(i, 3) * WORLD_W;
    const y = hash2(i, 7) * WORLD_H;
    const r = 30 + hash2(i, 11) * 70;
    ctx.fillStyle = `rgba(40,35,30,${0.15 + hash2(i, 13) * 0.25})`;
    ctx.beginPath();
    ctx.ellipse(x, y, r, r * 0.6, hash2(i, 17) * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }
  // 弹坑
  for (let i = 0; i < 8; i++) {
    const x = 150 + hash2(i, 21) * (WORLD_W - 300);
    const y = 150 + hash2(i, 23) * (WORLD_H - 300);
    const r = 40 + hash2(i, 29) * 35;
    ctx.fillStyle = 'rgba(20,18,15,0.55)';
    ctx.beginPath();
    ctx.ellipse(x, y, r, r * 0.7, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(80,70,50,0.4)';
    ctx.lineWidth = 3;
    ctx.stroke();
  }
}

function decorateBoxing(ctx) {
  // 观众席暗区
  ctx.fillStyle = 'rgba(20,12,28,0.55)';
  ctx.fillRect(0, 0, WORLD_W, 100);
  ctx.fillRect(0, WORLD_H - 100, WORLD_W, 100);
  ctx.fillRect(0, 0, 100, WORLD_H);
  ctx.fillRect(WORLD_W - 100, 0, 100, WORLD_H);

  // 拳台
  const rw = 520, rh = 400;
  const rx = (WORLD_W - rw) / 2, ry = (WORLD_H - rh) / 2;
  ctx.fillStyle = '#3a2840';
  ctx.fillRect(rx - 16, ry - 16, rw + 32, rh + 32);
  ctx.fillStyle = '#5a4060';
  ctx.fillRect(rx, ry, rw, rh);
  // 台面网格
  ctx.strokeStyle = 'rgba(255,255,255,0.08)';
  ctx.lineWidth = 1;
  for (let x = rx; x <= rx + rw; x += 40) {
    ctx.beginPath();
    ctx.moveTo(x, ry);
    ctx.lineTo(x, ry + rh);
    ctx.stroke();
  }
  for (let y = ry; y <= ry + rh; y += 40) {
    ctx.beginPath();
    ctx.moveTo(rx, y);
    ctx.lineTo(rx + rw, y);
    ctx.stroke();
  }
  // 绳索
  const ropes = ['#e94560', '#fff', '#e94560'];
  ropes.forEach((color, i) => {
    const o = 18 + i * 14;
    ctx.strokeStyle = color;
    ctx.lineWidth = 4;
    ctx.strokeRect(rx + o, ry + o, rw - o * 2, rh - o * 2);
  });
  // 中心圆
  ctx.strokeStyle = 'rgba(255,255,255,0.25)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(WORLD_W / 2, WORLD_H / 2, 70, 0, Math.PI * 2);
  ctx.stroke();
}

/** 像素花草（广场用） */
function drawFlower(ctx, f) {
  ctx.fillStyle = f.color;
  ctx.fillRect(f.x - f.size / 2, f.y - f.size / 2, f.size, f.size);
  if (f.size > 2.5) {
    ctx.fillStyle = '#ffe66d';
    ctx.fillRect(f.x - 1, f.y - 1, 2, 2);
  }
}

module.exports = { getPropSprite, drawProp, decorateFloor, drawFlower };
