/**
 * Canvas 菜单 / 联机大厅 / HUD
 */
const { CANVAS_W, CANVAS_H, COLORS, MAX_ONLINE_PLAYERS, SKINS } = require('./config');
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
    this.hostControls = false;
    this._rebuildMenuButtons();
  }

  get w() { return this.layout.screenW; }
  get h() { return this.layout.screenH; }
  get s() { return Math.min(this.w / CANVAS_W, this.h / CANVAS_H); }

  /** 文字坐标对齐到物理像素，减轻发虚 */
  _text(ctx, text, x, y) {
    const r = this.layout.dpr || 1;
    ctx.fillText(text, Math.round(x * r) / r, Math.round(y * r) / r);
  }

  _rebuildMenuButtons() {
    const w = this.w;
    const h = this.h;
    const cols = 2;
    const rows = Math.ceil(this.levels.length / cols);

    const padX = Math.max(22, w * 0.07);
    const gapX = Math.max(12, w * 0.028);
    const gapY = Math.max(8, Math.min(14, h * 0.022));
    const actionH = Math.max(38, Math.min(46, h * 0.11));
    const actionGap = 12;
    const cardW = (w - padX * 2 - gapX * (cols - 1)) / cols;

    // 标题区高度（标题 + 副标题 + 当前关卡）
    const titleSize = Math.max(22, Math.min(34, h * 0.08));
    const headerGap = Math.max(6, h * 0.012);
    const headerH = titleSize + headerGap + 16 + headerGap + 14 + Math.max(10, h * 0.02);

    // 关卡卡片：略增高，间距更疏一点
    let cardH = Math.min(50, Math.max(38, h * 0.095));
    let gridH = rows * cardH + (rows - 1) * gapY;
    const afterGrid = Math.max(14, h * 0.03);
    let blockH = headerH + gridH + afterGrid + actionH;

    // 竖屏/矮屏：压一点卡片高度，保证整块能居中放进屏幕
    if (blockH > h - 16) {
      const overflow = blockH - (h - 16);
      cardH = Math.max(32, cardH - overflow / rows);
      gridH = rows * cardH + (rows - 1) * gapY;
      blockH = headerH + gridH + afterGrid + actionH;
    }

    const blockTop = Math.max(8, (h - blockH) / 2);
    const titleY = blockTop + titleSize * 0.85;
    const subY = titleY + headerGap + 14;
    const levelY = subY + headerGap + 14;
    const gridTop = blockTop + headerH;
    const actionY = gridTop + gridH + afterGrid;

    this._menuLayout = {
      titleY, subY, levelY, titleSize,
      cardH, padX
    };

    this.buttons = [];
    this.levels.forEach((lv, i) => {
      const col = i % cols;
      const row = Math.floor(i / cols);
      this.buttons.push({
        id: 'level:' + lv.id,
        x: padX + col * (cardW + gapX),
        y: gridTop + row * (cardH + gapY),
        w: cardW, h: cardH,
        label: lv.name,
        sub: lv.description,
        levelId: lv.id
      });
    });

    const btnW = Math.min(200, (w - padX * 2 - actionGap * 2) / 3);
    const totalW = btnW * 3 + actionGap * 2;
    const bx0 = (w - totalW) / 2;
    this.buttons.push({
      id: 'start',
      x: bx0, y: actionY, w: btnW, h: actionH,
      label: '单人'
    });
    this.buttons.push({
      id: 'shop',
      x: bx0 + (btnW + actionGap), y: actionY, w: btnW, h: actionH,
      label: '皮肤市场'
    });
    this.buttons.push({
      id: 'match',
      x: bx0 + (btnW + actionGap) * 2, y: actionY, w: btnW, h: actionH,
      label: '在线匹配'
    });
  }

  _rebuildLobbyButtons() {
    const w = this.w;
    const h = this.h;
    const s = this.s;
    const btnH = Math.max(36, Math.min(46, h * 0.1));
    const btnW = Math.min(200, w * 0.3);
    const rowY = Math.min(h * 0.70, h - btnH * 2.6 - 12);
    const gap = 8;
    this.buttons = [];

    this.buttons.push({
      id: 'copy',
      x: w * 0.05,
      y: h * 0.16,
      w: w * 0.9,
      h: Math.max(52, h * 0.14),
      label: '',
      ghost: true
    });

    if (this.lobby && this.lobby.isHost) {
      const totalW = btnW * 3 + gap * 2;
      const x0 = (w - totalW) / 2;
      this.buttons.push({
        id: 'copy_btn',
        x: x0, y: rowY, w: btnW, h: btnH,
        label: '复制房间码'
      });
      this.buttons.push({
        id: 'share',
        x: x0 + btnW + gap, y: rowY, w: btnW, h: btnH,
        label: '转发好友'
      });
      this.buttons.push({
        id: 'match_start',
        x: x0 + (btnW + gap) * 2, y: rowY, w: btnW, h: btnH,
        label: '开始对战'
      });
    } else {
      this.buttons.push({
        id: 'wait',
        x: (w - btnW * 1.2) / 2,
        y: rowY,
        w: btnW * 1.2,
        h: btnH,
        label: '等待房主开始'
      });
    }
    this.buttons.push({
      id: 'leave',
      x: (w - btnW) / 2,
      y: rowY + btnH + 10 * s,
      w: btnW,
      h: btnH * 0.85,
      label: '离开房间'
    });
  }

  selectLevel(id) {
    this.selectedLevelId = id;
  }

  setPlaying(opts) {
    this.screen = 'playing';
    this.banner = null;
    if (opts && opts.isHost != null) {
      this.hostControls = !!opts.isHost;
    }
  }

  setLobby(lobby) {
    this.screen = 'lobby';
    this.lobby = lobby;
    this.hostControls = false;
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
    this.hostControls = false;
    this.shopError = null;
    this._rebuildMenuButtons();
  }

  /** 进入皮肤市场：shop = { coins, owned:[], equipped, error? } */
  setShop(shop) {
    this.screen = 'shop';
    this.shop = shop || { coins: 0, owned: [], equipped: 'default' };
    this.shopError = (shop && shop.error) || null;
    this._rebuildShopButtons();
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
    if (this.screen === 'menu' || this.screen === 'lobby' || this.screen === 'shop') {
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
      if (lx >= 16 * s && lx <= 112 * s && ly >= 12 * s && ly <= 52 * s) {
        if (this.hostControls && this.screen !== 'final') {
          return { id: 'abort' };
        }
        return { id: 'menu' };
      }
    }
    return null;
  }

  draw(ctx) {
    if (this.screen === 'menu') this._drawMenu(ctx);
    else if (this.screen === 'lobby') this._drawLobby(ctx);
    else if (this.screen === 'shop') this._drawShop(ctx);
    else this._drawHUD(ctx);
  }

  _drawMenu(ctx) {
    const w = this.w, h = this.h;
    this._rebuildMenuButtons();
    const layout = this._menuLayout || {};

    ctx.fillStyle = '#0f0f1a';
    ctx.fillRect(0, 0, w, h);

    const g = ctx.createRadialGradient(w * 0.5, (layout.titleY || h * 0.2) - 10, 10, w * 0.5, h * 0.45, Math.max(w, h) * 0.55);
    g.addColorStop(0, 'rgba(233,69,96,0.25)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);

    const titleSize = layout.titleSize || Math.max(22, Math.min(34, h * 0.08));
    ctx.fillStyle = '#e94560';
    ctx.font = `bold ${Math.round(titleSize)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    this._text(ctx, 'UNSPOTTABLE', w / 2, layout.titleY || h * 0.12);

    ctx.fillStyle = '#99aabb';
    ctx.font = `${Math.round(Math.max(11, h * 0.03))}px sans-serif`;
    this._text(ctx, `拳击特工 · 线上最多${MAX_ONLINE_PLAYERS}人`, w / 2, layout.subY || h * 0.18);

    const sel = this.levels.find(l => l.id === this.selectedLevelId);
    ctx.fillStyle = '#e94560';
    ctx.font = `${Math.round(Math.max(11, h * 0.028))}px sans-serif`;
    this._text(ctx, '关卡：' + (sel ? sel.name : ''), w / 2, layout.levelY || h * 0.24);

    if (this.netStatus) {
      ctx.fillStyle = '#ffe66d';
      ctx.font = `${Math.round(Math.max(10, h * 0.028))}px sans-serif`;
      this._text(ctx, this.netStatus, w / 2, h - 10);
    }

    for (const b of this.buttons) {
      if (b.w <= 0) continue;
      const isAction = b.id === 'start' || b.id === 'host' || b.id === 'join' || b.id === 'match' || b.id === 'shop';
      if (isAction) {
        ctx.fillStyle = b.id === 'shop' ? '#4ecdc4' : (b.id === 'match' ? '#e94560' : (b.id === 'join' ? '#4ecdc4' : '#3d5a80'));
        this._roundRect(ctx, b.x, b.y, b.w, b.h, Math.min(8, b.h * 0.2));
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.font = `bold ${Math.round(Math.max(13, b.h * 0.38))}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        this._text(ctx, b.label, b.x + b.w / 2, b.y + b.h / 2);
        continue;
      }
      const selected = b.levelId === this.selectedLevelId;
      ctx.fillStyle = selected ? 'rgba(233,69,96,0.35)' : 'rgba(15,52,96,0.55)';
      this._roundRect(ctx, b.x, b.y, b.w, b.h, 8);
      ctx.fill();
      if (selected) {
        ctx.strokeStyle = '#e94560';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      const padL = Math.max(10, b.w * 0.04);
      ctx.fillStyle = selected ? '#ffe66d' : '#e94560';
      ctx.font = `bold ${Math.round(Math.max(12, Math.min(16, b.h * 0.34)))}px sans-serif`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      this._text(ctx, b.label, b.x + padL, b.y + b.h * 0.36);
      ctx.fillStyle = '#99aabc';
      ctx.font = `${Math.round(Math.max(9, Math.min(12, b.h * 0.24)))}px sans-serif`;
      this._text(ctx, this._truncate(ctx, b.sub, b.w - padL * 2), b.x + padL, b.y + b.h * 0.70);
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
    this._text(ctx, '联机大厅', w / 2, h * 0.12);

    const lobby = this.lobby || {};
    const code = String(lobby.shortCode || lobby.code || '-----');
    const isShort = code.length <= 8;
    ctx.fillStyle = 'rgba(255,230,109,0.12)';
    this._roundRect(ctx, w * 0.05, h * 0.16, w * 0.9, Math.max(52, h * 0.14), 10);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,230,109,0.45)';
    ctx.lineWidth = 1;
    this._roundRect(ctx, w * 0.05, h * 0.16, w * 0.9, Math.max(52, h * 0.14), 10);
    ctx.stroke();

    ctx.fillStyle = '#ffe66d';
    ctx.font = `bold ${Math.round((isShort ? 36 : 14) * s)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const codeBoxH = Math.max(52, h * 0.14);
    this._text(ctx, this._truncate(ctx, code, w * 0.82), w / 2, h * 0.16 + codeBoxH * 0.42);
    ctx.fillStyle = '#99aabb';
    ctx.font = `${Math.round(11 * s)}px sans-serif`;
    this._text(ctx, isShort ? '短房间码 · 点击复制或转发好友' : '点击复制 · 推荐点「转发好友」', w / 2, h * 0.16 + codeBoxH * 0.78);

    ctx.fillStyle = '#99aabb';
    ctx.font = `${Math.round(13 * s)}px sans-serif`;
    ctx.textBaseline = 'alphabetic';
    this._text(ctx,
      lobby.isHost
        ? (lobby.matching ? '在线匹配中 · 等待玩家加入 · 满 2 人后点「开始对战」' : '你是房主 · 满 2 人后点「开始对战」 · 可转发房间码邀请')
        : '已匹配 · 等待房主开始对战…',
      w / 2,
      h * 0.34
    );

    const players = lobby.players || [];
    players.forEach((p, i) => {
      const y = h * 0.40 + i * (28 * s);
      ctx.fillStyle = COLORS[['p1', 'p2', 'p3', 'p4'][p.slot] || 'p1'];
      ctx.font = `bold ${Math.round(16 * s)}px sans-serif`;
      ctx.textAlign = 'center';
      const tag = p.isOwner ? '房主' : `P${(p.slot || 0) + 1}`;
      this._text(ctx, `${tag}  ${p.name || ''}`, w / 2, y);
    });

    for (let i = players.length; i < MAX_ONLINE_PLAYERS; i++) {
      const y = h * 0.40 + i * (28 * s);
      ctx.fillStyle = '#445';
      ctx.font = `${Math.round(14 * s)}px sans-serif`;
      this._text(ctx, `空位 ${i + 1}`, w / 2, y);
    }

    if (this.netStatus) {
      ctx.fillStyle = '#cde';
      ctx.font = `${Math.round(12 * s)}px sans-serif`;
      this._text(ctx, this.netStatus, w / 2, h * 0.66);
    }

    for (const b of this.buttons) {
      if (b.ghost || !b.label) continue;
      const accent = b.id === 'match_start'
        ? '#e94560'
        : (b.id === 'leave' ? '#555' : (b.id === 'share' ? '#4ecdc4' : '#3d5a80'));
      ctx.fillStyle = accent;
      this._roundRect(ctx, b.x, b.y, b.w, b.h, 8);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.font = `bold ${Math.round(Math.max(13, b.h * 0.38))}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      this._text(ctx, b.label, b.x + b.w / 2, b.y + b.h / 2);
    }
  }

  _rebuildShopButtons() {
    const w = this.w, h = this.h;
    const btnW = Math.max(120, Math.min(180, w * 0.4));
    const btnH = Math.max(38, Math.min(46, h * 0.1));
    const backY = h - btnH - Math.max(14, h * 0.025); // 返回按钮贴底
    this.buttons = [];
    this.buttons.push({
      id: 'shop_back',
      x: (w - btnW) / 2,
      y: backY,
      w: btnW,
      h: btnH,
      label: '返回主菜单'
    });

    // 皮肤卡片网格（2 列）：在返回按钮之上自适应分配高度，
    // 不设过高下限，保证任何屏幕都不会盖住按钮
    const cols = 2;
    const padH = Math.max(18, w * 0.045);
    const gap = Math.max(10, w * 0.03);
    const gridTop = h * 0.26;
    const gridBottom = backY - Math.max(10, h * 0.02);
    const rows = Math.ceil(SKINS.length / cols);
    const cardH = Math.max(44, Math.min(92, (gridBottom - gridTop - gap * (rows - 1)) / rows));
    const cardW = (w - padH * 2 - gap * (cols - 1)) / cols;
    SKINS.forEach((skin, i) => {
      const col = i % cols;
      const row = Math.floor(i / cols);
      this.buttons.push({
        id: 'skin:' + skin.id,
        skinId: skin.id,
        x: padH + col * (cardW + gap),
        y: gridTop + row * (cardH + gap),
        w: cardW, h: cardH
      });
    });
  }

  _drawShop(ctx) {
    const w = this.w, h = this.h, s = this.s;
    ctx.fillStyle = '#0e0e18';
    ctx.fillRect(0, 0, w, h);

    ctx.fillStyle = '#4ecdc4';
    ctx.font = `bold ${Math.round(28 * s)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    this._text(ctx, '皮肤市场', w / 2, h * 0.08);

    // 金币栏
    const coins = this.shop ? (this.shop.coins | 0) : 0;
    ctx.fillStyle = 'rgba(255,230,109,0.14)';
    this._roundRect(ctx, w * 0.06, h * 0.11, w * 0.88, Math.max(40, h * 0.07), 8);
    ctx.fill();
    ctx.fillStyle = '#ffe66d';
    ctx.font = `bold ${Math.round(Math.max(20, 24 * s))}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    this._text(ctx, `★ 金币  ${coins}`, w / 2, h * 0.11 + Math.max(40, h * 0.07) / 2);

    if (this.shopError) {
      ctx.fillStyle = '#ff6b81';
      ctx.font = `bold ${Math.round(Math.max(15, 18 * s))}px sans-serif`;
      this._text(ctx, this.shopError, w / 2, h * 0.215);
    }

    const owned = this.shop ? (this.shop.owned || []) : [];
    const equipped = this.shop ? (this.shop.equipped || 'default') : 'default';

    for (const b of this.buttons) {
      if (b.id === 'shop_back') {
        ctx.fillStyle = '#3d5a80';
        this._roundRect(ctx, b.x, b.y, b.w, b.h, 8);
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.font = `bold ${Math.round(15 * s)}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        this._text(ctx, b.label, b.x + b.w / 2, b.y + b.h / 2);
        continue;
      }
      if (!b.skinId) continue;
      const skin = SKINS.find(x => x.id === b.skinId);
      if (!skin) continue;
      const isOwned = owned.indexOf(skin.id) >= 0;
      const isEq = equipped === skin.id;

      ctx.fillStyle = isEq ? 'rgba(233,69,96,0.30)' : 'rgba(15,52,96,0.55)';
      this._roundRect(ctx, b.x, b.y, b.w, b.h, 10);
      ctx.fill();
      if (isEq) {
        ctx.strokeStyle = '#e94560';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      const padL = Math.max(10, b.w * 0.05);
      // 左侧预览方块：小机器人配色示意（不与右侧文字重叠）
      const pal = skin.colors;
      const sw = b.h * 0.52;                 // 预览方块尺寸
      const swx = b.x + padL;
      const swy = b.y + (b.h - sw) / 2;
      ctx.fillStyle = pal.dark;
      ctx.fillRect(swx, swy, sw, sw);
      ctx.fillStyle = pal.body;              // 机壳主体
      ctx.fillRect(swx + sw * 0.12, swy + sw * 0.12, sw * 0.76, sw * 0.76);
      ctx.fillStyle = pal.hi;                // 高光面板
      ctx.fillRect(swx + sw * 0.24, swy + sw * 0.24, sw * 0.52, sw * 0.3);
      ctx.fillStyle = pal.eye;               // 双眼
      ctx.fillRect(swx + sw * 0.28, swy + sw * 0.32, sw * 0.12, sw * 0.14);
      ctx.fillRect(swx + sw * 0.6, swy + sw * 0.32, sw * 0.12, sw * 0.14);
      if (isEq) {
        ctx.strokeStyle = '#e94560';
        ctx.lineWidth = 2;
        ctx.strokeRect(swx - 1, swy - 1, sw + 2, sw + 2);
      }

      // 右侧文字区：名称 / 描述 / 状态 三行
      const tx = swx + sw + padL;
      const tw = b.x + b.w - tx - padL;

      ctx.fillStyle = '#fff';
      ctx.font = `bold ${Math.round(Math.max(13, b.h * 0.22))}px sans-serif`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      this._text(ctx, skin.name, tx, b.y + b.h * 0.22);

      ctx.fillStyle = '#99aabc';
      ctx.font = `${Math.round(Math.max(9, b.h * 0.15))}px sans-serif`;
      this._text(ctx, this._truncate(ctx, skin.desc, tw), tx, b.y + b.h * 0.48);

      let stText, stColor;
      if (isEq) { stText = '✔ 装备中'; stColor = '#e94560'; }
      else if (isOwned) { stText = '点击装备'; stColor = '#4ecdc4'; }
      else { stText = `购买  ${skin.price} 金币`; stColor = '#ffe66d'; }
      ctx.fillStyle = stColor;
      ctx.font = `bold ${Math.round(Math.max(11, b.h * 0.18))}px sans-serif`;
      this._text(ctx, stText, tx, b.y + b.h * 0.75);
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
      this._text(ctx, this.roundText, w / 2, 22 * s);
    }

    this.hudPlayers.forEach((hp, i) => {
      const x = 100 * s + i * 110 * s;
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.fillRect(x, 12 * s, 100 * s, 40 * s);
      ctx.fillStyle = hp.color || COLORS.p1;
      ctx.font = `bold ${Math.round(12 * s)}px sans-serif`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      this._text(ctx, hp.name, x + 8 * s, 28 * s);
      ctx.fillStyle = '#fff';
      ctx.font = `${Math.round(12 * s)}px sans-serif`;
      this._text(ctx, String(hp.score) + (hp.extra || ''), x + 8 * s, 44 * s);
    });

    if (this.hintText) {
      ctx.fillStyle = 'rgba(0,0,0,0.4)';
      ctx.fillRect(40 * s, h - 36 * s, w - 80 * s, 26 * s);
      ctx.fillStyle = '#cde';
      ctx.font = `${Math.round(12 * s)}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      this._text(ctx, this.hintText, w / 2, h - 23 * s);
    }

    const abortBtn = this.hostControls && this.screen !== 'final';
    ctx.fillStyle = abortBtn ? 'rgba(233,69,96,0.75)' : 'rgba(0,0,0,0.5)';
    this._roundRect(ctx, 16 * s, 12 * s, 96 * s, 40 * s, 8 * s);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = `${Math.round(14 * s)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    this._text(ctx, abortBtn ? '终止' : '退出', 64 * s, 32 * s);

    if (this.banner) {
      ctx.fillStyle = 'rgba(0,0,0,0.65)';
      ctx.fillRect(w / 2 - 180 * s, h / 2 - 40 * s, 360 * s, 80 * s);
      ctx.fillStyle = this.banner.color;
      ctx.font = `bold ${Math.round(22 * s)}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      this._text(ctx, this.banner.text, w / 2, h / 2);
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
