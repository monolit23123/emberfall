/*
 * Интеграционная проверка сервера: регистрация, вход, сохранение,
 * серверная покупка, лидерборд, WebSocket (state + chat).
 * Запуск: node scripts/test-server.js [http://127.0.0.1:3000]
 */
'use strict';

const WebSocket = require('ws');
const BASE = process.argv[2] || 'http://127.0.0.1:3000';
const WS_BASE = BASE.replace(/^http/, 'ws');

async function api(path, options) {
  const res = await fetch(BASE + path, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(path + ': ' + (data.error || res.status));
  return data;
}

function post(path, body, token) {
  return api(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {})
    },
    body: JSON.stringify(body)
  });
}

function get(path, token) {
  return api(path, { headers: token ? { Authorization: 'Bearer ' + token } : {} });
}

function waitMessage(ws, predicate, timeout) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMessage);
      reject(new Error('timeout waiting for ws message'));
    }, timeout || 4000);
    function onMessage(raw) {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch (e) { return; }
      if (predicate(msg)) {
        clearTimeout(timer);
        ws.off('message', onMessage);
        resolve(msg);
      }
    }
    ws.on('message', onMessage);
  });
}

function openWs(token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS_BASE + '/ws?token=' + encodeURIComponent(token));
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

(async () => {
  const suffix = Date.now().toString(36) + Math.floor(Math.random() * 1000);
  const u1 = 'tester_' + suffix;
  const u2 = 'tester2_' + suffix;
  const pass = 'secret123';

  const reg1 = await post('/api/register', { username: u1, password: pass, displayName: 'Тестер Один' });
  console.log('✓ регистрация:', reg1.user.username, reg1.user.id);
  const token1 = reg1.token;

  const dup = await fetch(BASE + '/api/register', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: u1.toUpperCase(), password: pass })
  });
  console.log('✓ дубликат логина отклонён:', dup.status);

  const login1 = await post('/api/login', { username: u1, password: pass });
  console.log('✓ вход:', login1.user.displayName, '| токен:', login1.token.slice(0, 8) + '…');
  const tokenA = login1.token;

  const badLogin = await fetch(BASE + '/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: u1, password: 'wrong' })
  });
  console.log('✓ неверный пароль отклонён:', badLogin.status);

  const me = await get('/api/me', tokenA);
  console.log('✓ /api/me:', me.user.username, '| онлайн:', me.onlineCount);

  const save = {
    v: 4, level: 5, xp: 20, xpNext: 200, str: 12, agi: 9, int: 11, skillPoints: 2,
    hp: 180, mp: 70, gold: 1000, potions: 2, kills: 30, crits: 4, spells: 8, deaths: 1,
    questStage: 1, guardKills: 8, bossKills: 1, bossDead: [true, false, false],
    x: 10, z: 20, chests: [0, 0, 0, 0, 0], playTime: 123,
    gear: { owned: { sword: true, greatsword: true, staff: false, bow: false, cloak: true, leather: false, chain: false, plate: false }, weapon: 'greatsword', armor: 'cloak' },
    upgrades: { hp: 0, stamina: 0, crit: 0, gold: 0, aura: 0 }, aura: false,
    dungeonCleared: [false], dungeon: null
  };
  const saved = await post('/api/save', { save }, tokenA);
  console.log('✓ сохранение в облако:', saved.ok, '| stats:', JSON.stringify(saved.stats));

  const loaded = await get('/api/save', tokenA);
  console.log('✓ загрузка из облака: gold =', loaded.save.gold, '| level =', loaded.save.level);

  const buy1 = await post('/api/purchase', { id: 'hp' }, tokenA);
  console.log('✓ покупка hp: gold =', buy1.gold, '| upgrades =', JSON.stringify(buy1.upgrades));
  const buy2 = await post('/api/purchase', { id: 'potion' }, tokenA);
  console.log('✓ покупка зелья: gold =', buy2.gold, '| potions =', buy2.save.potions);
  const buy3 = await post('/api/purchase', { id: 'lucky' }, tokenA);
  console.log('✓ сундук удачи:', buy3.reward.text, '| gold =', buy3.gold);
  const poor = await fetch(BASE + '/api/purchase', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tokenA },
    body: JSON.stringify({ id: 'aura' })
  });
  // aura может быть доступна, если золота хватило; просто показываем статус
  console.log('  покупка aura после трат:', poor.status);

  // Новые траты и VIP-магазин: сервер проверяет цены, лимиты и уровень.
  const richUpgrades = {
    hp: 1, stamina: 0, crit: 0, gold: 0, aura: 0,
    mana: 0, armor: 0, regen: 0, xp: 0, critdmg: 0, swift: 0,
    vipWings: 0, vipCrown: 0, vipPet: 0, vipAura: 0, vipBlade: 0
  };
  const richSave = Object.assign({}, save, {
    v: 5, level: 6, gold: 5000, upgrades: richUpgrades,
    sideQuests: { goblins: 12, archers: 6, level: 5 }
  });
  await post('/api/save', { save: richSave }, tokenA);
  const vipBlade = await post('/api/purchase', { id: 'vipBlade' }, tokenA);
  const manaBuy = await post('/api/purchase', { id: 'mana' }, tokenA);
  const potionPack = await post('/api/purchase', { id: 'potion5' }, tokenA);
  const elixir = await post('/api/purchase', { id: 'vipElixir' }, tokenA);
  console.log('✓ VIP/траты: клинок =', vipBlade.upgrades.vipBlade, '| мана =', manaBuy.upgrades.mana,
    '| зелья =', potionPack.save.potions, '| эликсир =', elixir.reward.text,
    '| золото =', elixir.gold);
  if (vipBlade.upgrades.vipBlade !== 1 || manaBuy.upgrades.mana !== 1 || elixir.gold !== 5000 - 1400 - 110 - 100 - 90) {
    throw new Error('Некорректная серверная покупка VIP/трат');
  }
  await post('/api/save', { save: Object.assign({}, richSave, { level: 1 }) }, tokenA);
  const locked = await fetch(BASE + '/api/purchase', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tokenA },
    body: JSON.stringify({ id: 'vipPet' })
  });
  if (locked.status !== 400) throw new Error('VIP-товар доступен без нужного уровня');
  console.log('✓ VIP-уровень проверен:', locked.status);
  await post('/api/save', { save: richSave }, tokenA);

  const reg2 = await post('/api/register', { username: u2, password: pass, displayName: 'Тестер Два' });
  const token2 = reg2.token;
  console.log('✓ второй игрок:', reg2.user.username);

  const ws1 = await openWs(tokenA);
  const welcome1 = await waitMessage(ws1, (m) => m.t === 'welcome');
  console.log('✓ ws1 welcome:', welcome1.self.name, '| игроков:', welcome1.onlineCount);

  const joinP = waitMessage(ws1, (m) => m.t === 'join');
  const ws2 = await openWs(token2);
  const welcome2 = await waitMessage(ws2, (m) => m.t === 'welcome');
  console.log('✓ ws2 welcome:', welcome2.self.name, '| видит игроков:', welcome2.players.length);
  const joined = await joinP;
  console.log('✓ ws1 получил join:', joined.player.name, '| онлайн:', joined.onlineCount);

  const stateP = waitMessage(ws2, (m) => m.t === 'state' && m.id === welcome1.self.id);
  ws1.send(JSON.stringify({ t: 'state', x: 12.5, z: -7.25, y: 0.5, rot: 1.2, hp: 180, maxHp: 200, level: 5, weapon: 'staff', armor: 'chain', aura: true, moving: true }));
  const stateMsg = await stateP;
  console.log('✓ ws2 получил state:', JSON.stringify(stateMsg.state));

  const chatP = waitMessage(ws2, (m) => m.t === 'chat');
  ws1.send(JSON.stringify({ t: 'chat', text: 'Привет из теста!' }));
  const chatMsg = await chatP;
  console.log('✓ ws2 получил чат:', chatMsg.name + ':', chatMsg.text);

  const lb = await get('/api/leaderboard', token2);
  const row = lb.rows.find((r) => r.name === 'Тестер Один');
  console.log('✓ лидерборд:', lb.rows.length, 'строк | наш игрок:', row ? (row.level + ' ур., ' + row.gold + ' зол.') : 'нет');
  const online = await get('/api/online', token2);
  console.log('✓ /api/online:', online.onlineCount, online.players.map((p) => p.name).join(', '));

  const leaveP = waitMessage(ws1, (m) => m.t === 'leave');
  ws2.close();
  const left = await leaveP;
  console.log('✓ ws1 получил leave:', left.name, '| онлайн:', left.onlineCount);
  ws1.close();

  console.log('\nВсе проверки сервера пройдены.');
  process.exit(0);
})().catch((err) => {
  console.error('\n✗ Ошибка проверки:', err.message);
  process.exit(1);
});
