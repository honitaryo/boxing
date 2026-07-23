import { PLAYER_BINDS } from './config.js';
import { log } from './utils.js';

export class InputManager {
  constructor() {
    this.keys = {};
    this.prevKeys = {};
    this.players = PLAYER_BINDS;

    window.addEventListener('keydown', e => {
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Enter'].includes(e.code)) {
        e.preventDefault();
      }
      this.keys[e.code] = true;
    });

    window.addEventListener('keyup', e => {
      this.keys[e.code] = false;
    });
  }

  isDown(code) { return !!this.keys[code]; }

  isPressed(code) {
    const result = !!this.keys[code] && !this.prevKeys[code];
    if (result) log('ISPRESSED: ' + code);
    return result;
  }

  update() {
    this.prevKeys = { ...this.keys };
  }

  getVector(pidx) {
    const p = this.players[pidx];
    let vx = 0, vy = 0;
    if (this.isDown(p.left)) vx -= 1;
    if (this.isDown(p.right)) vx += 1;
    if (this.isDown(p.up)) vy -= 1;
    if (this.isDown(p.down)) vy += 1;
    const len = Math.sqrt(vx * vx + vy * vy);
    if (len > 0) { vx /= len; vy /= len; }
    return { vx, vy, punch: this.isPressed(p.punch) };
  }
}
