import {
  CANVAS_W, CANVAS_H, WORLD_W, WORLD_H, TILE, COLORS, CAMERA_SMOOTH
} from './config.js';
import { hash2, shadeColor, hexToRgb } from './utils.js';

export class HD2DRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.camera = { x: WORLD_W / 2, y: WORLD_H / 2 };
    this.shake = 0;
    this.time = 0;
    this.worldLayer = null;
    this.fxOverlay = null;
    this.shadeCache = {};
    this._sorted = [];
  }

  bake(gameMap, level = null) {
    this.bakeWorldLayer(gameMap, level);
    this.bakeTrees(gameMap);
    this.bakeFxOverlay();
  }

  bakeWorldLayer(gameMap, level) {
    const c = document.createElement('canvas');
    c.width = WORLD_W;
    c.height = WORLD_H;
    const ctx = c.getContext('2d');
    const tones = level?.getFloorTones?.() || [
      COLORS.grass1, COLORS.grass2, COLORS.grass3, COLORS.grass4, COLORS.grass5
    ];
    const img = ctx.createImageData(WORLD_W, WORLD_H);
    const data = img.data;
    const tonesRGB = tones.map(hexToRgb);
    const blade = hexToRgb(COLORS.grassBlade);

    for (let wy = 0; wy < WORLD_H; wy += TILE) {
      for (let wx = 0; wx < WORLD_W; wx += TILE) {
        const tx = (wx / TILE) | 0;
        const ty = (wy / TILE) | 0;
        const n = hash2(tx, ty);
        const n2 = hash2(tx * 3, ty * 5);
        const patch = hash2((tx / 6) | 0, (ty / 6) | 0);
        const tone = Math.min(tonesRGB.length - 1, ((n * 0.55 + patch * 0.45) * tonesRGB.length) | 0);
        const [r, g, b] = tonesRGB[tone];
        const maxX = Math.min(TILE, WORLD_W - wx);
        const maxY = Math.min(TILE, WORLD_H - wy);
        for (let dy = 0; dy < maxY; dy++) {
          let i = ((wy + dy) * WORLD_W + wx) * 4;
          for (let dx = 0; dx < maxX; dx++) {
            data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
            i += 4;
          }
        }
        if (n2 > 0.72 && !level?.floorPalette) {
          const bx = wx + 1 + ((n * 5) | 0);
          const by = wy + 1 + ((n2 * 5) | 0);
          const h = 2 + (n2 > 0.9 ? 1 : 0);
          for (let k = 0; k < h; k++) {
            if (bx >= WORLD_W || by + k >= WORLD_H) continue;
            const i = ((by + k) * WORLD_W + bx) * 4;
            data[i] = blade[0]; data[i + 1] = blade[1]; data[i + 2] = blade[2]; data[i + 3] = 255;
          }
        }
      }
    }
    ctx.putImageData(img, 0, 0);

    if (!level || level.id === 'plaza') {
      for (let i = 0; i < 5; i++) {
        const dx = 200 + i * 300, dy = 150 + i * 180;
        ctx.fillStyle = COLORS.dirt;
        ctx.beginPath();
        ctx.ellipse(dx, dy, 80, 50, i * 0.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    for (const f of gameMap.flowers) {
      ctx.fillStyle = f.color;
      ctx.fillRect(f.x - f.size / 2, f.y - f.size / 2, f.size, f.size);
    }

    for (const p of gameMap.props) {
      if (p.kind === 'button' || p.kind === 'exit') continue;
      ctx.fillStyle = p.color || '#666';
      ctx.fillRect(p.x - (p.r || 12), p.y - (p.r || 12), (p.r || 12) * 2, (p.r || 12) * 2);
    }

    this.worldLayer = c;
  }

  bakeTrees(gameMap) {
    for (const t of gameMap.trees) {
      const pad = 8;
      const w = Math.ceil(t.r * 2.4) + pad * 2;
      const h = Math.ceil(t.h * 0.7 + t.r * 1.2) + pad * 2;
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d');
      const ax = (w / 2) | 0;
      const ay = h - pad - 4;
      const canopyY = ay - ((t.h * 0.55) | 0);
      const r = t.r;
      const trunkH = (t.h * 0.55) | 0;
      const trunkW = Math.max(6, (r * 0.28) | 0);

      ctx.fillStyle = COLORS.treeTrunk;
      ctx.fillRect(ax - trunkW / 2, ay - trunkH + 8, trunkW, trunkH);
      ctx.fillStyle = COLORS.treeTrunkLight;
      ctx.fillRect(ax - trunkW / 2 + 1, ay - trunkH + 10, 2, trunkH - 6);

      const layers = [
        { ox: 0, oy: 0, scale: 1.0, color: COLORS.treeLeaf1 },
        { ox: -r * 0.35, oy: -r * 0.15, scale: 0.72, color: COLORS.treeLeaf2 },
        { ox: r * 0.3, oy: -r * 0.1, scale: 0.68, color: COLORS.treeLeaf2 },
        { ox: -r * 0.1, oy: -r * 0.45, scale: 0.62, color: COLORS.treeLeaf3 },
        { ox: 0, oy: -r * 0.55, scale: 0.42, color: COLORS.treeLeaf4 }
      ];
      for (const L of layers) this.drawPixelCanopy(ctx, ax + L.ox, canopyY + L.oy, r * L.scale, L.color);

      const bloom = ctx.createRadialGradient(ax - r * 0.2, canopyY - r * 0.3, 2, ax, canopyY, r * 1.15);
      bloom.addColorStop(0, 'rgba(200,255,160,0.16)');
      bloom.addColorStop(0.45, COLORS.treeLeafGlow);
      bloom.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = bloom;
      ctx.beginPath();
      ctx.arc(ax, canopyY, r * 1.1, 0, Math.PI * 2);
      ctx.fill();

      t.sprite = c;
      t.anchorX = ax;
      t.anchorY = ay;
    }
  }

  bakeFxOverlay() {
    const c = document.createElement('canvas');
    c.width = CANVAS_W;
    c.height = CANVAS_H;
    const ctx = c.getContext('2d');
    let grad = ctx.createRadialGradient(CANVAS_W * 0.7, CANVAS_H * 0.2, 50, CANVAS_W * 0.7, CANVAS_H * 0.2, CANVAS_W * 0.8);
    grad.addColorStop(0, 'rgba(255,240,180,0.08)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

    const vig = ctx.createRadialGradient(CANVAS_W / 2, CANVAS_H / 2, CANVAS_W * 0.3, CANVAS_W / 2, CANVAS_H / 2, CANVAS_W * 0.7);
    vig.addColorStop(0, 'rgba(0,0,0,0)');
    vig.addColorStop(1, 'rgba(0,0,0,0.4)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

    ctx.fillStyle = 'rgba(0,0,0,0.03)';
    for (let y = 0; y < CANVAS_H; y += 2) ctx.fillRect(0, y, CANVAS_W, 1);
    this.fxOverlay = c;
  }

  updateCamera(tx, ty) {
    this.camera.x += (tx - this.camera.x) * CAMERA_SMOOTH;
    this.camera.y += (ty - this.camera.y) * CAMERA_SMOOTH;
    this.camera.x = Math.max(CANVAS_W / 2, Math.min(WORLD_W - CANVAS_W / 2, this.camera.x));
    this.camera.y = Math.max(CANVAS_H / 2, Math.min(WORLD_H - CANVAS_H / 2, this.camera.y));
  }

  drawPixelCanopy(ctx, cx, cy, radius, color) {
    const R = Math.max(8, radius | 0);
    const step = 3;
    const R2 = R * R;
    ctx.fillStyle = color;
    for (let dy = -R; dy <= R; dy += step) {
      for (let dx = -R; dx <= R; dx += step) {
        const d2 = dx * dx + dy * dy;
        if (d2 > R2) continue;
        const edge = Math.sqrt(d2) / R;
        if (edge > 0.82 && hash2((cx + dx) | 0, (cy + dy) | 0) > 0.55) continue;
        const sz = edge > 0.7 ? 2 : 3;
        ctx.fillRect((cx + dx - sz / 2) | 0, (cy + dy - sz / 2) | 0, sz, sz);
      }
    }
  }

  getShade(color, percent) {
    const key = color + percent;
    if (this.shadeCache[key]) return this.shadeCache[key];
    return (this.shadeCache[key] = shadeColor(color, percent));
  }

  drawRobot(ctx, x, y, facing, frame, state, color, isPlayer, exposed) {
    const sx = (x - 10) | 0;
    const sy = (y - 18) | 0;
    const f = facing;

    if (exposed) {
      ctx.fillStyle = COLORS.expose;
      ctx.beginPath();
      ctx.arc(x, y - 4, 22, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.fillStyle = COLORS.shadow;
    ctx.beginPath();
    ctx.ellipse(x, y + 10, 10, 4, 0, 0, Math.PI * 2);
    ctx.fill();

    const bounce = state === 'walk' ? Math.sin(frame * Math.PI / 2) * 2 : 0;
    const by = sy - bounce;
    const body = isPlayer ? color : COLORS.robotBody;
    const dark = isPlayer ? this.getShade(color, -20) : COLORS.robotDark;
    const mid = isPlayer ? this.getShade(color, 20) : COLORS.robotDark;
    const hi = isPlayer ? this.getShade(color, 30) : '#d0d0d0';

    ctx.fillStyle = body;
    ctx.fillRect(sx + 2, by + 8, 16, 12);
    ctx.fillStyle = mid;
    ctx.fillRect(sx + 4, by + 10, 12, 8);
    ctx.fillStyle = body;
    ctx.fillRect(sx + 4, by, 12, 10);
    ctx.fillStyle = hi;
    ctx.fillRect(sx + 6, by + 2, 8, 6);

    const eyeColor = state === 'ko' ? COLORS.robotEyeDead : (isPlayer ? '#ffffff' : COLORS.robotEye);
    const eyeX = f > 0 ? 2 : 0;
    ctx.fillStyle = eyeColor;
    ctx.fillRect(sx + 6 + eyeX, by + 4, 3, 3);
    ctx.fillRect(sx + 11 + eyeX, by + 4, 3, 3);
    ctx.fillStyle = '#000';
    ctx.fillRect(sx + 7 + eyeX + (f > 0 ? 1 : 0), by + 5, 1, 1);
    ctx.fillRect(sx + 12 + eyeX + (f > 0 ? 1 : 0), by + 5, 1, 1);

    ctx.fillStyle = '#888';
    ctx.fillRect(sx + 9, by - 4, 2, 4);
    ctx.fillStyle = '#ff4444';
    ctx.fillRect(sx + 8, by - 6, 4, 2);

    const armSwing = state === 'walk' ? Math.sin(frame * Math.PI / 2) * 3 : 0;
    ctx.fillStyle = dark;
    ctx.fillRect(sx + (f > 0 ? 18 : -4), by + 10 + armSwing, 4, 8);
    ctx.fillRect(sx + (f > 0 ? -2 : 14), by + 10 - armSwing, 4, 8);

    if (state === 'punch') {
      ctx.fillStyle = 'rgba(255,255,255,0.8)';
      ctx.beginPath();
      ctx.arc(x + f * 24, y - 2, 8, 0, Math.PI * 2);
      ctx.fill();
    }
    if (state === 'stun') {
      ctx.fillStyle = `rgba(255,200,0,${0.3 + Math.sin(this.time * 0.3) * 0.2})`;
      ctx.beginPath();
      ctx.arc(x, y - 10, 18, 0, Math.PI * 2);
      ctx.fill();
    }
    if (state === 'ko') {
      ctx.fillStyle = 'rgba(255,0,0,0.3)';
      ctx.beginPath();
      ctx.arc(x, y, 20, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  render(gameMap, entities, players, level, game) {
    this.time++;
    const ctx = this.ctx;

    let tx = 0, ty = 0, count = 0;
    for (const p of players) {
      if (p.state !== 'ko') { tx += p.x; ty += p.y; count++; }
    }
    if (count > 0) { tx /= count; ty /= count; }
    else { tx = WORLD_W / 2; ty = WORLD_H / 2; }
    this.updateCamera(tx, ty);

    const shakeX = this.shake > 0 ? (Math.random() - 0.5) * this.shake : 0;
    const shakeY = this.shake > 0 ? (Math.random() - 0.5) * this.shake : 0;
    const viewX = this.camera.x - CANVAS_W / 2 + shakeX;
    const viewY = this.camera.y - CANVAS_H / 2 + shakeY;

    if (this.worldLayer) {
      ctx.drawImage(this.worldLayer, viewX, viewY, CANVAS_W, CANVAS_H, 0, 0, CANVAS_W, CANVAS_H);
    } else {
      ctx.fillStyle = COLORS.grass2;
      ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
    }

    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    for (const t of gameMap.trees) {
      const sx = t.x - viewX, sy = t.y - viewY;
      if (sx < -100 || sx > CANVAS_W + 100 || sy < -100 || sy > CANVAS_H + 100) continue;
      ctx.beginPath();
      ctx.ellipse(sx, sy + 8, t.r * 0.8, t.r * 0.28, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    const all = this._sorted;
    all.length = 0;
    for (let i = 0; i < entities.length; i++) all.push(entities[i]);
    all.sort((a, b) => a.y - b.y);

    for (let i = 0; i < all.length; i++) {
      const e = all[i];
      const sx = e.x - viewX, sy = e.y - viewY;
      if (sx < -50 || sx > CANVAS_W + 50 || sy < -50 || sy > CANVAS_H + 50) continue;
      this.drawRobot(ctx, sx, sy, e.facing, e.animFrame, e.state,
        e.type === 'player' ? e.color : null, e.type === 'player', e.isExposed);
    }

    for (const t of gameMap.trees) {
      if (!t.sprite) continue;
      const sx = t.x - viewX, sy = t.y - viewY;
      if (sx < -120 || sx > CANVAS_W + 120 || sy < -180 || sy > CANVAS_H + 80) continue;
      ctx.drawImage(t.sprite, sx - t.anchorX, sy - t.anchorY);
    }

    for (const r of gameMap.rocks) {
      const sx = r.x - viewX, sy = r.y - viewY;
      if (sx < -50 || sx > CANVAS_W + 50 || sy < -50 || sy > CANVAS_H + 50) continue;
      ctx.fillStyle = COLORS.rock;
      ctx.beginPath();
      ctx.arc(sx, sy, r.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = COLORS.rockLight;
      ctx.beginPath();
      ctx.arc(sx - r.r * 0.2, sy - r.r * 0.2, r.r * 0.6, 0, Math.PI * 2);
      ctx.fill();
    }

    if (level?.renderOverlay) level.renderOverlay(ctx, this, game);
    if (this.fxOverlay) ctx.drawImage(this.fxOverlay, 0, 0);

    if (this.shake > 0) this.shake *= 0.9;
    if (this.shake < 0.5) this.shake = 0;
  }
}
