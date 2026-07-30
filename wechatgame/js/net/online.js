/**
 * 微信小游戏联机（对齐官方房间服务 + 帧同步）
 *
 * 房间服务：https://developers.weixin.qq.com/minigame/dev/guide/open-ability/roomservice.html
 * 帧同步：https://developers.weixin.qq.com/minigame/dev/guide/open-ability/lock-step.html
 *
 * 流程：login → createRoom/joinRoom → broadcast START → 全员 startGame
 *      → onGameStart → onSyncFrame 入队 → 抖动缓冲后按 gameTick 消费
 * 断线：onLogout→login；对局中 onDisconnect→reconnect(maxFrameId)→onSyncFrame 补帧
 *
 * 注意：createRoom / joinRoom / broadcastInRoom / startGame / getRoomInfo 等
 * 「以 Promise 风格调用：不支持」，必须只走 success/fail，禁止先调一次再兜底。
 */
const { MAX_ONLINE_PLAYERS } = require('../config');
const { bindShortCode, resolveRoomCode, isShortCode } = require('../roomAlias');

/** 与 game.json lockStepOptions.gameTick 保持一致 */
const FRAME_INTERVAL = 33;
/** 单人模式按 rAF≈60fps 推进，联机逻辑帧应对齐该手感 */
const LOCAL_FRAME_MS = 1000 / 60;
/** 联机每逻辑帧相对单人一帧的时间倍率（≈1.98） */
const LOCKSTEP_DT = FRAME_INTERVAL / LOCAL_FRAME_MS;
/** 抖动缓冲：1 帧≈33ms，过大（3+）会频繁等帧造成卡顿 */
const FRAME_JITTER = 1;
/** 稳态每 rAF 只推进 1 逻辑帧，避免双步模拟尖峰 */
const MAX_FRAMES_PER_TICK = 1;
/** 重连补帧时单次上限 */
const MAX_RECONNECT_FRAMES_PER_TICK = 12;
/** 队列明显积压时才允许本拍追 1 帧 */
const CATCHUP_EXTRA_AT = 6;

/** 房间状态（getRoomInfo / getLastRoomInfo） */
const ROOM_STATE = {
  teaming: 1,
  gameStart: 2,
  gameEnd: 3,
  destroyed: 4,
  waitBattle: 5
};

function formatWxErr(err, fallback) {
  if (!err) return fallback || '未知错误';
  if (typeof err === 'string') return err;
  const code = err.errCode != null ? err.errCode : err.code;
  const msg = err.errMsg || err.message || err.msg || '';
  const base = msg || fallback || '未知错误';
  if (code != null && code !== 0) return `${base} (errCode=${code})`;
  return base;
}

/**
 * 房间服务 API 统一回调封装（不依赖 Promise 返回值，避免双次调用）
 */
function gsmCall(fn, opts) {
  return new Promise((resolve, reject) => {
    if (typeof fn !== 'function') {
      reject(new Error('接口不可用'));
      return;
    }
    let done = false;
    const ok = (res) => { if (!done) { done = true; resolve(res); } };
    const bad = (err) => { if (!done) { done = true; reject(err || new Error('调用失败')); } };
    try {
      fn(Object.assign({}, opts || {}, { success: ok, fail: bad }));
    } catch (e) {
      bad(e);
    }
  });
}

/** memberExtInfo 官方上限 32 字节（UTF-8） */
function utf8Len(str) {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str).length;
  let n = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : 3;
  }
  return n;
}

function buildMemberExt(displayName) {
  let name = String(displayName || '玩家').slice(0, 12);
  let ext = JSON.stringify({ name });
  while (utf8Len(ext) > 32 && name.length > 1) {
    name = name.slice(0, -1);
    ext = JSON.stringify({ name });
  }
  if (utf8Len(ext) > 32) {
    name = 'P';
    ext = JSON.stringify({ name });
  }
  return { name, ext };
}

function extractMembers(info) {
  if (!info) return [];
  const room =
    info.roomInfo ||
    (info.data && info.data.roomInfo) ||
    info;
  const raw =
    room.memberList ||
    room.memberInfoList ||
    room.memberInfo ||
    info.memberList ||
    info.memberInfoList ||
    (info.data && (info.data.memberList || info.data.memberInfoList)) ||
    [];
  return Array.isArray(raw) ? raw : [];
}

function unwrapRoomPayload(info) {
  if (!info) return null;
  if (info.roomInfo) return Object.assign({}, info, info.roomInfo);
  if (info.data && info.data.roomInfo) {
    return Object.assign({}, info.data, info.data.roomInfo);
  }
  if (info.data && !info.memberList) return Object.assign({}, info, info.data);
  return info;
}

class OnlineNetwork {
  constructor({ onStatus, onLobby, onMatchStart, onMatchAbort, getGame }) {
    this.onStatus = onStatus || (() => {});
    this.onLobby = onLobby || (() => {});
    this.onMatchStart = onMatchStart || (() => {});
    this.onMatchAbort = onMatchAbort || (() => {});
    this.getGame = getGame;
    this._matchAbortNotified = false;

    this.server = null;
    this.loggedIn = false;
    this.accessInfo = '';
    this.shortCode = '';
    this.clientId = null;
    this.isOwner = false;
    this.levelId = 'plaza';
    this.netSeed = (Date.now() ^ (Math.random() * 1e9)) >>> 0;
    this.members = [];
    this.slot = 0;
    this.playerCount = 1;
    this.clientToSlot = {};

    this._bound = false;
    this._started = false;
    this._gameStarted = false;
    this._startingMatch = false;
    this._enteringMatch = false;
    this._startGameInFlight = false;
    this._gameStartFallback = null;
    this._lastMemberCount = 0;
    this._checkingLastRoom = false;

    this.frameStart = false;
    this.frameInterval = FRAME_INTERVAL;
    this.frameJitLength = FRAME_JITTER;
    this.currFrameIndex = 0;
    this.svrFrameIndex = 0;
    this.startTime = 0;
    this._lastFrameAt = 0;
    this.hasSetStart = false;

    // 断线重连 / 补帧（官方：reconnect 回调 maxFrameId + onSyncFrame 补帧）
    this.reconnecting = false;
    this.reconnectMaxFrameId = 0;
    this._reconnectTimer = null;
    this.isLogout = false;
    this.isDisconnect = false;

    this._lastUploadAt = 0;
    this._lastUploadKey = '';
    this._lastPunchSent = false;
    this._lastUploadVx = 0;
    this._lastUploadVy = 0;
    this._lastQueuedFrameId = -1;

    // 环形帧队列（避免 shift 造成 O(n) 卡顿与 GC）
    this._frameCap = 128;
    this._frameHead = 0;
    this._frameTail = 0;
    this._frameCount = 0;
    this._framePool = new Array(this._frameCap);
    for (let i = 0; i < this._frameCap; i++) {
      this._framePool[i] = { frameId: 0, inputs: {} };
    }
    this._pollOut = new Array(MAX_RECONNECT_FRAMES_PER_TICK);
    this._pollOut.length = 0;
    this._pollCount = 0;
    this._parseScratch = { n: 0, c: 0, s: 0, x: 0, y: 0, p: 0 };
  }

  setStatus(msg) { this.onStatus(msg); }
  get isHost() { return this.isOwner; }
  get code() { return this.shortCode || this.accessInfo; }

  _ensureServer() {
    if (typeof wx === 'undefined' || !wx.getGameServerManager) {
      throw new Error('当前基础库不支持游戏服务，请升级微信/开发者工具');
    }
    if (!this.server) {
      this.server = wx.getGameServerManager();
      this._bindServerEvents();
    }
    return this.server;
  }

  _bindServerEvents() {
    if (this._bound || !this.server) return;
    this._bound = true;
    const s = this.server;

    s.onRoomInfoChange((res) => {
      this._applyRoomInfo(res);
    });

    // 文档：broadcastInRoom → onBroadcast；demo：收到 START 后全员 startGame
    s.onBroadcast((res) => {
      try {
        const raw = res && (res.msg != null ? res.msg : res);
        let msg = raw;
        if (typeof raw === 'string') {
          if (raw === 'START' || raw === 'go' || raw.indexOf('START|') === 0) {
            msg = this._parseStartMsg(raw);
          } else if (raw === 'ABORT') {
            msg = { type: 'abort' };
          } else {
            try { msg = JSON.parse(raw); } catch (_) { msg = { type: 'raw', raw }; }
          }
        }
        this._onRoomBroadcast(msg);
      } catch (e) {
        console.warn('[lockstep] broadcast parse', e, res);
      }
    });

    s.onGameStart(() => this._onGameStart());
    s.onSyncFrame((res) => this._onSyncFrame(res));

    // 文档：房间服务与游戏服务是两条连接
    // 开局前关注 onLogout → login；开局后关注 onDisconnect → reconnect
    s.onLogout(() => {
      console.warn('[lockstep] onLogout');
      this.loggedIn = false;
      this.isLogout = true;
      this.setStatus('房间服务断开，重连中…');
      this._scheduleRelink();
    });

    s.onDisconnect((res) => {
      console.warn('[lockstep] onDisconnect', res);
      this.isDisconnect = true;
      // type===game 时为对局连接断开，必须 reconnect 才能补帧
      if (!this._gameStarted && !this.accessInfo) return;
      this.setStatus('对局连接断开，重连中…');
      this._scheduleRelink();
    });

    s.onGameEnd(() => {
      this._gameStarted = false;
      this._started = false;
      this._enteringMatch = false;
      this._startGameInFlight = false;
      this.frameStart = false;
      this.reconnecting = false;
      if (this._gameStartFallback) {
        clearTimeout(this._gameStartFallback);
        this._gameStartFallback = null;
      }
      this.setStatus('对局已结束');
    });
  }

  /**
   * 按官方顺序重连：若 logout 先 login，若已开局再 reconnect(accessInfo)
   * 重连成功后用 maxFrameId + onSyncFrame 补帧，不可丢弃旧 frameId
   */
  _scheduleRelink() {
    if (this._reconnectTimer) return;
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      this._relinkOnce();
    }, 200);
  }

  async _relinkOnce() {
    if (!this.server || !this.accessInfo) return;
    try {
      if (this.isLogout || !this.loggedIn) {
        const maybe = this.server.login();
        if (maybe && typeof maybe.then === 'function') await maybe;
        else await gsmCall((opt) => this.server.login(opt));
        this.loggedIn = true;
        this.isLogout = false;
      }
      if (this._gameStarted || this.isDisconnect) {
        this.reconnecting = true;
        const res = await gsmCall(
          (opt) => this.server.reconnect(opt),
          { accessInfo: this.accessInfo }
        );
        const data = (res && res.data) || res || {};
        this.reconnectMaxFrameId = data.maxFrameId != null ? data.maxFrameId : (res.maxFrameId || 0);
        this.isDisconnect = false;
        this.setStatus(
          this.reconnectMaxFrameId
            ? `重连成功，补帧至 ${this.reconnectMaxFrameId}…`
            : '重连成功'
        );
        // 若服务端已追上（无积压），尽快结束补帧态
        if (this.svrFrameIndex >= this.reconnectMaxFrameId) {
          this._finishReconnect();
        }
      } else {
        this.setStatus('房间服务已恢复');
      }
    } catch (e) {
      console.warn('[lockstep] relink fail', e);
      this.setStatus(formatWxErr(e, '重连失败，稍后重试'));
      this._scheduleRelink();
    }
  }

  _finishReconnect() {
    if (!this.reconnecting) return;
    this.reconnecting = false;
    // 对齐 demo：按已追到的帧号校正本地墙钟，避免补帧后节奏错乱
    const fid = Math.max(this.currFrameIndex, this.reconnectMaxFrameId, this.svrFrameIndex);
    this.startTime = Date.now() - this.frameInterval * Math.max(1, fid);
    this._lastFrameAt = Date.now();
    this.hasSetStart = true;
    this.frameStart = true;
    this.setStatus('补帧完成');
  }

  get isReconnecting() {
    return !!this.reconnecting;
  }

  async _login() {
    const s = this._ensureServer();
    if (this.loggedIn) return;
    this.setStatus('正在登录游戏服务…');
    try {
      // login 支持 Promise；若无 then 则走回调
      const maybe = s.login();
      if (maybe && typeof maybe.then === 'function') await maybe;
      else await gsmCall((opt) => s.login(opt));
      this.loggedIn = true;
    } catch (e) {
      this.loggedIn = false;
      throw new Error(formatWxErr(e, '登录游戏服务失败') + '。请用正式 AppID + 真机预览');
    }
    // 文档：断线重连后可用 getLastRoomInfo 恢复未结束对局
    this._maybeResumeLastRoom();
  }

  _maybeResumeLastRoom() {
    if (this._checkingLastRoom || !this.server || !this.server.getLastRoomInfo) return;
    this._checkingLastRoom = true;
    gsmCall((opt) => this.server.getLastRoomInfo(opt))
      .then((res) => {
        const data = (res && res.data) || res || {};
        const roomInfo = data.roomInfo;
        const access = data.accessInfo || '';
        if (!roomInfo || !access) return;
        if (roomInfo.roomState !== ROOM_STATE.gameStart) return;
        if (typeof wx === 'undefined' || !wx.showModal) return;

        wx.showModal({
          title: '温馨提示',
          content: '检测到尚未结束的对局，是否重连继续？',
          success: (modalRes) => {
            if (!modalRes.confirm) return;
            this.accessInfo = access;
            this._applyRoomInfo(roomInfo);
            this.setStatus('正在重连对局…');
            gsmCall((opt) => this.server.reconnect(opt), { accessInfo: access })
              .then((connectRes) => {
                const data = (connectRes && connectRes.data) || connectRes || {};
                this.reconnectMaxFrameId = data.maxFrameId != null
                  ? data.maxFrameId
                  : (connectRes.maxFrameId || 0);
                this.reconnecting = true;
                this._started = true;
                this._onGameStart();
              })
              .catch((e) => {
                this.setStatus(formatWxErr(e, '重连失败，请重新开房间'));
              });
          }
        });
      })
      .catch(() => { /* 无历史房间 */ })
      .then(() => { this._checkingLastRoom = false; });
  }

  _parseExt(ext) {
    if (!ext) return {};
    if (typeof ext === 'object') return ext;
    try { return JSON.parse(ext); } catch (_) { return { name: String(ext) }; }
  }

  _rebuildSeatMap(memberList) {
    const list = (memberList && memberList.length ? memberList : this.members).slice();
    list.sort((a, b) => Number(a.clientId) - Number(b.clientId));
    const map = {};
    list.forEach((m, i) => {
      m.slot = i;
      map[String(m.clientId)] = i;
    });
    this.members = list;
    this.clientToSlot = map;
    this.playerCount = Math.max(1, list.length);
    if (this.clientId != null && map[String(this.clientId)] != null) {
      this.slot = map[String(this.clientId)];
    }
    return map;
  }

  _applyRoomInfo(info) {
    if (!info) return;
    const root = unwrapRoomPayload(info);
    const list = extractMembers(info);
    const members = list.map((m, i) => {
      const ext = this._parseExt(m.memberExtInfo || m.extInfo);
      const role = m.role;
      return {
        clientId: m.clientId != null ? m.clientId : (m.clientID != null ? m.clientID : i),
        openId: m.openId || m.openid || '',
        slot: i,
        name: ext.name || m.nickname || ('P' + (i + 1)),
        isOwner: !!(m.isOwner || role === 1 || role === 'owner'),
        posNum: m.posNum,
        isReady: !!m.isReady
      };
    });

    // 房间 seed（needGameSeed / 服务端下发）
    if (root) {
      const seed = root.seed != null ? root.seed : root.gameSeed;
      if (seed != null && seed !== '') {
        const n = typeof seed === 'number' ? seed : parseInt(String(seed), 10);
        if (!isNaN(n)) this.netSeed = n >>> 0;
      }
      if (root.levelId) this.levelId = root.levelId;
    }

    const roomState = root && (root.roomState != null ? root.roomState : root.state);
    this.roomState = roomState;

    this._rebuildSeatMap(members);

    if (this.isOwner) {
      const me = this.members.find(m => String(m.clientId) === String(this.clientId));
      if (me) me.isOwner = true;
    }

    // 已开局则不要把 UI 打回大厅
    if (!this._gameStarted) {
      this.onLobby(this._lobbyPayload());
    }

    if (this.isOwner && this.members.length > this._lastMemberCount && this.members.length >= 2) {
      this._broadcast({
        type: 'config',
        levelId: this.levelId,
        seed: this.netSeed,
        shortCode: this.shortCode
      }).catch(() => {});
    }
    this._lastMemberCount = this.members.length;

    // 兜底：仅当房间明确已 gameStart 且至少 2 人时补调 startGame
    // 不要用 waitBattle(5)：那是异常态，误触发会导致 startGame 失败并把 _started 卡死
    if (
      !this._started &&
      !this._gameStarted &&
      !this._enteringMatch &&
      this.members.length >= 2 &&
      roomState === ROOM_STATE.gameStart
    ) {
      console.log('[lockstep] roomState=gameStart, invoke startGame');
      this.setStatus('检测到对局已开始，正在进入…');
      this._invokeStartGame().catch((e) => {
        console.warn('[lockstep] roomState startGame fail', e);
      });
    }

    if (!this._gameStarted && this.members.length >= 2) {
      this.setStatus(this.isOwner
        ? `已有 ${this.members.length} 人 · 可以开始对战`
        : (this._started
          ? '正在进入对局…'
          : `已有 ${this.members.length} 人 · 等待房主开始`));
    }
  }

  _lobbyPayload() {
    return {
      code: this.shortCode || this.accessInfo,
      shortCode: this.shortCode,
      accessInfo: this.accessInfo,
      isHost: !!this.isOwner,
      slot: this.slot,
      levelId: this.levelId,
      players: this.members.map(m => ({
        slot: m.slot,
        name: m.name,
        clientId: m.clientId,
        isOwner: !!m.isOwner
      })),
      playerCount: this.playerCount,
      status: this._gameStarted ? 'playing' : 'lobby'
    };
  }

  async _broadcast(obj) {
    if (!this.server) return;
    const msg = typeof obj === 'string' ? obj : JSON.stringify(obj);
    // broadcastInRoom 不支持 Promise 风格，只走回调
    await gsmCall((opt) => this.server.broadcastInRoom(opt), { msg });
  }

  _parseStartMsg(raw) {
    const msg = { type: 'go' };
    if (typeof raw === 'string' && raw.indexOf('START|') === 0) {
      const parts = raw.split('|');
      const seed = parseInt(parts[1], 10);
      if (!isNaN(seed)) msg.seed = seed >>> 0;
      if (parts[2]) msg.levelId = parts[2];
    }
    return msg;
  }

  _onRoomBroadcast(msg) {
    if (!msg) return;
    if (msg === 'ABORT' || msg.type === 'abort' || msg.type === 'ABORT') {
      this._emitMatchAbort((msg && msg.reason) || '房主已终止游戏');
      return;
    }
    if (msg === 'START' || msg.type === 'go' || msg.type === 'START') {
      if (msg.levelId) this.levelId = msg.levelId;
      if (typeof msg.seed === 'number' && !isNaN(msg.seed)) {
        this.netSeed = msg.seed >>> 0;
      } else if (typeof msg.seed === 'string' && msg.seed !== '') {
        const n = parseInt(msg.seed, 10);
        if (!isNaN(n)) this.netSeed = n >>> 0;
      }
      if (msg.shortCode) this.shortCode = msg.shortCode;
      console.log('[lockstep] go broadcast', { seed: this.netSeed, levelId: this.levelId, started: this._started });
      this.setStatus('收到开局通知，正在进入…');
      this._invokeStartGame().catch((e) => {
        console.warn('[lockstep] broadcast startGame fail', e);
        this.setStatus(formatWxErr(e, '进入对局失败'));
      });
      return;
    }
    if (msg.type === 'config') {
      if (msg.levelId) this.levelId = msg.levelId;
      if (typeof msg.seed === 'number') this.netSeed = msg.seed >>> 0;
      if (msg.shortCode) this.shortCode = msg.shortCode;
      if (!this._gameStarted) this.onLobby(this._lobbyPayload());
    }
  }

  async _invokeStartGame() {
    if (!this.server) return;
    // 已在对局中 / 正在切入对局：忽略
    if (this._gameStarted || this._enteringMatch) return;
    // 正在请求 startGame：忽略重复调用（广播回声等）
    if (this._startGameInFlight) return;

    this._startGameInFlight = true;
    this._started = true;
    this.setStatus('正在启动帧同步…');
    try {
      await gsmCall((opt) => this.server.startGame(opt));
      this.setStatus('已请求开局，等待进入…');
      this._scheduleGameStartFallback();
    } catch (e) {
      this._started = false;
      this._startGameInFlight = false;
      this.setStatus(formatWxErr(e, '启动帧同步失败'));
      throw e;
    }
    this._startGameInFlight = false;
  }

  _scheduleGameStartFallback() {
    if (this._gameStartFallback) clearTimeout(this._gameStartFallback);
    this._gameStartFallback = setTimeout(() => {
      this._gameStartFallback = null;
      if (!this._gameStarted && !this._enteringMatch) {
        console.warn('[lockstep] onGameStart timeout → force enter');
        this._onGameStart();
      }
    }, 1200);
  }

  _emitMatchAbort(reason) {
    if (this._matchAbortNotified) return;
    this._matchAbortNotified = true;
    this._gameStarted = false;
    this._started = false;
    this._enteringMatch = false;
    this._startGameInFlight = false;
    this._startingMatch = false;
    this.frameStart = false;
    this.reconnecting = false;
    if (this._gameStartFallback) {
      clearTimeout(this._gameStartFallback);
      this._gameStartFallback = null;
    }
    this.setStatus(reason || '对局已终止');
    try {
      this.onMatchAbort({ reason: reason || '房主已终止游戏' });
    } catch (e) {
      console.warn('[lockstep] onMatchAbort', e);
    }
  }

  _resetFrameState() {
    this._frameHead = 0;
    this._frameTail = 0;
    this._frameCount = 0;
    this.frameStart = false;
    this.currFrameIndex = 0;
    this.svrFrameIndex = 0;
    this.startTime = 0;
    this._lastFrameAt = 0;
    this.hasSetStart = false;
    this._lastQueuedFrameId = -1;
    this._pollCount = 0;
  }

  drainAndReset() {
    this._frameHead = 0;
    this._frameTail = 0;
    this._frameCount = 0;
    this.currFrameIndex = this.svrFrameIndex;
    this._lastFrameAt = 0;
    this.frameStart = false;
    this.hasSetStart = false;
    this._pollCount = 0;
  }

  _acquireFrame() {
    if (this._frameCount >= this._frameCap) {
      this._frameHead = (this._frameHead + 1) % this._frameCap;
      this._frameCount--;
    }
    const f = this._framePool[this._frameTail];
    this._frameTail = (this._frameTail + 1) % this._frameCap;
    this._frameCount++;
    return f;
  }

  _popOldestFrame() {
    if (this._frameCount <= 0) return null;
    const f = this._framePool[this._frameHead];
    this._frameHead = (this._frameHead + 1) % this._frameCap;
    this._frameCount--;
    return f;
  }

  _readNumber(str, from) {
    let i = from;
    const len = str.length;
    while (i < len && str.charCodeAt(i) <= 32) i++;
    let sign = 1;
    if (i < len && str.charCodeAt(i) === 45) { sign = -1; i++; }
    let val = 0;
    let seen = false;
    while (i < len) {
      const c = str.charCodeAt(i);
      if (c < 48 || c > 57) break;
      val = val * 10 + (c - 48);
      seen = true;
      i++;
    }
    if (i < len && str.charCodeAt(i) === 46) {
      i++;
      let frac = 0.1;
      while (i < len) {
        const c = str.charCodeAt(i);
        if (c < 48 || c > 57) break;
        val += (c - 48) * frac;
        frac *= 0.1;
        seen = true;
        i++;
      }
    }
    return seen ? val * sign : 0;
  }

  _parseActionStr(str, out) {
    if (!str || typeof str !== 'string') return false;
    const nIdx = str.indexOf('"n":');
    const xIdx = str.indexOf('"x":');
    const yIdx = str.indexOf('"y":');
    if (nIdx < 0 || xIdx < 0 || yIdx < 0) return false;
    out.n = this._readNumber(str, nIdx + 4);
    out.c = out.n;
    const cIdx = str.indexOf('"c":');
    if (cIdx >= 0) out.c = this._readNumber(str, cIdx + 4);
    const sIdx = str.indexOf('"s":');
    out.s = sIdx >= 0 ? this._readNumber(str, sIdx + 4) : -1;
    out.x = this._readNumber(str, xIdx + 4);
    out.y = this._readNumber(str, yIdx + 4);
    const pIdx = str.indexOf('"p":');
    out.p = pIdx >= 0 ? this._readNumber(str, pIdx + 4) : 0;
    return true;
  }

  _onGameStart() {
    if (this._gameStarted || this._enteringMatch) return;
    this._enteringMatch = true;
    if (this._gameStartFallback) {
      clearTimeout(this._gameStartFallback);
      this._gameStartFallback = null;
    }

    if (!this.reconnecting) this._resetFrameState();
    this._rebuildSeatMap(this.members);

    console.log('[lockstep] onGameStart seats', {
      clientId: this.clientId,
      slot: this.slot,
      map: this.clientToSlot,
      members: this.members,
      seed: this.netSeed,
      levelId: this.levelId,
      reconnecting: this.reconnecting
    });

    this.setStatus(this.reconnecting ? '帧同步重连中…' : '正在进入对局…');
    try {
      this.onMatchStart({
        isHost: this.isOwner,
        levelId: this.levelId,
        playerCount: Math.max(2, this.playerCount, this.members.length),
        slot: this.slot,
        clientId: this.clientId,
        clientToSlot: Object.assign({}, this.clientToSlot),
        players: this.members.map(m => ({
          slot: m.slot,
          name: m.name,
          clientId: m.clientId
        })),
        seed: this.netSeed,
        lockstep: true,
        reconnecting: this.reconnecting
      });
      this._gameStarted = true;
      this._enteringMatch = false; // 过渡完成，避免卡死后续重开
      this._startingMatch = false;
      this.setStatus('帧同步已开始');
    } catch (e) {
      console.error('[lockstep] onMatchStart failed', e);
      this._enteringMatch = false;
      this._gameStarted = false;
      this._started = false;
      this._startGameInFlight = false;
      this.setStatus('进入对局失败，请让房主重新点开始');
      return;
    }

    // 后台刷新房间信息（不阻塞进局，且不回调 onLobby）
    if (!this.server || !this.server.getRoomInfo) return;
    gsmCall((opt) => this.server.getRoomInfo(opt))
      .then((info) => {
        if (!info || !this._gameStarted) return;
        const root = unwrapRoomPayload(info);
        if (root) {
          const seed = root.seed != null ? root.seed : root.gameSeed;
          if (seed != null && seed !== '') {
            const n = typeof seed === 'number' ? seed : parseInt(String(seed), 10);
            if (!isNaN(n)) this.netSeed = n >>> 0;
          }
        }
      })
      .catch(() => {});
  }

  /**
   * 入队服务端帧。文档：补帧时 frameId 可能“倒退”，不得丢弃；
   * 也不得为控内存 splice 未消费帧（会导致各端模拟分叉）。
   */
  _onSyncFrame(res) {
    const frameId = res.frameId || 0;
    this.svrFrameIndex = frameId;

    if (frameId === this._lastQueuedFrameId && this._frameCount > 0) {
      return;
    }

    const frame = this._acquireFrame();
    frame.frameId = frameId;
    const inputs = frame.inputs;
    for (const k in inputs) {
      if (Object.prototype.hasOwnProperty.call(inputs, k)) {
        const inp = inputs[k];
        inp.vx = 0;
        inp.vy = 0;
        inp.punch = false;
        inp._live = false;
      }
    }

    const list = res.actionList || [];
    const scratch = this._parseScratch;
    for (let i = 0; i < list.length; i++) {
      const raw = list[i];
      if (raw == null || raw === '') continue;
      let ok = false;
      if (typeof raw === 'string') {
        ok = this._parseActionStr(raw, scratch);
        if (!ok) {
          try {
            const a = JSON.parse(raw);
            scratch.n = a.n != null ? a.n : (a.c != null ? a.c : a.id);
            scratch.c = a.c != null ? a.c : scratch.n;
            scratch.s = a.s != null ? a.s : -1;
            scratch.x = a.x != null ? a.x : (a.vx || 0);
            scratch.y = a.y != null ? a.y : (a.vy || 0);
            scratch.p = a.p != null ? a.p : (a.punch ? 1 : 0);
            ok = true;
          } catch (_) { /* ignore */ }
        }
      } else if (typeof raw === 'object') {
        scratch.n = raw.n != null ? raw.n : (raw.c != null ? raw.c : raw.id);
        scratch.c = raw.c != null ? raw.c : scratch.n;
        scratch.s = raw.s != null ? raw.s : -1;
        scratch.x = raw.x != null ? raw.x : (raw.vx || 0);
        scratch.y = raw.y != null ? raw.y : (raw.vy || 0);
        scratch.p = raw.p != null ? raw.p : (raw.punch ? 1 : 0);
        ok = true;
      }
      if (!ok) continue;

      let slot = null;
      const cid = scratch.n != null ? scratch.n : scratch.c;
      if (cid != null && this.clientToSlot[String(cid)] != null) {
        slot = this.clientToSlot[String(cid)];
      } else if (scratch.s >= 0) {
        slot = scratch.s | 0;
      }
      if (slot == null) continue;
      let inp = inputs[slot];
      if (!inp) {
        inp = { vx: 0, vy: 0, punch: false, _live: false };
        inputs[slot] = inp;
      }
      inp.vx = Number(scratch.x) || 0;
      inp.vy = Number(scratch.y) || 0;
      inp.punch = !!scratch.p;
      inp._live = true;
    }

    this._lastQueuedFrameId = frameId;

    if (this._frameCount >= this.frameJitLength) {
      this.frameStart = true;
    }
    if (!this.hasSetStart) {
      this.startTime = Date.now() - this.frameInterval;
      this.hasSetStart = true;
    }

    if (this.reconnecting && frameId >= this.reconnectMaxFrameId) {
      this._finishReconnect();
    }
  }

  /**
   * 稳态每拍最多 1 逻辑帧；仅严重积压时追 1 帧。
   * 返回数量，帧在 this._pollOut 中（避免每拍 new Array）。
   */
  pollLogicFrames() {
    this._pollCount = 0;
    // 预分配数组 length 固定为 cap；提前返回前必须截断，否则 gameLoop 会读到 undefined
    if (!this._gameStarted || (!this.frameStart && !this.reconnecting)) {
      this._pollOut.length = 0;
      return this._pollOut;
    }

    const jitter = this.frameJitLength;

    if (this.reconnecting) {
      while (this._frameCount > 0 && this._pollCount < MAX_RECONNECT_FRAMES_PER_TICK) {
        const f = this._popOldestFrame();
        if (!f) break;
        this._pollOut[this._pollCount++] = f;
        this.currFrameIndex++;
      }
      this._pollOut.length = this._pollCount;
      return this._pollOut;
    }

    const now = Date.now();
    if (!this._lastFrameAt) this._lastFrameAt = this.startTime || now;
    const elapsed = now - this._lastFrameAt;

    // 略提前放行（0.85 tick），减少「差几毫秒就整拍空等」的顿挫
    if (elapsed >= this.frameInterval * 0.85 && this._frameCount > jitter) {
      const f = this._popOldestFrame();
      if (f) {
        this._pollOut[this._pollCount++] = f;
        this.currFrameIndex++;
        this._lastFrameAt = now - (elapsed % this.frameInterval);
      }
    }

    if (
      this._pollCount < 2 &&
      this._frameCount > jitter + CATCHUP_EXTRA_AT
    ) {
      const f = this._popOldestFrame();
      if (f) {
        this._pollOut[this._pollCount++] = f;
        this.currFrameIndex++;
      }
    }

    this._pollOut.length = this._pollCount;
    return this._pollOut;
  }

  /** 仅对局开始后 uploadFrame；按 gameTick 节流，出拳边沿 / 停摇杆优先上报。
   *  返回 true 表示实际上传已发生（调用方可据此提交输入消费）。 */
  uploadLocalInput(input) {
    if (!this._gameStarted || !this.server || this.clientId == null) return false;
    const now = Date.now();
    const vx = (input && input.vx) || 0;
    const vy = (input && input.vy) || 0;
    const punch = !!(input && input.punch);
    const punchEdge = punch && !this._lastPunchSent;
    const moving = Math.abs(vx) > 0.02 || Math.abs(vy) > 0.02;
    const wasMoving = Math.abs(this._lastUploadVx) > 0.02 || Math.abs(this._lastUploadVy) > 0.02;
    const stopEdge = wasMoving && !moving;
    if (!punchEdge && !stopEdge && now - this._lastUploadAt < this.frameInterval) return false;

    this._lastPunchSent = punch;
    this._lastUploadAt = now;
    this._lastUploadVx = vx;
    this._lastUploadVy = vy;

    const x = Math.round(vx * 100) / 100;
    const y = Math.round(vy * 100) / 100;
    const action = '{"n":' + this.clientId +
      ',"c":' + this.clientId +
      ',"s":' + this.slot +
      ',"x":' + x +
      ',"y":' + y +
      ',"p":' + (punch ? 1 : 0) + '}';
    try {
      this.server.uploadFrame({ actionList: [action] });
    } catch (e) {
      console.warn('[lockstep] uploadFrame', e);
      return false;
    }
    return true;
  }

  async createRoom(levelId, displayName) {
    // 若仍在旧房，先离开，避免脏状态
    if (this.accessInfo) {
      try { await this.leaveRoom(); } catch (_) { this.cleanup(false); }
    } else {
      this.cleanup(false);
    }
    await this._login();
    this.levelId = levelId || 'plaza';
    this.netSeed = (Date.now() ^ (Math.random() * 1e9)) >>> 0;
    this.isOwner = true;
    this._lastMemberCount = 0;
    this.setStatus('正在创建房间…');

    const { name, ext } = buildMemberExt(displayName || 'P1');

    let res;
    try {
      // startPercent:0 = 一人调 startGame 即可开局（官方说明）
      res = await gsmCall((opt) => this.server.createRoom(opt), {
        maxMemberNum: MAX_ONLINE_PLAYERS,
        startPercent: 0,
        needUserInfo: false,
        gameLastTime: 3600,
        needGameSeed: true,
        memberExtInfo: ext
      });
    } catch (e) {
      throw new Error(formatWxErr(e, '创建房间失败') + '。请用正式 AppID + 真机预览');
    }

    const data = (res && res.data) || res || {};
    this.accessInfo = data.accessInfo || '';
    this.clientId = data.clientId != null ? data.clientId : data.clientID;
    if (typeof data.gameSeed === 'number') this.netSeed = data.gameSeed >>> 0;
    if (!this.accessInfo) throw new Error('创建房间失败：未返回 accessInfo');

    this.isOwner = true;
    this.shortCode = '';
    try {
      this.shortCode = await bindShortCode(this.accessInfo);
      this.setStatus(`房间码 ${this.shortCode} · 可复制或转发`);
    } catch (e) {
      console.warn('[lockstep] shortCode optional fail', e);
      this.setStatus('短码未生成 · 请用「转发好友」邀请');
    }

    try {
      const info = await gsmCall((opt) => this.server.getRoomInfo(opt));
      this._applyRoomInfo(info);
    } catch (_) {
      this.members = [{ clientId: this.clientId, slot: 0, name, isOwner: true }];
      this.slot = 0;
      this.playerCount = 1;
      this._lastMemberCount = 1;
    }
    this.onLobby(this._lobbyPayload());

    try {
      await this._broadcast({
        type: 'config',
        levelId: this.levelId,
        seed: this.netSeed,
        shortCode: this.shortCode
      });
    } catch (_) { /* ignore */ }

    return { code: this.code, accessInfo: this.accessInfo, shortCode: this.shortCode, slot: this.slot };
  }

  async joinRoom(roomCodeOrAccess, displayName) {
    if (this.accessInfo) {
      try { await this.leaveRoom(); } catch (_) { /* ignore */ }
    }
    this._started = false;
    this._gameStarted = false;
    this._startingMatch = false;
    this._enteringMatch = false;
    this._startGameInFlight = false;
    this._resetFrameState();
    this.members = [];
    this.playerCount = 1;
    this.slot = 0;
    this.isOwner = false;
    if (this._gameStartFallback) {
      clearTimeout(this._gameStartFallback);
      this._gameStartFallback = null;
    }

    await this._login();
    const raw = String(roomCodeOrAccess || '').trim();
    if (!raw) throw new Error('请输入房间码或通过分享进入');

    this.setStatus('正在解析房间信息…');
    let access = raw;
    if (isShortCode(raw)) {
      try {
        access = await resolveRoomCode(raw);
        this.shortCode = raw.toUpperCase();
      } catch (e) {
        throw new Error((e && e.message) || '短房间码无效');
      }
    }

    this.accessInfo = access;
    this.setStatus('正在加入房间…');
    const { name, ext } = buildMemberExt(displayName || '玩家');

    let res;
    try {
      res = await gsmCall((opt) => this.server.joinRoom(opt), {
        accessInfo: access,
        memberExtInfo: ext
      });
    } catch (e) {
      this.accessInfo = '';
      throw new Error(formatWxErr(e, '加入房间失败') + '。请确认房主仍在大厅');
    }

    const data = (res && res.data) || res || {};
    this.clientId = data.clientId != null ? data.clientId : data.clientID;
    if (data.accessInfo) this.accessInfo = data.accessInfo;
    this.isOwner = false;

    try {
      const room = await gsmCall((opt) => this.server.getRoomInfo(opt));
      this._applyRoomInfo(room);
    } catch (_) {
      this.onLobby(this._lobbyPayload());
    }
    this.isOwner = false;
    this.setStatus('已加入 · 等待房主开始');
    this.onLobby(this._lobbyPayload());
    return { code: this.code, slot: this.slot, name };
  }

  /**
   * 文档 Q1：每个客户端都必须各自调用 startGame 才会进入帧同步。
   * 对齐 demo：房主 broadcast，全员 onBroadcast → startGame；本端再调一次防广播不回传。
   */
  async startMatch() {
    if (!this.isOwner) throw new Error('只有房主可以开始');
    if (this.playerCount < 2) throw new Error('至少需要 2 名玩家');
    // 已在对局中才跳过；勿因 _enteringMatch 卡死而永久无法重开
    if (this._gameStarted) return;

    this._matchAbortNotified = false;
    // 允许在「上次 startGame 失败/卡死」后重试
    this._started = false;
    this._startGameInFlight = false;
    this._enteringMatch = false;
    if (this._gameStartFallback) {
      clearTimeout(this._gameStartFallback);
      this._gameStartFallback = null;
    }

    this.setStatus('通知全员开始…');

    const payload = {
      type: 'go',
      levelId: this.levelId,
      seed: this.netSeed >>> 0,
      shortCode: this.shortCode
    };
    try {
      await this._broadcast(payload);
    } catch (e) {
      console.warn('[lockstep] broadcast go fail', e);
    }
    try {
      await this._broadcast('START|' + (this.netSeed >>> 0) + '|' + (this.levelId || 'plaza'));
    } catch (e2) {
      console.warn('[lockstep] broadcast START fail', e2);
    }

    // 本端必须 startGame；若广播回声已触发过，上面的复位保证可再调
    await this._invokeStartGame();
  }

  /**
   * 房主强制终止：先房间广播通知，再 endGame 结束帧同步。
   * 本端也会触发 onMatchAbort（广播不一定回传给自己）。
   */
  async abortMatch(reason) {
    if (!this.isOwner) throw new Error('只有房主可以终止游戏');
    const text = reason || '房主已终止游戏';
    this.setStatus('正在终止对局…');
    try {
      await this._broadcast({ type: 'abort', reason: text });
    } catch (e) {
      console.warn('[lockstep] abort broadcast', e);
    }
    try {
      await this._broadcast('ABORT');
    } catch (_) { /* ignore */ }
    if (this.server && this.server.endGame) {
      try {
        await gsmCall((opt) => this.server.endGame(opt));
      } catch (e) {
        console.warn('[lockstep] endGame', e);
      }
    }
    this._emitMatchAbort(text);
  }

  async leaveRoom() {
    const access = this.accessInfo;
    const wasOwner = this.isOwner;
    const wasPlaying = this._gameStarted;
    try {
      if (this.server && access) {
        if (wasPlaying && this.server.endGame) {
          try {
            await gsmCall((opt) => this.server.endGame(opt));
          } catch (_) {}
        }
        if (wasOwner && this.server.ownerLeaveRoom) {
          try {
            await gsmCall((opt) => this.server.ownerLeaveRoom(opt), {
              accessInfo: access,
              assignToMinPosNum: true
            });
          } catch (_) {}
        } else if (this.server.memberLeaveRoom) {
          try {
            await gsmCall((opt) => this.server.memberLeaveRoom(opt), {
              accessInfo: access
            });
          } catch (_) {}
        }
      }
    } catch (_) { /* ignore */ }
    this.cleanup(true);
  }

  cleanup(resetLogin) {
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    if (this._gameStartFallback) {
      clearTimeout(this._gameStartFallback);
      this._gameStartFallback = null;
    }
    this._started = false;
    this._gameStarted = false;
    this._startingMatch = false;
    this._enteringMatch = false;
    this._startGameInFlight = false;
    this._matchAbortNotified = false;
    this.accessInfo = '';
    this.shortCode = '';
    this.members = [];
    this.playerCount = 1;
    this.slot = 0;
    this.clientId = null;
    this.isOwner = false;
    this._lastMemberCount = 0;
    this.clientToSlot = {};
    this.reconnecting = false;
    this.reconnectMaxFrameId = 0;
    this.isLogout = false;
    this.isDisconnect = false;
    this._resetFrameState();
    this._lastUploadAt = 0;
    this._lastUploadKey = '';
    this._lastPunchSent = false;
    this._lastUploadVx = 0;
    this._lastUploadVy = 0;
    if (resetLogin) this.loggedIn = false;
  }
}

module.exports = { OnlineNetwork, FRAME_INTERVAL, LOCKSTEP_DT, LOCAL_FRAME_MS };
