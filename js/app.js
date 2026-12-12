/* ==========================================================================
   INK CLASH — application controller
   Boots the interface, owns the single live Match instance and translates
   interface intent into match commands. Nothing here runs before the DOM is
   ready, and every match is disposed before a new one is created.
   ========================================================================== */
(function (IC) {
  'use strict';

  var U = IC.util;

  var state = {
    settings: null,
    match: null,
    renderer: null,
    stageOpen: false,
    paused: false,
    lastConfig: null,
    audioUnlocked: false,
    resumeHandler: null,
    resultScheduled: false,
    stage: null,
    stagePromise: null,
    stageFailed: false,
    stageError: null
  };

  var els = {};

  /* ----------------------------- readiness ------------------------------ */
  function storageAvailable() {
    try {
      var key = '__inkclash_probe__';
      window.localStorage.setItem(key, '1');
      window.localStorage.removeItem(key);
      return true;
    } catch (e) {
      return false;
    }
  }

  function sfx(name, arg) {
    if (!state.audioUnlocked) return;
    IC.audio.play(name, arg);
  }

  function unlockAudio() {
    if (state.audioUnlocked) return;
    IC.audio.unlock();
    state.audioUnlocked = IC.audio.isAvailable();
    if (state.audioUnlocked) {
      IC.audio.configure(state.settings);
      if (state.settings.music) IC.audio.startMusic();
    }
  }

  /* ------------------------------ settings ------------------------------ */
  function getSettings() { return IC.store.getSettings(); }

  function updateSettings(patch) {
    state.settings = IC.store.updateSettings(patch);
    IC.audio.configure(state.settings);
    applyMotionPreference();
    syncStageSoundButton();
    return state.settings;
  }

  function getStats() { return IC.store.getStats(); }

  function resetStats() {
    IC.store.resetStats();
  }

  function applyMotionPreference() {
    var reduce = state.settings.reducedMotion || U.prefersReducedMotion();
    document.documentElement.classList.toggle('reduce-motion', !!state.settings.reducedMotion);
    if (state.settings.reducedMotion) {
      U.qsa('.motion-reveal').forEach(function (el) { el.classList.add('motion-visible'); });
    }
    IC.reduceMotion = reduce;
  }

  function syncStageSoundButton() {
    var btn = IC.util.qs('#stageSoundBtn');
    if (!btn) return;
    var on = state.settings.sound;
    btn.setAttribute('aria-pressed', String(on));
    btn.setAttribute('aria-label', on ? 'Sound effects on' : 'Sound effects off');
    var use = IC.util.qs('use', btn);
    if (use) use.setAttribute('href', on ? '#i-sound' : '#i-mute');
  }

  function toggleSound() {
    var next = !state.settings.sound;
    updateSettings({ sound: next });
    if (next) {
      unlockAudio();
      sfx('ui');
      if (state.settings.music) IC.audio.startMusic();
    } else if (state.audioUnlocked) {
      IC.audio.stopMusic();
    }
    syncStageSoundButton();
    IC.ui.toast(next ? 'Sound on' : 'Sound off', next ? 'i-sound' : 'i-mute');
  }

  /* -------------------------------- intro ------------------------------- */
  function shouldPlayIntro() {
    try {
      return window.sessionStorage.getItem('inkclash.introSeen') !== '1';
    } catch (e) {
      return true;
    }
  }

  function markIntroSeen() {
    try { window.sessionStorage.setItem('inkclash.introSeen', '1'); } catch (e) { /* ignore */ }
  }

  /* ------------------------------- stage -------------------------------- */
  function showStage() {
    if (state.stageOpen) return;
    if (!els.stage) return;
    els.stage.hidden = false;
    state.stageOpen = true;
    document.body.classList.add('stage-open');
    els.stage.classList.add('is-entering');
    window.requestAnimationFrame(function () {
      window.requestAnimationFrame(function () {
        els.stage.classList.remove('is-entering');
      });
    });
  }

  function hideStage() {
    if (!els.stage) return;
    els.stage.hidden = true;
    state.stageOpen = false;
    document.body.classList.remove('stage-open');
  }

  function getMatchArena() {
    return state.lastConfig ? state.lastConfig.arena : state.settings.arenaId;
  }

  /* ------------------------------ launching ----------------------------- */
  function startSetup() {
    unlockAudio();
    IC.ui.openSetupPanel();
  }

  /* ------------------------------- 3D arena ------------------------------ */
  /* The classroom is the only renderer. It loads once behind a loading card and
     every later match reuses it; if it cannot load, the board shows the reason
     and a retry button rather than quietly switching to a flat view. */
  function ensureStage() {
    var host = IC.util.qs('#stage3d');
    if (!host) {
      state.stageFailed = true;
      state.stageError = 'No 3D surface';
      return Promise.resolve(null);
    }
    if (!state.arena) {
      state.arena = IC.Arena.create({
        canvas: IC.util.qs('#gameCanvas'),
        host: host,
        onStatus: function (status) {
          if (status.status === 'loading') {
            setStageMessage(status.message);
            return;
          }
          if (status.status === 'ready') {
            hideStageBlocker();
            applyStageToBoard(true);
            return;
          }
          if (status.status === 'failed') {
            state.stageFailed = true;
            state.stageError = status.message;
            showStageFailure(status.message);
          }
        }
      });
    }
    return state.arena.ensure().then(function (stage) {
      state.stage = stage;
      state.stageFailed = !stage;
      if (stage) applyStageToBoard(true);
      return stage;
    });
  }

  function setStageMessage(message) {
    var loading = IC.util.qs('#stage3dLoading');
    if (!loading) return;
    loading.hidden = false;
    var text = loading.querySelector('.stage3d-loading__text');
    if (text) text.textContent = message;
    var retry = loading.querySelector('.stage3d-loading__retry');
    if (retry) retry.hidden = true;
  }

  function hideStageBlocker() {
    var loading = IC.util.qs('#stage3dLoading');
    if (loading) loading.hidden = true;
  }

  function showStageFailure(message) {
    var loading = IC.util.qs('#stage3dLoading');
    if (!loading) return;
    loading.hidden = false;
    var text = loading.querySelector('.stage3d-loading__text');
    if (text) {
      text.textContent = 'The classroom could not load' + (message ? ' — ' + message : '');
    }
    var hint = loading.querySelector('.stage3d-loading__hint');
    if (hint) {
      hint.textContent = 'Pen Fight is played in 3D. Check that WebGL is enabled, then try again.';
      hint.hidden = false;
    }
    var spinner = loading.querySelector('.stage3d-loading__spinner');
    if (spinner) spinner.hidden = true;
    var retry = loading.querySelector('.stage3d-loading__retry');
    if (retry) retry.hidden = false;
  }

  function applyStageToBoard(live) {
    var board = IC.util.qs('#board');
    if (!board) return;
    board.classList.toggle('is-3d', !!live);
  }

  function createRenderer() {
    if (state.renderer) return state.renderer;
    var canvas = IC.util.qs('#gameCanvas');
    if (!canvas) return null;
    /* The canvas is an input surface only; nothing is ever painted into it. */
    state.renderer = { canvas: canvas, width: 1280, height: 720 };
    return state.renderer;
  }

  function retryStage() {
    if (state.arena) state.arena.destroy();
    state.arena = null;
    state.stage = null;
    state.stageFailed = false;
    state.stageError = null;
    setStageMessage('Setting the classroom…');
    ensureStage();
  }

  /* ------------------------------------------------------------------------
     Online rooms: launch the shared match from the server's seats.
     The server decides pens, turn order and whose turn it is; this client only
     lets its own team aim when the server says it is their turn.
     ------------------------------------------------------------------------ */
  function launchOnlineMatch(options) {
    var opts = options || {};
    var penIds = (opts.penIds || []).slice(0, 4);
    if (penIds.length < 2) {
      IC.ui.toast('That room needs at least two teams.', 'i-info');
      return;
    }
    state.online = {
      roomCode: opts.roomCode || null,
      myTeam: typeof opts.myTeam === 'number' ? opts.myTeam : 0,
      serverTurn: typeof opts.serverTurn === 'number' ? opts.serverTurn : 0
    };

    var renderer = createRenderer();
    if (!renderer || !IC.Arena.webglAvailable()) return;

    disposeMatch();
    showStage();
    var match = new IC.Match({
      mode: 'ffa',
      penIds: penIds,
      arenaId: opts.arena || 'wood',
      renderer: renderer,
      reducedMotion: U.prefersReducedMotion() || state.settings.reducedMotion,
      sound: sfx,
      onStateChange: function (s) { IC.ui.updateHud(s); },
      onEnd: function (result) { handleMatchEnd(result); },
      onRoundEnd: function (info) { IC.ui.showRoundBanner(info); },
      onCountdownStart: function () { IC.ui.hideRoundBanner(); },
      onRequestPause: function () { requestPause(); },
      onRequestResume: function () { resumeMatch(); }
    });

    /* Only this client's own team is controllable. */
    match.controllable = function (playerId) {
      return playerId === state.online.myTeam;
    };

    state.match = match;
    state.lastConfig = { mode: 'online', penIds: penIds, arena: opts.arena || 'wood' };
    IC.ui.hideResultOverlay();
    IC.ui.hideRoundBanner();
    IC.ui.showPauseOverlay(false);

    var begin = function () {
      match.stage = state.stage;
      state.stage.resize();
      applyStageToBoard(true);
      hideStageBlocker();
      match.beginMatch();
      /* Skip the local countdown: everyone is already assembled. */
      match.countdown = 0;
      match.activePlayer = state.online.serverTurn % match.bodies.length;
      match.scene.activeBody = match.bodies[match.activePlayer];
      IC.ui.updateHud(match.getState());
    };

    if (state.stage && state.stage.ready) begin();
    else ensureStage().then(function (stage) {
      if (!stage || !state.match || state.match !== match || match.destroyed) return;
      begin();
    });
  }

  function launchMatch(config) {
    unlockAudio();
    disposeMatch();
    var renderer = createRenderer();
    if (!renderer) {
      IC.ui.toast('The 3D arena could not start in this browser.', 'i-info');
      return;
    }
    state.lastConfig = config;
    showStage();

    /* If this browser cannot give us a 3D classroom there is no game to play:
       the stage IS the game. Say so and keep the board on its message card
       instead of running an invisible match behind a blank board, which reads
       to the player as "the match never started". */
    if (!IC.Arena.webglAvailable()) {
      state.stageFailed = true;
      state.stageError = 'WebGL is not available in this browser';
      showStageFailure(state.stageError);
      IC.ui.hudStandby();
      IC.ui.toast('This browser has no WebGL, so the 3D arena cannot start.', 'i-info');
      return;
    }
    /* A previous failure to *load* the classroom must not latch forever: a new
       launch (or a retry) should give it another chance, and only report an
       error if this attempt also fails. Without this the first failure made
       every later "Try again" bail instantly with the same stale message. */
    if (state.stageFailed || state.stageError) {
      state.stageFailed = false;
      state.stageError = null;
      if (state.arena) {
        state.arena.destroy();
        state.arena = null;
      }
      state.stage = null;
    }

    var modeLabel = config.mode === 'solo'
      ? 'Solo · ' + IC.content.getDifficulty(config.difficulty).label
      : 'Local 2P';
    if (els.stageMode) els.stageMode.textContent = modeLabel + ' · ' + IC.content.getArena(config.arena).name;
    els.stage.classList.toggle('is-solo', config.mode === 'solo');

    var match = new IC.Match({
      mode: config.mode,
      difficulty: config.difficulty,
      p1PenId: config.p1,
      p2PenId: config.p2,
      penIds: config.penIds || null,
      arenaId: config.arena,
      renderer: renderer,
      reducedMotion: U.prefersReducedMotion() || state.settings.reducedMotion,
      sound: sfx,
      onStateChange: function (s) {
        IC.ui.updateHud(s);
        if (s.matchOver && state.lastResult && !state.resultVisible) {
          IC.ui.showResultOverlay(state.lastResult);
          state.resultVisible = true;
        }
      },
      onEnd: function (result) {
        handleMatchEnd(result);
      },
      onRoundEnd: function (info) {
        IC.ui.showRoundBanner(info);
      }
    });

    /* Attach the classroom. The match must not run ahead of the 3D stage: a
       live countdown playing over a blank board is indistinguishable from
       "the match is not starting". If the classroom is still loading, hold the
       match in its pre-start state and begin it the moment the stage is live. */
    if (state.stage && state.stage.ready) {
      match.stage = state.stage;
      state.stage.resize();
      applyStageToBoard(true);
    } else {
      applyStageToBoard(false);
    }

    match.onRoundEnd = function (info) { IC.ui.showRoundBanner(info); };
    match.onCountdownStart = function () { IC.ui.hideRoundBanner(); };
    match.onRequestPause = function () { requestPause(); };
    match.onRequestResume = function () { resumeMatch(); };
    state.match = match;
    state.paused = false;
    state.resultShown = false;
    state.resultScheduled = false;
    state.resultVisible = false;
    state.resultRecorded = false;
    state.lastResult = null;
    IC.ui.hideResultOverlay();
    IC.ui.hideRoundBanner();
    IC.ui.showPauseOverlay(false);

    function startWhenStageIsLive() {
      if (!state.match || state.match !== match || match.destroyed) return;
      if (state.stage && state.stage.ready) {
        state.match.stage = state.stage;
        state.stage.resize();
        applyStageToBoard(true);
        hideStageBlocker();
        match.beginMatch();
        IC.ui.updateHud(match.getState());
        return;
      }
      /* Still loading: show progress and wait rather than running blind. */
      setStageMessage('Setting the classroom…');
      ensureStage().then(function (stage) {
        if (!stage || !state.match || state.match !== match || match.destroyed) return;
        state.match.stage = stage;
        stage.resize();
        applyStageToBoard(true);
        hideStageBlocker();
        match.beginMatch();
        IC.ui.updateHud(match.getState());
      });
    }
    startWhenStageIsLive();

    // Focus the canvas so keyboard aiming works immediately.
    window.setTimeout(function () {
      var canvas = IC.util.qs('#gameCanvas');
      if (canvas) canvas.focus({ preventScroll: true });
    }, 60);

    if (state.settings.music) IC.audio.startMusic();
    showFirstRunTip();
  }

  function disposeMatch() {
    if (state.match) {
      state.match.destroy();
      state.match = null;
    }
    state.paused = false;
    state.resultShown = false;
    state.resultVisible = false;
    state.resultScheduled = false;
    document.documentElement.classList.remove('modal-open');
    document.body.classList.remove('is-locked');
    IC.audio.stopMusic();
  }

  function showFirstRunTip() {
    if (state.settings.seenSettingsTip) return;
    updateSettings({ seenSettingsTip: true });
    IC.ui.toast('Hold on your pen to charge, drag to aim, release to launch.', 'i-info');
  }

  /* ------------------------------ match end ----------------------------- */
  function handleMatchEnd(result) {
    if (state.resultScheduled) return;
    state.resultScheduled = true;
    state.lastResult = result;
    var solo = state.lastConfig && state.lastConfig.mode === 'solo';
    if (solo && !state.resultRecorded) {
      state.resultRecorded = true;
      IC.store.recordResult(result.winnerId === 0);
    }
    IC.ui.showResultOverlay(result);
    state.resultVisible = true;
  }

  /* -------------------------------- pause ------------------------------- */
  function requestPause(reason) {
    if (!state.match) return;
    if (state.match.phase === 'matchEnd') return;
    if (state.paused) return;
    state.paused = true;
    state.match.pause(reason);
    IC.ui.showPauseOverlay(true, reason);
    IC.ui.updateHud(state.match.getState());
    if (reason === 'hidden') {
      IC.ui.toast('Paused automatically when the tab lost focus.', 'i-pause');
    }
  }

  function resumeMatch() {
    if (!state.match || !state.paused) return;
    state.paused = false;
    state.match.resume();
    IC.ui.showPauseOverlay(false);
    IC.ui.updateHud(state.match.getState());
    var canvas = IC.util.qs('#gameCanvas');
    if (canvas) canvas.focus({ preventScroll: true });
  }

  function restartMatch() {
    if (!state.match) return;
    state.paused = false;
    IC.ui.showPauseOverlay(false);
    IC.ui.hideResultOverlay();
    state.resultShown = false;
    state.resultVisible = false;
    state.resultScheduled = false;
    state.resultRecorded = false;
    state.lastResult = null;
    IC.ui.hideRoundBanner();
    state.match.restart();
    IC.ui.updateHud(state.match.getState());
    IC.ui.toast('Match restarted', 'i-check');
  }

  function rematch() {
    if (!state.lastConfig) {
      quitToMenu();
      return;
    }
    state.resultScheduled = false;
    state.resultRecorded = false;
    state.lastResult = null;
    IC.ui.hideResultOverlay();
    launchMatch(state.lastConfig);
  }

  function changeSetup() {
    if (state.match) state.match.destroy();
    state.match = null;
    state.paused = false;
    IC.ui.hideResultOverlay();
    IC.ui.showPauseOverlay(false);
    hideStage();
    IC.audio.stopMusic();
    window.setTimeout(function () { startSetup(); }, 120);
  }

  function quitToMenu() {
    disposeMatch();
    IC.ui.hideRoundBanner();
    IC.ui.hideResultOverlay();
    IC.ui.showPauseOverlay(false);
    hideStage();
    var target = IC.util.qs('[data-action="play"]');
    if (target) target.focus({ preventScroll: true });
  }

  /* Opening a panel mid-match pauses the desk first, so no key can reach the
     arena while a dialog owns the screen. */
  function openMatchModal(name, opener) {
    if (state.match && !state.paused && state.match.phase !== 'matchEnd') {
      requestPause('modal');
    }
    IC.ui.openModal(name, opener);
  }

  function openSettingsFromMatch(opener) {
    openMatchModal('settings', opener);
  }

  function openHowtoFromMatch(opener) {
    openMatchModal('howto', opener);
  }

  function isPaused() { return state.paused; }
  function currentState() { return state.match ? state.match.getState() : null; }

  /* --------------------------- global listeners ------------------------- */
  function initGlobalAudioUnlock() {
    var events = ['pointerdown', 'keydown', 'touchstart'];
    var once = function () {
      unlockAudio();
      events.forEach(function (type) {
        document.removeEventListener(type, once, true);
      });
    };
    events.forEach(function (type) {
      document.addEventListener(type, once, true);
    });
  }

  function initVisibilityGuard() {
    /* Losing the tab mid-match freezes physics; returning shows the pause card
       until the player explicitly continues. */
    document.addEventListener('visibilitychange', function () {
      if (document.hidden && state.match && !state.paused && state.match.phase !== 'matchEnd') {
        requestPause('hidden');
      }
    });
  }

  function initResize() {
    var timer = 0;
    var handle = function () {
      window.clearTimeout(timer);
      timer = window.setTimeout(function () {
        if (state.arena && state.stageOpen) state.arena.resize();
      }, 90);
    };
    window.addEventListener('resize', handle);
    window.addEventListener('orientationchange', handle);
    if (window.ResizeObserver && els.board) {
      var ro = new ResizeObserver(function () {
        if (state.arena && state.stageOpen) state.arena.resize();
      });
      ro.observe(els.board);
    }
  }

  function escapeGuard() {
    document.addEventListener('keydown', function (event) {
      var key = event.key;
      if (key !== 'Escape' && key !== 'p' && key !== 'P') return;
      if (IC.ui.isModalOpen()) return;    // modals own Escape while open
      if (!state.stageOpen) return;
      if (!state.match) return;
      if (state.match.phase === 'matchEnd') return;
      event.preventDefault();
      if (state.paused) {
        resumeMatch();
      } else {
        requestPause();
      }
    });
  }

  /* -------------------------------- boot -------------------------------- */
  function boot() {
    state.settings = IC.store.getSettings();
    applyMotionPreference();
    initGlobalAudioUnlock();

    els.stage = IC.util.qs('#stage');
    els.board = IC.util.qs('#board');

    if (IC.lobby) IC.lobby.init();

    IC.ui.init({
      getSettings: getSettings,
      updateSettings: updateSettings,
      getStats: getStats,
      resetStats: resetStats,
      sfx: sfx,
      shouldPlayIntro: shouldPlayIntro,
      markIntroSeen: markIntroSeen,
      startSetup: startSetup,
      launchMatch: launchMatch,
      launchOnlineMatch: launchOnlineMatch,
      requestPause: requestPause,
      resumeMatch: resumeMatch,
      restartMatch: restartMatch,
      rematch: rematch,
      changeSetup: changeSetup,
      quitToMenu: quitToMenu,
      openSettingsFromMatch: openSettingsFromMatch,
      openHowtoFromMatch: openHowtoFromMatch,
      toggleSound: toggleSound,
      applyMotionPreference: applyMotionPreference,
      storageAvailable: storageAvailable,
      isPaused: isPaused,
      currentState: currentState,
      getMatchArena: getMatchArena
    });

    syncStageSoundButton();
    initVisibilityGuard();
    initResize();
    escapeGuard();

    IC.ui.playIntro();
    IC.audio.configure(state.settings);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  /* Exposed for debugging in the console; not used by gameplay. */
  window.InkClash = {
    getState: function () { return state; },
    launch: launchMatch,
    launchOnlineMatch: launchOnlineMatch,
    getSettings: getSettings,
    quitToMenu: quitToMenu,
    pause: requestPause,
    resume: resumeMatch,
    restart: restartMatch,
    rematch: rematch,
    quit: quitToMenu,
    retryStage3D: retryStage
  };
})(window.IC);
