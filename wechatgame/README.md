# Unspottable 微信小游戏版

网页版玩法移植为微信小游戏，支持 **单人** 与 **线上联机（最多 4 人）**。

联机采用微信官方方案：**[房间服务](https://developers.weixin.qq.com/minigame/dev/guide/open-ability/roomservice.html) + [帧同步](https://developers.weixin.qq.com/minigame/dev/guide/open-ability/lock-step.html)**（`wx.getGameServerManager`）。

流程：`login` → `createRoom`/`joinRoom`（`accessInfo`）→ 广播 START → **全员** `startGame` → `onSyncFrame` 按 `gameTick:33` 本地推进。断线：`onLogout`→`login`，对局中 `onDisconnect`→`reconnect`（`maxFrameId` 补帧，不丢帧）。

## 打开方式

1. 安装 [微信开发者工具](https://developers.weixin.qq.com/miniprogram/dev/devtools/download.html)
2. 选择「小游戏」→ 导入本目录 `wechatgame`
3. 使用正式 AppID（游客模式无法使用游戏服务）
4. 编译预览（建议横屏）

## 开通联机（必做）

1. 登录 [微信公众平台](https://mp.weixin.qq.com/) → 小游戏后台  
2. 开通 **游戏服务 / 帧同步**（具体入口以当前后台为准）  
3. 确认基础库版本足够新（需支持 `wx.getGameServerManager`）  
4. `game.json` 已配置 `lockStepOptions`（`gameTick: 66` 等），一般无需改  
5. **用真机预览**（部分模拟器对游戏服务支持不完整）  
6. 重新编译后联机  

若创建房间失败，弹窗会带上微信返回的 `errMsg` / `errCode`。常见原因：

- 后台未开通「游戏服务」  
- 游客 / 测试号 AppID  
- 模拟器不支持房间服务  
- 上次对局未正常退出（可重启小游戏再试）  

## 短房间码（必做，否则仍是长串且好友加不进）

1. 云开发控制台新建集合 **`boxing_room_codes`**（没有的话也会尝试写到 `boxing_rooms`）  
2. 权限（开发阶段）：**所有用户可读写**  
3. 右键 `cloudfunctions/boxingOnline` → **上传并部署：云端安装依赖**（短码靠云函数写入，必须部署最新版）  
4. 重新编译后创建房间，大厅应显示类似 **`AB3K7P`** 的 6 位码  

好友「加入房间」时只输入这 6 位短码。若仍闪一下退回，弹窗里会有具体失败原因。

> 剪贴板若复制失败，用大厅「转发好友」即可。

## 操作

- **左摇杆**：移动  
- **右下「拳」**：出拳  
- **单人**：选关后点「单人」  
- **联机**：  
  - 房主选关 →「创建房间」→ 得到 **6 位短码** → 复制或转发给好友  
  - 好友点「加入房间」输入 6 位短码  
  - 满 2～4 人后，房主点「开始对战」  
  - 全员都会调用 `startGame`，服务端开帧后进入对局  

## 联机规则

- **帧同步（lock-step）**：服务端定时下发帧，各端用同一份输入本地推进，保证一致  
- 多人互相对抗：最后存活者赢得回合（最多 5 回合）  
- 关卡与随机种子由房主开局时广播，全员一致  

## 单人规则

- 打倒 **8 个 NPC** 即本回合获胜  
- 自己被击倒则本回合失败  
- 寿司店等关卡原有胜利条件仍保留  

## 目录

```
wechatgame/
  game.js / game.json / project.config.json
  js/
    net/online.js   GameServerManager 房间 + 帧同步
    ui.js / game.js / input.js / ...
```

## 说明

- 场景为程序化像素精灵，无需额外图片资源  
- 帧间隔由 `lockStepOptions.gameTick` 控制（默认约 15 FPS 逻辑帧）  
