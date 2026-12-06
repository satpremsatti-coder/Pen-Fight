/* ==========================================================================
   INK CLASH — room storage adapter
   ==========================================================================
   Vercel functions are stateless, so a room has to live somewhere between
   requests. Two backends are supported, chosen by environment:

     REDIS_URL   (Vercel KV / Upstash)  -> durable, works in production
     none        -> an in-process Map, which is fine for local play and for
                    `vercel dev`, but NOT across production invocations

   The in-memory fallback is deliberate: it keeps the app runnable out of the
   box, and `storageKind()` reports which one is live so the lobby can tell the
   player the truth instead of silently losing their room.
   ========================================================================== */

const KEY_PREFIX = 'inkclash:room:';
const INDEX_KEY = 'inkclash:room-index';
const TTL_SECONDS = 60 * 60 * 6;

let redisClient = null;
let redisTried = false;

/* Lazily connect so nothing is required unless an env var is present. */
function getRedis() {
  if (redisTried) return redisClient;
  redisTried = true;
  const url = process.env.REDIS_URL || process.env.KV_REST_API_URL;
  if (!url) return null;
  try {
    /* `@upstash/redis` speaks the REST protocol that Vercel KV exposes. It is
       optional: if it is not installed we fall back rather than crash. */
    // eslint-disable-next-line global-require
    const mod = require('@upstash/redis');
    const Redis = mod.Redis || mod.default;
    redisClient = new Redis({
      url,
      token: process.env.REDIS_TOKEN || process.env.KV_REST_API_TOKEN
    });
  } catch (e) {
    redisClient = null;
  }
  return redisClient;
}

function storageKind() {
  return getRedis() ? 'redis' : 'memory';
}

/* ------------------------------ memory backend ---------------------------- */

const memory = new Map();

const memoryStore = {
  async get(code) {
    const entry = memory.get(code);
    if (!entry) return null;
    if (entry.expiresAt && Date.now() > entry.expiresAt) {
      memory.delete(code);
      return null;
    }
    return entry.room;
  },
  async set(code, room) {
    memory.set(code, { room, expiresAt: Date.now() + TTL_SECONDS * 1000 });
  },
  async del(code) {
    memory.delete(code);
  },
  async codes() {
    return Array.from(memory.keys());
  }
};

/* ------------------------------- redis backend ---------------------------- */

const redisStore = {
  async get(code) {
    const redis = getRedis();
    if (!redis) return null;
    const raw = await redis.get(KEY_PREFIX + code);
    if (!raw) return null;
    return typeof raw === 'string' ? JSON.parse(raw) : raw;
  },
  async set(code, room) {
    const redis = getRedis();
    if (!redis) return;
    await redis.set(KEY_PREFIX + code, JSON.stringify(room), { ex: TTL_SECONDS });
    await redis.sadd(INDEX_KEY, code);
  },
  async del(code) {
    const redis = getRedis();
    if (!redis) return;
    await redis.del(KEY_PREFIX + code);
    await redis.srem(INDEX_KEY, code);
  },
  async codes() {
    const redis = getRedis();
    if (!redis) return [];
    return (await redis.smembers(INDEX_KEY)) || [];
  }
};

function pick() {
  return storageKind() === 'redis' ? redisStore : memoryStore;
}

module.exports = {
  storageKind,
  getRoom: (code) => pick().get(String(code).toUpperCase()),
  saveRoom: (room) => pick().set(room.code, room),
  deleteRoom: (code) => pick().del(String(code).toUpperCase()),
  listCodes: () => pick().codes(),
  /* Test seam. */
  _memory: memory,
  _reset() { memory.clear(); }
};
