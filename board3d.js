// 3D board renderer (three.js, vendored). Optional: classic.html's DOM board is the fallback.
// Classic script (no modules) so it also works from a local folder; defines window.createBoard3D.
// Same game, same CORE; this only draws the pins and screws and turns taps into pin indices.
//
// Interface (shared with DomBoard in index.html):
//   render(S)   redraw from state          lift(p)  -> Promise<rect>  unscrew the top screw, give its screen rect
//   shake(p)    "can't move" feedback      hint(p)  pulse the top screw
//   destroy()   free the GPU context
//
// Lightweight by design: 2 instanced draw calls for every screw, no shadows, no textures
// loaded from disk (wood is drawn into a canvas), devicePixelRatio capped at 2, and frames
// are only drawn while something is moving.
(function () {
const THREE = window.THREE;   // vendor/three/three.classic.min.js, loaded first by classic.html

const PIN_GAP = 1.6;      // world units between pins (screw head is ~0.92 across)
const STEP = 1.12;        // vertical spacing of screws on a post
const HEAD_R = 0.46;
const TOP_OUT = 0.3;      // the top screw sits partly unscrewed, so it reads as "tappable"
const POST_W = 1.25, POST_D = 0.9;
const MAX_SCREWS = 80;
const REST = { yaw: 0, pitch: 15 };   // degrees
const D2R = Math.PI / 180;

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const easeInOut = t => t < .5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
const easeOut = t => 1 - (1 - t) ** 3;
const easeOutBack = t => 1 + 2.2 * (t - 1) ** 3 + 1.2 * (t - 1) ** 2;

window.createBoard3D = function (host, { colors, glyphs, glyphOn, onPick, onLost }) {
  // Throws if WebGL is unavailable; the caller falls back to the DOM board.
  const canvas = document.createElement('canvas');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  host.innerHTML = '';
  host.classList.add('b3d');
  host.appendChild(canvas);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 100);
  const target = new THREE.Vector3();
  let dist = 12;

  scene.add(new THREE.HemisphereLight(0xe6eeff, 0x4a3420, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 2.4);
  sun.position.set(-3, 6, 8);
  scene.add(sun);

  // ---------- shared geometry & materials ----------
  const headPlain = buildHead(false), headSlotted = buildHead(true);
  const shankGeo = buildShank();
  const headMat = new THREE.MeshPhongMaterial({ color: 0xffffff, vertexColors: true, shininess: 70, specular: 0x555555 });
  const shankMat = new THREE.MeshPhongMaterial({ color: 0xb9c0cc, shininess: 90, specular: 0x888888 });
  const heads = new THREE.InstancedMesh(headSlotted, headMat, MAX_SCREWS);
  const shanks = new THREE.InstancedMesh(shankGeo, shankMat, MAX_SCREWS);
  heads.frustumCulled = shanks.frustumCulled = false;   // instances move; skip stale bounds
  for (let i = 0; i < MAX_SCREWS; i++) heads.setColorAt(i, new THREE.Color(1, 1, 1));
  scene.add(heads, shanks);

  const woodV = woodTexture(false), woodH = woodTexture(true);
  const postMat = new THREE.MeshLambertMaterial({ map: woodV });
  const baseMat = new THREE.MeshLambertMaterial({ map: woodH, color: 0xcfb59a });
  const holeMat = new THREE.MeshBasicMaterial({ color: 0x2b1a0d });
  const holeGeo = new THREE.CircleGeometry(0.21, 16);
  const staticGroup = new THREE.Group();
  scene.add(staticGroup);

  // Colour-blind symbols: one small decal per screw (only built when the setting is on).
  const glyphMats = glyphs.map(g => new THREE.MeshBasicMaterial({ map: glyphTexture(g), transparent: true, depthWrite: false }));
  const glyphGeo = new THREE.PlaneGeometry(0.62, 0.62);
  const decals = [];
  const decalOffset = new THREE.Matrix4().makeTranslation(0, 0, 0.33);

  // ---------- board state ----------
  let N = 0, cap = 0, postH = 1;
  let posts = [], holes = null;
  let screws = [];            // {p,k,col,z,rot,s,glow}
  let prevLen = [];
  let shake = [];
  const tilt = { yaw: 0, pitch: 0 };
  const pinX = p => (p - (N - 1) / 2) * PIN_GAP;
  const slotY = k => 0.62 + k * STEP;

  function buildStatic(n, c) {
    N = n; cap = c; postH = cap * STEP + 0.25;
    staticGroup.clear();
    holes?.dispose();
    const postGeo = new THREE.BoxGeometry(POST_W, postH, POST_D);
    posts = [];
    for (let p = 0; p < N; p++) {
      const m = new THREE.Mesh(postGeo, postMat);
      m.position.set(pinX(p), postH / 2, -POST_D / 2);
      staticGroup.add(m); posts.push(m);
    }
    const base = new THREE.Mesh(new THREE.BoxGeometry(N * PIN_GAP + 0.5, 0.45, 2.1), baseMat);
    base.position.set(0, -0.225, -0.35);
    staticGroup.add(base);
    holes = new THREE.InstancedMesh(holeGeo, holeMat, N * cap);
    const m4 = new THREE.Matrix4();
    for (let p = 0; p < N; p++) for (let k = 0; k < cap; k++)
      holes.setMatrixAt(p * cap + k, m4.makeTranslation(pinX(p), slotY(k), 0.004));
    staticGroup.add(holes);
    shake = new Array(N).fill(0);
    prevLen = new Array(N).fill(-1);
    fit();
  }

  // ---------- camera ----------
  function fit() {
    if (!N) return;
    const w = N * PIN_GAP + 0.35, h = postH + 1.0;   // phones in portrait are width-limited
    const t = Math.tan(camera.fov * D2R / 2);
    dist = Math.max(h / 2 / t, w / 2 / (t * camera.aspect)) * 1.02 + 0.6;   // + room for screws sticking out
    target.set(0, postH / 2 - 0.15, 0);
    camera.far = dist + 20;
    camera.updateProjectionMatrix();
  }
  function placeCamera() {
    const yaw = (REST.yaw + tilt.yaw) * D2R, pitch = (REST.pitch + tilt.pitch) * D2R;
    camera.position.set(
      target.x + dist * Math.sin(yaw) * Math.cos(pitch),
      target.y + dist * Math.sin(pitch),
      target.z + dist * Math.cos(yaw) * Math.cos(pitch));
    camera.lookAt(target);
    camera.updateMatrixWorld();
  }

  // ---------- frame loop: draws only while something animates ----------
  let raf = 0, anims = [];
  const kick = () => { if (!raf) raf = requestAnimationFrame(frame); };
  function animate(dur, fn, done) { const a = { dur, fn, done, t0: null }; anims.push(a); kick(); return a; }
  function frame(now) {
    raf = 0;
    for (const a of anims.slice()) {
      if (a.t0 === null) a.t0 = now;
      const e = Math.min(1, (now - a.t0) / a.dur);
      a.fn(e);
      if (e >= 1) { anims.splice(anims.indexOf(a), 1); a.done?.(); }
    }
    writeInstances();
    placeCamera();
    renderer.render(scene, camera);
    if (anims.length) kick();
  }

  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), v3 = new THREE.Vector3(), sc = new THREE.Vector3();
  const zAxis = new THREE.Vector3(0, 0, 1), white = new THREE.Color(1, 1, 1), tmpC = new THREE.Color();
  function screwMatrix(s, out) {
    q.setFromAxisAngle(zAxis, s.rot);
    v3.set(pinX(s.p) + shake[s.p], slotY(s.k), s.z);
    sc.setScalar(s.s);
    return out.compose(v3, q, sc);
  }
  function writeInstances() {
    const useGlyphs = glyphOn();
    heads.geometry = useGlyphs ? headPlain : headSlotted;
    heads.count = shanks.count = screws.length;
    screws.forEach((s, i) => {
      screwMatrix(s, m4);
      heads.setMatrixAt(i, m4); shanks.setMatrixAt(i, m4);
      tmpC.copy(s.col); if (s.glow) tmpC.lerp(white, s.glow * .5);
      heads.setColorAt(i, tmpC);
      if (useGlyphs) {
        let d = decals[i];
        if (!d) { d = decals[i] = new THREE.Mesh(glyphGeo, glyphMats[0]); d.matrixAutoUpdate = false; scene.add(d); }
        d.material = glyphMats[s.c]; d.matrix.multiplyMatrices(m4, decalOffset); d.visible = s.s > 0;
      }
    });
    for (let i = useGlyphs ? screws.length : 0; i < decals.length; i++) decals[i].visible = false;
    heads.instanceMatrix.needsUpdate = shanks.instanceMatrix.needsUpdate = true;
    heads.instanceColor.needsUpdate = true;
    posts.forEach((m, p) => { m.position.x = pinX(p) + shake[p]; });
  }

  // ---------- public: render ----------
  function render(S) {
    if (S.pins.length !== N || S.cap !== cap) buildStatic(S.pins.length, S.cap);
    screws = [];
    S.pins.forEach((pin, p) => {
      pin.forEach((c, k) => {
        const top = k === pin.length - 1;
        // a fixed per-slot twist so the crosses don't all line up
        screws.push({ p, k, c, col: new THREE.Color(colors[c]), z: top ? TOP_OUT : 0, rot: ((p * 7 + k * 13) % 8) * .39, s: 1, glow: 0 });
      });
      // the screw underneath a removed one backs out a little
      if (prevLen[p] > pin.length && pin.length) {
        const s = screws[screws.length - 1], r0 = s.rot;
        s.z = 0;
        animate(170, e => { s.z = TOP_OUT * easeOut(e); s.rot = r0 + 1.2 * easeOut(e); });
      }
      prevLen[p] = pin.length;
    });
    kick();
  }
  const topOf = p => { for (let i = screws.length - 1; i >= 0; i--) if (screws[i].p === p) return screws[i]; return null; };

  // ---------- public: lift (unscrew, then hand over to the DOM flyer) ----------
  function lift(p) {
    return new Promise(resolve => {
      const s = topOf(p);
      if (!s) return resolve(null);
      const z0 = s.z, r0 = s.rot;
      animate(180, e => { const k = easeInOut(e); s.z = z0 + (1.35 - z0) * k; s.rot = r0 + Math.PI * 3 * k; }, () => {
        writeInstances(); placeCamera();
        const rect = screenRect(s);
        s.s = 0;   // hidden; the DOM flyer takes it from here
        kick();
        resolve(rect);
      });
    });
  }
  function screenRect(s) {
    const c = new THREE.Vector3(pinX(s.p) + shake[s.p], slotY(s.k), s.z + 0.2);
    const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0).multiplyScalar(HEAD_R);
    const r = canvas.getBoundingClientRect();
    const toPx = w => { const n = w.clone().project(camera); return { x: r.left + (n.x + 1) / 2 * r.width, y: r.top + (1 - n.y) / 2 * r.height }; };
    const a = toPx(c), b = toPx(c.clone().add(right));
    const rad = Math.max(8, Math.hypot(b.x - a.x, b.y - a.y));
    return { left: a.x - rad, top: a.y - rad, width: rad * 2, height: rad * 2 };
  }

  function shakePin(p) {
    animate(320, e => { shake[p] = Math.sin(e * Math.PI * 4) * 0.16 * (1 - e); }, () => { shake[p] = 0; });
  }
  function hint(p) {
    const s = topOf(p); if (!s) return;
    const z0 = s.z;
    animate(2700, e => { const b = Math.abs(Math.sin(e * Math.PI * 3)); s.z = z0 + 0.55 * b; s.glow = b; }, () => { s.z = z0; s.glow = 0; });
  }

  // ---------- input: tap = pick a pin, drag = tilt the board (springs back) ----------
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), hit = new THREE.Vector3();
  const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
  function pickAt(cx, cy) {
    const r = canvas.getBoundingClientRect();
    ndc.set((cx - r.left) / r.width * 2 - 1, -((cy - r.top) / r.height * 2 - 1));
    ray.setFromCamera(ndc, camera);
    if (!ray.ray.intersectPlane(plane, hit)) return null;
    const p = Math.round(hit.x / PIN_GAP + (N - 1) / 2);
    if (p < 0 || p >= N || hit.y < -1.2 || hit.y > postH + 1.5) return null;
    return p;
  }
  let down = null, spring = null;
  const onDown = e => {
    down = { x: e.clientX, y: e.clientY, drag: false };
    try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
  };
  const onMove = e => {
    if (!down) return;
    const dx = e.clientX - down.x, dy = e.clientY - down.y;
    if (!down.drag && Math.hypot(dx, dy) > 10) {
      down.drag = true;
      if (spring) { anims.splice(anims.indexOf(spring), 1); spring = null; }
    }
    if (down.drag) { tilt.yaw = clamp(-dx * .3, -32, 32); tilt.pitch = clamp(dy * .2, -10, 18); kick(); }
  };
  const springBack = () => {
    const y0 = tilt.yaw, p0 = tilt.pitch;
    spring = animate(520, e => { const k = easeOutBack(e); tilt.yaw = y0 * (1 - k); tilt.pitch = p0 * (1 - k); }, () => { spring = null; });
  };
  const onUp = e => {
    if (!down) return;
    const d = down; down = null;
    if (d.drag) springBack();
    else { const p = pickAt(e.clientX, e.clientY); if (p !== null) onPick(p); }
  };
  const onCancel = () => { if (down?.drag) springBack(); down = null; };
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onCancel);
  const onContextLost = e => { e.preventDefault(); onLost?.(); };
  canvas.addEventListener('webglcontextlost', onContextLost);

  const ro = new ResizeObserver(() => {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    fit(); kick();
  });
  ro.observe(host);

  function destroy() {
    cancelAnimationFrame(raf); raf = 0; anims = [];
    ro.disconnect();
    canvas.removeEventListener('webglcontextlost', onContextLost);
    scene.traverse(o => { o.geometry?.dispose?.(); });
    [headPlain, headSlotted, shankGeo, holeGeo, glyphGeo].forEach(g => g.dispose());
    [headMat, shankMat, postMat, baseMat, holeMat, ...glyphMats].forEach(m => { m.map?.dispose(); m.dispose(); });
    renderer.dispose();
    renderer.forceContextLoss();   // iOS caps live WebGL contexts; give this one back now
    canvas.remove();
    host.classList.remove('b3d');
  }

  // Dev aid: draw now and return the frame as a PNG data URL (for screenshots/debugging).
  function snapshot() { writeInstances(); placeCamera(); renderer.render(scene, camera); return canvas.toDataURL('image/png'); }

  return { is3D: true, render, lift, shake: shakePin, hint, destroy, snapshot };
};

// ---------- procedural assets (no files to download or cache) ----------

// Pan-head screw: a lathed dome, optionally with a dark cross slot (via vertex colours).
// Built around +Y, then turned so the head faces +Z (towards the camera).
function buildHead(slotted) {
  const prof = [[0, 0], [.46, 0], [.475, .06], [.45, .15], [.38, .23], [.24, .29], [0, .305]].map(([x, y]) => new THREE.Vector2(x, y));
  const parts = [{ g: new THREE.LatheGeometry(prof, 22), c: [1, 1, 1] }];
  if (slotted) for (const a of [Math.PI / 4, -Math.PI / 4]) {
    const b = new THREE.BoxGeometry(.56, .08, .09); b.rotateY(a); b.translate(0, .278, 0);
    parts.push({ g: b, c: [.16, .16, .18] });
  }
  return merged(parts).rotateX(Math.PI / 2);
}
// Threaded shank (rings rather than a true helix: cheaper, and it reads the same while spinning).
function buildShank() {
  const pts = [[0, -1.05], [.06, -.97]];
  for (let y = -.9; y < -.05; y += .12) pts.push([.235, y], [.16, y + .06]);
  pts.push([.16, 0], [0, 0]);
  return new THREE.LatheGeometry(pts.map(([x, y]) => new THREE.Vector2(x, y)), 12).rotateX(Math.PI / 2);
}
function merged(parts) {
  const pos = [], nor = [], col = [];
  for (const { g, c } of parts) {
    const n = g.index ? g.toNonIndexed() : g;
    pos.push(...n.attributes.position.array); nor.push(...n.attributes.normal.array);
    for (let i = 0; i < n.attributes.position.count; i++) col.push(...c);
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  out.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return out;
}
function woodTexture(horizontal) {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 256, 0);
  grad.addColorStop(0, '#a8713f'); grad.addColorStop(.5, '#bd8754'); grad.addColorStop(1, '#a36c3c');
  g.fillStyle = grad; g.fillRect(0, 0, 256, 256);
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 60; i++) {
    const x = rnd() * 256, dark = rnd() < .6;
    g.strokeStyle = dark ? `rgba(70,35,12,${.06 + rnd() * .14})` : `rgba(255,225,180,${.05 + rnd() * .1})`;
    g.lineWidth = .6 + rnd() * 2.4;
    g.beginPath();
    for (let y = -8; y <= 264; y += 12) g.lineTo(x + Math.sin(y * .025 + i) * 3 + Math.sin(y * .07 + i * 3) * 1.2, y);
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  if (horizontal) { t.center.set(.5, .5); t.rotation = Math.PI / 2; }
  return t;
}
function glyphTexture(ch) {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = 'rgba(0,0,0,.62)';
  g.font = '900 78px -apple-system, system-ui, sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(ch, 64, 70);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
})();
