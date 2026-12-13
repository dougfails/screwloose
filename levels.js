// Shared by both games (classic script): fixed puzzles per level number, a record of finished
// levels, and the level-select dialog. levelSeed/markDone/isDone are pure (tests use them).
const LEVELS = 1000;   // the campaign; Next keeps going past it as endless bonus levels

// Level L of a game is always the same puzzle: its seed comes from the level number.
// (Changing a generator changes every level, so bump that game's save key when you do.)
function levelSeed(game, L) {
  let h = (Math.imul(L, 0x9E3779B1) ^ (game === '3d' ? 0x5bd1e995 : 0x27d4eb2f)) >>> 0;
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d) >>> 0; h ^= h >>> 12; h = Math.imul(h, 0x297a2d39) >>> 0; h ^= h >>> 15;
  return h & 0x7fffffff;
}

// Finished levels are a string of '0'/'1' (index L-1): about 1 KB for all 1000.
const isDone = (done, L) => (done || '')[L - 1] === '1';
function markDone(done, L) {
  done = done || '';
  if (done.length < L) done = done.padEnd(L, '0');
  return done.slice(0, L - 1) + '1' + done.slice(L);
}
const doneCount = done => (done || '').split('').filter(c => c === '1').length;

// Level-select dialog. open(html) shows a card; close() hides it; go(L) starts level L.
function showLevelSelect({ current, done, open, close, go }) {
  if (!document.getElementById('ls-style')) {
    const st = document.createElement('style'); st.id = 'ls-style';
    st.textContent = `.lsel{margin-top:12px;width:100%;padding:10px;border-radius:12px;border:0;background:var(--ghost,rgba(255,255,255,.1));color:var(--text);font:600 15px inherit;-webkit-appearance:none;appearance:none;text-align:center}
.lgrid{display:grid;grid-template-columns:repeat(10,1fr);gap:4px;margin-top:10px}
.lgrid button{aspect-ratio:1;border:0;border-radius:7px;background:var(--ghost,rgba(255,255,255,.08));color:var(--text);font:700 11px ui-rounded,-apple-system,sans-serif;padding:0;min-width:0}
.lgrid button.d{background:rgba(70,167,88,.6)}
.lgrid button.cur{box-shadow:0 0 0 2px var(--accent) inset;color:var(--accent)}
.lgrid button:active{transform:scale(.9)}`;
    document.head.appendChild(st);
  }
  let page = Math.floor((Math.min(Math.max(current, 1), LEVELS) - 1) / 100);
  const draw = () => {
    let opts = '';
    for (let p = 0; p < LEVELS / 100; p++) {
      const a = p * 100 + 1, b = a + 99;
      let n = 0; for (let L = a; L <= b; L++) if (isDone(done, L)) n++;
      opts += `<option value="${p}" ${p === page ? 'selected' : ''}>Levels ${a}–${b}${n ? ` · ${n} done` : ''}</option>`;
    }
    let grid = '';
    for (let L = page * 100 + 1; L <= page * 100 + 100; L++)
      grid += `<button data-l="${L}" class="${isDone(done, L) ? 'd' : ''}${L === current ? ' cur' : ''}">${L}</button>`;
    open(`<h2>Choose a level</h2><p>${doneCount(done)} of ${LEVELS} finished · green = done</p>
      <select class="lsel" id="ls-page">${opts}</select><div class="lgrid" id="ls-grid">${grid}</div>
      <div class="row"><button class="ghost" id="ls-close">Close</button></div>`);
    document.getElementById('ls-page').onchange = e => { page = +e.target.value; draw(); };
    document.getElementById('ls-grid').onclick = e => { const b = e.target.closest('[data-l]'); if (b) { close(); go(+b.dataset.l); } };
    document.getElementById('ls-close').onclick = close;
  };
  draw();
}
