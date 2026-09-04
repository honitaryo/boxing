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
    // 开启右上角「转发」菜单（menus 为 Beta 且仅 Android 生效，默认即 shareAppMessage）
    if (wx.showShareMenu) {
      wx.showShareMenu({
        menus: ['shareAppMessage']
      });
    }

    // 被动转发：用户点右上角菜单「转发」时触发
    // 只用短码，绝不传 accessInfo（过长会触发微信内容审核拦截）
    if (wx.onShareAppMessage) {
      wx.onShareAppMessage(() => {
        const shortCode = (game.network && game.network.shortCode) || '';
        return {
          title: shortCode ? `拳击特工 联机房间 ${shortCode}` : '拳击特工 多人联机对战',
          query: shortCode ? ('join=' + encodeURIComponent(shortCode)) : ''
        };
      });
    }

    // 前后台切换：联机帧同步需要感知挂起
    // （切后台时上报静止输入；回前台重置插值基线，丢帧由 frameId 连续性守卫补帧）
    if (wx.onHide) {
      wx.onHide(() => game.onAppHide());
    }

    // 从分享卡片进入：解析短码加入房间
    if (wx.onShow) {
      wx.onShow((res) => {
        if (!game.gameLoopId) game._ensureLoop();
        game.onAppShow();
        const q = (res && res.query) || {};
        if ((q.join || q.accessInfo) && game.state === 'menu') {
          game.tryJoinFromQuery(q);
        }
      });
    }
  }
}

module.exports = { main };
