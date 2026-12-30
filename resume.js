// Navigation belongs to the current browser history entry, never to a shared URL.
// Only opt-in view controls are saved. Supabase remains the source of identity and data.
window.LeagueResume = (() => {
  'use strict';
  const React = window.React;
  if (!React) return;
  const Scope = React.createContext(null);
  const views = new Set(['home','players','ratings','profile','booking','phoneCheck','memberRegister',
    'awaitingApproval','adminLogin','admin','progress']);
  const locationKey = () => location.pathname + location.search;
  const validId = value => typeof value === 'string' && /^[a-z0-9_-]{1,80}$/i.test(value);
  try { history.scrollRestoration = 'manual'; } catch { /* native fallback */ }

  function read(fromHistory = false) {
    // Typing the same address again is a fresh visit even if the browser kept its state.
    if (!fromHistory && performance.getEntriesByType?.('navigation')[0]?.type === 'navigate') return null;
    const saved = history.state;
    if (!saved?.appNav || saved.version !== 1 || !views.has(saved.view) ||
        saved.path !== locationKey() || window.LeagueAlertId?.() || (!fromHistory && window.__earlyNav)) return null;
    if (saved.owner && (!validId(saved.owner) || !['admin','progress','players'].includes(saved.view))) return null;
    if (['admin','progress'].includes(saved.view) && !saved.owner) return null;
    if (saved.game !== (new URLSearchParams(location.search).get('game') || null)) return null;
    return saved;
  }

  // Asynchronous rosters, profiles and fonts can increase the page height after mount.
  // Stop following the old position immediately when the user takes control.
  function followScroll(y) {
    let observer, timer;
    const events = ['pointerdown','keydown','touchstart','wheel'];
    const apply = () => window.scrollTo(0, y);
    function stop() {
      observer?.disconnect();
      clearTimeout(timer);
      events.forEach(event => window.removeEventListener(event, stop, true));
    }
    apply();
    if (y > 0 && window.ResizeObserver) {
      observer = new ResizeObserver(apply);
      observer.observe(document.body);
      events.forEach(event => window.addEventListener(event, stop, { capture:true, passive:true }));
      timer = setTimeout(stop, 15000);
    }
    return stop;
  }

  function usePage(view, game, owner, opening, nonce) {
    const synced = React.useRef(false);
    const page = React.useMemo(() => {
      const prev = read(synced.current);
      const match = prev && prev.view === view && prev.game === game && prev.owner === owner && !nonce;
      const data = match && prev.data && typeof prev.data === 'object' ? { ...prev.data } : {};
      const y = match && Number.isFinite(prev.y) ? Math.max(0,prev.y) : 0;
      return { data, y };
    }, [view,game,owner,nonce]);
    React.useLayoutEffect(() => {
      const url = new URL(location.href);
      const params = url.searchParams;
      if (game) params.set('game',game); else { params.delete('game'); params.delete('invite'); }
      if (view !== 'profile') params.delete('report');
      for (const name of ['ratings','profile']) {
        if (view === name) params.set(name,'1'); else params.delete(name);
      }
      const previous = history.state;
      const push = synced.current && (previous?.view !== view || previous?.game !== game || previous?.owner !== owner);
      const state = { appNav:true, version:1, path:url.pathname + url.search, view, game, owner,
        opening, data:page.data, y:page.y };
      try { history[push ? 'pushState' : 'replaceState'](state, '', url); }
      catch { /* A browser storage restriction must not break navigation. */ }
      synced.current = true;
      let timer;
      function save() {
        clearTimeout(timer); timer = null;
        if (state.path !== locationKey()) return;
        state.y = Math.round(window.scrollY);
        try { history.replaceState(state, ''); } catch { /* Best effort in private browsers. */ }
      }
      let lastScrollSave = -Infinity;
      function soon() {
        if (timer) return;
        // Capture an immediate refresh after a jump, then limit writes during a long scroll.
        const elapsed = performance.now() - lastScrollSave;
        const record = () => { lastScrollSave = performance.now(); save(); };
        if (elapsed >= 400) record();
        else timer = setTimeout(record,400-elapsed);
      }
      // Commit control changes before a reload can start, batching sibling layout effects.
      let queued = false;
      page.changed = () => {
        if (queued) return;
        queued = true;
        queueMicrotask(() => {
          queued = false;
          if (page.changed) save();
        });
      };
      const stop = followScroll(page.y);
      window.addEventListener('scroll', soon, { passive:true });
      // A second jump can occur inside the throttle window immediately before refresh.
      window.addEventListener('scrollend', save);
      window.addEventListener('pagehide', save);
      document.addEventListener('visibilitychange', save);
      return () => {
        stop();
        clearTimeout(timer);
        delete page.changed;
        window.removeEventListener('scroll', soon);
        window.removeEventListener('scrollend', save);
        window.removeEventListener('pagehide', save);
        document.removeEventListener('visibilitychange', save);
      };
    }, [page,opening]);
    return page;
  }

  function useState(key, initial) {
    const page = React.useContext(Scope);
    const [value, setValue] = React.useState(() => {
      const fallback = typeof initial === 'function' ? initial() : initial;
      const saved = page?.data[key];
      if (fallback === null) return validId(saved) ? saved : null;
      if (typeof saved !== typeof fallback || (typeof saved === 'string' && saved.length > 100)) return fallback;
      return saved;
    });
    React.useLayoutEffect(() => {
      if (page && page.data[key] !== value) {
        page.data[key] = value;
        page.changed?.();
      }
    }, [page,key,value]);
    return [value,setValue];
  }

  function useDetails(key) {
    const [open,setOpen] = useState(key,false);
    return { open, onToggle:e=>setOpen(e.currentTarget.open) };
  }
  return { read, usePage, useState, useDetails, Provider:Scope.Provider };
})();
