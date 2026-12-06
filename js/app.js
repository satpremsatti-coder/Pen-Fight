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

  /* ------------------------------- 3D stage ------------------------------ */
  /* The classroom scene loads once, behind a small overlay, and every match
     afterwards reuses it. If WebGL or an asset is unavailable the original
     canvas battle is used instead, so nothing is ever gated on 3D. */
  function ensureStage() {
    if (state.stage && state.stage.ready) return Promise.resolve(state.stage);
    if (state.stagePromise) return state.stagePromise;
    if (!IC.Stage3D || !IC.Stage3D.webglAvailable()) {
      state.stageFailed = true;
      return Promise.reject(new Error('WebGL unavailable'));
    }
    var host = IC.util.qs('#stage3d');
    var loading = IC.util.qs('#stage3dLoading');
    if (!host) return Promise.reject(new Error('No stage host'));
    if (loading) {
      loading.hidden = false;
      var text = loading.querySelector('.stage3d-loading__text');
      if (text) text.textContent = 'Setting the classroom…';
    }
    var stage = IC.Stage3D.create();
    state.stagePromise = stage.load(function (progress, key) {
      if (!loading) return;
      var text2 = loading.querySelector('.stage3d-loading__text');
      if (text2) {
        text2.textContent = key === 'room'
          ? 'Arranging the desks…'
          : 'Unpacking the pens…';
      }
    }).then(function () {
      stage.mount(host);
      state.stage = stage;
      if (loading) loading.hidden = true;
      return stage;
    }).catch(function (err) {
      if (loading) loading.hidden = true;
      state.stageFailed = true;
      state.stageError = (err && err.message) || 'unknown error';
      /* Never fail silently: if the classroom cannot load, say why once and
         keep playing on the canvas arena. */
      if (window.console && console.warn) {
        console.warn('[INK CLASH] classroom unavailable (' + state.stageError + ') — using the canvas arena');
      }
      IC.ui.toast('3D classroom unavailable (' + state.stageError + ') — playing on the canvas arena', 'i-info');
      return null;
    });
    return state.stagePromise;
  }

  /* The 2D canvas is an opaque bitmap layered above the WebGL canvas, so it has
     to be wiped the moment 3D takes over -- otherwise the last frame the canvas
     renderer drew stays on screen and hides the classroom completely. */
  function clearBoardCanvas() {
    var renderer = state.renderer;
    if (!renderer) return;
    var canvas = renderer.canvas;
    var ctx = renderer.ctx;
    if (!canvas || !ctx) return;
    try {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    } catch (e) { /* a cleared canvas is best-effort, never fatal */ }
  }

  function applyStageToBoard(stage) {
    var board = IC.util.qs('#board');
    if (!board) return;
    var live = !!(stage && stage.ready);
    board.classList.toggle('is-3d', live);
    if (live) clearBoardCanvas();
  }

  function createRenderer() {
    if (state.renderer) return state.renderer;
    var canvas = IC.util.qs('#gameCanvas');
    if (!canvas) return null;
    state.renderer = IC.render.createRenderer(canvas);
    return state.renderer;
  }

  function launchMatch(config) {
    unlockAudio();
    disposeMatch();
    var renderer = createRenderer();
    if (!renderer) {
      IC.ui.toast('The arena could not start in this browser.', 'i-info');
      return;
    }
    state.lastConfig = config;
    showStage();
    IC.render.resize(renderer);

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

    if (state.stage && state.stage.ready) {
      match.stage = state.stage;
      match.stage.resize();
    }
    applyStageToBoard(state.stage);
    /* Load the classroom the first time the arena is used. Until it is ready
       the canvas renderer draws the match, so the first frame is never blank. */
    ensureStage().then(function (stage) {
      if (!stage || !state.match || state.match.destroyed) {
        applyStageToBoard(stage);
        return;
      }
      state.match.stage = stage;
      applyStageToBoard(stage);
      stage.resize();
    });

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
    match.beginMatch();
    IC.ui.updateHud(match.getState());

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
        if (state.renderer && state.stageOpen) {
          IC.render.resize(state.renderer);
        }
      }, 90);
    };
    window.addEventListener('resize', handle);
    window.addEventListener('orientationchange', handle);
    if (window.ResizeObserver && els.board) {
      var ro = new ResizeObserver(function () {
        if (state.renderer && state.stageOpen) IC.render.resize(state.renderer);
        if (state.stage && state.stage.ready) {
          state.stage.resize();
          clearBoardCanvas();
        }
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
    pause: requestPause,
    resume: resumeMatch,
    restart: restartMatch,
    rematch: rematch,
    quit: quitToMenu
  };
})(window.IC);
