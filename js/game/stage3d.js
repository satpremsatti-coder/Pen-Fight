/* ==========================================================================
   INK CLASH — 3D stage
   The match physics stays a strict 2D simulation (it is what the tests and the
   aim maths rely on). This module presents that simulation inside the supplied
   classroom: every two-dimensional design coordinate is projected onto the
   floor, then lifted by the arena's height, so a pen at design x/y is drawn at
   the matching spot on the real desk while the camera can orbit, shake and
   push in on a knockout.

   Models are the user's own GLB files in assets/models:
     pen_gel.glb / pen_fountain.glb / pen_pencil.glb / pen_stylus.glb
     classroom.glb  (the environment, desks and chairs included)

   Everything degrades to the original canvas renderer if WebGL or a model is
   missing, so the game never depends on the 3D path being available.
   ========================================================================== */
(function (IC) {
  'use strict';

  /* Resolved relative to this file (js/game/), because dynamic import honours
     the importing module's URL, not the page. */
  /* three.js and GLTFLoader ship as one classic script (vendor/three/
     three-bundle.js) that exposes window.THREE. Loading them as ES modules
     made 3D silently unavailable whenever the page was opened from file://
     or served from an odd origin, because dynamic import() is blocked there. */

  /* Design space (1280x720) -> room metres. The arena keeps its 16:9 shape.
     The duel is played on a real desk in the classroom -- the big front desk
     top at (0.86, 1.75, 1.0), which is 2.69 x 1.15 m, close to 16:9 itself. */
  var DESIGN_W = 1280;
  var DESIGN_H = 720;
  var ARENA_W = 1.80;                          // metres, across the desk
  var SCALE = ARENA_W / DESIGN_W;              // metres per design unit
  var ARENA_D = DESIGN_H * SCALE;
  var ARENA_ORIGIN = { x: 0.86, z: 1.02 };     // design (640,360) lands here
  var DESK_Y = 1.752;                          // desk top + a hair
  /* Rendered pens are exactly their collision capsule. */
  var PEN_REF = 215;                           // design length of a standard pen

  function Stage() {
    this.ready = false;
    this.failed = false;
    this.THREE = null;
    this.canvas = null;
    this.renderer = null;
    this.world3d = null;      // the three.js scene (NOT the match state)
    this.camera = null;
    this.pens = {};
    this.penModels = {};
    this.arena = null;
    this.quality = 0;          // 0 = low, 1 = medium, 2 = high
    this.time = 0;
    this.shake = 0;
    this.aimVisible = false;
    this.aimPower = 0;
    this.aimColor = '#173F84';
    this.aimPoint = null;
    this.decor = [];
    this.splashes = [];
    this.trails = [];
    this.cameraGoal = null;
    this.cameraKick = 0;
    this.onProgress = null;
  }

  /* ------------------------------ capability ----------------------------- */

  /* Probe support without leaving a dangling context behind. Losing a context
     is asynchronous, and creating the real renderer in the same tick could make
     browsers refuse a fresh context, so this only reads the capabilities and
     lets the probe canvas be garbage collected normally. */
  function webglAvailable() {
    try {
      if (typeof window.WebGLRenderingContext === 'undefined' && typeof window.WebGL2RenderingContext === 'undefined') return false;
      var canvas = document.createElement('canvas');
      var gl = canvas.getContext('webgl2', { failIfMajorPerformanceCaveat: false })
        || canvas.getContext('webgl', { failIfMajorPerformanceCaveat: false })
        || canvas.getContext('experimental-webgl');
      return !!gl;
    } catch (e) {
      return false;
    }
  }

  /* three.js arrives as a classic script (see the note above) and is normally
     already present by the time a match starts. If the tag has not executed
     yet, wait for it rather than failing the whole 3D path. */
  var threeWaiters = null;

  function loadThree() {
    if (window.THREE && window.THREE.GLTFLoader && window.THREE.WebGLRenderer) {
      return Promise.resolve(window.THREE);
    }
    if (threeWaiters) return threeWaiters;

    threeWaiters = new Promise(function (resolve, reject) {
      var settled = false;
      var finish = function (ok) {
        if (settled) return;
        settled = true;
        if (ok && window.THREE && window.THREE.GLTFLoader) resolve(window.THREE);
        else { threeWaiters = null; reject(new Error('three.js failed to load')); }
      };

      var poll = function (tries) {
        if (window.THREE && window.THREE.GLTFLoader) return finish(true);
        if (tries <= 0) return finish(false);
        window.setTimeout(function () { poll(tries - 1); }, 100);
      };

      /* Nothing on the page, or the tag errored: add one and wait for it. */
      if (!document.querySelector('script[data-three]')) {
        var tag = document.createElement('script');
        tag.src = 'vendor/three/three-bundle.js';
        tag.setAttribute('data-three', '1');
        tag.onload = function () { finish(true); };
        tag.onerror = function () { finish(false); };
        (document.head || document.body || document.documentElement).appendChild(tag);
      }
      poll(60);
    });
    return threeWaiters;
  }

  /* A renderer that does not throw is still useless if the context was lost
     during creation (driver resets, GPU blacklists, too many contexts). */
  function contextIsLive(renderer) {
    try {
      if (!renderer || !renderer.getContext) return false;
      var gl = renderer.getContext();
      if (!gl) return false;
      if (gl.isContextLost && gl.isContextLost()) return false;
      return true;
    } catch (e) {
      return false;
    }
  }

  function pickQuality() {
    var w = window.innerWidth || 1024;
    var small = w < 760;
    var cores = navigator.hardwareConcurrency || 4;
    var touch = ('ontouchstart' in window);
    if (small || cores <= 4 || touch) return 1;
    return 2;
  }

  /* -------------------------------- loading ------------------------------ */

  Stage.prototype.load = function (onProgress) {
    var self = this;
    this.onProgress = onProgress || function () {};
    if (!webglAvailable()) {
      this.failed = true;
      return Promise.reject(new Error('WebGL unavailable'));
    }
    this.quality = pickQuality();

    return loadThree()
      .then(function (THREE) {
        var loader = new THREE.GLTFLoader();
        self.THREE = THREE;
        self.loader = loader;

        var files = {
          gel: 'assets/models/pen_gel.glb',
          fountain: 'assets/models/pen_fountain.glb',
          pencil: 'assets/models/pen_pencil.glb',
          stylus: 'assets/models/pen_stylus.glb',
          room: 'assets/models/classroom.glb'
        };
        var keys = Object.keys(files);
        var done = 0;
        return Promise.all(keys.map(function (key) {
          return new Promise(function (resolve) {
            loader.load(files[key], function (gltf) {
              done += 1;
              self.onProgress(done / keys.length, key);
              resolve({ key: key, gltf: gltf });
            }, undefined, function () {
              /* A missing model must not break the game. */
              done += 1;
              self.onProgress(done / keys.length, key);
              resolve({ key: key, gltf: null });
            });
          });
        }));
      })
      .then(function (results) {
        var loaded = {};
        results.forEach(function (r) { loaded[r.key] = r.gltf; });
        if (!loaded.room) throw new Error('classroom.glb missing');
        self.build(loaded);
        self.ready = true;
        return self;
      })
      .catch(function (err) {
        self.failed = true;
        if (window.console && console.warn) console.warn('[INK CLASH] 3D stage unavailable:', err && err.message);
        throw err;
      });
  };

  /* ------------------------------- building ------------------------------ */

  Stage.prototype.build = function (loaded) {
    var THREE = this.THREE;

    var renderer = new THREE.WebGLRenderer({
      antialias: this.quality > 0,
      alpha: false,
      stencil: false,
      depth: true,
      preserveDrawingBuffer: false,
      /* Integrated GPUs on laptops are the common case; 'high-performance'
         can push the browser onto a broken discrete path or fail outright. */
      powerPreference: 'default',
      failIfMajorPerformanceCaveat: false
    });
    if (!contextIsLive(renderer)) {
      throw new Error('WebGL context unavailable');
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.quality > 1 ? 2 : 1.5));
    renderer.shadowMap.enabled = this.quality > 1;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    if ('outputColorSpace' in renderer) renderer.outputColorSpace = THREE.SRGBColorSpace;
    if ('toneMapping' in renderer) {
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.15;
    }
    this.renderer = renderer;

    var scene = new THREE.Scene();
    scene.background = new THREE.Color(0xcdd6e2);
    /* Fog only softens the far wall; anything nearer than 11 m stays crisp so
       the desk never looks washed out. */
    if ('fog' in scene) scene.fog = new THREE.Fog(0xd2dae5, 11, 27);
    this.world3d = scene;

    var camera = new THREE.PerspectiveCamera(46, 16 / 9, 0.05, 90);
    camera.position.set(ARENA_ORIGIN.x, DESK_Y + 0.98, ARENA_ORIGIN.z + 1.34);
    camera.lookAt(ARENA_ORIGIN.x, DESK_Y + 0.01, ARENA_ORIGIN.z - 0.12);
    this.camera = camera;

    /* --- classroom ------------------------------------------------------ */
    var room = loaded.room.scene;
    /* The pack is faithful PBR but untextured and almost entirely white, which
       reads as grey plastic under game lighting. These tints are keyed on the
       authored material names so the boards, desk tops, chair shells and metal
       frames separate from each other. */
    var TINTS = {
      'Material.003': [0.62, 0.52, 0.41],   // floor boards: warm timber
      'Material.002': [0.82, 0.76, 0.66],   // desk tops: pale birch
      'Material.004': [0.86, 0.80, 0.69],   // desk edges
      'Material.005': [0.55, 0.60, 0.68],   // chair shells: cool grey-blue
      'Material.006': [0.78, 0.73, 0.63],   // desk sides
      'Material.009': [0.70, 0.75, 0.82],
      'material_3':   [0.30, 0.31, 0.34],   // metal frame
      'material_4':   [0.10, 0.10, 0.11]    // dark caps and feet
    };
    room.traverse(function (o) {
      if (!o.isMesh) return;
      o.castShadow = false;
      o.receiveShadow = true;
      var materials = Array.isArray(o.material) ? o.material : [o.material];
      materials.forEach(function (m) {
        if (!m) return;
        m.side = THREE.FrontSide;
        var tint = TINTS[m.name];
        if (m.color) {
          if (tint) m.color.setRGB(tint[0], tint[1], tint[2]);
          else {
            var hsl = {};
            m.color.getHSL(hsl);
            m.color.setHSL(hsl.h, Math.min(1, hsl.s * 1.04), hsl.l * 0.97 + 0.01);
          }
        }
        if ('envMapIntensity' in m) m.envMapIntensity = 0.6;
        m.needsUpdate = true;
      });
    });
    this.roomBox = new THREE.Box3().setFromObject(room);
    scene.add(room);
    this.room = room;

    this.addLighting();
    this.addDust();

    /* --- pens ------------------------------------------------------------ */
    var self = this;
    ['gel', 'fountain', 'pencil', 'stylus'].forEach(function (key) {
      var gltf = loaded[key];
      var group = new THREE.Group();
      var model;
      if (gltf) {
        model = gltf.scene;
        model.traverse(function (o) {
          if (!o.isMesh) return;
          o.castShadow = true;
          o.receiveShadow = false;
          var materials = Array.isArray(o.material) ? o.material : [o.material];
          materials.forEach(function (m) {
            if (!m) return;
            m.roughness = Math.min(1, Math.max(0.22, m.roughness == null ? 0.42 : m.roughness));
            m.metalness = Math.min(1, Math.max(0, m.metalness == null ? 0.12 : m.metalness));
            if ('envMapIntensity' in m) m.envMapIntensity = 0.85;
            m.needsUpdate = true;
          });
        });
      } else {
        model = fallbackPen(THREE);
      }
      /* Normalised assets are 1 unit long on +Z with the nose at +Z. */
      model.scale.setScalar(1);
      group.add(model);
      group.visible = false;
      scene.add(group);
      self.penModels[key] = group;
    });
    /* One mesh per PLAYER, cloned from the pen template on first sight. Four
       teams can pick the same pen; sharing one mesh would stack them all on
       the first player's coordinates. */
    this.penInstances = {};

    /* A per-player clone of a pen template, added to the scene on first use. */
  Stage.prototype.penInstance = function (playerId, penKey) {
    var key = penKey + ':' + playerId;
    if (this.penInstances[key]) return this.penInstances[key];
    var template = this.penModels[penKey] || this.penModels.gel;
    if (!template) return null;
    var clone = template.clone(true);
    clone.traverse(function (o) {
      if (!o.isMesh || !o.material) return;
      /* Clone materials so one team's tint never leaks into another's pen. */
      o.material = Array.isArray(o.material)
        ? o.material.map(function (m) { return m.clone(); })
        : o.material.clone();
      o.castShadow = true;
    });
    clone.visible = true;
    this.world3d.add(clone);
    this.penInstances[key] = clone;
    return clone;
  };

  /* --- aim guide, ring and trail --------------------------------------- */
    /* The aim guide is a tapered arrow lying on the desk: a thin shaft that
       widens into a head at the far end, so the shot's direction and power read
       at a glance in 3D the way they do in the 2D arena. */
    var aimShape = new THREE.Shape();
    aimShape.moveTo(0, -0.026);
    aimShape.lineTo(0.66, -0.026);
    aimShape.lineTo(0.66, -0.092);
    aimShape.lineTo(1.0, 0);
    aimShape.lineTo(0.66, 0.092);
    aimShape.lineTo(0.66, 0.026);
    aimShape.lineTo(0, 0.026);
    aimShape.closePath();
    var aimGeo = new THREE.ShapeGeometry(aimShape);
    this.aimMesh = new THREE.Mesh(aimGeo, new THREE.MeshBasicMaterial({
      color: 0x173f84, transparent: true, opacity: 0.7, depthWrite: false,
      side: THREE.DoubleSide
    }));
    this.aimMesh.rotation.x = -Math.PI / 2;
    this.aimMesh.visible = false;
    this.aimMesh.renderOrder = 3;
    this.aimMesh.material.depthTest = false;
    scene.add(this.aimMesh);

    /* A dashed guide under it, so the line is legible on a busy desk. */
    var dashGeo = new THREE.PlaneGeometry(1, 0.012);
    dashGeo.translate(0.5, 0, 0);
    this.aimDash = new THREE.Mesh(dashGeo, new THREE.MeshBasicMaterial({
      color: 0xffffff, transparent: true, opacity: 0.85, depthWrite: false
    }));
    this.aimDash.rotation.x = -Math.PI / 2;
    this.aimDash.visible = false;
    this.aimDash.renderOrder = 4;
    this.aimDash.material.depthTest = false;
    scene.add(this.aimDash);

    var ringGeo = new THREE.RingGeometry(0.9, 0.98, 64);
    this.ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({
      color: 0x173f84, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false
    }));
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.position.y = DESK_Y + 0.012;
    this.ring.visible = false;
    scene.add(this.ring);

    /* Arena props (ruler, eraser, spiral binding, paperclip) get simple 3D
       bodies so the notebook layout is readable from the camera. */
    this.propGroup = new THREE.Group();
    scene.add(this.propGroup);
    this.propMeshes = [];
    this.buildProps();

    this.trailGroup = new THREE.Group();
    scene.add(this.trailGroup);

    this.splashGroup = new THREE.Group();
    scene.add(this.splashGroup);

    this.resize();
  };

  function fallbackPen(THREE) {
    var g = new THREE.Group();
    var body = new THREE.Mesh(
      new THREE.CylinderGeometry(0.028, 0.032, 0.86, 18),
      new THREE.MeshStandardMaterial({ color: 0xd9dde4, roughness: 0.34, metalness: 0.2 })
    );
    body.rotation.x = Math.PI / 2;
    body.position.z = 0.02;
    g.add(body);
    var nose = new THREE.Mesh(
      new THREE.ConeGeometry(0.028, 0.14, 16),
      new THREE.MeshStandardMaterial({ color: 0x2b3442, roughness: 0.5 })
    );
    nose.rotation.x = Math.PI / 2;
    nose.position.z = 0.52;
    g.add(nose);
    return g;
  }

  Stage.prototype.addLighting = function () {
    var THREE = this.THREE;
    var scene = this.world3d;

    /* Warm-cool contrast does the heavy lifting: a cool sky bounce with a warm
       floor bounce stops the untextured classroom reading as flat white. */
    var hemi = new THREE.HemisphereLight(0xdfe9ff, 0x6b5442, 0.55);
    scene.add(hemi);

    var key = new THREE.DirectionalLight(0xfff2dd, 1.55);
    key.position.set(-6.5, 9.5, 5.5);
    key.target.position.set(0, 0.8, 0);
    scene.add(key.target);
    if (this.quality > 1) {
      key.castShadow = true;
      key.shadow.mapSize.set(1536, 1536);
      key.shadow.camera.near = 1;
      key.shadow.camera.far = 26;
      key.shadow.camera.left = -7;
      key.shadow.camera.right = 7;
      key.shadow.camera.top = 7;
      key.shadow.camera.bottom = -7;
      key.shadow.bias = -0.0012;
      key.shadow.normalBias = 0.02;
    }
    scene.add(key);

    /* Cool bounce from the window wall keeps the ink blues alive. */
    var fill = new THREE.DirectionalLight(0xbfd6ff, 0.45);
    fill.position.set(7, 4.5, -4);
    scene.add(fill);

    /* A tight warm pool over the desk pulls the eye to the play area. */
    var under = new THREE.PointLight(0xffe4c4, 0.85, 6.5, 2.2);
    under.position.set(ARENA_ORIGIN.x, DESK_Y + 1.05, ARENA_ORIGIN.z + 0.15);
    scene.add(under);
  };

  /* Slow floating dust sells the scale of the room. */
  Stage.prototype.addDust = function () {
    var THREE = this.THREE;
    var count = this.quality > 1 ? 160 : 80;
    var geo = new THREE.BufferGeometry();
    var positions = new Float32Array(count * 3);
    for (var i = 0; i < count; i++) {
      positions[i * 3] = (Math.random() - 0.5) * 9;
      positions[i * 3 + 1] = 0.4 + Math.random() * 4;
      positions[i * 3 + 2] = (Math.random() - 0.5) * 7;
    }
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    var mat = new THREE.PointsMaterial({
      color: 0xfff6e4, size: 0.028, transparent: true, opacity: 0.55, depthWrite: false
    });
    this.dust = new THREE.Points(geo, mat);
    this.world3d.add(this.dust);
  };

  /* ------------------------------- lifecycle ----------------------------- */

  Stage.prototype.mount = function (host) {
    if (!this.ready || !this.renderer) return false;
    var canvas = this.renderer.domElement;
    canvas.className = 'stage3d-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    host.appendChild(canvas);
    this.canvas = canvas;
    this.resize();
    return true;
  };

  Stage.prototype.unmount = function () {
    if (this.canvas && this.canvas.parentNode) this.canvas.parentNode.removeChild(this.canvas);
    this.canvas = null;
  };

  Stage.prototype.resize = function () {
    if (!this.renderer) return;
    var host = this.renderer.domElement.parentNode;
    if (!host) return;
    var rect = host.getBoundingClientRect();
    var w = Math.max(1, Math.round(rect.width));
    var h = Math.max(1, Math.round(rect.height));
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.width = w;
    this.height = h;
  };

  Stage.prototype.setQuality = function (level) {
    if (!this.renderer) return;
    this.quality = level;
    this.renderer.shadowMap.enabled = level > 1;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, level > 1 ? 2 : 1.25));
    this.resize();
  };

  /* ------------------------- design space mapping ------------------------ */

  /* Design x/y -> world x/z on the desk top. x runs left-to-right, y runs
     away from the camera, so a top-down arena lands flat on the floor. */
  Stage.prototype.toWorld = function (x, y, out) {
    var v = out || { x: 0, y: 0, z: 0 };
    v.x = ARENA_ORIGIN.x + (x - DESIGN_W / 2) * SCALE;
    v.y = DESK_Y;
    v.z = ARENA_ORIGIN.z + (y - DESIGN_H / 2) * SCALE;
    return v;
  };

  Stage.prototype.worldToDesign = function (wx, wz) {
    return {
      x: (wx - ARENA_ORIGIN.x) / SCALE + DESIGN_W / 2,
      y: (wz - ARENA_ORIGIN.z) / SCALE + DESIGN_H / 2
    };
  };

  /* ------------------------------- updating ------------------------------ */

  /* Called every frame with the live match scene. */
  Stage.prototype.update = function (scene, dt) {
    if (!this.ready) return;
    var THREE = this.THREE;
    this.time += dt;

    var bounds = scene.bounds;
    var boundsCentreX = bounds.left + bounds.width / 2;
    var boundsCentreY = bounds.top + bounds.height / 2;
    var dx = (boundsCentreX - DESIGN_W / 2) * SCALE;
    var dz = (boundsCentreY - DESIGN_H / 2) * SCALE;

    /* The arena is a rug on the classroom boards: it reads as part of the room
       and gives the playfield a crisp, visible boundary. */
    if (!this.rug) {
      var rugGeo = new THREE.PlaneGeometry(ARENA_W + 0.12, ARENA_D + 0.12, 1, 1);
      var rugMat = new THREE.MeshStandardMaterial({
        color: 0xb7c3d6, roughness: 1, metalness: 0
      });
      this.rug = new THREE.Mesh(rugGeo, rugMat);
      this.rug.rotation.x = -Math.PI / 2;
      this.rug.position.y = DESK_Y + 0.002;
      this.rug.receiveShadow = true;
      this.world3d.add(this.rug);

      var borderGeo = new THREE.PlaneGeometry(ARENA_W + 0.12, ARENA_D + 0.12);
      var edgeGeo = new THREE.EdgesGeometry(borderGeo);
      this.rugEdge = new THREE.LineSegments(edgeGeo, new THREE.LineBasicMaterial({
        color: 0x6d7d96, transparent: true, opacity: 0.55
      }));
      this.rugEdge.rotation.x = -Math.PI / 2;
      this.rugEdge.position.y = DESK_Y + 0.004;
      this.world3d.add(this.rugEdge);
      borderGeo.dispose();

      /* A woven border band inside the rug edge. */
      var bandGeo = new THREE.RingGeometry(0, 1, 4);
      var bandShape = new THREE.Shape();
      var ow = (ARENA_W + 0.12) / 2, od = (ARENA_D + 0.12) / 2;
      bandShape.moveTo(-ow, -od); bandShape.lineTo(ow, -od);
      bandShape.lineTo(ow, od); bandShape.lineTo(-ow, od); bandShape.closePath();
      var hole = new THREE.Path();
      var iw = ow - 0.055, id = od - 0.055;
      hole.moveTo(-iw, -id); hole.lineTo(-iw, id);
      hole.lineTo(iw, id); hole.lineTo(iw, -id); hole.closePath();
      bandShape.holes.push(hole);
      var band = new THREE.Mesh(
        new THREE.ShapeGeometry(bandShape),
        new THREE.MeshStandardMaterial({ color: 0x93a2ba, roughness: 1 })
      );
      band.rotation.x = -Math.PI / 2;
      band.position.y = DESK_Y + 0.003;
      band.receiveShadow = true;
      this.world3d.add(band);
      this.rugBand = band;
      bandGeo.dispose();
    }
    var arenaTheme = (scene.arena && scene.arena.three) || {};
    var rugCentre = this.toWorld(DESIGN_W / 2, DESIGN_H / 2);
    this.rug.position.set(rugCentre.x, DESK_Y + 0.002, rugCentre.z);
    this.rugEdge.position.set(rugCentre.x, DESK_Y + 0.004, rugCentre.z);
    this.rugBand.position.set(rugCentre.x, DESK_Y + 0.003, rugCentre.z);
    this.rug.material.color.set(arenaTheme.rug || 0xb7c3d6);
    this.rugBand.material.color.set(arenaTheme.rugEdge || 0x93a2ba);

    var self = this;
    var world = scene.world || { bodies: [] };

    /* --- pens ------------------------------------------------------------ */
    /* Pick the model from the pen the body is actually using. Pen ids match
       the model keys, so a pen always renders as itself; anything unknown
       falls back to the gel pen rather than drawing nothing. */
    /* Team colours so four individual teams stay readable on the desk. */
    var TEAM_TINTS = [0x173f84, 0xe8663d, 0x2f8f5b, 0x8b5cf6];
    for (var i = 0; i < world.bodies.length; i++) {
      var body = world.bodies[i];
      var penId = (body.pen && body.pen.id) || null;
      var penKey = this.penModels[penId]
        ? penId
        : (body.playerId === 0 ? 'gel' : 'pencil');
      var group = this.penInstance(body.playerId, penKey);
      if (!group) continue;
      if (body.playerId > 1) {
        var tint = TEAM_TINTS[body.playerId % TEAM_TINTS.length];
        group.traverse(function (o) {
          if (o.isMesh && o.material && 'emissive' in o.material) {
            o.material.emissive.setHex(tint);
            o.material.emissiveIntensity = 0.22;
          }
        });
      }
      if (!body.alive) {
        group.visible = false;
        continue;
      }
      group.visible = true;
      /* The model is one unit long, so this is exactly the collision length. */
      var len = (body.length || PEN_REF) * SCALE;
      group.scale.setScalar(len);
      var pos = this.toWorld(body.x, body.y);
      group.position.set(pos.x, DESK_Y + Math.max(0.04, len * 0.055), pos.z);
      /* Design space: +x right, +y away. Model space: nose along +Z. */
      /* Design angle 0 points along +x (right); the models point along +z. */
      group.rotation.set(0, Math.PI / 2 - body.angle, 0);
      /* A whisper of roll so the pens feel physical, never enough to hide a hit. */
      group.rotation.x = Math.sin(this.time * 0.8 + i) * 0.015;
      var flash = body.hitFlash || 0;
      var lift = Math.max(0.04, len * 0.055);
      group.position.y = DESK_Y + lift + (flash > 0 ? Math.sin(flash * Math.PI) * 0.03 : 0);
    }

    /* --- active marker ring ---------------------------------------------- */
    var active = scene.activeBody;
    if (active && active.alive) {
      var ringPos = this.toWorld(active.x, active.y);
      this.ring.position.set(ringPos.x, DESK_Y + 0.014, ringPos.z);
      this.ring.visible = true;
      var pulse = 1 + Math.sin(this.time * 3.2) * 0.04;
      this.ring.scale.setScalar(pulse * Math.max(0.14, ((active.length || PEN_REF) * SCALE) * 0.85));
      this.ring.material.opacity = 0.32 + Math.sin(this.time * 3.2) * 0.12;
      this.ring.material.color.set(active.playerId === 0 ? 0x173f84 : 0xe8663d);
    } else {
      this.ring.visible = false;
    }

    /* --- aim guide -------------------------------------------------------- */
    /* Shown for the whole of a player's turn: an idle arrow at the pen's nose
       while they choose, growing and brightening as they charge. */
    var aimBody = scene.aimBody;
    if (aimBody && aimBody.alive) {
      var from = this.toWorld(aimBody.x, aimBody.y);
      var nose = (aimBody.length || PEN_REF) * SCALE * 0.5;
      var power = scene.aimPower || 0;
      var reach = Math.max(0.34, nose * 1.1) + 0.2 + power * 0.75;
      var ax = from.x + Math.cos(aimBody.angle) * nose;
      var az = from.z + Math.sin(aimBody.angle) * nose;

      /* The guide must sit ABOVE the rug (which is at DESK_Y + 0.002) or it is
         buried inside the mat and never visible. */
      var AIM_Y = DESK_Y + 0.03;
      this.aimMesh.position.set(ax, AIM_Y, az);
      this.aimMesh.rotation.set(-Math.PI / 2, 0, -aimBody.angle);
      /* Only stretch along the shot; squashing Y to the pen width made the
         arrow a hairline that the white centre line completely covered. */
      this.aimMesh.scale.set(reach, 1, 1);
      /* Always bright enough to read, and it warms as the charge builds. */
      this.aimMesh.material.color.set(power > 0.65 ? 0xffb37a : aimBody.pen.colors.ink);
      this.aimMesh.material.opacity = 0.82 + power * 0.18;
      this.aimMesh.visible = true;

      this.aimDash.position.set(ax, AIM_Y + 0.001, az);
      this.aimDash.rotation.set(-Math.PI / 2, 0, -aimBody.angle);
      this.aimDash.scale.set(reach, 1, 1);
      this.aimDash.material.opacity = 0.85;
      this.aimDash.visible = true;
    } else {
      this.aimMesh.visible = false;
      this.aimDash.visible = false;
    }

    /* --- arena props ------------------------------------------------------ */
    this.syncProps(scene);

    /* --- splashes (ink stains on the floor) ------------------------------- */
    this.syncSplashes(scene);

    /* --- streaks behind fast pens ----------------------------------------- */
    this.syncTrails(scene, dt);

    /* --- camera ------------------------------------------------------------ */
    this.shakeAmount = this.shakeAmount == null ? 0 : this.shakeAmount;
    this.shakeAmount += ((scene.shake || 0) - this.shakeAmount) * Math.min(1, dt * 18);
    this.updateCamera(scene, dt);

    /* --- dust ------------------------------------------------------------- */
    if (this.dust) {
      this.dust.rotation.y += dt * 0.02;
      this.dust.position.y = Math.sin(this.time * 0.22) * 0.06;
    }
  };

  Stage.prototype.buildProps = function () {
    var THREE = this.THREE;
    var self = this;
    function material(color, roughness, metalness) {
      return new THREE.MeshStandardMaterial({
        color: color, roughness: roughness == null ? 0.5 : roughness,
        metalness: metalness == null ? 0.05 : metalness
      });
    }
    /* Kind -> geometry recipe. Everything is built at unit size then scaled. */
    this.propRecipe = {
      ruler: function () {
        return new THREE.Mesh(new THREE.BoxGeometry(1, 0.035, 1), material(0xcfd8e3, 0.32, 0.55));
      },
      eraser: function () {
        var g = new THREE.Group();
        var body = new THREE.Mesh(new THREE.BoxGeometry(1, 0.11, 1), material(0xf2b3a0, 0.85));
        body.position.y = -0.02;
        g.add(body);
        var sleeve = new THREE.Mesh(new THREE.BoxGeometry(1.01, 0.055, 0.42), material(0x1d4c8f, 0.7));
        sleeve.position.set(0, 0.04, 0);
        g.add(sleeve);
        return g;
      },
      spiral: function () {
        var g = new THREE.Group();
        var ring = new THREE.Mesh(
          new THREE.TorusGeometry(0.5, 0.16, 8, 18, Math.PI * 1.35),
          material(0xa9b4c4, 0.28, 0.75)
        );
        ring.rotation.x = Math.PI / 2;
        g.add(ring);
        return g;
      },
      paperclip: function () {
        var g = new THREE.Group();
        var outer = new THREE.Mesh(
          new THREE.TorusGeometry(0.42, 0.1, 6, 14, Math.PI * 1.6),
          material(0xb9c3d2, 0.25, 0.8)
        );
        outer.rotation.x = Math.PI / 2;
        g.add(outer);
        var inner = new THREE.Mesh(
          new THREE.TorusGeometry(0.24, 0.085, 6, 12, Math.PI * 1.35),
          material(0xb9c3d2, 0.25, 0.8)
        );
        inner.rotation.x = Math.PI / 2;
        inner.position.set(0.06, 0.005, -0.04);
        g.add(inner);
        return g;
      }
    };
  };

  /* Rebuild the prop set for the current arena. Cheap: at most six props. */
  Stage.prototype.syncProps = function (scene) {
    var world = scene.world;
    var obstacles = (world && world.obstacles) || [];
    var signature = obstacles.map(function (o) { return o.kind; }).join(',');
    if (signature !== this.propSignature) {
      this.propSignature = signature;
      while (this.propGroup.children.length) {
        var old = this.propGroup.children.pop();
        old.traverse(function (n) { if (n.geometry) n.geometry.dispose(); });
      }
      this.propMeshes = [];
      for (var i = 0; i < obstacles.length; i++) {
        var obs = obstacles[i];
        var make = this.propRecipe[obs.kind];
        var mesh = make ? make() : null;
        if (!mesh) continue;
        mesh.userData.kind = obs.kind;
        this.propGroup.add(mesh);
        this.propMeshes.push({ mesh: mesh, obs: obs });
      }
    }
    for (var k = 0; k < this.propMeshes.length; k++) {
      var entry = this.propMeshes[k];
      var obs2 = entry.obs;
      var centre = obs2.shape === 'circle'
        ? this.toWorld(obs2.cx, obs2.cy)
        : this.toWorld(obs2.cx, obs2.cy);
      var mesh2 = entry.mesh;
      if (obs2.shape === 'circle') {
        var r = obs2.cr * SCALE * 2;
        mesh2.scale.set(r, 0.06, r);
      } else {
        mesh2.scale.set(obs2.w * SCALE, 0.06, obs2.h * SCALE);
      }
      mesh2.position.set(centre.x, DESK_Y + 0.05, centre.z);
      mesh2.rotation.y = 0;
      mesh2.traverse(function (n) { if (n.isMesh) n.castShadow = true; });
    }
  };

  Stage.prototype.syncSplashes = function (scene) {
    var THREE = this.THREE;
    var list = scene.splashes || [];
    /* A design splash is a cluster of blobs; each blob becomes a flat stain. */
    var wanted = [];
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      if (!s || s.life <= 0) continue;
      var alpha = Math.min(1, s.life * 1.4);
      var blobs = s.blobs || [];
      for (var b = 0; b < blobs.length && b < 5; b++) {
        wanted.push({
          x: s.x + blobs[b].dx,
          y: s.y + blobs[b].dy,
          r: blobs[b].r,
          color: s.color,
          alpha: alpha
        });
      }
      if (wanted.length > 60) break;
    }

    while (this.splashGroup.children.length > wanted.length) {
      var old = this.splashGroup.children[this.splashGroup.children.length - 1];
      this.splashGroup.remove(old);
      old.geometry.dispose();
      old.material.dispose();
    }
    while (this.splashGroup.children.length < wanted.length) {
      var geo = new THREE.CircleGeometry(1, 14);
      var mat = new THREE.MeshBasicMaterial({
        transparent: true, opacity: 0.4, depthWrite: false, side: THREE.DoubleSide
      });
      var mesh = new THREE.Mesh(geo, mat);
      mesh.rotation.x = -Math.PI / 2;
      this.splashGroup.add(mesh);
    }
    for (var k = 0; k < wanted.length; k++) {
      var w = wanted[k];
      var mesh2 = this.splashGroup.children[k];
      var p = this.toWorld(w.x, w.y);
      mesh2.position.set(p.x, DESK_Y + 0.008 + (k % 6) * 0.0005, p.z);
      mesh2.scale.setScalar(Math.max(0.035, w.r * SCALE * 1.5));
      mesh2.material.color.set(w.color || '#173F84');
      mesh2.material.opacity = Math.min(0.46, w.alpha * 0.5);
    }
  };

  /* Trails are pooled: a fixed ring of flat quads that fade out, so a fast
     rally never allocates geometry mid-frame. */
  Stage.prototype.syncTrails = function (scene, dt) {
    var THREE = this.THREE;
    if (!this.trailPool) {
      this.trailPool = [];
      for (var n = 0; n < 24; n++) {
        var geo = new THREE.PlaneGeometry(0.55, 0.035);
        var mat = new THREE.MeshBasicMaterial({
          color: 0xffffff, transparent: true, opacity: 0, depthWrite: false
        });
        var mesh = new THREE.Mesh(geo, mat);
        mesh.rotation.x = -Math.PI / 2;
        mesh.visible = false;
        mesh.userData.life = 0;
        this.trailGroup.add(mesh);
        this.trailPool.push(mesh);
      }
      this.trailCursor = 0;
      this.trailTick = 0;
    }

    for (var i = 0; i < this.trailPool.length; i++) {
      var q = this.trailPool[i];
      if (q.userData.life > 0) {
        q.userData.life -= dt;
        q.material.opacity = Math.max(0, q.userData.life / 0.55) * 0.4;
        if (q.userData.life <= 0) q.visible = false;
      }
    }

    var world = scene.world;
    this.trailTick += dt;
    if (this.trailTick < 0.04) return;
    this.trailTick = 0;

    for (var b = 0; b < world.bodies.length; b++) {
      var body = world.bodies[b];
      if (!body.alive) continue;
      var speed = Math.hypot(body.vx, body.vy);
      if (speed < 640) continue;
      var q2 = this.trailPool[this.trailCursor];
      this.trailCursor = (this.trailCursor + 1) % this.trailPool.length;
      var p = this.toWorld(body.x, body.y);
      q2.position.set(p.x, DESK_Y + 0.011, p.z);
      q2.rotation.z = body.angle;
      q2.material.color.set(body.pen.colors.ink);
      q2.material.opacity = 0.4;
      q2.userData.life = 0.55;
      q2.visible = true;
    }
  };

  Stage.prototype.updateCamera = function (scene, dt) {
    var cam = this.camera;
    var originZ = ARENA_ORIGIN.z;
    /* Default: a low, close view down the desk, so the pens read at a size you
       can actually aim with -- square-on like a tabletop duel. */
    var eyeY = DESK_Y + 0.98;
    var aim = {
      x: ARENA_ORIGIN.x, y: eyeY, z: originZ + 1.34,
      look: { x: ARENA_ORIGIN.x, y: DESK_Y + 0.01, z: originZ - 0.12 }
    };

    if (scene.slowmo > 0 && scene.koBody) {
      /* Knockout: push in on the pen that left the arena. */
      var p = this.toWorld(scene.koBody.x, scene.koBody.y);
      aim.x = p.x * 0.5 + ARENA_ORIGIN.x * 0.5;
      aim.z = p.z + 0.9;
      aim.y = DESK_Y + 0.55;
      aim.look = { x: p.x, y: DESK_Y + 0.06, z: p.z };
    } else if (scene.activeBody && scene.activeBody.alive) {
      /* Gently lean toward whoever is aiming. */
      var a = this.toWorld(scene.activeBody.x, scene.activeBody.y);
      aim.x = ARENA_ORIGIN.x + (a.x - ARENA_ORIGIN.x) * 0.16;
      aim.z = originZ + 1.34 + (a.z - originZ) * 0.1;
      aim.look = {
        x: ARENA_ORIGIN.x + (a.x - ARENA_ORIGIN.x) * 0.2,
        y: DESK_Y + 0.01,
        z: originZ - 0.12 + (a.z - originZ) * 0.1
      };
    }

    var k = 1 - Math.pow(0.0025, dt);
    cam.position.x += (aim.x - cam.position.x) * k;
    cam.position.y += (aim.y - cam.position.y) * k;
    cam.position.z += (aim.z - cam.position.z) * k;

    /* Screen shake comes from the match, in design units. */
    var shake = this.shakeAmount || 0;
    cam.position.x += (Math.random() - 0.5) * shake * 0.002;
    cam.position.y += (Math.random() - 0.5) * shake * 0.0016;

    if (!this.lookTarget) {
      this.lookTarget = new this.THREE.Vector3(ARENA_ORIGIN.x, DESK_Y + 0.01, originZ - 0.12);
    }
    this.lookTarget.x += (aim.look.x - this.lookTarget.x) * k;
    this.lookTarget.y += (aim.look.y - this.lookTarget.y) * k;
    this.lookTarget.z += (aim.look.z - this.lookTarget.z) * k;
    cam.lookAt(this.lookTarget);
  };

  /* Skip frames nobody can see: the board is off-screen on the landing page,
     and a background tab should not burn battery on a duel. */
  Stage.prototype.render = function () {
    if (!this.ready || !this.renderer) return;
    if (document.hidden) return;
    var canvas = this.renderer.domElement;
    if (canvas && canvas.parentNode) {
      var rect = canvas.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) return;
      if (rect.bottom < 0 || rect.top > (window.innerHeight || 0)) return;
    }
    this.renderer.render(this.world3d, this.camera);
  };

  Stage.prototype.pause = function () {
    this.paused = true;
  };

  Stage.prototype.resume = function () {
    this.paused = false;
  };

  /* Project a pointer position (CSS px in the canvas box) onto the desk plane
     and return design coordinates, so aiming in 3D lines up with the physics. */
  Stage.prototype.pointerToDesign = function (clientX, clientY) {
    if (!this.ready || !this.renderer) return null;
    var rect = this.renderer.domElement.getBoundingClientRect();
    var nx = ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    var ny = -(((clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1);
    var ray = new this.THREE.Raycaster();
    ray.setFromCamera({ x: nx, y: ny }, this.camera);
    var plane = new this.THREE.Plane(new this.THREE.Vector3(0, 1, 0), -DESK_Y);
    var hit = new this.THREE.Vector3();
    if (!ray.ray.intersectPlane(plane, hit)) return null;
    return this.worldToDesign(hit.x, hit.z);
  };

  Stage.prototype.dispose = function () {
    if (this.renderer) this.renderer.dispose();
    this.ready = false;
  };

  IC.Stage3D = { create: function () { return new Stage(); }, webglAvailable: webglAvailable, loadThree: loadThree };
})(window.IC = window.IC || {});
