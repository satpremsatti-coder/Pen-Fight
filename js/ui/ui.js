/* ==========================================================================
   INK CLASH — interface layer
   Intro sequence, navigation, modals (settings / instructions / setup),
   toasts and the match HUD. All listeners are registered once on init.
   ========================================================================== */
(function (IC) {
  'use strict';

  var U = IC.util;
  var C = IC.content;

  var app = null;                  // injected from app.js
  var els = {};
  var openModal = null;            // name of the currently open modal
  var lastFocus = null;
  var modalListeners = [];
  var toastTimer = 0;
  var hudCache = {};
  var audioUnlocked = false;

  /* ======================================================================
     Small helpers
     ====================================================================== */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function on(target, type, handler, opts) {
    if (!target) return;
    target.addEventListener(type, handler, opts);
    modalListeners.push(function () { target.removeEventListener(type, handler, opts); });
  }

  function toast(message, icon) {
    if (!els.toastStack) return;
    var node = document.createElement('div');
    node.className = 'toast';
    if (icon) {
      node.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#' + icon + '"></use></svg>';
    }
    var text = document.createElement('span');
    text.textContent = message;
    node.appendChild(text);
    els.toastStack.appendChild(node);
    window.clearTimeout(toastTimer);
    window.setTimeout(function () {
      node.classList.add('is-leaving');
      window.setTimeout(function () {
        if (node.parentNode) node.parentNode.removeChild(node);
      }, 300);
    }, 2600);
    while (els.toastStack.children.length > 3) {
      els.toastStack.removeChild(els.toastStack.firstChild);
    }
  }

  /* In-panel confirmation so settings changes are announced without a toast. */
  function showNote(text) {
    if (!els.settingsNote) return;
    els.settingsNote.textContent = text;
    window.clearTimeout(showNote.timer);
    showNote.timer = window.setTimeout(function () {
      if (els.settingsNote) {
        els.settingsNote.textContent = app.storageAvailable()
          ? 'Preferences save automatically on this device.'
          : 'Storage is unavailable — settings apply for this session only.';
      }
    }, 2400);
  }

  /* ======================================================================
     Intro sequence
     ====================================================================== */
  function playIntro() {
    var root = document.documentElement;
    var intro = els.intro;
    var reduce = app.getSettings().reducedMotion || U.prefersReducedMotion();
    window.clearTimeout(window.__icIntroFailsafe);
    root.classList.remove('intro-pending');

    if (!intro) {
      root.classList.remove('intro-playing');
      return;
    }

    if (!app.shouldPlayIntro()) {
      intro.classList.add('is-finished');
      window.setTimeout(finishIntro, 10);
      return;
    }

    root.classList.add('intro-playing');
    intro.classList.add('is-playing');

    var finished = false;
    var cleanupTimer = 0;

    function finishIntro() {
      if (finished) return;
      finished = true;
      document.removeEventListener('keydown', onIntroKey);
      document.removeEventListener('pointerdown', onIntroPointer);
      intro.classList.add('is-finished');
      root.classList.remove('intro-playing');
      app.markIntroSeen();
      cleanupTimer = window.setTimeout(function () {
        if (intro && intro.parentNode) intro.parentNode.removeChild(intro);
        root.classList.remove('intro-pending');
      }, reduce ? 320 : 1000);
      if (!reduce) revealPage();
      else revealPage();
    }

    function onIntroKey(event) {
      if (event.key === 'Escape' || event.key === ' ' || event.key === 'Enter') {
        event.preventDefault();
        finishIntro();
      }
    }
    function onIntroPointer() { finishIntro(); }

    els.introSkip && els.introSkip.addEventListener('click', function (e) {
      e.stopPropagation();
      finishIntro();
    });
    intro.addEventListener('click', finishIntro);
    document.addEventListener('keydown', onIntroKey);
    document.addEventListener('pointerdown', onIntroPointer);

    window.setTimeout(finishIntro, reduce ? 1500 : 3600);
    window.__icIntroCleanup = function () {
      window.clearTimeout(cleanupTimer);
      document.removeEventListener('keydown', onIntroKey);
      document.removeEventListener('pointerdown', onIntroPointer);
      if (intro && intro.parentNode) intro.parentNode.removeChild(intro);
      root.classList.remove('intro-playing', 'intro-pending');
    };
  }

  /* Reveal-on-scroll for the marketing sections. */
  function initReveal() {
    var groups = [
      ['.hero-title-col', '.hero-desc-col', '.hero-media-wrapper'],
      ['.section-header-split > *', '.feature-card', '.cta-banner']
    ];
    if (U.prefersReducedMotion() || app.getSettings().reducedMotion) {
      $$('.motion-reveal').forEach(function (el) { el.classList.add('motion-visible'); });
      return;
    }
    var order = 0;
    groups.forEach(function (selectors) {
      $$(selectors.join(',')).forEach(function (el) {
        if (!el.classList.contains('motion-reveal')) el.classList.add('motion-reveal');
        el.style.setProperty('--motion-delay', Math.min(order * 75, 360) + 'ms');
        order++;
      });
    });
    if (!('IntersectionObserver' in window)) {
      $$('.motion-reveal').forEach(function (el) { el.classList.add('motion-visible'); });
      return;
    }
    document.documentElement.classList.add('motion-ready');
    var observer = new IntersectionObserver(function (entries, obs) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('motion-visible');
        obs.unobserve(entry.target);
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -45px 0px' });
    $$('.motion-reveal').forEach(function (el) { observer.observe(el); });
  }

  function revealPage() {
    $$('.motion-reveal').forEach(function (el, i) {
      if (i < 4) el.classList.add('motion-visible');
    });
  }

  function initScrollState() {
    var ticking = false;
    function update() {
      var max = document.documentElement.scrollHeight - window.innerHeight;
      var progress = max > 0 ? window.scrollY / max : 0;
      document.documentElement.style.setProperty('--page-progress', progress.toFixed(4));
      document.documentElement.classList.toggle('has-scrolled', window.scrollY > 16);
      ticking = false;
    }
    on(window, 'scroll', function () {
      if (ticking) return;
      ticking = true;
      window.requestAnimationFrame(update);
    }, { passive: true });
    update();
  }

  /* ======================================================================
     Navigation
     ====================================================================== */
  function closeMobileMenu() {
    if (!els.mobileMenu) return;
    els.mobileMenu.hidden = true;
    els.menuToggle.setAttribute('aria-expanded', 'false');
    els.menuToggle.setAttribute('aria-label', 'Open menu');
  }

  function initNav() {
    on(els.menuToggle, 'click', function () {
      var open = els.mobileMenu.hidden;
      els.mobileMenu.hidden = !open;
      els.menuToggle.setAttribute('aria-expanded', String(open));
      els.menuToggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
      app.sfx('ui');
    });
    on(document, 'click', function (event) {
      if (!els.mobileMenu || els.mobileMenu.hidden) return;
      var inside = els.mobileMenu.contains(event.target) || els.menuToggle.contains(event.target);
      if (!inside) closeMobileMenu();
    });
    window.addEventListener('resize', function () {
      if (window.innerWidth > 860) closeMobileMenu();
    });
  }

  /* ======================================================================
     Modals
     ====================================================================== */
  var FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

  function modalEl(name) {
    return document.querySelector('[data-modal="' + name + '"]');
  }

  function focusables(root) {
    return $$(FOCUSABLE, root).filter(function (el) {
      return el.offsetParent !== null || el === document.activeElement;
    });
  }

  function openModalByName(name, opener) {
    var backdrop = modalEl(name);
    if (!backdrop) return;
    if (openModal) closeModal({ restore: false, silent: true });
    lastFocus = opener || document.activeElement;
    backdrop.hidden = false;
    openModal = name;
    document.documentElement.classList.add('modal-open');
    document.body.classList.add('is-locked');
    closeMobileMenu();
    /* Open synchronously, not on requestAnimationFrame. While the 3D classroom
       is loading, rAF can be starved for a second or more; the backdrop was
       already laid out at full size but still visibility:hidden, so the setup
       dialog looked open while every click fell straight through it to the
       page behind. Forcing a reflow keeps the fade while making it usable now. */
    void backdrop.offsetHeight;
    backdrop.classList.add('is-open');
    (function () {
      var card = $('.modal-card', backdrop);
      if (card) {
        var first = focusables(card)[0];
        if (name === 'settings') {
          first = $('#volumeRange', card) || first;
        }
        (first || card).focus({ preventScroll: true });
      }
      if (name === 'setup') refreshSetupUI();
      if (name === 'settings') refreshSettingsUI();
    })();
    app.sfx('ui');
  }

  function closeModal(options) {
    var opts = options || {};
    var name = openModal;
    if (!name) return;
    var backdrop = modalEl(name);
    openModal = null;
    if (backdrop) {
      backdrop.classList.remove('is-open');
      window.setTimeout(function () {
        var stillOpen = openModal === name;
        if (!stillOpen) backdrop.hidden = true;
      }, 260);
    }
    document.documentElement.classList.remove('modal-open');
    document.body.classList.remove('is-locked');
    if (opts.restore !== false) {
      var target = lastFocus && document.contains(lastFocus) ? lastFocus : els.playButtons[0];
      if (target && target.focus) {
        window.setTimeout(function () { target.focus({ preventScroll: true }); }, 30);
      }
    }
    if (!opts.silent) app.sfx('uiBack');
    lastFocus = null;
  }

  function trapFocus(event) {
    if (!openModal || event.key !== 'Tab') return;
    var backdrop = modalEl(openModal);
    if (!backdrop) return;
    var card = $('.modal-card', backdrop);
    var list = focusables(card);
    if (!list.length) return;
    var first = list[0];
    var last = list[list.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function initModals() {
    $$('.modal-backdrop').forEach(function (backdrop) {
      backdrop.addEventListener('click', function (event) {
        if (event.target === backdrop) closeModal();
      });
    });

    on(document, 'keydown', function (event) {
      if (openModal) {
        if (event.key === 'Escape') {
          event.preventDefault();
          closeModal();
          return;
        }
        trapFocus(event);
      }
    });

    /* Global delegated clicks for data-action buttons. */
    on(document, 'click', function (event) {
      var trigger = event.target.closest ? event.target.closest('[data-action]') : null;
      if (!trigger) return;
      var action = trigger.getAttribute('data-action');
      handleAction(action, trigger, event);
    });
  }

  function handleAction(action, trigger, event) {
    switch (action) {
      case 'play':
        app.sfx('ui');
        if (openModal) closeModal({ restore: false });
        app.startSetup();
        break;
      case 'howto':
        app.sfx('ui');
        openModalByName('howto', trigger);
        break;
      case 'settings':
        app.sfx('ui');
        openModalByName('settings', trigger);
        break;
      case 'settings-from-match':
        app.sfx('ui');
        app.openSettingsFromMatch(trigger);
        break;
      case 'howto-from-match':
        app.sfx('ui');
        app.openHowtoFromMatch(trigger);
        break;
      case 'close':
        closeModal();
        break;
      case 'toggle-sound':
        app.toggleSound();
        break;
      case 'pause':
        app.requestPause();
        break;
      case 'resume':
        app.resumeMatch();
        break;
      case 'restart':
        app.restartMatch();
        break;
      case 'rematch':
        app.rematch();
        break;
      case 'change-setup':
        app.changeSetup();
        break;
      case 'quit':
        app.quitToMenu();
        break;
      case 'retry-stage':
        app.retryStage3D();
        break;
      case 'setup-next':
        handleSetupNext();
        break;
      case 'setup-back':
        setSetupStep(setupStep - 1, true);
        app.sfx('uiBack');
        break;
      case 'reset-stats':
        app.resetStats();
        refreshSettingsUI();
        toast('Stats cleared', 'i-check');
        break;
      case 'skip-intro':
        if (window.__icIntroCleanup) window.__icIntroCleanup();
        break;
      default:
        break;
    }
  }

  /* ======================================================================
     Settings panel
     ====================================================================== */
  function switchNodes() {
    return {
      sound: $('[data-setting="sound"]'),
      music: $('[data-setting="music"]'),
      reducedMotion: $('[data-setting="reducedMotion"]')
    };
  }

  function paintSwitch(node, value) {
    if (!node) return;
    node.setAttribute('aria-checked', String(!!value));
  }

  function refreshSettingsUI() {
    var settings = app.getSettings();
    var nodes = switchNodes();
    paintSwitch(nodes.sound, settings.sound);
    paintSwitch(nodes.music, settings.music);
    paintSwitch(nodes.reducedMotion, settings.reducedMotion);

    var range = els.volumeRange;
    if (range) {
      var value = Math.round(settings.volume * 100);
      range.value = String(value);
      els.volumeOut.textContent = value + '%';
      range.style.setProperty('--range-fill', value + '%');
      range.setAttribute('aria-valuetext', value + ' percent');
    }
    if (els.difficultySelect) els.difficultySelect.value = settings.difficulty;

    var stats = app.getStats();
    if (els.statWins) els.statWins.textContent = String(stats.wins);
    if (els.statLosses) els.statLosses.textContent = String(stats.losses);
    if (els.statStreak) els.statStreak.textContent = String(stats.bestStreak);
  }

  function initSettings() {
    var nodes = switchNodes();
    on(nodes.sound, 'click', function () {
      var wasOn = app.getSettings().sound;
      app.updateSettings({ sound: !wasOn });
      refreshSettingsUI();
      if (!wasOn) app.sfx('collide', 0.35);
      showNote(app.getSettings().sound ? 'Sound effects on' : 'Sound effects off');
    });
    on(nodes.music, 'click', function () {
      var wasOn = app.getSettings().music;
      app.updateSettings({ music: !wasOn });
      refreshSettingsUI();
      app.sfx('ui');
      showNote(app.getSettings().music ? 'Ambient music on' : 'Ambient music off');
    });
    on(nodes.reducedMotion, 'click', function () {
      var wasOn = app.getSettings().reducedMotion;
      app.updateSettings({ reducedMotion: !wasOn });
      refreshSettingsUI();
      app.sfx('ui');
      showNote(app.getSettings().reducedMotion ? 'Reduced motion on' : 'Full motion restored');
    });

    if (els.volumeRange) {
      on(els.volumeRange, 'input', function () {
        var value = Number(els.volumeRange.value);
        els.volumeOut.textContent = value + '%';
        els.volumeRange.style.setProperty('--range-fill', value + '%');
        els.volumeRange.setAttribute('aria-valuetext', value + ' percent');
        app.updateSettings({ volume: value / 100 });
      });
      on(els.volumeRange, 'change', function () {
        app.sfx('collide', 0.4);
        refreshSettingsUI();
      });
    }

    on(els.difficultySelect, 'change', function () {
      app.updateSettings({ difficulty: els.difficultySelect.value });
      app.sfx('ui');
    });

    if (els.settingsNote) els.settingsNote.textContent = app.storageAvailable()
      ? 'Preferences save automatically on this device.'
      : 'Storage is unavailable — settings apply for this session only.';
  }

  /* ======================================================================
     Match setup
     ====================================================================== */
  var setupStep = 1;
  var setupState = {
    mode: 'solo',
    difficulty: 'medium',
    p1: 'gel',
    p2: 'fountain',
    arena: 'wood',
    p1Touched: false,
    p2Touched: false
  };

  function buildPenOptions(container, playerId) {
    if (!container) return;
    container.innerHTML = '';
    C.PENS.forEach(function (pen, index) {
      var label = document.createElement('label');
      label.className = 'pen-option';
      label.setAttribute('data-pen-option', pen.id);

      var input = document.createElement('input');
      input.type = 'radio';
      input.name = 'pen' + playerId;
      input.value = pen.id;
      input.setAttribute('aria-label', pen.name + ', ' + pen.tagline);

      var card = document.createElement('span');
      card.className = 'pen-card';
      card.innerHTML = '<span class="pen-thumb">' + C.penSvg(pen, { ns: playerId + '-' + pen.id }) + '</span>' +
        '<span class="pen-name">' + pen.name + '</span>' +
        '<span class="pen-trait">' + pen.tagline + '</span>';

      label.appendChild(input);
      label.appendChild(card);
      container.appendChild(label);

      input.addEventListener('focus', function () { showPenStats(pen.id, playerId); });
      input.addEventListener('change', function () {
        if (playerId === 1) {
          setupState.p1 = pen.id;
          setupState.p1Touched = true;
          app.updateSettings({ penId: pen.id });
        } else {
          setupState.p2 = pen.id;
          setupState.p2Touched = true;
        }
        showPenStats(pen.id, playerId);
        refreshSetupUI();
        app.sfx('ui');
      });
    });
  }

  function showPenStats(penId, playerId) {
    var pen = C.getPen(penId);
    if (!els.statPanelTitle) return;
    els.statPanelTitle.textContent = pen.name + (playerId === 2 ? ' · opponent' : '');
    els.statPanelTag.textContent = pen.tagline;
    els.statNote.textContent = pen.blurb;
    if (!els.statBars) return;
    var keys = [
      { key: 'speed', label: 'Speed', value: pen.stats.speed },
      { key: 'power', label: 'Power', value: pen.stats.power },
      { key: 'handling', label: 'Handling', value: pen.stats.handling },
      { key: 'resilience', label: 'Resilience', value: pen.stats.resilience }
    ];
    els.statBars.innerHTML = keys.map(function (stat) {
      return '<div class="stat-bar">' +
        '<span class="stat-bar-label">' + stat.label + '</span>' +
        '<span class="stat-bar-track"><span class="stat-bar-fill" style="width:' + stat.value + '%"></span></span>' +
        '<span class="stat-bar-value">' + stat.value + '</span>' +
        '</div>';
    }).join('');
  }

  function buildArenaOptions() {
    if (!els.arenaGrid) return;
    els.arenaGrid.innerHTML = '';
    C.ARENAS.forEach(function (arena) {
      var label = document.createElement('label');
      label.className = 'arena-option';
      var input = document.createElement('input');
      input.type = 'radio';
      input.name = 'arena';
      input.value = arena.id;
      input.setAttribute('aria-label', arena.name + '. ' + arena.desc);
      var card = document.createElement('span');
      card.className = 'arena-card';
      card.innerHTML =
        '<span class="arena-preview">' + C.arenaSvg(arena) + '</span>' +
        '<span class="arena-name">' + arena.name + '</span>' +
        '<span class="arena-desc">' + arena.desc + '</span>' +
        '<span class="arena-tags">' + arena.tags.map(function (tag) {
          return '<span class="arena-tag">' + tag + '</span>';
        }).join('') + '</span>';
      label.appendChild(input);
      label.appendChild(card);
      els.arenaGrid.appendChild(label);

      input.addEventListener('change', function () {
        setupState.arena = arena.id;
        app.updateSettings({ arenaId: arena.id });
        refreshSetupUI();
        app.sfx('ui');
      });
    });
  }

  function updateSetupDifficulty() {
    var solo = setupState.mode === 'solo';
    if (els.difficultySet) els.difficultySet.hidden = !solo;
    if (els.playerTwoLegend) {
      els.playerTwoLegend.textContent = solo ? 'Opponent (AI)' : 'Player 2';
    }
    $$('#penGrid2 input').forEach(function (input) {
      var option = input.closest('.pen-option');
      if (option) option.classList.toggle('is-locked', solo);
    });
    if (els.difficultyHelp) els.difficultyHelp.textContent = C.getDifficulty(setupState.difficulty).help;
  }

  function refreshSetupUI() {
    if (els.setupBody) {
      $$('[data-step-panel]').forEach(function (panel) {
        panel.hidden = Number(panel.getAttribute('data-step-panel')) !== setupStep;
      });
      $$('[data-step-dot]').forEach(function (dot) {
        var step = Number(dot.getAttribute('data-step-dot'));
        dot.classList.toggle('is-active', step === setupStep);
        dot.classList.toggle('is-done', step < setupStep);
      });
    }
    if (els.setupBack) els.setupBack.hidden = setupStep === 1;
    if (els.setupNext) {
      els.setupNext.innerHTML = (setupStep === 3 ? 'Start match' : 'Continue') +
        '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use href="' +
        (setupStep === 3 ? '#i-play' : '#i-arrow') + '"></use></svg>';
    }

    var solo = setupState.mode === 'solo';
    var p1 = C.getPen(setupState.p1);
    var p2 = C.getPen(setupState.p2);
    if (els.setupSummary) {
      els.setupSummary.textContent = setupStep === 3
        ? p1.name + ' vs. ' + p2.name + ' · ' + C.getArena(setupState.arena).name
        : (solo ? 'Solo · ' + C.getDifficulty(setupState.difficulty).label : 'Two players') +
          ' · ' + p1.name + ' vs. ' + (solo ? 'AI ' + p2.name : p2.name);
    }

    updateSetupDifficulty();

    $$('input[name="difficulty"]').forEach(function (input) {
      input.checked = input.value === setupState.difficulty;
    });
    $$('input[name="mode"]').forEach(function (input) {
      input.checked = input.value === setupState.mode;
    });
    $$('#penGrid1 input').forEach(function (input) {
      input.checked = input.value === setupState.p1;
    });
    $$('#penGrid2 input').forEach(function (input) {
      input.checked = input.value === setupState.p2;
    });
    $$('input[name="arena"]').forEach(function (input) {
      input.checked = input.value === setupState.arena;
    });
    showPenStats(setupState.p1, 1);
  }

  function setSetupStep(step, keepFocus) {
    setupStep = U.clamp(step, 1, 3);
    refreshSetupUI();
    if (keepFocus) {
      var panel = $('[data-step-panel="' + setupStep + '"]');
      var heading = panel ? $('.setup-step-title', panel) : null;
      if (heading) {
        heading.setAttribute('tabindex', '-1');
        heading.focus({ preventScroll: true });
      }
    }
  }

  function handleSetupNext() {
    if (setupStep < 3) {
      setSetupStep(setupStep + 1, true);
      app.sfx('ui');
      return;
    }
    /* Online rooms are not a local match: hand off to the lobby, which will
       launch the shared match once the host starts it. */
    if (setupState.mode === 'online') {
      closeModal({ restore: false, silent: true });
      if (IC.lobby) IC.lobby.open();
      return;
    }

    var config = {
      mode: setupState.mode,
      difficulty: setupState.difficulty,
      p1: setupState.p1,
      p2: setupState.p2,
      arena: setupState.arena
    };
    closeModal({ restore: false, silent: true });
    app.launchMatch(config);
  }

  function initSetup() {
    buildPenOptions(els.penGrid1, 1);
    buildPenOptions(els.penGrid2, 2);
    buildArenaOptions();

    on($('#modeGroup'), 'change', function (event) {
      if (event.target.name !== 'mode') return;
      setupState.mode = event.target.value;
      refreshSetupUI();
      app.sfx('ui');
    });

    on(document.querySelector('.segmented'), 'change', function (event) {
      if (event.target.name !== 'difficulty') return;
      setupState.difficulty = event.target.value;
      app.updateSettings({ difficulty: setupState.difficulty });
      refreshSetupUI();
      app.sfx('ui');
    });

    /* P2 card first option is preselected when opening the panel. */
    els.playerTwoFieldset = $('#playerTwoFieldset');
    els.playerTwoLegend = $('#playerTwoLegend');
    els.difficultySet = $('#difficultySet');
  }

  function openSetupPanel() {
    var settings = app.getSettings();
    setupState.mode = 'solo';
    setupState.difficulty = settings.difficulty;
    setupState.p1 = setupState.p1Touched ? setupState.p1 : settings.penId;
    if (!setupState.p2Touched || setupState.p2 === setupState.p1) {
      setupState.p2 = setupState.p1 === 'fountain' ? 'gel' : 'fountain';
      setupState.p2Touched = false;
    }
    setupState.arena = settings.arenaId;
    setupStep = 1;
    refreshSetupUI();
    openModalByName('setup', document.activeElement);
  }

  /* ======================================================================
     HUD
     ====================================================================== */
  function setBar(id, pct, textId, label) {
    var bar = $(id);
    var text = $(textId);
    if (bar) {
      bar.style.width = Math.max(0, Math.min(100, pct)) + '%';
      bar.classList.toggle('is-low', pct <= 30);
    }
    if (text) text.textContent = (label == null ? Math.round(pct) : label) + '%';
  }

  /* The board could not get a 3D classroom, so there is no match to report.
     Neutralise the scoreboard instead of leaving it reading 100% / 1:30 and
     "aim & launch", which makes a dead board look like a stalled match. */
  var TEAM_COLORS = ['#173f84', '#e8663d', '#2f8f5b', '#8b5cf6'];

  /* Rooms with more than two teams get a compact per-team ink strip; a 1v1
     duel keeps the classic two-card scoreboard and hides this entirely. */
  function renderTeamStrip(state) {
    var strip = els.teamStrip;
    if (!strip) return;
    var health = state && state.health ? state.health : [];
    if (!state || health.length <= 2) {
      strip.hidden = true;
      strip.innerHTML = '';
      return;
    }
    strip.hidden = false;
    var html = '';
    for (var i = 0; i < health.length; i++) {
      var pen = state.pens[i] || {};
      var alive = health[i] > 0;
      var cls = 'team-chip'
        + (state.activePlayer === i ? ' is-active' : '')
        + (alive ? '' : ' is-out');
      html += '<div class="' + cls + '">'
        + '<span class="team-chip__dot" style="background:' + TEAM_COLORS[i % TEAM_COLORS.length] + '"></span>'
        + '<span class="team-chip__name">' + (pen.short || pen.name || ('P' + (i + 1))) + '</span>'
        + '<span class="team-chip__ink">' + (alive ? Math.round(health[i]) + '%' : 'OUT') + '</span>'
        + '</div>';
    }
    strip.innerHTML = html;
  }

  function hudStandby() {
    if (els.fighterRole1) els.fighterRole1.textContent = 'Player 1';
    if (els.fighterRole2) els.fighterRole2.textContent = 'Waiting';
    setBar('#health1', 0, '#fighterPct1');
    setBar('#health2', 0, '#fighterPct2');
    if (els.score1) els.score1.textContent = '0';
    if (els.score2) els.score2.textContent = '0';
    if (els.roundScore) els.roundScore.textContent = '0 – 0';
    if (els.roundLabel) els.roundLabel.textContent = 'Not started';
    if (els.roundTimer) { els.roundTimer.textContent = '--:--'; els.roundTimer.classList.remove('is-urgent'); }
    if (els.roundMode) els.roundMode.textContent = 'No match';
    if (els.hudTurnText) els.hudTurnText.textContent = 'The classroom could not load';
    if (els.turnDot) els.turnDot.className = 'turn-dot is-neutral';
    if (els.teamStrip) { els.teamStrip.hidden = true; els.teamStrip.innerHTML = ''; }
  }

  function updateHud(state) {
    if (!state) return;

    var compact = IC.ui.isCompact ? IC.ui.isCompact() : window.innerWidth < 480;
    var nameFor = function (pen) { return compact ? pen.short : pen.name; };
    if (els.fighterName1) {
      els.fighterName1.textContent = nameFor(state.pens[0]);
      els.fighterName1.title = state.pens[0].name;
    }
    if (els.fighterName2) {
      els.fighterName2.textContent = nameFor(state.pens[1]);
      els.fighterName2.title = state.pens[1].name;
    }
    if (els.fighterRole1) els.fighterRole1.textContent = 'Player 1';
    if (els.fighterRole2) {
      els.fighterRole2.textContent = state.isAI ? 'AI · ' + app.getSettings().difficulty : 'Player 2';
    }
    setBar('#health1', state.health[0], '#fighterPct1');
    setBar('#health2', state.health[1], '#fighterPct2');

    if (els.fighterCard1) paintFighterCard(els.fighterCard1, state, 0);
    if (els.fighterCard2) paintFighterCard(els.fighterCard2, state, 1);
    renderTeamStrip(state);

    if (els.score1) els.score1.textContent = String(state.scores[0] || 0);
    if (els.score2) els.score2.textContent = String(state.scores[1] || 0);
    if (els.roundScore) {
      /* 1v1 reads as "0 – 0"; a four-team room shows who leads. */
      els.roundScore.textContent = state.scores.length > 2
        ? 'To ' + Math.max.apply(null, state.scores)
        : (state.scores[0] || 0) + ' – ' + (state.scores[1] || 0);
    }
    if (els.roundLabel) els.roundLabel.textContent = 'Round ' + state.round;
    if (els.roundTimer) {
      els.roundTimer.textContent = U.formatClock(state.roundTime);
      els.roundTimer.classList.toggle('is-urgent', state.roundTime <= 15 && state.health[0] > 0);
    }

    var diff = app.getSettings().difficulty;
    if (els.roundMode) {
      els.roundMode.textContent = state.isAI
        ? 'AI · ' + C.getDifficulty(diff).label
        : 'Local 2P';
    }
    if (els.stageMode) {
      els.stageMode.textContent = (state.isAI ? 'Solo · ' + C.getDifficulty(diff).label : 'Local 2P') +
        ' · ' + C.getArena(app.getMatchArena()).name;
    }

    /* Turn chip */
    var turnText = '';
    var dotClass = '';
    if (state.phase === 'countdown') {
      turnText = 'Get ready';
      dotClass = 'is-neutral';
    } else if (state.phase === 'flying') {
      turnText = 'Pens in motion';
      dotClass = 'is-neutral';
    } else if (state.phase === 'roundEnd') {
      turnText = 'Round complete';
      dotClass = 'is-neutral';
    } else if (state.phase === 'matchEnd') {
      turnText = 'Match complete';
      dotClass = 'is-neutral';
    } else if (state.paused) {
      turnText = 'Paused';
      dotClass = 'is-neutral';
    } else if (state.activePlayer === 0) {
      turnText = 'Player 1 · pull back to shoot';
      dotClass = '';
    } else {
      turnText = state.isAI ? 'AI is aiming' : 'Player 2 · pull back to shoot';
      dotClass = 'is-p2';
    }
    if (els.hudTurnText) els.hudTurnText.textContent = turnText;
    if (els.turnDot) els.turnDot.className = 'turn-dot ' + dotClass;

    /* Charge meter */
    var showCharge = state.phase === 'charging' && !state.paused;
    if (els.chargeWidget) els.chargeWidget.hidden = !showCharge;
    if (showCharge) {
      var pct = Math.round(state.charge * 100);
      if (els.chargeFill) els.chargeFill.style.width = pct + '%';
      if (els.chargeValue) els.chargeValue.textContent = pct + '%';
    }

    /* Countdown */
    if (els.countdown) {
      var active = state.phase === 'countdown' && !state.paused;
      els.countdown.classList.toggle('is-active', active);
      els.countdown.hidden = !active;
      if (active) {
        var val = state.countdown > 0 ? String(state.countdown) : 'GO';
        if (els.countdownValue.textContent !== val) {
          els.countdownValue.textContent = val;
          els.countdownValue.classList.remove('is-ticking');
          // force reflow to restart the pop animation
          void els.countdownValue.offsetWidth;
          els.countdownValue.classList.add('is-ticking');
          els.countdownValue.classList.toggle('is-go', val === 'GO');
        }
      }
    }

    /* Status line for assistive tech */
    if (els.stageStatus) {
      var line;
      if (state.paused) line = 'Match paused';
      else if (state.phase === 'countdown') line = 'Round ' + state.round + ' starting in ' + state.countdown;
      else if (state.phase === 'flying') line = 'Pens in motion';
      else if (state.phase === 'roundEnd') line = 'Round complete';
      else if (state.phase === 'matchEnd') line = 'Match complete';
      else if (state.activePlayer === 0) line = 'Round ' + state.round + ' · player 1 to launch';
      else line = 'Round ' + state.round + ' · ' + (state.isAI ? 'AI' : 'player 2') + ' to launch';
      if (els.stageStatus.textContent !== line) els.stageStatus.textContent = line;
    }
  }

  function paintFighterCard(card, state, playerId) {
    card.classList.toggle('is-active', !state.paused && state.activePlayer === playerId &&
      (state.phase === 'aiming' || state.phase === 'charging'));
    card.classList.toggle('is-out', !state.alive[playerId]);
  }

  /* ======================================================================
     Pause / result overlays (inside the arena)
     ====================================================================== */
  function showPauseOverlay(show, reason) {
    if (!els.pauseOverlay) return;
    if (show) {
      els.pauseOverlay.hidden = false;
      window.requestAnimationFrame(function () {
        els.pauseOverlay.classList.add('is-open');
        var card = $('.overlay-card', els.pauseOverlay);
        if (card) card.focus({ preventScroll: true });
      });
      if (els.pauseSub) {
        els.pauseSub.textContent = reason === 'hidden'
          ? 'You switched tabs, so the desk was paused automatically.'
          : 'The desk is frozen exactly where you left it.';
      }
    } else {
      els.pauseOverlay.classList.remove('is-open');
      window.setTimeout(function () {
        if (app.isPaused()) return;
        els.pauseOverlay.hidden = true;
      }, 220);
    }
  }

  function showResultOverlay(result) {
    if (!els.resultOverlay || !result) return;
    var state = app.currentState();
    var solo = state && state.isAI;
    var playerWon = result.playerWon;
    var isDraw = result.winnerId === null || result.winnerId === undefined;

    var kicker = els.resultKicker;
    kicker.classList.remove('is-win', 'is-loss');
    if (solo) {
      if (isDraw) { kicker.textContent = 'Match complete'; els.resultTitle.textContent = "It's a draw"; }
      else if (playerWon) { kicker.textContent = 'Match won'; kicker.classList.add('is-win'); els.resultTitle.textContent = 'Victory'; }
      else { kicker.textContent = 'Match lost'; kicker.classList.add('is-loss'); els.resultTitle.textContent = 'Defeat'; }
    } else {
      kicker.textContent = 'Match complete';
      els.resultTitle.textContent = 'Player ' + (result.winnerId + 1) + ' wins';
    }

    var p1 = state ? state.pens[0].name : 'Player 1';
    var p2 = state ? state.pens[1].name : 'Player 2';
    if (els.resultSub) {
      if (solo) {
        els.resultSub.textContent = isDraw
          ? 'Both pens finished on level ink. Play it again to settle it.'
          : playerWon
            ? 'Your ' + p1 + ' outlasted the ' + p2 + '.'
            : 'The ' + p2 + ' got the better of your ' + p1 + ' this time.';
      } else {
        els.resultSub.textContent = 'Player ' + (result.winnerId + 1) + ' (' + (result.winnerId === 0 ? p1 : p2) +
          ') took the match with ' + Math.max.apply(null, result.scores) + ' round' + (Math.max.apply(null, result.scores) === 1 ? '' : 's') + '.';
      }
    }

    if (els.resultStats) {
      els.resultStats.innerHTML =
        '<li class="result-stat"><strong>' + Math.max.apply(null, result.scores) + '–' + (result.scores.slice().sort(function (a, b) { return b - a; })[1] || 0) + '</strong><span>Rounds</span></li>' +
        '<li class="result-stat"><strong>' + result.accuracy + '%</strong><span>Contacts</span></li>' +
        '<li class="result-stat"><strong>' + (result.reason === 'out' ? 'Knockout' : result.reason === 'time' ? 'Time' : 'Ink') + '</strong><span>Decided by</span></li>';
    }

    els.resultOverlay.hidden = false;
    window.requestAnimationFrame(function () {
      els.resultOverlay.classList.add('is-open');
      var card = $('.overlay-card', els.resultOverlay);
      if (card) card.focus({ preventScroll: true });
    });
  }

  /* Short banner between rounds; the match controller drives when it shows. */
  function showRoundBanner(info) {
    if (!els.roundBanner || !info) return;
    var state = app.currentState();
    var p1Name = state ? state.pens[0].name : 'Player 1';
    var p2Name = state ? state.pens[1].name : 'Player 2';
    var winnerName = info.winnerId === 0 ? p1Name : info.winnerId === 1 ? p2Name : null;
    var final = info.final;
    var solo = state && state.isAI;

    els.roundBanner.className = 'round-banner round-banner--p' + (info.winnerId + 1) + (final ? ' round-banner--final' : '');
    var kicker;
    if (final) kicker = 'Match complete';
    else kicker = 'Round ' + info.round + ' complete';
    els.roundBannerKicker.textContent = kicker;

    var title;
    if (!winnerName) title = 'Dead heat';
    else if (solo) title = info.winnerId === 0 ? 'You take the round' : 'The AI takes the round';
    else title = winnerName + ' takes it';
    els.roundBannerTitle.textContent = title;

    var reasonText = info.reason === 'out' ? 'Knockout' : info.reason === 'time' ? 'Time up' : 'Ink depleted';
    var score = state
      ? (state.scores.length > 2 ? 'To ' + Math.max.apply(null, state.scores) : state.scores[0] + ' – ' + state.scores[1])
      : '';
    els.roundBannerSub.textContent = reasonText + (score ? ' · ' + score : '');

    els.roundBanner.hidden = false;
    /* Force a style flush so the transition always runs, even when the banner
       is re-shown in the same frame it was hidden. */
    void els.roundBanner.offsetWidth;
    els.roundBanner.classList.add('is-open');
  }

  function hideRoundBanner() {
    if (!els.roundBanner) return;
    els.roundBanner.classList.remove('is-open');
    window.clearTimeout(hideRoundBanner.timer);
    hideRoundBanner.timer = window.setTimeout(function () {
      if (!els.roundBanner.classList.contains('is-open')) els.roundBanner.hidden = true;
    }, 280);
  }

  function hideResultOverlay() {
    if (!els.resultOverlay) return;
    els.resultOverlay.classList.remove('is-open');
    window.setTimeout(function () { els.resultOverlay.hidden = true; }, 220);
  }

  /* ======================================================================
     Init + public API
     ====================================================================== */
  function init(appInstance) {
    app = appInstance;
    els.intro = $('#startupIntro');
    els.introSkip = $('#introSkip');
    els.menuToggle = $('#menuToggle');
    els.mobileMenu = $('#mobileMenu');
    els.toastStack = $('#toastStack');
    els.playButtons = $$('[data-action="play"]');

    els.volumeRange = $('#volumeRange');
    els.volumeOut = $('#volumeOut');
    els.difficultySelect = $('#difficultySelect');
    els.settingsNote = $('#settingsNote');
    els.statWins = $('#statWins');
    els.statLosses = $('#statLosses');
    els.statStreak = $('#statStreak');

    els.setupBody = $('#setupBody');
    els.setupBack = $('#setupBack');
    els.setupNext = $('#setupNext');
    els.setupSummary = $('#setupSummary');
    els.penGrid1 = $('#penGrid1');
    els.penGrid2 = $('#penGrid2');
    els.arenaGrid = $('#arenaGrid');
    els.statPanelTitle = $('#statPanelTitle');
    els.statPanelTag = $('#statPanelTag');
    els.statBars = $('#statBars');
    els.statNote = $('#statNote');

    els.stage = $('#stage');
    els.stageMode = $('#stageMode');
    els.stageStatus = $('#stageStatus');
    els.fighterName1 = $('#fighterName1');
    els.fighterName2 = $('#fighterName2');
    els.fighterRole1 = $('#fighterRole1');
    els.fighterRole2 = $('#fighterRole2');
    els.fighterCard1 = $('#fighterCard1');
    els.fighterCard2 = $('#fighterCard2');
    els.score1 = $('#score1');
    els.score2 = $('#score2');
    els.roundLabel = $('#roundLabel');
    els.roundTimer = $('#roundTimer');
    els.roundMode = $('#roundMode');
    els.roundScore = $('#roundScore');
    els.hudTurnText = $('#hudTurnText');
    els.teamStrip = $('#teamStrip');
    els.turnDot = $('#turnDot');
    els.chargeWidget = $('#chargeWidget');
    els.chargeFill = $('#chargeFill');
    els.chargeValue = $('#chargeValue');
    els.countdown = $('#countdown');
    els.countdownValue = $('#countdownValue');
    els.pauseOverlay = $('#pauseOverlay');
    els.pauseSub = $('#pauseSub');
    els.resultOverlay = $('#resultOverlay');
    els.resultKicker = $('#resultKicker');
    els.resultTitle = $('#resultTitle');
    els.resultSub = $('#resultSub');
    els.resultStats = $('#resultStats');
    els.roundBanner = $('#roundBanner');
    els.roundBannerKicker = $('#roundBannerKicker');
    els.roundBannerTitle = $('#roundBannerTitle');
    els.roundBannerSub = $('#roundBannerSub');

    initNav();
    initModals();
    initSettings();
    initSetup();
    initReveal();
    initScrollState();
    refreshSettingsUI();

    var year = $('#footerYear');
    if (year) year.textContent = String(new Date().getFullYear());
  }

  function dismissMatchModals() {
    if (openModal) closeModal({ restore: false, silent: true });
  }

  var compactQuery = window.matchMedia ? window.matchMedia('(max-width: 479px)') : null;
  function isCompact() { return compactQuery ? compactQuery.matches : window.innerWidth < 480; }

  function isModalOpen() { return !!openModal; }
  function getOpenModal() { return openModal; }

  IC.ui = {
    init: init,
    playIntro: playIntro,
    toast: toast,
    openModal: openModalByName,
    closeModal: closeModal,
    isModalOpen: isModalOpen,
    isCompact: isCompact,
    getOpenModal: getOpenModal,
    openSetupPanel: openSetupPanel,
    openModalByName: openModalByName,
    refreshSettingsUI: refreshSettingsUI,
    updateHud: updateHud,
    hudStandby: hudStandby,
    showPauseOverlay: showPauseOverlay,
    showResultOverlay: showResultOverlay,
    hideResultOverlay: hideResultOverlay,
    showRoundBanner: showRoundBanner,
    hideRoundBanner: hideRoundBanner,
    dismissMatchModals: dismissMatchModals,
    closeMobileMenu: closeMobileMenu
  };
})(window.IC);
