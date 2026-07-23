import { listLevels } from './levels/registry.js';
import { Game } from './game.js';

let gameInstance = null;
let selectedLevelId = 'plaza';

function blurActive() {
  if (document.activeElement?.blur) document.activeElement.blur();
}

function buildLevelGrid() {
  const grid = document.getElementById('levelGrid');
  grid.innerHTML = '';
  for (const lv of listLevels()) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'level-card' + (lv.id === selectedLevelId ? ' selected' : '');
    card.innerHTML = `<h3>${lv.name}</h3><p>${lv.description}</p>`;
    card.onclick = () => {
      selectedLevelId = lv.id;
      grid.querySelectorAll('.level-card').forEach(c => c.classList.remove('selected'));
      card.classList.add('selected');
      document.getElementById('selectedLevelName').textContent = lv.name;
    };
    grid.appendChild(card);
  }
}

function startLocal(count) {
  gameInstance = new Game(selectedLevelId);
  gameInstance.startLocal(count);
  blurActive();
}

window.addEventListener('keydown', (e) => {
  if (e.code === 'Escape' && gameInstance) gameInstance.returnToMenu();
});

document.getElementById('btnLocal2').onclick = () => startLocal(2);
document.getElementById('btnLocal3').onclick = () => startLocal(3);
document.getElementById('btnLocal4').onclick = () => startLocal(4);

document.getElementById('btnNetHost').onclick = () => {
  alert('联网模式请使用旧版调试页，或后续接入。当前请用本地对战体验关卡。');
};
document.getElementById('btnNetJoin').onclick = () => {
  alert('联网模式请使用旧版调试页，或后续接入。当前请用本地对战体验关卡。');
};

buildLevelGrid();
document.getElementById('selectedLevelName').textContent =
  listLevels().find(l => l.id === selectedLevelId)?.name || '草地广场';

export function getGame() { return gameInstance; }
