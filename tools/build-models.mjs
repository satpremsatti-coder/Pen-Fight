/* ==========================================================================
   INK CLASH — model pipeline
   Turns the source GLB pack into the five web-ready files in assets/models.
   This is a one-off authoring tool, not part of the game: the served site only
   ever reads the optimised files.

   Usage (needs devDependencies first):
     npm install --no-save three@0.160.1 @gltf-transform/cli
     node tools/build-models.mjs /path/to/source-glb-folder

   Source folder expected to contain:
     bic_cristal_ballpoint_pens.glb        -> pen_gel.glb      (one pen from the row of five)
     black_pen_high_quality_high-poly.glb  -> pen_fountain.glb (barrel only)
     reynolds_045_ballpoint_pen.glb        -> pen_pencil.glb
     old_pen.glb                           -> pen_stylus.glb
     classroom.glb                         -> classroom.glb    (trimmed to the front of the room)

   Every pen is normalised to 1 unit long on +Z with the nose at +Z, centred on
   the origin, so the renderer can scale and place pens without per-model tweaks.
   ========================================================================== */
globalThis.self = globalThis;
globalThis.FileReader = class {
  readAsArrayBuffer(blob) { blob.arrayBuffer().then((b) => { this.result = b; this.onloadend && this.onloadend(); }); }
  readAsDataURL(blob) {
    blob.arrayBuffer().then((b) => {
      this.result = 'data:application/octet-stream;base64,' + Buffer.from(b).toString('base64');
      this.onloadend && this.onloadend();
    });
  }
};

import fs from 'fs';
import path from 'path';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';

const SOURCE = process.argv[2];
const OUT = path.resolve('assets/models');

if (!SOURCE) {
  console.error('Usage: node tools/build-models.mjs <source-glb-folder>');
  process.exit(1);
}

/* ------------------------------- helpers -------------------------------- */

function worldVerts(mesh) {
  const g = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry;
  const pos = g.attributes.position;
  const out = [];
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
    out.push(v.clone());
  }
  return out;
}

/* Clear plastic barrels read better as a glossy solid at gameplay scale. */
function gameplayMaterial(source) {
  const tri = (value, fallback) => (value == null ? fallback : value);
  const mat = new THREE.MeshStandardMaterial({
    name: source.name || 'pen',
    color: source.color ? source.color.clone() : new THREE.Color(0xcfd3da),
    metalness: Math.min(1, Math.max(0, tri(source.metalness, 0.1))),
    roughness: Math.min(1, Math.max(0.2, tri(source.roughness, 0.45)))
  });
  if (source.map) mat.map = source.map;
  if (source.transparent && source.opacity < 0.9) {
    mat.color = new THREE.Color(0xffffff).lerp(mat.color, 0.28);
    mat.roughness = Math.min(0.34, mat.roughness);
    mat.transparent = false;
  }
  return mat;
}

async function load(file) {
  const buf = fs.readFileSync(path.join(SOURCE, file));
  return new Promise((resolve, reject) => {
    new GLTFLoader().parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '', resolve, reject);
  });
}

/* Rotate the long axis onto +Z, put the nose at +Z, scale to length 1. */
function normalise(group) {
  const wrapper = new THREE.Group();
  wrapper.add(group);
  wrapper.updateMatrixWorld(true);

  const raw = new THREE.Box3().setFromObject(wrapper);
  const rawSize = raw.getSize(new THREE.Vector3());
  const rawCentre = raw.getCenter(new THREE.Vector3());

  let longAxis = 'y';
  if (rawSize.z > rawSize.y && rawSize.z > rawSize.x) longAxis = 'z';
  else if (rawSize.x > rawSize.y && rawSize.x > rawSize.z) longAxis = 'x';

  const pts = [];
  group.traverse((o) => { if (o.isMesh) pts.push(...worldVerts(o)); });
  const along = (p) => (longAxis === 'x' ? p.x : longAxis === 'y' ? p.y : p.z);

  const min = pts.reduce((a, p) => Math.min(a, along(p)), Infinity);
  const max = pts.reduce((a, p) => Math.max(a, along(p)), -Infinity);
  const span = max - min || 1;
  const radius = (lo, hi) => {
    let sum = 0, n = 0;
    for (const p of pts) {
      const v = along(p);
      if (v < lo || v > hi) continue;
      const dx = longAxis === 'x' ? 0 : p.x - rawCentre.x;
      const dy = longAxis === 'y' ? 0 : p.y - rawCentre.y;
      const dz = longAxis === 'z' ? 0 : p.z - rawCentre.z;
      sum += Math.hypot(dx, dy, dz);
      n++;
    }
    return n ? sum / n : 0;
  };
  const nosePlus = radius(max - span * 0.15, max) <= radius(min, min + span * 0.15);

  if (longAxis === 'y') wrapper.rotation.x = Math.PI / 2;
  else if (longAxis === 'x') wrapper.rotation.y = -Math.PI / 2;
  if (!nosePlus) wrapper.rotation.z = Math.PI;
  wrapper.updateMatrixWorld(true);

  const box = new THREE.Box3().setFromObject(wrapper);
  const size = box.getSize(new THREE.Vector3());
  const centre = box.getCenter(new THREE.Vector3());
  const s = 1 / (size.z || 1);
  wrapper.position.set(-centre.x * s, -centre.y * s, -centre.z * s);
  wrapper.scale.setScalar(s);
  wrapper.updateMatrixWorld(true);
  return wrapper;
}

async function exportGLB(object, file) {
  const glb = await new GLTFExporter().parseAsync(object, { binary: true, onlyVisible: true });
  fs.writeFileSync(path.join(OUT, file), Buffer.from(glb));
  return glb.byteLength;
}

/* -------------------------------- pens ---------------------------------- */

const PEN_JOBS = [
  {
    src: 'bic_cristal_ballpoint_pens.glb',
    out: 'pen_gel.glb',
    /* The file is a row of five pens: keep the left-most pen's parts. */
    isolateLowestX: true
  },
  {
    src: 'black_pen_high_quality_high-poly_model.glb',
    out: 'pen_fountain.glb',
    /* Detached cap/clip fragments are separate meshes; keep the barrel. */
    keepLongestMesh: true
  },
  { src: 'reynolds_045_ballpoint_pen.glb', out: 'pen_pencil.glb' },
  { src: 'old_pen.glb', out: 'pen_stylus.glb' }
];

for (const job of PEN_JOBS) {
  const gltf = await load(job.src);
  gltf.scene.updateMatrixWorld(true);

  let meshes = [];
  gltf.scene.traverse((o) => { if (o.isMesh) meshes.push(o); });

  if (job.isolateLowestX) {
    const withBox = meshes.map((m) => ({ m, box: new THREE.Box3().setFromObject(m) }));
    const lowest = withBox.reduce((a, o) => Math.min(a, o.box.getCenter(new THREE.Vector3()).x), Infinity);
    const kept = withBox.filter((o) => Math.abs(o.box.getCenter(new THREE.Vector3()).x - lowest) < 3).map((o) => o.m);
    if (kept.length) meshes = kept;
  }
  if (job.keepLongestMesh && meshes.length > 1) {
    meshes.sort((a, b) => b.geometry.attributes.position.count - a.geometry.attributes.position.count);
    meshes = [meshes[0]];
  }

  const group = new THREE.Group();
  for (const mesh of meshes) {
    const clone = new THREE.Mesh(mesh.geometry.clone(), gameplayMaterial(mesh.material));
    clone.applyMatrix4(mesh.matrixWorld);
    clone.name = mesh.name;
    group.add(clone);
  }

  const wrapper = normalise(group);
  const bytes = await exportGLB(wrapper, job.out);
  const box = new THREE.Box3().setFromObject(wrapper);
  const size = box.getSize(new THREE.Vector3());
  console.log(`${job.out.padEnd(18)} ${(bytes / 1024).toFixed(0).padStart(5)}kb  ${size.x.toFixed(3)} x ${size.y.toFixed(3)} x ${size.z.toFixed(3)}`);
}

/* ------------------------------ classroom ------------------------------- */

const KEEP = { xMin: -5.6, xMax: 6.5, zMin: -2.6, zMax: 3.2, yMax: 6.0 };
const room = await load('classroom.glb');
room.scene.updateMatrixWorld(true);

const trimmed = new THREE.Group();
room.scene.traverse((o) => {
  if (!o.isMesh) return;
  const box = new THREE.Box3().setFromObject(o);
  const c = box.getCenter(new THREE.Vector3());
  const inside = c.x > KEEP.xMin && c.x < KEEP.xMax && c.z > KEEP.zMin && c.z < KEEP.zMax && c.y < KEEP.yMax;
  const isFloor = box.max.y < 0.05;           // always keep the boards
  if (!inside && !isFloor) return;
  const mesh = new THREE.Mesh(o.geometry.clone(), o.material);
  mesh.applyMatrix4(o.matrixWorld);
  mesh.name = o.name;
  trimmed.add(mesh);
});

/* Ground the room on y = 0 so the code can place the arena by eye. */
const roomBox = new THREE.Box3().setFromObject(trimmed);
trimmed.position.y -= roomBox.min.y;
trimmed.updateMatrixWorld(true);

const roomBytes = await exportGLB(trimmed, 'classroom.glb');
console.log(`${'classroom.glb'.padEnd(18)} ${(roomBytes / 1024).toFixed(0).padStart(5)}kb`);
console.log('\nNext: run the gltf-transform passes in README (simplify/weld/prune/flatten) to trim the payload.');
