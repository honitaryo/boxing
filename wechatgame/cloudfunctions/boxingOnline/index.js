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
      maxPlayers: doc.maxPlayers || MAX_PLAYERS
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
      inputs: {},
      snapshot: null,
      updatedAt: Date.now()
    }
  });
  return { ok: true, code, playerCount: players.length, players };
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

exports.main = async (event) => {
  const wxContext = cloud.getWXContext();
  const openid = wxContext.OPENID || ('anon_' + Date.now());
  const action = event.action;

  if (action === 'create') return createRoom(openid, event);
  if (action === 'join') return joinRoom(openid, event);
  if (action === 'start') return startGame(openid, event);
  if (action === 'leave') return leaveRoom(openid, event);
  if (action === 'get' || action === 'info') return getRoom(event);
  return { ok: false, error: '未知操作' };
};
