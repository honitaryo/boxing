import { listLevels } from './levels/registry.js';
import { Game } from './game.js';
import { LanNetwork, copyText } from './network.js';

let gameInstance = null;
let selectedLevelId = 'plaza';
let lan = null;

function blurActive() {
  if (document.activeElement?.blur) document.activeElement.blur();
}

function getLan() {
  if (!lan) {
    lan = new LanNetwork({
      onStatus: (msg) => {
        const el = document.getElementById('netStatus');
        if (el) el.textContent = msg;
      },
      onConnected: (isHost, levelId) => {
        // 通道就绪后开局
        const id = levelId || selectedLevelId;
        selectedLevelId = id;
        gameInstance = new Game(id);
        gameInstance.startNetwork(isHost, lan);
        blurActive();
        document.getElementById('hostStep')?.classList.add('hidden');
        document.getElementById('guestStep')?.classList.add('hidden');
      },
      getGame: () => gameInstance
    });
  }
  return lan;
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
  if (lan) lan.cleanup();
  gameInstance = new Game(selectedLevelId);
  gameInstance.startLocal(count);
  blurActive();
}

function showLanPanel(which) {
  document.getElementById('lanSetup').classList.add('hidden');
  document.getElementById('hostStep').classList.toggle('hidden', which !== 'host');
  document.getElementById('guestStep').classList.toggle('hidden', which !== 'guest');
}

function backToLanSetup() {
  document.getElementById('hostStep').classList.add('hidden');
  document.getElementById('guestStep').classList.add('hidden');
  document.getElementById('lanSetup').classList.remove('hidden');
  if (lan) {
    lan.cleanup();
    lan = null;
  }
}

window.addEventListener('keydown', (e) => {
  if (e.code === 'Escape' && gameInstance) gameInstance.returnToMenu();
});

document.getElementById('btnLocal2').onclick = () => startLocal(2);
document.getElementById('btnLocal3').onclick = () => startLocal(3);
document.getElementById('btnLocal4').onclick = () => startLocal(4);

document.getElementById('btnNetHost').onclick = () => {
  showLanPanel('host');
  document.getElementById('hostOffer').value = '';
  document.getElementById('hostAnswer').value = '';
  document.getElementById('netStatus').textContent = `准备创建房间 · 关卡: ${selectedLevelId}`;
};

document.getElementById('btnNetJoin').onclick = () => {
  showLanPanel('guest');
  document.getElementById('guestOffer').value = '';
  document.getElementById('guestAnswer').value = '';
  document.getElementById('netStatus').textContent = '准备加入房间';
};

document.getElementById('btnHostBack').onclick = backToLanSetup;
document.getElementById('btnGuestBack').onclick = backToLanSetup;

document.getElementById('btnCreateOffer').onclick = async () => {
  try {
    const offer = await getLan().createHostOffer(selectedLevelId);
    document.getElementById('hostOffer').value = offer;
  } catch (e) {
    alert('生成 Offer 失败: ' + e.message);
  }
};

document.getElementById('btnCopyOffer').onclick = async () => {
  const t = document.getElementById('hostOffer').value;
  if (!t) return alert('请先生成 Offer');
  await copyText(t);
  const btn = document.getElementById('btnCopyOffer');
  btn.textContent = '已复制!';
  setTimeout(() => { btn.textContent = '复制 Offer'; }, 1000);
};

document.getElementById('btnAcceptAnswer').onclick = async () => {
  const raw = document.getElementById('hostAnswer').value.trim();
  if (!raw) return alert('请粘贴 Answer');
  try {
    await getLan().acceptGuestAnswer(raw);
  } catch (e) {
    alert('Accept 失败: ' + e.message);
  }
};

document.getElementById('btnCreateAnswer').onclick = async () => {
  const raw = document.getElementById('guestOffer').value.trim();
  if (!raw) return alert('请粘贴 Offer');
  try {
    const answer = await getLan().createGuestAnswer(raw);
    document.getElementById('guestAnswer').value = answer;
    const lv = listLevels().find(l => l.id === getLan().levelId);
    if (lv) {
      selectedLevelId = lv.id;
      document.getElementById('selectedLevelName').textContent = lv.name;
    }
  } catch (e) {
    alert('生成 Answer 失败: ' + e.message);
  }
};

document.getElementById('btnCopyAnswer').onclick = async () => {
  const t = document.getElementById('guestAnswer').value;
  if (!t) return alert('请先生成 Answer');
  await copyText(t);
  const btn = document.getElementById('btnCopyAnswer');
  btn.textContent = '已复制!';
  setTimeout(() => { btn.textContent = '复制 Answer'; }, 1000);
};

buildLevelGrid();
document.getElementById('selectedLevelName').textContent =
  listLevels().find(l => l.id === selectedLevelId)?.name || '草地广场';

export function getGame() { return gameInstance; }
