/* ==========================================================================
   INK CLASH — content definitions
   Pen characters, arenas and AI difficulties. Every gameplay number here is
   consumed by the physics/AI/render layers, so tuning a stat really does
   change how a match plays.
   ========================================================================== */
(function (IC) {
  'use strict';

  /* ---------------------------------------------------------------------
     Pens
     mass       — heavier pens resist knockback but accelerate slowly
     speed      — top drift speed while aiming
     damage     — multiplier on ink damage dealt
     resistance — multiplier on ink damage taken (lower is tougher)
     charge     — how fast the power meter fills
     launch     — multiplier on launch impulse
     length     — drawn + collided length in arena units (design space)
     --------------------------------------------------------------------- */
  var PENS = [
    {
      id: 'gel',
      name: 'Gel Pen',
      short: 'Gel',
      tagline: 'Smooth all-rounder',
      trait: 'Balanced',
      blurb: 'Balanced in every direction. The safest pick for a first match.',
      stats: { speed: 66, power: 62, handling: 74, resilience: 64 },
      mass: 1,
      speed: 1,
      damage: 1,
      resistance: 1,
      charge: 1,
      launch: 1,
      length: 215,
      radius: 32,
      colors: {
        bodyTop: '#F4A183',
        bodyMid: '#E8663D',
        bodyLow: '#B04A26',
        cap: '#12203A',
        clip: '#FFFDF8',
        band: '#FFFDF8',
        metal: '#D6DEE9',
        metalDark: '#8996A8',
        nib: '#2B323D',
        ink: '#E8663D'
      },
      trail: 'rgba(232, 102, 61, 0.55)'
    },
    {
      id: 'fountain',
      name: 'Fountain Pen',
      short: 'Fountain',
      tagline: 'Heavy hitter',
      trait: 'Heavy · high damage',
      blurb: 'Slow to move but lands the heaviest hits and shrugs off knockback.',
      stats: { speed: 38, power: 94, handling: 44, resilience: 90 },
      mass: 1.55,
      speed: 0.82,
      damage: 1.32,
      resistance: 0.74,
      charge: 0.88,
      launch: 1.06,
      length: 240,
      radius: 35,
      colors: {
        bodyTop: '#3F6BB4',
        bodyMid: '#173F84',
        bodyLow: '#091B38',
        cap: '#081733',
        clip: '#D9B36C',
        band: '#D9B36C',
        metal: '#E7D2A4',
        metalDark: '#A8823E',
        nib: '#6B5222',
        ink: '#173F84'
      },
      trail: 'rgba(23, 63, 132, 0.6)'
    },
    {
      id: 'pencil',
      name: 'Mechanical Pencil',
      short: 'Pencil',
      tagline: 'Featherweight speedster',
      trait: 'Fast · light',
      blurb: 'Twitchy and quick, with a light touch. Gets shoved off the desk easily.',
      stats: { speed: 96, power: 46, handling: 88, resilience: 34 },
      mass: 0.72,
      speed: 1.28,
      damage: 0.82,
      resistance: 1.18,
      charge: 1.22,
      launch: 0.94,
      length: 200,
      radius: 25,
      colors: {
        bodyTop: '#FBF3E6',
        bodyMid: '#E8D9C0',
        bodyLow: '#C9B392',
        cap: '#C9D2DE',
        clip: '#E8663D',
        band: '#E8663D',
        metal: '#DCE3EC',
        metalDark: '#98A3B2',
        nib: '#3A4048',
        ink: '#5C6675'
      },
      trail: 'rgba(140, 132, 118, 0.5)'
    },
    {
      id: 'stylus',
      name: 'Stylus',
      short: 'Stylus',
      tagline: 'Steady and accurate',
      trait: 'Stable aim',
      blurb: 'Charges faster than anything else and keeps a rock-steady line.',
      stats: { speed: 62, power: 58, handling: 98, resilience: 58 },
      mass: 0.95,
      speed: 1.04,
      damage: 0.96,
      resistance: 1.02,
      charge: 1.4,
      launch: 0.99,
      length: 210,
      radius: 27,
      wobble: 0,
      colors: {
        bodyTop: '#E4E9F1',
        bodyMid: '#B9C4D4',
        bodyLow: '#8A97A9',
        cap: '#173F84',
        clip: '#E8663D',
        band: '#E8663D',
        metal: '#F0F3F8',
        metalDark: '#9AA6B6',
        nib: '#2E3846',
        ink: '#173F84'
      },
      trail: 'rgba(110, 128, 152, 0.55)'
    }
  ];

  var PENS_BY_ID = {};
  for (var i = 0; i < PENS.length; i++) PENS_BY_ID[PENS[i].id] = PENS[i];

  /* ---------------------------------------------------------------------
     Arenas
     Obstacles use normalised 0..1 coordinates within the playfield; rects are
     centred on (x, y). Spirals are circular bumpers.
     --------------------------------------------------------------------- */
  var ARENAS = [
    {
      id: 'wood',
      name: 'Classroom Floor',
      desc: 'Down on the boards between the desks, with a woven rug and nowhere to hide. Pure aim.',
      tags: ['Open layout', 'Balanced'],
      theme: {
        surface: '#E9DAC0',
        surfaceDark: '#DCC7A6',
        line: '#C8AF8A',
        edge: '#A8865C',
        inkTint: 'rgba(70, 45, 20, 0.06)'
      },
      obstacles: [],
      decor: 'wood',
      three: {
        rug: '#33507F',
        rugEdge: '#9DB2D2',
        floorTint: '#C9CCD1',
        ambient: 0.95
      }
    },
    {
      id: 'notebook',
      name: 'Notebook Arena',
      desc: 'A ruled notebook on the floor, with a steel ruler and spiral binding to bank shots off.',
      tags: ['Ruler', 'Spirals', 'Eraser'],
      theme: {
        surface: '#FFFDF7',
        surfaceDark: '#F4EFE3',
        line: '#D9E4F3',
        edge: '#B9C6DA',
        inkTint: 'rgba(23, 63, 132, 0.05)'
      },
      /* Placed so neither pen starts inside a prop: the ruler runs across the
         middle, the eraser guards the far half, the spiral edge is the wall
         side and the paperclip sits low-left as a bank shot. */
      obstacles: [
        { kind: 'ruler', shape: 'rect', x: 0.52, y: 0.5, w: 0.42, h: 0.05, radius: 9, restitution: 0.72 },
        { kind: 'eraser', shape: 'rect', x: 0.72, y: 0.26, w: 0.17, h: 0.1, radius: 12, restitution: 0.55 },
        { kind: 'spiral', shape: 'circle', x: 0.06, y: 0.3, r: 0.034, restitution: 0.9 },
        { kind: 'spiral', shape: 'circle', x: 0.06, y: 0.52, r: 0.034, restitution: 0.9 },
        { kind: 'spiral', shape: 'circle', x: 0.06, y: 0.74, r: 0.034, restitution: 0.9 },
        { kind: 'paperclip', shape: 'rect', x: 0.3, y: 0.76, w: 0.1, h: 0.036, radius: 8, restitution: 0.8 }
      ],
      decor: 'notebook',
      three: {
        rug: '#EDE4CE',
        rugEdge: '#B8A886',
        floorTint: '#D7D9DC',
        ambient: 1.0
      }
    }
  ];

  var ARENAS_BY_ID = {};
  for (var a = 0; a < ARENAS.length; a++) ARENAS_BY_ID[ARENAS[a].id] = ARENAS[a];

  /* ---------------------------------------------------------------------
     Difficulties — reaction time, aim error and power use.
     --------------------------------------------------------------------- */
  var DIFFICULTIES = {
    easy: {
      id: 'easy',
      label: 'Easy',
      help: 'Hesitates before every shot and often mis-times its power. A gentle first opponent.',
      reaction: 1.35,
      aimError: 0.09,
      powerError: 0.20,
      confirm: false,
      chargeBias: 0.74,
      cutBias: 0.05,
      /* Sometimes misjudges the line outright -- the mistake a beginner feels. */
      slipChance: 0.42,
      slipAngle: 0.09,
      searchSteps: 9,
      searchSpread: 0.34,
      thinkEvery: 0.45
    },
    medium: {
      id: 'medium',
      label: 'Medium',
      help: 'Reacts in about a second, reads the desk edge and lands most of its launches.',
      reaction: 0.9,
      aimError: 0.06,
      powerError: 0.1,
      confirm: false,
      chargeBias: 0.84,
      cutBias: 0.35,
      slipChance: 0.16,
      slipAngle: 0.09,
      searchSteps: 15,
      searchSpread: 0.26,
      powerBand: 0.09,
      thinkEvery: 0.34
    },
    hard: {
      id: 'hard',
      label: 'Hard',
      help: 'Lines up fast, hunts the nearest edge and rarely wastes power. Expect a fight.',
      reaction: 0.8,
      aimError: 0.034,
      powerError: 0.07,
      confirm: true,
      chargeBias: 0.9,
      cutBias: 0.45,
      slipChance: 0.05,
      slipAngle: 0.05,
      searchSteps: 21,
      searchSpread: 0.2,
      powerBand: 0.1,
      thinkEvery: 0.26
    }
  };

  /* ---------------------------------------------------------------------
     Pen illustration (used in selection cards and the scoreboard legend)
     --------------------------------------------------------------------- */
  function penSvg(pen, options) {
    var opts = options || {};
    var ns = opts.ns || 'p';
    var c = pen.colors;
    var idBody = 'pg-' + ns + '-body';
    var idMetal = 'pg-' + ns + '-metal';
    var capId = 'pg-' + ns + '-cap';
    var band = '<rect x="88" y="1.5" width="4" height="17" rx="1.6" fill="' + c.band + '" opacity=".9"></rect>';
    var clip = '<rect x="96" y="4" width="14" height="3.4" rx="1.7" fill="' + c.clip + '" opacity=".55"></rect>';
    return '' +
      '<svg viewBox="0 0 132 20" aria-hidden="true" focusable="false">' +
      '<defs>' +
      '<linearGradient id="' + idBody + '" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" stop-color="' + c.bodyTop + '"></stop>' +
      '<stop offset=".45" stop-color="' + c.bodyMid + '"></stop>' +
      '<stop offset="1" stop-color="' + c.bodyLow + '"></stop>' +
      '</linearGradient>' +
      '<linearGradient id="' + idMetal + '" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" stop-color="' + c.metal + '"></stop>' +
      '<stop offset=".6" stop-color="' + c.metalDark + '"></stop>' +
      '</linearGradient>' +
      '<linearGradient id="' + capId + '" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" stop-color="' + c.cap + '"></stop>' +
      '<stop offset="1" stop-color="' + c.cap + '"></stop>' +
      '</linearGradient>' +
      '</defs>' +
      /* tip */
      '<path d="M2 10 16 5.6 16 14.4Z" fill="url(#' + idMetal + ')"></path>' +
      '<path d="M2 10 9 7.6 9 12.4Z" fill="' + c.nib + '"></path>' +
      /* barrel */
      '<rect x="16" y="4.6" width="86" height="10.8" rx="5" fill="url(#' + idBody + ')"></rect>' +
      '<rect x="20" y="6" width="78" height="2.6" rx="1.3" fill="#FFFDF8" opacity=".34"></rect>' +
      band + clip +
      /* cap */
      '<rect x="102" y="3.4" width="18" height="13.2" rx="6" fill="url(#' + capId + ')"></rect>' +
      '<rect x="105" y="5.6" width="12" height="2.6" rx="1.3" fill="#FFFDF8" opacity=".22"></rect>' +
      /* ink drip */
      '<circle cx="120" cy="16.4" r="1.9" fill="' + c.ink + '" opacity=".45"></circle>' +
      '</svg>';
  }

  function penSilhouetteSvg(pen) {
    return penSvg(pen, { ns: 'dot' });
  }

  /* ---------------------------------------------------------------------
     Arena preview illustration
     --------------------------------------------------------------------- */
  function arenaSvg(arena) {
    var ns = arena.id;
    if (arena.id === 'wood') {
      return '' +
        '<svg viewBox="0 0 160 80" aria-hidden="true" focusable="false" preserveAspectRatio="none">' +
        '<rect width="160" height="80" fill="#E9DAC0"></rect>' +
        '<g stroke="#C8AF8A" stroke-width="1" fill="none" opacity=".5">' +
        '<path d="M-4 14C26 10 54 18 84 14s50-6 80 0"></path>' +
        '<path d="M-4 30C26 26 54 34 84 30s50-6 80 0"></path>' +
        '<path d="M-4 48C26 44 54 52 84 48s50-6 80 0"></path>' +
        '<path d="M-4 66C26 62 54 70 84 66s50-6 80 0"></path>' +
        '</g>' +
        '<rect x="24" y="30" width="34" height="5" rx="2.5" fill="#E8663D" transform="rotate(-18 41 32)"></rect>' +
        '<rect x="104" y="48" width="34" height="5" rx="2.5" fill="#173F84" transform="rotate(16 121 50)"></rect>' +
        '<circle cx="80" cy="40" r="5" fill="#FFFDF8" opacity=".85"></circle>' +
        '<circle cx="80" cy="40" r="2" fill="#E8663D"></circle>' +
        '<rect x="4" y="4" width="152" height="72" rx="4" fill="none" stroke="#A8865C" stroke-width="1" opacity=".45"></rect>' +
        '</svg>';
    }
    return '' +
      '<svg viewBox="0 0 160 80" aria-hidden="true" focusable="false" preserveAspectRatio="none" data-ns="' + ns + '">' +
      '<rect width="160" height="80" fill="#FFFDF7"></rect>' +
      '<g stroke="#D9E4F3" stroke-width="1">' +
      '<path d="M0 16h160M0 32h160M0 48h160M0 64h160"></path>' +
      '</g>' +
      '<path d="M18 0v80" stroke="#F3C9B6" stroke-width="1"></path>' +
      '<g fill="#B9C6DA">' +
      '<circle cx="7" cy="14" r="3.2"></circle><circle cx="7" cy="30" r="3.2"></circle>' +
      '<circle cx="7" cy="46" r="3.2"></circle><circle cx="7" cy="62" r="3.2"></circle>' +
      '</g>' +
      '<rect x="44" y="15" width="74" height="6" rx="3" fill="#F7E9D5" stroke="#DCC9A9" stroke-width=".8"></rect>' +
      '<rect x="100" y="52" width="32" height="12" rx="3" fill="#F3B6A0" stroke="#DA9277" stroke-width=".8"></rect>' +
      '<rect x="100" y="52" width="11" height="12" rx="3" fill="#173F84"></rect>' +
      '<path d="M38 55h12a4 4 0 0 1 0 8H42" fill="none" stroke="#9AA6B6" stroke-width="2" stroke-linecap="round"></path>' +
      '<rect x="3" y="3" width="154" height="74" rx="4" fill="none" stroke="#B9C6DA" stroke-width="1"></rect>' +
      '</svg>';
  }

  IC.content = {
    PENS: PENS,
    ARENAS: ARENAS,
    DIFFICULTIES: DIFFICULTIES,
    getPen: function (id) { return PENS_BY_ID[id] || PENS[0]; },
    getArena: function (id) { return ARENAS_BY_ID[id] || ARENAS[0]; },
    getDifficulty: function (id) { return DIFFICULTIES[id] || DIFFICULTIES.medium; },
    penSvg: penSvg,
    penSilhouetteSvg: penSilhouetteSvg,
    arenaSvg: arenaSvg
  };
})(window.IC);
