# Unspottable 微信小游戏版

将网页版玩法（**不含局域网对战**）移植为微信小游戏。

## 打开方式

1. 安装 [微信开发者工具](https://developers.weixin.qq.com/miniprogram/dev/devtools/download.html)
2. 选择「小游戏」→ 导入本目录 `wechatgame`
3. AppID 可先用测试号 / `touristappid`
4. 编译预览（建议横屏设备或模拟器横屏）

## 操作

- **左摇杆**：移动
- **右下「拳」**：出拳
- **菜单**：选关卡 → 开始游戏（单人）

## 单人规则补充

网页版是多人互相对抗；小游戏默认 **单人**：

- 打倒 **8 个 NPC** 即本回合获胜
- 自己被击倒则本回合失败
- 寿司店等关卡的原有胜利条件仍保留

## 目录

```
wechatgame/
  game.js              入口
  game.json            运行时配置（横屏）
  project.config.json  项目配置
  js/
    platform.js        Canvas / 分辨率适配
    input.js           虚拟摇杆
    ui.js              菜单与 HUD
    game.js            主循环
    main.js
    config / entity / ai / map / renderer / scenery / levels...
```

## 未移植

- 局域网 WebRTC Host/Guest
- 本地 2～4 人同屏键位

## 说明

场景贴图为程序化像素精灵（与网页版一致），无需额外下载图片资源。
