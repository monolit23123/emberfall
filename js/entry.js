// Точка сборки: импорты Three.js и постобработки запаковываются в один
// классический скрипт, чтобы игра открывалась двойным кликом без сервера.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

import './net.js';
import './game.js';

window.Game.init({
  THREE,
  post: { EffectComposer, RenderPass, UnrealBloomPass, OutputPass }
});
