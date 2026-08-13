import { PUNCH_COOLDOWN, STUN_DURATION, WORLD_W, WORLD_H } from './config.js';
import { log } from './utils.js';

export class Entity {
  constructor(x, y, type) {
    this.x = x;
    this.y = y;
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
    this.fx = [];
  }

  update() {
    if (this.exposedTimer > 0) this.exposedTimer--;

    if (this.state === 'ko') {
      // NPC 倒地后本回合不再起身行动
      if (this.type === 'ai') return;
      this.koTimer--;
      if (this.koTimer <= 0) this.respawn();
      return;
    }

    if (this.state === 'stun') {
      this.stunTimer--;
      this.vx *= 0.9;
      this.vy *= 0.9;
      if (this.stunTimer <= 0) this.state = 'idle';
    }

    if (this.state === 'punch') {
      this.stateTimer--;
      if (this.stateTimer <= 0) this.state = 'idle';
    }

    if (this.punchCooldown > 0) this.punchCooldown--;

    if (this.state !== 'punch' && this.state !== 'stun') {
      this.x += this.vx;
      this.y += this.vy;
      this.x = Math.max(20, Math.min(WORLD_W - 20, this.x));
      this.y = Math.max(20, Math.min(WORLD_H - 20, this.y));

      if (Math.abs(this.vx) > 0.1 || Math.abs(this.vy) > 0.1) {
        this.facing = this.vx >= 0 ? 1 : -1;
        this.animTimer++;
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

  stun() {
    this.state = 'stun';
    this.stunTimer = STUN_DURATION;
    this.vx = (Math.random() - 0.5) * 4;
    this.vy = (Math.random() - 0.5) * 4;
  }

  knockout() {
    this.state = 'ko';
    this.koTimer = 120;
    this.vx = (Math.random() - 0.5) * 6;
    this.vy = (Math.random() - 0.5) * 6;
    this.fx.length = 0;
  }

  expose(frames = 90) {
    this.exposedTimer = Math.max(this.exposedTimer, frames);
  }

  get isExposed() {
    return this.exposedTimer > 0;
  }

  respawn() {
    this.x = 100 + Math.random() * 1400;
    this.y = 100 + Math.random() * 1000;
    this.state = 'idle';
    this.vx = 0;
    this.vy = 0;
    this.stunTimer = 60;
    this.state = 'stun';
    this.fx.length = 0;
  }

  getPunchPos() {
    return { x: this.x + this.facing * 30, y: this.y + 4 };
  }
}
