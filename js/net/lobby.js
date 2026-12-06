/* ==========================================================================
   INK CLASH — lobby controller
   ==========================================================================
   Owns everything between "I picked Online rooms" and the first countdown:

     - create a room (optionally password protected) or join one by code
     - browse the public lobby (password rooms never appear there)
     - wait together in a lobby showing every seat
     - the host starts; when the server says playing, everyone launches the
       same four-team match, reading seats/pens/turn order from the server

   The server is the authority. This file never decides who may join, how many
   seats exist, or whose turn it is.
   ========================================================================== */
(function (IC) {
  'use strict';

  var $ = function (sel, root) { return (root || document).querySelector(sel); };

  var stopPolling = null;
  var session = null;          // { code, playerId, name }
  var lastState = null;
  var launched = false;

  function els() {
    return {
      error: $('#roomsError'),
      publicList: $('#publicRooms'),
      name: $('#roomName'),
      password: $('#roomPassword'),
      pen: $('#roomPen'),
      joinPen: $('#joinPen'),
      joinCode: $('#joinCode'),
      joinPassword: $('#joinPassword'),
      lobby: $('#roomLobby'),
      lobbyCode: $('#lobbyCode'),
      lobbyTitle: $('#lobbyTitle'),
      lobbySub: $('#lobbySub'),
      lobbySeats: $('#lobbySeats'),
      lobbyError: $('#lobbyError'),
      lobbyStart: $('#lobbyStartBtn'),
      lobbyHint: $('#lobbyHint')
    };
  }

  function showError(message, target) {
    var el = target || els().error;
    if (!el) return;
    if (!message) { el.hidden = true; el.textContent = ''; return; }
    el.textContent = message;
    el.hidden = false;
  }

  /* ------------------------------- public lobby --------------------------- */
  function renderPublicList(data) {
    var list = els().publicList;
    if (!list) return;
    var roomList = (data && data.rooms) || [];
    if (!roomList.length) {
      list.innerHTML = '<p class="rooms-empty">No public rooms right now. Create one — '
        + 'or join a friend\'s with their code.</p>';
      return;
    }
    list.innerHTML = roomList.map(function (room) {
      return '<div class="room-row">'
        + '<div class="room-row__main">'
        + '<span class="room-row__code">' + room.code + '</span>'
        + '<span class="room-row__meta">' + escapeHtml(room.host) + ' · ' + escapeHtml(room.arena) + '</span>'
        + '</div>'
        + '<span class="room-row__seats">' + room.players + '/' + room.maxPlayers + '</span>'
        + '<button type="button" class="btn btn-secondary btn-sm" data-action="join-public" data-code="'
        + room.code + '"' + (room.canJoin ? '' : ' disabled') + '>Join</button>'
        + '</div>';
    }).join('');
  }

  function refreshPublic() {
    var list = els().publicList;
    if (!list) return;
    list.innerHTML = '<p class="rooms-empty">Looking for rooms…</p>';
    IC.net.listRooms().then(function (data) {
      renderPublicList(data);
      showError('');
    }).catch(function (err) {
      list.innerHTML = '<p class="rooms-empty">Could not reach the room service.</p>';
      showError(err && err.offline
        ? 'No room service here. Rooms need the API (run `node server/dev-server.js`, or deploy to Vercel).'
        : (err.message || 'Could not load rooms.'));
    });
  }

  function escapeHtml(text) {
    return String(text == null ? '' : text)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /* --------------------------------- create -------------------------------- */
  function createFromForm() {
    var e = els();
    var name = (e.name && e.name.value || '').trim() || 'Host';
    var password = (e.password && e.password.value || '').trim();
    var settings = window.InkClash && window.InkClash.getSettings ? window.InkClash.getSettings() : {};
    showError('');

    IC.net.createRoom({
      name: name,
      password: password || null,
      penId: (els().pen && els().pen.value) || settings.penId || 'gel',
      arena: settings.arenaId || 'wood'
    }).then(function (data) {
      session = { code: data.code, playerId: data.playerId, name: name };
      openLobby(session.code);
    }).catch(function (err) {
      showError(err.message || 'Could not create the room.');
    });
  }

  /* ---------------------------------- join --------------------------------- */
  function joinByCode(code, password) {
    var e = els();
    var name = (e.name && e.name.value || '').trim() || 'Player';
    var settings = window.InkClash && window.InkClash.getSettings ? window.InkClash.getSettings() : {};
    showError('');

    IC.net.joinRoom(code, {
      name: name,
      password: password || null,
      penId: (els().joinPen && els().joinPen.value) || settings.penId || 'gel',
      rejoin: true
    }).then(function (data) {
      session = { code: data.room.code, playerId: data.playerId, name: name };
      openLobby(session.code);
    }).catch(function (err) {
      var map = {
        'room-not-found': 'No room with that code.',
        'bad-password': 'That room needs the right password.',
        'room-full': 'That room already has four teams.'
      };
      showError(map[err.code] || err.message || 'Could not join that room.');
    });
  }

  /* --------------------------------- lobby --------------------------------- */
  function openLobby(code) {
    var e = els();
    if (e.lobby) {
      e.lobby.hidden = false;
      e.lobby.classList.add('is-open');
    }
    if (e.lobbyCode) e.lobbyCode.textContent = code;
    showError('', e.lobbyError);
    launched = false;
    closeRoomsModal();
    startPolling(code);
  }

  function closeLobby() {
    var e = els();
    if (e.lobby) {
      e.lobby.hidden = true;
      e.lobby.classList.remove('is-open');
    }
    if (stopPolling) { stopPolling(); stopPolling = null; }
  }

  function startPolling(code) {
    if (stopPolling) stopPolling();
    stopPolling = IC.net.poll(code, function (state) {
      lastState = state;
      renderLobby(state);
      if (state.status === 'playing' && !launched) {
        launched = true;
        launchFromServer(state);
      }
    }, function (err) {
      var e = els();
      showError(err && err.status === 404
        ? 'This room has closed.'
        : 'Lost contact with the room. Retrying…', e.lobbyError);
    }, 1200);
  }

  function renderLobby(state) {
    var e = els();
    if (!e.lobbySeats) return;
    var players = state.players || [];
    var maxPlayers = (state.room && state.room.maxPlayers) || 4;
    var you = state.you;
    var seats = [];

    for (var i = 0; i < maxPlayers; i++) {
      var player = players[i];
      if (player) {
        var isYou = you && player.id === you.id;
        seats.push('<li class="room-seat' + (isYou ? ' is-you' : '') + '">'
          + '<span class="room-seat__dot" style="background:' + player.color + '"></span>'
          + '<span>' + escapeHtml(player.name) + (isYou ? ' (you)' : '') + '</span>'
          + '<span class="room-seat__tag">'
          + (player.id === state.hostId ? 'Host · ' : '')
          + escapeHtml(player.penId) + '</span></li>');
      } else {
        seats.push('<li class="room-seat is-empty">'
          + '<span class="room-seat__dot" style="background:#c3cede"></span>'
          + '<span>Open seat</span><span class="room-seat__tag">' + (i + 1) + '/' + maxPlayers
          + '</span></li>');
      }
    }
    e.lobbySeats.innerHTML = seats.join('');

    var isHost = !!(you && you.isHost);
    var enough = players.length >= 2;
    if (e.lobbyTitle) {
      e.lobbyTitle.textContent = enough ? 'Ready when you are' : 'Waiting for players';
    }
    if (e.lobbySub) {
      e.lobbySub.textContent = players.length + ' of ' + maxPlayers
        + ' teams in. Share the code ' + state.room.code + '.';
    }
    if (e.lobbyStart) e.lobbyStart.hidden = !(isHost && enough);
    if (e.lobbyHint) {
      e.lobbyHint.textContent = isHost
        ? (enough ? 'Start when everyone is in.' : 'Two teams are needed to start.')
        : 'Waiting for the host to start…';
    }
  }

  /* Launch the shared match from the server's authoritative seats. */
  function launchFromServer(state) {
    var players = state.players || [];
    var bodies = (state.world && state.world.bodies) || [];
    var order = players.map(function (p) { return p.penId; });
    var you = state.you;

    closeLobby();
    var app = window.InkClash;
    if (!app || !app.launchOnlineMatch) return;
    app.launchOnlineMatch({
      penIds: order,
      arena: state.arena || 'wood',
      /* Only the team whose turn it is may aim on this client. */
      myTeam: you ? you.team : null,
      roomCode: state.room.code,
      serverTurn: state.turn,
      bodies: bodies
    });
  }

  /* -------------------------------- actions -------------------------------- */
  function startClicked() {
    if (!session) return;
    var e = els();
    showError('', e.lobbyError);
    IC.net.startMatch(session.code).then(function (state) {
      renderLobby(state);
    }).catch(function (err) {
      showError(err.message || 'Could not start the match.', e.lobbyError);
    });
  }

  function leaveClicked() {
    if (session) IC.net.leaveRoom(session.code);
    session = null;
    lastState = null;
    closeLobby();
    if (window.InkClash && window.InkClash.quitToMenu) window.InkClash.quitToMenu();
  }

  /* ------------------------------- modal glue ------------------------------ */
  var roomsModal = null;

  function openRoomsModal() {
    if (!IC.ui || !IC.ui.openModalByName) return;
    IC.ui.openModalByName('rooms', document.activeElement);
    refreshPublic();
  }

  function closeRoomsModal() {
    if (IC.ui && IC.ui.closeModal) IC.ui.closeModal({ restore: false, silent: true });
  }

  function bind() {
    document.addEventListener('click', function (event) {
      var trigger = event.target.closest && event.target.closest('[data-action]');
      if (!trigger) return;
      var action = trigger.getAttribute('data-action');
      if (action === 'create-room') { event.preventDefault(); createFromForm(); }
      else if (action === 'join-room') {
        event.preventDefault();
        var code = (els().joinCode && els().joinCode.value || '').trim().toUpperCase();
        if (!code) { showError('Enter the room code first.'); return; }
        joinByCode(code, (els().joinPassword && els().joinPassword.value) || null);
      } else if (action === 'join-public') {
        event.preventDefault();
        joinByCode(trigger.getAttribute('data-code'), null);
      } else if (action === 'refresh-rooms') { event.preventDefault(); refreshPublic(); }
      else if (action === 'lobby-start') { event.preventDefault(); startClicked(); }
      else if (action === 'lobby-leave') { event.preventDefault(); leaveClicked(); }
    });

    var joinCode = els().joinCode;
    if (joinCode) {
      joinCode.addEventListener('input', function () {
        joinCode.value = joinCode.value.toUpperCase().replace(/[^A-Z2-9]/g, '');
      });
    }
  }

  /* Public surface used by app.js / ui.js. */
  IC.lobby = {
    init: function () { bind(); },
    open: openRoomsModal,
    close: closeRoomsModal,
    refreshPublic: refreshPublic,
    getState: function () { return { session: session, lastState: lastState }; },
    /* Test seam. */
    _setSession: function (s) { session = s; }
  };
})(window.IC = window.IC || {});
