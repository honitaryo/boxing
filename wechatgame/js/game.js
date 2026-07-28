const { WORLD_W, WORLD_H, PLAYER_SPEED, PUNCH_RANGE, MAX_ROUNDS, COLORS } = require('./config');
const { InputManager } = require('./input');
const { Entity } = require('./entity');
const { AIController } = require('./ai');
const { GameMap } = require('./map');
const { HD2DRenderer } = require('./renderer');
const { createLevel } = require('./levels/registry');
const { createOffscreenCanvas, raf, cancelRaf } = require('./platform');
const { UI } = require('./ui');
const { OnlineNetwork, FRAME_INTERVAL, LOCKSTEP_DT, LOCAL_FRAME_MS } = require('./net/online');
const { mulberry32 } = require('./utils');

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
    this._interpAlpha = 1;

    this._bindUITouch();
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
      getGame: () => this
    });
    return this.network;
  }

  _onMatchStart(info) {
    this.networkMode = true;
    this.lockstep = !!info.lockstep;
    this.isHost = !!info.isHost;
    this.mySlot = info.slot != null ? info.slot : 0;
    this.myClientId = info.clientId;
    this.playerCount = Math.max(2, info.playerCount || 2);
    this.levelId = info.levelId || this.ui.selectedLevelId;
    this._netSynced = true;
    this.netSeed = (info.seed != null ? info.seed : Date.now()) >>> 0;
    this.frameId = 0;
    this._hudTick = 0;

    (info.players || []).forEach((p) => {
      if (p.slot != null && this.input.players[p.slot]) {
        this.input.players[p.slot].name = p.name || this.input.players[p.slot].name;
      }
    });

    console.log('[game] match start', { mySlot: this.mySlot, playerCount: this.playerCount, seed: this.netSeed });

    this.round = 1;
    this.scores = [0, 0, 0, 0];
    this._buildWorld(this.netSeed);
    // 标记「我」的角色，方便辨认
    if (this.players[this.mySlot]) {
      this.players[this.mySlot].isLocal = true;
    }
    this.state = 'playing';
    this.input.enabled = true;
    this.ui.setPlaying();
    this.ui.hideBanner();
    this.ui.setHint(`帧同步 · 你是 P${this.mySlot + 1}`);
    this.updateHUD();
    this._ensureLoop();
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
      this.initRound(); // 继续用当前（可能已注入）的 Math.random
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
        } else if (hit.id === 'host') {
          this._createOnlineRoom();
        } else if (hit.id === 'join') {
          this._promptJoinRoom();
        } else if (hit.levelId) {
          this.ui.selectLevel(hit.levelId);
        }
      } else if (this.state === 'lobby') {
        if (hit.id === 'match_start') this._startOnlineMatch();
        else if (hit.id === 'copy' || hit.id === 'copy_btn') this._copyRoomCode();
        else if (hit.id === 'share') this._shareRoomCode();
        else if (hit.id === 'leave') this._leaveOnline();
      } else if (hit.id === 'menu') {
        if (this.state === 'final') {
          this.returnToMenu();
        } else {
          this.showToast('当前游戏中不可退出');
        }
      }
    });
  }

  async _createOnlineRoom() {
    try {
      const net = this._getNetwork();
      this.state = 'lobby';
      this.ui.setLobby({
        code: '.....',
        isHost: true,
        players: [{ slot: 0, name: 'P1' }],
        levelId: this.ui.selectedLevelId
      });
      await net.createRoom(this.ui.selectedLevelId, 'P1');
      // 建房成功后提示短码（不自动调剪贴板，避免无手势失败）
      const code = net.code;
      if (code && wx.showModal) {
        wx.showModal({
          title: '房间已创建',
          content: `房间码：${code}\n\n点「复制房间码」或「转发好友」发给同伴`,
          confirmText: '复制房间码',
          cancelText: '关闭',
          success: (r) => {
            if (r.confirm) this._copyRoomCode();
          }
        });
      }
    } catch (err) {
      console.error('[createRoom]', err);
      const msg = (err && (err.errMsg || err.message)) || '创建房间失败';
      this.state = 'menu';
      this.ui.setMenu();
      this.ui.setNetStatus(msg);
      if (typeof wx !== 'undefined' && wx.showModal) {
        wx.showModal({ title: '创建房间失败', content: String(msg).slice(0, 500), showCancel: false });
      } else if (typeof wx !== 'undefined' && wx.showToast) {
        wx.showToast({ title: String(msg).slice(0, 20), icon: 'none', duration: 3000 });
      }
    }
  }

  _promptJoinRoom() {
    if (typeof wx === 'undefined' || !wx.showModal) {
      this.ui.setNetStatus('当前环境不支持输入房间码');
      return;
    }
    const doJoin = async (code) => {
      const trimmed = String(code || '').trim();
      if (!trimmed) {
        if (wx.showToast) wx.showToast({ title: '请输入房间码', icon: 'none' });
        return;
      }
      try {
        const net = this._getNetwork();
        this.state = 'lobby';
        this.ui.setLobby({
          code: trimmed.toUpperCase(),
          isHost: false,
          players: [],
          levelId: this.ui.selectedLevelId
        });
        this.ui.setNetStatus('正在加入…');
        await net.joinRoom(trimmed, '玩家');
        this.ui.setNetStatus('已加入 · 等待房主开始');
      } catch (err) {
        console.error('[joinRoom]', err);
        this.state = 'menu';
        this.ui.setMenu();
        const msg = (err && (err.errMsg || err.message)) || '加入失败';
        this.ui.setNetStatus(msg);
        if (wx.showModal) {
          wx.showModal({ title: '加入失败', content: String(msg).slice(0, 500), showCancel: false });
        }
      }
    };

    wx.showModal({
      title: '加入房间',
      editable: true,
      placeholderText: '输入6位房间码，如 AB3K7P',
      success: async (res) => {
        if (!res.confirm) return;
        let code = (res.content || '').trim();
        // 输入为空时尝试读剪贴板
        if (!code && wx.getClipboardData) {
          try {
            const clip = await new Promise((resolve, reject) => {
              wx.getClipboardData({
                success: (r) => resolve((r && r.data) || ''),
                fail: reject
              });
            });
            code = String(clip || '').trim();
          } catch (_) { /* ignore */ }
        }
        await doJoin(code);
      }
    });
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
    const accessInfo = this._getAccessInfo();
    if (!accessInfo && !shortCode) {
      if (wx.showToast) wx.showToast({ title: '房间未就绪', icon: 'none' });
      return;
    }
    // 对齐 minigame-demo：分享带 accessInfo，好友点开即可加入
    if (typeof wx.shareAppMessage === 'function') {
      wx.shareAppMessage({
        title: shortCode
          ? `来联机对战，房间码 ${shortCode}`
          : '来联机拳击对战',
        query: accessInfo
          ? `accessInfo=${encodeURIComponent(accessInfo)}`
          : `join=${encodeURIComponent(shortCode)}`
      });
      this.ui.setNetStatus(shortCode ? `已调起转发 · ${shortCode}` : '已调起转发');
      return;
    }
    if (wx.showModal) {
      wx.showModal({
        title: '房间码',
        content: shortCode || accessInfo,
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
    this.state = 'menu';
    this.ui.setMenu();
  }

  startLocal(count, levelId) {
    this.networkMode = false;
    this.lockstep = false;
    this.isHost = false;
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
    this.ui.hideBanner();

    const useSeed = seed != null && seed !== undefined;
    const rnd = useSeed ? mulberry32(seed >>> 0) : Math.random;
    const origRandom = Math.random;
    if (useSeed) Math.random = rnd;

    try {
      // 联机 NPC 数量（两边种子下必须一致）
      const baseAi = this.level.aiCount || 28;
      const aiCount = this.networkMode ? Math.min(20, baseAi) : baseAi;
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
    if (this.state !== 'playing' || !this.lockstep) return;
    this.frameId = frameId;

    for (let i = 0; i < this.entities.length; i++) {
      this.entities[i].savePrev();
    }

    const rng = mulberry32(((this.netSeed >>> 0) ^ (frameId * 2654435761)) >>> 0);
    const origRandom = Math.random;
    Math.random = rng;
    try {
      this._simulateFrame(inputsBySlot || {}, LOCKSTEP_DT);
    } finally {
      Math.random = origRandom;
    }
    this._logicAt = Date.now();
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

      let input = inputsBySlot[p.playerIdx] || { vx: 0, vy: 0, punch: false };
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
      const punched = this.aiControllers[i].update(this.players, dt);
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

  checkPunchHit(attacker) {
    const punchPos = attacker.getPunchPos();
    let best = null;
    let bestDist = PUNCH_RANGE;
    for (const target of this.entities) {
      if (target === attacker || target.state === 'ko') continue;
      const d = Math.hypot(punchPos.x - target.x, punchPos.y - target.y);
      if (d < bestDist) {
        bestDist = d;
        best = target;
      }
    }
    if (!best) return;

    if (this.level.onPunchHit(this, attacker, best)) return;

    if (best.type === 'player') {
      best.knockout();
      this.renderer.shake = 8;
    } else {
      best.knockout();
      this.renderer.shake = 4;
      if (attacker.type === 'player') this.npcKoCount++;
    }
  }

  endRound() {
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

    if (this._endTimer) clearTimeout(this._endTimer);
    this._endTimer = setTimeout(() => {
      this.round++;
      if (this.round > MAX_ROUNDS) {
        this.showFinalWinner();
      } else if (this.networkMode && this.lockstep) {
        const nextSeed = ((this.netSeed >>> 0) ^ (this.round * 0x9e3779b9)) >>> 0;
        this._buildWorld(nextSeed);
        this.state = 'playing';
        this.ui.setPlaying();
        this._logicAt = 0;
        if (this.network) {
          this.network.drainAndReset();
        }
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

  showFinalWinner() {
    this.ui.screen = 'final';
    this.state = 'final';
    let maxScore = -1, winnerIdx = -1, tie = false;
    for (let i = 0; i < this.playerCount; i++) {
      const adj = this.scores[i];
      if (adj > maxScore) { maxScore = adj; winnerIdx = i; tie = false; }
      else if (adj === maxScore) tie = true;
    }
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
    if (this.state === 'menu' || this.state === 'lobby') {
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
    const elapsed = this._logicAt ? (Date.now() - this._logicAt) : 0;
    const alpha = Math.min(2, elapsed / FRAME_INTERVAL);
    const local = this.players[this.mySlot];

    for (let i = 0; i < this.entities.length; i++) {
      const e = this.entities[i];
      if (e === local) continue;

      if (alpha <= 1) {
        e.syncDraw(alpha);
      } else {
        // 等帧时外推：最多外推 0.5 帧，避免他人突然定住
        const t = Math.min(0.5, alpha - 1);
        // 使用 vx/vy 作短外推，但若速度接近 0 则不外推防漂移
        const speed = Math.hypot(e.vx, e.vy);
        if (speed > 0.1) {
          e.drawX = e.x + e.vx * LOCKSTEP_DT * t;
          e.drawY = e.y + e.vy * LOCKSTEP_DT * t;
        } else {
          e.drawX = e.x;
          e.drawY = e.y;
        }
      }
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

    // 限制最大预测步长：防止 rAF 延迟导致大跳（最多 3 步≈50ms）
    const maxSteps = 3;
    const steps = Math.min(maxSteps, Math.max(0, elapsedMs / LOCAL_FRAME_MS));

    let x = p.x + (input.vx || 0) * PLAYER_SPEED * steps;
    let y = p.y + (input.vy || 0) * PLAYER_SPEED * steps;
    x = Math.max(20, Math.min(WORLD_W - 20, x));
    y = Math.max(20, Math.min(WORLD_H - 20, y));

    const ox = p.x;
    const oy = p.y;
    p.x = x;
    p.y = y;
    this.map.resolveCollision(p, 12);
    p.drawX = p.x;
    p.drawY = p.y;
    p.x = ox;
    p.y = oy;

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
      if (this.state === 'playing' && this.network) {
        const input = this.input.getNetworkInput();
        const uploaded = this.network.uploadLocalInput(input);
        if (uploaded) {
          this.input.commitNetworkInput();
        }
        const frames = this.network.pollLogicFrames();
        for (let i = 0; i < frames.length; i++) {
          this.stepNetworkFrame(frames[i].frameId, frames[i].inputs);
        }
        this._updateLockstepVisuals();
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

  showToast(text) {
    if (this._toastTimer) { clearTimeout(this._toastTimer); this._toastTimer = null; }
    this.ui.showBanner(text, '#ffe66d');
    this._toastTimer = setTimeout(() => {
      this.ui.hideBanner();
      this._toastTimer = null;
    }, 1800);
  }

  async returnToMenu() {
    if (this._endTimer) clearTimeout(this._endTimer);
    this._endTimer = null;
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
