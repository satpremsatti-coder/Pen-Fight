/* ==========================================================================
   /api/rooms — create a room, or list the public lobby
   ==========================================================================
   POST  { name, password?, penId, arena }  -> { room, playerId }
   GET                                      -> { rooms, maxPlayers, storage }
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

module.exports = async function handler(req, res) {
  try {
    if (req.method === 'GET') {
      const codes = await store.listCodes();
      const loaded = await Promise.all(codes.map((code) => store.getRoom(code)));
      const live = [];
      for (const room of loaded) {
        if (!room) continue;
        if (rooms.isExpired(room)) { await store.deleteRoom(room.code); continue; }
        live.push(room);
      }
      return send(res, 200, {
        rooms: rooms.listPublicRooms(live),
        maxPlayers: rooms.MAX_PLAYERS,
        minPlayers: rooms.MIN_PLAYERS,
        storage: store.storageKind()
      });
    }

    if (req.method === 'POST') {
      const body = await readBody(req);
      const made = rooms.createRoom({
        name: body.name,
        password: body.password,
        penId: body.penId,
        arena: body.arena
      });
      await store.saveRoom(made.room);
      return send(res, 201, {
        room: rooms.publicRoom(made.room),
        playerId: made.playerId,
        code: made.room.code
      });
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
