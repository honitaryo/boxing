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
/** 抖动缓冲：2 帧≈66ms，吸收常见移动网络抖动 */
const FRAME_JITTER = 2;
/** 非重连时单次 rAF 最多推进逻辑帧；稳态 1，积压时追 2 */
const MAX_FRAMES_PER_TICK = 3;
/** 重连补帧时单次上限 */
const MAX_RECONNECT_FRAMES_PER_TICK = 12;
/** 超过该缓冲才允许额外追帧，避免轻微抖动就双步跳动 */
const CATCHUP_THRESHOLD = 3;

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
  constructor({ onStatus, onLobby, onMatchStart, getGame }) {
    this.onStatus = onStatus || (() => {});
    this.onLobby = onLobby || (() => {});
    this.onMatchStart = onMatchStart || (() => {});
    this.getGame = getGame;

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
    this._lastMemberCount = 0;
    this._checkingLastRoom = false;

    this.frames = [];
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
    this._lastQueuedFrameId = -1;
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
          if (raw === 'START' || raw === 'go') {
            msg = { type: 'go' };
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
      this.frameStart = false;
      this.reconnecting = false;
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
    }

    this._rebuildSeatMap(members);

    if (this.isOwner) {
      const me = this.members.find(m => String(m.clientId) === String(this.clientId));
      if (me) me.isOwner = true;
    }

    this.onLobby(this._lobbyPayload());

    if (this.isOwner && this.members.length > this._lastMemberCount && this.members.length >= 2) {
      this._broadcast({
        type: 'config',
        levelId: this.levelId,
        seed: this.netSeed,
        shortCode: this.shortCode
      }).catch(() => {});
    }
    this._lastMemberCount = this.members.length;

    if (this.members.length >= 2) {
      this.setStatus(this.isOwner
        ? `已有 ${this.members.length} 人 · 可以开始对战`
        : `已有 ${this.members.length} 人 · 等待房主开始`);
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

  _onRoomBroadcast(msg) {
    if (!msg) return;
    if (msg === 'START' || msg.type === 'go' || msg.type === 'START') {
      if (msg.levelId) this.levelId = msg.levelId;
      if (typeof msg.seed === 'number') this.netSeed = msg.seed >>> 0;
      if (msg.shortCode) this.shortCode = msg.shortCode;
      this._invokeStartGame();
      return;
    }
    if (msg.type === 'config') {
      if (msg.levelId) this.levelId = msg.levelId;
      if (typeof msg.seed === 'number') this.netSeed = msg.seed >>> 0;
      if (msg.shortCode) this.shortCode = msg.shortCode;
      this.onLobby(this._lobbyPayload());
    }
  }

  async _invokeStartGame() {
    if (!this.server || this._started) return;
    this._started = true;
    this.setStatus('正在启动帧同步…');
    try {
      await gsmCall((opt) => this.server.startGame(opt));
      this.setStatus('已请求开局，等待 onGameStart…');
    } catch (e) {
      this._started = false;
      this.setStatus(formatWxErr(e, '启动帧同步失败'));
      throw e;
    }
  }

  _resetFrameState() {
    this.frames = [];
    this.frameStart = false;
    this.currFrameIndex = 0;
    this.svrFrameIndex = 0;
    this.startTime = 0;
    this._lastFrameAt = 0;
    this.hasSetStart = false;
    this._lastQueuedFrameId = -1;
  }

  /**
   * 新回合开始时调用：丢弃残留帧、对齐帧号、重置时钟。
   * 回合同步切换期间服务端帧会持续积压，必须清理后再消费新帧，
   * 否则积压帧会在首帧集中消费，造成 NPC/玩家"暴冲"数帧。
   */
  drainAndReset() {
    this.frames = [];
    this.currFrameIndex = this.svrFrameIndex;
    this._lastFrameAt = 0;
    this.frameStart = false;
    this.hasSetStart = false;
  }

  _onGameStart() {
    if (this._gameStarted || this._startingMatch) return;
    this._startingMatch = true;
    // 先清空再收帧，避免 finish 异步期间入队后又被清掉
    if (!this.reconnecting) this._resetFrameState();

    const finish = () => {
      if (this._gameStarted) return;
      this._gameStarted = true;
      this._startingMatch = false;
      this._rebuildSeatMap(this.members);

      console.log('[lockstep] onGameStart seats', {
        clientId: this.clientId,
        slot: this.slot,
        map: this.clientToSlot,
        members: this.members,
        reconnecting: this.reconnecting,
        maxFrameId: this.reconnectMaxFrameId
      });

      this.setStatus(this.reconnecting ? '帧同步重连中…' : '帧同步已开始');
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
    };

    gsmCall((opt) => this.server.getRoomInfo(opt))
      .then((info) => {
        this._applyRoomInfo(info);
        finish();
      })
      .catch(() => finish());
  }

  /**
   * 入队服务端帧。文档：补帧时 frameId 可能“倒退”，不得丢弃；
   * 也不得为控内存 splice 未消费帧（会导致各端模拟分叉）。
   */
  _onSyncFrame(res) {
    const frameId = res.frameId || 0;
    this.svrFrameIndex = frameId;

    // 仅跳过与队尾完全相同的重复推送，不跳过更小的补帧 frameId
    if (frameId === this._lastQueuedFrameId && this.frames.length) {
      return;
    }

    const list = res.actionList || [];
    const inputs = {};
    for (let i = 0; i < list.length; i++) {
      const raw = list[i];
      if (raw == null || raw === '') continue;
      try {
        const a = typeof raw === 'string' ? JSON.parse(raw) : raw;
        const cid = a.n != null ? a.n : (a.c != null ? a.c : (a.id != null ? a.id : a.clientId));
        let slot = null;
        if (cid != null && this.clientToSlot[String(cid)] != null) {
          slot = this.clientToSlot[String(cid)];
        } else if (a.s != null) {
          slot = a.s;
        }
        if (slot == null) continue;
        inputs[slot] = {
          vx: Number(a.x != null ? a.x : a.vx) || 0,
          vy: Number(a.y != null ? a.y : a.vy) || 0,
          punch: !!(a.p != null ? a.p : a.punch)
        };
      } catch (_) { /* ignore */ }
    }
    this.frames.push({ frameId, inputs });
    this._lastQueuedFrameId = frameId;

    if (this.frames.length >= this.frameJitLength) {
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
   * 每拍按帧间隔推进 1 帧；积压时最多追至 MAX_FRAMES_PER_TICK 帧。
   * 使用相对时间（距上次消费）而非绝对 wall-clock，避免系统时钟跳变影响。
   */
  pollLogicFrames() {
    if (!this._gameStarted) return [];
    if (!this.frameStart && !this.reconnecting) return [];

    const out = [];

    if (this.reconnecting) {
      let n = 0;
      while (this.frames.length && n < MAX_RECONNECT_FRAMES_PER_TICK) {
        out.push(this.frames.shift());
        this.currFrameIndex++;
        n++;
      }
      return out;
    }

    const now = Date.now();
    if (!this._lastFrameAt) this._lastFrameAt = this.startTime || now;
    const elapsed = now - this._lastFrameAt;

    // 基础：时间到且有帧 → 消费 1 帧
    if (elapsed >= this.frameInterval && this.frames.length > 0) {
      out.push(this.frames.shift());
      this.currFrameIndex++;
      this._lastFrameAt = now - (elapsed % this.frameInterval);
    }

    // 积压时额外追帧：队列 > CATCHUP_THRESHOLD 时最多追至 MAX_FRAMES_PER_TICK
    while (
      out.length < MAX_FRAMES_PER_TICK &&
      this.frames.length > CATCHUP_THRESHOLD
    ) {
      out.push(this.frames.shift());
      this.currFrameIndex++;
    }

    // 中度积压：队列有富余帧且时间过半，追 1 帧防积压扩大
    if (
      out.length < MAX_FRAMES_PER_TICK &&
      this.frames.length > 1 &&
      elapsed >= this.frameInterval * 0.75
    ) {
      out.push(this.frames.shift());
      this.currFrameIndex++;
    }

    return out;
  }

  /** 仅对局开始后 uploadFrame；按 gameTick 节流，出拳边沿优先上报。
   *  返回 true 表示实际上传已发生（调用方可据此提交输入消费）。 */
  uploadLocalInput(input) {
    if (!this._gameStarted || !this.server || this.clientId == null) return false;
    const now = Date.now();
    const vx = (input && input.vx) || 0;
    const vy = (input && input.vy) || 0;
    const punch = !!(input && input.punch);
    const punchEdge = punch && !this._lastPunchSent;
    if (!punchEdge && now - this._lastUploadAt < this.frameInterval) return false;

    this._lastPunchSent = punch;
    this._lastUploadAt = now;

    const action = JSON.stringify({
      n: this.clientId,
      c: this.clientId,
      s: this.slot,
      x: Math.round(vx * 100) / 100,
      y: Math.round(vy * 100) / 100,
      p: punch ? 1 : 0
    });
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
    this._resetFrameState();
    this.members = [];
    this.playerCount = 1;
    this.slot = 0;
    this.isOwner = false;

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
    this.setStatus('通知全员开始…');

    // 带关卡/种子，供加入方同步世界
    try {
      await this._broadcast({
        type: 'go',
        levelId: this.levelId,
        seed: this.netSeed,
        shortCode: this.shortCode
      });
    } catch (e) {
      console.warn('[lockstep] broadcast go fail', e);
    }
    // demo 纯字符串，确保低版本/解析差异下也能触发 startGame
    try {
      await this._broadcast('START');
    } catch (e2) {
      console.warn('[lockstep] broadcast START fail', e2);
    }
    // 本端 startGame（startPercent:0 时一人即可开帧；仍建议全员都调）
    await this._invokeStartGame();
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
    this._started = false;
    this._gameStarted = false;
    this._startingMatch = false;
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
    if (resetLogin) this.loggedIn = false;
  }
}

module.exports = { OnlineNetwork, FRAME_INTERVAL, LOCKSTEP_DT, LOCAL_FRAME_MS };
