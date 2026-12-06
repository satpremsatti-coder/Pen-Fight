/* ==========================================================================
   INK CLASH — canvas renderer
   Everything is drawn procedurally: no images, no sprite sheets, no external
   dependencies. The arena uses a fixed 1280x720 design space and is scaled to
   the element size on every frame.
   ========================================================================== */
(function (IC) {
  'use strict';

  var U = IC.util;
  var DESIGN_W = 1280;
  var DESIGN_H = 720;

  function createRenderer(canvas) {
    var ctx = canvas.getContext('2d', { alpha: false });
    return {
      canvas: canvas,
      ctx: ctx,
      width: DESIGN_W,
      height: DESIGN_H,
      dpr: 1,
      cssWidth: DESIGN_W,
      cssHeight: DESIGN_H,
      scale: 1,
      offsetX: 0,
      offsetY: 0,
      time: 0
    };
  }

  /* Fit the backing store to the element's CSS box, capped for mobile GPUs. */
  function resize(renderer) {
    var canvas = renderer.canvas;
    var rect = canvas.getBoundingClientRect();
    var cssW = Math.max(1, rect.width || DESIGN_W);
    var cssH = Math.max(1, rect.height || DESIGN_H);
    var dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    /* Cap total pixels so low-end phones keep a comfortable frame rate. */
    var maxPixels = 2600000;
    if (cssW * cssH * dpr * dpr > maxPixels) {
      dpr = Math.max(1, Math.sqrt(maxPixels / (cssW * cssH)));
    }
    var bw = Math.round(cssW * dpr);
    var bh = Math.round(cssH * dpr);
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }
    renderer.dpr = dpr;
    renderer.cssWidth = cssW;
    renderer.cssHeight = cssH;
    renderer.scale = Math.min(bw / DESIGN_W, bh / DESIGN_H);
    renderer.offsetX = (bw - DESIGN_W * renderer.scale) / 2;
    renderer.offsetY = (bh - DESIGN_H * renderer.scale) / 2;
    return { width: cssW, height: cssH, dpr: dpr };
  }

  /* Map a pointer position (CSS px, relative to the canvas) to design space. */
  function toDesign(renderer, clientX, clientY) {
    var rect = renderer.canvas.getBoundingClientRect();
    var px = (clientX - rect.left) * renderer.dpr;
    var py = (clientY - rect.top) * renderer.dpr;
    return {
      x: (px - renderer.offsetX) / renderer.scale,
      y: (py - renderer.offsetY) / renderer.scale
    };
  }

  /* ------------------------------ helpers -------------------------------- */
  function roundRect(ctx, x, y, w, h, r) {
    var radius = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + w - radius, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
    ctx.lineTo(x + w, y + h - radius);
    ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
    ctx.lineTo(x + radius, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
  }

  function paintBackground(renderer, theme) {
    var ctx = renderer.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = theme.surfaceDark;
    ctx.fillRect(0, 0, renderer.canvas.width, renderer.canvas.height);
  }

  /* Deterministic 0..1 noise so the grain is stable between frames. */
  function seeded(n) {
    var v = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return v - Math.floor(v);
  }

  /* Timber: long irregular grain, plank seams and a couple of dry knots. */
  function woodGrain(ctx, bounds, theme) {
    var h = bounds.height;
    var w = bounds.width;
    ctx.save();

    /* Soft warm banding across the plank */
    var band = ctx.createLinearGradient(0, bounds.top, 0, bounds.bottom);
    band.addColorStop(0, 'rgba(163, 122, 76, 0.10)');
    band.addColorStop(0.28, 'rgba(255, 246, 230, 0.22)');
    band.addColorStop(0.55, 'rgba(163, 122, 76, 0.06)');
    band.addColorStop(0.82, 'rgba(255, 246, 230, 0.16)');
    band.addColorStop(1, 'rgba(140, 100, 58, 0.14)');
    ctx.fillStyle = band;
    ctx.fillRect(bounds.left, bounds.top, w, h);

    /* Grain: many thin wandering lines */
    var lines = 46;
    for (var i = 0; i < lines; i++) {
      var f = i / lines;
      var baseY = bounds.top + f * h + (seeded(i) - 0.5) * 6;
      var amp = 4 + seeded(i + 40) * 16;
      var freq = 0.6 + seeded(i + 90) * 1.5;
      ctx.beginPath();
      ctx.strokeStyle = theme.line;
      ctx.globalAlpha = 0.07 + seeded(i + 7) * 0.13;
      ctx.lineWidth = seeded(i + 23) > 0.82 ? 2.4 : 1.1;
      ctx.moveTo(bounds.left - 20, baseY);
      for (var x = bounds.left; x <= bounds.right + 20; x += 26) {
        var t = (x - bounds.left) / w;
        var y = baseY + Math.sin(t * Math.PI * freq * 2 + i) * amp + Math.cos(t * Math.PI * freq * 5 + i * 2) * (amp * 0.28);
        ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    /* Plank seams */
    ctx.globalAlpha = 1;
    for (var p = 1; p <= 2; p++) {
      var py = bounds.top + (h / 3) * p;
      ctx.strokeStyle = 'rgba(120, 86, 48, 0.16)';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(bounds.left, py);
      ctx.lineTo(bounds.right, py);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255, 248, 232, 0.4)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(bounds.left, py + 2.4);
      ctx.lineTo(bounds.right, py + 2.4);
      ctx.stroke();
    }

    /* Two dry knots */
    for (var k = 0; k < 2; k++) {
      var kx = bounds.left + w * (0.2 + k * 0.52) + seeded(k + 5) * 80;
      var ky = bounds.top + h * (0.34 + k * 0.36);
      ctx.save();
      ctx.globalAlpha = 0.16;
      for (var ring = 1; ring <= 4; ring++) {
        ctx.beginPath();
        ctx.ellipse(kx, ky, 12 + ring * 9, 5 + ring * 4.2, 0.18, 0, Math.PI * 2);
        ctx.strokeStyle = '#8B5E33';
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }
      ctx.restore();
    }
    ctx.restore();
  }

  function linedPaper(ctx, bounds, theme) {
    var lineGap = 42;
    ctx.save();
    ctx.strokeStyle = theme.line;
    ctx.lineWidth = 1.4;
    ctx.globalAlpha = 0.9;
    for (var y = bounds.top + lineGap; y < bounds.bottom; y += lineGap) {
      ctx.beginPath();
      ctx.moveTo(bounds.left + 8, y);
      ctx.lineTo(bounds.right - 8, y);
      ctx.stroke();
    }
    /* Margin rule */
    ctx.strokeStyle = '#F0BFAA';
    ctx.lineWidth = 2;
    ctx.beginPath();
    var mx = bounds.left + bounds.width * 0.11;
    ctx.moveTo(mx, bounds.top);
    ctx.lineTo(mx, bounds.bottom);
    ctx.stroke();
    ctx.strokeStyle = '#F7D6C7';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(mx - 16, bounds.top);
    ctx.lineTo(mx - 16, bounds.bottom);
    ctx.stroke();
    ctx.restore();
  }

  function deskEdge(ctx, bounds, theme) {
    ctx.save();
    /* Inner highlight, then a darker outer lip to suggest a physical desk. */
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.5)';
    ctx.lineWidth = 3;
    ctx.strokeRect(bounds.left + 3, bounds.top + 3, bounds.width - 6, bounds.height - 6);

    ctx.strokeStyle = theme.edge;
    ctx.lineWidth = 10;
    ctx.globalAlpha = 0.28;
    ctx.strokeRect(bounds.left - 5, bounds.top - 5, bounds.width + 10, bounds.height + 10);

    /* Exposed "drop" strip makes the edge read as an elimination boundary. */
    var strip = 16;
    var grad = ctx.createLinearGradient(0, bounds.bottom, 0, bounds.bottom + strip + 10);
    grad.addColorStop(0, 'rgba(40, 26, 12, 0.22)');
    grad.addColorStop(1, 'rgba(40, 26, 12, 0)');
    ctx.globalAlpha = 1;
    ctx.fillStyle = grad;
    ctx.fillRect(bounds.left - 10, bounds.bottom, bounds.width + 20, strip + 10);
    ctx.restore();
  }

  function drawObstacles(ctx, world) {
    for (var i = 0; i < world.obstacles.length; i++) {
      var o = world.obstacles[i];
      ctx.save();
      ctx.shadowColor = 'rgba(60, 40, 18, 0.24)';
      ctx.shadowBlur = 16;
      ctx.shadowOffsetY = 6;

      if (o.kind === 'ruler') {
        roundRect(ctx, o.left, o.top, o.w, o.h, 6);
        ctx.fillStyle = '#F7E9D5';
        ctx.fill();
        ctx.shadowColor = 'transparent';
        ctx.strokeStyle = '#DEC7A5';
        ctx.lineWidth = 1.4;
        ctx.stroke();
        ctx.fillStyle = '#E8663D';
        roundRect(ctx, o.left, o.top, o.w, Math.max(4, o.h * 0.16), 4);
        ctx.fill();
        /* Ticks */
        ctx.strokeStyle = '#B69A77';
        ctx.lineWidth = 1.2;
        var step = 22;
        for (var x = o.left + 12; x < o.right - 6; x += step) {
          ctx.beginPath();
          ctx.moveTo(x, o.bottom - 4);
          ctx.lineTo(x, o.bottom - 4 - (Math.round(x) % 3 === 0 ? 11 : 7));
          ctx.stroke();
        }
      } else if (o.kind === 'eraser') {
        roundRect(ctx, o.left, o.top, o.w, o.h, 8);
        ctx.fillStyle = '#F3B6A0';
        ctx.fill();
        ctx.shadowColor = 'transparent';
        ctx.strokeStyle = '#DA9277';
        ctx.lineWidth = 1.4;
        ctx.stroke();
        ctx.fillStyle = '#173F84';
        roundRect(ctx, o.left + o.w * 0.62, o.top, o.w * 0.38, o.h, 8);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.4)';
        roundRect(ctx, o.left + 10, o.top + 8, o.w * 0.4, 5, 2.5);
        ctx.fill();
      } else if (o.kind === 'spiral') {
        ctx.shadowColor = 'transparent';
        ctx.beginPath();
        ctx.arc(o.cx, o.cy, o.cr, 0, Math.PI * 2);
        ctx.fillStyle = '#CDD8E7';
        ctx.fill();
        ctx.strokeStyle = '#96A6BC';
        ctx.lineWidth = 3;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(o.cx, o.cy, o.cr * 0.56, 0, Math.PI * 2);
        ctx.fillStyle = '#FFFDF8';
        ctx.fill();
        ctx.strokeStyle = '#B5C2D4';
        ctx.lineWidth = 1.6;
        ctx.stroke();
      } else {
        /* paper clip */
        roundRect(ctx, o.left, o.top, o.w, o.h, 6);
        ctx.fillStyle = '#E9EEF6';
        ctx.fill();
        ctx.shadowColor = 'transparent';
        ctx.strokeStyle = '#9AA6B6';
        ctx.lineWidth = 2.4;
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(o.left + 12, o.top + o.h * 0.5);
        ctx.lineTo(o.right - 12, o.top + o.h * 0.5);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  /* ------------------------------- pens ---------------------------------- */
  function drawPen(ctx, body, options) {
    var o = options || {};
    var pen = body.pen;
    var c = pen.colors;
    var len = body.length;
    var r = body.radius;
    var half = len / 2;

    ctx.save();
    ctx.translate(body.x, body.y);
    ctx.rotate(body.angle);

    /* Ground shadow */
    ctx.save();
    ctx.translate(3, 7);
    ctx.globalAlpha = 0.16;
    ctx.fillStyle = '#2C1C0A';
    roundRect(ctx, -half, -r, len, r * 2, r);
    ctx.fill();
    ctx.restore();

    /* Barrel */
    var grad = ctx.createLinearGradient(0, -r, 0, r);
    grad.addColorStop(0, c.bodyTop);
    grad.addColorStop(0.45, c.bodyMid);
    grad.addColorStop(1, c.bodyLow);
    roundRect(ctx, -half + r * 0.6, -r, len - r * 1.2, r * 2, r);
    ctx.fillStyle = grad;
    ctx.fill();

    /* Specular highlight */
    roundRect(ctx, -half + r * 1.4, -r * 0.62, len - r * 3.4, r * 0.42, r * 0.21);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.34)';
    ctx.fill();

    /* Nose cone (the front of the pen is +x in local space) */
    ctx.beginPath();
    ctx.moveTo(half - r * 0.2, -r * 0.86);
    ctx.lineTo(half + r * 0.9, 0);
    ctx.lineTo(half - r * 0.2, r * 0.86);
    ctx.closePath();
    ctx.fillStyle = c.metal;
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(half + r * 0.06, -r * 0.3);
    ctx.lineTo(half + r * 0.9, 0);
    ctx.lineTo(half + r * 0.06, r * 0.3);
    ctx.closePath();
    ctx.fillStyle = c.nib;
    ctx.fill();

    /* Cap end */
    roundRect(ctx, -half, -r * 1.02, r * 2.5, r * 2.04, r);
    ctx.fillStyle = c.cap;
    ctx.fill();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
    roundRect(ctx, -half + 4, -r * 0.62, r * 1.3, r * 0.34, r * 0.17);
    ctx.fill();

    /* Clip + band */
    if (pen.id === 'fountain' || pen.id === 'stylus') {
      ctx.fillStyle = c.clip;
      roundRect(ctx, -half + r * 0.5, -r * 1.18, len * 0.34, r * 0.34, r * 0.17);
      ctx.fill();
    } else {
      ctx.fillStyle = c.clip;
      ctx.globalAlpha = 0.6;
      roundRect(ctx, -half + r * 0.7, -r * 1.14, len * 0.26, r * 0.28, r * 0.14);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    ctx.fillStyle = c.band;
    roundRect(ctx, len * 0.06, -r * 1.02, r * 0.5, r * 2.04, r * 0.2);
    ctx.fill();

    /* Damage tint */
    if (body.hitFlash > 0) {
      ctx.globalAlpha = Math.min(0.5, body.hitFlash * 0.5);
      ctx.fillStyle = '#FFFDF8';
      roundRect(ctx, -half, -r * 1.1, len, r * 2.2, r);
      ctx.fill();
      ctx.globalAlpha = 1;
    }

    ctx.restore();
  }

  function drawTrail(ctx, body) {
    if (!body.trail.length) return;
    ctx.save();
    for (var i = 0; i < body.trail.length; i++) {
      var t = body.trail[i];
      var alpha = Math.max(0, t.life) * 0.26 * (i / body.trail.length);
      if (alpha <= 0.005) continue;
      ctx.save();
      ctx.translate(t.x, t.y);
      ctx.rotate(t.a);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = body.pen.colors.ink;
      var half = body.length / 2;
      roundRect(ctx, -half + 6, -body.radius * 0.7, body.length - 12, body.radius * 1.4, body.radius);
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }

  /* Aim guide: dotted ray + power wedge, drawn in the pen's own colour. */
  function drawAim(ctx, body, power, color) {
    var half = body.length / 2;
    var ox = body.x + Math.cos(body.angle) * (half + 14);
    var oy = body.y + Math.sin(body.angle) * (half + 14);
    var length = 120 + power * 220;

    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineCap = 'round';
    ctx.globalAlpha = 0.24 + power * 0.5;
    ctx.lineWidth = 3 + power * 4;
    ctx.setLineDash([2, 14]);
    ctx.beginPath();
    ctx.moveTo(ox, oy);
    ctx.lineTo(ox + Math.cos(body.angle) * length, oy + Math.sin(body.angle) * length);
    ctx.stroke();
    ctx.setLineDash([]);

    /* Nose marker */
    ctx.globalAlpha = 0.1 + power * 0.24;
    ctx.beginPath();
    ctx.arc(ox, oy, 10 + power * 16, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.restore();
  }

  /* Idle halo so each pen is identifiable even with colour-blind palettes. */
  function drawPenMarker(ctx, body, isActive) {
    if (!isActive) return;
    ctx.save();
    ctx.globalAlpha = 0.9;
    ctx.strokeStyle = body.pen.colors.ink;
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 7]);
    ctx.beginPath();
    ctx.arc(body.x, body.y, body.length * 0.56, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  /* ------------------------- effects & particles ------------------------- */
  function drawSplash(ctx, splash) {
    var life = splash.life;
    if (life <= 0) return;
    var alpha = Math.min(1, life * 1.4);
    ctx.save();
    ctx.globalAlpha = alpha * 0.9;
    ctx.fillStyle = splash.color;
    ctx.beginPath();
    var blobs = splash.blobs;
    for (var i = 0; i < blobs.length; i++) {
      var b = blobs[i];
      var radius = b.r * (0.7 + (1 - life) * 0.5);
      ctx.moveTo(splash.x + b.dx + radius, splash.y + b.dy);
      ctx.arc(splash.x + b.dx, splash.y + b.dy, radius, 0, Math.PI * 2);
    }
    ctx.fill();
    ctx.restore();
  }

  function drawSparks(ctx, sparks) {
    for (var i = 0; i < sparks.length; i++) {
      var s = sparks[i];
      if (s.life <= 0) continue;
      ctx.save();
      ctx.globalAlpha = Math.max(0, s.life);
      ctx.fillStyle = s.color;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  function drawImpactFlash(ctx, flash) {
    if (flash.life <= 0) return;
    var p = 1 - flash.life;
    ctx.save();
    ctx.globalAlpha = Math.max(0, flash.life) * 0.85;
    ctx.translate(flash.x, flash.y);
    ctx.rotate(flash.angle || 0);
    var size = 20 + p * 56;
    ctx.beginPath();
    for (var i = 0; i < 8; i++) {
      var a = (Math.PI * 2 * i) / 8;
      var rad = i % 2 === 0 ? size : size * 0.42;
      var px = Math.cos(a) * rad;
      var py = Math.sin(a) * rad;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fillStyle = flash.color || '#FFFDF8';
    ctx.fill();
    ctx.restore();
  }

  /* ------------------------------ top level ------------------------------ */
  function render(renderer, scene) {
    var ctx = renderer.ctx;
    var world = scene.world;
    var arena = scene.arena;
    var bounds = scene.bounds;
    var dpr = renderer.dpr;

    paintBackground(renderer, arena.theme);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.translate(renderer.offsetX, renderer.offsetY);
    ctx.scale(renderer.scale, renderer.scale);

    /* Surface */
    ctx.save();
    ctx.beginPath();
    ctx.rect(bounds.left, bounds.top, bounds.width, bounds.height);
    ctx.clip();
    ctx.fillStyle = arena.theme.surface;
    ctx.fillRect(bounds.left, bounds.top, bounds.width, bounds.height);
    if (arena.decor === 'wood') woodGrain(ctx, bounds, arena.theme);
    else linedPaper(ctx, bounds, arena.theme);

    /* Faint vignette to keep focus on the middle */
    var vg = ctx.createRadialGradient(
      bounds.left + bounds.width / 2, bounds.top + bounds.height / 2, bounds.width * 0.18,
      bounds.left + bounds.width / 2, bounds.top + bounds.height / 2, bounds.width * 0.72
    );
    vg.addColorStop(0, 'rgba(255,255,255,0)');
    vg.addColorStop(1, 'rgba(60, 40, 18, 0.13)');
    ctx.fillStyle = vg;
    ctx.fillRect(bounds.left, bounds.top, bounds.width, bounds.height);

    /* Splash stains under everything */
    for (var s = 0; s < scene.splashes.length; s++) drawSplash(ctx, scene.splashes[s]);

    drawObstacles(ctx, world);
    ctx.restore();

    deskEdge(ctx, bounds, arena.theme);

    /* Arena title etched in the corner */
    ctx.save();
    ctx.globalAlpha = 0.32;
    ctx.fillStyle = arena.theme.edge;
    ctx.font = '700 15px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(arena.name.toUpperCase(), bounds.right - 22, bounds.top + 30);
    ctx.restore();

    /* Pens */
    for (var i = 0; i < world.bodies.length; i++) {
      var body = world.bodies[i];
      if (!body.alive) continue;
      drawTrail(ctx, body);
      if (scene.aimBody === body && scene.aimPower > 0) {
        drawAim(ctx, body, scene.aimPower, body.pen.colors.ink);
      }
      drawPenMarker(ctx, body, scene.activeBody === body);
      drawPen(ctx, body, {});
      /* Player tag above the pen: a filled pill so it survives any desk tone */
      ctx.save();
      var label = 'P' + (body.playerId + 1);
      var labelY = body.y - body.length * 0.62 - 20;
      var pillW = 30, pillH = 19;
      ctx.globalAlpha = 0.94;
      ctx.fillStyle = body.pen.colors.ink;
      roundRect(ctx, body.x - pillW / 2, labelY, pillW, pillH, 9.5);
      ctx.fill();
      ctx.fillStyle = '#FFFDF8';
      ctx.font = '800 12px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, body.x, labelY + pillH / 2 + 0.5);
      ctx.restore();
    }

    /* Effects on top */
    for (var f = 0; f < scene.flashes.length; f++) drawImpactFlash(ctx, scene.flashes[f]);
    drawSparks(ctx, scene.sparks);

    /* Screen shake (applied with a nested translate so nothing drifts) */
    if (scene.shake > 0.05) {
      var sx = (Math.random() * 2 - 1) * scene.shake;
      var sy = (Math.random() * 2 - 1) * scene.shake;
      ctx.save();
      ctx.translate(sx, sy);
      ctx.restore();
    }

    /* Slow-motion tint */
    if (scene.slowmo > 0) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = 'rgba(11, 27, 51, ' + Math.min(0.26, scene.slowmo * 0.3) + ')';
      ctx.fillRect(0, 0, renderer.canvas.width, renderer.canvas.height);
      ctx.restore();
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  /* Standalone arena thumbnail for the setup card (canvas fallback unused). */
  IC.render = {
    DESIGN_W: DESIGN_W,
    DESIGN_H: DESIGN_H,
    createRenderer: createRenderer,
    resize: resize,
    toDesign: toDesign,
    render: render,
    roundRect: roundRect
  };
})(window.IC);
