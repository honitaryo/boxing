/**
 * 短房间码别名：6 位码 ↔ GameServer accessInfo
 * 优先走云函数 boxingOnline（bindCode / resolveCode），失败再试客户端直写库。
 * 另含在线匹配池（matchPublish / matchClaim / matchRemove）：
 * 房主把 accessInfo 放入池中等待；匹配者认领（删除）后加入。
 */
const { ensureCloud, formatCloudError } = require('./cloud');

const COLLECTION = 'boxing_room_codes';
/** 在线匹配池集合（权限需「所有用户可读写」） */
const MATCH_POOL = 'boxing_match_pool';
/** 匹配池条目有效期：过期视为房主已离开，不再被认领 */
const MATCH_TTL_MS = 90 * 1000;
const CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function genShortCode(len) {
  const n = len || 6;
  let s = '';
  for (let i = 0; i < n; i++) s += CHARS[(Math.random() * CHARS.length) | 0];
  return s;
}

/** accessInfo → 固定 doc id：同一房间的池条目幂等（重复发布/刷新不产生多条） */
function matchDocId(accessInfo) {
  const s = String(accessInfo || '');
  let h = 5381;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  }
  return 'm' + h.toString(36) + (s.length % 97).toString(36);
}

function isShortCode(text) {
  const s = String(text || '').trim().toUpperCase();
  return /^[A-Z0-9]{5,8}$/.test(s);
}

function callOnline(data) {
  return new Promise((resolve, reject) => {
    wx.cloud.callFunction({
      name: 'boxingOnline',
      data,
      success: (res) => resolve((res && res.result) || {}),
      fail: (err) => reject(err)
    });
  });
}

async function bindShortCode(accessInfo) {
  const info = String(accessInfo || '').trim();
  if (!info) throw new Error('accessInfo 为空');
  await ensureCloud();

  // 1) 云函数（推荐）
  try {
    const result = await callOnline({ action: 'bindCode', accessInfo: info });
    if (result && result.ok && result.code) return String(result.code).toUpperCase();
    if (result && result.error) {
      console.warn('[roomAlias] bindCode cloud result', result.error);
    }
  } catch (e) {
    console.warn('[roomAlias] bindCode cloud fail', e);
  }

  // 2) 客户端直写（集合需存在且权限可写）
  const db = wx.cloud.database();
  let lastErr = null;
  for (let i = 0; i < 8; i++) {
    const code = genShortCode(6);
    const payload = {
      code,
      accessInfo: info,
      type: 'lockstep_alias',
      createdAt: Date.now(),
      expireAt: Date.now() + 2 * 60 * 60 * 1000
    };
    try {
      await db.collection(COLLECTION).doc(code).set({ data: payload });
      return code;
    } catch (e) {
      lastErr = e;
      try {
        await db.collection('boxing_rooms').doc(code).set({
          data: Object.assign({}, payload, { status: 'alias' })
        });
        return code;
      } catch (e2) {
        lastErr = e2;
      }
    }
  }

  const tip = formatCloudError(lastErr) || (lastErr && (lastErr.errMsg || lastErr.message)) || '未知错误';
  throw new Error(
    '无法生成6位房间码。请：① 云开发新建集合 boxing_room_codes（权限：所有用户可读写）；' +
    '② 右键 cloudfunctions/boxingOnline → 上传并部署。详情：' + tip
  );
}

async function resolveRoomCode(input) {
  const raw = String(input || '').trim();
  if (!raw) throw new Error('请输入房间码');

  // 长串当作 accessInfo
  if (!isShortCode(raw)) return raw;

  await ensureCloud();
  const code = raw.toUpperCase();

  // 1) 云函数
  try {
    const result = await callOnline({ action: 'resolveCode', code });
    if (result && result.ok && result.accessInfo) return String(result.accessInfo);
    if (result && result.error) throw new Error(result.error);
  } catch (e) {
    if (e && e.message && /不存在|过期|失效/.test(e.message)) throw e;
    console.warn('[roomAlias] resolveCode cloud fail', e);
  }

  // 2) 客户端直读
  const db = wx.cloud.database();
  const tryGet = async (col) => {
    const got = await db.collection(col).doc(code).get();
    const data = got && got.data;
    return Array.isArray(data) ? data[0] : data;
  };

  let doc = null;
  try {
    doc = await tryGet(COLLECTION);
  } catch (_) { /* ignore */ }
  if (!doc) {
    try {
      doc = await tryGet('boxing_rooms');
    } catch (_) { /* ignore */ }
  }
  if (!doc || !doc.accessInfo) {
    throw new Error('房间码无效：请确认房主已生成6位短码，且云函数/集合已就绪');
  }
  if (doc.expireAt && Date.now() > doc.expireAt) {
    throw new Error('房间码已过期，请让房主重新创建');
  }
  return String(doc.accessInfo);
}

/** 房主发布/刷新匹配池条目（心跳续期，失败不致命——条目过期自动失效）。
 *  条目携带 levelId：匹配按关卡过滤，不同关卡的玩家不会被匹配到一起。 */
async function publishMatchRoom(accessInfo, levelId) {
  const info = String(accessInfo || '').trim();
  if (!info) throw new Error('accessInfo 为空');
  const lv = String(levelId || 'plaza').trim() || 'plaza';
  await ensureCloud();

  const payload = {
    accessInfo: info,
    levelId: lv,
    type: 'match_pool',
    createdAt: Date.now(),
    expireAt: Date.now() + MATCH_TTL_MS
  };

  // 1) 云函数（服务端写库，无权限限制）
  try {
    const result = await callOnline({ action: 'matchPublish', accessInfo: info, levelId: lv });
    if (result && result.ok) return;
  } catch (e) {
    console.warn('[match] publish cloud fail', e);
  }

  // 2) 客户端直写（集合需「所有用户可读写」）
  const db = wx.cloud.database();
  try {
    await db.collection(MATCH_POOL).doc(matchDocId(info)).set({ data: payload });
  } catch (e) {
    console.warn('[match] publish db fail', e);
  }
}

/** 匹配者认领一个「同关卡」等待中的房间：取最早的未过期条目并删除（谁删成功谁得到）。
 *  返回 accessInfo 或 null（该关卡池空）。删除语义天然防抢占：
 *  两个匹配者同时看中同一条，只有一方 remove 成功。 */
async function claimMatchRoom(levelId) {
  await ensureCloud();
  const now = Date.now();
  const lv = String(levelId || 'plaza').trim() || 'plaza';

  // 1) 云函数
  try {
    const result = await callOnline({ action: 'matchClaim', levelId: lv });
    if (result && result.ok && result.accessInfo) return String(result.accessInfo);
    if (result && result.ok && !result.accessInfo) return null;
  } catch (e) {
    console.warn('[match] claim cloud fail', e);
  }

  // 2) 客户端直读直删
  const db = wx.cloud.database();
  const _ = db.command;
  try {
    const res = await db.collection(MATCH_POOL)
      .where({ levelId: lv, expireAt: _.gt(now) })
      .orderBy('createdAt', 'asc')
      .limit(3)
      .get();
    const list = (res && res.data) || [];
    for (let i = 0; i < list.length; i++) {
      const doc = list[i];
      if (!doc || !doc.accessInfo) continue;
      try {
        await db.collection(MATCH_POOL).doc(doc._id).remove();
        return String(doc.accessInfo);
      } catch (_) { /* 已被其它匹配者抢走 */ }
    }
  } catch (e) {
    console.warn('[match] claim db fail', e);
  }
  return null;
}

/** 房主从匹配池移除自己的条目（开局成功 / 离开房间 / 停止匹配） */
async function removeMatchRoom(accessInfo) {
  const info = String(accessInfo || '').trim();
  if (!info) return;
  try {
    await ensureCloud();
  } catch (_) { return; }

  try {
    const result = await callOnline({ action: 'matchRemove', accessInfo: info });
    if (result && result.ok) return;
  } catch (_) { /* ignore */ }

  try {
    await wx.cloud.database().collection(MATCH_POOL).doc(matchDocId(info)).remove();
  } catch (_) { /* 不存在即已清理 */ }
}

module.exports = { bindShortCode, resolveRoomCode, isShortCode, genShortCode, publishMatchRoom, claimMatchRoom, removeMatchRoom };
