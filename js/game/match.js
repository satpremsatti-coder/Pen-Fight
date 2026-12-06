/* ==========================================================================
   INK CLASH — match controller
   Owns the round/turn state machine, input interpretation, the AI loop,
   effects and the win/lose resolution. One Match instance per started game;
   starting again disposes the previous one so listeners never accumulate.
   ========================================================================== */
(function (IC) {
  'use strict';

  var U = IC.util;
  var P = IC.physics;
  var DESIGN_W = 1280;
  var DESIGN_H = 720;
  var BOUNDS_MARGIN = 40;
  var ROUND_TIME = 90;
  var MAX_PLAYERS = 4;
  var ROUNDS_TO_WIN = 2;
  var MAX_ROUNDS = 3;
  var CHARGE_RATE = 0.92;
  /* Slingshot: pull back this far (design px) for a full-power shot. */
  var MAX_PULL = 190;
  /* The opening flick of a round is capped, so nobody wins on the serve with
     one full-power swipe at a pen that has not moved yet. */
  var SERVE_CAP = 0.62;
  /* Below this the gesture is a cancel, not a weak shot. */
  var MIN_PULL = 16;
  var AIM_SPEED = 2.3;
  var PEN_DRAG = 3.2;
  var SLOWMO_DURATION = 1.1;

  function bounds() {
    return {
      left: BOUNDS_MARGIN,
      top: BOUNDS_MARGIN,
      right: DESIGN_W - BOUNDS_MARGIN,
      bottom: DESIGN_H - BOUNDS_MARGIN,
      width: DESIGN_W - BOUNDS_MARGIN * 2,
      height: DESIGN_H - BOUNDS_MARGIN * 2
    };
  }

  function startPositions(count) {
    var n = count || 2;
    if (n <= 2) {
      return [
        { x: 320, y: 380, angle: 0 },
        { x: 960, y: 340, angle: Math.PI }
      ];
    }
    /* Four pens, one per team, one in each corner of the desk facing inwards. */
    return [
      { x: 300, y: 250, angle: Math.PI * 0.25 },
      { x: 980, y: 250, angle: Math.PI * 0.75 },
      { x: 300, y: 520, angle: -Math.PI * 0.25 },
      { x: 980, y: 520, angle: -Math.PI * 0.75 }
    ].slice(0, n);
  }

  function Match(config) {
    this.config = config;                       // { mode, difficulty, p1Pen, p2Pen, arena, onEnd, sound }
    this.renderer = config.renderer;
    this.arena = IC.content.getArena(config.arenaId);
    /* Up to four individual pens/teams. A 1v1 match is just the two-player
       case, so nothing about the classic duel changes. */
    var penIds = config.penIds
      ? config.penIds.slice(0, MAX_PLAYERS)
      : [config.p1PenId, config.p2PenId];
    this.playerCount = penIds.length;
    this.pens = penIds.map(function (id) { return IC.content.getPen(id); });
    this.bounds = bounds();
    this.mode = config.mode || 'solo';
    this.isAI = this.mode === 'solo';
    /* 'ffa' = four individual teams, one pen each. */
    this.teamCount = this.playerCount;

    this.world = P.createWorld(DESIGN_W, DESIGN_H, this.bounds);
    this.world.obstacles = P.buildObstacles(this.arena, this.bounds);

    this.scene = {
      world: this.world,
      arena: this.arena,
      bounds: this.bounds,
      splashes: [],
      sparks: [],
      flashes: [],
      aimBody: null,
      aimPower: 0,
      activeBody: null,
      shake: 0,
      slowmo: 0
    };

    this.phase = 'countdown';   // countdown | aiming | charging | flying | roundEnd | matchEnd | paused
    this.phaseBeforePause = null;
    this.paused = false;
    this.countdown = 3.0;
    this.round = 1;
    this.scores = this.playerCount === 2 ? [0, 0] : this.pens.map(function () { return 0; });
    this.roundTime = ROUND_TIME;
    this.acc = 0;
    this.lastFrame = 0;
    this.rafId = 0;
    this.running = false;
    this.destroyed = false;
    this.statusText = '';
    this.slowmoTimer = 0;
    this.roundEndTimer = 0;
    this.ai = this.isAI ? IC.ai.create(config.difficulty, 1) : null;
    this.activePlayer = 0;
    this.charge = 0;
    this.isCharging = false;
    this.aimPointer = null;
    this.keys = {};
    this.keyCharge = [false, false];
    this.settleTimer = 0;
    this.hitLog = [];
    this.stats = { launches: 0, hits: 0, maxHit: 0 };
    this.disposers = [];
    this.onStateChange = config.onStateChange || function () {};
    this.onEnd = config.onEnd || function () {};
    this.sound = config.sound || function () {};
    this.reducedMotion = !!config.reducedMotion;

    this.bodies = [];
    for (var bi = 0; bi < this.playerCount; bi++) this.bodies.push(this.spawnBody(bi));
    this.world.bodies = this.bodies;
    this.scene.activeBody = this.bodies[this.activePlayer];

    this.bindInput();
  }

  Match.prototype.spawnBody = function (playerId) {
    var pos = startPositions(this.playerCount)[playerId];
    var pen = this.pens[playerId];
    var body = P.createBody({
      kind: 'pen',
      playerId: playerId,
      pen: pen,
      x: pos.x,
      y: pos.y,
      angle: pos.angle,
      health: 100,
      maxHealth: 100
    });
    body.startX = pos.x;
    body.startY = pos.y;
    body.startAngle = pos.angle;
    return body;
  };

  /* ------------------------------- input -------------------------------- */
  Match.prototype.bindInput = function () {
    var self = this;
    var canvas = this.renderer.canvas;

    this.disposers.push(U.listen(canvas, 'pointerdown', function (e) { self.onPointerDown(e); }, { passive: false }));
    this.disposers.push(U.listen(canvas, 'pointermove', function (e) { self.onPointerMove(e); }, { passive: false }));
    this.disposers.push(U.listen(canvas, 'pointerup', function (e) { self.onPointerUp(e); }, { passive: false }));
    this.disposers.push(U.listen(canvas, 'pointercancel', function (e) { self.onPointerUp(e, true); }, { passive: false }));
    this.disposers.push(U.listen(canvas, 'lostpointercapture', function (e) { self.onPointerUp(e, true); }));
    this.disposers.push(U.listen(canvas, 'contextmenu', function (e) { e.preventDefault(); }));

    this.disposers.push(U.listen(document, 'keydown', function (e) { self.onKeyDown(e); }));
    this.disposers.push(U.listen(document, 'keyup', function (e) { self.onKeyUp(e); }));
  };

  Match.prototype.canControl = function (playerId) {
    if (this.paused) return false;
    if (this.phase !== 'aiming' && this.phase !== 'charging') return false;
    if (this.activePlayer !== playerId) return false;
    if (this.isAI && playerId === 1) return false;
    /* In an online room the app narrows control to this client's own team, so
       one player can never aim (or fire) another team's pen. */
    if (typeof this.controllable === 'function' && !this.controllable(playerId)) return false;
    return true;
  };

  /* Pointer position in design space, projected through the live 3D camera so
     aiming matches exactly what is on the classroom floor. Returns null until
     the stage is ready: nothing is on screen before that, so there is nothing
     meaningful to aim at. */
  Match.prototype.toDesign = function (clientX, clientY) {
    if (!this.stage || !this.stage.ready) return null;
    return this.stage.pointerToDesign(clientX, clientY);
  };

  Match.prototype.onPointerDown = function (event) {
    if (this.destroyed) return;
    if (event.button !== undefined && event.button !== 0 && event.pointerType === 'mouse') return;
    var point = this.toDesign(event.clientX, event.clientY);
    if (!point) return;                 // the classroom is not on screen yet
    var body = this.hitTest(point.x, point.y);
    if (!body) return;
    if (!this.canControl(body.playerId)) return;
    event.preventDefault();

    /* Where along the barrel the finger landed, as -1 (nose) .. +1 (tail). */
    var relX = point.x - body.x;
    var relY = point.y - body.y;
    var grabT = (relX * Math.cos(body.angle) + relY * Math.sin(body.angle)) / (body.length / 2);
    body.grabT = U.clamp(grabT, -1, 1);

    this.aimPointer = {
      id: event.pointerId,
      playerId: body.playerId,
      startAngle: body.angle,
      anchorX: body.x,
      anchorY: body.y,
      grab: U.clamp(grabT, -1, 1),
      pull: 0,
      isTouch: event.pointerType !== 'mouse'
    };
    try { this.renderer.canvas.setPointerCapture(event.pointerId); } catch (e) { /* not fatal */ }
    this.beginCharge(body.playerId);
    this.updatePull(body, point.x, point.y);
  };

  Match.prototype.onPointerMove = function (event) {
    if (this.destroyed || !this.aimPointer) return;
    if (event.pointerId !== this.aimPointer.id) return;
    event.preventDefault();
    var body = this.bodies[this.aimPointer.playerId];
    var point = this.toDesign(event.clientX, event.clientY);
    if (!point) return;
    this.updatePull(body, point.x, point.y);
  };

  /* Slingshot aiming: the pen is dragged BACKWARDS from its own position, and
     it fires in the opposite direction -- pull back to shoot forwards. Pull
     distance sets the power, so the gesture reads like a real slingshot. */
  Match.prototype.updatePull = function (body, x, y) {
    if (!body || !this.aimPointer || !this.canControl(body.playerId)) return;
    var dx = x - this.aimPointer.anchorX;
    var dy = y - this.aimPointer.anchorY;
    var pull = Math.sqrt(dx * dx + dy * dy);
    this.aimPointer.pull = pull;
    if (pull < MIN_PULL) {
      /* Not yet a real pull: hold the pen steady and keep the meter at zero. */
      body.angle = this.aimPointer.startAngle;
      this.charge = 0;
      this.scene.aimPower = 0;
      this.publish();
      return;
    }
    /* Fire opposite to the drag: pull back, shoot forward. Because the anchor
       is the pen's own centre, the drag length is exactly the pull along the
       shot axis, so angle and power are independent controls -- changing where
       you aim never quietly changes how hard you hit. */
    body.angle = Math.atan2(-dy, -dx);
    this.charge = U.clamp(pull / MAX_PULL, 0, 1);
    this.scene.aimPower = this.charge;
    this.publish();
  };

  Match.prototype.onPointerUp = function (event, cancelled) {
    if (this.destroyed || !this.aimPointer) return;
    if (event && event.pointerId !== undefined && event.pointerId !== this.aimPointer.id) return;
    event && event.preventDefault && event.preventDefault();
    try { this.renderer.canvas.releasePointerCapture(this.aimPointer.id); } catch (e) { /* ignore */ }
    var pull = this.aimPointer.pull || 0;
    this.aimPointer = null;
    if (cancelled || pull < MIN_PULL) {
      /* Too small (or cancelled) to be a shot: put the pen back, don't launch. */
      this.cancelCharge();
    } else {
      this.releaseCharge(false);
    }
  };

  /* Abort a pull without firing. */
  Match.prototype.cancelCharge = function () {
    if (!this.isCharging) return;
    this.isCharging = false;
    this.chargingPlayer = null;
    this.charge = 0;
    this.scene.aimPower = 0;
    this.scene.aimBody = null;
    this.phase = 'aiming';
    this.publish();
  };

  /* ------------------------- slingshot aim state ------------------------- */
  /* One object, rebuilt every frame the player is aiming, that the renderer
     reads. Keeping the maths here (rather than in the stage) means the guide
     and the actual shot cannot drift apart: both ask the same function how far
     a pen will travel. */
  Match.prototype.aimState = function () {
    var body = this.scene.aimBody;
    if (!body || !body.alive) return null;
    var charging = this.phase === 'charging';
    var pull = this.aimPointer ? (this.aimPointer.pull || 0) : 0;
    /* Before a drag, show the guide at a nominal half pull so a new player can
       see the instrument without having to discover it by accident. */
    var shownPull = charging ? pull : 0;
    var power = charging ? this.charge : 0;

    var state = {
      active: true,
      body: body,
      power: power,
      pull: shownPull,
      charged: charging,
      showLanding: charging && power > 0.02,
      landing: null,
      hit: null
    };
    if (!state.showLanding) return state;

    /* Project where this shot parks. Uses the same launch speed curve as
       releaseCharge, then converts speed to a stopping distance, so the
       reticle is honest rather than decorative. */
    var speed = this.launchSpeed(body, power);
    var travel = this.travelDistance(body, speed);
    var tx = body.x + Math.cos(body.angle) * travel;
    var ty = body.y + Math.sin(body.angle) * travel;
    state.landing = {
      x: tx,
      y: ty,
      radius: 34 + power * 16,
      inArena: tx > this.bounds.left && tx < this.bounds.right &&
               ty > this.bounds.top && ty < this.bounds.bottom
    };

    /* Walk the shot forward against the other pens and stop at the first one
       it can actually reach: that is where the collision flash goes. */
    var hit = this.firstContact(body, tx, ty);
    if (hit) state.hit = { x: hit.x, y: hit.y };
    return state;
  };

  /* True while the round's opening shot is still uncashed. */
  Match.prototype.serveCap = function () {
    return !!this.openingShot;
  };

  Match.prototype.launchSpeed = function (body, power) {
    var pen = body.pen;
    var p = U.clamp(power, 0.14, 1);
    var speed = (300 + p * 1750) * pen.launch * (0.72 + pen.speed * 0.28);
    /* The capped serve applies here too, so the guide never promises a shot the
       rules will not let you take. */
    if (this.serveCap()) speed *= SERVE_CAP;
    return speed;
  };

  /* Distance the pen covers before desk friction stops it. Rather than fit a
     formula to the damping curve -- which drifts the moment the physics is
     touched -- this steps an isolated body through the real solver at the same
     fixed timestep the match uses. The reticle therefore lands where the pen
     lands, and it cannot silently disagree with the simulation. */
  Match.prototype.travelDistance = function (body, speed) {
    var scratch = Object.assign(Object.create(Object.getPrototypeOf(body)), body);
    scratch.vx = speed;
    scratch.vy = 0;
    scratch.omega = 0;
    scratch.trail = [];
    var startX = scratch.x;
    /* Unbounded on purpose: the point of the probe is how far this shot
       carries, and a clamp at the rail would quietly report "stops at the
       edge" for every overshoot. Whether that point is on the desk is decided
       separately, so an overshoot can be shown as one. */
    var far = 1e7;
    var world = {
      bodies: [scratch],
      bounds: { left: -far, top: -far, right: far, bottom: far, width: far * 2, height: far * 2 },
      obstacles: [],
      events: [],
      elapsed: 0,
      steps: 0,
      frozen: false
    };
    /* Step at 1/60 s, which is what the match itself passes: the solver splits
       that into 1/120 substeps internally. Using a coarser step here was
       over-predicting travel by about half, which is the whole reason the
       reticle has to be simulated rather than approximated. */
    for (var i = 0; i < 900; i++) {
      P.step(world, 1 / 60);
      if (!isFinite(scratch.x)) break;
      if (Math.hypot(scratch.vx, scratch.vy) < 0.5) break;
    }
    return Math.max(0, scratch.x - startX);
  };

  /* First pen the shot can reach, as a cylinder sweep along the aim line. */
  Match.prototype.firstContact = function (shooter, endX, endY) {
    var ox = shooter.x;
    var oy = shooter.y;
    var dx = endX - ox;
    var dy = endY - oy;
    var len = Math.hypot(dx, dy);
    if (len < 1) return null;
    var ux = dx / len;
    var uy = dy / len;
    var best = null;
    var bestT = Infinity;
    for (var i = 0; i < this.bodies.length; i++) {
      var b = this.bodies[i];
      if (b === shooter || !b.alive) continue;
      var relX = b.x - ox;
      var relY = b.y - oy;
      var along = relX * ux + relY * uy;
      if (along <= 0 || along > len) continue;
      var perp = Math.abs(relX * -uy + relY * ux);
      var reach = b.length / 2 + shooter.radius + b.radius * 0.5;
      if (perp > reach) continue;
      if (along < bestT) {
        bestT = along;
        best = { x: ox + ux * along, y: oy + uy * along };
      }
    }
    return best;
  };

  Match.prototype.hitTest = function (x, y) {
    for (var i = 0; i < this.bodies.length; i++) {
      var body = this.bodies[i];
      if (!body.alive) continue;
      var reach = body.length / 2 + (body.pen.radius > 14 ? 30 : 38);
      if (U.dist(x, y, body.x, body.y) <= reach) return body;
    }
    return null;
  };

  Match.prototype.updateAimFromPoint = function (body, x, y, snap) {
    if (!body || !this.canControl(body.playerId)) return;
    var dx = x - body.x;
    var dy = y - body.y;
    if (Math.abs(dx) + Math.abs(dy) < 6) return;
    var angle = Math.atan2(dy, dx);
    if (snap) body.angle = angle;
    else body.angle += U.angleDelta(body.angle, angle) * 0.55;
  };

  Match.prototype.onKeyDown = function (event) {
    if (this.destroyed) return;
    /* A dialog owns the keyboard while it is open. */
    if (document.documentElement.classList.contains('modal-open')) return;
    var key = event.key;

    /* Pause keys are owned by the app controller so a single listener decides. */
    if (key === 'm' || key === 'M') {
      this.sound('toggle-sound');
      return;
    }
    if (U.isTextEntry(event.target)) return;
    if (this.paused) return;

    var code = key.length === 1 ? key.toLowerCase() : key;
    var relevant = ['w', 'a', 's', 'd', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
      'i', 'j', 'k', 'l', ' ', 'Spacebar', 'Enter'];
    if (relevant.indexOf(code) === -1 && relevant.indexOf(key) === -1) return;
    if (this.phase !== 'aiming' && this.phase !== 'charging') return;

    event.preventDefault();
    this.keys[key] = true;

    if ((key === ' ' || key === 'Spacebar')) {
      if (this.canControl(0) && !this.isCharging) this.beginCharge(0);
    } else if (key === 'Enter') {
      if (this.canControl(1) && !this.isCharging) this.beginCharge(1);
    }
  };

  Match.prototype.onKeyUp = function (event) {
    if (this.destroyed) return;
    var key = event.key;
    this.keys[key] = false;
    if (key === ' ' || key === 'Spacebar') {
      if (this.isCharging && this.chargingPlayer === 0) this.releaseCharge(false);
    } else if (key === 'Enter') {
      if (this.isCharging && this.chargingPlayer === 1) this.releaseCharge(false);
    }
  };

  /* Arrow keys double as a P1 aiming hat, so solo players can use either hand. */
  Match.prototype.applyKeyboardAim = function (dt) {
    if (this.aimPointer || this.isCharging) return;
    if (this.activePlayer !== 0) return;
    var keys = this.keys;
    var kx = (keys.d || keys.ArrowRight ? 1 : 0) - (keys.a || keys.ArrowLeft ? 1 : 0);
    var ky = (keys.s || keys.ArrowDown ? 1 : 0) - (keys.w || keys.ArrowUp ? 1 : 0);
    if (!kx && !ky) return;
    var body = this.bodies[0];
    var target = Math.atan2(ky, kx);
    body.angle += U.angleDelta(body.angle, target) * Math.min(1, dt * 14);
  };

  /* Player 2 can steer with IJKL during local two-player matches. */
  Match.prototype.applyP2KeyboardAim = function (dt) {
    if (this.mode !== 'duo') return;
    if (this.activePlayer !== 1) return;
    if (this.aimPointer || this.isCharging) return;
    var keys = this.keys;
    var kx = (keys.l ? 1 : 0) - (keys.j ? 1 : 0);
    var ky = (keys.k ? 1 : 0) - (keys.i ? 1 : 0);
    if (!kx && !ky) return;
    var body = this.bodies[1];
    var target = Math.atan2(ky, kx);
    body.angle += U.angleDelta(body.angle, target) * Math.min(1, dt * 14);
  };

  /* ------------------------------- charging ------------------------------ */
  Match.prototype.beginCharge = function (playerId) {
    if (!this.canControl(playerId)) return;
    this.isCharging = true;
    this.chargingPlayer = playerId;
    this.charge = 0;
    this.phase = 'charging';
    this.scene.aimBody = this.bodies[playerId];
    this.scene.aimPower = 0;
    this.sound('charge-start');
    this.publish();
  };

  Match.prototype.releaseCharge = function (minimum) {
    if (!this.isCharging) return;
    var playerId = this.chargingPlayer == null ? this.activePlayer : this.chargingPlayer;
    var power = minimum ? Math.max(0.16, this.charge) : this.charge;
    power = U.clamp(power, 0.14, 1);
    this.isCharging = false;
    this.charge = 0;
    this.scene.aimPower = 0;
    this.scene.aimBody = null;

    var body = this.bodies[playerId];
    if (!body || !body.alive || this.phase === 'paused') {
      this.phase = 'aiming';
      return;
    }

    var speed = this.launchSpeed(body, power);
    this.openingShot = false;
    body.vx = Math.cos(body.angle) * speed;
    body.vy = Math.sin(body.angle) * speed;
    /* Spin depends on where the finger met the barrel: grabbed near an end the
       pen whips round, grabbed at the middle it drives straight. Mass damps it,
       so a heavy fountain pen is steadier than a light pencil. This is the one
       bit of the flick that rewards feel over aiming, exactly as it does on a
       real desk. */
    var grab = body.grabT == null ? 0 : body.grabT;   // -1 nose .. +1 tail
    var spin = U.clamp(Math.abs(grab), 0, 1);
    var dir = grab >= 0 ? -1 : 1;
    body.omega = dir * (0.6 + spin * 8.0) * (0.4 + power) / Math.max(0.7, body.mass);
    body.omega += U.rand(-0.3, 0.3);
    body.grabT = 0;
    body.invuln = 0.16;
    this.stats.launches += 1;
    this.phase = 'flying';
    this.settleTimer = 0;
    this.sound('launch', power);
    this.publish();
  };

  /* ------------------------------- rounds ------------------------------- */
  Match.prototype.resetRound = function (keepScores) {
    var positions = startPositions(this.playerCount);
    for (var i = 0; i < this.bodies.length; i++) {
      var body = this.bodies[i];
      body.x = positions[i].x;
      body.y = positions[i].y;
      body.angle = positions[i].angle;
      body.vx = 0;
      body.vy = 0;
      body.omega = 0;
      body.invuln = 0;
      body.alive = true;
      body.out = false;
      body.hitFlash = 0;
      body.trail = [];
      body.distanceTravelled = 0;
    }
    if (!keepScores) {
      this.scores = this.pens.map(function () { return 0; });
      this.round = 1;
    }
    this.world.events = [];
    this.world.elapsed = 0;
    this.scene.splashes = [];
    this.scene.sparks = [];
    this.scene.flashes = [];
    this.scene.shake = 0;
    this.scene.slowmo = 0;
    this.scene.aimBody = null;
    this.scene.aimPower = 0;
    this.roundTime = ROUND_TIME;
    this.activePlayer = 0;
    this.scene.activeBody = this.bodies[0];
    this.charge = 0;
    this.isCharging = false;
    this.aimPointer = null;
    this.keys = {};
    this.stats = { launches: 0, hits: 0, maxHit: 0 };
    this.hitLog = [];
    this.ko = null;
    this.settleTimer = 0;
    this.goHeld = false;
    this.goTimer = null;
    this.openingShot = true;
    this.shotCount = 0;
    if (this.ai) IC.ai.reset(this.ai);
    this.startCountdown(3);
  };

  Match.prototype.startCountdown = function (seconds) {
    if (this.onCountdownStart) this.onCountdownStart();
    this.phase = 'countdown';
    this.countdown = seconds;
    this.goHeld = false;
    this.goTimer = null;
    this.lastCountShown = null;
    this.publish();
  };

  Match.prototype.beginMatch = function () {
    this.round = 1;
    this.scores = this.pens.map(function () { return 0; });
    this.matchOver = false;
    this.matchWinner = null;
    this.winnerId = null;
    this.aiTurn = false;
    this.aiReleased = false;
    this.ko = null;
    this.resetRound(false);
    if (!this.running) {
      this.running = true;
      this.lastFrame = 0;
      var self = this;
      var loop = function (timestamp) {
        if (!self.running) return;
        /* Schedule the next frame FIRST. If a frame ever throws, the loop must
           keep going: a single bad frame used to end the animation for good,
           which is how one exception turned into a permanently blank arena. */
        self.rafId = window.requestAnimationFrame(loop);
        try {
          self.frame(timestamp);
        } catch (err) {
          self.frameErrors = (self.frameErrors || 0) + 1;
          if (self.frameErrors <= 3 && window.console && console.error) {
            console.error('[INK CLASH] frame error', err);
          }
        }
      };
      this.rafId = window.requestAnimationFrame(loop);
    }
  };

  Match.prototype.frame = function (timestamp) {
    if (this.destroyed) return;
    if (!this.lastFrame) this.lastFrame = timestamp;
    var dt = (timestamp - this.lastFrame) / 1000;
    this.lastFrame = timestamp;
    if (dt > 0.1) dt = 0.1;

    if (!this.paused) this.update(dt);
    /* 3D only: the classroom is the game. Nothing is drawn until it is ready,
       which the app covers with a loading card. */
    if (this.stage && this.stage.ready) {
      this.stage.update(this.scene, dt);
      this.stage.render(dt);
    }
  };

  Match.prototype.update = function (dt) {
    this.updateEffects(dt);

    this.world.frozen = this.phase === 'countdown' || this.phase === 'roundEnd' || this.phase === 'matchEnd';
    if (this.phase === 'countdown') {
      var before = Math.ceil(this.countdown);
      this.countdown -= dt;
      var after = Math.ceil(this.countdown);
      if (after !== before && after >= 0) {
        this.sound('tick', after);
        /* Publish on every tick. Without this the countdown block returns
           before any state is sent, so the HUD kept showing the opening "3"
           and then snapped straight to GO. */
        this.publishLight();
      }
      if (this.countdown <= 0) {
        /* Hold on GO for a beat so the cue is legible, then hand over. */
        this.countdown = 0;
        if (this.goTimer == null) this.goTimer = 0.5;
        this.goTimer -= dt;
        if (!this.goHeld) {
          this.goHeld = true;
          this.sound('go');
          this.publish();
        }
        if (this.goTimer <= 0) {
          this.goHeld = false;
          this.goTimer = null;
          this.phase = 'aiming';
          this.roundTime = ROUND_TIME;
          /* The 3D aim guide is live from the first frame of the turn. */
          this.scene.aimBody = this.bodies[this.activePlayer] || null;
          this.scene.aimPower = 0;
          this.publish();
        }
      }
      return;
    }

    if (this.phase === 'aiming' || this.phase === 'charging') {
      this.checkInkDeaths();
      if (this.ko) return;
      this.roundTime -= dt;
      if (this.roundTime <= 0) {
        this.roundTime = 0;
        this.finishRound('time', -1);
        return;
      }

      this.applyP2KeyboardAim(dt);

      if (this.phase === 'charging') {
        /* Power comes from how far the pen has been pulled back, so it is set
           in updatePull(); nothing accumulates on its own here. */
        this.charge = this.aimPointer ? this.charge : Math.min(1, this.charge + dt * CHARGE_RATE);
        this.scene.aimPower = this.charge;
        this.chargeTick = (this.chargeTick || 0) + dt;
        if (this.chargeTick > 0.09) {
          this.chargeTick = 0;
          this.sound('charge', this.charge);
        }
        /* A held-keys charge auto-launches so a stuck key never freezes the
           match. A slingshot pull is deliberately held and released by hand,
           so reaching full power must NOT fire it early. */
        if (this.charge >= 1 && !this.aimPointer) {
          this.releaseCharge(false);
          return;
        }
      } else {
        this.applyKeyboardAim(dt);
      }

      this.scene.activeBody = this.bodies[this.activePlayer];
      this.updateAI(dt);
      /* Publish the guide after this frame's charge, so the reticle and the
         power meter can never disagree. */
      this.scene.aim = this.aimState();
      this.publishLight();
      return;
    }

    this.scene.aim = null;

    if (this.phase === 'flying') {
      this.roundTime = Math.max(0, this.roundTime - dt);

      /* A knockout plays out in slow motion before the round is awarded. */
      if (this.ko) {
        this.ko.timer -= dt;
        this.scene.slowmo = Math.max(0.15, Math.min(1, this.ko.timer));
        this.scene.koBody = this.ko.body || this.bodies[this.ko.loser] || null;
        this.acc += dt * 0.34;
      } else if (this.scene.slowmo > 0) {
        this.scene.slowmo = Math.max(0, this.scene.slowmo - dt);
        this.acc += dt * 0.4;
      } else {
        this.acc += dt;
      }

      var stepDt = Math.min(this.acc, 0.1);
      this.acc = 0;
      P.step(this.world, stepDt / 2);
      P.step(this.world, stepDt / 2);
      this.handleEvents(P.drainEvents(this.world));

      /* Ink depletion ends a pen's round. */
      this.checkInkDeaths();

      if (this.ko) {
        this.publishLight();
        if (this.ko.timer <= 0) {
          var loser = this.ko.loser;
          var reason = this.ko.reason;
          this.ko = null;
          this.scene.slowmo = 0;
          this.finishRound(reason, loser === 0 ? 1 : 0);
        }
        return;
      }

      var allSettled = true;
      for (var i = 0; i < this.bodies.length; i++) {
        var body = this.bodies[i];
        if (!body.alive) continue;
        if (Math.hypot(body.vx, body.vy) > 18) { allSettled = false; break; }
      }
      if (allSettled) this.settleTimer += dt;
      else this.settleTimer = 0;

      this.publishLight();

      if (this.roundTime <= 0) {
        this.finishRound('time', -1);
        return;
      }
      if (this.settleTimer > 0.45) {
        this.endTurn();
      }
      return;
    }

    if (this.phase === 'roundEnd') {
      this.roundEndTimer -= dt;
      if (this.roundEndTimer <= 0) this.advanceRound();
      return;
    }
  };

  /* Freeze-frame style knockout: slow motion, then the round is awarded. */
  Match.prototype.beginKnockout = function (loserId, reason) {
    if (this.ko || this.phase === 'roundEnd' || this.phase === 'matchEnd') return;
    this.ko = {
      loser: loserId,
      body: this.bodies[loserId] || null,
      timer: this.reducedMotion ? 0.3 : 1.0,
      reason: reason || 'out'
    };
    this.phase = 'flying';
    this.isCharging = false;
    this.charge = 0;
    this.scene.aimBody = null;
    this.scene.aimPower = 0;
    this.scene.slowmo = 1.1;
    this.scene.shake = 22;
    /* Freeze the action for the slow-motion beat. */
    for (var i = 0; i < this.bodies.length; i++) {
      this.bodies[i].vx = 0;
      this.bodies[i].vy = 0;
      this.bodies[i].omega = 0;
    }
    this.sound('knockout');
    /* The classroom erupts: every student is on their feet. */
    this.sound('cheer', 1);
  };

  /* A pen at zero ink is eliminated wherever the round happens to be. */
  Match.prototype.checkInkDeaths = function () {
    for (var d = 0; d < this.bodies.length; d++) {
      var b = this.bodies[d];
      if (b.alive && b.health <= 0) {
        b.alive = false;
        b.out = false;
        this.sound('cheer', 0.75);
        this.handleEvents([{ type: 'knockout', body: b, playerId: d, x: b.x, y: b.y }]);
      }
    }
  };

  Match.prototype.updateAI = function (dt) {
    if (!this.ai || this.mode !== 'solo') return;
    if (this.activePlayer !== 1) return;
    if (this.phase === 'charging') {
      this.scene.aimPower = this.charge;
      this.scene.aimBody = this.bodies[1];
      this.scene.activeBody = this.bodies[1];
    }
    if (this.phase !== 'aiming') return;
    var self = this.bodies[1];
    /* Aim at the closest pen still standing (matters in 4-team rooms). */
    var foe = null;
    var nearest = Infinity;
    for (var fi = 0; fi < this.bodies.length; fi++) {
      var cand = this.bodies[fi];
      if (fi === 1 || !cand.alive) continue;
      var d = (cand.x - self.x) * (cand.x - self.x) + (cand.y - self.y) * (cand.y - self.y);
      if (d < nearest) { nearest = d; foe = cand; }
    }
    if (!self.alive) { this.finishRound('out', this.standingPlayers()[0]); return; }
    if (!foe) { this.finishRound('out', 1); return; }

    var action = IC.ai.update(this.ai, self, foe, this.bounds, dt, this.world);
    if (!action) return;

    if (action.type === 'start-aim') {
      this.aiTurn = true;
    } else if (action.type === 'aim') {
      self.angle = action.angle;
    } else if (action.type === 'begin-charge') {
      self.angle = action.angle;
      this.isCharging = true;
      this.chargingPlayer = 1;
      this.charge = 0;
      this.phase = 'charging';
      this.scene.aimBody = self;
      this.scene.aimPower = 0;
      this.publish();
    } else if (action.type === 'hold-charge') {
      /* handled by the shared charge tick */
    } else if (action.type === 'release') {
      this.aiTurn = false;
      var targetPower = U.clamp(action.power, 0.14, 1);
      this.charge = targetPower;
      this.releaseCharge(false);
      this.aiReleased = true;
    }
  };

  Match.prototype.endTurn = function () {
    if (this.phase !== 'flying' || this.ko) return;

    /* Last pen standing: once only one team has ink left, the round is over. */
    var standing = this.standingPlayers();
    if (standing.length <= 1) {
      this.finishRound('out', standing.length === 1 ? standing[0] : -1);
      return;
    }

    /* Pass the turn to the next team still in the fight. */
    var next = this.nextActivePlayer(this.activePlayer);
    this.activePlayer = next;
    this.scene.activeBody = this.bodies[next];
    this.aiTurn = false;
    this.aiReleased = false;
    if (this.ai) IC.ai.reset(this.ai);
    this.isCharging = false;
    this.charge = 0;
    /* The guide is visible for the whole turn in 3D, not just while charging. */
    this.scene.aimBody = this.bodies[this.activePlayer] || null;
    this.scene.aimPower = 0;
    this.phase = 'aiming';
    this.publish();
  };

  Match.prototype.standingPlayers = function () {
    var alive = [];
    for (var i = 0; i < this.bodies.length; i++) {
      if (this.bodies[i].alive) alive.push(i);
    }
    return alive;
  };

  Match.prototype.nextActivePlayer = function (from) {
    var count = this.bodies.length;
    for (var step = 1; step <= count; step++) {
      var idx = (from + step) % count;
      if (this.bodies[idx].alive) return idx;
    }
    return from;
  };

  Match.prototype.finishRound = function (reason, winnerId) {
    if (this.phase === 'roundEnd' || this.phase === 'matchEnd') return;
    if (winnerId === -1 || winnerId === undefined) {
      /* Decide on remaining ink: the last pen standing, or the healthiest. */
      var alive = this.standingPlayers();
      if (alive.length === 1) {
        winnerId = alive[0];
      } else {
        var pool = alive.length ? alive : this.bodies.map(function (b, i) { return i; });
        winnerId = pool.reduce(function (best, i) {
          return this.bodies[i].health > this.bodies[best].health ? i : best;
        }.bind(this), pool[0]);
      }
    }
    this.lastRoundWinner = winnerId;
    this.lastRoundReason = reason;
    this.scores[winnerId] += 1;
    this.phase = 'roundEnd';
    this.isCharging = false;
    this.chargingPlayer = null;
    this.charge = 0;
    if (this.ai) {
      this.ai.state = 'idle';
      this.ai.timer = this.ai.cfg.reaction;
    }
    this.scene.aimBody = null;
    this.scene.aimPower = 0;
    this.roundEndTimer = (reason === 'out' || reason === 'ink') ? 2.4 : 2.0;
    if (reason === 'time') {
      this.sound('whistle');
    }

    /* Two rounds wins the match; the third round is always decisive. */
    this.matchWinner = winnerId;
    this.matchDecided = this.scores[winnerId] >= ROUNDS_TO_WIN || this.round >= MAX_ROUNDS;
    if (!this.matchDecided) this.matchWinner = null;

    if (this.onRoundEnd) {
      this.onRoundEnd({
        round: this.round,
        winnerId: winnerId,
        reason: reason,
        final: this.matchDecided
      });
    }
    this.publish();
  };

  Match.prototype.advanceRound = function () {
    if (this.matchDecided) {
      this.finishMatch(this.matchWinner);
      return;
    }
    this.round += 1;
    if (this.round > MAX_ROUNDS) {
      var h0 = this.bodies[0].health;
      var h1 = this.bodies[1].health;
      this.finishMatch(h0 === h1 ? this.lastRoundWinner : (h0 > h1 ? 0 : 1));
      return;
    }
    var scores = this.scores.slice();
    var round = this.round;
    this.resetRound(true);
    this.scores = scores;
    this.round = round;
    this.publish();
  };

  Match.prototype.finishMatch = function (winnerId) {
    this.phase = 'matchEnd';
    this.scene.slowmo = 0;
    this.winnerId = winnerId;
    var stats = {
      round: this.round,
      scores: this.scores.slice(),
      reason: this.lastRoundReason,
      launches: this.stats.launches,
      hits: this.stats.hits,
      accuracy: this.stats.launches ? Math.round((this.stats.hits / this.stats.launches) * 100) : 0,
      playerWon: this.isAI ? winnerId === 0 : null,
      winnerId: winnerId
    };
    this.sound(winnerId === 0 ? 'victory' : 'defeat');
    this.onEnd(stats);
    this.publish();
  };

  /* ------------------------------ events -------------------------------- */
  Match.prototype.handleEvents = function (events) {
    for (var i = 0; i < events.length; i++) {
      var e = events[i];
      if (e.type === 'collide') {
        this.stats.hits += 1;
        this.spawnImpact(e.x, e.y, e.strength);
        this.sound('collide', e.strength);
        if (!this.reducedMotion) this.scene.shake = Math.max(this.scene.shake, e.strength * 12);
      } else if (e.type === 'ink') {
        this.spawnInk(e.x, e.y, e.color, e.strength);
        this.sound('hit', e.strength);
        /* A really heavy hit draws a collective "oooh" from the room. */
        if (e.amount >= 14) this.sound('ooh', Math.min(1, e.amount / 30));
        this.stats.maxHit = Math.max(this.stats.maxHit, e.amount);
        if (!this.reducedMotion) this.scene.shake = Math.max(this.scene.shake, e.strength * 14);
      } else if (e.type === 'wall') {
        this.effectsSparks(e.x, e.y, 4, 3, '#FFFDF8');
        this.sound('wall', e.strength);
      } else if (e.type === 'knockout') {
        this.spawnInk(e.x, e.y, this.pens[e.playerId].colors.ink, 1);
        this.effectsSparks(e.x, e.y, 12, 5, this.pens[e.playerId].colors.ink);
        if (!this.reducedMotion) this.scene.shake = 24;
        var reason = e.body && e.body.out ? 'out' : 'ink';
        this.beginKnockout(e.playerId, reason);
      }
    }
  };

  Match.prototype.spawnImpact = function (x, y, strength) {
    this.scene.flashes.push({
      x: x, y: y,
      life: 0.42,
      angle: Math.random() * Math.PI,
      color: strength > 0.5 ? '#FFFDF8' : '#FFE7D9'
    });
    this.effectsSparks(x, y, 6 + Math.round(strength * 8), 3.5, '#FFFDF8');
  };

  Match.prototype.effectsSparks = function (x, y, count, speed, color) {
    var limit = 180;
    for (var i = 0; i < count; i++) {
      if (this.scene.sparks.length > limit) this.scene.sparks.shift();
      var a = Math.random() * Math.PI * 2;
      var v = U.rand(speed * 10, speed * 34);
      this.scene.sparks.push({
        x: x, y: y,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v,
        r: U.rand(1.6, 3.6),
        life: 1,
        color: color
      });
    }
  };

  Match.prototype.spawnInk = function (x, y, color, strength) {
    var blobs = [];
    var count = 3 + Math.round(strength * 5);
    for (var i = 0; i < count; i++) {
      blobs.push({
        dx: U.rand(-26, 26) * (0.5 + strength),
        dy: U.rand(-26, 26) * (0.5 + strength),
        r: U.rand(4, 12) * (0.6 + strength * 0.7)
      });
    }
    if (this.scene.splashes.length > 40) this.scene.splashes.shift();
    this.scene.splashes.push({ x: x, y: y, color: color, blobs: blobs, life: 3.4 });
  };

  Match.prototype.updateEffects = function (dt) {
    var s = this.scene;
    s.shake = Math.max(0, s.shake - dt * 46);
    for (var i = s.flashes.length - 1; i >= 0; i--) {
      s.flashes[i].life -= dt * 2.6;
      if (s.flashes[i].life <= 0) s.flashes.splice(i, 1);
    }
    for (var j = s.sparks.length - 1; j >= 0; j--) {
      var sp = s.sparks[j];
      sp.x += sp.vx * dt;
      sp.y += sp.vy * dt;
      sp.vx *= 0.94;
      sp.vy *= 0.94;
      sp.life -= dt * 2.4;
      if (sp.life <= 0) s.sparks.splice(j, 1);
    }
    for (var k = s.splashes.length - 1; k >= 0; k--) {
      s.splashes[k].life -= dt * 0.12;
      if (s.splashes[k].life <= 0) s.splashes.splice(k, 1);
    }
  };

  /* ------------------------------- pause -------------------------------- */
  Match.prototype.pause = function (reason) {
    if (this.paused || this.phase === 'matchEnd') return false;
    this.phaseBeforePause = this.phase;

    /* Drop any half-finished gesture so resuming can never inherit a stuck
       charge meter or a phantom pointer. */
    this.aimPointer = null;
    this.keys = {};
    if (this.isCharging && !this.aiTurn) {
      this.isCharging = false;
      this.chargingPlayer = null;
      this.charge = 0;
      this.scene.aimPower = 0;
      this.scene.aimBody = null;
      if (this.phase === 'charging') this.phase = 'aiming';
    }
    this.paused = true;
    this.acc = 0;
    this.sound('pause');
    this.publish();
    return true;
  };

  Match.prototype.resume = function () {
    if (!this.paused) return;
    this.paused = false;
    this.lastFrame = 0;
    this.phaseBeforePause = null;
    this.sound('resume');
    this.publish();
  };

  Match.prototype.togglePause = function () {
    if (this.phase === 'matchEnd') return;
    if (this.paused) {
      if (this.onRequestResume) this.onRequestResume();
      else this.resume();
    } else {
      if (this.onRequestPause) this.onRequestPause();
      else this.pause();
    }
  };

  Match.prototype.restart = function () {
    var wasPaused = this.paused;
    this.paused = false;
    this.roundEndTimer = 0;
    this.matchWinner = null;
    this.winnerId = null;
    this.beginMatch();
    this.reportSetup();
    if (wasPaused) this.publish();
  };

  Match.prototype.destroy = function () {
    this.destroyed = true;
    this.running = false;
    if (this.rafId) window.cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    for (var i = 0; i < this.disposers.length; i++) {
      try { this.disposers[i](); } catch (e) { /* ignore */ }
    }
    this.disposers = [];
    this.world.bodies = [];
    this.scene.splashes = [];
    this.scene.sparks = [];
    this.scene.flashes = [];
  };

  /* ----------------------------- state feed ----------------------------- */
  Match.prototype.getState = function () {
    /* Health, living state and pens are reported for every team, so a 1v1 is
       just the two-entry case and a four-team room reports all four. */
    var health = [];
    var alive = [];
    var i;
    for (i = 0; i < this.bodies.length; i++) {
      health.push(Math.round(this.bodies[i].health));
      alive.push(!!this.bodies[i].alive);
    }
    return {
      phase: this.phase,
      paused: this.paused,
      round: this.round,
      scores: this.scores.slice(),
      roundTime: this.roundTime,
      activePlayer: this.activePlayer,
      isAI: this.isAI,
      teamCount: this.bodies.length,
      charge: this.phase === 'charging' ? this.charge : 0,
      health: health,
      alive: alive,
      pens: this.pens.slice(0, this.bodies.length),
      countdown: this.phase === 'countdown' ? Math.ceil(this.countdown) : 0,
      goHold: this.phase === 'countdown' && this.goHeld === true,
      status: this.statusText,
      winnerId: this.winnerId == null ? null : this.winnerId,
      matchOver: this.phase === 'matchEnd'
    };
  };

  Match.prototype.setStatus = function (text) {
    if (this.statusText === text) return;
    this.statusText = text;
    this.onStateChange(this.getState(), true);
  };

  Match.prototype.publish = function () {
    this.onStateChange(this.getState(), false);
  };

  Match.prototype.publishLight = function () {
    this.onStateChange(this.getState(), true);
  };

  Match.prototype.reportSetup = function () {
    this.onStateChange(this.getState(), false);
  };

  IC.Match = Match;
})(window.IC);
