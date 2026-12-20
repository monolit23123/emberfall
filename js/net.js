/*
 * ЭМБЕРФОЛЛ — сетевой клиент
 * ------------------------------------------------------------------
 * Регистрация, вход, облачные сохранения, покупки и WebSocket-мультиплеер.
 * Работает только на http(s). При открытии index.html двойным кликом
 * (file://) модуль сообщает, что онлайн недоступен, и игра идёт в одиночке.
 */
(function () {
  'use strict';

  var TOKEN_KEY = 'emberfall_token_v1';
  var listeners = {};
  var state = {
    token: null,
    user: null,
    socket: null,
    connected: false,
    intentional: false,
    players: {},
    onlineCount: 0,
    reconnectTimer: null,
    reconnectAttempt: 0,
    lastError: ''
  };

  function emit(type, payload) {
    var list = listeners[type];
    if (!list) return;
    for (var i = 0; i < list.length; i++) {
      try { list[i](payload); } catch (err) { console.warn('[net] listener', type, err); }
    }
  }

  function on(type, fn) {
    if (typeof fn !== 'function') return function () {};
    (listeners[type] || (listeners[type] = [])).push(fn);
    return function () {
      var list = listeners[type];
      if (!list) return;
      var i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    };
  }

  function available() {
    return location.protocol === 'http:' || location.protocol === 'https:';
  }

  function loadToken() {
    try {
      state.token = localStorage.getItem(TOKEN_KEY) || null;
    } catch (err) {
      state.token = null;
    }
    return state.token;
  }

  function setToken(token) {
    state.token = token || null;
    try {
      if (token) localStorage.setItem(TOKEN_KEY, token);
      else localStorage.removeItem(TOKEN_KEY);
    } catch (err) { /* ignore */ }
  }

  function clearUser() {
    var token = state.token;
    state.user = null;
    state.token = null;
    // Не удаляем чужой (более новый) токен, если в другой вкладке уже вошли под другим аккаунтом.
    try {
      if (token && localStorage.getItem(TOKEN_KEY) === token) localStorage.removeItem(TOKEN_KEY);
    } catch (err) { /* ignore */ }
    emit('auth', null);
  }

  function api(path, options) {
    options = options || {};
    var headers = options.headers || {};
    headers['Content-Type'] = 'application/json';
    if (state.token) headers.Authorization = 'Bearer ' + state.token;
    var opts = {
      method: options.method || 'GET',
      headers: headers,
      cache: 'no-store'
    };
    if (options.body !== undefined) opts.body = JSON.stringify(options.body);
    return fetch(path, opts).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) {
          if (res.status === 401 && state.token && path !== '/api/login' && path !== '/api/register') {
            clearUser();
          }
          var err = new Error(data.error || ('HTTP ' + res.status));
          err.status = res.status;
          err.data = data;
          throw err;
        }
        return data;
      });
    });
  }

  function register(username, password, displayName) {
    return api('/api/register', {
      method: 'POST',
      body: { username: username, password: password, displayName: displayName || '' }
    }).then(function (data) {
      setToken(data.token);
      state.user = data.user;
      emit('auth', data.user);
      return data;
    });
  }

  function login(username, password) {
    return api('/api/login', {
      method: 'POST',
      body: { username: username, password: password }
    }).then(function (data) {
      setToken(data.token);
      state.user = data.user;
      emit('auth', data.user);
      return data;
    });
  }

  function logout() {
    var request = state.token ? api('/api/logout', { method: 'POST' }).catch(function () {}) : Promise.resolve();
    return request.then(function () {
      disconnect();
      clearUser();
      return { ok: true };
    });
  }

  function me() {
    if (!state.token) return Promise.reject(new Error('Нет токена'));
    return api('/api/me').then(function (data) {
      state.user = data.user;
      state.onlineCount = data.onlineCount || 0;
      emit('auth', data.user);
      return data;
    });
  }

  function saveCloud(save) {
    return api('/api/save', { method: 'POST', body: { save: save } });
  }

  function loadCloud() {
    return api('/api/save');
  }

  function purchase(id) {
    return api('/api/purchase', { method: 'POST', body: { id: id } });
  }

  function leaderboard() {
    return api('/api/leaderboard');
  }

  function send(message) {
    if (!state.socket || state.socket.readyState !== 1) return false;
    try {
      state.socket.send(JSON.stringify(message));
      return true;
    } catch (err) {
      return false;
    }
  }

  function wsUrl() {
    var proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return proto + '//' + location.host + '/ws?token=' + encodeURIComponent(state.token || '');
  }

  function scheduleReconnect() {
    if (state.intentional || state.reconnectTimer) return;
    state.reconnectAttempt++;
    var delay = Math.min(15000, 1500 * state.reconnectAttempt);
    state.reconnectTimer = setTimeout(function () {
      state.reconnectTimer = null;
      connect();
    }, delay);
  }

  function connect() {
    if (!available()) {
      emit('status', { online: false, connected: false, reason: 'file', onlineCount: 0 });
      return false;
    }
    if (!state.token) {
      emit('status', { online: false, connected: false, reason: 'auth', onlineCount: 0 });
      return false;
    }
    if (state.socket && (state.socket.readyState === 0 || state.socket.readyState === 1)) return true;

    state.intentional = false;
    emit('status', { online: true, connected: false, reason: 'connecting', onlineCount: state.onlineCount });
    var ws;
    try {
      ws = new WebSocket(wsUrl());
    } catch (err) {
      state.lastError = err.message;
      scheduleReconnect();
      return false;
    }
    state.socket = ws;

    ws.onopen = function () {
      if (state.socket !== ws) { try { ws.close(); } catch (err) { /* ignore */ } return; }
      state.connected = true;
      state.reconnectAttempt = 0;
      emit('status', { online: true, connected: true, reason: 'open', onlineCount: state.onlineCount });
    };

    ws.onmessage = function (event) {
      if (state.socket !== ws) return;
      var msg;
      try { msg = JSON.parse(event.data); } catch (err) { return; }
      if (!msg || typeof msg !== 'object') return;

      if (msg.t === 'welcome') {
        state.players = {};
        var list = Array.isArray(msg.players) ? msg.players : [];
        for (var i = 0; i < list.length; i++) state.players[list[i].id] = list[i];
        state.onlineCount = msg.onlineCount || (Object.keys(state.players).length + 1);
        emit('welcome', msg);
        emit('online', { count: state.onlineCount, players: state.players });
      } else if (msg.t === 'join') {
        if (msg.player && msg.player.id) state.players[msg.player.id] = msg.player;
        state.onlineCount = msg.onlineCount || Object.keys(state.players).length + 1;
        emit('join', msg);
        emit('online', { count: state.onlineCount, players: state.players });
      } else if (msg.t === 'leave') {
        delete state.players[msg.id];
        state.onlineCount = msg.onlineCount || Math.max(0, Object.keys(state.players).length + 1);
        emit('leave', msg);
        emit('online', { count: state.onlineCount, players: state.players });
      } else if (msg.t === 'state') {
        var player = state.players[msg.id];
        if (player) player.state = msg.state;
        emit('state', msg);
      } else if (msg.t === 'chat') {
        emit('chat', msg);
      } else if (msg.t === 'emote') {
        emit('emote', msg);
      } else if (msg.t === 'pvp') {
        emit('pvp', msg);
      } else if (msg.t === 'clan') {
        emit('clan', msg);
      } else if (msg.t === 'voice') {
        emit('voice', msg);
      } else if (msg.t === 'pong') {
        emit('pong', msg);
      }
    };

    ws.onerror = function () {
      if (state.socket !== ws) return;
      emit('status', { online: true, connected: false, reason: 'error', onlineCount: state.onlineCount });
    };

    ws.onclose = function (event) {
      // Событие от уже заменённого соединения не должно ломать новое.
      if (state.socket && state.socket !== ws) return;
      state.connected = false;
      if (state.socket === ws) state.socket = null;
      state.players = {};
      var code = event ? event.code : 0;
      var replaced = code === 4002;
      var authFail = code === 4001 || code === 4003;
      // Аккаунт открыт в другом окне или сессия недействительна — переподключаться не нужно,
      // иначе два окна одного аккаунта будут бесконечно вытеснять друг друга.
      if (replaced || authFail) state.intentional = true;
      emit('status', {
        online: true,
        connected: false,
        reason: replaced ? 'replaced' : (state.intentional ? 'closed' : 'lost'),
        code: code,
        onlineCount: 0
      });
      if (authFail) {
        clearUser();
        return;
      }
      if (!state.intentional) scheduleReconnect();
    };

    return true;
  }

  function disconnect() {
    state.intentional = true;
    if (state.reconnectTimer) {
      clearTimeout(state.reconnectTimer);
      state.reconnectTimer = null;
    }
    state.players = {};
    state.onlineCount = 0;
    if (state.socket) {
      try { state.socket.close(1000, 'Выход'); } catch (err) { /* ignore */ }
      state.socket = null;
    }
    state.connected = false;
  }

  function sendState(snapshot) {
    if (!state.connected) return false;
    return send({
      t: 'state',
      x: snapshot.x, z: snapshot.z, y: snapshot.y, rot: snapshot.rot,
      hp: snapshot.hp, maxHp: snapshot.maxHp, level: snapshot.level,
      weapon: snapshot.weapon, armor: snapshot.armor,
      aura: snapshot.aura, moving: snapshot.moving
    });
  }

  function sendChat(text) {
    if (!state.connected) return false;
    return send({ t: 'chat', text: String(text || '').slice(0, 200) });
  }

  function sendEmote(emote) {
    return send({ t: 'emote', emote: emote });
  }

  function sendPvp(targetId, dmg, kind) {
    if (!state.connected) return false;
    return send({ t: 'pvp', target: String(targetId || ''), dmg: Math.max(0, Math.min(220, Number(dmg) || 0)), kind: String(kind || 'hit') });
  }

  function sendClan(action, name) {
    if (!state.connected) return false;
    return send({ t: 'clan', action: String(action || ''), name: String(name || '').slice(0, 24) });
  }

  function sendVoice(type, target, payload) {
    if (!state.connected) return false;
    return send({ t: 'voice', kind: String(type || ''), target: String(target || ''), payload: payload || null });
  }

  loadToken();

  window.EmberfallNet = {
    available: available,
    on: on,
    hasToken: function () { return !!state.token; },
    getUser: function () { return state.user; },
    getToken: function () { return state.token; },
    isConnected: function () { return state.connected; },
    onlineCount: function () { return state.onlineCount; },
    players: function () { return state.players; },
    register: register,
    login: login,
    logout: logout,
    me: me,
    saveCloud: saveCloud,
    loadCloud: loadCloud,
    purchase: purchase,
    leaderboard: leaderboard,
    connect: connect,
    disconnect: disconnect,
    sendState: sendState,
    sendChat: sendChat,
    sendEmote: sendEmote,
    sendPvp: sendPvp,
    sendClan: sendClan,
    sendVoice: sendVoice,
    send: send
  };
})();
