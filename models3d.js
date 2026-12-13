// 3D renderer for model levels (core3d.js). Classic script: uses window.THREE and defines
// createModelBoard(). Draws the toy model, its chunks, plates and screws; turns taps into screw indices.
//
// Interface used by models.html:
//   setLevel(lv)  build the model for a level        render(S)  sync screws/plates to a state
//   lift(i) -> Promise<rect>  unscrew screw i, give its screen rect (the DOM flyer takes over)
//   hint(i)   turn the model to show screw i and pulse it      destroy()   free the GPU context
//   snapshot()  dev aid: draw now, return a PNG data URL
//
// Kept light for iPhone: each piece is one merged mesh of only its outside faces (plus one for its
// see-through blocks), all screws are two
// instanced draw calls, textures are drawn in code, no shadows, DPR capped at 2, and frames are
// only drawn while something moves (dragging, falling plates, unscrewing).
(function () {
  const THREE = window.THREE;
  const D2R = Math.PI / 180;
  const HEAD = 0.48;          // screw scale relative to a voxel (head ~0.44 across)
  const HEAD_R = 0.46 * HEAD;
  // Model colours by letter (core3d.js MODELS; uppercase chunks use the same letter).
  const BODY_COLORS = { w: '#d9a066', c: '#f3e7d3', r: '#d65a4a', y: '#ffd23f', o: '#ff8c1a', b: '#5b8def', g: '#4fbf7a',
    s: '#b7c0cc', a: '#f0b54a', e: '#f4f6fa', k: '#3b3f47', n: '#8a5a3b', q: '#b5523b', i: '#9fd8f0', t: '#3fb8af', v: '#8e6cc8', f: '#e0614f',
    l: '#9bd85a', p: '#f29bb8' };
  const PLATE_COLORS = ['#eef2f7', '#a8dcd1', '#f6c89f', '#c9b8e8', '#bfe3a6'];
  // Peek: holding a finger on a piece or plate makes it see-through (drawn last, no depth
  // writes) so you can see the screws hidden under it. It stays on while you turn or pinch the
  // model, and ends only when every finger is lifted (or the piece falls).
  const PEEK = 0.3;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const easeInOut = t => t < .5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
  const easeOut = t => 1 - (1 - t) ** 3;
  const easeOutBack = t => 1 + 2.4 * (t - 1) ** 3 + 1.4 * (t - 1) ** 2;

  window.createModelBoard = function (host, { colors, glyphs, glyphOn, onPick, onBadTap, onLost }) {
    const canvas = document.createElement('canvas');
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
    // Resolution: at most 2x, and drops to 1.5x for the rest of the session if frames run slow
    // while the model moves (see frame()).
    let pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(pixelRatio);
    host.innerHTML = '';
    host.appendChild(canvas);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 100);
    scene.add(camera);
    scene.add(new THREE.HemisphereLight(0xf2f6ff, 0x6b5a48, 1.7));
    const sun = new THREE.DirectionalLight(0xffffff, 2.2);
    sun.position.set(-4, 6, 8);          // a child of the camera: the light follows the view
    camera.add(sun);
    const group = new THREE.Group();     // the model; drag rotates this
    scene.add(group);

    // ---------- shared assets ----------
    const tile = tileTexture();
    // Lambert (no specular) is the cheapest lit material; the bevels and baked corner shade
    // give the rounded look.
    const bodyMat = new THREE.MeshLambertMaterial({ map: tile, vertexColors: true });
    const headPlain = buildHead(false), headSlotted = buildHead(true), shankGeo = buildShank();
    const headMat = new THREE.MeshPhongMaterial({ color: 0xffffff, vertexColors: true, shininess: 80, specular: 0x666666 });
    const shankMat = new THREE.MeshPhongMaterial({ color: 0xbfc6d0, shininess: 90, specular: 0x888888 });
    const MAX = 64;
    const heads = new THREE.InstancedMesh(headSlotted, headMat, MAX), shanks = new THREE.InstancedMesh(shankGeo, shankMat, MAX);
    heads.frustumCulled = shanks.frustumCulled = false;
    for (let i = 0; i < MAX; i++) heads.setColorAt(i, new THREE.Color(1, 1, 1));
    group.add(heads, shanks);
    const holeGeo = new THREE.CircleGeometry(0.15, 14), holeMat = new THREE.MeshBasicMaterial({ color: 0x2a2018 });
    const glyphMats = glyphs.map(g => new THREE.MeshBasicMaterial({ map: glyphTexture(g), transparent: true, depthWrite: false }));
    const glyphGeo = new THREE.PlaneGeometry(0.62, 0.62);
    const decals = [];

    // ---------- level ----------
    let lv = null, body = null, bodyHoles = null, plates = [], screws = [], radius = 3, zoom = 1;
    let partDown = [], wasBlocked = [], wasFlat = [], peeking = -1;
    const view = { yaw: 35, pitch: 28 };
    let pop = 1, spin = 0, intro = null;   // level-start pop-in
    const vel = { yaw: 0, pitch: 0 };

    function setLevel(level) {
      lv = level;
      if (body) { group.remove(body); body.geometry.dispose(); }
      if (bodyHoles) { group.remove(bodyHoles); bodyHoles.dispose(); }
      plates.forEach(p => { p.mesh.parent?.remove(p.mesh); p.mesh.geometry.dispose(); p.mesh.material.dispose(); });
      body = new THREE.Mesh(buildBody(lv.model), bodyMat);
      group.add(body);
      // holes in the body where body screws sit (visible once a screw is out)
      const l0 = lv.screws.filter(s => s.part === -1);
      bodyHoles = new THREE.InstancedMesh(holeGeo, holeMat, Math.max(1, l0.length));
      bodyHoles.count = l0.length;
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), Z = new THREE.Vector3(0, 0, 1);
      l0.forEach((s, k) => {
        q.setFromUnitVectors(Z, new THREE.Vector3(...s.n));
        bodyHoles.setMatrixAt(k, m4.compose(new THREE.Vector3(...s.pos).addScaledVector(new THREE.Vector3(...s.n), .004), q, new THREE.Vector3(1, 1, 1)));
      });
      group.add(bodyHoles);
      peeking = -1;
      // pieces and plates: one mesh each (they fall separately), with holes where their screws go in
      plates = lv.parts.map((p, i) => {
        const chunk = p.kind === 'chunk';
        // solid (opaque) normally: cheaper to draw. seeThrough() switches blending on only while a
        // piece is faded (peek) or falling.
        const mat = chunk ? new THREE.MeshLambertMaterial({ map: tile, vertexColors: true })
          : new THREE.MeshLambertMaterial({ map: tile, color: PLATE_COLORS[i % PLATE_COLORS.length] });
        const mesh = new THREE.Mesh(chunk ? buildChunk(lv.model, p.chunk) : plateMesh(p.size), mat);
        mesh.position.set(...p.center);
        // which way it falls away: off the face for a plate, out from the middle for a chunk
        const out = chunk ? new THREE.Vector3(...p.center).setY(p.center[1] * .3) : new THREE.Vector3(...p.n);
        if (out.lengthSq() < .01) out.set(0, 1, 0);
        out.normalize();
        p.screws.forEach(si => {
          const s = lv.screws[si], h = new THREE.Mesh(holeGeo, holeMat);
          const n = new THREE.Vector3(...s.n);
          h.position.set(...s.pos).sub(mesh.position).addScaledVector(n, .003);
          h.quaternion.setFromUnitVectors(Z, n);
          mesh.add(h);
        });
        group.add(mesh);
        return { mesh, home: mesh.position.clone(), fall: null, out, chunk };
      });
      screws = lv.screws.map(s => ({ base: new THREE.Vector3(...s.pos), n: new THREE.Vector3(...s.n),
        q0: new THREE.Quaternion().setFromUnitVectors(Z, new THREE.Vector3(...s.n)), out: 0, rot: (s.cell * 1.7) % 6.28, flat: 1, glow: 0, shown: 1, col: new THREE.Color(colors[s.c]), c: s.c }));
      partDown = lv.parts.map(() => false);
      wasBlocked = lv.screws.map(() => null);
      wasFlat = lv.screws.map(() => false);
      radius = lv.model.radius;
      view.yaw = 35; view.pitch = 28; zoom = 1;
      if (intro) stopAnim(intro);
      intro = animate(520, e => { const k = easeOutBack(e); pop = .55 + .45 * k; spin = -50 * (1 - easeOut(e)); }, () => { intro = null; pop = 1; spin = 0; });
      fit(); kick();
    }

    // ---------- sync with a state ----------
    function render(S) {
      if (!lv) return;
      lv.parts.forEach((p, i) => {
        const down = p.screws.every(j => S.gone[j]);
        if (down && !partDown[i]) dropPlate(i);
        if (!down && partDown[i]) restorePlate(i);
        partDown[i] = down;
      });
      lv.screws.forEach((s, i) => {
        const sc = screws[i];
        sc.shown = S.gone[i] ? 0 : 1;
        if (!S.gone[i]) { sc.out = 0; sc.glow = 0; }
        const held = s.blockers.filter(p => !lv.parts[p].screws.every(j => S.gone[j]));
        const blocked = held.length > 0, flat = held.some(p => lv.parts[p].kind === 'plate');
        if (wasBlocked[i] === true && !blocked && !S.gone[i]) {
          // revealed: pop up (out of the plate's shadow, if it was under one)
          const f0 = wasFlat[i] ? .3 : 1;
          animate(260, e => { sc.flat = f0 + (1 - f0) * easeOutBack(e); sc.out = .25 * (1 - e); });
        } else sc.flat = flat ? .3 : 1;   // squashed under a plate so it doesn't poke through
        wasBlocked[i] = blocked; wasFlat[i] = flat;
      });
      kick();
    }

    function dropPlate(i) {
      const pl = plates[i], m = pl.mesh;
      if (i === peeking) peeking = -1;
      if (pl.peekAnim) { stopAnim(pl.peekAnim); pl.peekAnim = null; }
      seeThrough(m, true);   // it fades as it falls
      scene.attach(m);   // keep its world position, then fall in world space
      const nW = pl.out.clone().applyQuaternion(group.quaternion);
      // a short wobble as it comes loose, then it drops
      const wAxis = new THREE.Vector3(0, 1, 0).cross(nW); if (wAxis.lengthSq() < .01) wAxis.set(1, 0, 0); wAxis.normalize();
      const wp0 = m.position.clone(), wq0 = m.quaternion.clone(), wq = new THREE.Quaternion();
      pl.fall = animate(170, e => {
        m.quaternion.copy(wq0).premultiply(wq.setFromAxisAngle(wAxis, Math.sin(e * Math.PI * 3) * .09 * (1 - e)));
        m.position.copy(wp0).addScaledVector(nW, .08 * Math.sin(e * Math.PI));
      }, () => { m.quaternion.copy(wq0); m.position.copy(wp0); fall(); });
      function fall() {
      const v = nW.multiplyScalar(pl.chunk ? 2.2 : 3).add(new THREE.Vector3(0, pl.chunk ? 1.8 : 2.5, 0));
      const axis = new THREE.Vector3(Math.random() - .5, Math.random() - .5, Math.random() - .5).normalize();
      const p0 = m.position.clone(), q0 = m.quaternion.clone(), spin = new THREE.Quaternion();
      pl.fall = animate(900, e => {
        const t = e * .9;
        m.position.set(p0.x + v.x * t, p0.y + v.y * t - 9 * t * t, p0.z + v.z * t);
        m.quaternion.copy(q0).premultiply(spin.setFromAxisAngle(axis, e * (pl.chunk ? 2.5 : 5)));
        fade(pl, e < .6 ? 1 : 1 - (e - .6) / .4);
      }, () => { m.visible = false; pl.fall = null; });
      }
    }
    function restorePlate(i) {
      const pl = plates[i], m = pl.mesh;
      if (pl.fall) { stopAnim(pl.fall); pl.fall = null; }
      if (pl.peekAnim) { stopAnim(pl.peekAnim); pl.peekAnim = null; }
      m.material.depthWrite = true; m.renderOrder = 0; seeThrough(m, false);
      group.add(m);
      m.position.copy(pl.home); m.quaternion.identity(); fade(pl, 1); m.visible = true;
    }
    function fade(pl, f) { pl.mesh.material.opacity = f; }
    function seeThrough(m, on) { if (m.material.transparent !== on) { m.material.transparent = on; m.material.needsUpdate = true; } }
    // see through part k while a finger is on it (-1: nothing)
    function stopAnim(a) { const j = anims.indexOf(a); if (j >= 0) anims.splice(j, 1); }
    function peek(k) {
      if (k === peeking) return;
      const set = (i, on) => {   // a quick fade, so it never blinks
        const pl = plates[i], m = pl.mesh, o0 = m.material.opacity, o1 = on ? PEEK : 1;
        if (pl.peekAnim) stopAnim(pl.peekAnim);
        if (on) { seeThrough(m, true); m.material.depthWrite = false; m.renderOrder = 2; }
        pl.peekAnim = animate(on ? 110 : 160, e => { m.material.opacity = o0 + (o1 - o0) * easeOut(e); }, () => {
          pl.peekAnim = null;
          if (!on) { m.material.depthWrite = true; m.renderOrder = 0; seeThrough(m, false); }
        });
      };
      if (peeking >= 0 && !partDown[peeking]) set(peeking, false);
      peeking = k >= 0 && !partDown[k] ? k : -1;
      if (peeking >= 0) set(peeking, true);
      kick();
    }

    // ---------- camera & frame loop ----------
    function fit() {
      const vHalf = camera.fov * D2R / 2, hHalf = Math.atan(Math.tan(vHalf) * camera.aspect);
      camera.position.set(0, 0, radius / Math.sin(Math.min(vHalf, hHalf)) * 1.0 / zoom);
      camera.lookAt(0, 0, 0);
      camera.far = camera.position.z + radius * 4;
      camera.updateProjectionMatrix();
    }
    let raf = 0, anims = [];
    const kick = () => { if (!raf) raf = requestAnimationFrame(frame); };
    function animate(dur, fn, done) { const a = { dur, fn, done, t0: null }; anims.push(a); kick(); return a; }
    let lastT = 0, slow = 0, fast = 0;
    function frame(now) {
      raf = 0;
      // A phone that can't keep up while things move draws at 1.5x from then on (much less work,
      // hardly visible). Needs ~1.5 s of mostly slow frames (>24 ms, under ~40 fps) to switch.
      const dt = now - lastT; lastT = now;
      if (dt > 0 && dt < 100 && pixelRatio > 1.5) {
        if (dt > 24) slow++; else fast++;
        if (slow + fast >= 60) {
          if (slow > 40) { pixelRatio = 1.5; renderer.setPixelRatio(pixelRatio); resize(); }
          slow = fast = 0;
        }
      }
      for (const a of anims.slice()) {
        if (a.t0 === null) a.t0 = now;
        const e = Math.min(1, (now - a.t0) / a.dur);
        a.fn(e);
        if (e >= 1) { const k = anims.indexOf(a); if (k >= 0) anims.splice(k, 1); a.done && a.done(); }
      }
      let moving = anims.length > 0;
      if (!dragging && (Math.abs(vel.yaw) > .02 || Math.abs(vel.pitch) > .02)) {   // a little momentum after a flick
        view.yaw += vel.yaw; view.pitch = clamp(view.pitch + vel.pitch, -85, 85);
        vel.yaw *= .92; vel.pitch *= .9; moving = true;
      }
      draw();
      if (moving) kick();
    }
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), qs = new THREE.Quaternion(), v3 = new THREE.Vector3(), sc3 = new THREE.Vector3();
    const Z = new THREE.Vector3(0, 0, 1), white = new THREE.Color(1, 1, 1), tmpC = new THREE.Color();
    const decalOff = new THREE.Matrix4().makeTranslation(0, 0, .33);
    function screwMatrix(s, out) {
      q.copy(s.q0).multiply(qs.setFromAxisAngle(Z, s.rot));
      v3.copy(s.base).addScaledVector(s.n, s.out);
      sc3.set(HEAD * s.shown, HEAD * s.shown, HEAD * s.shown * s.flat);
      return out.compose(v3, q, sc3);
    }
    function draw() {
      group.rotation.set(view.pitch * D2R, (view.yaw + spin) * D2R, 0, 'XYZ');
      group.scale.setScalar(pop);
      group.updateMatrixWorld();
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
          if (!d) { d = decals[i] = new THREE.Mesh(glyphGeo, glyphMats[0]); d.matrixAutoUpdate = false; group.add(d); }
          d.material = glyphMats[s.c]; d.matrix.multiplyMatrices(m4, decalOff); d.visible = s.shown > 0 && s.flat > .9;
        }
      });
      for (let i = useGlyphs ? screws.length : 0; i < decals.length; i++) decals[i].visible = false;
      heads.instanceMatrix.needsUpdate = shanks.instanceMatrix.needsUpdate = true;
      heads.instanceColor.needsUpdate = true;
      renderer.render(scene, camera);
    }

    // ---------- screen-space helpers ----------
    function worldOf(i, lift = .1) { return screws[i].base.clone().addScaledVector(screws[i].n, screws[i].out + lift).applyMatrix4(group.matrixWorld); }
    function toPx(w) { const r = canvas.getBoundingClientRect(), n = w.clone().project(camera); return { x: r.left + (n.x + 1) / 2 * r.width, y: r.top + (1 - n.y) / 2 * r.height }; }
    function facing(i) { const nW = screws[i].n.clone().applyQuaternion(group.quaternion); return nW.dot(camera.position.clone().sub(worldOf(i)).normalize()); }
    const ray = new THREE.Raycaster();
    function occluders() { return [body, ...plates.filter((p, k) => !partDown[k]).map(p => p.mesh)]; }
    function visible(i) {
      const p = worldOf(i, .12), d = camera.position.distanceTo(p);
      ray.set(camera.position, p.clone().sub(camera.position).normalize()); ray.far = d;
      const hit = ray.intersectObjects(occluders(), false)[0];
      return !hit || hit.distance > d - .06;
    }

    // ---------- public: lift / hint ----------
    function lift(i) {
      return new Promise(resolve => {
        const s = screws[i], r0 = s.rot;
        animate(190, e => { const k = easeInOut(e); s.out = 1.1 * k; s.rot = r0 + Math.PI * 3 * k; }, () => {
          draw();
          const a = toPx(worldOf(i, .15)), right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0).multiplyScalar(HEAD_R);
          const b = toPx(worldOf(i, .15).add(right)), rad = Math.max(8, Math.hypot(b.x - a.x, b.y - a.y));
          s.shown = 0; kick();
          resolve({ left: a.x - rad, top: a.y - rad, width: rad * 2, height: rad * 2 });
        });
      });
    }
    function hint(i) {
      const s = screws[i];
      // turn the model so the screw faces us, if it doesn't already
      if (facing(i) < .45 || !visible(i)) {
        const n = s.n;
        const y0 = view.pitch, x0 = view.yaw;
        let ty = x0, tp = 22;
        if (Math.abs(n.y) > .9) { tp = n.y > 0 ? 60 : -60; }
        else { ty = Math.atan2(-n.x, n.z) / D2R + (Math.random() < .5 ? -25 : 25); }
        let dy = ((ty - x0) % 360 + 540) % 360 - 180;
        animate(600, e => { const k = easeInOut(e); view.yaw = x0 + dy * k; view.pitch = y0 + (tp - y0) * k; });
      }
      animate(2600, e => { const b = Math.abs(Math.sin(e * Math.PI * 3)); s.out = .35 * b; s.glow = b; }, () => { s.out = 0; s.glow = 0; });
    }

    // ---------- input: tap a screw; drag to rotate (with momentum); pinch to zoom ----------
    const pts = new Map();
    let dragging = false, downAt = null, last = null, pinch0 = 0, zoom0 = 1, holdTimer = 0, heldPeek = false;
    const HOLD_MS = 260;
    function pickAt(x, y) {
      const cands = [];
      for (let i = 0; i < screws.length; i++) {
        if (!screws[i].shown || !M3.available(lv, state(), i)) continue;
        if (facing(i) < .12) continue;
        const p = toPx(worldOf(i)), d = Math.hypot(p.x - x, p.y - y);
        if (d < 34) cands.push([d, i]);
      }
      cands.sort((a, b) => a[0] - b[0]);
      for (const [, i] of cands) if (visible(i)) return i;
      return null;
    }
    let curState = null; const state = () => curState;
    // the piece or plate under a screen point, or -1
    function partAt(x, y) {
      const r = canvas.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2((x - r.left) / r.width * 2 - 1, -((y - r.top) / r.height * 2 - 1)), camera);
      ray.far = Infinity;
      const hit = ray.intersectObjects(occluders(), false)[0];
      return hit ? plates.findIndex(p => p.mesh === hit.object) : -1;
    }
    function badTapAt(x, y) {
      const k = partAt(x, y);
      if (k >= 0) {   // a plate: wiggle it, it's still held down
        const m = plates[k].mesh, home = plates[k].home.clone(), n = plates[k].out;
        animate(300, e => { m.position.copy(home).addScaledVector(n, Math.sin(e * Math.PI * 3) * .06 * (1 - e)); }, () => m.position.copy(home));
        onBadTap && onBadTap('plate');
      }
    }
    const onDown = e => {
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
      if (pts.size === 1) {
        downAt = { x: e.clientX, y: e.clientY, t: performance.now() }; last = { x: e.clientX, y: e.clientY }; dragging = false; vel.yaw = vel.pitch = 0;
        // a finger on a piece lets you see through it: at once if it isn't on a screw you could
        // take, otherwise after a short hold (and then letting go doesn't take the screw)
        heldPeek = false; clearTimeout(holdTimer);
        if (lv) {
          if (pickAt(e.clientX, e.clientY) === null) peek(partAt(e.clientX, e.clientY));
          else {
            const x = e.clientX, y = e.clientY;
            holdTimer = setTimeout(() => {
              if (!downAt || dragging || pts.size !== 1) return;
              const k = partAt(x, y);
              if (k >= 0) { heldPeek = true; peek(k); }
            }, HOLD_MS);
          }
        }
      }
      if (pts.size === 2) { clearTimeout(holdTimer); const [a, b] = [...pts.values()]; pinch0 = Math.hypot(a.x - b.x, a.y - b.y); zoom0 = zoom; dragging = true; }
    };
    const onMove = e => {
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size >= 2) {
        const [a, b] = [...pts.values()];
        zoom = clamp(zoom0 * Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, pinch0), .7, 2); fit(); kick();
        return;
      }
      if (!downAt) return;
      if (!dragging && Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 9) { dragging = true; clearTimeout(holdTimer); }
      if (dragging) {
        const dx = e.clientX - last.x, dy = e.clientY - last.y;
        vel.yaw = dx * .55; vel.pitch = dy * .45;
        view.yaw += vel.yaw; view.pitch = clamp(view.pitch + vel.pitch, -85, 85);
        kick();
      }
      last = { x: e.clientX, y: e.clientY };
    };
    const onUp = e => {
      if (!pts.has(e.pointerId)) return;
      pts.delete(e.pointerId);
      if (pts.size) return;
      peek(-1); clearTimeout(holdTimer);
      const wasDrag = dragging; dragging = false;
      if (wasDrag || heldPeek) { heldPeek = false; kick(); downAt = null; return; }   // a look, not a tap
      vel.yaw = vel.pitch = 0;
      if (downAt && lv) {
        const i = pickAt(e.clientX, e.clientY);
        if (i !== null) onPick(i); else badTapAt(e.clientX, e.clientY);
      }
      downAt = null;
    };
    const onCancel = e => { pts.delete(e.pointerId); if (!pts.size) { dragging = false; downAt = null; heldPeek = false; clearTimeout(holdTimer); peek(-1); kick(); } };
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onCancel);
    const onContextLost = e => { e.preventDefault(); onLost && onLost(); };
    canvas.addEventListener('webglcontextlost', onContextLost);

    function resize() {
      const w = host.clientWidth, h = host.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      camera.aspect = w / h; fit(); kick();
    }
    const ro = new ResizeObserver(resize);
    ro.observe(host);

    function destroy() {
      cancelAnimationFrame(raf); raf = 0; anims = []; clearTimeout(holdTimer);
      ro.disconnect();
      canvas.removeEventListener('webglcontextlost', onContextLost);
      scene.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material && o.material !== bodyMat) o.material.dispose(); });
      tile.dispose(); bodyMat.dispose(); glyphMats.forEach(m => { m.map.dispose(); m.dispose(); });
      renderer.dispose(); renderer.forceContextLoss();
      canvas.remove();
    }
    function snapshot() { draw(); return canvas.toDataURL('image/png'); }

    return {
      setLevel, lift, hint, destroy, snapshot, peek,
      peeking: () => peeking,   // for tests
      render(S) { curState = S; render(S); },
      // for tests/automation: screen position of screw i, and whether it's tappable from here
      screenPos(i) { draw(); return Object.assign(toPx(worldOf(i)), { tappable: facing(i) >= .12 && visible(i) }); },
    };
  };

  // ---------- procedural assets ----------
  // The fixed body: voxels in no piece (none since the whole toy comes apart; kept as a fallback).
  const buildBody = model => voxelMesh(model.voxels.filter(v => v.owner < 0), [0, 0, 0], 1);
  // A piece: closed solids, centred on the piece's middle and shrunk a touch so the seams
  // between pieces show.
  function buildChunk(model, k) {
    const ch = model.chunks[k];
    return voxelMesh(ch.voxels.map(j => model.voxels[j]), ch.center, .965);
  }
  // Voxels to one mesh: rounded cubes, and wedges (v.slope = the direction index it slopes down
  // toward). A face is left out only where a neighbour in the same mesh covers it with a full square.
  // Cubes are bevelled where they meet the outside: each outer edge gets a slanted strip whose normals
  // run from one face's to the other's (so it shades like a rounded edge), and each outer corner a
  // small triangle. Inside corners get a little baked shade (ambient occlusion) in the vertex colours.
  const DIRS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  const isFull = (v, d) => !(v.slope >= 0) || d === 3 || d === (v.slope ^ 1);
  const BEVEL = 0.13;                       // of a voxel
  const AO = [0.6, 0.75, 0.88, 1];          // vertex shade by how many neighbours crowd a corner
  function meshBuilder() {
    const pos = [], nor = [], uv = [], col = [], idx = [];
    // one flat polygon (corners are absolute positions before shrink), wound to face outward along n;
    // ns: optional per-corner normals, shade: per-corner colour multipliers, uvs: per-corner uv
    function poly(corners, n, rgb, { ns, shade, uvs } = {}) {
      const e1 = corners[1].map((x, k) => x - corners[0][k]), e2 = corners[2].map((x, k) => x - corners[0][k]);
      const cr = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
      let order = corners.map((_, i) => i);
      if (cr[0] * n[0] + cr[1] * n[1] + cr[2] * n[2] < 0) order.reverse();
      // split a shaded quad along the brighter diagonal so the shading doesn't streak
      if (shade && order.length === 4 && shade[order[0]] + shade[order[2]] < shade[order[1]] + shade[order[3]]) order = [1, 2, 3, 0].map(i => order[i]);
      const base = pos.length / 3;
      for (const i of order) {
        pos.push(...corners[i]); nor.push(...(ns ? ns[i] : n)); uv.push(...(uvs ? uvs[i] : [.5, .5]));
        const k = shade ? shade[i] : 1; col.push(rgb.r * k, rgb.g * k, rgb.b * k);
      }
      for (let t = 1; t + 1 < order.length; t++) idx.push(base, base + t, base + t + 1);
    }
    function geometry() {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      g.setIndex(idx);
      return g;
    }
    return { poly, geometry };
  }
  // A cuboid at `at` with half-extents H. has(off): is there a neighbour in direction off (an [x,y,z]
  // of -1/0/1)? Faces toward a neighbour are skipped by the caller's rule (skip(d)); edges and corners
  // are bevelled by B only where there's nothing beside them. map(q): position for local point q.
  function roundedCuboid(mb, H, B, has, skip, rgb, map, ao) {
    const unit = (a, s) => { const o = [0, 0, 0]; o[a] = s; return o; };
    const open = (a, s) => !has(unit(a, s));             // nothing beside this side
    const P = q => map(q);
    const uvOf = (q, u, w) => [q[u] / (2 * H[u]) + .5, q[w] / (2 * H[w]) + .5];
    // faces (inset where the edge beside them is bevelled)
    DIRS.forEach((n, d) => {
      if (skip(d)) return;
      const a = n.findIndex(x => x), sa = n[a], u = (a + 1) % 3, w = (a + 2) % 3;
      const cs = [], sh = [], uvs = [];
      for (const [su, sw] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const q = [0, 0, 0];
        q[a] = sa * H[a];
        q[u] = su * (H[u] - (open(a, sa) && open(u, su) ? B : 0));
        q[w] = sw * (H[w] - (open(a, sa) && open(w, sw) ? B : 0));
        cs.push(P(q)); uvs.push(uvOf(q, u, w));
        if (ao) {   // neighbours in the layer in front of this face crowd its corner
          const f = (ou, ow) => { const o = [0, 0, 0]; o[a] = sa; o[u] = ou; o[w] = ow; return has(o) ? 1 : 0; };
          const s1 = f(su, 0), s2 = f(0, sw), c = f(su, sw);
          sh.push(AO[s1 && s2 ? 0 : 3 - (s1 + s2 + c)]);
        }
      }
      mb.poly(cs, n, rgb, { shade: ao ? sh : null, uvs });
    });
    // edge strips (and end caps where a neighbour along the edge isn't bevelled the same way)
    for (let a = 0; a < 3; a++) for (let b = a + 1; b < 3; b++) for (const sa of [-1, 1]) for (const sb of [-1, 1]) {
      if (!open(a, sa) || !open(b, sb)) continue;
      const t = 3 - a - b, na = unit(a, sa), nb = unit(b, sb);
      const pt = (ka, kb, tv) => { const q = [0, 0, 0]; q[a] = sa * (H[a] - ka); q[b] = sb * (H[b] - kb); q[t] = tv; return q; };
      const end = st => st * (H[t] - (open(t, st) ? B : 0));
      const t0 = end(-1), t1 = end(1);
      const mid = [na[0] + nb[0], na[1] + nb[1], na[2] + nb[2]];
      mb.poly([P(pt(0, B, t0)), P(pt(0, B, t1)), P(pt(B, 0, t1)), P(pt(B, 0, t0))], mid, rgb, { ns: [na, na, nb, nb] });
      for (const st of [-1, 1]) {
        if (open(t, st)) continue;
        const o = unit(t, st), oa = [...o], ob = [...o]; oa[a] = sa; ob[b] = sb;
        if (has(oa) || has(ob) || !has(o) || has.wedge && has.wedge(o)) {   // the neighbour doesn't continue this bevel
          const tv = st * H[t];
          mb.poly([P(pt(0, B, tv)), P(pt(B, 0, tv)), P(pt(0, 0, tv))], unit(t, st), rgb);
        }
      }
    }
    // corner triangles
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
      if (!open(0, sx) || !open(1, sy) || !open(2, sz)) continue;
      const S = [sx, sy, sz], c = k => { const q = S.map((s, i) => s * (H[i] - (i === k ? 0 : B))); return q; };
      mb.poly([P(c(0)), P(c(1)), P(c(2))], S, rgb, { ns: [unit(0, sx), unit(1, sy), unit(2, sz)] });
    }
  }
  function voxelMesh(voxels, center, shrink) {
    const mb = meshBuilder();
    const c = new THREE.Color();
    const key = p => p.join(',');
    const at = new Map(voxels.map(v => [key(v.p), v]));
    const nb = (v, o) => at.get(key(v.p.map((x, k) => x + o[k])));
    const hidden = (v, d) => { const w = nb(v, DIRS[d]); return !!w && isFull(w, d ^ 1); };
    const square = d => {   // the four corners of cube face d
      const n = DIRS[d], a = n.findIndex(x => x), u = (a + 1) % 3, w = (a + 2) % 3, out = [];
      for (const [su, sw] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { const q = [0, 0, 0]; q[a] = n[a] * .5; q[u] = su * .5; q[w] = sw * .5; out.push(q); }
      return out;
    };
    const H = [.5, .5, .5];
    for (const v of voxels) {
      c.set(BODY_COLORS[v.ch] || '#cccccc');
      const map = q => q.map((x, k) => (v.p[k] + x - center[k]) * shrink);
      if (!(v.slope >= 0)) {
        const has = o => !!nb(v, o);
        has.wedge = o => { const w = nb(v, o); return !!w && w.slope >= 0; };
        roundedCuboid(mb, H, BEVEL, has, d => hidden(v, d), c, map, true);
        continue;
      }
      // wedge: full bottom and back, a slope from the back top edge to the front bottom edge,
      // and two triangle sides
      const poly = (cs, n) => mb.poly(cs.map(map), n, c, { uvs: cs.map(q => { const a = [0, 1, 2].sort((p, r) => Math.abs(n[p]) - Math.abs(n[r])); return [q[a[0]] + .5, q[a[1]] + .5]; }) });
      const s = DIRS[v.slope], sa = s[0] ? 0 : 2, ta = 2 - sa;   // slope axis, side axis
      const P = (sv, y, tv) => { const q = [0, 0, 0]; q[sa] = sv * .5 * (s[sa] || 1); q[1] = y * .5; q[ta] = tv * .5; return q; };
      if (!hidden(v, 3)) poly(square(3), DIRS[3]);
      if (!hidden(v, v.slope ^ 1)) poly(square(v.slope ^ 1), DIRS[v.slope ^ 1]);
      const k = Math.SQRT1_2, sn = [s[0] * k, k, s[2] * k];
      poly([P(-1, 1, -1), P(-1, 1, 1), P(1, -1, 1), P(1, -1, -1)], sn);
      for (const tv of [-1, 1]) {
        const d = DIRS.findIndex(n => n[ta] === tv && !n[1] && !n[sa]);
        if (!nb(v, DIRS[d])) poly([P(-1, -1, tv), P(1, -1, tv), P(-1, 1, tv)], DIRS[d]);
      }
    }
    return mb.geometry();
  }
  // A plate: one rounded slab (no neighbours), centred on 0.
  function plateMesh(size) {
    const mb = meshBuilder(), H = size.map(x => x / 2), B = Math.min(.12, Math.min(...H) * .8);
    roundedCuboid(mb, H, B, () => false, () => false, new THREE.Color(1, 1, 1), q => q, false);
    return mb.geometry();
  }
  function buildHead(slotted) {
    const prof = [[0, 0], [.46, 0], [.475, .06], [.45, .15], [.38, .23], [.24, .29], [0, .305]].map(([x, y]) => new THREE.Vector2(x, y));
    const parts = [{ g: new THREE.LatheGeometry(prof, 20), c: [1, 1, 1] }];
    if (slotted) for (const a of [Math.PI / 4, -Math.PI / 4]) {
      const b = new THREE.BoxGeometry(.56, .08, .09); b.rotateY(a); b.translate(0, .278, 0);
      parts.push({ g: b, c: [.16, .16, .18] });
    }
    return merged(parts).rotateX(Math.PI / 2);
  }
  function buildShank() {
    const pts = [[0, -1.05], [.06, -.97]];
    for (let y = -.9; y < -.05; y += .12) pts.push([.235, y], [.16, y + .06]);
    pts.push([.16, 0], [0, 0]);
    return new THREE.LatheGeometry(pts.map(([x, y]) => new THREE.Vector2(x, y)), 10).rotateX(Math.PI / 2);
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
  // A soft "toy block" face: light centre, darker bevelled rim. Tinted by vertex/material colour.
  function tileTexture() {
    const S = 128, cv = document.createElement('canvas'); cv.width = cv.height = S;
    const g = cv.getContext('2d');
    g.fillStyle = '#b2b2b2'; g.fillRect(0, 0, S, S);
    const rr = (x, y, w, h, r) => { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); };
    g.fillStyle = '#e0e0e0'; rr(3, 3, S - 6, S - 6, 16); g.fill();
    const grad = g.createLinearGradient(0, 0, S, S);
    grad.addColorStop(0, '#ffffff'); grad.addColorStop(1, '#ececec');
    g.fillStyle = grad; rr(8, 8, S - 16, S - 16, 12); g.fill();
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 2;
    return t;
  }
  function glyphTexture(ch) {
    const cv = document.createElement('canvas'); cv.width = cv.height = 128;
    const g = cv.getContext('2d');
    g.fillStyle = 'rgba(0,0,0,.62)'; g.font = '900 78px -apple-system, system-ui, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(ch, 64, 70);
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t;
  }
})();
