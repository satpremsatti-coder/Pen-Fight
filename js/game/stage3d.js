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
  var THREE_URL = '../../vendor/three/three.module.js';
  var LOADER_URL = '../../vendor/three/GLTFLoader.js';

  /* Design space (1280x720) -> room metres. The arena keeps its 16:9 shape.
     ARENA_ORIGIN is where design (0,0) lands in the classroom: on the boards
     between the front desks, with enough clearance for a full-length battle. */
  var ARENA_W = 3.6;
  var DESIGN_W = 1280;
  var DESIGN_H = 720;
  var SCALE = ARENA_W / DESIGN_W;             // metres per design unit
  var ARENA_D = DESIGN_H * SCALE;
  /* The open boards in front of the desks keep the playfield clear of legs. */
  var ARENA_ORIGIN = { x: 0.4, z: 3.0 };
  var PEN_LENGTH = 1.9;                        // a pen, giant on the classroom floor

  /* Height of the invisible desk top the pens skid across. */
  var DESK_Y = 0.98;

  function Stage() {
    this.ready = false;
    this.failed = false;
    this.THREE = null;
    this.canvas = null;
    this.renderer = null;
    this.scene = null;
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

  function webglAvailable() {
    try {
      var canvas = document.createElement('canvas');
      var gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
      if (!gl) return false;
      var lose = gl.getExtension('WEBGL_lose_context');
      if (lose) lose.loseContext();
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

    return import(/* the vendored build keeps this dependency-free */ THREE_URL)
      .then(function (THREE) {
        return import(LOADER_URL).then(function (mod) {
          return { THREE: THREE, GLTFLoader: mod.GLTFLoader };
        });
      })
      .then(function (libs) {
        var THREE = libs.THREE;
        var loader = new libs.GLTFLoader();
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
      powerPreference: 'high-performance'
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.quality > 1 ? 2 : 1.5));
    renderer.shadowMap.enabled = this.quality > 1;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    if ('outputColorSpace' in renderer) renderer.outputColorSpace = THREE.SRGBColorSpace;
    if ('toneMapping' in renderer) {
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.06;
    }
    this.renderer = renderer;

    var scene = new THREE.Scene();
    scene.background = new THREE.Color(0xd9dde3);
    if ('fog' in scene) scene.fog = new THREE.Fog(0xd9dde3, 16, 34);
    this.scene = scene;

    var camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.1, 90);
    camera.position.set(0.6, 3.4, ARENA_ORIGIN.z + 3.9);
    camera.lookAt(0.3, 0.92, ARENA_ORIGIN.z - 0.6);
    this.camera = camera;

    /* --- classroom ------------------------------------------------------ */
    var room = loaded.room.scene;
    room.traverse(function (o) {
      if (!o.isMesh) return;
      o.castShadow = false;
      o.receiveShadow = true;
      var materials = Array.isArray(o.material) ? o.material : [o.material];
      materials.forEach(function (m) {
        if (!m) return;
        m.side = THREE.FrontSide;
        /* Every asset in the pack is faithful PBR but textureless, so a touch
           of colour and roughness variation keeps it from reading as clay. */
        if (m.color) {
          var hsl = {};
          m.color.getHSL(hsl);
          m.color.setHSL(hsl.h, Math.min(1, hsl.s * 1.04), hsl.l * 0.98 + 0.012);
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
      model.scale.setScalar(PEN_LENGTH);
      group.add(model);
      group.visible = false;
      scene.add(group);
      self.penModels[key] = group;
    });

    /* --- aim guide, ring and trail --------------------------------------- */
    var aimGeo = new THREE.PlaneGeometry(1, 0.055);
    aimGeo.translate(0.5, 0, 0);
    this.aimMesh = new THREE.Mesh(aimGeo, new THREE.MeshBasicMaterial({
      color: 0x173f84, transparent: true, opacity: 0.5, depthWrite: false
    }));
    this.aimMesh.rotation.x = -Math.PI / 2;
    this.aimMesh.visible = false;
    this.aimMesh.renderOrder = 3;
    scene.add(this.aimMesh);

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
    var scene = this.scene;

    var hemi = new THREE.HemisphereLight(0xf3f6ff, 0x9d8f7c, 0.85);
    scene.add(hemi);

    var key = new THREE.DirectionalLight(0xfff4e2, 2.1);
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
    var fill = new THREE.DirectionalLight(0xcfe1ff, 0.7);
    fill.position.set(7, 4.5, -4);
    scene.add(fill);

    var under = new THREE.PointLight(0xffe9cf, 0.55, 12, 2);
    under.position.set(0, 1.4, 1.8);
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
    this.scene.add(this.dust);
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
      var rugGeo = new THREE.PlaneGeometry(ARENA_W + 0.7, ARENA_D + 0.7, 1, 1);
      var rugMat = new THREE.MeshStandardMaterial({
        color: 0xb7c3d6, roughness: 1, metalness: 0
      });
      this.rug = new THREE.Mesh(rugGeo, rugMat);
      this.rug.rotation.x = -Math.PI / 2;
      this.rug.position.y = DESK_Y + 0.002;
      this.rug.receiveShadow = true;
      this.scene.add(this.rug);

      var borderGeo = new THREE.PlaneGeometry(ARENA_W + 0.7, ARENA_D + 0.7);
      var edgeGeo = new THREE.EdgesGeometry(borderGeo);
      this.rugEdge = new THREE.LineSegments(edgeGeo, new THREE.LineBasicMaterial({
        color: 0x6d7d96, transparent: true, opacity: 0.55
      }));
      this.rugEdge.rotation.x = -Math.PI / 2;
      this.rugEdge.position.y = DESK_Y + 0.004;
      this.scene.add(this.rugEdge);
      borderGeo.dispose();

      /* A woven border band inside the rug edge. */
      var bandGeo = new THREE.RingGeometry(0, 1, 4);
      var bandShape = new THREE.Shape();
      var ow = (ARENA_W + 0.7) / 2, od = (ARENA_D + 0.7) / 2;
      bandShape.moveTo(-ow, -od); bandShape.lineTo(ow, -od);
      bandShape.lineTo(ow, od); bandShape.lineTo(-ow, od); bandShape.closePath();
      var hole = new THREE.Path();
      var iw = ow - 0.16, id = od - 0.16;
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
      this.scene.add(band);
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
    var world = scene.world;
    var p1 = scene.pens[0];
    var p2 = scene.pens[1];

    /* --- pens ------------------------------------------------------------ */
    for (var i = 0; i < world.bodies.length; i++) {
      var body = world.bodies[i];
      var penKey = (body.playerId === 0 ? p1 : p2).model || (body.playerId === 0 ? 'gel' : 'pencil');
      var group = this.penModels[penKey] || this.penModels.gel;
      if (!group) continue;
      if (!body.alive) {
        group.visible = false;
        continue;
      }
      group.visible = true;
      var pos = this.toWorld(body.x, body.y);
      group.position.set(pos.x, DESK_Y + 0.07, pos.z);
      /* Design space: +x right, +y away. Model space: nose along +Z. */
      /* Design angle 0 points along +x (right); the models point along +z. */
      group.rotation.set(0, Math.PI / 2 - body.angle, 0);
      /* A whisper of roll so the pens feel physical, never enough to hide a hit. */
      group.rotation.x = Math.sin(this.time * 0.8 + i) * 0.015;
      var flash = body.hitFlash || 0;
      group.position.y = DESK_Y + 0.07 + (flash > 0 ? Math.sin(flash * Math.PI) * 0.03 : 0);
    }

    /* --- active marker ring ---------------------------------------------- */
    var active = scene.activeBody;
    if (active && active.alive) {
      var ringPos = this.toWorld(active.x, active.y);
      this.ring.position.set(ringPos.x, DESK_Y + 0.014, ringPos.z);
      this.ring.visible = true;
      var pulse = 1 + Math.sin(this.time * 3.2) * 0.04;
      this.ring.scale.setScalar(pulse * +PEN_LENGTH * 0.62);
      this.ring.material.opacity = 0.32 + Math.sin(this.time * 3.2) * 0.12;
      this.ring.material.color.set(active.playerId === 0 ? 0x173f84 : 0xe8663d);
    } else {
      this.ring.visible = false;
    }

    /* --- aim guide -------------------------------------------------------- */
    var aimBody = scene.aimBody;
    if (aimBody && scene.aimPower > 0) {
      var from = this.toWorld(aimBody.x, aimBody.y);
      var reach = 1.1 + scene.aimPower * 2.6;
      this.aimMesh.position.set(from.x, DESK_Y + 0.02, from.z);
      this.aimMesh.rotation.set(-Math.PI / 2, 0, 0);
      this.aimMesh.rotation.z = aimBody.angle;
      this.aimMesh.scale.set(reach, 1 + scene.aimPower * 0.8, 1);
      this.aimMesh.material.color.set(aimBody.pen.colors.ink);
      this.aimMesh.material.opacity = 0.28 + scene.aimPower * 0.45;
      this.aimMesh.visible = true;
    } else {
      this.aimMesh.visible = false;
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
    /* Default: three-quarter view from the apron of the classroom floor. */
    var aim = { x: 0.9, y: 3.4, z: originZ + 3.9, look: { x: 0.3, y: 0.92, z: originZ - 0.6 } };

    if (scene.slowmo > 0 && scene.koBody) {
      /* Knockout: push in on the pen that left the arena. */
      var p = this.toWorld(scene.koBody.x, scene.koBody.y);
      aim.x = p.x * 0.55 + 0.5;
      aim.z = p.z * 0.4 + 3.5;
      aim.y = 2.2;
      aim.look = { x: p.x * 0.8, y: 1.0, z: p.z * 0.7 };
    } else if (scene.activeBody && scene.activeBody.alive) {
      /* Gently lean toward whoever is aiming. */
      var a = this.toWorld(scene.activeBody.x, scene.activeBody.y);
      aim.x = 0.9 + a.x * 0.12;
      aim.z = originZ + 3.9 + (a.z - originZ) * 0.06;
      aim.look = { x: 0.3 + a.x * 0.1, y: 0.92, z: originZ - 0.6 + (a.z - originZ) * 0.05 };
    }

    var k = 1 - Math.pow(0.0025, dt);
    cam.position.x += (aim.x - cam.position.x) * k;
    cam.position.y += (aim.y - cam.position.y) * k;
    cam.position.z += (aim.z - cam.position.z) * k;

    /* Screen shake comes from the match, in design units. */
    var shake = this.shakeAmount || 0;
    cam.position.x += (Math.random() - 0.5) * shake * 0.002;
    cam.position.y += (Math.random() - 0.5) * shake * 0.0016;

    if (!this.lookTarget) this.lookTarget = new this.THREE.Vector3(0.3, 0.92, originZ - 0.6);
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
    this.renderer.render(this.scene, this.camera);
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

  IC.Stage3D = { create: function () { return new Stage(); }, webglAvailable: webglAvailable };
})(window.IC = window.IC || {});
