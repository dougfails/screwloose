// Light / dark theme, shared by every page (menu and both games). Load it in <head>, before the
// page's own <style>, so the page never flashes the wrong colours.
//   Theme.get()      'light' | 'dark' | 'auto' (follow the iPhone's appearance)   default 'light'
//   Theme.set(p)     choose one (saved for all pages)
//   Theme.current()  the theme in use now: 'light' | 'dark'
//   Theme.row()      Settings markup (a 3-way switch); Theme.bind(root) wires it up
// Pages read colours from CSS variables; this file holds the light values. A 'themechange' event
// fires on window when the theme in use changes.
(function () {
  const KEY = 'screwloose.theme';
  const mq = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : { matches: false };
  const get = () => { try { return localStorage.getItem(KEY) || 'light'; } catch (e) { return 'light'; } };
  const current = () => { const p = get(); return p === 'auto' ? (mq.matches ? 'dark' : 'light') : p; };
  let last = null;
  function apply() {
    const t = current();
    document.documentElement.dataset.theme = t;
    const m = document.querySelector('meta[name="theme-color"]');
    if (m) m.content = t === 'light' ? '#e9eef6' : '#1d2433';
    if (t !== last) { last = t; try { window.dispatchEvent(new CustomEvent('themechange', { detail: t })); } catch (e) {} }
  }
  if (mq.addEventListener) mq.addEventListener('change', () => { if (get() === 'auto') apply(); });

  const st = document.createElement('style');
  st.textContent = `
html[data-theme=light]{
  --bg1:#fbfcfe; --bg2:#d6deeb; --panel:rgba(40,60,100,.08);
  --text:#1f2633; --muted:#5e687a; --accent:#ffc53d;
  --card:#ffffff; --ghost:rgba(40,60,100,.08); --line:rgba(40,60,100,.1);
  --well:rgba(40,60,100,.09); --wellshadow:inset 0 2px 5px rgba(40,60,100,.18);
  --hole:rgba(40,60,100,.16); --holeshadow:inset 0 2px 4px rgba(40,60,100,.28);
  --slotline:rgba(40,60,100,.25); --emptybg:rgba(40,60,100,.05); --emptyline:rgba(40,60,100,.1);
  --scrim:rgba(60,72,96,.35); --toastbg:#2b3346; --toasttext:#ffffff; --lift:0 4px 10px rgba(40,60,100,.2);
  --statusbar:#7d8db0;
}
html[data-theme=light] body{color-scheme:light}
html[data-theme=light] .prog{color:#a86a00}
/* behind the iPhone status bar (its text stays white on the Home Screen app) */
html[data-theme=light] body::before{content:"";position:fixed;left:0;right:0;top:0;height:env(safe-area-inset-top);background:var(--statusbar);z-index:70;pointer-events:none}
.themeseg{display:flex;justify-content:space-between;align-items:center;padding:12px 4px;border-bottom:1px solid var(--line,rgba(255,255,255,.07));font-size:15px;text-align:left}
.themeseg span{display:flex;background:var(--ghost,rgba(255,255,255,.08));border-radius:10px;padding:2px}
.themeseg button{border:0;background:none;color:var(--text);font:600 13px inherit;font-family:inherit;padding:6px 10px;border-radius:8px}
.themeseg button.on{background:var(--accent);color:#1b1b1b}
`;
  document.head.appendChild(st);
  apply();

  window.Theme = {
    get, current,
    set(p) { try { localStorage.setItem(KEY, p); } catch (e) {} apply(); },
    row() {
      const p = get();
      return `<div class="themeseg">Theme<span>${[['light', 'Light'], ['dark', 'Dark'], ['auto', 'Auto']]
        .map(([k, n]) => `<button type="button" data-theme-pick="${k}" class="${p === k ? 'on' : ''}">${n}</button>`).join('')}</span></div>`;
    },
    bind(root) {
      root.querySelectorAll('[data-theme-pick]').forEach(b => b.onclick = () => {
        Theme.set(b.dataset.themePick);
        root.querySelectorAll('[data-theme-pick]').forEach(x => x.classList.toggle('on', x === b));
      });
    },
  };
})();
