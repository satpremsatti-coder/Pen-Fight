/* ==========================================================================
   INK CLASH — audio
   All sound is synthesised at runtime with the Web Audio API. Nothing is
   downloaded and nothing plays until a real user gesture unlocks the
   context, so autoplay policies can never break the game.
   ========================================================================== */
(function (IC) {
  'use strict';

  var ctx = null;
  var master = null;
  var sfxBus = null;
  var musicBus = null;
  var musicNodes = null;
  var noiseBuffer = null;
  var ready = false;
  var failed = false;
  var enabled = { sound: true, music: false, volume: 0.7 };

  function AudioContextCtor() {
    return window.AudioContext || window.webkitAudioContext || null;
  }

  function ensureContext() {
    if (ready) return true;
    if (failed) return false;
    var Ctor = AudioContextCtor();
    if (!Ctor) { failed = true; return false; }
    try {
      ctx = new Ctor();
      master = ctx.createGain();
      sfxBus = ctx.createGain();
      musicBus = ctx.createGain();
      master.gain.value = enabled.volume;
      sfxBus.gain.value = 1;
      musicBus.gain.value = 0;
      sfxBus.connect(master);
      musicBus.connect(master);
      master.connect(ctx.destination);
      ready = true;
      return true;
    } catch (e) {
      failed = true;
      ctx = null;
      return false;
    }
  }

  /* Must be called from a user gesture before the first sound. */
  function unlock() {
    if (!ensureContext()) return;
    if (ctx.state === 'suspended') {
      try { ctx.resume(); } catch (e) { /* ignore */ }
    }
  }

  function getNoise() {
    if (noiseBuffer || !ctx) return noiseBuffer;
    var length = Math.floor(ctx.sampleRate * 0.8);
    noiseBuffer = ctx.createBuffer(1, length, ctx.sampleRate);
    var data = noiseBuffer.getChannelData(0);
    for (var i = 0; i < length; i++) {
      data[i] = (Math.random() * 2 - 1) * (1 - i / length);
    }
    return noiseBuffer;
  }

  function tone(opts) {
    if (!ready || !ctx || !enabled.sound) return;
    var now = ctx.currentTime;
    var osc = ctx.createOscillator();
    var gain = ctx.createGain();
    var type = opts.type || 'sine';
    var start = now + (opts.delay || 0);
    var dur = Math.max(0.03, opts.duration || 0.15);
    var peak = Math.max(0.0001, (opts.gain == null ? 0.2 : opts.gain));

    osc.type = type;
    osc.frequency.setValueAtTime(opts.from || 440, start);
    if (opts.to && opts.to !== opts.from) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, opts.to), start + dur);
    }
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(peak, start + Math.min(0.02, dur * 0.3));
    gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);

    var destination = opts.music ? musicBus : sfxBus;
    osc.connect(gain);
    gain.connect(destination);
    osc.start(start);
    osc.stop(start + dur + 0.02);
  }

  function noise(opts) {
    if (!ready || !ctx || !enabled.sound) return;
    var buffer = getNoise();
    if (!buffer) return;
    var now = ctx.currentTime;
    var start = now + (opts.delay || 0);
    var dur = Math.max(0.03, opts.duration || 0.12);
    var src = ctx.createBufferSource();
    var gain = ctx.createGain();
    var filter = ctx.createBiquadFilter();

    src.buffer = buffer;
    filter.type = opts.filter || 'bandpass';
    filter.frequency.setValueAtTime(opts.frequency || 1200, start);
    if (opts.frequencyTo) {
      filter.frequency.exponentialRampToValueAtTime(Math.max(60, opts.frequencyTo), start + dur);
    }
    filter.Q.value = opts.q == null ? 1.1 : opts.q;
    gain.gain.setValueAtTime(Math.max(0.0001, opts.gain == null ? 0.14 : opts.gain), start);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(sfxBus);
    src.start(start, 0, Math.min(dur + 0.05, buffer.duration));
    src.stop(start + dur + 0.06);
  }

  /* ------------------------------ sound set ------------------------------ */
  var sfx = {
    ui: function () {
      if (!enabled.sound) return;
      tone({ type: 'sine', from: 520, to: 660, duration: 0.09, gain: 0.07 });
    },
    uiBack: function () {
      if (!enabled.sound) return;
      tone({ type: 'sine', from: 480, to: 360, duration: 0.1, gain: 0.06 });
    },
    tick: function (final) {
      if (!enabled.sound) return;
      tone({ type: 'sine', from: final ? 880 : 620, to: final ? 980 : 640, duration: 0.12, gain: 0.1 });
    },
    charge: function (intensity) {
      if (!enabled.sound) return;
      var f = 180 + intensity * 320;
      tone({ type: 'triangle', from: f, to: f * 1.06, duration: 0.14, gain: 0.045 });
    },
    launch: function (intensity) {
      if (!enabled.sound) return;
      var power = Math.max(0.25, Math.min(1, intensity));
      noise({ filter: 'bandpass', frequency: 900 + power * 900, frequencyTo: 300, duration: 0.22, gain: 0.09 + power * 0.08, q: 0.9 });
      tone({ type: 'triangle', from: 320 + power * 220, to: 120, duration: 0.2, gain: 0.09 + power * 0.06 });
    },
    collide: function (strength) {
      if (!enabled.sound) return;
      var power = Math.max(0.15, Math.min(1, strength));
      noise({ filter: 'bandpass', frequency: 1600, frequencyTo: 420, duration: 0.1 + power * 0.1, gain: 0.06 + power * 0.11, q: 0.6 });
      tone({ type: 'square', from: 240 + power * 180, to: 70, duration: 0.09 + power * 0.08, gain: 0.05 + power * 0.09 });
    },
    wall: function (strength) {
      if (!enabled.sound) return;
      var power = Math.max(0.1, Math.min(1, strength));
      tone({ type: 'triangle', from: 150, to: 80, duration: 0.09, gain: 0.04 + power * 0.06 });
    },
    hit: function (strength) {
      if (!enabled.sound) return;
      var power = Math.max(0.2, Math.min(1, strength));
      noise({ filter: 'lowpass', frequency: 1400, frequencyTo: 250, duration: 0.16, gain: 0.07 + power * 0.08, q: 0.8 });
      tone({ type: 'sine', from: 190 - power * 40, to: 60, duration: 0.18, gain: 0.08 + power * 0.1 });
    },
    knockout: function () {
      if (!enabled.sound) return;
      tone({ type: 'sine', from: 520, to: 90, duration: 0.9, gain: 0.2 });
      tone({ type: 'triangle', from: 260, to: 40, duration: 1.1, gain: 0.14 });
      noise({ filter: 'lowpass', frequency: 900, frequencyTo: 120, duration: 0.7, gain: 0.1 });
    },
    /* The classroom reacts. A pen going down is the big moment, so the whole
       room erupts: a swell of many voices, a scatter of claps and a few desk
       thumps. Built from filtered noise + detuned tones so it reads as a crowd
       rather than a single sound. */
    cheer: function (intensity) {
      if (!enabled.sound) return;
      var heat = typeof intensity === 'number' ? Math.max(0.3, Math.min(1, intensity)) : 0.8;

      /* 1. The body of the cheer: broadband noise rising then falling away. */
      noise({
        filter: 'bandpass', frequency: 700, frequencyTo: 1500,
        duration: 1.5 * heat, gain: 0.10 + heat * 0.06, q: 0.7
      });
      noise({
        filter: 'bandpass', frequency: 1500, frequencyTo: 900,
        duration: 1.8 * heat, gain: 0.07 + heat * 0.05, q: 1.2, delay: 0.08
      });

      /* 2. Individual voices: a scatter of short detuned tones at random
         pitches, so it sounds like a crowd, not a chord. */
      var voices = 7;
      for (var i = 0; i < voices; i++) {
        var delay = 0.04 + Math.random() * 0.7 * heat;
        var pitch = 420 + Math.random() * 620;
        tone({
          type: 'triangle',
          from: pitch, to: pitch * (1.1 + Math.random() * 0.25),
          duration: 0.28 + Math.random() * 0.35,
          gain: 0.028 + Math.random() * 0.022,
          delay: delay
        });
      }

      /* 3. Claps: sharp, bright, irregularly spaced. */
      var claps = 9;
      for (var c = 0; c < claps; c++) {
        noise({
          filter: 'highpass', frequency: 1600 + Math.random() * 1400,
          duration: 0.05, gain: 0.05 + Math.random() * 0.04,
          delay: 0.05 + Math.random() * 1.0 * heat
        });
      }

      /* 4. Desk thumps: low knocks as students bang the tables. */
      for (var d = 0; d < 3; d++) {
        tone({
          type: 'sine',
          from: 120 + Math.random() * 60, to: 60,
          duration: 0.16, gain: 0.07 + Math.random() * 0.04,
          delay: 0.1 + Math.random() * 0.8
        });
      }
    },

    /* A short, quieter reaction for a big hit that doesn't end the pen. */
    ooh: function (intensity) {
      if (!enabled.sound) return;
      var heat = typeof intensity === 'number' ? Math.max(0.2, Math.min(1, intensity)) : 0.5;
      noise({ filter: 'bandpass', frequency: 600, frequencyTo: 1100,
              duration: 0.5 * heat, gain: 0.035 + heat * 0.03, q: 0.9 });
      for (var i = 0; i < 3; i++) {
        var pitch = 380 + Math.random() * 320;
        tone({ type: 'triangle', from: pitch, to: pitch * 1.18,
               duration: 0.22 + Math.random() * 0.2,
               gain: 0.018 + Math.random() * 0.014,
               delay: Math.random() * 0.3 });
      }
    },

    victory: function () {
      if (!enabled.sound) return;
      var notes = [523.25, 659.25, 783.99, 1046.5];
      for (var i = 0; i < notes.length; i++) {
        tone({ type: 'sine', from: notes[i], duration: 0.42, gain: 0.13, delay: i * 0.12 });
        tone({ type: 'triangle', from: notes[i] / 2, duration: 0.5, gain: 0.05, delay: i * 0.12 });
      }
    },
    defeat: function () {
      if (!enabled.sound) return;
      var notes = [392, 349.23, 293.66, 233.08];
      for (var i = 0; i < notes.length; i++) {
        tone({ type: 'sine', from: notes[i], duration: 0.5, gain: 0.11, delay: i * 0.15 });
      }
    }
  };

  /* --------------------------- ambient music ---------------------------- */
  function startMusic() {
    if (!ready || !ctx || !enabled.music || !enabled.sound) return;
    if (musicNodes) return;
    var nodes = [];
    var base = [110, 164.81, 220];
    for (var i = 0; i < base.length; i++) {
      var osc = ctx.createOscillator();
      var gain = ctx.createGain();
      var lfo = ctx.createOscillator();
      var lfoGain = ctx.createGain();
      osc.type = i === 0 ? 'sine' : 'triangle';
      osc.frequency.value = base[i];
      gain.gain.value = i === 0 ? 0.05 : 0.022;
      lfo.type = 'sine';
      lfo.frequency.value = 0.06 + i * 0.035;
      lfoGain.gain.value = 0.012;
      lfo.connect(lfoGain);
      lfoGain.connect(gain.gain);
      osc.connect(gain);
      gain.connect(musicBus);
      osc.start();
      lfo.start();
      nodes.push(osc, lfo);
    }
    musicNodes = nodes;
    try {
      musicBus.gain.cancelScheduledValues(ctx.currentTime);
      musicBus.gain.setValueAtTime(musicBus.gain.value, ctx.currentTime);
      musicBus.gain.linearRampToValueAtTime(0.5, ctx.currentTime + 1.4);
    } catch (e) { musicBus.gain.value = 0.5; }
  }

  function stopMusic() {
    if (!ready || !ctx) return;
    try {
      musicBus.gain.cancelScheduledValues(ctx.currentTime);
      musicBus.gain.setValueAtTime(musicBus.gain.value, ctx.currentTime);
      musicBus.gain.linearRampToValueAtTime(0.0001, ctx.currentTime + 0.6);
    } catch (e) { musicBus.gain.value = 0; }
    var nodes = musicNodes;
    musicNodes = null;
    if (!nodes) return;
    window.setTimeout(function () {
      for (var i = 0; i < nodes.length; i++) {
        try { nodes[i].stop(); } catch (e) { /* already stopped */ }
      }
    }, 700);
  }

  /* ------------------------------- public ------------------------------- */
  var audio = {
    unlock: unlock,

    isAvailable: function () {
      ensureContext();
      return ready && !failed;
    },

    configure: function (next) {
      enabled.sound = next.sound !== false;
      enabled.music = next.music === true;
      enabled.volume = typeof next.volume === 'number' ? Math.min(1, Math.max(0, next.volume)) : 0.7;
      if (ready && master) {
        try {
          master.gain.setTargetAtTime(enabled.volume, ctx.currentTime, 0.04);
        } catch (e) { master.gain.value = enabled.volume; }
      }
      if (enabled.music && enabled.sound) {
        if (ctx && ctx.state === 'suspended') { /* wait for gesture */ } else startMusic();
      } else {
        stopMusic();
      }
    },

    setMutedAll: function (muted) {
      enabled.sound = !muted;
      if (ready && sfxBus) {
        try { sfxBus.gain.setTargetAtTime(muted ? 0 : 1, ctx.currentTime, 0.02); } catch (e) { sfxBus.gain.value = muted ? 0 : 1; }
      }
    },

    play: function (name, arg) {
      if (!enabled.sound || !ready || failed) return;
      var fn = sfx[name];
      if (!fn) return;
      /* Music needs an unlocked context too. */
      if (ctx.state === 'suspended') return;
      try { fn(arg); } catch (e) { /* never let audio break a match */ }
    },

    startMusic: startMusic,
    stopMusic: stopMusic
  };

  IC.audio = audio;
})(window.IC);
