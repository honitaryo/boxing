import { PlazaLevel, GymLevel, PrisonLevel } from './plaza_gym_prison.js';
import { SushiLevel, FactoryLevel, BombsLevel, BoxingLevel } from './sushi_factory_bombs_boxing.js';

const LEVELS = [
  new PlazaLevel(),
  new GymLevel(),
  new PrisonLevel(),
  new SushiLevel(),
  new FactoryLevel(),
  new BombsLevel(),
  new BoxingLevel()
];

const BY_ID = Object.fromEntries(LEVELS.map(l => [l.id, l]));

export function listLevels() {
  return LEVELS;
}

export function getLevel(id) {
  return BY_ID[id] || LEVELS[0];
}

export function createLevel(id) {
  const proto = getLevel(id);
  // 每局新实例，避免状态残留
  const Ctor = proto.constructor;
  return new Ctor();
}
