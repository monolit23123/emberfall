/*
 * ЭМБЕРФОЛЛ — 3D RPG-прототип на Three.js
 * Всё игровое содержимое генерируется процедурно, без внешних ассетов.
 */
(function () {
  'use strict';

  var SAVE_KEY = 'emberfall_save_v1';

  // Режим игры: 'solo' (одиночка) или 'online' (доступ через веб-сервер).
  var gameMode = 'solo';

  window.Game = {
    init: function (deps) {
      var THREE = deps.THREE;
      var post = deps.post || null;
      // Сетевой клиент подключается из js/net.js (в сборке — рядом с игрой).
      var NET = window.EmberfallNet || null;

      // ------------------------------------------------------------------
      // Утилиты и DOM
      // ------------------------------------------------------------------
      var $ = function (id) { return document.getElementById(id); };
      var clamp = THREE.MathUtils.clamp;
      var lerp = THREE.MathUtils.lerp;
      var rand = function (a, b) { return a + Math.random() * (b - a); };
      var randInt = function (a, b) { return Math.floor(rand(a, b + 1)); };
      var pick = function (arr) { return arr[Math.floor(Math.random() * arr.length)]; };
      var TAU = Math.PI * 2;

      // Детерминированный шум чанков: один и тот же участок всегда выглядит одинаково.
      function hash2(x, z) {
        var h = Math.imul(x | 0, 374761393) ^ Math.imul(z | 0, 668265263);
        h = Math.imul(h ^ (h >>> 13), 1274126177);
        return (h ^ (h >>> 16)) >>> 0;
      }
      function chunkRng(cx, cz) {
        var s = hash2(cx, cz) || 1;
        return function () {
          s = (s + 0x6D2B79F5) >>> 0;
          var t = s;
          t = Math.imul(t ^ (t >>> 15), t | 1);
          t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
      }

      var canvas = $('view');
      canvas.tabIndex = 0; // чтобы клавиатура всегда попадала в игру, а не на кнопку меню
      var renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true, powerPreference: 'high-performance' });
      renderer.setSize(window.innerWidth, window.innerHeight);
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.15;
      renderer.outputColorSpace = THREE.SRGBColorSpace;

      // Качество графики: 0 — экономное, 1 — высокое, 2 — 4K (до 3840×2160).
      var QUALITY_KEY = 'emberfall_quality';
      var QUALITY_NAMES = ['Экономное', 'Высокое', '4K'];
      var quality = 0;
      try {
        var savedQuality = parseInt(localStorage.getItem(QUALITY_KEY), 10);
        if (savedQuality === 0 || savedQuality === 1 || savedQuality === 2) quality = savedQuality;
      } catch (e) {}

      function applyQuality(q, quiet) {
        quality = q;
        var w = window.innerWidth, h = window.innerHeight;
        var dpr = window.devicePixelRatio || 1;
        var ratio, shadowSize;
        if (q === 0) {
          ratio = Math.min(dpr, 1);
          shadowSize = 0;
        } else if (q === 2) {
          // 4K: на FullHD — 2× суперсэмплинг, на 4K-мониторе — нативный пиксель.
          var fit = Math.min(3840 / Math.max(1, w), 2160 / Math.max(1, h));
          ratio = Math.min(2.5, Math.max(1, fit));
          shadowSize = 2048;
        } else {
          ratio = Math.min(dpr, 1.5);
          shadowSize = 1024;
        }
        renderer.setPixelRatio(ratio);
        renderer.setSize(w, h);
        renderer.shadowMap.enabled = shadowSize > 0;
        if (shadowSize && sun.shadow.mapSize.x !== shadowSize) {
          sun.shadow.mapSize.set(shadowSize, shadowSize);
          if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
        }
        if (composer) {
          composer.setPixelRatio(ratio);
          composer.setSize(w, h);
        }
        if (bloom) {
          bloom.strength = q === 0 ? 0 : (q === 2 ? 0.55 : 0.35);
          bloom.radius = q === 0 ? 0 : 0.55;
          bloom.threshold = q === 0 ? 1 : 0.86;
        }
        var btnQuality = $('btnQuality');
        if (btnQuality) btnQuality.textContent = 'Качество: ' + QUALITY_NAMES[q];
        try { localStorage.setItem(QUALITY_KEY, String(q)); } catch (e) {}
        if (!quiet) {
          toast(q === 0 ? 'Экономное качество: без теней и bloom (максимум FPS)' :
                q === 1 ? 'Высокое качество: лёгкие тени и bloom' :
                '4K: высокий рендер (может лагать на слабом ПК)', 'cyan');
        }
      }

      var scene = new THREE.Scene();
      scene.fog = new THREE.FogExp2(0x26394b, 0.018);

      var camera = new THREE.PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.1, 600);
      camera.position.set(0, 8, 25);

      var composer = null;
      var bloom = null;
      if (post) {
        try {
          composer = new post.EffectComposer(renderer);
          composer.addPass(new post.RenderPass(scene, camera));
          bloom = new post.UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), 0.62, 0.65, 0.82);
          composer.addPass(bloom);
          composer.addPass(new post.OutputPass());
        } catch (e) {
          console.warn('Bloom init failed', e);
          composer = null;
        }
      }

      // ------------------------------------------------------------------
      // Ландшафт
      // ------------------------------------------------------------------
      // Три хранителя руин: разные модели, статы и способности.
      // У каждого есть арена и две фазы (фаза 2 включается на 50% HP).
      var BOSS_DEFS = [
        {
          kind: 'shade', name: 'Тень чащи', x: -22, z: -18,
          hp: 420, speed: 4.0, dmg: 16, xp: 180, gold: 120, color: 0xa56bff,
          ability: 'blink', sub: 'Фаза 1: рывки из тени · Фаза 2: веер клинков и призыв',
          arenaRadius: 18
        },
        {
          kind: 'ember', name: 'Пепельный голем', x: 20, z: -34,
          hp: 560, speed: 2.1, dmg: 20, xp: 220, gold: 150, color: 0xff8a3c,
          ability: 'fireball', sub: 'Фаза 1: огненные шары · Фаза 2: залп и огненное кольцо',
          arenaRadius: 20
        },
        {
          kind: 'warden', name: 'Древний страж', x: 0, z: -30,
          hp: 760, speed: 2.6, dmg: 22, xp: 320, gold: 220, color: 0xff5b70,
          ability: 'slam', sub: 'Фаза 1: ударная волна · Фаза 2: землетряс и ярость',
          arenaRadius: 22
        },
        {
          kind: 'birdmom', name: 'Мать-птица', x: -150, z: -120,
          hp: 680, speed: 3.1, dmg: 18, xp: 280, gold: 180, color: 0x9ad0ff,
          ability: 'gust', sub: 'Фаза 1: воздушные рывки · Фаза 2: птенцы и шквал перьев',
          arenaRadius: 20
        }
      ];

      var VILLAGE = { x: 70, z: 24 };
      var DUNGEONS = [
        {
          name: 'Катакомбы забытого стража',
          ex: -62, ez: -46, ix: 320, iz: -20, radius: 21,
          reward: 140, sub: 'Мини-босс: Тень подземелья',
          bossType: 'shade', bossName: 'Тень подземелья', bossColor: 0xa56bff
        },
        {
          name: 'Ледяной склеп',
          ex: 95, ez: -78, ix: 320, iz: 120, radius: 20,
          reward: 180, sub: 'Мини-босс: Ледяной голем',
          bossType: 'golem', bossName: 'Ледяной голем', bossColor: 0x8fd8ff
        },
        {
          name: 'Пещера берсерка',
          ex: -118, ez: 62, ix: 320, iz: 260, radius: 20,
          reward: 200, sub: 'Мини-босс: Вождь орков',
          bossType: 'orc', bossName: 'Вождь орков', bossColor: 0x9fd36a
        },
        {
          name: 'Святилище пепла',
          ex: 130, ez: 86, ix: 320, iz: 400, radius: 20,
          reward: 240, sub: 'Мини-босс: Пепельный жрец',
          bossType: 'ember', bossName: 'Пепельный жрец', bossColor: 0xff8a4a
        },
        {
          name: 'Гробница короля',
          ex: -10, ez: -150, ix: 320, iz: 540, radius: 22,
          reward: 280, sub: 'Мини-босс: Древний король',
          bossType: 'warden', bossName: 'Древний король', bossColor: 0xd46aff
        }
      ];
      var dungeonCleared = [false, false, false, false, false];

      // Биомы определяются по координатам мира: у каждой зоны свой цвет и обитатели.
      function biomeAt(x, z) {
        var dVillage = Math.hypot(x - VILLAGE.x, z - VILLAGE.z);
        if (dVillage < 34) return 'meadow';
        var dSpawn = Math.hypot(x, z - 8);
        if (dSpawn < 40) return 'meadow';
        var dBoss = Math.hypot(x, z + 30);
        if (dBoss < 42) return 'ash';
        var n = Math.sin(x * 0.018 + 1.7) + Math.cos(z * 0.021 - 0.4) + Math.sin((x + z) * 0.009);
        if (n > 1.15) return 'frost';
        if (n < -0.75) return 'forest';
        return 'meadow';
      }
      function biomeName(id) {
        if (id === 'ash') return 'Пепельные земли';
        if (id === 'forest') return 'Тёмный лес';
        if (id === 'frost') return 'Морозная долина';
        return 'Луга Эмберфолла';
      }
      function biomeInfo(id) {
        if (id === 'ash') {
          return {
            name: 'Пепельные земли',
            groundA: 0x5a473d, groundB: 0x7a5a44, dirt: 0x6b4a35, rock: 0x5a4f4a,
            grass: 0x6a5a3a, grassAlt: 0x8a6a46, flower: 0xff7a4a, flowerAlt: 0xffc06a,
            leaf: [0x7a5a3a, 0x8a6a42, 0x5e4a32], bush: [0x6a4a32, 0x7a5a3a],
            treeDensity: 0.35, grassDensity: 0.45, flowerDensity: 0.25, fog: 0x3a2a24
          };
        }
        if (id === 'forest') {
          return {
            name: 'Тёмный лес',
            groundA: 0x2f5a33, groundB: 0x4f7a3a, dirt: 0x5a4a35, rock: 0x55605a,
            grass: 0x3e7a3a, grassAlt: 0x5f8f45, flower: 0xb57dff, flowerAlt: 0x7fd0ff,
            leaf: [0x1f5a2a, 0x2f6f34, 0x3e7d3e], bush: [0x2a5a2f, 0x3a6a36],
            treeDensity: 1.7, grassDensity: 1.1, flowerDensity: 0.7, fog: 0x1c2d22
          };
        }
        if (id === 'frost') {
          return {
            name: 'Морозная долина',
            groundA: 0x708a96, groundB: 0x9ab5bf, dirt: 0x7a7f83, rock: 0x8f9aa3,
            grass: 0x8fb8c4, grassAlt: 0xb8d8df, flower: 0xbfe8ff, flowerAlt: 0xe8fbff,
            leaf: [0x7fa6b4, 0x9ec0c8, 0x6e95a3], bush: [0x86aab6, 0xa6c6cf],
            treeDensity: 0.7, grassDensity: 0.55, flowerDensity: 0.5, fog: 0x7a98ad
          };
        }
        return {
          name: 'Луга Эмберфолла',
          groundA: 0x416b3c, groundB: 0x658a48, dirt: 0x6f5c42, rock: 0x4c5559,
          grass: 0x4f8a42, grassAlt: 0x7aa64e, flower: 0xffd37a, flowerAlt: 0x8de8ff,
          leaf: [0x355f32, 0x4d7a3f, 0x6a8e46], bush: [0x3f6a3a, 0x5a8346],
          treeDensity: 1.0, grassDensity: 1.0, flowerDensity: 1.0, fog: 0x223344
        };
      }

      function terrainY(x, z) {
        return (Math.sin(x * 0.11) * Math.cos(z * 0.095) * 0.75 +
                Math.sin((x + z) * 0.048) * 1.05 +
                Math.cos(x * 0.031 - z * 0.067) * 0.85) * 0.55;
      }
      function groundY(x, z) {
        var y = terrainY(x, z);
        var d = Math.hypot(x, z);
        if (d < 18) y *= 0.1 + 0.9 * Math.pow(d / 18, 2);
        // Площадка алтаря
        var bd = Math.hypot(x, z + 30);
        if (bd < 7) y = lerp(0.3, y, clamp((bd - 4.5) / 2.5, 0, 1));
        // Ровная площадка деревни
        var vd = Math.hypot(x - VILLAGE.x, z - VILLAGE.z);
        if (vd < 28) {
          var vy = terrainY(VILLAGE.x, VILLAGE.z);
          y = lerp(vy, y, clamp((vd - 20) / 8, 0, 1));
        }
        // Пол подземелья
        for (var q = 0; q < DUNGEONS.length; q++) {
          var du = DUNGEONS[q];
          var dd = Math.hypot(x - du.ix, z - du.iz);
          if (dd < du.radius + 4) {
            var dy = terrainY(du.ix, du.iz);
            y = lerp(dy, y, clamp((dd - du.radius) / 4, 0, 1));
          }
        }
        return y;
      }

      // Небо
      var skyMat = new THREE.ShaderMaterial({
        side: THREE.BackSide, depthWrite: false,
        uniforms: {
          top: { value: new THREE.Color(0x0b1a35) },
          mid: { value: new THREE.Color(0x2b4d6b) },
          bot: { value: new THREE.Color(0x8c7a68) }
        },
        vertexShader: [
          'varying vec3 vPos;',
          'void main(){ vPos = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }'
        ].join('\n'),
        fragmentShader: [
          'uniform vec3 top; uniform vec3 mid; uniform vec3 bot; varying vec3 vPos;',
          'void main(){',
          '  float h = normalize(vPos).y;',
          '  vec3 c = mix(bot, mid, smoothstep(-0.18, 0.22, h));',
          '  c = mix(c, top, smoothstep(0.12, 0.78, h));',
          '  gl_FragColor = vec4(c, 1.0);',
          '}'
        ].join('\n')
      });
      var skyMesh = new THREE.Mesh(new THREE.SphereGeometry(320, 32, 16), skyMat);
      scene.add(skyMesh);

      function glowTexture() {
        var c = document.createElement('canvas');
        c.width = c.height = 64;
        var ctx = c.getContext('2d');
        var g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
        g.addColorStop(0, 'rgba(255,255,255,1)');
        g.addColorStop(0.25, 'rgba(255,255,255,0.65)');
        g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, 64, 64);
        var t = new THREE.CanvasTexture(c);
        t.colorSpace = THREE.SRGBColorSpace;
        return t;
      }
      var glowTex = glowTexture();

      // Свет
      var hemi = new THREE.HemisphereLight(0xa9cdff, 0x2b2a1f, 1.25);
      scene.add(hemi);
      var sun = new THREE.DirectionalLight(0xffd9a8, 2.4);
      sun.position.set(34, 52, 18);
      sun.castShadow = true;
      sun.shadow.mapSize.set(2048, 2048);
      sun.shadow.camera.near = 1;
      sun.shadow.camera.far = 150;
      sun.shadow.camera.left = -55;
      sun.shadow.camera.right = 55;
      sun.shadow.camera.top = 55;
      sun.shadow.camera.bottom = -55;
      sun.shadow.bias = -0.0004;
      sun.shadow.normalBias = 0.025;
      scene.add(sun);
      scene.add(sun.target);

      var sunSprite = new THREE.Sprite(new THREE.SpriteMaterial({
        map: glowTex, color: 0xffe4b0, transparent: true, blending: THREE.AdditiveBlending,
        depthWrite: false, opacity: 0.7, fog: false
      }));
      sunSprite.position.set(170, 130, 90);
      sunSprite.scale.set(70, 70, 1);
      scene.add(sunSprite);

      // Земля, трава и растительность теперь создаются чанками вокруг игрока
      // (менеджер чанков объявлен ниже, сразу после материалов).


      // ------------------------------------------------------------------
      // Декорации мира
      // ------------------------------------------------------------------
      var barkMat = new THREE.MeshStandardMaterial({ color: 0x513c2e, roughness: 1, flatShading: true });
      var leafMats = [
        new THREE.MeshStandardMaterial({ color: 0x2f5d3b, roughness: 0.95, flatShading: true }),
        new THREE.MeshStandardMaterial({ color: 0x3b6c43, roughness: 0.95, flatShading: true }),
        new THREE.MeshStandardMaterial({ color: 0x4a7747, roughness: 0.95, flatShading: true }),
        new THREE.MeshStandardMaterial({ color: 0x27523a, roughness: 0.95, flatShading: true })
      ];
      var rockMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, flatShading: true });

      // ------------------------------------------------------------------
      // Бесконечный мир: чанки 96×96, вокруг игрока держим 3×3.
      // ------------------------------------------------------------------
      var CHUNK = 96;
      var CHUNK_HALF = CHUNK / 2;
      var CHUNK_SEG = 32;
      var chunks = {};
      var lastCx = 999, lastCz = 999;
      var dummy = new THREE.Object3D();
      var gcol = new THREE.Color();
      var tmpC = new THREE.Color();
      var wind = { value: 0 };
      var cA = new THREE.Color(0x416b3c), cB = new THREE.Color(0x658a48);
      var cDirt = new THREE.Color(0x6f5c42), cRock = new THREE.Color(0x4c5559);

      var terrainMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.97, metalness: 0 });
      var bladeGeo = new THREE.PlaneGeometry(0.2, 0.85, 1, 3);
      bladeGeo.translate(0, 0.42, 0);
      var grassMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, side: THREE.DoubleSide });
      grassMat.onBeforeCompile = function (sh) {
        sh.uniforms.uTime = wind;
        sh.vertexShader = sh.vertexShader
          .replace('#include <common>', '#include <common>\nuniform float uTime;')
          .replace('#include <begin_vertex>', [
            '#include <begin_vertex>',
            '#ifdef USE_INSTANCING',
            '  float wx = instanceMatrix[3].x; float wz = instanceMatrix[3].z;',
            '  float s = sin(uTime * 1.4 + wx * 0.22 + wz * 0.17);',
            '  transformed.x += s * 0.16 * max(position.y, 0.0);',
            '  transformed.z += cos(uTime * 1.1 + wz * 0.19) * 0.09 * max(position.y, 0.0);',
            '#endif'
          ].join('\n'));
      };
      var flowerGeo = new THREE.PlaneGeometry(0.13, 0.3);
      flowerGeo.translate(0, 0.15, 0);
      var flowerMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, side: THREE.DoubleSide });
      var trunkGeo = new THREE.CylinderGeometry(0.2, 0.38, 2.8, 6);
      var foliageGeo = new THREE.IcosahedronGeometry(1, 0);
      var foliageMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, flatShading: true });
      var rockGeo = new THREE.DodecahedronGeometry(1, 0);
      var bushGeo = new THREE.IcosahedronGeometry(1, 0);
      var bushMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, flatShading: true });

      function specialBlocked(x, z, pad) {
        if (Math.hypot(x, z + 30) < 14 + pad) return true;
        if (Math.abs(x) < 6 + pad && z > -34 - pad && z < 16 + pad &&
            hash2(Math.round(x), Math.round(z)) % 10 < 8) return true;
        if (Math.hypot(x - 23, z - 9) < 10 + pad) return true;
        for (var b = 0; b < BOSS_DEFS.length; b++) {
          if (Math.hypot(x - BOSS_DEFS[b].x, z - BOSS_DEFS[b].z) < 7 + pad) return true;
        }
        for (var d = 0; d < DUNGEONS.length; d++) {
          if (Math.hypot(x - DUNGEONS[d].ix, z - DUNGEONS[d].iz) < DUNGEONS[d].radius + 3 + pad) return true;
          if (Math.hypot(x - DUNGEONS[d].ex, z - DUNGEONS[d].ez) < 5 + pad) return true;
        }
        if (Math.hypot(x - VILLAGE.x, z - VILLAGE.z) < 27 + pad) return true;
        return false;
      }
      function scatterPos(rng, cx, cz, pad) {
        var lx = 0, lz = 0, tries = 0;
        do {
          lx = (rng() * 2 - 1) * CHUNK_HALF;
          lz = (rng() * 2 - 1) * CHUNK_HALF;
          tries++;
        } while (specialBlocked(cx * CHUNK + lx, cz * CHUNK + lz, pad) && tries < 12);
        return { x: lx, z: lz };
      }

      function createChunk(cx, cz) {
        var group = new THREE.Group();
        group.position.set(cx * CHUNK, 0, cz * CHUNK);
        var rng = chunkRng(cx, cz);
        var centerBiome = biomeAt(cx * CHUNK, cz * CHUNK);
        var bi = biomeInfo(centerBiome);

        // Рельеф с аналитическими нормалями — швы между чанками не видны.
        var geo = new THREE.PlaneGeometry(CHUNK, CHUNK, CHUNK_SEG, CHUNK_SEG);
        geo.rotateX(-Math.PI / 2);
        var pa = geo.attributes.position;
        var normals = new Float32Array(pa.count * 3);
        var cols = new Float32Array(pa.count * 3);
        for (var i = 0; i < pa.count; i++) {
          var lx = pa.getX(i), lz = pa.getZ(i);
          var wx = cx * CHUNK + lx, wz = cz * CHUNK + lz;
          var h = groundY(wx, wz);
          pa.setY(i, h);
          var e = 0.6;
          var dx = groundY(wx + e, wz) - groundY(wx - e, wz);
          var dz = groundY(wx, wz + e) - groundY(wx, wz - e);
          var nx = -dx, ny = 2 * e, nz = -dz;
          var inv = 1 / Math.hypot(nx, ny, nz);
          normals[i * 3] = nx * inv; normals[i * 3 + 1] = ny * inv; normals[i * 3 + 2] = nz * inv;
          var b = biomeAt(wx, wz);
          var bb = biomeInfo(b);
          var n = Math.sin(wx * 0.28) * Math.cos(wz * 0.23) * 0.5 + 0.5;
          tmpC.setHex(bb.groundA).lerp(gcol.setHex(bb.groundB), n);
          var dh = Math.hypot(wx, wz);
          if (dh < 11) tmpC.lerp(gcol.setHex(bb.dirt), 0.45 * (1 - dh / 11));
          if (h > 0.85) tmpC.lerp(gcol.setHex(bb.rock), clamp((h - 0.85) / 0.9, 0, 0.7));
          // Пепельные земли чуть темнее у арены.
          if (b === 'ash') tmpC.multiplyScalar(0.92);
          cols[i * 3] = tmpC.r; cols[i * 3 + 1] = tmpC.g; cols[i * 3 + 2] = tmpC.b;
        }
        geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
        geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
        var terrain = new THREE.Mesh(geo, terrainMat);
        terrain.receiveShadow = true;
        group.add(terrain);

        // Трава
        var GRASS_N = Math.floor(280 * bi.grassDensity);
        var grass = new THREE.InstancedMesh(bladeGeo, grassMat, GRASS_N);
        for (var gi = 0; gi < GRASS_N; gi++) {
          var gp = scatterPos(rng, cx, cz, 0);
          var gwx = cx * CHUNK + gp.x, gwz = cz * CHUNK + gp.z;
          var gb = biomeInfo(biomeAt(gwx, gwz));
          dummy.position.set(gp.x, groundY(gwx, gwz) - 0.05, gp.z);
          dummy.rotation.set(0, rng() * TAU, 0);
          var gs = 0.55 + rng() * 0.95;
          dummy.scale.set(gs, gs * (0.8 + rng() * 0.55), gs);
          dummy.updateMatrix(); grass.setMatrixAt(gi, dummy.matrix);
          gcol.setHex(rng() < 0.5 ? gb.grass : gb.grassAlt);
          gcol.offsetHSL((rng() - 0.5) * 0.04, (rng() - 0.5) * 0.08, (rng() - 0.5) * 0.08);
          grass.setColorAt(gi, gcol);
        }
        grass.instanceMatrix.needsUpdate = true;
        if (grass.instanceColor) grass.instanceColor.needsUpdate = true;
        grass.frustumCulled = false;
        group.add(grass);

        // Цветы / светящиеся крупинки (в пепельном биоме — искры).
        var FLOWER_N = Math.floor(150 * bi.flowerDensity);
        var flowers = new THREE.InstancedMesh(flowerGeo, flowerMat, FLOWER_N);
        for (var fl = 0; fl < FLOWER_N; fl++) {
          var fp = scatterPos(rng, cx, cz, 0);
          var fwx = cx * CHUNK + fp.x, fwz = cz * CHUNK + fp.z;
          var fb = biomeInfo(biomeAt(fwx, fwz));
          dummy.position.set(fp.x, groundY(fwx, fwz) - 0.02, fp.z);
          dummy.rotation.set(0, rng() * TAU, 0);
          dummy.scale.setScalar(0.6 + rng() * 0.7);
          dummy.updateMatrix(); flowers.setMatrixAt(fl, dummy.matrix);
          gcol.setHex(rng() < 0.5 ? fb.flower : fb.flowerAlt);
          flowers.setColorAt(fl, gcol);
        }
        flowers.instanceMatrix.needsUpdate = true;
        if (flowers.instanceColor) flowers.instanceColor.needsUpdate = true;
        flowers.frustumCulled = false;
        group.add(flowers);

        // Деревья: ствол + три яруса листвы инстансами.
        var TREE_N = Math.max(2, Math.floor(7 * bi.treeDensity));
        var treePos = [];
        for (var t = 0; t < TREE_N; t++) treePos.push(scatterPos(rng, cx, cz, 11));
        var trunks = new THREE.InstancedMesh(trunkGeo, barkMat, TREE_N);
        var foliage = new THREE.InstancedMesh(foliageGeo, foliageMat, TREE_N * 3);
        for (var ti = 0; ti < TREE_N; ti++) {
          var tp = treePos[ti];
          var twx = cx * CHUNK + tp.x, twz = cz * CHUNK + tp.z;
          var tb = biomeInfo(biomeAt(twx, twz));
          var gy = groundY(twx, twz);
          var ts = 0.8 + rng() * 0.85;
          dummy.position.set(tp.x, gy, tp.z);
          dummy.rotation.set(0, rng() * TAU, 0);
          dummy.scale.setScalar(ts);
          dummy.updateMatrix(); trunks.setMatrixAt(ti, dummy.matrix);
          for (var k = 0; k < 3; k++) {
            var fr = (1.55 - k * 0.28) * ts;
            dummy.position.set(tp.x + (rng() * 2 - 1) * 0.3 * ts,
                               gy + (2.7 + k * 0.85) * ts,
                               tp.z + (rng() * 2 - 1) * 0.3 * ts);
            dummy.rotation.set(rng() * 3, rng() * 3, rng() * 3);
            dummy.scale.set(fr, fr * (0.75 + rng() * 0.3), fr);
            dummy.updateMatrix(); foliage.setMatrixAt(ti * 3 + k, dummy.matrix);
            gcol.setHex(tb.leaf[Math.floor(rng() * tb.leaf.length)]);
            foliage.setColorAt(ti * 3 + k, gcol);
          }
        }
        trunks.instanceMatrix.needsUpdate = true;
        foliage.instanceMatrix.needsUpdate = true;
        if (foliage.instanceColor) foliage.instanceColor.needsUpdate = true;
        trunks.castShadow = true; foliage.castShadow = true;
        group.add(trunks); group.add(foliage);

        // Камни
        var ROCK_N = Math.floor(11 * (centerBiome === 'ash' ? 1.8 : (centerBiome === 'frost' ? 1.3 : 1)));
        var rocks = new THREE.InstancedMesh(rockGeo, rockMat, ROCK_N);
        for (var ri = 0; ri < ROCK_N; ri++) {
          var rp = scatterPos(rng, cx, cz, 2);
          var rwx = cx * CHUNK + rp.x, rwz = cz * CHUNK + rp.z;
          var rb = biomeInfo(biomeAt(rwx, rwz));
          var rs = 0.35 + rng() * 1.15;
          dummy.position.set(rp.x, groundY(rwx, rwz) + 0.2 * rs, rp.z);
          dummy.rotation.set(rng() * 3, rng() * 3, rng() * 3);
          dummy.scale.set(rs, rs * (0.5 + rng() * 0.4), rs);
          dummy.updateMatrix(); rocks.setMatrixAt(ri, dummy.matrix);
          gcol.setHex(rb.rock).offsetHSL(0, 0, (rng() - 0.5) * 0.08);
          rocks.setColorAt(ri, gcol);
        }
        rocks.instanceMatrix.needsUpdate = true;
        if (rocks.instanceColor) rocks.instanceColor.needsUpdate = true;
        rocks.castShadow = true; rocks.receiveShadow = true;
        group.add(rocks);

        // Кусты
        var BUSH_N = Math.floor(14 * (centerBiome === 'forest' ? 1.5 : (centerBiome === 'ash' ? 0.4 : 1)));
        var bushes = new THREE.InstancedMesh(bushGeo, bushMat, BUSH_N);
        for (var bi2 = 0; bi2 < BUSH_N; bi2++) {
          var bp = scatterPos(rng, cx, cz, 2);
          var bwx = cx * CHUNK + bp.x, bwz = cz * CHUNK + bp.z;
          var bb2 = biomeInfo(biomeAt(bwx, bwz));
          var bs = 0.5 + rng() * 0.7;
          dummy.position.set(bp.x, groundY(bwx, bwz) + 0.35 * bs, bp.z);
          dummy.rotation.set(0, rng() * TAU, 0);
          dummy.scale.set(bs, bs * 0.7, bs);
          dummy.updateMatrix(); bushes.setMatrixAt(bi2, dummy.matrix);
          gcol.setHex(bb2.bush[Math.floor(rng() * bb2.bush.length)]);
          bushes.setColorAt(bi2, gcol);
        }
        bushes.instanceMatrix.needsUpdate = true;
        if (bushes.instanceColor) bushes.instanceColor.needsUpdate = true;
        bushes.castShadow = true;
        group.add(bushes);

        scene.add(group);
        return { group: group, terrain: terrain };
      }

      function removeChunk(key) {
        var ch = chunks[key];
        if (!ch) return;
        scene.remove(ch.group);
        ch.group.traverse(function (o) {
          if (o.isInstancedMesh) o.dispose();
          if (o === ch.terrain) o.geometry.dispose();
        });
        delete chunks[key];
      }

      function updateChunks(force) {
        var pcx = Math.floor(player.pos.x / CHUNK);
        var pcz = Math.floor(player.pos.z / CHUNK);
        if (!force && pcx === lastCx && pcz === lastCz) return;
        lastCx = pcx; lastCz = pcz;
        var wanted = {};
        for (var dx = -1; dx <= 1; dx++) {
          for (var dz = -1; dz <= 1; dz++) {
            var cx = pcx + dx, cz = pcz + dz;
            var key = cx + ',' + cz;
            wanted[key] = true;
            if (!chunks[key]) chunks[key] = createChunk(cx, cz);
          }
        }
        for (var k in chunks) if (!wanted[k]) removeChunk(k);
      }


      // Пруд
      var pond = new THREE.Mesh(
        new THREE.CircleGeometry(8.5, 48),
        new THREE.MeshStandardMaterial({
          color: 0x1d6b7d, emissive: 0x0b3038, emissiveIntensity: 0.6,
          roughness: 0.18, metalness: 0.35, transparent: true, opacity: 0.88
        })
      );
      pond.rotation.x = -Math.PI / 2;
      pond.position.set(23, groundY(23, 9) + 0.06, 9);
      scene.add(pond);
      var pondRing = new THREE.Mesh(
        new THREE.RingGeometry(8.4, 9.6, 48),
        new THREE.MeshStandardMaterial({ color: 0x5a5342, roughness: 1, side: THREE.DoubleSide })
      );
      pondRing.rotation.x = -Math.PI / 2;
      pondRing.position.set(23, groundY(23, 9) + 0.04, 9);
      pondRing.receiveShadow = true;
      scene.add(pondRing);

      // Кристаллы
      var crystalGroups = [];
      function makeCrystals(x, z, scale, color) {
        var g = new THREE.Group();
        var mat = new THREE.MeshStandardMaterial({
          color: color, emissive: color, emissiveIntensity: 1.7,
          roughness: 0.12, metalness: 0.2, transparent: true, opacity: 0.92
        });
        for (var c = 0; c < 6; c++) {
          var sh = new THREE.Mesh(new THREE.OctahedronGeometry(rand(0.28, 0.52), 0), mat);
          sh.position.set(rand(-1, 1), rand(0.35, 1.5), rand(-1, 1));
          sh.scale.set(rand(0.5, 0.9), rand(1.5, 3.1), rand(0.5, 0.9));
          sh.rotation.z = rand(-0.35, 0.35);
          sh.castShadow = true; g.add(sh);
        }
        g.position.set(x, groundY(x, z), z);
        g.scale.setScalar(scale);
        scene.add(g);
        var pl = new THREE.PointLight(color, 2.2, 12, 2);
        pl.position.set(x, groundY(x, z) + 1.6, z);
        scene.add(pl);
        crystalGroups.push({ group: g, light: pl, phase: rand(0, TAU) });
      }
      makeCrystals(-14, -22, 1.1, 0x64d9ff);
      makeCrystals(17, -34, 0.85, 0x64d9ff);
      makeCrystals(-24, 4, 0.75, 0xa78bff);
      makeCrystals(10, -27, 0.6, 0x64d9ff);

      // Руины и алтарь
      var stoneMat = new THREE.MeshStandardMaterial({ color: 0x77766d, roughness: 0.95, flatShading: true });
      var stoneDark = new THREE.MeshStandardMaterial({ color: 0x4e504d, roughness: 1, flatShading: true });
      for (var p = 0; p < 12; p++) {
        var a = (p / 12) * TAU;
        var px = Math.cos(a) * 11.5, pz = -30 + Math.sin(a) * 11.5;
        var tall = rand(2.2, 5.2);
        var pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.78, tall, 8), p % 3 === 0 ? stoneDark : stoneMat);
        pillar.position.set(px, groundY(px, pz) + tall / 2, pz);
        pillar.rotation.z = rand(-0.09, 0.09);
        pillar.castShadow = true; pillar.receiveShadow = true;
        scene.add(pillar);
        if (p % 2 === 0) {
          var cap = new THREE.Mesh(new THREE.BoxGeometry(2, 0.45, 2), stoneMat);
          cap.position.set(px, groundY(px, pz) + tall + 0.2, pz);
          cap.rotation.y = rand(0, 1);
          cap.castShadow = true; scene.add(cap);
        }
      }
      var altar = new THREE.Group();
      var base = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 3.8, 0.8, 10), stoneDark);
      base.position.y = 0.4; base.receiveShadow = true; base.castShadow = true; altar.add(base);
      var altarTop = new THREE.Mesh(new THREE.CylinderGeometry(2.5, 2.8, 0.35, 10), stoneMat);
      altarTop.position.y = 0.95; altarTop.receiveShadow = true; altar.add(altarTop);
      var rune = new THREE.Mesh(
        new THREE.TorusGeometry(1.85, 0.06, 8, 48),
        new THREE.MeshBasicMaterial({ color: 0x8d5bff, transparent: true, opacity: 0.9 })
      );
      rune.rotation.x = -Math.PI / 2; rune.position.y = 1.16; altar.add(rune);
      var altarCrystal = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.75, 0),
        new THREE.MeshStandardMaterial({ color: 0xa473ff, emissive: 0x6028d0, emissiveIntensity: 2, roughness: 0.2 })
      );
      altarCrystal.position.y = 2.4; altar.add(altarCrystal);
      altar.position.set(0, groundY(0, -30), -30);
      scene.add(altar);
      var altarLight = new THREE.PointLight(0x8b5cff, 3, 16, 2);
      altarLight.position.set(0, 3, -30);
      scene.add(altarLight);

      // ------------------------------------------------------------------
      // Детализация: дорога, стены, могилы, факелы, грибы, цветы, руины
      // ------------------------------------------------------------------
      var brazierFlames = [];
      var altarShards = [];

      var pathMat = new THREE.MeshStandardMaterial({ color: 0x777163, roughness: 1, flatShading: true });
      for (var ps = 0; ps < 35; ps++) {
        var pz = 13 - ps * 1.35;
        var px = Math.sin(ps * 0.55) * 0.32 + rand(-0.2, 0.2);
        var pstone = new THREE.Mesh(new THREE.BoxGeometry(rand(1.3, 2.0), 0.12, rand(0.75, 1.3)), pathMat);
        pstone.position.set(px, groundY(px, pz) + 0.03, pz);
        pstone.rotation.y = rand(-0.15, 0.15);
        pstone.receiveShadow = true;
        scene.add(pstone);
      }

      for (var w = 0; w < 14; w++) {
        var wa = (w / 14) * TAU;
        var wx = Math.cos(wa) * 14.5, wz = -30 + Math.sin(wa) * 14.5;
        if (Math.abs(wx) < 3.5 && wz > -34) continue; // проход к алтарю
        var wh = rand(1.0, 2.9);
        var wall = new THREE.Mesh(new THREE.BoxGeometry(rand(2.4, 4.6), wh, 0.85), w % 3 === 0 ? stoneDark : stoneMat);
        wall.position.set(wx, groundY(wx, wz) + wh / 2, wz);
        wall.rotation.y = -wa;
        wall.rotation.z = rand(-0.04, 0.04);
        wall.castShadow = true; wall.receiveShadow = true;
        scene.add(wall);
      }

      for (var gr = 0; gr < 24; gr++) {
        var ga = rand(0, TAU), grr = rand(16, 44);
        var gx2 = Math.cos(ga) * grr, gz2 = -12 + Math.sin(ga) * grr;
        if (Math.abs(gx2) < 4 && gz2 > -35 && gz2 < 16) continue;
        var tomb = new THREE.Group();
        var slab = new THREE.Mesh(new THREE.BoxGeometry(0.8, 1.25, 0.24), stoneMat);
        slab.position.y = 0.62; slab.castShadow = true; tomb.add(slab);
        var crossV = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.65, 0.03), stoneDark);
        crossV.position.set(0, 0.78, 0.14); tomb.add(crossV);
        var crossH = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.1, 0.03), stoneDark);
        crossH.position.set(0, 0.86, 0.14); tomb.add(crossH);
        tomb.position.set(gx2, groundY(gx2, gz2), gz2);
        tomb.rotation.y = rand(-0.5, 0.5); tomb.rotation.z = rand(-0.12, 0.12);
        scene.add(tomb);
      }

      var brazierPos = [[-6, -30], [6, -30], [0, -23], [0, -38]];
      for (var bp = 0; bp < brazierPos.length; bp++) {
        var bx = brazierPos[bp][0], bz = brazierPos[bp][1];
        var stand = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.34, 1.4, 7), stoneDark);
        stand.position.set(bx, groundY(bx, bz) + 0.7, bz);
        stand.castShadow = true; scene.add(stand);
        var bowl = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.32, 0.35, 9), stoneMat);
        bowl.position.set(bx, groundY(bx, bz) + 1.5, bz);
        bowl.castShadow = true; scene.add(bowl);
        var bf = new THREE.Mesh(new THREE.ConeGeometry(0.34, 1.0, 7), new THREE.MeshBasicMaterial({
          color: 0xffb457, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false
        }));
        bf.position.set(bx, groundY(bx, bz) + 2.0, bz);
        scene.add(bf);
        brazierFlames.push(bf);
        var bl = new THREE.PointLight(0xff9a4a, 2.4, 13, 2);
        bl.position.set(bx, groundY(bx, bz) + 2.1, bz);
        scene.add(bl);
      }

      // Светящиеся грибы у деревьев
      for (var mu = 0; mu < 46; mu++) {
        var ma = rand(0, TAU), mr = rand(9, 60);
        var mx = Math.cos(ma) * mr, mz = -10 + Math.sin(ma) * mr;
        var mcol = Math.random() < 0.55 ? 0x6be4ff : 0xb78bff;
        var cluster = new THREE.Group();
        for (var mk = 0; mk < randInt(2, 4); mk++) {
          var st2 = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.07, rand(0.2, 0.45), 5),
            new THREE.MeshStandardMaterial({ color: 0xd9d2bc, roughness: 1 }));
          st2.position.set(rand(-0.3, 0.3), 0.15, rand(-0.3, 0.3)); cluster.add(st2);
          var cap = new THREE.Mesh(new THREE.SphereGeometry(rand(0.13, 0.25), 8, 6, 0, TAU, 0, Math.PI / 2),
            new THREE.MeshStandardMaterial({ color: mcol, emissive: mcol, emissiveIntensity: 2.2, roughness: 0.4 }));
          cap.position.copy(st2.position); cap.position.y += 0.28; cluster.add(cap);
        }
        cluster.position.set(mx, groundY(mx, mz), mz);
        scene.add(cluster);
      }

      // Полевые цветы теперь создаются вместе с чанками.

      // Поваленные бревна и кусты
      for (var lg = 0; lg < 16; lg++) {
        var lx = rand(-55, 55), lz = rand(-55, 35);
        var log = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.28, rand(2.2, 4.5), 7), barkMat);
        log.rotation.set(Math.PI / 2 + rand(-0.1, 0.1), rand(0, TAU), 0);
        log.position.set(lx, groundY(lx, lz) + 0.22, lz);
        log.castShadow = true; scene.add(log);
      }
      for (var bs = 0; bs < 28; bs++) {
        var sx = rand(-58, 58), sz = rand(-58, 38);
        var bush = new THREE.Mesh(new THREE.IcosahedronGeometry(rand(0.5, 1.1), 0), pick(leafMats));
        bush.position.set(sx, groundY(sx, sz) + 0.35, sz);
        bush.scale.y = 0.7; bush.castShadow = true; scene.add(bush);
      }

      // Дополнительные руны и осколки вокруг алтаря
      var rune2 = new THREE.Mesh(new THREE.TorusGeometry(2.9, 0.035, 6, 56),
        new THREE.MeshBasicMaterial({ color: 0xa473ff, transparent: true, opacity: 0.45 }));
      rune2.rotation.x = -Math.PI / 2; rune2.position.set(0, groundY(0, -30) + 1.05, -30);
      scene.add(rune2);
      for (var as = 0; as < 8; as++) {
        var shard = new THREE.Mesh(new THREE.OctahedronGeometry(rand(0.12, 0.22), 0),
          new THREE.MeshStandardMaterial({ color: 0xc39aff, emissive: 0x7b3be0, emissiveIntensity: 2.2, roughness: 0.25 }));
        scene.add(shard); altarShards.push(shard);
      }

      // Костёр
      var fireGroup = new THREE.Group();
      for (var l = 0; l < 6; l++) {
        var log = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.14, 1.5, 6), barkMat);
        log.rotation.z = Math.PI / 2;
        log.rotation.y = (l / 6) * TAU;
        log.position.y = 0.16;
        log.castShadow = true; fireGroup.add(log);
      }
      var flame1 = new THREE.Mesh(new THREE.ConeGeometry(0.45, 1.5, 7), new THREE.MeshBasicMaterial({ color: 0xff9a3c, transparent: true, opacity: 0.9 }));
      flame1.position.y = 0.85; fireGroup.add(flame1);
      var flame2 = new THREE.Mesh(new THREE.ConeGeometry(0.26, 1.0, 7), new THREE.MeshBasicMaterial({ color: 0xffe6a0 }));
      flame2.position.y = 0.75; fireGroup.add(flame2);
      fireGroup.position.set(0, groundY(0, 14), 14);
      scene.add(fireGroup);
      var fireLight = new THREE.PointLight(0xff8f40, 3.5, 18, 2);
      fireLight.position.set(0, groundY(0, 14) + 1.2, 14);
      scene.add(fireLight);

      // Светлячки
      var FF_COUNT = 280;
      var ffPos = new Float32Array(FF_COUNT * 3);
      var ffBase = new Float32Array(FF_COUNT * 3);
      var ffCol = new Float32Array(FF_COUNT * 3);
      for (var f = 0; f < FF_COUNT; f++) {
        var fx = rand(-45, 45), fz = rand(-50, 35);
        ffBase[f * 3] = fx; ffBase[f * 3 + 1] = groundY(fx, fz) + rand(0.6, 5.5); ffBase[f * 3 + 2] = fz;
        ffPos[f * 3] = fx; ffPos[f * 3 + 1] = ffBase[f * 3 + 1]; ffPos[f * 3 + 2] = fz;
        var cc = Math.random() < 0.25 ? new THREE.Color(0xffd98a) : new THREE.Color(0x8de8ff);
        ffCol[f * 3] = cc.r; ffCol[f * 3 + 1] = cc.g; ffCol[f * 3 + 2] = cc.b;
      }
      var ffGeo = new THREE.BufferGeometry();
      ffGeo.setAttribute('position', new THREE.BufferAttribute(ffPos, 3));
      ffGeo.setAttribute('color', new THREE.BufferAttribute(ffCol, 3));
      var fireflies = new THREE.Points(ffGeo, new THREE.PointsMaterial({
        size: 0.38, map: glowTex, vertexColors: true, transparent: true,
        blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true, opacity: 0.9
      }));
      fireflies.frustumCulled = false;
      scene.add(fireflies);

      // Птицы
      var birds = [];
      function makeBird() {
        var g = new THREE.Group();
        var bodyMat = new THREE.MeshStandardMaterial({ color: 0x6d7f8f, roughness: 0.8, flatShading: true });
        var wingMat = new THREE.MeshStandardMaterial({ color: 0x9fb3c7, roughness: 0.85, flatShading: true, side: THREE.DoubleSide });
        var body = new THREE.Mesh(new THREE.CapsuleGeometry(0.12, 0.42, 3, 6), bodyMat);
        body.rotation.z = Math.PI / 2;
        g.add(body);
        var head = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 8), bodyMat);
        head.position.set(0.28, 0.05, 0); g.add(head);
        var beak = new THREE.Mesh(new THREE.ConeGeometry(0.03, 0.12, 6), new THREE.MeshStandardMaterial({ color: 0xf2b45a, roughness: 0.7 }));
        beak.position.set(0.38, 0.04, 0); beak.rotation.z = -Math.PI / 2; g.add(beak);
        var wingL = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.02, 0.55), wingMat);
        wingL.position.set(-0.02, 0.02, 0.32); g.add(wingL);
        var wingR = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.02, 0.55), wingMat);
        wingR.position.set(-0.02, 0.02, -0.32); g.add(wingR);
        g.userData.wingL = wingL; g.userData.wingR = wingR;
        g.traverse(function (o) { o.castShadow = false; o.receiveShadow = false; });
        scene.add(g);
        return g;
      }
      function spawnBirds() {
        for (var i = 0; i < birds.length; i++) scene.remove(birds[i].mesh);
        birds.length = 0;
        var count = 10;
        for (var i = 0; i < count; i++) {
          var m = makeBird();
          var a = rand(0, TAU), r = rand(10, 60);
          birds.push({ mesh: m, a: a, r: r, h: rand(10, 18), speed: rand(0.25, 0.55), phase: rand(0, TAU), cx: player.pos.x, cz: player.pos.z });
          m.position.set(player.pos.x + Math.cos(a) * r, m.userData.h || 12, player.pos.z + Math.sin(a) * r);
        }
      }
      function updateBirds(dt) {
        if (!birds.length) return;
        for (var i = 0; i < birds.length; i++) {
          var b = birds[i];
          b.a += b.speed * dt * 0.35;
          b.cx = b.cx + (player.pos.x - b.cx) * Math.min(1, dt * 0.2);
          b.cz = b.cz + (player.pos.z - b.cz) * Math.min(1, dt * 0.2);
          var x = b.cx + Math.cos(b.a) * b.r;
          var z = b.cz + Math.sin(b.a) * b.r;
          var y = groundY(x, z) + b.h + Math.sin(time * 1.2 + b.phase) * 0.8;
          b.mesh.position.set(x, y, z);
          b.mesh.rotation.y = -b.a + Math.PI / 2;
          var flap = Math.sin(time * 8 + b.phase) * 0.55;
          b.mesh.userData.wingL.rotation.x = flap;
          b.mesh.userData.wingR.rotation.x = -flap;
        }
      }
      var ffCenter = new THREE.Vector2(0, 0);
      function reseedFireflies() {
        ffCenter.set(player.pos.x, player.pos.z);
        for (var f = 0; f < FF_COUNT; f++) {
          var fx = player.pos.x + rand(-45, 45), fz = player.pos.z + rand(-50, 35);
          ffBase[f * 3] = fx;
          ffBase[f * 3 + 1] = groundY(fx, fz) + rand(0.6, 5.5);
          ffBase[f * 3 + 2] = fz;
          ffPos[f * 3] = fx;
          ffPos[f * 3 + 1] = ffBase[f * 3 + 1];
          ffPos[f * 3 + 2] = fz;
        }
        ffGeo.attributes.position.needsUpdate = true;
      }

      // ------------------------------------------------------------------
      // Модели персонажей
      // ------------------------------------------------------------------
      function mesh(geo, mat, shadow) {
        var m = new THREE.Mesh(geo, mat);
        m.castShadow = shadow !== false;
        m.receiveShadow = false;
        return m;
      }
      function disposeGeometries(obj) {
        obj.traverse(function (n) { if (n.geometry) n.geometry.dispose(); });
      }
      function makeHealthBar(w) {
        var g = new THREE.Group();
        var bg = new THREE.Mesh(new THREE.PlaneGeometry(w, 0.13),
          new THREE.MeshBasicMaterial({ color: 0x140a0d, transparent: true, opacity: 0.88, depthTest: false }));
        var fg = new THREE.Mesh(new THREE.PlaneGeometry(w, 0.13),
          new THREE.MeshBasicMaterial({ color: 0xff5c6c, depthTest: false }));
        fg.position.z = 0.012;
        g.add(bg); g.add(fg);
        g.renderOrder = 900;
        g.userData = { fg: fg, w: w };
        g.visible = false;
        return g;
      }
      function setHealthBar(bar, ratio) {
        ratio = clamp(ratio, 0, 1);
        var fg = bar.userData.fg, w = bar.userData.w;
        fg.scale.x = Math.max(0.001, ratio);
        fg.position.x = -w * (1 - ratio) / 2;
        fg.material.color.setHex(ratio < 0.3 ? 0xff3b4d : (ratio < 0.6 ? 0xffa744 : 0x74e08d));
      }

      function makeHero(classId) {
        classId = classId || (typeof player !== 'undefined' && player.classId) || selectedClass || 'warrior';
        var isMage = classId === 'mage';
        var isRogue = classId === 'rogue';
        var isWanderer = classId === 'wanderer' || classId === 'archer';
        var isWarrior = !isMage && !isRogue && !isWanderer;
        var g = new THREE.Group();
        var steel = new THREE.MeshStandardMaterial({ color: isMage ? 0x8b8fa8 : (isRogue ? 0x5f6a73 : 0x8ea4b2), metalness: 0.72, roughness: 0.32 });
        var dark = new THREE.MeshStandardMaterial({ color: isMage ? 0x2a2440 : (isRogue ? 0x1f2428 : 0x2a3642), metalness: 0.2, roughness: 0.78 });
        var cloth = new THREE.MeshStandardMaterial({ color: isMage ? 0x5a3f9a : (isRogue ? 0x3a3f46 : (isWanderer ? 0x4f7a5a : 0x3a6a8f)), roughness: 0.92 });
        var leather = new THREE.MeshStandardMaterial({ color: isRogue ? 0x3a2a22 : (isWanderer ? 0x7a5a3a : 0x6b4a34), roughness: 0.95 });
        var gold = new THREE.MeshStandardMaterial({ color: isMage ? 0xc9a8ff : (isRogue ? 0x9aa3ad : 0xe0b86a), metalness: 0.85, roughness: 0.28 });
        var skin = new THREE.MeshStandardMaterial({ color: 0xe2c19f, roughness: 0.75 });
        var glow = new THREE.MeshStandardMaterial({ color: isMage ? 0xcfa8ff : (isRogue ? 0x9ff0b0 : (isWanderer ? 0xffe08a : 0x9ff6ff)), emissive: isMage ? 0x7a43d8 : (isRogue ? 0x3fb86a : (isWanderer ? 0xd8a43a : 0x35c9ea)), emissiveIntensity: 2.1, roughness: 0.2 });

        // Торс и броня
        var hips = mesh(new THREE.CylinderGeometry(0.30, 0.36, 0.28, 10), dark); hips.position.y = 1.05; g.add(hips);
        var torso = mesh(new THREE.CapsuleGeometry(0.33, 0.56, 6, 12), cloth); torso.position.y = 1.46; g.add(torso);
        var chest = mesh(new THREE.BoxGeometry(0.72, 0.52, 0.42), steel); chest.position.set(0, 1.58, 0.02); g.add(chest);
        var chest2 = mesh(new THREE.BoxGeometry(0.56, 0.22, 0.44), steel); chest2.position.set(0, 1.34, 0.04); g.add(chest2);
        var emblem = mesh(new THREE.OctahedronGeometry(0.11, 0), glow); emblem.position.set(0, 1.58, 0.25); g.add(emblem);
        var belt = mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.1, 12), leather); belt.position.y = 1.16; g.add(belt);
        var buckle = mesh(new THREE.BoxGeometry(0.12, 0.1, 0.05), gold); buckle.position.set(0, 1.16, 0.33); g.add(buckle);

        // Голова
        var neck = mesh(new THREE.CylinderGeometry(0.11, 0.14, 0.16, 8), skin); neck.position.y = 1.86; g.add(neck);
        var head = mesh(new THREE.SphereGeometry(0.26, 16, 14), skin); head.position.y = 2.12; head.scale.set(0.95, 1.02, 0.92); g.add(head);
        var jaw = mesh(new THREE.SphereGeometry(0.16, 10, 8), skin); jaw.position.set(0, 1.98, 0.07); jaw.scale.set(1,0.55,1); g.add(jaw);
        var nose = mesh(new THREE.BoxGeometry(0.05, 0.08, 0.08), new THREE.MeshStandardMaterial({ color: 0xd4ae8a, roughness: 0.8 })); nose.position.set(0, 2.08, 0.24); g.add(nose);
        var hair = mesh(new THREE.SphereGeometry(0.255, 12, 10), new THREE.MeshStandardMaterial({ color: 0x5a3f2a, roughness: 1 }));
        hair.position.set(0, 2.18, -0.02); hair.scale.set(1.02, 0.72, 0.95); g.add(hair);
        for (var he = -1; he <= 1; he += 2) {
          var eyeWhite = mesh(new THREE.SphereGeometry(0.032, 8, 8), new THREE.MeshStandardMaterial({ color: 0xf2f6ff, roughness: 0.4 }));
          eyeWhite.position.set(he * 0.085, 2.12, 0.22); g.add(eyeWhite);
          var eye = mesh(new THREE.SphereGeometry(0.018, 8, 8), new THREE.MeshStandardMaterial({ color: 0x3aaed0, emissive: 0x1b7f9a, emissiveIntensity: 0.8 }));
          eye.position.set(he * 0.085, 2.12, 0.245); g.add(eye);
          var brow = mesh(new THREE.BoxGeometry(0.08, 0.02, 0.03), new THREE.MeshStandardMaterial({ color: 0x4a3424, roughness: 1 }));
          brow.position.set(he * 0.085, 2.17, 0.22); brow.rotation.z = he * -0.15; g.add(brow);
        }

        var helm = mesh(new THREE.SphereGeometry(0.285, 14, 12, 0, TAU, 0, Math.PI * 0.56), steel); helm.position.y = 2.16; g.add(helm);
        var crest = mesh(new THREE.BoxGeometry(0.06, 0.3, 0.28), gold); crest.position.y = 2.42; g.add(crest);
        var cloak = mesh(new THREE.ConeGeometry(0.68, 1.45, 10, 1, true), new THREE.MeshStandardMaterial({ color: 0x2f6289, roughness: 0.95, side: THREE.DoubleSide }));
        cloak.position.set(0, 1.2, -0.18); cloak.rotation.x = -0.1; g.add(cloak);

        // Наплечники и плащ
        for (var sh = -1; sh <= 1; sh += 2) {
          var pad = mesh(new THREE.SphereGeometry(0.18, 12, 10), steel);
          pad.position.set(sh * 0.43, 1.78, 0); pad.scale.set(1, 0.62, 1.05); g.add(pad);
          var trim = mesh(new THREE.TorusGeometry(0.16, 0.022, 6, 16), gold);
          trim.position.set(sh * 0.43, 1.72, 0); trim.rotation.x = Math.PI / 2; g.add(trim);
        }
        var clasp = mesh(new THREE.TorusGeometry(0.1, 0.03, 6, 16), gold);
        clasp.position.set(0, 1.84, -0.2); clasp.rotation.x = 0.5; g.add(clasp);
        var pouch = mesh(new THREE.BoxGeometry(0.2, 0.22, 0.12), leather);
        pouch.position.set(0.32, 1.0, 0.1); pouch.rotation.z = -0.15; g.add(pouch);

        function limb(x, y, w, h, mat) {
          var pivot = new THREE.Group();
          pivot.position.set(x, y, 0);
          var upper = mesh(new THREE.CapsuleGeometry(w, h, 4, 10), mat);
          upper.position.y = -(h / 2 + w);
          pivot.add(upper); g.add(pivot);
          return pivot;
        }
        var armL = limb(-0.48, 1.72, 0.1, 0.38, cloth);
        var armR = limb(0.48, 1.72, 0.1, 0.38, cloth);
        var legL = limb(-0.18, 1.0, 0.13, 0.42, dark);
        var legR = limb(0.18, 1.0, 0.13, 0.42, dark);

        // Предплечья/кисти/ботинки
        for (var ar = 0; ar < 2; ar++) {
          var arm = (ar === 0 ? armL : armR);
          var leg = (ar === 0 ? legL : legR);
          var fore = mesh(new THREE.CapsuleGeometry(0.085, 0.28, 4, 8), skin);
          fore.position.y = -0.72; arm.add(fore);
          var bracer = mesh(new THREE.CylinderGeometry(0.12, 0.1, 0.22, 10), steel);
          bracer.position.y = -0.42; arm.add(bracer);
          var hand = mesh(new THREE.SphereGeometry(0.09, 10, 8), skin);
          hand.position.y = -0.94; arm.add(hand);
          var shin = mesh(new THREE.CapsuleGeometry(0.11, 0.34, 4, 8), dark);
          shin.position.y = -0.72; leg.add(shin);
          var boot = mesh(new THREE.BoxGeometry(0.24, 0.18, 0.38), leather);
          boot.position.set(0, -0.98, 0.07); leg.add(boot);
          var knee = mesh(new THREE.SphereGeometry(0.1, 8, 8), steel);
          knee.position.y = -0.46; knee.scale.y = 0.7; leg.add(knee);
        }

        // Оружие зависит от класса
        var sword = new THREE.Group();
        if (isRogue) {
          // Кинжал
          var blade = mesh(new THREE.BoxGeometry(0.07, 0.72, 0.035), new THREE.MeshStandardMaterial({ color: 0xd7e2ea, metalness: 0.9, roughness: 0.2, emissive: 0x223344, emissiveIntensity: 0.4 }));
          blade.position.y = -0.42; sword.add(blade);
          var tip = mesh(new THREE.ConeGeometry(0.055, 0.16, 4), blade.material); tip.position.y = -0.86; tip.rotation.z = Math.PI; sword.add(tip);
          var guard = mesh(new THREE.BoxGeometry(0.24, 0.05, 0.08), gold); guard.position.y = -0.05; sword.add(guard);
          var grip = mesh(new THREE.CylinderGeometry(0.042, 0.042, 0.24, 6), dark); grip.position.y = 0.08; sword.add(grip);
        } else {
          // Меч (воин/по умолчанию)
          var blade = mesh(new THREE.BoxGeometry(0.09, 1.15, 0.045), new THREE.MeshStandardMaterial({
            color: 0xd7e8ef, metalness: 0.9, roughness: 0.18, emissive: 0x123844, emissiveIntensity: 0.5
          }));
          blade.position.y = -0.65; sword.add(blade);
          var tip = mesh(new THREE.ConeGeometry(0.075, 0.22, 4), blade.material);
          tip.position.y = -1.33; tip.rotation.z = Math.PI; sword.add(tip);
          var fuller = mesh(new THREE.BoxGeometry(0.022, 0.82, 0.012), glow);
          fuller.position.set(0, -0.62, 0.028); sword.add(fuller);
          var guard = mesh(new THREE.BoxGeometry(0.42, 0.07, 0.1), gold); guard.position.y = -0.1; sword.add(guard);
          var grip = mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.3, 6), dark); grip.position.y = 0.07; sword.add(grip);
          var pommel = mesh(new THREE.OctahedronGeometry(0.07, 0), glow); pommel.position.y = 0.25; sword.add(pommel);
        }
        sword.position.y = isRogue ? -0.82 : -0.92;
        sword.rotation.x = -0.35;
        armR.add(sword);

        // Посох/лук на спине (в зависимости от класса)
        var staff = new THREE.Group();
        if (isWanderer) {
          // Лук
          var bowArc = mesh(new THREE.TorusGeometry(0.62, 0.04, 8, 20, Math.PI), new THREE.MeshStandardMaterial({ color: 0x8a5a35, roughness: 0.9 }));
          bowArc.rotation.z = Math.PI / 2; staff.add(bowArc);
          var bowString = mesh(new THREE.CylinderGeometry(0.01, 0.01, 1.18, 6), new THREE.MeshStandardMaterial({ color: 0xded6c8, roughness: 0.8 }));
          bowString.position.x = -0.02; staff.add(bowString);
          var quiver = mesh(new THREE.CylinderGeometry(0.11, 0.13, 0.8, 8), leather);
          quiver.position.set(0.22, 0.1, 0.08); quiver.rotation.z = 0.2; staff.add(quiver);
        } else {
          // Посох
          var rod = mesh(new THREE.CylinderGeometry(0.035, 0.045, 1.9, 6), barkMat); staff.add(rod);
          var orb = mesh(new THREE.OctahedronGeometry(isMage ? 0.18 : 0.14, 0), glow); orb.position.y = 1.05; staff.add(orb);
          for (var wr = 0; wr < 3; wr++) {
            var wrap = mesh(new THREE.TorusGeometry(0.052, 0.012, 5, 12), gold);
            wrap.position.y = 0.7 + wr * 0.12; wrap.rotation.x = Math.PI / 2; staff.add(wrap);
          }
        }
        staff.position.set(0, 1.4, -0.42);
        staff.rotation.z = 0.5;
        g.add(staff);

        // Классовые детали
        if (isMage) {
          var hood = mesh(new THREE.ConeGeometry(0.34, 0.55, 10), cloth); hood.position.set(0, 2.28, -0.05); g.add(hood);
          var robe = mesh(new THREE.ConeGeometry(0.72, 1.0, 10, 1, true), cloth); robe.position.set(0, 0.72, -0.05); robe.rotation.x = -0.04; g.add(robe);
        } else if (isRogue) {
          var hood2 = mesh(new THREE.SphereGeometry(0.28, 12, 10, 0, TAU, 0, Math.PI * 0.7), dark); hood2.position.set(0, 2.15, -0.02); g.add(hood2);
          var mask = mesh(new THREE.BoxGeometry(0.34, 0.12, 0.16), dark); mask.position.set(0, 2.02, 0.14); g.add(mask);
        } else if (isWanderer) {
          var scarf = mesh(new THREE.TorusGeometry(0.2, 0.06, 8, 16), new THREE.MeshStandardMaterial({ color: 0xc98b5a, roughness: 0.95 }));
          scarf.position.set(0, 1.86, 0.02); scarf.rotation.x = Math.PI / 2; g.add(scarf);
          var backpack = mesh(new THREE.BoxGeometry(0.34, 0.42, 0.22), leather); backpack.position.set(0, 1.35, -0.36); g.add(backpack);
        } else {
          // Воин: heavier pauldrons
          var chestPlate = mesh(new THREE.BoxGeometry(0.82, 0.28, 0.46), steel); chestPlate.position.set(0, 1.72, 0.02); g.add(chestPlate);
        }

        return { group: g, parts: { armL: armL, armR: armR, legL: legL, legR: legR, cloak: cloak, sword: sword, emblem: emblem } };
      }

      // Гоблины, орки и скелеты — детализированные гуманоидные мобы.
      function makeHumanoidMobMesh(type) {
        var g = new THREE.Group();
        var parts = {};
        var core, glowMat;
        var orc = type === 'orc';
        var undead = type === 'skeleton';
        var archer = type === 'goblin_archer';
        var shaman = type === 'goblin_shaman';

        var skin = undead
          ? new THREE.MeshStandardMaterial({ color: 0xdad6c3, roughness: 0.85, flatShading: true })
          : new THREE.MeshStandardMaterial({ color: orc ? 0x6b8f4c : 0x74a64e, roughness: 0.9, flatShading: true });
        var cloth = new THREE.MeshStandardMaterial({ color: undead ? 0x4b4438 : (shaman ? 0x5c456e : 0x6a4630), roughness: 1, flatShading: true });
        var iron = new THREE.MeshStandardMaterial({ color: 0x5a6066, metalness: 0.7, roughness: 0.45 });
        var wood = new THREE.MeshStandardMaterial({ color: 0x5e432c, roughness: 1 });
        glowMat = new THREE.MeshStandardMaterial({
          color: undead ? 0x8ce8ff : (shaman ? 0x9dff9a : (archer ? 0xffd27a : 0xffd06b)),
          emissive: undead ? 0x2a7fa8 : (shaman ? 0x2fa64c : 0xb06016),
          emissiveIntensity: 2.6, roughness: 0.2
        });

        core = mesh(new THREE.CapsuleGeometry(orc ? 0.46 : 0.3, orc ? 0.72 : 0.5, 4, 9), undead ? cloth : skin);
        core.position.y = orc ? 1.3 : 1.05;
        g.add(core);

        if (undead) {
          // Рёбра и позвоночник вместо сплошного торса.
          for (var rb = 0; rb < 4; rb++) {
            var rib = mesh(new THREE.TorusGeometry(0.34 - rb * 0.03, 0.045, 5, 12, Math.PI), skin);
            rib.position.y = 1.3 - rb * 0.17;
            rib.rotation.x = Math.PI / 2;
            rib.rotation.z = Math.PI;
            g.add(rib);
          }
          var spine = mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.95, 6), skin);
          spine.position.y = 1.05; g.add(spine);
        } else {
          var belt = mesh(new THREE.BoxGeometry(orc ? 0.98 : 0.66, 0.18, 0.45), cloth);
          belt.position.y = orc ? 0.95 : 0.74; g.add(belt);
          var skirt = mesh(new THREE.ConeGeometry(orc ? 0.64 : 0.44, orc ? 0.6 : 0.42, 7, 1, true), cloth);
          skirt.position.y = orc ? 0.72 : 0.55; g.add(skirt);
        }

        var headY = orc ? 2.18 : 1.68;
        var head = mesh(new THREE.IcosahedronGeometry(orc ? 0.42 : 0.3, undead ? 1 : 1), skin);
        head.position.y = headY;
        head.scale.set(1, undead ? 1.05 : 0.95, undead ? 1 : 1.05);
        g.add(head);

        if (undead) {
          var jaw = mesh(new THREE.BoxGeometry(0.34, 0.1, 0.26), skin);
          jaw.position.set(0, headY - 0.24, 0.12); g.add(jaw);
        } else {
          for (var ear = -1; ear <= 1; ear += 2) {
            var e0 = mesh(new THREE.ConeGeometry(orc ? 0.16 : 0.14, orc ? 0.34 : 0.4, 5), skin);
            e0.position.set(ear * (orc ? 0.42 : 0.31), headY + 0.04, 0);
            e0.rotation.z = ear * -1.25;
            g.add(e0);
          }
          var nose = mesh(new THREE.ConeGeometry(0.09, 0.3, 5), skin);
          nose.position.set(0, headY - 0.04, orc ? 0.42 : 0.31);
          nose.rotation.x = Math.PI / 2; g.add(nose);
        }
        for (var eye = -1; eye <= 1; eye += 2) {
          var socket = mesh(new THREE.SphereGeometry(undead ? 0.09 : 0.07, 8, 8), undead ? new THREE.MeshBasicMaterial({ color: 0x101014 }) : skin);
          socket.position.set(eye * (orc ? 0.16 : 0.12), headY + 0.05, orc ? 0.38 : 0.27);
          g.add(socket);
          var pupil = mesh(new THREE.SphereGeometry(0.045, 8, 8), glowMat);
          pupil.position.set(eye * (orc ? 0.16 : 0.12), headY + 0.05, orc ? 0.42 : 0.31);
          g.add(pupil);
        }
        if (orc) {
          for (var tusk = -1; tusk <= 1; tusk += 2) {
            var tk = mesh(new THREE.ConeGeometry(0.07, 0.26, 5), new THREE.MeshStandardMaterial({ color: 0xe8dfc6, roughness: 0.7 }));
            tk.position.set(tusk * 0.19, headY - 0.24, 0.32);
            tk.rotation.x = Math.PI; g.add(tk);
          }
          for (var pad = -1; pad <= 1; pad += 2) {
            var sh = mesh(new THREE.DodecahedronGeometry(0.32, 0), iron);
            sh.position.set(pad * 0.6, 2.0, 0); sh.scale.y = 0.7; g.add(sh);
          }
        }
        if (shaman) {
          for (var f = -1; f <= 1; f++) {
            var feather = mesh(new THREE.ConeGeometry(0.055, 0.4, 5),
              new THREE.MeshStandardMaterial({ color: f === 0 ? 0xe0b0ff : 0x6fc9a0, roughness: 0.9 }));
            feather.position.set(f * 0.13, headY + 0.35, -0.08);
            feather.rotation.z = f * 0.35; g.add(feather);
          }
        }

        var bodyScale = orc ? 1.55 : 1;
        parts.legL = limbMesh(-0.17 * bodyScale, 0.72 * (orc ? 1.12 : 1), orc ? 0.14 : 0.095, orc ? 0.36 : 0.28, undead ? skin : cloth, g);
        parts.legR = limbMesh(0.17 * bodyScale, 0.72 * (orc ? 1.12 : 1), orc ? 0.14 : 0.095, orc ? 0.36 : 0.28, undead ? skin : cloth, g);
        parts.armL = limbMesh(-0.38 * bodyScale, (orc ? 1.95 : 1.32), orc ? 0.13 : 0.085, orc ? 0.42 : 0.32, skin, g);
        parts.armR = limbMesh(0.38 * bodyScale, (orc ? 1.95 : 1.32), orc ? 0.13 : 0.085, orc ? 0.42 : 0.32, skin, g);

        if (undead || type === 'goblin' || orc) {
          var weapon = new THREE.Group();
          if (orc) {
            var haft = mesh(new THREE.CylinderGeometry(0.05, 0.05, 1.35, 6), wood); weapon.add(haft);
            var axeHead = mesh(new THREE.BoxGeometry(0.58, 0.4, 0.1), iron);
            axeHead.position.y = 0.55; weapon.add(axeHead);
          } else {
            var blade = mesh(new THREE.BoxGeometry(0.09, undead ? 0.85 : 0.6, 0.045), iron);
            blade.position.y = -(undead ? 0.42 : 0.3); weapon.add(blade);
            var guard = mesh(new THREE.BoxGeometry(0.28, 0.06, 0.08), wood);
            guard.position.y = -0.05; weapon.add(guard);
          }
          weapon.position.y = -0.4; weapon.rotation.x = -0.35;
          parts.armR.add(weapon);
          parts.weapon = weapon;
        } else if (archer) {
          var bow = new THREE.Group();
          var arc = mesh(new THREE.TorusGeometry(0.42, 0.035, 6, 18, Math.PI * 1.35), wood);
          arc.rotation.z = -Math.PI * 0.18; bow.add(arc);
          var string = mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.78, 4), new THREE.MeshBasicMaterial({ color: 0xd8d0ae }));
          string.position.x = 0.16; bow.add(string);
          bow.position.set(0, -0.35, 0.18); parts.armL.add(bow); parts.bow = bow;
          var quiver = mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.5, 6), cloth);
          quiver.position.set(0.28, 1.35, -0.3); quiver.rotation.z = 0.4; g.add(quiver);
        } else if (shaman) {
          var staff = new THREE.Group();
          var rod = mesh(new THREE.CylinderGeometry(0.04, 0.05, 1.8, 6), wood); staff.add(rod);
          var skullTop = mesh(new THREE.SphereGeometry(0.16, 8, 8), new THREE.MeshStandardMaterial({ color: 0xe6e0cb, roughness: 0.8 }));
          skullTop.position.y = 0.96; staff.add(skullTop);
          var orb = mesh(new THREE.OctahedronGeometry(0.14, 0), glowMat); orb.position.y = 1.16; staff.add(orb);
          staff.position.y = -0.35; parts.armR.add(staff); parts.staff = staff;
        }

        var bar = makeHealthBar(orc ? 2.2 : 1.4);
        bar.position.y = orc ? 3.2 : 2.4;
        g.add(bar);
        return { group: g, parts: parts, core: core, glowMat: glowMat, bar: bar };
      }

      function makeEnemyMesh(type) {
        if (type === 'shade' || type === 'ember' || type === 'warden') return makeBossMesh(type);
        if (type === 'goblin' || type === 'goblin_archer' || type === 'goblin_shaman' || type === 'orc' || type === 'skeleton') {
          return makeHumanoidMobMesh(type);
        }
        var g = new THREE.Group();
        var parts = {};
        var core, glowMat;
        if (type === 'wisp') {
          glowMat = new THREE.MeshStandardMaterial({ color: 0x8be9ff, emissive: 0x1d9fc7, emissiveIntensity: 2.4, roughness: 0.2, transparent: true, opacity: 0.9 });
          core = mesh(new THREE.IcosahedronGeometry(0.5, 1), glowMat); core.position.y = 1.5; g.add(core);
          var ring = mesh(new THREE.TorusGeometry(0.82, 0.045, 8, 32), new THREE.MeshStandardMaterial({ color: 0x6be4ff, emissive: 0x2aa8c8, emissiveIntensity: 2 }));
          ring.position.y = 1.5; ring.rotation.x = Math.PI / 2.4; g.add(ring);
          parts.ring = ring;
          var ring2 = mesh(new THREE.TorusGeometry(0.65, 0.035, 8, 32), ring.material);
          ring2.position.y = 1.5; ring2.rotation.x = Math.PI / 1.7; g.add(ring2);
          parts.ring2 = ring2;
        } else if (type === 'raider') {
          var clothR = new THREE.MeshStandardMaterial({ color: 0x6d2f36, roughness: 0.9 });
          var iron = new THREE.MeshStandardMaterial({ color: 0x4b5259, metalness: 0.6, roughness: 0.45 });
          var skinR = new THREE.MeshStandardMaterial({ color: 0xb99070, roughness: 0.9 });
          core = mesh(new THREE.CapsuleGeometry(0.32, 0.6, 4, 8), clothR); core.position.y = 1.35; g.add(core);
          var hr = mesh(new THREE.SphereGeometry(0.25, 12, 10), skinR); hr.position.y = 2.02; g.add(hr);
          var hood = mesh(new THREE.ConeGeometry(0.36, 0.5, 8), clothR); hood.position.y = 2.2; g.add(hood);
          parts.legL = limbMesh(0.16, 0.95, 0.12, 0.55, iron, g);
          parts.legR = limbMesh(-0.16, 0.95, 0.12, 0.55, iron, g);
          parts.armR = limbMesh(0.43, 1.6, 0.1, 0.45, iron, g);
          var axe = new THREE.Group();
          var haft = mesh(new THREE.CylinderGeometry(0.04, 0.04, 1.1, 6), barkMat); axe.add(haft);
          var headA = mesh(new THREE.BoxGeometry(0.42, 0.3, 0.08), iron); headA.position.y = 0.48; axe.add(headA);
          axe.position.set(0, -0.5, 0); axe.rotation.x = -0.3; parts.armR.add(axe);
          glowMat = core.material;
        } else if (type === 'golem') {
          var rockM = new THREE.MeshStandardMaterial({ color: 0x5c6765, roughness: 1, flatShading: true });
          core = mesh(new THREE.DodecahedronGeometry(0.78, 0), rockM); core.position.y = 1.45; core.scale.y = 1.15; g.add(core);
          var headG = mesh(new THREE.DodecahedronGeometry(0.42, 0), rockM); headG.position.y = 2.42; g.add(headG);
          glowMat = new THREE.MeshStandardMaterial({ color: 0xffb45e, emissive: 0xd45b18, emissiveIntensity: 2.5 });
          var eye = mesh(new THREE.SphereGeometry(0.1, 8, 8), glowMat); eye.position.set(0, 2.42, 0.38); g.add(eye);
          parts.armL = limbMesh(-0.9, 1.75, 0.26, 0.55, rockM, g);
          parts.armR = limbMesh(0.9, 1.75, 0.26, 0.55, rockM, g);
          parts.legL = limbMesh(-0.38, 0.9, 0.25, 0.45, rockM, g);
          parts.legR = limbMesh(0.38, 0.9, 0.25, 0.45, rockM, g);
        }
        var bar = makeHealthBar(1.5);
        bar.position.y = type === 'golem' ? 3.1 : 2.7;
        g.add(bar);
        return { group: g, parts: parts, core: core, glowMat: glowMat, bar: bar };
      }
      function makeBossMesh(kind) {
        var g = new THREE.Group();
        var parts = { blades: [], shards: [], flames: [] };
        var core, glowMat;

        if (kind === 'shade') {
          var shadow = new THREE.MeshStandardMaterial({
            color: 0x1b1728, roughness: 0.92, metalness: 0.15,
            transparent: true, opacity: 0.97, flatShading: true
          });
          var edge = new THREE.MeshStandardMaterial({ color: 0xb18aff, emissive: 0x7134d8, emissiveIntensity: 3.2, roughness: 0.2 });
          glowMat = new THREE.MeshStandardMaterial({ color: 0xd2b0ff, emissive: 0x8b45ff, emissiveIntensity: 3, roughness: 0.2 });
          core = mesh(new THREE.CapsuleGeometry(0.5, 1.05, 5, 10), shadow); core.position.y = 2.15; g.add(core);
          var hood = mesh(new THREE.ConeGeometry(0.66, 1.2, 9), shadow); hood.position.y = 3.25; g.add(hood);
          var face = mesh(new THREE.SphereGeometry(0.34, 12, 10), new THREE.MeshBasicMaterial({ color: 0x05030b }));
          face.position.set(0, 3.0, 0.34); g.add(face);
          for (var se = -1; se <= 1; se += 2) {
            var eyeS = mesh(new THREE.SphereGeometry(0.075, 8, 8), glowMat);
            eyeS.position.set(se * 0.15, 3.03, 0.6); g.add(eyeS);
          }
          var capeS = mesh(new THREE.ConeGeometry(1.05, 2.9, 9, 1, true), shadow);
          capeS.position.set(0, 1.85, -0.22); g.add(capeS); parts.cape = capeS;
          for (var sb = -1; sb <= 1; sb += 2) {
            var blade = new THREE.Group();
            var bl = mesh(new THREE.BoxGeometry(0.11, 1.55, 0.045), edge); bl.position.y = -0.7; blade.add(bl);
            var bg = mesh(new THREE.BoxGeometry(0.4, 0.07, 0.09), shadow); blade.add(bg);
            blade.position.set(sb * 1.15, 2.35, 0.15);
            blade.rotation.z = sb * 0.35;
            g.add(blade); parts.blades.push(blade);
          }
          var rS = mesh(new THREE.TorusGeometry(1.35, 0.035, 6, 40), edge);
          rS.position.y = 2.1; rS.rotation.x = Math.PI / 2.5; g.add(rS); parts.ring = rS;
          for (var sm = 0; sm < 5; sm++) {
            var smoke = mesh(new THREE.IcosahedronGeometry(rand(0.28, 0.55), 0),
              new THREE.MeshStandardMaterial({ color: 0x2b2240, transparent: true, opacity: 0.45, roughness: 1, flatShading: true }));
            smoke.position.set(rand(-1.2, 1.2), rand(0.4, 3.2), rand(-1, 0.6));
            g.add(smoke);
          }
        } else if (kind === 'ember') {
          var rock = new THREE.MeshStandardMaterial({ color: 0x3b3331, roughness: 1, flatShading: true });
          var lava = new THREE.MeshStandardMaterial({ color: 0xffb45e, emissive: 0xd84812, emissiveIntensity: 3.4, roughness: 0.4 });
          glowMat = lava;
          core = mesh(new THREE.DodecahedronGeometry(1.05, 0), rock); core.position.y = 2.25; core.scale.y = 1.18; g.add(core);
          var headE = mesh(new THREE.DodecahedronGeometry(0.55, 0), rock); headE.position.y = 3.55; g.add(headE);
          var eyeE = mesh(new THREE.SphereGeometry(0.17, 10, 10), lava); eyeE.position.set(0, 3.55, 0.5); g.add(eyeE);
          for (var sh = -1; sh <= 1; sh += 2) {
            var shoulder = mesh(new THREE.DodecahedronGeometry(0.56, 0), rock);
            shoulder.position.set(sh * 1.22, 2.95, 0); shoulder.scale.y = 0.8; g.add(shoulder);
            var spike = mesh(new THREE.ConeGeometry(0.18, 0.7, 5), lava);
            spike.position.set(sh * 1.35, 3.45, 0); spike.rotation.z = sh * -0.35; g.add(spike);
          }
          for (var cr = 0; cr < 7; cr++) {
            var crack = mesh(new THREE.BoxGeometry(rand(0.08, 0.16), rand(0.35, 0.8), 0.05), lava);
            var ang = (cr / 7) * TAU;
            crack.position.set(Math.cos(ang) * 0.95, 2.25 + rand(-0.5, 0.5), Math.sin(ang) * 0.95);
            crack.rotation.set(rand(0, 3), -ang, rand(0, 3));
            g.add(crack);
          }
          parts.armL = limbMesh(-1.22, 2.8, 0.36, 0.62, rock, g);
          parts.armR = limbMesh(1.22, 2.8, 0.36, 0.62, rock, g);
          var fistL = mesh(new THREE.IcosahedronGeometry(0.42, 0), lava); fistL.position.y = -1.3; parts.armL.add(fistL);
          var fistR = mesh(new THREE.IcosahedronGeometry(0.42, 0), lava); fistR.position.y = -1.3; parts.armR.add(fistR);
          parts.legL = limbMesh(-0.5, 1.4, 0.34, 0.6, rock, g);
          parts.legR = limbMesh(0.5, 1.4, 0.34, 0.6, rock, g);
          for (var fl = 0; fl < 3; fl++) {
            var flame = mesh(new THREE.ConeGeometry(0.3, 1.2, 7), new THREE.MeshBasicMaterial({
              color: fl === 1 ? 0xffe29a : 0xff8a32, transparent: true, opacity: 0.85
            }));
            flame.position.set((fl - 1) * 0.5, 3.0, -0.9);
            g.add(flame); parts.flames.push(flame);
          }
        } else if (kind === 'warden') {
          var darkM = new THREE.MeshStandardMaterial({ color: 0x24222e, metalness: 0.68, roughness: 0.4 });
          var trim = new THREE.MeshStandardMaterial({ color: 0x6a3040, metalness: 0.75, roughness: 0.32 });
          glowMat = new THREE.MeshStandardMaterial({ color: 0xff6b7d, emissive: 0xc21c3c, emissiveIntensity: 3, roughness: 0.2 });
          core = mesh(new THREE.CapsuleGeometry(0.68, 1.2, 5, 12), darkM); core.position.y = 2.2; g.add(core);
          var plate = mesh(new THREE.BoxGeometry(1.25, 1.0, 0.22), trim); plate.position.set(0, 2.4, 0.58); g.add(plate);
          var runeC = mesh(new THREE.OctahedronGeometry(0.22, 0), glowMat); runeC.position.set(0, 2.45, 0.75); g.add(runeC);
          var helmB = mesh(new THREE.SphereGeometry(0.44, 12, 10), darkM); helmB.position.y = 3.2; g.add(helmB);
          var crownB = mesh(new THREE.ConeGeometry(0.7, 1.05, 7), trim); crownB.position.y = 3.72; g.add(crownB);
          for (var ho = -1; ho <= 1; ho += 2) {
            var horn = mesh(new THREE.ConeGeometry(0.16, 0.95, 6), trim);
            horn.position.set(ho * 0.52, 3.75, -0.05); horn.rotation.z = ho * -0.55; g.add(horn);
          }
          var eyesB = mesh(new THREE.BoxGeometry(0.55, 0.09, 0.07), glowMat); eyesB.position.set(0, 3.22, 0.42); g.add(eyesB);
          for (var sp = -1; sp <= 1; sp += 2) {
            var pad = mesh(new THREE.SphereGeometry(0.45, 10, 8), darkM);
            pad.position.set(sp * 1.02, 2.9, 0); pad.scale.y = 0.7; g.add(pad);
            var thorn = mesh(new THREE.ConeGeometry(0.18, 0.8, 6), trim);
            thorn.position.set(sp * 1.15, 3.35, 0); thorn.rotation.z = sp * -0.4; g.add(thorn);
          }
          parts.armL = limbMesh(-1.05, 2.75, 0.22, 0.85, darkM, g);
          parts.armR = limbMesh(1.05, 2.75, 0.22, 0.85, darkM, g);
          parts.legL = limbMesh(-0.44, 1.65, 0.29, 0.72, darkM, g);
          parts.legR = limbMesh(0.44, 1.65, 0.29, 0.72, darkM, g);
          var shield = new THREE.Group();
          var shBody = mesh(new THREE.CylinderGeometry(0.62, 0.62, 0.12, 8), trim);
          shBody.rotation.x = Math.PI / 2; shield.add(shBody);
          var shRim = mesh(new THREE.TorusGeometry(0.62, 0.06, 6, 24), glowMat); shield.add(shRim);
          shield.position.set(0, -0.9, 0.28); shield.rotation.y = 0.3; parts.armL.add(shield);
          var capeW = mesh(new THREE.ConeGeometry(1.15, 2.7, 9, 1, true), trim);
          capeW.position.set(0, 2.15, -0.34); g.add(capeW); parts.cape = capeW;
          var greatsword = new THREE.Group();
          var gb = mesh(new THREE.BoxGeometry(0.25, 2.8, 0.1), new THREE.MeshStandardMaterial({
            color: 0x9aa0aa, metalness: 0.92, roughness: 0.22, emissive: 0x4a0d18, emissiveIntensity: 1.1
          }));
          gb.position.y = -1.4; greatsword.add(gb);
          var gg = mesh(new THREE.BoxGeometry(0.85, 0.13, 0.18), trim); gg.position.y = -0.12; greatsword.add(gg);
          var gr = mesh(new THREE.OctahedronGeometry(0.16, 0), glowMat); gr.position.y = -0.28; greatsword.add(gr);
          greatsword.position.y = -1.05; greatsword.rotation.x = -0.25;
          parts.armR.add(greatsword); parts.sword = greatsword;
          for (var sd = 0; sd < 5; sd++) {
            var shard = mesh(new THREE.OctahedronGeometry(0.17, 0), glowMat);
            g.add(shard); parts.shards.push(shard);
          }
        } else if (kind === 'birdmom') {
          var featherMat = new THREE.MeshStandardMaterial({ color: 0x8ea7bf, roughness: 0.85, flatShading: true });
          var belly = new THREE.MeshStandardMaterial({ color: 0xdbe8f2, roughness: 0.9, flatShading: true });
          var dark = new THREE.MeshStandardMaterial({ color: 0x4f6072, roughness: 0.9, flatShading: true });
          glowMat = new THREE.MeshStandardMaterial({ color: 0xbfe9ff, emissive: 0x5cc8ff, emissiveIntensity: 2.2, roughness: 0.25 });
          core = mesh(new THREE.SphereGeometry(1.05, 14, 12), featherMat); core.position.y = 2.6; core.scale.set(1.15, 0.95, 1.35); g.add(core);
          var chest = mesh(new THREE.SphereGeometry(0.72, 12, 10), belly); chest.position.set(0, 2.2, 0.75); chest.scale.set(1,0.9,0.8); g.add(chest);
          var head = mesh(new THREE.SphereGeometry(0.52, 12, 10), featherMat); head.position.set(0, 3.55, 0.7); g.add(head);
          var beak = mesh(new THREE.ConeGeometry(0.16, 0.55, 6), new THREE.MeshStandardMaterial({ color: 0xf2b45a, roughness: 0.7 })); beak.position.set(0,3.42,1.22); beak.rotation.x = Math.PI/2; g.add(beak);
          for (var be = -1; be <= 1; be += 2) {
            var eye = mesh(new THREE.SphereGeometry(0.07, 8, 8), glowMat); eye.position.set(be*0.16, 3.66, 1.05); g.add(eye);
            var crest = mesh(new THREE.ConeGeometry(0.08, 0.45, 5), dark); crest.position.set(be*0.12, 4.05, 0.45); crest.rotation.z = be*0.35; g.add(crest);
          }
          var tail = mesh(new THREE.ConeGeometry(0.5, 1.4, 8), dark); tail.position.set(0,2.35,-1.2); tail.rotation.x = Math.PI/1.7; g.add(tail);
          for (var ws = -1; ws <= 1; ws += 2) {
            var wing = new THREE.Group();
            for (var wf = 0; wf < 6; wf++) {
              var f = mesh(new THREE.BoxGeometry(0.55 + wf*0.08, 0.06, 0.28), wf%2?featherMat:dark);
              f.position.set(ws*(0.45 + wf*0.28), 2.85 - wf*0.08, -0.1 - wf*0.08);
              f.rotation.z = ws*(0.25 + wf*0.08);
              wing.add(f);
            }
            g.add(wing);
            parts.blades.push(wing); // reuse for animation
          }
          for (var cl = -1; cl <= 1; cl += 2) {
            var leg = mesh(new THREE.CylinderGeometry(0.07,0.06,0.8,6), new THREE.MeshStandardMaterial({color:0xd39a58,roughness:0.8}));
            leg.position.set(cl*0.28, 1.2, 0.35); g.add(leg);
            for (var toe= -1; toe<=1; toe++) {
              var tmesh = mesh(new THREE.BoxGeometry(0.06,0.04,0.32), leg.material);
              tmesh.position.set(cl*0.28 + toe*0.06, 0.78, 0.62); g.add(tmesh);
            }
          }
          var nestRing = mesh(new THREE.TorusGeometry(1.6,0.12,8,28), new THREE.MeshStandardMaterial({color:0x7a5a3c, roughness:1}));
          nestRing.rotation.x = Math.PI/2; nestRing.position.y = 0.25; g.add(nestRing); parts.ring = nestRing;
        }
        var bar = makeHealthBar(3.4);
        bar.position.y = 5.15;
        g.add(bar);
        return { group: g, parts: parts, core: core, glowMat: glowMat, bar: bar };
      }

      function limbMesh(x, y, w, h, mat, parent) {
        var pivot = new THREE.Group();
        pivot.position.set(x, y, 0);
        var m = mesh(new THREE.CapsuleGeometry(w, h, 3, 8), mat);
        m.position.y = -(h / 2 + w);
        pivot.add(m); parent.add(pivot);
        return pivot;
      }

      var heroVis = makeHero();
      scene.add(heroVis.group);
      var heroGroup = heroVis.group;

      // Аура пепла — косметическая награда из лавки «Траты».
      var auraGroup = new THREE.Group();
      var auraRing = new THREE.Mesh(
        new THREE.TorusGeometry(1.05, 0.045, 6, 48),
        new THREE.MeshBasicMaterial({
          color: 0xff8a3c, transparent: true, opacity: 0.72,
          blending: THREE.AdditiveBlending, depthWrite: false
        })
      );
      auraRing.rotation.x = Math.PI / 2;
      auraRing.position.y = 0.15;
      auraGroup.add(auraRing);
      var auraPositions = new Float32Array(28 * 3);
      for (var ap = 0; ap < 28; ap++) {
        var aa = (ap / 28) * TAU;
        auraPositions[ap * 3] = Math.cos(aa) * 1.15;
        auraPositions[ap * 3 + 1] = 0.25 + Math.sin(aa * 3) * 0.35;
        auraPositions[ap * 3 + 2] = Math.sin(aa) * 1.15;
      }
      var auraGeo = new THREE.BufferGeometry();
      auraGeo.setAttribute('position', new THREE.BufferAttribute(auraPositions, 3));
      var auraPoints = new THREE.Points(auraGeo, new THREE.PointsMaterial({
        color: 0xffb36c, size: 0.24, map: glowTex, transparent: true,
        opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending
      }));
      auraGroup.add(auraPoints);
      var auraLight = new THREE.PointLight(0xff7a3c, 1.6, 7, 2);
      auraLight.position.y = 1.1;
      auraGroup.add(auraLight);
      auraGroup.visible = false;
      scene.add(auraGroup);

      // VIP-косметика: крылья, корона, клинок и дух-спутник.
      var vipGold = new THREE.MeshStandardMaterial({
        color: 0xe8c272, emissive: 0xa06618, emissiveIntensity: 1.4, metalness: 0.8, roughness: 0.28
      });
      var vipGem = new THREE.MeshStandardMaterial({
        color: 0xb7f3ff, emissive: 0x4bb8ff, emissiveIntensity: 2.4, roughness: 0.15
      });
      var vipWings = new THREE.Group();
      for (var ws = -1; ws <= 1; ws += 2) {
        var wing = new THREE.Group();
        wing.position.set(ws * 0.36, 1.55, -0.42);
        for (var wf = 0; wf < 5; wf++) {
          var feather = mesh(new THREE.ConeGeometry(0.09 + wf * 0.012, 1.05 + wf * 0.14, 4), vipGold, false);
          feather.position.set(ws * (0.12 + wf * 0.12), 0.14 - wf * 0.09, -wf * 0.05);
          feather.rotation.z = ws * (0.95 + wf * 0.13);
          feather.rotation.x = -0.25;
          wing.add(feather);
        }
        vipWings.add(wing);
      }
      vipWings.visible = false;
      heroGroup.add(vipWings);

      var vipCrown = new THREE.Group();
      var crownBand = mesh(new THREE.TorusGeometry(0.25, 0.035, 6, 16), vipGold);
      crownBand.rotation.x = Math.PI / 2; vipCrown.add(crownBand);
      for (var ci = 0; ci < 6; ci++) {
        var ca = (ci / 6) * TAU;
        var spike = mesh(new THREE.ConeGeometry(0.045, 0.19, 4), vipGold);
        spike.position.set(Math.cos(ca) * 0.24, 0.11, Math.sin(ca) * 0.24);
        vipCrown.add(spike);
      }
      var crownGem = mesh(new THREE.OctahedronGeometry(0.075, 0), vipGem);
      crownGem.position.set(0, 0.14, 0.25); vipCrown.add(crownGem);
      vipCrown.position.y = 2.43; vipCrown.visible = false;
      heroGroup.add(vipCrown);

      var vipBladeGlow = mesh(new THREE.BoxGeometry(0.15, 1.2, 0.065), new THREE.MeshStandardMaterial({
        color: 0xffe0a0, emissive: 0xffa32c, emissiveIntensity: 2.6, metalness: 0.5, roughness: 0.2
      }), false);
      vipBladeGlow.position.set(0, -0.65, 0); vipBladeGlow.visible = false;
      heroVis.parts.sword.add(vipBladeGlow);

      var vipPet = new THREE.Group();
      var petCore = mesh(new THREE.IcosahedronGeometry(0.2, 1), vipGem, false);
      vipPet.add(petCore);
      var petRing = mesh(new THREE.TorusGeometry(0.32, 0.025, 5, 18), vipGold, false);
      petRing.rotation.x = 0.7; vipPet.add(petRing);
      var petLight = new THREE.PointLight(0x7fd4ff, 1.5, 8, 2);
      vipPet.add(petLight);
      vipPet.visible = false;
      scene.add(vipPet);

      function syncHeroWeaponVisual() {
        if (!heroVis || !heroVis.parts) return;
        var w = (gear && gear.weapon) || 'sword';
        if (heroVis.parts.sword) heroVis.parts.sword.visible = (w === 'sword' || w === 'greatsword');
        // staff group is used as back weapon (staff or bow visual depending on class model)
        if (heroVis.parts.staff) heroVis.parts.staff.visible = (w === 'staff' || w === 'bow');
      }

      function rebuildHeroModel() {
        var old = heroVis && heroVis.group;
        var pos = old ? old.position.clone() : player.pos.clone();
        var rotY = old ? old.rotation.y : player.yaw;
        if (old) {
          // keep vip attachments from being disposed with old group
          if (vipWings.parent) vipWings.parent.remove(vipWings);
          if (vipCrown.parent) vipCrown.parent.remove(vipCrown);
          if (vipBladeGlow.parent) vipBladeGlow.parent.remove(vipBladeGlow);
          scene.remove(old);
          disposeGeometries(old);
        }
        heroVis = makeHero(player.classId || selectedClass || 'warrior');
        heroGroup = heroVis.group;
        heroGroup.position.copy(pos);
        heroGroup.rotation.y = rotY;
        scene.add(heroGroup);
        heroGroup.add(vipWings);
        heroGroup.add(vipCrown);
        if (heroVis.parts && heroVis.parts.sword) heroVis.parts.sword.add(vipBladeGlow);
        syncHeroWeaponVisual();
      }

      // ------------------------------------------------------------------
      // Другие игроки (WebSocket)
      // ------------------------------------------------------------------
      var remoteGroup = new THREE.Group();
      scene.add(remoteGroup);

      function makeNameTag(name, color) {
        var c = document.createElement('canvas');
        c.width = 256; c.height = 64;
        var ctx = c.getContext('2d');
        ctx.font = '600 26px "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.lineWidth = 6;
        ctx.strokeStyle = 'rgba(3,8,14,.92)';
        ctx.strokeText(name, 128, 32);
        ctx.fillStyle = color || '#e8eef5';
        ctx.fillText(name, 128, 32);
        var tex = new THREE.CanvasTexture(c);
        tex.minFilter = THREE.LinearFilter;
        var sp = new THREE.Sprite(new THREE.SpriteMaterial({
          map: tex, transparent: true, depthTest: false, depthWrite: false
        }));
        sp.scale.set(2.6, 0.65, 1);
        sp.renderOrder = 20;
        return sp;
      }

      function makeRemoteAvatar(info) {
        var g = new THREE.Group();
        var s = info.state || {};
        var col = new THREE.Color(info.color || '#6be4ff');
        var cloth = new THREE.MeshStandardMaterial({ color: col, roughness: 0.85, metalness: 0.1 });
        var dark = new THREE.MeshStandardMaterial({ color: 0x263443, roughness: 0.7 });
        var skin = new THREE.MeshStandardMaterial({ color: 0xd9b08c, roughness: 0.8 });
        var body = mesh(new THREE.CapsuleGeometry(0.3, 0.55, 4, 9), cloth);
        body.position.y = 1.35; g.add(body);
        var head = mesh(new THREE.SphereGeometry(0.25, 12, 10), skin);
        head.position.y = 2.0; g.add(head);
        var hood = mesh(new THREE.ConeGeometry(0.34, 0.45, 8), dark);
        hood.position.y = 2.24; g.add(hood);
        var cloak = mesh(new THREE.ConeGeometry(0.5, 1.2, 8, 1, true), cloth);
        cloak.position.set(0, 1.35, -0.08); g.add(cloak);
        var emblem = mesh(new THREE.OctahedronGeometry(0.11, 0), new THREE.MeshStandardMaterial({
          color: col, emissive: col, emissiveIntensity: 1.8, roughness: 0.2
        }));
        emblem.position.set(0, 1.55, 0.3); g.add(emblem);
        var tag = makeNameTag((s.vip ? '♛ ' : '') + info.name, info.color);
        tag.position.y = 2.72; g.add(tag);
        var barBg = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 0.1),
          new THREE.MeshBasicMaterial({ color: 0x140a0d, transparent: true, opacity: 0.85, depthTest: false }));
        barBg.position.y = 2.52; g.add(barBg);
        var bar = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 0.1),
          new THREE.MeshBasicMaterial({ color: 0x6fe3a0, depthTest: false }));
        bar.position.set(0, 2.52, 0.012); g.add(bar);

        var sx = Number(s.x) || 0, sz = Number(s.z) || 12;
        g.position.set(sx, Number(s.y) || groundY(sx, sz), sz);
        g.rotation.y = Number(s.rot) || Math.PI;
        remoteGroup.add(g);
        return {
          id: info.id, name: info.name, color: info.color,
          group: g, bar: bar, barBg: barBg,
          targetPos: new THREE.Vector3(sx, Number(s.y) || groundY(sx, sz), sz),
          targetRot: Number(s.rot) || Math.PI,
          hp: 1, moving: false, bob: Math.random() * TAU
        };
      }

      function applyRemoteState(id, s) {
        var rp = remotePlayers[id];
        if (!rp || !s) return;
        var x = Number(s.x) || 0, z = Number(s.z) || 12;
        rp.targetPos.set(x, Number(s.y) || groundY(x, z), z);
        rp.targetRot = Number(s.rot) || 0;
        var hp = Number(s.hp), maxHp = Number(s.maxHp);
        rp.hp = maxHp > 0 ? clamp(hp / maxHp, 0, 1) : 1;
        rp.moving = !!s.moving;
        rp.bar.scale.x = Math.max(0.001, rp.hp);
        rp.bar.position.x = -(1 - rp.hp) * 0.7;
        rp.bar.material.color.setHex(rp.hp > 0.5 ? 0x6fe3a0 : (rp.hp > 0.25 ? 0xe7c37a : 0xff5c6c));
      }

      function upsertRemote(info) {
        if (!info || !info.id) return;
        if (netUser && info.id === netUser.id) return;
        var rp = remotePlayers[info.id];
        if (!rp) {
          rp = makeRemoteAvatar(info);
          remotePlayers[info.id] = rp;
        }
        rp.name = info.name;
        if (info.state) applyRemoteState(info.id, info.state);
        updateOnlineUI();
      }

      function removeRemote(id) {
        var rp = remotePlayers[id];
        if (!rp) return;
        remoteGroup.remove(rp.group);
        disposeGeometries(rp.group);
        delete remotePlayers[id];
        updateOnlineUI();
      }

      function clearRemotePlayers() {
        for (var id in remotePlayers) {
          if (Object.prototype.hasOwnProperty.call(remotePlayers, id)) {
            remoteGroup.remove(remotePlayers[id].group);
            disposeGeometries(remotePlayers[id].group);
            delete remotePlayers[id];
          }
        }
        updateOnlineUI();
      }

      function updateRemotePlayers(dt) {
        var k = 1 - Math.exp(-11 * dt);
        for (var id in remotePlayers) {
          if (!Object.prototype.hasOwnProperty.call(remotePlayers, id)) continue;
          var rp = remotePlayers[id];
          rp.group.position.lerp(rp.targetPos, k);
          var diff = ((rp.targetRot - rp.group.rotation.y + Math.PI * 3) % TAU) - Math.PI;
          rp.group.rotation.y += diff * (1 - Math.exp(-12 * dt));
          rp.bob += dt * (rp.moving ? 9 : 2);
          rp.group.position.y += rp.moving ? Math.abs(Math.sin(rp.bob)) * 0.05 : Math.sin(rp.bob) * 0.015;
        }
      }

      // ------------------------------------------------------------------
      // Состояние игры
      // ------------------------------------------------------------------
      var state = 'loading';
      var panelOpen = null;
      var time = 0;
      var playTime = 0;
      var shake = 0;
      var shopTab = 'gear';
      var chatOpen = false;
      var netUser = null;
      var remotePlayers = {};
      var netTick = 0;
      var cameraYaw = 0, cameraPitch = 0.36, cameraDist = 9.5;
      var camTarget = new THREE.Vector3();
      var menuYaw = 0;

      // Все постоянные улучшения (обычные и VIP) хранятся в одном блоке.
      var UPGRADE_KEYS = [
        'hp', 'stamina', 'crit', 'gold', 'aura',
        'mana', 'armor', 'regen', 'xp', 'critdmg', 'swift',
        'vipWings', 'vipCrown', 'vipPet', 'vipAura', 'vipBlade'
      ];
      var FLAG_UPGRADES = {
        aura: 1, vipWings: 1, vipCrown: 1, vipPet: 1, vipAura: 1, vipBlade: 1
      };
      function defaultUpgrades() {
        var u = {};
        for (var i = 0; i < UPGRADE_KEYS.length; i++) u[UPGRADE_KEYS[i]] = 0;
        return u;
      }

      // Основная история — длинная цепочка заданий.
      var MAIN_QUESTS_BASE = [
        { id: 'talk_elder',   name: 'Разговор со Старейшиной',  desc: 'Поговорите со старейшиной в деревне Эмберфолл.', goal: 1,  type: 'talk' },
        { id: 'clear_camp',   name: 'Зачистка окраины',        desc: 'Победите 10 врагов около деревни и дорог.',       goal: 10, type: 'kills' },
        { id: 'find_chests',  name: 'Поиски припасов',         desc: 'Откройте 3 сундука в окрестностях.',              goal: 3,  type: 'chests' },
        { id: 'dungeon',      name: 'Первое подземелье',       desc: 'Зачистите подземелье и заберите награду.',         goal: 1,  type: 'dungeon' },
        { id: 'shade',        name: 'Тень руин',               desc: 'Победите босса Тень руин.',                       goal: 1,  type: 'boss0' },
        { id: 'ember',        name: 'Эмберный голем',          desc: 'Победите Эмберного голема.',                      goal: 1,  type: 'boss1' },
        { id: 'warden',       name: 'Страж цитадели',          desc: 'Победите Стража цитадели.',                       goal: 1,  type: 'boss2' },
        { id: 'seal',         name: 'Печать Эмберфолла',       desc: 'Вернитесь к старейшине и завершите историю.',     goal: 1,  type: 'return' }
      ];

      function buildStoryQuests(){
        var q = [];
        var n = 1;
        function add(id,name,desc,goal,type){ q.push({id:id+'_'+n,name:'Глава '+n+': '+name,desc:desc,goal:goal,type:type}); n++; }
        add('talk','Прибытие в Эмберфолл','Поговорите со старейшиной и узнайте о беде.',1,'talk');
        add('kills','Первые враги','Победите 5 врагов у деревни.',5,'kills');
        add('chests','Сундуки у дороги','Откройте 1 сундук.',1,'chests');
        add('kills','Охрана тропы','Победите 10 врагов.',10,'kills');
        add('talk','Слухи от жителей','Поговорите с жителем деревни.',1,'talk');
        add('chests','Запасы для похода','Откройте 2 сундука.',2,'chests');
        add('kills','Зачистка поляны','Победите 15 врагов.',15,'kills');
        add('dungeon','Первый спуск','Зачистите подземелье.',1,'dungeon');
        add('talk','Доклад старейшине','Вернитесь и поговорите со старейшиной.',1,'talk');
        add('kills','Тропа к руинам','Победите 20 врагов.',20,'kills');
        add('boss0','Тень руин','Победите босса Тень руин.',1,'boss0');
        add('talk','После Тени','Поговорите с жителем после победы над Тенью.',1,'talk');
        add('chests','Трофеи руин','Откройте 3 сундука.',3,'chests');
        add('kills','Волны нежити','Победите 25 врагов.',25,'kills');
        add('dungeon','Глубокий спуск','Зачистите ещё одно подземелье.',1,'dungeon');
        add('talk','Совет торговца','Поговорите с торговцем.',1,'talk');
        add('kills','Дорога к кузнице','Победите 30 врагов.',30,'kills');
        add('chests','Спрятанные припасы','Откройте 4 сундука.',4,'chests');
        add('boss1','Эмберный голем','Победите Эмберного голема.',1,'boss1');
        add('talk','Весть о големе','Поговорите со старейшиной о големе.',1,'talk');
        add('kills','Ответный удар','Победите 35 врагов.',35,'kills');
        add('dungeon','Третье подземелье','Зачистите подземелье.',1,'dungeon');
        add('chests','Сокровища подземелий','Откройте 5 сундуков.',5,'chests');
        add('talk','Собрать отряд','Поговорите с жителем деревни.',1,'talk');
        add('kills','Осада монстров','Победите 40 врагов.',40,'kills');
        add('boss2','Страж цитадели','Победите Стража цитадели.',1,'boss2');
        add('talk','Падение стража','Поговорите со старейшиной.',1,'talk');
        add('return','Печать Эмберфолла','Вернитесь к старейшине и закрепите победу.',1,'return');
        add('kills','Новая угроза','Победите 45 врагов после печати.',45,'kills');
        add('chests','Сбор реликвий','Откройте 6 сундуков.',6,'chests');
        add('dungeon','Четвёртое подземелье','Зачистите подземелье.',1,'dungeon');
        add('talk','Слухи о птице-матери','Поговорите с жителем о Мать-птице.',1,'talk');
        add('kills','Небесные твари','Победите 50 врагов.',50,'kills');
        add('boss0','Возвращение Тени','Снова победите Тень руин.',1,'boss0');
        add('chests','Тайники руин','Откройте 7 сундуков.',7,'chests');
        add('talk','Подготовка к буре','Поговорите со старейшиной.',1,'talk');
        add('kills','Чистка дорог','Победите 55 врагов.',55,'kills');
        add('dungeon','Пятое подземелье','Зачистите последнее подземелье.',1,'dungeon');
        add('boss1','Гнев голема','Снова победите Эмберного голема.',1,'boss1');
        add('talk','Перед финалом','Поговорите с торговцем перед финалом.',1,'talk');
        add('kills','Армия тьмы','Победите 60 врагов.',60,'kills');
        add('chests','Последние тайники','Откройте 8 сундуков.',8,'chests');
        add('boss2','Последний страж','Снова победите Стража цитадели.',1,'boss2');
        add('talk','Слова старейшины','Поговорите со старейшиной.',1,'talk');
        add('kills','Финальная зачистка','Победите 70 врагов.',70,'kills');
        add('dungeon','Испытание глубин','Зачистите подземелье ещё раз.',1,'dungeon');
        add('chests','Сокровища героя','Откройте 9 сундуков.',9,'chests');
        add('boss0','Тень, последняя битва','Победите Тень руин в финальном испытании.',1,'boss0');
        add('boss1','Голем, последняя битва','Победите Эмберного голема в финальном испытании.',1,'boss1');
        add('boss2','Страж, последняя битва','Победите Стража цитадели в финальном испытании.',1,'boss2');
        add('talk','Совет перед легендой','Поговорите с жителем деревни.',1,'talk');
        add('kills','Легендарный охотник','Победите 80 врагов.',80,'kills');
        add('chests','Коллекционер','Откройте 10 сундуков.',10,'chests');
        add('dungeon','Погружение в тьму','Зачистите подземелье.',1,'dungeon');
        add('talk','Клятва героя','Поговорите со старейшиной.',1,'talk');
        add('kills','Покой Эмберфолла','Победите 90 врагов.',90,'kills');
        add('chests','Наследие руин','Откройте 12 сундуков.',12,'chests');
        add('dungeon','Последний спуск','Зачистите подземелье.',1,'dungeon');
        add('kills','Вечный дозор','Победите 100 врагов.',100,'kills');
        add('return','Легенда Эмберфолла','Вернитесь к старейшине и станьте легендой.',1,'return');
        // гарантируем 60+
        while (q.length < 60) {
          var i = q.length + 1;
          add('kills','Охота героя '+i,'Победите ещё врагов и защитите Эмберфолл.', 100 + (i-60)*5, 'kills');
        }
        return q;
      }

      var STORY_QUESTS = buildStoryQuests();
      var MAIN_QUESTS = MAIN_QUESTS_BASE;
      var selectedMode = 'normal';
      function activeMainQuests(){
        var m = (player && player.mode) || selectedMode || 'normal';
        return (m === 'story' || m === 'hardcore') ? STORY_QUESTS : MAIN_QUESTS_BASE;
      }
      function setGameModeDifficulty(mode){
        selectedMode = mode || 'normal';
        if (player) player.mode = selectedMode;
        MAIN_QUESTS = activeMainQuests();
      }
      function isHardcore(){ return ((player && player.mode) || selectedMode) === 'hardcore'; }
      function isStoryMode(){ var m=((player && player.mode) || selectedMode); return m==='story' || m==='hardcore'; }

      // Дополнительные задания — выполняются параллельно с основным сюжетом.
      var SIDE_QUESTS = [
        { id: 'goblins',    name: 'Гоблинская засада',      goal: 12, desc: 'Уничтожьте 12 гоблинов любого вида.',        reward: { gold: 120, xp: 60,  potions: 1 }, minLevel: 1 },
        { id: 'archers',    name: 'Меткие цели',            goal: 6,  desc: 'Победите 6 гоблинов-лучников.',              reward: { gold: 140, xp: 80 },              minLevel: 1 },
        { id: 'shamans',    name: 'Разрушить чары',         goal: 3,  desc: 'Победите 3 гоблинов-шаманов.',               reward: { gold: 180, xp: 100, potions: 2 }, minLevel: 2 },
        { id: 'skeletons',  name: 'Кости на песке',         goal: 10, desc: 'Уничтожьте 10 скелетов.',                    reward: { gold: 150, xp: 90 },              minLevel: 2 },
        { id: 'orcs',       name: 'Гроза берсерков',        goal: 3,  desc: 'Победите 3 орков-берсерков.',                reward: { gold: 260, xp: 140, potions: 2 }, minLevel: 3 },
        { id: 'wisps',      name: 'Светлячки руин',         goal: 10, desc: 'Победите 10 светляков-духов.',               reward: { gold: 120, xp: 70 },              minLevel: 1 },
        { id: 'raiders',    name: 'Дорога без разбойников', goal: 8,  desc: 'Победите 8 разбойников.',                    reward: { gold: 160, xp: 90 },              minLevel: 2 },
        { id: 'golems',     name: 'Каменная угроза',        goal: 2,  desc: 'Победите 2 каменных голема.',                reward: { gold: 220, xp: 120, potions: 1 }, minLevel: 4 },
        { id: 'chests',     name: 'Искатель сокровищ',      goal: 5,  desc: 'Откройте 5 сундуков на карте.',              reward: { gold: 180, xp: 70 },              minLevel: 1 },
        { id: 'dungeons',   name: 'Исследователь подземелий', goal: 2, desc: 'Зачистите 2 подземелья.',                  reward: { gold: 320, xp: 220, potions: 2 }, minLevel: 3 },
        { id: 'talks',      name: 'Знакомство с деревней',  goal: 3,  desc: 'Поговорите с 3 жителями деревни.',           reward: { gold: 90,  xp: 50 },              minLevel: 1 },
        { id: 'trades',     name: 'Умелый торговец',        goal: 2,  desc: 'Поторгуйтесь с жителями 2 раза.',            reward: { gold: 140, xp: 60 },              minLevel: 1 },
        { id: 'level',      name: 'Восхождение',            goal: 5,  desc: 'Достигните 5 уровня.',                       reward: { gold: 200, potions: 3 },          minLevel: 1 },
        { id: 'level8',     name: 'Герой Эмберфолла',       goal: 8,  desc: 'Достигните 8 уровня.',                       reward: { gold: 350, potions: 3 },          minLevel: 5 }
      ];
      function defaultQuests() {
        var q = {};
        for (var i = 0; i < SIDE_QUESTS.length; i++) q[SIDE_QUESTS[i].id] = 0;
        return q;
      }

      // Достижения — награды за стиль игры.
      var ACHIEVEMENTS = [
        { id: 'first_blood', name: 'Первая кровь',      desc: 'Победите первого врага.',             goal: 1,  stat: 'kills',    reward: { gold: 30 } },
        { id: 'hunter',      name: 'Охотник',           desc: 'Победите 25 врагов.',                 goal: 25, stat: 'kills',    reward: { gold: 120, xp: 80 } },
        { id: 'slayer',      name: 'Истребитель',       desc: 'Победите 60 врагов.',                 goal: 60, stat: 'kills',    reward: { gold: 260, xp: 160 } },
        { id: 'rich',        name: 'Кошель звонкий',    desc: 'Накопите 500 золота (за всё время).', goal: 500,stat: 'goldEarned', reward: { gold: 80, potions: 1 } },
        { id: 'explorer',    name: 'Исследователь',     desc: 'Откройте 5 сундуков.',                goal: 5,  stat: 'chests',   reward: { gold: 100 } },
        { id: 'boss1',       name: 'Победитель арены',  desc: 'Победите первого босса.',             goal: 1,  stat: 'bossKills', reward: { gold: 180, xp: 120 } },
        { id: 'boss3',       name: 'Легенда руин',      desc: 'Победите всех трёх хранителей.',      goal: 3,  stat: 'bossKills', reward: { gold: 500, xp: 300, potions: 2 } },
        { id: 'mage',        name: 'Маг',               desc: 'Используйте магию 20 раз.',           goal: 20, stat: 'spells',   reward: { gold: 90, xp: 60 } },
        { id: 'critmaster',  name: 'Мастер критов',     desc: 'Нанесите 15 критических ударов.',     goal: 15, stat: 'crits',    reward: { gold: 100, xp: 70 } },
        { id: 'survivor',    name: 'Выживший',          desc: 'Достигните 5 уровня.',                goal: 5,  stat: 'level',     reward: { gold: 120 } }
      ];
      function defaultAchievements() {
        var a = {};
        for (var i = 0; i < ACHIEVEMENTS.length; i++) a[ACHIEVEMENTS[i].id] = false;
        return a;
      }

      var player = {
        pos: new THREE.Vector3(0, groundY(0, 12), 12),
        vel: new THREE.Vector3(),
        yaw: Math.PI,
        hp: 100, maxHp: 100, mp: 60, maxMp: 60, stamina: 100, maxStamina: 100,
        level: 1, xp: 0, xpNext: 60, gold: 25, rubies: 0, potions: 3,
        mode: 'normal',
        str: 10, agi: 8, int: 10, skillPoints: 0,
        attackCd: 0, spellCd: 0, dodgeCd: 0, invuln: 0, attackAnim: 0,
        novaCd: 0, dashCd: 0, slamCd: 0,
        dodgeT: 0, dodgeDir: new THREE.Vector3(),
        kills: 0, crits: 0, spells: 0, deaths: 0,
        goldEarned: 0, chestsOpened: 0, bossesKilled: 0, talks: 0, trades: 0,
        upgrades: defaultUpgrades(),
        quests: defaultQuests(),
        ach: defaultAchievements(),
        aura: false
      };

      // ------------------------------------------------------------------
      // Оружие, броня и магазин
      // ------------------------------------------------------------------
      var WEAPONS = {
        sword:      { name: 'Клинок странника', dmg: 1.00, reach: 2.9, speed: 0.48, type: 'melee' },
        greatsword: { name: 'Меч паладина',     dmg: 1.55, reach: 3.4, speed: 0.62, type: 'melee' },
        staff:      { name: 'Посох чародея',    dmg: 0.85, reach: 3.1, speed: 0.58, type: 'bolt' },
        bow:        { name: 'Лук следопыта',    dmg: 1.20, reach: 40,  speed: 0.72, type: 'arrow' }
      };
      var ARMORS = {
        cloak:   { name: 'Плащ стражника', def: 2 },
        leather: { name: 'Кожаная броня',  def: 5 },
        chain:   { name: 'Кольчуга',       def: 9 },
        plate:   { name: 'Латные доспехи', def: 14 }
      };
      var SHOP_ITEMS = [
        { id: 'greatsword', icon: '⚔', name: 'Меч паладина',     price: 170, kind: 'weapon', desc: 'Урон ×1.55, дальность ниже' },
        { id: 'staff',      icon: '✦', name: 'Посох чародея',    price: 130, kind: 'weapon', desc: 'Стреляет зарядом без затрат маны' },
        { id: 'bow',        icon: '➶', name: 'Лук следопыта',    price: 150, kind: 'weapon', desc: 'Дальний бой, урон ×1.2' },
        { id: 'leather',    icon: '🛡', name: 'Кожаная броня',    price: 80,  kind: 'armor',   desc: 'Защита +5' },
        { id: 'chain',      icon: '🛡', name: 'Кольчуга',         price: 160, kind: 'armor',   desc: 'Защита +9' },
        { id: 'plate',      icon: '🛡', name: 'Латные доспехи',   price: 280, kind: 'armor',   desc: 'Защита +14' }
      ];

      // Постоянные и разовые траты золота. Сервер проверяет те же цены и лимиты.
      var SPEND_ITEMS = [
        { id: 'potion',   icon: '🧪', name: 'Зелье исцеления',  price: 25,  max: 999, kind: 'potion',   desc: '+1 зелье в инвентарь' },
        { id: 'heal',     icon: '✨', name: 'Полное исцеление', price: 15,  max: 999, kind: 'heal',     desc: 'Здоровье, мана и выносливость' },
        { id: 'hp',       icon: '❤',  name: 'Оберег жизни',     price: 120, max: 10,  kind: 'upgrade',  desc: '+20 к максимальному здоровью' },
        { id: 'stamina',  icon: '⚡', name: 'Дыхание ветра',    price: 100, max: 10,  kind: 'upgrade',  desc: '+15 к максимальной выносливости' },
        { id: 'crit',     icon: '🎯', name: 'Глаз охотника',    price: 140, max: 15,  kind: 'upgrade',  desc: '+1% к шансу крита' },
        { id: 'gold',     icon: '💰', name: 'Чутьё на золото',  price: 180, max: 10,  kind: 'upgrade',  desc: '+10% золота с врагов и сундуков' },
        { id: 'respec',   icon: '🔄', name: 'Сброс навыков',    price: 150, max: 999, kind: 'respec',   desc: 'Вернуть все вложенные очки' },
        { id: 'teleport', icon: '🌀', name: 'Портальный камень', price: 30,  max: 999, kind: 'teleport', desc: 'Телепорт в деревню Эмберхолм' },
        { id: 'lucky',    icon: '🎁', name: 'Сундук удачи',     price: 60,  max: 999, kind: 'lucky',    desc: 'Случайно: золото или зелье' },
        { id: 'aura',     icon: '🔥', name: 'Аура пепла',       price: 300, max: 1,   kind: 'aura',     desc: 'Огненная аура вокруг героя' },
        { id: 'mana',     icon: '💧', name: 'Источник маны',    price: 110, max: 10,  kind: 'upgrade',  desc: '+15 к максимальной мане' },
        { id: 'armor',    icon: '🛡', name: 'Закалка',           price: 150, max: 8,   kind: 'upgrade',  desc: '+2 к защите (всегда)' },
        { id: 'regen',    icon: '🌿', name: 'Сердце леса',      price: 200, max: 5,   kind: 'upgrade',  desc: '+1,5 HP/с и +0,5 MP/с регенерации' },
        { id: 'xp',       icon: '📜', name: 'Книга опыта',      price: 220, max: 5,   kind: 'upgrade',  desc: '+10% получаемого опыта' },
        { id: 'critdmg',  icon: '💥', name: 'Острие судьбы',    price: 160, max: 5,   kind: 'upgrade',  desc: '+25% урона критических ударов' },
        { id: 'swift',    icon: '🌀', name: 'Шаг ветра',        price: 170, max: 5,   kind: 'upgrade',  desc: '+8% скорости передвижения' },
        { id: 'potion5',  icon: '🧪', name: 'Набор зелий',      price: 100, max: 999, kind: 'bundle',   desc: 'Сразу 5 зелий в инвентарь' },
        { id: 'rubyChest', icon: '💎', name: 'Рубиновый сундук', price: 3, max: 999, kind: 'rubyChest', currency:'rubies', desc: 'Открыть за рубины: золото и зелье' },
        { id: 'rubyBoost', icon: '✨', name: 'Рубиновый заряд',  price: 5, max: 999, kind: 'rubyBoost', currency:'rubies', desc: 'Временный бонус: лечит и даёт опыт' }
      ];
      // VIP-магазин: редкие косметические награды и эликсры за игровое золото.
      var VIP_ITEMS = [
        { id: 'vipWings',  icon: '🕊', name: 'Крылья зари',        price: 650,  max: 1,   kind: 'upgrade', minLevel: 3, vip: true, desc: 'Светящиеся крылья за спиной' },
        { id: 'vipCrown',  icon: '👑', name: 'Корона избранного',  price: 550,  max: 1,   kind: 'upgrade', minLevel: 2, vip: true, desc: 'Золотая корона с самоцветом' },
        { id: 'vipPet',    icon: '🔮', name: 'Дух-спутник Искра',  price: 800,  max: 1,   kind: 'upgrade', minLevel: 4, vip: true, desc: 'Летающий огонёк следует за вами' },
        { id: 'vipAura',   icon: '✨', name: 'Золотая аура',       price: 950,  max: 1,   kind: 'upgrade', minLevel: 5, vip: true, desc: 'Всегда горящая аура избранного' },
        { id: 'vipBlade',  icon: '⚔', name: 'Клинок Эмберфолла',  price: 1400, max: 1,   kind: 'upgrade', minLevel: 6, vip: true, desc: '+25% урона ближнего боя и золотое свечение' },
        { id: 'vipElixir', icon: '🧪', name: 'Эликсир титана',     price: 90,   max: 999, kind: 'elixir', minLevel: 2, vip: true, desc: '2 зелья и полное восстановление сил' }
      ];
      var ALL_SPEND_ITEMS = SPEND_ITEMS.concat(VIP_ITEMS);
      function defaultGear() {
        return {
          owned: { sword: true, greatsword: false, staff: false, bow: false,
                   cloak: true, leather: false, chain: false, plate: false },
          weapon: 'sword', armor: 'cloak'
        };
      }
      var gear = defaultGear();
      function currentWeapon() { return WEAPONS[gear.weapon] || WEAPONS.sword; }

      var CLASSES = {
        warrior:  { name: 'Воин', desc: 'Больше здоровья и защиты, силён в ближнем бою.', hp: 120, mp: 40, stamina: 110, str: 14, agi: 8, int: 6, weapon: 'sword', armor: 'leather' },
        mage:     { name: 'Маг', desc: 'Много маны и мощная магия, но меньше здоровья.', hp: 85, mp: 110, stamina: 90, str: 6, agi: 8, int: 16, weapon: 'staff', armor: 'cloak' },
        wanderer: { name: 'Странник', desc: 'Сбалансированный путник: ловкость, выживание и универсальность.', hp: 100, mp: 70, stamina: 115, str: 10, agi: 12, int: 10, weapon: 'bow', armor: 'leather' },
        rogue:    { name: 'Разбойник', desc: 'Быстрый и смертоносный, сильные рывки и криты.', hp: 100, mp: 50, stamina: 130, str: 10, agi: 14, int: 6, weapon: 'sword', armor: 'cloak' },
        archer:   { name: 'Лучник', desc: 'Ловкий дальний бой, высокий крит и выносливость.', hp: 95, mp: 60, stamina: 120, str: 8, agi: 14, int: 8, weapon: 'bow', armor: 'leather' }
      };
      var selectedClass = 'warrior';
      function getClassDef(id) { return CLASSES[id] || CLASSES.warrior; }

      function ensureUpgrades() {
        if (!player.upgrades || typeof player.upgrades !== 'object') player.upgrades = defaultUpgrades();
        for (var i = 0; i < UPGRADE_KEYS.length; i++) {
          var k = UPGRADE_KEYS[i];
          player.upgrades[k] = Math.max(0, Math.floor(Number(player.upgrades[k]) || 0));
          if (FLAG_UPGRADES[k]) player.upgrades[k] = Math.min(1, player.upgrades[k]);
        }
        if (!player.quests || typeof player.quests !== 'object') player.quests = defaultQuests();
        if (!player.ach || typeof player.ach !== 'object') player.ach = defaultAchievements();
        if (!player.marketClaims || typeof player.marketClaims !== 'object') player.marketClaims = {};
        if (typeof player.goldEarned !== 'number') player.goldEarned = Number(player.gold) || 0;
        if (typeof player.rubies !== 'number' || !isFinite(player.rubies)) player.rubies = 0;
        if (typeof player.chestsOpened !== 'number') player.chestsOpened = 0;
        if (typeof player.bossesKilled !== 'number') player.bossesKilled = 0;
        if (typeof player.talks !== 'number') player.talks = 0;
        if (typeof player.trades !== 'number') player.trades = 0;
      }
      function recalcStats(full) {
        ensureUpgrades();
        var cd = getClassDef(player.classId || selectedClass || 'warrior');
        player.maxHp = (cd.hp || 100) + (player.level - 1) * 12 + Math.max(0, (player.str - 10)) * 8 + player.upgrades.hp * 20;
        player.maxMp = (cd.mp || 60) + (player.level - 1) * 6 + Math.max(0, (player.int - 10)) * 6 + player.upgrades.mana * 15;
        player.maxStamina = (cd.stamina || 100) + Math.max(0, (player.agi - 10)) * 3 + player.upgrades.stamina * 15;
        if (full) {
          player.hp = player.maxHp;
          player.mp = player.maxMp;
          player.stamina = player.maxStamina;
        } else {
          player.hp = Math.min(player.hp, player.maxHp);
          player.mp = Math.min(player.mp, player.maxMp);
          player.stamina = Math.min(player.stamina, player.maxStamina);
        }
      }
      function critChance() {
        return 0.07 + player.agi * 0.007 + (player.upgrades.crit || 0) * 0.01;
      }
      function critMultiplier(kind) {
        return (kind === 'spell' ? 1.7 : 2) + (player.upgrades.critdmg || 0) * 0.25;
      }
      function goldMultiplier() {
        return 1 + (player.upgrades.gold || 0) * 0.1;
      }
      function xpMultiplier() {
        return 1 + (player.upgrades.xp || 0) * 0.1;
      }

      var quest = {
        main: 0, mainProg: 0, mainBase: 0,
        // legacy fields kept for compatibility
        stage: 0, guardKills: 0, goal: 10, bossKills: 0, bossGoal: 3
      };
      var bossDead = [false, false, false, false];
      var enemies = [];
      var corpses = [];
      var projectiles = [];
      var particles = [];
      var slashes = [];
      var interactables = [];
      var bossRef = null;
      var spawnTimer = 0;
      var shopDiscount = 0; // скидка от торга, %
      var talkedSet = {};
      var pvpEnabled = false;
      var dungeonAutoCd = 0;
      var voiceEnabled = false, localVoiceStream = null, voicePeers = {};

      var chestPositions = [
        [-9, 2], [16, -16], [-20, -12], [7, -45], [-6, -44],
        [58, -10], [84, 36], [102, -12], [-52, 30], [-88, -18],
        [-120, -70], [40, 92], [140, -95], [-35, -120], [120, 130],
        [-150, 40]
      ];
      // Часть сундуков содержит VIP-награды (одноразово, сохраняется по opened-флагу).
      var chestVipLoot = [null, 'vipCrown', null, 'vipWings', 'vipPet', null, null, 'vipAura', null, null, null, 'vipBlade', null, null, null, null];
      for (var ci = 0; ci < chestPositions.length; ci++) {
        var chx = chestPositions[ci][0], chz = chestPositions[ci][1];
        var chest = new THREE.Group();
        var vipLoot = chestVipLoot[ci] || null;
        var body = mesh(new THREE.BoxGeometry(1.1, 0.6, 0.75), new THREE.MeshStandardMaterial({ color: vipLoot ? 0x5a3f1a : 0x5a3c26, roughness: 0.85 }));
        body.position.y = 0.3; chest.add(body);
        var lidPivot = new THREE.Group();
        lidPivot.position.set(0, 0.6, -0.36);
        var lid = mesh(new THREE.BoxGeometry(1.14, 0.24, 0.8), new THREE.MeshStandardMaterial({ color: vipLoot ? 0x7a5a2a : 0x6b4930, roughness: 0.85 }));
        lid.position.z = 0.36; lidPivot.add(lid); chest.add(lidPivot);
        var trim = mesh(new THREE.BoxGeometry(1.16, 0.12, 0.8), new THREE.MeshStandardMaterial({ color: 0xc9a24f, metalness: 0.8, roughness: 0.3 }));
        trim.position.y = 0.63; chest.add(trim);
        var lock = mesh(new THREE.BoxGeometry(0.16, 0.2, 0.08), new THREE.MeshStandardMaterial({ color: 0xe7c37a, emissive: 0x6b4c17, emissiveIntensity: 1, metalness: 0.8 }));
        lock.position.set(0, 0.55, 0.4); chest.add(lock);
        if (vipLoot) {
          var glow = new THREE.PointLight(0xffd36a, 1.8, 7, 2);
          glow.position.set(0, 1.0, 0);
          chest.add(glow);
          var mark = mesh(new THREE.TorusGeometry(0.42, 0.04, 6, 24), new THREE.MeshBasicMaterial({ color: 0xffd36a, transparent: true, opacity: 0.85 }));
          mark.rotation.x = -Math.PI / 2; mark.position.y = 0.03;
          chest.add(mark);
        }
        chest.position.set(chx, groundY(chx, chz), chz);
        chest.rotation.y = rand(-0.5, 0.5);
        scene.add(chest);
        interactables.push({ kind: 'chest', pos: new THREE.Vector3(chx, 0, chz), group: chest, lid: lidPivot, opened: false, index: ci, vipLoot: vipLoot });
      }
      interactables.push({
        kind: 'fire', pos: new THREE.Vector3(0, 0, 14), group: fireGroup
      });

      // ------------------------------------------------------------------
      // Деревня, жители и подземелье
      // ------------------------------------------------------------------
      var villagers = [];
      var portals = [];
      var activeDungeon = null;

      function addBox(w, h, d, mat, x, y, z, parent) {
        var b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
        b.position.set(x, y, z);
        b.castShadow = true; b.receiveShadow = true;
        parent.add(b);
        return b;
      }
      function makePortal(x, z, color, inside) {
        var g = new THREE.Group();
        var stone = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.4, 3.2, 7), stoneDark);
        stone.position.set(-1.15, 1.6, 0); g.add(stone);
        var stone2 = stone.clone(); stone2.position.x = 1.15; g.add(stone2);
        var arch = new THREE.Mesh(new THREE.TorusGeometry(1.15, 0.16, 6, 24, Math.PI), stoneMat);
        arch.position.y = 3.1; g.add(arch);
        var field = new THREE.Mesh(new THREE.PlaneGeometry(2.1, 2.9), new THREE.MeshBasicMaterial({
          color: color, transparent: true, opacity: inside ? 0.34 : 0.28,
          blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide
        }));
        field.position.y = 1.7; g.add(field);
        var pl = new THREE.PointLight(color, 2.4, 12, 2);
        pl.position.y = 1.8; g.add(pl);
        g.position.set(x, groundY(x, z), z);
        scene.add(g);
        portals.push({ group: g, field: field, phase: rand(0, TAU) });
        return g;
      }
      function makeHouse(x, z, rot, tint) {
        var g = new THREE.Group();
        var wallMat = new THREE.MeshStandardMaterial({ color: tint, roughness: 0.95, flatShading: true });
        addBox(5.2, 2.7, 4.4, wallMat, 0, 1.35, 0, g);
        var roof = new THREE.Mesh(new THREE.ConeGeometry(4.2, 2.1, 4), new THREE.MeshStandardMaterial({
          color: 0x6f3f31, roughness: 0.95, flatShading: true
        }));
        roof.position.y = 3.6; roof.rotation.y = Math.PI / 4; roof.castShadow = true; g.add(roof);
        addBox(1.0, 1.7, 0.12, new THREE.MeshStandardMaterial({ color: 0x4a3323, roughness: 1 }), 0, 0.85, 2.25, g);
        var winMat = new THREE.MeshStandardMaterial({ color: 0xffd27a, emissive: 0xffa93c, emissiveIntensity: 1.5 });
        addBox(0.7, 0.7, 0.08, winMat, -1.65, 1.6, 2.24, g);
        addBox(0.7, 0.7, 0.08, winMat, 1.65, 1.6, 2.24, g);
        g.position.set(x, groundY(x, z), z);
        g.rotation.y = rot;
        scene.add(g);
      }
      function makeTavern(x, z, name) {
        var g = new THREE.Group();
        var wallMat = new THREE.MeshStandardMaterial({ color: 0x8b5a3c, roughness: 0.95, flatShading: true });
        addBox(7.2, 3.2, 5.6, wallMat, 0, 1.6, 0, g);
        var roof = new THREE.Mesh(new THREE.ConeGeometry(5.2, 2.6, 4), new THREE.MeshStandardMaterial({ color: 0x7a2f2f, roughness: 0.95, flatShading: true }));
        roof.position.y = 4.2; roof.rotation.y = Math.PI / 4; roof.castShadow = true; g.add(roof);
        addBox(1.2, 1.9, 0.12, new THREE.MeshStandardMaterial({ color: 0x3f2a1d, roughness: 1 }), 0, 0.95, 2.86, g);
        var winMat = new THREE.MeshStandardMaterial({ color: 0xffd27a, emissive: 0xffa93c, emissiveIntensity: 1.8 });
        addBox(0.9, 0.8, 0.08, winMat, -2.2, 1.8, 2.84, g);
        addBox(0.9, 0.8, 0.08, winMat, 2.2, 1.8, 2.84, g);
        // вывеска
        var sign = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.8, 0.1), new THREE.MeshStandardMaterial({ color: 0x5b3a22, roughness: 0.9 }));
        sign.position.set(2.9, 2.1, 2.2); sign.rotation.y = 0.4; g.add(sign);
        var glow = new THREE.PointLight(0xffb45a, 1.6, 12, 2);
        glow.position.set(0, 2.5, 1.5); g.add(glow);
        g.position.set(x, groundY(x, z), z);
        scene.add(g);
        interactables.push({ kind: 'tavern', pos: new THREE.Vector3(x, 0, z + 2.8), group: g, name: name || 'Таверна' });
      }

      function makeVillager(role) {
        var g = new THREE.Group();
        var color = role === 'merchant' ? 0x9a6a3c : (role === 'guard' ? 0x496f92 : (role === 'elder' ? 0x8a5aa8 : 0x6b7f5a));
        var cloth = new THREE.MeshStandardMaterial({ color: color, roughness: 0.92 });
        var leather = new THREE.MeshStandardMaterial({ color: 0x5b4634, roughness: 0.95 });
        var skin = new THREE.MeshStandardMaterial({ color: 0xe1bf9a, roughness: 0.78 });
        var hair = new THREE.MeshStandardMaterial({ color: role === 'elder' ? 0xc9c2b8 : 0x5a3f2a, roughness: 1 });
        var body = new THREE.Mesh(new THREE.CapsuleGeometry(0.28, 0.48, 5, 10), cloth);
        body.position.y = 1.08; body.castShadow = true; g.add(body);
        var shoulders = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.16, 0.3), cloth);
        shoulders.position.y = 1.42; g.add(shoulders);
        var neck = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.12, 0.12, 8), skin);
        neck.position.y = 1.55; g.add(neck);
        var head = new THREE.Mesh(new THREE.SphereGeometry(0.23, 14, 12), skin);
        head.position.set(0, 1.76, 0); head.scale.set(0.95, 1.02, 0.92); head.castShadow = true; g.add(head);
        var hairMesh = new THREE.Mesh(new THREE.SphereGeometry(0.225, 12, 10), hair);
        hairMesh.position.set(0, 1.82, -0.01); hairMesh.scale.set(1.02, 0.7, 0.96); g.add(hairMesh);
        for (var s = -1; s <= 1; s += 2) {
          var eye = new THREE.Mesh(new THREE.SphereGeometry(0.02, 8, 8), new THREE.MeshStandardMaterial({ color: 0x2f3a3f, roughness: 0.4 }));
          eye.position.set(s * 0.07, 1.77, 0.2); g.add(eye);
          var arm = new THREE.Mesh(new THREE.CapsuleGeometry(0.075, 0.38, 4, 8), cloth);
          arm.position.set(s * 0.36, 1.12, 0); arm.rotation.z = s * 0.12; g.add(arm);
          var hand = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 8), skin);
          hand.position.set(s * 0.42, 0.82, 0.04); g.add(hand);
          var leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.095, 0.4, 4, 8), leather);
          leg.position.set(s * 0.13, 0.38, 0); leg.castShadow = true; g.add(leg);
          var boot = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.12, 0.28), new THREE.MeshStandardMaterial({ color: 0x3a2a20, roughness: 1 }));
          boot.position.set(s * 0.13, 0.08, 0.05); g.add(boot);
        }
        if (role !== 'guard') {
          var hat = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.3, 0.18, 10), cloth);
          hat.position.y = 1.98; g.add(hat);
        } else {
          var helm = new THREE.Mesh(new THREE.SphereGeometry(0.24, 12, 10, 0, TAU, 0, Math.PI * 0.58), new THREE.MeshStandardMaterial({ color: 0x7a8ea0, metalness: 0.6, roughness: 0.35 }));
          helm.position.y = 1.8; g.add(helm);
        }
        if (role === 'guard') {
          var spear = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.04, 2.2, 6), barkMat);
          spear.position.set(0.46, 1.2, 0); spear.rotation.z = -0.18; g.add(spear);
          var spearTip = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.22, 6), new THREE.MeshStandardMaterial({ color: 0xaebbc5, metalness: 0.8, roughness: 0.25 }));
          spearTip.position.set(0.18, 2.28, 0); spearTip.rotation.z = -0.18; g.add(spearTip);
        }
        if (role === 'merchant') {
          var bag = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), leather);
          bag.position.set(-0.42, 0.88, 0.08); bag.scale.y = 1.1; g.add(bag);
        }
        return g;
      }
      function spawnVillager(role, x, z, name) {
        var vis = makeVillager(role);
        vis.position.set(x, groundY(x, z), z);
        scene.add(vis);
        villagers.push({
          role: role, name: name || role, group: vis, pos: new THREE.Vector3(x, 0, z),
          target: new THREE.Vector3(x, 0, z), wanderT: rand(1, 5),
          baseRot: rand(0, TAU)
        });
      }

      // Деревня: дома, колодец, забор, лавка и жители.
      makeHouse(VILLAGE.x - 10, VILLAGE.z - 8, 0.3, 0xc9a878);
      makeHouse(VILLAGE.x + 9, VILLAGE.z - 7, -0.5, 0xb99b70);
      makeHouse(VILLAGE.x - 11, VILLAGE.z + 10, 2.7, 0xc6a982);
      makeHouse(VILLAGE.x + 8, VILLAGE.z + 11, 3.4, 0xb59a74);

      var well = new THREE.Group();
      var wellBase = new THREE.Mesh(new THREE.CylinderGeometry(1.7, 1.9, 0.9, 12), stoneMat);
      wellBase.position.y = 0.45; wellBase.castShadow = true; well.add(wellBase);
      var water = new THREE.Mesh(new THREE.CircleGeometry(1.5, 16), new THREE.MeshStandardMaterial({
        color: 0x257c8a, emissive: 0x0b3540, emissiveIntensity: 0.5, roughness: 0.15, metalness: 0.3
      }));
      water.rotation.x = -Math.PI / 2; water.position.y = 0.92; well.add(water);
      for (var wp = -1; wp <= 1; wp += 2) {
        addBox(0.16, 2.1, 0.16, barkMat, wp * 1.5, 1.9, 0, well);
      }
      var wellRoof = new THREE.Mesh(new THREE.ConeGeometry(2.3, 1.1, 4), new THREE.MeshStandardMaterial({ color: 0x7b4a34, roughness: 1 }));
      wellRoof.position.y = 3.2; wellRoof.rotation.y = Math.PI / 4; well.add(wellRoof);
      well.position.set(VILLAGE.x, groundY(VILLAGE.x, VILLAGE.z), VILLAGE.z);
      scene.add(well);

      for (var fg = 0; fg < 360; fg += 18) {
        var fa = (fg / 360) * TAU;
        var fx = VILLAGE.x + Math.cos(fa) * 21, fz = VILLAGE.z + Math.sin(fa) * 21;
        if (Math.abs(fx - VILLAGE.x) < 5 && fz > VILLAGE.z + 12) continue;
        var post = new THREE.Mesh(new THREE.BoxGeometry(0.16, 1.1, 0.16), barkMat);
        post.position.set(fx, groundY(fx, fz) + 0.55, fz); post.castShadow = true; scene.add(post);
        var rail = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.1, 1.8), barkMat);
        rail.position.set(fx, groundY(fx, fz) + 0.7, fz + 0.9);
        rail.rotation.y = -fa; scene.add(rail);
      }

      var stallX = VILLAGE.x + 3, stallZ = VILLAGE.z + 2;
      var stall = new THREE.Group();
      addBox(2.6, 0.15, 1.3, new THREE.MeshStandardMaterial({ color: 0x7a5234, roughness: 1 }), 0, 1.0, 0, stall);
      var canopy = new THREE.Mesh(new THREE.ConeGeometry(2.2, 1.2, 4), new THREE.MeshStandardMaterial({
        color: 0x9b3f46, roughness: 0.95
      }));
      canopy.position.y = 2.7; canopy.rotation.y = Math.PI / 4; stall.add(canopy);
      for (var sc = -1; sc <= 1; sc += 2) {
        addBox(0.12, 2.1, 0.12, barkMat, sc * 1.15, 1.05, -0.5, stall);
      }
      var sign = addBox(1.9, 0.5, 0.1, new THREE.MeshStandardMaterial({
        color: 0x3b2a1c, emissive: 0x2b1b0c, emissiveIntensity: 0.4, roughness: 1
      }), 0, 2.25, 0.75, stall);
      stall.position.set(stallX, groundY(stallX, stallZ), stallZ);
      stall.rotation.y = Math.PI;
      scene.add(stall);
      interactables.push({ kind: 'shop', pos: new THREE.Vector3(stallX, 0, stallZ), group: stall });

      // Таверны (отдых, слухи, клановый сбор)
      makeTavern(VILLAGE.x + 18, VILLAGE.z - 2, 'Таверна «Пепельный кубок»');
      makeTavern(-120, 105, 'Таверна «Северный привал»');
      spawnVillager('merchant', VILLAGE.x + 17, VILLAGE.z + 1.5, 'Трактирщик Брам');

      spawnVillager('merchant', stallX, stallZ + 1.8, 'Марко Торговец');
      spawnVillager('elder', VILLAGE.x - 6, VILLAGE.z - 2, 'Старейшина Эйра');
      spawnVillager('guard', VILLAGE.x - 4, VILLAGE.z + 5, 'Страж Брин');
      spawnVillager('guard', VILLAGE.x + 5, VILLAGE.z - 4, 'Страж Дорн');
      var villNames = ['Лина', 'Ферн', 'Олли', 'Мира', 'Томас', 'Нора'];
      for (var vi = 0; vi < villNames.length; vi++) {
        spawnVillager('villager', VILLAGE.x + rand(-15, 15), VILLAGE.z + rand(-14, 14), villNames[vi]);
      }

      // Арены хранителей: видимые круги, обелиски и руны.
      var bossArenas = [];
      function makeBossArena(def) {
        var g = new THREE.Group();
        var gy = groundY(def.x, def.z);
        g.position.set(def.x, gy, def.z);
        var ring = new THREE.Mesh(
          new THREE.RingGeometry(def.arenaRadius - 0.7, def.arenaRadius + 0.7, 72),
          new THREE.MeshBasicMaterial({ color: def.color, transparent: true, opacity: 0.28, side: THREE.DoubleSide })
        );
        ring.rotation.x = -Math.PI / 2;
        ring.position.y = 0.08;
        g.add(ring);
        var inner = new THREE.Mesh(
          new THREE.RingGeometry(2.2, 2.7, 48),
          new THREE.MeshBasicMaterial({ color: def.color, transparent: true, opacity: 0.35, side: THREE.DoubleSide })
        );
        inner.rotation.x = -Math.PI / 2;
        inner.position.y = 0.07;
        g.add(inner);
        for (var i = 0; i < 8; i++) {
          var a = (i / 8) * TAU;
          var px = Math.cos(a) * def.arenaRadius;
          var pz = Math.sin(a) * def.arenaRadius;
          var py = groundY(def.x + px, def.z + pz) - gy;
          var pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.7, 2.8, 7), stoneDark);
          pillar.position.set(px, py + 1.4, pz);
          pillar.castShadow = true; pillar.receiveShadow = true;
          g.add(pillar);
          var cap = new THREE.Mesh(new THREE.SphereGeometry(0.38, 8, 8), new THREE.MeshStandardMaterial({
            color: def.color, emissive: def.color, emissiveIntensity: 1.8, roughness: 0.25
          }));
          cap.position.set(px, py + 2.9, pz);
          g.add(cap);
          var pl = new THREE.PointLight(def.color, 1.2, 10, 2);
          pl.position.set(px, py + 3.1, pz);
          g.add(pl);
        }
        var runeMat = new THREE.MeshBasicMaterial({ color: def.color, transparent: true, opacity: 0.5 });
        for (var r = 0; r < 6; r++) {
          var ra = (r / 6) * TAU;
          var rune = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.06, 2.2), runeMat);
          rune.position.set(Math.cos(ra) * (def.arenaRadius * 0.55), 0.09, Math.sin(ra) * (def.arenaRadius * 0.55));
          rune.rotation.y = ra;
          g.add(rune);
        }
        scene.add(g);
        bossArenas.push({ def: def, group: g, ring: ring, inner: inner });
        return g;
      }
      for (var bai = 0; bai < BOSS_DEFS.length; bai++) makeBossArena(BOSS_DEFS[bai]);

      // Подземелье: вход в мире и арена с мини-боссом.
      function buildDungeon(du) {
        var entry = makePortal(du.ex, du.ez, 0x9a6bff, false);
        interactables.push({ kind: 'dungeonEnter', pos: new THREE.Vector3(du.ex, 0, du.ez), group: entry, dungeon: du });
        var root = new THREE.Group();
        var floorY = groundY(du.ix, du.iz);
        var floor = new THREE.Mesh(new THREE.CylinderGeometry(du.radius, du.radius + 1, 0.35, 12), stoneDark);
        floor.position.set(du.ix, floorY + 0.02, du.iz); floor.receiveShadow = true; root.add(floor);
        for (var wi = 0; wi < 20; wi++) {
          var wa = (wi / 20) * TAU;
          var wx = du.ix + Math.cos(wa) * du.radius, wz = du.iz + Math.sin(wa) * du.radius;
          var wall = new THREE.Mesh(new THREE.BoxGeometry(6.6, 4.6, 1.2), wi % 4 === 0 ? stoneMat : stoneDark);
          wall.position.set(wx, floorY + 2.3, wz);
          wall.rotation.y = -wa;
          wall.castShadow = true; wall.receiveShadow = true; root.add(wall);
        }
        for (var pi = 0; pi < 6; pi++) {
          var pa = (pi / 6) * TAU;
          var px = du.ix + Math.cos(pa) * 12, pz = du.iz + Math.sin(pa) * 12;
          var pil = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.7, 3.4, 8), stoneMat);
          pil.position.set(px, floorY + 1.7, pz); pil.castShadow = true; root.add(pil);
          var torch = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.7, 6), new THREE.MeshBasicMaterial({
            color: 0xa56bff, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false
          }));
          torch.position.set(px, floorY + 3.7, pz); root.add(torch);
          var tl = new THREE.PointLight(0x9a6bff, 1.7, 12, 2);
          tl.position.set(px, floorY + 3.7, pz); root.add(tl);
        }
        var runeFloor = new THREE.Mesh(new THREE.TorusGeometry(8, 0.09, 6, 60), new THREE.MeshBasicMaterial({
          color: 0xa473ff, transparent: true, opacity: 0.55
        }));
        runeFloor.rotation.x = -Math.PI / 2; runeFloor.position.set(du.ix, floorY + 0.22, du.iz); root.add(runeFloor);
        scene.add(root);
        var exit = makePortal(du.ix, du.iz + du.radius - 5, 0x6be4ff, true);
        interactables.push({ kind: 'dungeonExit', pos: new THREE.Vector3(du.ix, 0, du.iz + du.radius - 5), group: exit, dungeon: du });
      }
      for (var di = 0; di < DUNGEONS.length; di++) buildDungeon(DUNGEONS[di]);

      // ------------------------------------------------------------------
      // Звук (синтезируется через WebAudio, без файлов)
      // ------------------------------------------------------------------
      var actx = null;
      function audioInit() {
        if (actx) return;
        try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { actx = null; }
      }
      function beep(freq, dur, type, vol, slideTo) {
        if (!actx) return;
        var o = actx.createOscillator(), g = actx.createGain();
        o.type = type || 'sine';
        o.frequency.setValueAtTime(freq, actx.currentTime);
        if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, actx.currentTime + dur);
        g.gain.setValueAtTime(vol || 0.1, actx.currentTime);
        g.gain.exponentialRampToValueAtTime(0.0001, actx.currentTime + dur);
        o.connect(g); g.connect(actx.destination);
        o.start(); o.stop(actx.currentTime + dur + 0.02);
      }
      var sound = {
        swing: function () { beep(420, 0.14, 'sawtooth', 0.055, 130); },
        hit: function () { beep(120, 0.12, 'square', 0.07, 60); },
        crit: function () { beep(180, 0.18, 'square', 0.1, 70); },
        spell: function () { beep(320, 0.28, 'sine', 0.08, 980); },
        hurt: function () { beep(200, 0.24, 'sawtooth', 0.09, 70); },
        potion: function () { beep(440, 0.35, 'sine', 0.08, 880); },
        level: function () { [523, 659, 784, 1046].forEach(function (f, i) { setTimeout(function () { beep(f, 0.3, 'sine', 0.09); }, i * 90); }); },
        open: function () { beep(260, 0.2, 'triangle', 0.07, 520); },
        boss: function () { beep(70, 1.1, 'sawtooth', 0.12, 45); }
      };

      // ------------------------------------------------------------------
      // Частицы и эффекты
      // ------------------------------------------------------------------
      function burst(pos, color, count, speed, life, size) {
        count = count || 10; speed = speed || 3; life = life || 0.6; size = size || 0.08;
        if (quality === 0) count = Math.max(2, Math.floor(count * 0.35));
        else if (quality === 1) count = Math.max(3, Math.floor(count * 0.65));
        var maxParticles = quality === 0 ? 120 : (quality === 2 ? 450 : 260);
        if (particles.length > maxParticles) count = Math.min(count, 2);
        for (var i = 0; i < count; i++) {
          var m = new THREE.Mesh(
            new THREE.IcosahedronGeometry(size * rand(0.6, 1.4), 0),
            new THREE.MeshBasicMaterial({ color: color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false })
          );
          m.position.copy(pos);
          scene.add(m);
          particles.push({
            mesh: m, life: life, maxLife: life,
            vel: new THREE.Vector3(rand(-1, 1), rand(0.1, 1.2), rand(-1, 1)).normalize().multiplyScalar(rand(speed * 0.4, speed))
          });
        }
      }
      function slashEffect(pos, yaw) {
        var mat = new THREE.MeshBasicMaterial({ color: 0xffe1a0, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
        var arc = new THREE.Mesh(new THREE.TorusGeometry(1.9, 0.07, 6, 30, Math.PI * 1.05), mat);
        arc.position.copy(pos).add(new THREE.Vector3(0, 1.25, 0));
        arc.rotation.set(-0.35, yaw + Math.PI / 2, 0.15);
        scene.add(arc);
        slashes.push({ mesh: arc, life: 0.28 });
      }
      function ringEffect(pos, color, radius) {
        var mat = new THREE.MeshBasicMaterial({ color: color, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
        var ring = new THREE.Mesh(new THREE.RingGeometry(radius * 0.5, radius, 40), mat);
        ring.rotation.x = -Math.PI / 2;
        ring.position.copy(pos); ring.position.y += 0.12;
        scene.add(ring);
        slashes.push({ mesh: ring, life: 0.55, grow: true });
      }

      function updateParticles(dt) {
        for (var i = particles.length - 1; i >= 0; i--) {
          var p = particles[i];
          p.life -= dt;
          if (p.life <= 0) {
            scene.remove(p.mesh); p.mesh.geometry.dispose(); p.mesh.material.dispose();
            particles.splice(i, 1); continue;
          }
          p.vel.y -= 7 * dt;
          p.mesh.position.addScaledVector(p.vel, dt);
          p.mesh.material.opacity = p.life / p.maxLife;
          p.mesh.scale.setScalar(0.5 + p.life / p.maxLife * 0.7);
        }
        for (var j = slashes.length - 1; j >= 0; j--) {
          var s = slashes[j];
          s.life -= dt;
          if (s.life <= 0) {
            scene.remove(s.mesh); s.mesh.geometry.dispose(); s.mesh.material.dispose();
            slashes.splice(j, 1); continue;
          }
          s.mesh.material.opacity = Math.max(0, s.life * 2.4);
          if (s.grow) s.mesh.scale.multiplyScalar(1 + dt * 2.2);
        }
      }

      // ------------------------------------------------------------------
      // Враги
      // ------------------------------------------------------------------
      var ENEMY_TYPES = {
        wisp:          { name: 'Светляк-дух',     hp: 48,  speed: 3.0, dmg: 8,  xp: 18, gold: 7,  aggro: 15, range: 1.7, scale: 1,    color: 0x8de8ff },
        goblin:        { name: 'Гоблин-воин',     hp: 62,  speed: 3.5, dmg: 10, xp: 22, gold: 9,  aggro: 17, range: 1.8, scale: 0.9,  color: 0x7fd36a },
        goblin_archer: { name: 'Гоблин-лучник',   hp: 46,  speed: 3.0, dmg: 9,  xp: 24, gold: 10, aggro: 22, range: 12,  scale: 1,    color: 0xffd27a, ranged: true },
        goblin_shaman: { name: 'Гоблин-шаман',    hp: 58,  speed: 2.6, dmg: 10, xp: 32, gold: 15, aggro: 20, range: 11,  scale: 1,    color: 0x8cff9a, ranged: true, heal: 22 },
        skeleton:      { name: 'Скелет',          hp: 82,  speed: 3.1, dmg: 12, xp: 30, gold: 12, aggro: 16, range: 2.0, scale: 1,    color: 0xe6e2d0 },
        raider:        { name: 'Разбойник',       hp: 74,  speed: 3.3, dmg: 11, xp: 26, gold: 11, aggro: 14, range: 2.0, scale: 1,    color: 0xffb46b },
        orc:           { name: 'Орк-берсерк',     hp: 170, speed: 2.6, dmg: 18, xp: 58, gold: 26, aggro: 17, range: 2.4, scale: 1.15, color: 0x8fbf62, charge: true },
        golem:         { name: 'Каменный голем',  hp: 145, speed: 1.8, dmg: 16, xp: 50, gold: 22, aggro: 12, range: 2.4, scale: 1,    color: 0xc2c8b8 }
      };

      function pickEnemyType(x, z) {
        var b = biomeAt(x, z);
        var lvl = player.level || 1;
        var pool;
        if (b === 'ash') {
          pool = lvl < 3 ? ['skeleton', 'raider', 'goblin_shaman', 'skeleton']
                         : ['skeleton', 'orc', 'goblin_shaman', 'raider', 'skeleton'];
        } else if (b === 'forest') {
          pool = lvl < 2 ? ['goblin', 'goblin', 'goblin_archer', 'wisp']
                         : ['goblin', 'goblin_archer', 'goblin_shaman', 'skeleton', 'raider'];
        } else if (b === 'frost') {
          pool = lvl < 3 ? ['wisp', 'skeleton', 'goblin_archer', 'skeleton']
                         : ['skeleton', 'orc', 'golem', 'wisp', 'goblin_shaman'];
        } else {
          pool = lvl < 2 ? ['wisp', 'goblin', 'goblin', 'goblin_archer']
                         : (lvl < 4 ? ['goblin', 'goblin_archer', 'skeleton', 'raider', 'wisp']
                                    : ['goblin', 'goblin_archer', 'raider', 'skeleton', 'orc', 'goblin_shaman']);
        }
        // Немного ограничиваем тяжёлых мобов на низком уровне.
        if (lvl < 4) pool = pool.filter(function (t) { return t !== 'orc' && t !== 'golem'; });
        if (lvl < 3) pool = pool.filter(function (t) { return t !== 'goblin_shaman'; });
        if (!pool.length) pool = ['wisp', 'goblin'];
        return pick(pool);
      }

      function spawnEnemy(type, x, z) {
        var def = ENEMY_TYPES[type] || ENEMY_TYPES.wisp;
        var vis = makeEnemyMesh(type);
        var hpScale = 1 + (player.level - 1) * 0.1;
        var e = {
          type: type, name: def.name, vis: vis, group: vis.group, bar: vis.bar,
          pos: new THREE.Vector3(x, groundY(x, z), z),
          home: new THREE.Vector3(x, groundY(x, z), z),
          hp: def.hp * hpScale, maxHp: def.hp * hpScale,
          speed: def.speed, dmg: def.dmg * (1 + (player.level - 1) * 0.05),
          xp: def.xp, gold: def.gold, aggro: def.aggro, range: def.range,
          color: def.color || 0xffb46b, ranged: !!def.ranged, baseScale: def.scale || 1,
          healCd: def.heal ? rand(3, 6) : 0, chargeCd: def.charge ? rand(4, 8) : 0,
          attackCd: rand(0, 1), windup: 0, flash: 0, dead: false, deathT: 0,
          wanderT: rand(0, 3), wanderDir: new THREE.Vector3(),
          hitCd: 0, boss: false
        };
        vis.group.scale.setScalar(e.baseScale);
        vis.group.position.copy(e.pos);
        scene.add(vis.group);
        enemies.push(e);
        return e;
      }

      function spawnBoss(kind, quiet) {
        var def = null, idx = 0;
        for (var d = 0; d < BOSS_DEFS.length; d++) {
          if (BOSS_DEFS[d].kind === kind) { def = BOSS_DEFS[d]; idx = d; break; }
        }
        if (!def || bossDead[idx]) return null;
        // Не создаём дубликат, если босс уже жив.
        for (var ex = 0; ex < enemies.length; ex++) {
          var eb = enemies[ex];
          if (eb.boss && eb.bossIndex === idx && !eb.dead) return eb;
        }
        var vis = makeEnemyMesh(kind);
        var hpScale = 1 + Math.max(0, player.level - 3) * 0.08;
        var e = {
          type: kind, name: def.name, vis: vis, group: vis.group, bar: vis.bar,
          pos: new THREE.Vector3(def.x, groundY(def.x, def.z), def.z),
          home: new THREE.Vector3(def.x, groundY(def.x, def.z), def.z),
          hp: def.hp * hpScale, maxHp: def.hp * hpScale,
          speed: def.speed, dmg: def.dmg * (1 + Math.max(0, player.level - 3) * 0.05),
          xp: def.xp, gold: def.gold, aggro: (def.arenaRadius || 18) + 10, range: kind === 'warden' ? 3.2 : 2.5,
          attackCd: 1.2, windup: 0, flash: 0, dead: false, deathT: 0,
          wanderT: 0, wanderDir: new THREE.Vector3(), hitCd: 0,
          boss: true, bossKind: kind, bossIndex: idx, color: def.color,
          specialCd: rand(2.5, 4.5), phase2: false, summoned: false,
          arenaRadius: def.arenaRadius || 18
        };
        vis.group.position.copy(e.pos);
        scene.add(vis.group);
        enemies.push(e);
        if (!quiet) {
          shake = Math.max(shake, 1.2);
          ringEffect(e.pos, def.color, 6);
          burst(new THREE.Vector3(e.pos.x, e.pos.y + 2, e.pos.z), def.color, 38, 6, 1.1, 0.14);
          toast(def.name.toUpperCase() + ' ПРОБУДИЛСЯ!', 'red');
          sound.boss();
        }
        return e;
      }

      function spawnAllBosses(quiet) {
        for (var d = 0; d < BOSS_DEFS.length; d++) spawnBoss(BOSS_DEFS[d].kind, quiet);
      }

      function spawnMiniBoss(du) {
        var kind = du.bossType || 'shade';
        var vis = makeEnemyMesh(kind);
        var hpScale = 1 + Math.max(0, player.level - 3) * 0.06;
        var base = kind === 'golem'
          ? { hp: 320, speed: 2.1, dmg: 20, xp: 140, gold: 120, range: 2.8, scale: 1.15 }
          : (kind === 'orc'
            ? { hp: 300, speed: 2.9, dmg: 22, xp: 150, gold: 130, range: 2.5, scale: 1.1 }
            : { hp: 260, speed: 3.5, dmg: 17, xp: 110, gold: 95, range: 2.6, scale: 0.9 });
        var e = {
          type: kind, name: du.bossName || 'Мини-босс', vis: vis, group: vis.group, bar: vis.bar,
          pos: new THREE.Vector3(du.ix, groundY(du.ix, du.iz), du.iz - 5),
          home: new THREE.Vector3(du.ix, groundY(du.ix, du.iz), du.iz - 5),
          hp: base.hp * hpScale * (isHardcore() ? 1.35 : 1), maxHp: base.hp * hpScale * (isHardcore() ? 1.35 : 1),
          speed: base.speed, dmg: base.dmg * hpScale, xp: base.xp, gold: base.gold,
          aggro: 32, range: base.range, attackCd: 1, windup: 0, flash: 0,
          dead: false, deathT: 0, wanderT: 0, wanderDir: new THREE.Vector3(), hitCd: 0,
          boss: true, bossKind: kind, bossIndex: -1, color: du.bossColor || 0xa56bff,
          elite: true, noQuest: true, dungeon: du,
          specialCd: rand(2, 3.5), phase2: false, summoned: false
        };
        vis.group.scale.setScalar(base.scale);
        vis.group.position.copy(e.pos);
        scene.add(vis.group);
        enemies.push(e);
        ringEffect(e.pos, e.color, 5);
        burst(new THREE.Vector3(e.pos.x, e.pos.y + 2, e.pos.z), e.color, 30, 5, 0.9, 0.12);
        toast((du.bossName || 'Мини-босс').toUpperCase() + ' ВЫХОДИТ НА БОЙ!', 'red');
        sound.boss();
        return e;
      }

      function clearDungeon(du) {
        for (var i = enemies.length - 1; i >= 0; i--) {
          if (enemies[i].dungeon === du) {
            scene.remove(enemies[i].group);
            disposeGeometries(enemies[i].group);
            enemies.splice(i, 1);
          }
        }
        for (var j = interactables.length - 1; j >= 0; j--) {
          if (interactables[j].kind === 'chest' && interactables[j].dungeon === du) {
            scene.remove(interactables[j].group);
            interactables.splice(j, 1);
          }
        }
      }
      function spawnDungeonReward(du) {
        var rx = du.ix, rz = du.iz - 5;
        var chest = new THREE.Group();
        var body = mesh(new THREE.BoxGeometry(1.4, 0.8, 1.0), new THREE.MeshStandardMaterial({ color: 0x4a3150, roughness: 0.85 }));
        body.position.y = 0.4; chest.add(body);
        var lidPivot = new THREE.Group();
        lidPivot.position.set(0, 0.8, -0.48);
        var lid = mesh(new THREE.BoxGeometry(1.45, 0.3, 1.05), new THREE.MeshStandardMaterial({ color: 0x6a4372, roughness: 0.8 }));
        lid.position.z = 0.48; lidPivot.add(lid); chest.add(lidPivot);
        var trim = mesh(new THREE.BoxGeometry(1.5, 0.14, 1.05), new THREE.MeshStandardMaterial({
          color: 0xb77cff, emissive: 0x6a3bb0, emissiveIntensity: 1.4, metalness: 0.6, roughness: 0.3
        }));
        trim.position.y = 0.82; chest.add(trim);
        chest.position.set(rx, groundY(rx, rz), rz);
        scene.add(chest);
        interactables.push({
          kind: 'chest', pos: new THREE.Vector3(rx, 0, rz), group: chest, lid: lidPivot,
          opened: false, reward: du.reward, dungeon: du
        });
      }
      function spawnDungeonEncounter(du) {
        clearDungeon(du);
        for (var i = 0; i < 4; i++) {
          var a = (i / 4) * TAU + rand(-0.3, 0.3);
          var x = du.ix + Math.cos(a) * rand(9, 15);
          var z = du.iz + Math.sin(a) * rand(9, 15);
          var mob = spawnEnemy(pick(player.level < 3
            ? ['goblin', 'goblin_archer', 'skeleton', 'raider']
            : ['goblin', 'goblin_archer', 'goblin_shaman', 'skeleton', 'raider', 'orc']), x, z);
          mob.dungeon = du;
        }
        var di = DUNGEONS.indexOf(du);
        if (di < 0 || !dungeonCleared[di]) spawnMiniBoss(du);
      }
      function enterDungeon(du) {
        if (activeDungeon) return;
        activeDungeon = du;
        dungeonAutoCd = 2.5;
        player.pos.set(du.ix, groundY(du.ix, du.iz), du.iz + du.radius - 7);
        player.vel.set(0, 0, 0);
        cameraYaw = Math.PI;
        updateChunks(true);
        spawnDungeonEncounter(du);
        toast('Подземелье активировалось: ' + du.name, 'cyan');
        ringEffect(player.pos, 0x9a6bff, 4);
      }
      function leaveDungeon(du) {
        clearDungeon(du);
        activeDungeon = null;
        dungeonAutoCd = 2.5;
        player.pos.set(du.ex, groundY(du.ex, du.ez), du.ez + 3);
        player.vel.set(0, 0, 0);
        updateChunks(true);
        toast('Вы вышли из подземелья', 'cyan');
      }

      function killEnemy(e) {
        if (e.dead) return;
        e.dead = true;
        e.deathT = 0;
        e.bar.visible = false;
        player.kills++;
        gainXp(e.xp);
        if (e.type === 'goblin' || e.type === 'goblin_archer' || e.type === 'goblin_shaman') trackQuest('goblins', 1);
        if (e.type === 'goblin_archer') trackQuest('archers', 1);
        if (e.type === 'goblin_shaman') trackQuest('shamans', 1);
        if (e.type === 'skeleton') trackQuest('skeletons', 1);
        if (e.type === 'orc') trackQuest('orcs', 1);
        if (e.type === 'wisp') trackQuest('wisps', 1);
        if (e.type === 'raider') trackQuest('raiders', 1);
        if (e.type === 'golem') trackQuest('golems', 1);
        var earned = Math.max(1, Math.round(e.gold * goldMultiplier()));
        player.gold += earned;
        player.goldEarned = (player.goldEarned || 0) + earned;
        if (Math.random() < (e.boss ? 1 : 0.1)) player.potions++;
        if (e.boss) { player.potions++; player.gold += 25; player.goldEarned = (player.goldEarned || 0) + 25; }
        var pos = new THREE.Vector3(e.pos.x, e.pos.y + 1, e.pos.z);
        burst(pos, e.boss ? 0xff5f80 : (e.color || 0xffb46b), e.boss ? 60 : 16, e.boss ? 8 : 4.5, 0.9, e.boss ? 0.18 : 0.09);
        floater('+' + earned + ' зол.', pos, 'dmg');

        if (e.boss) {
          shake = 2;
          ringEffect(e.pos, e.color, 9);
          burst(new THREE.Vector3(e.pos.x, e.pos.y + 2.5, e.pos.z), e.color, 70, 9, 1.3, 0.19);
          if (e.noQuest) {
            var miniRub = 2;
            player.rubies = (player.rubies || 0) + miniRub;
            toast('Мини-босс повержен! +' + miniRub + ' 💎 Заберите награду в сундуке.', 'gold');
            if (e.dungeon) {
              var di = DUNGEONS.indexOf(e.dungeon);
              if (di >= 0) dungeonCleared[di] = true;
              spawnDungeonReward(e.dungeon);
            }
          } else {
            if (e.bossIndex >= 0) bossDead[e.bossIndex] = true;
            player.bossesKilled = (player.bossesKilled || 0) + 1;
            quest.bossKills = player.bossesKilled;
            var bossRub = 5;
            player.rubies = (player.rubies || 0) + bossRub;
            toast('Хранитель повержен: ' + e.name + '! +' + bossRub + ' 💎', 'gold');
            // Следующий босс открывается по основной цепочке заданий.
            if (e.bossKind === 'shade') advanceMain('boss0', 1);
            else if (e.bossKind === 'ember') advanceMain('boss1', 1);
            else if (e.bossKind === 'warden') advanceMain('boss2', 1);
          }
        } else {
          advanceMain('kills', 1);
        }
        checkAchievements();
        syncLegacyQuest();
        updateQuestUI();
      }

      function findSideQuest(id) {
        for (var i = 0; i < SIDE_QUESTS.length; i++) if (SIDE_QUESTS[i].id === id) return SIDE_QUESTS[i];
        return null;
      }
      function setQuestProgress(id, value) {
        var q = findSideQuest(id);
        if (!q || player.level < q.minLevel) return;
        var prev = Number(player.quests[id]) || 0;
        if (prev >= q.goal) return;
        var next = Math.min(q.goal, Math.max(prev, Math.floor(value)));
        if (next === prev) return;
        player.quests[id] = next;
        if (next >= q.goal) {
          var r = q.reward;
          player.gold += r.gold || 0;
          player.potions += r.potions || 0;
          if (r.xp) gainXp(r.xp);
          toast('Задание выполнено: ' + q.name + ' · +' + (r.gold || 0) + ' зол.', 'gold');
          ringEffect(player.pos, 0xe7c37a, 3.2);
          burst(new THREE.Vector3(player.pos.x, player.pos.y + 1.6, player.pos.z), 0xe7c37a, 24, 4, 0.9, 0.1);
          sound.level();
        }
        updateQuestUI();
      }
      function trackQuest(id, amount) {
        setQuestProgress(id, (Number(player.quests[id]) || 0) + (amount || 1));
      }

      function achStat(id) {
        if (id === 'kills') return player.kills || 0;
        if (id === 'goldEarned') return player.goldEarned || 0;
        if (id === 'chests') return player.chestsOpened || 0;
        if (id === 'bossKills') return player.bossesKilled || 0;
        if (id === 'spells') return player.spells || 0;
        if (id === 'crits') return player.crits || 0;
        if (id === 'level') return player.level || 1;
        return 0;
      }
      function checkAchievements() {
        if (!player.ach) player.ach = defaultAchievements();
        for (var i = 0; i < ACHIEVEMENTS.length; i++) {
          var a = ACHIEVEMENTS[i];
          if (player.ach[a.id]) continue;
          if (achStat(a.stat) >= a.goal) {
            player.ach[a.id] = true;
            player.gold += a.reward.gold || 0;
            if (a.reward.potions) player.potions += a.reward.potions;
            if (a.reward.xp) gainXp(a.reward.xp);
            toast('Достижение: ' + a.name + '!', 'gold');
            sound.level();
          }
        }
      }

      function currentMainQuest() { return MAIN_QUESTS[Math.min(quest.main, MAIN_QUESTS.length - 1)]; }
      function mainQuestDone() { return quest.main >= MAIN_QUESTS.length; }
      function syncLegacyQuest() {
        quest.stage = quest.main >= 7 ? 2 : (quest.main >= 4 ? 1 : 0);
        quest.guardKills = Math.min(quest.goal, player.kills || 0);
        quest.bossKills = player.bossesKilled || 0;
      }
      function setMainProgress(value) {
        if (mainQuestDone()) return;
        var q = MAIN_QUESTS[quest.main];
        quest.mainProg = Math.max(quest.mainProg, Math.floor(value));
        if (quest.mainProg >= q.goal) {
          quest.mainProg = 0;
          quest.main++;
          toast('Задание выполнено: ' + q.name, 'gold');
          ringEffect(player.pos, 0x6be4ff, 3.6);
          sound.level();
          // Награда за этап истории.
          player.gold += 80 + quest.main * 25;
          gainXp(60 + quest.main * 20);
          if (quest.main === 4) { spawnBoss('shade', false); }
          if (quest.main === 5) { spawnBoss('ember', false); }
          if (quest.main === 6) { spawnBoss('warden', false); }
          if (quest.main >= MAIN_QUESTS.length) {
            setTimeout(function () { if (state === 'playing') showWin(); }, 1400);
          }
        }
        syncLegacyQuest();
        updateQuestUI();
      }
      function advanceMain(type, amount) {
        if (mainQuestDone()) return;
        var q = MAIN_QUESTS[quest.main];
        if (q.type !== type) return;
        if (q.type === 'kills' || q.type === 'chests') {
          // progress is derived from totals in normalizeMainQuest
          normalizeMainQuest();
          updateQuestUI();
          return;
        }
        setMainProgress(quest.mainProg + (amount || 1));
      }
      function mainQuestBaseline(q){
        if (!q) return 0;
        if (q.type === 'kills') return player.kills || 0;
        if (q.type === 'chests') return player.chestsOpened || 0;
        if (q.type === 'dungeon') return player.bossesKilled || 0; // not used as baseline, but safe
        return 0;
      }
      function normalizeMainQuest() {
        var guard = 0;
        while (!mainQuestDone() && guard++ < 80) {
          var q = MAIN_QUESTS[quest.main];
          var done = false;
          if (q.type === 'boss0' || q.type === 'boss1' || q.type === 'boss2' || q.type === 'dungeon' || q.type === 'talk' || q.type === 'return') {
            done = quest.mainProg >= q.goal;
          } else if (q.type === 'chests') {
            var cprog = Math.max(0, (player.chestsOpened || 0) - (quest.mainBase || 0));
            quest.mainProg = Math.min(q.goal, cprog);
            done = quest.mainProg >= q.goal;
          } else if (q.type === 'kills') {
            var kprog = Math.max(0, (player.kills || 0) - (quest.mainBase || 0));
            quest.mainProg = Math.min(q.goal, kprog);
            done = quest.mainProg >= q.goal;
          }
          if (!done) break;
          quest.main++; quest.mainProg = 0;
          var nq = MAIN_QUESTS[quest.main];
          quest.mainBase = mainQuestBaseline(nq);
        }
        syncLegacyQuest();
      }

      function damageEnemy(e, amount, crit, kind) {
        if (e.dead) return;
        e.hp -= amount;
        e.flash = 0.16;
        var p = new THREE.Vector3(e.pos.x, e.pos.y + (e.boss ? 2.6 : 1.6), e.pos.z);
        floater(String(Math.round(amount)), p, crit ? 'crit' : 'dmg');
        burst(p, crit ? 0xff9a5c : (kind === 'spell' ? 0x8de8ff : 0xffdf9a), crit ? 14 : 7, 3.2, 0.45, 0.07);
        if (crit) player.crits++;
        sound.hit();
        if (e.hp <= 0) killEnemy(e);
      }

      function gainXp(amount) {
        player.xp += Math.max(0, amount * xpMultiplier());
        while (player.xp >= player.xpNext) {
          player.xp -= player.xpNext;
          player.level++;
          player.xpNext = Math.round(player.xpNext * 1.28 + 28);
          player.skillPoints++;
          var rubyGain = 1 + Math.floor(player.level / 3);
          player.rubies = (player.rubies || 0) + rubyGain;
          recalcStats(true);
          setQuestProgress('level', player.level);
          toast('Уровень ' + player.level + '! +1 очко навыка, +' + rubyGain + ' 💎', 'gold');
          burst(new THREE.Vector3(player.pos.x, player.pos.y + 1.5, player.pos.z), 0xe7c37a, 30, 5, 1, 0.1);
          sound.level();
        }
      }

      function canPvp() { return !!(pvpEnabled && gameMode === 'online' && NET && NET.isConnected() && NET.getUser()); }
      function pvpHitRemote(targetId, dmg, kind) { if (canPvp()) NET.sendPvp(targetId, dmg, kind); }
      function hitRemotePlayersInRadius(center, radius, dmg, kind) {
        if (!canPvp()) return 0;
        var n = 0;
        for (var id in remotePlayers) {
          if (!Object.prototype.hasOwnProperty.call(remotePlayers, id)) continue;
          var rp = remotePlayers[id]; if (!rp) continue;
          var dx = rp.group.position.x - center.x, dz = rp.group.position.z - center.z;
          if (Math.hypot(dx, dz) <= radius) { pvpHitRemote(id, dmg, kind); n++; }
        }
        return n;
      }
      function hitRemotePlayersInCone(origin, dir, reach, dmg, kind) {
        if (!canPvp()) return 0;
        var n = 0;
        for (var id in remotePlayers) {
          if (!Object.prototype.hasOwnProperty.call(remotePlayers, id)) continue;
          var rp = remotePlayers[id]; if (!rp) continue;
          var to = new THREE.Vector3(rp.group.position.x - origin.x, 0, rp.group.position.z - origin.z);
          var dist = to.length();
          if (dist > reach) continue;
          if (dist > 0.001) to.normalize();
          if (to.dot(dir) < 0.05) continue;
          pvpHitRemote(id, dmg, kind); n++;
        }
        return n;
      }

      function damagePlayer(amount, sourcePos) {
        if (state !== 'playing' || player.invuln > 0 || player.dodgeT > 0) return;
        var reduce = eDefense();
        var real = Math.max(1, Math.round((amount * (isHardcore() ? 1.35 : 1)) - reduce));
        player.hp -= real;
        player.invuln = isHardcore() ? 0.35 : 0.55;
        shake = Math.max(shake, 0.45);
        flashHurt();
        floater('-' + real, new THREE.Vector3(player.pos.x, player.pos.y + 2.3, player.pos.z), 'crit');
        if (sourcePos) {
          var d = new THREE.Vector3().subVectors(player.pos, sourcePos).setY(0).normalize();
          player.vel.addScaledVector(d, 5);
        }
        sound.hurt();
        if (player.hp <= 0) {
          player.hp = 0;
          player.deaths++;
          die();
        }
      }

      function eDefense() {
        var armor = ARMORS[gear.armor] || ARMORS.cloak;
        return 2 + Math.floor(player.level * 0.6) + armor.def + (player.upgrades.armor || 0) * 2;
      }
      function meleeDamage() {
        var blade = (player.upgrades.vipBlade || 0) > 0 ? 1.25 : 1;
        return Math.round((8 + player.str * 1.45 + player.level * 1.8) * currentWeapon().dmg * blade);
      }
      function spellDamage() {
        return Math.round((12 + player.int * 1.75 + player.level * 1.2) *
          (gear.weapon === 'staff' ? 1.2 : 1));
      }

      function spawnPlayerShot(kind, dir, dmg) {
        var arrow = kind === 'bow';
        var geo = arrow ? new THREE.CylinderGeometry(0.035, 0.035, 1.1, 5) :
          new THREE.IcosahedronGeometry(0.21, 1);
        var mat = arrow ? new THREE.MeshStandardMaterial({
          color: 0xc9a06a, emissive: 0x4a2f12, emissiveIntensity: 0.6, roughness: 0.8
        }) : new THREE.MeshStandardMaterial({
          color: 0xd8b3ff, emissive: 0x8a4dff, emissiveIntensity: 3, roughness: 0.15
        });
        var m = new THREE.Mesh(geo, mat);
        if (arrow) m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
        var start = new THREE.Vector3(player.pos.x, player.pos.y + 1.45, player.pos.z).addScaledVector(dir, 0.9);
        m.position.copy(start);
        scene.add(m);
        var light = new THREE.PointLight(arrow ? 0xe7c37a : 0xb488ff, 1.7, 7, 2);
        m.add(light);
        projectiles.push({
          mesh: m, vel: dir.clone().normalize().multiplyScalar(arrow ? 34 : 24),
          life: arrow ? 1.5 : 1.9, trail: 0, dmg: dmg,
          color: arrow ? 0xe7c37a : 0xb488ff
        });
      }

      // ------------------------------------------------------------------
      // Действия игрока
      // ------------------------------------------------------------------
      function playerAttack() {
        if (player.attackCd > 0 || player.dodgeT > 0) return;
        var w = currentWeapon();
        player.attackCd = w.speed;
        var dir = new THREE.Vector3(Math.sin(player.yaw), 0, Math.cos(player.yaw));
        if (w.type !== 'melee') {
          player.attackAnim = 0.3;
          sound.spell();
          spawnPlayerShot(w.type, dir, meleeDamage());
          burst(new THREE.Vector3(player.pos.x + dir.x, player.pos.y + 1.5, player.pos.z + dir.z),
            w.type === 'bow' ? 0xe7c37a : 0xb488ff, 7, 1.4, 0.3, 0.05);
          return;
        }
        player.attackAnim = 0.36;
        sound.swing();
        slashEffect(player.pos, player.yaw);
        var hitAny = false;
        var reach = w.reach;
        for (var i = 0; i < enemies.length; i++) {
          var e = enemies[i];
          if (e.dead) continue;
          var to = new THREE.Vector3().subVectors(e.pos, player.pos).setY(0);
          var dist = to.length();
          if (dist > reach + (e.boss ? 0.5 : 0)) continue;
          to.normalize();
          if (to.dot(dir) < 0.05) continue;
          var crit = Math.random() < critChance();
          damageEnemy(e, meleeDamage() * (crit ? critMultiplier('melee') : 1), crit, 'melee');
          hitAny = true;
        }
        var pvpHits = hitRemotePlayersInCone(player.pos, dir, reach + 0.8, Math.round(meleeDamage() * 0.75), 'melee');
        if (pvpHits > 0) { hitAny = true; toast('PvP: удар по игроку!', 'red'); }
        if (hitAny) shake = Math.max(shake, 0.18);
      }

      function playerSpell() {
        if (player.spellCd > 0 || player.mp < 12 || player.dodgeT > 0) return;
        player.spellCd = 0.68;
        player.mp -= 12;
        player.spells++;
        sound.spell();
        var dir = new THREE.Vector3(Math.sin(player.yaw), 0, Math.cos(player.yaw));
        var start = new THREE.Vector3(player.pos.x, player.pos.y + 1.45, player.pos.z).addScaledVector(dir, 0.9);
        var m = new THREE.Mesh(
          new THREE.IcosahedronGeometry(0.24, 1),
          new THREE.MeshStandardMaterial({ color: 0xb7f3ff, emissive: 0x2fc9f5, emissiveIntensity: 3.2, roughness: 0.1 })
        );
        m.position.copy(start);
        scene.add(m);
        var light = new THREE.PointLight(0x6be4ff, 2.2, 8, 2);
        m.add(light);
        projectiles.push({ mesh: m, vel: dir.multiplyScalar(24), life: 1.7, trail: 0, dmg: spellDamage(), color: 0x6be4ff });
      }

      function playerDodge(moveDir) {
        if (player.dodgeCd > 0 || player.stamina < 25 || player.dodgeT > 0) return;
        player.stamina -= 25;
        player.dodgeCd = 0.9;
        player.dodgeT = 0.32;
        player.invuln = 0.45;
        player.dodgeDir.copy(moveDir.lengthSq() > 0.01 ? moveDir : new THREE.Vector3(Math.sin(player.yaw), 0, Math.cos(player.yaw))).normalize();
        burst(new THREE.Vector3(player.pos.x, player.pos.y + 0.4, player.pos.z), 0x9be8ff, 10, 2.5, 0.4, 0.07);
      }

      function usePotion() {
        if (player.potions <= 0 || player.hp >= player.maxHp) return;
        player.potions--;
        var heal = Math.round(player.maxHp * 0.45);
        player.hp = Math.min(player.maxHp, player.hp + heal);
        floater('+' + heal, new THREE.Vector3(player.pos.x, player.pos.y + 2.2, player.pos.z), 'heal');
        burst(new THREE.Vector3(player.pos.x, player.pos.y + 1.2, player.pos.z), 0x6fe3a0, 14, 2.5, 0.7, 0.07);
        sound.potion();
        updateHUD();
      }

      function abilityDef(slot){
        var cls = (player && player.classId) || selectedClass || 'warrior';
        var defs = {
          warrior: [
            {slot:1,name:'Сокрушение',minLevel:1,mp:16,cd:7,icon:'💥'},
            {slot:2,name:'Боевой рывок',minLevel:3,mp:14,cd:6,icon:'🏃'},
            {slot:3,name:'Боевой клич',minLevel:6,mp:22,cd:12,icon:'📣'}
          ],
          mage: [
            {slot:1,name:'Огненная нова',minLevel:1,mp:18,cd:8,icon:'🔥'},
            {slot:2,name:'Мерцание',minLevel:3,mp:14,cd:6,icon:'✨'},
            {slot:3,name:'Ледяная буря',minLevel:6,mp:24,cd:12,icon:'❄️'}
          ],
          wanderer: [
            {slot:1,name:'Град стрел',minLevel:1,mp:16,cd:7,icon:'🏹'},
            {slot:2,name:'Кувырок',minLevel:3,mp:12,cd:5,icon:'🍃'},
            {slot:3,name:'Дар природы',minLevel:6,mp:20,cd:11,icon:'🌿'}
          ],
          rogue: [
            {slot:1,name:'Веер клинков',minLevel:1,mp:14,cd:6,icon:'🗡️'},
            {slot:2,name:'Теневой рывок',minLevel:3,mp:14,cd:6,icon:'🌑'},
            {slot:3,name:'Дымовая бомба',minLevel:6,mp:20,cd:12,icon:'💨'}
          ],
          archer: [
            {slot:1,name:'Град стрел',minLevel:1,mp:16,cd:7,icon:'🏹'},
            {slot:2,name:'Кувырок',minLevel:3,mp:12,cd:5,icon:'🍃'},
            {slot:3,name:'Дар природы',minLevel:6,mp:20,cd:11,icon:'🌿'}
          ]
        };
        var list = defs[cls] || defs.warrior;
        return list[slot-1] || list[0];
      }
      function abilityReady(slot){
        var def = abilityDef(slot);
        var cd = slot===1?player.novaCd:slot===2?player.dashCd:player.slamCd;
        if ((player.level||1) < def.minLevel) { toast(def.name + ' откроется на ' + def.minLevel + ' уровне.', 'cyan'); return null; }
        if (cd > 0) { toast(def.name + ' ещё перезаряжается.', 'red'); return null; }
        if (player.mp < def.mp) { toast('Недостаточно маны для: ' + def.name, 'red'); return null; }
        if (player.dodgeT > 0) return null;
        return def;
      }
      function spendAbility(slot, def){
        player.mp -= def.mp;
        if (slot===1) player.novaCd = def.cd;
        else if (slot===2) player.dashCd = def.cd;
        else player.slamCd = def.cd;
        player.spells++;
      }

      function castNova() {
        var def = abilityReady(1); if(!def) return;
        spendAbility(1, def);
        var cls = player.classId || selectedClass || 'warrior';
        var c = new THREE.Vector3(player.pos.x, player.pos.y + 0.2, player.pos.z);
        if (cls === 'mage') {
          ringEffect(c, 0xff8a4a, 2.2); ringEffect(c, 0xffd36a, 4.8);
          burst(new THREE.Vector3(player.pos.x, player.pos.y + 1.2, player.pos.z), 0xffa45a, 55, 6.5, 0.9, 0.12);
          sound.spell(); shake = Math.max(shake, 0.45);
          var dmg = Math.round(spellDamage() * 1.15);
          for (var i = 0; i < enemies.length; i++) {
            var e = enemies[i]; if (e.dead) continue;
            var d = Math.hypot(e.pos.x - player.pos.x, e.pos.z - player.pos.z);
            if (d < 6.8) { damageEnemy(e, dmg, false, 'spell'); var kb = new THREE.Vector3(e.pos.x - player.pos.x, 0, e.pos.z - player.pos.z); if (kb.lengthSq() > 0.001) { kb.normalize(); e.pos.addScaledVector(kb, 1.2); } }
          }
          var pvpN = hitRemotePlayersInRadius(player.pos, 6.8, Math.round(dmg * 0.7), 'nova');
          if (pvpN > 0) toast('PvP: огненная волна попала!', 'red');
          var ring = new THREE.Mesh(new THREE.TorusGeometry(1, 0.16, 8, 48), new THREE.MeshBasicMaterial({ color: 0xffa44a, transparent: true, opacity: 0.95 }));
          ring.rotation.x = -Math.PI / 2; ring.position.copy(c); scene.add(ring); slashes.push({ mesh: ring, life: 0.55, grow: true });
          toast('Огненная нова!', 'gold');
        } else if (cls === 'wanderer' || cls === 'archer') {
          sound.spell();
          var dir0 = new THREE.Vector3(Math.sin(player.yaw), 0, Math.cos(player.yaw)).normalize();
          for (var a=-1;a<=1;a++){
            var ang = a*0.22;
            var dir = new THREE.Vector3(dir0.x*Math.cos(ang)-dir0.z*Math.sin(ang),0,dir0.x*Math.sin(ang)+dir0.z*Math.cos(ang));
            var p = new THREE.Vector3(player.pos.x, player.pos.y+1.2, player.pos.z).addScaledVector(dir,0.8);
            projectiles.push({ mesh: (function(){ var m=new THREE.Mesh(new THREE.ConeGeometry(0.08,0.7,6), new THREE.MeshStandardMaterial({color:0xc8ff9a,emissive:0x6ad04a,emissiveIntensity:1.2,roughness:0.4})); m.position.copy(p); m.rotation.x=Math.PI/2; m.rotation.z=-Math.atan2(dir.x,dir.z); scene.add(m); return m; })(), pos:p, vel:dir.multiplyScalar(26), life:1.6, dmg:Math.round(spellDamage()*0.95), enemy:true, color:0xc8ff9a, aoe:0, pvp:true });
          }
          toast('Град стрел!', 'green');
        } else if (cls === 'rogue') {
          sound.swing();
          var dirR = new THREE.Vector3(Math.sin(player.yaw), 0, Math.cos(player.yaw)).normalize();
          ringEffect(c, 0xd0ffd8, 1.6);
          burst(new THREE.Vector3(player.pos.x, player.pos.y + 1.1, player.pos.z), 0xb8ffcf, 24, 4.5, 0.6, 0.08);
          var dmgR = Math.round(meleeDamage()*1.25);
          for (var i2 = 0; i2 < enemies.length; i2++) {
            var e2 = enemies[i2]; if (e2.dead) continue;
            var to = new THREE.Vector3().subVectors(e2.pos, player.pos); to.y=0; var d2=to.length();
            if (d2 < 4.8 && d2>0.001){ to.normalize(); if (to.dot(dirR) > 0.2) damageEnemy(e2, dmgR, Math.random()<critChance(), 'melee'); }
          }
          hitRemotePlayersInCone(player.pos.clone(), dirR, 5.2, Math.round(dmgR*0.7), 'fan');
          toast('Веер клинков!', 'cyan');
        } else { // warrior
          ringEffect(c, 0xffc86a, 2.4); ringEffect(c, 0xff8a3a, 4.8);
          burst(new THREE.Vector3(player.pos.x, player.pos.y + 0.8, player.pos.z), 0xffc86a, 34, 5, 0.9, 0.1);
          sound.boss(); shake = Math.max(shake, 0.55);
          var dmgW = Math.round((meleeDamage()+spellDamage())*0.7);
          for (var i3 = 0; i3 < enemies.length; i3++) {
            var e3 = enemies[i3]; if (e3.dead) continue;
            var d3 = Math.hypot(e3.pos.x - player.pos.x, e3.pos.z - player.pos.z);
            if (d3 < 5.8) damageEnemy(e3, dmgW, false, 'melee');
          }
          hitRemotePlayersInRadius(player.pos, 5.8, Math.round(dmgW*0.7), 'smash');
          toast('Сокрушение!', 'gold');
        }
      }

      function castShadowStrike() {
        var def = abilityReady(2); if(!def) return;
        spendAbility(2, def);
        var cls = player.classId || selectedClass || 'warrior';
        var dir = new THREE.Vector3(Math.sin(player.yaw), 0, Math.cos(player.yaw)).normalize();
        var start = player.pos.clone();
        var dist = (cls === 'rogue') ? 8.5 : 7.0;
        player.pos.addScaledVector(dir, dist);
        player.pos.y = groundY(player.pos.x, player.pos.z);
        player.invuln = Math.max(player.invuln, cls === 'rogue' ? 0.45 : 0.3);
        sound.blink();
        ringEffect(start, cls==='mage'?0x8fd8ff:0xa56bff, 2.0);
        ringEffect(player.pos, cls==='mage'?0xd7f6ff:0x9be8ff, 2.0);
        burst(new THREE.Vector3(player.pos.x, player.pos.y + 1.2, player.pos.z), cls==='mage'?0x9fefff:0xb488ff, 24, 4, 0.7, 0.09);
        if (cls === 'mage') {
          // blink: no damage, but leaves a frost pop
          for (var mi=0; mi<enemies.length; mi++){ var em=enemies[mi]; if(em.dead) continue; var dm=Math.hypot(em.pos.x-start.x, em.pos.z-start.z); if(dm<3.2) em.slow = Math.max(em.slow||0, 1.8); }
          toast('Мерцание!', 'cyan');
        } else {
          var dmg = Math.round(meleeDamage() * (cls==='rogue'?1.55:1.25));
          for (var i = 0; i < enemies.length; i++) {
            var e = enemies[i]; if (e.dead) continue;
            var to = new THREE.Vector3().subVectors(e.pos, start).setY(0);
            var proj = clamp(to.dot(dir), 0, dist);
            var closest = start.clone().addScaledVector(dir, proj);
            var d = Math.hypot(e.pos.x - closest.x, e.pos.z - closest.z);
            if (d < 2.4) damageEnemy(e, dmg, Math.random() < critChance(), 'melee');
          }
          hitRemotePlayersInCone(start, dir, dist+1, Math.round(dmg * 0.7), 'dash');
          toast(cls==='rogue' ? 'Теневой рывок!' : (cls==='wanderer'||cls==='archer' ? 'Кувырок!' : 'Боевой рывок!'), 'cyan');
        }
      }

      function castSlam() {
        var def = abilityReady(3); if(!def) return;
        spendAbility(3, def);
        var cls = player.classId || selectedClass || 'warrior';
        var c = new THREE.Vector3(player.pos.x, groundY(player.pos.x, player.pos.z) + 0.1, player.pos.z);
        if (cls === 'mage') {
          ringEffect(c, 0x9fd8ff, 3.0); ringEffect(c, 0xcff3ff, 6.2);
          burst(new THREE.Vector3(player.pos.x, player.pos.y + 1.2, player.pos.z), 0xaee8ff, 50, 6, 1.0, 0.12);
          sound.spell(); shake = Math.max(shake, 0.5);
          var dmg = Math.round(spellDamage() * 1.35);
          for (var i = 0; i < enemies.length; i++) {
            var e = enemies[i]; if (e.dead) continue;
            var d = Math.hypot(e.pos.x - player.pos.x, e.pos.z - player.pos.z);
            if (d < 7.5) { damageEnemy(e, dmg, false, 'spell'); e.slow = Math.max(e.slow||0, 2.5); }
          }
          hitRemotePlayersInRadius(player.pos, 7.5, Math.round(dmg * 0.7), 'storm');
          toast('Ледяная буря!', 'cyan');
        } else if (cls === 'wanderer' || cls === 'archer') {
          ringEffect(c, 0x8fe38a, 2.6); ringEffect(c, 0xd8ffb0, 5.0);
          burst(new THREE.Vector3(player.pos.x, player.pos.y + 1.0, player.pos.z), 0x9ff08f, 36, 4.5, 0.9, 0.1);
          sound.potion(); shake = Math.max(shake, 0.25);
          var heal = Math.round(player.maxHp * 0.18);
          player.hp = Math.min(player.maxHp, player.hp + heal);
          var dmgN = Math.round(spellDamage() * 0.75);
          for (var j=0;j<enemies.length;j++){ var en=enemies[j]; if(en.dead) continue; var dn=Math.hypot(en.pos.x-player.pos.x, en.pos.z-player.pos.z); if(dn<5.5) damageEnemy(en, dmgN, false, 'spell'); }
          floater('+'+heal, new THREE.Vector3(player.pos.x, player.pos.y+2.2, player.pos.z), 'heal');
          toast('Дар природы! +' + heal + ' HP', 'green');
        } else if (cls === 'rogue') {
          ringEffect(c, 0x9aa3ad, 2.4); ringEffect(c, 0x6f7a86, 5.2);
          burst(new THREE.Vector3(player.pos.x, player.pos.y + 1.0, player.pos.z), 0xaeb8c2, 42, 4.5, 1.0, 0.12);
          sound.spell(); shake = Math.max(shake, 0.35);
          player.invuln = Math.max(player.invuln, 0.8);
          var dmgS = Math.round((meleeDamage()+spellDamage())*0.6);
          for (var k=0;k<enemies.length;k++){ var es=enemies[k]; if(es.dead) continue; var ds=Math.hypot(es.pos.x-player.pos.x, es.pos.z-player.pos.z); if(ds<5.5) { damageEnemy(es, dmgS, false, 'spell'); es.slow = Math.max(es.slow||0, 1.5); } }
          hitRemotePlayersInRadius(player.pos, 5.5, Math.round(dmgS*0.7), 'smoke');
          toast('Дымовая бомба!', 'cyan');
        } else { // warrior
          ringEffect(c, 0xffc86a, 2.8); ringEffect(c, 0xff8a3a, 5.5);
          burst(new THREE.Vector3(player.pos.x, player.pos.y + 0.8, player.pos.z), 0xffc86a, 40, 5, 0.9, 0.1);
          sound.boss(); shake = Math.max(shake, 0.8);
          var dmgB = Math.round((spellDamage() + meleeDamage()) * 0.8);
          for (var m=0;m<enemies.length;m++){ var ew=enemies[m]; if(ew.dead) continue; var dw=Math.hypot(ew.pos.x-player.pos.x, ew.pos.z-player.pos.z); if(dw<7.5) damageEnemy(ew, dmgB, false, 'spell'); }
          var pvpB = hitRemotePlayersInRadius(player.pos, 7.5, Math.round(dmgB * 0.7), 'slam');
          if (pvpB > 0) toast('PvP: боевой клич задел врага!', 'red');
          var healW = Math.round(player.maxHp * 0.08);
          player.hp = Math.min(player.maxHp, player.hp + healW);
          floater('+'+healW, new THREE.Vector3(player.pos.x, player.pos.y+2.2, player.pos.z), 'heal');
          toast('Боевой клич! +' + healW + ' HP', 'gold');
        }
      }

      var TRADER_GOODS = [
        { id: 'potion', name: 'Зелье', icon: '🧪', price: 28, desc: '1 зелье исцеления' },
        { id: 'potion5', name: 'Пачка зелий', icon: '⚗', price: 110, desc: '5 зелий со скидкой' },
        { id: 'food', name: 'Пирог охотника', icon: '🥧', price: 35, desc: 'Сразу лечит 35% HP' },
        { id: 'map', name: 'Совет проводника', icon: '🗺', price: 45, desc: 'Подскажет цель текущего задания' }
      ];

      function nearestVillager() {
        var best = null, bestD = 3.2;
        for (var i = 0; i < villagers.length; i++) {
          var v = villagers[i];
          var d = Math.hypot(player.pos.x - v.pos.x, player.pos.z - v.pos.z);
          if (d < bestD) { bestD = d; best = v; }
        }
        return best;
      }

      function villagerGreeting(v) {
        var mq = mainQuestDone() ? null : MAIN_QUESTS[quest.main];
        if (v.role === 'elder') {
          if (mainQuestDone()) return 'Ты спас Эмберфолл. Мир живёт, а дороги снова безопасны. Хочешь поторговаться или услышать совет?';
          if (mq && mq.type === 'return') return 'Хранители пали! Эмберфолл свободен. Поговори со мной, чтобы завершить историю.';
          return 'Приветствую, герой. ' + (mq ? 'Твоя цель: ' + mq.desc : 'Будь осторожен в руинах.');
        }
        if (v.role === 'merchant') return 'Свежие товары и честные цены. Ну… почти честные. Хочешь поторговаться?';
        if (v.role === 'guard') return 'Я слежу за порядком. На дорогах опасно, но в деревне ты в безопасности.';
        return pick([
          'Говорят, в пепельных землях боссы стали сильнее. Береги зелья.',
          'В морозной долине водятся големы и духи — там хорошая добыча.',
          'Если нужен отдых, загляни к костру или купи пирог у торговца.',
          'Некоторые сундуки светятся золотом — внутри редкие VIP-награды.'
        ]);
      }

      function openTalk(v) {
        if (!v) return;
        panelOpen = 'talkPanel';
        show('talkPanel');
        releaseMouse();
        var name = v.name || (v.role === 'merchant' ? 'Торговец' : (v.role === 'guard' ? 'Стражник' : 'Житель'));
        $('talkName').textContent = name;
        $('talkRole').textContent = v.role === 'elder' ? 'Старейшина деревни' : (v.role === 'merchant' ? 'Торговец' : (v.role === 'guard' ? 'Страж деревни' : 'Житель Эмберхолма'));
        $('talkText').textContent = villagerGreeting(v);
        var choices = $('talkChoices');
        choices.innerHTML = '';

        function addChoice(label, fn, cls) {
          var b = document.createElement('button');
          b.className = 'btn small ' + (cls || '');
          b.textContent = label;
          b.onclick = fn;
          choices.appendChild(b);
        }

        addChoice('Поговорить', function () {
          var progressed = false;
          if (!talkedSet[v.name]) {
            talkedSet[v.name] = true;
            player.talks = (player.talks || 0) + 1;
            trackQuest('talks', 1);
            progressed = true;
          }
          if (v.role === 'elder') {
            var before = quest.main;
            advanceMain('talk', 1);
            if (!mainQuestDone() && MAIN_QUESTS[quest.main] && MAIN_QUESTS[quest.main].type === 'return') {
              advanceMain('return', 1);
            }
            if (quest.main !== before) progressed = true;
          }
          checkAchievements();
          $('talkText').textContent = villagerGreeting(v) + (progressed ? ' (Разговор продвинул ваше приключение.)' : '');
          $('talkHint').textContent = progressed ? 'Разговор засчитан.' : 'Этот житель уже всё рассказал, но рад вас видеть.';
          updateQuestUI(); updateHUD(); saveGame(true);
        }, 'cyan');

        function buyFromTrader(gid) {
          var good = null;
          for (var i = 0; i < TRADER_GOODS.length; i++) if (TRADER_GOODS[i].id === gid) { good = TRADER_GOODS[i]; break; }
          if (!good) return;
          var price = effectivePrice(good.price);
          if (player.gold < price) { toast('Не хватает золота', 'red'); $('talkHint').textContent = 'Нужно ' + price + ' золота.'; return; }
          player.gold -= price;
          if (shopDiscount > 0 && !(NET && NET.getUser() && gameMode === 'online')) { shopDiscount = 0; }
          if (gid === 'potion') { player.potions += 1; $('talkText').textContent = 'Держи зелье. Пусть оно спасёт тебя в бою.'; }
          else if (gid === 'potion5') { player.potions += 5; $('talkText').textContent = 'Пять зелий — хороший запас для долгой дороги.'; }
          else if (gid === 'food') {
            var heal = Math.round(player.maxHp * 0.35);
            player.hp = Math.min(player.maxHp, player.hp + heal);
            $('talkText').textContent = 'Горячий пирог восстановил ' + heal + ' HP.';
          } else if (gid === 'map') {
            var mq = mainQuestDone() ? null : MAIN_QUESTS[quest.main];
            var tip = 'Исследуй руины и подземелья — там много добычи.';
            if (mq) {
              if (mq.type === 'dungeon') tip = 'Подземелья отмечены фиолетовыми кругами на миникарте. Зачисти любое из них.';
              else if (mq.type === 'chests') tip = 'Сундуки отмечены золотыми точками. VIP-сундуки сияют ярче.';
              else if (mq.type === 'kills') tip = 'Охоться вокруг деревни и у руин, чтобы выполнить задание.';
              else if (mq.type === 'boss0' || mq.type === 'boss1' || mq.type === 'boss2') tip = 'Арена текущего босса отмечена на миникарте цветным кругом. Иди готовым!';
              else if (mq.type === 'return') tip = 'Вернись к старейшине Эйре в деревне Эмберхолм.';
              else if (mq.type === 'talk') tip = 'Старейшина Эйра ждёт в деревне Эмберхолм.';
            }
            $('talkText').textContent = 'Проводник шепчет: ' + tip;
          }
          player.trades = (player.trades || 0) + 1;
          trackQuest('trades', 1);
          checkAchievements();
          $('talkHint').textContent = 'Покупка совершена за ' + price + ' зол.';
          toast('Покупка: ' + good.name, 'gold');
          updateHUD(); updateQuestUI(); updateShopPanel(); saveGame(true);
        }

        if (v.role === 'merchant') {
          addChoice('Торговаться (-цена)', function () {
            if (player.tradesCooldown && playTime < player.tradesCooldown) {
              $('talkHint').textContent = 'Торг пока недоступен. Попробуй чуть позже.';
              return;
            }
            player.tradesCooldown = playTime + 90;
            player.trades = (player.trades || 0) + 1;
            trackQuest('trades', 1);
            var roll = Math.random();
            if (roll < 0.45) {
              shopDiscount = Math.max(shopDiscount, 15);
              $('talkText').textContent = 'Ладно, уговорил! Следующая покупка будет со скидкой 15%.';
              toast('Скидка 15% получена!', 'gold');
            } else if (roll < 0.75) {
              var gift = randInt(10, 30);
              player.gold += gift; player.goldEarned = (player.goldEarned || 0) + gift;
              $('talkText').textContent = 'Торговец уступил и подарил тебе мелочь: +' + gift + ' золота.';
              toast('+' + gift + ' золота', 'gold');
            } else {
              $('talkText').textContent = 'Цена не изменилась, но торговец поделился слухом: мини-боссы в подземельях дают хорошие награды.';
            }
            checkAchievements(); updateHUD(); updateQuestUI(); saveGame(true);
          }, 'vip');
          for (var gi = 0; gi < TRADER_GOODS.length; gi++) {
            (function (good) {
              addChoice(good.icon + ' ' + good.name + ' (' + effectivePrice(good.price) + 'g)', function () { buyFromTrader(good.id); }, '');
            })(TRADER_GOODS[gi]);
          }
          addChoice('Открыть лавку', function () { closePanel(); openPanel('shopPanel'); });
        } else if (v.role === 'elder') {
          addChoice('Совет по заданию', function () {
            var mq = mainQuestDone() ? null : MAIN_QUESTS[quest.main];
            $('talkText').textContent = mq ? ('Старейшина: ' + mq.desc + (mq.hint ? ' ' + mq.hint : '')) : 'Старейшина: Ты уже сделал всё, герой. Отдыхай или исследуй мир.';
            $('talkHint').textContent = 'Главная цель обновлена в журнале (Tab).';
          }, 'vip');
        }

        addChoice('Уйти', function () { closePanel(); });

        $('talkHint').textContent = 'Совет: торговля и разговоры помогают выполнять задания.';
      }

      function interact() {
        // Сначала разговор с жителем.
        var v = nearestVillager();
        if (v) { openTalk(v); return; }

        var best = null, bestD = 3.5;
        for (var i = 0; i < interactables.length; i++) {
          var it = interactables[i];
          if (it.kind === 'chest' && it.opened) continue;
          var d = Math.hypot(player.pos.x - it.pos.x, player.pos.z - it.pos.z);
          if (d < bestD) { bestD = d; best = it; }
        }
        if (!best) return;
        if (best.kind === 'fire') {
          player.hp = player.maxHp;
          player.mp = player.maxMp;
          player.stamina = player.maxStamina;
          toast('У костра: здоровье и мана восстановлены', 'gold');
          burst(new THREE.Vector3(best.pos.x, best.pos.y + 1, best.pos.z), 0xffb35c, 20, 3, 0.9, 0.09);
          sound.open();
        } else if (best.kind === 'chest') {
          best.opened = true;
          best.lid.rotation.x = -1.9;
          var g = Math.round((best.reward || randInt(24, 58)) * goldMultiplier());
          var potionFound = Math.random() < 0.45;
          player.gold += g;
          player.goldEarned = (player.goldEarned || 0) + g;
          if (potionFound) player.potions++;
          player.chestsOpened = (player.chestsOpened || 0) + 1;
          trackQuest('chests', 1);
          advanceMain('chests', 1);
          var lootMsg = '';
          if (best.vipLoot) {
            var vid = best.vipLoot;
            var already = (Number(player.upgrades[vid]) || 0) > 0;
            if (already) {
              var comp = 120;
              player.gold += comp;
              player.goldEarned = (player.goldEarned || 0) + comp;
              lootMsg = ' · VIP-награда уже была, компенсация +' + comp + ' зол.';
            } else {
              player.upgrades[vid] = 1;
              ensureUpgrades();
              var vipItem = findSpend(vid);
              lootMsg = ' · VIP-награда: ' + (vipItem ? vipItem.name : vid) + '!';
              if (vid === 'vipWings' || vid === 'vipCrown' || vid === 'vipPet' || vid === 'vipAura' || vid === 'vipBlade') {
                burst(new THREE.Vector3(best.pos.x, best.pos.y + 1.2, best.pos.z), 0xffd36a, 28, 4.5, 1.0, 0.1);
              }
            }
          }
          if (best.dungeon) {
            var di = DUNGEONS.indexOf(best.dungeon);
            if (di >= 0) dungeonCleared[di] = true;
            trackQuest('dungeons', 1);
            advanceMain('dungeon', 1);
            toast('Награда подземелья: +' + g + ' золота' + (potionFound ? ' и зелье' : '') + lootMsg, 'gold');
          } else {
            toast('Сундук: +' + g + ' золота' + (potionFound ? ' и зелье' : '') + lootMsg, 'gold');
          }
          burst(new THREE.Vector3(best.pos.x, best.pos.y + 0.8, best.pos.z), 0xe7c37a, 22, 3.5, 0.9, 0.09);
          sound.open();
          updateShopPanel();
          checkAchievements();
        } else if (best.kind === 'shop') {
          openPanel('shopPanel');
          return;
        } else if (best.kind === 'dungeonEnter') {
          enterDungeon(best.dungeon);
          updateHUD();
          return;
        } else if (best.kind === 'dungeonExit') {
          leaveDungeon(best.dungeon);
          updateHUD();
          return;
        } else if (best.kind === 'tavern') {
          player.hp = player.maxHp;
          player.mp = player.maxMp;
          player.stamina = player.maxStamina;
          toast((best.name || 'Таверна') + ': отдых восстановил силы', 'gold');
          appendChat('Таверна', 'Добро пожаловать в ' + (best.name || 'таверну') + '. Отдохните, соберите клан (/clan ...) или включите голосовой чат (V).', true);
          burst(new THREE.Vector3(best.pos.x, best.pos.y + 1.2, best.pos.z), 0xffd36a, 18, 3, 0.8, 0.08);
          sound.open();
          updateHUD();
        }
        updateHUD();
      }

      // ------------------------------------------------------------------
      // Обновление игрового мира
      // ------------------------------------------------------------------
      var keys = {};
      var moveVec = new THREE.Vector3();

      function updatePlayer(dt) {
        var f = (keys['KeyW'] ? 1 : 0) - (keys['KeyS'] ? 1 : 0);
        var s = (keys['KeyD'] ? 1 : 0) - (keys['KeyA'] ? 1 : 0);
        var forward = new THREE.Vector3(-Math.sin(cameraYaw), 0, -Math.cos(cameraYaw));
        var right = new THREE.Vector3(Math.cos(cameraYaw), 0, -Math.sin(cameraYaw));
        moveVec.set(0, 0, 0).addScaledVector(forward, f).addScaledVector(right, s);
        if (moveVec.lengthSq() > 0.01) moveVec.normalize();

        var speed = (5.4 + (player.agi - 8) * 0.12) * (1 + (player.upgrades.swift || 0) * 0.08);
        if (player.dodgeT > 0) {
          player.dodgeT -= dt;
          player.vel.copy(player.dodgeDir).multiplyScalar(17 + (player.agi - 8) * 0.4);
          if (Math.random() < 0.6) burst(new THREE.Vector3(player.pos.x, player.pos.y + 0.5, player.pos.z), 0x7fd8ff, 1, 0.8, 0.35, 0.06);
        } else {
          var target = new THREE.Vector3().copy(moveVec).multiplyScalar(speed);
          player.vel.x = lerp(player.vel.x, target.x, 1 - Math.exp(-12 * dt));
          player.vel.z = lerp(player.vel.z, target.z, 1 - Math.exp(-12 * dt));
        }
        player.pos.addScaledVector(player.vel, dt);
        // Границы мира больше нет — чанки подгружаются вокруг игрока.
        player.pos.y = lerp(player.pos.y, groundY(player.pos.x, player.pos.z), 1 - Math.exp(-14 * dt));

        if (player.dodgeT <= 0 && moveVec.lengthSq() > 0.01) {
          var wantYaw = Math.atan2(moveVec.x, moveVec.z);
          var diff = ((wantYaw - player.yaw + Math.PI * 3) % TAU) - Math.PI;
          player.yaw += diff * (1 - Math.exp(-14 * dt));
        }
        heroGroup.position.copy(player.pos);
        heroGroup.rotation.y = player.yaw;

        var hasVipAura = (player.upgrades.vipAura || 0) > 0;
        auraGroup.visible = hasVipAura || !!(player.aura && player.upgrades.aura > 0);
        if (auraGroup.visible) {
          auraGroup.position.copy(player.pos);
          auraRing.material.color.setHex(hasVipAura ? 0xffd76c : 0xff8a3c);
          auraPoints.material.color.setHex(hasVipAura ? 0xffe3a0 : 0xffb36c);
          auraLight.color.setHex(hasVipAura ? 0xffb733 : 0xff7a3c);
          auraRing.rotation.z += dt * 1.1;
          auraPoints.rotation.y -= dt * 0.9;
          auraRing.material.opacity = 0.55 + Math.sin(time * 3) * 0.16;
          auraLight.intensity = 1.35 + Math.sin(time * 4) * 0.35;
        }
        vipWings.visible = (player.upgrades.vipWings || 0) > 0;
        vipCrown.visible = (player.upgrades.vipCrown || 0) > 0;
        vipBladeGlow.visible = (player.upgrades.vipBlade || 0) > 0;
        if (vipWings.visible) vipWings.rotation.z = Math.sin(time * 2.4) * 0.055;
        vipPet.visible = (player.upgrades.vipPet || 0) > 0;
        if (vipPet.visible) {
          var petTarget = new THREE.Vector3(
            player.pos.x - Math.sin(player.yaw) * 1.2 + Math.cos(time * 1.7) * 0.35,
            player.pos.y + 2.1 + Math.sin(time * 3) * 0.18,
            player.pos.z - Math.cos(player.yaw) * 1.2 + Math.sin(time * 1.7) * 0.35
          );
          vipPet.position.lerp(petTarget, 1 - Math.exp(-4 * dt));
          vipPet.rotation.y += dt * 1.3;
          petRing.rotation.z += dt * 2;
          petLight.intensity = 1.3 + Math.sin(time * 5) * 0.35;
        }

        // Анимация конечностей
        var moving = Math.min(1, player.vel.length() / 5);
        var cycle = time * 10 * Math.max(0.25, moving);
        var swing = Math.sin(cycle) * 0.6 * moving;
        var pv = heroVis.parts;
        pv.legL.rotation.x = swing;
        pv.legR.rotation.x = -swing;
        pv.armL.rotation.x = -swing * 0.7;
        if (player.attackAnim > 0) {
          player.attackAnim -= dt;
          var pa = 1 - player.attackAnim / 0.36;
          pv.armR.rotation.x = -2.3 * Math.sin(pa * Math.PI);
          pv.armR.rotation.z = -0.8 * Math.sin(pa * Math.PI);
          pv.sword.rotation.x = -0.35 - 1.1 * Math.sin(pa * Math.PI);
        } else {
          pv.armR.rotation.x = lerp(pv.armR.rotation.x, swing * 0.55 + (player.dodgeT > 0 ? -0.8 : 0), 0.2);
          pv.armR.rotation.z = lerp(pv.armR.rotation.z, 0, 0.2);
          pv.sword.rotation.x = lerp(pv.sword.rotation.x, -0.35, 0.2);
        }
        pv.cloak.rotation.x = -0.08 - moving * 0.16 - Math.sin(time * 3) * 0.03;
        pv.emblem.material.emissiveIntensity = 1.8 + Math.sin(time * 3) * 0.5;

        player.attackCd = Math.max(0, player.attackCd - dt);
        player.spellCd = Math.max(0, player.spellCd - dt);
        player.dodgeCd = Math.max(0, player.dodgeCd - dt);
        player.novaCd = Math.max(0, (player.novaCd || 0) - dt);
        player.dashCd = Math.max(0, (player.dashCd || 0) - dt);
        player.slamCd = Math.max(0, (player.slamCd || 0) - dt);
        dungeonAutoCd = Math.max(0, (dungeonAutoCd || 0) - dt);
        player.invuln = Math.max(0, player.invuln - dt);
        player.stamina = Math.min(player.maxStamina, player.stamina + (player.dodgeT > 0 ? 0 : 17 * dt));
        player.mp = Math.min(player.maxMp, player.mp + (3.2 + (player.upgrades.regen || 0) * 0.5) * dt);

        if (player.hp < player.maxHp) {
          player.hp = Math.min(player.maxHp, player.hp + 0.375 * dt + (player.upgrades.regen || 0) * 1.5 * dt);
        }
      }

      function updateEnemies(dt) {
        for (var i = enemies.length - 1; i >= 0; i--) {
          var e = enemies[i];
          if (e.dead) {
            e.deathT += dt;
            var k = Math.max(0, 1 - e.deathT / 0.55);
            e.group.scale.setScalar(k * (e.baseScale || 1));
            e.group.position.y = e.pos.y - (1 - k) * 0.6;
            if (e.deathT > 0.6) {
              scene.remove(e.group);
              disposeGeometries(e.group);
              enemies.splice(i, 1);
              if (e === bossRef) bossRef = null;
            }
            continue;
          }
          var toPlayer = new THREE.Vector3().subVectors(player.pos, e.pos).setY(0);
          var dist = toPlayer.length();
          var dir = toPlayer.clone().normalize();
          var chasing = dist < e.aggro && state === 'playing';

          e.attackCd = Math.max(0, e.attackCd - dt);
          e.hitCd = Math.max(0, e.hitCd - dt);
          e.flash = Math.max(0, e.flash - dt);
          if (e.vis.glowMat) e.vis.glowMat.emissiveIntensity = (e.flash > 0 ? 7 : (e.boss && e.phase2 ? 4.2 : 2.4)) + Math.sin(time * 4 + i) * 0.3;

          if (e.windup > 0) {
            e.windup -= dt;
            if (e.windup <= 0) {
              var d2 = new THREE.Vector3().subVectors(player.pos, e.pos).setY(0).length();
              if (state === 'playing') {
                if (e.ranged) {
                  // Лучник и шаман стреляют дистанционно, не подходя вплотную.
                  var aim2 = new THREE.Vector3().subVectors(player.pos, e.pos).setY(0).normalize();
                  var muzzle = new THREE.Vector3(e.pos.x, e.pos.y + (e.type === 'goblin_shaman' ? 1.9 : 1.55), e.pos.z);
                  spawnHostileProjectile(muzzle, aim2, e.dmg, e.color);
                  burst(muzzle, e.color, 8, 2.4, 0.5, 0.07);
                } else if (d2 < e.range + 1.0) {
                  damagePlayer(e.dmg, e.pos);
                }
              }
              e.attackCd = e.boss ? 1.5 : (e.ranged ? rand(1.8, 2.8) : rand(1.1, 1.9));
              if (e.vis.parts.armR) e.vis.parts.armR.rotation.x = 0;
            }
          } else if (chasing && e.ranged && dist < e.range * 0.55) {
            // Отступает, если игрок подошёл слишком близко.
            e.pos.addScaledVector(dir, -e.speed * 0.8 * dt);
          } else if (chasing && dist > e.range * 0.8) {
            var sp = e.speed * (e.boss && e.phase2 ? 1.35 : 1);
            e.pos.addScaledVector(dir, sp * dt);
          } else if (chasing && dist <= e.range && e.attackCd <= 0) {
            e.windup = e.boss ? 0.75 : (e.ranged ? 0.85 : 0.42);
            if (e.vis.parts.armR && !e.ranged) e.vis.parts.armR.rotation.x = 1.6;
            if (e.type === 'wisp') ringEffect(e.pos, 0x6be4ff, 1.2);
            if (e.ranged) ringEffect(e.pos, e.color, 0.9);
          } else if (!chasing) {
            e.wanderT -= dt;
            if (e.wanderT <= 0) {
              e.wanderT = rand(1.5, 4);
              e.wanderDir.set(rand(-1, 1), 0, rand(-1, 1)).normalize();
              if (e.pos.distanceTo(e.home) > 8) e.wanderDir.subVectors(e.home, e.pos).setY(0).normalize();
            }
            e.pos.addScaledVector(e.wanderDir, e.speed * 0.28 * dt);
          }

          e.pos.y = groundY(e.pos.x, e.pos.z);
          // Босс не покидает арену.
          if (e.boss && e.arenaRadius && !e.dungeon) {
            var hd = Math.hypot(e.pos.x - e.home.x, e.pos.z - e.home.z);
            if (hd > e.arenaRadius) {
              var k = e.arenaRadius / hd;
              e.pos.x = e.home.x + (e.pos.x - e.home.x) * k;
              e.pos.z = e.home.z + (e.pos.z - e.home.z) * k;
              e.pos.y = groundY(e.pos.x, e.pos.z);
            }
          }
          // Расталкивание врагов
          for (var j = 0; j < enemies.length; j++) {
            var o = enemies[j];
            if (o === e || o.dead) continue;
            var dd = new THREE.Vector3().subVectors(e.pos, o.pos).setY(0);
            var dl = dd.length();
            var minD = e.boss ? 2.2 : 1.1;
            if (dl > 0.01 && dl < minD) e.pos.addScaledVector(dd.normalize(), (minD - dl) * dt * 3);
          }
          e.group.position.copy(e.pos);
          if (dist > 0.1 && e.type !== 'wisp') {
            var want = Math.atan2(dir.x, dir.z);
            var df = ((want - e.group.rotation.y + Math.PI * 3) % TAU) - Math.PI;
            e.group.rotation.y += df * (1 - Math.exp(-8 * dt));
          }

          // Анимация
          var v = e.vis.parts;
          if (e.type === 'wisp') {
            e.group.position.y += Math.sin(time * 2.6 + i) * 0.18;
            v.ring.rotation.z += dt * 1.3;
            v.ring2.rotation.y += dt * 1.8;
          } else if (e.type === 'golem') {
            var w = Math.sin(time * 4 + i) * 0.25 * (chasing ? 1 : 0.3);
            v.legL.rotation.x = w; v.legR.rotation.x = -w;
            v.armL.rotation.x = -w * 0.7; v.armR.rotation.x = w * 0.7;
          } else {
            var w2 = Math.sin(time * 7 + i) * 0.4 * (chasing ? 1 : 0.2);
            if (v.legL) v.legL.rotation.x = w2;
            if (v.legR) v.legR.rotation.x = -w2;
          }
          if (e.boss) {
            // Арена: босс привязан к своему алтарю.
            if (e.arenaRadius && !e.dungeon) {
              var homeDist = e.pos.distanceTo(e.home);
              var playerHomeDist = player.pos.distanceTo(e.home);
              if (homeDist > e.arenaRadius) {
                var back = new THREE.Vector3().subVectors(e.home, e.pos).setY(0).normalize();
                e.pos.addScaledVector(back, Math.max(2, homeDist - e.arenaRadius) * dt * 3);
              }
              // Если игрок убежал далеко — босс сбрасывается и лечится.
              if (playerHomeDist > e.arenaRadius + 14 && !e.windup) {
                if (homeDist > 1.5) {
                  var ret = new THREE.Vector3().subVectors(e.home, e.pos).setY(0);
                  var rl = ret.length();
                  if (rl > 0.01) e.pos.addScaledVector(ret.normalize(), Math.min(rl, e.speed * 1.4 * dt));
                } else {
                  e.hp = Math.min(e.maxHp, e.hp + e.maxHp * 0.08 * dt);
                  if (e.phase2 && e.hp >= e.maxHp * 0.99) e.phase2 = false;
                }
                chasing = false;
              }
            }

            if (!e.phase2 && e.hp < e.maxHp * 0.5) {
              e.phase2 = true;
              toast(e.name + ': ФАЗА 2 — ярость!', 'red');
              ringEffect(e.pos, e.color, 8);
              burst(new THREE.Vector3(e.pos.x, e.pos.y + 2, e.pos.z), e.color, 40, 6, 1.0, 0.12);
              shake = Math.max(shake, 1.2);
              sound.boss();
              // В фазе 2 Тень один раз призывает помощников.
              if (e.bossKind === 'shade' && !e.summoned) {
                e.summoned = true;
                for (var si2 = 0; si2 < 2; si2++) {
                  var sa2 = (si2 / 2) * TAU;
                  var sx = e.pos.x + Math.cos(sa2) * 4;
                  var sz = e.pos.z + Math.sin(sa2) * 4;
                  var minion = spawnEnemy('wisp', sx, sz);
                  minion.home.set(e.home.x, e.home.y, e.home.z);
                }
                toast('Тень призвала духов!', 'red');
              }
            }

            e.specialCd -= dt;
            if (e.specialCd <= 0 && chasing) {
              e.specialCd = (e.phase2 ? 2.2 : 4.2) + rand(0, 1.2);
              if (e.bossKind === 'shade') {
                // Рывок за спину. В фазе 2 — ещё и веер теневых клинков.
                var behind = new THREE.Vector3(player.pos.x - dir.x * 3.1, 0, player.pos.z - dir.z * 3.1);
                burst(new THREE.Vector3(e.pos.x, e.pos.y + 1.8, e.pos.z), 0xa56bff, 28, 5, 0.8, 0.12);
                e.pos.set(behind.x, groundY(behind.x, behind.z), behind.z);
                ringEffect(e.pos, 0xa56bff, 3.4);
                burst(new THREE.Vector3(e.pos.x, e.pos.y + 1.8, e.pos.z), 0xc9a2ff, 34, 6, 0.9, 0.13);
                e.attackCd = 0.25;
                e.windup = 0.28;
                shake = Math.max(shake, 0.5);
                if (e.phase2) {
                  var baseA = Math.atan2(dir.x, dir.z);
                  for (var fan = -1; fan <= 1; fan++) {
                    var aa = baseA + fan * 0.28;
                    spawnHostileProjectile(
                      new THREE.Vector3(e.pos.x, e.pos.y + 1.8, e.pos.z),
                      new THREE.Vector3(Math.sin(aa), 0, Math.cos(aa)),
                      e.dmg * 0.55,
                      0xb07cff
                    );
                  }
                }
              } else if (e.bossKind === 'ember') {
                // Фаза 1: один шар. Фаза 2: залп из 3 и огненное кольцо.
                var startF = new THREE.Vector3(e.pos.x, e.pos.y + 2.6, e.pos.z);
                var aim = new THREE.Vector3().subVectors(player.pos, e.pos).setY(0).normalize();
                spawnHostileProjectile(startF, aim, e.dmg * 0.8, e.color);
                burst(startF, 0xffb45e, 16, 4, 0.7, 0.1);
                if (e.phase2) {
                  var baseE = Math.atan2(aim.x, aim.z);
                  for (var ef = -1; ef <= 1; ef += 2) {
                    var ea = baseE + ef * 0.32;
                    spawnHostileProjectile(startF.clone(),
                      new THREE.Vector3(Math.sin(ea), 0, Math.cos(ea)),
                      e.dmg * 0.7, 0xff7a2a);
                  }
                  ringEffect(e.pos, 0xff8a3c, 5.5);
                  if (dist < 6.5) damagePlayer(e.dmg * 0.55, e.pos);
                  shake = Math.max(shake, 0.5);
                }
              } else if (e.bossKind === 'warden') {
                // Страж: ударная волна. В фазе 2 шире и сильнее.
                var slamR = e.phase2 ? 8.5 : 6.0;
                ringEffect(e.pos, e.color, slamR * 0.9);
                burst(new THREE.Vector3(e.pos.x, e.pos.y + 1.2, e.pos.z), e.color, e.phase2 ? 34 : 20, 5, 0.8, 0.1);
                if (dist < slamR) damagePlayer(e.dmg * (e.phase2 ? 0.9 : 0.7), e.pos);
                shake = Math.max(shake, e.phase2 ? 1.0 : 0.6);
                if (e.phase2) {
                  // Землетряс: 6 осколков во все стороны.
                  for (var sk = 0; sk < 6; sk++) {
                    var sa = (sk / 6) * TAU;
                    spawnHostileProjectile(
                      new THREE.Vector3(e.pos.x, e.pos.y + 1.2, e.pos.z),
                      new THREE.Vector3(Math.cos(sa), 0, Math.sin(sa)),
                      e.dmg * 0.45,
                      0xff8a96
                    );
                  }
                }
              } else if (e.bossKind === 'birdmom') {
                // Мать-птица: шквал перьев и рывок. В фазе 2 призывает птенцов.
                var aimB = new THREE.Vector3().subVectors(player.pos, e.pos).setY(0).normalize();
                burst(new THREE.Vector3(e.pos.x, e.pos.y + 2.2, e.pos.z), 0xbfe9ff, 18, 5, 0.7, 0.1);
                ringEffect(e.pos, 0x9ad0ff, e.phase2 ? 5.5 : 4.0);
                var baseB = Math.atan2(aimB.x, aimB.z);
                var shots = e.phase2 ? 7 : 4;
                for (var bf = 0; bf < shots; bf++) {
                  var ba = baseB + (bf - (shots - 1) / 2) * 0.22;
                  spawnHostileProjectile(new THREE.Vector3(e.pos.x, e.pos.y + 2.4, e.pos.z), new THREE.Vector3(Math.sin(ba), 0, Math.cos(ba)), e.dmg * 0.45, 0xbfe9ff);
                }
                e.pos.x += aimB.x * 2.5;
                e.pos.z += aimB.z * 2.5;
                e.pos.y = groundY(e.pos.x, e.pos.z);
                if (dist < 4.5) damagePlayer(e.dmg * 0.5, e.pos);
                shake = Math.max(shake, 0.4);
                if (e.phase2 && !e.summoned) {
                  e.summoned = true;
                  for (var sn = 0; sn < 3; sn++) {
                    var sa2 = rand(0, TAU), sr2 = rand(3, 6);
                    spawnEnemy('wisp', e.pos.x + Math.cos(sa2) * sr2, e.pos.z + Math.sin(sa2) * sr2);
                  }
                  toast('Мать-птица зовёт птенцов!', 'purple');
                }
              }
            }
            if (e.vis.parts.cape) e.vis.parts.cape.rotation.x = -0.1 + Math.sin(time * 2.5) * 0.06;
            if (e.vis.parts.blades) {
              for (var bi = 0; bi < e.vis.parts.blades.length; bi++) {
                var bl2 = e.vis.parts.blades[bi];
                bl2.rotation.y += dt * (e.phase2 ? 3.8 : 1.8);
                bl2.position.y = 2.35 + Math.sin(time * 2.5 + bi * 2) * 0.28;
              }
            }
            if (e.vis.parts.ring) e.vis.parts.ring.rotation.z += dt * (e.phase2 ? 2.2 : 1.4);
            if (e.vis.parts.shards) {
              for (var si = 0; si < e.vis.parts.shards.length; si++) {
                var ang2 = time * (e.phase2 ? 2.4 : 1.1) + (si / e.vis.parts.shards.length) * TAU;
                var sh2 = e.vis.parts.shards[si];
                sh2.position.set(Math.cos(ang2) * 1.7, 3.4 + Math.sin(time * 2 + si) * 0.35, Math.sin(ang2) * 1.7);
                sh2.rotation.y += dt * 2;
              }
            }
            if (e.vis.parts.flames) {
              for (var fi = 0; fi < e.vis.parts.flames.length; fi++) {
                e.vis.parts.flames[fi].scale.y = 0.8 + Math.sin(time * (e.phase2 ? 13 : 9) + fi * 2) * (e.phase2 ? 0.45 : 0.25);
              }
            }
          }

          // Шаман подлечивает раненых союзников рядом.
          if (e.type === 'goblin_shaman') {
            e.healCd -= dt;
            if (e.healCd <= 0) {
              e.healCd = rand(6, 9);
              var target = null, best = Infinity;
              for (var hi = 0; hi < enemies.length; hi++) {
                var ally = enemies[hi];
                if (ally === e || ally.dead || ally.hp >= ally.maxHp) continue;
                var hd = ally.pos.distanceTo(e.pos);
                if (hd < 9 && hd < best) { best = hd; target = ally; }
              }
              if (target) {
                target.hp = Math.min(target.maxHp, target.hp + 22);
                ringEffect(target.pos, 0x8cff9a, 2);
                var healPos = new THREE.Vector3(target.pos.x, target.pos.y + 2, target.pos.z);
                burst(healPos, 0x8cff9a, 12, 3, 0.7, 0.1);
                floater('+22', healPos, 'heal');
              }
            }
          }
          // Орк иногда делает рывок к игроку.
          if (e.type === 'orc') {
            e.chargeCd -= dt;
            if (e.chargeCd <= 0 && chasing && dist > 4 && dist < 16) {
              e.chargeCd = rand(7, 11);
              e.pos.addScaledVector(dir, 4.5);
              e.windup = 0.25;
              ringEffect(e.pos, 0x8fbf62, 2.6);
              burst(new THREE.Vector3(e.pos.x, e.pos.y + 1.2, e.pos.z), 0x8fbf62, 14, 3, 0.6, 0.09);
            }
          }

          e.bar.visible = e.boss ? dist < 46 : (dist < 22 && e.hp < e.maxHp);
          setHealthBar(e.bar, e.hp / e.maxHp);
          e.bar.quaternion.copy(camera.quaternion);
        }
      }

      function spawnHostileProjectile(start, dir, dmg, color) {
        var m = new THREE.Mesh(
          new THREE.IcosahedronGeometry(0.3, 1),
          new THREE.MeshStandardMaterial({ color: 0xffe0a0, emissive: color, emissiveIntensity: 3.4, roughness: 0.2 })
        );
        m.position.copy(start);
        var light = new THREE.PointLight(color, 2.6, 9, 2);
        m.add(light);
        scene.add(m);
        projectiles.push({
          mesh: m, vel: dir.clone().normalize().multiplyScalar(15), life: 2.4,
          trail: 0, dmg: dmg, hostile: true, color: color
        });
      }

      function updateProjectiles(dt) {
        for (var i = projectiles.length - 1; i >= 0; i--) {
          var p = projectiles[i];
          p.life -= dt;
          p.mesh.position.addScaledVector(p.vel, dt);
          p.trail -= dt;
          if (p.trail <= 0) {
            p.trail = 0.045;
            burst(p.mesh.position, p.color || 0x6be4ff, 1, 0.3, 0.3, 0.055);
          }
          var hit = false;
          if (p.hostile) {
            var pd = Math.hypot(
              p.mesh.position.x - player.pos.x,
              p.mesh.position.z - player.pos.z,
              (p.mesh.position.y - (player.pos.y + 1.3)) * 0.7
            );
            if (pd < 1.15) {
              damagePlayer(p.dmg, p.mesh.position);
              ringEffect(new THREE.Vector3(p.mesh.position.x, player.pos.y + 0.1, p.mesh.position.z), p.color, 1.7);
              burst(p.mesh.position, p.color, 18, 4, 0.7, 0.1);
              hit = true;
            }
          } else {
            for (var j = 0; j < enemies.length; j++) {
              var e = enemies[j];
              if (e.dead) continue;
              var radius = e.boss ? 2.4 : 1.0;
              var dy = p.mesh.position.y - (e.pos.y + (e.boss ? 2.4 : 1.4));
              var d = Math.hypot(p.mesh.position.x - e.pos.x, p.mesh.position.z - e.pos.z, dy * 0.6);
              if (d < radius) {
                var crit = Math.random() < 0.05 + player.agi * 0.005;
                damageEnemy(e, p.dmg * (crit ? critMultiplier('spell') : 1), crit, 'spell');
                ringEffect(new THREE.Vector3(p.mesh.position.x, e.pos.y + 0.1, p.mesh.position.z), 0x8de8ff, 1.4);
                hit = true;
                break;
              }
            }
            if (!hit && canPvp()) {
              for (var rid in remotePlayers) {
                if (!Object.prototype.hasOwnProperty.call(remotePlayers, rid)) continue;
                var rp = remotePlayers[rid]; if (!rp) continue;
                var rdy = p.mesh.position.y - (rp.group.position.y + 1.2);
                var rd = Math.hypot(p.mesh.position.x - rp.group.position.x, p.mesh.position.z - rp.group.position.z, rdy * 0.6);
                if (rd < 1.2) {
                  pvpHitRemote(rid, Math.round(p.dmg * 0.75), 'spell');
                  ringEffect(new THREE.Vector3(p.mesh.position.x, rp.group.position.y + 0.1, p.mesh.position.z), 0xff7a6a, 1.4);
                  toast('PvP: попадание!', 'red');
                  hit = true;
                  break;
                }
              }
            }
          }
          if (hit || p.life <= 0) {
            if (!hit) burst(p.mesh.position, p.color || 0x6be4ff, 6, 2, 0.4, 0.06);
            scene.remove(p.mesh);
            p.mesh.geometry.dispose(); p.mesh.material.dispose();
            projectiles.splice(i, 1);
          }
        }
      }

      function updateSpawns(dt) {
        // Далекие враги не копятся в бесконечном мире.
        for (var r = enemies.length - 1; r >= 0; r--) {
          var far = enemies[r];
          if (!far.boss && !far.dead && !far.dungeon && far.pos.distanceTo(player.pos) > 120) {
            scene.remove(far.group);
            disposeGeometries(far.group);
            enemies.splice(r, 1);
          }
        }
        spawnTimer -= dt;
        var aliveNormals = 0;
        for (var i = 0; i < enemies.length; i++) if (!enemies[i].dead && !enemies[i].boss) aliveNormals++;
        var cap = (quality === 0 ? 7 : (quality === 2 ? 15 : 11)) + Math.min(4, Math.floor(player.level / 2));
        // Мать-птица (доп. босс) появляется когда игрок рядом с ареной.
        if (state === 'playing' && !activeDungeon) {
          var birdDef = null;
          for (var bi2=0; bi2<BOSS_DEFS.length; bi2++) if (BOSS_DEFS[bi2].kind === 'birdmom') birdDef = BOSS_DEFS[bi2];
          if (birdDef && !bossDead[BOSS_DEFS.indexOf(birdDef)]) {
            var birdAlive = false;
            for (var be2=0; be2<enemies.length; be2++) if (enemies[be2].bossKind === 'birdmom' && !enemies[be2].dead) { birdAlive = true; break; }
            if (!birdAlive && Math.hypot(player.pos.x - birdDef.x, player.pos.z - birdDef.z) < (birdDef.arenaRadius || 20) + 18) {
              spawnBoss('birdmom', false);
            }
          }
        }

        if (spawnTimer <= 0 && aliveNormals < cap && state === 'playing' && !activeDungeon) {
          var missing = cap - aliveNormals;
          spawnTimer = missing > 5 ? rand(1.2, 2.2) : rand(2.0, 3.8);

          var pack = Math.min(missing, (Math.random() < 0.35 ? 2 : 1) + (player.level >= 4 && Math.random() < 0.25 ? 1 : 0));
          for (var p = 0; p < pack; p++) {
            var placed = false;
            for (var tries = 0; tries < 8 && !placed; tries++) {
              var a = rand(0, TAU);
              var radius = rand(22, 58);
              var x = player.pos.x + Math.cos(a) * radius;
              var z = player.pos.z + Math.sin(a) * radius;

              // Не спавним в деревне, в аренах боссов и в подземельных входах.
              if (Math.hypot(x - VILLAGE.x, z - VILLAGE.z) < 34) continue;
              var blocked = false;
              for (var ba = 0; ba < BOSS_DEFS.length; ba++) {
                if (Math.hypot(x - BOSS_DEFS[ba].x, z - BOSS_DEFS[ba].z) < (BOSS_DEFS[ba].arenaRadius || 18) + 8) { blocked = true; break; }
              }
              if (blocked) continue;
              for (var di = 0; di < DUNGEONS.length; di++) {
                var du = DUNGEONS[di];
                if (Math.hypot(x - du.ex, z - du.ez) < 10) { blocked = true; break; }
              }
              if (blocked) continue;

              var type = pickEnemyType(x, z);
              // Иногда создаём небольшой отряд одного биома.
              if (p > 0 && Math.random() < 0.55) type = pickEnemyType(x, z);
              var e = spawnEnemy(type, x + rand(-2.5, 2.5), z + rand(-2.5, 2.5));
              if (p === 0) burst(new THREE.Vector3(e.pos.x, groundY(e.pos.x, e.pos.z) + 1, e.pos.z), 0x9a7cff, 10, 2.6, 0.7, 0.08);
              placed = true;
            }
          }
        }
      }

      function updateVillagers(dt) {
        for (var i = 0; i < villagers.length; i++) {
          var v = villagers[i];
          v.wanderT -= dt;
          if (v.wanderT <= 0) {
            v.wanderT = rand(2.5, 7);
            var a = rand(0, TAU);
            var radius = v.role === 'merchant' ? 2 : (v.role === 'guard' ? 11 : 15);
            var ox = v.role === 'merchant' ? 3 : 0;
            var oz = v.role === 'merchant' ? 4 : 0;
            v.target.set(VILLAGE.x + ox + Math.cos(a) * radius, 0, VILLAGE.z + oz + Math.sin(a) * radius);
          }
          var to = new THREE.Vector3().subVectors(v.target, v.pos).setY(0);
          var d = to.length();
          if (d > 0.35) {
            var step = Math.min(d, dt * (v.role === 'guard' ? 1.5 : 1.05));
            to.normalize();
            v.pos.addScaledVector(to, step);
            var want = Math.atan2(to.x, to.z);
            var diff = ((want - v.group.rotation.y + Math.PI * 3) % TAU) - Math.PI;
            v.group.rotation.y += diff * (1 - Math.exp(-5 * dt));
          }
          v.group.position.set(v.pos.x, groundY(v.pos.x, v.pos.z) + Math.sin(time * 2.4 + i) * 0.035, v.pos.z);
        }
      }

      function updateAmbient(dt) {
        wind.value = time;
        updateVillagers(dt);
        updateBirds(dt);
        for (var po = 0; po < portals.length; po++) {
          var pr = portals[po];
          pr.field.material.opacity = 0.24 + Math.sin(time * 2.3 + pr.phase) * 0.09;
          pr.group.rotation.y = Math.sin(time * 0.55 + pr.phase) * 0.07;
        }
        if (Math.hypot(player.pos.x - ffCenter.x, player.pos.z - ffCenter.y) > 30) reseedFireflies();
        for (var i = 0; i < FF_COUNT; i++) {
          var k = i * 3;
          ffPos[k] = ffBase[k] + Math.sin(time * 0.7 + i) * 0.9;
          ffPos[k + 1] = ffBase[k + 1] + Math.sin(time * 1.3 + i * 0.7) * 0.45;
          ffPos[k + 2] = ffBase[k + 2] + Math.cos(time * 0.55 + i * 1.1) * 0.8;
        }
        ffGeo.attributes.position.needsUpdate = true;
        var cf = 1 + Math.sin(time * 12) * 0.08 + Math.sin(time * 27) * 0.05;
        flame1.scale.set(cf, 1 + Math.sin(time * 9) * 0.1, cf);
        flame2.scale.setScalar(1 + Math.sin(time * 15) * 0.13);
        fireLight.intensity = 3.2 + Math.sin(time * 11) * 0.5 + Math.sin(time * 23) * 0.25;
        for (var c = 0; c < crystalGroups.length; c++) {
          var cg = crystalGroups[c];
          cg.group.rotation.y += dt * 0.12;
          cg.light.intensity = 1.9 + Math.sin(time * 1.8 + cg.phase) * 0.55;
        }
        altarCrystal.rotation.y += dt * 0.5;
        altarCrystal.position.y = 2.4 + Math.sin(time * 1.5) * 0.18;
        rune.rotation.z += dt * 0.22;
        rune.material.opacity = 0.6 + Math.sin(time * 2.2) * 0.25;
        altarLight.intensity = 2.6 + Math.sin(time * 2) * 0.55;
        rune2.rotation.z -= dt * 0.12;
        rune2.material.opacity = 0.32 + Math.sin(time * 1.7) * 0.14;
        for (var as2 = 0; as2 < altarShards.length; as2++) {
          var ang3 = time * 0.35 + (as2 / altarShards.length) * TAU;
          var sh3 = altarShards[as2];
          sh3.position.set(Math.cos(ang3) * 3.1, groundY(0, -30) + 2.0 + Math.sin(time * 1.6 + as2) * 0.4, -30 + Math.sin(ang3) * 3.1);
          sh3.rotation.y += dt * 1.1;
        }
        for (var bfi = 0; bfi < brazierFlames.length; bfi++) {
          brazierFlames[bfi].scale.y = 0.85 + Math.sin(time * 10 + bfi * 2) * 0.16;
          brazierFlames[bfi].material.opacity = 0.75 + Math.sin(time * 13 + bfi) * 0.15;
        }
        if (pond.material) pond.material.emissiveIntensity = 0.5 + Math.sin(time * 0.8) * 0.12;
        sunSprite.material.opacity = 0.62 + Math.sin(time * 0.4) * 0.06;
      }

      // ------------------------------------------------------------------
      // Камера
      // ------------------------------------------------------------------
      function updateCamera(dt) {
        if (state === 'start') {
          menuYaw += dt * 0.055;
          camTarget.set(0, 2.2, -8);
          var md = 26;
          camera.position.x = lerp(camera.position.x, Math.sin(menuYaw) * md, 1 - Math.exp(-2 * dt));
          camera.position.z = lerp(camera.position.z, Math.cos(menuYaw) * md, 1 - Math.exp(-2 * dt));
          camera.position.y = lerp(camera.position.y, 10 + Math.sin(time * 0.2) * 1.5, 1 - Math.exp(-2 * dt));
          camera.lookAt(camTarget);
          return;
        }
        camTarget.set(player.pos.x, player.pos.y + 1.55, player.pos.z);
        var cp = Math.cos(cameraPitch);
        var desired = new THREE.Vector3(
          camTarget.x + Math.sin(cameraYaw) * cp * cameraDist,
          camTarget.y + Math.sin(cameraPitch) * cameraDist,
          camTarget.z + Math.cos(cameraYaw) * cp * cameraDist
        );
        desired.y = Math.max(desired.y, groundY(desired.x, desired.z) + 1.1);
        camera.position.lerp(desired, 1 - Math.exp(-9 * dt));
        if (shake > 0) {
          camera.position.x += rand(-1, 1) * shake * 0.16;
          camera.position.y += rand(-1, 1) * shake * 0.12;
          camera.position.z += rand(-1, 1) * shake * 0.16;
          shake = Math.max(0, shake - dt * 2.2);
        }
        camera.lookAt(camTarget);
        sun.target.position.copy(player.pos);
        sun.position.set(player.pos.x + 34, player.pos.y + 52, player.pos.z + 18);
      }

      // ------------------------------------------------------------------
      // UI
      // ------------------------------------------------------------------
      var toastTimers = [];
      function toast(msg, cls) {
        var el = document.createElement('div');
        el.className = 'toast ' + (cls || '');
        el.textContent = msg;
        $('toasts').appendChild(el);
        setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 3100);
      }
      function floater(text, worldPos, cls) {
        var v = worldPos.clone().project(camera);
        if (v.z > 1) return;
        var el = document.createElement('div');
        el.className = 'floater ' + (cls || 'dmg');
        el.textContent = text;
        el.style.left = ((v.x * 0.5 + 0.5) * window.innerWidth) + 'px';
        el.style.top = ((-v.y * 0.5 + 0.5) * window.innerHeight) + 'px';
        $('floaters').appendChild(el);
        setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 950);
      }
      function flashHurt() {
        var el = $('hurtFlash');
        el.style.opacity = '0.85';
        setTimeout(function () { el.style.opacity = '0'; }, 110);
      }
      function setBar(id, val, max, textId) {
        $(id).style.width = clamp(val / max * 100, 0, 100) + '%';
        if (textId) $(textId).textContent = Math.max(0, Math.ceil(val)) + ' / ' + Math.round(max);
      }
      function updateQuestUI() {
        syncLegacyQuest();
        var mq = currentMainQuest();
        var doneAllMain = mainQuestDone();
        $('questName').textContent = doneAllMain ? 'Эмберфолл спасён' : mq.name;
        $('questDesc').textContent = doneAllMain
          ? 'Главная история завершена. Можно продолжать странствие, выполнять задания и охотиться на мини-боссов.'
          : mq.desc;
        var cur = doneAllMain ? 1 : quest.mainProg;
        var max = doneAllMain ? 1 : mq.goal;
        $('questFill').style.width = clamp(cur / max * 100, 0, 100) + '%';
        $('questCount').textContent = doneAllMain ? 'Выполнено' : (cur + ' / ' + max);

        // Основная история
        var mainHtml = '';
        for (var mi = 0; mi < MAIN_QUESTS.length; mi++) {
          var m = MAIN_QUESTS[mi];
          var mDone = mi < quest.main;
          var mActive = mi === quest.main;
          var prog = mDone ? m.goal : (mActive ? quest.mainProg : 0);
          mainHtml += '<div class="journalEntry' + (mDone ? ' done' : '') + '">' +
            '<b>' + (mDone ? '✓ ' : (mActive ? '▶ ' : '• ')) + m.name + '</b> · ' + prog + '/' + m.goal +
            '<br>' + m.desc + '</div>';
        }
        var mainList = $('mainQuestList');
        if (mainList) mainList.innerHTML = mainHtml;

        // Дополнительные задания
        var sideHtml = '', nextText = '';
        for (var i = 0; i < SIDE_QUESTS.length; i++) {
          var sq = SIDE_QUESTS[i];
          if (player.level < sq.minLevel) continue;
          var count = Math.min(sq.goal, Number(player.quests[sq.id]) || 0);
          var done = count >= sq.goal;
          var rewardText = '+' + sq.reward.gold + ' зол.' + (sq.reward.xp ? ', +' + sq.reward.xp + ' XP' : '') +
            (sq.reward.potions ? ', ' + sq.reward.potions + ' зелье' : '');
          sideHtml += '<div class="journalEntry' + (done ? ' done' : '') + '"><b>' + sq.name +
            '</b> · ' + count + '/' + sq.goal + '<br>' + sq.desc + '<br><small>Награда: ' + rewardText + '</small></div>';
          if (!done && !nextText) nextText = 'Доп. задание: ' + sq.name + ' · ' + count + '/' + sq.goal;
        }
        var sideList = $('sideQuestList');
        if (sideList) sideList.innerHTML = sideHtml || '<div class="journalEntry done">Пока нет доступных заданий.</div>';
        var sideLine = $('sideQuestLine');
        if (sideLine) sideLine.textContent = nextText || 'Все дополнительные задания выполнены!';

        // Достижения
        var achHtml = '';
        var achDone = 0;
        for (var ai = 0; ai < ACHIEVEMENTS.length; ai++) {
          var a = ACHIEVEMENTS[ai];
          var unlocked = !!(player.ach && player.ach[a.id]);
          var stat = achStat(a.stat);
          if (unlocked) achDone++;
          achHtml += '<div class="journalEntry' + (unlocked ? ' done' : '') + '"><b>' + (unlocked ? '🏆 ' : '🔒 ') + a.name +
            '</b> · ' + Math.min(stat, a.goal) + '/' + a.goal + '<br>' + a.desc + '</div>';
        }
        var achList = $('achList');
        if (achList) achList.innerHTML = '<div style="font-size:12px;color:var(--muted);margin-bottom:8px">Открыто: ' + achDone + '/' + ACHIEVEMENTS.length + '</div>' + achHtml;
      }
      function refreshAbilityUI(){
        var slots = [1,2,3];
        for (var i=0;i<slots.length;i++){
          var slot = slots[i];
          var def = abilityDef(slot);
          var icon = document.getElementById('abIcon'+slot);
          var name = document.getElementById('abName'+slot);
          var box = document.getElementById('abSlot'+slot);
          if(icon) icon.textContent = def.icon;
          if(name) name.textContent = def.name;
          if(box){
            var locked = (player.level||1) < def.minLevel;
            box.style.opacity = locked ? '0.45' : '';
            box.title = locked ? (def.name + ' (откроется на ' + def.minLevel + ' ур.)') : (def.name + ' • ' + def.mp + ' маны • ' + def.cd + 'с');
          }
        }
      }
      function updateHUD() {
        checkAchievements();
        setBar('hpFill', player.hp, player.maxHp, 'hpText');
        setBar('mpFill', player.mp, player.maxMp, 'mpText');
        setBar('spFill', player.stamina, player.maxStamina, 'spText');
        setBar('xpFill', player.xp, player.xpNext);
        $('xpText').textContent = Math.floor(player.xp) + ' / ' + player.xpNext;
        $('heroLevel').textContent = player.level;
        var hc = $('heroClass'); if (hc) hc.textContent = getClassDef(player.classId || selectedClass).name;
        $('goldText').textContent = player.gold;
        var rt=$('rubyText'); if(rt) rt.textContent = player.rubies || 0;
        $('potionText').textContent = player.potions;
        refreshAbilityUI();
        $('slotPotions').textContent = player.potions;
        var pvpEl = $('pvpState');
        if (pvpEl) { pvpEl.textContent = pvpEnabled ? 'ВКЛ' : 'ВЫКЛ'; pvpEl.style.color = pvpEnabled ? '#ff8a8a' : '#9bb0bf'; }
        var vEl = $('voiceState');
        if (vEl) { vEl.textContent = voiceEnabled ? 'ВКЛ' : 'ВЫКЛ'; vEl.style.color = voiceEnabled ? '#8fe0ff' : '#9bb0bf'; }
        $('sStr').textContent = player.str;
        $('sAgi').textContent = player.agi;
        $('sInt').textContent = player.int;
        $('sPts').textContent = player.skillPoints;
        $('coords').textContent = Math.round(player.pos.x) + ', ' + Math.round(player.pos.z) + ' · ' + biomeName(biomeAt(player.pos.x, player.pos.z));

        // Панель ближайшего босса
        var nearBoss = null, nearDist = Infinity;
        for (var b = 0; b < enemies.length; b++) {
          var be = enemies[b];
          if (!be.boss || be.dead) continue;
          var bd2 = Math.hypot(be.pos.x - player.pos.x, be.pos.z - player.pos.z);
          if (bd2 < nearDist) { nearDist = bd2; nearBoss = be; }
        }
        bossRef = nearBoss;
        var showBoss = !!nearBoss && nearDist < 52;
        $('bossPanel').classList.toggle('hidden', !showBoss);
        if (showBoss) {
          var bdef = (nearBoss.bossIndex >= 0 ? BOSS_DEFS[nearBoss.bossIndex] : null);
          $('bossName').textContent = nearBoss.name + (nearBoss.phase2 ? '  ·  ФАЗА 2' : '  ·  ФАЗА 1');
          $('bossText').textContent = Math.max(0, Math.ceil(nearBoss.hp)) + ' / ' + Math.round(nearBoss.maxHp);
          $('bossFill').style.width = clamp(nearBoss.hp / nearBoss.maxHp * 100, 0, 100) + '%';
          $('bossSub').textContent = bdef ? bdef.sub : 'Подземный хранитель';
          $('bossName').style.color = nearBoss.phase2 ? '#ffb36c' : '#ffd7dd';
          $('bossFill').style.filter = nearBoss.phase2 ? 'saturate(1.4) brightness(1.1)' : '';
        }

        var cds = [
          ['attack', player.attackCd / Math.max(0.2, (currentWeapon().speed || 0.48))],
          ['spell', player.spellCd / 0.68],
          ['dodge', player.dodgeCd / 0.9],
          ['nova', (player.novaCd || 0) / Math.max(1, abilityDef(1).cd)],
          ['dash', (player.dashCd || 0) / Math.max(1, abilityDef(2).cd)],
          ['slam', (player.slamCd || 0) / Math.max(1, abilityDef(3).cd)],
          ['potion', 0]
        ];
        for (var i = 0; i < cds.length; i++) {
          var slot = document.querySelector('.slot[data-slot="' + cds[i][0] + '"] .cd');
          if (slot) slot.style.transform = 'scaleY(' + clamp(cds[i][1], 0, 1) + ')';
        }
        var it = null, bestD = 3.5;
        for (var k = 0; k < interactables.length; k++) {
          var o = interactables[k];
          if (o.kind === 'chest' && o.opened) continue;
          var dd = Math.hypot(player.pos.x - o.pos.x, player.pos.z - o.pos.z);
          if (dd < bestD) { bestD = dd; it = o; }
        }
        var nv = nearestVillager();
        var interactEl = $('interact');
        // Самоактивирующиеся подземелья: вход/выход срабатывает при приближении.
        if (!nv && it && state === 'playing' && !panelOpen && dungeonAutoCd <= 0) {
          if (it.kind === 'dungeonEnter' && !activeDungeon) {
            dungeonAutoCd = 2.5;
            enterDungeon(it.dungeon);
          } else if (it.kind === 'dungeonExit' && activeDungeon) {
            dungeonAutoCd = 2.5;
            leaveDungeon(it.dungeon);
          }
        }
        if (nv) {
          interactEl.textContent = 'E — поговорить: ' + (nv.name || 'житель');
          interactEl.classList.remove('hidden');
        } else if (it) {
          interactEl.textContent = it.kind === 'shop' ? 'E — открыть лавку'
            : (it.kind === 'tavern' ? 'E — войти в таверну'
            : (it.kind === 'dungeonEnter' ? 'E — вход в подземелье (авто)'
            : (it.kind === 'dungeonExit' ? 'E — выход из подземелья (авто)' : 'E — взаимодействовать')));
          interactEl.classList.remove('hidden');
        } else {
          interactEl.classList.add('hidden');
        }
      }
      function updateCharPanel() {
        $('cLevel').textContent = player.level;
        $('cPoints').textContent = player.skillPoints;
        $('cPoints2').textContent = player.skillPoints;
        $('cHp').textContent = Math.round(player.maxHp);
        $('cMp').textContent = Math.round(player.maxMp);
        $('cDmg').textContent = meleeDamage();
        $('cSpell').textContent = spellDamage();
        $('cStr').textContent = player.str;
        $('cAgi').textContent = player.agi;
        $('cInt').textContent = player.int;
        document.querySelectorAll('[data-skill]').forEach(function (b) {
          b.disabled = player.skillPoints <= 0;
        });
      }
      function updateInvPanel() {
        $('iPotions').textContent = player.potions;
        $('iGold').textContent = player.gold;
        var ir=$('iRubies'); if(ir) ir.textContent = player.rubies || 0;
        $('iKills').textContent = player.kills;
        $('iCrits').textContent = player.crits;
        $('iSpells').textContent = player.spells;
        $('iDeaths').textContent = player.deaths;
        $('iWeapon').textContent = meleeDamage();
        $('iWeaponName').textContent = currentWeapon().name;
        $('iArmorName').textContent = (ARMORS[gear.armor] || {}).name || '';
        $('iArmorDef').textContent = (ARMORS[gear.armor] || {}).def || 0;
      }


      // Общий рынок: ассортимент меняется каждые 5 минут.
      var MARKET_POOL = [
        { id:'m_potion3', icon:'🧪', name:'Набор зелий', desc:'3 зелья здоровья.', price:65, kind:'marketPotion', amount:3 },
        { id:'m_potion5', icon:'🧺', name:'Большой набор зелий', desc:'5 зелий здоровья.', price:100, kind:'marketPotion', amount:5 },
        { id:'m_elixir', icon:'⚗', name:'Эликсир силы', desc:'Временный бафф: урон и реген.', price:85, kind:'marketElixir' },
        { id:'m_gold', icon:'💰', name:'Кошель странника', desc:'Немного золота из общих запасов.', price:0, kind:'marketGold', amount:90, free:true },
        { id:'m_xp', icon:'✦', name:'Свиток опыта', desc:'Даёт немного опыта.', price:120, kind:'marketXp', amount:120 },
        { id:'m_repair', icon:'🛡', name:'Полевой набор', desc:'Полностью восстанавливает HP/MP/выносливость.', price:70, kind:'marketRefill' },
        { id:'m_sharpen', icon:'🗡', name:'Точильный камень', desc:'Следующая атака сильнее (+бафф урона).', price:95, kind:'marketBuff', buff:'dmg' },
        { id:'m_map', icon:'🧭', name:'Карта путника', desc:'Подсказка о целях и ближайшей арене.', price:40, kind:'marketMap' },
        { id:'m_gift', icon:'🎁', name:'Подарок мира', desc:'Бесплатный подарок: зелье + немного золота (1 раз за ротацию).', price:0, kind:'marketGift', free:true }
      ];
      function marketSlot(){ return Math.floor(Date.now() / (5*60*1000)); }
      function marketTimeLeft(){
        var ms = (5*60*1000) - (Date.now() % (5*60*1000));
        var m = Math.floor(ms/60000), sec = Math.floor((ms%60000)/1000);
        return m + ':' + String(sec).padStart(2,'0');
      }
      function marketClaimKey(id){ return marketSlot() + '_' + id; }
      function marketClaimed(id){
        return !!(player.marketClaims && player.marketClaims[marketClaimKey(id)]);
      }
      function markMarketClaimed(id){
        if (!player.marketClaims || typeof player.marketClaims !== 'object') player.marketClaims = {};
        player.marketClaims[marketClaimKey(id)] = true;
        // чистим старые ключи
        var slot = marketSlot();
        for (var k in player.marketClaims) {
          if (Object.prototype.hasOwnProperty.call(player.marketClaims,k)) {
            var n = parseInt(String(k).split('_')[0],10);
            if (isFinite(n) && n < slot - 2) delete player.marketClaims[k];
          }
        }
      }
      function getMarketStock(){
        var slot = marketSlot();
        var picks = [];
        var used = {};
        // гарантируем хотя бы 1 бесплатный и 3 покупных
        var freeIdx = slot % MARKET_POOL.length;
        for (var f=0; f<MARKET_POOL.length; f++){
          var fi = (freeIdx + f) % MARKET_POOL.length;
          if (MARKET_POOL[fi].free) { picks.push(MARKET_POOL[fi]); used[fi]=true; break; }
        }
        for (var i=0;i<MARKET_POOL.length && picks.length<4;i++){
          var idx = (slot*3 + i*2) % MARKET_POOL.length;
          var tries=0;
          while((used[idx] || MARKET_POOL[idx].free) && tries < MARKET_POOL.length){ idx=(idx+1)%MARKET_POOL.length; tries++; }
          if (used[idx]) continue;
          used[idx]=true;
          picks.push(MARKET_POOL[idx]);
        }
        // если не набралось, добираем чем есть
        for (var j=0;j<MARKET_POOL.length && picks.length<4;j++){ if(!used[j]){ used[j]=true; picks.push(MARKET_POOL[j]); } }
        return picks;
      }
      function renderSpendCards(items, grid) {
        if (!grid) return;
        var html = '';
        for (var i = 0; i < items.length; i++) {
          var sp = items[i];
          var count = Number(player.upgrades[sp.id]) || 0;
          var isUpgrade = sp.kind === 'upgrade';
          var locked = !!sp.minLevel && player.level < sp.minLevel;
          var maxed = isUpgrade && sp.id !== 'aura' && count >= sp.max;
          var stateText;
          if (locked) stateText = 'Нужен ' + sp.minLevel + ' уровень';
          else if (sp.id === 'aura' && count > 0) stateText = player.aura ? 'Включена' : 'Выключена';
          else if (isUpgrade) stateText = sp.max === 1 ? (count > 0 ? 'Открыто' : 'Не открыто') : ('Куплено ' + count + ' / ' + sp.max);
          else if (sp.id === 'respec') {
            var spent = spentSkillPoints();
            stateText = spent > 0 ? 'Вложено ' + spent + ' очков' : 'Нет вложенных очков';
          } else if (sp.id === 'teleport') stateText = activeDungeon ? 'Недоступно в подземелье' : 'Мгновенно';
          else stateText = 'Доступно';
          var cur = sp.currency === 'rubies' ? 'rubies' : 'gold';
          var canAfford = cur === 'rubies' ? ((player.rubies||0) >= (sp.price||0)) : ((player.gold||0) >= (sp.price||0));
          var btnText = locked ? ('Нужен ' + sp.minLevel + ' ур.') :
            (sp.id === 'aura' && count > 0 ? (player.aura ? 'Выключить' : 'Включить') :
              (maxed ? 'Максимум' : ('Купить ' + sp.price + (cur==='rubies'?' 💎':''))));
          var disabled = locked || maxed || (!canAfford && !(sp.id==='aura' && count>0)) ||
            (sp.id === 'respec' && spentSkillPoints() <= 0) ||
            (sp.id === 'teleport' && !!activeDungeon);
          html += '<div class="shopCard' + (sp.vip ? ' vip' : '') + (count > 0 ? ' owned' : '') + '">' +
            '<div class="top"><span class="ico">' + sp.icon + '</span><b>' + sp.name + '</b></div>' +
            '<small>' + sp.desc + '</small>' +
            '<div class="buy"><span class="price">' + (count > 0 && isUpgrade ? stateText : (sp.price + (cur==='rubies'?' 💎':' зол.'))) + '</span>' +
            '<button class="btn small" data-spend="' + sp.id + '" ' + (disabled ? 'disabled' : '') + '>' + btnText + '</button></div>' +
            '<div style="font-size:10px;color:var(--muted);margin-top:4px">' + stateText + '</div>' +
            '</div>';
        }
        grid.innerHTML = html;
      }

      function updateShopPanel() {
        var gearGrid = $('shopGrid');
        var spendGrid = $('shopSpend');
        if (!gearGrid || !spendGrid) return;
        var vipGrid = $('shopVip');
        var marketGrid = $('shopMarket');
        var tabs = document.querySelectorAll('[data-shoptab]');
        for (var t = 0; t < tabs.length; t++) {
          tabs[t].classList.toggle('selected', tabs[t].getAttribute('data-shoptab') === shopTab);
        }
        gearGrid.classList.toggle('hidden', shopTab !== 'gear');
        spendGrid.classList.toggle('hidden', shopTab !== 'spend');
        if (marketGrid) marketGrid.classList.toggle('hidden', shopTab !== 'market');
        if (vipGrid) vipGrid.classList.toggle('hidden', shopTab !== 'vip');
        $('shopHeadText').textContent = shopTab === 'gear'
          ? 'Оружие и броня · экипируется сразу после покупки'
          : (shopTab === 'vip' ? '♛ VIP-магазин · редкие награды за золото'
          : (shopTab === 'market' ? '🛒 Общий рынок · товары меняются каждые 5 минут (обновление через ' + marketTimeLeft() + ')'
          : 'Зелья, постоянные улучшения и разовые услуги'));
        $('shopHint').textContent = shopTab === 'gear'
          ? 'Меч — ближний бой, посох — заряд без маны, лук — стрельба на расстоянии.'
          : (shopTab === 'vip'
            ? 'VIP-награды покупаются один раз и сохраняются. Можно включать/выключать косметику.'
            : (shopTab === 'market'
              ? 'Общий рынок общий для всех: ассортимент обновляется по таймеру. Успей купить нужное.'
              : 'Улучшения покупаются навсегда. Часть требует уровень, не трать зря.'));

        if (shopTab === 'market') {
          var mstock = getMarketStock();
          var mhtml = '';
          for (var mi = 0; mi < mstock.length; mi++) {
            var ms = mstock[mi];
            var mprice = ms.price;
            var isFree = !!ms.free || mprice <= 0;
            var claimed = isFree && marketClaimed(ms.id);
            var canBuy = isFree ? !claimed : (player.gold >= mprice);
            var label = claimed ? 'Получено' : (isFree ? 'Получить' : ('Купить ' + mprice));
            var priceText = claimed ? 'Бесплатно · уже получено' : (isFree ? 'Бесплатно (1 раз за ротацию)' : (mprice + ' зол.'));
            mhtml += '<div class="shopCard' + (claimed ? ' owned' : '') + '">' +
              '<div class="top"><span class="ico">' + ms.icon + '</span><b>' + ms.name + '</b></div>' +
              '<small>' + ms.desc + '</small>' +
              '<div class="buy"><span class="price">' + priceText + '</span>' +
              '<button class="btn small" data-market="' + ms.id + '" ' + (canBuy ? '' : 'disabled') + '>' + label + '</button></div>' +
              '</div>';
          }
          if (marketGrid) marketGrid.innerHTML = mhtml;
        } else if (shopTab === 'gear') {
          var html = '';
          for (var i = 0; i < SHOP_ITEMS.length; i++) {
            var it = SHOP_ITEMS[i];
            var owned = !!gear.owned[it.id];
            var equipped = (it.kind === 'weapon' && gear.weapon === it.id) ||
                           (it.kind === 'armor' && gear.armor === it.id);
            var state = equipped ? 'Экипировано' :
              (owned ? 'В инвентаре' : 'Не куплено');
            var btnTxt = owned ? 'Экипировать' : ('Купить ' + it.price);
            html += '<div class="shopCard' + (owned ? ' owned' : '') + (equipped ? ' equipped' : '') + '">' +
              '<div class="top"><span class="ico">' + it.icon + '</span><b>' + it.name + '</b></div>' +
              '<small>' + it.desc + '</small>' +
              '<div class="buy"><span class="price">' + (it.kind === 'armor' ? 'Защита +' + (ARMORS[it.id] ? ARMORS[it.id].def : 0) : 'Урон ' + (WEAPONS[it.id] ? WEAPONS[it.id].dmg : 0)) + '</span>' +
              '<span class="state">' + state + '</span><button class="btn small" data-buy="' + it.id + '" ' + (owned || player.gold >= it.price ? '' : 'disabled') + '>' + btnTxt + '</button></div>' +
              '</div>';
          }
          gearGrid.innerHTML = html;
        } else if (shopTab === 'vip') {
          renderSpendCards(VIP_ITEMS, vipGrid);
        } else {
          renderSpendCards(SPEND_ITEMS, spendGrid);
        }
        $('shopGold').textContent = player.gold;
        var sr=$('shopRubies'); if(sr) sr.textContent = player.rubies || 0;
      }

      function effectivePrice(price) {
        if (shopDiscount > 0 && !(NET && NET.getUser() && gameMode === 'online')) return Math.max(1, Math.floor(price * (100 - shopDiscount) / 100));
        return price;
      }

      function buyItem(id) {
        var item = null;
        for (var i = 0; i < SHOP_ITEMS.length; i++) if (SHOP_ITEMS[i].id === id) { item = SHOP_ITEMS[i]; break; }
        if (!item) return;
        if (!gear.owned[id]) {
          var price = effectivePrice(item.price);
          if (player.gold < price) { toast('Не хватает золота', 'red'); return; }
          player.gold -= price;
          if (shopDiscount > 0 && !(NET && NET.getUser() && gameMode === 'online')) { shopDiscount = 0; toast('Скидка применена!', 'gold'); }
          gear.owned[id] = true;
          sound.open();
        }
        if (item.kind === 'weapon') gear.weapon = id; else gear.armor = id;
        syncHeroWeaponVisual();
        toast('Экипировано: ' + item.name, 'cyan');
        updateShopPanel();
        updateInvPanel();
        updateHUD();
        saveGame(true);
      }

      function findSpend(id) {
        for (var i = 0; i < ALL_SPEND_ITEMS.length; i++) if (ALL_SPEND_ITEMS[i].id === id) return ALL_SPEND_ITEMS[i];
        return null;
      }
      function spentSkillPoints() {
        return Math.max(0, player.str - 10) + Math.max(0, player.agi - 8) + Math.max(0, player.int - 10);
      }
      function applySpendLocal(item) {
        var id = item.id;
        if (id === 'potion') {
          player.potions++;
          return 'Куплено зелье исцеления';
        }
        if (id === 'heal') {
          player.hp = player.maxHp;
          player.mp = player.maxMp;
          player.stamina = player.maxStamina;
          return 'Здоровье, мана и выносливость восстановлены';
        }
        if (item.kind === 'upgrade' && id !== 'aura') {
          player.upgrades[id] = (Number(player.upgrades[id]) || 0) + 1;
          recalcStats(false);
          if (id === 'hp') player.hp = Math.min(player.maxHp, player.hp + 20);
          if (id === 'stamina' || id === 'vipElixir') player.stamina = player.maxStamina;
          if (id.indexOf('vip') === 0) return 'VIP-награда открыта: ' + item.name;
          return item.name + ' приобретено';
        }
        if (id === 'potion5') {
          player.potions += 5;
          return 'Пачка из 5 зелий добавлена';
        }
        if (id === 'vipElixir') {
          player.potions += 2;
          player.hp = player.maxHp;
          player.mp = player.maxMp;
          player.stamina = player.maxStamina;
          return 'Эликсир титана: +2 зелья, силы восстановлены';
        }
        if (id === 'aura') {
          player.upgrades.aura = 1;
          player.aura = true;
          return 'Аура пепла открыта';
        }
        if (id === 'respec') {
          var spent = spentSkillPoints();
          if (spent <= 0) return null;
          player.skillPoints += spent;
          player.str = 10; player.agi = 8; player.int = 10;
          recalcStats(false);
          return 'Навыки сброшены: +' + spent + ' очков';
        }
        if (id === 'teleport') {
          if (activeDungeon) return null;
          player.pos.set(VILLAGE.x, groundY(VILLAGE.x, VILLAGE.z), VILLAGE.z);
          player.vel.set(0, 0, 0);
          updateChunks(true);
          ringEffect(player.pos, 0x6be4ff, 4);
          return 'Портальный камень перенёс вас в деревню';
        }
        if (id === 'lucky') {
          var roll = Math.random();
          if (roll < 0.07) { player.gold += 320; return 'Джекпот! +320 золота'; }
          if (roll < 0.26) { player.gold += 120; return 'Хорошая находка: +120 золота'; }
          if (roll < 0.58) { player.gold += 45; return 'Небольшая находка: +45 золота'; }
          if (roll < 0.82) { player.potions++; return 'В сундуке зелье лечения'; }
          player.gold += 12;
          return 'Мало, но золото: +12 золота';
        }
        if (id === 'rubyChest') {
          var rg = 80 + Math.floor(Math.random()*90);
          player.gold += rg; player.goldEarned = (player.goldEarned||0) + rg;
          player.potions = (player.potions||0) + 1;
          return 'Рубиновый сундук: +' + rg + ' золота и +1 зелье';
        }
        if (id === 'rubyBoost') {
          player.hp = player.maxHp; player.mp = player.maxMp; player.stamina = player.maxStamina;
          gainXp(120);
          return 'Рубиновый заряд: ресурсы восстановлены и +120 опыта';
        }
        return null;
      }

      function buyMarket(id){
        var stock = getMarketStock();
        var item = null;
        for (var i=0;i<stock.length;i++) if (stock[i].id === id) { item = stock[i]; break; }
        if (!item) { toast('Товар уже обновился.', 'red'); updateShopPanel(); return; }
        var isFree = !!item.free || (item.price||0) <= 0;
        if (isFree && marketClaimed(item.id)) { toast('Уже получено в этой ротации.', 'red'); updateShopPanel(); return; }
        if (!isFree && (player.gold||0) < (item.price||0)) { toast('Не хватает золота.', 'red'); return; }
        if (!isFree) player.gold -= (item.price||0);
        if (item.kind === 'marketPotion') {
          player.potions = (player.potions||0) + (item.amount||1);
          toast('+' + (item.amount||1) + ' зелий', 'gold');
        } else if (item.kind === 'marketElixir') {
          player.buffs.push({ id:'elixir', name:'Эликсир силы', icon:'⚗', left: 45, color:'#ffbe6b', power:1.18 });
          player.hp = Math.min(player.maxHp, player.hp + 25);
          toast('Эликсир активирован!', 'gold');
        } else if (item.kind === 'marketGold') {
          player.gold += (item.amount||0);
          player.goldEarned = (player.goldEarned||0) + (item.amount||0);
          toast('+' + (item.amount||0) + ' золота', 'gold');
        } else if (item.kind === 'marketXp') {
          gainXp(item.amount||50);
          toast('Получен опыт: +' + (item.amount||50), 'cyan');
        } else if (item.kind === 'marketRefill') {
          player.hp = player.maxHp; player.mp = player.maxMp; player.stamina = player.maxStamina;
          toast('Снаряжение и силы восстановлены.', 'green');
        } else if (item.kind === 'marketBuff') {
          player.buffs.push({ id:'sharpen', name:'Заточка', icon:'🗡', left: 60, color:'#ffd36a', power:1.1 });
          toast('Оружие заточено (бафф урона).', 'gold');
        } else if (item.kind === 'marketMap') {
          player.mapHintUntil = Date.now() + 120000;
          toast('Карта путника активна на 2 минуты.', 'cyan');
        } else if (item.kind === 'marketGift') {
          player.potions = (player.potions||0) + 1;
          player.gold += 35;
          player.goldEarned = (player.goldEarned||0) + 35;
          toast('Подарок получен: +1 зелье, +35 золота', 'gold');
        }
        if (isFree) markMarketClaimed(item.id);
        sound.buy && sound.buy();
        updateShopPanel(); updateInvPanel(); updateHUD(); saveGame(true);
      }

      function buySpend(id) {
        var item = findSpend(id);
        if (!item) return;
        if (id === 'aura' && player.upgrades.aura > 0) {
          player.aura = !player.aura;
          toast(player.aura ? 'Аура пепла включена' : 'Аура пепла выключена', 'cyan');
          updateShopPanel();
          saveGame(true);
          return;
        }
        var count = Number(player.upgrades[id]) || 0;
        var limited = item.kind === 'upgrade' && id !== 'aura';
        if (limited && count >= item.max) { toast('Лимит покупок исчерпан', 'red'); return; }
        if (item.minLevel && player.level < item.minLevel) {
          toast('Нужен ' + item.minLevel + ' уровень', 'red'); return;
        }
        if (id === 'respec' && spentSkillPoints() <= 0) { toast('Нет вложенных очков навыков', 'red'); return; }
        if (id === 'teleport' && activeDungeon) { toast('Нельзя использовать в подземелье', 'red'); return; }
        if (id === 'heal' && player.hp >= player.maxHp && player.mp >= player.maxMp && player.stamina >= player.maxStamina) {
          toast('Силы уже полны', 'cyan');
          return;
        }
        var useRubies = item.currency === 'rubies';
        var onlinePurchase = !useRubies && !!(NET && NET.getUser() && gameMode === 'online' && NET.isConnected());
        var price = useRubies ? (item.price||0) : (onlinePurchase ? item.price : effectivePrice(item.price));
        if (useRubies) {
          if ((player.rubies||0) < price) { toast('Не хватает рубинов 💎', 'red'); return; }
        } else {
          if (player.gold < price) { toast('Не хватает золота', 'red'); return; }
        }

        if (onlinePurchase) {
          setCloudStatus('☁ Покупка на сервере…');
          NET.saveCloud(buildSaveData()).then(function () {
            return NET.purchase(id);
          }).then(function (res) {
            var s = res.save || {};
            player.gold = Number(res.gold != null ? res.gold : s.gold) || 0;
            player.potions = Number(s.potions != null ? s.potions : player.potions) || 0;
            for (var ui = 0; ui < UPGRADE_KEYS.length; ui++) {
              var uk = UPGRADE_KEYS[ui];
              if (s.upgrades && s.upgrades[uk] != null) player.upgrades[uk] = Number(s.upgrades[uk]) || 0;
            }
            ensureUpgrades();
            player.aura = !!s.aura;
            if (id === 'respec') {
              player.str = Number(s.str) || 10;
              player.agi = Number(s.agi) || 8;
              player.int = Number(s.int) || 10;
              player.skillPoints = Number(s.skillPoints) || 0;
            }
            recalcStats(false);
            if (id === 'heal' || id === 'vipElixir') {
              player.hp = player.maxHp; player.mp = player.maxMp; player.stamina = player.maxStamina;
            } else {
              player.hp = Math.min(Number(s.hp) || player.hp, player.maxHp);
              player.mp = Math.min(Number(s.mp) || player.mp, player.maxMp);
            }
            if (id === 'hp') player.hp = Math.min(player.maxHp, player.hp + 20);
            if (id === 'stamina') player.stamina = player.maxStamina;
            if (id === 'teleport') {
              var tx = Number(s.x) || VILLAGE.x, tz = Number(s.z) || VILLAGE.z;
              player.pos.set(tx, groundY(tx, tz), tz);
              player.vel.set(0, 0, 0);
              updateChunks(true);
              ringEffect(player.pos, 0x6be4ff, 4);
            }
            toast((res.reward && res.reward.text) ? res.reward.text : 'Покупка совершена', 'gold');
            setCloudStatus('☁ Синхронизировано');
            updateShopPanel(); updateInvPanel(); updateHUD();
            saveGame(true);
          }).catch(function (err) {
            toast('Покупка не удалась: ' + (err.message || 'ошибка'), 'red');
            setCloudStatus('Покупка не удалась: ' + (err.message || 'ошибка'), true);
          });
          return;
        }

        if (useRubies) player.rubies = (player.rubies||0) - price;
        else player.gold -= price;
        var text = applySpendLocal(item);
        if (!text) {
          if (useRubies) player.rubies = (player.rubies||0) + price;
          else player.gold += price;
          toast('Нельзя применить', 'red');
          return;
        }
        if (shopDiscount > 0) { shopDiscount = 0; toast('Скидка применена!', 'gold'); }
        toast(text, 'gold');
        recalcStats(false);
        updateShopPanel(); updateInvPanel(); updateHUD();
        saveGame(true);
      }


      var mmCtx = $('minimap').getContext('2d');
      var mmTick = 0;
      function updateMinimap(dt) {
        mmTick -= dt;
        if (mmTick > 0) return;
        mmTick = quality === 0 ? 0.22 : (quality === 2 ? 0.1 : 0.14);
        var S = 320, c = S / 2, scale = 2.7;
        mmCtx.clearRect(0, 0, S, S);
        mmCtx.save();
        mmCtx.beginPath();
        mmCtx.arc(c, c, c - 4, 0, TAU);
        mmCtx.clip();

        // Биомы фоном: выборка по сетке даёт читаемую карту местности.
        var cell = 20;
        for (var gy = -8; gy <= 8; gy++) {
          for (var gx = -8; gx <= 8; gx++) {
            var wx = player.pos.x + gx * (cell / scale);
            var wz = player.pos.z + gy * (cell / scale);
            var b = biomeAt(wx, wz);
            mmCtx.fillStyle = b === 'ash' ? '#4a332b' : (b === 'forest' ? '#1f3f2a' : (b === 'frost' ? '#5f7f93' : '#2b4a33'));
            mmCtx.fillRect(c + gx * cell - cell / 2, c + gy * cell - cell / 2, cell + 1, cell + 1);
          }
        }
        var bg = mmCtx.createRadialGradient(c, c, 20, c, c, c);
        bg.addColorStop(0, 'rgba(20,35,45,0.05)');
        bg.addColorStop(1, 'rgba(5,10,14,0.55)');
        mmCtx.fillStyle = bg; mmCtx.fillRect(0, 0, S, S);

        function w2m(wx, wz) { return { x: c + (wx - player.pos.x) * scale, y: c + (wz - player.pos.z) * scale }; }
        function onMap(p) { return p.x > -12 && p.x < S + 12 && p.y > -12 && p.y < S + 12; }
        function dot(wx, wz, color, r) {
          var p = w2m(wx, wz);
          if (!onMap(p)) return;
          mmCtx.fillStyle = color;
          mmCtx.beginPath(); mmCtx.arc(p.x, p.y, r, 0, TAU); mmCtx.fill();
        }
        function ring(wx, wz, radius, color, width) {
          var p = w2m(wx, wz);
          mmCtx.strokeStyle = color; mmCtx.lineWidth = width || 1.5;
          mmCtx.beginPath(); mmCtx.arc(p.x, p.y, radius * scale, 0, TAU); mmCtx.stroke();
        }

        // Дорога к руинам.
        mmCtx.strokeStyle = 'rgba(185,160,115,.22)'; mmCtx.lineWidth = 7;
        mmCtx.beginPath();
        var p0 = w2m(0, 16), p1 = w2m(0, -30);
        mmCtx.moveTo(p0.x, p0.y); mmCtx.lineTo(p1.x, p1.y); mmCtx.stroke();

        // Деревня.
        var vp = w2m(VILLAGE.x, VILLAGE.z);
        if (onMap(vp)) {
          mmCtx.fillStyle = 'rgba(120,210,170,.18)';
          mmCtx.beginPath(); mmCtx.arc(vp.x, vp.y, 10 * scale, 0, TAU); mmCtx.fill();
          mmCtx.fillStyle = '#7ff0b8';
          mmCtx.fillRect(vp.x - 4, vp.y - 4, 8, 8);
        }

        // Подземелья.
        for (var dgi = 0; dgi < DUNGEONS.length; dgi++) {
          var du = DUNGEONS[dgi];
          var dcol = dungeonCleared[dgi] ? '#8a7a99' : '#c08aff';
          dot(du.ex, du.ez, dcol, 4.5);
          var dp = w2m(du.ex, du.ez);
          if (onMap(dp)) {
            mmCtx.strokeStyle = dcol; mmCtx.lineWidth = 1.2;
            mmCtx.beginPath(); mmCtx.arc(dp.x, dp.y, 6, 0, TAU); mmCtx.stroke();
          }
        }

        // Арены боссов.
        var bossColors = ['#a56bff', '#ff8a3c', '#ff5b70', '#9ad0ff'];
        for (var bk2 = 0; bk2 < BOSS_DEFS.length; bk2++) {
          var bd = BOSS_DEFS[bk2];
          var bp = w2m(bd.x, bd.z);
          if (!onMap(bp)) continue;
          mmCtx.strokeStyle = bossColors[bk2] + '88';
          mmCtx.lineWidth = 2;
          mmCtx.beginPath(); mmCtx.arc(bp.x, bp.y, (bd.arenaRadius || 18) * scale, 0, TAU); mmCtx.stroke();
          if (!bossDead[bk2]) dot(bd.x, bd.z, bossColors[bk2], 6);
          else {
            mmCtx.strokeStyle = 'rgba(160,160,160,.35)';
            mmCtx.beginPath(); mmCtx.arc(bp.x, bp.y, 4, 0, TAU); mmCtx.stroke();
          }
        }

        // Объекты.
        for (var j = 0; j < interactables.length; j++) {
          var it = interactables[j];
          if (it.kind === 'chest' && !it.opened) dot(it.pos.x, it.pos.z, it.vipLoot ? '#ffd76c' : '#e7c37a', it.vipLoot ? 4.8 : 3.8);
          if (it.kind === 'fire') dot(it.pos.x, it.pos.z, '#ff9a3c', 3.8);
          if (it.kind === 'shop') dot(it.pos.x, it.pos.z, '#7fd0ff', 3.5);
          if (it.kind === 'tavern') dot(it.pos.x, it.pos.z, '#ffb86b', 4.0);
          if (it.kind === 'dungeonEnter') dot(it.pos.x, it.pos.z, '#c08aff', 4.2);
        }

        // Враги.
        for (var i = 0; i < enemies.length; i++) {
          var e = enemies[i];
          if (e.dead) continue;
          var col = e.boss ? (e.bossIndex >= 0 && bossColors[e.bossIndex] ? bossColors[e.bossIndex] : '#c08aff') : '#ff7a6a';
          dot(e.pos.x, e.pos.z, col, e.boss ? 6.5 : 2.8);
        }

        // Другие игроки.
        for (var rid in remotePlayers) {
          var rp = remotePlayers[rid];
          if (!rp || !rp.target) continue;
          dot(rp.target.x, rp.target.z, '#6be4ff', 4.2);
        }

        // Игрок
        mmCtx.save();
        mmCtx.translate(c, c);
        mmCtx.rotate(-player.yaw + Math.PI);
        mmCtx.fillStyle = '#dff6ff';
        mmCtx.shadowColor = '#6be4ff'; mmCtx.shadowBlur = 12;
        mmCtx.beginPath();
        mmCtx.moveTo(0, -10); mmCtx.lineTo(7, 8); mmCtx.lineTo(0, 4); mmCtx.lineTo(-7, 8);
        mmCtx.closePath(); mmCtx.fill();
        mmCtx.restore();

        // Север
        var north = w2m(player.pos.x, player.pos.z - 42);
        mmCtx.fillStyle = 'rgba(255,255,255,.45)';
        mmCtx.font = '10px sans-serif';
        mmCtx.fillText('N', north.x - 3, north.y + 3);

        mmCtx.restore();
        mmCtx.strokeStyle = 'rgba(231,195,122,.55)'; mmCtx.lineWidth = 2;
        mmCtx.beginPath(); mmCtx.arc(c, c, c - 3, 0, TAU); mmCtx.stroke();

        var curBiome = biomeName(biomeAt(player.pos.x, player.pos.z));
        var mmTitle = $('mmTitle');
        if (mmTitle) mmTitle.textContent = 'Карта · ' + curBiome;
      }

      // ------------------------------------------------------------------
      // Сохранение
      // ------------------------------------------------------------------
      function buildSaveData() {
        ensureUpgrades();
        return {
          v: 7, classId: player.classId || 'warrior', mode: player.mode || 'normal', level: player.level, xp: player.xp, xpNext: player.xpNext,
          str: player.str, agi: player.agi, int: player.int, skillPoints: player.skillPoints,
          hp: player.hp, mp: player.mp, gold: player.gold, rubies: player.rubies || 0, potions: player.potions,
          kills: player.kills, crits: player.crits, spells: player.spells, deaths: player.deaths,
          goldEarned: player.goldEarned || 0, chestsOpened: player.chestsOpened || 0,
          bossesKilled: player.bossesKilled || 0, talks: player.talks || 0, trades: player.trades || 0,
          mainQuest: quest.main, mainProg: quest.mainProg, mainBase: quest.mainBase || 0,
          questStage: quest.stage, guardKills: quest.guardKills,
          bossKills: quest.bossKills, bossDead: bossDead,
          sideQuests: player.quests,
          ach: player.ach,
          marketClaims: player.marketClaims || {},
          x: player.pos.x, z: player.pos.z,
          chests: interactables.filter(function (o) { return o.kind === 'chest'; }).map(function (o) { return o.opened ? 1 : 0; }),
          playTime: playTime,
          gear: { owned: gear.owned, weapon: gear.weapon, armor: gear.armor },
          upgrades: (function () {
            var u = {};
            for (var i = 0; i < UPGRADE_KEYS.length; i++) u[UPGRADE_KEYS[i]] = player.upgrades[UPGRADE_KEYS[i]];
            return u;
          })(),
          aura: !!player.aura,
          dungeonCleared: dungeonCleared,
          dungeon: activeDungeon ? { index: DUNGEONS.indexOf(activeDungeon) } : null
        };
      }
      function saveGame(silent) {
        try {
          var data = buildSaveData();
          localStorage.setItem(SAVE_KEY, JSON.stringify(data));
          if (NET && NET.getUser()) {
            NET.saveCloud(data).then(function () {
              setCloudStatus('☁ Сохранено в облако · ' + new Date().toLocaleTimeString());
            }).catch(function (err) {
              setCloudStatus('Облако недоступно: ' + (err.message || 'ошибка'), true);
            });
          }
          if (!silent) toast('Игра сохранена', 'cyan');
        } catch (e) {
          if (!silent) toast('Не удалось сохранить игру', 'red');
        }
      }
      function setCloudStatus(text, error) {
        var el = $('cloudStatus');
        if (el) {
          el.textContent = text;
          el.style.color = error ? 'var(--red)' : 'var(--muted)';
        }
        var hint = $('cloudHint');
        if (hint) {
          hint.textContent = text;
          hint.style.color = error ? 'var(--red)' : 'var(--muted)';
        }
      }
      function hasSave() {
        try { return !!localStorage.getItem(SAVE_KEY); } catch (e) { return false; }
      }
      function loadGame() {
        try {
          var d = JSON.parse(localStorage.getItem(SAVE_KEY));
          if (d.v !== 1 && d.v !== 2 && d.v !== 3 && d.v !== 4 && d.v !== 5 && d.v !== 6 && d.v !== 7) throw new Error('bad save');
          player.level = Number(d.level) || 1; player.xp = d.xp || 0; player.xpNext = d.xpNext || 60;
          player.classId = CLASSES[d.classId] ? d.classId : 'warrior';
          selectedClass = player.classId;
          player.mode = (d.mode === 'hardcore' || d.mode === 'story') ? d.mode : 'normal';
          selectedMode = player.mode;
          MAIN_QUESTS = activeMainQuests();
          player.str = Number(d.str) || 10; player.agi = Number(d.agi) || 8; player.int = Number(d.int) || 10;
          player.skillPoints = d.skillPoints || 0;
          player.upgrades = defaultUpgrades();
          if (d.upgrades) {
            for (var ui = 0; ui < UPGRADE_KEYS.length; ui++) {
              var uk = UPGRADE_KEYS[ui];
              if (d.upgrades[uk] != null) player.upgrades[uk] = Number(d.upgrades[uk]) || 0;
            }
          }
          player.quests = defaultQuests();
          if (d.sideQuests) {
            for (var qi = 0; qi < SIDE_QUESTS.length; qi++) {
              var qid = SIDE_QUESTS[qi].id;
              if (d.sideQuests[qid] != null) player.quests[qid] = Number(d.sideQuests[qid]) || 0;
            }
          }
          ensureUpgrades();
          player.aura = !!d.aura;
          recalcStats(false);
          player.hp = clamp(Number(d.hp) || player.maxHp, 1, player.maxHp);
          player.mp = clamp(Number(d.mp) || 0, 0, player.maxMp);
          player.stamina = player.maxStamina;
          player.gold = Number(d.gold) || 0;
          player.rubies = Math.max(0, Math.floor(Number(d.rubies) || 0));
          player.potions = Number(d.potions) || 0;
          player.kills = d.kills || 0; player.crits = d.crits || 0;
          player.spells = d.spells || 0; player.deaths = d.deaths || 0;
          if (d.gear) {
            gear.owned = d.gear.owned || defaultGear().owned;
            gear.weapon = d.gear.weapon || 'sword';
            gear.armor = d.gear.armor || 'cloak';
          } else {
            gear.owned = defaultGear().owned; gear.weapon = 'sword'; gear.armor = 'cloak';
          }
          if (d.dungeonCleared) for (var dci = 0; dci < dungeonCleared.length; dci++) dungeonCleared[dci] = !!d.dungeonCleared[dci];
          if (d.dungeon) {
            for (var dui = 0; dui < DUNGEONS.length; dui++) {
              if (DUNGEONS[dui] === d.dungeon) {
                activeDungeon = DUNGEONS[dui];
                if (!dungeonCleared[dui]) spawnDungeonEncounter(DUNGEONS[dui]);
              }
            }
          }
          quest.stage = d.questStage || 0; quest.guardKills = d.guardKills || 0;
          quest.bossKills = d.bossKills || 0;
          for (var bi = 0; bi < bossDead.length; bi++) bossDead[bi] = d.bossDead ? !!d.bossDead[bi] : false;
          for (var dci = 0; dci < DUNGEONS.length; dci++) if (dci >= dungeonCleared.length) dungeonCleared.push(false);
          player.goldEarned = Number(d.goldEarned) || (Number(d.gold) || 0);
          player.chestsOpened = Number(d.chestsOpened) || 0;
          player.bossesKilled = Number(d.bossesKilled) || quest.bossKills || bossDead.filter(Boolean).length;
          player.talks = Number(d.talks) || 0;
          player.trades = Number(d.trades) || 0;
          player.ach = defaultAchievements();
          player.marketClaims = d.marketClaims && typeof d.marketClaims === 'object' ? d.marketClaims : {};
          if (d.ach) {
            for (var ai = 0; ai < ACHIEVEMENTS.length; ai++) {
              var aid = ACHIEVEMENTS[ai].id;
              if (d.ach[aid]) player.ach[aid] = true;
            }
          }
          // Новая основная цепочка (v6) или миграция со старых сохранений.
          if (typeof d.mainQuest === 'number') {
            quest.main = clamp(Math.floor(d.mainQuest), 0, MAIN_QUESTS.length);
            quest.mainProg = Math.max(0, Math.floor(Number(d.mainProg) || 0));
          } else {
            // Миграция v5: stage 0 -> по убийствам, stage 1 -> перед боссами, stage 2 -> финал.
            if (quest.stage >= 2) { quest.main = MAIN_QUESTS.length; quest.mainProg = 0; }
            else if (quest.stage === 1) { quest.main = 4; quest.mainProg = 0; }
            else { quest.main = (quest.guardKills >= quest.goal ? 2 : 1); quest.mainProg = Math.min(10, quest.guardKills || 0); }
          }
          normalizeMainQuest();
          // Восстанавливаем текущего босса (только одного).
          for (var er = enemies.length - 1; er >= 0; er--) {
            if (enemies[er].boss) {
              scene.remove(enemies[er].group);
              disposeGeometries(enemies[er].group);
              enemies.splice(er, 1);
            }
          }
          if (quest.main === 4 && !bossDead[0]) spawnBoss('shade', true);
          if (quest.main === 5 && !bossDead[1]) spawnBoss('ember', true);
          if (quest.main === 6 && !bossDead[2]) spawnBoss('warden', true);
          checkAchievements();
          player.pos.set(d.x, groundY(d.x, d.z), d.z);
          playTime = d.playTime || 0;
          if (d.chests) {
            var chests = interactables.filter(function (o) { return o.kind === 'chest'; });
            for (var i = 0; i < chests.length; i++) {
              chests[i].opened = !!d.chests[i];
              chests[i].lid.rotation.x = chests[i].opened ? -1.9 : 0;
            }
          }
          rebuildHeroModel();
          updateHUD();
          updateQuestUI();
          return true;
        } catch (e) {
          toast('Сохранение повреждено', 'red');
          return false;
        }
      }
      function newGame() {
        var cd = getClassDef(selectedClass);
        player.classId = selectedClass;
        player.level = 1; player.xp = 0; player.xpNext = 60;
        player.str = cd.str; player.agi = cd.agi; player.int = cd.int; player.skillPoints = 0;
        player.upgrades = defaultUpgrades();
        player.quests = defaultQuests();
        player.ach = defaultAchievements();
        player.marketClaims = {};
        player.aura = false;
        recalcStats(true);
        player.gold = 25; player.rubies = 5; player.potions = 3;
        player.mode = selectedMode || player.mode || 'normal';
        MAIN_QUESTS = activeMainQuests();
        gear.owned = defaultGear().owned;
        gear.owned[cd.weapon] = true; gear.owned[cd.armor] = true;
        gear.weapon = cd.weapon; gear.armor = cd.armor;
        player.kills = 0; player.crits = 0; player.spells = 0; player.deaths = 0;
        player.goldEarned = 0; player.chestsOpened = 0; player.bossesKilled = 0; player.talks = 0; player.trades = 0;
        player.novaCd = 0; player.dashCd = 0; player.slamCd = 0;
        player.pos.set(0, groundY(0, 12), 12);
        player.vel.set(0, 0, 0);
        quest.main = 0; quest.mainProg = 0; quest.mainBase = mainQuestBaseline(MAIN_QUESTS[0]);
        quest.stage = 0; quest.guardKills = 0; quest.bossKills = 0;
        for (var bk = 0; bk < bossDead.length; bk++) bossDead[bk] = false;
        for (var dci = 0; dci < dungeonCleared.length; dci++) dungeonCleared[dci] = false;
        activeDungeon = null;
        playTime = 0;
        shopDiscount = 0;
        talkedSet = {};
        player.tradesCooldown = 0;
        updateHUD();
        updateQuestUI();
        for (var i = enemies.length - 1; i >= 0; i--) {
          scene.remove(enemies[i].group);
          disposeGeometries(enemies[i].group);
        }
        enemies.length = 0;
        bossRef = null;
        for (var c = 0; c < interactables.length; c++) {
          if (interactables[c].kind === 'chest') {
            interactables[c].opened = false;
            interactables[c].lid.rotation.x = 0;
          }
        }
        try { localStorage.removeItem(SAVE_KEY); } catch (e) {}
        cameraYaw = 0; cameraPitch = 0.36;
        for (var s = 0; s < 7; s++) {
          var a = rand(0, TAU), r = rand(16, 34);
          var sx = Math.cos(a) * r, sz = -8 + Math.sin(a) * r;
          spawnEnemy(pickEnemyType(sx, sz), sx, sz);
        }
        rebuildHeroModel();
        updateQuestUI();
        updateHUD();
      }

      // ------------------------------------------------------------------
      // Аккаунт, облако и онлайн-игроки
      // ------------------------------------------------------------------
      var authMode = 'login';

      function updateOnlineUI() {
        var connected = !!(NET && NET.isConnected() && gameMode === 'online');
        var count = connected ? Object.keys(remotePlayers).length + 1 : 0;
        var serverCount = NET ? Math.max(count, NET.onlineCount() || 0) : 0;
        var line = $('onlineLine');
        if (line) line.classList.toggle('hidden', !connected);
        var oc = $('onlineCount');
        if (oc) oc.textContent = count;
        var ao = $('accountOnline');
        if (ao) ao.textContent = serverCount;
        var chat = $('chatBox');
        if (chat) chat.classList.toggle('hidden', !connected);
        if (!connected) chatOpen = false;
        var co = $('chatOnline');
        if (co) co.textContent = count + ' онлайн';
        if (netUser) refreshAccountMeta();
      }

      function refreshAccountMeta() {
        if (!netUser) return;
        var st = netUser.stats || {};
        var name = $('accountName');
        if (name) name.textContent = netUser.displayName || netUser.username || 'Странник';
        var heroName = $('heroName');
        if (heroName) heroName.textContent = netUser.displayName || netUser.username || 'Странник';
        var meta = $('accountMeta');
        if (meta) meta.textContent = 'Уровень ' + (st.level || 1) + ' · ' + (st.gold || 0) + ' золота';
        var online = $('accountOnline');
        if (online) online.textContent = NET ? Math.max(NET.onlineCount() || 0, Object.keys(remotePlayers).length + 1) : 0;
        var hint = $('cloudHint');
        if (hint && netUser.saveUpdatedAt) {
          hint.textContent = 'Облачное сохранение: ' + new Date(netUser.saveUpdatedAt).toLocaleString();
          hint.style.color = 'var(--muted)';
        }
      }

      function refreshAccountUI() {
        var logged = !!(NET && NET.getUser());
        var out = $('accountLoggedOut');
        var inn = $('accountLoggedIn');
        if (out) out.classList.toggle('hidden', logged);
        if (inn) inn.classList.toggle('hidden', !logged);
        if (logged) {
          netUser = NET.getUser();
          refreshAccountMeta();
        } else {
          netUser = null;
          var heroName = $('heroName');
          if (heroName) heroName.textContent = 'Странник';
        }
        var btn = $('btnStart');
        if (btn) {
          btn.textContent = (gameMode === 'online' && NET && NET.available() && !logged)
            ? 'Войти в мир' : 'Начать приключение';
        }
        var cloudBtn = $('btnCloudSave');
        if (cloudBtn) cloudBtn.classList.toggle('hidden', !logged);
        updateOnlineUI();
      }

      function setAuthTab(mode) {
        authMode = mode === 'register' ? 'register' : 'login';
        var loginTab = $('authTabLogin'), regTab = $('authTabRegister');
        if (loginTab) loginTab.classList.toggle('selected', authMode === 'login');
        if (regTab) regTab.classList.toggle('selected', authMode === 'register');
        var nameField = $('authName');
        if (nameField) nameField.classList.toggle('hidden', authMode !== 'register');
        var submit = $('authSubmit');
        if (submit) submit.textContent = authMode === 'login' ? 'Войти' : 'Создать аккаунт';
        var pass = $('authPass');
        if (pass) pass.autocomplete = authMode === 'login' ? 'current-password' : 'new-password';
        var err = $('authError');
        if (err) err.textContent = '';
      }

      function authError(text) {
        var el = $('authError');
        if (el) el.textContent = text || '';
      }

      function doAuthSubmit() {
        if (!NET || !NET.available()) {
          authError('Онлайн доступен только при открытии сайта по http(s), а не через file://');
          return;
        }
        var username = $('authUser') ? $('authUser').value.trim() : '';
        var password = $('authPass') ? $('authPass').value : '';
        var displayName = $('authName') ? $('authName').value.trim() : '';
        if (!username || !password) {
          authError('Введите логин и пароль');
          return;
        }
        authError('');
        var submit = $('authSubmit');
        if (submit) submit.disabled = true;
        var request = authMode === 'login'
          ? NET.login(username, password)
          : NET.register(username, password, displayName);
        request.then(function (data) {
          netUser = data.user;
          setGameMode('online');
          refreshAccountUI();
          if ($('authPass')) $('authPass').value = '';
          toast('Вход выполнен: ' + (data.user.displayName || data.user.username), 'cyan');
          return NET.loadCloud().then(function (cloud) {
            if (cloud && cloud.save) {
              var hint = $('cloudHint');
              if (hint) {
                hint.textContent = 'Облачное сохранение от ' + new Date(cloud.updatedAt).toLocaleString() +
                  '. Нажмите «Загрузить облако», чтобы продолжить.';
                hint.style.color = 'var(--cyan)';
              }
            }
          }).catch(function () { /* облако может быть пустым */ });
        }).catch(function (err) {
          authError(err.message || 'Не удалось войти');
        }).then(function () {
          if (submit) submit.disabled = false;
        });
      }

      function doLogout() {
        if (!NET) return;
        NET.logout().then(function () {
          netUser = null;
          clearRemotePlayers();
          refreshAccountUI();
          toast('Вы вышли из аккаунта', 'cyan');
        }).catch(function () {
          netUser = null;
          clearRemotePlayers();
          refreshAccountUI();
        });
      }

      function loadCloudIntoGame(startAfter) {
        if (!NET || !NET.getUser()) {
          toast('Сначала войдите в аккаунт', 'red');
          return;
        }
        setCloudStatus('☁ Загрузка облака…');
        NET.loadCloud().then(function (res) {
          if (!res || !res.save) {
            toast('Облачное сохранение не найдено', 'red');
            setCloudStatus('Облачное сохранение не найдено', true);
            return;
          }
          try { localStorage.setItem(SAVE_KEY, JSON.stringify(res.save)); } catch (e) { /* ignore */ }
          $('btnContinue').classList.remove('hidden');
          if (loadGame()) {
            toast('Облачное сохранение загружено', 'cyan');
            setCloudStatus('☁ Загружено · ' + new Date(res.updatedAt || Date.now()).toLocaleString());
            if (startAfter) startPlay();
          }
        }).catch(function (err) {
          toast('Не удалось загрузить облако: ' + (err.message || 'ошибка'), 'red');
          setCloudStatus('Ошибка загрузки облака', true);
        });
      }

      function appendChat(name, text, system, color) {
        var log = $('chatLog');
        if (!log) return;
        var line = document.createElement('div');
        line.className = 'chatLine' + (system ? ' system' : '');
        if (system) {
          line.textContent = text;
        } else {
          var b = document.createElement('b');
          b.textContent = name + ': ';
          if (color) b.style.color = color;
          line.appendChild(b);
          line.appendChild(document.createTextNode(text));
        }
        log.appendChild(line);
        while (log.children.length > 70) log.removeChild(log.firstChild);
        log.scrollTop = log.scrollHeight;
        var chat = $('chatBox');
        if (chat && NET && NET.isConnected()) chat.classList.remove('hidden');
      }

      function openChat() {
        if (panelOpen) closePanel();
        chatOpen = true;
        $('chatBox').classList.remove('hidden');
        releaseMouse();
        var input = $('chatInput');
        if (input) {
          input.focus();
          input.select();
        }
        if (!NET || !NET.isConnected()) {
          appendChat('Система', 'Оффлайн-чат: доступны команды /help, /pvp, /pos, /time. Для общения нужен онлайн.', true);
        }
      }

      function closeChat() {
        chatOpen = false;
        var input = $('chatInput');
        if (input && document.activeElement === input) input.blur();
        focusCanvas();
        lockMouse();
      }

      function handleChatCommand(text) {
        var parts = text.trim().split(/\s+/);
        var cmd = (parts[0] || '').toLowerCase();
        if (cmd === '/help') {
          appendChat('Система', 'Команды: /help /pvp /pos /time /online /clan create <имя> /clan join <имя> /clan leave /clan info /who /voice', true);
          appendChat('Система', 'Админ: /ban <логин> [причина] /unban <логин> /kick <логин> /makeadmin <логин>', true);
          return true;
        }
        if (cmd === '/voice') { toggleVoice(); return true; }
        if (cmd === '/pvp') {
          pvpEnabled = !pvpEnabled;
          updateHUD();
          appendChat('Система', 'PvP ' + (pvpEnabled ? 'включено' : 'выключено') + '.', true);
          return true;
        }
        if (cmd === '/pos') {
          appendChat('Система', 'Позиция: ' + Math.round(player.pos.x) + ', ' + Math.round(player.pos.z), true);
          return true;
        }
        if (cmd === '/time') {
          var m = Math.floor(playTime / 60), sec = Math.floor(playTime % 60);
          appendChat('Система', 'Время в игре: ' + m + ':' + (sec < 10 ? '0' : '') + sec, true);
          return true;
        }
        if (cmd === '/online') {
          var c = (NET && NET.onlineCount) ? NET.onlineCount() : 0;
          appendChat('Система', 'Онлайн: ' + c, true);
          return true;
        }
        if (cmd === '/who') {
          var names = [];
          if (NET && NET.players) {
            var ps = NET.players();
            for (var id in ps) { if (Object.prototype.hasOwnProperty.call(ps, id)) names.push(ps[id].name || 'Игрок'); }
          }
          appendChat('Система', 'Рядом в мире: ' + (names.length ? names.join(', ') : 'только вы'), true);
          return true;
        }
        if (cmd === '/clan') {
          var sub = (parts[1] || '').toLowerCase();
          var arg = parts.slice(2).join(' ').trim();
          if (sub === 'create' || sub === 'join') {
            if (!NET || !NET.isConnected()) { appendChat('Система', 'Нужен онлайн для кланов.', true); return true; }
            if (!arg) { appendChat('Система', 'Укажите название: /clan ' + sub + ' <имя>', true); return true; }
            NET.sendClan(sub, arg);
            return true;
          }
          if (sub === 'leave') {
            if (!NET || !NET.isConnected()) { appendChat('Система', 'Нужен онлайн для кланов.', true); return true; }
            NET.sendClan('leave', '');
            return true;
          }
          if (sub === 'info') {
            if (!NET || !NET.isConnected()) { appendChat('Система', 'Нужен онлайн для кланов.', true); return true; }
            NET.sendClan('info', '');
            return true;
          }
          appendChat('Система', 'Использование: /clan create|join|leave|info', true);
          return true;
        }
        return false;
      }

      function sendChatFromInput() {
        var input = $('chatInput');
        if (!input) return;
        var text = input.value.trim();
        if (!text) { closeChat(); return; }
        if (text.charAt(0) === '/') {
          handleChatCommand(text);
          input.value = '';
          closeChat();
          return;
        }
        if (!NET || !NET.isConnected()) { toast('Нет соединения с миром', 'red'); return; }
        NET.sendChat(text);
        input.value = '';
        closeChat();
      }

      function connectOnline() {
        if (!NET || !NET.available() || !NET.getUser()) return false;
        return NET.connect();
      }

      function disconnectOnline() {
        stopVoice(true);
        if (NET) NET.disconnect();
        clearRemotePlayers();
        updateOnlineUI();
      }

      function closeVoicePeer(id) {
        var p = voicePeers[id]; if (!p) return;
        try { p.pc.close(); } catch (e) {}
        if (p.el) { try { p.el.pause(); p.el.srcObject = null; p.el.remove(); } catch (e) {} }
        delete voicePeers[id];
      }
      function ensureVoicePeer(id) {
        if (voicePeers[id]) return voicePeers[id];
        var pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
        var entry = { pc: pc, el: null, makingOffer: false };
        voicePeers[id] = entry;
        pc.onicecandidate = function (e) { if (e.candidate && NET) NET.sendVoice('ice', id, e.candidate.toJSON ? e.candidate.toJSON() : e.candidate); };
        pc.ontrack = function (e) {
          var el = entry.el || document.createElement('audio');
          el.autoplay = true; el.playsInline = true; el.srcObject = e.streams[0];
          entry.el = el; el.style.display = 'none'; document.body.appendChild(el);
          var p = el.play(); if (p && p.catch) p.catch(function () {});
        };
        pc.onconnectionstatechange = function () { if (pc.connectionState === 'failed' || pc.connectionState === 'closed' || pc.connectionState === 'disconnected') { /* keep for retry */ } };
        if (localVoiceStream) {
          localVoiceStream.getTracks().forEach(function (tr) { pc.addTrack(tr, localVoiceStream); });
        }
        return entry;
      }
      async function makeVoiceOffer(id) {
        if (!voiceEnabled || !NET || !NET.isConnected()) return;
        var p = ensureVoicePeer(id);
        try {
          p.makingOffer = true;
          var offer = await p.pc.createOffer();
          await p.pc.setLocalDescription(offer);
          NET.sendVoice('offer', id, { type: p.pc.localDescription.type, sdp: p.pc.localDescription.sdp });
        } catch (e) { /* ignore */ } finally { p.makingOffer = false; }
      }
      async function startVoice() {
        if (!NET || !NET.isConnected()) { toast('Голосовой чат только в онлайне', 'red'); return; }
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { toast('Микрофон не поддерживается', 'red'); return; }
        try {
          localVoiceStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
          voiceEnabled = true;
          toast('Голосовой чат включён (V — выкл)', 'cyan');
          appendChat('Система', 'Голосовой чат включён. Другие игроки услышат вас в онлайне.', true);
          var ps = NET.players ? NET.players() : {};
          for (var id in ps) { if (Object.prototype.hasOwnProperty.call(ps, id)) makeVoiceOffer(id); }
          updateHUD();
        } catch (e) {
          toast('Не удалось включить микрофон', 'red');
        }
      }
      function stopVoice(quiet) {
        if (!voiceEnabled && !localVoiceStream) return;
        voiceEnabled = false;
        if (localVoiceStream) { localVoiceStream.getTracks().forEach(function (t) { t.stop(); }); localVoiceStream = null; }
        for (var id in voicePeers) closeVoicePeer(id);
        if (!quiet) {
          toast('Голосовой чат выключен', 'cyan');
          appendChat('Система', 'Голосовой чат выключен.', true);
        }
        updateHUD();
      }
      function toggleVoice() { if (voiceEnabled) stopVoice(); else startVoice(); }

      function initNetwork() {
        if (!NET) return;
        NET.on('auth', function (user) {
          netUser = user;
          refreshAccountUI();
        });
        NET.on('status', function (st) {
          if (st.connected) {
            setCloudStatus('☁ Онлайн: соединение установлено');
            refreshAccountMeta();
          } else if (st.reason === 'lost') {
            toast('Соединение с миром потеряно. Переподключение…', 'red');
          } else if (st.reason === 'replaced') {
            clearRemotePlayers();
            toast('Аккаунт открыт в другом окне — онлайн в этой вкладке остановлен', 'red');
          } else if (st.reason === 'auth') {
            clearRemotePlayers();
            refreshAccountUI();
          }
          updateOnlineUI();
        });
        NET.on('welcome', function (msg) {
          clearRemotePlayers();
          var players = Array.isArray(msg.players) ? msg.players : [];
          for (var i = 0; i < players.length; i++) upsertRemote(players[i]);
          updateOnlineUI();
          appendChat('', 'Вы вошли в мир. Игроков онлайн: ' + (msg.onlineCount || 1), true);
        });
        NET.on('join', function (msg) {
          if (msg.player) {
            upsertRemote(msg.player);
            appendChat('', (msg.player.name || 'Игрок') + ' присоединился к миру', true);
            if (voiceEnabled && msg.player.id) makeVoiceOffer(msg.player.id);
          }
          updateOnlineUI();
        });
        NET.on('leave', function (msg) {
          if (msg.id) { closeVoicePeer(msg.id); removeRemote(msg.id); }
          if (msg.name) appendChat('', msg.name + ' покинул мир', true);
          updateOnlineUI();
        });
        NET.on('state', function (msg) {
          applyRemoteState(msg.id, msg.state);
        });
        NET.on('pvp', function (msg) {
          if (!pvpEnabled || state !== 'playing') return;
          var dmg = Math.max(0, Math.min(220, Number(msg.dmg) || 0));
          if (!dmg) return;
          damagePlayer(dmg, null);
          appendChat('PvP', (msg.fromName || 'Игрок') + ' попал по вам (' + (msg.kind || 'удар') + ', -' + Math.round(dmg) + ')', false, '#ff8a8a');
        });
        NET.on('chat', function (msg) {
          var name = (msg.name || 'Игрок') + (msg.clan ? ' [' + msg.clan + ']' : '');
          appendChat(name, msg.text || '', false, msg.color);
        });
        NET.on('clan', function (msg) {
          appendChat('Клан', msg.text || '', true, msg.ok ? '#8fd8a8' : '#ffb0a0');
        });
        NET.on('voice', async function (msg) {
          if (!NET || !msg || !msg.from) return;
          if (!voiceEnabled) return;
          var id = msg.from;
          var p = ensureVoicePeer(id);
          try {
            if (msg.kind === 'offer') {
              await p.pc.setRemoteDescription(new RTCSessionDescription(msg.payload));
              if (localVoiceStream) {
                var senders = p.pc.getSenders ? p.pc.getSenders() : [];
                localVoiceStream.getTracks().forEach(function (tr) {
                  var has = false;
                  for (var i = 0; i < senders.length; i++) if (senders[i].track === tr) has = true;
                  if (!has) p.pc.addTrack(tr, localVoiceStream);
                });
              }
              var answer = await p.pc.createAnswer();
              await p.pc.setLocalDescription(answer);
              NET.sendVoice('answer', id, { type: p.pc.localDescription.type, sdp: p.pc.localDescription.sdp });
            } else if (msg.kind === 'answer') {
              if (p.pc.signalingState !== 'stable') await p.pc.setRemoteDescription(new RTCSessionDescription(msg.payload));
            } else if (msg.kind === 'ice') {
              if (msg.payload) {
                try { await p.pc.addIceCandidate(new RTCIceCandidate(msg.payload)); } catch (e) {}
              }
            }
          } catch (e) { /* ignore voice errors */ }
        });
        NET.on('online', function () { updateOnlineUI(); });

        if (NET.hasToken()) {
          NET.me().catch(function () {
            netUser = null;
            refreshAccountUI();
          });
        } else {
          refreshAccountUI();
        }
      }

      // ------------------------------------------------------------------
      // Экраны и состояние
      // ------------------------------------------------------------------
      function show(id) { $(id).classList.remove('hidden'); }
      function hide(id) { $(id).classList.add('hidden'); }
      function releaseMouse() { if (document.pointerLockElement) document.exitPointerLock(); }
      function focusCanvas() {
        if (document.activeElement && document.activeElement !== canvas && document.activeElement.blur) {
          document.activeElement.blur();
        }
        try { canvas.focus({ preventScroll: true }); } catch (e) { canvas.focus(); }
      }
      function lockMouse() {
        if (state === 'playing' && !panelOpen && canvas.requestPointerLock) {
          try {
            var req = canvas.requestPointerLock();
            if (req && typeof req.catch === 'function') req.catch(function () {});
          } catch (e) {}
        }
      }
      function startPlay() {
        hide('startScreen'); hide('pauseScreen'); hide('deathScreen'); hide('winScreen');
        show('hud'); show('crosshair');
        state = 'playing';
        audioInit();
        focusCanvas();
        lockMouse();
        if (gameMode === 'online' && NET && NET.getUser()) connectOnline();
        else disconnectOnline();
        toast('Добро пожаловать в Эмберфолл', 'gold');
      }
      function pause() {
        if (state !== 'playing') return;
        state = 'paused';
        show('pauseScreen');
        releaseMouse();
      }
      function resume() {
        if (state !== 'paused') return;
        hide('pauseScreen');
        state = 'playing';
        focusCanvas();
        lockMouse();
      }
      function die() {
        state = 'dead';
        releaseMouse();
        $('dLevel').textContent = player.level;
        $('dKills').textContent = player.kills;
        $('dGold').textContent = player.gold;
        show('deathScreen');
      }
      function respawn() {
        hide('deathScreen');
        player.hp = player.maxHp; player.mp = player.maxMp; player.stamina = player.maxStamina;
        player.pos.set(0, groundY(0, 12), 12);
        player.vel.set(0, 0, 0);
        player.invuln = 1.5;
        for (var i = enemies.length - 1; i >= 0; i--) {
          if (!enemies[i].boss && enemies[i].pos.distanceTo(player.pos) < 12) {
            scene.remove(enemies[i].group);
            disposeGeometries(enemies[i].group);
            enemies.splice(i, 1);
          }
        }
        state = 'playing';
        show('crosshair');
        focusCanvas();
        lockMouse();
        saveGame(true);
      }
      function showWin() {
        state = 'won';
        releaseMouse();
        $('wLevel').textContent = player.level;
        $('wKills').textContent = player.kills;
        var m = Math.floor(playTime / 60), sec = Math.floor(playTime % 60);
        $('wTime').textContent = m + ':' + (sec < 10 ? '0' : '') + sec;
        show('winScreen');
        saveGame(true);
      }
      function openPanel(name) {
        if (state !== 'playing') return;
        if (panelOpen) closePanel();
        panelOpen = name;
        show(name);
        releaseMouse();
        if (name === 'charPanel') updateCharPanel();
        if (name === 'invPanel') updateInvPanel();
        if (name === 'shopPanel') updateShopPanel();
      }
      function closePanel() {
        if (!panelOpen) return;
        hide(panelOpen);
        panelOpen = null;
        focusCanvas();
        lockMouse();
      }

      function toMenu() {
        hide('pauseScreen'); hide('deathScreen'); hide('winScreen'); hide('hud'); hide('crosshair');
        closePanel();
        state = 'start';
        disconnectOnline();
        refreshAccountUI();
        $('btnContinue').classList.toggle('hidden', !hasSave());
        show('startScreen');
        releaseMouse();
      }

      // ------------------------------------------------------------------
      // Ввод
      // ------------------------------------------------------------------
      window.addEventListener('keydown', function (e) {
        var tag = (e.target && e.target.tagName) || '';
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
          if (e.code === 'Escape') {
            if (e.target === $('chatInput')) closeChat();
            e.target.blur();
          }
          return;
        }
        if (['Tab', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].indexOf(e.code) >= 0) e.preventDefault();
        if (e.repeat) return;
        keys[e.code] = true;
        if (e.code === 'Escape') {
          if (panelOpen) { closePanel(); return; }
          if (state === 'playing') pause();
          else if (state === 'paused') resume();
          return;
        }
        if (state !== 'playing') return;
        if (e.code === 'KeyI') { panelOpen === 'invPanel' ? closePanel() : openPanel('invPanel'); return; }
        if (e.code === 'KeyC') { panelOpen === 'charPanel' ? closePanel() : openPanel('charPanel'); return; }
        if (e.code === 'Tab') { panelOpen === 'journalPanel' ? closePanel() : openPanel('journalPanel'); return; }
        if (panelOpen) return;
        if (e.code === 'KeyT' || e.code === 'Enter') { e.preventDefault(); openChat(); return; }
        if (e.code === 'KeyQ') usePotion();
        if (e.code === 'KeyE') interact();
        if (e.code === 'KeyJ') playerAttack();
        if (e.code === 'KeyK') playerSpell();
        if (e.code === 'KeyR') castNova();
        if (e.code === 'KeyF') castShadowStrike();
        if (e.code === 'Digit3') castSlam();
        if (e.code === 'KeyP') {
          pvpEnabled = !pvpEnabled;
          toast(pvpEnabled ? 'PvP включено' : 'PvP выключено', pvpEnabled ? 'red' : 'cyan');
          updateHUD();
        }
        if (e.code === 'KeyV') { toggleVoice(); return; }
        if (e.code === 'Space') {
          var f = (keys['KeyW'] ? 1 : 0) - (keys['KeyS'] ? 1 : 0);
          var s = (keys['KeyD'] ? 1 : 0) - (keys['KeyA'] ? 1 : 0);
          var d = new THREE.Vector3(-Math.sin(cameraYaw) * f + Math.cos(cameraYaw) * s, 0, -Math.cos(cameraYaw) * f - Math.sin(cameraYaw) * s);
          playerDodge(d);
        }
        if (e.code === 'Digit1') playerAttack();
        if (e.code === 'Digit2') playerSpell();
        if (e.code === 'Digit4') castNova();
      });
      window.addEventListener('keyup', function (e) { keys[e.code] = false; });
      window.addEventListener('blur', function () { keys = {}; });

      canvas.addEventListener('mousedown', function (e) {
        if (state !== 'playing' || panelOpen) return;
        // Работает и без pointer lock (например, в песочнице браузера).
        if (!document.pointerLockElement) lockMouse();
        if (e.button === 0) playerAttack();
        if (e.button === 2) playerSpell();
      });
      canvas.addEventListener('contextmenu', function (e) { e.preventDefault(); });
      document.addEventListener('mousemove', function (e) {
        if (document.pointerLockElement === canvas && state === 'playing' && !panelOpen) {
          cameraYaw -= e.movementX * 0.0024;
          cameraPitch = clamp(cameraPitch + e.movementY * 0.002, -0.15, 1.15);
        } else if (state === 'playing' && !panelOpen &&
                   ((e.buttons & 2) || ((e.buttons & 1) && !document.pointerLockElement))) {
          var sens = document.pointerLockElement ? 0.004 : 0.003;
          cameraYaw -= e.movementX * sens;
          cameraPitch = clamp(cameraPitch + e.movementY * sens * 0.75, -0.15, 1.15);
        }
      });
      canvas.addEventListener('wheel', function (e) {
        cameraDist = clamp(cameraDist + Math.sign(e.deltaY) * 1.1, 5, 17);
        e.preventDefault();
      }, { passive: false });

      window.addEventListener('resize', function () {
        var w = window.innerWidth, h = window.innerHeight;
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        applyQuality(quality, true);
      });

      // Кнопки интерфейса
      // ------------------------------------------------------------------
      // Режим игры: одиночка или онлайн (веб-сервер)
      // ------------------------------------------------------------------
      function detectGameMode() {
        if (location.protocol === 'http:' || location.protocol === 'https:') setGameMode('online');
      }
      function setGameMode(m) {
        gameMode = m;
        var badge = $('modeBadge');
        if (badge) {
          badge.textContent = 'Режим: ' + (m === 'online' ? 'Онлайн' : 'Одиночка');
          badge.classList.remove('hidden');
        }
        var bs = $('modeSolo'), bo = $('modeOnline');
        if (bs) bs.classList.toggle('selected', m === 'solo');
        if (bo) bo.classList.toggle('selected', m === 'online');
        if (window.Emberfall) window.Emberfall.gameMode = m;
        if (m === 'solo') disconnectOnline();
        refreshAccountUI();
        updateOnlineUI();
      }
      function syncClassUI() {
        document.querySelectorAll('[data-class]').forEach(function (b) {
          b.classList.toggle('selected', b.getAttribute('data-class') === selectedClass);
        });
        var d = $('classDesc');
        if (d) {
          var cd = getClassDef(selectedClass);
          d.textContent = cd.name + ': ' + cd.desc;
        }
        var hc = $('heroClass');
        if (hc) hc.textContent = getClassDef(player.classId || selectedClass).name;
      }
      document.querySelectorAll('[data-class]').forEach(function (b) {
        b.addEventListener('click', function () {
          selectedClass = b.getAttribute('data-class') || 'warrior';
          syncClassUI();
        });
      });

      function refreshModeUI() {
        document.querySelectorAll('[data-mode]').forEach(function (b) {
          b.classList.toggle('selected', b.getAttribute('data-mode') === selectedMode);
        });
        var d = $('modeDesc');
        if (d) {
          if (selectedMode === 'story') d.textContent = 'Сюжет: длинная кампания из 60+ глав с заданиями, боссами и подземельями.';
          else if (selectedMode === 'hardcore') d.textContent = 'Хардкор: 60+ глав, враги сильнее, урон выше, меньше права на ошибку.';
          else d.textContent = 'Обычный: классическое приключение (основная история).';
        }
      }
      document.querySelectorAll('[data-mode]').forEach(function (b) {
        b.addEventListener('click', function () {
          setGameModeDifficulty(b.getAttribute('data-mode') || 'normal');
          refreshModeUI();
        });
      });
      refreshModeUI();
      detectGameMode();
      $('modeSolo').addEventListener('click', function () { setGameMode('solo'); });
      $('modeOnline').addEventListener('click', function () { setGameMode('online'); });
      syncClassUI();

      // Аккаунт: вход, регистрация, выход, облачные сохранения
      $('authTabLogin').addEventListener('click', function () { setAuthTab('login'); });
      $('authTabRegister').addEventListener('click', function () { setAuthTab('register'); });
      $('authForm').addEventListener('submit', function (e) {
        e.preventDefault();
        doAuthSubmit();
      });
      $('btnLogout').addEventListener('click', doLogout);
      $('btnCloudLoad').addEventListener('click', function () { loadCloudIntoGame(state === 'start'); });
      $('btnCloudSave').addEventListener('click', function () {
        if (!NET || !NET.getUser()) return;
        saveGame(false);
      });

      // Чат
      $('chatSend').addEventListener('click', sendChatFromInput);
      $('chatInput').addEventListener('keydown', function (e) {
        if (e.code === 'Enter') {
          e.preventDefault();
          sendChatFromInput();
        } else if (e.code === 'Escape') {
          e.preventDefault();
          closeChat();
        }
      });
      $('chatClose').addEventListener('click', closeChat);

      $('btnStart').addEventListener('click', function () {
        if (gameMode === 'online' && NET && NET.available() && !NET.getUser()) {
          setGameMode('solo');
          toast('Онлайн недоступен. Для одиночной игры вход не нужен.', 'cyan');
        }
        var loading = document.getElementById('loading');
        var lt = document.getElementById('loadingText');
        var lh = document.getElementById('loadingHints');
        if (loading) { loading.classList.remove('hidden'); loading.style.display = ''; }
        if (lt) lt.textContent = 'Загружаем мир…';
        if (lh) lh.textContent = 'Подготавливаем локацию, жителей и задания.';
        requestAnimationFrame(function(){
          requestAnimationFrame(function(){
            try { newGame(); startPlay(); }
            finally { if (loading) { loading.classList.add('hidden'); loading.style.display = 'none'; } }
          });
        });
      });
      $('btnContinue').addEventListener('click', function () {
        if (hasSave()) {
          var loading = document.getElementById('loading');
          var lt = document.getElementById('loadingText');
          var lh = document.getElementById('loadingHints');
          if (loading) { loading.classList.remove('hidden'); loading.style.display = ''; }
          if (lt) lt.textContent = 'Загружаем сохранение…';
          if (lh) lh.textContent = 'Восстанавливаем мир и прогресс.';
          requestAnimationFrame(function(){
            requestAnimationFrame(function(){
              try { if (loadGame()) startPlay(); }
              finally { if (loading) { loading.classList.add('hidden'); loading.style.display = 'none'; } }
            });
          });
          return;
        }
        if (NET && NET.getUser()) loadCloudIntoGame(true);
      });
      $('btnResume').addEventListener('click', resume);
      $('btnSave').addEventListener('click', function () { saveGame(false); });
      $('btnQuality').addEventListener('click', function () {
        applyQuality((quality + 1) % 3, false);
      });
      $('btnMenu').addEventListener('click', toMenu);
      $('btnDeathMenu').addEventListener('click', toMenu);
      $('btnRespawn').addEventListener('click', respawn);
      $('btnFreeRoam').addEventListener('click', function () {
        hide('winScreen'); state = 'playing'; focusCanvas(); lockMouse();
      });
      $('btnNewGame').addEventListener('click', function () { newGame(); startPlay(); });
      $('btnUsePotion').addEventListener('click', function () { usePotion(); updateInvPanel(); });
      $('btnOpenShop').addEventListener('click', function () { openPanel('shopPanel'); });
      $('btnOpenSpend').addEventListener('click', function () {
        shopTab = 'spend';
        openPanel('shopPanel');
      });
      $('btnOpenVip').addEventListener('click', function () {
        shopTab = 'vip';
        openPanel('shopPanel');
      });
      document.querySelectorAll('[data-shoptab]').forEach(function (b) {
        b.addEventListener('click', function () {
          var tab = b.getAttribute('data-shoptab');
          shopTab = (tab === 'spend' || tab === 'vip' || tab === 'market') ? tab : 'gear';
          updateShopPanel();
        });
      });
      $('shopGrid').addEventListener('click', function (e) {
        var btn = e.target && e.target.closest ? e.target.closest('[data-buy]') : null;
        if (!btn || btn.disabled) return;
        buyItem(btn.getAttribute('data-buy'));
      });
      $('shopSpend').addEventListener('click', function (e) {
        var btn = e.target && e.target.closest ? e.target.closest('[data-spend]') : null;
        if (!btn || btn.disabled) return;
        buySpend(btn.getAttribute('data-spend'));
      });
      $('shopVip').addEventListener('click', function (e) {
        var btn = e.target && e.target.closest ? e.target.closest('[data-spend]') : null;
        if (!btn || btn.disabled) return;
        buySpend(btn.getAttribute('data-spend'));
      });
      var marketGridEl = $('shopMarket');
      if (marketGridEl) marketGridEl.addEventListener('click', function (e) {
        var btn = e.target && e.target.closest ? e.target.closest('[data-market]') : null;
        if (!btn || btn.disabled) return;
        buyMarket(btn.getAttribute('data-market'));
      });
      document.querySelectorAll('[data-close]').forEach(function (b) {
        b.addEventListener('click', closePanel);
      });
      document.querySelectorAll('[data-skill]').forEach(function (b) {
        b.addEventListener('click', function () {
          if (player.skillPoints <= 0) return;
          var k = b.getAttribute('data-skill');
          player[k]++;
          player.skillPoints--;
          recalcStats(false);
          if (k === 'str') player.hp = Math.min(player.maxHp, player.hp + 12);
          if (k === 'int') player.mp = Math.min(player.maxMp, player.mp + 8);
          updateCharPanel(); updateHUD();
          sound.level();
        });
      });

      // ------------------------------------------------------------------
      // Главный цикл
      // ------------------------------------------------------------------
      var last = performance.now();
      var uiTick = 0;
      var autosaveTick = 0;

      function tick(now) {
        requestAnimationFrame(tick);
        var dt = Math.min((now - last) / 1000, 0.05);
        last = now;
        time += dt;

        updateAmbient(dt);
        if (state === 'playing' && !panelOpen) {
          playTime += dt;
          updatePlayer(dt);
          updateEnemies(dt);
          updateProjectiles(dt);
          updateSpawns(dt);
          updateParticles(dt);
          autosaveTick += dt;
          if (autosaveTick > 30) { autosaveTick = 0; saveGame(true); }
        } else {
          updateParticles(dt);
        }
        updateCamera(dt);
        updateRemotePlayers(dt);

        if (NET && NET.isConnected() && gameMode === 'online' && (state === 'playing' || state === 'paused')) {
          netTick -= dt;
          if (netTick <= 0) {
            netTick = 0.1;
            NET.sendState({
              x: player.pos.x, y: player.pos.y, z: player.pos.z, rot: player.yaw,
              hp: player.hp, maxHp: player.maxHp, level: player.level,
              weapon: gear.weapon, armor: gear.armor, aura: player.aura,
              vip: (player.upgrades.vipWings || player.upgrades.vipCrown || player.upgrades.vipPet ||
                    player.upgrades.vipAura || player.upgrades.vipBlade) > 0,
              moving: player.vel.lengthSq() > 0.15
            });
          }
        }

        // Мир следует за игроком: небо, свет и чанки всегда вокруг него.
        updateChunks();
        skyMesh.position.copy(camera.position);
        sun.position.set(player.pos.x + 34, player.pos.y + 52, player.pos.z + 18);
        sun.target.position.set(player.pos.x, player.pos.y, player.pos.z);
        sun.target.updateMatrixWorld();
        sunSprite.position.set(player.pos.x + 170, player.pos.y + 130, player.pos.z + 90);

        uiTick -= dt;
        if (uiTick <= 0) {
          uiTick = quality === 0 ? 0.12 : 0.08;
          if (state !== 'start') {
            updateHUD();
            if (panelOpen === 'shopPanel' && shopTab === 'market') updateShopPanel();
          }
        }
        if (state !== 'start') updateMinimap(dt);

        if (quality > 0 && composer) composer.render();
        else renderer.render(scene, camera);
      }

      // Инициализация
      applyQuality(quality, true);
      ensureUpgrades();
      recalcStats(false);
      for (var si = 0; si < 7; si++) {
        var sa = rand(0, TAU), sr = rand(18, 38);
        var sx = Math.cos(sa) * sr, sz = -8 + Math.sin(sa) * sr;
        spawnEnemy(pickEnemyType(sx, sz), sx, sz);
      }
      updateQuestUI();
      updateHUD();
      setAuthTab('login');
      initNetwork();
      refreshAccountUI();
      updateOnlineUI();
      $('btnContinue').classList.toggle('hidden', !hasSave());
      hide('loading');
      show('startScreen');
      state = 'start';
      requestAnimationFrame(tick);
      // Тяжёлую подготовку мира добиваем после первого кадра, чтобы экран не замирал.
      setTimeout(function(){
        try { updateChunks(true); } catch(e) {}
        try { spawnBirds(); } catch(e) {}
      }, 0);

      window.addEventListener('beforeunload', function () {
        if (state === 'playing' || state === 'paused') saveGame(true);
        if (NET) NET.disconnect();
      });

      // Небольшой отладочный интерфейс (полезно для консоли разработчика)
      window.Emberfall = {
        player: player, quest: quest, enemies: enemies, scene: scene,
        camera: camera, renderer: renderer,
        vipVisuals: { wings: vipWings, crown: vipCrown, pet: vipPet, blade: vipBladeGlow, aura: auraGroup },
        save: function () { saveGame(false); },
        load: loadGame,
        spawnBoss: function (kind) { return spawnBoss(kind || 'warden'); },
        spawnAllBosses: spawnAllBosses,
        spawnEnemy: spawnEnemy,
        bossDead: bossDead,
        damage: damagePlayer,
        damageEnemy: damageEnemy,
        killEnemy: killEnemy,
        setYaw: function (v) { cameraYaw = v; },
        getYaw: function () { return cameraYaw; },
        chunkCount: function () { return Object.keys(chunks).length; },
        chunkAt: function (x, z) { return Math.floor(x / CHUNK) + ',' + Math.floor(z / CHUNK); },
        updateChunks: updateChunks,
        getGameMode: function () { return gameMode; },
        setGameMode: setGameMode,
        getQuality: function () { return quality; },
        setQuality: function (q) { applyQuality((q === 0 || q === 1 || q === 2) ? q : 1, false); },
        gear: gear,
        buyItem: buyItem,
        buySpend: buySpend,
        spendItems: SPEND_ITEMS,
        vipItems: VIP_ITEMS,
        sideQuests: SIDE_QUESTS,
        trackQuest: trackQuest,
        updateShopPanel: updateShopPanel,
        updateInvPanel: updateInvPanel,
        net: NET,
        remotePlayers: remotePlayers,
        refreshAccountUI: refreshAccountUI,
        updateOnlineUI: updateOnlineUI
      };

      console.log('%cЭмберфолл загружен', 'color:#e7c37a;font-size:16px');
    }
  };
})();
