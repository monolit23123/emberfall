/*
 * ЭМБЕРФОЛЛ — сервер
 * ------------------------------------------------------------------
 * • регистрация и вход (scrypt + токены сессий);
 * • облачные сохранения и таблица лидеров;
 * • серверная трата игровых монет (лавка «Траты»);
 * • WebSocket-мультиплеер: позиции игроков и чат;
 * • раздача статики из public/ (или из корня, если public/ ещё нет).
 *
 * Запуск:  node server.js   (порт по умолчанию 3000)
 * Переменные окружения: PORT, HOST, DATA_DIR
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { WebSocketServer } = require('ws');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
const STORE_FILE = path.join(DATA_DIR, 'store.json');
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const ADMIN_USER = String(process.env.ADMIN_USER || 'admin').toLowerCase();

function isAdminUser(user) {
  return !!(user && (user.isAdmin || (user.usernameLower || '') === ADMIN_USER));
}
function ensureUserFlags(user) {
  if (!user) return;
  if (typeof user.banned !== 'boolean') user.banned = false;
  if (typeof user.isAdmin !== 'boolean') user.isAdmin = ((user.usernameLower || '') === ADMIN_USER);
  if ((user.usernameLower || '') === ADMIN_USER) user.isAdmin = true;
  if (typeof user.banReason !== 'string') user.banReason = '';
}
const SESSION_TTL = 1000 * 60 * 60 * 24 * 7; // 7 дней
const BODY_LIMIT = 256 * 1024;
const VILLAGE = { x: 70, z: 24 };

// ------------------------------------------------------------------
// Хранилище
// ------------------------------------------------------------------
function emptyStore() {
  return { users: {}, saves: {}, sessions: {}, clans: {} };
}

function loadStore() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    if (!fs.existsSync(STORE_FILE)) return emptyStore();
    const parsed = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
    return {
      users: parsed.users && typeof parsed.users === 'object' ? parsed.users : {},
      saves: parsed.saves && typeof parsed.saves === 'object' ? parsed.saves : {},
      sessions: parsed.sessions && typeof parsed.sessions === 'object' ? parsed.sessions : {},
      clans: parsed.clans && typeof parsed.clans === 'object' ? parsed.clans : {}
    };
  } catch (err) {
    console.error('[store] не удалось прочитать store.json:', err.message);
    return emptyStore();
  }
}

const store = loadStore();
let saveTimer = null;

function saveStore() {
  // Небольшая задержка склеивает частые записи (позиции в чат не пишутся).
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = STORE_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(store));
      fs.renameSync(tmp, STORE_FILE);
    } catch (err) {
      console.error('[store] не удалось записать store.json:', err.message);
    }
  }, 120);
}

// ------------------------------------------------------------------
// Утилиты
// ------------------------------------------------------------------
function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(body);
}

function fail(res, status, message) {
  sendJson(res, status, { ok: false, error: message });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > BODY_LIMIT) {
        reject(new Error('Слишком большой запрос'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (err) {
        reject(new Error('Некорректный JSON'));
      }
    });
    req.on('error', reject);
  });
}

function hashPassword(password, salt) {
  return crypto.scryptSync(String(password), salt, 64).toString('hex');
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a), 'hex');
  const bb = Buffer.from(String(b), 'hex');
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

function cleanText(value, max) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, max);
}

function validUsername(value) {
  return /^[\p{L}\p{N}_-]{3,18}$/u.test(String(value || ''));
}

function tokenFromRequest(req) {
  const header = req.headers.authorization || '';
  if (header.toLowerCase().startsWith('bearer ')) return header.slice(7).trim();
  const url = new URL(req.url, 'http://localhost');
  return url.searchParams.get('token') || '';
}

function pruneSessions() {
  const now = Date.now();
  let changed = false;
  for (const token of Object.keys(store.sessions)) {
    const session = store.sessions[token];
    if (!session || session.expires < now) {
      delete store.sessions[token];
      changed = true;
    }
  }
  if (changed) saveStore();
}

function userByToken(token) {
  if (!token) return null;
  const session = store.sessions[token];
  if (!session) return null;
  if (session.expires < Date.now()) {
    delete store.sessions[token];
    saveStore();
    return null;
  }
  return store.users[session.userId] || null;
}

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  store.sessions[token] = { userId, expires: Date.now() + SESSION_TTL, createdAt: Date.now() };
  saveStore();
  return token;
}

function statsOf(userId) {
  const rec = store.saves[userId];
  const save = rec && rec.save ? rec.save : {};
  return {
    level: Number(save.level) || 1,
    xp: Number(save.xp) || 0,
    gold: Number(save.gold) || 0,
    kills: Number(save.kills) || 0,
    playTime: Number(save.playTime) || 0,
    updatedAt: rec ? rec.updatedAt : null
  };
}

function publicUser(user) {
  ensureUserFlags(user);
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    createdAt: user.createdAt,
    stats: statsOf(user.id),
    online: online.has(user.id),
    saveUpdatedAt: store.saves[user.id] ? store.saves[user.id].updatedAt : null,
    isAdmin: !!user.isAdmin,
    banned: !!user.banned,
    clan: user.clan || ''
  };
}

function authUser(req) {
  pruneSessions();
  const user = userByToken(tokenFromRequest(req));
  if (user) ensureUserFlags(user);
  if (user && user.banned) return null;
  return user;
}

// ------------------------------------------------------------------
// Каталог трат (серверная проверка цен)
// ------------------------------------------------------------------
const SPEND_CATALOG = {
  potion:   { price: 25,  max: 999 },
  heal:     { price: 15,  max: 999 },
  hp:       { price: 120, max: 10 },
  stamina:  { price: 100, max: 10 },
  crit:     { price: 140, max: 15 },
  gold:     { price: 180, max: 10 },
  respec:   { price: 150, max: 999 },
  teleport: { price: 30,  max: 999 },
  lucky:    { price: 60,  max: 999 },
  aura:     { price: 300, max: 1 },
  mana:     { price: 110, max: 10 },
  armor:    { price: 150, max: 8 },
  regen:    { price: 200, max: 5 },
  xp:       { price: 220, max: 5 },
  critdmg:  { price: 160, max: 5 },
  swift:    { price: 170, max: 5 },
  potion5:  { price: 100, max: 999 },
  vipWings:  { price: 650,  max: 1, minLevel: 3 },
  vipCrown:  { price: 550,  max: 1, minLevel: 2 },
  vipPet:    { price: 800,  max: 1, minLevel: 4 },
  vipAura:   { price: 950,  max: 1, minLevel: 5 },
  vipBlade:  { price: 1400, max: 1, minLevel: 6 },
  vipElixir: { price: 90,   max: 999, minLevel: 2 }
};
const UPGRADE_IDS = new Set([
  'hp', 'stamina', 'crit', 'gold', 'aura',
  'mana', 'armor', 'regen', 'xp', 'critdmg', 'swift',
  'vipWings', 'vipCrown', 'vipPet', 'vipAura', 'vipBlade'
]);

function recalcSaveStats(save) {
  const level = Number(save.level) || 1;
  const up = save.upgrades && typeof save.upgrades === 'object' ? save.upgrades : {};
  save.maxHp = 100 + (level - 1) * 13 + ((Number(save.str) || 10) - 10) * 12 + (Number(up.hp) || 0) * 20;
  save.maxMp = 60 + (level - 1) * 7 + ((Number(save.int) || 10) - 10) * 8 + (Number(up.mana) || 0) * 15;
  save.maxStamina = 100 + (Number(up.stamina) || 0) * 15;
  save.hp = Math.min(Number(save.hp) || save.maxHp, save.maxHp);
  save.mp = Math.min(Number(save.mp) || save.maxMp, save.maxMp);
  save.stamina = Math.min(Number(save.stamina) || save.maxStamina, save.maxStamina);
}

function applyPurchase(save, id) {
  const item = SPEND_CATALOG[id];
  if (!item) return { error: 'Неизвестный товар' };
  if (!save || typeof save !== 'object') return { error: 'Сначала сохраните игру' };
  save.upgrades = save.upgrades && typeof save.upgrades === 'object' ? save.upgrades : {};
  const bought = Number(save.upgrades[id]) || 0;
  if (bought >= item.max) return { error: 'Лимит покупок исчерпан' };
  if (item.minLevel && (Number(save.level) || 1) < item.minLevel) {
    return { error: 'Нужен ' + item.minLevel + ' уровень' };
  }
  const gold = Number(save.gold) || 0;
  if (gold < item.price) return { error: 'Не хватает золота' };

  const reward = { gold: 0, potions: 0, text: '' };
  if (id === 'potion' || id === 'potion5' || id === 'vipElixir') {
    const amount = id === 'potion5' ? 5 : (id === 'vipElixir' ? 2 : 1);
    save.potions = (Number(save.potions) || 0) + amount;
    if (id === 'vipElixir') {
      recalcSaveStats(save);
      save.hp = save.maxHp;
      save.mp = save.maxMp;
      save.stamina = save.maxStamina;
      reward.text = 'Эликсир титана: +2 зелья, силы восстановлены';
    } else {
      reward.text = id === 'potion5' ? 'Пачка из 5 зелий добавлена' : 'Зелье добавлено в инвентарь';
    }
  } else if (id === 'heal') {
    recalcSaveStats(save);
    save.hp = save.maxHp;
    save.mp = save.maxMp;
    save.stamina = save.maxStamina;
    reward.text = 'Здоровье, мана и выносливость восстановлены';
  } else if (UPGRADE_IDS.has(id)) {
    save.upgrades[id] = bought + 1;
    if (id === 'aura') save.aura = true;
    recalcSaveStats(save);
    reward.text = id.indexOf('vip') === 0 ? 'VIP-награда открыта' : 'Улучшение приобретено';
  } else if (id === 'respec') {
    const str = Number(save.str) || 10;
    const agi = Number(save.agi) || 8;
    const int = Number(save.int) || 10;
    const spent = Math.max(0, str - 10) + Math.max(0, agi - 8) + Math.max(0, int - 10);
    if (spent <= 0) return { error: 'Нет вложенных очков навыков' };
    save.skillPoints = (Number(save.skillPoints) || 0) + spent;
    save.str = 10;
    save.agi = 8;
    save.int = 10;
    recalcSaveStats(save);
    reward.text = 'Навыки сброшены: +' + spent + ' очков';
  } else if (id === 'teleport') {
    save.x = VILLAGE.x;
    save.z = VILLAGE.z;
    reward.text = 'Портальный камень перенёс вас в деревню';
  } else if (id === 'lucky') {
    const roll = Math.random();
    if (roll < 0.07) {
      reward.gold = 320;
      reward.text = 'Джекпот! +320 золота';
    } else if (roll < 0.26) {
      reward.gold = 120;
      reward.text = 'Крупная награда: +120 золота';
    } else if (roll < 0.58) {
      reward.gold = 45;
      reward.text = 'Небольшая награда: +45 золота';
    } else if (roll < 0.82) {
      reward.potions = 1;
      reward.text = 'В сундуке зелье исцеления';
    } else {
      reward.gold = 12;
      reward.text = 'Пара монет: +12 золота';
    }
    save.gold = gold - item.price + reward.gold;
    save.potions = (Number(save.potions) || 0) + reward.potions;
    return { save, gold: save.gold, reward };
  }

  save.gold = gold - item.price;
  return { save, gold: save.gold, reward };
}

// ------------------------------------------------------------------
// WebSocket-мультиплеер
// ------------------------------------------------------------------
const online = new Map(); // userId -> { ws, user, state, lastSeen, chatAt, msgAt, msgCount }
const wss = new WebSocketServer({ noServer: true, clientTracking: true });

const PLAYER_COLORS = ['#6be4ff', '#e7c37a', '#6fe3a0', '#ff8a6b', '#b78bff', '#ff7ac0', '#9be8ff', '#ffd166'];

function colorFor(id) {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return PLAYER_COLORS[h % PLAYER_COLORS.length];
}

function displayNameOf(user) {
  return cleanText(user.displayName || user.username, 24) || 'Странник';
}

function defaultState() {
  return {
    x: 0, z: 12, y: 0, rot: Math.PI,
    hp: 100, maxHp: 100, level: 1,
    weapon: 'sword', armor: 'cloak',
    aura: false, vip: false, moving: false
  };
}

function publicPlayer(entry) {
  return {
    id: entry.user.id,
    name: displayNameOf(entry.user),
    color: colorFor(entry.user.id),
    state: entry.state
  };
}

function broadcast(message, exceptId) {
  const raw = JSON.stringify(message);
  for (const [id, entry] of online) {
    if (id === exceptId) continue;
    if (entry.ws.readyState === 1) {
      try { entry.ws.send(raw); } catch (err) { /* ignore */ }
    }
  }
}

function broadcastAll(message) {
  broadcast(message, null);
}

function sanitizeState(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const num = (value, fallback, min, max) => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  const weapon = ['sword', 'greatsword', 'staff', 'bow'].includes(s.weapon) ? s.weapon : 'sword';
  const armor = ['cloak', 'leather', 'chain', 'plate'].includes(s.armor) ? s.armor : 'cloak';
  const maxHp = num(s.maxHp, 100, 1, 5000);
  const hp = Math.min(maxHp, num(s.hp, maxHp, 0, 5000));
  return {
    x: num(s.x, 0, -100000, 100000),
    z: num(s.z, 12, -100000, 100000),
    y: num(s.y, 0, -1000, 1000),
    rot: num(s.rot, Math.PI, -Math.PI * 4, Math.PI * 4),
    hp,
    maxHp,
    level: Math.round(num(s.level, 1, 1, 120)),
    weapon,
    armor,
    aura: !!s.aura,
    vip: !!s.vip,
    moving: !!s.moving
  };
}

function antiCheatCheckState(entry, nextState) {
  const now = Date.now();
  const prev = entry.state || null;
  const prevAt = entry.stateAt || now;
  const dt = Math.max(0.05, (now - prevAt) / 1000);
  if (prev) {
    const dx = nextState.x - prev.x;
    const dz = nextState.z - prev.z;
    const dist = Math.hypot(dx, dz);
    const maxSpeed = 22; // units/sec, с запасом на рывки/лаг
    if (dist > maxSpeed * dt && dist > 3) {
      // Телепорт/спидхак: не принимаем позицию, оставляем старую.
      nextState.x = prev.x;
      nextState.z = prev.z;
      nextState.y = prev.y;
      entry.flags = (entry.flags || 0) + 1;
    }
    // Нереальный скачок HP вверх (кроме респауна/лечения) ограничиваем мягко.
    if (nextState.hp > prev.hp + 250 && dt < 2) {
      nextState.hp = Math.min(nextState.maxHp, prev.hp + 250);
      entry.flags = (entry.flags || 0) + 1;
    }
  }
  entry.stateAt = now;
  return nextState;
}

function allowRate(entry, key, minMs) {
  const now = Date.now();
  entry.rl = entry.rl || {};
  const last = entry.rl[key] || 0;
  if (now - last < minMs) return false;
  entry.rl[key] = now;
  return true;
}

wss.on('connection', (ws, req, user) => {
  const id = user.id;
  const old = online.get(id);
  if (old && old.ws !== ws) {
    try { old.ws.close(4002, 'Вход с другого устройства'); } catch (err) { /* ignore */ }
  }

  const entry = {
    ws,
    user,
    state: defaultState(),
    lastSeen: Date.now(),
    chatAt: 0,
    msgAt: Date.now(),
    msgCount: 0
  };
  online.set(id, entry);
  ws.isAlive = true;
  console.log('[ws] подключился', user.username, '| онлайн:', online.size);

  const others = [];
  for (const [otherId, other] of online) {
    if (otherId !== id) others.push(publicPlayer(other));
  }

  try {
    ws.send(JSON.stringify({
      t: 'welcome',
      self: { id, name: displayNameOf(user), color: colorFor(id) },
      players: others,
      onlineCount: online.size
    }));
  } catch (err) { /* ignore */ }

  broadcast({
    t: 'join',
    player: publicPlayer(entry),
    onlineCount: online.size
  }, id);

  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    entry.lastSeen = Date.now();
    const now = Date.now();
    if (now - entry.msgAt > 1000) {
      entry.msgAt = now;
      entry.msgCount = 0;
    }
    entry.msgCount++;
    if (entry.msgCount > 80) {
      try { ws.close(4008, 'Слишком много сообщений'); } catch (err) { /* ignore */ }
      return;
    }

    let msg;
    try { msg = JSON.parse(String(raw)); } catch (err) { return; }
    if (!msg || typeof msg !== 'object') return;

    if (msg.t === 'state') {
      if (!allowRate(entry, 'state', 40)) return;
      const next = antiCheatCheckState(entry, sanitizeState(msg));
      entry.state = next;
      broadcast({ t: 'state', id, state: entry.state }, id);
    } else if (msg.t === 'chat') {
      if (!allowRate(entry, 'chat', 700)) return;
      entry.chatAt = now;
      const text = cleanText(msg.text, 200);
      if (!text) return;

      // Админ-команды
      if (text.startsWith('/')) {
        const parts = text.trim().split(/\s+/);
        const cmd = parts[0].toLowerCase();
        if ((cmd === '/ban' || cmd === '/unban' || cmd === '/kick' || cmd === '/makeadmin') && isAdminUser(user)) {
          const targetName = cleanText(parts[1] || '', 24).toLowerCase();
          let target = null;
          for (const u of Object.values(store.users)) { if ((u.usernameLower || '') === targetName) { target = u; break; } }
          if (!target) {
            try { ws.send(JSON.stringify({ t:'clan', ok:false, text:'Пользователь не найден.' })); } catch (e) {}
            return;
          }
          ensureUserFlags(target);
          if (cmd === '/ban') {
            target.banned = true;
            target.banReason = cleanText(parts.slice(2).join(' '), 80) || 'нарушение правил';
            for (const [oid, oe] of online) { if (oid === target.id) { try { oe.ws.close(4003, 'Banned'); } catch (e) {} } }
            saveStore();
            broadcastAll({ t:'chat', id:'sys', name:'Система', color:'#ff8a8a', text:'Админ заблокировал ' + target.username + '.', ts:Date.now() });
            return;
          }
          if (cmd === '/unban') {
            target.banned = false; target.banReason = ''; saveStore();
            try { ws.send(JSON.stringify({ t:'clan', ok:true, text:'Пользователь разблокирован: ' + target.username })); } catch (e) {}
            return;
          }
          if (cmd === '/kick') {
            for (const [oid, oe] of online) { if (oid === target.id) { try { oe.ws.close(4000, 'Kicked'); } catch (e) {} } }
            try { ws.send(JSON.stringify({ t:'clan', ok:true, text:'Кикнут: ' + target.username })); } catch (e) {}
            return;
          }
          if (cmd === '/makeadmin') {
            target.isAdmin = true; saveStore();
            try { ws.send(JSON.stringify({ t:'clan', ok:true, text:'Админ выдан: ' + target.username })); } catch (e) {}
            return;
          }
        }
        if (cmd === '/ban' || cmd === '/unban' || cmd === '/kick' || cmd === '/makeadmin') {
          try { ws.send(JSON.stringify({ t:'clan', ok:false, text:'Недостаточно прав.' })); } catch (e) {}
          return;
        }
      }

      broadcastAll({
        t: 'chat',
        id,
        name: displayNameOf(user),
        clan: cleanText(user.clan, 24),
        color: colorFor(id),
        text,
        ts: now
      });
    } else if (msg.t === 'emote') {
      const emote = cleanText(msg.emote, 24);
      if (!emote) return;
      broadcastAll({ t: 'emote', id, name: displayNameOf(user), emote });
    } else if (msg.t === 'pvp') {
      // PvP-удар: сервер только ретранслирует цели, урон ограничен.
      if (!allowRate(entry, 'pvp', 120)) return;
      const target = cleanText(msg.target, 40);
      const dmg = Math.max(0, Math.min(120, Number(msg.dmg) || 0));
      const kind = cleanText(msg.kind, 20) || 'hit';
      if (!target || !dmg || target === id) return;
      const to = online.get(target);
      if (to && to.ws.readyState === WebSocket.OPEN) {
        // Простая проверка дистанции по последним известным позициям.
        const a = entry.state, b = to.state;
        if (a && b) {
          const dist = Math.hypot((a.x||0)-(b.x||0), (a.z||0)-(b.z||0));
          if (dist > 30) return; // слишком далеко для удара
        }
        try { to.ws.send(JSON.stringify({ t: 'pvp', from: id, fromName: displayNameOf(user), dmg: dmg, kind: kind })); } catch (err) { /* ignore */ }
      }
    } else if (msg.t === 'voice') {
      if (!allowRate(entry, 'voice', 80)) return;
      const target = cleanText(msg.target, 40);
      const kind = cleanText(msg.kind, 24);
      if (!target || !kind) return;
      const to = online.get(target);
      if (to && to.ws.readyState === WebSocket.OPEN) {
        // Ограничиваем размер сигнального payload.
        let payload = msg.payload || null;
        try {
          const rawPayload = JSON.stringify(payload || {});
          if (rawPayload.length > 12000) return;
        } catch (e) { return; }
        try { to.ws.send(JSON.stringify({ t: 'voice', from: id, fromName: displayNameOf(user), kind: kind, payload: payload })); } catch (err) { /* ignore */ }
      }
    } else if (msg.t === 'clan') {
      if (!allowRate(entry, 'clan', 1000)) return;
      const action = cleanText(msg.action, 16).toLowerCase();
      const name = cleanText(msg.name, 24);
      const reply = (text, ok) => { try { ws.send(JSON.stringify({ t: 'clan', ok: !!ok, text: String(text || '') })); } catch (err) {} };
      if (action === 'create') {
        if (!name) return reply('Укажите название клана.', false);
        const key = name.toLowerCase();
        if (user.clan) return reply('Вы уже в клане: ' + user.clan, false);
        if (store.clans[key]) return reply('Клан с таким именем уже есть.', false);
        store.clans[key] = { name, leaderId: user.id, leaderName: displayNameOf(user), members: [user.id], createdAt: Date.now() };
        user.clan = name;
        saveStore();
        reply('Клан создан: ' + name, true);
        broadcastAll({ t: 'chat', id: 'sys', name: 'Система', color: '#ffd36a', text: displayNameOf(user) + ' создал клан [' + name + ']', ts: Date.now() });
      } else if (action === 'join') {
        if (!name) return reply('Укажите название клана.', false);
        const key = name.toLowerCase();
        const clan = store.clans[key];
        if (!clan) return reply('Клан не найден.', false);
        if (user.clan) return reply('Сначала выйдите из текущего клана.', false);
        if (clan.members.indexOf(user.id) < 0) clan.members.push(user.id);
        user.clan = clan.name;
        saveStore();
        reply('Вы вступили в клан: ' + clan.name, true);
      } else if (action === 'leave') {
        if (!user.clan) return reply('Вы не состоите в клане.', false);
        const key = user.clan.toLowerCase();
        const clan = store.clans[key];
        if (clan) {
          clan.members = clan.members.filter((m) => m !== user.id);
          if (clan.members.length === 0) delete store.clans[key];
          else if (clan.leaderId === user.id) { clan.leaderId = clan.members[0]; clan.leaderName = (store.users[clan.leaderId] && store.users[clan.leaderId].displayName) || clan.leaderName; }
        }
        reply('Вы покинули клан: ' + user.clan, true);
        user.clan = '';
        saveStore();
      } else if (action === 'info') {
        if (!user.clan) return reply('Вы не состоите в клане. Создайте: /clan create <имя> или вступите: /clan join <имя>', false);
        const clan = store.clans[user.clan.toLowerCase()];
        if (!clan) { user.clan = ''; saveStore(); return reply('Клан не найден.', false); }
        reply('Клан [' + clan.name + '] · лидер: ' + (clan.leaderName || '—') + ' · участников: ' + clan.members.length, true);
      } else {
        reply('Команда клана: create/join/leave/info', false);
      }
    } else if (msg.t === 'ping') {
      try { ws.send(JSON.stringify({ t: 'pong', ts: msg.ts || now })); } catch (err) { /* ignore */ }
    }
  });

  ws.on('close', (code, reason) => {
    const current = online.get(id);
    if (current && current.ws === ws) {
      online.delete(id);
      console.log('[ws] отключился', user.username, '| код:', code, '| причина:', String(reason || ''), '| онлайн:', online.size);
      broadcastAll({ t: 'leave', id, name: displayNameOf(user), onlineCount: online.size });
    }
  });

  ws.on('error', () => { /* закрытие обработает close */ });
});

const heartbeat = setInterval(() => {
  for (const [id, entry] of online) {
    if (entry.ws.isAlive === false) {
      try { entry.ws.terminate(); } catch (err) { /* ignore */ }
      online.delete(id);
      continue;
    }
    entry.ws.isAlive = false;
    try { entry.ws.ping(); } catch (err) { /* ignore */ }
  }
}, 25000);
heartbeat.unref();

// ------------------------------------------------------------------
// HTTP API
// ------------------------------------------------------------------
async function handleApi(req, res, url) {
  const pathname = url.pathname;

  if (req.method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, online: online.size, users: Object.keys(store.users).length });
  }

  if (req.method === 'POST' && pathname === '/api/register') {
    const body = await readBody(req);
    const username = cleanText(body.username, 18);
    const password = String(body.password || '');
    const displayName = cleanText(body.displayName || username, 24);
    if (!validUsername(username)) {
      return fail(res, 400, 'Логин: 3–18 символов, буквы, цифры, _ или -');
    }
    if (password.length < 4 || password.length > 128) {
      return fail(res, 400, 'Пароль должен быть от 4 до 128 символов');
    }
    const key = username.toLowerCase();
    for (const u of Object.values(store.users)) {
      if (u.usernameLower === key) return fail(res, 409, 'Такой логин уже занят');
    }
    const salt = crypto.randomBytes(16).toString('hex');
    const isFirst = Object.keys(store.users).length === 0;
    const user = {
      id: crypto.randomBytes(12).toString('hex'),
      username,
      usernameLower: key,
      displayName: displayName || username,
      salt,
      hash: hashPassword(password, salt),
      createdAt: Date.now(),
      lastLogin: Date.now(),
      isAdmin: isFirst || key === ADMIN_USER,
      banned: false,
      banReason: '',
      clan: ''
    };
    store.users[user.id] = user;
    const token = createSession(user.id);
    saveStore();
    return sendJson(res, 201, { ok: true, token, user: publicUser(user) });
  }

  if (req.method === 'POST' && pathname === '/api/login') {
    const body = await readBody(req);
    const username = cleanText(body.username, 18).toLowerCase();
    const password = String(body.password || '');
    let user = null;
    for (const u of Object.values(store.users)) {
      if (u.usernameLower === username) { user = u; break; }
    }
    if (!user || !safeEqual(hashPassword(password, user.salt), user.hash)) {
      return fail(res, 401, 'Неверный логин или пароль');
    }
    ensureUserFlags(user);
    if (user.banned) return fail(res, 403, 'Аккаунт заблокирован' + (user.banReason ? ': ' + user.banReason : ''));
    user.lastLogin = Date.now();
    const token = createSession(user.id);
    saveStore();
    return sendJson(res, 200, { ok: true, token, user: publicUser(user) });
  }

  if (req.method === 'POST' && pathname === '/api/logout') {
    const token = tokenFromRequest(req);
    if (token && store.sessions[token]) {
      delete store.sessions[token];
      saveStore();
    }
    return sendJson(res, 200, { ok: true });
  }

  const user = authUser(req);
  if (!user) return fail(res, 401, 'Требуется вход в аккаунт');

  if (req.method === 'GET' && pathname === '/api/me') {
    return sendJson(res, 200, { ok: true, user: publicUser(user), onlineCount: online.size });
  }

  if (req.method === 'GET' && pathname === '/api/save') {
    const rec = store.saves[user.id];
    return sendJson(res, 200, { ok: true, save: rec ? rec.save : null, updatedAt: rec ? rec.updatedAt : null });
  }

  if (req.method === 'POST' && pathname === '/api/save') {
    const body = await readBody(req);
    const save = body.save;
    if (!save || typeof save !== 'object' || Array.isArray(save)) {
      return fail(res, 400, 'Некорректное сохранение');
    }
    // Мягкая валидация ключевых полей, чтобы не хранить мусор.
    const num = (v, min, max, fallback) => {
      const n = Number(v);
      return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
    };
    save.level = Math.round(num(save.level, 1, 999, 1));
    save.gold = Math.round(num(save.gold, 0, 1000000000, 0));
    save.xp = num(save.xp, 0, 1000000000, 0);
    save.kills = Math.round(num(save.kills, 0, 1000000000, 0));
    save.str = Math.round(num(save.str, 1, 999, 10));
    save.agi = Math.round(num(save.agi, 1, 999, 8));
    save.int = Math.round(num(save.int, 1, 999, 10));
    save.x = num(save.x, -100000, 100000, 0);
    save.z = num(save.z, -100000, 100000, 12);
    if (!save.upgrades || typeof save.upgrades !== 'object') save.upgrades = {};
    store.saves[user.id] = { save, updatedAt: Date.now() };
    saveStore();
    return sendJson(res, 200, { ok: true, updatedAt: store.saves[user.id].updatedAt, stats: statsOf(user.id) });
  }

  if (req.method === 'POST' && pathname === '/api/purchase') {
    const body = await readBody(req);
    const id = cleanText(body.id, 24);
    const rec = store.saves[user.id];
    if (!rec) return fail(res, 400, 'Сначала сохраните игру');
    const result = applyPurchase(rec.save, id);
    if (result.error) return fail(res, 400, result.error);
    rec.updatedAt = Date.now();
    store.saves[user.id] = rec;
    saveStore();
    return sendJson(res, 200, {
      ok: true,
      gold: result.gold,
      reward: result.reward,
      save: rec.save,
      upgrades: rec.save.upgrades,
      stats: statsOf(user.id)
    });
  }

  if (req.method === 'GET' && pathname === '/api/leaderboard') {
    const rows = Object.values(store.users).map((u) => {
      const stats = statsOf(u.id);
      return {
        id: u.id,
        name: u.displayName,
        level: stats.level,
        xp: stats.xp,
        gold: stats.gold,
        kills: stats.kills,
        online: online.has(u.id)
      };
    }).sort((a, b) => b.level - a.level || b.xp - a.xp || b.gold - a.gold || b.kills - a.kills).slice(0, 20);
    return sendJson(res, 200, { ok: true, rows, onlineCount: online.size });
  }

  if (req.method === 'GET' && pathname === '/api/online') {
    const players = [];
    for (const entry of online.values()) {
      players.push({ id: entry.user.id, name: displayNameOf(entry.user), color: colorFor(entry.user.id) });
    }
    return sendJson(res, 200, { ok: true, players, onlineCount: players.length });
  }

  return fail(res, 404, 'Не найдено');
}

// ------------------------------------------------------------------
// Статика
// ------------------------------------------------------------------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav'
};

function staticRoot() {
  try {
    if (fs.statSync(path.join(PUBLIC_DIR, 'index.html')).isFile()) return PUBLIC_DIR;
  } catch (err) { /* public ещё не собран */ }
  return ROOT;
}

function isBlockedPath(rel) {
  const first = rel.split('/')[0];
  return first === 'data' || first === 'node_modules' || first === '.git' ||
    first === '.github' || first.startsWith('.') ||
    rel === 'server.js' || rel === 'package.json' || rel === 'package-lock.json' ||
    rel === 'README.md' || rel === 'netlify.toml' || rel === 'render.yaml';
}

function serveStatic(req, res, url) {
  const root = staticRoot();
  let rel;
  try {
    rel = decodeURIComponent(url.pathname);
  } catch (err) {
    return fail(res, 400, 'Некорректный путь');
  }
  if (rel === '/' || rel === '') rel = '/index.html';
  rel = rel.replace(/^\/+/, '');
  if (!rel || rel.split('/').some((part) => part === '..' || part === '.')) {
    return fail(res, 403, 'Запрещено');
  }
  if (root === ROOT && isBlockedPath(rel)) {
    return fail(res, 404, 'Не найдено');
  }

  const file = path.resolve(root, rel);
  if (file !== root && !file.startsWith(root + path.sep)) {
    return fail(res, 403, 'Запрещено');
  }

  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Не найдено');
    }
    const ext = path.extname(file).toLowerCase();
    const type = MIME[ext] || 'application/octet-stream';
    const compressible = /^(text\/|application\/(javascript|json|xml)|image\/svg\+xml)/.test(type);
    const accept = String(req.headers['accept-encoding'] || '');
    const canGzip = compressible && accept.includes('gzip') && stat.size > 1024;
    // ETag + no-cache: браузер быстро перепроверяет файл (304) и всегда получает свежую версию после деплоя.
    const etag = '"' + stat.mtimeMs.toString(36) + '-' + stat.size.toString(36) + '"';
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { 'ETag': etag, 'Cache-Control': 'no-cache' });
      return res.end();
    }
    const headers = {
      'Content-Type': type,
      'Cache-Control': 'no-cache',
      'ETag': etag,
      'X-Content-Type-Options': 'nosniff',
      'Vary': 'Accept-Encoding'
    };
    if (canGzip) {
      headers['Content-Encoding'] = 'gzip';
      res.writeHead(200, headers);
      if (req.method === 'HEAD') return res.end();
      const raw = fs.createReadStream(file);
      const gz = zlib.createGzip({ level: 6 });
      raw.on('error', () => { try { res.destroy(); } catch (e) {} });
      gz.on('error', () => { try { res.destroy(); } catch (e) {} });
      return raw.pipe(gz).pipe(res);
    }
    headers['Content-Length'] = stat.size;
    res.writeHead(200, headers);
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

// ------------------------------------------------------------------
// Сервер
// ------------------------------------------------------------------
const server = http.createServer((req, res) => {
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch (err) {
    return fail(res, 400, 'Некорректный URL');
  }

  if (url.pathname.startsWith('/api/')) {
    handleApi(req, res, url).catch((err) => {
      console.error('[api]', err);
      if (!res.headersSent) fail(res, 500, err.message || 'Внутренняя ошибка');
      else try { res.end(); } catch (e) { /* ignore */ }
    });
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return fail(res, 405, 'Метод не поддерживается');
  }
  serveStatic(req, res, url);
});

server.on('upgrade', (req, socket, head) => {
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch (err) {
    socket.destroy();
    return;
  }
  if (url.pathname !== '/ws') {
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
    return;
  }
  pruneSessions();
  const user = userByToken(url.searchParams.get('token'));
  if (!user) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }
  ensureUserFlags(user);
  if (user.banned) {
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit('connection', ws, req, user);
  });
});

server.listen(PORT, HOST, () => {
  console.log('Эмберфолл-сервер запущен: http://localhost:' + PORT);
  console.log('Статика: ' + staticRoot());
  console.log('Данные:  ' + STORE_FILE);
});

function shutdown() {
  console.log('\nОстановка сервера…');
  clearInterval(heartbeat);
  for (const entry of online.values()) {
    try { entry.ws.close(1001, 'Сервер остановлен'); } catch (err) { /* ignore */ }
  }
  if (saveTimer) clearTimeout(saveTimer);
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(STORE_FILE, JSON.stringify(store));
  } catch (err) { /* ignore */ }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
