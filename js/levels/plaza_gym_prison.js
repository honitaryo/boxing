import { Level } from './Level.js';
import { WORLD_W, WORLD_H, CANVAS_W, CANVAS_H } from '../config.js';

/** 草地广场 — 经典混入击倒 */
export class PlazaLevel extends Level {
  constructor() {
    super();
    this.id = 'plaza';
    this.name = '草地广场';
    this.description = '混入人群 · 出拳击倒真人 · 误击AI僵直 · 最后存活者获胜';
    this.aiMode = 'normal';
  }
}

/** 健身房 — 跟随教练指令，违反则暴露 */
export class GymLevel extends Level {
  constructor() {
    super();
    this.id = 'gym';
    this.name = '健身房';
    this.description = '跟随教练指令行动；违反指令会被暴露';
    this.aiMode = 'follow';
    this.mapConfig = { trees: 4, rocks: 2, flowers: 8 };
    this.floorPalette = ['#3a3a48', '#444456', '#505068', '#5a5a72', '#64647c'];
    this.commands = [
      { id: 'up', label: '向前跑!', vx: 0, vy: -1, stop: false, punch: false },
      { id: 'down', label: '向后跑!', vx: 0, vy: 1, stop: false, punch: false },
      { id: 'left', label: '向左跑!', vx: -1, vy: 0, stop: false, punch: false },
      { id: 'right', label: '向右跑!', vx: 1, vy: 0, stop: false, punch: false },
      { id: 'stop', label: '停下!', vx: 0, vy: 0, stop: true, punch: false },
      { id: 'punch', label: '出拳!', vx: 0, vy: 0, stop: true, punch: true }
    ];
    this.cmdIndex = 0;
    this.cmdTimer = 0;
    this.cmdHold = 150;
    this.current = null;
  }

  buildMap(map) {
    // 简易哑铃架标记
    for (let i = 0; i < 6; i++) {
      map.props.push({
        x: 200 + i * 220, y: 180, r: 20, solid: true, kind: 'rack', color: '#888'
      });
      map.props.push({
        x: 200 + i * 220, y: WORLD_H - 180, r: 20, solid: true, kind: 'rack', color: '#888'
      });
    }
  }

  onRoundStart(game) {
    this.cmdIndex = 0;
    this.cmdTimer = 90;
    this.current = this.commands[0];
    this.applyCommand(game);
  }

  applyCommand(game) {
    const cmd = this.current;
    for (const ai of game.aiControllers) {
      ai.mode = 'follow';
      ai.setCommand(cmd);
    }
  }

  update(game) {
    this.cmdTimer--;
    if (this.cmdTimer <= 0) {
      this.cmdIndex = (this.cmdIndex + 1) % this.commands.length;
      this.current = this.commands[this.cmdIndex];
      this.cmdTimer = this.cmdHold + Math.random() * 40;
      this.applyCommand(game);
    }

    // 检测玩家是否违反指令
    const cmd = this.current;
    if (!cmd) return null;
    for (const p of game.players) {
      if (p.state === 'ko' || p.state === 'stun') continue;
      const speed = Math.hypot(p.vx, p.vy);
      let violate = false;
      if (cmd.stop || cmd.punch) {
        if (speed > 0.6 && !cmd.punch) violate = true;
      } else {
        const wantX = cmd.vx, wantY = cmd.vy;
        const moveX = Math.abs(p.vx) > 0.4 ? Math.sign(p.vx) : 0;
        const moveY = Math.abs(p.vy) > 0.4 ? Math.sign(p.vy) : 0;
        if (speed < 0.35) violate = true;
        else if (wantX !== 0 && moveX !== wantX) violate = true;
        else if (wantY !== 0 && moveY !== wantY) violate = true;
      }
      if (cmd.punch) {
        // 出拳指令：站着且本阶段出过拳不算违规；持续移动算违规
        if (speed > 1.2) violate = true;
      }
      if (violate && Math.random() < 0.04) {
        p.expose(100);
        p.penalty += 1;
      }
    }
    return null;
  }

  getHint(game) {
    const label = this.current?.label || '...';
    return `教练：${label}  ·  违反指令会暴露`;
  }

  renderOverlay(ctx) {
    const label = this.current?.label || '';
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fillRect(360, 48, 240, 36);
    ctx.fillStyle = '#ffe66d';
    ctx.font = 'bold 18px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(label, 480, 72);
  }
}

/** 监狱 — 聚光灯扫射，踩按钮关灯 */
export class PrisonLevel extends Level {
  constructor() {
    super();
    this.id = 'prison';
    this.name = '监狱';
    this.description = '躲避聚光灯；踩下按钮可暂时关灯';
    this.aiMode = 'normal';
    this.mapConfig = { trees: 0, rocks: 6, flowers: 0 };
    this.floorPalette = ['#2a2a32', '#32323c', '#3a3a46', '#424250', '#4a4a58'];
    this.lights = [];
    this.buttons = [];
    this.lightsOffTimer = 0;
  }

  buildMap(map) {
    this.buttons = [
      { x: 400, y: 400, r: 28, on: false },
      { x: 1200, y: 400, r: 28, on: false },
      { x: 400, y: 900, r: 28, on: false },
      { x: 1200, y: 900, r: 28, on: false }
    ];
    for (const b of this.buttons) {
      map.props.push({ ...b, solid: false, kind: 'button' });
    }
    // 围墙柱
    for (let i = 0; i < 10; i++) {
      map.props.push({
        x: 120 + i * 150, y: 100, r: 18, solid: true, kind: 'pillar', color: '#555'
      });
    }
  }

  onRoundStart(game) {
    this.lightsOffTimer = 0;
    this.lights = [
      { x: 200, y: 200, vx: 2.2, vy: 1.4, r: 90 },
      { x: 1400, y: 300, vx: -1.8, vy: 2.0, r: 100 },
      { x: 800, y: 1000, vx: 1.5, vy: -1.7, r: 85 }
    ];
  }

  update(game) {
    if (this.lightsOffTimer > 0) {
      this.lightsOffTimer--;
    } else {
      for (const L of this.lights) {
        L.x += L.vx;
        L.y += L.vy;
        if (L.x < 80 || L.x > WORLD_W - 80) L.vx *= -1;
        if (L.y < 80 || L.y > WORLD_H - 80) L.vy *= -1;
      }
      for (const p of game.players) {
        if (p.state === 'ko') continue;
        for (const L of this.lights) {
          if (Math.hypot(p.x - L.x, p.y - L.y) < L.r) {
            p.expose(20);
          }
        }
      }
    }

    // 踩按钮（玩家与 NPC 均可触发全域关灯）
    for (const b of this.buttons) {
      let pressed = false;
      for (const e of game.entities) {
        if (e.state === 'ko') continue;
        if (Math.hypot(e.x - b.x, e.y - b.y) < b.r + 12) {
          pressed = true;
          break;
        }
      }
      b.on = pressed;
      if (pressed) this.lightsOffTimer = Math.max(this.lightsOffTimer, 120);
    }
    return null;
  }

  getHint() {
    return this.lightsOffTimer > 0
      ? `灯光关闭中 (${Math.ceil(this.lightsOffTimer / 60)}s)`
      : '躲避聚光灯 · 踩按钮关灯（NPC也可触发）';
  }

  renderOverlay(ctx, renderer, game) {
    const s = renderer.viewScale;

    // 暗环境（不用 destination-out，兼容 alpha:false 画布）
    ctx.fillStyle = this.lightsOffTimer > 0 ? 'rgba(0,0,0,0.15)' : 'rgba(0,0,0,0.55)';
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

    if (this.lightsOffTimer <= 0) {
      ctx.globalCompositeOperation = 'lighter';
      for (const L of this.lights) {
        const { x: sx, y: sy } = renderer.toScreen(L.x, L.y);
        const r = L.r * s;
        const g = ctx.createRadialGradient(sx, sy, 8 * s, sx, sy, r);
        g.addColorStop(0, 'rgba(255,240,180,0.55)');
        g.addColorStop(0.5, 'rgba(255,220,140,0.18)');
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(sx, sy, r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalCompositeOperation = 'source-over';

      ctx.strokeStyle = 'rgba(255,240,180,0.35)';
      ctx.lineWidth = 2;
      for (const L of this.lights) {
        const { x: sx, y: sy } = renderer.toScreen(L.x, L.y);
        ctx.beginPath();
        ctx.arc(sx, sy, L.r * s, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    for (const b of this.buttons) {
      const { x: sx, y: sy } = renderer.toScreen(b.x, b.y);
      ctx.fillStyle = b.on ? '#4ade80' : '#e94560';
      ctx.beginPath();
      ctx.arc(sx, sy, b.r * s, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.font = '10px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('BTN', sx, sy + 3);
    }
  }
}
