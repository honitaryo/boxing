const { AI_SPEED, PLAYER_SPEED, PUNCH_RANGE, WORLD_W, WORLD_H } = require('./config');
class AIController {
  constructor(entity, options = {}) {
    this.entity = entity;
    this.changeDirTimer = Math.random() * 120;
    this.targetVx = 0;
    this.targetVy = 0;
    this.pauseTimer = 0;
    this.personality = Math.random();
    this.punchTimer = 120 + Math.random() * 240;
    this.mode = options.mode || 'normal'; // normal | erratic | aggressive | follow
    this.followCmd = null; // { vx, vy, punch, stop }
    this.avoidPoints = []; // [{x,y,r}]
  }

  setCommand(cmd) {
    this.followCmd = cmd;
  }

  setAvoid(points) {
    this.avoidPoints = points || [];
  }

  update(players, dt = 1) {
    const e = this.entity;
    if (e.state === 'ko' || e.state === 'stun' || e.state === 'punch') return false;

    this.changeDirTimer -= dt;
    this.punchTimer -= dt;

    if (this.mode === 'follow' && this.followCmd) {
      return this.updateFollow();
    }

    if (this.mode === 'erratic') {
      return this.updateErratic(players);
    }

    return this.updateNormal(players, dt);
  }

  updateFollow() {
    const e = this.entity;
    const cmd = this.followCmd;
    if (cmd.stop) {
      e.vx *= 0.8;
      e.vy *= 0.8;
    } else {
      // 跟指令移动时与玩家满速一致
      e.vx += (cmd.vx * PLAYER_SPEED - e.vx) * 0.2;
      e.vy += (cmd.vy * PLAYER_SPEED - e.vy) * 0.2;
    }
    if (Math.abs(e.vx) > 0.15) e.facing = e.vx >= 0 ? 1 : -1;
    if (cmd.punch && this.punchTimer <= 0) {
      this.punchTimer = 40;
      return e.punch();
    }
    return false;
  }

  updateErratic(players) {
    const e = this.entity;
    if (this.changeDirTimer <= 0) {
      this.changeDirTimer = 8 + Math.random() * 18;
      const angle = Math.random() * Math.PI * 2;
      const speed = AI_SPEED * (1.4 + Math.random() * 1.8);
      this.targetVx = Math.cos(angle) * speed;
      this.targetVy = Math.sin(angle) * speed;
    }
    e.vx += (this.targetVx - e.vx) * 0.25;
    e.vy += (this.targetVy - e.vy) * 0.25;
    this.clampBounds(e);
    this.applyAvoid(e);
    if (Math.abs(e.vx) > 0.15) e.facing = e.vx >= 0 ? 1 : -1;
    return this.maybePunch(players, 0.04, 0.005);
  }

  updateNormal(players, dt = 1) {
    const e = this.entity;
    const aggressive = this.mode === 'aggressive';

    if (this.pauseTimer > 0) {
      this.pauseTimer -= dt;
      e.vx *= 0.85;
      e.vy *= 0.85;
    } else {
      if (this.changeDirTimer <= 0) {
        this.changeDirTimer = (aggressive ? 30 : 60) + Math.random() * (aggressive ? 60 : 180);
        const angle = Math.random() * Math.PI * 2;
        const speed = AI_SPEED * (0.7 + Math.random() * (aggressive ? 1.2 : 0.6));
        this.targetVx = Math.cos(angle) * speed;
        this.targetVy = Math.sin(angle) * speed;
        if (!aggressive && Math.random() < 0.25) this.pauseTimer = 20 + Math.random() * 60;
      }
      e.vx += (this.targetVx - e.vx) * 0.05;
      e.vy += (this.targetVy - e.vy) * 0.05;
    }

    this.clampBounds(e);
    this.applyAvoid(e);

    if (Math.abs(e.vx) > 0.15) e.facing = e.vx >= 0 ? 1 : -1;

    if (aggressive) {
      return this.maybePunch(players, 0.35, 0.06);
    }
    return this.maybePunch(players, 0.08 + this.personality * 0.12, 0.02);
  }

  maybePunch(players, inChance, outChance) {
    const e = this.entity;
    let nearest = null;
    let nearestDist = Infinity;
    for (const p of players) {
      if (p.state === 'ko') continue;
      const d = Math.hypot(p.x - e.x, p.y - e.y);
      if (d < nearestDist) {
        nearestDist = d;
        nearest = p;
      }
    }
    const inRange = nearest && nearestDist < PUNCH_RANGE + 28;
    const shouldTry = this.punchTimer <= 0 && (
      (inRange && Math.random() < inChance) ||
      (!inRange && Math.random() < outChance)
    );
    if (shouldTry) {
      this.punchTimer = this.mode === 'aggressive'
        ? 50 + Math.random() * 80
        : 150 + Math.random() * 220;
      if (nearest && nearestDist < 140) e.facing = nearest.x >= e.x ? 1 : -1;
      return e.punch();
    }
    if (this.punchTimer <= 0) this.punchTimer = 60 + Math.random() * 90;
    return false;
  }

  applyAvoid(e) {
    for (const a of this.avoidPoints) {
      const d = Math.hypot(e.x - a.x, e.y - a.y);
      if (d < a.r && d > 0.1) {
        e.vx += ((e.x - a.x) / d) * 1.8;
        e.vy += ((e.y - a.y) / d) * 1.8;
      }
    }
  }

  clampBounds(e) {
    if (e.x < 60) e.vx += 0.3;
    if (e.x > WORLD_W - 60) e.vx -= 0.3;
    if (e.y < 60) e.vy += 0.3;
    if (e.y > WORLD_H - 60) e.vy -= 0.3;
  }
}


module.exports = { AIController };
