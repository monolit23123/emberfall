/*
 * Собирает архив для itch.io из готовой игры.
 * Запускать после `npm run build`:
 *   npm run build:itchio
 *
 * Внутри архива index.html — сама игра (копия play.html), поэтому
 * архив можно загружать как HTML5-игру на itch.io (останется только
 * страница игры, без лендинга и без страницы скачивания).
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const out = path.join(root, 'itchio-build');
const zip = path.join(root, 'emberfall-itchio.zip');
const gameHtml = path.join(root, 'play.html');
const bundle = path.join(root, 'js', 'bundle.js');

if (!fs.existsSync(gameHtml) || !fs.existsSync(bundle)) {
  console.error('[itchio] Сначала выполните npm run build');
  process.exit(1);
}

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'js'), { recursive: true });
fs.copyFileSync(gameHtml, path.join(out, 'index.html'));
fs.copyFileSync(bundle, path.join(out, 'js', 'bundle.js'));

const readme = [
  'ЭМБЕРФОЛЛ — браузерная 3D-RPG',
  '',
  'Запуск: откройте index.html в современном браузере (Chrome, Edge, Firefox).',
  'Интернет не требуется: одиночный режим работает локально.',
  '',
  'Управление:',
  '  WASD — движение',
  '  Мышь — камера / прицел',
  '  ЛКМ или J — атака',
  '  ПКМ или K — магия',
  '  E — взаимодействие, Q — зелье',
  '  R / F / 3 — способности, P — PvP (в онлайне)',
  '',
  'Прогресс сохраняется в браузере (localStorage).',
  ''
].join('\r\n');
fs.writeFileSync(path.join(out, 'README.txt'), readme, 'utf8');

try { fs.unlinkSync(zip); } catch (e) { /* нет файла */ }

const ps = spawnSync('powershell', [
  '-NoProfile', '-Command',
  "Compress-Archive -Path '" + out + "/*' -DestinationPath '" + zip + "' -Force"
], { windowsHide: true, encoding: 'utf8' });

if (ps.status !== 0) {
  console.error('[itchio] Не удалось создать ZIP:', (ps.stderr || '').trim());
  process.exit(1);
}

console.log('[itchio] Папка: ' + out);
console.log('[itchio] Архив: ' + zip + ' (' + fs.statSync(zip).size + ' байт)');
