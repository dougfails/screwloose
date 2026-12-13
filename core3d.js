// ===================== CORE3D =====================
// Pure rules, generator and solver for 3D "model" levels. No DOM, no THREE: tests/core3d.test.mjs
// evaluates this file in Node. Classic script: defines the global M3.
//
// A level is a voxel model: the body (never moves), chunks (solid pieces screwed onto it, which
// fall off whole) and thin plates lying on its faces. Screws sit on a face cell at a layer:
// layer 0 is straight into the body or a chunk, layer L holds the plate at layer L. A plate
// covering a cell blocks every lower screw there; a chunk blocks every screw on the faces it
// rests on. A part falls when all of its own screws are out. Taken-out screws use the same box/tray rules as the pin game.
const M3 = (() => {
  const BOX_SIZE = 3, ACTIVE_BOXES = 2, BASE_TRAY = 5, NUM_COLORS = 9;
  const T = 0.13;   // plate thickness (world units; a voxel is 1)

  function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  function shuffle(arr, rng) { for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; }
  const pick = (arr, rng) => arr[Math.floor(rng() * arr.length)];

  // ---------- models: original blocky toys ----------
  // Layers go bottom (y=0) up; rows go back (z=0) to front; characters go left to right.
  // lowercase = the body (never moves). UPPERCASE = a chunk: a solid piece screwed onto the body
  // that falls off whole. Touching voxels with the same uppercase letter are one chunk.
  // Where chunks touch, the higher one (by lowest y, then size) rests on the lower one.
  // Colours: see BODY_COLORS in models3d.js (same letters, either case).
  const MODELS = [
    { name: 'Crate', layers: [['www', 'www', 'www'], ['www', 'www', 'www'], ['www', 'www', 'www']] },
    { name: 'Cottage', layers: [
      ['ccccc', 'ccccc', 'ccccc', 'ccccc', '..N..'],
      ['ccccc', 'ccccc', 'ccccc', 'ccccc', '..N..'],
      ['RRRRR', 'RRRRR', 'RRRRR', 'RRRRR', '.....'],
      ['...Q.', 'RRRRR', 'RRRRR', '.....', '.....'],
      ['...Q.', '.....', '.....', '.....', '.....']] },
    { name: 'Duck', layers: [
      ['.....', '.yyy.', '.yyy.', '.yyy.', '.....'],
      ['.....', 'EyyyE', 'EyyyE', 'EyyyE', '.....'],
      ['..A..', '.yyy.', '.yyy.', '.yyy.', '.....'],
      ['.....', '.....', '.yyy.', '.yyy.', '.OOO.'],
      ['.....', '.....', '.yyy.', '.yyy.', '.....']] },
    { name: 'Car', layers: [
      ['.rrrr.', 'KrrrrK', '.rrrr.', '.rrrr.', 'KrrrrK', '.rrrr.', '......'],
      ['.rrrr.', '.rrrr.', '.rrrr.', '.rrrr.', '.rrrr.', '.rrrr.', '.E..E.'],
      ['......', '.IIII.', '.IIII.', '.IIII.', '......', '......', '......']] },
    { name: 'Mushroom', layers: [
      ['ggggg', 'ggggg', 'ggggg', 'ggggg', 'ggggg'],
      ['.....', '.ccc.', '.ccc.', '.ccc.', '.....'],
      ['.....', '.ccc.', '.ccc.', '.ccc.', '.....'],
      ['RRRRR', 'RRRRR', 'RRRRR', 'RRRRR', 'RRRRR'],
      ['.....', '.RRR.', '.RRR.', '.RRR.', '.....']] },
    { name: 'Robot', layers: [
      ['.s..s.', '.s..s.'],
      ['.ssss.', '.ssss.'],
      ['AssssA', '.ssss.'],
      ['AssssA', '.ssss.'],
      ['..ss..', '..ss..'],
      ['.TTTT.', '.TTTT.'],
      ['....N.', '......']] },
    { name: 'Rocket', layers: [
      ['..F..', '.eee.', 'FeeeF', '.eee.', '..F..'],
      ['..F..', '.eee.', 'FeeeF', '.eee.', '..F..'],
      ['.....', '.eee.', '.eee.', '.eee.', '.....'],
      ['.....', '.eee.', '.eee.', '.eee.', '..I..'],
      ['.....', '.eee.', '.eee.', '.eee.', '.....'],
      ['.....', '.RRR.', '.RRR.', '.RRR.', '.....'],
      ['.....', '.....', '..R..', '.....', '.....']] },
    { name: 'Castle', layers: [
      ['sssss', 'sssss', 'sssss', 'sssss', 'sssss', '..N..'],
      ['sssss', 'sssss', 'sssss', 'sssss', 'sssss', '.....'],
      ['sssss', 'sssss', 'sssss', 'sssss', 'sssss', '.....'],
      ['Q...Q', '.sss.', '.sss.', '.sss.', 'Q...Q', '.....'],
      ['.....', '.VVV.', '.VVV.', '.VVV.', '.....', '.....'],
      ['.....', '.....', '..V..', '.....', '.....', '.....']] },
  ];
  const DIRS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  const AXES = [[1, 2], [1, 2], [0, 2], [0, 2], [0, 1], [0, 1]];   // the in-plane (u,v) axes per dir

  function buildModel(def) {
    const raw = [];
    def.layers.forEach((rows, y) => rows.forEach((row, z) => [...row].forEach((ch, x) => { if (ch !== '.') raw.push({ p: [x, y, z], ch }); })));
    const at = new Map(raw.map((v, i) => [v.p.join(','), i]));
    // chunks: connected components of the same uppercase letter
    const owner = raw.map(() => -1), chunks = [];
    raw.forEach((v, i) => {
      if (v.ch === v.ch.toLowerCase() || owner[i] >= 0) return;
      const k = chunks.length, list = [], stack = [i]; owner[i] = k;
      while (stack.length) {
        const j = stack.pop(); list.push(j);
        for (const n of DIRS) { const q = at.get(raw[j].p.map((c, a) => c + n[a]).join(',')); if (q !== undefined && owner[q] < 0 && raw[q].ch === v.ch) { owner[q] = k; stack.push(q); } }
      }
      chunks.push({ voxels: list, ch: v.ch.toLowerCase(), minY: Math.min(...list.map(j => raw[j].p[1])) });
    });
    // rank: who rests on whom. The body is lowest (-1); chunks by lowest y, then bigger first.
    const order = chunks.map((c, k) => k).sort((a, b) => chunks[a].minY - chunks[b].minY || chunks[b].voxels.length - chunks[a].voxels.length || a - b);
    order.forEach((k, r) => { chunks[k].rank = r; });
    const rankOf = o => o < 0 ? -1 : chunks[o].rank;
    const lo = [0, 1, 2].map(a => Math.min(...raw.map(v => v.p[a]))), hi = [0, 1, 2].map(a => Math.max(...raw.map(v => v.p[a])));
    const mid = lo.map((l, a) => (l + hi[a]) / 2);
    const cells = [], plane = new Map();   // plane key -> Map("u,v" -> cell id), body cells only
    raw.forEach((v, i) => DIRS.forEach((n, d) => {
      const q = at.get(v.p.map((c, a) => c + n[a]).join(','));
      const o = owner[i], qo = q === undefined ? undefined : owner[q];
      let coveredBy = [];
      if (q !== undefined) {
        if (qo === o || rankOf(qo) <= rankOf(o)) return;   // inside, or resting on something lower
        coveredBy = [qo];                                   // a higher chunk sits on this face
      }
      const a = n.findIndex(c => c), [ua, va] = AXES[d];
      const id = cells.length;
      const cell = { id, d, n, owner: o, coveredBy, key: d + ':' + v.p[a], u: v.p[ua], v: v.p[va], center: v.p.map((c, k) => c - mid[k] + n[k] * .5) };
      cells.push(cell);
      if (o < 0 && !coveredBy.length) { if (!plane.has(cell.key)) plane.set(cell.key, new Map()); plane.get(cell.key).set(cell.u + ',' + cell.v, id); }
    }));
    const voxels = raw.map((v, i) => ({ p: v.p.map((c, k) => c - mid[k]), ch: v.ch.toLowerCase(), owner: owner[i] }));
    chunks.forEach(c => { c.center = [0, 1, 2].map(a => c.voxels.reduce((s, j) => s + voxels[j].p[a], 0) / c.voxels.length); });
    const radius = Math.max(...voxels.map(v => Math.hypot(...v.p))) + 0.9;
    return { name: def.name, voxels, chunks, cells, plane, radius };
  }

  // ---------- state ----------
  // Level (static, never changes): { model, parts, screws:[{cell,layer,part,c,blockers,pos,n}], queue, witness }
  //   parts: chunks first {kind:'chunk',chunk,center,ch}, then plates {kind:'plate',cells,layer,center,size,n}
  // State: { gone:[0|1 per screw], boxes:[{c,n}|null], queue, qi, tray:[c], trayCap }
  function clone(s) { return { gone: s.gone.slice(), boxes: s.boxes.map(b => b ? { c: b.c, n: b.n } : null), queue: s.queue, qi: s.qi, tray: s.tray.slice(), trayCap: s.trayCap }; }
  function startState(lv) {
    const s = { gone: new Array(lv.screws.length).fill(0), boxes: [], queue: lv.queue, qi: 0, tray: [], trayCap: BASE_TRAY };
    for (let i = 0; i < ACTIVE_BOXES; i++) s.boxes.push(s.qi < lv.queue.length ? { c: lv.queue[s.qi++], n: 0 } : null);
    return s;
  }
  const fallen = (lv, s, p) => lv.parts[p].screws.every(i => s.gone[i]);
  const available = (lv, s, i) => !s.gone[i] && lv.screws[i].blockers.every(p => fallen(lv, s, p));
  function availableList(lv, s) { const out = []; for (let i = 0; i < lv.screws.length; i++) if (available(lv, s, i)) out.push(i); return out; }

  function target(lv, s, i) {
    if (!available(lv, s, i)) return null;
    const c = lv.screws[i].c;
    for (let b = 0; b < s.boxes.length; b++) { const x = s.boxes[b]; if (x && x.c === c && x.n < BOX_SIZE) return { kind: 'box', i: b, hole: x.n, c }; }
    if (s.tray.length < s.trayCap) return { kind: 'tray', i: s.tray.length, c };
    return null;
  }
  function place(lv, s, i) {
    const t = target(lv, s, i); if (!t) return null;
    const n = clone(s); n.gone[i] = 1;
    if (t.kind === 'box') n.boxes[t.i].n++; else n.tray.push(t.c);
    return n;
  }
  // Clear full boxes, bring in the next ones, pull matching tray screws in (can chain). Mutates s.
  function settle(s) {
    let changed = true;
    while (changed) {
      changed = false;
      for (let i = 0; i < s.boxes.length; i++) { const b = s.boxes[i]; if (b && b.n >= BOX_SIZE) { s.boxes[i] = s.qi < s.queue.length ? { c: s.queue[s.qi++], n: 0 } : null; changed = true; } }
      for (const b of s.boxes) { if (!b) continue; for (let j = 0; j < s.tray.length && b.n < BOX_SIZE;) { if (s.tray[j] === b.c) { s.tray.splice(j, 1); b.n++; changed = true; } else j++; } }
    }
    return s;
  }
  const step = (lv, s, i) => { const n = place(lv, s, i); return n ? settle(n) : null; };
  const won = s => s.gone.every(g => g) && !s.tray.length;
  function movesLeft(lv, s) { for (let i = 0; i < lv.screws.length; i++) if (target(lv, s, i)) return true; return false; }
  const stateKey = s => s.gone.join('') + '/' + s.qi + '/' + s.boxes.map(b => b ? b.c + '' + b.n : '-').join(',') + '/' + s.tray.slice().sort().join('') + '/' + s.trayCap;
  function nextNeed(s, c) { for (let i = s.qi; i < s.queue.length; i++) if (s.queue[i] === c) return i - s.qi; return 99; }
  // Parts that would fall if screw i came out now (used to rank moves: freeing things helps).
  function frees(lv, s, i) { const p = lv.screws[i].part; return p >= 0 && lv.parts[p].screws.every(j => j === i || s.gone[j]) ? 1 : 0; }

  // DFS solver. Array of screw indices, null (no solution) or undefined (gave up after `limit` nodes).
  // A move into a matching open box never hurts (no tray used, only frees things), so when one
  // exists it is the only move tried.
  function solve(lv, start, limit = 60000) {
    const seen = new Set(); let nodes = 0; const path = [];
    function dfs(s) {
      if (won(s)) return true;
      if (++nodes > limit) throw 0;
      const k = stateKey(s); if (seen.has(k)) return false; seen.add(k);
      let opts = [];
      for (let i = 0; i < lv.screws.length; i++) {
        const t = target(lv, s, i); if (!t) continue;
        if (t.kind === 'box') { opts = [[0, i]]; break; }
        opts.push([1 + nextNeed(s, t.c) - frees(lv, s, i) * .5, i]);
      }
      opts.sort((a, b) => a[0] - b[0]);
      for (const [, i] of opts) { path.push(i); if (dfs(step(lv, s, i))) return true; path.pop(); }
      return false;
    }
    try { return dfs(clone(start)) ? path.slice() : null; } catch (e) { if (e === 0) return undefined; throw e; }
  }

  // The first levels walk through every model once; after that the seed picks one.
  function levelParams(L, seed = 0) {
    return {
      model: L <= MODELS.length ? MODELS[L - 1] : MODELS[1 + (seed >>> 0) % (MODELS.length - 1)],
      screws: Math.min(54, 9 + 3 * Math.floor((L - 1) * .8)),
      plates: Math.min(14, 1 + Math.floor(L / 2)),
      colors: Math.min(3 + Math.floor((L - 1) / 3), NUM_COLORS),
      // Difficulty, in tray slots. target: what a sensible player (greedyNeed) should need.
      // minNeed: what even perfect play can't go below (checked with the solver).
      // Every 5th level is a breather, one notch easier.
      target: Math.max(1, (L < 3 ? 1 : L < 5 ? 2 : L < 10 ? 3 : L < 20 ? 4 : 5) - (L % 5 === 0 ? 1 : 0)),
      minNeed: Math.max(0, (L < 4 ? 0 : L < 10 ? 1 : 2) - (L % 5 === 0 ? 1 : 0)),
      window: Math.min(14, 3 + L),   // how far colours get shuffled away from box order
      dig: Math.min(.9, .3 + L * .04),
      early: Math.min(.7, .35 + L * .02),   // share of body screws laid before plates (so they get covered)
    };
  }

  const PLATE_SIZES = [[1, 2], [2, 1], [1, 3], [3, 1], [1, 3], [3, 1], [2, 2], [2, 2], [2, 3], [3, 2], [1, 4], [4, 1]];

  // Put chunks, plates and screws on the model. Returns { parts, screws } (colours not set yet) or null.
  // Parts 0..chunks-1 are the model's chunks; plates come after.
  function layout(model, P, rng) {
    const { cells, plane, chunks } = model;
    const top = new Array(cells.length).fill(0);          // highest plate layer per cell
    const hasScrew = new Array(cells.length).fill(false);  // at most one screw per cell (screws go through plates)
    const coverBy = cells.map(c => c.coveredBy.slice());  // parts covering each cell (chunks from the model, plates added below)
    const screwAt = new Array(cells.length).fill(-1);
    const parts = chunks.map((c, k) => ({ kind: 'chunk', chunk: k, layer: 0, screws: [], cells: [], center: c.center, ch: c.ch }));
    const screws = [];
    const addScrew = (c, layer, part) => { hasScrew[c] = true; screwAt[c] = screws.length; if (part >= 0) parts[part].screws.push(screws.length); screws.push({ cell: c, layer, part }); };

    // Chunk screws: 1 for a single block, 2 for small chunks, 3 for big ones. If another chunk
    // rests on this one, one screw goes under it, so the top piece always comes off first.
    chunks.forEach((ch, k) => {
      const own = cells.filter(c => c.owner === k);
      const want = ch.voxels.length === 1 ? 1 : ch.voxels.length < 6 ? 2 : 3;
      const above = [...new Set(own.flatMap(c => c.coveredBy))];
      for (const b of above) { const c = pick(own.filter(c => c.coveredBy.includes(b) && !hasScrew[c.id]), rng); if (c) addScrew(c.id, 0, k); }
      const open = shuffle(own.filter(c => !c.coveredBy.length && !hasScrew[c.id]), rng);
      while (parts[k].screws.length < want && open.length) addScrew(open.pop().id, 0, k);
    });
    const chunkScrews = screws.length;
    const bodyCells = cells.filter(c => c.owner < 0);
    const maxScrews = Math.floor((bodyCells.length * .7 + chunkScrews) / 3) * 3;
    const S = Math.max(Math.ceil((chunkScrews + 3) / 3) * 3, Math.min(P.screws, maxScrews));

    const free = shuffle(bodyCells.map(c => c.id), rng);
    const underChunks = shuffle(bodyCells.filter(c => c.coveredBy.length).map(c => c.id), rng);
    const addBody = (preferHidden) => {
      const src = preferHidden && underChunks.length ? underChunks : free;
      while (src.length) { const c = src.pop(); if (!hasScrew[c]) { addScrew(c, 0, -1); return true; } }
      return src !== free ? addBody(false) : false;
    };
    // Some body screws go in first, so plates and chunks have something to hide.
    const early = Math.floor((S - chunkScrews - 2 * P.plates) * P.early);
    for (let k = 0; k < early; k++) addBody(rng() < .35);

    // A plate candidate: a w×h rectangle of open body cells on one face, screwed at two opposite corners.
    function candidate() {
      const keys = [...plane.keys()], key = pick(keys, rng), m = plane.get(key);
      const a = cells[pick([...m.values()], rng)], [w, h] = pick(PLATE_SIZES, rng);
      const rect = [];
      for (let du = 0; du < w; du++) for (let dv = 0; dv < h; dv++) { const id = m.get((a.u + du) + ',' + (a.v + dv)); if (id === undefined) return null; rect.push(id); }
      const layer = 1 + Math.max(...rect.map(c => top[c]));
      if (layer > 3) return null;
      const at = (du, dv) => m.get((a.u + du) + ',' + (a.v + dv));
      const diag = rng() < .5;
      const sc = [at(0, diag ? 0 : h - 1), at(w - 1, diag ? h - 1 : 0)];
      if (sc.some(c => hasScrew[c])) return null;
      // No floating plates: a plate laid over a lower plate must cover one of its screws,
      // so the lower one can't fall away first.
      const under = [...new Set(rect.flatMap(c => coverBy[c]))].filter(p => parts[p].kind === 'plate');
      if (under.some(p => !rect.some(c => screwAt[c] >= 0 && screws[screwAt[c]].part === p))) return null;
      const covers = rect.filter(c => hasScrew[c]).length;
      return { a, w, h, rect, layer, sc, covers };
    }
    let plates = 0;
    for (let tries = 0; plates < P.plates && tries < 300 && screws.length + 2 <= S - 3; tries++) {
      // best of a few candidates: prefer plates that cover screws (that is the puzzle)
      let best = null;
      for (let k = 0; k < 6; k++) { const c = candidate(); if (c && (!best || c.covers + rng() * .5 > best.covers)) best = c; }
      if (!best) continue;
      const { a, w, h, rect, layer, sc } = best;
      const pid = parts.length;
      const us = rect.map(c => cells[c].u), vs = rect.map(c => cells[c].v);
      const ax = a.n.findIndex(x => x), [ua, va] = AXES[a.d];
      const center = a.center.slice(), size = [0, 0, 0];
      center[ua] += (Math.min(...us) + Math.max(...us)) / 2 - a.u; center[va] += (Math.min(...vs) + Math.max(...vs)) / 2 - a.v;
      center[ax] += a.n[ax] * (layer - .5) * T;
      size[ua] = w - .1; size[va] = h - .1; size[ax] = T * .92;
      parts.push({ kind: 'plate', cells: rect, layer, screws: [], center, size, d: a.d, n: a.n });
      for (const c of rect) { top[c] = layer; coverBy[c].push(pid); }
      for (const c of sc) addScrew(c, layer, pid);
      plates++;
    }
    while (screws.length < S && addBody(rng() < .2));
    while (screws.length % BOX_SIZE && addBody(false));
    if (screws.length % BOX_SIZE) return null;
    for (const s of screws) {
      const cell = cells[s.cell];
      // blocked by plates above it in this cell, and by any chunk resting on this face
      s.blockers = coverBy[s.cell].filter(p => parts[p].kind === 'chunk' || parts[p].layer > s.layer);
      s.n = cell.n; s.pos = cell.center.map((x, k) => x + cell.n[k] * s.layer * T);
    }
    return { parts, screws };
  }

  // Play `order` (screw indices) with colours `col`; returns the most tray slots used, or Infinity if it jams.
  function witnessNeed(queue, order, col) {
    const s = { boxes: [], queue, qi: 0, tray: [], trayCap: 99 };
    for (let i = 0; i < ACTIVE_BOXES; i++) s.boxes.push(s.qi < queue.length ? { c: queue[s.qi++], n: 0 } : null);
    let most = 0;
    for (const i of order) {
      const c = col[i], b = s.boxes.find(x => x && x.c === c && x.n < BOX_SIZE);
      if (b) b.n++; else s.tray.push(c);
      most = Math.max(most, s.tray.length);
      settle(s);
    }
    return s.tray.length ? Infinity : most;
  }

  // Tray slots a sensible player needs: take a screw that fits an open box if there is one;
  // otherwise park the one that frees a part, or whose colour is needed soonest. (Unlimited tray.)
  function greedyNeed(parts, screws, queue, col) {
    const n = screws.length, gone = new Uint8Array(n);
    const s = { boxes: [], queue, qi: 0, tray: [], trayCap: 99 };
    for (let i = 0; i < ACTIVE_BOXES; i++) s.boxes.push(s.qi < queue.length ? { c: queue[s.qi++], n: 0 } : null);
    const down = p => parts[p].screws.every(j => gone[j]);
    let most = 0;
    for (let step = 0; step < n; step++) {
      let take = -1, best = Infinity;
      for (let i = 0; i < n; i++) {
        if (gone[i] || !screws[i].blockers.every(down)) continue;
        if (s.boxes.some(b => b && b.c === col[i] && b.n < BOX_SIZE)) { take = i; best = -1; break; }
        const p = screws[i].part;
        const frees = p >= 0 && parts[p].screws.every(j => j === i || gone[j]) ? -.5 : 0;
        const sc = nextNeed(s, col[i]) + frees;
        if (sc < best) { best = sc; take = i; }
      }
      gone[take] = 1;
      const b = s.boxes.find(x => x && x.c === col[take] && x.n < BOX_SIZE);
      if (b) b.n++; else s.tray.push(col[take]);
      most = Math.max(most, s.tray.length);
      settle(s);
    }
    return most;
  }

  // Build a level. Always solvable with BASE_TRAY: colours are dealt along a real removal order
  // whose tray use never exceeds BASE_TRAY. The solver then checks it isn't too easy.
  function generate(L, seed) {
    const rng = mulberry32(seed), P = levelParams(L, seed), model = buildModel(P.model);
    let best = null;
    for (let attempt = 0; attempt < 40; attempt++) {
      const lay = layout(model, P, rng); if (!lay) continue;
      const { parts, screws } = lay, n = screws.length;
      // A removal order that respects blocking. With probability P.dig it "digs": it takes screws
      // that hold something down, then whatever that just uncovered. Colours are dealt along
      // this order in box order, so screws it leaves till last (the easy-to-reach clutter) get
      // late colours, and the colours you need now are underneath. That is the puzzle.
      const order = [], gone = new Array(n).fill(0), since = new Array(n).fill(-1);
      const holdsCover = parts.map((p, k) => screws.some(s => s.blockers.includes(k)));
      const isFree = i => !gone[i] && screws[i].blockers.every(p => parts[p].screws.every(j => gone[j]));
      while (order.length < n) {
        const av = []; for (let i = 0; i < n; i++) if (isFree(i)) { av.push(i); if (since[i] < 0) since[i] = order.length; }
        let i;
        if (rng() < P.dig) {
          let bestScore = -1;
          for (const j of av) {
            const sc = since[j] + (screws[j].part >= 0 && holdsCover[screws[j].part] ? 4 : 0) + rng();
            if (sc > bestScore) { bestScore = sc; i = j; }
          }
        } else i = pick(av, rng);
        gone[i] = 1; order.push(i);
      }
      // boxes: each colour gets at least one; spare boxes go to random colours
      const boxes = n / BOX_SIZE, nc = Math.min(P.colors, boxes);
      const palette = shuffle([...Array(NUM_COLORS).keys()], rng).slice(0, nc);
      const queue = palette.slice(); while (queue.length < boxes) queue.push(pick(palette, rng));
      shuffle(queue, rng);
      // deal colours in box order, then shuffle locally while the witness still fits the tray
      const seq = []; for (const c of queue) for (let k = 0; k < BOX_SIZE; k++) seq.push(c);
      const col = new Array(n); const apply = () => order.forEach((i, k) => { col[i] = seq[k]; });
      apply();
      // Local search toward the band [target, BASE_TRAY] for a sensible player (greedyNeed):
      // hard enough, but finishable with the base tray without perfect play. A swap is kept
      // only if the witness still fits the tray and the level doesn't move away from the band.
      const off = g => g < P.target ? P.target - g : g > BASE_TRAY ? g - BASE_TRAY : 0;
      let g = greedyNeed(parts, screws, queue, col);
      for (let sw = 0; sw < n * 6 && !(off(g) === 0 && sw >= n * 2); sw++) {
        const i = Math.floor(rng() * n), j = Math.min(n - 1, i + 1 + Math.floor(rng() * P.window));
        if (seq[i] === seq[j]) continue;
        [seq[i], seq[j]] = [seq[j], seq[i]]; apply();
        const g2 = witnessNeed(queue, order, col) > BASE_TRAY ? -1 : greedyNeed(parts, screws, queue, col);
        if (g2 >= 0 && off(g2) <= off(g)) g = g2;
        else { [seq[i], seq[j]] = [seq[j], seq[i]]; apply(); }
      }
      screws.forEach((s, i) => { s.c = col[i]; });
      const lv = { L, seed, model, parts, screws, queue, witness: order, greedy: g, attempts: attempt + 1 };
      let ok = off(g) === 0;
      if (ok && P.minNeed > 0) { const s = startState(lv); s.trayCap = P.minNeed - 1; ok = !Array.isArray(solve(lv, s, 15000)); }
      if (ok) return lv;
      if (!best || off(g) < off(best.greedy)) best = lv;
    }
    return best || generate(1, seed + 1);
  }

  return { BOX_SIZE, ACTIVE_BOXES, BASE_TRAY, NUM_COLORS, T, MODELS, levelParams, buildModel, generate, startState, clone,
    available, availableList, fallen, target, place, settle, step, won, movesLeft, solve, witnessNeed, greedyNeed };
})();
