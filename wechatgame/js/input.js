/**
 * 触控输入：左摇杆移动 + 右下出拳（按屏幕比例布局）
 */
const { PLAYER_BINDS } = require('./config');

class InputManager {
  constructor(layout) {
    this.players = PLAYER_BINDS;
    this.layout = layout;
    this.stick = { active: false, id: null, dx: 0, dy: 0 };
    this.punchHeld = false;
    this._punchEdge = false;
    this._punchSendHold = 0;
    this.enabled = false;
    this.touchUI = {};
    this.updateLayout(layout);
    this._bind();
  }

  updateLayout(layout) {
    this.layout = layout;
    const w = layout.screenW;
    const h = layout.screenH;
    const base = Math.min(w, h);
    this.touchUI = {
      stickX: w * 0.11,
      stickY: h * 0.84,
      stickR: Math.max(58, base * 0.11),
      punchX: w * 0.89,
      punchY: h * 0.84,
      punchR: Math.max(46, base * 0.085)
    };
  }

  _bind() {
    if (typeof wx === 'undefined') return;
    wx.onTouchStart((e) => this._onTouchStart(e));
    wx.onTouchMove((e) => this._onTouchMove(e));
    wx.onTouchEnd((e) => this._onTouchEnd(e));
    wx.onTouchCancel((e) => this._onTouchEnd(e));
  }

  _touches(e) {
    return e.touches || e.changedTouches || [];
  }

  _logicTouch(t) {
    const x = t.clientX != null ? t.clientX : t.x;
    const y = t.clientY != null ? t.clientY : t.y;
    return this.layout.toLogic(x, y);
  }

  _onTouchStart(e) {
    if (!this.enabled) return;
    const w = this.layout.screenW;
    for (const t of this._touches(e)) {
      const p = this._logicTouch(t);
      const id = t.identifier != null ? t.identifier : 0;
      const ui = this.touchUI;

      if (Math.hypot(p.x - ui.punchX, p.y - ui.punchY) <= ui.punchR + 14) {
        this.punchHeld = true;
        this._punchEdge = true;
        continue;
      }

      if (!this.stick.active && (Math.hypot(p.x - ui.stickX, p.y - ui.stickY) <= ui.stickR + 50 || p.x < w * 0.42)) {
        this.stick.active = true;
        this.stick.id = id;
        this._updateStick(p.x, p.y);
      }
    }
  }

  _onTouchMove(e) {
    if (!this.enabled) return;
    for (const t of this._touches(e)) {
      const id = t.identifier != null ? t.identifier : 0;
      if (!this.stick.active || id !== this.stick.id) continue;
      const p = this._logicTouch(t);
      this._updateStick(p.x, p.y);
    }
  }

  _onTouchEnd(e) {
    if (!this.enabled) return;
    const changed = e.changedTouches || [];
    for (const t of changed) {
      const id = t.identifier != null ? t.identifier : 0;
      if (this.stick.active && id === this.stick.id) {
        this.stick.active = false;
        this.stick.id = null;
        this.stick.dx = 0;
        this.stick.dy = 0;
      }
    }
    if (!e.touches || e.touches.length === 0) {
      this.stick.active = false;
      this.stick.dx = 0;
      this.stick.dy = 0;
      this.punchHeld = false;
    }
  }

  _updateStick(x, y) {
    const ui = this.touchUI;
    let dx = x - ui.stickX;
    let dy = y - ui.stickY;
    const len = Math.hypot(dx, dy) || 1;
    const max = ui.stickR - 8;
    if (len > max) {
      dx = (dx / len) * max;
      dy = (dy / len) * max;
    }
    this.stick.dx = dx;
    this.stick.dy = dy;
  }

  update() {}

  /** 只读摇杆，不消耗出拳边沿（供 Guest 本地预测） */
  peekVector(pidx) {
    if (pidx !== 0) return { vx: 0, vy: 0, punch: false };
    const ui = this.touchUI;
    const max = ui.stickR - 8;
    let vx = this.stick.dx / max;
    let vy = this.stick.dy / max;
    const len = Math.hypot(vx, vy);
    if (len > 1) { vx /= len; vy /= len; }
    if (len < 0.15) { vx = 0; vy = 0; }
    return { vx, vy, punch: this.punchHeld };
  }

  /** 本地出拳边沿（仅消费一次，供画面反馈） */
  consumePunchEdge() {
    if (!this._punchEdge) return false;
    this._punchEdge = false;
    // 联网时多报几拍，避免云函数间隔丢拳
    this._punchSendHold = 10;
    return true;
  }

  /** 联网上报：仅读取当前输入，不消费边沿/保持状态 */
  getNetworkInput() {
    const v = this.peekVector(0);
    let punch = false;
    if (this._punchSendHold > 0) {
      punch = true;
    } else if (this._punchEdge) {
      punch = true;
    }
    return { vx: v.vx, vy: v.vy, punch };
  }

  /** 当且仅当上传实际发生时，才消费出拳边沿/保持计数 */
  commitNetworkInput() {
    if (this._punchEdge) {
      this._punchEdge = false;
      this._punchSendHold = 3;
    }
    if (this._punchSendHold > 0) {
      this._punchSendHold--;
    }
  }

  getVector(pidx) {
    if (pidx !== 0) return { vx: 0, vy: 0, punch: false };
    const v = this.peekVector(0);
    const punch = this._punchEdge;
    if (punch) {
      this._punchEdge = false;
      this._punchSendHold = 0;
    }
    return { vx: v.vx, vy: v.vy, punch };
  }

  drawControls(ctx) {
    const ui = this.touchUI;
    const knobR = Math.max(26, ui.stickR * 0.42);
    ctx.beginPath();
    ctx.arc(ui.stickX, ui.stickY, ui.stickR, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 2;
    ctx.stroke();

    const kx = ui.stickX + this.stick.dx;
    const ky = ui.stickY + this.stick.dy;
    ctx.beginPath();
    ctx.arc(kx, ky, knobR, 0, Math.PI * 2);
    ctx.fillStyle = this.stick.active ? 'rgba(233,69,96,0.7)' : 'rgba(255,255,255,0.35)';
    ctx.fill();

    ctx.beginPath();
    ctx.arc(ui.punchX, ui.punchY, ui.punchR, 0, Math.PI * 2);
    ctx.fillStyle = this.punchHeld ? 'rgba(233,69,96,0.85)' : 'rgba(233,69,96,0.45)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.5)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.font = `bold ${Math.round(ui.punchR * 0.38)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('拳', ui.punchX, ui.punchY);
  }
}

module.exports = { InputManager };
