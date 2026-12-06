/* ==========================================================================
   INK CLASH — physics
   A small, deterministic 2D solver for the desk. Pans are capsules built from
   three circles along their axis, which keeps collision response cheap while
   still allowing rotation, glancing hits and tip-first damage.
   ========================================================================== */
(function (IC) {
  'use strict';

  var U = IC.util;

  var STEP = 1 / 120;
  var MAX_STEPS = 6;
  var LINEAR_DAMP = 0.988;     // per 1/60 s
  var ANGULAR_DAMP = 0.93;
  var MAX_SPEED = 2100;
  var MIN_SPEED = 6;
  var RESTITUTION_PEN = 0.58;
  var KNOCKBACK = 0.55;
  var FRICTION = 0.22;
  var CONTACT_PAD = 1.35;      // wider contact band = forgiving aim
  var RECOIL_SHARE = 0.08;     // a pen that flies into a hit inks itself a little
  var EDGE_FORCE = 620;        // speed that can carry a pen over the desk rail
  var RAIL_BOUNCE = 0.55;      // otherwise the edge is a soft rail

  function createWorld(width, height, bounds) {
    return {
      width: width,
      height: height,
      bounds: bounds,
      bodies: [],
      obstacles: [],
      events: [],
      steps: 0,
      elapsed: 0
    };
  }

  function colliderPositions(body) {
    var half = body.length / 2 - body.radius;
    var cos = Math.cos(body.angle);
    var sin = Math.sin(body.angle);
    var out = [];
    for (var i = 0; i < body.offsets.length; i++) {
      var o = body.offsets[i];
      out.push({ x: body.x + cos * o, y: body.y + sin * o, ox: cos * o, oy: sin * o });
    }
    return out;
  }

  function createBody(opts) {
    var body = {
      kind: opts.kind || 'pen',
      playerId: opts.playerId || 0,
      pen: opts.pen,
      x: opts.x,
      y: opts.y,
      vx: 0,
      vy: 0,
      angle: opts.angle || 0,
      omega: 0,
      length: opts.pen.length,
      radius: opts.pen.radius,
      mass: opts.pen.mass,
      inertia: 1,
      health: opts.health == null ? 100 : opts.health,
      maxHealth: opts.maxHealth == null ? 100 : opts.maxHealth,
      alive: true,
      out: false,
      invuln: 0,
      stillTime: 0,
      trail: [],
      hitFlash: 0,
      lastHitBy: 0,
      offsets: [],
      distanceTravelled: 0
    };
    var half = body.length / 2 - body.radius;
    body.offsets = [-half, 0, half];
    body.inertia = Math.max(1, (body.mass * body.length * body.length) / 12);
    return body;
  }

  /* The desk rail.
     A pen that reaches the lip slowly is nudged back, so an idle pen never
     loses by accident. A pen driven into the edge hard enough is knocked clean
     off the desk — that is the arena-out knockout. A pen that has already
     crossed the line (shoved past the lip) never gets rescued. */
  function clampToRail(body, world) {
    if (world.frozen || !body.alive) return;
    var b = world.bounds;
    var r = body.radius * 0.6;
    var speed = Math.hypot(body.vx, body.vy);
    var hard = speed > EDGE_FORCE;
    var beyond = body.x < b.left || body.x > b.right || body.y < b.top || body.y > b.bottom;
    if (beyond) hard = true;

    var out = false;
    var margin = 6;

    if (body.x < b.left + r) {
      body.x = b.left + r;
      if (body.vx <= 0) {
        if (hard) { body.x = b.left - margin; out = true; }
        else { body.vx *= -RAIL_BOUNCE; body.omega *= 0.8; }
      }
    } else if (body.x > b.right - r) {
      body.x = b.right - r;
      if (body.vx >= 0) {
        if (hard) { body.x = b.right + margin; out = true; }
        else { body.vx *= -RAIL_BOUNCE; body.omega *= 0.8; }
      }
    }

    if (body.y < b.top + r) {
      body.y = b.top + r;
      if (body.vy <= 0) {
        if (hard) { body.y = b.top - margin; out = true; }
        else { body.vy *= -RAIL_BOUNCE; body.omega *= 0.8; }
      }
    } else if (body.y > b.bottom - r) {
      body.y = b.bottom - r;
      if (body.vy >= 0) {
        if (hard) { body.y = b.bottom + margin; out = true; }
        else { body.vy *= -RAIL_BOUNCE; body.omega *= 0.8; }
      }
    }

    /* The nudge that commits the pen past the lip counts only once the centre
       has genuinely crossed, so the centre rule stays the single definition of
       out everywhere in the game. */
    if (out) {
      var cx = U.clamp(body.x, b.left, b.right);
      var cy = U.clamp(body.y, b.top, b.bottom);
      if (body.x >= b.left - margin && body.x <= b.right + margin &&
          body.y >= b.top - margin && body.y <= b.bottom + margin) {
        /* still within the grace band: let checkBounds make the call */
        body.x = cx; body.y = cy;
        out = false;
      }
    }

    if (out) {
      body.alive = false;
      body.out = true;
      body.vx = 0; body.vy = 0; body.omega = 0;
      world.events.push({ type: 'knockout', body: body, playerId: body.playerId, x: body.x, y: body.y });
    }
  }

  function clampBody(body) {
    if (!isFinite(body.x)) body.x = 640;
    if (!isFinite(body.y)) body.y = 360;
    if (!isFinite(body.vx)) body.vx = 0;
    if (!isFinite(body.vy)) body.vy = 0;
    if (!isFinite(body.angle)) body.angle = 0;
    if (!isFinite(body.omega)) body.omega = 0;
    var speed = Math.hypot(body.vx, body.vy);
    if (speed > MAX_SPEED) {
      body.vx = (body.vx / speed) * MAX_SPEED;
      body.vy = (body.vy / speed) * MAX_SPEED;
    }
  }

  /* Steer the pen nose toward its flight direction while it travels. */
  function alignToVelocity(body, dt) {
    var speed = Math.hypot(body.vx, body.vy);
    if (speed < 70) return;
    var target = Math.atan2(body.vy, body.vx);
    var delta = U.angleDelta(body.angle, target);
    var rate = 9 * dt;
    if (Math.abs(delta) < rate) body.angle = target;
    else body.angle += delta > 0 ? rate : -rate;
  }

  function applyDamping(body, dt) {
    /* Desk friction dominates: a struck pen slides a short arc and stops. */
    var speed = Math.hypot(body.vx, body.vy);
    if (speed > 0) {
      /* Kinetic friction with a small viscous term, tuned so a half-power
         flick crosses about half the desk and a full-power one can reach the
         far edge. Pulling hard along the boards is what makes the desk feel
         big instead of like a shallow tray. */
      var glide = body.pen && body.pen.glide ? body.pen.glide : 1;
      var drop = (110 + speed * 0.219) * dt / Math.max(0.6, glide);
      if (speed <= drop) { body.vx = 0; body.vy = 0; }
      else {
        body.vx -= (body.vx / speed) * drop;
        body.vy -= (body.vy / speed) * drop;
      }
    }
    var f = Math.pow(LINEAR_DAMP, dt * 60);
    body.vx *= f;
    body.vy *= f;
    body.omega *= Math.pow(ANGULAR_DAMP, dt * 60);
    if (Math.hypot(body.vx, body.vy) < MIN_SPEED) { body.vx = 0; body.vy = 0; }
    if (Math.abs(body.omega) < 0.02) body.omega = 0;
  }

  /* ------------------------------ impulses ------------------------------- */
  function applyImpulse(body, ix, iy, contactX, contactY) {
    body.vx += ix / body.mass;
    body.vy += iy / body.mass;
    var rx = contactX - body.x;
    var ry = contactY - body.y;
    var torque = rx * iy - ry * ix;
    body.omega += torque / body.inertia;
  }

  function collideBodies(a, b, world, allowDamage) {
    if (!a.alive || !b.alive) return;
    var ca = colliderPositions(a);
    var cb = colliderPositions(b);
    for (var i = 0; i < ca.length; i++) {
      for (var j = 0; j < cb.length; j++) {
        var dx = cb[j].x - ca[i].x;
        var dy = cb[j].y - ca[i].y;
        var dist = Math.hypot(dx, dy);
        /* Slight padding widens the contact band so near-misses still clip. */
        var minDist = (a.radius + b.radius) * CONTACT_PAD;
        if (dist >= minDist || dist === 0) continue;

        var nx = dx / dist;
        var ny = dy / dist;
        var penetration = minDist - dist;

        /* Positional correction weighted by mass. */
        var totalMass = a.mass + b.mass;
        var corrA = (b.mass / totalMass) * penetration * 0.9;
        var corrB = (a.mass / totalMass) * penetration * 0.9;
        a.x -= nx * corrA;
        a.y -= ny * corrA;
        b.x += nx * corrB;
        b.y += ny * corrB;

        /* Relative velocity along the contact normal. */
        var rvx = b.vx - a.vx;
        var rvy = b.vy - a.vy;
        var velAlong = rvx * nx + rvy * ny;
        if (velAlong > 0) continue; // already separating

        /* Pre-impact speeds decide who "drove" this collision. */
        var aSpeed = Math.hypot(a.vx, a.vy);
        var bSpeed = Math.hypot(b.vx, b.vy);
        var invMass = 1 / a.mass + 1 / b.mass;
        /* KNOCKBACK < 1 keeps duels alive: pens skid and trade hits instead of
           one perfect strike ending the round. */
        var jImp = (-(1 + RESTITUTION_PEN) * velAlong * KNOCKBACK) / invMass;
        var ix = nx * jImp;
        var iy = ny * jImp;

        var contactX = ca[i].x + nx * a.radius;
        var contactY = ca[i].y + ny * a.radius;
        applyImpulse(a, -ix, -iy, contactX, contactY);
        applyImpulse(b, ix, iy, contactX, contactY);

        /* Light tangential friction so glancing blows spin the pens. */
        var tx = -ny;
        var ty = nx;
        var velT = rvx * tx + rvy * ty;
        var jt = (-velT * FRICTION) / invMass;
        a.vx -= tx * jt / a.mass;
        a.vy -= ty * jt / a.mass;
        b.vx += tx * jt / b.mass;
        b.vy += ty * jt / b.mass;

        /* Contact asymmetry: the pen that strikes hardest plants into its rival
           while the defender is driven away. Without this a well-aimed hit
           launches the attacker off the desk as often as the target, which
           makes precision feel punishing instead of skilful. */
        var speedA = Math.hypot(a.vx, a.vy);
        var speedB = Math.hypot(b.vx, b.vy);
        if (speedA > speedB * 1.1) {
          a.vx *= 0.8; a.vy *= 0.8;
        } else if (speedB > speedA * 1.1) {
          b.vx *= 0.8; b.vy *= 0.8;
        }

        var strength = Math.min(1, Math.abs(velAlong) / 900);
        world.events.push({
          type: 'collide',
          x: contactX,
          y: contactY,
          nx: nx,
          ny: ny,
          strength: strength,
          speed: Math.abs(velAlong)
        });

        /* What kind of contact was it? A square hit lands with the nose leading
           and strikes harder than a clip with the barrel. Grading contacts by
           the striker's own geometry rewards aim and keeps the outcome
           readable: the defender's facing never decides how much they bleed.

           Damage is one-directional: the pen that drove the collision inks the
           other one. Charging in therefore wins exchanges instead of costing
           the attacker an equal share of its own ink. A pen that flies into a
           hit still takes a little recoil so trades sting. */
        var aSquare = squareness(a, b, nx, ny, i);
        var bSquare = squareness(b, a, nx, ny, j);
        var impact = Math.abs(velAlong);

        if (allowDamage && impact > 55) {
          var aLead = 0.55 + aSquare * 0.85;
          var bLead = 0.55 + bSquare * 0.85;
          /* Whoever is moving faster is the one doing the inking. A pen that
             merely gets hit loses ink; a pen that charges in barely loses any. */
          if (aSpeed >= bSpeed) {
            damageFromHit(b, a, impact * aLead, world, contactX, contactY, aSquare, 1);
            damageFromHit(a, b, impact * 0.55, world, contactX, contactY, bSquare, RECOIL_SHARE);
          } else {
            damageFromHit(a, b, impact * bLead, world, contactX, contactY, bSquare, 1);
            damageFromHit(b, a, impact * 0.55, world, contactX, contactY, aSquare, RECOIL_SHARE);
          }
        }

        return; // one contact per pair per step keeps the solver stable
      }
    }
  }

  /* 1 = the striker's nose arrived square; 0 = it caught the rival sideways. */
  function squareness(body, other, nx, ny, colliderIndex) {
    if (colliderIndex === 0) return 0.34;       // barrel
    if (colliderIndex === 1) return 0.62;       // grip
    /* Nose: how far the tip leads toward the other pen. */
    var dx = other.x - body.x;
    var dy = other.y - body.y;
    var len = Math.hypot(dx, dy) || 1;
    var lead = (Math.cos(body.angle) * dx + Math.sin(body.angle) * dy) / len;
    return U.clamp(lead, 0, 1);
  }

  function damageFromHit(victim, attacker, impactSpeed, world, cx, cy, square, share) {
    if (victim.invuln > 0) return;
    share = share == null ? 1 : share;
    var noseFactor = 0.82 + U.clamp(square, 0, 1) * 0.55;
    /* A clean, committed hit is worth roughly a sixth of the ink bar; glancing
       contacts chip away, so aim and power both matter without either alone
       ending a round. */
    var base = (impactSpeed / 60) * attacker.pen.damage * noseFactor;
    var amount = base * victim.pen.resistance * 0.9 * share;
    amount = Math.max(0.4, Math.min(30, amount));
    victim.health = Math.max(0, victim.health - amount);
    victim.invuln = 0.12;
    victim.hitFlash = 1;
    victim.lastHitBy = attacker.playerId;
    world.events.push({
      type: 'ink',
      x: cx + U.rand(-8, 8),
      y: cy + U.rand(-8, 8),
      amount: amount,
      playerId: victim.playerId,
      color: attacker.pen.colors.ink,
      strength: Math.min(1, amount / 14)
    });
  }

  /* ----------------------------- obstacles ------------------------------- */
  function resolveObstacle(body, obstacle, world) {
    var cols = colliderPositions(body);
    for (var i = 0; i < cols.length; i++) {
      var c = cols[i];
      if (obstacle.shape === 'circle') {
        var dx = c.x - obstacle.cx;
        var dy = c.y - obstacle.cy;
        var dist = Math.hypot(dx, dy);
        var minDist = obstacle.cr + body.radius;
        if (dist < minDist && dist > 0) {
          var nx = dx / dist;
          var ny = dy / dist;
          var pen = minDist - dist;
          body.x += nx * pen;
          body.y += ny * pen;
          bounce(body, nx, ny, obstacle.restitution, c.x, c.y, world, cols);
          return;
        }
      } else {
        /* Closest point on the axis-aligned rect (expanded by the radius). */
        var halfW = obstacle.w / 2;
        var halfH = obstacle.h / 2;
        var nearestX = U.clamp(c.x, obstacle.left, obstacle.right);
        var nearestY = U.clamp(c.y, obstacle.top, obstacle.bottom);
        var ddx = c.x - nearestX;
        var ddy = c.y - nearestY;
        var d2 = ddx * ddx + ddy * ddy;
        if (d2 < body.radius * body.radius) {
          var d = Math.sqrt(d2);
          var nX, nY, push;
          if (d > 0.0001) {
            nX = ddx / d;
            nY = ddy / d;
            push = body.radius - d;
          } else {
            /* Centre inside the rect: push out along the shallowest axis. */
            var toLeft = Math.abs(c.x - obstacle.left);
            var toRight = Math.abs(obstacle.right - c.x);
            var toTop = Math.abs(c.y - obstacle.top);
            var toBottom = Math.abs(obstacle.bottom - c.y);
            var minEdge = Math.min(toLeft, toRight, toTop, toBottom);
            nX = 0; nY = 0;
            if (minEdge === toLeft) nX = -1;
            else if (minEdge === toRight) nX = 1;
            else if (minEdge === toTop) nY = -1;
            else nY = 1;
            push = body.radius + minEdge;
          }
          body.x += nX * push;
          body.y += nY * push;
          bounce(body, nX, nY, obstacle.restitution, c.x, c.y, world, cols);
          return;
        }
        /* Guard against NaN geometry sneaking in. */
        if (!isFinite(halfW) || !isFinite(halfH)) return;
      }
    }
  }

  function bounce(body, nx, ny, restitution, cx, cy, world, cols) {
    var velAlong = body.vx * nx + body.vy * ny;
    if (velAlong >= 0) return;
    var j = -(1 + restitution) * velAlong * body.mass;
    applyImpulse(body, nx * j, ny * j, cx, cy);
    if (Math.abs(velAlong) > 90) {
      world.events.push({
        type: 'wall',
        x: cx,
        y: cy,
        nx: nx,
        ny: ny,
        strength: Math.min(1, Math.abs(velAlong) / 1400)
      });
    }
  }

  /* ------------------------------- bounds -------------------------------- */
  function checkBounds(body, world) {
    if (!body.alive) return;
    if (world.frozen) return;
    var b = world.bounds;
    /* Centre rule, straight from the school desk: a pen is out when its CENTRE
       crosses the edge. A pen hanging half over the lip is still in, which is
       the call that used to start arguments and is now unambiguous. */
    var outside = body.x < b.left || body.x > b.right ||
                  body.y < b.top || body.y > b.bottom;
    if (outside) {
      body.alive = false;
      body.out = true;
      body.vx = 0;
      body.vy = 0;
      body.omega = 0;
      world.events.push({ type: 'knockout', body: body, playerId: body.playerId, x: body.x, y: body.y });
      return;
    }
    /* Soft containment: nothing is walled in, but keep the solver sane. */
    if (!isFinite(body.x) || !isFinite(body.y)) {
      body.alive = false;
      body.out = true;
      world.events.push({ type: 'knockout', body: body, playerId: body.playerId, x: body.x, y: body.y });
    }
  }

  /* -------------------------------- step -------------------------------- */
  function stepOnce(world, dt) {
    world.elapsed += dt;
    world.steps += 1;

    var bodies = world.bodies;
    for (var i = 0; i < bodies.length; i++) {
      var body = bodies[i];
      if (!body.alive) continue;

      clampBody(body);
      clampToRail(body, world);
      body.x += body.vx * dt;
      body.y += body.vy * dt;
      body.angle += body.omega * dt;
      applyDamping(body, dt);
      alignToVelocity(body, dt);
      if (body.invuln > 0) body.invuln -= dt;
      if (body.hitFlash > 0) body.hitFlash = Math.max(0, body.hitFlash - dt * 3.4);

      body.distanceTravelled += Math.hypot(body.vx, body.vy) * dt;

      /* Speed trail sampling for the renderer. */
      var speed = Math.hypot(body.vx, body.vy);
      if (speed > 220) {
        body.trail.push({ x: body.x, y: body.y, a: body.angle, life: 1 });
        if (body.trail.length > 14) body.trail.shift();
      }

      if (speed < 26) body.stillTime += dt;
      else body.stillTime = 0;
    }

    /* Trail decay */
    for (var t = 0; t < bodies.length; t++) {
      var tb = bodies[t];
      for (var k = tb.trail.length - 1; k >= 0; k--) {
        tb.trail[k].life -= dt * 1.6;
        if (tb.trail[k].life <= 0) tb.trail.splice(k, 1);
      }
    }

    for (var o = 0; o < world.obstacles.length; o++) {
      for (var bi = 0; bi < bodies.length; bi++) {
        if (bodies[bi].alive) resolveObstacle(bodies[bi], world.obstacles[o], world);
      }
    }

    if (bodies.length > 1 && bodies[0].alive && bodies[1].alive) {
      collideBodies(bodies[0], bodies[1], world, true);
    }

    for (var c = 0; c < bodies.length; c++) {
      checkBounds(bodies[c], world);
    }
  }

  function step(world, dt) {
    var remaining = Math.min(dt, 0.25);
    var steps = Math.min(MAX_STEPS, Math.ceil(remaining / STEP));
    if (steps <= 0) return;
    var h = remaining / steps;
    for (var i = 0; i < steps; i++) stepOnce(world, h);
  }

  function drainEvents(world) {
    var out = world.events;
    world.events = [];
    return out;
  }

  /* Obstacles arrive in normalised coordinates; convert once per match. */
  function buildObstacles(arena, bounds) {
    var w = bounds.right - bounds.left;
    var h = bounds.bottom - bounds.top;
    return arena.obstacles.map(function (obs) {
      var cx = bounds.left + obs.x * w;
      var cy = bounds.top + obs.y * h;
      if (obs.shape === 'circle') {
        var cr = obs.r * Math.min(w, h);
        return {
          kind: obs.kind,
          shape: 'circle',
          cx: cx,
          cy: cy,
          cr: cr,
          restitution: obs.restitution
        };
      }
      var rw = obs.w * w;
      var rh = obs.h * h;
      return {
        kind: obs.kind,
        shape: 'rect',
        cx: cx,
        cy: cy,
        w: rw,
        h: rh,
        left: cx - rw / 2,
        right: cx + rw / 2,
        top: cy - rh / 2,
        bottom: cy + rh / 2,
        radius: obs.radius || 8,
        restitution: obs.restitution
      };
    });
  }

  IC.physics = {
    STEP: STEP,
    createWorld: createWorld,
    createBody: createBody,
    colliderPositions: colliderPositions,
    step: step,
    drainEvents: drainEvents,
    buildObstacles: buildObstacles,
    applyImpulse: applyImpulse
  };
})(window.IC);
