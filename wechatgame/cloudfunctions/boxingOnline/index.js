/**
 * 联机房间云函数：create / join / start / leave
 * 部署：微信开发者工具 → 云开发 → 上传并部署 boxingOnline
 */
const cloud = require('wx-server-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const COLLECTION = 'boxing_rooms';
const MAX_PLAYERS = 4;

function genCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 5; i++) s += chars[(Math.random() * chars.length) | 0];
  return s;
}

async function getRoom(event) {
  const code = String(event.code || '').trim().toUpperCase();
  if (!code) return { ok: false, error: '房间码无效' };
  try {
    const got = await db.collection(COLLECTION).doc(code).get();
    const doc = normalizeDoc(got);
    if (!doc) return { ok: false, error: '房间不存在' };
    return {
      ok: true,
      code: doc.code || code,
      levelId: doc.levelId,
      status: doc.status,
      players: Array.isArray(doc.players) ? doc.players : [],
      hostId: doc.hostId,
      maxPlayers: doc.maxPlayers || MAX_PLAYERS,
      seed: typeof doc.seed === 'number' ? doc.seed : undefined
    };
  } catch (e) {
    return { ok: false, error: '房间不存在或无法读取' };
  }
}

function normalizeDoc(got) {
  if (!got) return null;
  let data = got.data;
  if (Array.isArray(data)) data = data[0];
  return data || null;
}

async function createRoom(openid, event) {
  const levelId = event.levelId || 'plaza';
  const name = event.name || 'P1';
  const maxPlayers = Math.min(MAX_PLAYERS, event.maxPlayers || MAX_PLAYERS);

  for (let attempt = 0; attempt < 6; attempt++) {
    const code = genCode();
    try {
      await db.collection(COLLECTION).doc(code).set({
        data: {
          code,
          hostId: openid,
          levelId,
          status: 'lobby',
          maxPlayers,
          players: [{ openId: openid, slot: 0, name }],
          inputs: {},
          snapshot: null,
          updatedAt: Date.now()
        }
      });
      return {
        ok: true,
        code,
        slot: 0,
        openId: openid,
        levelId,
        players: [{ openId: openid, slot: 0, name }]
      };
    } catch (e) {
      // 码冲突则重试
    }
  }
  return { ok: false, error: '创建房间失败，请重试' };
}

async function joinRoom(openid, event) {
  const code = String(event.code || '').trim().toUpperCase();
  if (!code) return { ok: false, error: '房间码无效' };

  const ref = db.collection(COLLECTION).doc(code);
  let doc;
  try {
    doc = normalizeDoc(await ref.get());
  } catch (e) {
    return { ok: false, error: '房间不存在' };
  }
  if (!doc) return { ok: false, error: '房间不存在' };
  if (doc.status !== 'lobby') return { ok: false, error: '对局已开始或已关闭' };

  let players = Array.isArray(doc.players) ? doc.players.slice() : [];
  const exist = players.find(p => p.openId === openid);
  if (exist) {
    return {
      ok: true,
      code,
      slot: exist.slot,
      openId: openid,
      levelId: doc.levelId,
      players
    };
  }
  if (players.length >= (doc.maxPlayers || MAX_PLAYERS)) {
    return { ok: false, error: '房间已满（最多4人）' };
  }

  const slot = players.length;
  const name = event.name || ('P' + (slot + 1));
  players.push({ openId: openid, slot, name });
  await ref.update({
    data: { players, updatedAt: Date.now() }
  });

  return {
    ok: true,
    code,
    slot,
    openId: openid,
    levelId: doc.levelId,
    players
  };
}

async function startGame(openid, event) {
  const code = String(event.code || '').trim().toUpperCase();
  const ref = db.collection(COLLECTION).doc(code);
  let doc;
  try {
    doc = normalizeDoc(await ref.get());
  } catch (e) {
    return { ok: false, error: '房间不存在' };
  }
  if (!doc) return { ok: false, error: '房间不存在' };

  const players = Array.isArray(doc.players) ? doc.players : [];
  const isHost =
    doc.hostId === openid ||
    (players[0] && players[0].openId === openid);
  if (!isHost) return { ok: false, error: '只有房主可以开始' };
  if (players.length < 2) {
    return { ok: false, error: `当前仅 ${players.length} 人，至少需要 2 名玩家` };
  }

  await ref.update({
    data: {
      status: 'playing',
      levelId: event.levelId || doc.levelId,
      seed: typeof event.seed === 'number' ? event.seed : Date.now(),
      updatedAt: Date.now()
    }
  });
  const seed = typeof event.seed === 'number' ? event.seed : Date.now();
  return { ok: true, code, playerCount: players.length, players, seed };
}

async function leaveRoom(openid, event) {
  const code = String(event.code || '').trim().toUpperCase();
  if (!code) return { ok: true };
  const ref = db.collection(COLLECTION).doc(code);
  try {
    const doc = normalizeDoc(await ref.get());
    if (!doc) return { ok: true };

    if (doc.hostId === openid || doc.status === 'playing') {
      await ref.update({
        data: { status: 'closed', updatedAt: Date.now() }
      });
      return { ok: true };
    }

    let players = (doc.players || []).filter(p => p.openId !== openid);
    players.forEach((p, i) => { p.slot = i; });
    if (!players.length) {
      await ref.update({ data: { status: 'closed', players: [], updatedAt: Date.now() } });
    } else {
      await ref.update({ data: { players, updatedAt: Date.now() } });
    }
    return { ok: true };
  } catch (e) {
    return { ok: true };
  }
}

/** 房主推送世界快照（服务端写库，不受客户端读权限限制） */
async function pushSnap(event) {
  const code = String(event.code || '').trim().toUpperCase();
  if (!code || !event.payload) return { ok: false, error: '参数无效' };
  const payload = String(event.payload);
  const t = Date.now();
  try {
    await db.collection(COLLECTION).doc(`snap_${code}`).set({
      data: { payload, t, n: event.n || 0 }
    });
  } catch (e) {
    try {
      await db.collection(COLLECTION).doc(`snap_${code}`).update({
        data: { payload, t, n: event.n || 0 }
      });
    } catch (e2) {
      return { ok: false, error: '写入快照失败' };
    }
  }
  // 同步一份到房间文档，方便 Guest 用 get 拉取
  try {
    await db.collection(COLLECTION).doc(code).update({
      data: { syncPayload: payload, syncAt: t }
    });
  } catch (_) { /* ignore */ }
  return { ok: true, t };
}

async function pullSnap(event) {
  const code = String(event.code || '').trim().toUpperCase();
  if (!code) return { ok: false, error: '房间码无效' };
  try {
    const snap = normalizeDoc(await db.collection(COLLECTION).doc(`snap_${code}`).get());
    if (snap && snap.payload) {
      return { ok: true, payload: snap.payload, t: snap.t || 0 };
    }
  } catch (_) { /* fallthrough */ }
  try {
    const room = normalizeDoc(await db.collection(COLLECTION).doc(code).get());
    if (room && room.syncPayload) {
      return { ok: true, payload: room.syncPayload, t: room.syncAt || 0 };
    }
  } catch (_) { /* ignore */ }
  return { ok: true, payload: null, t: 0 };
}

async function pushInput(event) {
  const code = String(event.code || '').trim().toUpperCase();
  const slot = Number(event.slot);
  if (!code || !Number.isFinite(slot) || slot < 1) return { ok: false, error: '参数无效' };
  const data = {
    vx: Number(event.vx) || 0,
    vy: Number(event.vy) || 0,
    punch: event.punch ? 1 : 0,
    slot,
    t: Date.now()
  };
  try {
    await db.collection(COLLECTION).doc(`in_${code}_${slot}`).set({ data });
  } catch (e) {
    try {
      await db.collection(COLLECTION).doc(`in_${code}_${slot}`).update({ data });
    } catch (e2) {
      return { ok: false, error: '写入输入失败' };
    }
  }
  return { ok: true };
}

async function pullInputs(event) {
  const code = String(event.code || '').trim().toUpperCase();
  const count = Math.min(MAX_PLAYERS, Number(event.playerCount) || MAX_PLAYERS);
  if (!code) return { ok: false, error: '房间码无效' };
  const inputs = {};
  for (let slot = 1; slot < count; slot++) {
    try {
      const doc = normalizeDoc(await db.collection(COLLECTION).doc(`in_${code}_${slot}`).get());
      if (doc) {
        inputs[String(slot)] = {
          vx: Number(doc.vx) || 0,
          vy: Number(doc.vy) || 0,
          punch: !!doc.punch
        };
      }
    } catch (_) { /* ignore */ }
  }
  return { ok: true, inputs };
}

function genShort6() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 6; i++) s += chars[(Math.random() * chars.length) | 0];
  return s;
}

async function bindLockstepCode(event) {
  const accessInfo = String(event.accessInfo || '').trim();
  if (!accessInfo) return { ok: false, error: 'accessInfo 为空' };
  const COL = 'boxing_room_codes';

  let lastErr = '';
  for (let attempt = 0; attempt < 8; attempt++) {
    const short = genShort6();
    const payload = {
      code: short,
      accessInfo,
      type: 'lockstep_alias',
      createdAt: Date.now(),
      expireAt: Date.now() + 2 * 60 * 60 * 1000
    };
    try {
      await db.collection(COL).doc(short).set({ data: payload });
      return { ok: true, code: short, accessInfo };
    } catch (e) {
      lastErr = (e && e.message) || String(e);
      try {
        await db.collection(COLLECTION).doc(short).set({
          data: Object.assign({}, payload, { status: 'alias' })
        });
        return { ok: true, code: short, accessInfo };
      } catch (e2) {
        lastErr = (e2 && e2.message) || String(e2);
      }
    }
  }
  return {
    ok: false,
    error: '短房间码生成失败：请在云开发创建集合 boxing_room_codes，并重新上传部署云函数 boxingOnline。' +
      (lastErr ? ` (${lastErr})` : '')
  };
}

async function resolveLockstepCode(event) {
  const input = String(event.code || '').trim();
  if (!input) return { ok: false, error: '房间码无效' };
  const raw = input.toUpperCase();

  // 长串视为 accessInfo
  if (input.length > 12) return { ok: true, code: input, accessInfo: input };

  const tryRead = async (col) => {
    const got = await db.collection(col).doc(raw).get();
    return normalizeDoc(got);
  };

  let doc = null;
  try {
    doc = await tryRead('boxing_room_codes');
  } catch (_) { /* ignore */ }
  if (!doc) {
    try {
      doc = await tryRead(COLLECTION);
    } catch (_) { /* ignore */ }
  }
  if (!doc || !doc.accessInfo) return { ok: false, error: '房间码不存在或已失效' };
  if (doc.type && doc.type !== 'lockstep_alias' && !doc.accessInfo) {
    return { ok: false, error: '房间码类型不匹配' };
  }
  if (doc.expireAt && Date.now() > doc.expireAt) {
    return { ok: false, error: '房间码已过期，请让房主重新创建' };
  }
  return { ok: true, code: raw, accessInfo: String(doc.accessInfo) };
}

exports.main = async (event) => {
  const wxContext = cloud.getWXContext();
  const openid = wxContext.OPENID || ('anon_' + Date.now());
  const action = event.action;

  if (action === 'create') return createRoom(openid, event);
  if (action === 'join') return joinRoom(openid, event);
  if (action === 'start') return startGame(openid, event);
  if (action === 'leave') return leaveRoom(openid, event);
  if (action === 'get' || action === 'info') return getRoom(event);
  if (action === 'pushSnap') return pushSnap(event);
  if (action === 'pullSnap') return pullSnap(event);
  if (action === 'pushInput') return pushInput(event);
  if (action === 'pullInputs') return pullInputs(event);
  if (action === 'bindCode') return bindLockstepCode(event);
  if (action === 'resolveCode') return resolveLockstepCode(event);
  if (action === 'matchPublish') return matchPublish(event);
  if (action === 'matchClaim') return matchClaim(event);
  if (action === 'matchRemove') return matchRemove(event);
  return { ok: false, error: '未知操作' };
};

/* ---------------- 在线匹配池（自动匹配用） ---------------- */

const MATCH_POOL = 'boxing_match_pool';
const MATCH_TTL_MS = 90 * 1000;

function matchDocId(accessInfo) {
  const s = String(accessInfo || '');
  let h = 5381;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  }
  return 'm' + h.toString(36) + (s.length % 97).toString(36);
}

/** 房主发布/心跳续期匹配池条目（携带 levelId，匹配按关卡过滤） */
async function matchPublish(event) {
  const accessInfo = String(event.accessInfo || '').trim();
  if (!accessInfo) return { ok: false, error: 'accessInfo 为空' };
  const levelId = String(event.levelId || 'plaza').trim() || 'plaza';
  try {
    await db.collection(MATCH_POOL).doc(matchDocId(accessInfo)).set({
      data: {
        accessInfo,
        levelId,
        type: 'match_pool',
        createdAt: Date.now(),
        expireAt: Date.now() + MATCH_TTL_MS
      }
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e && e.message) || '发布失败，请创建集合 boxing_match_pool' };
  }
}

/** 匹配者认领：取该关卡最早的未过期条目并删除（删除成功即认领成功，防抢占） */
async function matchClaim(event) {
  const now = Date.now();
  const levelId = String(event.levelId || 'plaza').trim() || 'plaza';
  try {
    const res = await db.collection(MATCH_POOL)
      .where({ levelId, expireAt: db.command.gt(now) })
      .orderBy('createdAt', 'asc')
      .limit(1)
      .get();
    const list = (res && res.data) || [];
    if (!list.length) return { ok: true };
    const doc = list[0];
    try {
      await db.collection(MATCH_POOL).doc(doc._id).remove();
    } catch (_) {
      // 被并发认领抢走 → 视为池空，让客户端 fallback / 自建房
      return { ok: true };
    }
    return { ok: true, accessInfo: String(doc.accessInfo || '') };
  } catch (e) {
    return { ok: false, error: (e && e.message) || '读取失败' };
  }
}

/** 房主移除自己的池条目（开局成功/离开房间） */
async function matchRemove(event) {
  const accessInfo = String(event.accessInfo || '').trim();
  if (!accessInfo) return { ok: true };
  try {
    await db.collection(MATCH_POOL).doc(matchDocId(accessInfo)).remove();
  } catch (_) { /* 不存在即已清理 */ }
  return { ok: true };
}
