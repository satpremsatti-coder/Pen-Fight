/* ==========================================================================
   INK CLASH — shared utilities
   ========================================================================== */
window.IC = window.IC || {};

(function (IC) {
  'use strict';

  var U = {
    clamp: function (v, min, max) { return v < min ? min : v > max ? max : v; },
    lerp: function (a, b, t) { return a + (b - a) * t; },
    rand: function (min, max) { return min + Math.random() * (max - min); },
    randInt: function (min, max) { return Math.floor(min + Math.random() * (max - min + 1)); },
    pick: function (list) { return list[Math.floor(Math.random() * list.length)]; },
    dist: function (ax, ay, bx, by) { var dx = bx - ax, dy = by - ay; return Math.sqrt(dx * dx + dy * dy); },
    deg: function (rad) { return (rad * 180) / Math.PI; },
    rad: function (deg) { return (deg * Math.PI) / 180; },

    /* Shortest signed angular difference from a to b. */
    angleDelta: function (a, b) {
      var d = (b - a) % (Math.PI * 2);
      if (d > Math.PI) d -= Math.PI * 2;
      if (d < -Math.PI) d += Math.PI * 2;
      return d;
    },

    approach: function (current, target, maxStep) {
      if (current < target) return Math.min(current + maxStep, target);
      return Math.max(current - maxStep, target);
    },

    formatClock: function (seconds) {
      var s = Math.max(0, Math.ceil(seconds));
      var m = Math.floor(s / 60);
      var r = s % 60;
      return m + ':' + (r < 10 ? '0' + r : r);
    },

    isFiniteNumber: function (v) { return typeof v === 'number' && isFinite(v); },

    qs: function (sel, root) { return (root || document).querySelector(sel); },
    qsa: function (sel, root) {
      return Array.prototype.slice.call((root || document).querySelectorAll(sel));
    },

    /* Add an event listener and return a remover so nothing accumulates. */
    listen: function (target, type, handler, options) {
      if (!target) return function () {};
      target.addEventListener(type, handler, options);
      return function () { target.removeEventListener(type, handler, options); };
    },

    prefersReducedMotion: function () {
      try {
        return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      } catch (e) {
        return false;
      }
    },

    isTextEntry: function (el) {
      if (!el) return false;
      var tag = (el.tagName || '').toLowerCase();
      return tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable === true;
    },

    /* Prevent iOS double-tap zoom and text selection on game surfaces. */
    noop: function () {}
  };

  IC.util = U;
})(window.IC);
