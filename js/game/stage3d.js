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
    this.DESK_Y = DESK_Y;
    this.ready = false;
    this.failed = false;
    this.adaptive = true;
    this.adaptStep = 0;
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

  /* Software rasterisers (SwiftShader in CI, llvmpipe on servers, the Microsoft
     Basic Render Driver on locked-down laptops) can render this scene but at a
     couple of frames a second. Detect them so the full PBR stack is not forced
     onto a machine that cannot afford it. */
  function softwareRenderer(gl) {
    if (!gl) return false;
    try {
      var ext = gl.getExtension('WEBGL_debug_renderer_info');
      if (!ext) return false;
      var name = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '');
      return /swiftshader|llvmpipe|softpipe|software|basic render|mesa offscreen/i.test(name);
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


  /* ------------------------- procedural surfaces -------------------------- */
  /* The classroom GLB ships without UVs or textures — every material is a flat
     baseColorFactor — which is why the room reads as grey plastic. Rather than
     re-tinting it, we bake planar UVs from world space and paint real timber,
     laminate and fabric procedurally, so the authored colours survive but pick
     up grain, seams and a normal map that catches the stage lighting. */

  function makeCanvas(size) {
    var c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    return c;
  }

  function rand(seed) {
    var s = seed >>> 0;
    return function () {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  /* Timber: planks running along one axis, each with its own tone, wobbling
     grain lines and a dark seam, plus fine pores. */
  function paintWood(size, opts) {
    var c = makeCanvas(size);
    var ctx = c.getContext('2d');
    var r = rand(opts.seed || 7);
    var planks = opts.planks || 4;
    var pw = size / planks;
    ctx.fillStyle = opts.base;
    ctx.fillRect(0, 0, size, size);

    for (var p = 0; p < planks; p++) {
      var x0 = p * pw;
      var shade = (r() - 0.5) * (opts.plankVary || 0.14);
      ctx.save();
      ctx.beginPath();
      ctx.rect(x0, 0, pw, size);
      ctx.clip();
      ctx.fillStyle = shade > 0 ? opts.light : opts.dark;
      ctx.globalAlpha = Math.abs(shade);
      ctx.fillRect(x0, 0, pw, size);
      ctx.globalAlpha = 1;

      /* grain: long, nearly-vertical strokes that drift sideways */
      var lines = opts.grain || 70;
      for (var i = 0; i < lines; i++) {
        var gy = r() * size;
        var wob = (r() - 0.5) * pw * 0.5;
        var alpha = 0.03 + r() * 0.09;
        ctx.strokeStyle = r() > 0.45 ? opts.dark : opts.light;
        ctx.globalAlpha = alpha;
        ctx.lineWidth = 0.6 + r() * 2.2;
        ctx.beginPath();
        ctx.moveTo(x0 + pw * 0.5 + wob, gy);
        var y = gy;
        var x = x0 + pw * 0.5 + wob;
        for (var k = 0; k < 4; k++) {
          y += size / 4;
          x += (r() - 0.5) * pw * 0.16;
          ctx.quadraticCurveTo(x - pw * 0.06, y - size / 8, x, y);
        }
        ctx.stroke();
      }

      /* knots */
      ctx.globalAlpha = 1;
      if (r() > 0.55) {
        var kx = x0 + pw * (0.25 + r() * 0.5);
        var ky = r() * size;
        for (var q = 5; q > 0; q--) {
          ctx.strokeStyle = opts.dark;
          ctx.globalAlpha = 0.06 * q;
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.ellipse(kx, ky, q * 2.4, q * 1.5, r(), 0, Math.PI * 2);
          ctx.stroke();
        }
      }

      /* seam on the leading edge */
      ctx.globalAlpha = 0.55;
      ctx.strokeStyle = opts.dark;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(x0 + 1.2, 0);
      ctx.lineTo(x0 + 1.2, size);
      ctx.stroke();
      ctx.globalAlpha = 0.16;
      ctx.strokeStyle = opts.light;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(x0 + 3.4, 0);
      ctx.lineTo(x0 + 3.4, size);
      ctx.stroke();
      ctx.restore();
    }

    /* fine pores */
    ctx.globalAlpha = 1;
    var img = ctx.getImageData(0, 0, size, size);
    var d = img.data;
    for (var j = 0; j < d.length; j += 4) {
      var n = (r() - 0.5) * 18;
      d[j] += n; d[j + 1] += n; d[j + 2] += n;
    }
    ctx.putImageData(img, 0, 0);
    return c;
  }

  /* Grayscale height field derived from a wood canvas: used to build the
     normal map so the grain actually catches the light. */
  function toHeight(canvas) {
    var size = canvas.width;
    var src = canvas.getContext('2d').getImageData(0, 0, size, size);
    var out = makeCanvas(size);
    var o = out.getContext('2d').createImageData(size, size);
    for (var i = 0; i < src.data.length; i += 4) {
      var l = (src.data[i] * 0.299 + src.data[i + 1] * 0.587 + src.data[i + 2] * 0.114);
      o.data[i] = o.data[i + 1] = o.data[i + 2] = l;
      o.data[i + 3] = 255;
    }
    out.getContext('2d').putImageData(o, 0, 0);
    return out;
  }

  function heightToNormal(heightCanvas, strength) {
    var size = heightCanvas.width;
    var h = heightCanvas.getContext('2d').getImageData(0, 0, size, size).data;
    var out = makeCanvas(size);
    var ctx = out.getContext('2d');
    var n = ctx.createImageData(size, size);
    function at(x, y) {
      x = (x + size) % size;
      y = (y + size) % size;
      return h[(y * size + x) * 4] / 255;
    }
    for (var y = 0; y < size; y++) {
      for (var x = 0; x < size; x++) {
        var dx = (at(x + 1, y) - at(x - 1, y)) * strength;
        var dy = (at(x, y + 1) - at(x, y - 1)) * strength;
        var nx = -dx, ny = -dy, nz = 1;
        var len = Math.sqrt(nx * nx + ny * ny + nz * nz);
        var i = (y * size + x) * 4;
        n.data[i] = ((nx / len) * 0.5 + 0.5) * 255;
        n.data[i + 1] = ((ny / len) * 0.5 + 0.5) * 255;
        n.data[i + 2] = ((nz / len) * 0.5 + 0.5) * 255;
        n.data[i + 3] = 255;
      }
    }
    ctx.putImageData(n, 0, 0);
    return out;
  }

  /* A woven rug for the playfield: tight cross-hatch with a soft centre. */
  function paintFabric(size, opts) {
    var c = makeCanvas(size);
    var ctx = c.getContext('2d');
    var r = rand(opts.seed || 3);
    ctx.fillStyle = opts.base;
    ctx.fillRect(0, 0, size, size);
    var step = 4;
    ctx.globalAlpha = 0.10;
    for (var i = 0; i < size; i += step) {
      ctx.fillStyle = (i / step) % 2 ? opts.light : opts.dark;
      ctx.fillRect(0, i, size, step / 2);
      ctx.fillRect(i, 0, step / 2, size);
    }
    ctx.globalAlpha = 1;
    for (var j = 0; j < size * 6; j++) {
      ctx.fillStyle = r() > 0.5 ? opts.light : opts.dark;
      ctx.globalAlpha = 0.05 + r() * 0.09;
      ctx.fillRect(r() * size, r() * size, 1 + r() * 2, 1 + r() * 2);
    }
    ctx.globalAlpha = 1;
    return c;
  }

  function texFromCanvas(THREE, canvas, opts) {
    opts = opts || {};
    var t = new THREE.CanvasTexture(canvas);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    if ('colorSpace' in t) {
      t.colorSpace = opts.linear ? THREE.NoColorSpace : THREE.SRGBColorSpace;
    }
    if (opts.repeat) t.repeat.set(opts.repeat, opts.repeat);
    t.needsUpdate = true;
    return t;
  }

  /* Box-projected UVs: the GLB ships with no UV attribute at all, so textures
     have nowhere to land. Export nodes carry heavy non-uniform (sometimes zero)
     scale, which makes a world-space projection collapse to a single texel, so
     each vertex is projected in LOCAL space and then scaled by that axis' world
     size. Texel density therefore stays consistent across bench tops, sides,
     legs and the floor no matter how the export scaled the node. */
  function bakeBoxUV(THREE, mesh, uvScale) {
    var geo = mesh.geometry;
    if (!geo || !geo.attributes || !geo.attributes.position) return;
    if (!geo.boundingBox) geo.computeBoundingBox();
    var bb = geo.boundingBox;
    if (!bb) return;

    var ws = new THREE.Vector3();
    mesh.getWorldScale(ws);
    ws.set(Math.abs(ws.x) || 1e-6, Math.abs(ws.y) || 1e-6, Math.abs(ws.z) || 1e-6);

    var mn = [bb.min.x, bb.min.y, bb.min.z];
    var mx = [bb.max.x, bb.max.y, bb.max.z];
    var ext = [mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]];
    var wsize = [ext[0] * ws.x, ext[1] * ws.y, ext[2] * ws.z];

    /* Project from whichever axis each face actually looks along, so a bench
       box gets a top from above and real sides on its flanks. */
    var pos = geo.attributes.position;
    var nor = geo.attributes.normal;
    var uvArr = new Float32Array(pos.count * 2);
    for (var i = 0; i < pos.count; i++) {
      var ax = 1;
      if (nor) {
        var nx = Math.abs(nor.getX(i));
        var ny = Math.abs(nor.getY(i));
        var nz = Math.abs(nor.getZ(i));
        if (ny >= nx && ny >= nz) ax = 1;
        else if (nx >= nz) ax = 0;
        else ax = 2;
      }
      var a, b;
      if (ax === 1) { a = 0; b = 2; } else if (ax === 0) { a = 2; b = 1; } else { a = 0; b = 1; }

      var pa = a === 0 ? pos.getX(i) : (a === 1 ? pos.getY(i) : pos.getZ(i));
      var pb = b === 0 ? pos.getX(i) : (b === 1 ? pos.getY(i) : pos.getZ(i));
      var scaleA = (a === 0 ? ws.x : (a === 1 ? ws.y : ws.z)) || 1e-6;
      var scaleB = (b === 0 ? ws.x : (b === 1 ? ws.y : ws.z)) || 1e-6;
      var u = (pa - mn[a]) * scaleA * uvScale;
      var v = (pb - mn[b]) * scaleB * uvScale;
      /* keep coordinates bounded: RepeatWrapping tiles anyway, and huge values
         destroy float precision in the fragment shader */
      uvArr[i * 2] = u;
      uvArr[i * 2 + 1] = v;
    }
    void wsize;
    geo.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
    geo.attributes.uv.needsUpdate = true;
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
        self.lastError = err;
        if (window.console && console.warn) console.warn('[INK CLASH] 3D stage unavailable:', err && err.message, err && err.stack ? String(err.stack).split('\n').slice(0,5).join(' | ') : '');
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
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.quality > 1 ? 2 : 1.6));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = this.quality > 1 ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
    renderer.shadowMap.autoUpdate = true;
    if ('outputColorSpace' in renderer) renderer.outputColorSpace = THREE.SRGBColorSpace;
    if ('toneMapping' in renderer) {
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.02;
    }
    this.renderer = renderer;

    /* A software rasteriser gets the cheap path from the first frame: no shadow
       map, no environment probe, no normal maps. Everything else about the
       scene is unchanged, so it still looks like the classroom. */
    this.softwareGL = softwareRenderer(renderer.getContext());
    if (this.softwareGL) {
      this.quality = 0;
      /* A software rasteriser is fill-rate bound, so cut the resolution the
         shader has to touch rather than the scene. The CSS size is unchanged,
         so the frame is simply a little softer, not smaller. */
      renderer.setPixelRatio(0.62);
      renderer.shadowMap.enabled = false;
      this.adaptive = false;
      this.renderScale = 0.62;
    }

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
    this.surfaces = this.buildSurfaces();
    this.dressClassroom(room);
    this.roomBox = new THREE.Box3().setFromObject(room);
    scene.add(room);
    this.room = room;

    this.addLighting();
    this.addDust();
    this.buildAimUI();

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
            /* Lacquered barrels with metal furniture: low roughness so the
               environment map lays a hard highlight along the pen, which is
               what makes a tabletop shot read as glossy rather than matte. */
            var rough = m.roughness == null ? 0.3 : m.roughness;
            var metal = m.metalness == null ? 0.28 : m.metalness;
            m.roughness = Math.min(0.62, Math.max(0.14, rough * 0.72));
            m.metalness = Math.min(0.95, Math.max(0.10, metal * 1.5 + 0.12));
            m.envMapIntensity = 1.45;
            if ('clearcoat' in m) {
              m.clearcoat = 0.65;
              m.clearcoatRoughness = 0.22;
            }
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
    var THREE = this.THREE;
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
    /* A lacquer sheath: a hair-thin cylinder along the barrel with a bright
       anisotropic highlight. The supplied pen meshes are low-poly and their
       normals read flat, so without this the pens never catch the light. */
    var sheath = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0075, 0.0075, 0.62, 10, 1, true),
      new THREE.MeshStandardMaterial({
        color: 0xffffff, roughness: 0.12, metalness: 0.0,
        transparent: true, opacity: 0.20, depthWrite: false,
        emissive: 0xffffff, emissiveIntensity: 0.06
      })
    );
    sheath.rotation.x = Math.PI / 2;
    sheath.position.z = 0.04;
    sheath.renderOrder = 5;
    clone.add(sheath);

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
       bodies so the desk layout is readable from the camera. */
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


  /* --------------------------- room surfaces ----------------------------- */
  /* Builds the procedural surface library once per stage. Kept in one place so
     the textures are generated a single time and shared by every mesh. */
  Stage.prototype.buildSurfaces = function () {
    var THREE = this.THREE;
    var big = this.quality > 1 ? 512 : 320;

    var floorQ = paintWood(big, {
      seed: 11, planks: 5, base: '#7b6750', light: '#a08a6c', dark: '#4a3b2b',
      grain: 90, plankVary: 0.22
    });
    var deskQ = paintWood(big, {
      seed: 29, planks: 3, base: '#cfc0a4', light: '#e6dabf', dark: '#8d7a5c',
      grain: 46, plankVary: 0.13
    });
    /* neutral weave: the arena theme supplies the colour, the map supplies
       the fibres, so retheming a desk never needs new textures */
    var fabric = paintFabric(big / 2, {
      seed: 17, base: '#aab0c0', light: '#dfe4ee', dark: '#6d738a'
    });

    var floorMap = texFromCanvas(THREE, floorQ, { repeat: 1 });
    var deskMap = texFromCanvas(THREE, deskQ, { repeat: 1 });
    var fabricMap = texFromCanvas(THREE, fabric, { repeat: 1 });

    return {
      floorMap: floorMap,
      floorNormal: texFromCanvas(THREE, heightToNormal(toHeight(floorQ), 3.2), { linear: true }),
      deskMap: deskMap,
      deskNormal: texFromCanvas(THREE, heightToNormal(toHeight(deskQ), 1.5), { linear: true }),
      fabricMap: fabricMap,
      fabricNormal: texFromCanvas(THREE, heightToNormal(toHeight(fabric), 2.4), { linear: true })
    };
  };

  /* Keyed on the authored material names — the only stable handle the GLB
     gives us. Colours are the originals the room was modelled with; what is
     added is grain, per-surface roughness and a normal map. */
  Stage.prototype.dressClassroom = function (room) {
    var THREE = this.THREE;
    var S = this.surfaces;
    var self = this;

    var SPEC = {
      /* floor boards: warm timber, matte, strongly grained */
      'Material.003': { map: S.floorMap, normalMap: S.floorNormal, uv: 0.86, color: 0x9c8264, roughness: 0.86, metalness: 0 },
      /* bench tops: pale laminate, slightly satin so the window catches it */
      'Material.002': { map: S.deskMap, normalMap: S.deskNormal, uv: 0.62, color: 0xd8c9ab, roughness: 0.56, metalness: 0.03 },
      /* bench side panels */
      'Material.006': { map: S.deskMap, normalMap: S.deskNormal, uv: 0.62, color: 0xc3b294, roughness: 0.7, metalness: 0 },
      'material_16':   { map: S.deskMap, normalMap: S.deskNormal, uv: 0.62, color: 0xbfae90, roughness: 0.72, metalness: 0 },
      /* bench under-lip / edge banding */
      'Material.004': { uv: 0, color: 0xa8946f, roughness: 0.62, metalness: 0 },
      /* chair shells: moulded beech, a shade warmer than the bench tops */
      'Material.005': { map: S.deskMap, normalMap: S.deskNormal, uv: 0.85, color: 0xcdb492, roughness: 0.68, metalness: 0 },
      /* window wall / glass surround: keeps its pale cool cast */
      'Material.009': { uv: 0, color: 0x9dbbdd, roughness: 0.22, metalness: 0.05 },
      /* powder-coated steel frame */
      'material_3':   { uv: 0, color: 0x4d5057, roughness: 0.38, metalness: 0.72 },
      /* rubber caps and feet */
      'material_4':   { uv: 0, color: 0x1b1d21, roughness: 0.82, metalness: 0.05 }
    };

    /* Only furniture close to the desks lands a shadow anywhere the camera can
       see. Shadowing all 66 nodes doubles the draw cost for no visible gain, so
       casters are limited to the ring around the playfield. */
    var arenaPt = new THREE.Vector3(ARENA_ORIGIN.x, DESK_Y, ARENA_ORIGIN.z);
    var stage = this;
    room.traverse(function (o) {
      if (!o.isMesh) return;
      o.receiveShadow = true;
      o.frustumCulled = true;
      if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere();
      var bs = o.geometry.boundingSphere;
      o.castShadow = !!bs && bs.center.distanceTo(arenaPt) < 6.5;
      var mats = Array.isArray(o.material) ? o.material : [o.material];
      mats.forEach(function (m) {
        if (!m) return;
        var spec = SPEC[m.name];
        if (!spec) { m.side = THREE.FrontSide; return; }
        if (spec.uv > 0) bakeBoxUV(THREE, o, spec.uv);
        if (spec.map) {
          m.map = spec.map;
          /* one texture instance per material keeps tiling independent */
          m.map.repeat.set(1, 1);
        }
        if (spec.normalMap && !stage.softwareGL) {
          m.normalMap = spec.normalMap;
          m.normalScale = new THREE.Vector2(1.35, 1.35);
        }
        if ('color' in m) m.color.setHex(spec.color);
        if ('roughness' in m) m.roughness = spec.roughness;
        if ('metalness' in m) m.metalness = spec.metalness;
        if ('envMapIntensity' in m) m.envMapIntensity = 0.7;
        m.side = THREE.FrontSide;
        m.needsUpdate = true;
      });
    });

    /* A soft contact shadow under every bench and chair grounds them; without
       it the furniture appears to hover. */
    void self;
  };

  /* --------------------------- aiming overlay ---------------------------- */
  /* Design-space aiming furniture: the slingshot band, the pen ghost riding the
     pull, the power arc and the landing reticle. It lives in world space but is
     laid out in design units, so it always agrees with the physics -- the guide
     is not a decoration bolted onto the shot, it is the shot drawn to scale. */
  Stage.prototype.buildAimUI = function () {
    var THREE = this.THREE;
    var mesh = function (geo, mat, order) {
      var m = new THREE.Mesh(geo, mat);
      m.rotation.x = -Math.PI / 2;
      m.visible = false;
      m.renderOrder = order || 6;
      mat.depthTest = false;
      mat.depthWrite = false;
      this.world3d.add(m);
      return m;
    }.bind(this);

    /* Rubber band from the pen to the drag point, drawn as two rails so it
       reads as a slingshot rather than a painted bar. */
    this.aimBandL = mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, side: THREE.DoubleSide }),
      5
    );
    this.aimBandR = mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, side: THREE.DoubleSide }),
      5
    );
    /* Faint dotted line along the shot, from the pen to the reticle. */
    this.aimPath = mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.28, side: THREE.DoubleSide }),
      4
    );
    /* The pen's own shape, at the dragged-back position, rotated to the shot. */
    var ghostShape = new THREE.Shape();
    ghostShape.moveTo(-0.46, -0.05);
    ghostShape.quadraticCurveTo(-0.5, -0.05, -0.5, 0);
    ghostShape.quadraticCurveTo(-0.5, 0.05, -0.46, 0.05);
    ghostShape.lineTo(0.34, 0.05);
    ghostShape.lineTo(0.34, 0.028);
    ghostShape.lineTo(0.52, 0);          // nib
    ghostShape.lineTo(0.34, -0.028);
    ghostShape.lineTo(0.34, -0.05);
    ghostShape.closePath();
    this.aimGhost = mesh(
      new THREE.ShapeGeometry(ghostShape),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.62, side: THREE.DoubleSide }),
      7
    );
    /* Power arc hugging the pen: dashed ticks that fill as the pull deepens. */
    this.aimArc = mesh(
      new THREE.RingGeometry(0.93, 1.0, 48, 1, 0, Math.PI * 0.75),
      new THREE.MeshBasicMaterial({ color: 0x173f84, transparent: true, opacity: 0.85, side: THREE.DoubleSide }),
      8
    );
    /* Landing reticle, sized by how much of the travel the pen will survive. */
    this.aimReticle = mesh(
      new THREE.RingGeometry(0.78, 1.0, 36),
      new THREE.MeshBasicMaterial({ color: 0x173f84, transparent: true, opacity: 0.8, side: THREE.DoubleSide }),
      8
    );
    this.aimReticleCore = mesh(
      new THREE.CircleGeometry(1, 20),
      new THREE.MeshBasicMaterial({ color: 0x173f84, transparent: true, opacity: 0.3, side: THREE.DoubleSide }),
      7
    );
    /* Chevron ahead of the nose: the pen's facing, before any pull. */
    var chev = new THREE.Shape();
    chev.moveTo(0, -0.055);
    chev.lineTo(0.075, 0);
    chev.lineTo(0, 0.055);
    chev.lineTo(0.028, 0);
    chev.closePath();
    this.aimChevron = mesh(
      new THREE.ShapeGeometry(chev),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.7, side: THREE.DoubleSide }),
      6
    );

    /* Impact flash where the guide meets another pen. */
    this.aimHit = mesh(
      new THREE.RingGeometry(0.7, 1.0, 30),
      new THREE.MeshBasicMaterial({ color: 0xe8663d, transparent: true, opacity: 0.95, side: THREE.DoubleSide }),
      9
    );
  };

  /* Everything above is redrawn from the match's aim state each frame. */
  Stage.prototype.syncAimUI = function (scene) {
    var THREE = this.THREE;
    if (!this.aimBandL) return;
    var aim = scene.aim;
    if (!aim || !aim.active || !aim.body) {
      var off = [this.aimBandL, this.aimBandR, this.aimPath, this.aimGhost, this.aimArc,
                 this.aimReticle, this.aimReticleCore, this.aimHit, this.aimChevron];
      for (var o = 0; o < off.length; o++) if (off[o]) off[o].visible = false;
      return;
    }
    var body = aim.body;
    var origin = this.toWorld(body.x, body.y);
    var AIM_Y = DESK_Y + 0.035;
    var ink = new THREE.Color(body.pen && body.pen.colors ? body.pen.colors.ink : '#173F84');
    var power = aim.power || 0;
    var warm = power > 0.72;

    var dirX = Math.cos(body.angle);
    var dirZ = Math.sin(body.angle);
    var pullDesign = aim.pull || 0;
    /* How far back the ghost sits, in metres. Compressed so a full pull still
       lands inside the desk and never collides with the camera. */
    /* Before the player touches anything, float the neutral guide a short way
       back along a nominal shot so the instrument announces itself instead of
       appearing only after a lucky drag. */
    var idle = !aim.charged;
    var shownPull = idle ? 52 : pullDesign;
    var pullM = Math.min(0.42, shownPull * SCALE * 0.9);
    var ghostX = origin.x - dirX * pullM;
    var ghostZ = origin.z - dirZ * pullM;

    /* --- ghost pen ---------------------------------------------------------- */
    var penLen = (body.length || 215) * SCALE;
    this.aimGhost.visible = true;
    this.aimGhost.position.set(ghostX, AIM_Y, ghostZ);
    this.aimGhost.rotation.set(-Math.PI / 2, 0, -body.angle);
    this.aimGhost.scale.set(penLen, penLen, 1);
    this.aimGhost.material.color.set(warm ? 0xffd0b0 : 0xfffaf0);
    this.aimGhost.material.opacity = idle ? 0.42 : 0.82 + power * 0.14;

    /* --- slingshot band ---------------------------------------------------- */
    var bandLen = Math.max(0.001, pullM);
    var spread = Math.max(0.016, penLen * 0.11);
    var bandColor = warm ? 0xff8a5b : 0xf6ead2;
    var perpX = -Math.sin(body.angle) * spread;
    var perpZ = Math.cos(body.angle) * spread;
    var midX = (origin.x + ghostX) / 2;
    var midZ = (origin.z + ghostZ) / 2;
    var rails = [[this.aimBandL, 1], [this.aimBandR, -1]];
    for (var r = 0; r < rails.length; r++) {
      var rail = rails[r][0];
      var side = rails[r][1];
      rail.visible = idle || power > 0.01;
      rail.position.set(midX + perpX * side, AIM_Y - 0.006, midZ + perpZ * side);
      rail.rotation.set(-Math.PI / 2, 0, -body.angle);
      rail.scale.set(bandLen, 0.009, 1);
      rail.material.color.set(bandColor);
      rail.material.opacity = idle ? 0.34 + Math.sin(this.time * 3) * 0.10 : 0.72 + power * 0.24;
    }

    /* --- power arc around the pen ------------------------------------------ */
    this.aimArc.visible = !idle;
    this.aimArc.position.set(origin.x, AIM_Y + 0.002, origin.z);
    this.aimArc.rotation.set(-Math.PI / 2, 0, -body.angle - Math.PI * 0.375);
    var arcR = Math.max(0.16, penLen * 0.72);
    this.aimArc.scale.setScalar(arcR);
    this.aimArc.material.color.set(warm ? 0xe8663d : ink);
    this.aimArc.material.opacity = 0.45 + power * 0.55;

    /* --- fire direction ---------------------------------------------------- */
    /* A chevron ahead of the nose, so the pen's facing is never ambiguous even
       before the player has pulled anything back. */
    var noseM = ((body.length || 215) * SCALE) * 0.5;
    var chevGap = noseM + 0.07 + (idle ? Math.sin(this.time * 3) * 0.012 : power * 0.05);
    this.aimChevron.visible = true;
    this.aimChevron.position.set(origin.x + dirX * chevGap, AIM_Y - 0.002, origin.z + dirZ * chevGap);
    this.aimChevron.rotation.set(-Math.PI / 2, 0, -body.angle);
    this.aimChevron.material.color.set(warm ? 0xff9a6b : 0xffffff);
    this.aimChevron.material.opacity = idle ? 0.65 : 0.85 + power * 0.15;

    /* --- shot path --------------------------------------------------------- */
    var ret0 = aim.landing;
    if (ret0 && aim.showLanding) {
      var pp = this.toWorld(ret0.x, ret0.y);
      var pathLen = Math.hypot(pp.x - origin.x, pp.z - origin.z);
      this.aimPath.visible = pathLen > 0.02;
      this.aimPath.position.set((origin.x + pp.x) / 2, AIM_Y - 0.008, (origin.z + pp.z) / 2);
      this.aimPath.rotation.set(-Math.PI / 2, 0, -Math.atan2(pp.z - origin.z, pp.x - origin.x));
      this.aimPath.scale.set(pathLen, 0.010, 1);
      this.aimPath.material.color.set(ret0.inArena ? 0xbcd0f0 : 0xf0b0a2);
      this.aimPath.material.opacity = 0.5;
    } else {
      this.aimPath.visible = false;
    }

    /* --- landing reticle --------------------------------------------------- */
    var ret = aim.landing;
    if (ret && aim.showLanding) {
      var rp = this.toWorld(ret.x, ret.y);
      var radius = Math.max(0.02, (ret.radius || 40) * SCALE);
      this.aimReticle.visible = true;
      this.aimReticle.position.set(rp.x, AIM_Y + 0.001, rp.z);
      this.aimReticle.rotation.set(-Math.PI / 2, 0, 0);
      this.aimReticle.scale.setScalar(radius);
      this.aimReticle.material.color.set(ret.inArena ? 0x2f8f5b : 0xbf3b2b);
      this.aimReticle.material.opacity = 0.8 + Math.sin(this.time * 6) * 0.15;

      this.aimReticleCore.visible = true;
      this.aimReticleCore.position.set(rp.x, AIM_Y, rp.z);
      this.aimReticleCore.rotation.set(-Math.PI / 2, 0, 0);
      this.aimReticleCore.scale.setScalar(radius * 0.72);
      this.aimReticleCore.material.color.set(ret.inArena ? 0x2f8f5b : 0xbf3b2b);
      this.aimReticleCore.material.opacity = 0.30;
    } else {
      this.aimReticle.visible = false;
      this.aimReticleCore.visible = false;
    }

    /* --- impact flash ------------------------------------------------------ */
    var hit = aim.hit;
    if (hit) {
      var hp = this.toWorld(hit.x, hit.y);
      this.aimHit.visible = true;
      this.aimHit.position.set(hp.x, AIM_Y + 0.003, hp.z);
      this.aimHit.rotation.set(-Math.PI / 2, 0, this.time * 2.2);
      this.aimHit.scale.setScalar(0.055 + Math.sin(this.time * 9) * 0.008);
      this.aimHit.material.opacity = 0.65 + Math.sin(this.time * 9) * 0.3;
    } else {
      this.aimHit.visible = false;
    }
  };

  /* ------------------------------- lighting ------------------------------- */
  Stage.prototype.buildEnvironment = function () {
    var THREE = this.THREE;
    /* A tiny procedural room — bright ceiling, two window-hot walls, warm floor
       bounce — rendered through PMREM. This is what gives the lacquered pens
       and the laminate bench real specular reflections; without an environment
       PBR metals have nothing to reflect and go flat black. */
    var size = 96;
    var canvas = makeCanvas(size);
    var ctx = canvas.getContext('2d');
    var g = ctx.createLinearGradient(0, 0, 0, size);
    g.addColorStop(0, '#fff6e2');
    g.addColorStop(0.34, '#dfe8f6');
    g.addColorStop(0.62, '#9fb0c6');
    g.addColorStop(1, '#4b4238');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);

    /* two blown-out window panels on the left, like the classroom wall */
    ctx.fillStyle = '#ffffff';
    ctx.globalAlpha = 0.92;
    ctx.fillRect(size * 0.02, size * 0.16, size * 0.20, size * 0.34);
    ctx.fillRect(size * 0.26, size * 0.14, size * 0.12, size * 0.30);
    ctx.globalAlpha = 0.5;
    ctx.fillStyle = '#cfe0f7';
    ctx.fillRect(size * 0.70, size * 0.10, size * 0.26, size * 0.36);
    ctx.globalAlpha = 1;

    var equirect = new THREE.CanvasTexture(canvas);
    equirect.mapping = THREE.EquirectangularReflectionMapping;
    if ('colorSpace' in equirect) equirect.colorSpace = THREE.SRGBColorSpace;
    equirect.needsUpdate = true;

    var env = null;
    try {
      if (THREE.PMREMGenerator) {
        var pmrem = new THREE.PMREMGenerator(this.renderer);
        if (pmrem.compileEquirectangularShader) pmrem.compileEquirectangularShader();
        env = pmrem.fromEquirectangular(equirect);
        pmrem.dispose();
      }
    } catch (e) {
      env = null;
    }
    equirect.dispose();
    if (env) {
      this.world3d.environment = env.texture;
      this.envTexture = env.texture;
    }
    return env;
  };

  Stage.prototype.addLighting = function () {
    var THREE = this.THREE;
    var scene = this.world3d;

    if (!this.softwareGL) this.buildEnvironment();

    /* Ambient fill is deliberately low: the environment map now supplies the
       bounced light, so a strong hemisphere would just wash the room out. */
    var hemi = new THREE.HemisphereLight(0xe4eeff, 0x8a6d50, 0.32);
    scene.add(hemi);

    /* Key: warm afternoon sun through the window wall, casting long soft
       contact shadows across the benches. */
    var key = new THREE.DirectionalLight(0xfff0d6, 2.35);
    key.position.set(-5.4, 7.6, 4.2);
    key.target.position.set(ARENA_ORIGIN.x, DESK_Y, ARENA_ORIGIN.z);
    key.castShadow = true;
    var shadowRes = this.quality > 1 ? 2048 : 1024;
    key.castShadow = !this.softwareGL;
    if (key.castShadow) key.shadow.mapSize.set(shadowRes, shadowRes);
    if (key.castShadow) key.shadow.camera.near = 0.6;
    if (key.castShadow) {
      key.shadow.camera.far = 22;
      key.shadow.camera.left = -5.2;
      key.shadow.camera.right = 5.2;
      key.shadow.camera.top = 5.2;
      key.shadow.camera.bottom = -5.2;
      key.shadow.bias = -0.0006;
      key.shadow.normalBias = 0.018;
      key.shadow.radius = this.quality > 1 ? 3 : 1.5;
    }
    scene.add(key.target);
    scene.add(key);
    this.keyLight = key;

    /* Cool sky fill from the opposite wall keeps the blues alive and stops the
       shadow sides going muddy. */
    var fill = new THREE.DirectionalLight(0xa8c6ff, 0.55);
    fill.position.set(6.5, 5.0, -3.5);
    scene.add(fill);

    /* A warm practical hanging over the desk — the "hero" pool that makes the
       playfield the brightest thing on screen. */
    var pool = new THREE.SpotLight(0xffe2bc, 22, 5.2, Math.PI / 4.4, 0.55, 1.6);
    pool.position.set(ARENA_ORIGIN.x - 0.35, DESK_Y + 2.05, ARENA_ORIGIN.z + 0.55);
    pool.target.position.set(ARENA_ORIGIN.x, DESK_Y, ARENA_ORIGIN.z);
    pool.castShadow = false;
    scene.add(pool.target);
    scene.add(pool);
    this.poolLight = pool;

    /* Rim from behind camera-left so pen silhouettes lift off the desk. */
    var rim = new THREE.PointLight(0xcfe0ff, 3.4, 4.2, 2.0);
    rim.position.set(ARENA_ORIGIN.x + 1.3, DESK_Y + 1.35, ARENA_ORIGIN.z + 1.5);
    scene.add(rim);
    this.rimLight = rim;

    this.ambientLevel = 0.32;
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
    this.renderer.shadowMap.enabled = true;
    if (this.keyLight) {
      var res = level > 1 ? 2048 : 1024;
      this.keyLight.shadow.mapSize.set(res, res);
      if (this.keyLight.shadow.map) {
        this.keyLight.shadow.map.dispose();
        this.keyLight.shadow.map = null;
      }
    }
    this.renderer.setPixelRatio(this.renderScale || Math.min(window.devicePixelRatio || 1, level > 1 ? 2 : 1.25));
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

    /* The match publishes an aim object; if it has not (paused, remote turn,
       between rounds) the overlay falls back to whatever the scene last knew
       so a stale reticle can never linger on the desk. */
    if (scene.aim === undefined) scene.aim = null;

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
        color: 0xb7c3d6, roughness: 0.94, metalness: 0,
        map: this.surfaces.fabricMap,
        normalMap: this.surfaces.fabricNormal
      });
      if ('normalScale' in rugMat) rugMat.normalScale = new THREE.Vector2(0.5, 0.5);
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
        new THREE.MeshStandardMaterial({ color: 0x93a2ba, roughness: 0.8, metalness: 0.06 })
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

    /* --- contact shadows -------------------------------------------------- */
    /* A soft blob under each pen grounds it on the boards. Real shadow maps at
       this scale are too coarse for a 15 cm object, so a cheap radial gradient
       does the job and costs nothing. */
    if (!this.shadowBlob) {
      var blobSize = 128;
      var sc = makeCanvas(blobSize);
      var sctx = sc.getContext('2d');
      var grad = sctx.createRadialGradient(blobSize / 2, blobSize / 2, 0, blobSize / 2, blobSize / 2, blobSize / 2);
      grad.addColorStop(0, 'rgba(0,0,0,0.55)');
      grad.addColorStop(0.45, 'rgba(0,0,0,0.28)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      sctx.fillStyle = grad;
      sctx.fillRect(0, 0, blobSize, blobSize);
      this.shadowBlobTex = texFromCanvas(THREE, sc, {});
      this.shadowBlobTex.wrapS = this.shadowBlobTex.wrapT = THREE.ClampToEdgeWrapping;
      var blobGeo = new THREE.PlaneGeometry(1, 1);
      this.penShadows = [];
      for (var sb = 0; sb < 8; sb++) {
        var bm = new THREE.Mesh(blobGeo, new THREE.MeshBasicMaterial({
          map: this.shadowBlobTex, transparent: true, depthWrite: false,
          opacity: 0.55, blending: THREE.NormalBlending
        }));
        bm.rotation.x = -Math.PI / 2;
        bm.renderOrder = 2;
        bm.visible = false;
        this.world3d.add(bm);
        this.penShadows.push(bm);
      }
      this.shadowBlob = true;
    }
    for (var sIdx = 0; sIdx < this.penShadows.length; sIdx++) {
      var sbBody = world.bodies[sIdx];
      var sbM = this.penShadows[sIdx];
      if (!sbBody || !sbBody.alive) { sbM.visible = false; continue; }
      var sbPos = this.toWorld(sbBody.x, sbBody.y);
      var sbLen = (sbBody.length || PEN_REF) * SCALE;
      sbM.visible = true;
      sbM.position.set(sbPos.x, DESK_Y + 0.0016, sbPos.z);
      sbM.rotation.z = -sbBody.angle;
      sbM.scale.set(sbLen * 1.05, sbLen * 0.30, 1);
      sbM.material.opacity = 0.5;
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

    /* --- aiming overlay --------------------------------------------------- */
    this.syncAimUI(scene);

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
  /* Weak GPUs (and software rasterisers, which is how CI runs) cannot afford
     full-resolution PBR plus shadow maps. Rather than guess from
     hardwareConcurrency, measure real frame time and step the cost down until
     the game holds a playable rate. The steps are one-way and ordered so the
     cheapest visible win comes first. */
  Stage.prototype.adaptQuality = function (dt) {
    if (!this.adaptive || dt <= 0 || dt > 1) return;
    this.frameAvg = this.frameAvg == null ? dt : this.frameAvg * 0.92 + dt * 0.08;
    this.frameSamples = (this.frameSamples || 0) + 1;
    if (this.frameSamples < 24) return;
    if (this.frameAvg < 0.035) return;           /* ~28 fps: good enough */
    var step = this.adaptStep || 0;
    var pr = this.renderer.getPixelRatio();
    if (step === 0 && pr > 1.01) {
      this.renderer.setPixelRatio(1);
      this.adaptStep = 1;
    } else if (step <= 1 && this.keyLight && this.keyLight.shadow.mapSize.x > 1024) {
      this.keyLight.shadow.mapSize.set(1024, 1024);
      if (this.keyLight.shadow.map) {
        this.keyLight.shadow.map.dispose();
        this.keyLight.shadow.map = null;
      }
      this.adaptStep = 2;
    } else if (step <= 2 && this.renderer.shadowMap.enabled) {
      this.renderer.shadowMap.enabled = false;
      this.world3d.traverse(function (o) { if (o.material) o.material.needsUpdate = true; });
      this.adaptStep = 3;
    }
    this.frameSamples = 0;
    this.frameAvg = null;
  };

  Stage.prototype.render = function (dt) {
    if (!this.ready || !this.renderer) return;
    this.adaptQuality(dt);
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

  IC.Stage3D = { create: function () { var st = new Stage(); IC.Stage3D._all = IC.Stage3D._all || []; IC.Stage3D._all.push(st); IC.Stage3D._last = st; return st; }, webglAvailable: webglAvailable, loadThree: loadThree, _paint: { paintWood: paintWood, paintFabric: paintFabric, toHeight: toHeight, heightToNormal: heightToNormal } };
})(window.IC = window.IC || {});
