// SPDX-License-Identifier: AGPL-3.0-only

// Draws the demo club's sample photos (domain/demoPhotos.js) with three.js: made-up cars in four
// body styles on a car park with cones, and event scenes (a slalom, the grid, timing, start and
// finish). No people and no number plates. make.mjs calls the window.render* functions below; each
// returns the display copy and the thumbnail as JPEG data URLs. Everything is seeded, so the same
// call draws the same picture.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

// ---------- seeded random ----------
function rngOf(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const COLORS = {
  Red: 0xa8101a,
  Blue: 0x1a47a0,
  White: 0xe6e6e2,
  Black: 0x0c0c0e,
  Silver: 0xa4a8ad,
  Gray: 0x50545a,
  Yellow: 0xe6b40e,
  Green: 0x1b6236,
  Orange: 0xdc5814,
};

let renderer;
function getRenderer(w, h) {
  if (!renderer) {
    renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    document.body.appendChild(renderer.domElement);
  }
  renderer.setPixelRatio(1);
  renderer.setSize(w, h);
  return renderer;
}

let envTex;
function envMap(r) {
  if (!envTex) {
    const pm = new THREE.PMREMGenerator(r);
    envTex = pm.fromScene(new RoomEnvironment(), 0.04).texture;
  }
  return envTex;
}

// ---------- textures ----------
let asphaltTex;
function asphalt() {
  if (asphaltTex) return asphaltTex;
  const c = document.createElement('canvas');
  c.width = c.height = 1024;
  const g = c.getContext('2d');
  g.fillStyle = '#5b5c5e';
  g.fillRect(0, 0, 1024, 1024);
  const rnd = rngOf(7);
  const img = g.getImageData(0, 0, 1024, 1024);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (rnd() - 0.5) * 34 + (rnd() < 0.02 ? 30 : 0);
    img.data[i] += n;
    img.data[i + 1] += n;
    img.data[i + 2] += n + 1;
  }
  g.putImageData(img, 0, 0);
  // patches and cracks
  for (let i = 0; i < 14; i++) {
    g.fillStyle = `rgba(${rnd() < 0.5 ? '40,40,42' : '120,120,118'},${0.03 + rnd() * 0.04})`;
    g.beginPath();
    g.ellipse(rnd() * 1024, rnd() * 1024, 40 + rnd() * 160, 30 + rnd() * 120, rnd() * 3, 0, 7);
    g.fill();
  }
  g.strokeStyle = 'rgba(25,25,25,0.0)';
  g.lineWidth = 1.5;
  for (let i = 0; i < 10; i++) {
    let x = rnd() * 1024;
    let y = rnd() * 1024;
    g.beginPath();
    g.moveTo(x, y);
    for (let k = 0; k < 12; k++) {
      x += (rnd() - 0.5) * 50;
      y += (rnd() - 0.3) * 40;
      g.lineTo(x, y);
    }
    g.stroke();
  }
  asphaltTex = new THREE.CanvasTexture(c);
  asphaltTex.wrapS = asphaltTex.wrapT = THREE.RepeatWrapping;
  asphaltTex.repeat.set(30, 30);
  asphaltTex.colorSpace = THREE.SRGBColorSpace;
  asphaltTex.anisotropy = 8;
  return asphaltTex;
}

function skyTexture(top, bottom, seed = 1) {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 512;
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 0, 512);
  grad.addColorStop(0, top);
  grad.addColorStop(1, bottom);
  g.fillStyle = grad;
  g.fillRect(0, 0, 1024, 512);
  const r = rngOf(seed * 7 + 3);
  g.filter = 'blur(14px)';
  for (let k = 0; k < 7; k++) {
    const cx = r() * 1024;
    const cy = 40 + r() * 200;
    for (let i = 0; i < 9; i++) {
      g.fillStyle = `rgba(255,255,255,${0.25 + r() * 0.3})`;
      g.beginPath();
      g.ellipse(
        cx + (r() - 0.5) * 220,
        cy + (r() - 0.5) * 30,
        40 + r() * 70,
        14 + r() * 20,
        0,
        0,
        7,
      );
      g.fill();
    }
  }
  g.filter = 'none';
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function textTexture(
  text,
  { bg = '#ffffff', fg = '#111111', w = 512, h = 128, font = 'bold 80px sans-serif' } = {},
) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d');
  g.fillStyle = bg;
  g.fillRect(0, 0, w, h);
  g.fillStyle = fg;
  g.font = font;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, w / 2, h / 2 + 4);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// ---------- props ----------
const coneMat = new THREE.MeshStandardMaterial({ color: 0xff5a0a, roughness: 0.55 });
const bandMat = new THREE.MeshStandardMaterial({ color: 0xf4f4f4, roughness: 0.3 });
const blackMat = new THREE.MeshStandardMaterial({ color: 0x151515, roughness: 0.9 });

function cone(knocked = false) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.15, 0.68, 24, 1, true), coneMat);
  body.position.y = 0.37;
  const band = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.1, 0.12, 24, 1, true), bandMat);
  band.position.y = 0.42;
  const base = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.03, 0.38), coneMat);
  base.position.y = 0.015;
  for (const m of [body, band, base]) {
    m.castShadow = true;
    m.receiveShadow = true;
    g.add(m);
  }
  if (knocked) {
    g.rotation.z = Math.PI / 2 - 0.25;
    g.position.y = 0.15;
  }
  return g;
}

function treeLine(scene, rnd, radius = 140) {
  const mats = [0x2c4a2a, 0x355b31, 0x273f25, 0x3d5e35].map(
    (c) => new THREE.MeshStandardMaterial({ color: c, roughness: 1 }),
  );
  for (let i = 0; i < 260; i++) {
    const a = rnd() * Math.PI * 2;
    const r = radius + rnd() * 40;
    const h = 8 + rnd() * 10;
    const m = new THREE.Mesh(new THREE.SphereGeometry(h * 0.45, 10, 8), mats[i % 4]);
    m.scale.y = 1.2;
    m.position.set(Math.cos(a) * r, h * 0.55, Math.sin(a) * r);
    scene.add(m);
  }
  // light poles
  const poleMat = new THREE.MeshStandardMaterial({
    color: 0x8a8d90,
    metalness: 0.6,
    roughness: 0.4,
  });
  for (let i = 0; i < 10; i++) {
    const a = rnd() * Math.PI * 2;
    const r = 60 + rnd() * 50;
    const p = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.18, 12, 8), poleMat);
    p.position.set(Math.cos(a) * r, 6, Math.sin(a) * r);
    const head = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.3, 0.5), poleMat);
    head.position.set(p.position.x, 12, p.position.z);
    scene.add(p, head);
  }
}

function stripes(scene, _rnd, { x0 = -40, x1 = 40, z = -22, every = 3 } = {}) {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xd8c25a,
    roughness: 0.8,
    transparent: true,
    opacity: 0.55,
  });
  for (let x = x0; x <= x1; x += every) {
    const s = new THREE.Mesh(new THREE.PlaneGeometry(0.12, 5), mat);
    s.rotation.x = -Math.PI / 2;
    s.position.set(x, 0.005, z);
    s.receiveShadow = true;
    scene.add(s);
  }
}

function tent(color = 0x1f5fbf) {
  const g = new THREE.Group();
  const leg = new THREE.MeshStandardMaterial({ color: 0xb0b4b8, metalness: 0.7, roughness: 0.3 });
  for (const [x, z] of [
    [-1.5, -1.5],
    [1.5, -1.5],
    [-1.5, 1.5],
    [1.5, 1.5],
  ]) {
    const l = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 2.4, 8), leg);
    l.position.set(x, 1.2, z);
    l.castShadow = true;
    g.add(l);
  }
  const top = new THREE.Mesh(
    new THREE.ConeGeometry(2.15, 0.7, 4, 1),
    new THREE.MeshStandardMaterial({ color, roughness: 0.8, side: THREE.DoubleSide }),
  );
  top.rotation.y = Math.PI / 4;
  top.position.y = 2.75;
  top.castShadow = true;
  const valance = new THREE.Mesh(
    new THREE.BoxGeometry(3.05, 0.22, 3.05),
    new THREE.MeshStandardMaterial({ color, roughness: 0.8 }),
  );
  valance.position.y = 2.32;
  valance.castShadow = true;
  g.add(top, valance);
  // table with laptop and box
  const table = new THREE.Mesh(
    new THREE.BoxGeometry(1.8, 0.04, 0.7),
    new THREE.MeshStandardMaterial({ color: 0xe8e8e8 }),
  );
  table.position.set(0, 0.74, 0);
  table.castShadow = true;
  g.add(table);
  for (const x of [-0.8, 0.8])
    for (const z of [-0.3, 0.3]) {
      const l = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.74, 6), leg);
      l.position.set(x, 0.37, z);
      g.add(l);
    }
  const lap = new THREE.Mesh(
    new THREE.BoxGeometry(0.36, 0.02, 0.25),
    new THREE.MeshStandardMaterial({ color: 0x2a2a2e, metalness: 0.5 }),
  );
  lap.position.set(-0.3, 0.77, 0.05);
  const scr = new THREE.Mesh(
    new THREE.BoxGeometry(0.36, 0.24, 0.01),
    new THREE.MeshStandardMaterial({ color: 0x2a2a2e, emissive: 0x3366aa, emissiveIntensity: 0.6 }),
  );
  scr.position.set(-0.3, 0.89, -0.07);
  scr.rotation.x = -0.25;
  const box = new THREE.Mesh(
    new THREE.BoxGeometry(0.4, 0.25, 0.3),
    new THREE.MeshStandardMaterial({ color: 0x8a5a2b, roughness: 0.9 }),
  );
  box.position.set(0.45, 0.885, 0);
  g.add(lap, scr, box);
  // chairs (empty)
  for (const x of [-0.4, 0.4]) {
    const seat = new THREE.Mesh(
      new THREE.BoxGeometry(0.45, 0.04, 0.45),
      new THREE.MeshStandardMaterial({ color: 0x1d3f7a }),
    );
    seat.position.set(x, 0.45, 0.75);
    const back = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.4, 0.04), seat.material);
    back.position.set(x, 0.68, 0.98);
    g.add(seat, back);
  }
  return g;
}

function timingLight() {
  const g = new THREE.Group();
  const m = new THREE.MeshStandardMaterial({ color: 0x222222, metalness: 0.4, roughness: 0.5 });
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    const l = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 1.05, 6), m);
    l.position.set(Math.cos(a) * 0.18, 0.5, Math.sin(a) * 0.18);
    l.rotation.z = Math.cos(a) * 0.18;
    l.rotation.x = -Math.sin(a) * 0.18;
    g.add(l);
  }
  const head = new THREE.Mesh(
    new THREE.BoxGeometry(0.12, 0.1, 0.2),
    new THREE.MeshStandardMaterial({ color: 0xf2c200, roughness: 0.4 }),
  );
  head.position.y = 1.05;
  const lens = new THREE.Mesh(
    new THREE.CircleGeometry(0.035, 16),
    new THREE.MeshStandardMaterial({ color: 0x220000, emissive: 0xff2020, emissiveIntensity: 1.5 }),
  );
  lens.position.set(0.061, 1.05, 0);
  lens.rotation.y = Math.PI / 2;
  g.add(head, lens);
  g.traverse((o) => (o.castShadow = true));
  return g;
}

function sign(text, bg = '#ffffff', fg = '#111111') {
  const g = new THREE.Group();
  const board = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.45, 0.03), [
    blackMat,
    blackMat,
    blackMat,
    blackMat,
    new THREE.MeshStandardMaterial({ map: textTexture(text, { bg, fg }) }),
    blackMat,
  ]);
  board.position.y = 1.15;
  const post = new THREE.Mesh(
    new THREE.CylinderGeometry(0.025, 0.025, 1.0, 8),
    new THREE.MeshStandardMaterial({ color: 0x999999, metalness: 0.6 }),
  );
  post.position.y = 0.5;
  const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.25, 0.05, 16), blackMat);
  g.add(board, post, foot);
  g.traverse((o) => (o.castShadow = true));
  return g;
}

function trailer() {
  const g = new THREE.Group();
  const box = new THREE.Mesh(
    new THREE.BoxGeometry(4.5, 2.1, 2.1),
    new THREE.MeshStandardMaterial({ color: 0xf0f0ee, roughness: 0.6 }),
  );
  box.position.y = 1.45;
  const stripe = new THREE.Mesh(
    new THREE.BoxGeometry(4.52, 0.18, 2.12),
    new THREE.MeshStandardMaterial({ color: 0xdc5814 }),
  );
  stripe.position.y = 1.0;
  const door = new THREE.Mesh(
    new THREE.BoxGeometry(0.9, 1.8, 0.02),
    new THREE.MeshStandardMaterial({ color: 0x2a2a2a }),
  );
  door.position.set(1.2, 1.35, 1.06);
  const win = new THREE.Mesh(
    new THREE.BoxGeometry(1.2, 0.6, 0.02),
    new THREE.MeshStandardMaterial({ color: 0x111820, metalness: 0.8, roughness: 0.1 }),
  );
  win.position.set(-0.8, 1.8, 1.06);
  g.add(box, stripe, door, win);
  for (const x of [-0.5, 0.5]) {
    const w = new THREE.Mesh(new THREE.CylinderGeometry(0.33, 0.33, 0.22, 20), blackMat);
    w.rotation.x = Math.PI / 2;
    w.position.set(x, 0.33, 1.0);
    const w2 = w.clone();
    w2.position.z = -1.0;
    g.add(w, w2);
  }
  g.traverse((o) => {
    o.castShadow = true;
    o.receiveShadow = true;
  });
  return g;
}

// ---------- cars ----------
// Side profiles: [x, y] from the front bumper (x = -L/2) over the top to the rear; the bottom with
// wheel arches is added in code. Cabin profiles are the glass house.
const STYLES = {
  roadster: {
    L: 3.95,
    W: 1.73,
    wb: 2.31,
    wheelR: 0.31,
    ride: 0.27,
    body: [
      [-1.97, 0.38],
      [-2.0, 0.55],
      [-1.6, 0.68],
      [-0.9, 0.78],
      [-0.35, 0.82],
      [-0.3, 0.76],
      [0.6, 0.76],
      [0.75, 0.84],
      [1.7, 0.86],
      [1.98, 0.78],
      [2.0, 0.5],
      [1.95, 0.36],
    ],
    cabin: null,
  },
  coupe: {
    L: 4.4,
    W: 1.85,
    wb: 2.6,
    wheelR: 0.34,
    ride: 0.28,
    body: [
      [-2.2, 0.36],
      [-2.22, 0.56],
      [-1.8, 0.7],
      [-0.75, 0.84],
      [1.5, 0.88],
      [2.15, 0.86],
      [2.2, 0.55],
      [2.15, 0.38],
    ],
    cabin: [
      [-0.8, 0.84],
      [0.0, 1.27],
      [0.75, 1.3],
      [1.7, 0.9],
    ],
  },
  hatch: {
    L: 4.25,
    W: 1.8,
    wb: 2.63,
    wheelR: 0.33,
    ride: 0.3,
    body: [
      [-2.12, 0.38],
      [-2.15, 0.6],
      [-1.75, 0.78],
      [-0.95, 0.9],
      [1.9, 0.94],
      [2.1, 0.92],
      [2.13, 0.6],
      [2.08, 0.4],
    ],
    cabin: [
      [-1.0, 0.9],
      [-0.15, 1.42],
      [1.55, 1.45],
      [2.0, 0.94],
    ],
  },
  sedan: {
    L: 4.65,
    W: 1.83,
    wb: 2.75,
    wheelR: 0.33,
    ride: 0.3,
    body: [
      [-2.32, 0.38],
      [-2.35, 0.6],
      [-1.95, 0.76],
      [-0.95, 0.88],
      [1.6, 0.9],
      [2.3, 0.92],
      [2.33, 0.6],
      [2.28, 0.4],
    ],
    cabin: [
      [-1.0, 0.88],
      [-0.15, 1.38],
      [0.95, 1.4],
      [1.75, 0.92],
    ],
  },
};

function profileShape(style) {
  const s = new THREE.Shape();
  const { body, wb, wheelR } = style;
  const by = 0.3;
  const fx = -wb / 2 - 0.05;
  const rx = wb / 2 - 0.05;
  const ar = wheelR + 0.07;
  // start at front bottom, go along the bottom to the rear (arches up), then up/over the top back to front
  s.moveTo(body[0][0], by);
  s.lineTo(fx - ar, by);
  s.absarc(fx, wheelR, ar, Math.PI, 0, true);
  s.lineTo(rx - ar, by);
  s.absarc(rx, wheelR, ar, Math.PI, 0, true);
  s.lineTo(body.at(-1)[0], by);
  for (let i = body.length - 1; i >= 0; i--) s.lineTo(body[i][0], body[i][1]);
  s.lineTo(body[0][0], by);
  return s;
}

function extrudeCentered(shape, width, bevel = 0.07, segs = 5) {
  const depth = Math.max(0.01, width - bevel * 2);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel * 0.8,
    bevelSegments: segs,
    curveSegments: 18,
  });
  geo.translate(0, 0, -depth / 2);
  geo.computeVertexNormals();
  return geo;
}

// Narrower at the nose and tail (plan view) and towards the top (tumblehome).
function taper(geo, { L, topFrom = 0.62, top = 0.14, ends = 0.16, endLen = 0.7 }) {
  const p = geo.attributes.position;
  const half = L / 2;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    const d = Math.max(0, Math.abs(x) - (half - endLen)) / endLen;
    const e = 1 - ends * Math.min(1, d) ** 2 * (x < 0 ? 1.15 : 0.8);
    const t = 1 - top * Math.min(1, Math.max(0, (y - topFrom) / 0.7)) ** 1.3;
    p.setZ(i, p.getZ(i) * e * t);
  }
  geo.deleteAttribute('normal');
  geo.deleteAttribute('uv');
  const merged = mergeVertices(geo, 1e-4);
  merged.computeVertexNormals();
  return merged;
}

function wheel(r, rimMat) {
  const g = new THREE.Group();
  const tire = new THREE.Mesh(
    new THREE.CylinderGeometry(r, r, 0.24, 32),
    new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.92 }),
  );
  tire.rotation.x = Math.PI / 2;
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.16, r * 0.16, 0.27, 16), rimMat);
  hub.rotation.x = Math.PI / 2;
  const dark = new THREE.Mesh(
    new THREE.CylinderGeometry(r * 0.6, r * 0.6, 0.255, 32),
    new THREE.MeshStandardMaterial({ color: 0x1a1a1a, roughness: 0.6 }),
  );
  dark.rotation.x = Math.PI / 2;
  g.add(tire, dark, hub);
  for (let i = 0; i < 5; i++) {
    const sp = new THREE.Mesh(new THREE.BoxGeometry(r * 0.12, r * 1.2, 0.26), rimMat);
    sp.rotation.z = (i / 5) * Math.PI * 2;
    g.add(sp);
  }
  g.traverse((o) => (o.castShadow = true));
  return g;
}

function car(styleName, colorName, { rimColor = 0xb8bcc0, seed = 1 } = {}) {
  const st = STYLES[styleName];
  const rnd = rngOf(seed);
  const g = new THREE.Group();
  const paint = new THREE.MeshPhysicalMaterial({
    color: COLORS[colorName],
    metalness: ['Silver', 'Gray', 'Blue', 'Green'].includes(colorName) ? 0.55 : 0.15,
    roughness: 0.32,
    clearcoat: 1,
    clearcoatRoughness: 0.06,
  });
  const glass = new THREE.MeshPhysicalMaterial({
    color: 0x06090c,
    metalness: 0.1,
    roughness: 0.08,
    clearcoat: 1,
    envMapIntensity: 0.22,
  });
  const trim = new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.5 });
  const rimMat = new THREE.MeshStandardMaterial({
    color: rnd() < 0.35 ? 0x2a2a2c : rimColor,
    metalness: 0.9,
    roughness: 0.25,
  });

  const body = new THREE.Mesh(
    taper(extrudeCentered(profileShape(st), st.W, 0.12, 8), { L: st.L, topFrom: 0.62, top: 0.1 }),
    paint,
  );
  g.add(body);
  if (st.cabin) {
    const c = new THREE.Shape();
    c.moveTo(st.cabin[0][0], st.cabin[0][1] - 0.04);
    for (const [x, y] of st.cabin) c.lineTo(x, y);
    c.lineTo(st.cabin.at(-1)[0], st.cabin.at(-1)[1] - 0.04);
    c.lineTo(st.cabin[0][0], st.cabin[0][1] - 0.04);
    const cab = new THREE.Mesh(
      taper(extrudeCentered(c, st.W * 0.86, 0.1, 6), { L: st.L, topFrom: 0.85, top: 0.3, ends: 0 }),
      glass,
    );
    g.add(cab);
    // roof in body colour: the top two cabin points, thin
    const [, a, b] = st.cabin;
    const roof = new THREE.Shape();
    const fa = 0.18; // a little way down the windshield and the rear glass
    const lerp = (p, q, t) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
    const a0 = lerp(a, st.cabin[0], fa);
    const b0 = lerp(b, st.cabin[3], fa * 0.8);
    roof.moveTo(a0[0], a0[1] - 0.02);
    roof.lineTo(a[0], a[1] + 0.012);
    roof.lineTo(b[0], b[1] + 0.012);
    roof.lineTo(b0[0], b0[1] - 0.02);
    const roofM = new THREE.Mesh(
      taper(extrudeCentered(roof, st.W * 0.87, 0.09, 5), {
        L: st.L,
        topFrom: 0.85,
        top: 0.3,
        ends: 0,
      }),
      paint,
    );
    g.add(roofM);
  } else {
    // roadster: windshield, seats, roll hoops
    const ws = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.36, st.W * 0.8), glass);
    ws.position.set(-0.45, 0.98, 0);
    ws.rotation.z = -0.95;
    g.add(ws);
    const frame = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, st.W * 0.82), trim);
    frame.position.set(-0.3, 1.12, 0);
    g.add(frame);
    for (const z of [-0.38, 0.38]) {
      const seat = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.45, 0.45), trim);
      seat.position.set(0.35, 0.95, z);
      seat.rotation.z = 0.2;
      const hoop = new THREE.Mesh(
        new THREE.TorusGeometry(0.2, 0.025, 8, 16, Math.PI),
        new THREE.MeshStandardMaterial({ color: 0x999999, metalness: 0.8, roughness: 0.3 }),
      );
      hoop.position.set(0.55, 0.92, z);
      hoop.rotation.y = Math.PI / 2;
      g.add(seat, hoop);
    }
  }
  // front: grille, lights; rear: tail lights; side mirrors
  const fx = st.body[0][0] - 0.07;
  const rx = st.body.at(-1)[0] + 0.07;
  const grille = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.14, st.W * 0.5), trim);
  grille.position.set(fx - 0.06, 0.45, 0);
  g.add(grille);
  const lampMat = new THREE.MeshPhysicalMaterial({
    color: 0xdfe6ee,
    emissive: 0x99aabb,
    emissiveIntensity: 0.35,
    roughness: 0.05,
    clearcoat: 1,
  });
  const tailMat = new THREE.MeshStandardMaterial({
    color: 0x7a0008,
    emissive: 0x500004,
    roughness: 0.2,
  });
  const fy = st.body[1][1] - 0.02;
  for (const z of [-1, 1]) {
    const hl = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.07, 0.36), lampMat);
    hl.position.set(st.body[1][0] - 0.03, fy - 0.01, z * (st.W / 2 - 0.3) * 0.86);
    hl.rotation.z = -0.35;
    const tl = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.09, 0.34), tailMat);
    tl.position.set(rx - 0.02, st.body.at(-2)[1] - 0.12, z * (st.W / 2 - 0.26) * 0.9);
    const mirror = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.09, 0.14), paint);
    mirror.position.set(
      st.cabin ? st.cabin[0][0] + 0.2 : -0.35,
      (st.cabin ? st.cabin[0][1] : 0.8) + 0.07,
      z * (st.W / 2 + 0.06),
    );
    g.add(hl, tl, mirror);
  }
  // lower trim / splitter
  const split = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.04, st.W * 0.9), trim);
  split.position.set(fx + 0.05, 0.3, 0);
  g.add(split);
  // wheels
  const fwx = -st.wb / 2 - 0.05;
  const rwx = st.wb / 2 - 0.05;
  for (const x of [fwx, rwx])
    for (const z of [-1, 1]) {
      const w = wheel(st.wheelR, rimMat);
      w.position.set(x, st.wheelR, z * (st.W / 2 - 0.12));
      g.add(w);
    }
  g.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = true;
      o.receiveShadow = true;
    }
  });
  g.userData.style = st;
  return g;
}

// ---------- world ----------
function world({ seed = 1, sky = ['#6f9fd8', '#d8e6f2'], sunAngle = 0.8, sunHeight = 0.9 } = {}) {
  const r = rngOf(seed);
  const scene = new THREE.Scene();
  scene.background = skyTexture(sky[0], sky[1], seed);
  scene.fog = new THREE.Fog(new THREE.Color(sky[1]), 60, 260);
  const hemi = new THREE.HemisphereLight(0xcfe3ff, 0x4a4a48, 0.6);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xfff2dd, 2.6);
  sun.position.set(Math.cos(sunAngle) * 30, 30 * sunHeight + 10, Math.sin(sunAngle) * 30);
  sun.castShadow = true;
  sun.shadow.mapSize.set(4096, 4096);
  sun.shadow.camera.left = -30;
  sun.shadow.camera.right = 30;
  sun.shadow.camera.top = 30;
  sun.shadow.camera.bottom = -30;
  sun.shadow.camera.far = 120;
  sun.shadow.bias = -0.0004;
  sun.shadow.radius = 3;
  scene.add(sun);
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(600, 600),
    new THREE.MeshStandardMaterial({ map: asphalt(), roughness: 0.95 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);
  treeLine(scene, r);
  return { scene, rnd: r };
}

const JPEG_QUALITY = 0.7;
const THUMB_WIDTH = 480;

function shoot(scene, cam, w, h) {
  const rend = getRenderer(w, h);
  scene.environment = envMap(rend);
  scene.environmentIntensity = 1.0;
  cam.aspect = w / h;
  cam.updateProjectionMatrix();
  rend.render(scene, cam);
  const thumb = document.createElement('canvas');
  thumb.width = THUMB_WIDTH;
  thumb.height = Math.round((h * THUMB_WIDTH) / w);
  const g = thumb.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(rend.domElement, 0, 0, thumb.width, thumb.height);
  return {
    display: rend.domElement.toDataURL('image/jpeg', JPEG_QUALITY),
    thumb: thumb.toDataURL('image/jpeg', JPEG_QUALITY),
  };
}

function scatterCones(scene, rnd, { n = 20, xr = [-20, 20], zr = [-25, -6], knocked = 0.08 } = {}) {
  for (let i = 0; i < n; i++) {
    const c = cone(rnd() < knocked);
    c.position.x = xr[0] + rnd() * (xr[1] - xr[0]);
    c.position.z = zr[0] + rnd() * (zr[1] - zr[0]);
    c.rotation.y = rnd() * 6;
    scene.add(c);
  }
}

function slalom(scene, { x0, z0, dx, dz, n }) {
  for (let i = 0; i < n; i++) {
    const c = cone();
    c.position.set(x0 + dx * i, 0, z0 + dz * i);
    scene.add(c);
    // pointer cone lying down beside
    if (i % 2 === 0) {
      const p = cone(true);
      p.position.set(x0 + dx * i + 0.5, 0.15, z0 + dz * i + 0.4);
      p.rotation.y = 0.5;
      scene.add(p);
    }
  }
}

// ---------- shots ----------
window.renderCar = ({ style, color, seed, w, h }) => {
  const { scene, rnd } = world({ seed, sunAngle: 0.4 + rngOf(seed + 5)() * 2.2 });
  stripes(scene, rnd, { z: -14 + rnd() * 4 });
  scatterCones(scene, rnd, { n: 28, xr: [-25, 25], zr: [-40, -8] });
  const c = car(style, color, { seed });
  c.rotation.y = -0.35 - rnd() * 0.5 + Math.PI; // front faces camera-left
  scene.add(c);
  if (rnd() < 0.6) {
    const t = tent(rnd() < 0.5 ? 0x1f5fbf : 0xc8202a);
    t.position.set(-9 - rnd() * 6, 0, -18 - rnd() * 8);
    scene.add(t);
  }
  const cam = new THREE.PerspectiveCamera(32, w / h, 0.1, 500);
  const a = -0.95 - rnd() * 0.35;
  const dist = 7.6 + rnd() * 0.8;
  cam.position.set(Math.cos(a) * dist, 1.55 + rnd() * 0.3, -Math.sin(a) * dist);
  cam.lookAt(0, 0.62, 0);
  return shoot(scene, cam, w, h);
};

window.renderAction = ({ style, color, seed, w, h }) => {
  const { scene, rnd } = world({ seed, sunAngle: 2.2 + rnd01(seed) });
  // a slalom the car is threading
  slalom(scene, { x0: -13, z0: 0, dx: 6.5, dz: 0, n: 6 });
  scatterCones(scene, rnd, { n: 22, xr: [-30, 30], zr: [-45, -12], knocked: 0.15 });
  const c = car(style, color, { seed });
  const along = -1 + rnd() * 4;
  const ph = ((along + 13) / 6.5) * Math.PI;
  c.position.set(along, 0, 1.5 * Math.cos(ph));
  c.rotation.y = Math.PI + 0.42 * Math.sin(ph);
  c.rotation.x = 0.02 * Math.sin(ph);
  scene.add(c);
  if (rnd() < 0.4) {
    const k = cone(true);
    k.position.set(along + 3.2, 0.15, -1.9);
    scene.add(k);
  }
  const cam = new THREE.PerspectiveCamera(26, w / h, 0.1, 500);
  cam.position.set(along + 6 + rnd() * 4, 1.35, 9 + rnd() * 2);
  cam.lookAt(along - 0.3, 0.85, c.position.z);
  return shoot(scene, cam, w, h);
};

function rnd01(seed) {
  return rngOf(seed * 13 + 1)();
}

window.renderScene = ({ kind, seed, w, h, cars = [] }) => {
  const { scene, rnd } = world({ seed, sunAngle: 0.6 + rnd01(seed) * 2 });
  const cam = new THREE.PerspectiveCamera(40, w / h, 0.1, 600);
  const carAt = (i, x, z, ry) => {
    const [style, color] = cars[i % cars.length];
    const c = car(style, color, { seed: seed * 31 + i });
    c.position.set(x, 0, z);
    c.rotation.y = ry;
    scene.add(c);
    return c;
  };
  if (kind === 'grid') {
    // the grid: two rows of parked cars between the stripes
    stripes(scene, rnd, { x0: -16, x1: 16, z: -1.5, every: 3 });
    stripes(scene, rnd, { x0: -16, x1: 16, z: 5.5, every: 3 });
    let i = 0;
    for (let x = -13.5; x <= 13.5; x += 3) {
      if (rnd() < 0.85) carAt(i++, x, -1.5, Math.PI / 2 + (rnd() - 0.5) * 0.06);
      if (rnd() < 0.8) carAt(i++, x, 5.5, -Math.PI / 2 + (rnd() - 0.5) * 0.06);
    }
    const t = tent(0x1f5fbf);
    t.position.set(-18, 0, 2);
    scene.add(t);
    cam.fov = 38;
    cam.position.set(16, 4.2, 15);
    cam.lookAt(-2, 0.5, 2);
  } else if (kind === 'timing') {
    const t = tent(0x1f5fbf);
    t.position.set(0, 0, 0);
    scene.add(t);
    const tr = trailer();
    tr.position.set(-6, 0, -1.5);
    tr.rotation.y = 0.15;
    scene.add(tr);
    const s = sign('TIMING', '#1f5fbf', '#ffffff');
    s.position.set(2.4, 0, 1.4);
    scene.add(s);
    scatterCones(scene, rnd, { n: 30, xr: [-30, 30], zr: [-40, -10] });
    carAt(0, 12, -14, 0.4);
    cam.position.set(6.5, 1.7, 8.5);
    cam.lookAt(-1.5, 1.2, 0);
  } else if (kind === 'start') {
    // start line: a car staged, timing lights each side, START sign
    const line = new THREE.Mesh(
      new THREE.PlaneGeometry(0.25, 9),
      new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.8 }),
    );
    line.rotation.x = -Math.PI / 2;
    line.position.set(0, 0.006, 0);
    scene.add(line);
    for (const z of [-4.3, 4.3]) {
      const tl = timingLight();
      tl.position.set(0, 0, z);
      tl.rotation.y = z > 0 ? Math.PI : 0;
      scene.add(tl);
      const c = cone();
      c.position.set(0.6, 0, z * 0.95);
      scene.add(c);
    }
    const s = sign('START', '#ffffff', '#0a8a2a');
    s.position.set(-1.5, 0, -5.3);
    s.rotation.y = 0.5;
    scene.add(s);
    carAt(0, -3.2, 0, 0);
    slalom(scene, { x0: 10, z0: 0, dx: 6, dz: 0.4, n: 5 });
    scatterCones(scene, rnd, { n: 20, xr: [5, 40], zr: [-30, -8] });
    cam.position.set(-11, 1.5, 6.5);
    cam.lookAt(0, 0.7, 0);
  } else if (kind === 'course') {
    // a sweeper: an arc of cones with a car going round it, the rest of the course behind
    for (let i = 0; i < 16; i++) {
      const a = -0.3 + (i / 15) * Math.PI * 0.9;
      for (const r of [8, 13]) {
        const c = cone();
        c.position.set(Math.cos(a) * r, 0, -6 - Math.sin(a) * r);
        scene.add(c);
      }
    }
    slalom(scene, { x0: -28, z0: -26, dx: 6, dz: 0, n: 8 });
    scatterCones(scene, rnd, { n: 18, xr: [-35, 35], zr: [-45, -30], knocked: 0.3 });
    const a = 0.35 + rnd() * 0.5;
    const c = carAt(0, Math.cos(a) * 10.5, -6 - Math.sin(a) * 10.5, a + Math.PI / 2 + Math.PI);
    c.rotation.z = 0.02;
    const t = tent(0xc8202a);
    t.position.set(-24, 0, -30);
    scene.add(t);
    cam.fov = 34;
    cam.position.set(-3, 1.6, -2);
    cam.lookAt(c.position.x, 0.5, c.position.z);
  } else if (kind === 'cones') {
    // a stack of spare cones and a cone cart
    for (let s = 0; s < 4; s++) {
      for (let k = 0; k < 6; k++) {
        const c = cone();
        c.position.set(-1 + s * 0.55, k * 0.09, 0);
        scene.add(c);
      }
    }
    for (let i = 0; i < 6; i++) {
      const c = cone(i % 3 === 0);
      c.position.set(1.5 + i * 0.6, c.position.y, 1 + (i % 2) * 0.5);
      c.rotation.y = i;
      scene.add(c);
    }
    scatterCones(scene, rnd, { n: 30, xr: [-30, 30], zr: [-35, -8] });
    carAt(0, -12, -16, 0.9);
    cam.fov = 34;
    cam.position.set(-3.6, 1.3, 5.5);
    cam.lookAt(0.6, 0.35, 0);
  } else if (kind === 'finish') {
    const line = new THREE.Mesh(
      new THREE.PlaneGeometry(0.25, 10),
      new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.8 }),
    );
    line.rotation.x = -Math.PI / 2;
    line.position.set(0, 0.006, 0);
    scene.add(line);
    for (const z of [-4.8, 4.8]) {
      const tl = timingLight();
      tl.position.set(0, 0, z);
      tl.rotation.y = z > 0 ? Math.PI : 0;
      scene.add(tl);
    }
    const s = sign('FINISH', '#111111', '#ffffff');
    s.position.set(1.5, 0, -5.8);
    s.rotation.y = -0.4;
    scene.add(s);
    // stop box cones
    for (let i = 0; i < 8; i++) {
      for (const z of [-5, 5]) {
        const c = cone();
        c.position.set(4 + i * 3, 0, z);
        scene.add(c);
      }
    }
    carAt(0, -2.2, 0.4, Math.PI);
    scatterCones(scene, rnd, { n: 20, xr: [-40, -6], zr: [-30, -8] });
    cam.position.set(9, 1.4, 8);
    cam.lookAt(-1.5, 0.7, 0);
  }
  return shoot(scene, cam, w, h);
};

window.ready = true;
