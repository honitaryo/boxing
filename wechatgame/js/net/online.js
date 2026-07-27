/**
 * 线上联机：微信云开发房间 + 实时库同步
 * Host 权威模拟；Guest 上报输入并接收状态快照；最多 4 人
 */
const { createLevel } = require('../levels/registry');
const { GameMap } = require('../map');
const { MAX_ONLINE_PLAYERS } = require('../config');
const { ensureCloud, formatCloudError } = require('../cloud');

const COLLECTION = 'boxing_rooms';
const HOST_PUSH_MS = 120;
const GUEST_PUSH_MS = 80;
const LOBBY_POLL_MS = 800;

function genCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 5; i++) s += chars[(Math.random() * chars.length) | 0];
  return s;
}

function normalizeDoc(got) {
  if (!got) return null;
  let data = got.data;
  if (Array.isArray(data)) data = data[0];
  return data || null;
}

function snapDocId(code) {
  return `snap_${code}`;
}

function inputDocId(code, slot) {
  return `in_${code}_${slot}`;
}

class OnlineNetwork {
  constructor({ onStatus, onLobby, onMatchStart, getGame }) {
    this.onStatus = onStatus || (() => {});
    this.onLobby = onLobby || (() => {});
    this.onMatchStart = onMatchStart || (() => {});
    this.getGame = getGame;

    this.isHost = false;
    this.slot = 0;
    this.code = '';
    this.levelId = 'plaza';
    this.playerCount = 1;
    this.players = [];
    this.openId = '';

    this.latestGuestInputs = {}; // slot -> {vx,vy,punch}
    this._punchLatch = {};
    this._watchers = [];
    this._hostTimer = null;
    this._guestTimer = null;
    this._lobbyTimer = null;
    this._started = false;
  }

  setStatus(msg) {
    this.onStatus(msg);
  }

  /** Host 每帧取远程玩家输入；punch 边沿锁存 */
  consumeGuestInput(slot) {
    const src = this.latestGuestInputs[slot];
    if (!src) return null;
    if (!this._punchLatch[slot]) this._punchLatch[slot] = { down: false };
    const latch = this._punchLatch[slot];
    const punch = !!src.punch && !latch.down;
    latch.down = !!src.punch;
    return { vx: src.vx || 0, vy: src.vy || 0, punch };
  }

  async _call(action, data = {}) {
    await ensureCloud();
    let res;
    try {
      res = await wx.cloud.callFunction({
        name: 'boxingOnline',
        data: { action, ...data }
      });
    } catch (e) {
      const err = new Error(formatCloudError(e));
      err.cause = e;
      throw err;
    }
    const result = res.result || {};
    if (result.ok === false) throw new Error(result.error || '云函数返回失败');
    return result;
  }

  async createRoom(levelId, displayName) {
    this.cleanup();
    this.isHost = true;
    this.levelId = levelId || 'plaza';
    this.setStatus('正在创建房间…');
    await ensureCloud();

    let lastErr = null;
    try {
      const r = await this._call('create', {
        levelId: this.levelId,
        name: displayName || 'P1',
        maxPlayers: MAX_ONLINE_PLAYERS
      });
      this._applyRoomMeta(r);
      this.setStatus(`房间 ${this.code} · 等待好友加入`);
      this._startLobbyWatch();
      return r;
    } catch (e) {
      lastErr = e;
      console.warn('[online] 云函数创建失败，尝试直写数据库', e);
    }

    try {
      return await this._createRoomFallback(levelId, displayName);
    } catch (e2) {
      console.error('[online] 直写数据库也失败', e2);
      const msg1 = formatCloudError(lastErr);
      const msg2 = formatCloudError(e2);
      throw new Error(msg2 || msg1 || '创建房间失败');
    }
  }

  async _createRoomFallback(levelId, displayName) {
    await ensureCloud();
    const db = wx.cloud.database();
    const code = genCode();
    const openId = 'local_' + Date.now().toString(36);
    this.openId = openId;
    const doc = {
      code,
      hostId: openId,
      levelId: levelId || 'plaza',
      status: 'lobby',
      maxPlayers: MAX_ONLINE_PLAYERS,
      players: [{ openId, slot: 0, name: displayName || 'P1' }],
      inputs: {},
      snapshot: null,
      updatedAt: Date.now()
    };
    try {
      await db.collection(COLLECTION).doc(code).set({ data: doc });
    } catch (e) {
      // 部分环境 set 受限，再试 add（无自定义 id）
      try {
        const addRes = await db.collection(COLLECTION).add({ data: doc });
        if (addRes && addRes._id) {
          // 用系统 id 作为房间码不友好，仍抛出并提示建集合/权限
        }
      } catch (_) { /* ignore */ }
      throw e;
    }
    this.code = code;
    this.slot = 0;
    this.isHost = true;
    this.levelId = doc.levelId;
    this.players = doc.players;
    this.playerCount = 1;
    this.setStatus(`房间 ${code} · 等待好友加入`);
    this.onLobby(this._lobbyPayload());
    this._startLobbyWatch();
    return { code, slot: 0, players: doc.players };
  }

  async joinRoom(code, displayName) {
    this.cleanup();
    this.isHost = false;
    const c = String(code || '').trim().toUpperCase();
    if (!c) throw new Error('请输入房间码');
    this.setStatus('正在加入…');
    await ensureCloud();

    try {
      const r = await this._call('join', { code: c, name: displayName || '玩家' });
      this._applyRoomMeta(r);
      this.setStatus(`已加入 ${this.code} · 等待房主开始`);
      this._startLobbyWatch();
      return r;
    } catch (e) {
      console.warn('[online] 云函数加入失败，尝试直读数据库', e);
      try {
        return await this._joinRoomFallback(c, displayName);
      } catch (e2) {
        throw new Error(formatCloudError(e2) || formatCloudError(e));
      }
    }
  }

  async _joinRoomFallback(code, displayName) {
    await ensureCloud();
    const db = wx.cloud.database();
    const ref = db.collection(COLLECTION).doc(code);
    const got = await ref.get();
    const doc = normalizeDoc(got);
    if (!doc) throw new Error('房间不存在');
    if (doc.status !== 'lobby') throw new Error('对局已开始或已关闭');
    const cur = Array.isArray(doc.players) ? doc.players : [];
    if (cur.length >= (doc.maxPlayers || MAX_ONLINE_PLAYERS)) {
      throw new Error('房间已满');
    }
    const openId = 'local_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    this.openId = openId;
    const slot = cur.length;
    const players = cur.concat([{ openId, slot, name: displayName || ('P' + (slot + 1)) }]);
    await ref.update({ data: { players, updatedAt: Date.now() } });
    this.code = code;
    this.slot = slot;
    this.isHost = false;
    this.levelId = doc.levelId;
    this.players = players;
    this.playerCount = players.length;
    this.setStatus(`已加入 ${code} · 等待房主开始`);
    this.onLobby(this._lobbyPayload());
    this._startLobbyWatch();
    return { code, slot, players };
  }

  _applyRoomMeta(r) {
    this.code = r.code;
    this.slot = r.slot;
    this.openId = r.openId || this.openId;
    this.levelId = r.levelId || this.levelId;
    this.players = r.players || [];
    this.playerCount = this.players.length;
    this.onLobby(this._lobbyPayload());
  }

  _lobbyPayload() {
    return {
      code: this.code,
      isHost: this.isHost,
      slot: this.slot,
      levelId: this.levelId,
      players: this.players.slice(),
      playerCount: this.players.length,
      status: this._started ? 'playing' : 'lobby'
    };
  }

  _startLobbyWatch() {
    this._stopLobbyWatch();
    this._lobbyTimer = setInterval(() => this._pollLobby(), LOBBY_POLL_MS);
    this._pollLobby();
    try {
      const db = wx.cloud.database();
      const watcher = db.collection(COLLECTION).doc(this.code).watch({
        onChange: (snap) => {
          const docs = snap.docs || [];
          const doc = docs[0];
          if (doc) this._onRoomDoc(doc);
        },
        onError: (err) => {
          console.warn('[online] watch 失败，改用轮询', err);
        }
      });
      this._watchers.push(watcher);
    } catch (_) { /* ignore */ }
  }

  _stopLobbyWatch() {
    if (this._lobbyTimer) {
      clearInterval(this._lobbyTimer);
      this._lobbyTimer = null;
    }
  }

  /** 从云端拉取最新房间（开战/大厅同步用） */
  async refreshRoom(options = {}) {
    if (!this.code) throw new Error('房间码无效');
    const preferCloud = !!options.preferCloud;

    const apply = (doc, status) => {
      if (Array.isArray(doc.players)) {
        this.players = doc.players;
        this.playerCount = doc.players.length;
      }
      if (doc.levelId) this.levelId = doc.levelId;
      if (status) this._lastStatus = status;
      this.onLobby(this._lobbyPayload());
      return {
        code: this.code,
        players: this.players.slice(),
        levelId: this.levelId,
        status: status || 'lobby'
      };
    };

    if (preferCloud) {
      try {
        const r = await this._call('get', { code: this.code });
        return apply(
          { players: r.players, levelId: r.levelId },
          r.status || 'lobby'
        );
      } catch (e) {
        console.warn('[online] get 云函数失败，改读数据库', e);
      }
    }

    await ensureCloud();
    const db = wx.cloud.database();
    const got = await db.collection(COLLECTION).doc(this.code).get();
    const doc = normalizeDoc(got);
    if (!doc) throw new Error('无法读取房间，请检查数据库权限与集合 boxing_rooms');
    // 走完整 _onRoomDoc，以便检测到 playing
    this._onRoomDoc(doc);
    return {
      code: this.code,
      players: this.players.slice(),
      levelId: this.levelId,
      status: doc.status || 'lobby'
    };
  }

  async _pollLobby() {
    if (!this.code || this._started) return;
    try {
      await this.refreshRoom({ preferCloud: false });
    } catch (err) {
      console.warn('[online] 大厅同步失败', err);
    }
  }

  _onRoomDoc(doc) {
    if (!doc) return;
    if (Array.isArray(doc.players)) {
      this.players = doc.players;
      this.playerCount = doc.players.length;
    }
    if (doc.levelId) this.levelId = doc.levelId;
    if (doc.status) this._lastStatus = doc.status;

    if (!this._started) {
      this.onLobby(this._lobbyPayload());
      const n = this.players.length;
      if (n >= 2) {
        this.setStatus(this.isHost
          ? `已有 ${n} 人 · 可以开始对战`
          : `已有 ${n} 人 · 等待房主开始`);
      }
    }

    if (doc.status === 'playing' && !this._started) {
      this._started = true;
      this.playerCount = Math.max(this.playerCount, this.players.length);
      this.onMatchStart({
        isHost: this.isHost,
        levelId: this.levelId,
        playerCount: this.players.length,
        slot: this.slot,
        players: this.players
      });
      if (this.isHost) this._startHostPump();
      else this._startGuestPump();
    }

    if (!this.isHost && doc.snapshot && this._started) {
      const game = this.getGame();
      if (game) this._applyState(game, doc.snapshot);
    }

    if (this.isHost && doc.inputs && this._started) {
      const inputs = doc.inputs || {};
      Object.keys(inputs).forEach((k) => {
        const slot = Number(k);
        if (slot === this.slot) return;
        this.latestGuestInputs[slot] = inputs[k];
      });
    }
  }

  async startMatch() {
    if (!this.isHost) throw new Error('只有房主可以开始');
    this.setStatus('正在同步房间人数…');

    let room;
    try {
      room = await this.refreshRoom({ preferCloud: true });
    } catch (e) {
      throw new Error(formatCloudError(e) || '无法同步房间');
    }

    const count = (room.players || this.players || []).length;
    if (count < 2) {
      throw new Error(`当前仅 ${count} 人，请等好友加入后再开始`);
    }

    this.setStatus('正在开战…');
    try {
      const r = await this._call('start', { code: this.code, levelId: this.levelId });
      if (Array.isArray(r.players)) {
        this.players = r.players;
        this.playerCount = r.players.length;
      }
      this._onRoomDoc({
        players: this.players,
        levelId: this.levelId,
        status: 'playing',
        inputs: {},
        snapshot: null
      });
    } catch (e) {
      console.warn('[online] start 云函数失败，尝试直写', e);
      await ensureCloud();
      const db = wx.cloud.database();
      const got = await db.collection(COLLECTION).doc(this.code).get();
      const doc = normalizeDoc(got);
      const players = (doc && Array.isArray(doc.players)) ? doc.players : this.players;
      if (!players || players.length < 2) {
        throw new Error(`当前仅 ${(players && players.length) || 0} 人，至少需要 2 名玩家`);
      }
      this.players = players;
      this.playerCount = players.length;
      await db.collection(COLLECTION).doc(this.code).update({
        data: {
          status: 'playing',
          levelId: this.levelId,
          updatedAt: Date.now(),
          inputs: {},
          snapshot: null
        }
      });
      this._onRoomDoc({
        players: this.players,
        levelId: this.levelId,
        status: 'playing',
        inputs: {},
        snapshot: null
      });
    }
  }

  async leaveRoom() {
    const code = this.code;
    const slot = this.slot;
    try {
      await this._call('leave', { code, slot });
    } catch (_) {
      try {
        await ensureCloud();
        const db = wx.cloud.database();
        const got = await db.collection(COLLECTION).doc(code).get();
        const doc = got.data;
        if (doc && doc.status === 'lobby') {
          const players = (doc.players || []).filter(p => p.slot !== slot);
          // 重排 slot
          players.forEach((p, i) => { p.slot = i; });
          if (!players.length || this.isHost) {
            await db.collection(COLLECTION).doc(code).update({
              data: { status: 'closed', players: [], updatedAt: Date.now() }
            });
          } else {
            await db.collection(COLLECTION).doc(code).update({
              data: { players, updatedAt: Date.now() }
            });
          }
        }
      } catch (__) { /* ignore */ }
    }
    this.cleanup();
  }

  _snapshot(game) {
    return {
      type: 'state',
      entities: game.entities.map(e => ({
        x: Math.round(e.x * 10) / 10,
        y: Math.round(e.y * 10) / 10,
        vx: Math.round((e.vx || 0) * 100) / 100,
        vy: Math.round((e.vy || 0) * 100) / 100,
        state: e.state,
        facing: e.facing,
        animFrame: e.animFrame | 0,
        exposedTimer: e.exposedTimer || 0,
        penalty: e.penalty || 0,
        meta: e.meta || null
      })),
      scores: game.scores,
      round: game.round,
      gameState: game.state,
      winnerIdx: game.winner ? game.winner.playerIdx : null,
      playerCount: game.playerCount,
      t: Date.now()
    };
  }

  _applyState(game, data) {
    if (!data || !data.entities) return;
    game._lastNetSnapAt = Date.now();

    const needRebuild =
      data.entities.length !== game.entities.length ||
      (typeof data.round === 'number' && data.round !== game.round && data.gameState === 'playing') ||
      (typeof data.playerCount === 'number' && data.playerCount !== game.playerCount);

    if (needRebuild) {
      if (typeof data.round === 'number') game.round = data.round;
      if (typeof data.playerCount === 'number') game.playerCount = data.playerCount;
      game.levelId = this.levelId;
      game.level = createLevel(this.levelId);
      game.map = new GameMap(game.level);
      game.renderer.resize(game.layout.screenW, game.layout.screenH);
      game.renderer.bake(game.map, game.level);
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
      if (ed.animFrame != null) e.animFrame = ed.animFrame;
      e.exposedTimer = ed.exposedTimer || 0;
      if (ed.meta) e.meta = ed.meta;
      if (typeof ed.penalty === 'number') e.penalty = ed.penalty;
    }

    if (data.scores) game.scores = data.scores.slice();
    if (typeof data.round === 'number') game.round = data.round;

    if (data.gameState === 'ended' || data.gameState === 'final') {
      game.state = data.gameState;
      if (data.winnerIdx != null && game.players[data.winnerIdx]) {
        game.winner = game.players[data.winnerIdx];
        game.ui.showBanner(`${game.winner.name} 获胜!`, game.winner.color);
      } else if (data.gameState === 'ended') {
        game.ui.showBanner('平局!', '#fff');
      }
      game.ui.screen = data.gameState;
    } else if (data.gameState === 'playing') {
      game.state = 'playing';
      game.ui.setPlaying();
      game.ui.hideBanner();
    }

    game.updateHUD();
    game.updateRoundInfo();
  }

  async _safeSet(docId, data) {
    const db = wx.cloud.database();
    try {
      await db.collection(COLLECTION).doc(docId).set({ data });
    } catch (e) {
      // 部分环境 set 需先存在，再尝试 update
      try {
        await db.collection(COLLECTION).doc(docId).update({ data });
      } catch (e2) {
        throw e2;
      }
    }
  }

  async _safeGet(docId) {
    const db = wx.cloud.database();
    try {
      const got = await db.collection(COLLECTION).doc(docId).get();
      return normalizeDoc(got);
    } catch (_) {
      return null;
    }
  }

  _startHostPump() {
    this._stopPumps();
    let writing = false;
    this._hostTimer = setInterval(async () => {
      if (writing) return;
      const game = this.getGame();
      if (!game || !this.code || game.state === 'menu') return;
      writing = true;
      try {
        // 分文档读取各 Guest 输入，避免与 snapshot 互相覆盖
        const count = game.playerCount || this.players.length || 1;
        for (let slot = 1; slot < count; slot++) {
          const doc = await this._safeGet(inputDocId(this.code, slot));
          if (doc && (doc.vx != null || doc.vy != null || doc.punch != null)) {
            this.latestGuestInputs[slot] = {
              vx: doc.vx || 0,
              vy: doc.vy || 0,
              punch: !!doc.punch
            };
          }
        }
        await this._safeSet(snapDocId(this.code), {
          snapshot: this._snapshot(game),
          updatedAt: Date.now()
        });
      } catch (err) {
        console.warn('[online] host 同步失败', err);
      } finally {
        writing = false;
      }
    }, HOST_PUSH_MS);
  }

  _startGuestPump() {
    this._stopPumps();
    let busy = false;
    this._guestTimer = setInterval(async () => {
      if (busy) return;
      const game = this.getGame();
      if (!game || !this.code) return;
      busy = true;
      try {
        const snapDoc = await this._safeGet(snapDocId(this.code));
        if (snapDoc && snapDoc.snapshot) {
          this._applyState(game, snapDoc.snapshot);
        }

        if (game.input && (game.state === 'playing' || game.state === 'ended')) {
          const input = game.input.getNetworkInput
            ? game.input.getNetworkInput()
            : game.input.getVector(0);
          await this._safeSet(inputDocId(this.code, this.slot), {
            vx: input.vx || 0,
            vy: input.vy || 0,
            punch: !!input.punch,
            slot: this.slot,
            updatedAt: Date.now()
          });
        }
      } catch (err) {
        console.warn('[online] guest 同步失败', err);
      } finally {
        busy = false;
      }
    }, GUEST_PUSH_MS);
  }

  _stopPumps() {
    if (this._hostTimer) {
      clearInterval(this._hostTimer);
      this._hostTimer = null;
    }
    if (this._guestTimer) {
      clearInterval(this._guestTimer);
      this._guestTimer = null;
    }
  }

  cleanup() {
    this._stopPumps();
    this._stopLobbyWatch();
    this._watchers.forEach((w) => {
      try { w.close(); } catch (_) {}
    });
    this._watchers = [];
    this.latestGuestInputs = {};
    this._punchLatch = {};
    this._started = false;
    this.code = '';
    this.players = [];
  }
}

module.exports = {
  OnlineNetwork,
  COLLECTION,
  genCode
};
