const { PUNCH_COOLDOWN, STUN_DURATION, WORLD_W, WORLD_H } = require('./config');
const { log } = require('./utils');
class Entity {
  constructor(x, y, type) {
    this.x = x;
    this.y = y;
    this.prevX = x;
    this.prevY = y;
    this.drawX = x;
    this.drawY = y;
    this.type = type;
    this.vx = 0;
    this.vy = 0;
    this.facing = 1;
    this.animFrame = 0;
    this.animTimer = 0;
    this.state = 'idle';
    this.stateTimer = 0;
    this.punchCooldown = 0;
    this.stunTimer = 0;
    this.koTimer = 0;
    this.id = Math.random().toString(36).slice(2);
    this.exposedTimer = 0;
    this.penalty = 0;
    this.meta = {};
  }

  /** 逻辑帧推进前快照，供渲染插值 */
  savePrev() {
    this.prevX = this.x;
    this.prevY = this.y;
  }

  /** alpha∈[0,1]，在逻辑帧之间平滑显示位置 */
  syncDraw(alpha) {
    const a = alpha < 0 ? 0 : (alpha > 1 ? 1 : alpha);
    this.drawX = this.prevX + (this.x - this.prevX) * a;
    this.drawY = this.prevY + (this.y - this.prevY) * a;
  }

  /**
   * @param {number} dt 相对「单人一帧」的时间倍率；联机约 2（33ms vs 16.7ms）
   */
  update(dt = 1) {
    if (this.exposedTimer > 0) this.exposedTimer = Math.max(0, this.exposedTimer - dt);

    if (this.state === 'ko') {
      if (this.type === 'ai') return;
      this.koTimer -= dt;
      if (this.koTimer <= 0) this.respawn();
      return;
    }

    if (this.state === 'stun') {
      this.stunTimer -= dt;
      this.vx *= Math.pow(0.9, dt);
      this.vy *= Math.pow(0.9, dt);
      if (this.stunTimer <= 0) this.state = 'idle';
    }

    if (this.state === 'punch') {
      this.stateTimer -= dt;
      if (this.stateTimer <= 0) this.state = 'idle';
    }

    if (this.punchCooldown > 0) this.punchCooldown = Math.max(0, this.punchCooldown - dt);

    if (this.state !== 'punch' && this.state !== 'stun') {
      this.x += this.vx * dt;
      this.y += this.vy * dt;
      this.x = Math.max(20, Math.min(WORLD_W - 20, this.x));
      this.y = Math.max(20, Math.min(WORLD_H - 20, this.y));

      if (Math.abs(this.vx) > 0.1 || Math.abs(this.vy) > 0.1) {
        this.facing = this.vx >= 0 ? 1 : -1;
        this.animTimer += dt;
        if (this.animTimer > 8) {
          this.animFrame = (this.animFrame + 1) % 4;
          this.animTimer = 0;
        }
        this.state = 'walk';
      } else {
        this.animFrame = 0;
        if (this.state !== 'punch') this.state = 'idle';
      }
    }
  }

  punch() {
    if (this.punchCooldown > 0) return false;
    if (this.state === 'stun' || this.state === 'ko') return false;
    this.state = 'punch';
    this.stateTimer = 12;
    this.punchCooldown = PUNCH_COOLDOWN;
    log('PUNCH EXECUTED');
    return true;
  }

  stun(rnd) {
    const r = typeof rnd === 'function' ? rnd : Math.random;
    this.state = 'stun';
    this.stunTimer = STUN_DURATION;
    this.vx = (r() - 0.5) * 4;
    this.vy = (r() - 0.5) * 4;
  }

  knockout(rnd) {
    const r = typeof rnd === 'function' ? rnd : Math.random;
    this.state = 'ko';
    this.koTimer = 120;
    this.vx = (r() - 0.5) * 6;
    this.vy = (r() - 0.5) * 6;
  }

  expose(frames = 90) {
    this.exposedTimer = Math.max(this.exposedTimer, frames);
  }

  get isExposed() {
    return this.exposedTimer > 0;
  }

  respawn(rnd) {
    const r = typeof rnd === 'function' ? rnd : Math.random;
    this.x = 100 + r() * 1400;
    this.y = 100 + r() * 1000;
    this.prevX = this.x;
    this.prevY = this.y;
    this.drawX = this.x;
    this.drawY = this.y;
    this.state = 'idle';
    this.vx = 0;
    this.vy = 0;
    this.stunTimer = 60;
    this.state = 'stun';
  }

  getPunchPos(out) {
    if (!out) {
      if (!this._punchPos) this._punchPos = { x: 0, y: 0 };
      out = this._punchPos;
    }
    out.x = this.x + this.facing * 30;
    out.y = this.y + 4;
    return out;
  }
}


module.exports = { Entity };
