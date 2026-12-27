import { SoundEngine } from './audio.js';
import { FPSGame } from './js/game.js';

const socket = io();
const sound = new SoundEngine();

let currentUser = { username: '', isAdmin: false, coins: 0, level: 1 };
let authMode = 'guest';
let playersCache = [];

const $ = (id) => document.getElementById(id);

const game = new FPSGame($('game-canvas'), sound, {
  onMove: (data) => socket.emit('playerMove', data),
  onShoot: (data) => socket.emit('shoot', data),
  onHudUpdate: (name, cur, max) => {
    $('weapon-name').textContent = name;
    $('ammo-cur').textContent = cur;
    $('ammo-max').textContent = max;
  }
});

// --- AUTH TABS ---
document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    authMode = btn.dataset.tab;
    $('input-password').classList.toggle('hidden', authMode === 'guest');
    $('auth-msg').textContent = '';
  });
});

$('btn-logout').addEventListener('click', () => {
  currentUser = { username: '', isAdmin: false, coins: 0, level: 1 };
  $('user-badge').classList.add('hidden');
  $('auth-section').classList.remove('hidden');
  $('btn-open-admin').classList.add('hidden');
});

$('btn-play').addEventListener('click', async () => {
  sound.init();
  const username = $('input-username').value.trim();
  const password = $('input-password').value;

  if (authMode !== 'guest' && !currentUser.username) {
    const endpoint = authMode === 'login' ? '/api/login' : '/api/register';
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    const data = await res.json();
    if (!res.ok) { $('auth-msg').textContent = data.error || 'Lỗi xác thực'; return; }
    currentUser = data.user;
    $('auth-section').classList.add('hidden');
    $('user-badge').classList.remove('hidden');
    $('badge-name').textContent = (currentUser.isAdmin ? '👑 [ADMIN] ' : '') + currentUser.username;
    $('badge-stats').textContent = `Lv.${currentUser.level} · ${currentUser.coins}🪙`;
  } else if (!currentUser.username) {
    currentUser = { username: username || 'Guest_' + Math.floor(Math.random() * 9999), isAdmin: false };
  }

  const roomId = $('input-room').value.trim() || 'public-ffa';
  socket.emit('joinRoom', {
    roomId,
    mode: $('select-mode').value,
    mapId: $('select-map').value,
    username: currentUser.username,
    isAdmin: currentUser.isAdmin,
    isPrivate: !!$('input-room').value.trim(),
    weapon: $('select-weapon').value
  });

  $('lobby-overlay').classList.add('hidden');
  $('hud').classList.remove('hidden');
  if (currentUser.isAdmin) $('btn-open-admin').classList.remove('hidden');
  game.active = true;
  $('game-canvas').requestPointerLock();
});

// --- SOCKET EVENTS ---
socket.on('roomState', (state) => {
  game.physics = state.physics;
  game.weapons = state.weapons;
  game.loadMap(state.map);
  game.setWeapon($('select-weapon').value);
  game.remotePlayers.forEach((_, id) => game.removeRemotePlayer(id));
  playersCache = state.players;
  state.players.forEach(p => {
    if (p.id !== socket.id) game.addRemotePlayer(p);
    else { game.pos.set(p.x, p.y + 1.7, p.z); }
  });
  renderLeaderboard();
  renderAdminPlayers();
});

socket.on('playerJoined', (p) => {
  if (p.id !== socket.id) game.addRemotePlayer(p);
  playersCache.push(p);
  renderLeaderboard();
  renderAdminPlayers();
});

socket.on('playerMoved', (d) => {
  game.updateRemotePlayer(d);
});

socket.on('playerLeft', (id) => {
  game.removeRemotePlayer(id);
  playersCache = playersCache.filter(p => p.id !== id);
  renderLeaderboard();
  renderAdminPlayers();
});

socket.on('playerShot', (d) => {
  const dist = Math.hypot(d.origin.x - game.pos.x, d.origin.z - game.pos.z);
  sound.playShot(d.weapon, dist, 0);
  game.spawnTracer(d.origin, d.end, game.weapons[d.weapon]?.color || 0xff00ea);
});

socket.on('hitConfirm', (d) => {
  sound.playHitmarker(d.headshot);
  const hm = $('hitmarker');
  hm.style.borderColor = d.headshot ? '#ffdd00' : '#fff';
  hm.style.opacity = '1';
  setTimeout(() => hm.style.opacity = '0', 90);
});

socket.on('playerDamaged', (d) => {
  $('hp-fill').style.width = `${Math.max(0, d.hp)}%`;
  $('hp-text').textContent = `${Math.max(0, d.hp)} HP`;
});

socket.on('playerKilled', (d) => {
  const kf = $('kill-feed');
  const item = document.createElement('div');
  item.className = 'kf-item';
  item.innerHTML = `${d.killerAdmin ? '<span class="admin-tag">[ADMIN]</span> ' : ''}<b>${d.killerName}</b> [${d.weapon.toUpperCase()}${d.headshot ? ' HS' : ''}] <b>${d.victimName}</b>`;
  kf.prepend(item);
  setTimeout(() => item.remove(), 4500);
  game.spawnParticles(d.pos, 0xff00ea, 16);

  const kp = playersCache.find(p => p.id === d.killerId);
  if (kp) kp.kills++;
  renderLeaderboard();
});

socket.on('playerRespawned', (p) => {
  if (p.id === socket.id) {
    game.pos.set(p.x, p.y + 1.7, p.z);
    $('hp-fill').style.width = '100%';
    $('hp-text').textContent = '100 HP';
  }
});

socket.on('forceWeapon', (w) => game.setWeapon(w));
socket.on('physicsUpdated', (ph) => { game.physics = ph; });
socket.on('weaponsUpdated', (w) => { game.weapons = w; });
socket.on('powerState', ({ power, value }) => {
  if (power === 'godMode') game.godMode = value;
  if (power === 'infiniteAmmo') game.infiniteAmmo = value;
  if (power === 'flyMode') game.flyMode = value;
  const btn = document.querySelector(`.btn-power[data-power="${power}"]`);
  if (btn) btn.classList.toggle('active', value);
});

socket.on('serverBroadcast', (text) => {
  const b = $('broadcast-banner');
  b.textContent = text;
  b.classList.remove('hidden');
  setTimeout(() => b.classList.add('hidden'), 5000);
});

socket.on('chatMessage', (m) => {
  const box = $('chat-messages');
  const div = document.createElement('div');
  div.innerHTML = `${m.isAdmin ? '<span class="admin-tag">[ADMIN]</span> ' : ''}<b>${m.username}:</b> ${m.text}`;
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
});

socket.on('kicked', (reason) => {
  alert(reason);
  location.reload();
});

function renderLeaderboard() {
  const sorted = [...playersCache].sort((a, b) => (b.kills || 0) - (a.kills || 0)).slice(0, 6);
  $('lb-list').innerHTML = sorted.map(p =>
    `<div class="lb-row"><span>${p.isAdmin ? '<span class="admin-tag">[ADMIN]</span> ' : ''}${p.username}</span><b>${p.kills || 0}</b></div>`
  ).join('');
}

function renderAdminPlayers() {
  if (!currentUser.isAdmin) return;
  $('adm-player-list').innerHTML = playersCache.map(p => `
    <div class="adm-p-row">
      <span>${p.isBot ? '🤖 ' : '👤 '}${p.username} (${p.kills || 0}K)</span>
      <div>
        <button class="btn-small" onclick="window.admAction('teleportToMe',{targetId:'${p.id}'})">TP</button>
        <button class="btn-small" onclick="window.admAction('kickPlayer',{targetId:'${p.id}'})">Kick</button>
        ${!p.isBot ? `<button class="btn-danger" onclick="window.admAction('banPlayer',{targetId:'${p.id}'})">Ban</button>` : ''}
      </div>
    </div>
  `).join('');
}
window.admAction = (action, data) => socket.emit('adminAction', { action, data });

// --- CHAT, SETTINGS & ADMIN PANEL (F10) ---
document.addEventListener('keydown', (e) => {
  if (e.code === 'Enter' && game.active) {
    const ci = $('chat-input');
    if (ci.classList.contains('hidden')) {
      ci.classList.remove('hidden');
      document.exitPointerLock();
      ci.focus();
    } else {
      if (ci.value.trim()) socket.emit('chatMessage', ci.value);
      ci.value = '';
      ci.classList.add('hidden');
      $('game-canvas').requestPointerLock();
    }
  }
  if (e.code === 'KeyP' && game.active) {
    $('settings-modal').classList.toggle('hidden');
    if (!$('settings-modal').classList.contains('hidden')) document.exitPointerLock();
  }
  if (e.code === 'F10' && currentUser.isAdmin) {
    e.preventDefault();
    $('admin-modal').classList.toggle('hidden');
    if (!$('admin-modal').classList.contains('hidden')) document.exitPointerLock();
  }
});

$('btn-open-admin').addEventListener('click', () => {
  $('admin-modal').classList.remove('hidden');
  document.exitPointerLock();
});
$('btn-close-admin').addEventListener('click', () => {
  $('admin-modal').classList.add('hidden');
  $('game-canvas').requestPointerLock();
});
$('btn-resume').addEventListener('click', () => {
  $('settings-modal').classList.add('hidden');
  $('game-canvas').requestPointerLock();
});
$('btn-leave').addEventListener('click', () => location.reload());

$('set-sens').addEventListener('input', (e) => { game.sens = parseFloat(e.target.value); $('val-sens').textContent = e.target.value; });
$('set-fov').addEventListener('input', (e) => { game.baseFov = parseInt(e.target.value); $('val-fov').textContent = e.target.value; });
$('set-vol').addEventListener('input', (e) => { sound.setVolume(parseFloat(e.target.value)); $('val-vol').textContent = e.target.value; });

// Admin Panel Controls
$('btn-adm-physics').addEventListener('click', () => {
  socket.emit('adminAction', {
    action: 'updatePhysics',
    data: {
      moveSpeed: parseFloat($('adm-speed').value),
      jumpForce: parseFloat($('adm-jump').value),
      gravity: parseFloat($('adm-grav').value),
      winKills: parseInt($('adm-win').value)
    }
  });
});

document.querySelectorAll('.btn-power').forEach(btn => {
  btn.addEventListener('click', () => socket.emit('adminAction', { action: 'togglePower', data: { power: btn.dataset.power } }));
});

$('btn-adm-coins').addEventListener('click', () => socket.emit('adminAction', { action: 'giveResources', data: { coins: 10000, levels: 10 } }));

const sendWepUpdate = (global) => {
  socket.emit('adminAction', {
    action: 'updateWeapon',
    data: {
      id: $('adm-wep-select').value,
      global,
      stats: {
        damage: parseInt($('adm-wep-dmg').value),
        fireRate: parseInt($('adm-wep-rate').value),
        magSize: parseInt($('adm-wep-mag').value)
      }
    }
  });
};
$('btn-adm-wep-self').addEventListener('click', () => sendWepUpdate(false));
$('btn-adm-wep-all').addEventListener('click', () => sendWepUpdate(true));

$('btn-adm-bot-add').addEventListener('click', () => socket.emit('adminAction', { action: 'botSettings', data: { addOne: true } }));
$('btn-adm-bot-clear').addEventListener('click', () => socket.emit('adminAction', { action: 'botSettings', data: { clearAll: true } }));
$('adm-bot-diff').addEventListener('change', (e) => socket.emit('adminAction', { action: 'botSettings', data: { difficulty: e.target.value } }));

document.querySelectorAll('.btn-map').forEach(btn => {
  btn.addEventListener('click', () => socket.emit('adminAction', { action: 'changeMap', data: { mapId: btn.dataset.map } }));
});

$('btn-adm-broadcast').addEventListener('click', () => {
  const txt = $('adm-broadcast-input').value.trim();
  if (txt) {
    socket.emit('adminAction', { action: 'broadcast', data: { text: txt } });
    $('adm-broadcast-input').value = '';
  }
});