/* ==========================================================================
   INK CLASH — multiplayer client
   ==========================================================================
   Talks to /api/rooms. Polling, not WebSockets: Vercel functions cannot hold
   a socket open, so the server stays the single authority and each client
   asks "what is the state now?" a few times a second. That is more than
   enough for a turn-based pen duel.

   Falls back to an offline "solo room" when the API is not reachable, so the
   lobby still explains itself instead of hanging.
   ========================================================================== */
(function (IC) {
  'use strict';

  var BASE = '/api/rooms';
  var STORAGE_KEY = 'inkclash.room.session.v1';

  /* ------------------------------- session -------------------------------- */
  function saveSession(s) {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(s)); } catch (e) { /* private mode */ }
  }
  function loadSession() {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null'); } catch (e) { return null; }
  }
  function clearSession() {
    try { localStorage.removeItem(STORAGE_KEY); } catch (e) { /* ignore */ }
  }

  /* -------------------------------- request ------------------------------- */
  function request(path, options) {
    var opts = options || {};
    return fetch(BASE + path, {
      method: opts.method || 'GET',
      headers: { 'Content-Type': 'application/json' },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      cache: 'no-store'
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) {
          var err = new Error(data.message || 'Request failed');
          err.code = data.error || 'http-' + res.status;
          err.status = res.status;
          throw err;
        }
        return data;
      });
    });
  }

  /* --------------------------------- API ---------------------------------- */
  function listRooms() {
    return request('', { method: 'GET' }).catch(function (err) {
      err.offline = true;
      throw err;
    });
  }

  function createRoom(config) {
    return request('', {
      method: 'POST',
      body: {
        name: config.name,
        password: config.password || null,
        penId: config.penId,
        arena: config.arena
      }
    }).then(function (data) {
      var session = { code: data.code, playerId: data.playerId, name: config.name };
      saveSession(session);
      return data;
    });
  }

  function joinRoom(code, config) {
    var cfg = config || {};
    var session = loadSession();
    return request('/' + encodeURIComponent(String(code).toUpperCase()), {
      method: 'POST',
      body: {
        action: 'join',
        /* Rejoin with the same id so refreshing does not burn a seat. */
        playerId: cfg.rejoin && session && session.code === String(code).toUpperCase()
          ? session.playerId
          : null,
        password: cfg.password || null,
        name: cfg.name,
        penId: cfg.penId
      }
    }).then(function (data) {
      saveSession({ code: data.room.code, playerId: data.playerId, name: cfg.name });
      return data;
    });
  }

  function getRoom(code, playerId) {
    var pid = playerId;
    if (!pid) {
      var session = loadSession();
      if (session && session.code === String(code).toUpperCase()) pid = session.playerId;
    }
    return request('/' + encodeURIComponent(String(code).toUpperCase())
      + (pid ? '?playerId=' + encodeURIComponent(pid) : ''), { method: 'GET' });
  }

  function post(code, action, extra) {
    var session = loadSession();
    var body = Object.assign({
      action: action,
      playerId: session && session.code === String(code).toUpperCase() ? session.playerId : null
    }, extra || {});
    return request('/' + encodeURIComponent(String(code).toUpperCase()), { method: 'POST', body: body });
  }

  function startMatch(code) { return post(code, 'start'); }
  function advanceTurn(code) { return post(code, 'advance'); }

  function leaveRoom(code) {
    return post(code, 'leave').catch(function () { return { ok: true }; })
      .then(function (res) { clearSession(); return res; });
  }

  /* ------------------------------- polling -------------------------------- */
  /* Keeps the endpoint warm and cheap: the room is small JSON, and each poll
     is a single round trip. Stops itself when the caller says so. */
  function poll(code, onState, onError, intervalMs) {
    var stopped = false;
    var timer = 0;
    var delay = intervalMs || 1200;

    function tick() {
      if (stopped) return;
      getRoom(code).then(function (data) {
        if (stopped) return;
        onState && onState(data);
        /* Go faster while a match is live, slower in the lobby. */
        var next = data && data.status === 'playing' ? Math.max(500, delay / 2) : delay;
        timer = window.setTimeout(tick, next);
      }).catch(function (err) {
        if (stopped) return;
        onError && onError(err);
        timer = window.setTimeout(tick, Math.max(2000, delay));
      });
    }
    tick();

    return function stop() {
      stopped = true;
      window.clearTimeout(timer);
    };
  }

  IC.net = {
    listRooms: listRooms,
    createRoom: createRoom,
    joinRoom: joinRoom,
    getRoom: getRoom,
    startMatch: startMatch,
    advanceTurn: advanceTurn,
    leaveRoom: leaveRoom,
    poll: poll,
    loadSession: loadSession,
    clearSession: clearSession
  };
})(window.IC = window.IC || {});
