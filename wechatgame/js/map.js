const { WORLD_W, WORLD_H } = require('./config');
class GameMap {
  constructor(level = null) {
    this.trees = [];
    this.rocks = [];
    this.flowers = [];
    this.props = [];
    this.level = level;
    this.generate();
  }

  generate() {
    this.trees = [];
    this.rocks = [];
    this.flowers = [];
    this.props = [];

    const cfg = this.level?.mapConfig || {};
    const treeCount = cfg.trees ?? 18;
    const rockCount = cfg.rocks ?? 10;
    const flowerCount = cfg.flowers ?? 40;

    for (let i = 0; i < treeCount; i++) {
      this.trees.push({
        x: 80 + Math.random() * (WORLD_W - 160),
        y: 80 + Math.random() * (WORLD_H - 160),
        r: 25 + Math.random() * 20,
        h: 50 + Math.random() * 40
      });
    }
    this.trees.sort((a, b) => a.y - b.y);

    for (let i = 0; i < rockCount; i++) {
      this.rocks.push({
        x: 60 + Math.random() * (WORLD_W - 120),
        y: 60 + Math.random() * (WORLD_H - 120),
        r: 12 + Math.random() * 15
      });
    }

    for (let i = 0; i < flowerCount; i++) {
      this.flowers.push({
        x: Math.random() * WORLD_W,
        y: Math.random() * WORLD_H,
        color: ['#ff6b9d', '#c44569', '#f8b500', '#fff'][Math.floor(Math.random() * 4)],
        size: 2 + Math.random() * 3
      });
    }

    if (this.level?.buildMap) this.level.buildMap(this);
  }

  checkCollision(x, y, radius) {
    for (const t of this.trees) {
      const dx = x - t.x, dy = y - t.y;
      if (dx * dx + dy * dy < (t.r + radius) ** 2) return true;
    }
    for (const r of this.rocks) {
      const dx = x - r.x, dy = y - r.y;
      if (dx * dx + dy * dy < (r.r + radius) ** 2) return true;
    }
    for (const p of this.props) {
      if (!p.solid) continue;
      const dx = x - p.x, dy = y - p.y;
      const rr = (p.r || 16) + radius;
      if (dx * dx + dy * dy < rr * rr) return true;
    }
    return false;
  }

  resolveCollision(entity, radius) {
    const push = (ox, oy, rr) => {
      const dx = entity.x - ox, dy = entity.y - oy;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const minDist = rr + radius;
      if (dist < minDist && dist > 0) {
        entity.x = ox + (dx / dist) * minDist;
        entity.y = oy + (dy / dist) * minDist;
      }
    };
    for (const t of this.trees) push(t.x, t.y, t.r);
    for (const r of this.rocks) push(r.x, r.y, r.r);
    for (const p of this.props) {
      if (p.solid) push(p.x, p.y, p.r || 16);
    }
  }
}


module.exports = { GameMap };
