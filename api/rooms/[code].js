/* ==========================================================================
   /api/rooms/:code — join, read, leave or control a room
   ==========================================================================
   GET    ?playerId=  -> { room, world, turn }   (poll this to stay in sync)
   POST   { action, playerId, password?, name?, penId? }
            join  | leave | start | advance
   ========================================================================== */

const store = require('../../server/store');
const rooms = require('../../server/rooms');

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve) => {
    if (req.body && typeof req.body === 'object') return resolve(req.body);
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 4096) req.destroy();
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (e) { resolve({}); }
    });
    req.on('error', () => resolve({}));
  });
}

/* The full view a seated player is allowed to see. */
function view(room, playerId) {
  const me = rooms.playerByToken(room, playerId);
  return {
    room: rooms.publicRoom(room),
    players: room.players.map((p) => ({
      id: p.id, name: p.name, penId: p.penId, team: p.team, color: p.color, ready: p.ready
    })),
    you: me ? { id: me.id, team: me.team, isHost: room.hostId === me.id } : null,
    hostId: room.hostId,
    status: room.status,
    arena: room.arena,
    turn: room.turn,
    round: room.round,
    scores: room.scores.slice(),
    world: room.world,
    canStart: rooms.canStart(room),
    isYourTurn: !!(me && room.status === 'playing' && me.team === room.turn)
  };
}

module.exports = async function handler(req, res) {
  const code = String((req.query && req.query.code) || '').toUpperCase();
  try {
    if (!code) return send(res, 400, { error: 'missing-code', message: 'No room code given.' });

    const room = await store.getRoom(code);
    if (!room) return send(res, 404, { error: 'room-not-found', message: 'That room does not exist.' });
    if (rooms.isExpired(room)) {
      await store.deleteRoom(code);
      return send(res, 410, { error: 'room-expired', message: 'That room has closed.' });
    }

    if (req.method === 'GET') {
      const playerId = (req.query && req.query.playerId) || null;
      /* Presence: reading the room counts as being alive in it. */
      const me = rooms.playerByToken(room, playerId);
      if (me) {
        me.live = Date.now();
        room.updatedAt = room.updatedAt;
        await store.saveRoom(room);
      }
      return send(res, 200, view(room, playerId));
    }

    if (req.method === 'POST') {
      const body = await readBody(req);
      const action = body.action || 'join';

      if (action === 'join') {
        const joined = rooms.joinRoom(room, {
          playerId: body.playerId,
          password: body.password,
          name: body.name,
          penId: body.penId
        });
        await store.saveRoom(joined.room);
        return send(res, 200, Object.assign(view(joined.room, joined.playerId), { playerId: joined.playerId }));
      }

      if (action === 'leave') {
        const remaining = rooms.leaveRoom(room, body.playerId);
        if (remaining) await store.saveRoom(remaining);
        else await store.deleteRoom(code);
        return send(res, 200, { ok: true });
      }

      if (action === 'start') {
        rooms.startMatch(room, body.playerId);
        await store.saveRoom(room);
        return send(res, 200, view(room, body.playerId));
      }

      if (action === 'advance') {
        rooms.advanceTurn(room, body.playerId);
        await store.saveRoom(room);
        return send(res, 200, view(room, body.playerId));
      }

      return send(res, 400, { error: 'unknown-action', message: 'Unknown action.' });
    }

    res.setHeader('Allow', 'GET, POST');
    return send(res, 405, { error: 'method-not-allowed' });
  } catch (err) {
    const status = err && err.status ? err.status : 500;
    return send(res, status, {
      error: err && err.code ? err.code : 'server-error',
      message: err && err.message ? err.message : 'Something went wrong.'
    });
  }
};
