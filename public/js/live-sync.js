/**
 * Valterra Capital - live updates across devices (Supabase Realtime).
 *
 * The database bumps a row in public.sync_signals whenever shared data changes
 * (see sql/2026-11-25_realtime_sync.sql). The signal carries no data, only
 * "something in <scope> changed". On a signal each open device re-reads its
 * own view through the normal authenticated APIs, so nothing private is ever
 * broadcast and every device converges on the server copy within about a second.
 *
 *   admin console : any signal -> syncAdminFromSupabase() + redraw
 *   investor      : 'platform' signal or a change to their own profile row
 *                   -> refreshInvestorFromServer({ force: true })
 *
 * The polling in admin-service.js / auth-dashboard.js stays as a fallback.
 */
(function () {
  'use strict';

  // Admins hear about every investor's change, so they batch a little longer.
  const DEBOUNCE_MS = { admin: 1000, investor: 300 };
  const CHECK_MS = 5000;

  let channel = null;
  let channelKey = '';
  let timer = null;
  let ensuring = false;

  const client = () => (window.getSupabaseClient ? window.getSupabaseClient() : null);
  const configured = () => Boolean(window.isSupabaseConfigured && window.isSupabaseConfigured());

  const currentMode = () => {
    if (typeof window.isAdminAuthenticated === 'function' && window.isAdminAuthenticated()) return 'admin';
    if (typeof window.isInvestorLoggedIn === 'function' && window.isInvestorLoggedIn()) return 'investor';
    return 'none';
  };

  const refreshNow = () => {
    const mode = currentMode();
    if (mode === 'admin' && window.syncAdminFromSupabase) {
      window.syncAdminFromSupabase()
        .then(() => window.refreshAdminViews && window.refreshAdminViews())
        .catch(() => {});
    } else if (mode === 'investor' && window.refreshInvestorFromServer) {
      window.refreshInvestorFromServer({ force: true })
        .then(() => {
          if (window.renderTransactionsTable) window.renderTransactionsTable();
        })
        .catch(() => {});
    }
  };

  // Several signals in a burst (e.g. an approval touches the ledger and the
  // balance) collapse into one refresh.
  const scheduleRefresh = () => {
    clearTimeout(timer);
    timer = setTimeout(refreshNow, DEBOUNCE_MS[currentMode()] || 300);
  };

  const drop = (sb) => {
    if (channel && sb) {
      try { sb.removeChannel(channel); } catch (e) {}
    }
    channel = null;
  };

  async function ensureSubscription() {
    if (ensuring || !configured()) return;
    const sb = client();
    if (!sb || typeof sb.channel !== 'function') return;
    ensuring = true;
    try {
      const { data } = await sb.auth.getSession();
      const session = data && data.session;
      const mode = session ? currentMode() : 'none';
      const key = mode === 'none' ? 'none' : `${mode}:${session.user.id}`;
      if (key === channelKey && (channel || key === 'none')) return;

      drop(sb);
      channelKey = key;
      if (mode === 'none') return;

      if (sb.realtime && typeof sb.realtime.setAuth === 'function') {
        try { sb.realtime.setAuth(session.access_token); } catch (e) {}
      }

      const ch = sb.channel(`valterra-live-${mode}-${Math.random().toString(36).slice(2, 10)}`);
      if (mode === 'admin') {
        ch.on('postgres_changes', { event: '*', schema: 'public', table: 'sync_signals' }, scheduleRefresh);
      } else {
        ch.on('postgres_changes', { event: '*', schema: 'public', table: 'sync_signals', filter: 'scope=eq.platform' }, scheduleRefresh)
          .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles', filter: `id=eq.${session.user.id}` }, scheduleRefresh);
      }

      ch.subscribe((status) => {
        if (ch !== channel) return;
        if (status === 'SUBSCRIBED') {
          // (Re)connected: catch up on anything missed while offline.
          scheduleRefresh();
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          // Let the next check build a fresh channel.
          channelKey = '';
        }
      });
      channel = ch;
    } catch (e) {
      console.warn('Live sync notice:', e);
    } finally {
      ensuring = false;
    }
  }

  window.valterraLiveSync = {
    ensure: ensureSubscription,
    refresh: refreshNow,
    status: () => ({ key: channelKey, connected: Boolean(channel && channel.state === 'joined') })
  };

  function start() {
    const sb = client();
    if (sb && sb.auth && typeof sb.auth.onAuthStateChange === 'function') {
      sb.auth.onAuthStateChange(() => setTimeout(ensureSubscription, 0));
    }
    // Admin login is a console flag, not only a Supabase event, so also check
    // periodically (cheap: no network unless the signed-in identity changed).
    setInterval(ensureSubscription, CHECK_MS);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') ensureSubscription();
    });
    window.addEventListener('online', () => { channelKey = ''; ensureSubscription(); });
    window.addEventListener('valterra_bus_event', () => ensureSubscription());
    ensureSubscription();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
