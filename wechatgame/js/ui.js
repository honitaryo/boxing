/**
 * Canvas 菜单 / 联机大厅 / HUD
 */
const { CANVAS_W, CANVAS_H, COLORS, MAX_ONLINE_PLAYERS } = require('./config');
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
    this.netStatus = '';
    this.lobby = null; // { code, isHost, players, ... }
    this._rebuildMenuButtons();
  }

  get w() { return this.layout.screenW; }
  get h() { return this.layout.screenH; }
  get s() { return Math.min(this.w / CANVAS_W, this.h / CANVAS_H); }

  _rebuildMenuButtons() {
    const w = this.w;
    const h = this.h;
    const cols = 2;
    const padX = Math.max(16, w * 0.04);
    const padTop = Math.max(64, Math.min(88, h * 0.2));
    const actionH = Math.max(36, Math.min(44, h * 0.1));
    const padBottom = actionH * 3 + 28;
    const gapX = Math.max(8, w * 0.02);
    const gapY = Math.max(4, h * 0.012);
    const rows = Math.ceil(this.levels.length / cols);
    const availH = Math.max(70, h - padTop - padBottom);
    const cardH = Math.min(48, Math.max(32, (availH - (rows - 1) * gapY) / rows));
    const cardW = (w - padX * 2 - gapX * (cols - 1)) / cols;

    this.buttons = [];
    this.levels.forEach((lv, i) => {
      const col = i % cols;
      const row = Math.floor(i / cols);
      this.buttons.push({
        id: 'level:' + lv.id,
        x: padX + col * (cardW + gapX),
        y: padTop + row * (cardH + gapY),
        w: cardW, h: cardH,
        label: lv.name,
        sub: lv.description,
        levelId: lv.id
      });
    });

    const btnW = Math.min(200, (w - padX * 2 - 16) / 3);
    const by = h - padBottom + 8;
    const gap = 8;
    const totalW = btnW * 3 + gap * 2;
    const bx0 = (w - totalW) / 2;
    this.buttons.push({
      id: 'start',
      x: bx0, y: by, w: btnW, h: actionH,
      label: '单人'
    });
    this.buttons.push({
      id: 'host',
      x: bx0 + btnW + gap, y: by, w: btnW, h: actionH,
      label: '创建房间'
    });
    this.buttons.push({
      id: 'join',
      x: bx0 + (btnW + gap) * 2, y: by, w: btnW, h: actionH,
      label: '加入房间'
    });
  }

  _rebuildLobbyButtons() {
    const w = this.w;
    const h = this.h;
    const s = this.s;
    const btnH = Math.max(40, Math.min(48, h * 0.11));
    const btnW = Math.min(220, w * 0.4);
    this.buttons = [];
    if (this.lobby && this.lobby.isHost) {
      this.buttons.push({
        id: 'copy',
        x: w / 2 - btnW - 8, y: h * 0.72, w: btnW, h: btnH,
        label: '复制房间码'
      });
      this.buttons.push({
        id: 'match_start',
        x: w / 2 + 8, y: h * 0.72, w: btnW, h: btnH,
        label: '开始对战'
      });
    } else {
      this.buttons.push({
        id: 'copy',
        x: (w - btnW) / 2, y: h * 0.72, w: btnW, h: btnH,
        label: '复制房间码'
      });
    }
    this.buttons.push({
      id: 'leave',
      x: (w - btnW) / 2, y: h * 0.72 + btnH + 10 * s, w: btnW, h: btnH * 0.85,
      label: '离开房间'
    });
  }

  selectLevel(id) {
    this.selectedLevelId = id;
  }

  setPlaying() {
    this.screen = 'playing';
    this.banner = null;
  }

  setLobby(lobby) {
    this.screen = 'lobby';
    this.lobby = lobby;
    this._rebuildLobbyButtons();
  }

  setMenu() {
    this.screen = 'menu';
    this.banner = null;
    this.hintText = '';
    this.roundText = '';
    this.hudPlayers = [];
    this.lobby = null;
    this.netStatus = '';
    this._rebuildMenuButtons();
  }

  setNetStatus(text) {
    this.netStatus = text || '';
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
    if (this.screen === 'menu' || this.screen === 'lobby') {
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
    else if (this.screen === 'lobby') this._drawLobby(ctx);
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
    ctx.fillText('UNSPOTTABLE', w / 2, Math.max(26, h * 0.07));

    ctx.fillStyle = '#99aabb';
    ctx.font = `${Math.round(Math.max(11, h * 0.03))}px sans-serif`;
    ctx.fillText(`拳击特工 · 线上最多${MAX_ONLINE_PLAYERS}人`, w / 2, Math.max(44, h * 0.12));

    const sel = this.levels.find(l => l.id === this.selectedLevelId);
    ctx.fillStyle = '#e94560';
    ctx.font = `${Math.round(Math.max(11, h * 0.028))}px sans-serif`;
    ctx.fillText('关卡：' + (sel ? sel.name : ''), w / 2, Math.max(58, h * 0.165));

    if (this.netStatus) {
      ctx.fillStyle = '#ffe66d';
      ctx.font = `${Math.round(Math.max(10, h * 0.028))}px sans-serif`;
      ctx.fillText(this.netStatus, w / 2, h - 10);
    }

    for (const b of this.buttons) {
      if (b.w <= 0) continue;
      const isAction = b.id === 'start' || b.id === 'host' || b.id === 'join';
      if (isAction) {
        ctx.fillStyle = b.id === 'host' ? '#e94560' : (b.id === 'join' ? '#4ecdc4' : '#3d5a80');
        this._roundRect(ctx, b.x, b.y, b.w, b.h, Math.min(8, b.h * 0.2));
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.font = `bold ${Math.round(Math.max(13, b.h * 0.38))}px sans-serif`;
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
      ctx.fillStyle = selected ? '#ffe66d' : '#e94560';
      ctx.font = `bold ${Math.round(Math.max(11, Math.min(15, b.h * 0.34)))}px sans-serif`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(b.label, b.x + 10, b.y + b.h * 0.38);
      ctx.fillStyle = '#99aabc';
      ctx.font = `${Math.round(Math.max(9, Math.min(11, b.h * 0.24)))}px sans-serif`;
      ctx.fillText(this._truncate(ctx, b.sub, b.w - 20), b.x + 10, b.y + b.h * 0.72);
    }
  }

  _drawLobby(ctx) {
    const w = this.w, h = this.h, s = this.s;
    this._rebuildLobbyButtons();

    ctx.fillStyle = '#0f0f1a';
    ctx.fillRect(0, 0, w, h);

    ctx.fillStyle = '#e94560';
    ctx.font = `bold ${Math.round(28 * s)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText('联机大厅', w / 2, h * 0.12);

    const lobby = this.lobby || {};
    ctx.fillStyle = '#ffe66d';
    ctx.font = `bold ${Math.round(36 * s)}px sans-serif`;
    ctx.fillText(lobby.code || '-----', w / 2, h * 0.26);

    ctx.fillStyle = '#99aabb';
    ctx.font = `${Math.round(14 * s)}px sans-serif`;
    ctx.fillText(lobby.isHost ? '你是房主 · 满 2 人即可开战' : '等待房主开始对战', w / 2, h * 0.34);

    const players = lobby.players || [];
    players.forEach((p, i) => {
      const y = h * 0.42 + i * (28 * s);
      ctx.fillStyle = COLORS[['p1', 'p2', 'p3', 'p4'][p.slot] || 'p1'];
      ctx.font = `bold ${Math.round(16 * s)}px sans-serif`;
      ctx.textAlign = 'center';
      const tag = p.slot === 0 ? '房主' : `P${p.slot + 1}`;
      ctx.fillText(`${tag}  ${p.name || ''}`, w / 2, y);
    });

    for (let i = players.length; i < MAX_ONLINE_PLAYERS; i++) {
      const y = h * 0.42 + i * (28 * s);
      ctx.fillStyle = '#445';
      ctx.font = `${Math.round(14 * s)}px sans-serif`;
      ctx.fillText(`空位 ${i + 1}`, w / 2, y);
    }

    if (this.netStatus) {
      ctx.fillStyle = '#cde';
      ctx.font = `${Math.round(12 * s)}px sans-serif`;
      ctx.fillText(this.netStatus, w / 2, h * 0.66);
    }

    for (const b of this.buttons) {
      const accent = b.id === 'match_start' ? '#e94560' : (b.id === 'leave' ? '#555' : '#3d5a80');
      ctx.fillStyle = accent;
      this._roundRect(ctx, b.x, b.y, b.w, b.h, 8);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.font = `bold ${Math.round(Math.max(13, b.h * 0.38))}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(b.label, b.x + b.w / 2, b.y + b.h / 2);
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
      ctx.fillRect(w / 2 - 180 * s, 8 * s, 360 * s, 28 * s);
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
