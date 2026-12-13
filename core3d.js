// ===================== CORE3D =====================
// Pure rules, generator and solver for 3D "model" levels. No DOM, no THREE: tests/core3d.test.mjs
// evaluates this file in Node. Classic script: defines the global M3.
//
// A level is a voxel model cut into pieces (chunks) and thin plates lying on their faces. The
// body (lowercase voxels) is split into blocky pieces per level; uppercase voxels are hand-made
// pieces (roof, wheel, beak). Every piece is screwed on and falls off whole, so by the last
// screw the whole toy has come apart. Screws sit on a face cell at a layer:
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
  // lowercase = the body, cut into blocky pieces for each level (splitBody). UPPERCASE = a
  // hand-made chunk: touching voxels with the same uppercase letter are one piece.
  // Where pieces touch, the one ranked higher covers the other's face: body pieces by lowest y
  // (then size), and hand-made chunks above all body pieces (they are attachments).
  // Colours: see BODY_COLORS in models3d.js (same letters, either case).
  // slope: { letter: 'x' | 'z' | 'xz' }: voxels of that letter with nothing on top and exactly one
  // open side along those axes become wedges sloping down toward that side (roofs, cones).
  // build(rng, want): makes the layers per level instead (the pile of boxes).
  const MODELS = [
    { name: 'Crate', layers: [['www', 'www', 'www'], ['www', 'www', 'www'], ['www', 'www', 'www']] },
    { name: 'Cottage', layers: [
      ['ccccc', 'ccccc', 'ccccc', 'ccccc', '..N..'],
      ['ccccc', 'ccccc', 'ccccc', 'ccccc', '..N..'],
      ['RRRRR', 'RRRRR', 'RRRRR', 'RRRRR', '.....'],
      ['...Q.', 'RRRRR', 'RRRRR', '.....', '.....'],
      ['...Q.', '.....', '.....', '.....', '.....']], slope: { R: 'z' } },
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
      ['.....', '.RRR.', '.RRR.', '.RRR.', '.....']], slope: { R: 'xz' } },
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
      ['.....', '.....', '..R..', '.....', '.....']], slope: { R: 'xz' } },
    { name: 'Castle', layers: [
      ['sssss', 'sssss', 'sssss', 'sssss', 'sssss', '..N..'],
      ['sssss', 'sssss', 'sssss', 'sssss', 'sssss', '.....'],
      ['sssss', 'sssss', 'sssss', 'sssss', 'sssss', '.....'],
      ['Q...Q', '.sss.', '.sss.', '.sss.', 'Q...Q', '.....'],
      ['.....', '.VVV.', '.VVV.', '.VVV.', '.....', '.....'],
      ['.....', '.....', '..V..', '.....', '.....', '.....']], slope: { V: 'xz' } },
    // new since the first eight (they only turn up from level 9)
    { name: 'Teddy', layers: [
      ['.......', '.nnnnn.', '.nnnnn.', '.nnnnn.', '.NN.NN.', '.NN.NN.'],
      ['.......', '.nnnnn.', '.nnnnn.', '.nnnnn.', '.NN.NN.', '.NN.NN.'],
      ['.......', '.nnnnn.', 'NnnnnnN', 'NnnnnnN', '.......', '.......'],
      ['.......', '.nnnnn.', 'NnnnnnN', 'NnnnnnN', '.......', '.......'],
      ['.......', '.nnnnn.', '.nnnnn.', '.nnnnn.', '..CCC..', '.......'],
      ['.......', '.nnnnn.', '.nnnnn.', '.nnnnn.', '..CKC..', '.......'],
      ['.......', '.nnnnn.', '.nnnnn.', '.nnnnn.', '..K.K..', '.......'],
      ['.......', '.......', '.N...N.', '.......', '.......', '.......']] },
    { name: 'Headphones', layers: [
      ['BBE...EBB', 'BBE...EBB', 'BBE...EBB'],
      ['BBE...EBB', 'BBE...EBB', 'BBE...EBB'],
      ['BBE...EBB', 'BBE...EBB', 'BBE...EBB'],
      ['.........', '.k.....k.', '.........'],
      ['.........', '.k.....k.', '.........'],
      ['.........', '.k.....k.', '.........'],
      ['.........', '.kkkkkkk.', '.........'],
      ['.........', '..SSSSS..', '.........']] },
    { name: 'Pine', layers: [
      ['.....', '.....', '..n..', '.....', '.....'],
      ['.....', '.....', '..n..', '.....', '.....'],
      ['ggggg', 'ggggg', 'ggggg', 'ggggg', 'ggggg'],
      ['.....', '.ggg.', '.ggg.', '.ggg.', '.....'],
      ['.....', '.ggg.', '.ggg.', '.ggg.', '.....'],
      ['.....', '.....', '..g..', '.....', '.....'],
      ['.....', '.....', '..Y..', '.....', '.....']], slope: { g: 'xz' } },
    // A pile of boxes, different every level: boxes dropped onto a small floor, each its own
    // piece. Boxes in a pile only rest on what's under them (loose).
    { name: 'Boxes', loose: true, build: pileOfBoxes },
    // ---- from here on they only turn up at random (levels 13+), between piles of boxes ----
    // Layers go bottom to top; in each, rows go back to front (z) and characters left to right (x).
    // household
    { name: 'TV', layers: [
      ['.sssss.', '.sssss.', '.......'],
      ['...s...', '...s...', '.......'],
      ['kkkkkkk', 'kkkkkkk', 'kkkkkkk'],
      ['kkkkkkk', 'kkkkkkk', 'kIIIIIk'],
      ['kkkkkkk', 'kkkkkkk', 'kIIIIIk'],
      ['kkkkkkk', 'kkkkkkk', 'kIIIIIk'],
      ['kkkkkkk', 'kkkkkkk', 'kkkkkkk']] },
    { name: 'Bookshelf', layers: [
      ['nnnnn', 'nnnnn'],
      ['nnnnn', 'nRBGn'],
      ['nnnnn', 'nRBGn'],
      ['nnnnn', 'nnnnn'],
      ['nnnnn', 'nYV.n'],
      ['nnnnn', 'nYVOn'],
      ['nnnnn', 'nnnnn']] },
    { name: 'Couch', layers: [
      ['bbbbbbb', 'bbbbbbb', 'bbbbbbb', 'bbbbbbb'],
      ['bbbbbbb', 'bCCCCCb', 'bCCCCCb', 'bCCCCCb'],
      ['bbbbbbb', 'bIIIIIb', 'b.....b', 'b.....b'],
      ['bbbbbbb', '.IIIII.', '.......', '.......']] },
    { name: 'Lamp', layers: [
      ['.....', '.kkk.', '.kkk.', '.kkk.', '.....'],
      ['.....', '.....', '..s..', '.....', '.....'],
      ['.....', '.....', '..s..', '.....', '.....'],
      ['.....', '.....', '..s..', '.....', '.....'],
      ['aaaaa', 'aaaaa', 'aaaaa', 'aaaaa', 'aaaaa'],
      ['.....', '.aaa.', '.aaa.', '.aaa.', '.....'],
      ['.....', '.....', '..K..', '.....', '.....']], slope: { a: 'xz' } },
    { name: 'Chair', layers: [
      ['n..n', '....', '....', 'n..n'],
      ['n..n', '....', '....', 'n..n'],
      ['nnnn', 'nnnn', 'nnnn', 'nnnn'],
      ['nnnn', 'RRRR', 'RRRR', 'RRRR'],
      ['nnnn', '....', '....', '....'],
      ['nnnn', '....', '....', '....']] },
    { name: 'Mug', layers: [
      ['.rrr...', 'rrrrr..', 'rrrrr..', 'rrrrr..', '.rrr...'],
      ['.rrr...', 'rrrrr..', 'rrrrrEE', 'rrrrr..', '.rrr...'],
      ['.rrr...', 'rrrrr..', 'rrrrr.E', 'rrrrr..', '.rrr...'],
      ['.rrr...', 'rrrrr..', 'rrrrrEE', 'rrrrr..', '.rrr...'],
      ['.rrr...', 'rNNNr..', 'rNNNr..', 'rNNNr..', '.rrr...']] },
    // animals
    { name: 'Cat', layers: [
      ['.....', '.....', '.O.O.', '.....', '.O.O.', '.....', '.....'],
      ['.....', '.ooo.', '.ooo.', '.ooo.', '.ooo.', '.....', '.....'],
      ['..O..', '.ooo.', '.ooo.', '.ooo.', '.ooo.', '.ooo.', '.ooo.'],
      ['..O..', '.....', '.....', '.....', '.ooo.', '.ooo.', '.oFo.'],
      ['..O..', '.....', '.....', '.....', '.ooo.', '.ooo.', '.KoK.'],
      ['.....', '.....', '.....', '.....', '.O.O.', '.....', '.....']] },
    { name: 'Dog', layers: [
      ['.....', '.N.N.', '.....', '.....', '.N.N.', '.....', '.....', '.....'],
      ['.....', '.www.', '.www.', '.www.', '.www.', '.....', '.....', '.....'],
      ['..W..', '.www.', '.www.', '.www.', '.www.', '.www.', '.....', '.....'],
      ['..W..', '.....', '.....', '.....', 'NwwwN', '.www.', '.www.', '.CCC.'],
      ['.....', '.....', '.....', '.....', 'NwwwN', '.www.', '.KwK.', '..K..'],
      ['.....', '.....', '.....', '.....', '.www.', '.www.', '.www.', '.....']] },
    { name: 'Fish', layers: [
      ['.........', '....oo...', '.........'],
      ['...oEoo..', 'T..oEooo.', '...oEoo..'],
      ['..ooEooo.', 'TTooEoooo', '..ooEooo.'],
      ['...oEoK..', 'T..oEooo.', '...oEoK..'],
      ['.........', '....YY...', '.........']] },
    { name: 'Turtle', layers: [
      ['.......', '.L...L.', '.......', '.......', '.......', '.L...L.', '.......'],
      ['...L...', '.ggggg.', '.ggggg.', '.ggggg.', '.ggggg.', '.ggggg.', '...L...'],
      ['.......', '.ggggg.', '.ggggg.', '.ggggg.', '.ggggg.', '.ggggg.', '...L...'],
      ['.......', '.......', '..ggg..', '..ggg..', '..ggg..', '.......', '.......']], slope: { g: 'xz' } },
    { name: 'Bunny', layers: [
      ['.....', '.eee.', '.eee.', '.eee.', '.....'],
      ['..E..', '.eee.', '.eee.', '.eee.', '.....'],
      ['.....', '.eee.', '.eee.', '.eee.', '.....'],
      ['.....', '.....', '.eee.', '.ePe.', '.....'],
      ['.....', '.....', '.eee.', '.KeK.', '.....'],
      ['.....', '.....', '.P.P.', '.....', '.....'],
      ['.....', '.....', '.P.P.', '.....', '.....']] },
    // a ball: a 7-block sphere with black patches (built in code, see ballLayers)
    { name: 'Ball', layers: ballLayers() },
  ];
  function ballLayers() {
    const R = 3.3, layers = [];
    // a black patch round each of the six "poles" (surface blocks pointing that way)
    const patch = (x, y, z, d) => d > R - 1.2 && Math.max(Math.abs(x - 3), Math.abs(y - 3), Math.abs(z - 3)) / d > .93;
    for (let y = 0; y < 7; y++) {
      const rows = [];
      for (let z = 0; z < 7; z++) {
        let r = '';
        for (let x = 0; x < 7; x++) {
          const d = Math.hypot(x - 3, y - 3, z - 3);
          r += d > R ? '.' : patch(x, y, z, d) ? 'K' : 'e';
        }
        rows.push(r);
      }
      layers.push(rows);
    }
    return layers;
  }
  // Levels 1–12 meet the first twelve models in order. After that, 2 levels in 5 are a pile of
  // boxes (plain, so the real objects feel special) and the rest a random object (never the Crate).
  const INTRO = 12, BOXES = MODELS.find(m => m.name === 'Boxes');
  const OBJECTS = MODELS.filter(m => m.name !== 'Crate' && m !== BOXES);
  function pickModel(L, seed) {
    if (L <= INTRO) return MODELS[L - 1];
    const r = mulberry32((seed ^ 0x5bd1e995) >>> 0);
    return r() < .4 ? BOXES : OBJECTS[Math.floor(r() * OBJECTS.length)];
  }
  function pileOfBoxes(rng, want) {
    const X = 5, Z = 4, H = 5, LET = 'WAOYBGRTVFCI';
    const grid = new Map(), hm = new Array(X * Z).fill(0), n = Math.max(3, Math.min(14, want));
    let boxes = 0;
    for (let t = 0; boxes < n && t < 300; t++) {
      const sx = pick([1, 2, 2, 3], rng), sz = pick([1, 2, 2, 3], rng), sy = pick([1, 1, 2], rng);
      // the lowest of a few random spots, so it spreads out into a pile rather than a tower
      let x0 = 0, z0 = 0, base = Infinity;
      for (let k = 0; k < 3; k++) {
        const x1 = Math.floor(rng() * (X - sx + 1)), z1 = Math.floor(rng() * (Z - sz + 1));
        let b = 0;
        for (let x = x1; x < x1 + sx; x++) for (let z = z1; z < z1 + sz; z++) b = Math.max(b, hm[x * Z + z]);
        if (b < base) { base = b; x0 = x1; z0 = z1; }
      }
      if (base + sy > H) continue;
      const box = [];
      for (let x = x0; x < x0 + sx; x++) for (let z = z0; z < z0 + sz; z++) for (let y = base; y < base + sy; y++) box.push([x, y, z]);
      // a colour no touching box has, so touching boxes stay separate pieces
      const near = new Set();
      for (const p of box) for (const d of DIRS) { const c = grid.get([p[0] + d[0], p[1] + d[1], p[2] + d[2]].join(',')); if (c) near.add(c); }
      const ch = pick([...LET].filter(c => !near.has(c)), rng);
      for (const p of box) grid.set(p.join(','), ch);
      for (let x = x0; x < x0 + sx; x++) for (let z = z0; z < z0 + sz; z++) hm[x * Z + z] = base + sy;
      boxes++;
    }
    const layers = [];
    for (let y = 0; y < H; y++) {
      const rows = [];
      for (let z = 0; z < Z; z++) { let r = ''; for (let x = 0; x < X; x++) r += grid.get([x, y, z].join(',')) || '.'; rows.push(r); }
      if (rows.some(r => /[^.]/.test(r))) layers.push(rows);
    }
    return layers;
  }
  const DIRS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  const AXES = [[1, 2], [1, 2], [0, 2], [0, 2], [0, 1], [0, 1]];   // the in-plane (u,v) axes per dir

  // Split the body (lowercase voxels) into about `want` connected pieces, one letter each.
  // Seeds are spread out (farthest point first), then the smallest piece grows first, taking
  // the free neighbour nearest its seed: compact, similar-sized blocks.
  function splitBody(raw, at, want, rng) {
    const nb = (i, n) => at.get(raw[i].p.map((c, a) => c + n[a]).join(','));
    const region = raw.map(() => -1), regions = [];
    raw.forEach((v, i) => {
      if (v.ch !== v.ch.toLowerCase() || region[i] >= 0) return;
      const r = regions.length, list = [i]; region[i] = r;
      for (let h = 0; h < list.length; h++) for (const n of DIRS) {
        const q = nb(list[h], n);
        if (q !== undefined && region[q] < 0 && raw[q].ch === v.ch) { region[q] = r; list.push(q); }
      }
      regions.push(list);
    });
    const total = regions.reduce((t, l) => t + l.length, 0);
    const dist = (a, b) => { const d = [0, 1, 2].map(k => Math.abs(raw[a].p[k] - raw[b].p[k])); return Math.max(...d) + .3 * (d[0] + d[1] + d[2]); };
    const piece = raw.map(() => -1), pieces = [];
    for (const list of regions) {
      const k = Math.max(1, Math.min(Math.round(want * list.length / total), Math.floor(list.length / 2)));
      const seeds = [pick(list, rng)];
      while (seeds.length < k) {
        let best = -1, bd = -1;
        for (const j of list) {
          if (seeds.includes(j)) continue;
          const d = Math.min(...seeds.map(t => dist(j, t))) + rng() * .5;
          if (d > bd) { bd = d; best = j; }
        }
        seeds.push(best);
      }
      const mine = seeds.map(t => { piece[t] = pieces.length; pieces.push([t]); return pieces.length - 1; });
      for (let left = list.length - k; left > 0; left--) {
        mine.sort((a, b) => pieces[a].length - pieces[b].length || a - b);
        let grown = false;
        for (const pc of mine) {
          let best = -1, bd = Infinity;
          for (const j of pieces[pc]) for (const n of DIRS) {
            const q = nb(j, n);
            if (q === undefined || piece[q] >= 0 || region[q] !== region[j]) continue;
            const d = dist(q, pieces[pc][0]) + rng() * .4;
            if (d < bd) { bd = d; best = q; }
          }
          if (best >= 0) { piece[best] = pc; pieces[pc].push(best); grown = true; break; }
        }
        if (!grown) break;
      }
    }
    return piece;
  }

  // want: about how many pieces in all (hand-made chunks count; the body is cut into the rest,
  // at least one). rng: seeded, so a level always cuts the same way.
  function buildModel(def, want = 4, rng = mulberry32(1)) {
    const raw = [];
    (def.build ? def.build(rng, want) : def.layers).forEach((rows, y) => rows.forEach((row, z) => [...row].forEach((ch, x) => { if (ch !== '.') raw.push({ p: [x, y, z], ch }); })));
    const at = new Map(raw.map((v, i) => [v.p.join(','), i]));
    const nb = (i, n) => at.get(raw[i].p.map((c, a) => c + n[a]).join(','));
    // wedges: slope = the DIRS index it slopes down toward, or -1 for a cube
    raw.forEach((v, i) => {
      v.slope = -1;
      const axes = def.slope && def.slope[v.ch];
      if (!axes || nb(i, DIRS[2]) !== undefined) return;
      const open = [0, 1, 4, 5].filter(d => axes.includes(d < 2 ? 'x' : 'z') && nb(i, DIRS[d]) === undefined);
      if (open.length === 1) v.slope = open[0];
    });
    // is voxel i's face toward DIRS[d] a full square? (a wedge's are its bottom and back)
    const full = (i, d) => raw[i].slope < 0 || d === 3 || d === (raw[i].slope ^ 1);
    // hand-made chunks: connected voxels of the same uppercase letter
    const hand = raw.map(() => -1), handList = [];
    raw.forEach((v, i) => {
      if (v.ch === v.ch.toLowerCase() || hand[i] >= 0) return;
      const k = handList.length, list = [], stack = [i]; hand[i] = k;
      while (stack.length) {
        const j = stack.pop(); list.push(j);
        for (const n of DIRS) { const q = nb(j, n); if (q !== undefined && hand[q] < 0 && raw[q].ch === v.ch) { hand[q] = k; stack.push(q); } }
      }
      handList.push(list);
    });
    // pieces: the body's pieces first, then the hand-made chunks
    const owner = splitBody(raw, at, Math.max(1, want - handList.length), rng), chunks = [];
    raw.forEach((v, i) => { if (owner[i] >= 0) (chunks[owner[i]] ||= { voxels: [], body: true }).voxels.push(i); });
    handList.forEach(list => { list.forEach(j => { owner[j] = chunks.length; }); chunks.push({ voxels: list, body: false }); });
    // rank: who covers whom. Body pieces by lowest y, then bigger first; hand-made chunks above them.
    // A piece whose every face touches a lower-ranked piece would have nowhere for a screw:
    // merge it into a neighbouring body piece and rank again.
    let rank;
    for (;;) {
      chunks.forEach(c => { c.minY = Math.min(...c.voxels.map(j => raw[j].p[1])); });
      const order = chunks.map((c, k) => k).sort((a, b) => chunks[a].body !== chunks[b].body ? (chunks[a].body ? -1 : 1)
        : chunks[a].minY - chunks[b].minY || chunks[b].voxels.length - chunks[a].voxels.length || a - b);
      rank = []; order.forEach((k, r) => { rank[k] = r; });
      const stuck = chunks.findIndex((c, k) => c.body && !c.voxels.some(j => DIRS.some(n => { const q = nb(j, n); return q === undefined || rank[owner[q]] > rank[k]; })));
      if (stuck < 0) break;
      let into = -1;
      for (const j of chunks[stuck].voxels) for (const n of DIRS) { const q = nb(j, n); if (q !== undefined && owner[q] !== stuck && chunks[owner[q]].body && raw[q].ch === raw[j].ch) into = owner[q]; }
      if (into < 0) break;
      chunks[into].voxels.push(...chunks[stuck].voxels);
      chunks.splice(stuck, 1);
      for (let i = 0; i < raw.length; i++) { if (owner[i] === stuck) owner[i] = into; if (owner[i] > stuck) owner[i]--; }
    }
    chunks.forEach((c, k) => { c.rank = rank[k]; c.ch = raw[c.voxels[0]].ch.toLowerCase(); });
    const lo = [0, 1, 2].map(a => Math.min(...raw.map(v => v.p[a]))), hi = [0, 1, 2].map(a => Math.max(...raw.map(v => v.p[a])));
    const mid = lo.map((l, a) => (l + hi[a]) / 2);
    const cells = [], plane = new Map();   // plane key -> Map("u,v" -> cell id), uncovered cells only
    raw.forEach((v, i) => DIRS.forEach((n, d) => {
      const q = nb(i, n);
      const o = owner[i];
      if (v.slope >= 0 && d === 2) {   // a wedge's slope: one cell, facing up and out (no plates on it)
        const sd = DIRS[v.slope], k = Math.SQRT1_2;
        cells.push({ id: cells.length, d: 6, n: [sd[0] * k, k, sd[2] * k], owner: o, coveredBy: [], cover: -1, key: '', u: 0, v: 0, center: v.p.map((c, a) => c - mid[a]) });
        return;
      }
      if (!full(i, d)) return;                          // part of the slope, or a triangle side
      if (q !== undefined && !full(q, d ^ 1)) return;   // half hidden by a neighbour's triangle side: no screw here
      let coveredBy = [], cover = -1;
      if (q !== undefined) {
        if (owner[q] === o || rank[owner[q]] <= rank[o]) return;   // inside, or resting on something lower
        coveredBy = [owner[q]]; cover = q;                         // a higher piece sits on this face
      }
      const a = n.findIndex(c => c), [ua, va] = AXES[d];
      const id = cells.length;
      const cell = { id, d, n, owner: o, coveredBy, cover, key: d + ':' + v.p[a], u: v.p[ua], v: v.p[va], center: v.p.map((c, k) => c - mid[k] + n[k] * .5) };
      cells.push(cell);
      if (!coveredBy.length) { if (!plane.has(cell.key)) plane.set(cell.key, new Map()); plane.get(cell.key).set(cell.u + ',' + cell.v, id); }
    }));
    const voxels = raw.map((v, i) => ({ p: v.p.map((c, k) => c - mid[k]), ch: v.ch.toLowerCase(), owner: owner[i], slope: v.slope }));
    chunks.forEach(c => { c.center = [0, 1, 2].map(a => c.voxels.reduce((t, j) => t + voxels[j].p[a], 0) / c.voxels.length); });
    const radius = Math.max(...voxels.map(v => Math.hypot(...v.p))) + 0.9;
    return { name: def.name, voxels, chunks, cells, plane, radius, loose: !!def.loose };
  }
  // A covered face whose cover rests on it: something sitting on top of it, or a hand-made
  // chunk attached to it. The piece underneath gets a screw there, so it can't fall first.
  const holds = (model, c) => c.coveredBy.length > 0 && (c.d === 2 || !model.loose && !model.chunks[c.coveredBy[0]].body);
  // pieces resting on piece k
  const restsOn = (model, k) => [...new Set(model.cells.filter(c => c.owner === k && holds(model, c)).map(c => c.coveredBy[0]))];

  // ---------- state ----------
  // Level (static, never changes): { model, parts, screws:[{cell,layer,part,c,blockers,pos,n}], queue, witness }
  //   parts: pieces first {kind:'chunk',chunk,center,ch,body}, then plates {kind:'plate',cells,layer,center,size,n}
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
    const screws = Math.min(54, 9 + 3 * Math.floor((L - 1) * .8));
    return {
      model: pickModel(L, seed),
      screws,
      pieces: Math.max(2, Math.min(14, Math.round(screws / 4))),   // pieces in all, hand-made chunks included
      plates: Math.min(14, 1 + Math.floor(L / 2)),
      colors: Math.min(3 + Math.floor((L - 1) / 3), NUM_COLORS),
      // Difficulty, in tray slots. target: what a sensible player (greedyNeed) should need.
      // minNeed: what even perfect play can't go below (checked with the solver).
      // Every 5th level is a breather, one notch easier.
      target: Math.max(1, (L < 3 ? 1 : L < 5 ? 2 : L < 10 ? 3 : L < 20 ? 4 : 5) - (L % 5 === 0 ? 1 : 0)),
      get cap() { return Math.min(BASE_TRAY, this.target + 2); },   // ...and at most this (early levels stay gentle)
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
    const parts = chunks.map((c, k) => ({ kind: 'chunk', chunk: k, layer: 0, screws: [], cells: [], center: c.center, ch: c.ch, body: c.body }));
    const screws = [];
    const addScrew = (c, layer, part) => { hasScrew[c] = true; screwAt[c] = screws.length; if (part >= 0) parts[part].screws.push(screws.length); screws.push({ cell: c, layer, part }); };

    // Each piece's own screws: 1 for a small body piece, 2 for a big one; hand-made chunks get
    // 1 for a single block, 2 small, 3 big. If a piece rests on this one, one screw goes under it,
    // so the top piece always comes off first.
    chunks.forEach((ch, k) => {
      const own = cells.filter(c => c.owner === k);
      const want = ch.body ? (ch.voxels.length > 5 ? 2 : 1) : ch.voxels.length === 1 ? 1 : ch.voxels.length < 6 ? 2 : 3;
      for (const b of restsOn(model, k)) { const c = pick(own.filter(c => holds(model, c) && c.coveredBy[0] === b && !hasScrew[c.id]), rng); if (c) addScrew(c.id, 0, k); }
      const open = shuffle(own.filter(c => !c.coveredBy.length && !hasScrew[c.id]), rng);
      while (parts[k].screws.length < want && open.length) addScrew(open.pop().id, 0, k);
      if (!parts[k].screws.length) { const c = pick(own.filter(c => !hasScrew[c.id]), rng); if (c) addScrew(c.id, 0, k); }
    });
    if (parts.some(p => !p.screws.length)) return null;
    const chunkScrews = screws.length;
    const maxScrews = Math.floor(Math.min(cells.length * .7 + chunkScrews, cells.length) / 3) * 3;
    const S = Math.max(Math.ceil(chunkScrews / 3) * 3, Math.min(P.screws, maxScrews));

    // More screws straight into the pieces, wherever there's room (some hidden under other pieces)
    const free = shuffle(cells.map(c => c.id), rng);
    const underChunks = shuffle(cells.filter(c => c.coveredBy.length).map(c => c.id), rng);
    const addBody = (preferHidden) => {
      const src = preferHidden && underChunks.length ? underChunks : free;
      while (src.length) { const c = src.pop(); if (!hasScrew[c]) { addScrew(c, 0, cells[c].owner); return true; } }
      return src !== free ? addBody(false) : false;
    };
    // Some body screws go in first, so plates and chunks have something to hide.
    const early = Math.floor((S - chunkScrews - 2 * P.plates) * P.early);
    for (let k = 0; k < early; k++) addBody(rng() < .35);

    // A plate candidate: a w×h rectangle of open cells on one face plane, screwed at two opposite corners.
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
      // Likewise every piece it lies on needs a screw under it, so the piece can't drop away
      // first. Where one is missing, add it (on a free cell of that piece under the plate).
      const add = [];
      for (const k of new Set(rect.map(c => cells[c].owner))) {
        if (rect.some(c => screwAt[c] >= 0 && screws[screwAt[c]].part === k)) continue;
        const c = rect.find(c => cells[c].owner === k && !hasScrew[c] && !sc.includes(c) && !add.includes(c));
        if (c === undefined) return null;
        add.push(c);
      }
      const covers = rect.filter(c => hasScrew[c]).length;
      return { a, w, h, rect, layer, sc, covers, add };
    }
    let plates = 0;
    for (let tries = 0; plates < P.plates && tries < 300 && screws.length + 2 <= S - 3; tries++) {
      // best of a few candidates: prefer plates that cover screws (that is the puzzle)
      let best = null;
      for (let k = 0; k < 6; k++) { const c = candidate(); if (c && (!best || c.covers + rng() * .5 > best.covers)) best = c; }
      if (!best || screws.length + 2 + best.add.length > S - 3) continue;
      const { a, w, h, rect, layer, sc } = best;
      for (const c of best.add) addScrew(c, 0, cells[c].owner);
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
    const rng = mulberry32(seed), P = levelParams(L, seed), model = buildModel(P.model, P.pieces, rng);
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
      // Local search toward the band [target, cap] for a sensible player (greedyNeed):
      // hard enough, but finishable with the base tray without perfect play. A swap is kept
      // only if the witness still fits the tray and the level doesn't move away from the band.
      const off = g => g < P.target ? P.target - g : g > P.cap ? g - P.cap : 0;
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

  // GEN: bump when generate() changes, so a saved half-played level from an older version is restarted.
  const GEN = 4;
  return { GEN, BOX_SIZE, ACTIVE_BOXES, BASE_TRAY, NUM_COLORS, T, MODELS, levelParams, buildModel, holds, restsOn, generate, startState, clone,
    available, availableList, fallen, target, place, settle, step, won, movesLeft, solve, witnessNeed, greedyNeed };
})();
