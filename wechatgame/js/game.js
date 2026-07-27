const { WORLD_W, WORLD_H, PLAYER_SPEED, PUNCH_RANGE, MAX_ROUNDS } = require('./config');
const { InputManager } = require('./input');
const { Entity } = require('./entity');
const { AIController } = require('./ai');
const { GameMap } = require('./map');
const { HD2DRenderer } = require('./renderer');
const { createLevel } = require('./levels/registry');
const { createOffscreenCanvas, raf, cancelRaf } = require('./platform');
const { UI } = require('./ui');

class Game {
  constructor(layout) {
    this.layout = layout;
    const sw = layout.screenW;
    const sh = layout.screenH;
    this.buffer = createOffscreenCanvas(sw, sh);
    this.bctx = this.buffer.getContext('2d');
    this.mainCanvas = layout.canvas;
    this.mainCtx = this.mainCanvas.getContext('2d');

    this.input = new InputManager(layout);
    this.ui = new UI(layout);
    this.renderer = new HD2DRenderer(this.buffer);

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
    this.roundReason = '';
    this.npcKoCount = 0;
    this._endTimer = null;

    this._bindUITouch();
  }

  _bindUITouch() {
    if (typeof wx === 'undefined') return;
    wx.onTouchStart((e) => {
      if (this.state === 'menu') {
        const t = (e.touches || e.changedTouches || [])[0];
        if (!t) return;
        const x = t.clientX != null ? t.clientX : t.x;
        const y = t.clientY != null ? t.clientY : t.y;
        const p = this.layout.toLogic(x, y);
        const hit = this.ui.hitTest(p.x, p.y);
        if (!hit) return;
        if (hit.id === 'start') {
          this.startLocal(1, this.ui.selectedLevelId);
        } else if (hit.levelId) {
          this.ui.selectLevel(hit.levelId);
        }
      } else {
        const t = (e.touches || e.changedTouches || [])[0];
        if (!t) return;
        const x = t.clientX != null ? t.clientX : t.x;
        const y = t.clientY != null ? t.clientY : t.y;
        const p = this.layout.toLogic(x, y);
        const hit = this.ui.hitTest(p.x, p.y);
        if (hit && hit.id === 'menu') this.returnToMenu();
      }
    });
  }

  startLocal(count, levelId) {
    this.playerCount = count || 1;
    this.levelId = levelId || this.ui.selectedLevelId;
    this.level = createLevel(this.levelId);
    this.map = new GameMap(this.level);
    this.renderer.resize(this.layout.screenW, this.layout.screenH);
    this.renderer.bake(this.map, this.level);
    this.round = 1;
    this.scores = [0, 0, 0, 0];
    this.initRound();
    this.state = 'playing';
    this.input.enabled = true;
    this.ui.setPlaying();
    this.updateHUD();
    this.gameLoop();
  }

  initRound() {
    this.entities = [];
    this.players = [];
    this.aiControllers = [];
    this.winner = null;
    this.roundReason = '';
    this.npcKoCount = 0;
    this.ui.hideBanner();

    const aiCount = this.level.aiCount || 28;
    for (let i = 0; i < aiCount; i++) {
      let x, y;
      do {
        x = 100 + Math.random() * (WORLD_W - 200);
        y = 100 + Math.random() * (WORLD_H - 200);
      } while (this.map.checkCollision(x, y, 15));
      const ai = new Entity(x, y, 'ai');
      this.entities.push(ai);
      this.aiControllers.push(new AIController(ai, { mode: this.level.aiMode || 'normal' }));
    }

    for (let i = 0; i < this.playerCount; i++) {
      let x, y, tries = 0;
      do {
        x = 80 + Math.random() * (WORLD_W - 160);
        y = 80 + Math.random() * (WORLD_H - 160);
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
      this.entities.push(p);
      this.players.push(p);
    }

    this.level.onRoundStart(this);
    this.updateRoundInfo();
  }

  updateRoundInfo() {
    this.ui.setRoundInfo(`${this.level.name} · 第 ${this.round}/${MAX_ROUNDS} 回合`);
    this.ui.setHint(this.level.getHint(this));
  }

  update() {
    if (this.state !== 'playing') return;

    let aliveCount = 0;
    let lastAlive = null;

    for (const p of this.players) {
      if (p.state === 'ko') continue;
      aliveCount++;
      lastAlive = p;

      if (p.state === 'stun') {
        p.update();
        this.map.resolveCollision(p, 12);
        continue;
      }

      let input = this.input.getVector(p.playerIdx);
      input = this.level.filterPlayerInput(p, input, this) || input;
      p.vx = input.vx * PLAYER_SPEED;
      p.vy = input.vy * PLAYER_SPEED;
      if (input.punch && p.punch()) {
        this.renderer.shake = 3;
        this.checkPunchHit(p);
      }

      p.update();
      this.map.resolveCollision(p, 12);
    }

    for (let i = 0; i < this.aiControllers.length; i++) {
      const ai = this.entities[i];
      const punched = this.aiControllers[i].update(this.players);
      ai.update();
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

    // 多人：最后存活者胜
    if (this.players.length > 1 && aliveCount <= 1) {
      this.winner = lastAlive || null;
      if (this.winner) this.scores[this.winner.playerIdx]++;
      this.roundReason = 'last';
      this.endRound();
      return;
    }

    // 单人：打倒 8 个 NPC 获胜；自己被 KO 则本回合失败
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

    this.updateHUD();
    this.ui.setHint(this.level.getHint(this));
    this.input.update();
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
      } else {
        this.level = createLevel(this.levelId);
        this.map = new GameMap(this.level);
        this.renderer.resize(this.layout.screenW, this.layout.screenH);
        this.renderer.bake(this.map, this.level);
        this.initRound();
        this.state = 'playing';
        this.ui.setPlaying();
      }
    }, 2800);
  }

  showFinalWinner() {
    this.ui.screen = 'final';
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
      list.push({
        name: this.input.players[i].name,
        color: this.input.players[i].color,
        score: this.scores[i],
        extra: sushi + pen + ko
      });
    }
    this.ui.setHUD(list);
  }

  render() {
    const ctx = this.bctx;
    if (this.state === 'menu') {
      this.ui.draw(ctx);
    } else {
      this.renderer.render(this.map, this.entities, this.players, this.level, this);
      this.ui.draw(ctx);
      if (this.state === 'playing') this.input.drawControls(ctx);
    }

    // 全屏 1:1 绘制到主屏
    const m = this.mainCtx;
    const { dpr, screenW, screenH } = this.layout;
    m.setTransform(dpr, 0, 0, dpr, 0, 0);
    m.drawImage(this.buffer, 0, 0, screenW, screenH);
  }

  gameLoop() {
    if (this.state === 'menu') {
      this.render();
      this.gameLoopId = raf(() => this.gameLoop());
      return;
    }
    this.update();
    this.render();
    this.gameLoopId = raf(() => this.gameLoop());
  }

  returnToMenu() {
    if (this.gameLoopId) cancelRaf(this.gameLoopId);
    this.gameLoopId = null;
    if (this._endTimer) clearTimeout(this._endTimer);
    this._endTimer = null;
    this.state = 'menu';
    this.round = 1;
    this.scores = [0, 0, 0, 0];
    this.input.enabled = false;
    this.ui.setMenu();
    this.gameLoop();
  }

  start() {
    this.ui.setMenu();
    this.state = 'menu';
    this.input.enabled = false;
    this.gameLoop();
  }
}

module.exports = { Game };
