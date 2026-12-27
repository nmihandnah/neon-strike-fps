const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DEFAULT_PHYSICS, WEAPONS, GUN_GAME_ORDER, MAPS, BOT_NAMES } = require('./config');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(express.json());
app.use(express.static(path.join(__dirname, '../public')));

const PORT = process.env.PORT || 3000;
const SUPER_ADMIN_USER = 'nmihandnah-Anh_17122012';

// --- DATABASE (JSON tự động tạo nếu chưa có) ---
const DATA_DIR = path.join(__dirname, '../data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

function initDB() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) {
    const initialData = {
      users: {},
      banned: [],
      physics: { ...DEFAULT_PHYSICS },
      weapons: JSON.parse(JSON.stringify(WEAPONS))
    };
    fs.writeFileSync(DB_FILE, JSON.stringify(initialData, null, 2));
  }
  return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
}

let db = initDB();
function saveDB() {
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
  } catch (e) {
    console.error('Save DB error:', e.message);
  }
}

function hashPassword(pwd) {
  return crypto.createHash('sha256').update(String(pwd)).digest('hex');
}

// --- TRẠNG THÁI GAME ---
const rooms = {};

function createRoom(roomId, mode = 'ffa', mapId = 'cyber_arena', isPrivate = false) {
  if (rooms[roomId]) return rooms[roomId];
  rooms[roomId] = {
    id: roomId,
    mode, // 'ffa' | 'tdm' | 'gungame'
    mapId: MAPS[mapId] ? mapId : 'cyber_arena',
    isPrivate,
    players: {},
    botsEnabled: true,
    targetBots: isPrivate ? 0 : 6,
    botDifficulty: 'medium', // 'easy' | 'medium' | 'nightmare' | 'dummy'
    matchTime: db.physics.matchDuration,
    scores: { red: 0, blue: 0 },
    physics: { ...db.physics },
    weapons: JSON.parse(JSON.stringify(db.weapons))
  };
  return rooms[roomId];
}

// Phòng mặc định
createRoom('public-ffa', 'ffa', 'cyber_arena', false);

function getRandomSpawn(room) {
  const map = MAPS[room.mapId] || MAPS.cyber_arena;
  const sp = map.spawns[Math.floor(Math.random() * map.spawns.length)];
  return { x: sp.x + (Math.random() - 0.5) * 4, y: sp.y, z: sp.z + (Math.random() - 0.5) * 4 };
}

// --- RAYCAST AABB CHO BOT (KHÔNG BẮN XUYÊN TƯỜNG) ---
function rayIntersectsAABB(origin, dir, maxDist, block) {
  const minX = block.x - block.w / 2, maxX = block.x + block.w / 2;
  const minY = block.y - block.h / 2, maxY = block.y + block.h / 2;
  const minZ = block.z - block.d / 2, maxZ = block.z + block.d / 2;

  let tmin = -Infinity, tmax = Infinity;
  const axes = [
    [origin.x, dir.x, minX, maxX],
    [origin.y, dir.y, minY, maxY],
    [origin.z, dir.z, minZ, maxZ]
  ];
  for (const [o, d, mn, mx] of axes) {
    if (Math.abs(d) < 1e-6) {
      if (o < mn || o > mx) return false;
    } else {
      let t1 = (mn - o) / d;
      let t2 = (mx - o) / d;
      if (t1 > t2) [t1, t2] = [t2, t1];
      tmin = Math.max(tmin, t1);
      tmax = Math.min(tmax, t2);
      if (tmin > tmax) return false;
    }
  }
  return tmin >= 0 && tmin <= maxDist;
}

function hasLineOfSight(room, from, to) {
  const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
  const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (dist < 0.1) return true;
  const dir = { x: dx / dist, y: dy / dist, z: dz / dist };
  const map = MAPS[room.mapId] || MAPS.cyber_arena;
  for (const b of map.blocks) {
    if (rayIntersectsAABB(from, dir, dist - 0.5, b)) return false;
  }
  return true;
}

// --- HỆ THỐNG BOT AI ---
let botCounter = 0;

function spawnBot(room) {
  botCounter++;
  const id = `bot_${botCounter}`;
  const sp = getRandomSpawn(room);
  const name = BOT_NAMES[Math.floor(Math.random() * BOT_NAMES.length)] + '_' + Math.floor(Math.random() * 99);
  const team = room.mode === 'tdm' ? (Math.random() > 0.5 ? 'red' : 'blue') : 'none';
  const bot = {
    id,
    isBot: true,
    username: name,
    isAdmin: false,
    team,
    x: sp.x, y: sp.y, z: sp.z,
    yaw: Math.random() * Math.PI * 2,
    pitch: 0,
    hp: 100, maxHp: 100,
    weapon: 'ar',
    kills: 0, deaths: 0,
    coins: 0, level: 1,
    alive: true,
    godMode: false, infiniteAmmo: true, flyMode: false, invisible: false,
    // Trạng thái AI
    aiState: 'patrol',
    patrolTarget: getRandomSpawn(room),
    lastShot: 0,
    strafeDir: Math.random() > 0.5 ? 1 : -1,
    nextStrafeSwitch: Date.now() + 1500
  };
  room.players[id] = bot;
  io.to(room.id).emit('playerJoined', sanitizePlayer(bot));
}

function balanceBots(room) {
  if (!room.botsEnabled) return;
  const players = Object.values(room.players);
  const humans = players.filter(p => !p.isBot).length;
  const bots = players.filter(p => p.isBot);
  const desiredBots = Math.max(0, room.targetBots - humans);

  if (bots.length < desiredBots) {
    for (let i = 0; i < desiredBots - bots.length; i++) spawnBot(room);
  } else if (bots.length > desiredBots) {
    for (let i = 0; i < bots.length - desiredBots; i++) {
      const b = bots[i];
      delete room.players[b.id];
      io.to(room.id).emit('playerLeft', b.id);
    }
  }
}

function sanitizePlayer(p) {
  return {
    id: p.id, isBot: p.isBot, username: p.username, isAdmin: p.isAdmin,
    team: p.team, x: p.x, y: p.y, z: p.z, yaw: p.yaw, pitch: p.pitch,
    hp: p.hp, maxHp: p.maxHp, weapon: p.weapon, kills: p.kills, deaths: p.deaths,
    alive: p.alive, invisible: p.invisible, godMode: p.godMode, flyMode: p.flyMode,
    infiniteAmmo: p.infiniteAmmo, coins: p.coins, level: p.level
  };
}

// --- API ĐĂNG KÝ / ĐĂNG NHẬP ---
app.post('/api/register', (req, res) => {
  const { username, password } = req.body;
  if (!username || !password || username.length < 2) {
    return res.status(400).json({ error: 'Tên đăng nhập tối thiểu 2 ký tự.' });
  }
  if (db.users[username]) {
    return res.status(400).json({ error: 'Tên đăng nhập đã tồn tại.' });
  }
  const isAdmin = username === SUPER_ADMIN_USER;
  db.users[username] = {
    username,
    password: hashPassword(password),
    isAdmin,
    kills: 0, deaths: 0, coins: isAdmin ? 999999 : 100, level: isAdmin ? 99 : 1
  };
  saveDB();
  res.json({ ok: true, user: { username, isAdmin, kills: 0, deaths: 0, coins: db.users[username].coins, level: db.users[username].level } });
});

app.post('/api/login', (req, res) => {
  const { username, password } = req.body;
  if (db.banned.includes(username)) {
    return res.status(403).json({ error: 'Tài khoản này đã bị cấm khỏi máy chủ.' });
  }
  const user = db.users[username];
  if (!user || user.password !== hashPassword(password)) {
    return res.status(401).json({ error: 'Sai tên đăng nhập hoặc mật khẩu.' });
  }
  // Đảm bảo SUPER ADMIN luôn có quyền cao nhất
  if (username === SUPER_ADMIN_USER) user.isAdmin = true;
  res.json({
    ok: true,
    user: {
      username: user.username,
      isAdmin: user.isAdmin,
      kills: user.kills,
      deaths: user.deaths,
      coins: user.coins,
      level: user.level
    }
  });
});

// --- XỬ LÝ HẠ GỤC ---
function handleKill(room, killer, victim, weaponId, isHeadshot = false) {
  if (!victim.alive) return;
  victim.alive = false;
  victim.hp = 0;
  victim.deaths++;

  if (killer && killer.id !== victim.id) {
    killer.kills++;
    killer.coins += isHeadshot ? 50 : 25;
    killer.level = 1 + Math.floor(killer.kills / 5);
    if (!killer.isBot && db.users[killer.username]) {
      db.users[killer.username].kills++;
      db.users[killer.username].coins = killer.coins;
      db.users[killer.username].level = killer.level;
      saveDB();
    }
    if (room.mode === 'tdm' && (killer.team === 'red' || killer.team === 'blue')) {
      room.scores[killer.team]++;
    }
    if (room.mode === 'gungame') {
      const idx = Math.min(killer.kills, GUN_GAME_ORDER.length - 1);
      killer.weapon = GUN_GAME_ORDER[idx];
      io.to(killer.id).emit('forceWeapon', killer.weapon);
    }
  }
  if (!victim.isBot && db.users[victim.username]) {
    db.users[victim.username].deaths++;
    saveDB();
  }

  io.to(room.id).emit('playerKilled', {
    killerId: killer ? killer.id : null,
    killerName: killer ? killer.username : 'ENVIRONMENT',
    killerAdmin: killer ? killer.isAdmin : false,
    victimId: victim.id,
    victimName: victim.username,
    victimAdmin: victim.isAdmin,
    weapon: weaponId,
    headshot: isHeadshot,
    pos: { x: victim.x, y: victim.y + 1, z: victim.z }
  });

  // Kiểm tra thắng trận
  if (killer && killer.kills >= room.physics.winKills) {
    io.to(room.id).emit('serverBroadcast', `🏆 ${killer.username} ĐÃ CHIẾN THẮNG VÁN ĐẤU (${killer.kills} KILLS)!`);
    resetRoomMatch(room);
  }

  // Hồi sinh nhanh
  setTimeout(() => {
    if (!room.players[victim.id]) return;
    const sp = getRandomSpawn(room);
    victim.x = sp.x; victim.y = sp.y; victim.z = sp.z;
    victim.hp = victim.maxHp;
    victim.alive = true;
    io.to(room.id).emit('playerRespawned', sanitizePlayer(victim));
  }, room.physics.respawnTime);
}

function resetRoomMatch(room) {
  room.matchTime = room.physics.matchDuration;
  room.scores = { red: 0, blue: 0 };
  for (const p of Object.values(room.players)) {
    p.kills = 0; p.deaths = 0;
    const sp = getRandomSpawn(room);
    p.x = sp.x; p.y = sp.y; p.z = sp.z; p.hp = p.maxHp; p.alive = true;
    if (room.mode === 'gungame') p.weapon = GUN_GAME_ORDER[0];
  }
  io.to(room.id).emit('roomState', getRoomSnapshot(room));
}

function getRoomSnapshot(room) {
  return {
    id: room.id,
    mode: room.mode,
    mapId: room.mapId,
    map: MAPS[room.mapId],
    physics: room.physics,
    weapons: room.weapons,
    scores: room.scores,
    matchTime: room.matchTime,
    botsEnabled: room.botsEnabled,
    targetBots: room.targetBots,
    botDifficulty: room.botDifficulty,
    players: Object.values(room.players).map(sanitizePlayer)
  };
}

// --- SOCKET.IO ---
io.on('connection', (socket) => {
  let currentRoom = null;
  let currentPlayer = null;

  socket.on('joinRoom', ({ roomId, mode, mapId, username, isAdmin, isPrivate, weapon }) => {
    if (db.banned.includes(username)) {
      socket.emit('kicked', 'Bạn đã bị cấm khỏi máy chủ.');
      return;
    }
    const safeRoomId = roomId || 'public-ffa';
    currentRoom = createRoom(safeRoomId, mode || 'ffa', mapId || 'cyber_arena', !!isPrivate);
    socket.join(currentRoom.id);

    const sp = getRandomSpawn(currentRoom);
    const verifiedAdmin = username === SUPER_ADMIN_USER || !!isAdmin;
    const team = currentRoom.mode === 'tdm'
      ? (Object.values(currentRoom.players).filter(p => p.team === 'red').length <=
         Object.values(currentRoom.players).filter(p => p.team === 'blue').length ? 'red' : 'blue')
      : 'none';

    const userStats = db.users[username] || { kills: 0, deaths: 0, coins: 100, level: 1 };

    currentPlayer = {
      id: socket.id,
      isBot: false,
      username: username || 'Guest_' + Math.floor(Math.random() * 9999),
      isAdmin: verifiedAdmin,
      team,
      x: sp.x, y: sp.y, z: sp.z,
      yaw: 0, pitch: 0,
      hp: 100, maxHp: 100,
      weapon: currentRoom.mode === 'gungame' ? GUN_GAME_ORDER[0] : (weapon || 'ar'),
      kills: 0, deaths: 0,
      coins: userStats.coins || 100,
      level: userStats.level || 1,
      alive: true,
      godMode: false, infiniteAmmo: false, flyMode: false, invisible: false
    };

    currentRoom.players[socket.id] = currentPlayer;
    socket.emit('roomState', getRoomSnapshot(currentRoom));
    socket.to(currentRoom.id).emit('playerJoined', sanitizePlayer(currentPlayer));
    balanceBots(currentRoom);
  });

  socket.on('playerMove', (data) => {
    if (!currentRoom || !currentPlayer || !currentPlayer.alive) return;
    currentPlayer.x = data.x;
    currentPlayer.y = data.y;
    currentPlayer.z = data.z;
    currentPlayer.yaw = data.yaw;
    currentPlayer.pitch = data.pitch;
    currentPlayer.weapon = data.weapon || currentPlayer.weapon;
    socket.to(currentRoom.id).emit('playerMoved', {
      id: currentPlayer.id,
      x: data.x, y: data.y, z: data.z,
      yaw: data.yaw, pitch: data.pitch,
      weapon: currentPlayer.weapon,
      isSliding: data.isSliding
    });
  });

  socket.on('shoot', (data) => {
    if (!currentRoom || !currentPlayer || !currentPlayer.alive) return;
    socket.to(currentRoom.id).emit('playerShot', {
      id: currentPlayer.id,
      weapon: data.weapon,
      origin: data.origin,
      end: data.end
    });

    if (data.hitPlayerId && currentRoom.players[data.hitPlayerId]) {
      const target = currentRoom.players[data.hitPlayerId];
      if (!target.alive || target.godMode) return;
      if (currentRoom.mode === 'tdm' && target.team === currentPlayer.team && target.team !== 'none') return;
      const wep = currentRoom.weapons[data.weapon] || WEAPONS.ar;
      const dmg = data.isHeadshot ? Math.round(wep.damage * 1.8) : wep.damage;
      target.hp -= dmg;
      socket.emit('hitConfirm', { headshot: data.isHeadshot, damage: dmg, killed: target.hp <= 0 });
      if (target.hp <= 0) {
        handleKill(currentRoom, currentPlayer, target, data.weapon, data.isHeadshot);
      } else {
        io.to(target.id).emit('playerDamaged', { hp: target.hp, from: currentPlayer.id });
      }
    }
  });

  socket.on('chatMessage', (msg) => {
    if (!currentRoom || !currentPlayer || !msg || !msg.trim()) return;
    io.to(currentRoom.id).emit('chatMessage', {
      username: currentPlayer.username,
      isAdmin: currentPlayer.isAdmin,
      text: msg.trim().slice(0, 200)
    });
  });

  // --- QUYỀN NĂNG SUPER ADMIN (F10) ---
  socket.on('adminAction', (payload) => {
    if (!currentRoom || !currentPlayer || !currentPlayer.isAdmin) return;
    const { action, data } = payload;

    switch (action) {
      case 'updatePhysics':
        Object.assign(currentRoom.physics, data);
        Object.assign(db.physics, data);
        saveDB();
        io.to(currentRoom.id).emit('physicsUpdated', currentRoom.physics);
        break;

      case 'updateWeapon':
        if (currentRoom.weapons[data.id]) {
          Object.assign(currentRoom.weapons[data.id], data.stats);
          if (data.global) {
            Object.assign(db.weapons[data.id], data.stats);
            saveDB();
            io.to(currentRoom.id).emit('weaponsUpdated', currentRoom.weapons);
          } else {
            socket.emit('weaponsUpdated', currentRoom.weapons);
          }
        }
        break;

      case 'togglePower':
        if (['godMode', 'infiniteAmmo', 'flyMode', 'invisible'].includes(data.power)) {
          currentPlayer[data.power] = !currentPlayer[data.power];
          io.to(currentRoom.id).emit('playerUpdated', sanitizePlayer(currentPlayer));
          socket.emit('powerState', { power: data.power, value: currentPlayer[data.power] });
        }
        break;

      case 'giveResources':
        currentPlayer.coins += Number(data.coins || 10000);
        currentPlayer.level += Number(data.levels || 10);
        if (db.users[currentPlayer.username]) {
          db.users[currentPlayer.username].coins = currentPlayer.coins;
          db.users[currentPlayer.username].level = currentPlayer.level;
          saveDB();
        }
        socket.emit('playerUpdated', sanitizePlayer(currentPlayer));
        break;

      case 'changeMap':
        if (MAPS[data.mapId]) {
          currentRoom.mapId = data.mapId;
          resetRoomMatch(currentRoom);
          io.to(currentRoom.id).emit('serverBroadcast', `🗺️ ADMIN đã chuyển bản đồ sang ${MAPS[data.mapId].name}`);
        }
        break;

      case 'broadcast':
        if (data.text) io.to(currentRoom.id).emit('serverBroadcast', `📢 [ADMIN]: ${data.text}`);
        break;

      case 'kickPlayer': {
        const target = currentRoom.players[data.targetId];
        if (target && !target.isBot) {
          io.to(target.id).emit('kicked', 'Bạn đã bị Admin kick khỏi phòng.');
          delete currentRoom.players[target.id];
          io.to(currentRoom.id).emit('playerLeft', target.id);
        }
        break;
      }

      case 'banPlayer': {
        const target = currentRoom.players[data.targetId];
        if (target && !target.isBot && target.username !== SUPER_ADMIN_USER) {
          if (!db.banned.includes(target.username)) db.banned.push(target.username);
          saveDB();
          io.to(target.id).emit('kicked', 'Bạn đã bị Admin cấm vĩnh viễn.');
          delete currentRoom.players[target.id];
          io.to(currentRoom.id).emit('playerLeft', target.id);
        }
        break;
      }

      case 'teleportToMe': {
        const target = currentRoom.players[data.targetId];
        if (target) {
          target.x = currentPlayer.x + 2; target.y = currentPlayer.y; target.z = currentPlayer.z;
          io.to(currentRoom.id).emit('playerMoved', { id: target.id, x: target.x, y: target.y, z: target.z, yaw: target.yaw, pitch: target.pitch });
        }
        break;
      }

      case 'botSettings':
        if (typeof data.targetBots === 'number') currentRoom.targetBots = Math.max(0, Math.min(20, data.targetBots));
        if (data.difficulty) currentRoom.botDifficulty = data.difficulty;
        if (data.clearAll) {
          for (const id of Object.keys(currentRoom.players)) {
            if (currentRoom.players[id].isBot) {
              delete currentRoom.players[id];
              io.to(currentRoom.id).emit('playerLeft', id);
            }
          }
          currentRoom.targetBots = 0;
        }
        if (data.addOne) {
          currentRoom.targetBots++;
          spawnBot(currentRoom);
        }
        balanceBots(currentRoom);
        break;
    }
  });

  socket.on('disconnect', () => {
    if (currentRoom && currentPlayer) {
      delete currentRoom.players[currentPlayer.id];
      io.to(currentRoom.id).emit('playerLeft', currentPlayer.id);
      balanceBots(currentRoom);
    }
  });
});

// --- VÒNG LẶP BOT AI & ĐỒNG HỒ TRẬN ĐẤU (20 TICK/S) ---
setInterval(() => {
  const now = Date.now();
  for (const room of Object.values(rooms)) {
    const allPlayers = Object.values(room.players);
    for (const bot of allPlayers) {
      if (!bot.isBot || !bot.alive) continue;
      if (room.botDifficulty === 'dummy') continue; // Đứng yên tập bắn

      // Tìm mục tiêu gần nhất (không tàng hình, khác phe)
      let target = null, minDist = 65;
      for (const p of allPlayers) {
        if (p.id === bot.id || !p.alive || p.invisible) continue;
        if (room.mode === 'tdm' && p.team === bot.team && p.team !== 'none') continue;
        const d = Math.hypot(p.x - bot.x, p.z - bot.z);
        if (d < minDist) { minDist = d; target = p; }
      }

      if (target) {
        const dx = target.x - bot.x, dz = target.z - bot.z, dy = target.y - bot.y;
        bot.yaw = Math.atan2(-dx, -dz);
        bot.pitch = Math.atan2(dy, Math.hypot(dx, dz));

        const canSee = hasLineOfSight(room, { x: bot.x, y: bot.y + 1.5, z: bot.z }, { x: target.x, y: target.y + 1.5, z: target.z });
        if (canSee) {
          // Strafe né đạn
          if (now > bot.nextStrafeSwitch) {
            bot.strafeDir *= -1;
            bot.nextStrafeSwitch = now + 1000 + Math.random() * 1200;
          }
          const speed = room.botDifficulty === 'nightmare' ? 0.35 : 0.22;
          bot.x += Math.cos(bot.yaw) * bot.strafeDir * speed;
          bot.z += -Math.sin(bot.yaw) * bot.strafeDir * speed;

          // Bắn
          const fireDelay = room.botDifficulty === 'nightmare' ? 280 : room.botDifficulty === 'easy' ? 1100 : 620;
          if (now - bot.lastShot > fireDelay) {
            bot.lastShot = now;
            io.to(room.id).emit('playerShot', {
              id: bot.id,
              weapon: bot.weapon,
              origin: { x: bot.x, y: bot.y + 1.5, z: bot.z },
              end: { x: target.x, y: target.y + 1.2, z: target.z }
            });
            const hitChance = room.botDifficulty === 'nightmare' ? 0.72 : room.botDifficulty === 'easy' ? 0.22 : 0.42;
            if (Math.random() < hitChance && !target.godMode) {
              const dmg = room.botDifficulty === 'nightmare' ? 16 : 9;
              target.hp -= dmg;
              if (target.hp <= 0) handleKill(room, bot, target, bot.weapon, false);
              else if (!target.isBot) io.to(target.id).emit('playerDamaged', { hp: target.hp, from: bot.id });
            }
          }
        }
      } else {
        // Tuần tra
        const dx = bot.patrolTarget.x - bot.x, dz = bot.patrolTarget.z - bot.z;
        const dist = Math.hypot(dx, dz);
        if (dist < 2.5) {
          bot.patrolTarget = getRandomSpawn(room);
        } else {
          bot.yaw = Math.atan2(-dx, -dz);
          bot.x += (dx / dist) * 0.25;
          bot.z += (dz / dist) * 0.25;
        }
      }

      // Giới hạn trong map
      const limit = (MAPS[room.mapId].size / 2) - 2.5;
      bot.x = Math.max(-limit, Math.min(limit, bot.x));
      bot.z = Math.max(-limit, Math.min(limit, bot.z));

      io.to(room.id).emit('playerMoved', {
        id: bot.id, x: bot.x, y: bot.y, z: bot.z, yaw: bot.yaw, pitch: bot.pitch, weapon: bot.weapon
      });
    }
  }
}, 50);

// Đồng hồ ván đấu
setInterval(() => {
  for (const room of Object.values(rooms)) {
    if (room.matchTime > 0) room.matchTime--;
    else resetRoomMatch(room);
  }
}, 1000);

server.listen(PORT, () => {
  console.log(`🚀 NEON-STRIKE.IO server đang chạy tại http://localhost:${PORT}`);
});