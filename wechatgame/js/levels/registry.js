const { PlazaLevel, GymLevel, PrisonLevel } = require('./plaza_gym_prison');
const { SushiLevel, FactoryLevel, BombsLevel, BoxingLevel } = require('./sushi_factory_bombs_boxing');
const LEVELS = [
  new PlazaLevel(),
  new GymLevel(),
  new PrisonLevel(),
  new SushiLevel(),
  new FactoryLevel(),
  new BombsLevel(),
  new BoxingLevel()
];

const BY_ID = {};
LEVELS.forEach(l => { BY_ID[l.id] = l; });

function listLevels() {
  return LEVELS;
}

function getLevel(id) {
  return BY_ID[id] || LEVELS[0];
}

function createLevel(id) {
  const proto = getLevel(id);
  // 每局新实例，避免状态残留
  const Ctor = proto.constructor;
  return new Ctor();
}


module.exports = { listLevels, getLevel, createLevel };
