/**
 * 微信云开发初始化
 * 需在开发者工具开通云开发，并在 config.CLOUD_ENV 填写环境 ID
 */
const { CLOUD_ENV } = require('./config');

let _ready = false;
let _promise = null;

function formatCloudError(err) {
  if (!err) return '未知云开发错误';
  const msg = err.errMsg || err.message || String(err);
  const code = err.errCode != null ? ` [${err.errCode}]` : '';
  if (/invalid scope/i.test(msg)) {
    return '云开发未就绪（刚开通请等约10分钟，或检查 AppID 是否已开通）';
  }
  if (/FUNCTION_NOT_FOUND|FunctionName|cloud function.*not found|找不到云函数/i.test(msg)) {
    return '云函数 boxingOnline 未部署：请右键 cloudfunctions/boxingOnline → 上传并部署';
  }
  if (/COLLECTION_NOT_EXIST|not exist|集合不存在|ResourceNotExists/i.test(msg)) {
    return '请先在云开发控制台创建数据库集合 boxing_rooms';
  }
  if (/permission|PERMISSION|没有权限|security/i.test(msg)) {
    return '数据库权限不足：请将 boxing_rooms 设为「所有用户可读写」（开发阶段）';
  }
  if (/env|environment|环境/i.test(msg) && /not found|不存在|invalid/i.test(msg)) {
    return '云环境 ID 无效：请核对 js/config.js 中的 CLOUD_ENV';
  }
  return `${msg}${code}`;
}

function ensureCloud() {
  if (_ready) return Promise.resolve(true);
  if (_promise) return _promise;

  _promise = new Promise((resolve, reject) => {
    const fail = (e) => {
      _promise = null;
      reject(e instanceof Error ? e : new Error(formatCloudError(e)));
    };

    if (typeof wx === 'undefined') {
      fail(new Error('非微信运行环境'));
      return;
    }
    if (!wx.cloud) {
      fail(new Error('当前基础库不支持 wx.cloud，请升级开发者工具/基础库，并确认已开通云开发'));
      return;
    }
    if (!CLOUD_ENV) {
      fail(new Error('请在 js/config.js 填写 CLOUD_ENV（云开发环境 ID）'));
      return;
    }

    try {
      wx.cloud.init({
        env: CLOUD_ENV,
        traceUser: true
      });
      _ready = true;
      resolve(true);
    } catch (e) {
      fail(e);
    }
  });

  return _promise;
}

module.exports = { ensureCloud, formatCloudError };
