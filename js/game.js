import { WORLD_W, WORLD_H, PLAYER_SPEED, PUNCH_RANGE, MAX_ROUNDS } from './config.js';
import { InputManager } from './input.js';
import { Entity } from './entity.js';
import { AIController } from './ai.js';
import { GameMap } from './map.js';
import { HD2DRenderer } from './renderer.js';
import { createLevel } from './levels/registry.js';

export class Game {
  constructor(levelId = 'plaza') {
    this.canvas = document.getElementById('gameCanvas');
    this.input = new InputManager();
    this.renderer = new HD2DRenderer(this.canvas);
    this.levelId = levelId;
    this.level = createLevel(levelId);
    this.map = new GameMap(this.level);
    this.renderer.bake(this.map, this.level);

    this.entities = [];
    this.players = [];
    this.aiControllers = [];
    this.state = 'menu';
    this.round = 1;
    this.scores = [0, 0, 0, 0];
    this.playerCount = 2;
    this.networkMode = false;
    this.isHost = false;
    this.network = null;
    this.winner = null;
    this.gameLoopId = null;
    this.roundReason = '';
  }

  startLocal(count) {
    this.playerCount = count;
    this.networkMode = false;
    this.isHost = false;
    this.network = null;
    this.initRound();
    document.getElementById('mainMenu').classList.add('hidden');
    document.getElementById('networkPanel').classList.remove('active');
    if (document.activeElement?.blur) document.activeElement.blur();
    this.state = 'playing';
    this.updateHUD();
    this.gameLoop();
  }

  /** 局域网开局：Host 权威模拟，Guest 只渲染同步状态 */
  startNetwork(isHost, network) {
    this.playerCount = 2;
    this.networkMode = true;
    this.isHost = isHost;
    this.network = network;
    this.initRound();
    document.getElementById('mainMenu').classList.add('hidden');
    document.getElementById('networkPanel').classList.add('active');
    if (document.activeElement?.blur) document.activeElement.blur();
    this.state = 'playing';
    this.updateHUD();
    this.gameLoop();
  }

  initRound() {
    this.entities = [];
    this.players = [];
    this.aiControllers = [];
    this.winner = null;
    this.roundReason = '';
    document.getElementById('winnerBanner').style.display = 'none';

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
    const el = document.getElementById('roundInfo');
    const netTag = this.networkMode ? (this.isHost ? ' · 局域网Host' : ' · 局域网Guest') : '';
    el.textContent = `${this.level.name} · 第 ${this.round}/${MAX_ROUNDS} 回合${netTag}`;
    const hint = document.getElementById('levelHint');
    if (hint) hint.textContent = this.level.getHint(this);
  }

  update() {
    if (this.state !== 'playing') return;

    // Guest：不跑模拟，只渲染主机快照
    if (this.networkMode && !this.isHost) return;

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

      const isRemoteP2 = this.networkMode && this.isHost && p.playerIdx === 1;
      if (isRemoteP2) {
        const remote = this.network?.consumeGuestInput?.();
        if (remote) {
          p.vx = (remote.vx || 0) * PLAYER_SPEED;
          p.vy = (remote.vy || 0) * PLAYER_SPEED;
          if (remote.punch && p.punch()) {
            this.renderer.shake = 3;
            this.checkPunchHit(p);
          }
        }
      } else {
        let input = this.input.getVector(p.playerIdx);
        input = this.level.filterPlayerInput(p, input, this) || input;
        p.vx = input.vx * PLAYER_SPEED;
        p.vy = input.vy * PLAYER_SPEED;
        if (input.punch && p.punch()) {
          this.renderer.shake = 3;
          this.checkPunchHit(p);
        }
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

    if (this.players.length > 1 && aliveCount <= 1) {
      this.winner = lastAlive || null;
      if (this.winner) this.scores[this.winner.playerIdx]++;
      this.roundReason = 'last';
      this.endRound();
      return;
    }

    this.updateHUD();
    const hint = document.getElementById('levelHint');
    if (hint) hint.textContent = this.level.getHint(this);
    if (!this.networkMode || this.isHost) this.input.update();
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
      // NPC 被打倒后倒地不起，不僵直攻击者、不闪烁暴露提示
      best.knockout();
      this.renderer.shake = 4;
    }
  }

  endRound() {
    this.state = 'ended';
    const banner = document.getElementById('winnerBanner');
    if (this.winner) {
      const extra = this.roundReason === 'escape' ? '（寿司逃脱）' : '';
      banner.innerHTML = `<div>${this.winner.name} 获胜!${extra}</div><div style="font-size:11px;margin-top:8px;color:#fff;">第 ${this.round} 回合结束</div>`;
      banner.style.color = this.winner.color;
    } else {
      banner.innerHTML = `<div>平局!</div><div style="font-size:11px;margin-top:8px;">第 ${this.round} 回合结束</div>`;
      banner.style.color = '#fff';
    }
    banner.style.display = 'block';

    // Guest 回合推进由 host 状态驱动
    if (this.networkMode && !this.isHost) return;

    setTimeout(() => {
      this.round++;
      if (this.round > MAX_ROUNDS) {
        this.showFinalWinner();
      } else {
        this.level = createLevel(this.levelId);
        this.map = new GameMap(this.level);
        this.renderer.bake(this.map, this.level);
        this.initRound();
        this.state = 'playing';
        banner.style.display = 'none';
      }
    }, 2800);
  }

  showFinalWinner() {
    let maxScore = -1, winnerIdx = -1, tie = false;
    for (let i = 0; i < this.playerCount; i++) {
      const adj = this.scores[i];
      if (adj > maxScore) { maxScore = adj; winnerIdx = i; tie = false; }
      else if (adj === maxScore) tie = true;
    }
    const banner = document.getElementById('winnerBanner');
    if (tie) {
      banner.innerHTML = `<div>最终平局!</div>`;
      banner.style.color = '#fff';
    } else {
      const name = this.input.players[winnerIdx].name;
      banner.innerHTML = `<div>冠军 ${name}!</div><div style="font-size:11px;margin-top:8px;">得分 ${this.scores[winnerIdx]}</div>`;
      banner.style.color = this.input.players[winnerIdx].color;
    }
    setTimeout(() => this.returnToMenu(), 4000);
  }

  updateHUD() {
    const hud = document.getElementById('hud');
    hud.innerHTML = '';
    for (let i = 0; i < this.playerCount; i++) {
      const p = this.players[i];
      const div = document.createElement('div');
      let cls = 'player-hud ';
      if (!p || p.state === 'ko') cls += 'dead';
      else if (p.state === 'stun') cls += 'stun';
      else if (p.isExposed) cls += 'exposed';
      else cls += 'alive';
      div.className = cls;
      div.style.color = this.input.players[i].color;
      const sushi = p?.meta?.sushi != null ? ` 🍣${p.meta.sushi}` : '';
      const pen = p?.penalty ? ` !${Math.floor(p.penalty)}` : '';
      const role = this.networkMode ? (i === 0 ? ' (Host)' : ' (Guest)') : '';
      div.innerHTML = `${this.input.players[i].name}${role}<br>${this.scores[i]}${sushi}${pen}`;
      hud.appendChild(div);
    }
  }

  render() {
    this.renderer.render(this.map, this.entities, this.players, this.level, this);
  }

  gameLoop() {
    if (this.state === 'menu') return;
    this.update();
    this.render();
    this.gameLoopId = requestAnimationFrame(() => this.gameLoop());
  }

  returnToMenu() {
    if (this.gameLoopId) cancelAnimationFrame(this.gameLoopId);
    this.gameLoopId = null;
    this.state = 'menu';
    this.round = 1;
    this.scores = [0, 0, 0, 0];
    this.networkMode = false;
    this.isHost = false;
    if (this.network) {
      this.network.cleanup();
      this.network = null;
    }
    document.getElementById('mainMenu').classList.remove('hidden');
    document.getElementById('winnerBanner').style.display = 'none';
    document.getElementById('networkPanel').classList.remove('active');
    const hint = document.getElementById('levelHint');
    if (hint) hint.textContent = '';
    document.getElementById('hostStep')?.classList.add('hidden');
    document.getElementById('guestStep')?.classList.add('hidden');
    document.getElementById('lanSetup')?.classList.remove('hidden');
  }
}
