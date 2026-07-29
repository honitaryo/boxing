const { Level } = require('./Level');
const { WORLD_W, WORLD_H, CANVAS_W, CANVAS_H } = require('../config');
const { mulberry32 } = require('../utils');
/** 草地广场 — 经典混入击倒 */
class PlazaLevel extends Level {
  constructor() {
    super();
    this.id = 'plaza';
    this.name = '草地广场';
    this.description = '混入人群 · 出拳击倒真人 · 误击AI僵直 · 最后存活者获胜';
    this.aiMode = 'normal';
    this.floorStyle = 'grass';
    this.mapConfig = { trees: 16, rocks: 8, flowers: 50 };
  }

  buildMap(map) {
    // 中央喷泉
    map.props.push({ x: WORLD_W / 2, y: WORLD_H / 2, r: 36, solid: true, kind: 'fountain' });
    // 长椅环绕
    const benches = [
      [480, 420], [1120, 420], [480, 780], [1120, 780],
      [700, 300], [900, 300], [700, 900], [900, 900]
    ];
    for (const [x, y] of benches) {
      map.props.push({ x, y, r: 22, solid: true, kind: 'bench' });
    }
    // 灌木丛
    for (let i = 0; i < 10; i++) {
      map.props.push({
        x: 120 + (i % 5) * 320,
        y: 140 + Math.floor(i / 5) * (WORLD_H - 280),
        r: 18,
        solid: true,
        kind: 'bush'
      });
    }
    // 指示牌
    map.props.push({ x: 200, y: 200, r: 16, solid: true, kind: 'sign' });
    map.props.push({ x: WORLD_W - 200, y: WORLD_H - 200, r: 16, solid: true, kind: 'sign' });
  }
}

/** 健身房 — 跟随教练指令；自由活动后连发多条指令组合 */
class GymLevel extends Level {
  constructor() {
    super();
    this.id = 'gym';
    this.name = '健身房';
    this.description = '跟随教练指令行动；自由活动后会连发多条指令';
    this.aiMode = 'follow';
    this.mapConfig = { trees: 0, rocks: 0, flowers: 0 };
    this.floorPalette = ['#2e2e3a', '#383848', '#424256', '#4c4c64', '#565672'];
    this.floorStyle = 'rubber';
    this.commands = [
      { id: 'up', label: '向前跑!', vx: 0, vy: -1, stop: false, punch: false },
      { id: 'down', label: '向后跑!', vx: 0, vy: 1, stop: false, punch: false },
      { id: 'left', label: '向左跑!', vx: -1, vy: 0, stop: false, punch: false },
      { id: 'right', label: '向右跑!', vx: 1, vy: 0, stop: false, punch: false },
      { id: 'stop', label: '停下!', vx: 0, vy: 0, stop: true, punch: false },
      { id: 'punch', label: '出拳!', vx: 0, vy: 0, stop: true, punch: true }
    ];
    this.cmdTimer = 0;
    this.cmdHold = 100;
    this.idleHold = 420; // 自由活动约 7s，再加随机延长
    this.phase = 'idle'; // idle | cmd
    this.current = null;
    this.combo = [];       // 当前指令组合
    this.comboIndex = 0;   // 组合内进度
  }

  buildMap(map) {
    // 器械架（上下两侧）
    for (let i = 0; i < 6; i++) {
      map.props.push({
        x: 200 + i * 220, y: 140, r: 22, solid: true, kind: 'rack'
      });
      map.props.push({
        x: 200 + i * 220, y: WORLD_H - 140, r: 22, solid: true, kind: 'rack'
      });
    }
    // 沙袋
    for (let i = 0; i < 5; i++) {
      map.props.push({
        x: 280 + i * 260, y: WORLD_H / 2 - 80, r: 16, solid: true, kind: 'bag'
      });
      map.props.push({
        x: 280 + i * 260, y: WORLD_H / 2 + 80, r: 16, solid: true, kind: 'bag'
      });
    }
    // 休息长椅
    for (let i = 0; i < 4; i++) {
      map.props.push({
        x: 160, y: 320 + i * 160, r: 20, solid: true, kind: 'bench'
      });
      map.props.push({
        x: WORLD_W - 160, y: 320 + i * 160, r: 20, solid: true, kind: 'bench'
      });
    }
  }

  onRoundStart(game) {
    this.phase = 'idle';
    this.current = null;
    this.combo = [];
    this.comboIndex = 0;
    this.comboCursor = 0;
    this.preCombos = [];
    this.preIdleDurations = [];
    this.preCmdDurations = [];
    this.schedule = [];
    this._schedIdx = 0;
    this._appliedSchedKey = '';

    // 联机/单机都用可复现种子；联机必须与 netSeed 绑定
    let seedBase;
    if (game && game.networkMode) {
      seedBase = (
        ((game.netSeed >>> 0) ^ (((game.round || 1) * 0x9e3779b9) >>> 0) ^ 0x67794d31) >>> 0
      );
    } else {
      seedBase = (Date.now() ^ ((Math.random() * 0x100000000) >>> 0)) >>> 0;
    }
    const rnd = mulberry32(seedBase);

    const TOTAL_SEQUENCES = 10;
    for (let s = 0; s < TOTAL_SEQUENCES; s++) {
      const n = 2 + Math.floor(rnd() * 3);
      const combo = [];
      let lastIdx = -1;
      for (let i = 0; i < n; i++) {
        let idx = Math.floor(rnd() * this.commands.length);
        if (idx === lastIdx) {
          idx = (idx + 1 + Math.floor(rnd() * (this.commands.length - 1))) % this.commands.length;
        }
        combo.push(this.commands[idx]);
        lastIdx = idx;
      }
      this.preCombos.push(combo);
      for (let i = 0; i < n; i++) {
        this.preCmdDurations.push(this.cmdHold + Math.floor(rnd() * 36));
      }
      this.preIdleDurations.push(this.idleHold + Math.floor(rnd() * 181));
    }

    // 预生成「逻辑帧 → 指令」时间表，两端只要 roundSimFrame 相同就显示相同指令
    let t = 0;
    let cmdDurCursor = 0;
    for (let s = 0; s < TOTAL_SEQUENCES; s++) {
      const idleDur = this.preIdleDurations[s];
      this.schedule.push({
        key: 'idle:' + s,
        start: t,
        end: t + idleDur,
        phase: 'idle',
        cmd: null,
        combo: [],
        comboIndex: 0
      });
      t += idleDur;
      const combo = this.preCombos[s];
      for (let i = 0; i < combo.length; i++) {
        const dur = this.preCmdDurations[cmdDurCursor++] || this.cmdHold;
        this.schedule.push({
          key: 'cmd:' + s + ':' + i,
          start: t,
          end: t + dur,
          phase: 'cmd',
          cmd: combo[i],
          combo,
          comboIndex: i
        });
        t += dur;
      }
    }
    this.schedule.push({
      key: 'idle:loop',
      start: t,
      end: t + this.idleHold,
      phase: 'idle',
      cmd: null,
      combo: [],
      comboIndex: 0
    });

    this.cmdTimer = this.preIdleDurations[0];
    this._idleIdx = 0;
    this._cmdDurCursor = 0;
    this.clearCommand(game);
    this._applyScheduleAt(game, 0);
  }

  _segmentAt(simFrame) {
    const t = Math.max(0, simFrame | 0);
    const list = this.schedule;
    if (!list || !list.length) return null;
    for (let i = 0; i < list.length; i++) {
      const seg = list[i];
      if (t >= seg.start && t < seg.end) return seg;
    }
    return list[list.length - 1];
  }

  _applyScheduleAt(game, simFrame) {
    const seg = this._segmentAt(simFrame);
    if (!seg) return;
    if (seg.key === this._appliedSchedKey) return;
    this._appliedSchedKey = seg.key;
    this.phase = seg.phase;
    this.current = seg.cmd;
    this.combo = seg.combo || [];
    this.comboIndex = seg.comboIndex || 0;
    if (seg.cmd) this.applyCommand(game);
    else this.clearCommand(game);
  }

  clearCommand(game) {
    this.current = null;
    for (const ai of game.aiControllers) {
      ai.mode = 'normal';
      ai.setCommand(null);
    }
  }

  applyCommand(game) {
    const cmd = this.current;
    for (const ai of game.aiControllers) {
      ai.mode = 'follow';
      ai.setCommand(cmd);
    }
  }

  startNextCommand(game) {
    this.current = this.combo[this.comboIndex];
    const dur = this.preCmdDurations[this._cmdDurCursor++] || this.cmdHold;
    this.cmdTimer = dur;
    this.applyCommand(game);
  }

  update(game) {
    // 联机：严格按逻辑帧时间表，不依赖递减计数器（避免两端追帧节奏差导致指令错位）
    if (game && game.networkMode && game.lockstep) {
      this._applyScheduleAt(game, game.roundSimFrame || 0);
      return null;
    }

    this.cmdTimer--;
    if (this.cmdTimer <= 0) {
      if (this.phase === 'idle') {
        this.phase = 'cmd';
        this.combo = this.preCombos[this.comboCursor % this.preCombos.length];
        this.comboCursor++;
        this.comboIndex = 0;
        this.startNextCommand(game);
      } else {
        this.comboIndex++;
        if (this.comboIndex < this.combo.length) {
          this.startNextCommand(game);
        } else {
          this.phase = 'idle';
          this.combo = [];
          this.comboIndex = 0;
          this._idleIdx++;
          const idle = this.preIdleDurations[this._idleIdx % this.preIdleDurations.length];
          this.cmdTimer = idle;
          this.clearCommand(game);
        }
      }
    }
    return null;
  }

  getHint() {
    if (!this.current) return '自由活动中 · 等待教练连发指令';
    const step = `${this.comboIndex + 1}/${this.combo.length}`;
    return `教练组合 ${step}：${this.current.label}`;
  }

  renderOverlay(ctx, renderer) {
    const sw = renderer.canvasW;
    const sh = renderer.canvasH;
    let label = '自由活动';
    if (this.current && this.combo.length) {
      label = `${this.current.label}  ${this.comboIndex + 1}/${this.combo.length}`;
    }
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fillRect(sw / 2 - 160 * (sw / 960), 48 * (sh / 640), 320 * (sw / 960), 36 * (sh / 640));
    ctx.fillStyle = this.current ? '#ffe66d' : '#99aabb';
    ctx.font = `bold ${Math.round(18 * sh / 640)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText(label, sw / 2, 72 * (sh / 640));
  }
}

/** 监狱 — 聚光灯扫射，踩按钮关灯 */
class PrisonLevel extends Level {
  constructor() {
    super();
    this.id = 'prison';
    this.name = '监狱';
    this.description = '躲避聚光灯；踩下按钮可暂时关灯';
    this.aiMode = 'normal';
    this.mapConfig = { trees: 0, rocks: 0, flowers: 0 };
    this.floorPalette = ['#2a2a32', '#32323c', '#3a3a46', '#424250', '#4a4a58'];
    this.floorStyle = 'concrete';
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
    // 牢房铁栏（四周与中间）
    for (let i = 0; i < 8; i++) {
      map.props.push({ x: 180 + i * 180, y: 90, r: 20, solid: true, kind: 'bars' });
      map.props.push({ x: 180 + i * 180, y: WORLD_H - 90, r: 20, solid: true, kind: 'bars' });
    }
    for (let i = 0; i < 6; i++) {
      map.props.push({ x: 90, y: 200 + i * 150, r: 20, solid: true, kind: 'bars' });
      map.props.push({ x: WORLD_W - 90, y: 200 + i * 150, r: 20, solid: true, kind: 'bars' });
    }
    // 石柱
    for (let i = 0; i < 4; i++) {
      map.props.push({
        x: 350 + (i % 2) * 900,
        y: 350 + Math.floor(i / 2) * 500,
        r: 22,
        solid: true,
        kind: 'pillar'
      });
    }
    // 中间隔离栏
    for (let i = 0; i < 5; i++) {
      map.props.push({
        x: WORLD_W / 2,
        y: 280 + i * 140,
        r: 18,
        solid: true,
        kind: 'bars'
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
    const sx = game.renderer?.viewScaleX || 1;
    const sy = game.renderer?.viewScaleY || 1;
    const s = game.renderer?.viewScale || 1;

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
          // 与屏幕上正圆探照灯对齐（抵消地图非等比拉伸）
          if (Math.hypot((p.x - L.x) * sx, (p.y - L.y) * sy) < L.r * s) {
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
        if (Math.hypot((e.x - b.x) * sx, (e.y - b.y) * sy) < (b.r + 12) * s) {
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
    // 用等比缩放画正圆，避免地图拉伸导致探照灯/BTN 变形
    const s = renderer.viewScale;
    const sw = renderer.canvasW;
    const sh = renderer.canvasH;

    // 暗环境（不用 destination-out，兼容 alpha:false 画布）
    ctx.fillStyle = this.lightsOffTimer > 0 ? 'rgba(0,0,0,0.15)' : 'rgba(0,0,0,0.55)';
    ctx.fillRect(0, 0, sw, sh);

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
      ctx.font = `${Math.max(10, Math.round(10 * s))}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('BTN', sx, sy);
    }
  }
}


module.exports = { PlazaLevel, GymLevel, PrisonLevel };
