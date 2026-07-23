# Unspottable 网页像素版

拳击特工（Unspottable）的 HD-2D 风格网页移植，支持可扩展关卡。

## 运行

```bash
npx serve -l 8080
```

打开：http://localhost:8080/

## 目录

```
index.html          入口
css/game.css        样式
js/
  config.js         常量
  utils.js          工具
  input.js          输入
  entity.js         实体
  ai.js             AI（normal / erratic / aggressive / follow）
  map.js            地图
  renderer.js       HD-2D 渲染（烘焙缓存）
  game.js           主循环
  main.js           菜单
  levels/
    Level.js        关卡基类
    registry.js     关卡注册表
    plaza_gym_prison.js
    sushi_factory_bombs_boxing.js
```

## 新增关卡

1. 在 `js/levels/` 新建文件，继承 `Level`
2. 实现需要的钩子：`buildMap` / `onRoundStart` / `update` / `renderOverlay` / `onPunchHit` 等
3. 在 `registry.js` 的 `LEVELS` 数组中 `new` 你的关卡

```js
import { Level } from './Level.js';
export class MyLevel extends Level {
  constructor() {
    super();
    this.id = 'my_level';
    this.name = '我的关卡';
    this.description = '说明';
    this.aiMode = 'normal'; // normal | erratic | aggressive | follow
  }
  update(game) { return null; /* 或 { end:true, winner } */ }
}
```

## 局域网对战

1. 双方打开同一页面（可用局域网 IP 访问 `http://<主机IP>:8080/`）
2. **Host** 选关卡 →「局域网 Host」→ 生成 Offer → 复制发给好友
3. **Guest** →「局域网 Guest」→ 粘贴 Offer → 生成 Answer → 发回 Host
4. Host 粘贴 Answer →「确认连接」→ 通道打开后自动开局

- 传输：WebRTC DataChannel（点对点，无需游戏服务器）
- Host = P1，Guest = P2，双方均用 **WASD + 空格**
- 关卡以 Host 选择为准（写入 Offer）

模块：`js/network.js`

| 关卡 | 玩法要点 |
|------|----------|
| 草地广场 | 经典混入击倒 |
| 健身房 | 跟随教练指令，违反暴露 |
| 监狱 | 聚光灯扫射，踩按钮关灯 |
| 寿司店 | 收集 4 寿司逃出出口得分 |
| 工厂 | AI erratic，站着不动暴露 |
| 炸弹危机 | 空袭炸弹，AI 躲避 |
| 拳击机器人 | AI 主动出拳，被打扣分暴露 |
