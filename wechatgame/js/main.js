/**
 * 微信小游戏逻辑入口（由根目录 game.js require）
 */
const { createMainCanvas } = require('./platform');
const { Game } = require('./game');
const { ensureCloud } = require('./cloud');

function main() {
  // 尽早初始化云开发，便于联机
  ensureCloud().catch((e) => {
    console.warn('[cloud] 启动时初始化失败（联机前会重试）:', e && e.message);
  });

  const layout = createMainCanvas();
  const game = new Game(layout);
  game.start();

  if (typeof wx !== 'undefined' && wx.onShow) {
    wx.onShow(() => {
      if (!game.gameLoopId) game._ensureLoop();
    });
  }
}

module.exports = { main };
