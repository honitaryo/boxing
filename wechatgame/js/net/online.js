/**
 * 微信小游戏联机（对齐官方房间服务 + 帧同步）
 *
 * 房间服务：https://developers.weixin.qq.com/minigame/dev/guide/open-ability/roomservice.html
 * 帧同步：https://developers.weixin.qq.com/minigame/dev/guide/open-ability/lock-step.html
 *
 * 流程：login → createRoom/joinRoom → broadcast START → 全员 startGame
 *      → onGameStart → onSyncFrame 入队 → 抖动缓冲后按 gameTick 消费
 * 断线：onLogout→login；对局中 onDisconnect→reconnect(maxFrameId)→onSyncFrame 补帧
 * 同步保证：消费前按 frameId 连续性校验——丢帧（卡顿/切后台）时停下等
 *      reconnect 补帧而不是跳过；补发的旧帧按序插回；重复帧丢弃。
 *      否则任一端跳过/重复模拟哪怕一帧，各端画面就会永久不同步。
 * 追平策略：补帧/大积压一律「一次性瞬间追平」——gameLoop 每拍只渲染
 *      一次最终状态，中间帧不逐帧呈现（对齐官方 demo），无可见快进播放；
 *      game 层以 ~260ms 平滑滑行过渡到最新战局（替代硬吸附瞬移），
 *      等待期放宽本地绘制预测保持跟手（见 isSyncing）。
 * 卡死兜底：补帧无望（reconnect 连续失败/超时）时快进跳过缺口段；
 *      回前台后无新帧到达则主动重连（onShow→reconnect，对齐官方 demo）。
 *
 * 注意：createRoom / joinRoom / broadcastInRoom / startGame / getRoomInfo 等
 * 「以 Promise 风格调用：不支持」，必须只走 success/fail，禁止先调一次再兜底。
 */
const { MAX_ONLINE_PLAYERS } = require('../config');
const { bindShortCode, resolveRoomCode, isShortCode, publishMatchRoom, claimMatchRoom, removeMatchRoom } = require('../roomAlias');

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
/** 队列明显积压时才允许本拍追 1 帧 */
const CATCHUP_EXTRA_AT = 6;
/** 积压超过抖动缓冲+该值（大积压：切后台回来/补帧残留/抖动尖峰）时，
 *  一次性追平全部积压帧——中间状态不逐帧渲染（gameLoop 每拍只渲染
 *  一次最终结果），画面直接呈现最新战局，无可见"快进播放"效果 */
const CATCHUP_DRAIN_AT = 2;
/** 持续这么久没收到任何新帧则主动重连（覆盖切后台后连接静默死亡的场景） */
const FRAME_RECV_TIMEOUT = 3000;
/** 重连补帧追到只剩该积压量以内，恢复正常节奏 */
const RECONNECT_DRAIN_TARGET = 30;
/** 同一丢帧缺口触发补帧重连的最小间隔 */
const GAP_RELINK_INTERVAL = 2000;
/** 待消费帧数硬上限（约 60s），防御性兜底：正常补帧流程远达不到 */
const MAX_PENDING_FRAMES = 1800;
/** 缺口等待补帧超过该时长仍填不上 → 放弃补帧、跳过缺口段继续（配合
 *  一次性追平，瞬间回到最新战局）。典型场景：切后台但底层连接未被服务端
 *  判离线，reconnect 不被允许、缺口永远补不上——绝不能因此卡死。 */
const GAP_GIVE_UP_MS = 4000;
/** 补帧重连连续失败达到该次数且缺口仍在 → 快进 */
const GAP_MAX_RELINK_FAILS = 2;
/** 自动匹配：房主在匹配池的发布心跳间隔（池条目 TTL 90s，见 roomAlias） */
const MATCH_HEARTBEAT_MS = 30 * 1000;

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
 * 房间服务 API 统一回调封装（不依赖 Promise 返回值，避免双次调用）。
 * 注意：部分基础库版本（如 3.16.3）的 GameServerManager 接口出错时
 * 只 reject 返回的 Promise、不调用传入的 fail 回调——必须同时接住
 * 返回值，否则错误变成 unhandled rejection，catch 分支永远不会执行。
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
      const ret = fn(Object.assign({}, opts || {}, { success: ok, fail: bad }));
      if (ret && typeof ret.then === 'function') {
        ret.then(ok, bad);
      }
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
    this._showCheckTimer = null;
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

    // 待消费帧队列：按 frameId 升序。断线重连后服务端会补发一段连续的
    // “旧 frameId”，必须有序插回队列；丢帧也绝不能直接跳过继续模拟——
    // 这两种情况都会造成各端模拟分叉（画面不同步），故不能用纯 FIFO 环形队列。
    this._frames = [];
    /** 最近一次已消费（已模拟）的 frameId；null = 尚未消费过任何帧 */
    this._lastConsumedFrameId = null;
    /** 最近一次 onSyncFrame 到达时间（帧接收看门狗用） */
    this._lastFrameRecvAt = 0;
    /** 存在丢帧缺口、正在等待补帧（防止重复触发重连） */
    this._gapBackfillPending = false;
    /** 当前缺口首次被检测到的时刻（快进逃生通道计时用） */
    this._gapFirstAt = 0;
    /** 快进对齐后置 true，game 层读取后吸附插值基线、防外插撕裂 */
    this.needResync = false;
    /** 上次因丢帧触发重连的时间 */
    this._gapRelinkAt = 0;
    /** 重连连续失败次数（用于退避） */
    this._relinkAttempts = 0;
    /** 最近一次发起重连的时间 */
    this._lastRelinkAt = 0;
    /** 切后台时刻（onAppShow 计算挂起时长） */
    this._hiddenAt = 0;
    this._pollOut = new Array(64);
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
      if (this._showCheckTimer) {
        clearTimeout(this._showCheckTimer);
        this._showCheckTimer = null;
      }
      this.setStatus('对局已结束');
    });
  }

  /**
   * 按官方顺序重连：若 logout 先 login，若已开局再 reconnect(accessInfo)
   * 重连成功后用 maxFrameId + onSyncFrame 补帧，不可丢弃旧 frameId
   */
  _scheduleRelink(delay) {
    if (this._reconnectTimer) return;
    const wait = delay != null ? delay : 200;
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      this._relinkOnce();
    }, wait);
  }

  async _relinkOnce() {
    if (!this.server || !this.accessInfo) return;
    this._lastRelinkAt = Date.now();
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
        this._relinkAttempts = 0;
        this._gapBackfillPending = false;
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
        this._relinkAttempts = 0;
        this.setStatus('房间服务已恢复');
      }
    } catch (e) {
      console.warn('[lockstep] relink fail', e);
      const code = e && (e.errCode != null ? e.errCode : e.code);
      const msg = String((e && (e.errMsg || e.message)) || '');
      // 2203：服务端已因长时间离线将本局判负终结（对局已不存在），
      // 重连补帧无从谈起——停止重试循环并结束本地对局，返回菜单
      if (code === 2203 || msg.indexOf('game over') >= 0) {
        this._terminateMatchOffline();
        return;
      }
      // 失败时必须退出补帧态：否则 reconnecting 悬挂为 true，
      // 而 reconnect 在「未收到 onDisconnect」时不被允许（切后台但连接
      // 未被判离线的典型场景），会陷入永远补不上帧的死循环 → 画面卡死
      this.reconnecting = false;
      this._relinkAttempts++;
      this.setStatus(formatWxErr(e, '重连失败，稍后重试'));
      // 退避重试（封顶 3s）：网络卡顿/切后台恢复期间持续尝试，成功即补帧；
      // 连续失败达 GAP_MAX_RELINK_FAILS 次后，缺口等待方会触发快进逃生
      this._scheduleRelink(Math.min(3000, 300 * this._relinkAttempts));
    }
  }

  /** 服务端已判本局终结（2203 离线超时判负等）：重连无意义，
   *  停止重试循环、清理对局状态并通知 game 层结束本局（弹窗后返回菜单） */
  _terminateMatchOffline() {
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    this.reconnecting = false;
    this.isDisconnect = false;
    this._gameStarted = false;
    this._started = false;
    this._resetFrameState();
    this.setStatus('离线时间过长，对局已结束');
    this._emitMatchAbort('离线时间过长，对局已结束');
  }

  _finishReconnect() {
    if (!this.reconnecting) return;
    this.reconnecting = false;
    this._gapBackfillPending = false;
    this._gapFirstAt = 0;
    // 对齐 demo：按已追到的帧号校正本地墙钟，避免补帧后节奏错乱
    const fid = Math.max(this.currFrameIndex, this.reconnectMaxFrameId, this.svrFrameIndex);
    this.startTime = Date.now() - this.frameInterval * Math.max(1, fid);
    this._lastFrameAt = Date.now();
    this.hasSetStart = true;
    this.frameStart = true;
    // 补帧一次性追平后画面直接跳到最新状态：通知 game 层吸附插值基线
    this.needResync = true;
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
      matching: !!(this._autoMatch && !this._gameStarted && this.members.length < 2),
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
    this._frames.length = 0;
    this.frameStart = false;
    this.currFrameIndex = 0;
    this.svrFrameIndex = 0;
    this.startTime = 0;
    this._lastFrameAt = 0;
    this.hasSetStart = false;
    this._lastQueuedFrameId = -1;
    this._lastConsumedFrameId = null;
    this._lastFrameRecvAt = 0;
    this._gapBackfillPending = false;
    this._gapFirstAt = 0;
    this.needResync = false;
    this._gapRelinkAt = 0;
    this._pollCount = 0;
  }

  drainAndReset() {
    this._frames.length = 0;
    this.currFrameIndex = this.svrFrameIndex;
    this._lastConsumedFrameId = this.svrFrameIndex;
    this._lastFrameAt = 0;
    this.frameStart = false;
    this.hasSetStart = false;
    this._pollCount = 0;
  }

  _allocFrame(frameId) {
    return { frameId: frameId, inputs: {} };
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
   * 入队服务端帧。关键约定（对齐官方文档 Q2）：
   * - 正常网络下 frameId 单调递增；跳号 = 中间有帧没送达本端（网络卡顿/切后台），
   *   必须触发 reconnect 补帧，绝不能直接跳过缺失帧继续模拟（会导致各端永久分叉）。
   * - 断线重连后服务端会补发一段连续的“旧 frameId”，需按序插回队列，不得丢弃。
   * - 已消费过的帧若被重发，直接忽略，避免同一帧被模拟两次。
   */
  _onSyncFrame(res) {
    const frameId = res.frameId || 0;
    this.svrFrameIndex = frameId;
    this._lastFrameRecvAt = Date.now();

    // 帧正常到达且没有缺口等待 / 断线标记：连接实际是健康的，
    // 取消挂起的重连重试（避免快进恢复后重试循环在健康连接上无限空转）
    if (
      this._reconnectTimer &&
      !this._gapBackfillPending &&
      !this.isDisconnect &&
      !this.isLogout
    ) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
      this._relinkAttempts = 0;
    }

    // 已消费过的帧（补帧期间被服务端重发）：忽略，防止二次模拟
    if (this._lastConsumedFrameId != null && frameId <= this._lastConsumedFrameId) {
      this._noteFrameProgress(frameId);
      return;
    }

    const frames = this._frames;
    const lastId = frames.length > 0
      ? frames[frames.length - 1].frameId
      : this._lastQueuedFrameId;

    // 与队尾连续重复的帧：忽略
    if (lastId != null && lastId >= 0 && frameId === lastId) {
      this._noteFrameProgress(frameId);
      return;
    }

    if (lastId == null || lastId < 0 || frameId > lastId) {
      // 正常到达（或跳号到达）：入队保持顺序
      if (lastId != null && lastId >= 0 && frameId > lastId + 1) {
        // 跳号 = 中间帧丢失（官方无主动补帧接口，reconnect 是唯一补帧途径）
        this._onFrameGap(lastId + 1, frameId - 1);
      }
      const f = this._allocFrame(frameId);
      this._fillFrameInputs(f, res);
      frames.push(f);
      // 防御性兜底：补帧长期失败时限制积压上限，防止内存无界增长
      while (frames.length > MAX_PENDING_FRAMES) {
        frames.shift();
      }
      this._lastQueuedFrameId = frameId;
    } else {
      // frameId 小于队尾：重连后服务端补发的旧帧，按 frameId 有序插回（可能在队头）
      this._insertBackfillFrame(frameId, res);
    }

    this._noteFrameProgress(frameId);
  }

  /** 帧到达后的公共推进：抖动缓冲就绪判定 / 补帧完成判定 */
  _noteFrameProgress(frameId) {
    if (this._frames.length >= this.frameJitLength) {
      this.frameStart = true;
    }
    if (!this.hasSetStart) {
      this.startTime = Date.now() - this.frameInterval;
      this.hasSetStart = true;
    }
    // 已收到服务端最新帧且积压基本消化 → 结束补帧态，恢复正常节奏
    if (
      this.reconnecting &&
      frameId >= this.reconnectMaxFrameId &&
      this._frames.length <= RECONNECT_DRAIN_TARGET
    ) {
      this._finishReconnect();
    }
  }

  /** 检测到丢帧缺口：触发重连补帧（带最小间隔，避免重复重连） */
  _onFrameGap(from, to) {
    const now = Date.now();
    // 首次发现该缺口：记录时刻，作为「放弃补帧快进」的计时起点
    if (!this._gapBackfillPending) {
      this._gapBackfillPending = true;
      this._gapFirstAt = now;
    }
    if (now - this._gapRelinkAt < GAP_RELINK_INTERVAL) return;
    this._gapRelinkAt = now;
    console.warn('[lockstep] frame gap', from, '-', to, 'lastConsumed:', this._lastConsumedFrameId);
    this.setStatus(`网络丢帧(${from}-${to})，正在补帧…`);
    this._scheduleRelink();
  }

  /** 补帧逃生通道判定：重连补帧已无希望（连续失败 / 等待超时），
   *  与其永久卡死，不如放弃缺失帧、快进到服务端最新进度。 */
  _shouldGiveUpGap(now) {
    if (!this._gapBackfillPending || !this._gapFirstAt) return false;
    // 重连连续失败（如切后台但连接未被服务端判离线，reconnect 报错）：
    // 补帧补不上，快进
    if (this._relinkAttempts >= GAP_MAX_RELINK_FAILS) return true;
    // 时间兜底：等待补帧超时（覆盖重连看似成功但服务端不补发的场景）
    if (now - this._gapFirstAt > GAP_GIVE_UP_MS) return true;
    return false;
  }

  /**
   * 放弃补帧，快进：把消费基线对齐到「队头前一帧」，即只跳过缺失的
   * 缺口段（这些帧永远拿不到了）；队中已到达的帧全部保留，随后由
   * 大积压一次性追平分支瞬间模拟（无可见快进播放）。
   * 代价是缺口段内的对手输入未在本地模拟、状态可能与对手端有偏差；
   * 换来的是「只要对局未结束就一定能继续玩」。
   * needResync 通知 game 层吸附插值基线，避免外插撕裂。
   */
  _fastForward() {
    const frames = this._frames;
    let target = this.svrFrameIndex;
    if (frames.length > 0) {
      // 基线对齐到保留段队头的前一帧，使队头恢复「连续」可消费
      target = Math.max(this._lastConsumedFrameId || 0, frames[0].frameId - 1);
    } else {
      this._lastQueuedFrameId = target;
    }
    console.warn(
      '[lockstep] give up backfill, fast-forward',
      this._lastConsumedFrameId, '->', target
    );
    this._lastConsumedFrameId = target;
    this.currFrameIndex = target;
    // 对齐 demo：按追到的帧号校正本地墙钟，避免快进后节奏错乱
    this.startTime = Date.now() - this.frameInterval * Math.max(1, target);
    this._lastFrameAt = Date.now();
    this.hasSetStart = true;
    this.frameStart = true;
    this.reconnecting = false;
    this._gapBackfillPending = false;
    this._gapFirstAt = 0;
    this.needResync = true;
    this.setStatus('已同步至最新战局');
  }

  /** 是否处于等帧同步期（缺口等待补帧 / 重连追帧中）。
   *  game 层据此在等待期放宽本地角色的绘制预测上限，
   *  让本地摇杆保持可响应，避免「整屏冻结」的卡顿观感。 */
  isSyncing() {
    return !!(this._gapBackfillPending || this.reconnecting);
  }

  /** 重连后服务端补发的旧帧：按 frameId 有序插回队列（可能落在队列中间） */
  _insertBackfillFrame(frameId, res) {
    const frames = this._frames;
    for (let i = 0; i < frames.length; i++) {
      const fid = frames[i].frameId;
      if (fid === frameId) return; // 队列里已有，重复补帧
      if (fid > frameId) {
        const f = this._allocFrame(frameId);
        this._fillFrameInputs(f, res);
        frames.splice(i, 0, f);
        return;
      }
    }
    const f = this._allocFrame(frameId);
    this._fillFrameInputs(f, res);
    frames.push(f);
  }

  /** 解析 actionList，填充 frame.inputs（slot → {vx, vy, punch, _live}） */
  _fillFrameInputs(frame, res) {
    const inputs = frame.inputs;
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
  }

  /**
   * 消费逻辑帧。消费前做 frameId 连续性校验：
   * 队头必须是「上一消费帧 + 1」，否则说明中间帧还没到（卡顿/切后台丢帧），
   * 必须停下等待补帧——跳过缺失帧继续模拟会让各端画面永久不同步。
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

    const now = Date.now();

    // 帧接收看门狗：长时间没有任何新帧（如切后台后连接静默死亡、
    // onDisconnect 未触发）→ 主动重连补帧
    if (
      this._lastFrameRecvAt &&
      now - this._lastFrameRecvAt > FRAME_RECV_TIMEOUT &&
      now - (this._lastRelinkAt || 0) > FRAME_RECV_TIMEOUT &&
      !this._reconnectTimer
    ) {
      this.setStatus('帧接收超时，正在重连…');
      this._scheduleRelink();
    }

    const frames = this._frames;

    // 丢弃已消费过的重复帧（补帧期间服务端可能重发）
    while (
      frames.length > 0 &&
      this._lastConsumedFrameId != null &&
      frames[0].frameId <= this._lastConsumedFrameId
    ) {
      frames.shift();
    }

    // 队头跳号 = 中间帧缺失：先尝试补帧（等待 reconnect 补发）；
    // 若补帧无望（重连失败≥2次 或 等待超时——如切后台但连接未被判离线，
    // reconnect 不被允许），则快进到服务端最新进度，保证游戏不卡死。
    if (
      frames.length > 0 &&
      this._lastConsumedFrameId != null &&
      frames[0].frameId > this._lastConsumedFrameId + 1
    ) {
      if (this._shouldGiveUpGap(now)) {
        this._fastForward();
      } else {
        this._onFrameGap(this._lastConsumedFrameId + 1, frames[0].frameId - 1);
        this._pollOut.length = 0;
        return this._pollOut;
      }
    }

    if (this.reconnecting) {
      // 重连补帧：对齐官方 demo，一次性追平全部积压（不限速）。
      // gameLoop 每拍只渲染一次最终状态，中间帧不逐帧呈现 → 无可见快进
      while (frames.length > 0) {
        const f = frames.shift();
        this._pollOut[this._pollCount++] = f;
        this._lastConsumedFrameId = f.frameId;
        this.currFrameIndex++;
        // 追帧途中再次遇到缺口：停下等补帧
        if (frames.length > 0 && frames[0].frameId > f.frameId + 1) {
          this._onFrameGap(f.frameId + 1, frames[0].frameId - 1);
          break;
        }
      }
      if (this._pollCount > 0) {
        this._lastFrameAt = now;
        this._relinkAttempts = 0;
      }
      this._pollOut.length = this._pollCount;
      return this._pollOut;
    }

    // 大积压（切后台回来 / 快进后 / 网络抖动尖峰）：一次性追平全部积压帧。
    // 与补帧同理：瞬间模拟、只渲染最终状态，用户看到的是「直接回到最新
    // 战局继续玩」，而不是数秒的快进播放。
    const jitter = this.frameJitLength;
    if (frames.length > jitter + CATCHUP_DRAIN_AT) {
      while (frames.length > 0) {
        const f = frames.shift();
        this._pollOut[this._pollCount++] = f;
        this._lastConsumedFrameId = f.frameId;
        this.currFrameIndex++;
        if (frames.length > 0 && frames[0].frameId > f.frameId + 1) {
          this._onFrameGap(f.frameId + 1, frames[0].frameId - 1);
          break;
        }
      }
      if (this._pollCount > 0) {
        this._lastFrameAt = now;
        this._relinkAttempts = 0;
      }
      this._pollOut.length = this._pollCount;
      return this._pollOut;
    }

    if (!this._lastFrameAt) this._lastFrameAt = this.startTime || now;
    const elapsed = now - this._lastFrameAt;

    // 略提前放行（0.85 tick），减少「差几毫秒就整拍空等」的顿挫
    if (elapsed >= this.frameInterval * 0.85 && frames.length > jitter) {
      const f = frames.shift();
      if (f) {
        this._pollOut[this._pollCount++] = f;
        this._lastConsumedFrameId = f.frameId;
        this.currFrameIndex++;
        this._lastFrameAt = now - (elapsed % this.frameInterval);
        this._relinkAttempts = 0;
        // 消费后队头跳号：缺帧，等待补帧，不再继续消费
        if (frames.length > 0 && frames[0].frameId > f.frameId + 1) {
          this._onFrameGap(f.frameId + 1, frames[0].frameId - 1);
        }
      }
    }

    // 队列明显积压时本拍追 1 帧（仍需通过连续性校验）
    if (this._pollCount < 2 && frames.length > jitter + CATCHUP_EXTRA_AT) {
      const f = frames[0];
      if (f && (this._lastConsumedFrameId == null || f.frameId === this._lastConsumedFrameId + 1)) {
        frames.shift();
        this._pollOut[this._pollCount++] = f;
        this._lastConsumedFrameId = f.frameId;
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

  /** 切后台（wx.onHide）：立即上报一次静止输入。
   *  各端对“空帧”会沿用该玩家最后一次上报的摇杆方向，若不显式停止，
   *  挂起期间对手画面里本机会一直滑行；丢帧由 frameId 连续性守卫自动补帧。 */
  onAppHide() {
    this._hiddenAt = Date.now();
    if (this._gameStarted) {
      this.uploadLocalInput({ vx: 0, vy: 0, punch: false });
    }
  }

  /** 回前台（wx.onShow）：重置消费节拍与上报节流。
   *  挂起期间漏掉的帧会在下一帧到达时表现为 frameId 跳号，
   *  由连续性守卫触发 reconnect 补帧，无需在此主动猜测。
   *  另外对齐官方 demo 的 onShow→reconnect：挂起较久后连接可能已死
   *  且事件未触发，稍等片刻若无新帧到达则主动发起重连。 */
  onAppShow() {
    this._hiddenAt = 0;
    if (!this._gameStarted) return;
    // 重新起搏，避免按挂起时长一次性放行消费
    this._lastFrameAt = 0;
    // 立即恢复输入上报（挂起期间节流时间戳已失效）
    this._lastUploadAt = 0;
    // 稍等片刻（给底层连接自愈与事件派发留时间）；若期间仍无任何
    // 新帧到达，说明连接已静默死亡 → 主动重连补帧
    if (this._showCheckTimer) clearTimeout(this._showCheckTimer);
    this._showCheckTimer = setTimeout(() => {
      this._showCheckTimer = null;
      if (!this._gameStarted || this._reconnectTimer) return;
      if (this._lastFrameRecvAt && Date.now() - this._lastFrameRecvAt < 1000) return;
      console.warn('[lockstep] no frames after app show, relink');
      this._scheduleRelink();
    }, 800);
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

  /**
   * 自动在线匹配（替代手动创建/输入房间码）：
   * 1) 先尝试认领匹配池中「同关卡」等待的房间（有人等待 → 直接加入，
   *    由对方房主决定何时开局）；
   * 2) 池空（或候选房间加入失败）→ 自己建房并放入匹配池等待，
   *    心跳续期；匹配满 2 人后由房主点「开始对战」手动开局
   *   （不自动开局，方便房主等待更多玩家或调整）。
   */
  async autoMatch(levelId, displayName) {
    this._autoMatch = true;
    this._clearMatchHeartbeat();
    this.setStatus('正在匹配玩家…');
    await this._login();

    // 1) 认领同关卡等待中的房间
    let claimed = null;
    try {
      claimed = await claimMatchRoom(levelId);
    } catch (e) {
      console.warn('[match] claim fail', e);
    }
    if (claimed) {
      try {
        await this.joinRoom(claimed, displayName || '玩家');
        this._autoMatch = true; // joinRoom 内部 leaveRoom/cleanup 会清标记，加入成功后恢复
        this._autoMatchJoined = true;
        this.setStatus('匹配成功 · 正在进入对局…');
        return { joined: true };
      } catch (e) {
        // 候选房间已失效（房主已离开/房间已满/已开局）→ 落入自建房
        console.warn('[match] join claimed room fail, fallback to host', e);
        this.cleanup(false);
        this._autoMatch = true;
        await this._login();
      }
    }

    // 2) 无人等待 → 自建房放入匹配池
    const res = await this.createRoom(levelId, displayName || 'P1');
    this._autoMatch = true; // createRoom 开头的 cleanup 会清标记，建好后恢复
    try {
      await publishMatchRoom(this.accessInfo, this.levelId);
    } catch (e) {
      console.warn('[match] publish fail（可继续等待/手动邀请）', e);
    }
    this._startMatchHeartbeat();
    this.setStatus('正在等待其他玩家加入…');
    return { joined: false, host: true, accessInfo: res.accessInfo };
  }

  _startMatchHeartbeat() {
    this._clearMatchHeartbeat();
    const lv = this.levelId;
    this._matchHeartbeat = setInterval(() => {
      if (!this._autoMatch || !this.accessInfo || this._gameStarted) return;
      publishMatchRoom(this.accessInfo, lv).catch(() => {});
    }, MATCH_HEARTBEAT_MS);
  }

  _clearMatchHeartbeat() {
    if (this._matchHeartbeat) {
      clearInterval(this._matchHeartbeat);
      this._matchHeartbeat = null;
    }
  }

  /** 从匹配池撤下自己的房间（开局成功/离开/停止匹配时调用） */
  _unpublishMatchRoom() {
    if (!this.accessInfo) return;
    const access = this.accessInfo;
    removeMatchRoom(access).catch(() => {});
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
    // 开局即从匹配池撤下（自动匹配满员开局已撤过，这里覆盖手动开局）
    this._clearMatchHeartbeat();
    this._unpublishMatchRoom();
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
    // 离开时从匹配池撤下（accessInfo 在 cleanup 里会被清空，先取）
    if (this._autoMatch) this._unpublishMatchRoom();
    this._clearMatchHeartbeat();
    this._autoMatch = false;
    this._autoMatchJoined = false;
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
    this._clearMatchHeartbeat();
    this._autoMatch = false;
    this._autoMatchJoined = false;
    if (this._gameStartFallback) {
      clearTimeout(this._gameStartFallback);
      this._gameStartFallback = null;
    }
    if (this._showCheckTimer) {
      clearTimeout(this._showCheckTimer);
      this._showCheckTimer = null;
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
    this._relinkAttempts = 0;
    this._lastRelinkAt = 0;
    this._hiddenAt = 0;
    if (resetLogin) this.loggedIn = false;
  }
}

module.exports = { OnlineNetwork, FRAME_INTERVAL, LOCKSTEP_DT, LOCAL_FRAME_MS };
