/**
 * Valterra Capital - live updates across devices.
 *
 * There is no realtime socket any more: each open device polls its own
 * authenticated view on a short interval and re-reads through the normal API,
 * so nothing private is ever broadcast and every device converges on the
 * server copy within a few seconds.
 *
 * admin console : poll -> syncAdminFromSupabase() + redraw
 * investor      : poll -> refreshInvestorFromServer({ force: true })
 *
 * Polling pauses while the tab is hidden and resumes (with an immediate
 * refresh) when it becomes visible again.
 */
(function () {
  'use strict';

  const POLL_MS = { admin: 15000, investor: 10000, none: 30000 };
  const DEBOUNCE_MS = { admin: 1000, investor: 300 };

  let timer = null;
  let debounceTimer = null;
  let lastMode = 'none';
  let lastRunAt = 0;

  const currentMode = () => {
    if (typeof window.isAdminAuthenticated === 'function' && window.isAdminAuthenticated()) return 'admin';
    if (typeof window.isInvestorLoggedIn === 'function' && window.isInvestorLoggedIn()) return 'investor';
    return 'none';
  };

  const refreshNow = () => {
    const mode = currentMode();
    lastRunAt = Date.now();
    if (mode === 'admin' && window.syncAdminFromSupabase) {
      window.syncAdminFromSupabase()
        .then(() => window.refreshAdminViews && window.refreshAdminViews())
        .catch(() => {});
    } else if (mode === 'investor' && window.refreshInvestorFromServer) {
      window.refreshInvestorFromServer({ force: true }).catch(() => {});
    }
  };

  // Several changes in a burst collapse into one refresh.
  const scheduleRefresh = () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(refreshNow, DEBOUNCE_MS[currentMode()] || 300);
  };

  function tick() {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    const mode = currentMode();
    if (mode === 'none') return;
    // Skip a poll that would land right after a manual refresh.
    if (Date.now() - lastRunAt < 2000) return;
    refreshNow();
  }

  function reschedule() {
    clearInterval(timer);
    const mode = currentMode();
    lastMode = mode;
    timer = setInterval(tick, POLL_MS[mode] || POLL_MS.none);
  }

  window.valterraLiveSync = {
    ensure: reschedule,
    refresh: refreshNow,
    status: () => ({ mode: lastMode, polling: Boolean(timer) })
  };

  function start() {
    reschedule();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        reschedule();
        scheduleRefresh();
      }
    });
    window.addEventListener('online', () => { reschedule(); scheduleRefresh(); });
    window.addEventListener('valterra_bus_event', () => {
      if (currentMode() !== lastMode) reschedule();
      scheduleRefresh();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
