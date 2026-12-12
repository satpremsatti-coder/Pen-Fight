/* ==========================================================================
   INK CLASH — the arena
   The game is rendered only in 3D, in the classroom. This module owns the one
   surface the match draws into and talks to: it creates the pointer canvas,
   keeps the 3D stage loaded, and never substitutes a 2D renderer.

   If WebGL or a model is unavailable the arena reports the failure, and the
   app shows a retry screen. There is deliberately no flat fallback: what you
   see is what the pens collide with.
   ========================================================================== */
(function (IC) {
  'use strict';

  var DESIGN_W = 1280;
  var DESIGN_H = 720;

  function Arena(config) {
    this.canvas = config.canvas;        // transparent surface that takes input
    this.host = config.host;            // the #stage3d div the WebGL canvas mounts into
    this.onStatus = config.onStatus || function () {};
    this.stage = null;
    this.promise = null;
    this.error = null;
    this.status = 'idle';
  }

  Arena.designSize = function () { return { width: DESIGN_W, height: DESIGN_H }; };

  Arena.prototype.isReady = function () {
    return !!(this.stage && this.stage.ready);
  };

  /* Load once, share the promise, and keep the reason for any failure so the
     UI can show it instead of guessing. */
  Arena.prototype.ensure = function () {
    var self = this;
    if (this.isReady()) return Promise.resolve(this.stage);
    if (this.promise) return this.promise;
    if (!IC.Stage3D) {
      return this.reject('The 3D renderer is missing');
    }
    if (!IC.Stage3D.webglAvailable()) {
      return this.reject('This browser has no WebGL');
    }

    this.status = 'loading';
    this.onStatus({ status: 'loading', message: 'Setting the classroom…' });

    var stage = IC.Stage3D.create();
    this.promise = stage.load(function (progress, key) {
      var message = key === 'room' ? 'Arranging the desks…' : 'Unpacking the pens…';
      self.onStatus({ status: 'loading', message: message, progress: progress });
    }).then(function () {
      stage.mount(self.host);
      self.stage = stage;
      self.status = 'ready';
      self.error = null;
      self.onStatus({ status: 'ready' });
      return stage;
    }).catch(function (err) {
      self.error = (err && err.message) || 'unknown error';
      self.status = 'failed';
      self.promise = null;
      if (window.console && console.warn) {
        console.warn('[INK CLASH] 3D arena unavailable: ' + self.error);
      }
      self.onStatus({ status: 'failed', message: self.error });
      return null;
    });
    return this.promise;
  };

  Arena.prototype.reject = function (message) {
    var self = this;
    this.error = message;
    this.status = 'failed';
    this.onStatus({ status: 'failed', message: message });
    return Promise.resolve(null).then(function () { return null; });
  };

  Arena.prototype.resize = function () {
    if (this.stage && this.stage.ready) this.stage.resize();
  };

  Arena.prototype.pointerToDesign = function (clientX, clientY) {
    if (!this.isReady()) return null;
    return this.stage.pointerToDesign(clientX, clientY);
  };

  Arena.prototype.destroy = function () {
    if (this.stage) {
      if (this.stage.unmount) this.stage.unmount();
      if (this.stage.dispose) this.stage.dispose();
    }
    this.stage = null;
    this.promise = null;
    this.status = 'idle';
  };

  IC.Arena = {
    create: function (config) { return new Arena(config); },
    designSize: Arena.designSize,
    webglAvailable: function () { return !!(IC.Stage3D && IC.Stage3D.webglAvailable()); }
  };
})(window.IC);
