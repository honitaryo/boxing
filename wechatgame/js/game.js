const { WORLD_W, WORLD_H, PLAYER_SPEED, PUNCH_RANGE, MAX_ROUNDS, COLORS, MAX_ONLINE_PLAYERS, SKINS } = require('./config');
const { InputManager } = require('./input');
const { Entity } = require('./entity');
const { AIController } = require('./ai');
const { GameMap } = require('./map');
const { HD2DRenderer } = require('./renderer');
const { createLevel } = require('./levels/registry');
const { createOffscreenCanvas, raf, cancelRaf } = require('./platform');
const { UI } = require('./ui');
const { OnlineNetwork, FRAME_INTERVAL, LOCKSTEP_DT, LOCAL_FRAME_MS } = require('./net/online');
const { mulberry32, SeedRng } = require('./utils');

/** 联机回合结束展示时长（按逻辑帧，约 2.8s） */
const LOCKSTEP_END_FRAMES = Math.max(1, Math.round(2800 / FRAME_INTERVAL));
const IDLE_INPUT = { vx: 0, vy: 0, punch: false };
/** 追平/快进后的平滑滑行时长：从追平前绘制位置滑向权威位置，
 *  替代硬吸附瞬移，消除「等待冻结→瞬间跳变」的顿挫感 */
const RESYNC_GLIDE_MS = 260;
/** 等帧同步期（缺口等待/补帧中）本地绘制预测上限（约 6 逻辑帧 ≈ 200ms）：
 *  本地角色保持跟手，恢复后由预测收敛自然回吸到权威位置 */
const SYNC_PREDICT_MAX_STEPS = LOCKSTEP_DT * 6;
/** 联机 NPC 数量：过多会导致每逻辑帧碰撞/AI 尖峰卡顿 */
const ONLINE_AI_COUNT = 12;
/** 联机渲染平滑系数：AI/对手的插值点做阻尼追踪（非直接吸附），
 *  消除逻辑帧到达抖动 / 渲染帧率波动造成的观感抖动；
 *  与本地玩家 _predictLocalDraw 的 smooth 阻尼一致 */
const RENDER_SMOOTH = 0.5;

function makeInputSlot() {
  return { vx: 0, vy: 0, punch: false };
}

class Game {
  constructor(layout) {
    this.layout = layout;
    const sw = layout.screenW;
    const sh = layout.screenH;
    const dpr = layout.dpr || 1;

    // 离屏缓冲用物理像素尺寸，避免文字被放大发虚
    this.buffer = createOffscreenCanvas(
      Math.floor(sw * dpr),
      Math.floor(sh * dpr)
    );
    this.bctx = this.buffer.getContext('2d');
    this._applyBufferDpr();

    this.mainCanvas = layout.canvas;
    this.mainCtx = this.mainCanvas.getContext('2d');
    if (this.mainCtx) {
      this.mainCtx.imageSmoothingEnabled = true;
    }

    this.input = new InputManager(layout);
    this.ui = new UI(layout);
    this.renderer = new HD2DRenderer(this.buffer, dpr);
    this.renderer.resize(sw, sh, dpr);

    this.levelId = 'plaza';
    this.level = null;
    this.map = null;
    this.entities = [];
    this.players = [];
    this.aiControllers = [];
    this.state = 'menu';
    this._initShop();
    this.round = 1;
    this.scores = [0, 0, 0, 0];
    this.playerCount = 1;
    this.winner = null;
    this.gameLoopId = null;
    this._loopRunning = false;
    this.roundReason = '';
    this.npcKoCount = 0;
    this._endTimer = null;

    this.networkMode = false;
    this.lockstep = false;
    this.isHost = false;
    this.mySlot = 0;
    this.network = null;
    this.netSeed = 0;
    this.frameId = 0;
    this._logicAt = 0;
    this._frameAdvanced = false; // 逻辑帧已推进标记：插值窗口「爬满才推进」防回跳
    this._interpAlpha = 1;
    this._glideT0 = 0;
    this._handlingAbort = false;
    this._seedRng = new SeedRng(0);
    this._aiRng = new SeedRng(0);
    this._punchPos = { x: 0, y: 0 };
    this._idleUpload = { vx: 0, vy: 0, punch: false };
    // 空帧沿用上一拍摇杆（出拳不沿用），避免玩家一顿一顿而 NPC 仍流畅
    this._heldInputs = [];
    this._inputScratch = [];
    for (let i = 0; i < MAX_ONLINE_PLAYERS; i++) {
      this._heldInputs[i] = makeInputSlot();
      this._inputScratch[i] = makeInputSlot();
    }

    this._bindUITouch();
  }

  _resetHeldInputs() {
    for (let i = 0; i < this._heldInputs.length; i++) {
      const h = this._heldInputs[i];
      h.vx = 0;
      h.vy = 0;
      h.punch = false;
    }
  }

  /**
   * 解析本帧玩家输入。微信会下发空帧（actionList 无此人），若当静止会把速度清零造成卡顿。
   * 摇杆状态保持到下一包；出拳仅在 _live 帧生效。
   */
  _resolvePlayerInput(slotIdx, inputsBySlot) {
    const raw = inputsBySlot ? inputsBySlot[slotIdx] : null;
    const held = this._heldInputs[slotIdx] || (this._heldInputs[slotIdx] = makeInputSlot());
    const out = this._inputScratch[slotIdx] || (this._inputScratch[slotIdx] = makeInputSlot());

    if (raw && raw._live) {
      held.vx = raw.vx || 0;
      held.vy = raw.vy || 0;
      out.vx = held.vx;
      out.vy = held.vy;
      out.punch = !!raw.punch;
      return out;
    }

    out.vx = held.vx;
    out.vy = held.vy;
    out.punch = false;
    return out;
  }

  /** 缓冲画布按 DPR 放大，绘图仍用逻辑坐标，文字清晰 */
  _applyBufferDpr() {
    const dpr = this.layout.dpr || 1;
    const sw = this.layout.screenW;
    const sh = this.layout.screenH;
    const bw = Math.floor(sw * dpr);
    const bh = Math.floor(sh * dpr);
    if (this.buffer.width !== bw || this.buffer.height !== bh) {
      this.buffer.width = bw;
      this.buffer.height = bh;
    }
    if (this.bctx) {
      this.bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.bctx.imageSmoothingEnabled = true;
    }
  }

  _resizeBuffers() {
    this._applyBufferDpr();
    this.renderer.resize(this.layout.screenW, this.layout.screenH, this.layout.dpr || 1);
  }

  _getNetwork() {
    if (this.network) return this.network;
    this.network = new OnlineNetwork({
      onStatus: (msg) => this.ui.setNetStatus(msg),
      onLobby: (lobby) => {
        if (this.state === 'lobby' || this.state === 'menu') {
          this.state = 'lobby';
          this.ui.setLobby(lobby);
        }
      },
      onMatchStart: (info) => this._onMatchStart(info),
      onMatchAbort: (info) => this._onMatchAbort(info),
      getGame: () => this
    });
    return this.network;
  }

  _onMatchStart(info) {
    try {
      this.networkMode = true;
      this.lockstep = !!info.lockstep;
      this.isHost = !!info.isHost;
      this.mySlot = info.slot != null ? info.slot : 0;
      this.myClientId = info.clientId;
      this.playerCount = Math.max(2, info.playerCount || 2);
      this.levelId = info.levelId || this.ui.selectedLevelId;
      this._netSynced = true;
      if (info.seed == null || info.seed === '') {
        console.warn('[game] match start missing seed, fallback');
      }
      this.netSeed = (info.seed != null ? info.seed : Date.now()) >>> 0;
      this.frameId = 0;
      this.roundSimFrame = 0;
      this._roundBaseFrame = null;
      this._nextRoundAtFrame = null;
      this._simTick = 0;
      this._hudTick = 0;

      (info.players || []).forEach((p) => {
        if (p.slot != null && this.input.players[p.slot]) {
          this.input.players[p.slot].name = p.name || this.input.players[p.slot].name;
        }
      });

      console.log('[game] match start', {
        mySlot: this.mySlot,
        playerCount: this.playerCount,
        seed: this.netSeed,
        levelId: this.levelId
      });

      this.round = 1;
      this.scores = [0, 0, 0, 0];
      this._buildWorld(this.netSeed);
      if (this.players[this.mySlot]) {
        this.players[this.mySlot].isLocal = true;
      }
      this.state = 'playing';
      this.input.enabled = true;
      this.ui.setPlaying({ isHost: !!this.isHost });
      this.ui.hideBanner();
      this.ui.setHint(`帧同步 · 你是 P${this.mySlot + 1}`);
      this.updateHUD();
      this._ensureLoop();
    } catch (e) {
      console.error('[game] _onMatchStart failed', e);
      this.state = 'lobby';
      this.input.enabled = false;
      this.ui.setNetStatus('进入对局失败：' + ((e && e.message) || e));
      if (this.network) {
        this.network._gameStarted = false;
        this.network._enteringMatch = false;
        this.network._started = false;
      }
      throw e;
    }
  }

  /** 用同一随机种子构建地图 + 刷怪，保证帧同步各端一致 */
  _buildWorld(seed) {
    const useSeed = seed != null && seed !== undefined;
    const origRandom = Math.random;
    if (useSeed) Math.random = mulberry32(seed >>> 0);
    try {
      this.level = createLevel(this.levelId);
      this.map = new GameMap(this.level);
      this.renderer.resize(this.layout.screenW, this.layout.screenH, this.layout.dpr || 1);
      this.renderer.bake(this.map, this.level);
      this.initRound(useSeed ? (seed >>> 0) : undefined);
    } finally {
      if (useSeed) Math.random = origRandom;
    }
  }

  _bindUITouch() {
    if (typeof wx === 'undefined') return;
    wx.onTouchStart((e) => {
      const t = (e.touches || e.changedTouches || [])[0];
      if (!t) return;
      const x = t.clientX != null ? t.clientX : t.x;
      const y = t.clientY != null ? t.clientY : t.y;
      const p = this.layout.toLogic(x, y);
      const hit = this.ui.hitTest(p.x, p.y);
      if (!hit) return;

      if (this.state === 'menu') {
        if (hit.id === 'start') {
          this.startLocal(1, this.ui.selectedLevelId);
        } else if (hit.id === 'match') {
          this._startAutoMatch();
        } else if (hit.id === 'shop') {
          this.openShop();
        } else if (hit.levelId) {
          this.ui.selectLevel(hit.levelId);
        }
      } else if (this.state === 'shop') {
        if (hit.id === 'shop_back') {
          this._backToMenuFromShop();
        } else if (hit.skinId) {
          const next = this._handleShopTap(hit.skinId);
          this.ui.setShop(next);
        }
      } else if (this.state === 'lobby') {
        if (hit.id === 'match_start') this._startOnlineMatch();
        else if (hit.id === 'copy' || hit.id === 'copy_btn') this._copyRoomCode();
        else if (hit.id === 'share') this._shareRoomCode();
        else if (hit.id === 'leave') this._leaveOnline();
      } else if (hit.id === 'abort') {
        this._confirmAbortMatch();
      } else if (hit.id === 'menu') {
        if (!this.networkMode || this.state === 'final') {
          this.returnToMenu();
        } else {
          this.showToast('联机对局中请由房主终止');
        }
      }
    });
  }

  _confirmAbortMatch() {
    if (!this.networkMode || !this.isHost || this._handlingAbort) return;
    if (typeof wx === 'undefined' || !wx.showModal) {
      this._abortOnlineMatch();
      return;
    }
    wx.showModal({
      title: '终止游戏',
      content: '将强制结束本局，其他玩家会收到通知并返回菜单。确定吗？',
      confirmText: '终止',
      confirmColor: '#e94560',
      cancelText: '取消',
      success: (r) => {
        if (r.confirm) this._abortOnlineMatch();
      }
    });
  }

  async _abortOnlineMatch() {
    if (!this.networkMode || !this.isHost || this._handlingAbort) return;
    if (!this.network) return;
    try {
      await this.network.abortMatch('房主已强制终止本局');
    } catch (err) {
      console.warn('[abortMatch]', err);
      const msg = (err && (err.errMsg || err.message)) || '终止失败';
      if (wx.showToast) wx.showToast({ title: String(msg).slice(0, 20), icon: 'none' });
      // 本端仍尽量退出，避免卡在对局
      if (!this._handlingAbort) {
        this._onMatchAbort({ reason: '已终止游戏' });
      }
    }
  }

  _onMatchAbort(info) {
    if (this._handlingAbort) return;
    if (this.state === 'menu' || this.state === 'lobby') return;
    this._handlingAbort = true;
    this._nextRoundAtFrame = null;
    this.lockstep = false;
    this.input.enabled = false;
    if (this._endTimer) {
      clearTimeout(this._endTimer);
      this._endTimer = null;
    }
    if (this._toastTimer) {
      clearTimeout(this._toastTimer);
      this._toastTimer = null;
    }

    const reason = (info && info.reason) || '房主已终止游戏';
    const isHostSelf = !!this.isHost;
    const title = isHostSelf ? '已终止游戏' : '对局已终止';
    const content = isHostSelf
      ? '本局已强制结束，其他玩家已收到通知。'
      : reason;

    const finish = () => {
      this.returnToMenu().finally(() => {
        this._handlingAbort = false;
      });
    };

    if (typeof wx !== 'undefined' && wx.showModal) {
      wx.showModal({
        title,
        content,
        showCancel: false,
        confirmText: '返回菜单',
        success: () => finish(),
        fail: () => finish()
      });
    } else {
      finish();
    }
  }

  async _startAutoMatch() {
    try {
      const net = this._getNetwork();
      this.state = 'lobby';
      this.ui.setLobby({
        code: '匹配中',
        isHost: false,
        players: [],
        levelId: this.ui.selectedLevelId
      });
      this.ui.setNetStatus('正在匹配玩家…');
      const res = await net.autoMatch(this.ui.selectedLevelId, 'P1');
      // 无人等待 → 本机成为房主等待匹配（满 2 人后由房主点「开始对战」）
      if (res && res.host) {
        this.ui.setLobby({
          code: net.shortCode || net.code || '匹配中',
          isHost: true,
          matching: true,
          players: net.members,
          levelId: this.ui.selectedLevelId
        });
      }
    } catch (err) {
      console.error('[autoMatch]', err);
      const msg = (err && (err.errMsg || err.message)) || '匹配失败';
      this.state = 'menu';
      this.ui.setMenu();
      this.ui.setNetStatus(msg);
      if (typeof wx !== 'undefined' && wx.showModal) {
        wx.showModal({ title: '在线匹配失败', content: String(msg).slice(0, 500), showCancel: false });
      } else if (typeof wx !== 'undefined' && wx.showToast) {
        wx.showToast({ title: String(msg).slice(0, 20), icon: 'none', duration: 3000 });
      }
    }
  }

  async _startOnlineMatch() {
    try {
      await this._getNetwork().startMatch();
    } catch (err) {
      this.ui.setNetStatus((err && err.message) || '无法开始');
      if (typeof wx !== 'undefined' && wx.showToast) {
        wx.showToast({ title: (err && err.message) || '无法开始', icon: 'none' });
      }
    }
  }

  _getShareCode() {
    // 展示/复制优先短码；转发 query 用 accessInfo（对齐 demo）
    return String(
      (this.network && this.network.shortCode) ||
      (this.ui.lobby && this.ui.lobby.shortCode) ||
      (this.network && this.network.code) ||
      (this.ui.lobby && this.ui.lobby.code) ||
      ''
    ).trim();
  }

  _getAccessInfo() {
    return String(
      (this.network && this.network.accessInfo) ||
      (this.ui.lobby && this.ui.lobby.accessInfo) ||
      ''
    ).trim();
  }

  _copyRoomCode() {
    const code = this._getShareCode();
    if (!code || code === '.....' || code === '-----') {
      this.ui.setNetStatus('房间码尚未生成');
      if (wx.showToast) wx.showToast({ title: '房间码未就绪', icon: 'none' });
      return;
    }
    if (typeof wx === 'undefined') return;

    wx.setClipboardData({
      data: code,
      success: () => {
        this.ui.setNetStatus(`已复制 ${code}`);
        if (wx.showToast) wx.showToast({ title: '已复制 ' + code, icon: 'success' });
      },
      fail: (err) => {
        console.warn('[copy] fail', err);
        this.ui.setNetStatus(`复制失败 · 请转发 · ${code}`);
        if (wx.showModal) {
          wx.showModal({
            title: '房间码 ' + code,
            content: '无法写入剪贴板，请点「转发好友」邀请同伴。',
            confirmText: '转发好友',
            cancelText: '关闭',
            success: (r) => { if (r.confirm) this._shareRoomCode(); }
          });
        }
      }
    });
  }

  _shareRoomCode() {
    const shortCode = this._getShareCode();
    if (!shortCode) {
      if (wx.showToast) wx.showToast({ title: '房间码尚未生成', icon: 'none' });
      return;
    }
    // 只用短码分享，绝不传 accessInfo（过长会触发微信内容审核拦截）
    if (typeof wx.shareAppMessage === 'function') {
      wx.shareAppMessage({
        title: `拳击特工 联机房间 ${shortCode}`,
        query: 'join=' + encodeURIComponent(shortCode)
      });
      this.ui.setNetStatus('已调起转发 · ' + shortCode);
      return;
    }
    // 降级：API 不可用时展示房间码
    if (wx.showModal) {
      wx.showModal({
        title: '房间码',
        content: shortCode,
        showCancel: false
      });
    }
  }

  /** 从分享卡片 query 自动加入（demo: accessInfo=） */
  async tryJoinFromQuery(query) {
    const q = query || {};
    const access = q.accessInfo || '';
    const join = q.join || q.room || '';
    const code = access || join;
    if (!code) return;
    try {
      const net = this._getNetwork();
      this.state = 'lobby';
      this.ui.setLobby({
        code: join || '分享加入',
        accessInfo: access,
        isHost: false,
        players: [],
        levelId: this.ui.selectedLevelId
      });
      await net.joinRoom(String(code), '玩家');
    } catch (err) {
      this.state = 'menu';
      this.ui.setMenu();
      const msg = (err && (err.errMsg || err.message)) || '通过分享加入失败';
      this.ui.setNetStatus(msg);
      if (wx.showModal) wx.showModal({ title: '加入失败', content: msg, showCancel: false });
    }
  }

  async _leaveOnline() {
    if (this.network) {
      try { await this.network.leaveRoom(); } catch (_) {}
      this.network = null;
    }
    this.networkMode = false;
    this.lockstep = false;
    this.isHost = false;
    this._handlingAbort = false;
    this.state = 'menu';
    this.ui.setMenu();
  }

  startLocal(count, levelId) {
    this.networkMode = false;
    this.lockstep = false;
    this.isHost = false;
    this._handlingAbort = false;
    this.mySlot = 0;
    if (this.network) {
      this.network.cleanup(true);
      this.network = null;
    }
    this.playerCount = count || 1;
    this.levelId = levelId || this.ui.selectedLevelId;
    this.level = createLevel(this.levelId);
    this.map = new GameMap(this.level);
    this.renderer.resize(this.layout.screenW, this.layout.screenH, this.layout.dpr || 1);
    this.renderer.bake(this.map, this.level);
    this.round = 1;
    this.scores = [0, 0, 0, 0];
    this.initRound();
    this.state = 'playing';
    this.input.enabled = true;
    this.ui.setPlaying();
    this.updateHUD();
    this._ensureLoop();
  }

  initRound(seed) {
    this.entities = [];
    this.players = [];
    this.aiControllers = [];
    this.winner = null;
    this.roundReason = '';
    this.npcKoCount = 0;
    this._resetHeldInputs();
    this.ui.hideBanner();

    const useSeed = seed != null && seed !== undefined;
    const rnd = useSeed ? mulberry32(seed >>> 0) : Math.random;
    const origRandom = Math.random;
    if (useSeed) Math.random = rnd;

    try {
      // 联机 NPC 数量（两边种子下必须一致）
      const baseAi = this.level.aiCount || 28;
      const aiCount = this.networkMode ? Math.min(ONLINE_AI_COUNT, baseAi) : baseAi;
      for (let i = 0; i < aiCount; i++) {
        let x, y;
        do {
          x = 100 + rnd() * (WORLD_W - 200);
          y = 100 + rnd() * (WORLD_H - 200);
        } while (this.map.checkCollision(x, y, 15));
        const ai = new Entity(x, y, 'ai');
        this.entities.push(ai);
        this.aiControllers.push(new AIController(ai, { mode: this.level.aiMode || 'normal' }));
      }

      for (let i = 0; i < this.playerCount; i++) {
        let x, y, tries = 0;
        do {
          x = 80 + rnd() * (WORLD_W - 160);
          y = 80 + rnd() * (WORLD_H - 160);
          tries++;
        } while (
          tries < 80 && (
            this.map.checkCollision(x, y, 15) ||
            this.players.some(p => Math.hypot(p.x - x, p.y - y) < 180)
          )
        );
        const p = new Entity(x, y, 'player');
        p.color = this.input.players[i].color;
        p.playerIdx = i;
        p.name = this.input.players[i].name;
        p.penalty = 0;
        p.meta = {};
        p.isLocal = this.networkMode && i === this.mySlot;
        // 仅本地玩家应用皮肤；对手玩家/NPC 不设置 → 渲染默认皮肤（他人视角不可见）
        if (i === this.mySlot) p.skin = this._getCurrentSkinPalette();
        this.entities.push(p);
        this.players.push(p);
      }

      this.level.onRoundStart(this);
      this.updateRoundInfo();
    } finally {
      if (useSeed) Math.random = origRandom;
    }
  }

  updateRoundInfo() {
    const netTag = this.networkMode
      ? (this.lockstep ? ` · 帧同步P${(this.mySlot || 0) + 1}` : '')
      : '';
    this.ui.setRoundInfo(`${this.level.name} · 第 ${this.round}/${MAX_ROUNDS} 回合${netTag}`);
    this.ui.setHint(this.level.getHint(this));
  }

  /**
   * 帧同步：每一逻辑帧用全员输入推进一次（各端一致）
   * dt≈2：把 33ms 逻辑帧对齐到单人 ~60fps 的位移/冷却手感
   */
  stepNetworkFrame(frameId, inputsBySlot) {
    if (!this.lockstep) return;
    this.frameId = frameId;

    // 回合结束等待：两端继续按同一 frameId 推进倒计时，禁止用本地 setTimeout
    if (this.state === 'ended' && this._nextRoundAtFrame != null) {
      if (frameId >= this._nextRoundAtFrame) {
        this._beginNextRoundLockstep(frameId);
        // 新回合从本帧起正常模拟
      } else {
        return;
      }
    }

    if (this.state !== 'playing') return;

    if (this._roundBaseFrame == null) this._roundBaseFrame = frameId;
    this.roundSimFrame = Math.max(0, frameId - this._roundBaseFrame);

    for (let i = 0; i < this.entities.length; i++) {
      this.entities[i].savePrev();
    }

    this._seedRng.reseed(((this.netSeed >>> 0) ^ (frameId * 2654435761)) >>> 0);
    const origRandom = Math.random;
    Math.random = this._seedRng.next;
    try {
      this._simulateFrame(inputsBySlot || {}, LOCKSTEP_DT);
    } finally {
      Math.random = origRandom;
    }
    // 不在此处重置 _logicAt（若每帧到达都重置为当前墙钟，rAF 与 33ms 逻辑帧
    // 相位错开会造成插值 alpha 骤降 → 实体回退抖动）。改为标记新帧已到，
    // 由 _updateLockstepVisuals 在插值「爬满」后再推进窗口起点，保证单调平滑。
    this._frameAdvanced = true;
  }

  /** 单帧模拟；dt 为相对单人一帧的时间倍率 */
  _simulateFrame(inputsBySlot, dt = 1) {
    let aliveCount = 0;
    let lastAlive = null;

    for (const p of this.players) {
      if (p.state === 'ko') continue;
      aliveCount++;
      lastAlive = p;

      if (p.state === 'stun') {
        p.update(dt);
        this.map.resolveCollision(p, 12);
        continue;
      }

      let input = this.networkMode && this.lockstep
        ? this._resolvePlayerInput(p.playerIdx, inputsBySlot)
        : (inputsBySlot[p.playerIdx] || IDLE_INPUT);
      input = this.level.filterPlayerInput(p, input, this) || input;
      p.vx = (input.vx || 0) * PLAYER_SPEED;
      p.vy = (input.vy || 0) * PLAYER_SPEED;
      if (input.punch && p.punch()) {
        this.renderer.shake = 3;
        this.checkPunchHit(p);
      }
      p.update(dt);
      this.map.resolveCollision(p, 12);
    }

    for (let i = 0; i < this.aiControllers.length; i++) {
      const ai = this.entities[i];
      let rnd = Math.random;
      if (this.networkMode && this.lockstep) {
        const tick = this.frameId || 0;
        this._aiRng.reseed(
          ((this.netSeed >>> 0) ^ (tick * 2654435761) ^ ((i + 1) * 374761393)) >>> 0
        );
        rnd = this._aiRng.next;
      }
      const punched = this.aiControllers[i].update(this.players, dt, rnd);
      ai.update(dt);
      this.map.resolveCollision(ai, 10);
      if (punched) {
        this.renderer.shake = 2;
        this.checkPunchHit(ai);
      }
    }

    const levelResult = this.level.update(this);
    if (levelResult?.end) {
      this.winner = levelResult.winner || null;
      this.roundReason = levelResult.reason || '';
      if (this.winner) this.scores[this.winner.playerIdx]++;
      this.endRound();
      return;
    }

    if (this.players.length > 1 && aliveCount <= 1) {
      this.winner = lastAlive || null;
      if (this.winner) this.scores[this.winner.playerIdx]++;
      this.roundReason = 'last';
      this.endRound();
      return;
    }

    if (this.playerCount === 1) {
      if (this.npcKoCount >= 8) {
        this.winner = this.players[0];
        this.scores[0]++;
        this.roundReason = 'ko_npc';
        this.endRound();
        return;
      }
      if (this.players[0] && this.players[0].state === 'ko') {
        this.winner = null;
        this.roundReason = 'player_down';
        this.endRound();
        return;
      }
    }

    if (this.networkMode && this.lockstep) {
      this._hudTick = (this._hudTick || 0) + 1;
      if (this._hudTick % 4 === 0) {
        this.updateHUD();
        this.ui.setHint(this.level.getHint(this));
      }
      return;
    }

    this.updateHUD();
    this.ui.setHint(this.level.getHint(this));
  }

  update() {
    if (this.state !== 'playing') return;
    // 帧同步：逻辑由帧队列驱动
    if (this.networkMode && this.lockstep) return;

    const input0 = this.input.getVector(0);
    this._simulateFrame({ 0: input0 });
  }

  /** 联机确定性随机：同一 frame / 实体 / salt 两端一致 */
  _lockstepRnd(entity, salt) {
    let idx = 0;
    for (let i = 0; i < this.entities.length; i++) {
      if (this.entities[i] === entity) { idx = i + 1; break; }
    }
    this._aiRng.reseed(
      ((this.netSeed >>> 0) ^ ((this.frameId | 0) * 2654435761) ^ (idx * 374761393) ^ ((salt | 0) * 668265263)) >>> 0
    );
    return this._aiRng.next;
  }

  checkPunchHit(attacker) {
    const punchPos = attacker.getPunchPos(this._punchPos);
    let best = null;
    let bestDist = PUNCH_RANGE;
    for (let i = 0; i < this.entities.length; i++) {
      const target = this.entities[i];
      if (target === attacker || target.state === 'ko') continue;
      const d = Math.hypot(punchPos.x - target.x, punchPos.y - target.y);
      if (d < bestDist) {
        bestDist = d;
        best = target;
      }
    }
    if (!best) return;

    if (this.level.onPunchHit(this, attacker, best)) return;

    const useSeed = this.networkMode && this.lockstep;
    const rnd = useSeed ? this._lockstepRnd(best, attacker.type === 'player' ? 11 : 17) : Math.random;

    if (best.type === 'player') {
      best.knockout(rnd);
      this.renderer.shake = 8;
    } else {
      best.knockout(rnd);
      this.renderer.shake = 4;
      if (attacker.type === 'player') this.npcKoCount++;
    }
  }

  endRound() {
    if (this.state === 'ended' || this.state === 'final') return;
    this.state = 'ended';
    this.ui.screen = 'ended';
    let msg;
    if (this.winner) {
      const extra = this.roundReason === 'escape' ? '（寿司逃脱）'
        : this.roundReason === 'ko_npc' ? '（击倒达标）' : '';
      msg = `${this.winner.name} 获胜!${extra}`;
      this.ui.showBanner(msg, this.winner.color);
    } else {
      msg = this.roundReason === 'player_down' ? '你被击倒了' : '平局!';
      this.ui.showBanner(msg, '#fff');
    }

    if (this._endTimer) {
      clearTimeout(this._endTimer);
      this._endTimer = null;
    }

    // 联机：用逻辑帧倒计时，保证两端在同一 frameId 开下一局
    if (this.networkMode && this.lockstep) {
      this._nextRoundAtFrame = (this.frameId | 0) + LOCKSTEP_END_FRAMES;
      console.log('[game] endRound lockstep', {
        frameId: this.frameId,
        nextAt: this._nextRoundAtFrame,
        round: this.round
      });
      return;
    }

    this._endTimer = setTimeout(() => {
      this.round++;
      if (this.round > MAX_ROUNDS) {
        this.showFinalWinner();
      } else {
        this.level = createLevel(this.levelId);
        this.map = new GameMap(this.level);
        this.renderer.resize(this.layout.screenW, this.layout.screenH, this.layout.dpr || 1);
        this.renderer.bake(this.map, this.level);
        this.initRound();
        this.state = 'playing';
        this.ui.setPlaying();
      }
    }, 2800);
  }

  /** 联机开下一回合：在双方共同的 frameId 上重建世界，不清空帧队列 */
  _beginNextRoundLockstep(frameId) {
    this._nextRoundAtFrame = null;
    this.round++;
    if (this.round > MAX_ROUNDS) {
      this.showFinalWinner();
      return;
    }

    const nextSeed = ((this.netSeed >>> 0) ^ (this.round * 0x9e3779b9)) >>> 0;
    this._roundBaseFrame = frameId;
    this.roundSimFrame = 0;
    this._buildWorld(nextSeed);

    if (this.players[this.mySlot]) {
      this.players[this.mySlot].isLocal = true;
    }
    for (let i = 0; i < this.players.length; i++) {
      this.players[i].isLocal = (i === this.mySlot);
    }

    this.state = 'playing';
    this.ui.setPlaying({ isHost: !!this.isHost });
    this.ui.hideBanner();
    this._logicAt = 0;
    this.updateRoundInfo();
    console.log('[game] next round lockstep', {
      round: this.round,
      seed: nextSeed,
      frameId,
      base: this._roundBaseFrame
    });
  }

  showFinalWinner() {
    this.ui.screen = 'final';
    this.state = 'final';
    let maxScore = -1, winnerIdx = -1, tie = false;
    for (let i = 0; i < this.playerCount; i++) {
      const adj = this.scores[i];
      if (adj > maxScore) { maxScore = adj; winnerIdx = i; tie = false; }
      else if (adj === maxScore) tie = true;
    }
    // 行情结金币（仅本机视角）：冠军 +150，平局 +50，否则 +20
    let reward = 0;
    if (tie || winnerIdx < 0) {
      reward = 50;
    } else if (winnerIdx === this.mySlot) {
      reward = 150;
    } else {
      reward = 20;
    }
    this._rewardCoins(reward);
    if (reward > 0) this.showToast(`本局金币 +${reward}`);
    if (tie || winnerIdx < 0) {
      this.ui.showBanner('最终平局!', '#fff');
    } else {
      const name = this.input.players[winnerIdx].name;
      this.ui.showBanner(`冠军 ${name}! 得分 ${this.scores[winnerIdx]}`, this.input.players[winnerIdx].color);
    }
    if (this._endTimer) clearTimeout(this._endTimer);
    this._endTimer = setTimeout(() => this.returnToMenu(), 4000);
  }

  updateHUD() {
    const list = [];
    for (let i = 0; i < this.playerCount; i++) {
      const p = this.players[i];
      const sushi = p?.meta?.sushi != null ? ` 寿司${p.meta.sushi}` : '';
      const pen = p?.penalty ? ` !${Math.floor(p.penalty)}` : '';
      const ko = this.playerCount === 1 ? ` KO${this.npcKoCount}/8` : '';
      const role = this.networkMode
        ? (i === this.mySlot ? ' 我' : (this.isHost && i === 0 ? ' 房' : ''))
        : '';
      list.push({
        name: (this.input.players[i].name || ('P' + (i + 1))) + role,
        color: this.input.players[i].color || COLORS.p1,
        score: this.scores[i],
        extra: sushi + pen + ko
      });
    }
    this.ui.setHUD(list);
  }

  render() {
    // 仅在尺寸变化时重置画布；每帧只重设 transform（部分基础库会清掉）
    const dpr = this.layout.dpr || 1;
    const sw = this.layout.screenW;
    const sh = this.layout.screenH;
    const bw = Math.floor(sw * dpr);
    const bh = Math.floor(sh * dpr);
    if (this.buffer.width !== bw || this.buffer.height !== bh) {
      this._applyBufferDpr();
    } else if (this.bctx) {
      this.bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    const ctx = this.bctx;
    if (this.state === 'menu' || this.state === 'lobby' || this.state === 'shop') {
      this.ui.draw(ctx);
    } else {
      this.renderer.render(this.map, this.entities, this.players, this.level, this);
      this.ui.draw(ctx);
      if (this.state === 'playing') this.input.drawControls(ctx);
    }

    const m = this.mainCtx;
    m.setTransform(1, 0, 0, 1, 0, 0);
    m.imageSmoothingEnabled = false;
    m.drawImage(this.buffer, 0, 0);
  }

  /**
   * 联机画面：他人插值/短外推；本地角色按摇杆即时预测（只影响绘制，不改权威状态）
   */
  _updateLockstepVisuals() {
    const now = Date.now();
    let elapsed = this._logicAt ? (now - this._logicAt) : 0;
    let alpha = Math.min(2, elapsed / FRAME_INTERVAL);
    // 插值窗口推进：仅当本段插值已爬满（elapsed>=FRAME_INTERVAL）且期间有
    // 新逻辑帧到达时，才把窗口起点对齐到当前、从新 prev→x 重新爬升。
    // 这样绘制位置单调前进不回退，消除 NPC/对手移动时的抖动；
    // 等帧（无新帧）时保留 alpha>1 的外推分支。
    if (this._frameAdvanced && elapsed >= FRAME_INTERVAL) {
      this._logicAt = now;
      elapsed = 0;
      alpha = 0;
    }
    this._frameAdvanced = false;
    const local = this.players[this.mySlot];

    // 追平平滑滑行：从追平前的绘制位置滑向权威位置（smoothstep 缓动），
    // 替代「等待冻结→瞬间跳变」的硬吸附；期间逻辑帧照常推进，滑行
    // 目标实时跟随权威坐标，结束时无缝交还常规插值
    let glideK = 0;
    if (this._glideT0) {
      glideK = (now - this._glideT0) / RESYNC_GLIDE_MS;
      if (glideK >= 1) {
        this._glideT0 = 0;
        glideK = 0;
        for (let i = 0; i < this.entities.length; i++) {
          this.entities[i]._glideFromX = null;
        }
      } else {
        glideK = glideK * glideK * (3 - 2 * glideK);
      }
    }

    for (let i = 0; i < this.entities.length; i++) {
      const e = this.entities[i];
      if (e === local) continue;

      if (glideK > 0 && e._glideFromX != null) {
        e.drawX = e._glideFromX + (e.x - e._glideFromX) * glideK;
        e.drawY = e._glideFromY + (e.y - e._glideFromY) * glideK;
        continue;
      }

      let tx, ty;
      if (alpha <= 1) {
        tx = e.prevX + (e.x - e.prevX) * alpha;
        ty = e.prevY + (e.y - e.prevY) * alpha;
      } else {
        // 等帧时外推最多 1 帧，减少停住再跳动的顿挫感
        const t = Math.min(1, alpha - 1);
        const speed = Math.hypot(e.vx, e.vy);
        if (speed > 0.1) {
          tx = e.x + e.vx * LOCKSTEP_DT * t;
          ty = e.y + e.vy * LOCKSTEP_DT * t;
        } else {
          tx = e.x;
          ty = e.y;
        }
      }
      // 阻尼追踪插值点：避免绘制坐标直接吸附到每帧跳动的插值点造成抖动
      e.drawX = e.drawX != null ? e.drawX + (tx - e.drawX) * RENDER_SMOOTH : tx;
      e.drawY = e.drawY != null ? e.drawY + (ty - e.drawY) * RENDER_SMOOTH : ty;
    }

    if (local) this._predictLocalDraw(local, elapsed);
  }

  _predictLocalDraw(p, elapsedMs) {
    if (p.state === 'ko') {
      p.drawX = p.x;
      p.drawY = p.y;
      return;
    }
    if (p.state === 'stun' || p.state === 'punch') {
      p.syncDraw(Math.max(0, Math.min(1, elapsedMs / FRAME_INTERVAL)));
      return;
    }

    let input = this.input.peekVector(0);
    input = this.level.filterPlayerInput(p, input, this) || input;

    // 预测上限约 1 逻辑帧，减轻每 rAF 碰撞开销；
    // 等帧同步期（缺口等待/补帧中）放宽：本地角色继续跟手（只影响绘制），
    // 帧恢复后由 smooth 收敛自然回吸到权威位置，等待期不再整屏冻结
    const syncing = !!(this.network && this.network.isSyncing && this.network.isSyncing());
    const maxSteps = syncing ? SYNC_PREDICT_MAX_STEPS : LOCKSTEP_DT;
    const steps = Math.min(maxSteps, Math.max(0, elapsedMs / LOCAL_FRAME_MS));

    let x = p.x + (input.vx || 0) * PLAYER_SPEED * steps;
    let y = p.y + (input.vy || 0) * PLAYER_SPEED * steps;
    x = Math.max(20, Math.min(WORLD_W - 20, x));
    y = Math.max(20, Math.min(WORLD_H - 20, y));

    // 向预测点收敛，避免逻辑帧瞬间把绘制坐标拽回权威点造成「抖一下」
    const smooth = 0.55;
    p.drawX = p.drawX + (x - p.drawX) * smooth;
    p.drawY = p.drawY + (y - p.drawY) * smooth;

    if (Math.abs(input.vx) > 0.12) {
      p.drawFacing = input.vx >= 0 ? 1 : -1;
    } else {
      p.drawFacing = p.facing;
    }
  }

  gameLoop() {
    if (this.state === 'menu' || this.state === 'lobby') {
      this.render();
    } else if (this.networkMode && this.lockstep) {
      if ((this.state === 'playing' || this.state === 'ended') && this.network) {
        // ended 期间也继续上传/消费帧，倒计时靠 frameId 对齐
        const input = this.state === 'playing'
          ? this.input.getNetworkInput()
          : this._idleUpload;
        const uploaded = this.network.uploadLocalInput(input);
        if (uploaded && this.state === 'playing') {
          this.input.commitNetworkInput();
        }
        const frames = this.network.pollLogicFrames();
        // 补帧无望时的快进对齐（如切后台但连接未被判离线）：
        // 平滑滑行到权威坐标，避免按挂起前的时间戳外插造成撕裂/瞬移感
        if (this.network.needResync) {
          this.network.needResync = false;
          this._startResyncGlide();
          this._logicAt = Date.now();
        }
        let consumed = 0;
        for (let i = 0; i < frames.length; i++) {
          const fr = frames[i];
          if (!fr) continue;
          this.stepNetworkFrame(fr.frameId, fr.inputs);
          consumed++;
        }
        // 单拍吞下大积压（补帧分批到达/快进后）：同样滑行过渡，
        // 补帧分多批到达时每批一次平滑追赶，避免多段「冻结→跳变」
        if (consumed >= 4) this._startResyncGlide();
        if (this.state === 'playing') {
          this._updateLockstepVisuals();
        }
      }
      this.render();
    } else {
      this.update();
      for (let i = 0; i < this.entities.length; i++) {
        const e = this.entities[i];
        e.drawX = e.x;
        e.drawY = e.y;
      }
      this.render();
    }
    this.gameLoopId = raf(() => this.gameLoop());
  }

  /** 保证全局只有一条 rAF 循环，避免重复进入关卡后速度叠加 */
  _ensureLoop() {
    if (this._loopRunning) return;
    this._loopRunning = true;
    this.gameLoop();
  }

  /** 追平/快进/大积压吞帧后的平滑过渡：记录各实体当前绘制位置，
   *  随后由 _updateLockstepVisuals 在 RESYNC_GLIDE_MS 内 smoothstep
   *  滑向权威位置，替代硬吸附的瞬移；prev 基线同步对齐到权威坐标，
   *  避免滑行结束交还常规插值时回跳 */
  _startResyncGlide() {
    this._glideT0 = Date.now();
    for (let i = 0; i < this.entities.length; i++) {
      const e = this.entities[i];
      e._glideFromX = e.drawX != null ? e.drawX : e.x;
      e._glideFromY = e.drawY != null ? e.drawY : e.y;
      e.prevX = e.x;
      e.prevY = e.y;
    }
  }

  /** 切后台（wx.onHide）：联机时立即上报静止输入，避免各端沿用旧摇杆方向让我们“滑行” */
  onAppHide() {
    if (this.network && this.networkMode && this.lockstep) {
      this.network.onAppHide();
    }
  }

  /** 回前台（wx.onShow）：重置插值/预测基线，避免按挂起时长错误外推；
   *  挂起期间漏掉的帧由 network 的 frameId 连续性守卫自动触发补帧。 */
  onAppShow() {
    if (!this.networkMode || !this.lockstep) return;
    if (this.network) this.network.onAppShow();
    // 画面直接吸附到权威坐标，防止按挂起前的 elapsed 外推出瞬移
    for (let i = 0; i < this.entities.length; i++) {
      const e = this.entities[i];
      e.savePrev();
      e.drawX = e.x;
      e.drawY = e.y;
    }
    this._logicAt = Date.now();
  }

  showToast(text) {
    if (this._toastTimer) { clearTimeout(this._toastTimer); this._toastTimer = null; }
    this.ui.showBanner(text, '#ffe66d');
    this._toastTimer = setTimeout(() => {
      this.ui.hideBanner();
      this._toastTimer = null;
    }, 1800);
  }

  // ==== 皮肤市场：本地状态与持久化 ====
  _initShop() {
    // 默认：初始 300 金币，仅拥有「原厂白」
    this._shop = { coins: 300, owned: ['default'], equipped: 'default' };
    try {
      const raw = typeof wx !== 'undefined' ? wx.getStorageSync('boxing_shop') : '';
      if (raw && raw.coins != null) {
        const owned = Array.isArray(raw.owned) ? raw.owned : ['default'];
        if (owned.indexOf('default') < 0) owned.push('default');
        this._shop = {
          coins: Math.max(0, raw.coins | 0),
          owned,
          equipped: SKINS.some(s => s.id === raw.equipped && owned.indexOf(s.id) >= 0)
            ? raw.equipped
            : 'default'
        };
      }
    } catch (e) { /* 忽略存储异常 */ }
  }

  _saveShop() {
    try {
      if (typeof wx !== 'undefined') wx.setStorageSync('boxing_shop', this._shop);
    } catch (e) { /* 忽略存储异常 */ }
  }

  /** 当前装备皮肤对象（含 colors），用于本地玩家实体 */
  _getCurrentSkinPalette() {
    const s = SKINS.find(x => x.id === this._shop.equipped);
    return s || SKINS[0];
  }

  _getSkinById(id) {
    return SKINS.find(s => s.id === id) || null;
  }

  /** 市场点选：未拥有→购买并装备（金币不足返回 {ok:false,reason}）；
   *  已拥有→装备。返回最新 shop 状态供 UI 刷新。 */
  _handleShopTap(skinId) {
    const skin = this._getSkinById(skinId);
    if (!skin) return this._shop;
    const owned = this._shop.owned.indexOf(skinId) >= 0;
    if (!owned && skin.price > 0) {
      if (this._shop.coins < skin.price) {
        return { ...this._shop, error: '金币不足' };
      }
      this._shop.coins -= skin.price;
      this._shop.owned.push(skinId);
    }
    this._shop.equipped = skinId;
    this._saveShop();
    return this._shop;
  }

  /** 本机战绩结算金币（本地视角） */
  _rewardCoins(amount) {
    if (amount <= 0) return;
    this._shop.coins += amount;
    this._saveShop();
    if (typeof wx !== 'undefined' && wx.vibrateShort) {
      try { wx.vibrateShort({ type: 'light' }); } catch (_) {}
    }
  }

  /** 进入皮肤市场 */
  openShop() {
    this.state = 'shop';
    this.ui.setShop(this._shop);
  }

  /** 市场回到主菜单 */
  _backToMenuFromShop() {
    this.state = 'menu';
    this.ui.setMenu();
  }

  async returnToMenu() {
    if (this._endTimer) clearTimeout(this._endTimer);
    this._endTimer = null;
    this._nextRoundAtFrame = null;
    if (this._toastTimer) { clearTimeout(this._toastTimer); this._toastTimer = null; }
    this.ui.hideBanner();
    if (this.network) {
      try { await this.network.leaveRoom(); } catch (_) { this.network.cleanup(); }
      this.network = null;
    }
    this.networkMode = false;
    this.lockstep = false;
    this.isHost = false;
    this.mySlot = 0;
    this._handlingAbort = false;
    this.state = 'menu';
    this.round = 1;
    this.scores = [0, 0, 0, 0];
    this.input.enabled = false;
    this.ui.setMenu();
    this._ensureLoop();
  }

  start() {
    this.ui.setMenu();
    this.state = 'menu';
    this.input.enabled = false;
    this._ensureLoop();
  }
}

module.exports = { Game };
