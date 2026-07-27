const { Level } = require('./Level');
const { WORLD_W, WORLD_H } = require('../config');
/** 寿司店 — 收集 4 个寿司并逃离得分 */
class SushiLevel extends Level {
  constructor() {
    super();
    this.id = 'sushi';
    this.name = '寿司店';
    this.description = '收集 4 个寿司并逃到出口得分（也可拳击击败对手）';
    this.aiMode = 'normal';
    this.mapConfig = { trees: 0, rocks: 0, flowers: 0 };
    this.floorPalette = ['#3a2820', '#4a3428', '#553c2e', '#604434', '#6b4c3a'];
    this.floorStyle = 'wood';
    this.sushis = [];
    this.exit = { x: WORLD_W - 120, y: WORLD_H / 2, r: 55 };
    this.escaped = null;
  }

  buildMap(map) {
    map.props.push({ x: this.exit.x, y: this.exit.y, r: this.exit.r, solid: false, kind: 'exit' });
    // L 形吧台
    for (let i = 0; i < 12; i++) {
      map.props.push({
        x: 240 + i * 55, y: 160, r: 18, solid: true, kind: 'counter'
      });
    }
    for (let i = 0; i < 5; i++) {
      map.props.push({
        x: 240, y: 200 + i * 45, r: 18, solid: true, kind: 'counter'
      });
    }
    // 灯笼
    for (let i = 0; i < 6; i++) {
      map.props.push({
        x: 320 + i * 200, y: 100, r: 12, solid: false, kind: 'lantern'
      });
      map.props.push({
        x: 320 + i * 200, y: WORLD_H - 100, r: 12, solid: false, kind: 'lantern'
      });
    }
    // 侧边矮桌（碰撞用小 counter）
    for (let i = 0; i < 4; i++) {
      map.props.push({
        x: WORLD_W - 280, y: 280 + i * 160, r: 16, solid: true, kind: 'counter'
      });
    }
    // 入口招牌
    map.props.push({ x: 140, y: WORLD_H / 2, r: 18, solid: true, kind: 'sign' });
  }

  onRoundStart(game) {
    this.escaped = null;
    this.sushis = [];
    for (let i = 0; i < 4; i++) {
      this.sushis.push({
        x: 200 + Math.random() * (WORLD_W - 400),
        y: 200 + Math.random() * (WORLD_H - 400),
        taken: false,
        owner: -1
      });
    }
    for (const p of game.players) {
      p.meta.sushi = 0;
    }
  }

  update(game) {
    for (const p of game.players) {
      if (p.state === 'ko') continue;
      for (const s of this.sushis) {
        if (s.taken) continue;
        if (Math.hypot(p.x - s.x, p.y - s.y) < 28) {
          s.taken = true;
          s.owner = p.playerIdx;
          p.meta.sushi = (p.meta.sushi || 0) + 1;
        }
      }
      if ((p.meta.sushi || 0) >= 4 && Math.hypot(p.x - this.exit.x, p.y - this.exit.y) < this.exit.r) {
        this.escaped = p;
        return { end: true, winner: p, reason: 'escape' };
      }
    }
    return null;
  }

  getHint(game) {
    const bits = game.players.map(p => `${p.name}:${p.meta.sushi || 0}/4`).join('  ');
    return `收集寿司逃出出口  ·  ${bits}`;
  }

  renderOverlay(ctx, renderer) {
    const sxScale = renderer.viewScaleX;
    const syScale = renderer.viewScaleY;
    const s = renderer.viewScale;
    const { x: ex, y: ey } = renderer.toScreen(this.exit.x, this.exit.y);

    // 出口
    ctx.strokeStyle = '#4ade80';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.ellipse(ex, ey, this.exit.r * sxScale, this.exit.r * syScale, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = 'rgba(74,222,128,0.15)';
    ctx.fill();
    ctx.fillStyle = '#4ade80';
    ctx.font = '12px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('EXIT', ex, ey);

    // 寿司
    for (const sushi of this.sushis) {
      if (sushi.taken) continue;
      const { x: sx, y: sy } = renderer.toScreen(sushi.x, sushi.y);
      ctx.fillStyle = '#fff';
      ctx.fillRect(sx - 8 * s, sy - 5 * s, 16 * s, 10 * s);
      ctx.fillStyle = '#e94560';
      ctx.fillRect(sx - 6 * s, sy - 8 * s, 12 * s, 5 * s);
      ctx.fillStyle = '#2d6b2d';
      ctx.fillRect(sx - 4 * s, sy - 2 * s, 8 * s, 3 * s);
    }
  }
}

/** 工厂 — 全员 erratic，站着不动会暴露 */
class FactoryLevel extends Level {
  constructor() {
    super();
    this.id = 'factory';
    this.name = '工厂';
    this.description = '机器人狂奔乱动；站着不动会被识破暴露';
    this.aiMode = 'erratic';
    this.mapConfig = { trees: 0, rocks: 0, flowers: 0 };
    this.floorPalette = ['#3a3a3a', '#444444', '#4e4e4e', '#585858', '#626262'];
    this.floorStyle = 'metal';
  }

  buildMap(map) {
    // 大型机床
    for (let i = 0; i < 10; i++) {
      map.props.push({
        x: 180 + (i % 5) * 300,
        y: 280 + Math.floor(i / 5) * 520,
        r: 32,
        solid: true,
        kind: 'machine'
      });
    }
    // 传送带
    for (let i = 0; i < 4; i++) {
      map.props.push({
        x: 400 + i * 280,
        y: WORLD_H / 2,
        r: 28,
        solid: true,
        kind: 'conveyor'
      });
    }
    // 管道
    for (let i = 0; i < 6; i++) {
      map.props.push({
        x: 250 + i * 220,
        y: 160,
        r: 16,
        solid: true,
        kind: 'pipe'
      });
      map.props.push({
        x: 250 + i * 220,
        y: WORLD_H - 160,
        r: 16,
        solid: true,
        kind: 'pipe'
      });
    }
    // 木箱堆
    for (let i = 0; i < 8; i++) {
      map.props.push({
        x: 120 + (i % 4) * 400,
        y: 450 + Math.floor(i / 4) * 280,
        r: 18,
        solid: true,
        kind: 'crate'
      });
    }
  }

  onRoundStart(game) {
    for (const ai of game.aiControllers) ai.mode = 'erratic';
  }

  update(game) {
    for (const p of game.players) {
      if (p.state === 'ko' || p.state === 'stun') continue;
      const speed = Math.hypot(p.vx, p.vy);
      if (speed < 0.5) {
        p.meta.still = (p.meta.still || 0) + 1;
        if (p.meta.still > 45) {
          p.expose(60);
          p.penalty += 0.02;
        }
      } else {
        p.meta.still = 0;
      }
    }
    return null;
  }

  getHint() {
    return '跟着乱动！站着不动会暴露';
  }
}

/** 炸弹关 — 天上掉炸弹，AI 躲避，玩家需躲+伪装 */
class BombsLevel extends Level {
  constructor() {
    super();
    this.id = 'bombs';
    this.name = '炸弹危机';
    this.description = '躲避空袭炸弹；AI会躲开，你也必须躲开并伪装';
    this.aiMode = 'normal';
    this.mapConfig = { trees: 4, rocks: 4, flowers: 6 };
    this.floorPalette = ['#3a3428', '#443c30', '#4e4638', '#585040', '#625a48'];
    this.floorStyle = 'ruin';
    this.bombs = [];
    this.spawnTimer = 0;
  }

  buildMap(map) {
    // 路障
    for (let i = 0; i < 8; i++) {
      map.props.push({
        x: 200 + i * 160,
        y: 220,
        r: 18,
        solid: true,
        kind: 'barrier'
      });
      map.props.push({
        x: 280 + i * 150,
        y: WORLD_H - 220,
        r: 18,
        solid: true,
        kind: 'barrier'
      });
    }
    // 废墟碎石
    for (let i = 0; i < 14; i++) {
      map.props.push({
        x: 150 + (i % 7) * 200,
        y: 400 + Math.floor(i / 7) * 350,
        r: 16,
        solid: true,
        kind: 'rubble'
      });
    }
    // 残存木箱
    map.props.push({ x: 300, y: 600, r: 18, solid: true, kind: 'crate' });
    map.props.push({ x: 1100, y: 550, r: 18, solid: true, kind: 'crate' });
    map.props.push({ x: 800, y: 850, r: 18, solid: true, kind: 'crate' });
  }

  onRoundStart(game) {
    this.bombs = [];
    this.spawnTimer = 60;
  }

  update(game) {
    this.spawnTimer--;
    if (this.spawnTimer <= 0) {
      this.spawnTimer = 70 + Math.random() * 50;
      this.bombs.push({
        x: 100 + Math.random() * (WORLD_W - 200),
        y: -20,
        vy: 2.5 + Math.random() * 1.5,
        targetY: 150 + Math.random() * (WORLD_H - 300),
        r: 40,
        state: 'fall', // fall | warn | boom
        timer: 0
      });
    }

    const avoid = [];
    for (const b of this.bombs) {
      if (b.state === 'fall') {
        b.y += b.vy;
        if (b.y >= b.targetY) {
          b.state = 'warn';
          b.timer = 45;
        }
      } else if (b.state === 'warn') {
        b.timer--;
        avoid.push({ x: b.x, y: b.y, r: b.r + 50 });
        if (b.timer <= 0) {
          b.state = 'boom';
          b.timer = 20;
          // 爆炸伤害
          for (const p of game.players) {
            if (p.state === 'ko') continue;
            if (Math.hypot(p.x - b.x, p.y - b.y) < b.r + 10) {
              p.stun();
              p.expose(120);
              p.penalty += 1;
            }
          }
          for (const e of game.entities) {
            if (e.type !== 'ai' || e.state === 'ko') continue;
            if (Math.hypot(e.x - b.x, e.y - b.y) < b.r + 10) e.stun();
          }
          game.renderer.shake = 10;
        }
      } else if (b.state === 'boom') {
        b.timer--;
      }
    }
    this.bombs = this.bombs.filter(b => !(b.state === 'boom' && b.timer <= 0));

    for (const ai of game.aiControllers) ai.setAvoid(avoid);
    return null;
  }

  getHint() {
    return `空袭来袭！躲避炸弹  ·  场上 ${this.bombs.length} 枚`;
  }

  renderOverlay(ctx, renderer) {
    const sxScale = renderer.viewScaleX;
    const syScale = renderer.viewScaleY;
    const s = renderer.viewScale;
    for (const b of this.bombs) {
      const { x: sx, y: sy } = renderer.toScreen(b.x, b.y);
      if (b.state === 'fall' || b.state === 'warn') {
        ctx.fillStyle = '#222';
        ctx.beginPath();
        ctx.arc(sx, sy, 10 * s, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#e94560';
        ctx.fillRect(sx - 2 * s, sy - 16 * s, 4 * s, 8 * s);
        if (b.state === 'warn') {
          ctx.strokeStyle = `rgba(233,69,96,${0.4 + (b.timer % 10) * 0.05})`;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.ellipse(sx, sy, b.r * sxScale, b.r * syScale, 0, 0, Math.PI * 2);
          ctx.stroke();
        }
      } else if (b.state === 'boom') {
        ctx.fillStyle = `rgba(255,160,40,${b.timer / 20})`;
        ctx.beginPath();
        const grow = 20 - b.timer;
        ctx.ellipse(sx, sy, (b.r + grow) * sxScale, (b.r + grow) * syScale, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
}

/** 拳击机器人 — AI 主动出拳；被 AI 击中扣分并暴露 */
class BoxingLevel extends Level {
  constructor() {
    super();
    this.id = 'boxing';
    this.name = '拳击机器人';
    this.description = 'AI会主动出拳；被AI打中会扣分并暴露位置';
    this.aiMode = 'aggressive';
    this.aiCount = 32;
    this.mapConfig = { trees: 0, rocks: 0, flowers: 0 };
    this.floorPalette = ['#2a2030', '#342838', '#3e3040', '#483848', '#524050'];
    this.floorStyle = 'ring';
  }

  buildMap(map) {
    // 拳台四角立柱
    const rw = 520, rh = 400;
    const rx = (WORLD_W - rw) / 2, ry = (WORLD_H - rh) / 2;
    const posts = [
      [rx, ry], [rx + rw, ry], [rx, ry + rh], [rx + rw, ry + rh]
    ];
    for (const [x, y] of posts) {
      map.props.push({ x, y, r: 16, solid: true, kind: 'ring_post' });
    }
    // 观众席
    for (let i = 0; i < 10; i++) {
      map.props.push({ x: 140 + i * 140, y: 55, r: 14, solid: true, kind: 'seat' });
      map.props.push({ x: 140 + i * 140, y: WORLD_H - 55, r: 14, solid: true, kind: 'seat' });
    }
    for (let i = 0; i < 6; i++) {
      map.props.push({ x: 55, y: 200 + i * 140, r: 14, solid: true, kind: 'seat' });
      map.props.push({ x: WORLD_W - 55, y: 200 + i * 140, r: 14, solid: true, kind: 'seat' });
    }
    // 场外沙袋
    map.props.push({ x: 200, y: 280, r: 14, solid: true, kind: 'bag' });
    map.props.push({ x: WORLD_W - 200, y: 280, r: 14, solid: true, kind: 'bag' });
    map.props.push({ x: 200, y: WORLD_H - 280, r: 14, solid: true, kind: 'bag' });
    map.props.push({ x: WORLD_W - 200, y: WORLD_H - 280, r: 14, solid: true, kind: 'bag' });
  }

  onRoundStart(game) {
    for (const ai of game.aiControllers) {
      ai.mode = 'aggressive';
      ai.punchTimer = 40 + Math.random() * 80;
    }
  }

  onPunchHit(game, attacker, target) {
    // AI 打中玩家：不直接 KO，改为扣分+暴露（原作风格惩罚）
    if (attacker.type === 'ai' && target.type === 'player') {
      target.expose(140);
      target.penalty += 1;
      target.stun();
      // 被 AI 击中扣分（回合分，最低 0）
      game.scores[target.playerIdx] = Math.max(0, game.scores[target.playerIdx] - 1);
      game.renderer.shake = 6;
      return true;
    }
    return false;
  }

  getHint(game) {
    const penalties = game.players.map(p => `${p.name}罚${Math.floor(p.penalty || 0)}`).join(' ');
    return `小心拳击机器人！被打会暴露  ·  ${penalties}`;
  }
}


module.exports = { SushiLevel, FactoryLevel, BombsLevel, BoxingLevel };
