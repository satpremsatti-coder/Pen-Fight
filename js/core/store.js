/* ==========================================================================
   INK CLASH — persistence
   Only plain settings and a couple of counters are stored. Every read is
   validated; every write is guarded. If storage is unavailable the game
   simply runs with defaults.
   ========================================================================== */
(function (IC) {
  'use strict';

  var SETTINGS_KEY = 'inkclash.settings.v1';
  var STATS_KEY = 'inkclash.stats.v1';

  var DEFAULT_SETTINGS = {
    sound: true,
    music: false,
    volume: 0.7,
    reducedMotion: false,
    difficulty: 'medium',
    penId: 'gel',
    arenaId: 'wood',
    seenSettingsTip: false
  };

  var DEFAULT_STATS = {
    wins: 0,
    losses: 0,
    matches: 0,
    bestStreak: 0,
    streak: 0
  };

  /* -------------------------- storage plumbing -------------------------- */
  var memoryFallback = {};

  function readRaw(key) {
    try {
      var value = window.localStorage.getItem(key);
      return value;
    } catch (e) {
      return Object.prototype.hasOwnProperty.call(memoryFallback, key) ? memoryFallback[key] : null;
    }
  }

  function writeRaw(key, value) {
    try {
      window.localStorage.setItem(key, value);
      return true;
    } catch (e) {
      memoryFallback[key] = value;
      return false;
    }
  }

  function removeRaw(key) {
    try { window.localStorage.removeItem(key); } catch (e) { /* ignore */ }
    delete memoryFallback[key];
  }

  function parseObject(raw) {
    if (typeof raw !== 'string' || !raw) return null;
    try {
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
      return parsed;
    } catch (e) {
      return null;
    }
  }

  /* ----------------------------- validation ----------------------------- */
  function sanitiseBool(value, fallback) {
    return typeof value === 'boolean' ? value : fallback;
  }

  function sanitiseNumber(value, fallback, min, max) {
    if (typeof value !== 'number' || !isFinite(value)) return fallback;
    return Math.min(max, Math.max(min, value));
  }

  function sanitiseChoice(value, allowed, fallback) {
    return allowed.indexOf(value) !== -1 ? value : fallback;
  }

  function sanitiseSettings(raw) {
    var src = raw || {};
    return {
      sound: sanitiseBool(src.sound, DEFAULT_SETTINGS.sound),
      music: sanitiseBool(src.music, DEFAULT_SETTINGS.music),
      volume: sanitiseNumber(src.volume, DEFAULT_SETTINGS.volume, 0, 1),
      reducedMotion: sanitiseBool(src.reducedMotion, DEFAULT_SETTINGS.reducedMotion),
      difficulty: sanitiseChoice(src.difficulty, ['easy', 'medium', 'hard'], DEFAULT_SETTINGS.difficulty),
      penId: sanitiseChoice(src.penId, ['gel', 'fountain', 'pencil', 'stylus'], DEFAULT_SETTINGS.penId),
      arenaId: sanitiseChoice(src.arenaId, ['wood', 'notebook'], DEFAULT_SETTINGS.arenaId),
      seenSettingsTip: sanitiseBool(src.seenSettingsTip, DEFAULT_SETTINGS.seenSettingsTip)
    };
  }

  function sanitiseStats(raw) {
    var src = raw || {};
    return {
      wins: Math.round(sanitiseNumber(src.wins, 0, 0, 999999)),
      losses: Math.round(sanitiseNumber(src.losses, 0, 0, 999999)),
      matches: Math.round(sanitiseNumber(src.matches, 0, 0, 999999)),
      bestStreak: Math.round(sanitiseNumber(src.bestStreak, 0, 0, 999999)),
      streak: Math.round(sanitiseNumber(src.streak, 0, 0, 999999))
    };
  }

  /* ------------------------------- public ------------------------------- */
  var settings = sanitiseSettings(parseObject(readRaw(SETTINGS_KEY)));
  var stats = sanitiseStats(parseObject(readRaw(STATS_KEY)));

  function persistSettings() {
    writeRaw(SETTINGS_KEY, JSON.stringify(settings));
  }

  function persistStats() {
    writeRaw(STATS_KEY, JSON.stringify(stats));
  }

  var store = {
    defaults: DEFAULT_SETTINGS,

    getSettings: function () {
      return {
        sound: settings.sound,
        music: settings.music,
        volume: settings.volume,
        reducedMotion: settings.reducedMotion,
        difficulty: settings.difficulty,
        penId: settings.penId,
        arenaId: settings.arenaId,
        seenSettingsTip: settings.seenSettingsTip
      };
    },

    updateSettings: function (patch) {
      if (!patch || typeof patch !== 'object') return store.getSettings();
      var merged = {};
      for (var key in settings) {
        if (Object.prototype.hasOwnProperty.call(settings, key)) merged[key] = settings[key];
      }
      for (var k in patch) {
        if (Object.prototype.hasOwnProperty.call(patch, k)) merged[k] = patch[k];
      }
      settings = sanitiseSettings(merged);
      persistSettings();
      return store.getSettings();
    },

    getStats: function () {
      return {
        wins: stats.wins,
        losses: stats.losses,
        matches: stats.matches,
        bestStreak: stats.bestStreak,
        streak: stats.streak
      };
    },

    recordResult: function (won) {
      stats.matches += 1;
      if (won) {
        stats.wins += 1;
        stats.streak += 1;
        if (stats.streak > stats.bestStreak) stats.bestStreak = stats.streak;
      } else {
        stats.losses += 1;
        stats.streak = 0;
      }
      stats = sanitiseStats(stats);
      persistStats();
      return store.getStats();
    },

    resetStats: function () {
      stats = sanitiseStats(DEFAULT_STATS);
      removeRaw(STATS_KEY);
      return store.getStats();
    },

    /* Exposed for tests/debugging only; never required by gameplay. */
    _clearAll: function () {
      removeRaw(SETTINGS_KEY);
      removeRaw(STATS_KEY);
      settings = sanitiseSettings(null);
      stats = sanitiseStats(null);
    }
  };

  IC.store = store;
})(window.IC);
