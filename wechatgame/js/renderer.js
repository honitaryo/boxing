const { createOffscreenCanvas } = require('./platform');
const {
  CANVAS_W, CANVAS_H, WORLD_W, WORLD_H, TILE, COLORS,
  MOBILE_ENTITY_SCALE, ROBOT_SCALE
} = require('./config');
const { hash2, shadeColor, hexToRgb } = require('./utils');
const { decorateFloor, drawProp, drawFlower } = require('./scenery');
class HD2DRenderer {
  constructor(canvas, dpr = 1) {
    this.canvas = canvas;
    this.dpr = dpr || 1;
    try {
      this.ctx = canvas.getContext('2d', { alpha: false });
    } catch (e) {
      this.ctx = canvas.getContext('2d');
    }
    if (!this.ctx) this.ctx = canvas.getContext('2d');
    // canvasW/H 始终是逻辑分辨率（与 UI/触控一致）
    this.canvasW = CANVAS_W;
    this.canvasH = CANVAS_H;
    this.entityScale = MOBILE_ENTITY_SCALE;
    this.robotScale = ROBOT_SCALE;
    this.camera = { x: WORLD_W / 2, y: WORLD_H / 2 };
    this.viewScaleX = 1;
    this.viewScaleY = 1;
    /** 几何平均，供 overlay 近似半径等 */
    this.viewScale = 1;
    this.viewOffsetX = 0;
    this.viewOffsetY = 0;
    this.shake = 0;
    this.time = 0;
    this.worldLayer = null;
    this.fxOverlay = null;
    this.shadeCache = {};
    this._sorted = [];
    this.updateCamera();
  }

  /** 世界坐标 → 屏幕坐标（按手机宽高分别缩放，铺满且不裁切） */
  toScreen(wx, wy) {
    return {
      x: wx * this.viewScaleX + this.viewOffsetX,
      y: wy * this.viewScaleY + this.viewOffsetY
    };
  }

  /** 屏幕尺寸变化时重建缓冲与特效层（w/h 为逻辑像素） */
  resize(w, h, dpr) {
    this.canvasW = w;
    this.canvasH = h;
    if (dpr) this.dpr = dpr;
    const ratio = this.dpr || 1;
    if (this.canvas) {
      this.canvas.width = Math.floor(w * ratio);
      this.canvas.height = Math.floor(h * ratio);
    }
    if (this.ctx) {
      this.ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      this.ctx.imageSmoothingEnabled = true;
    }
    this.fxOverlay = null;
    this.updateCamera();
  }

  bake(gameMap, level = null) {
    this.bakeWorldLayer(gameMap, level);
    this.bakeTrees(gameMap);
    this.bakeFxOverlay(level);
    this.updateCamera();
  }

  bakeWorldLayer(gameMap, level) {
    const c = createOffscreenCanvas(WORLD_W, WORLD_H);
    const ctx = c.getContext('2d');
    const tones = level?.getFloorTones?.() || [
      COLORS.grass1, COLORS.grass2, COLORS.grass3, COLORS.grass4, COLORS.grass5
    ];
    const img = ctx.createImageData(WORLD_W, WORLD_H);
    const data = img.data;
    const tonesRGB = tones.map(hexToRgb);
    const blade = hexToRgb(COLORS.grassBlade);
    const style = level?.floorStyle || 'grass';
    const isGrass = style === 'grass' || style === 'ruin';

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
        if (n2 > 0.72 && isGrass && !level?.floorPalette) {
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

    decorateFloor(ctx, style);

    for (const f of gameMap.flowers) drawFlower(ctx, f);

    // 静态道具按 Y 排序后烘焙进地面层
    const props = gameMap.props
      .filter(p => p.kind !== 'button' && p.kind !== 'exit')
      .slice()
      .sort((a, b) => a.y - b.y);
    for (const p of props) drawProp(ctx, p);

    this.worldLayer = c;
  }

  bakeTrees(gameMap) {
    for (const t of gameMap.trees) {
      const pad = 8;
      const w = Math.ceil(t.r * 2.4) + pad * 2;
      const h = Math.ceil(t.h * 0.7 + t.r * 1.2) + pad * 2;
      const c = createOffscreenCanvas(w, h);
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

  bakeFxOverlay(level = null) {
    const cw = this.canvasW;
    const ch = this.canvasH;
    const c = createOffscreenCanvas(cw, ch);
    const ctx = c.getContext('2d');
    const style = level?.floorStyle || 'grass';

    let glow = 'rgba(255,240,180,0.08)';
    let vigA = 0.4;
    if (style === 'concrete') { glow = 'rgba(180,200,220,0.05)'; vigA = 0.55; }
    if (style === 'rubber') { glow = 'rgba(255,120,100,0.06)'; vigA = 0.45; }
    if (style === 'wood') { glow = 'rgba(255,200,120,0.1)'; vigA = 0.35; }
    if (style === 'metal') { glow = 'rgba(160,200,220,0.07)'; vigA = 0.5; }
    if (style === 'ruin') { glow = 'rgba(255,140,60,0.07)'; vigA = 0.48; }
    if (style === 'ring') { glow = 'rgba(220,120,180,0.08)'; vigA = 0.5; }

    let grad = ctx.createRadialGradient(cw * 0.7, ch * 0.2, 50, cw * 0.7, ch * 0.2, cw * 0.8);
    grad.addColorStop(0, glow);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, cw, ch);

    const vig = ctx.createRadialGradient(cw / 2, ch / 2, cw * 0.3, cw / 2, ch / 2, cw * 0.7);
    vig.addColorStop(0, 'rgba(0,0,0,0)');
    vig.addColorStop(1, `rgba(0,0,0,${vigA})`);
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, cw, ch);

    ctx.fillStyle = 'rgba(0,0,0,0.03)';
    for (let y = 0; y < ch; y += 2) ctx.fillRect(0, y, cw, 1);
    this.fxOverlay = c;
  }

  updateCamera() {
    const cw = this.canvasW;
    const ch = this.canvasH;
    this.camera.x = WORLD_W / 2;
    this.camera.y = WORLD_H / 2;
    // 按手机比例分别缩放：铺满全屏、不超出、无黑边
    this.viewScaleX = cw / WORLD_W;
    this.viewScaleY = ch / WORLD_H;
    this.viewScale = Math.sqrt(this.viewScaleX * this.viewScaleY);
    this.viewOffsetX = 0;
    this.viewOffsetY = 0;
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

  drawRobot(ctx, x, y, facing, frame, state, _color, _isPlayer, exposed, skin) {
    const f = facing;

    if (exposed && state !== 'ko') {
      ctx.fillStyle = COLORS.expose;
      ctx.beginPath();
      ctx.arc(x, y - 4, 22, 0, Math.PI * 2);
      ctx.fill();
    }

    // 皮肤配色：仅本地玩家传入 skin；默认配色对所有实体（对手/AI）保持不变
    const pal = skin && skin.colors;
    const body = (pal && pal.body) || COLORS.robotBody;
    const dark = (pal && pal.dark) || COLORS.robotDark;
    const mid = (pal && pal.mid) || COLORS.robotDark;
    const hi = (pal && pal.hi) || '#d0d0d0';
    const eyeColor = (pal && pal.eye) || COLORS.robotEye;

    // 倒地：身体横躺在地上
    if (state === 'ko') {
      ctx.fillStyle = COLORS.shadow;
      ctx.beginPath();
      ctx.ellipse(x, y + 4, 18, 5, 0, 0, Math.PI * 2);
      ctx.fill();

      const dir = f > 0 ? 1 : -1;
      // 躯干横躺
      ctx.fillStyle = body;
      ctx.fillRect((x - 12) | 0, (y - 4) | 0, 22, 10);
      ctx.fillStyle = mid;
      ctx.fillRect((x - 10) | 0, (y - 2) | 0, 16, 6);
      // 头
      const hx = (x + dir * 12 - 5) | 0;
      const hy = (y - 6) | 0;
      ctx.fillStyle = body;
      ctx.fillRect(hx, hy, 12, 10);
      ctx.fillStyle = hi;
      ctx.fillRect(hx + 2, hy + 2, 8, 6);
      // 熄灭的眼睛（X）
      ctx.fillStyle = COLORS.robotEyeDead;
      ctx.fillRect(hx + 3, hy + 3, 2, 2);
      ctx.fillRect(hx + 7, hy + 3, 2, 2);
      ctx.fillStyle = '#555';
      ctx.fillRect(hx + 3, hy + 3, 1, 1);
      ctx.fillRect(hx + 4, hy + 4, 1, 1);
      ctx.fillRect(hx + 7, hy + 3, 1, 1);
      ctx.fillRect(hx + 8, hy + 4, 1, 1);
      // 天线耷拉
      ctx.fillStyle = '#888';
      ctx.fillRect(hx + 5, hy - 3, 2, 3);
      ctx.fillStyle = '#aa3333';
      ctx.fillRect(hx + 4 + dir, hy - 4, 3, 2);
      // 四肢摊开
      ctx.fillStyle = dark;
      ctx.fillRect((x - 16) | 0, (y - 2) | 0, 5, 4);
      ctx.fillRect((x + 10) | 0, (y) | 0, 5, 4);
      ctx.fillRect((x - 6) | 0, (y + 4) | 0, 4, 5);
      ctx.fillRect((x + 2) | 0, (y + 5) | 0, 4, 5);
      return;
    }

    const sx = (x - 10) | 0;
    const sy = (y - 18) | 0;

    ctx.fillStyle = COLORS.shadow;
    ctx.beginPath();
    ctx.ellipse(x, y + 10, 10, 4, 0, 0, Math.PI * 2);
    ctx.fill();

    const bounce = state === 'walk' ? Math.sin(frame * Math.PI / 2) * 2 : 0;
    const by = sy - bounce;

    ctx.fillStyle = body;
    ctx.fillRect(sx + 2, by + 8, 16, 12);
    ctx.fillStyle = mid;
    ctx.fillRect(sx + 4, by + 10, 12, 8);
    ctx.fillStyle = body;
    ctx.fillRect(sx + 4, by, 12, 10);
    ctx.fillStyle = hi;
    ctx.fillRect(sx + 6, by + 2, 8, 6);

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

    if (state === 'stun') {
      ctx.fillStyle = `rgba(255,200,0,${0.3 + Math.sin(this.time * 0.3) * 0.2})`;
      ctx.beginPath();
      ctx.arc(x, y - 10, 18, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  stepFx(e) {
    const ps = e.fx;
    if (e.state === 'punch') {
      if (e.type === 'player') this.emitFlameParticles(e, ps);
      else this.emitLaserParticles(e, ps);
    }
    for (let i = ps.length - 1; i >= 0; i--) {
      const p = ps[i];
      p.life--;
      if (p.life <= 0) {
        ps.splice(i, 1);
        continue;
      }
      p.x += p.vx;
      p.y += p.vy;
      p.vx *= 0.92;
      p.vy *= 0.92;
      if (p.kind !== 'laser') {
        p.y -= 0.28;
        p.size += 0.03;
      }
    }
  }

  emitFlameParticles(e, ps) {
    const pd = e.punchDir || { x: e.facing, y: 0 };
    const px = e.x + pd.x * 24;
    const py = e.y - 2 + pd.y * 24;
    for (let i = 0; i < 3; i++) {
      const life = 16 + Math.random() * 14;
      ps.push({
        kind: 'flame',
        x: px + (Math.random() - 0.5) * 6,
        y: py + (Math.random() - 0.5) * 4,
        vx: Math.cos(Math.random() * Math.PI * 2) * (0.25 + Math.random() * 0.7),
        vy: Math.sin(Math.random() * Math.PI * 2) * (0.25 + Math.random() * 0.7) - 0.4 - Math.random() * 0.9,
        life,
        maxLife: life,
        size: 1.6 + Math.random() * 2.6,
        seed: Math.random() * 6.28
      });
    }
    if (ps.length > 150) ps.splice(0, ps.length - 150);
  }

  emitLaserParticles(e, ps) {
    const pd = e.punchDir || { x: e.facing, y: 0 };
    const px = e.x + pd.x * 24;
    const py = e.y - 2 + pd.y * 24;
    for (let i = 0; i < 3; i++) {
      const life = 10 + Math.random() * 12;
      const sp = 1.6 + Math.random() * 3.4;
      ps.push({
        kind: 'laser',
        x: px + (Math.random() - 0.5) * 4,
        y: py + (Math.random() - 0.5) * 3,
        vx: pd.x * sp,
        vy: pd.y * sp + (Math.random() - 0.5) * 1.2,
        life,
        maxLife: life,
        size: 1.8 + Math.random() * 2.2,
        seed: Math.random() * 6.28
      });
    }
    if (ps.length > 150) ps.splice(0, ps.length - 150);
  }

  drawFxParticles(ctx, e) {
    const ps = e.fx;
    if (!ps || ps.length === 0) return;
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < ps.length; i++) {
      const p = ps[i];
      if (p.kind === 'laser') this.drawLaserParticle(ctx, p);
      else this.drawFlameParticle(ctx, p);
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  drawFlameParticle(ctx, p) {
    const t = p.life / p.maxLife;
    if (t <= 0) return;
    const flicker = 0.75 + 0.25 * Math.sin(this.time * 0.6 + p.seed * 3);
    const grow = 0.45 + Math.sin(t * Math.PI) * 0.75;
    const size = p.size * grow * flicker;
    const alpha = Math.min(1, t * 1.5) * 0.55;
    ctx.fillStyle = `rgba(255,${Math.round(140 + t * 115)},${Math.round(40 + t * 120)},${alpha})`;
    ctx.beginPath();
    ctx.arc(p.x, p.y, Math.max(0.5, size), 0, Math.PI * 2);
    ctx.fill();
  }

  drawLaserParticle(ctx, p) {
    const t = p.life / p.maxLife;
    if (t <= 0) return;
    const alpha = Math.min(1, t * 1.6) * 0.7;
    const w = Math.max(0.8, p.size * t);
    const ex = p.x - p.vx * 2.6;
    const ey = p.y - p.vy * 2.6;
    ctx.strokeStyle = `rgba(120,210,255,${alpha})`;
    ctx.lineCap = 'round';
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.moveTo(ex, ey);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    ctx.fillStyle = `rgba(230,250,255,${alpha * 0.9})`;
    ctx.beginPath();
    ctx.arc(p.x, p.y, Math.max(0.6, w * 0.7), 0, Math.PI * 2);
    ctx.fill();
  }

  drawLocalMarker(ctx, x, y) {
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y + 2, 16, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    ctx.font = 'bold 10px sans-serif';
    ctx.textAlign = 'center';
    const r = this.dpr || 1;
    ctx.fillText('我', Math.round(x * r) / r, Math.round((y - 22) * r) / r);
  }

  render(gameMap, entities, players, level, game) {
    this.time++;
    const ctx = this.ctx;
    this.updateCamera();

    const shakeX = this.shake > 0 ? (Math.random() - 0.5) * this.shake : 0;
    const shakeY = this.shake > 0 ? (Math.random() - 0.5) * this.shake : 0;
    const sx = this.viewScaleX;
    const sy = this.viewScaleY;
    const ox = this.viewOffsetX + shakeX;
    const oy = this.viewOffsetY + shakeY;

    ctx.fillStyle = '#0a0a0a';
    ctx.fillRect(0, 0, this.canvasW, this.canvasH);

    ctx.save();
    ctx.translate(ox, oy);
    ctx.scale(sx, sy);

    if (this.worldLayer) {
      ctx.drawImage(this.worldLayer, 0, 0);
    } else {
      ctx.fillStyle = COLORS.grass2;
      ctx.fillRect(0, 0, WORLD_W, WORLD_H);
    }

    // 角色/树木保持近似圆形观感：抵消地图非等比拉伸
    const avg = this.viewScale;
    const entKX = (avg / sx) * this.entityScale;
    const entKY = (avg / sy) * this.entityScale;
    const robotKX = entKX * this.robotScale;
    const robotKY = entKY * this.robotScale;

    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    for (const t of gameMap.trees) {
      ctx.beginPath();
      ctx.ellipse(t.x, t.y + 8 * entKY, t.r * 0.8 * entKX, t.r * 0.28 * entKY, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    const all = this._sorted;
    all.length = 0;
    for (let i = 0; i < entities.length; i++) all.push(entities[i]);
    all.sort((a, b) => {
      const ay = a.drawY != null ? a.drawY : a.y;
      const by = b.drawY != null ? b.drawY : b.y;
      return ay - by;
    });

    for (let i = 0; i < all.length; i++) {
      const e = all[i];
      const dx = e.drawX != null ? e.drawX : e.x;
      const dy = e.drawY != null ? e.drawY : e.y;
      const facing = e.drawFacing != null ? e.drawFacing : e.facing;
      ctx.save();
      ctx.translate(dx, dy);
      ctx.scale(robotKX, robotKY);
      ctx.translate(-dx, -dy);
      this.drawRobot(ctx, dx, dy, facing, e.animFrame, e.state,
        e.type === 'player' ? e.color : null, e.type === 'player', e.isExposed, e.skin);
      if (e.isLocal) this.drawLocalMarker(ctx, dx, dy);
      this.stepFx(e);
      this.drawFxParticles(ctx, e);
      ctx.restore();
    }

    for (const t of gameMap.trees) {
      if (!t.sprite) continue;
      ctx.save();
      ctx.translate(t.x, t.y);
      ctx.scale(entKX, entKY);
      ctx.drawImage(t.sprite, -t.anchorX, -t.anchorY);
      ctx.restore();
    }

    for (const r of gameMap.rocks) {
      ctx.fillStyle = COLORS.rock;
      ctx.beginPath();
      ctx.ellipse(r.x, r.y, r.r * entKX, r.r * entKY, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = COLORS.rockLight;
      ctx.beginPath();
      ctx.ellipse(r.x - r.r * 0.2 * entKX, r.y - r.r * 0.2 * entKY, r.r * 0.6 * entKX, r.r * 0.6 * entKY, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();

    if (level?.renderOverlay) level.renderOverlay(ctx, this, game);
    if (this.fxOverlay) ctx.drawImage(this.fxOverlay, 0, 0, this.canvasW, this.canvasH);

    if (this.shake > 0) this.shake *= 0.9;
    if (this.shake < 0.5) this.shake = 0;
  }
}

module.exports = { HD2DRenderer };
