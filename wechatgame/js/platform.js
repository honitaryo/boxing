/**
 * 微信小游戏平台适配 — 全屏画布，无黑边
 */
const { CANVAS_W, CANVAS_H } = require('./config');

function getSystem() {
  if (typeof wx !== 'undefined' && wx.getSystemInfoSync) {
    return wx.getSystemInfoSync();
  }
  return { windowWidth: CANVAS_W, windowHeight: CANVAS_H, pixelRatio: 1 };
}

/** 离屏画布（烘焙地图/精灵） */
function createOffscreenCanvas(width, height) {
  let c;
  if (typeof wx !== 'undefined' && wx.createOffscreenCanvas) {
    try {
      c = wx.createOffscreenCanvas({ type: '2d', width, height });
      if (c) {
        if (!c.width) c.width = width;
        if (!c.height) c.height = height;
        return c;
      }
    } catch (e) { /* fallthrough */ }
  }
  if (typeof document !== 'undefined' && document.createElement) {
    c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    return c;
  }
  if (typeof wx !== 'undefined' && wx.createCanvas) {
    c = wx.createCanvas();
    c.width = width;
    c.height = height;
    return c;
  }
  throw new Error('无法创建离屏 Canvas');
}

/** 主画布占满整屏 */
function createMainCanvas() {
  const sys = getSystem();
  const canvas = wx.createCanvas();
  const dpr = sys.pixelRatio || 1;
  const sw = sys.windowWidth;
  const sh = sys.windowHeight;
  canvas.width = Math.floor(sw * dpr);
  canvas.height = Math.floor(sh * dpr);

  return {
    canvas,
    dpr,
    screenW: sw,
    screenH: sh,
    /** 触摸坐标即逻辑坐标（全屏 1:1） */
    toLogic(clientX, clientY) {
      return {
        x: clientX != null ? clientX : 0,
        y: clientY != null ? clientY : 0
      };
    }
  };
}

function raf(cb) {
  if (typeof requestAnimationFrame === 'function') return requestAnimationFrame(cb);
  if (typeof wx !== 'undefined' && wx.requestAnimationFrame) return wx.requestAnimationFrame(cb);
  return setTimeout(() => cb(Date.now()), 16);
}

function cancelRaf(id) {
  if (typeof cancelAnimationFrame === 'function') return cancelAnimationFrame(id);
  if (typeof wx !== 'undefined' && wx.cancelAnimationFrame) return wx.cancelAnimationFrame(id);
  clearTimeout(id);
}

module.exports = {
  getSystem,
  createOffscreenCanvas,
  createMainCanvas,
  raf,
  cancelRaf
};
