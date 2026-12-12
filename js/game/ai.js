/* ==========================================================================
   INK CLASH — opponent AI
   Deliberately simple and legible: the AI waits, picks a line, charges for a
   computed duration, then eases the aim toward that line. Difficulty only
   changes reaction time, aim error and how well it judges power — so it never
   cheats and never reads input it should not have.
   ========================================================================== */
(function (IC) {
  'use strict';

  var U = IC.util;

  function createAI(difficulty, playerId) {
    var cfg = IC.content.getDifficulty(difficulty);
    return {
      cfg: cfg,
      playerId: playerId,
      state: 'idle',
      timer: cfg.reaction,
      targetAngle: 0,
      desiredPower: 0.6,
      jitterPhase: Math.random() * Math.PI * 2,
      lastSeenAngle: null
    };
  }

  /* The easiest escape route for a pen: the closest edge and its outward angle. */
  function nearestEscape(foe, bounds) {
    var options = [
      { d: foe.x - bounds.left, angle: Math.PI, axis: 'x' },
      { d: bounds.right - foe.x, angle: 0, axis: 'x' },
      { d: foe.y - bounds.top, angle: -Math.PI / 2, axis: 'y' },
      { d: bounds.bottom - foe.y, angle: Math.PI / 2, axis: 'y' }
    ];
    var best = options[0];
    for (var i = 1; i < options.length; i++) {
      if (options[i].d < best.d) best = options[i];
    }
    return best;
  }

  /* ---- shot selection ------------------------------------------------------
     The pen turns to face its flight direction, so its nose travels along the
     line it is pointed at. That makes aiming almost a straight-line problem:
     point the nose at the rival and the tip arrives on target. The only
     refinement worth making is a few hundredths of a radian of bias, which
     nudges the rival toward their nearest edge without risking a miss.

     Rather than trust the maths alone, the AI confirms its chosen line in a
     throwaway copy of the real solver and probes a couple of neighbours only
     when the first attempt looks like a whiff. That keeps decisions in the
     low milliseconds even on a phone. */

  function previewShot(world, self, foe, angle, power, bounds) {
    var sim = IC.physics.createWorld(world.width, world.height, bounds);
    sim.obstacles = world.obstacles;
    var a = IC.physics.createBody({ playerId: 0, pen: self.pen, x: self.x, y: self.y, angle: angle, health: self.health, maxHealth: self.maxHealth });
    var b = IC.physics.createBody({ playerId: 1, pen: foe.pen, x: foe.x, y: foe.y, angle: foe.angle, health: foe.health, maxHealth: foe.maxHealth });
    sim.bodies = [a, b];

    var speed = (300 + power * 1750) * self.pen.launch * (0.72 + self.pen.speed * 0.28);
    a.vx = Math.cos(angle) * speed;
    a.vy = Math.sin(angle) * speed;
    a.invuln = 0.16;

    var foeDamage = 0;
    var selfOut = false;
    var contact = false;
    for (var i = 0; i < 260; i++) {
      IC.physics.step(sim, 1 / 120);
      var events = IC.physics.drainEvents(sim);
      for (var e = 0; e < events.length; e++) {
        if (events[e].type === 'ink' && events[e].playerId === 1) foeDamage += events[e].amount;
        if (events[e].type === 'collide') contact = true;
        if (events[e].type === 'knockout' && events[e].playerId === 0) selfOut = true;
      }
      if (selfOut || !b.alive) break;
      if (contact) {
        /* Let the exchange play out briefly, then stop: enough to see where the
           rival is heading, cheap enough to run on every turn. */
        for (var k = 0; k < 60 && a.alive && b.alive; k++) {
          IC.physics.step(sim, 1 / 120);
          IC.physics.drainEvents(sim);
        }
        break;
      }
    }

    var foeEdge = nearestEscape(b, bounds);
    var selfEdge = nearestEscape(a, bounds);
    var score = foeDamage * 3.0;
    score += (1 - U.clamp(foeEdge.d / 320, 0, 1)) * 8;
    score -= (1 - U.clamp(selfEdge.d / 240, 0, 1)) * 11;
    if (selfOut) score -= 60;
    if (b.out) score += 45;
    return { score: score, damage: foeDamage, selfOut: selfOut };
  }

  function chooseShot(ai, self, foe, bounds) {
    var toFoe = Math.atan2(foe.y - self.y, foe.x - self.x);
    var escape = nearestEscape(foe, bounds);
    var own = nearestEscape(self, bounds);
    var distance = U.dist(self.x, self.y, foe.x, foe.y);

    /* Bias the line so the rival is nudged toward the closest ledge. Kept tiny
       because the aim window is narrow: a bold cut misses entirely. */
    var misalign = U.angleDelta(toFoe, escape.angle);
    var cut = misalign * ai.cfg.cutBias * 0.05;

    /* Hand error grows with range, and harder tiers have steadier hands. */
    var errScale = 1 + U.clamp((distance - 300) / 620, 0, 1) * 1.1;
    ai.jitterPhase += 0.5;
    var aimErr = ai.cfg.aimError || 0;
    var wobble = (Math.random() * 2 - 1) * aimErr * errScale
      + Math.sin(ai.jitterPhase) * aimErr * 0.35;

    var powerBase = U.clamp(0.56 + distance / 3400, 0.5, 0.82);
    if (escape.d < 220) powerBase += 0.06;
    if (distance < 170) powerBase -= 0.05;
    if (own.d < 120) powerBase -= 0.18;
    var power = U.clamp(powerBase + (Math.random() * 2 - 1) * (ai.cfg.powerError || 0), 0.28, 1);

    var angle = toFoe + cut + wobble;

    /* A legible difficulty knob: sometimes the AI simply misjudges the line.
       Weaker tiers do this far more often, which is what a beginner feels. */
    /* slipChance is optional on older difficulty tables: treat a missing knob
       as "never slips" rather than relying on undefined < r being false. */
    if (ai.cfg.slipChance > 0 && Math.random() < ai.cfg.slipChance) {
      angle += (Math.random() < 0.5 ? -1 : 1) * (ai.cfg.slipAngle + Math.random() * ai.cfg.slipAngle);
    }

    /* Confirm the line. If it whiffs, probe either side before giving up.
       Easy never double-checks its work, which is exactly what makes it easy. */
    if (ai.world && ai.cfg.confirm) {
      var attempts = [angle, angle + 0.03, angle - 0.03];
      var best = null;
      for (var i = 0; i < attempts.length; i++) {
        var result = previewShot(ai.world, self, foe, attempts[i], power, bounds);
        if (!best || result.score > best.result.score) best = { angle: attempts[i], result: result };
        /* A clean hit that also pushes them edgewards is good enough. */
        if (result.damage > 4 && !result.selfOut) break;
      }
      if (best && best.result.score > 2) angle = best.angle;
    }

    return { angle: angle, power: power };
  }

  /* How long to hold the charge so the meter lands near the wanted power. */
  function chargeTimeFor(ai, self, desired) {
    var rate = 1.4 * self.pen.charge;
    return U.clamp(desired / rate, 0.12, 1.4);
  }

  /* Called every frame while it is the AI's turn and the pen is settled. */
  function update(ai, self, foe, bounds, dt, world) {
    if (!self || !foe || !self.alive || !foe.alive) return null;

    if (ai.state === 'idle') {
      ai.timer -= dt;
      if (ai.timer > 0) return null;
      if (world) ai.world = world;
      var shot = chooseShot(ai, self, foe, bounds);
      ai.targetAngle = shot.angle;
      ai.desiredPower = shot.power;
      ai.chargeWindow = chargeTimeFor(ai, self, ai.desiredPower);
      ai.state = 'aiming';
      ai.timer = 0;
      return { type: 'start-aim' };
    }

    if (ai.state === 'aiming') {
      ai.timer += dt;
      var turnRate = 4.2 + (1 - ai.cfg.reaction) * 4.2;
      var delta = U.angleDelta(self.angle, ai.targetAngle);
      var stepAngle = Math.min(Math.abs(delta), turnRate * dt) * (delta < 0 ? -1 : 1);
      var nextAngle = self.angle + stepAngle;

      var settled = Math.abs(delta) < 0.035;
      if (settled || ai.timer > 0.9) {
        ai.state = 'charging';
        ai.timer = 0;
        return { type: 'begin-charge', angle: nextAngle };
      }
      return { type: 'aim', angle: nextAngle };
    }

    if (ai.state === 'charging') {
      ai.timer += dt;
      var wanted = ai.chargeWindow || 0.5;
      if (ai.timer >= wanted) {
        /* Back to idle so the next turn picks a fresh line (fresh error, fresh
           slip chance) instead of replaying the previous shot exactly. */
        ai.state = 'idle';
        ai.timer = ai.cfg.reaction * (0.85 + Math.random() * 0.6);
        return { type: 'release', power: ai.desiredPower };
      }
      return { type: 'hold-charge' };
    }

    if (ai.state === 'recovering') {
      ai.timer -= dt;
      if (ai.timer <= 0) {
        ai.state = 'idle';
        ai.timer = ai.cfg.reaction * (0.85 + Math.random() * 0.6);
      }
      return null;
    }

    return null;
  }

  function reset(ai) {
    ai.state = 'idle';
    ai.timer = ai.cfg.reaction;
    ai.jitterPhase = Math.random() * Math.PI * 2;
  }

  IC.ai = {
    create: createAI,
    update: update,
    reset: reset,
    chooseShot: chooseShot
  };
})(window.IC);
