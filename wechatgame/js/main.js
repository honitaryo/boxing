/**
 * 微信小游戏逻辑入口（由根目录 game.js require）
 */
const { createMainCanvas } = require('./platform');
const { Game } = require('./game');
const { ensureCloud } = require('./cloud');

function main() {
  ensureCloud().catch((e) => {
    console.warn('[cloud] 启动时初始化失败（联机前会重试）:', e && e.message);
  });

  const layout = createMainCanvas();
  const game = new Game(layout);
  game.start();

  if (typeof wx !== 'undefined') {
    if (wx.showShareMenu) {
      wx.showShareMenu({
        withShareTicket: true,
        menus: ['shareAppMessage', 'shareTimeline']
      });
    }
    if (wx.onShareAppMessage) {
      wx.onShareAppMessage(() => {
        const shortCode = (game.network && game.network.shortCode) || '';
        const accessInfo = (game.network && game.network.accessInfo) || '';
        return {
          title: shortCode ? `来联机对战，房间码 ${shortCode}` : '来玩拳击特工联机',
          query: accessInfo
            ? `accessInfo=${encodeURIComponent(accessInfo)}`
            : (shortCode ? `join=${encodeURIComponent(shortCode)}` : '')
        };
      });
    }
    if (wx.onShow) {
      wx.onShow((res) => {
        if (!game.gameLoopId) game._ensureLoop();
        const q = (res && res.query) || {};
        if ((q.accessInfo || q.join) && game.state === 'menu') {
          game.tryJoinFromQuery(q);
        }
      });
    }
  }
}

module.exports = { main };
