/**
 * 微信小游戏逻辑入口（由根目录 game.js require）
 */
const { createMainCanvas } = require('./platform');
const { Game } = require('./game');

function main() {
  const layout = createMainCanvas();
  const game = new Game(layout);
  game.start();

  if (typeof wx !== 'undefined' && wx.onShow) {
    wx.onShow(() => {
      // 从后台回来保持循环
      if (!game.gameLoopId) game.gameLoop();
    });
  }
}

module.exports = { main };
