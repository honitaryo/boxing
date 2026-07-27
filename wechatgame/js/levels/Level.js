/**
 * 关卡基类 — 新增关卡只需继承并注册到 registry
 */
class Level {
  constructor() {
    this.id = 'base';
    this.name = '关卡';
    this.description = '';
    this.aiCount = 28;
    this.aiMode = 'normal'; // normal | erratic | aggressive | follow
    this.mapConfig = { trees: 18, rocks: 10, flowers: 40 };
    this.floorPalette = null; // override grass tones
    this.floorStyle = 'grass'; // grass | rubber | concrete | wood | metal | ruin | ring
  }

  /** 生成额外地图物件 */
  buildMap(map) {}

  /** 回合开始（实体生成后） */
  onRoundStart(game) {}

  /** 每帧逻辑；可返回 { end: true, winner } 提前结束 */
  update(game) {
    return null;
  }

  /** 修改玩家输入（健身房跟指令等） */
  filterPlayerInput(player, input, game) {
    return input;
  }

  /** 击中后处理；返回 true 表示已完全处理 */
  onPunchHit(game, attacker, target) {
    return false;
  }

  /** 绘制关卡叠加层（聚光灯、寿司、炸弹等） */
  renderOverlay(ctx, renderer, game) {}

  /** HUD 底部提示 */
  getHint(game) {
    return this.description;
  }

  /** 烘焙地面主题色 */
  getFloorTones() {
    return this.floorPalette;
  }
}


module.exports = { Level };
