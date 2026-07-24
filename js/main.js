import { listLevels } from './levels/registry.js';
import { Game } from './game.js';
import { LanNetwork, copyText } from './network.js';

let gameInstance = null;
let selectedLevelId = 'plaza';
let lan = null;
let hostAcceptBusy = false;

function blurActive() {
  if (document.activeElement?.blur) document.activeElement.blur();
}

function setTip(id, text, ok = false) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('ok', ok);
}

function getLan() {
  if (!lan) {
    lan = new LanNetwork({
      onStatus: (msg) => {
        const el = document.getElementById('netStatus');
        if (el) el.textContent = msg;
      },
      onConnected: (isHost, levelId) => {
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
  hostAcceptBusy = false;
  if (lan) {
    lan.cleanup();
    lan = null;
  }
}

async function acceptHostReply(raw) {
  const text = (raw || '').trim();
  if (!text || text.length < 20) return;
  if (hostAcceptBusy) return;
  hostAcceptBusy = true;
  setTip('hostInviteTip', '正在连接…');
  try {
    await getLan().acceptGuestAnswer(text);
    setTip('hostInviteTip', '回执已接收，等待通道打开…', true);
  } catch (e) {
    hostAcceptBusy = false;
    setTip('hostInviteTip', '连接失败：' + e.message);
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
  hostAcceptBusy = false;
  setTip('hostInviteTip', '先选好关卡，再点「创建并复制邀请码」');
  document.getElementById('netStatus').textContent = `准备创建房间 · 关卡: ${selectedLevelId}`;
};

document.getElementById('btnNetJoin').onclick = () => {
  showLanPanel('guest');
  document.getElementById('guestOffer').value = '';
  document.getElementById('guestAnswer').value = '';
  setTip('guestReplyTip', '粘贴邀请码后点「加入并复制回执码」');
  document.getElementById('netStatus').textContent = '准备加入房间';
};

document.getElementById('btnHostBack').onclick = backToLanSetup;
document.getElementById('btnGuestBack').onclick = backToLanSetup;

document.getElementById('btnCreateOffer').onclick = async () => {
  const btn = document.getElementById('btnCreateOffer');
  btn.disabled = true;
  btn.textContent = '生成中…';
  hostAcceptBusy = false;
  try {
    const offer = await getLan().createHostOffer(selectedLevelId);
    document.getElementById('hostOffer').value = offer;
    await copyText(offer);
    setTip('hostInviteTip', '✓ 邀请码已复制，发给好友吧', true);
    btn.textContent = '① 已复制 · 再点可重新生成';
  } catch (e) {
    setTip('hostInviteTip', '生成失败：' + e.message);
    btn.textContent = '① 创建并复制邀请码';
  } finally {
    btn.disabled = false;
  }
};

document.getElementById('btnAcceptAnswer').onclick = async () => {
  hostAcceptBusy = false;
  await acceptHostReply(document.getElementById('hostAnswer').value);
};

// 粘贴回执码后自动连接
document.getElementById('hostAnswer').addEventListener('paste', () => {
  setTimeout(() => acceptHostReply(document.getElementById('hostAnswer').value), 0);
});
document.getElementById('hostAnswer').addEventListener('input', () => {
  const v = document.getElementById('hostAnswer').value.trim();
  if (v.startsWith('U1.') || v.startsWith('U0.') || v.startsWith('{')) {
    acceptHostReply(v);
  }
});

document.getElementById('btnCreateAnswer').onclick = async () => {
  const raw = document.getElementById('guestOffer').value.trim();
  if (!raw) {
    setTip('guestReplyTip', '请先粘贴房主的邀请码');
    return;
  }
  const btn = document.getElementById('btnCreateAnswer');
  btn.disabled = true;
  btn.textContent = '加入中…';
  try {
    const answer = await getLan().createGuestAnswer(raw);
    document.getElementById('guestAnswer').value = answer;
    await copyText(answer);
    const lv = listLevels().find(l => l.id === getLan().levelId);
    if (lv) {
      selectedLevelId = lv.id;
      document.getElementById('selectedLevelName').textContent = lv.name;
    }
    setTip('guestReplyTip', '✓ 回执码已复制，发给房主后等待开战', true);
    btn.textContent = '② 已复制回执 · 等待房主连接';
  } catch (e) {
    setTip('guestReplyTip', '加入失败：' + e.message);
    btn.textContent = '② 加入并复制回执码';
  } finally {
    btn.disabled = false;
  }
};

buildLevelGrid();
document.getElementById('selectedLevelName').textContent =
  listLevels().find(l => l.id === selectedLevelId)?.name || '草地广场';

export function getGame() { return gameInstance; }
