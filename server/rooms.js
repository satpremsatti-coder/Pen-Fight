/* ==========================================================================
   INK CLASH — room logic (shared by the serverless API and the tests)
   ==========================================================================
   Pure and storage-agnostic on purpose. Everything that decides who may join,
   what the lobby shows and what the world looks like is here, with no network,
   no timers and no framework. The Vercel routes only load, call and save.

   Rules encoded here:
     - at most FOUR players, one individual team each
     - a room may have a password; a password-protected room is never listed
       in the public lobby
     - a room with no password IS listed, with its join code and occupancy
   ========================================================================== */

const MAX_PLAYERS = 4;
const MIN_PLAYERS = 2;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I/O/0/1
const CODE_LENGTH = 5;
const ROOM_TTL_MS = 1000 * 60 * 60 * 6;        // a room lives for six hours
const IDLE_TTL_MS = 1000 * 60 * 30;            // or 30 minutes with nobody in it

const PEN_IDS = ['gel', 'fountain', 'pencil', 'stylus'];
const ARENA_IDS = ['wood', 'notebook'];
const TEAM_COLORS = ['#173f84', '#e8663d', '#2f8f5b', '#8b5cf6'];

/* --------------------------------- errors --------------------------------- */

class RoomError extends Error {
  constructor(code, message, status) {
    super(message);
    this.name = 'RoomError';
    this.code = code;
    this.status = status || 400;
  }
}

const fail = (code, message, status) => { throw new RoomError(code, message, status); };

/* --------------------------------- helpers -------------------------------- */

function randomCode(rng) {
  const rand = rng || Math.random;
  let out = '';
  for (let i = 0; i < CODE_LENGTH; i++) {
    out += CODE_ALPHABET[Math.floor(rand() * CODE_ALPHABET.length)];
  }
  return out;
}

function randomId(rng) {
  const rand = rng || Math.random;
  let out = '';
  for (let i = 0; i < 16; i++) out += CODE_ALPHABET[Math.floor(rand() * CODE_ALPHABET.length)];
  return out.toLowerCase();
}

function cleanName(name, fallback) {
  const text = String(name == null ? '' : name).replace(/\s+/g, ' ').trim().slice(0, 16);
  return text || fallback || 'Player';
}

function normalisePen(penId) {
  return PEN_IDS.indexOf(penId) > -1 ? penId : 'gel';
}

function normaliseArena(arenaId) {
  return ARENA_IDS.indexOf(arenaId) > -1 ? arenaId : 'wood';
}

/* Passwords are compared by equality only; we never hand them back out. */
function passwordMatches(room, password) {
  if (!room.password) return true;
  return String(room.password) === String(password == null ? '' : password);
}

/* ------------------------------- room creation ---------------------------- */

/* Creates a room with its creator already seated as team 1. */
function createRoom(input, options) {
  const opts = options || {};
  const now = opts.now || Date.now();
  const rng = opts.rng || Math.random;
  const password = input && input.password ? String(input.password).slice(0, 32) : null;

  const room = {
    code: randomCode(rng),
    password: password || null,
    hostId: null,
    createdAt: now,
    updatedAt: now,
    status: 'lobby',              // lobby | playing | finished
    arena: normaliseArena(input && input.arena),
    players: [],
    turn: 0,
    round: 1,
    scores: [],
    world: null,
    log: []
  };

  const host = {
    id: randomId(rng),
    name: cleanName(input && input.name, 'Host'),
    penId: normalisePen(input && input.penId),
    team: 0,
    color: TEAM_COLORS[0],
    ready: true,
    joinedAt: now,
    live: now
  };
  room.hostId = host.id;
  room.players.push(host);
  room.scores = [0];
  return { room, playerId: host.id, hostId: host.id };
}

/* --------------------------------- joining -------------------------------- */

function playerByToken(room, playerId) {
  if (!playerId) return null;
  for (let i = 0; i < room.players.length; i++) {
    if (room.players[i].id === playerId) return room.players[i];
  }
  return null;
}

function joinRoom(room, input, options) {
  const opts = options || {};
  const now = opts.now || Date.now();
  const rng = opts.rng || Math.random;

  if (!room) fail('room-not-found', 'That room does not exist.', 404);
  if (room.status === 'finished') fail('room-finished', 'That match has already finished.', 409);

  const existing = playerByToken(room, input && input.playerId);
  if (existing) {
    /* Rejoining is always allowed; it must not consume a seat. */
    existing.live = now;
    room.updatedAt = now;
    return { room, playerId: existing.id };
  }

  if (!passwordMatches(room, input && input.password)) {
    fail('bad-password', 'That room needs the right password.', 403);
  }
  if (room.players.length >= MAX_PLAYERS) {
    fail('room-full', 'That room already has four teams.', 409);
  }

  const team = room.players.length;
  const player = {
    id: randomId(rng),
    name: cleanName(input && input.name, 'Player ' + (team + 1)),
    penId: normalisePen(input && input.penId),
    team,
    color: TEAM_COLORS[team % TEAM_COLORS.length],
    ready: false,
    joinedAt: now,
    live: now
  };
  room.players.push(player);
  room.scores.push(0);
  room.updatedAt = now;
  return { room, playerId: player.id };
}

function leaveRoom(room, playerId, options) {
  const opts = options || {};
  const now = opts.now || Date.now();
  if (!room) return room;
  const idx = room.players.findIndex(function (p) { return p.id === playerId; });
  if (idx === -1) return room;

  room.players.splice(idx, 1);
  room.scores.splice(idx, 1);
  room.players.forEach(function (p, i) {
    p.team = i;
    p.color = TEAM_COLORS[i % TEAM_COLORS.length];
  });

  if (room.players.length === 0) return null;

  /* The host left: hand the room to whoever is still there. */
  if (room.hostId === playerId) room.hostId = room.players[0].id;
  if (room.turn >= room.players.length) room.turn = 0;
  room.updatedAt = now;
  return room;
}

/* ------------------------------- lobby view ------------------------------- */

/* What other players may see. Never includes the password. */
function publicRoom(room) {
  return {
    code: room.code,
    hidden: !!room.password,
    players: room.players.length,
    maxPlayers: MAX_PLAYERS,
    status: room.status,
    arena: room.arena,
    host: (room.players[0] && room.players[0].name) || 'Host',
    canJoin: room.status !== 'finished' && room.players.length < MAX_PLAYERS
  };
}

/* Public lobby: only rooms without a password, newest first. */
function listPublicRooms(rooms, now) {
  const at = now || Date.now();
  return rooms
    .filter(function (r) { return r && !r.password && r.status !== 'finished'; })
    .filter(function (r) { return r.status !== 'lobby' || r.players.length < MAX_PLAYERS; })
    .filter(function (r) { return at - r.updatedAt < IDLE_TTL_MS; })
    .sort(function (a, b) { return b.createdAt - a.createdAt; })
    .map(publicRoom);
}

/* ------------------------------ match control ----------------------------- */

function canStart(room) {
  return !!room &&
    room.status === 'lobby' &&
    room.players.length >= MIN_PLAYERS &&
    room.players.length <= MAX_PLAYERS;
}

function startMatch(room, playerId, options) {
  const opts = options || {};
  const now = opts.now || Date.now();
  if (!room) fail('room-not-found', 'That room does not exist.', 404);
  if (room.hostId !== playerId) fail('host-only', 'Only the host can start the match.', 403);
  if (room.status !== 'lobby') fail('already-started', 'That match has already started.', 409);
  if (room.players.length < MIN_PLAYERS) {
    fail('need-players', 'A match needs at least two teams.', 409);
  }
  room.status = 'playing';
  room.turn = 0;
  room.round = 1;
  room.scores = room.players.map(function () { return 0; });
  room.world = buildWorld(room);
  room.updatedAt = now;
  pushLog(room, 'match-started');
  return room;
}

/* The shared initial state. Clients are pure renderers of this. */
function buildWorld(room) {
  const corners = [
    { x: 300, y: 250, angle: Math.PI * 0.25 },
    { x: 980, y: 250, angle: Math.PI * 0.75 },
    { x: 300, y: 520, angle: -Math.PI * 0.25 },
    { x: 980, y: 520, angle: -Math.PI * 0.75 }
  ];
  return {
    tick: 0,
    bodies: room.players.map(function (p, i) {
      const seat = room.players.length === 2
        ? [{ x: 320, y: 380, angle: 0 }, { x: 960, y: 340, angle: Math.PI }][i]
        : corners[i];
      return {
        playerId: p.id,
        team: i,
        penId: p.penId,
        color: p.color,
        x: seat.x,
        y: seat.y,
        angle: seat.angle,
        health: 100,
        alive: true
      };
    })
  };
}

function pushLog(room, event) {
  room.log.push({ at: room.updatedAt, event });
  if (room.log.length > 50) room.log.shift();
}

/* Advance the turn. The server owns turn order so no client can skip a team. */
function advanceTurn(room, playerId, options) {
  const opts = options || {};
  const now = opts.now || Date.now();
  if (!room) fail('room-not-found', 'That room does not exist.', 404);
  if (room.status !== 'playing') fail('not-playing', 'That match is not running.', 409);

  const actor = playerByToken(room, playerId);
  if (!actor) fail('not-in-room', 'You are not in that room.', 403);
  if (actor.team !== room.turn) fail('not-your-turn', 'It is not your turn.', 409);

  room.turn = (room.turn + 1) % room.players.length;
  room.updatedAt = now;
  if (room.world) room.world.tick += 1;
  pushLog(room, 'turn-' + room.turn);
  return room;
}

/* -------------------------------- lifecycle ------------------------------- */

/* Returns true when the room should be dropped from storage. */
function isExpired(room, now) {
  const at = now || Date.now();
  if (!room) return true;
  if (at - room.createdAt > ROOM_TTL_MS) return true;
  return at - room.updatedAt > IDLE_TTL_MS;
}

module.exports = {
  MAX_PLAYERS,
  MIN_PLAYERS,
  ROOM_TTL_MS,
  IDLE_TTL_MS,
  RoomError,
  createRoom,
  joinRoom,
  leaveRoom,
  publicRoom,
  listPublicRooms,
  canStart,
  startMatch,
  advanceTurn,
  playerByToken,
  buildWorld,
  isExpired,
  normalisePen,
  normaliseArena,
  randomCode
};
