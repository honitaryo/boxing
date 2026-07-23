import { createLevel } from './levels/registry.js';
import { GameMap } from './map.js';

const ICE_SERVERS = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' }
  ]
};

/**
 * 局域网 WebRTC DataChannel 对战
 * Host 权威模拟；Guest 上报输入并接收状态快照
 */
export class LanNetwork {
  constructor({ onStatus, onConnected, getGame }) {
    this.onStatus = onStatus || (() => {});
    this.onConnected = onConnected || (() => {});
    this.getGame = getGame;
    this.pc = null;
    this.channel = null;
    this.isHost = false;
    this.levelId = 'plaza';
    this.netTimer = 0;
    this.rafId = null;
    this.latestGuestInput = null;
    this._guestPunchLatched = false;
  }

  setStatus(msg) {
    this.onStatus(msg);
    const el = document.getElementById('netStatus');
    if (el) el.textContent = msg;
  }

  /** Host 每帧取走 guest 输入；punch 边沿只生效一次 */
  consumeGuestInput() {
    if (!this.latestGuestInput) return null;
    const src = this.latestGuestInput;
    const punch = !!src.punch && !this._guestPunchLatched;
    if (src.punch) this._guestPunchLatched = true;
    if (!src.punch) this._guestPunchLatched = false;
    return { vx: src.vx || 0, vy: src.vy || 0, punch };
  }

  async createHostOffer(levelId) {
    this.cleanup();
    this.isHost = true;
    this.levelId = levelId;
    this.pc = new RTCPeerConnection(ICE_SERVERS);
    this.channel = this.pc.createDataChannel('unspottable', { ordered: true });
    this._bindChannel(this.channel);

    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);
    await this._waitIce();

    const payload = {
      v: 1,
      role: 'offer',
      levelId: this.levelId,
      sdp: this.pc.localDescription
    };
    this.setStatus('已生成连接码，发给好友');
    return JSON.stringify(payload);
  }

  async acceptGuestAnswer(answerJson) {
    if (!this.pc) throw new Error('请先创建房间');
    const data = typeof answerJson === 'string' ? JSON.parse(answerJson) : answerJson;
    const sdp = data.sdp || data;
    await this.pc.setRemoteDescription(sdp);
    this.setStatus('已接受 Answer，等待通道打开…');
  }

  async createGuestAnswer(offerJson) {
    this.cleanup();
    this.isHost = false;
    const data = typeof offerJson === 'string' ? JSON.parse(offerJson) : offerJson;
    this.levelId = data.levelId || 'plaza';
    const sdp = data.sdp || data;

    this.pc = new RTCPeerConnection(ICE_SERVERS);
    this.pc.ondatachannel = (e) => {
      this.channel = e.channel;
      this._bindChannel(this.channel);
    };

    await this.pc.setRemoteDescription(sdp);
    const answer = await this.pc.createAnswer();
    await this.pc.setLocalDescription(answer);
    await this._waitIce();

    const payload = {
      v: 1,
      role: 'answer',
      sdp: this.pc.localDescription
    };
    this.setStatus('已生成 Answer，发回给房主');
    return JSON.stringify(payload);
  }

  _waitIce() {
    return new Promise((resolve) => {
      if (this.pc.iceGatheringState === 'complete') return resolve();
      const done = () => {
        if (this.pc.iceGatheringState === 'complete') {
          this.pc.removeEventListener('icegatheringstatechange', done);
          resolve();
        }
      };
      this.pc.addEventListener('icegatheringstatechange', done);
      setTimeout(resolve, 2500);
    });
  }

  _bindChannel(channel) {
    channel.onopen = () => {
      this.setStatus(this.isHost ? '客户端已连接 · 游戏开始' : '已连接到主机 · 游戏开始');
      this.onConnected(this.isHost, this.levelId);
      if (this.isHost) {
        this.send({ type: 'hello', levelId: this.levelId, playerCount: 2 });
        this._startHostPump();
      } else {
        this._startGuestPump();
      }
    };
    channel.onclose = () => {
      this.setStatus('连接已断开');
      this.stopPumps();
    };
    channel.onerror = () => this.setStatus('连接出错');
    channel.onmessage = (e) => {
      try {
        this._onMessage(JSON.parse(e.data));
      } catch (_) { /* ignore */ }
    };
  }

  send(data) {
    if (this.channel && this.channel.readyState === 'open') {
      this.channel.send(JSON.stringify(data));
    }
  }

  _onMessage(data) {
    const game = this.getGame();
    if (!game) return;

    if (this.isHost) {
      if (data.type === 'input') this.latestGuestInput = data;
      return;
    }

    if (data.type === 'hello') {
      this.levelId = data.levelId || this.levelId;
      return;
    }
    if (data.type === 'state') this._applyState(game, data);
  }

  _applyState(game, data) {
    if (!data.entities) return;

    const needRebuild =
      data.entities.length !== game.entities.length ||
      (typeof data.round === 'number' && data.round !== game.round && data.gameState === 'playing');

    if (needRebuild) {
      if (typeof data.round === 'number') game.round = data.round;
      game.levelId = this.levelId;
      game.level = createLevel(this.levelId);
      game.map = new GameMap(game.level);
      game.renderer.bake(game.map, game.level);
      game.playerCount = 2;
      game.initRound();
    }

    const n = Math.min(data.entities.length, game.entities.length);
    for (let i = 0; i < n; i++) {
      const ed = data.entities[i];
      const e = game.entities[i];
      e.x = ed.x;
      e.y = ed.y;
      e.vx = ed.vx;
      e.vy = ed.vy;
      e.state = ed.state;
      e.facing = ed.facing;
      e.animFrame = ed.animFrame ?? e.animFrame;
      e.exposedTimer = ed.exposedTimer ?? 0;
      if (ed.meta) e.meta = ed.meta;
      if (typeof ed.penalty === 'number') e.penalty = ed.penalty;
    }

    if (data.scores) game.scores = data.scores;
    if (typeof data.round === 'number') game.round = data.round;

    if (data.gameState === 'ended') {
      game.state = 'ended';
      if (data.winnerIdx != null && game.players[data.winnerIdx]) {
        game.winner = game.players[data.winnerIdx];
        const banner = document.getElementById('winnerBanner');
        if (banner) {
          banner.innerHTML = `<div>${game.winner.name} 获胜!</div><div style="font-size:11px;margin-top:8px;color:#fff;">第 ${game.round} 回合结束</div>`;
          banner.style.color = game.winner.color;
          banner.style.display = 'block';
        }
      }
    } else if (data.gameState === 'playing') {
      game.state = 'playing';
      const banner = document.getElementById('winnerBanner');
      if (banner) banner.style.display = 'none';
    }

    game.updateHUD();
    game.updateRoundInfo();
  }

  _snapshot(game) {
    return {
      type: 'state',
      entities: game.entities.map(e => ({
        x: e.x, y: e.y, vx: e.vx, vy: e.vy,
        state: e.state, facing: e.facing, animFrame: e.animFrame,
        exposedTimer: e.exposedTimer, penalty: e.penalty, meta: e.meta
      })),
      scores: game.scores,
      round: game.round,
      gameState: game.state,
      winnerIdx: game.winner ? game.winner.playerIdx : null
    };
  }

  _startHostPump() {
    this.stopPumps();
    const tick = () => {
      const game = this.getGame();
      if (!game || !this.channel || this.channel.readyState !== 'open') return;
      this.netTimer = (this.netTimer || 0) + 1;
      if (this.netTimer % 2 === 0) this.send(this._snapshot(game));
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  _startGuestPump() {
    this.stopPumps();
    const tick = () => {
      const game = this.getGame();
      if (!game || !this.channel || this.channel.readyState !== 'open') return;
      if (game.state === 'playing' && game.input) {
        // Guest 统一用 WASD + 空格，映射到主机 P2
        const input = game.input.getVector(0);
        this.send({ type: 'input', vx: input.vx, vy: input.vy, punch: input.punch });
        game.input.update();
      }
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  stopPumps() {
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = null;
  }

  cleanup() {
    this.stopPumps();
    try { this.channel?.close(); } catch (_) {}
    try { this.pc?.close(); } catch (_) {}
    this.channel = null;
    this.pc = null;
    this.latestGuestInput = null;
    this._guestPunchLatched = false;
  }
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (_) {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    return true;
  }
}
