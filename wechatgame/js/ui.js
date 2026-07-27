/**
 * Canvas 菜单 / HUD / 横幅（无 DOM）— 按屏幕尺寸自适应
 * 横屏手机：关卡双列 + 「开始」固定底部，避免被挤出可视区
 */
const { CANVAS_W, CANVAS_H, COLORS } = require('./config');
const { listLevels } = require('./levels/registry');

class UI {
  constructor(layout) {
    this.layout = layout;
    this.screen = 'menu';
    this.levels = listLevels();
    this.selectedLevelId = 'plaza';
    this.banner = null;
    this.roundText = '';
    this.hintText = '';
    this.hudPlayers = [];
    this.buttons = [];
    this._rebuildMenuButtons();
  }

  get w() { return this.layout.screenW; }
  get h() { return this.layout.screenH; }
  /** 相对设计稿 960×640 的缩放 */
  get s() { return Math.min(this.w / CANVAS_W, this.h / CANVAS_H); }

  _rebuildMenuButtons() {
    const w = this.w;
    const h = this.h;
    const cols = 2;
    const padX = Math.max(16, w * 0.04);
    const padTop = Math.max(72, Math.min(96, h * 0.22));
    const padBottom = Math.max(56, Math.min(78, h * 0.18));
    const gapX = Math.max(8, w * 0.02);
    const gapY = Math.max(6, h * 0.015);
    const rows = Math.ceil(this.levels.length / cols);
    const availH = Math.max(80, h - padTop - padBottom);
    const cardH = Math.min(56, Math.max(36, (availH - (rows - 1) * gapY) / rows));
    const cardW = (w - padX * 2 - gapX * (cols - 1)) / cols;

    this.buttons = [];
    this.levels.forEach((lv, i) => {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = padX + col * (cardW + gapX);
      const y = padTop + row * (cardH + gapY);
      this.buttons.push({
        id: 'level:' + lv.id,
        x, y, w: cardW, h: cardH,
        label: lv.name,
        sub: lv.description,
        levelId: lv.id
      });
    });

    const startH = Math.max(40, Math.min(48, h * 0.11));
    const startW = Math.min(280, w * 0.55);
    this.buttons.push({
      id: 'start',
      x: (w - startW) / 2,
      y: h - padBottom + (padBottom - startH) * 0.35,
      w: startW,
      h: startH,
      label: '开始游戏'
    });
  }

  selectLevel(id) {
    this.selectedLevelId = id;
  }

  setPlaying() {
    this.screen = 'playing';
    this.banner = null;
  }

  setMenu() {
    this.screen = 'menu';
    this.banner = null;
    this.hintText = '';
    this.roundText = '';
    this.hudPlayers = [];
    this._rebuildMenuButtons();
  }

  showBanner(text, color) {
    this.banner = { text, color: color || '#fff' };
  }

  hideBanner() {
    this.banner = null;
  }

  setRoundInfo(text) {
    this.roundText = text;
  }

  setHint(text) {
    this.hintText = text || '';
  }

  setHUD(list) {
    this.hudPlayers = list || [];
  }

  hitTest(lx, ly) {
    if (this.screen === 'menu') {
      // 优先检测「开始」，避免被关卡卡片遮挡
      for (let i = this.buttons.length - 1; i >= 0; i--) {
        const b = this.buttons[i];
        if (b.w <= 0) continue;
        if (lx >= b.x && lx <= b.x + b.w && ly >= b.y && ly <= b.y + b.h) {
          return b;
        }
      }
    }
    if (this.screen === 'playing' || this.screen === 'ended' || this.screen === 'final') {
      const s = this.s;
      if (lx >= 16 * s && lx <= 90 * s && ly >= 12 * s && ly <= 44 * s) {
        return { id: 'menu' };
      }
    }
    return null;
  }

  draw(ctx) {
    if (this.screen === 'menu') this._drawMenu(ctx);
    else this._drawHUD(ctx);
  }

  _drawMenu(ctx) {
    const w = this.w, h = this.h, s = this.s;
    this._rebuildMenuButtons();

    ctx.fillStyle = '#0f0f1a';
    ctx.fillRect(0, 0, w, h);

    const g = ctx.createRadialGradient(w * 0.5, h * 0.12, 10, w * 0.5, h * 0.35, Math.max(w, h) * 0.55);
    g.addColorStop(0, 'rgba(233,69,96,0.25)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);

    const titleSize = Math.max(22, Math.min(34, h * 0.08));
    ctx.fillStyle = '#e94560';
    ctx.font = `bold ${Math.round(titleSize)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText('UNSPOTTABLE', w / 2, Math.max(28, h * 0.08));

    ctx.fillStyle = '#99aabb';
    ctx.font = `${Math.round(Math.max(11, h * 0.032))}px sans-serif`;
    ctx.fillText('拳击特工 · 微信小游戏', w / 2, Math.max(46, h * 0.135));

    const sel = this.levels.find(l => l.id === this.selectedLevelId);
    ctx.fillStyle = '#e94560';
    ctx.font = `${Math.round(Math.max(11, h * 0.03))}px sans-serif`;
    ctx.fillText('当前：' + (sel ? sel.name : ''), w / 2, Math.max(64, h * 0.185));

    for (const b of this.buttons) {
      if (b.w <= 0) continue;
      if (b.id === 'start') {
        ctx.fillStyle = '#e94560';
        this._roundRect(ctx, b.x, b.y, b.w, b.h, Math.min(8, b.h * 0.2));
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.font = `bold ${Math.round(Math.max(15, b.h * 0.4))}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(b.label, b.x + b.w / 2, b.y + b.h / 2);
        continue;
      }
      const selected = b.levelId === this.selectedLevelId;
      ctx.fillStyle = selected ? 'rgba(233,69,96,0.35)' : 'rgba(15,52,96,0.55)';
      this._roundRect(ctx, b.x, b.y, b.w, b.h, 6);
      ctx.fill();
      if (selected) {
        ctx.strokeStyle = '#e94560';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      const nameY = b.y + b.h * 0.42;
      const subY = b.y + b.h * 0.78;
      ctx.fillStyle = selected ? '#ffe66d' : '#e94560';
      ctx.font = `bold ${Math.round(Math.max(12, Math.min(16, b.h * 0.32)))}px sans-serif`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(b.label, b.x + 12, nameY);
      ctx.fillStyle = '#99aabc';
      ctx.font = `${Math.round(Math.max(9, Math.min(12, b.h * 0.24)))}px sans-serif`;
      const sub = this._truncate(ctx, b.sub, b.w - 24);
      ctx.fillText(sub, b.x + 12, subY);
    }
  }

  _truncate(ctx, text, maxW) {
    if (!text) return '';
    if (ctx.measureText(text).width <= maxW) return text;
    let t = text;
    while (t.length > 1 && ctx.measureText(t + '…').width > maxW) t = t.slice(0, -1);
    return t + '…';
  }

  _drawHUD(ctx) {
    const w = this.w, h = this.h, s = this.s;
    if (this.roundText) {
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.fillRect(w / 2 - 160 * s, 8 * s, 320 * s, 28 * s);
      ctx.fillStyle = '#fff';
      ctx.font = `${Math.round(13 * s)}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(this.roundText, w / 2, 22 * s);
    }

    this.hudPlayers.forEach((hp, i) => {
      const x = 100 * s + i * 110 * s;
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.fillRect(x, 12 * s, 100 * s, 40 * s);
      ctx.fillStyle = hp.color || COLORS.p1;
      ctx.font = `bold ${Math.round(12 * s)}px sans-serif`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(hp.name, x + 8 * s, 28 * s);
      ctx.fillStyle = '#fff';
      ctx.font = `${Math.round(12 * s)}px sans-serif`;
      ctx.fillText(String(hp.score) + (hp.extra || ''), x + 8 * s, 44 * s);
    });

    if (this.hintText) {
      ctx.fillStyle = 'rgba(0,0,0,0.4)';
      ctx.fillRect(40 * s, h - 36 * s, w - 80 * s, 26 * s);
      ctx.fillStyle = '#cde';
      ctx.font = `${Math.round(12 * s)}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(this.hintText, w / 2, h - 23 * s);
    }

    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    this._roundRect(ctx, 16 * s, 12 * s, 74 * s, 32 * s, 6 * s);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = `${Math.round(12 * s)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('菜单', 53 * s, 28 * s);

    if (this.banner) {
      ctx.fillStyle = 'rgba(0,0,0,0.65)';
      ctx.fillRect(w / 2 - 180 * s, h / 2 - 40 * s, 360 * s, 80 * s);
      ctx.fillStyle = this.banner.color;
      ctx.font = `bold ${Math.round(22 * s)}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(this.banner.text, w / 2, h / 2);
    }
  }

  _roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
}

module.exports = { UI };
