/*
 * Копирует index.html и готовую сборку js/bundle.js в public/ для деплоя.
 * Запускается автоматически после `npm run build` (postbuild).
 */
'use strict';

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const pub = path.join(root, 'public');

fs.mkdirSync(path.join(pub, 'js'), { recursive: true });

function copy(src, dest) {
  const from = path.join(root, src);
  const to = path.join(pub, dest);
  if (!fs.existsSync(from)) throw new Error('Нет файла для копирования: ' + src);
  fs.copyFileSync(from, to);
  console.log('[sync] ' + src + ' → public/' + dest + ' (' + fs.statSync(to).size + ' байт)');
}

copy('index.html', 'index.html');
copy('download.html', 'download.html');
copy('play.html', 'play.html');
copy('Emberfall-Install.cmd', 'Emberfall-Install.cmd');
copy('js/bundle.js', 'js/bundle.js');
