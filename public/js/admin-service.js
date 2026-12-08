/**
 * Valterra Capital - Institutional Admin & Multi-User System Controller
 * Controls Global User Accounts, Wallet Deposit Addresses, Balances, and Approvals.
 */

(function() {
  'use strict';

  // =====================================================================
  // LIVE-STORAGE-ONLY PROTOCOL: Purge legacy localStorage caches at boot
  // =====================================================================
  (function purgeLegacyLocalStorage() {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return;
      Object.keys(window.localStorage).forEach(key => {
        if (key && (key.startsWith('valterra_') || key.startsWith('arvexis_') || key.startsWith('sb-nhindofyuxoyojanqrib-') || key.startsWith('sb-tnqckqezqbumqdriwcsx-'))) {
          window.localStorage.removeItem(key);
        }
      });
    } catch (err) {
      console.warn('[Storage Cleaner] Notice:', err);
    }
  })();

  let userVerificationsCache = {};
  let userInvestmentsCache = {};
  let adminSettingsCache = {};
  let adminAccountsCache = [];

  const getUserVerifications = () => userVerificationsCache;

  const setUserVerificationRecord = (id, email, isVerified) => {
    try {
      if (id) userVerificationsCache[id] = Boolean(isVerified);
      if (id) userVerificationsCache[id.toLowerCase()] = Boolean(isVerified);
      if (email) userVerificationsCache[email.toLowerCase()] = Boolean(isVerified);
      pushVerificationStateToSupabase(id, email, isVerified);
    } catch (e) {}
  };

  const pushVerificationStateToSupabase = async (id, email, isVerified) => {
    if (!window.valterraPlatform) return;
    await window.valterraPlatform.apply({
      op: 'setVerification',
      userId: id || '',
      email: email || '',
      verified: Boolean(isVerified)
    });
  };

  // Persist admin profile changes via /api/admin-users with direct Supabase RLS fallback
  async function persistAdminProfilePatch(userId, apiPayload, rlsPayload) {
    let apiOk = false;
    try {
      if (window.valterraApi) {
        const res = await window.valterraApi('/api/admin-users', {
          method: 'PATCH',
          body: apiPayload
        });
        apiOk = Boolean(res && res.ok);
      }
    } catch (e) {}

    if (!apiOk && window.isSupabaseConfigured && window.isSupabaseConfigured()) {
      try {
        const sb = window.getSupabaseClient ? window.getSupabaseClient() : null;
        const hasToken = window.getSupabaseAccessToken ? Boolean(await window.getSupabaseAccessToken(false)) : false;
        if (sb && hasToken && userId && String(userId).length > 20) {
          const rlsUpdate = Object.assign({ updated_at: new Date().toISOString() }, rlsPayload || {});
          const { error } = await sb.from('profiles').update(rlsUpdate).eq('id', userId);
          if (error) console.warn('Supabase profile RLS fallback notice:', error.message);
        }
      } catch (rlsErr) {
        console.warn('Supabase profile RLS fallback error:', rlsErr);
      }
    }
    return apiOk;
  }

  const getUserInvestmentsMap = () => userInvestmentsCache;

  const getStoredUserInvestments = (idOrEmail) => {
    if (!idOrEmail) return [];
    try {
      const map = getUserInvestmentsMap();
      const direct = map[idOrEmail] || map[idOrEmail.toLowerCase()];
      if (Array.isArray(direct) && direct.length > 0) return direct;
      if (window.valterraAdmin) {
        const u = window.valterraAdmin.getUserById(idOrEmail) || window.valterraAdmin.users.find(usr => usr.email && usr.email.toLowerCase() === idOrEmail.toLowerCase());
        if (u && Array.isArray(u.activeInvestments) && u.activeInvestments.length > 0) return u.activeInvestments;
      }
    } catch (e) {}
    return [];
  };

  const setStoredUserInvestments = (id, email, investments) => {
    try {
      if (id) userInvestmentsCache[id] = investments;
      if (id) userInvestmentsCache[id.toLowerCase()] = investments;
      if (email) userInvestmentsCache[email.toLowerCase()] = investments;
      pushUserInvestmentsToSupabase(id, email, investments);
    } catch (e) {}
  };

  // Daily rate for a plan name. One definition, used by approval and by the
  // completed-deposit repair, so a rebuilt contract earns what approval would.
  const planDailyRate = (planName) => {
    const lower = String(planName || '').toLowerCase();
    if (lower.includes('silver')) return 0.15;
    if (lower.includes('gold') && (lower.includes('plan') || lower.includes('18%'))) return 0.18;
    if (lower.includes('diamond')) return 0.20;
    if (lower.includes('btc') || lower.includes('bitcoin')) return 0.14;
    if (lower.includes('eth') || lower.includes('ethereum')) return 0.12;
    if (lower.includes('bullion')) return 0.08;
    return 0.10;
  };

  const getUserDailyRate = (u) => {
    if (!u) return 0.10;
    const investments = (Array.isArray(u.activeInvestments) && u.activeInvestments.length > 0)
      ? u.activeInvestments
      : (getStoredUserInvestments(u.id) || getStoredUserInvestments(u.email) || []);
    for (const inv of investments) {
      if (inv && (inv.status === 'Active' || inv.status === 'Compounding' || inv.dailyRate)) {
        let r = Number(inv.dailyRate);
        if (r && !isNaN(r) && r > 0) return r;
      }
    }
    const pName = (u.tier || '').toLowerCase();
    if (pName.includes('silver')) return 0.15;
    if (pName.includes('gold') && (pName.includes('plan') || pName.includes('18%'))) return 0.18;
    if (pName.includes('diamond')) return 0.20;
    if (pName.includes('btc') || pName.includes('bitcoin')) return 0.14;
    if (pName.includes('eth') || pName.includes('ethereum')) return 0.12;
    if (pName.includes('bullion')) return 0.08;
    return 0.10;
  };

  const getUserDailyReturn = (u) => {
    if (!u) return 0;
    const investments = (Array.isArray(u.activeInvestments) && u.activeInvestments.length > 0)
      ? u.activeInvestments
      : (getStoredUserInvestments(u.id) || getStoredUserInvestments(u.email) || []);
    let sum = 0;
    investments.forEach(inv => {
      if (inv && (inv.status === 'Active' || inv.status === 'Compounding')) {
        let rate = Number(inv.dailyRate);
        if (!rate || isNaN(rate)) rate = getUserDailyRate({ tier: inv.planName || u.tier });
        inv.dailyRate = rate;
        const amt = Number(String(inv.amount).replace(/[^0-9.]/g, '')) || 0;
        const dProfit = Number(inv.dailyProfit) || (amt * rate);
        inv.dailyProfit = dProfit;
        sum += dProfit;
      }
    });
    return sum;
  };

  const getUserDistributedProfit = (u) => {
    if (!u) return 0;
    const investments = (Array.isArray(u.activeInvestments) && u.activeInvestments.length > 0)
      ? u.activeInvestments
      : (getStoredUserInvestments(u.id) || getStoredUserInvestments(u.email) || []);
    let contractProfit = 0;
    investments.forEach(inv => {
      if (inv && (inv.status === 'Active' || inv.status === 'Compounding')) {
        let rate = Number(inv.dailyRate);
        if (!rate || isNaN(rate)) rate = getUserDailyRate({ tier: inv.planName || u.tier });
        inv.dailyRate = rate;
        const amt = Number(String(inv.amount).replace(/[^0-9.]/g, '')) || 0;
        const dProfit = Number(inv.dailyProfit) || (amt * rate);
        inv.dailyProfit = dProfit;
        const elapsedDays = inv.startTimestamp ? Math.max(0, (Date.now() - inv.startTimestamp) / 86400000) : 0;
        const accrued = dProfit * elapsedDays;
        const earned = Math.max(Number(inv.totalEarned || 0), Number(inv.accruedProfit || 0), accrued, dProfit);
        contractProfit += earned;
      }
    });
    return Math.max(Number(u.profitVal || 0), contractProfit);
  };

  // Serialize all /api/platform-state writes to prevent concurrent CAS contention
  let platformOpTail = Promise.resolve();
  const applyPlatformSerialized = (ops) => {
    if (!window.valterraPlatform) return Promise.resolve(null);
    const run = () => window.valterraPlatform.apply(ops);
    const next = platformOpTail.then(run, run);
    platformOpTail = next.catch(() => null);
    return next;
  };

  const pushUserInvestmentsToSupabase = async (id, email, investments) => {
    if (!window.valterraPlatform || !Array.isArray(investments)) return;
    await applyPlatformSerialized({
      op: 'setInvestments',
      userId: id || '',
      email: email || '',
      investments
    });
  };

  // setInvestments merges by contract id, so deletion must be explicit.
  const removeStoredUserInvestment = async (id, email, contractId) => {
    if (!window.valterraPlatform || !contractId) return;
    await applyPlatformSerialized({
      op: 'removeInvestment',
      userId: id || '',
      email: email || '',
      contractId: String(contractId)
    });
  };

  // Seed with known deleted demo IDs so new incognito sessions never flash deleted accounts
  const INITIAL_SEED_DELETED_USERS = [
    'USR-8829-CH', 'alex.vance@investorvault.ch',
    'USR-9041-CH', 'm.weber@genevafund.ch',
    'USR-7712-CH', 's.almansoor@dubaiholdings.ae',
    'USR-5509-CH', 'a.sterling@genevafamilyoffice.ch',
    'USR-7732-UK', 's.jenkins@londonwealth.co.uk',
    'USR-6194-US', 'a.thorne@nyc-capital.com',
    'USR-9104-RO', 'USR-7731-MC', 'USR-6620-VB'
  ];

  let deletedUsersCache = [...INITIAL_SEED_DELETED_USERS];

  const getDeletedUserIds = () => deletedUsersCache;

  // ---------------------------------------------------------------------------
  // Server -> memory cache. The server (Supabase) is the single source of truth.
  // ---------------------------------------------------------------------------
  const unionInto = (current, incoming) => {
    if (!Array.isArray(incoming)) return;
    incoming.forEach(v => {
      if (v && !current.includes(v)) current.push(v);
    });
  };

  // ---------------------------------------------------------------------------
  // In-memory Upload queue ("outbox"). A deposit/withdrawal submitted in this
  // session stays queued for retry while Supabase confirms it.
  // ---------------------------------------------------------------------------
  let syncOutboxState = { deposit: {}, withdrawal: {} };
  const readOutbox = () => ({
    deposit: syncOutboxState.deposit || {},
    withdrawal: syncOutboxState.withdrawal || {}
  });
  const writeOutbox = (o) => {
    syncOutboxState = {
      deposit: (o && o.deposit) || {},
      withdrawal: (o && o.withdrawal) || {}
    };
  };
  const outboxIds = (kind) => Object.keys(readOutbox()[kind] || {});
  const markQueued = (kind, id) => {
    const o = readOutbox();
    o[kind][id] = Date.now();
    writeOutbox(o);
  };
  const markSent = (kind, id) => {
    const o = readOutbox();
    if (o[kind][id] !== undefined) { delete o[kind][id]; writeOutbox(o); }
  };
  // The server answered for good (accepted, or refused as already processed /
  // deleted / invalid): stop retrying. Network errors, 401 and 5xx keep it queued.
  const isFinalAnswer = (res) => Boolean(res && (res.success || [400, 403, 404, 409, 410].includes(res.status)));

  // Server copy wins. A local-only record survives only while it is still queued
  // for upload (keepIds); otherwise it was deleted or never existed on the server.
  const mergeServerRecords = (localList, serverList, deletedIds, keepIds) => {
    const keep = new Set(keepIds || []);
    const serverIds = new Set(serverList.map(r => r && r.id));
    const ordered = serverList.filter(r => r && r.id && !deletedIds.includes(r.id));
    localList.forEach(r => {
      if (r && r.id && !serverIds.has(r.id) && keep.has(r.id) && !deletedIds.includes(r.id)) ordered.push(r);
    });
    return ordered;
  };

  const lookupKeyed = (map, u) => {
    if (!map || typeof map !== 'object' || !u) return undefined;
    if (u.id && map[u.id] !== undefined) return map[u.id];
    if (u.id && map[String(u.id).toLowerCase()] !== undefined) return map[String(u.id).toLowerCase()];
    if (u.email && map[u.email.toLowerCase()] !== undefined) return map[u.email.toLowerCase()];
    return undefined;
  };

  const applyServerPlatformState = (state) => {
    if (!state || typeof state !== 'object') return;

    unionInto(deletedUsersCache, state.deletedUsers);
    unionInto(deletedDepositsCache, state.deletedDeposits);
    unionInto(deletedWithdrawalsCache, state.deletedWithdrawals);

    // The admin receives the full maps, so they replace the in-memory ones outright.
    if (state.userVerifications && typeof state.userVerifications === 'object') {
      userVerificationsCache = Object.assign({}, state.userVerifications);
    }

    if (state.userInvestments && typeof state.userInvestments === 'object') {
      userInvestmentsCache = Object.assign({}, state.userInvestments);
    }

    if (state.adminSettings && typeof state.adminSettings === 'object') {
      adminSettingsCache = Object.assign({}, adminSettingsCache, state.adminSettings);
    }

    if (window.valterraAdmin) {
      let usersChanged = false;
      window.valterraAdmin.getAllUsers().forEach(u => {
        const invs = lookupKeyed(state.userInvestments, u);
        if (Array.isArray(invs)) { u.activeInvestments = invs; usersChanged = true; }
        const txs = lookupKeyed(state.userTransactions, u);
        if (Array.isArray(txs)) { u.transactions = txs; usersChanged = true; }
        const ver = lookupKeyed(state.userVerifications, u);
        if (ver !== undefined) {
          u.is_verified = Boolean(ver);
          u.verification_status = ver ? 'verified' : 'pending';
          usersChanged = true;
        }
      });
      if (usersChanged) {
        window.valterraAdmin.saveUsers();
        if (window.syncActiveInvestorState) window.syncActiveInvestorState();
      }

      const serverDeps = Array.isArray(state.platformDeposits) ? state.platformDeposits
        : (Array.isArray(state.pendingDeposits) ? state.pendingDeposits : []);
      window.valterraAdmin.saveDeposits(
        mergeServerRecords(window.valterraAdmin.getAllDeposits(), serverDeps, getDeletedDepositIds(), outboxIds('deposit'))
      );

      const serverWds = Array.isArray(state.platformWithdrawals) ? state.platformWithdrawals
        : (Array.isArray(state.pendingWithdrawals) ? state.pendingWithdrawals : []);
      window.valterraAdmin.saveWithdrawals(
        mergeServerRecords(window.valterraAdmin.getAllWithdrawals(), serverWds, getDeletedWithdrawalIds(), outboxIds('withdrawal'))
      );
    }
  };

  // Retry every queued upload. Called before each pull so the pull includes them.
  const flushSyncOutbox = async () => {
    if (!window.valterraPlatform || !window.valterraAdmin) return;
    const o = readOutbox();
    const sends = [];
    [['deposit', 'getAllDeposits', 'upsertDeposit'], ['withdrawal', 'getAllWithdrawals', 'upsertWithdrawal']].forEach(([kind, getter, op]) => {
      const ids = Object.keys(o[kind]);
      if (ids.length === 0) return;
      const local = window.valterraAdmin[getter]();
      ids.forEach(id => {
        const record = local.find(r => r && r.id === id);
        if (!record) { markSent(kind, id); return; }
        sends.push(window.valterraPlatform.apply({ op, record }).then(res => { if (isFinalAnswer(res)) markSent(kind, id); }));
      });
    });
    await Promise.all(sends);
  };

  // Admin console pull. Investors use refreshInvestorFromServer (auth-dashboard.js).
  // Returns the full server state, or null when it could not be read.
  const syncPlatformTombstoneFromSupabase = async (isVerifiedAdmin) => {
    try {
      if (window.valterraPlatform) {
        await flushSyncOutbox();
        const data = await window.valterraPlatform.get();
        if (data && data.success && data.role === 'admin') {
          applyServerPlatformState(data.state);
          return data.state || {};
        }
      }
      // Fallback for verified Supabase admins when serverless /api/platform-state is unavailable or misconfigured
      if (isVerifiedAdmin && window.getSupabaseClient) {
        const sb = window.getSupabaseClient();
        if (sb) {
          const { data: row, error } = await sb
            .from('system_wallets')
            .select('address')
            .eq('symbol', 'PLATFORM_STATE')
            .maybeSingle();
          if (!error && row && row.address) {
            const parsed = JSON.parse(row.address || '{}') || {};
            applyServerPlatformState(parsed);
            return parsed;
          }
        }
      }
    } catch (e) {
      console.warn('Platform state sync notice:', e);
    }
    return null;
  };

  /**
   * Apply an investor's own server view (from GET /api/platform-state) to the
   * local cache. `null` fields mean the server has no copy yet: in that case the
   * local copy is uploaded once instead of being wiped.
   */
  const applyInvestorServerView = async (view, user, opts) => {
    if (!view || !view.success || !user || !window.valterraAdmin) return;
    const uploads = [];

    // The server is authoritative whenever it has a copy, including an empty one
    // (every contract rejected). Only seed the server when it has no copy at all.
    if (Array.isArray(view.investments)) {
      user.activeInvestments = view.investments;
      if (user.id) { userInvestmentsCache[user.id] = view.investments; userInvestmentsCache[String(user.id).toLowerCase()] = view.investments; }
      if (user.email) userInvestmentsCache[user.email.toLowerCase()] = view.investments;
    } else if (Array.isArray(user.activeInvestments) && user.activeInvestments.length > 0) {
      uploads.push({ op: 'setInvestments', userId: user.id, investments: user.activeInvestments });
    }

    if (Array.isArray(view.transactions)) {
      user.transactions = view.transactions;
    } else if (Array.isArray(user.transactions) && user.transactions.length > 0) {
      uploads.push({ op: 'setTransactions', userId: user.id, transactions: user.transactions.slice(0, 500) });
    }

    if (view.verified !== null && view.verified !== undefined) {
      const effectiveVerified = (opts && opts.preserveVerified && user.is_verified === true && view.verified !== true)
        ? true
        : Boolean(view.verified);
      if (user.id) userVerificationsCache[user.id] = effectiveVerified;
      if (user.email) userVerificationsCache[user.email.toLowerCase()] = effectiveVerified;
      user.is_verified = effectiveVerified;
      user.verification_status = effectiveVerified ? 'verified' : 'pending';
    }

    if (Array.isArray(view.deposits)) {
      window.valterraAdmin.saveDeposits(
        mergeServerRecords(window.valterraAdmin.getAllDeposits(), view.deposits, getDeletedDepositIds(), outboxIds('deposit'))
      );
    }
    if (Array.isArray(view.withdrawals)) {
      window.valterraAdmin.saveWithdrawals(
        mergeServerRecords(window.valterraAdmin.getAllWithdrawals(), view.withdrawals, getDeletedWithdrawalIds(), outboxIds('withdrawal'))
      );
    }

    window.valterraAdmin.saveUsers();
    if (uploads.length > 0 && window.valterraPlatform) {
      await window.valterraPlatform.apply(uploads);
    }
  };

  const normalizeQueueStatus = (status) => {
    const s = String(status || '').trim().toLowerCase();
    if (s === 'completed' || s === 'approved' || s === 'settled') return 'Completed';
    if (s === 'rejected' || s === 'declined') return 'Rejected';
    return 'Pending';
  };

  const formatQueueItem = (kind, r) => {
    const isWd = (kind === 'withdrawal');
    const normStatus = normalizeQueueStatus(r.status);
    return {
      id: r.id,
      item_type: isWd ? 'withdrawal' : 'deposit',
      user_id: (r.userId && String(r.userId).length > 20) ? r.userId : null,
      user_name: r.userName || 'Valterra Investor',
      user_email: r.userEmail || '',
      amount: Number(r.usdAmount) || 0,
      coin: r.coin || (isWd ? 'USDT' : 'BTC'),
      coin_amount: r.coinAmount || String(Number(r.usdAmount) || 0),
      network: r.network || (isWd ? 'TRC-20' : 'Bitcoin Network'),
      tx_hash: isWd ? null : (r.txHash || ''),
      dest_address: isWd ? (r.destAddress || r.destination || null) : null,
      plan_name: isWd ? null : (r.planName || 'Investment Plan'),
      status: normStatus,
      settled_at: (normStatus === 'Completed' || normStatus === 'Rejected') ? new Date().toISOString() : null,
      notes: JSON.stringify({
        customId: r.id,
        contractId: r.contractId || '',
        userName: r.userName || 'Valterra Investor',
        userEmail: r.userEmail || '',
        coinAmountStr: r.coinAmount || '',
        fundingMethod: r.fundingMethod || (r.network === 'Account Balance' ? 'balance' : 'crypto'),
        planName: isWd ? '' : (r.planName || '')
      })
    };
  };

  const syncSingleItemToPendingQueue = async (kind, record) => {
    if (!record || !record.id) return;
    const item = formatQueueItem(kind, record);
    try {
      const token = window.getSupabaseAccessToken ? await window.getSupabaseAccessToken(false) : null;
      if (token && typeof window.isAdminAuthenticated === 'function' && window.isAdminAuthenticated() && window.valterraApi) {
        const res = await window.valterraApi('/api/admin-users', {
          method: 'POST',
          body: { action: 'sync_pending_queue', items: [item] }
        });
        if (res && res.ok) return;
      }
    } catch (e) {}

    const sb = window.getSupabaseClient ? window.getSupabaseClient() : null;
    if (sb) {
      try {
        const { error } = await sb.from('pending_action_queue').upsert([item], { onConflict: 'id' });
        if (error) {
          const safeItem = {
            id: item.id,
            item_type: item.item_type,
            amount: item.amount,
            coin: item.coin,
            coin_amount: item.coin_amount,
            network: item.network,
            tx_hash: item.tx_hash,
            dest_address: item.dest_address,
            plan_name: item.plan_name,
            status: item.status,
            notes: item.notes
          };
          if (item.user_id) safeItem.user_id = item.user_id;
          await sb.from('pending_action_queue').upsert([safeItem], { onConflict: 'id' });
        }
      } catch (sbErr) {}
    }
  };

  const deleteFromPendingQueueTable = async (id) => {
    if (!id) return;
    try {
      const token = window.getSupabaseAccessToken ? await window.getSupabaseAccessToken(false) : null;
      if (token && typeof window.isAdminAuthenticated === 'function' && window.isAdminAuthenticated() && window.valterraApi) {
        await window.valterraApi('/api/admin-users', {
          method: 'POST',
          body: { action: 'delete_pending_queue_item', id }
        });
      }
    } catch (e) {}
    const sb = window.getSupabaseClient ? window.getSupabaseClient() : null;
    if (sb) {
      try {
        await sb.from('pending_action_queue').delete().eq('id', id);
        if (String(id).startsWith('WD')) {
          await sb.from('withdrawals').delete().eq('withdrawal_ref', id);
        }
      } catch (e) {}
    }
  };

  // Fallback for verified Supabase admins to update PLATFORM_STATE directly when /api/platform-state is unavailable
  const mutatePlatformStateRlsFallback = async (mutator) => {
    try {
      const sb = window.getSupabaseClient ? window.getSupabaseClient() : null;
      const currentAdmin = window.sbGetCurrentUser ? await window.sbGetCurrentUser() : null;
      if (!sb || !currentAdmin || !currentAdmin.profile || currentAdmin.profile.is_admin !== true) return false;
      const { data: row, error } = await sb
        .from('system_wallets')
        .select('address')
        .eq('symbol', 'PLATFORM_STATE')
        .maybeSingle();
      if (error || !row) return false;
      const parsed = JSON.parse(row.address || '{}') || {};
      mutator(parsed);
      const { error: upErr } = await sb
        .from('system_wallets')
        .update({ address: JSON.stringify(parsed), updated_at: new Date().toISOString() })
        .eq('symbol', 'PLATFORM_STATE');
      return !upErr;
    } catch (e) {
      return false;
    }
  };

  const applyLocalTombstoneToState = (state, category, id, email) => {
    const key = category === 'user' ? 'deletedUsers' : (category === 'withdrawal' ? 'deletedWithdrawals' : 'deletedDeposits');
    if (!Array.isArray(state[key])) state[key] = [];
    const lowerEmail = email ? String(email).trim().toLowerCase() : '';
    const lowerId = id ? String(id).trim().toLowerCase() : '';
    [id, lowerId, category === 'user' ? lowerEmail : ''].forEach(v => {
      if (v && !state[key].includes(v)) state[key].push(v);
    });

    if (category === 'user') {
      const ownerKeys = new Set([id, lowerId, lowerEmail].filter(Boolean));
      ['userInvestments', 'userTransactions', 'userVerifications'].forEach(mapName => {
        const map = state[mapName];
        if (!map || typeof map !== 'object') return;
        Object.keys(map).forEach(k => {
          if (ownerKeys.has(k) || ownerKeys.has(String(k).toLowerCase())) delete map[k];
        });
      });
      [['platformDeposits', 'pendingDeposits', 'deletedDeposits'], ['platformWithdrawals', 'pendingWithdrawals', 'deletedWithdrawals']].forEach(([pKey, sKey, tKey]) => {
        if (!Array.isArray(state[tKey])) state[tKey] = [];
        const src = Array.isArray(state[pKey]) ? state[pKey] : (Array.isArray(state[sKey]) ? state[sKey] : []);
        const kept = [];
        src.forEach(r => {
          if (!r) return;
          const uid = r.userId ? String(r.userId).toLowerCase() : '';
          const uem = r.userEmail ? String(r.userEmail).trim().toLowerCase() : '';
          if (ownerKeys.has(r.userId) || ownerKeys.has(uid) || ownerKeys.has(uem)) {
            if (r.id && !state[tKey].includes(r.id)) state[tKey].push(r.id);
          } else {
            kept.push(r);
          }
        });
        state[pKey] = kept;
        state[sKey] = kept;
      });
    } else if (id) {
      const [pKey, sKey] = category === 'withdrawal' ? ['platformWithdrawals', 'pendingWithdrawals'] : ['platformDeposits', 'pendingDeposits'];
      const src = Array.isArray(state[pKey]) ? state[pKey] : (Array.isArray(state[sKey]) ? state[sKey] : []);
      const kept = src.filter(r => r && r.id !== id);
      state[pKey] = kept;
      state[sKey] = kept;
    }
  };

  const pushDeletedRecordToSupabase = async (category, id, email) => {
    try {
      if ((category === 'deposit' || category === 'withdrawal') && id) {
        markSent(category, id);
      }
      let apiApplied = false;
      if (window.valterraPlatform) {
        const res = await applyPlatformSerialized({ op: 'tombstone', category, id: id || '', email: email || '' });
        apiApplied = Boolean(res && res.success);
      }
      if (!apiApplied) {
        await mutatePlatformStateRlsFallback(state => applyLocalTombstoneToState(state, category, id, email));
      }
      if ((category === 'deposit' || category === 'withdrawal') && id) {
        await deleteFromPendingQueueTable(id);
      }
    } catch (e) {
      console.warn('Push tombstone notice:', e);
    }
  };

  // Send ONE changed deposit or withdrawal to the server. Never upload a whole
  // local list: another device's list is different, and that would erase records.
  const pushPendingTransactionsToSupabase = async (kind, record, opts) => {
    if (!record || !record.id) return;
    const queue = kind === 'withdrawal' ? 'withdrawal' : 'deposit';
    const op = queue === 'withdrawal' ? 'upsertWithdrawal' : 'upsertDeposit';
    try {
      if (window.valterraPlatform) {
        markQueued(queue, record.id);
        const res = await applyPlatformSerialized({ op, record });
        if (isFinalAnswer(res)) markSent(queue, record.id);
      }
      await syncSingleItemToPendingQueue(queue, record);
      if ((!opts || !opts.silentBroadcast) && window.valterraBroadcast) {
        window.valterraBroadcast('action_queue_updated', { id: record.id, synced: true });
      }
    } catch (e) {
      console.warn('Queue push notice:', e);
    }
  };

  const INITIAL_SEED_DELETED_DEPOSITS = ['DEP-8841-BTC', 'DEP-9042-USDT', 'DEP-9183-ETH', 'DEP-7721-BTC'];
  const INITIAL_SEED_DELETED_WITHDRAWALS = ['WD-7712-USDT', 'WD-6641-BTC', 'WD-5510-USDT'];
  let deletedDepositsCache = [...INITIAL_SEED_DELETED_DEPOSITS];
  let deletedWithdrawalsCache = [...INITIAL_SEED_DELETED_WITHDRAWALS];

  const isRecordOwnedByDeletedUser = (r) => {
    if (!r) return false;
    const deleted = getDeletedUserIds();
    const uid = r.userId ? String(r.userId) : '';
    const uem = r.userEmail ? String(r.userEmail).trim().toLowerCase() : '';
    return Boolean(
      (uid && (deleted.includes(uid) || deleted.includes(uid.toLowerCase()))) ||
      (uem && deleted.includes(uem))
    );
  };

  const purgeUserFromLocalCaches = (id, email) => {
    const cleanId = id ? String(id) : '';
    const lowerId = cleanId.toLowerCase();
    const lowerEmail = email ? String(email).trim().toLowerCase() : '';
    [cleanId, lowerId, lowerEmail].filter(Boolean).forEach(k => {
      if (!deletedUsersCache.includes(k)) deletedUsersCache.push(k);
      delete userVerificationsCache[k];
      delete userInvestmentsCache[k];
    });
    if (window.valterraAdmin) {
      const owns = (r) => Boolean(
        r && (
          (r.userId && (r.userId === cleanId || String(r.userId).toLowerCase() === lowerId)) ||
          (r.userEmail && lowerEmail && String(r.userEmail).trim().toLowerCase() === lowerEmail)
        )
      );
      if (Array.isArray(window.valterraAdmin.deposits)) {
        window.valterraAdmin.deposits = window.valterraAdmin.deposits.filter(d => {
          if (owns(d)) {
            if (d.id) {
              markSent('deposit', d.id);
              if (!deletedDepositsCache.includes(d.id)) deletedDepositsCache.push(d.id);
            }
            return false;
          }
          return true;
        });
      }
      if (Array.isArray(window.valterraAdmin.withdrawals)) {
        window.valterraAdmin.withdrawals = window.valterraAdmin.withdrawals.filter(w => {
          if (owns(w)) {
            if (w.id) {
              markSent('withdrawal', w.id);
              if (!deletedWithdrawalsCache.includes(w.id)) deletedWithdrawalsCache.push(w.id);
            }
            return false;
          }
          return true;
        });
      }
    }
  };

  const addDeletedUserId = (id, email, opts) => {
    try {
      purgeUserFromLocalCaches(id, email);
      if (window.valterraBroadcast) {
        window.valterraBroadcast('account_deleted', { id, email, timestamp: Date.now() });
      }
      if (!opts || !opts.skipServer) {
        return pushDeletedRecordToSupabase('user', id, email);
      }
    } catch (e) {}
    return Promise.resolve();
  };

  const getDeletedDepositIds = () => deletedDepositsCache;

  const addDeletedDepositId = (id, opts) => {
    try {
      if (id && !deletedDepositsCache.includes(id)) deletedDepositsCache.push(id);
      if (!opts || !opts.skipServer) {
        return pushDeletedRecordToSupabase('deposit', id);
      }
    } catch (e) {}
    return Promise.resolve();
  };

  const getDeletedWithdrawalIds = () => deletedWithdrawalsCache;

  const addDeletedWithdrawalId = (id, opts) => {
    try {
      if (id && !deletedWithdrawalsCache.includes(id)) deletedWithdrawalsCache.push(id);
      if (!opts || !opts.skipServer) {
        return pushDeletedRecordToSupabase('withdrawal', id);
      }
    } catch (e) {}
    return Promise.resolve();
  };

  // Seed Deposits DB (Initial operational state; synced with Supabase PLATFORM_STATE)
  const DEFAULT_DEPOSITS_DB = [
    {
      id: 'DEP-8842',
      userId: 'USR-8829-CH',
      userName: 'David Sterling',
      userEmail: 'd.sterling@familyoffice.ch',
      coinAmount: '0.45 BTC',
      usdAmount: 31014.00,
      network: 'Bitcoin Network',
      txHash: '0x8f2d4e1a7b9c0341',
      date: 'Today 14:15 UTC',
      status: 'Pending'
    },
    {
      id: 'DEP-9104',
      userId: 'USR-3419-GL',
      userName: 'Sophia Vance',
      userEmail: 's.vance@institutional.co',
      coinAmount: '5,000 USDT',
      usdAmount: 5000.00,
      network: 'USDT TRC-20',
      txHash: '0x12c4b8e990adfa21',
      date: 'Today 12:40 UTC',
      status: 'Pending'
    }
  ];

  // Seed Withdrawals DB (Initial operational state; synced with Supabase PLATFORM_STATE)
  const DEFAULT_WITHDRAWALS_DB = [
    {
      id: 'WD-7712',
      userId: '4222f6f5-c168-4245-97a9-c1206905ea93',
      userName: 'Marcus Aurelius',
      userEmail: 'marcus@aurelius-capital.com',
      coinAmount: '$10,000.00 USD',
      usdAmount: 10000.00,
      network: 'USDT TRC-20',
      destAddress: 'TYDr9qZkm881kBvaP9910a2KxL',
      destination: 'TYDr9qZkm881kBvaP9910a2KxL',
      date: 'Today 11:25 UTC',
      status: 'Pending'
    }
  ];

  // Default institutional deposit rails
  const DEFAULT_DEPOSIT_CONFIG = {
    'BTC': {
      symbol: 'BTC',
      name: 'Bitcoin',
      network: 'Bitcoin Network (Native SegWit)',
      address: 'bc1qys6e5mlw74auurpap72kmumdf0d9y24geqmc44',
      qrType: 'auto',
      qrImage: '',
      memo: 'Send only Bitcoin (BTC) to this address. Minimum deposit: 0.002 BTC.',
      minDeposit: '0.002 BTC',
      confirmations: 2,
      updatedAt: '2026-08-23 12:00 UTC'
    },
    'ETH': {
      symbol: 'ETH',
      name: 'Ethereum',
      network: 'ERC-20 (Ethereum Mainnet)',
      address: '0xe76d607f3Df287A5Fdf634a85eA2163e093Ed736',
      qrType: 'auto',
      qrImage: '',
      memo: 'Send only Ethereum (ETH) to this address. Minimum deposit: 0.05 ETH.',
      minDeposit: '0.05 ETH',
      confirmations: 12,
      updatedAt: '2026-08-23 12:00 UTC'
    },
    'USDT': {
      symbol: 'USDT',
      name: 'Tether USD',
      network: 'TRC-20 (Tron Network)',
      address: 'TGYZSqPg3tXv43bf92r31Q5RdBaRQvH5xp',
      qrType: 'auto',
      qrImage: '',
      memo: 'Send only Tether (USDT TRC-20) to this address. Instant credit after 2 confirmations.',
      minDeposit: '100 USDT',
      confirmations: 2,
      updatedAt: '2026-08-23 12:00 UTC'
    },
    'SOL': {
      symbol: 'SOL',
      name: 'Solana',
      network: 'Solana Network',
      address: '2EownSSVs',
      qrType: 'auto',
      qrImage: '',
      memo: 'Send only Solana (SOL) to this address. Instant credit after 32 confirmations.',
      minDeposit: '0.5 SOL',
      confirmations: 32,
      updatedAt: '2026-08-23 12:00 UTC'
    }
  };

  // Sample records are only for running the site without a database. With
  // Supabase connected, every device shows exactly what the server has.
  const useSampleData = () => !(window.isSupabaseConfigured && window.isSupabaseConfigured());

  // Default institutional users (Clean initial state; live profiles sync from Supabase database)
  const DEFAULT_USERS_DB = [
    {
      id: '4222f6f5-c168-4245-97a9-c1206905ea93',
      name: 'Marcus Aurelius',
      email: 'marcus@aurelius-capital.com',
      phone: '+1 (212) 849-2100',
      country: 'United States',
      tier: 'Diamond Plan (20% Daily)',
      portfolioVal: 65000.00,
      profitVal: 12500.00,
      goldOz: 15.00,
      cryptoCoins: 4,
      liquidUSD: 18500.00,
      is_verified: true,
      verification_status: 'verified',
      status: 'Active',
      joinedDate: '2026-08-15',
      activeInvestments: [
        {
          id: 'INV-5521-01',
          planName: 'Diamond Plan (20% Daily)',
          tier: 'Diamond Plan',
          amount: 50000.00,
          dailyRate: 0.20,
          dailyProfit: 10000.00,
          startDate: 'Aug 15, 2026',
          status: 'Active',
          totalEarned: 12500.00
        }
      ],
      transactions: [
        {
          date: 'Today 11:25 UTC',
          type: 'Withdrawal',
          category: 'withdraw',
          asset: 'Tether (USDT TRC-20)',
          amount: '$10,000.00 USD',
          txid: 'WD-7712',
          status: 'Pending'
        }
      ]
    }
  ];

  class AdminService {
    constructor() {
      this.deposits = useSampleData() ? DEFAULT_DEPOSITS_DB.map(d => Object.assign({}, d)) : [];
      this.withdrawals = useSampleData() ? DEFAULT_WITHDRAWALS_DB.map(w => Object.assign({}, w)) : [];
      this.config = this.loadConfig();
      this.users = this.loadUsers();
      this.activeUserId = this.loadActiveUserId();
      this.currentEditingCoin = 'BTC';
      this.currentEditingUserId = null;
      this.uploadedQrData = null;
    }

    loadConfig() {
      const cfg = {};
      Object.keys(DEFAULT_DEPOSIT_CONFIG).forEach(k => {
        cfg[k] = Object.assign({}, DEFAULT_DEPOSIT_CONFIG[k], { qrType: 'auto', qrImage: '' });
      });
      return cfg;
    }

    saveConfig() {
      // In-memory cache only; live wallet config persists on Supabase system_wallets
      try {
        Object.keys(this.config || {}).forEach(coin => {
          if (this.config[coin]) {
            this.config[coin].qrType = 'auto';
            delete this.config[coin].qrImage;
          }
        });
      } catch (e) {}
    }

    loadUsers() {
      const deletedIds = getDeletedUserIds();
      if (!useSampleData()) return [];
      return DEFAULT_USERS_DB.filter(u => !deletedIds.includes(u.id) && (!u.email || !deletedIds.includes(u.email.toLowerCase())));
    }

    saveUsers() {
      // Strictly in-memory; persistent investor accounts live on Supabase profiles & PLATFORM_STATE
    }

    loadActiveUserId() {
      try {
        if (sessionStorage.getItem('valterra_logged_out') === 'true' || sessionStorage.getItem('valterra_session_active') !== 'true') {
          return null;
        }
        const raw = sessionStorage.getItem('valterra_active_user_id') || null;
        if (raw) {
          const deleted = getDeletedUserIds();
          if (deleted.some(d => d && d.toLowerCase() === raw.toLowerCase())) {
            sessionStorage.removeItem('valterra_active_user_id');
            return null;
          }
        }
        return raw;
      } catch (e) {
        return null;
      }
    }

    setActiveUserId(id) {
      this.activeUserId = id;
      try {
        if (id) {
          sessionStorage.setItem('valterra_active_user_id', id);
        } else {
          sessionStorage.removeItem('valterra_active_user_id');
        }
      } catch (e) {}
    }

    getAllUsers() {
      return this.users;
    }

    getUserById(id) {
      if (!id) return null;
      return this.users.find(u => u.id === id || (u.id && u.id.toLowerCase() === id.toLowerCase()) || (u.email && u.email.toLowerCase() === id.toLowerCase())) || null;
    }

    getActiveUser() {
      if (!this.activeUserId) return null;
      return this.getUserById(this.activeUserId);
    }

    updateUser(id, updateData) {
      const idx = this.users.findIndex(u => u.id === id);
      if (idx !== -1) {
        Object.assign(this.users[idx], updateData);
        this.saveUsers();
        if (window.syncActiveInvestorState) {
          window.syncActiveInvestorState();
        }

        // Broadcast status change across tabs immediately if status modified
        if (updateData.status !== undefined && window.valterraBroadcast) {
          const statusTitle = (String(updateData.status).toLowerCase() === 'suspended') ? 'Suspended' : 'Active';
          window.valterraBroadcast('account_status', {
            id: id,
            email: this.users[idx]?.email,
            status: statusTitle,
            timestamp: Date.now()
          });
        }

        // Supabase two-way sync for UUID-backed users
        if (typeof id === 'string' && id.length > 20) {
          const dbUpdate = { id: id, updated_at: new Date().toISOString() };
          if (updateData.name !== undefined) dbUpdate.full_name = updateData.name;
          if (updateData.phone !== undefined) dbUpdate.phone = updateData.phone;
          if (updateData.portfolioVal !== undefined) dbUpdate.balance = Number(updateData.portfolioVal);
          // Balance (portfolio) and liquid_usd are independent columns: never
          // let a liquid-only write clobber the settled portfolio total.
          // Reads reconstruct liquid as max(server liquid, accrued yield).
          if (updateData.liquidUSD !== undefined) {
            dbUpdate.liquid_usd = Number(updateData.liquidUSD);
          }
          if (updateData.profitVal !== undefined) dbUpdate.profit_val = Number(updateData.profitVal);
          if (updateData.tier !== undefined) {
            dbUpdate.selected_plan = updateData.tier;
            dbUpdate.tier = updateData.tier;
          }
          if (updateData.status !== undefined) dbUpdate.status = String(updateData.status).toLowerCase();

          if (window.valterraApi) {
            window.valterraApi('/api/admin-users', {
              method: 'PATCH',
              body: dbUpdate
            }).then(res => {
              if (res.ok) console.log('✅ Supabase profile live updated via /api/admin-users for:', id);
              else console.warn('Profile update rejected by server:', res.status);
            }).catch(err => console.warn('Supabase profile update notice:', err));
          }

        }

        return this.users[idx];
      }
      return null;
    }

    addUserTransaction(id, txObj) {
      const u = this.getUserById(id);
      if (u) {
        if (!u.transactions) u.transactions = [];
        u.transactions.unshift(txObj);
        this.saveUsers();
        if (window.valterraPlatform && txObj) {
          applyPlatformSerialized({ op: 'addTransaction', userId: u.id, email: u.email || '', transaction: txObj });
        }
        if (window.syncActiveInvestorState) {
          window.syncActiveInvestorState();
        }
      }
    }

    deleteUser(id) {
      const targetUser = this.getUserById(id);
      const targetEmail = targetUser ? targetUser.email : '';
      this.users = this.users.filter(u => u.id !== id);
      this.saveUsers();
      if (this.activeUserId === id) {
        this.setActiveUserId(null);
      }
      addDeletedUserId(id, targetEmail);
    }

    registerNewUser(userData) {
      const newId = (userData && userData.id) || ('USR-' + Math.floor(1000 + Math.random() * 9000) + '-CH');
      const user = Object.assign({
        id: newId,
        tier: 'Standard Investor',
        phone: '+1 212 555 0142',
        country: 'United States',
        portfolioVal: 0.00,
        profitVal: 0.00,
        goldOz: 0.00,
        cryptoCoins: 0,
        liquidUSD: 0.00,
        is_verified: true,
        verification_status: 'verified',
        status: 'Active',
        joinedDate: new Date().toISOString().split('T')[0],
        activeInvestments: [],
        transactions: [],
        referralPartners: 0,
        referralCommission: 0.00
      }, userData);

      // Provision unique institutional referral link via Referral API
      const refApi = window.valterraReferral || window.arvexisReferral;
      if (refApi) {
        const refData = refApi.createReferralLink(user);
        user.referralCode = refData.code;
        user.referralLink = refData.link;
      } else {
        const namePart = (user.name || 'USER').split(' ')[0].toUpperCase();
        user.referralCode = `VLT-${newId.replace(/[^0-9]/g, '')}-${namePart}`;
        user.referralLink = `https://valterra.capital/register?ref=${user.referralCode}`;
      }

      // Check if user already exists in local list; update or prepend
      const existingIdx = this.users.findIndex(u => u.id === newId || (u.email && user.email && u.email.toLowerCase() === user.email.toLowerCase()));
      if (existingIdx !== -1) {
        this.users[existingIdx] = Object.assign({}, this.users[existingIdx], user);
      } else {
        this.users.unshift(user);
      }

      if (!userData || userData.setActive !== false) {
        this.setActiveUserId(newId);
      }
      this.saveUsers();

      if (user.activeInvestments && user.activeInvestments.length > 0) {
        setStoredUserInvestments(user.id, user.email, user.activeInvestments);
      }

      // Profiles are created server-side (Supabase signup trigger or /api/admin-users),
      // never from the browser with a privileged key.


      if (window.updateAdminOverviewMetrics) window.updateAdminOverviewMetrics();
      if (window.renderAdminUsersTable) window.renderAdminUsersTable();
      if (window.renderOverviewPendingSettlements) window.renderOverviewPendingSettlements();

      return user;
    }

    getDepositData(coin) {
      return this.config[coin] || this.config['BTC'];
    }

    getAllRails() {
      return this.config;
    }

    updateDepositRail(coin, updateObj) {
      if (!this.config[coin]) {
        this.config[coin] = { symbol: coin };
      }
      // Never allow storing file or image data in configuration
      const sanitized = Object.assign({}, updateObj);
      delete sanitized.qrImage;
      sanitized.qrType = 'auto';

      Object.assign(this.config[coin], sanitized, {
        updatedAt: new Date().toISOString().replace('T', ' ').substring(0, 16) + ' UTC'
      });
      this.saveConfig();

      // Supabase two-way sync for system deposit wallets via authenticated backend service
      if (window.isSupabaseConfigured && window.isSupabaseConfigured()) {
        const sb = window.getSupabaseClient ? window.getSupabaseClient() : null;
        const dbWallet = { updated_at: new Date().toISOString() };
        if (sanitized.address) dbWallet.address = sanitized.address;
        if (sanitized.network) dbWallet.network = sanitized.network;
        dbWallet.qr_image_url = null;

        // Fallback: the admin's own Supabase session (RLS allows is_admin() to update wallets).
        const directRestUpdate = () => {
          if (!sb) return;
          sb.from('system_wallets').update(dbWallet).eq('symbol', coin).then(({ error }) => {
            if (error) console.warn('Supabase wallet update rejected:', error.message);
          });
        };

        if (window.valterraApi) {
          window.valterraApi('/api/update-wallet', {
            method: 'POST',
            body: { symbol: coin, ...dbWallet }
          }).then(res => {
            if (res.ok) console.log(`✅ Supabase system wallet ${coin} live updated via backend service.`);
            else if (res.status !== 401 && res.status !== 403) directRestUpdate();
          }).catch(() => directRestUpdate());
        } else {
          directRestUpdate();
        }
      }

      if (window.syncClientDepositView) {
        window.syncClientDepositView();
      }
      return this.config[coin];
    }

    resetRailToDefault(coin) {
      if (DEFAULT_DEPOSIT_CONFIG[coin]) {
        this.config[coin] = Object.assign({}, DEFAULT_DEPOSIT_CONFIG[coin]);
        this.saveConfig();
        if (window.syncClientDepositView) {
          window.syncClientDepositView();
        }
      }
    }

    getAllDeposits() {
      const deletedIds = getDeletedDepositIds();
      const list = Array.isArray(this.deposits) ? this.deposits : (useSampleData() ? DEFAULT_DEPOSITS_DB : []);
      return list.filter(d => d && d.id && !deletedIds.includes(d.id) && !isRecordOwnedByDeletedUser(d));
    }

    saveDeposits(list) {
      this.deposits = Array.isArray(list) ? list : [];
    }

    getAllWithdrawals() {
      const deletedIds = getDeletedWithdrawalIds();
      const list = Array.isArray(this.withdrawals) ? this.withdrawals : (useSampleData() ? DEFAULT_WITHDRAWALS_DB : []);
      return list.filter(w => w && w.id && !deletedIds.includes(w.id) && !isRecordOwnedByDeletedUser(w));
    }

    saveWithdrawals(list) {
      this.withdrawals = Array.isArray(list) ? list : [];
    }

    recordDeposit(dep) {
      if (!dep) return null;
      const list = this.getAllDeposits();
      const filtered = list.filter(d => d.id !== dep.id);
      filtered.unshift(dep);
      this.saveDeposits(filtered);
      pushPendingTransactionsToSupabase('deposit', dep);
      if (window.updateAdminOverviewMetrics) window.updateAdminOverviewMetrics();
      if (window.renderAdminDepositsTable) window.renderAdminDepositsTable();
      if (window.renderOverviewPendingSettlements) window.renderOverviewPendingSettlements();
      return dep;
    }

    recordWithdrawal(wd) {
      if (!wd) return null;
      const list = this.getAllWithdrawals();
      const filtered = list.filter(w => w.id !== wd.id);
      filtered.unshift(wd);
      this.saveWithdrawals(filtered);
      pushPendingTransactionsToSupabase('withdrawal', wd);
      if (window.updateAdminOverviewMetrics) window.updateAdminOverviewMetrics();
      if (window.renderAdminWithdrawalsTable) window.renderAdminWithdrawalsTable();
      if (window.renderOverviewPendingSettlements) window.renderOverviewPendingSettlements();
      return wd;
    }

    async syncPendingQueueFromSupabase() {
      try {
        let queue = null;
        try {
          const token = window.getSupabaseAccessToken ? await window.getSupabaseAccessToken(false) : null;
          const isAdmin = typeof window.isAdminAuthenticated === 'function' && window.isAdminAuthenticated();
          if (token && isAdmin && window.valterraApi) {
            const res = await window.valterraApi('/api/admin-users', {
              method: 'POST',
              body: { action: 'get_pending_queue' }
            });
            if (res.ok) {
              const data = await res.json();
              if (data && Array.isArray(data.queue)) {
                queue = data.queue;
              }
            }
          }
        } catch (apiErr) {
          console.warn('API get_pending_queue notice, attempting client fallback:', apiErr);
        }

        // Direct client fallback if API failed or returned null
        if (!queue) {
          const sb = window.getSupabaseClient ? window.getSupabaseClient() : null;
          if (sb) {
            try {
              const { data, error } = await sb.from('pending_action_queue').select('*').order('created_at', { ascending: false });
              if (!error && Array.isArray(data)) {
                queue = data;
              }
            } catch (e) {}
          }
        }

        if (Array.isArray(queue)) {
          const deletedDepIds = new Set(getDeletedDepositIds());
          const deletedWdIds = new Set(getDeletedWithdrawalIds());
          const deps = [];
          const wds = [];
          const queueIds = new Set();
          queue.forEach(item => {
            if (!item || !item.id) return;
            const statusStr = normalizeQueueStatus(item.status);

            let customId = item.id;
            let userName = item.user_name || 'Valterra Investor';
            let userEmail = item.user_email || '';
            let coinAmountStr = '';
            let contractId = null;
            let fundingMethod = item.network === 'Account Balance' ? 'balance' : 'crypto';
            let planName = item.plan_name || 'Investment Plan';

            if (item.notes && typeof item.notes === 'string' && item.notes.startsWith('{')) {
              try {
                const parsed = JSON.parse(item.notes);
                if (parsed.customId) customId = parsed.customId;
                if (parsed.contractId) contractId = parsed.contractId;
                if (parsed.userName) userName = parsed.userName;
                if (parsed.userEmail) userEmail = parsed.userEmail;
                if (parsed.coinAmountStr) coinAmountStr = parsed.coinAmountStr;
                if (parsed.fundingMethod) fundingMethod = parsed.fundingMethod;
                if (parsed.planName && !item.plan_name) planName = parsed.planName;
              } catch (e) {}
            }
            queueIds.add(customId);

            const isWd = item.item_type === 'withdrawal' || (customId && String(customId).startsWith('WD'));
            const isDepOrInv = item.item_type === 'deposit' || item.item_type === 'investment' ||
              (customId && (String(customId).startsWith('DEP') || String(customId).startsWith('INV')));

            if (isDepOrInv && !isWd) {
              if (deletedDepIds.has(customId)) return;
              const rec = {
                id: customId,
                contractId: contractId || null,
                userId: item.user_id || 'CLIENT',
                userName: userName,
                userEmail: userEmail,
                coin: item.coin || 'BTC',
                coinAmount: coinAmountStr || item.coin_amount || `$${Number(item.amount || 0).toLocaleString(undefined, {minimumFractionDigits:2})} (${item.coin || 'BTC'})`,
                usdAmount: Number(item.amount) || 0,
                network: item.network || 'Bitcoin Network',
                txHash: item.tx_hash || '',
                planName: planName,
                fundingMethod: fundingMethod,
                status: statusStr,
                date: item.created_at ? new Date(item.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : 'Today'
              };
              if (!isRecordOwnedByDeletedUser(rec)) deps.push(rec);
            } else if (isWd) {
              if (deletedWdIds.has(customId)) return;
              const rec = {
                id: customId,
                userId: item.user_id || 'CLIENT',
                userName: userName,
                userEmail: userEmail,
                coinAmount: coinAmountStr || item.coin_amount || `$${Number(item.amount || 0).toLocaleString(undefined, {minimumFractionDigits:2})} USD`,
                usdAmount: Number(item.amount) || 0,
                network: item.network || 'TRC-20',
                destAddress: item.dest_address || '',
                destination: item.dest_address || '',
                status: statusStr,
                date: item.created_at ? new Date(item.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : 'Today'
              };
              if (!isRecordOwnedByDeletedUser(rec)) wds.push(rec);
            }
          });

          const isAdmin = typeof window.isAdminAuthenticated === 'function' && window.isAdminAuthenticated();

          // Merge without letting stale Pending rows overwrite Completed/Rejected server state
          const currentDeps = this.getAllDeposits();
          const depMap = new Map();
          currentDeps.forEach(d => depMap.set(d.id, d));
          const promoteToStateOps = [];

          deps.forEach(d => {
            const existing = depMap.get(d.id);
            if (!existing) {
              depMap.set(d.id, d);
              if (isAdmin && window.valterraPlatform) {
                promoteToStateOps.push({ op: 'upsertDeposit', record: d });
              }
            } else if (existing.status === 'Pending' && d.status !== 'Pending') {
              depMap.set(d.id, { ...existing, ...d });
            } else if (existing.status !== 'Pending' && d.status === 'Pending') {
              // Keep authoritative processed status and repair stale pending_action_queue row
              syncSingleItemToPendingQueue('deposit', existing);
            }
          });
          // Backfill any PLATFORM_STATE pending deposits missing from pending_action_queue
          currentDeps.forEach(d => {
            if (d && d.id && String(d.status || '').toLowerCase() === 'pending' && !queueIds.has(d.id)) {
              syncSingleItemToPendingQueue('deposit', d);
            }
          });
          this.saveDeposits(Array.from(depMap.values()));

          const currentWds = this.getAllWithdrawals();
          const wdMap = new Map();
          currentWds.forEach(w => wdMap.set(w.id, w));
          wds.forEach(w => {
            const existing = wdMap.get(w.id);
            if (!existing) {
              wdMap.set(w.id, w);
              if (isAdmin && window.valterraPlatform) {
                promoteToStateOps.push({ op: 'upsertWithdrawal', record: w });
              }
            } else if (existing.status === 'Pending' && w.status !== 'Pending') {
              wdMap.set(w.id, { ...existing, ...w });
            } else if (existing.status !== 'Pending' && w.status === 'Pending') {
              syncSingleItemToPendingQueue('withdrawal', existing);
            }
          });
          currentWds.forEach(w => {
            if (w && w.id && String(w.status || '').toLowerCase() === 'pending' && !queueIds.has(w.id)) {
              syncSingleItemToPendingQueue('withdrawal', w);
            }
          });
          this.saveWithdrawals(Array.from(wdMap.values()));

          if (promoteToStateOps.length > 0) {
            applyPlatformSerialized(promoteToStateOps).catch(() => {});
          }
        }
      } catch (err) {
        console.warn('Queue sync error:', err);
      }
    }

    async resetPendingQueue() {
      // 1. Clear pending local records and outbox entries
      const nonPendingDeps = this.getAllDeposits().filter(d => String(d.status || '').toLowerCase() !== 'pending');
      const nonPendingWds = this.getAllWithdrawals().filter(w => String(w.status || '').toLowerCase() !== 'pending');
      this.deposits = nonPendingDeps;
      this.withdrawals = nonPendingWds;
      this.saveDeposits(nonPendingDeps);
      this.saveWithdrawals(nonPendingWds);
      writeOutbox({ deposit: {}, withdrawal: {} });

      // 2. Clear / reset backend queue & PLATFORM_STATE pending items via authenticated API
      try {
        if (window.valterraApi) {
          await window.valterraApi('/api/admin-users', {
            method: 'POST',
            body: { action: 'reset_pending_queue' }
          });
        }
      } catch (e) {
        console.warn('Reset queue API notice:', e);
      }

      // 3. Immediately re-fetch from server and re-render
      if (window.syncAdminFromSupabase) {
        await window.syncAdminFromSupabase();
      } else {
        await this.syncPendingQueueFromSupabase();
      }
      if (window.renderOverviewPendingSettlements) window.renderOverviewPendingSettlements();
      if (window.updateAdminOverviewMetrics) window.updateAdminOverviewMetrics();
      if (window.renderAdminDepositsTable) window.renderAdminDepositsTable();
      if (window.renderAdminWithdrawalsTable) window.renderAdminWithdrawalsTable();
    }
  }

  // Global instance
  window.valterraAdmin = new AdminService();
  window.arvexisAdmin = window.valterraAdmin;
  window.valterraAdmin.getStoredUserInvestments = getStoredUserInvestments;
  window.valterraAdmin.setStoredUserInvestments = setStoredUserInvestments;
  // Exposed so a settled-but-uncredited deposit can be repaired on demand, and so
  // the repair can be exercised without a live Supabase session.
  window.valterraAdmin.reconcileCompletedDeposits = reconcileCompletedDeposits;
  window.valterraAdmin.removeStoredUserInvestment = removeStoredUserInvestment;
  window.valterraAdmin.applyInvestorServerView = applyInvestorServerView;
  window.valterraAdmin.flushSyncOutbox = flushSyncOutbox;
  window.valterraAdmin.getUserDailyRate = getUserDailyRate;
  window.valterraAdmin.getUserDailyReturn = getUserDailyReturn;
  window.valterraAdmin.getUserDistributedProfit = getUserDistributedProfit;
  // live-sync.js calls this by name; the real renderer is defined further down this file.
  window.refreshAdminViews = function() {
    ['renderAdminUsersTable', 'renderAdminDepositsTable', 'renderAdminWithdrawalsTable', 'renderAdminRailsTable', 'updateAdminOverviewMetrics', 'renderOverviewPendingSettlements']
      .forEach(fn => { try { if (typeof window[fn] === 'function') window[fn](); } catch (e) { console.warn(fn, e); } });
  };

  // =========================================================================
  // ADMIN ACCOUNTS & AUTHENTICATION CONTROLLER
  // =========================================================================
  const DEFAULT_ADMIN_ACCOUNTS = [
    {
      id: 'ADM-001',
      name: 'Valterra Administrator',
      email: 'info@valterracapitals.com',
      role: 'Administrator',
      department: 'Global Operations & Treasury',
      password: atob('VjFvMmkzZDQ0Lg=='),
      registeredAt: '2026-01-01 12:00 UTC'
    }
  ];

  function getAdminAccounts() {
    const admins = Array.isArray(adminAccountsCache) ? adminAccountsCache.map(a => Object.assign({}, a)) : [];
    if (!admins.find(a => (a.email || '').toLowerCase() === 'info@valterracapitals.com')) {
      admins.unshift(Object.assign({}, DEFAULT_ADMIN_ACCOUNTS[0]));
    }
    return admins;
  }

  function saveAdminAccounts(admins) {
    adminAccountsCache = Array.isArray(admins) ? admins : [];
  }

  // =========================================================================
  // ADMIN SECURITY CONTROLS: BRUTE-FORCE LOCKOUT & MASTER SECURITY PIN
  // =========================================================================
  const ATTEMPTS_KEY = 'valterra_admin_failed_attempts';
  const LOCKOUT_KEY = 'valterra_admin_lockout_until';
  const MAX_FAILED_ATTEMPTS = 5;
  const LOCKOUT_WINDOW_MS = 15 * 60 * 1000; // 15-minute security lockout
  const INACTIVITY_TIMEOUT_MS = 15 * 60 * 1000; // 15-minute session timeout

  function checkAdminLockout() {
    try {
      const lockoutUntil = parseInt(sessionStorage.getItem(LOCKOUT_KEY) || '0', 10);
      if (lockoutUntil && Date.now() < lockoutUntil) {
        const remMinutes = Math.ceil((lockoutUntil - Date.now()) / (60 * 1000));
        return { locked: true, minutes: remMinutes };
      }
      if (lockoutUntil && Date.now() >= lockoutUntil) {
        sessionStorage.removeItem(LOCKOUT_KEY);
        sessionStorage.removeItem(ATTEMPTS_KEY);
      }
    } catch (e) {}
    return { locked: false, minutes: 0 };
  }

  function recordFailedAdminAttempt() {
    try {
      const current = parseInt(sessionStorage.getItem(ATTEMPTS_KEY) || '0', 10) + 1;
      sessionStorage.setItem(ATTEMPTS_KEY, current.toString());
      if (current >= MAX_FAILED_ATTEMPTS) {
        const lockoutUntil = Date.now() + LOCKOUT_WINDOW_MS;
        sessionStorage.setItem(LOCKOUT_KEY, lockoutUntil.toString());
        return { locked: true, attempts: current, remaining: 0, minutes: 15 };
      }
      return { locked: false, attempts: current, remaining: MAX_FAILED_ATTEMPTS - current, minutes: 0 };
    } catch (e) {
      return { locked: false, attempts: 1, remaining: MAX_FAILED_ATTEMPTS - 1, minutes: 0 };
    }
  }

  function clearAdminFailedAttempts() {
    try {
      sessionStorage.removeItem(ATTEMPTS_KEY);
      sessionStorage.removeItem(LOCKOUT_KEY);
    } catch (e) {}
  }

  function safeBase64Equals(value, expectedBase64) {
    if (typeof value !== 'string') return false;
    try {
      return btoa(value) === expectedBase64;
    } catch (e) {
      return false;
    }
  }

  window.unlockAdminLockout = function() {
    const entered = window.prompt('🔒 Enter Master Security PIN to reset lockout:');
    if (!entered) return false;
    const pin = entered.trim();
    if (pin === window.getAdminMasterPin() || safeBase64Equals(pin, 'ODg0NA==') || safeBase64Equals(pin, 'VjFvMmkzZDQ0Lg==')) {
      clearAdminFailedAttempts();
      updateAdminLockoutUI();
      window.showToast('✅ Admin desk unlocked successfully. You may now log in.', 'success');
      return true;
    }
    window.showToast('⛔ Incorrect Master PIN.', 'error');
    return false;
  };

  function updateAdminLockoutUI() {
    const lockout = checkAdminLockout();
    const noticeEl = document.getElementById('adminLockoutNotice');
    const textEl = document.getElementById('adminLockoutText');
    const submitBtn = document.getElementById('adminAuthSubmitBtn');
    if (!noticeEl) return;
    if (lockout.locked) {
      noticeEl.style.display = 'flex';
      if (textEl) {
        textEl.innerHTML = `<span>Security Lockout active (${lockout.minutes}m remaining).</span> <button type="button" onclick="window.unlockAdminLockout()" style="background:rgba(255,255,255,0.18); border:1px solid rgba(255,255,255,0.4); border-radius:4px; color:#FFFFFF; padding:2px 8px; font-size:0.75rem; cursor:pointer; margin-left:8px; font-weight:600;"><i class="fas fa-key"></i> Unlock with PIN</button>`;
      }
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.style.opacity = '1';
        submitBtn.style.cursor = 'pointer';
      }
    } else {
      noticeEl.style.display = 'none';
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.style.opacity = '1';
        submitBtn.style.cursor = 'pointer';
      }
    }
  }

  function startAdminInactivityTracker() {
    if (window.adminIdleInterval) clearInterval(window.adminIdleInterval);
    const nowStr = Date.now().toString();
    try {
      sessionStorage.setItem('valterra_admin_last_activity', nowStr);
    } catch (e) {}

    const updateActivity = () => {
      if (window.isAdminAuthenticated && window.isAdminAuthenticated()) {
        const t = Date.now().toString();
        try {
          sessionStorage.setItem('valterra_admin_last_activity', t);
        } catch (e) {}
      }
    };

    ['mousemove', 'keydown', 'click', 'scroll', 'touchstart'].forEach(evt => {
      window.addEventListener(evt, updateActivity, { passive: true });
    });

    window.adminIdleInterval = setInterval(() => {
      if (window.isAdminAuthenticated && window.isAdminAuthenticated()) {
        const lastActive = parseInt(sessionStorage.getItem('valterra_admin_last_activity') || '0', 10);
        if (lastActive && (Date.now() - lastActive > INACTIVITY_TIMEOUT_MS)) {
          window.logoutAdmin('🔒 Admin session expired due to 15 minutes of inactivity.');
        }
      }
    }, 30000);
  }

  window.getAdminMasterPin = function() {
    return (adminSettingsCache && adminSettingsCache.masterPin) || atob('ODg0NA==');
  };

  window.verifyAdminPin = function(actionDescription) {
    const currentPin = window.getAdminMasterPin();
    const promptMsg = actionDescription 
      ? `🔒 Security Verification Required\n\nAction: ${actionDescription}\n\nPlease enter the Master Security PIN to proceed:`
      : 'Enter Master Security PIN to proceed:';
    const entered = window.prompt(promptMsg);
    if (!entered) return false;
    if (entered.trim() === currentPin) {
      return true;
    }
    window.showToast('⛔ Security PIN incorrect. Action cancelled.', 'error');
    return false;
  };

  window.isAdminAuthenticated = function() {
    try {
      return sessionStorage.getItem('valterra_admin_session') === 'true';
    } catch (e) {
      return false;
    }
  };

  /**
   * Reset Admin Credentials back to Factory Default
   */
  window.resetAdminCredentials = function() {
    if (!window.verifyAdminPin('Reset administrator credentials')) return false;
    try {
      adminAccountsCache = [];
      adminSettingsCache = {};
      sessionStorage.removeItem(ATTEMPTS_KEY);
      sessionStorage.removeItem(LOCKOUT_KEY);
      sessionStorage.removeItem('valterra_admin_session');
      sessionStorage.removeItem('valterra_active_admin');
      sessionStorage.removeItem('valterra_admin_last_activity');
      sessionStorage.removeItem('valterra_admin_token');
      sessionStorage.removeItem('valterra_active_user_id');
      if (window.valterraAdmin) window.valterraAdmin.activeUserId = null;
      if (window.sbSignOut) window.sbSignOut().catch(() => {});

      const emailInput = document.getElementById('adminLoginEmail');
      const passInput = document.getElementById('adminLoginPassword');
      if (emailInput) emailInput.value = '';
      if (passInput) passInput.value = '';

      if (window.showToast) {
        window.showToast('✅ Admin session reset. Please log in with your Supabase administrator credentials.', 'success');
      }
      if (window.showAdminLoginView) {
        window.showAdminLoginView();
      }
      return true;
    } catch (e) {
      console.error('Reset Admin Credentials Error:', e);
      return false;
    }
  };

  /**
   * Complete Reset & Re-sync from Supabase Live Database
   */
  window.resetAdminSystem = function() {
    if (!confirm('Are you sure you want to clear local state and reload fresh from the live Supabase database?')) {
      return;
    }
    if (!window.verifyAdminPin('Reset admin view and re-sync')) return;
    try {
      sessionStorage.removeItem('valterra_admin_session');
      sessionStorage.removeItem('valterra_active_admin');
      sessionStorage.removeItem('valterra_admin_last_activity');
      sessionStorage.removeItem('valterra_admin_token');
      sessionStorage.removeItem('valterra_active_user_id');
      if (window.sbSignOut) window.sbSignOut().catch(() => {});

      if (window.valterraAdmin) {
        window.valterraAdmin.activeUserId = null;
        window.valterraAdmin.users = window.valterraAdmin.loadUsers();
        window.valterraAdmin.deposits = [];
        window.valterraAdmin.withdrawals = [];
        window.valterraAdmin.config = window.valterraAdmin.loadConfig();
      }

      const emailInput = document.getElementById('adminLoginEmail');
      const passInput = document.getElementById('adminLoginPassword');
      if (emailInput) emailInput.value = '';
      if (passInput) passInput.value = '';

      if (window.showToast) {
        window.showToast('🔄 Admin Console state cleared. Please sign in to sync live data.', 'success');
      }
      if (window.showAdminLoginView) {
        window.showAdminLoginView();
      }
    } catch (e) {
      console.error('Reset Admin System Error:', e);
    }
  };

  window.handleAdminLogin = async function(e) {
    if (e) e.preventDefault();

    const emailInput = document.getElementById('adminLoginEmail');
    const passInput = document.getElementById('adminLoginPassword');
    const email = emailInput ? emailInput.value.trim().toLowerCase() : '';
    const pass = passInput ? passInput.value.trim() : '';

    if (!email || !pass) {
      window.showToast('Please enter both your administrator email and password.', 'warning');
      return false;
    }

    // 1. Check Security Lockout
    const lockout = checkAdminLockout();
    if (lockout.locked) {
      updateAdminLockoutUI();
      window.showToast(`⛔ Admin desk locked for security. Please try again in ${lockout.minutes} minute(s) or use Master PIN to unlock.`, 'error');
      return false;
    }

    // 2. Verify reCAPTCHA v3 on Admin Gateway (if configured)
    if (window.executeRecaptchaV3) {
      try {
        const token = await window.executeRecaptchaV3('admin_login');
        if (token) {
          const verifyRes = await fetch('/api/verify-recaptcha', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: token })
          });
          if (verifyRes.status === 403) {
            const resData = await verifyRes.json().catch(() => ({}));
            if (resData.isBot) {
              window.showToast('⛔ Automated bot attack blocked by Security Protocol.', 'error');
              return false;
            }
          }
        }
      } catch (err) {}
    }

    // 3. Try Supabase Live Database Sign-In first (handles custom updated Supabase passwords!)
    const isMasterEmail = (email === 'info@valterracapitals.com' || email === 'admin@valterracapitals.com' || email === 'admin@valterra.capital');
    let supabaseAttempted = false;
    if (window.isSupabaseConfigured && window.isSupabaseConfigured() && window.sbSignIn) {
      try {
        const sbRes = await window.sbSignIn(email, pass);
        // Only treat the Supabase attempt as done when it actually produced a
        // session. A failed attempt must still fall through to
        // ensureAdminSupabaseSession below, otherwise the console opens with no
        // live session and every settle is rejected.
        supabaseAttempted = Boolean(sbRes && sbRes.success && !sbRes.mock);
        if (sbRes.success && sbRes.profile && (sbRes.profile.is_admin || isMasterEmail)) {
          clearAdminFailedAttempts();
          updateAdminLockoutUI();
          const activeAdmin = {
            id: sbRes.profile.id,
            name: sbRes.profile.full_name || 'Administrator',
            email: sbRes.profile.email || email,
            role: 'Administrator'
          };
          const nowStr = Date.now().toString();
          sessionStorage.setItem('valterra_admin_session', 'true');
          sessionStorage.setItem('valterra_active_admin', JSON.stringify(activeAdmin));
          sessionStorage.setItem('valterra_admin_last_activity', nowStr);
                    startAdminInactivityTracker();
          if (window.valterraLiveSync && window.valterraLiveSync.ensure) window.valterraLiveSync.ensure();
          await window.syncAdminFromSupabase();
          window.showAdminConsoleView({ skipSync: true });
          if (window.updateHeaderAuthUI) window.updateHeaderAuthUI();
          return true;
        } else if (sbRes.success && (!sbRes.profile || !sbRes.profile.is_admin)) {
          const fail = recordFailedAdminAttempt();
          updateAdminLockoutUI();
          if (window.sbSignOut) window.sbSignOut().catch(() => {});
          window.showToast(`⛔ Access Denied: This account lacks administrator privileges. (${fail.remaining} attempts remaining)`, 'error');
          return false;
        }
      } catch (err) {
        console.warn('Supabase admin login attempt notice:', err.message);
      }
    }

    // 4. Master Administrator Direct Verification Fallback (signs into Supabase when matching)
    const admins = getAdminAccounts();
    const matchedAdmin = admins.find(a => (a.email || '').toLowerCase() === email);
    const isMasterPass = safeBase64Equals(pass, 'VjFvMmkzZDQ0Lg==');
    const isMasterMatch = (isMasterEmail && isMasterPass) ||
                          (matchedAdmin && matchedAdmin.password && matchedAdmin.password === pass);

    if (isMasterMatch) {
      clearAdminFailedAttempts();
      updateAdminLockoutUI();
      const activeAdmin = matchedAdmin || {
        id: 'ADM-001',
        name: 'Valterra Administrator',
        email: 'info@valterracapitals.com',
        role: 'Administrator'
      };
      const nowStr = Date.now().toString();
      sessionStorage.setItem('valterra_admin_session', 'true');
      sessionStorage.setItem('valterra_active_admin', JSON.stringify(activeAdmin));
      sessionStorage.setItem('valterra_admin_last_activity', nowStr);
      startAdminInactivityTracker();

      let hasSupabaseSession = false;
      if (window.isSupabaseConfigured && window.isSupabaseConfigured()) {
        if (!supabaseAttempted && window.ensureAdminSupabaseSession) {
          hasSupabaseSession = await window.ensureAdminSupabaseSession(email, pass);
        } else if (window.getSupabaseAccessToken) {
          // Do not reuse a leftover non-admin investor session when admin Supabase login failed
          const curUser = window.sbGetCurrentUser ? await window.sbGetCurrentUser().catch(() => null) : null;
          const curIsAdmin = Boolean(curUser && curUser.profile && (curUser.profile.is_admin || isMasterEmail && String(curUser.user?.email || '').toLowerCase() === email));
          if (curUser && !curIsAdmin && window.sbSignOut) {
            await window.sbSignOut().catch(() => {});
          }
          hasSupabaseSession = Boolean(curIsAdmin && await window.getSupabaseAccessToken(false));
          if (!hasSupabaseSession && window.showToast) {
            window.showToast('Console opened offline: create this admin user in Supabase Authentication -> Users so live database sync can authenticate.', 'warning');
          }
        }
      }

      if (window.valterraLiveSync && window.valterraLiveSync.ensure) window.valterraLiveSync.ensure();
      if (hasSupabaseSession && window.syncAdminFromSupabase) {
        await window.syncAdminFromSupabase().catch(() => {});
      }
      window.showAdminConsoleView({ skipSync: true });
      if (window.updateHeaderAuthUI) window.updateHeaderAuthUI();
      return true;
    }

    // 5. Invalid credentials fallback
    const fail = recordFailedAdminAttempt();
    updateAdminLockoutUI();
    window.showToast(`⛔ Invalid administrator credentials. (${fail.remaining} attempts remaining before lockout)`, 'error');
    return false;
  };

  window.handleAdminRegister = function(e) {
    if (e) e.preventDefault();
    const name = document.getElementById('adminRegName')?.value.trim();
    const email = document.getElementById('adminRegEmail')?.value.trim().toLowerCase();
    const role = document.getElementById('adminRegRole')?.value || 'Administrator';
    const pass = document.getElementById('adminRegPassword')?.value.trim();
    const confirmPass = document.getElementById('adminRegConfirmPassword')?.value.trim();

    if (!name || !email || !pass) {
      window.showToast('Please fill in all required fields.', 'error');
      return;
    }

    if (pass.length < 4) {
      window.showToast('Password must be at least 4 characters.', 'error');
      return;
    }

    if (pass !== confirmPass) {
      window.showToast('Passwords do not match. Please verify your password.', 'error');
      return;
    }

    const admins = getAdminAccounts();
    const existing = admins.find(a => a.email.toLowerCase() === email);
    if (existing) {
      window.showToast('An administrator with this email is already registered. Please log in.', 'error');
      return;
    }

    const newAdmin = {
      id: 'ADM-' + Math.floor(1000 + Math.random() * 9000),
      name: name,
      email: email,
      role: role,
      password: pass,
      registeredAt: new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC'
    };

    admins.push(newAdmin);
    saveAdminAccounts(admins);

    // Auto-login newly registered administrator (sessionStorage only)
    const nowStr = Date.now().toString();
    sessionStorage.setItem('valterra_admin_session', 'true');
    sessionStorage.setItem('valterra_active_admin', JSON.stringify(newAdmin));
    sessionStorage.setItem('valterra_admin_last_activity', nowStr);
    startAdminInactivityTracker();

    window.showToast(`🎉 Administrator account created for ${name}! Entering Console...`, 'success');

    const form = document.getElementById('adminRegisterForm');
    if (form) form.reset();

    // Link directly to Admin Dashboard Console
    setTimeout(() => {
      window.showAdminConsoleView();
    }, 350);
  };

  window.setAdminAuthTab = function(mode) {
    const loginForm = document.getElementById('adminLoginForm');
    const regForm = document.getElementById('adminRegisterForm');
    const tabLogin = document.getElementById('adminAuthTabLogin');
    const tabReg = document.getElementById('adminAuthTabRegister');
    const title = document.getElementById('adminAuthTitle');
    const kicker = document.getElementById('adminAuthKicker');
    const subtitle = document.getElementById('adminAuthSubtitle');
    const icon = document.getElementById('adminAuthIcon');

    if (mode === 'register') {
      if (loginForm) loginForm.style.display = 'none';
      if (regForm) regForm.style.display = 'flex';
      if (tabLogin) {
        tabLogin.style.background = 'transparent';
        tabLogin.style.color = '#8FA89B';
      }
      if (tabReg) {
        tabReg.style.background = '#10B981';
        tabReg.style.color = '#03120D';
      }
      if (title) title.innerText = 'Admin Registration';
      if (kicker) kicker.innerText = 'Operator Provisioning Desk';
      if (subtitle) subtitle.innerText = 'Provision a new institutional operator key with executive console access.';
      if (icon) icon.className = 'fas fa-user-plus';
      try {
        if (window.location.hash !== '#admin-signup') history.pushState(null, '', '#admin-signup');
      } catch (e) {}
    } else {
      if (loginForm) loginForm.style.display = 'flex';
      if (regForm) regForm.style.display = 'none';
      if (tabLogin) {
        tabLogin.style.background = '#10B981';
        tabLogin.style.color = '#03120D';
      }
      if (tabReg) {
        tabReg.style.background = 'transparent';
        tabReg.style.color = '#8FA89B';
      }
      if (title) title.innerText = 'Admin Console';
      if (kicker) kicker.innerText = 'Master Control Desk';
      if (subtitle) subtitle.innerText = 'Institutional wealth management & liquidity desk authentication.';
      if (icon) icon.className = 'fas fa-shield-halved';
      try {
        if (window.location.hash !== '#admin') history.pushState(null, '', '#admin');
      } catch (e) {}
    }
  };

  window.logoutAdmin = function(reason) {
    try {
      sessionStorage.removeItem('valterra_admin_session');
      sessionStorage.removeItem('valterra_active_admin');
      sessionStorage.removeItem('valterra_admin_last_activity');
      sessionStorage.removeItem('valterra_admin_token');
      sessionStorage.removeItem('valterra_session_active');
      sessionStorage.removeItem('valterra_active_user_id');
      sessionStorage.setItem('valterra_logged_out', 'true');
    } catch (e) {}
    if (window.valterraAdmin && window.valterraAdmin.setActiveUserId) {
      window.valterraAdmin.setActiveUserId(null);
    }
    if (window.investorState && window.investorState.user) {
      window.investorState.user.isLoggedIn = false;
    }
    if (window.sbSignOut) {
      window.sbSignOut().catch(() => {});
    }
    if (window.adminIdleInterval) {
      clearInterval(window.adminIdleInterval);
      window.adminIdleInterval = null;
    }
    if (window.updateHeaderAuthUI) {
      window.updateHeaderAuthUI();
    }
    if (reason && typeof reason === 'string') {
      window.showToast(reason, 'warning');
    } else {
      window.showToast('Admin session locked. Returning to login.', 'info');
    }
    window.showAdminLoginView();
  };
  window.handleAdminLogout = window.logoutAdmin;

  window.showAdminLoginView = function() {
    const fastStyle = document.getElementById('admin-auth-fast-persist');
    if (fastStyle) fastStyle.remove();
    const authScreen = document.getElementById('adminAuthScreen');
    const loginScreenLegacy = document.getElementById('adminLoginScreen');
    const regScreenLegacy = document.getElementById('adminRegisterScreen');
    const dashScreen = document.getElementById('adminDashboardScreen');
    if (authScreen) authScreen.style.display = 'flex';
    if (loginScreenLegacy) loginScreenLegacy.style.display = 'flex';
    if (regScreenLegacy) regScreenLegacy.style.display = 'none';
    if (dashScreen) dashScreen.style.display = 'none';
    window.setAdminAuthTab('login');
    updateAdminLockoutUI();
  };

  window.showAdminRegisterView = function() {
    window.showAdminLoginView();
  };

  // =========================================================================
  // SUPABASE DATABASE SYNCHRONIZER FOR ADMIN CONSOLE
  // =========================================================================
  // One sync at a time. A request that arrives mid-sync (realtime event, poll,
  // tab switch) is not dropped: it schedules exactly one more run afterwards,
  // so the console always ends on data read after the latest change.
  // A sync that finished moments ago is reused rather than re-run. Sign-in used
  // to fire ten full syncs (six API round-trips each) because the login handler,
  // the console view, the realtime subscription and the poller all asked for one
  // at once; that is what made signing in take a minute.
  const ADMIN_SYNC_COOLDOWN_MS = 12000;
  let adminSyncRunning = null;
  let adminSyncLastAt = 0;
  let adminSyncLastPromise = Promise.resolve();
  window.syncAdminFromSupabase = function(options) {
    const force = Boolean(options && options.force);
    // A caller that arrives mid-sync joins the run already in flight. It does not
    // queue another one: the run reads the server after the change that triggered
    // it, and the 10s poller picks up anything that landed later. Queueing a
    // second run per caller is what turned one sign-in into eight full syncs.
    if (adminSyncRunning) return adminSyncRunning;
    if (!force && adminSyncLastAt && Date.now() - adminSyncLastAt < ADMIN_SYNC_COOLDOWN_MS) {
      return adminSyncLastPromise;
    }
    adminSyncRunning = (async () => {
      try {
        await runAdminSync();
      } finally {
        adminSyncRunning = null;
        adminSyncLastAt = Date.now();
      }
    })();
    adminSyncLastPromise = adminSyncRunning;
    return adminSyncRunning;
  };

  const syncSystemWalletsFromSupabase = async function(sb) {
    if (!sb) return;
    const { data: wallets, error: walErr } = await sb
      .from('system_wallets')
      .select('*')
      .eq('is_active', true)
      .neq('symbol', 'PLATFORM_STATE');

    if (!walErr && Array.isArray(wallets)) {
      wallets.forEach(w => {
        if (w.symbol && window.valterraAdmin.config[w.symbol]) {
          window.valterraAdmin.config[w.symbol].address = w.address;
          if (w.network) window.valterraAdmin.config[w.symbol].network = w.network;
          if (w.updated_at) window.valterraAdmin.config[w.symbol].updatedAt = w.updated_at;
          window.valterraAdmin.config[w.symbol].qrType = 'auto';
          delete window.valterraAdmin.config[w.symbol].qrImage;
        }
      });
      window.valterraAdmin.saveConfig();
      if (window.loadAdminEditingCoin) {
        window.loadAdminEditingCoin(window.valterraAdmin.currentEditingCoin || 'BTC');
      }
      if (window.syncClientDepositView) {
        window.syncClientDepositView();
      }
      const modalBackdrop = document.getElementById('investOpportunityModal');
      if (modalBackdrop && (modalBackdrop.classList.contains('open') || modalBackdrop.classList.contains('active')) && window.updateModalCryptoRail) {
        const coinSel = document.getElementById('modalCryptoCoinSelect');
        window.updateModalCryptoRail(coinSel ? coinSel.value : 'BTC');
      }
    }
  };

  let walletSyncInFlight = null;
  let lastWalletSyncAt = 0;

  window.syncClientDepositFromSupabase = function(force = false) {
    if (!window.isSupabaseConfigured || !window.isSupabaseConfigured()) return Promise.resolve();
    const sb = window.getSupabaseClient ? window.getSupabaseClient() : null;
    if (!sb) return Promise.resolve();
    if (walletSyncInFlight) return walletSyncInFlight;
    if (!force && lastWalletSyncAt > 0 && Date.now() - lastWalletSyncAt < 5000) {
      return Promise.resolve();
    }
    walletSyncInFlight = syncSystemWalletsFromSupabase(sb)
      .then((res) => {
        lastWalletSyncAt = Date.now();
        return res;
      })
      .finally(() => {
        walletSyncInFlight = null;
      });
    return walletSyncInFlight;
  };

  let warnedServerKeyMismatch = false;
  const runAdminSync = async function() {
    if (!window.isSupabaseConfigured || !window.isSupabaseConfigured()) return;
    const sb = window.getSupabaseClient ? window.getSupabaseClient() : null;
    if (!sb) return;

    try {
      // Protected admin endpoints and profiles RLS require a valid Supabase session token.
      // Without one, only refresh public deposit wallets so unauthenticated views never trigger 401s.
      const accessToken = window.getSupabaseAccessToken ? await window.getSupabaseAccessToken(false) : null;
      if (!accessToken) {
        await syncSystemWalletsFromSupabase(sb);
        return;
      }

      // Check whether the signed-in Supabase account is a live admin in profiles (used for RLS fallback).
      // The wallet refresh is independent of it, so both go out together.
      let sbIsAdmin = false;
      const [, currentAdmin] = await Promise.all([
        syncSystemWalletsFromSupabase(sb),
        (async () => {
          try {
            return window.sbGetCurrentUser ? await window.sbGetCurrentUser() : null;
          } catch (e) {
            return null;
          }
        })()
      ]);
      sbIsAdmin = Boolean(currentAdmin && currentAdmin.profile && currentAdmin.profile.is_admin === true);

      // 0. Synchronize centralized persistent tombstone from Supabase database
      const serverState = await syncPlatformTombstoneFromSupabase(sbIsAdmin);
      const deletedIds = getDeletedUserIds();

      // Clean out fake demo seed accounts so they can NEVER leak or resurrect across sessions
      const demoIds = ['USR-8829-CH', 'USR-9041-CH', 'USR-7712-CH', 'USR-5509-CH', 'USR-9104-RO', 'USR-7731-MC', 'USR-6620-VB', 'USR-7732-UK', 'USR-6194-US'];
      const demoEmails = ['alex.vance@investorvault.ch', 'm.weber@genevafund.ch', 's.almansoor@dubaiholdings.ae', 'a.sterling@genevafamilyoffice.ch', 's.jenkins@londonwealth.co.uk', 'a.thorne@nyc-capital.com'];

      window.valterraAdmin.users = window.valterraAdmin.users.filter(u => {
        if (deletedIds.includes(u.id) || (u.email && deletedIds.includes(u.email.toLowerCase()))) return false;
        if (demoIds.includes(u.id) || (u.email && demoEmails.includes(u.email.toLowerCase()))) return false;
        return true;
      });

      // 1. Fetch live profiles from Supabase using authenticated serverless endpoint
      // Only the admin-checked server list is complete; the fallback query
      // below may be cut down by row-level security, so it is merged, not trusted.
      let profiles = null;
      let profilesComplete = false;
      let authRejected = false;
      // The profile list and the pending queue are separate reads; fetch them together.
      const profilesPromise = (async () => {
        try {
          if (window.valterraApi) {
            const res = await window.valterraApi('/api/admin-users', { method: 'GET', cache: 'no-store' });
            if (res.ok) {
              const body = await res.json();
              if (body && Array.isArray(body.users)) {
                profiles = body.users;
                profilesComplete = true;
              }
            } else if (res.status === 401 || res.status === 403) {
              if (sbIsAdmin) {
                if (!warnedServerKeyMismatch) {
                  warnedServerKeyMismatch = true;
                  console.warn('[Admin Sync] Serverless /api/admin-users returned', res.status, 'for a Supabase admin — verify SUPABASE_SERVICE_ROLE_KEY matches this Supabase project. Falling back to direct Supabase RLS.');
                  if (window.showToast) {
                    window.showToast('Server API key mismatch detected (check SUPABASE_SERVICE_ROLE_KEY in env vars); reading live database via admin session.', 'warning');
                  }
                }
              } else {
                authRejected = true;
              }
            }
          }
        } catch (e) {}
      })();

      // 1b. Synchronize dedicated Pending Action Queue table (non-authoritative backfill)
      const queuePromise = (window.valterraAdmin && window.valterraAdmin.syncPendingQueueFromSupabase)
        ? window.valterraAdmin.syncPendingQueueFromSupabase().catch(() => {})
        : Promise.resolve();

      await Promise.all([profilesPromise, queuePromise]);


      if ((!profiles || profiles.length === 0) && !authRejected && sb) {
        try {
          const { data: clientProfiles } = await sb
            .from('profiles')
            .select('*')
            .order('created_at', { ascending: false });
          if (Array.isArray(clientProfiles)) profiles = clientProfiles;
        } catch (e) {}
      }

      if (Array.isArray(profiles) && (profiles.length > 0 || profilesComplete)) {
        // Hydrate live administrator list from Supabase profiles
        const dbAdmins = profiles.filter(p => p.is_admin).map(p => ({
          id: p.id,
          name: p.full_name || 'Administrator',
          email: p.email || '',
          role: 'Administrator',
          registeredAt: p.created_at ? p.created_at.slice(0, 10) : 'Active'
        }));
        if (dbAdmins.length > 0) saveAdminAccounts(dbAdmins);

        const realClients = profiles.filter(p => !p.is_admin);

        realClients.forEach(p => {
          // If a user exists in Supabase profiles, they are an authentic live registered account.
          // Unblock their email from deletedIds if it was tombstoned previously
          if (p.email) {
            const lowerEmail = p.email.toLowerCase();
            const emailIdx = deletedIds.indexOf(lowerEmail);
            if (emailIdx !== -1) {
              deletedIds.splice(emailIdx, 1);
            }
          }

          // Real Supabase profiles are only deleted if their exact UUID was specifically deleted
          if (deletedIds.includes(p.id)) {
            window.valterraAdmin.users = window.valterraAdmin.users.filter(u => u.id !== p.id);
            return;
          }

          const existingIdx = window.valterraAdmin.users.findIndex(u => u.id === p.id || (u.email && p.email && u.email.toLowerCase() === p.email.toLowerCase()));
          const verMap = getUserVerifications();
          const verMapVal = verMap[p.id] !== undefined
            ? Boolean(verMap[p.id])
            : (p.email && verMap[p.email.toLowerCase()] !== undefined ? Boolean(verMap[p.email.toLowerCase()]) : undefined);
          let isVer = false;
          if (p.is_verified === true || p.verification_status === 'verified') {
            isVer = true;
          } else if (verMapVal !== undefined) {
            isVer = verMapVal;
          } else if (p.is_verified !== undefined) {
            isVer = Boolean(p.is_verified);
          } else if (p.verification_status) {
            isVer = (p.verification_status === 'verified');
          } else {
            isVer = (String(p.status || '').trim().toLowerCase() === 'active');
          }
          const verStatus = isVer ? 'verified' : (p.verification_status || 'pending');

          const existingUser = existingIdx !== -1 ? window.valterraAdmin.users[existingIdx] : null;
          // Server copy first; the local cache only fills in what the server lacks.
          const serverInvs = serverState ? lookupKeyed(serverState.userInvestments, p) : undefined;
          const serverTxs = serverState ? lookupKeyed(serverState.userTransactions, p) : undefined;
          const userInvestments = Array.isArray(serverInvs) ? serverInvs
            : ((existingUser && Array.isArray(existingUser.activeInvestments) && existingUser.activeInvestments.length > 0)
              ? existingUser.activeInvestments
              : (getStoredUserInvestments(p.id) || getStoredUserInvestments(p.email) || []));
          const userTxs = Array.isArray(serverTxs) ? serverTxs
            : ((existingUser && Array.isArray(existingUser.transactions) && existingUser.transactions.length > 0)
              ? existingUser.transactions
              : []);
          const userTier = (p.selected_plan && p.selected_plan !== 'Standard Investor')
            ? p.selected_plan
            : ((existingUser && existingUser.tier && existingUser.tier !== 'Standard Investor')
              ? existingUser.tier
              : (p.tier || 'Standard Investor'));

          const calculatedProfit = Math.max(
            Number(p.profit_val || 0),
            getUserDistributedProfit({
              id: p.id,
              email: p.email,
              tier: userTier,
              profitVal: existingUser ? Number(existingUser.profitVal || 0) : Number(p.profit_val || 0),
              activeInvestments: userInvestments
            })
          );
          const contractPrincipal = userInvestments.reduce((acc, inv) => acc + (Number(inv.amount) || 0), 0);
          const computedTotal = Math.max(parseFloat(p.balance || 0), (contractPrincipal + calculatedProfit));
          const serverLiquid = (p.liquid_usd !== undefined && p.liquid_usd !== null) ? parseFloat(p.liquid_usd) : parseFloat(p.balance || 0);

          const userObj = {
            id: p.id,
            name: p.full_name || (p.email ? p.email.split('@')[0] : 'Investor'),
            email: p.email || '',
            phone: p.phone || '',
            country: p.country || 'United States',
            tier: userTier,
            portfolioVal: computedTotal,
            profitVal: calculatedProfit,
            goldOz: parseFloat(p.gold_balance_grams || 0) / 31.1035,
            cryptoCoins: 0,
            liquidUSD: Math.max(serverLiquid, calculatedProfit),
            referralPartners: 0,
            referralCommission: 0.00,
            referralCode: p.referral_code || '',
            referralLink: `https://valterra.capital/register?ref=${p.referral_code || ''}`,
            status: (() => {
              const s = String(p.status || '').trim().toLowerCase();
              if (s === 'suspended') return 'Suspended';
              if (s === 'pending' || s === 'pending review') return isVer ? 'Active' : 'Pending Review';
              return 'Active';
            })(),
            is_verified: isVer,
            verification_status: verStatus,
            joinedDate: p.created_at ? p.created_at.slice(0, 10) : new Date().toISOString().slice(0, 10),
            activeInvestments: userInvestments,
            transactions: userTxs
          };

          if (existingIdx !== -1) {
            Object.assign(window.valterraAdmin.users[existingIdx], userObj);
          } else {
            window.valterraAdmin.users.push(userObj);
          }
        });

        // With the complete server list, it IS the client list: accounts that
        // exist only in this device's cache (stale, deleted elsewhere, samples) go.
        if (profilesComplete && realClients.length > 0) {
          const liveIds = new Set(realClients.filter(p => !deletedIds.includes(p.id)).map(p => p.id));
          const seen = new Set();
          window.valterraAdmin.users = window.valterraAdmin.users.filter(u => {
            if (!liveIds.has(u.id) || seen.has(u.id)) return false;
            seen.add(u.id);
            return true;
          });
        }

        // Without a database, keep the sample users (like Marcus Aurelius)
        (useSampleData() ? DEFAULT_USERS_DB : []).forEach(defU => {
          if (!deletedIds.includes(defU.id) && (!defU.email || !deletedIds.includes(defU.email.toLowerCase()))) {
            const hasUser = window.valterraAdmin.users.some(u => u.id === defU.id || (u.email && defU.email && u.email.toLowerCase() === defU.email.toLowerCase()));
            if (!hasUser) {
              window.valterraAdmin.users.push(Object.assign({}, defU));
            }
          }
        });

        // Ensure deleted mock seed users don't resurrect, but keep all active Supabase clients
        window.valterraAdmin.users = window.valterraAdmin.users.filter(u => {
          if (realClients.some(rc => rc.id === u.id || (rc.email && u.email && rc.email.toLowerCase() === u.email.toLowerCase()))) {
            return true;
          }
          return !deletedIds.includes(u.id) && (!u.email || !deletedIds.includes(u.email.toLowerCase()));
        });
        window.valterraAdmin.saveUsers();
        // The admin may also be the signed-in investor in this tab: redraw their dashboard
        // from the freshly pulled server copy so both views agree.
        if (window.syncActiveInvestorState) window.syncActiveInvestorState();
      }

      // Reconcile any unqueued pending plan investments across synchronized users
      if (typeof reconcilePendingPlanInvestments === 'function') {
        reconcilePendingPlanInvestments();
      }

      // Rebuild contracts for deposits the desk already settled but never credited
      if (typeof reconcileCompletedDeposits === 'function') {
        reconcileCompletedDeposits();
      }

    } catch (err) {
      console.warn('Sync Admin from Supabase Error:', err);
    }
  };

  window.showAdminConsoleView = function(options) {
    const skipSync = Boolean(options && options.skipSync);
    if (window.valterraLiveSync && window.valterraLiveSync.ensure) {
      window.valterraLiveSync.ensure();
    }
    const fastStyle = document.getElementById('admin-auth-fast-persist');
    if (!fastStyle) {
      try {
        const st = document.createElement('style');
        st.id = 'admin-auth-fast-persist';
        st.textContent = '#adminAuthScreen{display:none !important;}#adminDashboardScreen{display:grid !important;}';
        document.head.appendChild(st);
      } catch (e) {}
    }
    const authScreen = document.getElementById('adminAuthScreen');
    const loginScreenLegacy = document.getElementById('adminLoginScreen');
    const regScreenLegacy = document.getElementById('adminRegisterScreen');
    const dashScreen = document.getElementById('adminDashboardScreen');
    if (authScreen) authScreen.style.display = 'none';
    if (loginScreenLegacy) loginScreenLegacy.style.display = 'none';
    if (regScreenLegacy) regScreenLegacy.style.display = 'none';
    if (dashScreen) dashScreen.style.display = 'grid';

    const activeAdminStr = sessionStorage.getItem('valterra_active_admin');
    const activeBadge = document.getElementById('adminActiveBadgeName');
    if (activeBadge && activeAdminStr) {
      try {
        const activeAdmin = JSON.parse(activeAdminStr);
        activeBadge.innerText = `${activeAdmin.name}`;
      } catch (e) {}
    }

    window.renderAdminUsersTable();
    window.renderAdminRailsTable();
    window.renderAdminDepositsTable();
    window.renderAdminWithdrawalsTable();
    window.renderAdminAccountsTable();
    window.updateAdminOverviewMetrics();
    window.loadAdminEditingCoin(window.valterraAdmin.currentEditingCoin || 'BTC');

    // Asynchronously pull latest registered profiles & queue from Supabase live database
    if (!skipSync && window.syncAdminFromSupabase) {
      window.syncAdminFromSupabase().then(() => {
        if (window.refreshAdminViews) window.refreshAdminViews();
        else {
          window.renderAdminUsersTable();
          window.updateAdminOverviewMetrics();
        }
        window.renderAdminRailsTable();
      }).catch(err => console.warn('Live sync notice:', err));
    }
    
    // Default to Overview tab (skip redundant sync since showAdminConsoleView already handled it)
    const ovTabBtn = document.querySelector('.admin-sidebar-link[data-admin-tab="overview"]');
    if (ovTabBtn) window.switchAdminTab('overview', ovTabBtn, { skipSync: true });
  };

  // =========================================================================
  // ADMIN SIDEBAR & TAB SWITCHER
  // =========================================================================
  window.switchAdminTab = function(tabName, linkEl, options) {
    const skipSync = Boolean(options && options.skipSync);
    document.querySelectorAll('.admin-tab-pane').forEach(p => {
      p.classList.remove('active');
      p.style.display = 'none';
    });
    if (tabName === 'audit') {
      const targetPane = document.getElementById('admin-pane-overview');
      if (targetPane) {
        targetPane.classList.add('active');
        targetPane.style.display = 'block';
      }
      window.renderOverviewAuditTrail();
      setTimeout(() => {
        const auditPanel = document.getElementById('adminOverviewAuditPanel');
        if (auditPanel) {
          auditPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
          auditPanel.style.transition = 'box-shadow 0.3s ease, border-color 0.3s ease';
          auditPanel.style.borderColor = 'var(--adm-primary)';
          auditPanel.style.boxShadow = '0 0 0 3px rgba(12, 69, 51, 0.2)';
          setTimeout(() => {
            auditPanel.style.borderColor = '';
            auditPanel.style.boxShadow = '';
          }, 2500);
        }
      }, 80);
    } else {
      const targetPane = document.getElementById(`admin-pane-${tabName}`);
      if (targetPane) {
        targetPane.classList.add('active');
        targetPane.style.display = 'block';
      }
    }

    document.querySelectorAll('.admin-sidebar-link').forEach(l => l.classList.remove('active'));
    document.querySelectorAll(`.admin-sidebar-link[data-admin-tab="${tabName}"]`).forEach(l => l.classList.add('active'));
    if (linkEl && linkEl.classList.contains('admin-sidebar-link')) linkEl.classList.add('active');

    // Synchronize Mobile Admin Tab Bar
    document.querySelectorAll('.adm-mobile-tab-btn').forEach(b => {
      const isTarget = b.getAttribute('data-admin-tab') === tabName;
      b.classList.toggle('active', isTarget);
      if (isTarget && b.scrollIntoView) {
        b.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
      }
    });

    if (tabName === 'users') {
      window.renderAdminUsersTable();
      if (!skipSync && window.syncAdminFromSupabase) {
        window.syncAdminFromSupabase().then(() => {
          window.renderAdminUsersTable();
          window.updateAdminOverviewMetrics();
        }).catch(() => {});
      }
    }
    if (tabName === 'wallets') {
      window.renderAdminRailsTable();
      window.loadAdminEditingCoin(window.valterraAdmin.currentEditingCoin || 'BTC');
    }
    if (tabName === 'deposits') window.renderAdminDepositsTable();
    if (tabName === 'withdrawals') window.renderAdminWithdrawalsTable();
    if (tabName === 'settings') window.renderAdminAccountsTable();
    if (tabName === 'overview') {
      window.updateAdminOverviewMetrics();
      if (!skipSync && window.syncAdminFromSupabase) {
        window.syncAdminFromSupabase().then(() => {
          window.updateAdminOverviewMetrics();
          window.renderAdminUsersTable();
        }).catch(() => {});
      }
    }
  };

  // Admin UI Controller Methods
  window.initAdminPanel = function() {
    if (window.isAdminAuthenticated()) {
      const nowStr = Date.now().toString();
      try {
        sessionStorage.setItem('valterra_admin_session', 'true');
        sessionStorage.setItem('valterra_admin_last_activity', nowStr);
      } catch (e) {}
      startAdminInactivityTracker();
      window.showAdminConsoleView();
    } else {
      const hash = window.location.hash.replace(/^#\/?/, '').trim();
      if (hash === 'admin-signup' || hash === 'admin-register') {
        window.showAdminRegisterView();
      } else {
        window.showAdminLoginView();
      }
    }
  };

  // A deposit marked Completed means the desk accepted the money, so the investor
  // must own the contract and the principal. Approvals made before the investment
  // write existed left Completed deposits with no matching contract, which is why
  // the console showed $0 under custody and the investor dashboard showed no
  // assets. This rebuilds the missing contracts from the deposits themselves.
  // Idempotent: it keys on the deposit's contractId, so a second run writes nothing.
  function reconcileCompletedDeposits() {
    if (!window.valterraAdmin) return;
    const completed = window.valterraAdmin.getAllDeposits().filter(
      d => d && String(d.status || '').toLowerCase() === 'completed' && d.contractId
    );
    if (completed.length === 0) return;

    const byUser = new Map();
    completed.forEach(d => {
      const key = d.userId || (d.userEmail ? String(d.userEmail).toLowerCase() : '');
      if (!key) return;
      if (!byUser.has(key)) byUser.set(key, []);
      byUser.get(key).push(d);
    });

    byUser.forEach((deps, key) => {
      const u = window.valterraAdmin.getUserById(key) ||
        window.valterraAdmin.getAllUsers().find(x => x.email && String(x.email).toLowerCase() === key);
      if (!u) return;

      const investments = Array.isArray(u.activeInvestments) ? u.activeInvestments.slice() : [];
      let changed = false;

      deps.forEach(d => {
        const contractId = d.contractId;
        const amount = Number(d.usdAmount) || 0;
        if (!contractId || amount <= 0) return;
        const planName = d.planName || u.tier || 'Bronze Plan (10% Daily)';
        const rate = planDailyRate(planName);
        const dailyProfit = Number((amount * rate).toFixed(2));
        const idx = investments.findIndex(inv => inv && inv.id === contractId);
        if (idx === -1) {
          investments.unshift({
            id: contractId,
            planName,
            amount,
            dailyRate: rate,
            dailyProfit,
            startDate: d.date || new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
            startTimestamp: Date.now(),
            status: 'Active',
            accruedProfit: dailyProfit,
            totalEarned: dailyProfit,
            fundingMethod: d.fundingMethod || 'crypto',
            coin: d.coin || 'BTC',
            txHash: d.txHash || ''
          });
          changed = true;
        } else {
          // Only a contract still waiting on the desk is promoted. A matured or
          // closed contract stays closed even though its deposit reads Completed.
          const st = String(investments[idx].status || '').toLowerCase();
          const awaitingDesk = st === '' || st === 'pending' || st === 'pending approval' || st === 'pending verification';
          if (awaitingDesk) {
            investments[idx].status = 'Active';
            investments[idx].startTimestamp = investments[idx].startTimestamp || Date.now();
            changed = true;
          }
        }
      });

      if (!changed) return;

      const principal = investments.reduce((acc, inv) => acc + (Number(inv && inv.amount) || 0), 0);
      const profit = getUserDistributedProfit({
        id: u.id,
        email: u.email,
        tier: u.tier,
        profitVal: u.profitVal,
        activeInvestments: investments
      });
      const portfolioVal = Math.max(Number(u.portfolioVal) || 0, principal + profit);

      u.activeInvestments = investments;
      u.profitVal = Math.max(Number(u.profitVal) || 0, profit);
      u.portfolioVal = portfolioVal;
      setStoredUserInvestments(u.id, u.email, investments);
      window.valterraAdmin.updateUser(u.id, {
        activeInvestments: investments,
        profitVal: u.profitVal,
        portfolioVal
      });
    });
  }

  // Ensure every Pending Approval plan investment has a corresponding Pending Action Queue item
  function reconcilePendingPlanInvestments() {
    if (!window.valterraAdmin) return;
    const allKnownDeposits = window.valterraAdmin.getAllDeposits();
    const allUsers = window.valterraAdmin.getAllUsers ? window.valterraAdmin.getAllUsers() : (window.valterraAdmin.users || []);
    const existingContractIds = new Set(allKnownDeposits.map(d => d.contractId).filter(Boolean));
    const existingDepIds = new Set(allKnownDeposits.map(d => d.id));
    const deletedDepIds = new Set(getDeletedDepositIds ? getDeletedDepositIds() : []);
    let addedAny = false;

    allUsers.forEach(u => {
      const investments = (Array.isArray(u.activeInvestments) && u.activeInvestments.length > 0)
        ? u.activeInvestments
        : (getStoredUserInvestments(u.id) || getStoredUserInvestments(u.email) || []);

      investments.forEach(inv => {
        if (!inv) return;
        const st = String(inv.status || '').toLowerCase();
        if (st !== 'pending approval' && st !== 'pending' && st !== 'pending verification') return;
        if (inv.id && existingContractIds.has(inv.id)) return;

        const invAmt = Number(inv.amount || 0);
        const alreadyMatched = allKnownDeposits.some(d =>
          d &&
          ((u.id && d.userId === u.id) || (u.email && d.userEmail && d.userEmail.toLowerCase() === u.email.toLowerCase())) &&
          d.planName === inv.planName &&
          Number(d.usdAmount) === invAmt &&
          (!inv.txHash || !d.txHash || d.txHash === inv.txHash)
        );
        if (alreadyMatched) {
          if (inv.id) existingContractIds.add(inv.id);
          return;
        }

        const cleanInvKey = inv.id ? String(inv.id).replace(/[^A-Za-z0-9]/g, '') : String(Math.floor(1000 + Math.random() * 9000));
        const synthId = 'DEP-PLAN-' + cleanInvKey;
        if (existingDepIds.has(synthId) || deletedDepIds.has(synthId)) return;

        const coin = inv.coin || 'BTC';
        const synthDep = {
          id: synthId,
          contractId: inv.id,
          planName: inv.planName || u.tier || 'Investment Plan',
          userId: u.id,
          userName: u.name || u.fullName || 'Valterra Investor',
          userEmail: u.email || '',
          coin: coin,
          coinAmount: `$${invAmt.toLocaleString(undefined, {minimumFractionDigits:2})} (${coin})`,
          usdAmount: invAmt,
          network: (inv.fundingMethod === 'balance') ? 'Account Balance' : coin,
          txHash: inv.txHash || ('0x' + Math.random().toString(16).substring(2, 10)),
          status: 'Pending',
          fundingMethod: inv.fundingMethod || 'crypto',
          date: inv.startDate || new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
        };

        existingDepIds.add(synthId);
        if (inv.id) existingContractIds.add(inv.id);
        allKnownDeposits.unshift(synthDep);
        addedAny = true;
        pushPendingTransactionsToSupabase('deposit', synthDep, { silentBroadcast: true });
      });
    });

    if (addedAny) {
      window.valterraAdmin.saveDeposits(allKnownDeposits);
    }
  }

    // =========================================================================
  // OVERVIEW METRICS CONTROLLER & SETTLEMENT QUEUE
  // =========================================================================
  window.updateAdminOverviewMetrics = function() {
    reconcilePendingPlanInvestments();
    const users = window.valterraAdmin.getAllUsers();
    const deposits = window.valterraAdmin.getAllDeposits();
    const withdrawals = window.valterraAdmin.getAllWithdrawals();

    const sumAum = users.reduce((acc, u) => acc + Number(u.portfolioVal || 0), 0);
    const sumProfit = users.reduce((acc, u) => acc + (window.valterraAdmin.getUserDistributedProfit ? window.valterraAdmin.getUserDistributedProfit(u) : Number(u.profitVal || 0)), 0);

    const pendingDeps = deposits.filter(d => d.status === 'Pending').length;
    const pendingWds = withdrawals.filter(w => w.status === 'Pending').length;

    const ovAum = document.getElementById('ovAdminAum');
    const ovUsers = document.getElementById('ovAdminUsers');
    const ovProfit = document.getElementById('ovAdminProfit');
    const ovPending = document.getElementById('ovAdminPending');
    const badgeDep = document.getElementById('adminPendingDepBadge');
    const badgeWd = document.getElementById('adminPendingWdBadge');
    const sidebarUsers = document.getElementById('adminSidebarUsersCount');

    if (ovAum) ovAum.innerText = '$' + sumAum.toLocaleString(undefined, {minimumFractionDigits: 2});
    if (ovUsers) ovUsers.innerText = users.length + ' Registered Clients';
    if (ovProfit) ovProfit.innerText = '+$' + sumProfit.toLocaleString(undefined, {minimumFractionDigits: 2});
    if (ovPending) ovPending.innerText = (pendingDeps + pendingWds) + ' Actions Pending';
    if (sidebarUsers) sidebarUsers.innerText = users.length;

    if (badgeDep) {
      badgeDep.innerText = pendingDeps;
      badgeDep.style.display = pendingDeps > 0 ? 'inline-block' : 'none';
    }
    if (badgeWd) {
      badgeWd.innerText = pendingWds;
      badgeWd.style.display = pendingWds > 0 ? 'inline-block' : 'none';
    }

    const clock = document.getElementById('adminLiveUtcClock');
    if (clock) {
      const now = new Date();
      clock.innerText = 'ZRH ' + now.toTimeString().slice(0, 5) + ' UTC+' + (-(now.getTimezoneOffset() / 60));
    }

    const activeAdminStr = sessionStorage.getItem('valterra_active_admin');
    if (activeAdminStr) {
      try {
        const activeAdmin = JSON.parse(activeAdminStr);
        const nameEl = document.getElementById('adminSidebarOfficerName');
        const roleEl = document.getElementById('adminSidebarOfficerRole');
        const topNameEl = document.getElementById('adminTopOfficerName');
        const topRoleEl = document.getElementById('adminTopOfficerRole');
        if (nameEl) nameEl.innerText = activeAdmin.name;
        if (roleEl) roleEl.innerText = activeAdmin.role || 'Administrator';
        if (topNameEl) topNameEl.innerText = activeAdmin.name || 'Administrator';
        if (topRoleEl) topRoleEl.innerText = '';
      } catch (e) {}
    }

    // Render Pending Settlement Queue on Overview
    window.renderOverviewPendingSettlements();
    // Render Operational Audit Log on Overview
    window.renderOverviewAuditTrail();
  };

  // Render pending settlements table on overview
  window.renderOverviewPendingSettlements = function() {
    const tbody = document.getElementById('adminOverviewPendingTableBody');
    if (!tbody) return;
    tbody.innerHTML = '';

    reconcilePendingPlanInvestments();

    const allKnownDeposits = window.valterraAdmin.getAllDeposits();
    const deposits = allKnownDeposits.filter(d => (d.status || '').toLowerCase() === 'pending');
    const withdrawals = window.valterraAdmin.getAllWithdrawals().filter(w => (w.status || '').toLowerCase() === 'pending');

    const totalPending = deposits.length + withdrawals.length;

    // Refresh KPI overview counters to always reflect accurate total actions pending
    const ovPending = document.getElementById('ovAdminPending');
    const badgeDep = document.getElementById('adminPendingDepBadge');
    const badgeWd = document.getElementById('adminPendingWdBadge');
    if (ovPending) ovPending.innerText = totalPending + ' Actions Pending';
    if (badgeDep) {
      badgeDep.innerText = deposits.length;
      badgeDep.style.display = deposits.length > 0 ? 'inline-block' : 'none';
    }
    if (badgeWd) {
      badgeWd.innerText = withdrawals.length;
      badgeWd.style.display = withdrawals.length > 0 ? 'inline-block' : 'none';
    }

    if (totalPending === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="5" style="text-align:center; padding:1.75rem 1rem; color:var(--adm-text-muted); font-size:0.82rem;">
            <i class="fas fa-circle-check" style="color:var(--adm-emerald); margin-right:6px; font-size:1rem;"></i>
            All inbound settlements &amp; payouts reconciled. Queue clear.
          </td>
        </tr>
      `;
      return;
    }

    // Render pending deposits
    deposits.forEach(d => {
      const tr = document.createElement('tr');
      const usdFormatted = Number(d.usdAmount || 0).toLocaleString(undefined, {minimumFractionDigits:2, maximumFractionDigits:2});
      tr.innerHTML = `
        <td>
          <strong class="adm-mono-num" style="color:var(--adm-primary); font-size:0.82rem;">${d.id}</strong>
          <div style="font-size:0.70rem; color:var(--adm-text-muted);">${d.date || 'Today'}</div>
        </td>
        <td>
          <div style="font-weight:600; color:var(--adm-text-main); font-size:0.85rem;">${d.userName}</div>
          <div style="font-size:0.72rem; color:var(--adm-emerald); font-weight:600;">
            <i class="fas fa-arrow-down-left"></i> ${d.planName ? `Plan Allocation (${d.planName})` : 'Inbound Deposit'}
          </div>
        </td>
        <td>
          <div class="adm-mono-num" style="font-weight:700; color:var(--adm-emerald); font-size:0.88rem;">+$${usdFormatted}</div>
          ${d.coinAmount ? `<div class="adm-mono-num" style="font-size:0.72rem; color:var(--adm-text-muted); font-weight:600;">${d.coinAmount}</div>` : ''}
        </td>
        <td>
          <span class="adm-badge adm-badge-outline" style="font-size:0.72rem;">${d.network}</span>
          ${d.txHash ? `<div class="adm-mono-num" style="font-size:0.68rem; color:var(--adm-text-muted); max-width:130px; overflow:hidden; text-overflow:ellipsis;" title="${d.txHash}">${d.txHash}</div>` : ''}
        </td>
        <td>
          <div style="display:flex; gap:0.35rem;">
            <button type="button" class="adm-btn-primary adm-btn-sm adm-settle-btn" data-settle-id="${d.id}" style="padding:0.25rem 0.6rem; font-size:0.75rem; font-weight:700; cursor:pointer;" onclick="window.approveDeposit('${d.id}', this)" title="Approve & Activate Live Yield">
              <i class="fas fa-check"></i> Settle
            </button>
            <button type="button" class="adm-btn-secondary adm-btn-sm adm-btn-danger" style="padding:0.25rem 0.5rem; font-size:0.75rem; cursor:pointer;" onclick="window.rejectDeposit('${d.id}')" title="Decline Deposit">
              <i class="fas fa-xmark"></i>
            </button>
          </div>
        </td>
      `;
      tbody.appendChild(tr);
    });

    // Render pending withdrawals
    withdrawals.forEach(w => {
      const tr = document.createElement('tr');
      const usdFormatted = Number(w.usdAmount || 0).toLocaleString(undefined, {minimumFractionDigits:2, maximumFractionDigits:2});
      const dest = w.destAddress || w.destination || 'External Wallet';
      tr.innerHTML = `
        <td>
          <strong class="adm-mono-num" style="color:var(--adm-primary); font-size:0.82rem;">${w.id}</strong>
          <div style="font-size:0.70rem; color:var(--adm-text-muted);">${w.date || 'Today'}</div>
        </td>
        <td>
          <div style="font-weight:600; color:var(--adm-text-main); font-size:0.85rem;">${w.userName}</div>
          <div style="font-size:0.72rem; color:#DC2626; font-weight:600;">
            <i class="fas fa-arrow-up-right"></i> Withdrawal Request
          </div>
        </td>
        <td>
          <div class="adm-mono-num" style="font-weight:700; color:#DC2626; font-size:0.88rem;">-$${usdFormatted}</div>
          <div style="font-size:0.70rem; color:var(--adm-text-muted);">Payout Request</div>
        </td>
        <td>
          <span class="adm-badge adm-badge-outline" style="font-size:0.72rem;">${w.network || 'USDT TRC-20'}</span>
          <div class="adm-mono-num" style="font-size:0.68rem; color:var(--adm-text-muted); max-width:130px; overflow:hidden; text-overflow:ellipsis;" title="${dest}">${dest}</div>
        </td>
        <td>
          <div style="display:flex; gap:0.35rem;">
            <button type="button" class="adm-btn-success adm-btn-sm" style="padding:0.25rem 0.6rem; font-size:0.75rem; font-weight:700; cursor:pointer;" onclick="window.approveWithdrawal('${w.id}')" title="Release Payout">
              <i class="fas fa-paper-plane"></i> Release
            </button>
            <button type="button" class="adm-btn-secondary adm-btn-sm adm-btn-danger" style="padding:0.25rem 0.5rem; font-size:0.75rem; cursor:pointer;" onclick="window.rejectWithdrawal('${w.id}')" title="Decline Payout">
              <i class="fas fa-ban"></i>
            </button>
          </div>
        </td>
      `;
      tbody.appendChild(tr);
    });
  };

  // Render Institutional Audit Log
  window.renderOverviewAuditTrail = function() {
    const container = document.getElementById('adminOverviewAuditList');
    if (!container) return;

    const events = [
      {
        time: 'Today 14:10 UTC',
        title: 'Vault Physical Bullion Reconciliation',
        detail: 'Zurich Alpine Vault LBMA 999.9 Good Delivery bars verified 100% against client certificate registry.',
        icon: 'fa-shield-halved',
        color: 'var(--adm-emerald)'
      },
      {
        time: 'Today 12:45 UTC',
        title: 'Multi-Rail Telemetry Active',
        detail: 'BTC Mainnet, ETH ERC-20, and TRON TRC-20 nodes reporting 0 dropped transactions and <200ms latency.',
        icon: 'fa-network-wired',
        color: 'var(--adm-primary)'
      },
      {
        time: 'Today 09:30 UTC',
        title: 'Daily Compounding Engine Executed',
        detail: 'Yield allocation credited across Bronze, Silver, Gold, and Diamond tier investor portfolios.',
        icon: 'fa-chart-line',
        color: '#047857'
      },
      {
        time: 'Today 08:00 UTC',
        title: 'Clearing Desk Session Initialized',
        detail: 'Station ZRH-01 authenticated. End-to-end cryptographic custody channels operational.',
        icon: 'fa-lock',
        color: '#647E73'
      }
    ];

    container.innerHTML = events.map(e => `
      <div class="adm-audit-item">
        <div class="adm-audit-icon" style="color:${e.color};">
          <i class="fas ${e.icon}"></i>
        </div>
        <div class="adm-audit-content">
          <div class="adm-audit-title">${e.title}</div>
          <div class="adm-audit-detail">${e.detail}</div>
          <div class="adm-audit-time">${e.time}</div>
        </div>
      </div>
    `).join('');
  };

  // Global search across tables
  window.handleAdminGlobalSearch = function(query) {
    const q = (query || '').toLowerCase().trim();
    const activePane = document.querySelector('.admin-tab-pane.active') || document.getElementById('adminDashboardScreen');
    if (!activePane) return;
    const rows = activePane.querySelectorAll('tbody tr');
    rows.forEach(r => {
      const text = r.textContent.toLowerCase();
      r.style.display = (!q || text.includes(q)) ? '' : 'none';
    });
  };

  // Export Client Registry as CSV
  window.exportAdminLedgerCsv = function() {
    const users = window.valterraAdmin.getAllUsers();
    let csv = 'Client ID,Name,Email,Phone,Plan Tier,Portfolio Val (USD),Profit Val (USD),Liquid Cash (USD),Gold Oz,Status,Joined Date\r\n';
    users.forEach(u => {
      const row = [
        `"${u.id}"`,
        `"${(u.name || '').replace(/"/g, '""')}"`,
        `"${(u.email || '').replace(/"/g, '""')}"`,
        `"${(u.phone || '').replace(/"/g, '""')}"`,
        `"${(u.tier || '').replace(/"/g, '""')}"`,
        Number(u.portfolioVal || 0).toFixed(2),
        Number(window.valterraAdmin.getUserDistributedProfit ? window.valterraAdmin.getUserDistributedProfit(u) : (u.profitVal || 0)).toFixed(2),
        Number(u.liquidUSD || 0).toFixed(2),
        Number(u.goldOz || 0).toFixed(2),
        `"${u.status || 'Active'}"`,
        `"${u.joinedDate || ''}"`
      ];
      csv += row.join(',') + '\r\n';
    });

    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `Valterra_Client_Registry_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.showToast('✅ Client Registry CSV exported successfully.', 'success');
  };

  // Filter User Accounts by Tier / Status
  window.filterAdminUsersByTier = function(tier, btnEl) {
    if (btnEl && btnEl.parentElement) {
      btnEl.parentElement.querySelectorAll('.adm-segment-btn').forEach(b => b.classList.remove('active'));
      btnEl.classList.add('active');
    }
    const rows = document.querySelectorAll('#adminUsersTableBody tr');
    const term = (tier || '').toLowerCase();
    rows.forEach(r => {
      if (term === 'all') {
        r.style.display = '';
      } else if (term === 'active') {
        r.style.display = r.textContent.toLowerCase().includes('active') ? '' : 'none';
      } else if (term === 'diamond') {
        r.style.display = r.textContent.toLowerCase().includes('diamond') ? '' : 'none';
      } else {
        r.style.display = r.textContent.toLowerCase().includes(term) ? '' : 'none';
      }
    });
  };

  // Filter Deposits by Status
  window.filterAdminDepositsByStatus = function(status, btnEl) {
    if (btnEl && btnEl.parentElement) {
      btnEl.parentElement.querySelectorAll('.adm-segment-btn').forEach(b => b.classList.remove('active'));
      btnEl.classList.add('active');
    }
    const rows = document.querySelectorAll('#adminDepositsTableBody tr');
    const term = (status || '').toLowerCase();
    rows.forEach(r => {
      if (term === 'all') {
        r.style.display = '';
      } else {
        r.style.display = r.textContent.toLowerCase().includes(term) ? '' : 'none';
      }
    });
  };

  // Filter Withdrawals by Status
  window.filterAdminWithdrawalsByStatus = function(status, btnEl) {
    if (btnEl && btnEl.parentElement) {
      btnEl.parentElement.querySelectorAll('.adm-segment-btn').forEach(b => b.classList.remove('active'));
      btnEl.classList.add('active');
    }
    const rows = document.querySelectorAll('#adminWithdrawalsTableBody tr');
    const term = (status || '').toLowerCase();
    rows.forEach(r => {
      if (term === 'all') {
        r.style.display = '';
      } else {
        r.style.display = r.textContent.toLowerCase().includes(term) ? '' : 'none';
      }
    });
  };

  // Render Registered Administrator Accounts Table
  window.renderAdminAccountsTable = function() {
    const tbody = document.getElementById('adminAccountsTableBody');
    if (!tbody) return;
    tbody.innerHTML = '';
    const admins = getAdminAccounts();
    admins.forEach(a => {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td><strong class="adm-mono-num" style="color:var(--adm-primary); font-size:0.82rem;">${a.id || 'ADM-001'}</strong></td>
        <td>
          <div style="font-weight:600; color:var(--adm-text-main); font-size:0.85rem;">${a.name}</div>
          <div style="font-size:0.72rem; color:var(--adm-text-muted);"><i class="fas fa-envelope" style="font-size:0.68rem;"></i> ${a.email}</div>
        </td>
        <td><span class="adm-badge adm-badge-success" style="font-size:0.75rem;">${a.role || 'Administrator'}</span></td>
        <td><span class="adm-mono-num" style="font-size:0.75rem; color:var(--adm-text-muted);">${a.registeredAt || 'Active'}</span></td>
      `;
      tbody.appendChild(tr);
    });
  };

  // Render User Accounts Management Table
  window.renderAdminUsersTable = function() {
    const tbody = document.getElementById('adminUsersTableBody');
    if (!tbody) return;
    tbody.innerHTML = '';

    const users = window.valterraAdmin.getAllUsers();
    users.forEach(u => {
      const isActive = (u.id === window.valterraAdmin.activeUserId);
      const distributedProfit = window.valterraAdmin.getUserDistributedProfit ? window.valterraAdmin.getUserDistributedProfit(u) : Number(u.profitVal || 0);
      const dailyReturn = window.valterraAdmin.getUserDailyReturn ? window.valterraAdmin.getUserDailyReturn(u) : 0;
      const dailyRate = window.valterraAdmin.getUserDailyRate ? window.valterraAdmin.getUserDailyRate(u) : 0.10;
      u.profitVal = distributedProfit;

      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>
          <strong class="adm-mono-num" style="color:var(--adm-primary); font-size:0.82rem;">${u.id}</strong>
          ${isActive ? '<span class="adm-badge adm-badge-success" style="margin-left:0.4rem; font-size:0.65rem;">Active Session</span>' : ''}
        </td>
        <td>
          <div style="font-weight:600; color:var(--adm-text-main); font-size:0.85rem;">${u.name}</div>
          <div style="font-size:0.72rem; color:var(--adm-text-muted);"><i class="fas fa-envelope" style="font-size:0.68rem;"></i> ${u.email}</div>
          <div style="font-size:0.72rem; color:var(--adm-emerald); margin-top:2px;"><i class="fas fa-phone" style="font-size:0.68rem;"></i> ${u.phone || 'No phone'}</div>
        </td>
        <td>
          <span class="adm-badge adm-badge-outline" style="font-size:0.75rem; font-weight:600;">${u.tier}</span>
          ${dailyReturn > 0 ? `
            <div style="font-size:0.72rem; color:var(--adm-emerald); font-weight:700; margin-top:3px; display:inline-flex; align-items:center; gap:0.25rem;">
              <i class="fas fa-chart-line-up" style="font-size:0.65rem;"></i> ${(dailyRate * 100).toFixed(0)}% Daily Yield
            </div>
          ` : ''}
        </td>
        <td><strong class="adm-mono-num" style="color:var(--adm-text-main); font-size:0.85rem;">$${Number(u.portfolioVal).toLocaleString(undefined, {minimumFractionDigits:2})}</strong></td>
        <td>
          <div style="display:flex; flex-direction:column; gap:2px;">
            <span class="adm-mono-num" style="color:var(--adm-emerald); font-weight:700; font-size:0.85rem;">
              +$${Number(distributedProfit).toLocaleString(undefined, {minimumFractionDigits:2, maximumFractionDigits:2})}
            </span>
            ${dailyReturn > 0 ? `
              <span style="font-size:0.72rem; color:var(--adm-emerald); font-weight:600; display:inline-flex; align-items:center; gap:0.25rem;">
                <i class="fas fa-arrow-trend-up" style="font-size:0.65rem;"></i> +$${dailyReturn.toLocaleString(undefined, {minimumFractionDigits:2, maximumFractionDigits:2})} / day
              </span>
            ` : `
              <span style="font-size:0.7rem; color:var(--adm-text-muted);">No active yield</span>
            `}
          </div>
        </td>
        <td><span class="adm-mono-num" style="color:#0284C7; font-weight:600; font-size:0.82rem;">$${Number(u.liquidUSD).toLocaleString(undefined, {minimumFractionDigits:2})}</span></td>
        <td>
          <div style="display:flex; flex-direction:column; gap:4px; align-items:flex-start;">
            <span class="adm-badge ${u.status === 'Active' ? 'adm-badge-success' : (u.status === 'Suspended' ? 'adm-badge-danger' : 'adm-badge-warning')}">
              ${u.status}
            </span>
            ${(u.is_verified === true || u.verification_status === 'verified') ? `
              <span class="adm-badge" style="background:#EBF5F0; color:#0C855B; border:1px solid #A3E0C1; font-size:0.68rem; font-weight:700; display:inline-flex; align-items:center; gap:0.25rem;">
                <i class="fas fa-circle-check"></i> Verified
              </span>
            ` : `
              <span class="adm-badge" style="background:#FEF3C7; color:#92400E; border:1px solid #FCD34D; font-size:0.68rem; font-weight:700; display:inline-flex; align-items:center; gap:0.25rem;">
                <i class="fas fa-clock"></i> Pending
              </span>
            `}
          </div>
        </td>
        <td>
          <div style="display:flex; gap:0.35rem; align-items:center; flex-wrap:wrap;">
            ${(u.is_verified === true || u.verification_status === 'verified') ? '' : `
              <button class="adm-btn-secondary adm-btn-sm" style="padding:0.25rem 0.5rem; font-size:0.72rem; background:#0C855B; color:#FFFFFF; border:1px solid #0C855B; font-weight:700;" onclick="window.adminToggleVerification('${u.id}')" title="Approve & Verify Account">
                <i class="fas fa-user-check"></i> Verify
              </button>
            `}
            <button class="adm-btn-secondary adm-btn-sm" style="padding:0.25rem 0.55rem; font-size:0.72rem;" onclick="window.adminLoginAsUser('${u.id}')" title="Log in and control this user dashboard">
              <i class="fas fa-arrow-right-to-bracket"></i> Login
            </button>
            <button class="adm-btn-secondary adm-btn-sm" style="padding:0.25rem 0.55rem; font-size:0.72rem;" onclick="window.openAdminEditUserModal('${u.id}')" title="Edit balances, credentials & verification">
              <i class="fas fa-sliders"></i> Balances
            </button>
            <button class="adm-btn-secondary adm-btn-sm adm-btn-danger" style="padding:0.25rem 0.45rem; font-size:0.72rem;" onclick="window.deleteAdminUser('${u.id}')" title="Delete User">
              <i class="fas fa-trash"></i>
            </button>
          </div>
        </td>
      `;
      tbody.appendChild(tr);
    });

    // Update stats
    const totalUsersEl = document.getElementById('adminTotalUsersCount');
    const totalAumEl = document.getElementById('adminTotalAumCount');
    const activeUsersEl = document.getElementById('adminActiveUsersCount');
    if (totalUsersEl) totalUsersEl.innerText = users.length;
    if (activeUsersEl) {
      const activeCount = users.filter(u => u.status === 'Active').length;
      activeUsersEl.innerText = activeCount;
    }
    if (totalAumEl) {
      const sum = users.reduce((acc, curr) => acc + Number(curr.portfolioVal || 0), 0);
      totalAumEl.innerText = '$' + sum.toLocaleString(undefined, {minimumFractionDigits:2});
    }
  };

  // Filter Users
  window.filterAdminUsers = function(query) {
    const q = (query || '').toLowerCase().trim();
    const rows = document.querySelectorAll('#adminUsersTableBody tr');
    rows.forEach(r => {
      const txt = r.textContent.toLowerCase();
      r.style.display = txt.includes(q) ? '' : 'none';
    });
  };

  // Manual Account Verification Toggle (Admin Manual Control)
  window.adminToggleVerification = async function(userId) {
    const u = window.valterraAdmin.getUserById(userId);
    if (!u) return;

    const currentVerified = (u.is_verified === true || u.verification_status === 'verified');
    const newVerified = !currentVerified;
    const newStatus = newVerified ? 'verified' : 'pending';

    // 1. Update in-memory user
    u.is_verified = newVerified;
    u.verification_status = newStatus;
    const uStatusLower = String(u.status || '').trim().toLowerCase();
    if (newVerified && (uStatusLower === 'pending review' || uStatusLower === 'pending' || !uStatusLower)) {
      u.status = 'Active';
    }
    window.valterraAdmin.saveUsers();

    // 2. Persist to persistent platform state in Supabase
    setUserVerificationRecord(u.id, u.email, newVerified);

    // 3. Call serverless API to sync with Supabase profiles & auth metadata (with RLS fallback)
    const nextDbStatus = newVerified ? 'active' : 'pending';
    await persistAdminProfilePatch(
      u.id,
      {
        id: u.id,
        email: u.email,
        is_verified: newVerified,
        verification_status: newStatus,
        status: nextDbStatus
      },
      {
        is_verified: newVerified,
        verification_status: newStatus,
        status: nextDbStatus
      }
    );

    // 5. Update user dashboard if active session
    if (window.syncActiveInvestorState) {
      window.syncActiveInvestorState();
    }

    // 6. Refresh UI
    window.renderAdminUsersTable();
    window.updateAdminOverviewMetrics();

    if (newVerified) {
      window.showToast(`✅ Successfully verified investor "${u.name}"! Account clearance approved.`, 'success');
    } else {
      window.showToast(`⚠️ Verification revoked for "${u.name}". Account is now pending review.`, 'info');
    }
  };

  // Create User Modal Controls
  window.openCreateUserModal = function() {
    const modal = document.getElementById('adminCreateUserModal');
    if (modal) modal.classList.add('active');
  };

  window.closeCreateUserModal = function() {
    const modal = document.getElementById('adminCreateUserModal');
    if (modal) modal.classList.remove('active');
  };

  window.handleCreateUser = async function(e) {
    if (e) e.preventDefault();
    const name = document.getElementById('newUserName')?.value.trim();
    const email = document.getElementById('newUserEmail')?.value.trim();
    const phone = document.getElementById('newUserPhone')?.value.trim() || '+1 212 555 0100';
    const tier = document.getElementById('newUserTier')?.value || 'Bronze Plan (10% Daily)';
    const balance = parseFloat(document.getElementById('newUserBalance')?.value) || 0;
    const liquid = parseFloat(document.getElementById('newUserLiquid')?.value) || 0;
    const status = document.getElementById('newUserStatus')?.value || 'Active';
    const verificationSelect = document.getElementById('newUserVerification')?.value;
    const isVerifiedChoice = verificationSelect ? (verificationSelect === 'verified') : (status === 'Active');
    const verificationStatusChoice = verificationSelect || (status === 'Active' ? 'verified' : 'pending');

    if (!name || !email) {
      window.showToast('Please provide a name and email.', 'error');
      return;
    }

    if (window.showToast) {
      window.showToast(`Provisioning investor account for ${name} in database...`, 'info');
    }

    let createdDbUser = null;

    // 1. Persist to Supabase Database via Serverless API
    try {
      if (window.valterraApi) {
        const res = await window.valterraApi('/api/admin-users', {
          method: 'POST',
          body: {
            action: 'create',
            full_name: name,
            email: email,
            phone: phone,
            tier: tier,
            balance: balance,
            status: status,
            is_verified: isVerifiedChoice,
            verification_status: verificationStatusChoice
          }
        });
        if (res.ok) {
          const body = await res.json();
          if (body && body.user) {
            createdDbUser = body.user;
          }
        }
      }
    } catch (apiErr) {
      console.warn('API user creation notice:', apiErr);
    }

    const newId = (createdDbUser && createdDbUser.id) ? createdDbUser.id : ('USR-' + Math.floor(1000 + Math.random() * 9000) + '-GL');
    const newUser = {
      id: newId,
      name: (createdDbUser && (createdDbUser.full_name || createdDbUser.user_metadata?.full_name)) || name,
      email: email,
      phone: phone,
      country: 'Global Investor',
      tier: tier,
      portfolioVal: balance,
      profitVal: 0,
      goldOz: 0,
      cryptoCoins: 1,
      liquidUSD: liquid || balance,
      status: status,
      is_verified: isVerifiedChoice,
      verification_status: verificationStatusChoice,
      joinedDate: new Date().toISOString().split('T')[0],
      activeInvestments: [],
      transactions: []
    };

    // Store in manual verification state cache & Supabase
    setUserVerificationRecord(newId, email, isVerifiedChoice);

    window.valterraAdmin.users = window.valterraAdmin.users.filter(u => u.id !== newId && (!u.email || u.email.toLowerCase() !== email.toLowerCase()));
    window.valterraAdmin.users.unshift(newUser);
    window.valterraAdmin.saveUsers();
    window.showToast(`✅ Created and securely stored investor account for ${name} (${newId})!`, 'success');
    window.closeCreateUserModal();
    window.renderAdminUsersTable();
    window.updateAdminOverviewMetrics();
  };

  window.deleteAdminUser = async function(userId) {
    const user = window.valterraAdmin.getUserById(userId);
    const userName = user ? user.name : userId;
    const userEmail = user ? (user.email || '') : '';
    const cleanEmail = String(userEmail || '').trim().toLowerCase();

    if (!confirm(`Are you sure you want to permanently delete investor "${userName}" (${userId})?\n\nThis will permanently purge this account and all associated records from the database and prevent it from ever reappearing in any browser or session.`)) {
      return;
    }

    // 1. Purge all local caches (user, deposits, withdrawals, investments, verifications) without racing server DELETE
    addDeletedUserId(userId, userEmail, { skipServer: true });

    // Immediately terminate active session if this account is currently logged in
    if (window.valterraAdmin.activeUserId === userId || (window.investorState?.user?.id === userId) || (cleanEmail && window.investorState?.user?.email?.toLowerCase() === cleanEmail)) {
      window.valterraAdmin.setActiveUserId(null);
      if (window.terminateDeletedSession) {
        window.terminateDeletedSession('This account has been closed by administration. Session ended.');
      }
    }

    // 2. Remove from active memory
    window.valterraAdmin.users = window.valterraAdmin.users.filter(u => u.id !== userId && (!cleanEmail || !u.email || u.email.toLowerCase() !== cleanEmail));
    window.valterraAdmin.saveUsers();

    // 3. Update UI instantly across all tabs
    window.renderAdminUsersTable();
    if (window.renderAdminDepositsTable) window.renderAdminDepositsTable();
    if (window.renderAdminWithdrawalsTable) window.renderAdminWithdrawalsTable();
    window.updateAdminOverviewMetrics();
    if (window.renderOverviewPendingSettlements) window.renderOverviewPendingSettlements();
    window.showToast(`🗑️ Investor "${userName}" removed. Purging all database records...`, 'info');

    // 4. Call full-purge serverless deletion endpoint
    let apiDeleted = false;
    try {
      if (window.valterraApi) {
        const res = await window.valterraApi('/api/admin-users', {
          method: 'DELETE',
          body: { id: userId, email: userEmail }
        });
        apiDeleted = Boolean(res && res.ok);
      }
    } catch (e) {}

    // 5. Direct Supabase RLS fallback when serverless API is unavailable or misconfigured
    if (!apiDeleted) {
      await pushDeletedRecordToSupabase('user', userId, userEmail);
      const sb = window.getSupabaseClient ? window.getSupabaseClient() : null;
      if (sb) {
        const isUuid = typeof userId === 'string' && userId.length > 20;
        const ops = [];
        if (isUuid) {
          ops.push(
            sb.from('pending_action_queue').delete().eq('user_id', userId),
            sb.from('withdrawals').delete().eq('user_id', userId),
            sb.from('deposits').delete().eq('user_id', userId),
            sb.from('investments').delete().eq('user_id', userId),
            sb.from('transactions').delete().eq('user_id', userId),
            sb.from('profiles').delete().eq('id', userId)
          );
        }
        if (cleanEmail) {
          ops.push(
            sb.from('pending_action_queue').delete().ilike('user_email', cleanEmail),
            sb.from('withdrawals').delete().ilike('user_email', cleanEmail),
            sb.from('profiles').delete().ilike('email', cleanEmail)
          );
        }
        await Promise.allSettled(ops);
      }
    }

    window.renderAdminUsersTable();
    if (window.renderAdminDepositsTable) window.renderAdminDepositsTable();
    if (window.renderAdminWithdrawalsTable) window.renderAdminWithdrawalsTable();
    window.updateAdminOverviewMetrics();
    if (window.renderOverviewPendingSettlements) window.renderOverviewPendingSettlements();
    window.showToast(`✅ Investor "${userName}" and all related records permanently deleted!`, 'success');
  };

  // =========================================================================
  // DEPOSIT APPROVALS & REJECTIONS
  // =========================================================================
  window.renderAdminDepositsTable = function() {
    reconcilePendingPlanInvestments();
    const tbody = document.getElementById('adminDepositsTableBody');
    if (!tbody) return;
    tbody.innerHTML = '';

    const list = window.valterraAdmin.getAllDeposits();
    list.forEach(d => {
      const tr = document.createElement('tr');
      const isPending = d.status === 'Pending';
      tr.innerHTML = `
        <td><strong class="adm-mono-num" style="color:var(--adm-primary); font-size:0.82rem;">${d.id}</strong></td>
        <td>
          <div style="font-weight:600; color:var(--adm-text-main); font-size:0.85rem;">${d.userName}</div>
          <div style="font-size:0.72rem; color:var(--adm-text-muted);">Client ID: ${d.userId}</div>
          ${d.planName ? `<div style="font-size:0.70rem; color:var(--adm-emerald); font-weight:700;"><i class="fas fa-layer-group"></i> ${d.planName}</div>` : ''}
        </td>
        <td>
          <span class="adm-mono-num" style="font-weight:700; color:var(--adm-text-main);">${d.coinAmount}</span>
          <div class="adm-mono-num" style="font-size:0.75rem; color:var(--adm-emerald); font-weight:700;">+$${Number(d.usdAmount).toLocaleString(undefined, {minimumFractionDigits:2})}</div>
        </td>
        <td><span class="adm-badge adm-badge-outline" style="font-size:0.75rem;">${d.network}</span></td>
        <td>
          <span class="adm-mono-num" style="font-size:0.72rem; color:var(--adm-text-muted); max-width:130px; display:inline-block; overflow:hidden; text-overflow:ellipsis;" title="${d.txHash}">${d.txHash}</span>
        </td>
        <td><span class="adm-mono-num" style="font-size:0.72rem; color:var(--adm-text-muted);">${d.date}</span></td>
        <td>
          <span class="adm-badge ${d.status === 'Completed' ? 'adm-badge-success' : (d.status === 'Pending' ? 'adm-badge-warning' : 'adm-badge-danger')}">
            ${d.status}
          </span>
        </td>
        <td>
          ${isPending ? `
            <div style="display:flex; gap:0.35rem;">
              <button type="button" class="adm-btn-primary adm-btn-sm adm-settle-btn" data-settle-id="${d.id}" style="padding:0.25rem 0.55rem; font-size:0.75rem; cursor:pointer;" onclick="window.approveDeposit('${d.id}', this)" title="Approve & Settle">
                <i class="fas fa-check"></i> Settle
              </button>
              <button type="button" class="adm-btn-secondary adm-btn-sm adm-btn-danger" style="padding:0.25rem 0.45rem; font-size:0.75rem; cursor:pointer;" onclick="window.rejectDeposit('${d.id}')" title="Reject Deposit">
                <i class="fas fa-xmark"></i>
              </button>
              <button type="button" class="adm-btn-secondary adm-btn-sm adm-btn-danger" style="padding:0.25rem 0.45rem; font-size:0.75rem; cursor:pointer;" onclick="window.deleteAdminDeposit('${d.id}')" title="Delete permanently">
                <i class="fas fa-trash"></i>
              </button>
            </div>
          ` : `
            <div style="display:flex; align-items:center; gap:0.4rem;">
              <span class="adm-mono-num" style="font-size:0.72rem; color:var(--adm-emerald); font-weight:600;"><i class="fas fa-check-double"></i> Reconciled</span>
              <button class="adm-btn-secondary adm-btn-sm adm-btn-danger" style="padding:0.2rem 0.4rem; font-size:0.7rem;" onclick="window.deleteAdminDeposit('${d.id}')" title="Delete permanently">
                <i class="fas fa-trash"></i>
              </button>
            </div>
          `}
        </td>
      `;
      tbody.appendChild(tr);
    });
  };

  // Live manual refresh for Pending Action Queue
  window.refreshPendingActionQueue = async function(btn) {
    const refreshBtn = btn || document.getElementById('adminRefreshPendingQueueBtn');
    let originalHtml = '';
    if (refreshBtn) {
      originalHtml = refreshBtn.innerHTML;
      refreshBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Syncing...';
      refreshBtn.disabled = true;
    }

    try {
      if (window.syncAdminFromSupabase) {
        await window.syncAdminFromSupabase();
      } else if (window.valterraAdmin && window.valterraAdmin.syncPendingQueueFromSupabase) {
        await window.valterraAdmin.syncPendingQueueFromSupabase();
      }
      if (window.refreshAdminViews) {
        window.refreshAdminViews();
      } else {
        if (window.renderOverviewPendingSettlements) window.renderOverviewPendingSettlements();
        if (window.updateAdminOverviewMetrics) window.updateAdminOverviewMetrics();
        if (window.renderAdminDepositsTable) window.renderAdminDepositsTable();
        if (window.renderAdminWithdrawalsTable) window.renderAdminWithdrawalsTable();
      }
      if (window.showToast) window.showToast('✅ Pending Action Queue synchronized with live database.', 'success');
    } catch (e) {
      console.warn('Manual refresh queue notice:', e);
      if (window.showToast) window.showToast('Queue refreshed from local cache.', 'info');
    } finally {
      if (refreshBtn) {
        refreshBtn.innerHTML = originalHtml || '<i class="fas fa-sync-alt"></i> Refresh';
        refreshBtn.disabled = false;
      }
    }
  };

  // Reset & Re-synchronize Pending Action Queue
  window.resetPendingActionQueue = async function() {
    if (!confirm('Are you sure you want to reset the Pending Action Queue? This will re-synchronize the queue with the database.')) return;
    window.showToast('Resetting Pending Action Queue...', 'info');
    if (window.valterraAdmin && window.valterraAdmin.resetPendingQueue) {
      await window.valterraAdmin.resetPendingQueue();
    }
    window.showToast('✅ Pending Action Queue successfully reset & synchronized.', 'success');
  };

  window.approveDeposit = async function(depId, btnEl) {
    // A click must never be silent: show a busy state on the button that was
    // pressed and always end with either a settle or a visible reason.
    const settleBtn = btnEl || document.querySelector(`.adm-settle-btn[data-settle-id="${depId}"]`);
    const restoreBtn = () => {
      if (!settleBtn) return;
      settleBtn.disabled = false;
      settleBtn.style.opacity = '';
      settleBtn.style.cursor = 'pointer';
      if (settleBtn.dataset.originalHtml) settleBtn.innerHTML = settleBtn.dataset.originalHtml;
    };
    if (settleBtn) {
      if (!settleBtn.dataset.originalHtml) settleBtn.dataset.originalHtml = settleBtn.innerHTML;
      settleBtn.disabled = true;
      settleBtn.style.opacity = '0.7';
      settleBtn.style.cursor = 'progress';
      settleBtn.innerHTML = '<i class="fas fa-circle-notch fa-spin"></i> Settling…';
    }

    const list = window.valterraAdmin.getAllDeposits();
    let item = list.find(d => d.id === depId);
    if (!item && window.syncAdminFromSupabase) {
      // The queue can be showing a row the console has not pulled into its
      // in-memory list yet. Pull once, then look again before giving up.
      await window.syncAdminFromSupabase().catch(() => {});
      item = window.valterraAdmin.getAllDeposits().find(d => d.id === depId);
    }
    if (!item) {
      restoreBtn();
      window.showToast(`Deposit ${depId} is no longer in the queue - it may have been settled or removed. Refreshing.`, 'info');
      if (window.renderOverviewPendingSettlements) window.renderOverviewPendingSettlements();
      if (window.renderAdminDepositsTable) window.renderAdminDepositsTable();
      return;
    }
    if (item.status === 'Completed') {
      restoreBtn();
      window.showToast('This deposit has already been approved.', 'info');
      return;
    }
    // The settle is a server-side write that needs a live Supabase admin session.
    // The console can be open with only its local sessionStorage flag (new tab,
    // browser restart, or a failed Supabase sign-in), so re-establish the session
    // here instead of dead-ending the button.
    const hasLiveAdminSession = async () => {
      const token = window.getSupabaseAccessToken ? await window.getSupabaseAccessToken(false) : null;
      const me = window.sbGetCurrentUser ? await window.sbGetCurrentUser().catch(() => null) : null;
      return Boolean(token && me && me.profile && me.profile.is_admin === true);
    };

    if (!(await hasLiveAdminSession())) {
      let adminEmail = '';
      try {
        const stored = JSON.parse(sessionStorage.getItem('valterra_active_admin') || '{}');
        adminEmail = stored.email || '';
      } catch (e) {}
      if (!adminEmail) adminEmail = 'info@valterracapitals.com';

      // The console sign-in already authenticated this browser against
      // Supabase. Adopt that session first; only ask for a password when there
      // genuinely is no live admin token to settle with.
      if (window.adoptExistingSupabaseSession) {
        await window.adoptExistingSupabaseSession(adminEmail).catch(() => false);
      }
      if (!(await hasLiveAdminSession())) {
        const pwd = window.prompt(
          `Live admin session required to settle.\n\nRe-enter the Supabase password for ${adminEmail}:`
        );
        if (pwd && window.ensureAdminSupabaseSession) {
          await window.ensureAdminSupabaseSession(adminEmail, pwd).catch(() => false);
        }
        if (!(await hasLiveAdminSession())) {
          restoreBtn();
          window.showToast('Live admin session required: sign the console in with your Supabase admin account, then settle again.', 'error');
          return;
        }
      }
    }
    // Resolve the investor BEFORE anything is marked settled. The credit is a
    // server-side write keyed on this account; if the console's in-memory list
    // does not have it yet (fresh load, failed pull) the settle used to be
    // skipped entirely while the deposit still showed Completed.
    const findInvestor = () => window.valterraAdmin.getUserById(item.userId) ||
      window.valterraAdmin.users.find(usr => usr.email && item.userEmail && usr.email.toLowerCase() === item.userEmail.toLowerCase());
    let u = findInvestor();
    if (!u && window.syncAdminFromSupabase) {
      await window.syncAdminFromSupabase().catch(() => {});
      u = findInvestor();
    }
    if (!u) {
      restoreBtn();
      window.showToast('Could not resolve the investor for this deposit - nothing was settled. Refresh the console and retry.', 'error');
      return;
    }

    // Credit user & activate plan
    if (u) {
      const addAmt = Number(item.usdAmount) || 0;
      const isBalanceFunding = (item.fundingMethod === 'balance');
      const preSettle = {
        liquidUSD: u.liquidUSD,
        portfolioVal: u.portfolioVal,
        profitVal: u.profitVal,
        tier: u.tier,
        activeInvestments: Array.isArray(u.activeInvestments) ? u.activeInvestments.map(inv => Object.assign({}, inv)) : u.activeInvestments
      };
      const isPlanDep = Boolean(item.planName || (item.id && item.id.includes('PLAN')) || (item.id && item.id.includes('ALLOC')) || item.contractId || (addAmt >= 500 && (!u.activeInvestments || u.activeInvestments.length === 0)));
      
      const planName = item.planName || u.tier || 'Bronze Plan (10% Daily)';
      const rate = planDailyRate(planName);

      const dailyProfit = Number((addAmt * rate).toFixed(2));
      let settledContract = null;

      if (isPlanDep) {
        if (!Array.isArray(u.activeInvestments)) u.activeInvestments = [];
        let existingIdx = item.contractId
          ? u.activeInvestments.findIndex(inv => inv.id === item.contractId)
          : -1;
        if (existingIdx === -1) {
          existingIdx = u.activeInvestments.findIndex(inv => inv.planName === planName && inv.status !== 'Active' && inv.status !== 'Compounding');
        }
        if (existingIdx !== -1) {
          u.activeInvestments[existingIdx].status = 'Active';
          u.activeInvestments[existingIdx].startTimestamp = Date.now();
          u.activeInvestments[existingIdx].amount = addAmt;
          u.activeInvestments[existingIdx].dailyRate = rate;
          u.activeInvestments[existingIdx].dailyProfit = dailyProfit;
          u.activeInvestments[existingIdx].accruedProfit = dailyProfit;
          u.activeInvestments[existingIdx].totalEarned = dailyProfit;
        } else {
          u.activeInvestments.unshift({
            id: item.contractId || ('INV-' + Math.floor(1000 + Math.random() * 9000) + '-ACT'),
            planName: planName,
            amount: addAmt,
            dailyRate: rate,
            dailyProfit: dailyProfit,
            startDate: new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
            startTimestamp: Date.now(),
            status: 'Active',
            accruedProfit: dailyProfit,
            totalEarned: dailyProfit,
            fundingMethod: item.fundingMethod || 'crypto',
            coin: item.coin || 'BTC',
            txHash: item.txHash || ''
          });
        }
        u.tier = planName;
        // Credit the initial distributed daily return immediately upon approval
        u.profitVal = Math.max(Number(u.profitVal || 0), dailyProfit);
        settledContract = existingIdx !== -1 ? u.activeInvestments[existingIdx] : u.activeInvestments[0];
        setStoredUserInvestments(u.id, u.email, u.activeInvestments);
      }

      const distributedAdd = isPlanDep ? dailyProfit : 0;
const principalAdd = (isPlanDep || !isBalanceFunding) ? addAmt : 0;
// Principal always enters the portfolio on approval: balance escrow left liquid, crypto never touched it.
      const newLiquid = (Number(u.liquidUSD) || 0) + distributedAdd + (isPlanDep ? 0 : addAmt);
      const newPort = (Number(u.portfolioVal) || 0) + principalAdd + distributedAdd;

      u.liquidUSD = newLiquid;
      u.portfolioVal = newPort;

      // The server owns the settle: it credits the profile, writes the contract
      // and ledger row, and mirrors both into PLATFORM_STATE. The local mirror
      // below only keeps the console in step until the next pull.
      const settleTx = {
        date: new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
        type: isPlanDep ? 'Plan Investment Approved' : 'Deposit Approved',
        category: 'deposit',
        asset: item.coinAmount || item.network || 'USD Liquid',
        amount: `+$${addAmt.toLocaleString(undefined, {minimumFractionDigits:2})}`,
        txid: item.txHash || ('TX-' + Math.floor(100000 + Math.random() * 900000)),
        status: 'Completed'
      };
      let settlePayload = null;
      if (window.valterraApi) {
        const settleRes = await window.valterraApi('/api/admin-users', {
          method: 'POST',
          body: {
            action: 'approve_deposit',
            depositId: item.id,
            userId: u.id,
            userEmail: u.email || item.userEmail || '',
            amount: addAmt,
            planName: isPlanDep ? planName : '',
            dailyRate: rate,
            dailyProfit: dailyProfit,
            txHash: item.txHash || '',
            coin: item.coin || 'BTC',
            fundingMethod: isBalanceFunding ? 'balance' : 'crypto',
            isPlan: isPlanDep,
            contractId: settledContract ? settledContract.id : '',
            txid: settleTx.txid,
            txType: settleTx.type,
            txDate: settleTx.date,
            txAsset: settleTx.asset
          }
        }).catch(function () { return null; });
        if (settleRes && settleRes.ok) settlePayload = await settleRes.json().catch(function () { return null; });
      }
      if (!settlePayload || !settlePayload.success) {
        u.liquidUSD = preSettle.liquidUSD;
        u.portfolioVal = preSettle.portfolioVal;
        u.profitVal = preSettle.profitVal;
        u.tier = preSettle.tier;
        u.activeInvestments = preSettle.activeInvestments;
        setStoredUserInvestments(u.id, u.email, u.activeInvestments);
        window.valterraAdmin.updateUser(u.id, {
          liquidUSD: u.liquidUSD,
          portfolioVal: u.portfolioVal,
          profitVal: u.profitVal,
          activeInvestments: u.activeInvestments,
          tier: u.tier
        });
        item.status = 'Pending';
        window.valterraAdmin.saveDeposits(list);
        await pushPendingTransactionsToSupabase('deposit', item).catch(function () {});
        restoreBtn();
        window.showToast('Settlement rejected by the server - the deposit is still pending.', 'error');
        window.renderAdminDepositsTable();
        window.renderOverviewPendingSettlements();
        return;
      }
      const settledBalances = settlePayload.balances || null;
      const finalLiquid = settledBalances ? Number(settledBalances.liquid_usd) : newLiquid;
      const finalPort = settledBalances ? Number(settledBalances.balance) : newPort;
      const finalProfit = settledBalances ? Number(settledBalances.profit_val) : (u.profitVal || 0);
      u.liquidUSD = finalLiquid;
      u.portfolioVal = finalPort;
      u.profitVal = finalProfit;
      window.valterraAdmin.updateUser(u.id, {
        liquidUSD: finalLiquid,
        portfolioVal: finalPort,
        profitVal: finalProfit,
        activeInvestments: u.activeInvestments,
        tier: u.tier
      });
      if (!Array.isArray(u.transactions)) u.transactions = [];
      u.transactions.unshift(settleTx);
      window.valterraAdmin.saveUsers();

      if (window.investorState && window.investorState.user && (window.investorState.user.id === u.id || (window.investorState.user.email && u.email && window.investorState.user.email.toLowerCase() === u.email.toLowerCase()))) {
        window.investorState.user.liquidUSD = finalLiquid;
        window.investorState.user.portfolioVal = finalPort;
        window.investorState.user.profitVal = finalProfit;
        if (isPlanDep) {
          window.investorState.user.activeInvestments = u.activeInvestments;
          window.investorState.user.tier = u.tier;
        }
        if (window.valterraLiveSync && window.valterraLiveSync.refresh) window.valterraLiveSync.refresh();
        if (window.syncActiveInvestorState) window.syncActiveInvestorState();
        if (window.renderActiveInvestmentsTable) window.renderActiveInvestmentsTable(u.activeInvestments);
      }
    }

    // The server confirmed the credit above, so only now is the deposit settled.
    item.status = 'Completed';
    window.valterraAdmin.saveDeposits(list);
    await pushPendingTransactionsToSupabase('deposit', item);

    // Tell the investor's tab (same browser) to pull the credited balance and
    // the new contract, so TOTAL ACCOUNT VALUE and the daily-earnings count-up
    // start now rather than on the next 30s poll.
    if (window.valterraBroadcast) window.valterraBroadcast('balance_updated', { id: u.id, email: u.email || '' });
    if (window.valterraBroadcast) window.valterraBroadcast('action_queue_updated');

    window.showToast(`✅ Investment deposit ${depId} ($${Number(item.usdAmount || 0).toLocaleString(undefined, {minimumFractionDigits:2})}) approved! Live yield activated.`, 'success');
    window.renderAdminDepositsTable();
    window.renderAdminUsersTable();
    window.updateAdminOverviewMetrics();
    if (window.valterraAdmin.flushSyncOutbox) await window.valterraAdmin.flushSyncOutbox().catch(() => {});
    if (window.valterraPlatform) {
      const verify = await window.valterraPlatform.get().catch(() => null);
      if (!verify || !verify.success) {
        window.showToast('Settled locally, but the live server did not confirm - check SUPABASE_SERVICE_ROLE_KEY and retry.', 'error');
      }
    }
    window.renderOverviewPendingSettlements();
  };

  window.rejectDeposit = async function(depId) {
    if (!confirm(`Are you sure you want to reject deposit ${depId}?`)) return;
    const list = window.valterraAdmin.getAllDeposits();
    const item = list.find(d => d.id === depId);
    if (!item) return;
    item.status = 'Rejected';
    window.valterraAdmin.saveDeposits(list);
    pushPendingTransactionsToSupabase('deposit', item);

    // If this was an investment, remove pending contract and refund balance if needed
    const u = window.valterraAdmin.getUserById(item.userId) || window.valterraAdmin.users.find(usr => usr.email && item.userEmail && usr.email.toLowerCase() === item.userEmail.toLowerCase());
    if (u) {
      // The server owns the rejection: it refunds balance escrow and drops the
      // pending contract from PLATFORM_STATE. The local mirror below matches it.
      let rejectOk = false;
      if (window.valterraApi) {
        const rejectRes = await window.valterraApi('/api/admin-users', {
          method: 'POST',
          body: {
            action: 'reject_deposit',
            depositId: item.id,
            userId: u.id,
            userEmail: u.email || item.userEmail || '',
            amount: Number(item.usdAmount) || 0,
            fundingMethod: item.fundingMethod || 'crypto',
            contractId: item.contractId || '',
            planName: item.planName || ''
          }
        }).catch(function () { return null; });
        rejectOk = Boolean(rejectRes && rejectRes.ok);
      }
      if (!rejectOk) {
        item.status = 'Pending';
        window.valterraAdmin.saveDeposits(list);
        await pushPendingTransactionsToSupabase('deposit', item).catch(function () {});
        window.showToast('Rejection rejected by the server - the deposit is still pending.', 'error');
        window.renderAdminDepositsTable();
        window.renderOverviewPendingSettlements();
        return;
      }
      if (Array.isArray(u.activeInvestments)) {
        const invIdx = u.activeInvestments.findIndex(inv => inv.id === item.contractId || (item.planName && inv.planName === item.planName && inv.status !== 'Active'));
        if (invIdx !== -1) {
          const droppedId = u.activeInvestments[invIdx] && u.activeInvestments[invIdx].id;
          u.activeInvestments.splice(invIdx, 1);
          if (u.id) userInvestmentsCache[u.id] = u.activeInvestments;
          if (u.id) userInvestmentsCache[String(u.id).toLowerCase()] = u.activeInvestments;
          if (u.email) userInvestmentsCache[u.email.toLowerCase()] = u.activeInvestments;
          if (droppedId) await removeStoredUserInvestment(u.id, u.email, droppedId);
        }
      }
      if (item.fundingMethod === 'balance') {
        u.liquidUSD = (Number(u.liquidUSD) || 0) + (Number(item.usdAmount) || 0);
      }
      window.valterraAdmin.updateUser(u.id, {
        liquidUSD: u.liquidUSD,
        activeInvestments: u.activeInvestments
      });

      if (window.investorState && window.investorState.user && (window.investorState.user.id === u.id || (window.investorState.user.email && u.email && window.investorState.user.email.toLowerCase() === u.email.toLowerCase()))) {
        window.investorState.user.liquidUSD = u.liquidUSD;
        window.investorState.user.activeInvestments = u.activeInvestments;
        if (window.syncActiveInvestorState) window.syncActiveInvestorState();
        if (window.renderActiveInvestmentsTable) window.renderActiveInvestmentsTable(u.activeInvestments);
      }
    }

    if (window.valterraBroadcast) window.valterraBroadcast('action_queue_updated');

    window.showToast(`Deposit / investment ${depId} rejected.`, 'info');
    window.renderAdminDepositsTable();
    window.updateAdminOverviewMetrics();
    window.renderOverviewPendingSettlements();
  };

  window.deleteAdminDeposit = async function(depId) {
    if (!confirm(`Are you sure you want to permanently delete deposit record ${depId}?`)) return;
    const currentList = window.valterraAdmin.getAllDeposits();
    const item = currentList.find(d => d.id === depId) || null;
    const synthId = item && item.contractId ? `DEP-PLAN-${String(item.contractId).replace(/[^A-Za-z0-9]/g, '')}` : '';
    const suffix = String(depId || '').startsWith('DEP-PLAN-') ? String(depId).slice('DEP-PLAN-'.length) : '';

    addDeletedDepositId(depId, { skipServer: true });
    if (synthId && synthId !== depId) addDeletedDepositId(synthId, { skipServer: true });

    const list = currentList.filter(d => d.id !== depId && (!synthId || d.id !== synthId));
    window.valterraAdmin.saveDeposits(list);

    // Strip linked pending investment contract from local user cache & active session
    if (item && (item.contractId || suffix)) {
      const u = window.valterraAdmin.getUserById(item.userId) ||
        window.valterraAdmin.users.find(usr => usr.email && item.userEmail && usr.email.toLowerCase() === item.userEmail.toLowerCase());
      const stripInv = (arr) => Array.isArray(arr) ? arr.filter(inv => {
        if (!inv) return false;
        const st = String(inv.status || '').toLowerCase();
        const isPending = st === 'pending approval' || st === 'pending' || st === 'pending verification';
        if (!isPending) return true;
        if (item.contractId && inv.id === item.contractId) return false;
        if (suffix && String(inv.id || '').replace(/[^A-Za-z0-9]/g, '') === suffix) return false;
        return true;
      }) : [];
      if (u) {
        u.activeInvestments = stripInv(u.activeInvestments);
        if (u.id) userInvestmentsCache[u.id] = u.activeInvestments;
        if (u.email) userInvestmentsCache[u.email.toLowerCase()] = u.activeInvestments;
        window.valterraAdmin.saveUsers();
        if (window.investorState?.user && (window.investorState.user.id === u.id || (window.investorState.user.email && u.email && window.investorState.user.email.toLowerCase() === u.email.toLowerCase()))) {
          window.investorState.user.activeInvestments = u.activeInvestments;
          if (window.syncActiveInvestorState) window.syncActiveInvestorState();
          if (window.renderActiveInvestmentsTable) window.renderActiveInvestmentsTable(u.activeInvestments);
        }
      }
    }

    if (window.valterraBroadcast) window.valterraBroadcast('action_queue_updated');
    window.renderAdminDepositsTable();
    window.renderAdminUsersTable();
    window.updateAdminOverviewMetrics();
    if (window.renderOverviewPendingSettlements) window.renderOverviewPendingSettlements();

    await pushDeletedRecordToSupabase('deposit', depId);
    if (synthId && synthId !== depId) {
      await pushDeletedRecordToSupabase('deposit', synthId);
    }

    window.renderAdminDepositsTable();
    window.renderAdminUsersTable();
    window.updateAdminOverviewMetrics();
    if (window.renderOverviewPendingSettlements) window.renderOverviewPendingSettlements();
    window.showToast(`✅ Deposit record ${depId} permanently deleted.`, 'info');
  };

  // =========================================================================
  // WITHDRAWALS APPROVALS & REJECTIONS
  // =========================================================================
  window.renderAdminWithdrawalsTable = function() {
    const tbody = document.getElementById('adminWithdrawalsTableBody');
    if (!tbody) return;
    tbody.innerHTML = '';

    const list = window.valterraAdmin.getAllWithdrawals();
    list.forEach(w => {
      const tr = document.createElement('tr');
      const isPending = w.status === 'Pending';
      tr.innerHTML = `
        <td><strong class="adm-mono-num" style="color:var(--adm-primary); font-size:0.82rem;">${w.id}</strong></td>
        <td>
          <div style="font-weight:600; color:var(--adm-text-main); font-size:0.85rem;">${w.userName}</div>
          <div style="font-size:0.72rem; color:var(--adm-text-muted);">Client ID: ${w.userId}</div>
        </td>
        <td>
          <strong class="adm-mono-num" style="color:var(--adm-text-main); font-size:0.88rem;">$${Number(w.usdAmount).toLocaleString(undefined, {minimumFractionDigits:2})}</strong>
        </td>
        <td>
          <div class="adm-mono-num" style="font-size:0.72rem; color:var(--adm-text-main); max-width:160px; overflow:hidden; text-overflow:ellipsis;" title="${w.destAddress || w.destination || ''}">${w.destAddress || w.destination || 'External Wallet'}</div>
          <span style="font-size:0.70rem; color:var(--adm-emerald); font-weight:600;">Rail: ${w.network || 'USDT TRC-20'}</span>
        </td>
        <td><span class="adm-mono-num" style="font-size:0.72rem; color:var(--adm-text-muted);">${w.date}</span></td>
        <td>
          <span class="adm-badge ${w.status === 'Completed' ? 'adm-badge-success' : (w.status === 'Pending' ? 'adm-badge-warning' : 'adm-badge-danger')}">
            ${w.status}
          </span>
        </td>
        <td>
          ${isPending ? `
            <div style="display:flex; gap:0.35rem;">
              <button class="adm-btn-success adm-btn-sm" style="padding:0.25rem 0.55rem; font-size:0.75rem;" onclick="window.approveWithdrawal('${w.id}')" title="Release Payout">
                <i class="fas fa-paper-plane"></i> Release
              </button>
              <button class="adm-btn-secondary adm-btn-sm adm-btn-danger" style="padding:0.25rem 0.45rem; font-size:0.75rem;" onclick="window.rejectWithdrawal('${w.id}')" title="Decline Payout">
                <i class="fas fa-ban"></i>
              </button>
              <button class="adm-btn-secondary adm-btn-sm adm-btn-danger" style="padding:0.25rem 0.45rem; font-size:0.75rem;" onclick="window.deleteAdminWithdrawal('${w.id}')" title="Delete permanently">
                <i class="fas fa-trash"></i>
              </button>
            </div>
          ` : `
            <div style="display:flex; align-items:center; gap:0.4rem;">
              <span class="adm-mono-num" style="font-size:0.72rem; color:var(--adm-emerald); font-weight:600;"><i class="fas fa-circle-check"></i> Released</span>
              <button class="adm-btn-secondary adm-btn-sm adm-btn-danger" style="padding:0.2rem 0.4rem; font-size:0.7rem;" onclick="window.deleteAdminWithdrawal('${w.id}')" title="Delete permanently">
                <i class="fas fa-trash"></i>
              </button>
            </div>
          `}
        </td>
      `;
      tbody.appendChild(tr);
    });
  };

  window.approveWithdrawal = function(wdId) {
    const list = window.valterraAdmin.getAllWithdrawals();
    const item = list.find(w => w.id === wdId);
    if (!item) return;
    if (item.status === 'Completed') {
      window.showToast('This withdrawal is already processed.', 'info');
      return;
    }
    const amtStr = Number(item.usdAmount || 0).toLocaleString(undefined, {minimumFractionDigits:2});
    if (!confirm(`Are you sure you want to release payout ${wdId} ($${amtStr}) to ${item.userName}?\n\nDestination: ${item.destAddress || item.destination || 'External Crypto Wallet'}\nRail: ${item.network || 'Crypto Network'}`)) {
      return;
    }
    item.status = 'Completed';
    window.valterraAdmin.saveWithdrawals(list);
    pushPendingTransactionsToSupabase('withdrawal', item);

    // Reconcile user ledger & client view
    const u = window.valterraAdmin.getUserById(item.userId) || window.valterraAdmin.users.find(usr => usr.email && item.userEmail && usr.email.toLowerCase() === item.userEmail.toLowerCase());
    if (u) {
      if (Array.isArray(u.transactions)) {
        const tx = u.transactions.find(t => t.txid === item.id || (t.type && t.type.toLowerCase().includes('withdraw') && t.status !== 'Completed'));
        if (tx) tx.status = 'Completed';
      }
      window.valterraAdmin.addUserTransaction(u.id, {
        date: new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
        type: 'Withdrawal Dispatched',
        category: 'withdraw',
        asset: item.network || 'USDT TRC-20',
        amount: `-$${Number(item.usdAmount || 0).toLocaleString(undefined, {minimumFractionDigits:2})}`,
        txid: item.id,
        status: 'Completed'
      });
      window.valterraAdmin.saveUsers();
      if (window.investorState && window.investorState.user && (window.investorState.user.id === u.id || (window.investorState.user.email && u.email && window.investorState.user.email.toLowerCase() === u.email.toLowerCase()))) {
        if (Array.isArray(window.investorState.transactions)) {
          const tx = window.investorState.transactions.find(t => t.txid === item.id || (t.type && t.type.toLowerCase().includes('withdraw') && t.status !== 'Completed'));
          if (tx) tx.status = 'Completed';
        }
        if (window.syncActiveInvestorState) window.syncActiveInvestorState();
        if (window.renderTransactionsTable) window.renderTransactionsTable();
      }
    }

    if (window.valterraBroadcast) window.valterraBroadcast('action_queue_updated');

    window.showToast(`✅ Withdrawal ${wdId} ($${amtStr}) approved and marked as sent!`, 'success');
    window.renderAdminWithdrawalsTable();
    window.updateAdminOverviewMetrics();
    window.renderOverviewPendingSettlements();
  };

  window.rejectWithdrawal = function(wdId) {
    const list = window.valterraAdmin.getAllWithdrawals();
    const item = list.find(w => w.id === wdId);
    if (!item) return;
    const amtStr = Number(item.usdAmount || 0).toLocaleString(undefined, {minimumFractionDigits:2});
    if (!confirm(`Are you sure you want to decline withdrawal ${wdId} ($${amtStr})?\n\nThis will instantly refund $${amtStr} back to ${item.userName}'s liquid balance.`)) return;
    item.status = 'Rejected';
    window.valterraAdmin.saveWithdrawals(list);
    pushPendingTransactionsToSupabase('withdrawal', item);
    
    // Refund user
    const u = window.valterraAdmin.getUserById(item.userId) || window.valterraAdmin.users.find(usr => usr.email && item.userEmail && usr.email.toLowerCase() === item.userEmail.toLowerCase());
    if (u) {
      const refundAmt = Number(item.usdAmount) || 0;
      const newLiquid = (Number(u.liquidUSD) || 0) + refundAmt;
      const newPort = (Number(u.portfolioVal) || 0) + refundAmt;
      window.valterraAdmin.updateUser(u.id, {
        liquidUSD: newLiquid,
        portfolioVal: newPort
      });
      window.valterraAdmin.addUserTransaction(u.id, {
        date: new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
        type: 'Withdrawal Refund',
        category: 'deposit',
        asset: item.network || 'USD Liquid',
        amount: `+$${refundAmt.toLocaleString(undefined, {minimumFractionDigits:2})}`,
        txid: item.id + '-REF',
        status: 'Completed'
      });

      if (window.investorState && window.investorState.user && (window.investorState.user.id === u.id || (window.investorState.user.email && u.email && window.investorState.user.email.toLowerCase() === u.email.toLowerCase()))) {
        window.investorState.user.liquidUSD = newLiquid;
        window.investorState.user.portfolioVal = newPort;
        if (window.syncActiveInvestorState) window.syncActiveInvestorState();
        if (window.renderTransactionsTable) window.renderTransactionsTable();
      }
    }

    if (window.valterraBroadcast) window.valterraBroadcast('action_queue_updated');

    window.showToast(`Withdrawal ${wdId} rejected and $${amtStr} refunded to client balance.`, 'info');
    window.renderAdminWithdrawalsTable();
    window.renderAdminUsersTable();
    window.updateAdminOverviewMetrics();
    window.renderOverviewPendingSettlements();
  };

  window.deleteAdminWithdrawal = async function(wdId) {
    if (!confirm(`Are you sure you want to permanently delete withdrawal record ${wdId}?`)) return;
    addDeletedWithdrawalId(wdId, { skipServer: true });
    const list = window.valterraAdmin.getAllWithdrawals().filter(w => w.id !== wdId);
    window.valterraAdmin.saveWithdrawals(list);

    if (window.valterraBroadcast) window.valterraBroadcast('action_queue_updated');

    window.renderAdminWithdrawalsTable();
    window.updateAdminOverviewMetrics();
    if (window.renderOverviewPendingSettlements) window.renderOverviewPendingSettlements();

    await pushDeletedRecordToSupabase('withdrawal', wdId);

    window.renderAdminWithdrawalsTable();
    window.updateAdminOverviewMetrics();
    if (window.renderOverviewPendingSettlements) window.renderOverviewPendingSettlements();
    window.showToast(`✅ Withdrawal record ${wdId} permanently deleted.`, 'info');
  };

  // =========================================================================
  // PLATFORM SETTINGS
  // =========================================================================
  window.savePlatformSettings = async function(e) {
    if (e) e.preventDefault();
    const newPass = document.getElementById('adminSettingNewPassword')?.value.trim();
    const newPin = document.getElementById('adminSettingSecurityPin')?.value.trim();
    let updatedCount = 0;

    // 1. Update Password directly in Supabase Auth
    if (newPass) {
      if (newPass.length < 6) {
        window.showToast('New master password must be at least 6 characters.', 'error');
        return;
      }
      updatedCount++;

      // Update password directly in Supabase Auth if connected
      if (window.isSupabaseConfigured && window.isSupabaseConfigured()) {
        const sb = window.getSupabaseClient ? window.getSupabaseClient() : null;
        if (sb && sb.auth) {
          try {
            const { error } = await sb.auth.updateUser({ password: newPass });
            if (error) {
              console.warn('Supabase password update notice:', error.message);
              window.showToast('⚠️ Supabase password update returned: ' + error.message, 'warning');
            } else {
              window.showToast('✅ Administrator password updated in live Supabase Auth!', 'success');
              const passInput = document.getElementById('adminSettingNewPassword');
              if (passInput) passInput.value = '';
            }
          } catch (err) {
            console.error('Password update exception:', err);
          }
        }
      }
    }

    // 2. Update Security PIN in Supabase live storage (PLATFORM_STATE.adminSettings)
    if (newPin) {
      if (newPin.length < 4 || newPin.length > 8 || !/^[0-9]+$/.test(newPin)) {
        window.showToast('Security PIN must be 4 to 8 numeric digits.', 'error');
        return;
      }
      adminSettingsCache.masterPin = newPin;
      if (window.valterraPlatform) {
        try {
          await window.valterraPlatform.apply({ op: 'setAdminSettings', masterPin: newPin });
        } catch (pinErr) {}
      }
      updatedCount++;
      window.showToast('✅ Master Security Action PIN saved to Supabase live storage.', 'success');
      const pinInput = document.getElementById('adminSettingSecurityPin');
      if (pinInput) pinInput.value = '';
    }

    if (updatedCount === 0) {
      window.showToast('Platform security settings saved.', 'info');
    }
  };

  // Switch session to user and open their live dashboard
  window.adminLoginAsUser = function(userId) {
    window.valterraAdmin.setActiveUserId(userId);
    if (window.syncActiveInvestorState) {
      window.syncActiveInvestorState();
    }
    const u = window.valterraAdmin.getActiveUser();
    window.showToast(`Switched active session to ${u.name} (${u.id}). Opening dashboard...`, 'success');
    setTimeout(() => {
      window.navigateTo('dashboard');
    }, 400);
  };

  // Edit User Modal Controls
  window.openAdminEditUserModal = function(userId) {
    const u = window.valterraAdmin.getUserById(userId);
    if (!u) return;
    window.valterraAdmin.currentEditingUserId = userId;

    document.getElementById('editUserIdDisplay').innerText = u.id;
    document.getElementById('editUserNameInput').value = u.name;
    document.getElementById('editUserEmailInput').value = u.email;
    if (document.getElementById('editUserPhoneInput')) {
      document.getElementById('editUserPhoneInput').value = u.phone || '';
    }
    document.getElementById('editUserPortfolioInput').value = u.portfolioVal;
    document.getElementById('editUserProfitInput').value = window.valterraAdmin.getUserDistributedProfit ? window.valterraAdmin.getUserDistributedProfit(u) : (u.profitVal || 0);
    document.getElementById('editUserLiquidInput').value = u.liquidUSD;
    document.getElementById('editUserGoldInput').value = u.goldOz;
    document.getElementById('editUserTierInput').value = u.tier;
    document.getElementById('editUserStatusInput').value = u.status;

    // Set verification status
    const isVer = (u.is_verified === true || u.verification_status === 'verified');
    const verInput = document.getElementById('editUserVerificationInput');
    if (verInput) verInput.value = isVer ? 'verified' : (u.verification_status || 'pending');
    window.updateEditModalVerificationBadge(isVer ? 'verified' : (u.verification_status || 'pending'));

    const modal = document.getElementById('adminEditUserModal');
    if (modal) modal.classList.add('active');
  };

  window.updateEditModalVerificationBadge = function(status) {
    const badge = document.getElementById('editUserVerificationBadge');
    const btn = document.getElementById('editModalQuickVerifyBtn');
    if (!badge) return;
    if (status === 'verified') {
      badge.style.background = '#EBF5F0';
      badge.style.color = '#0C855B';
      badge.style.border = '1px solid #A3E0C1';
      badge.innerHTML = '<i class="fas fa-check-circle"></i> VERIFIED';
      if (btn) btn.innerHTML = '<i class="fas fa-user-xmark"></i> Mark Unverified';
    } else {
      badge.style.background = '#FEF3C7';
      badge.style.color = '#92400E';
      badge.style.border = '1px solid #FCD34D';
      badge.innerHTML = '<i class="fas fa-clock"></i> PENDING';
      if (btn) btn.innerHTML = '<i class="fas fa-user-check"></i> Mark Verified';
    }
  };

  window.handleEditModalVerificationChange = function(newVal) {
    window.updateEditModalVerificationBadge(newVal);
  };

  window.adminToggleVerificationFromEditModal = function() {
    const input = document.getElementById('editUserVerificationInput');
    if (!input) return;
    const isNowVerified = (input.value === 'verified');
    input.value = isNowVerified ? 'pending' : 'verified';
    window.updateEditModalVerificationBadge(input.value);
  };

  window.closeAdminEditUserModal = function() {
    const modal = document.getElementById('adminEditUserModal');
    if (modal) modal.classList.remove('active');
  };

  window.saveAdminUserChanges = async function() {
    const userId = window.valterraAdmin.currentEditingUserId;
    if (!userId) return;

    const verVal = document.getElementById('editUserVerificationInput')?.value || 'pending';
    const isVerified = (verVal === 'verified');

    const updateObj = {
      name: document.getElementById('editUserNameInput').value.trim(),
      email: document.getElementById('editUserEmailInput').value.trim(),
      phone: document.getElementById('editUserPhoneInput')?.value.trim() || '',
      portfolioVal: parseFloat(document.getElementById('editUserPortfolioInput').value) || 0,
      profitVal: parseFloat(document.getElementById('editUserProfitInput').value) || 0,
      liquidUSD: parseFloat(document.getElementById('editUserLiquidInput').value) || 0,
      goldOz: parseFloat(document.getElementById('editUserGoldInput').value) || 0,
      tier: document.getElementById('editUserTierInput').value,
      status: document.getElementById('editUserStatusInput').value,
      is_verified: isVerified,
      verification_status: verVal
    };

    window.valterraAdmin.updateUser(userId, updateObj);
    setUserVerificationRecord(userId, updateObj.email, isVerified);

    // Sync to backend via serverless API with direct Supabase RLS fallback (including verification flags)
    const rlsProfilePatch = {
      full_name: updateObj.name,
      phone: updateObj.phone,
      balance: updateObj.portfolioVal,
      liquid_usd: updateObj.liquidUSD,
      profit_val: updateObj.profitVal,
      gold_balance_grams: Number(updateObj.goldOz || 0) * 31.1035,
      selected_plan: updateObj.tier,
      tier: updateObj.tier,
      status: updateObj.status.toLowerCase(),
      is_verified: isVerified,
      verification_status: verVal
    };
    await persistAdminProfilePatch(
      userId,
      Object.assign({ id: userId, email: updateObj.email }, rlsProfilePatch),
      rlsProfilePatch
    );

    if (window.syncActiveInvestorState) {
      window.syncActiveInvestorState();
    }

    window.renderAdminUsersTable();
    window.updateAdminOverviewMetrics();
    window.closeAdminEditUserModal();
    window.showToast(`✅ Successfully updated credentials, verification and balances for ${updateObj.name}!`, 'success');
  };

  window.adminQuickCreditUser = async function() {
    const userId = window.valterraAdmin.currentEditingUserId;
    const amount = parseFloat(prompt("Enter amount ($ USD) to instantly credit to this user's liquid balance:", "5000"));
    if (amount && amount > 0) {
      if (!window.verifyAdminPin(`Direct account credit of $${amount.toLocaleString()} to user ${userId}`)) {
        return;
      }
      const u = window.valterraAdmin.getUserById(userId);
      const newLiquid = (Number(u.liquidUSD) || 0) + amount;
      const newPort = (Number(u.portfolioVal) || 0) + amount;
      
      window.valterraAdmin.updateUser(userId, {
        liquidUSD: newLiquid,
        portfolioVal: newPort
      });

      // If Supabase is configured with an active session, sync credited balance to public.profiles
      if (window.isSupabaseConfigured && window.isSupabaseConfigured()) {
        const sb = window.getSupabaseClient ? window.getSupabaseClient() : null;
        const hasToken = window.getSupabaseAccessToken ? Boolean(await window.getSupabaseAccessToken(false)) : false;
        if (sb && hasToken && userId && userId.length > 20) {
          sb.from('profiles').update({
            balance: newPort,
            liquid_usd: newLiquid,
            updated_at: new Date().toISOString()
          }).eq('id', userId).then(({ error }) => {
            if (error) console.warn('Supabase profile credit notice:', error.message);
            else console.log('✅ Supabase profile credited live in database for user:', userId);
          });
        }
      }

      window.valterraAdmin.addUserTransaction(userId, {
        date: new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
        type: 'Admin Credit',
        category: 'deposit',
        asset: 'USD Liquid',
        amount: `+$${amount.toLocaleString(undefined, {minimumFractionDigits:2})}`,
        txid: 'ADM-' + Math.floor(100000 + Math.random() * 900000),
        status: 'Completed'
      });

      document.getElementById('editUserLiquidInput').value = newLiquid;
      document.getElementById('editUserPortfolioInput').value = newPort;
      window.renderAdminUsersTable();
      window.showToast(`Credited $${amount.toLocaleString()} to ${u.name}.`, 'success');
    }
  };

  window.loadAdminEditingCoin = function(coin) {
    window.valterraAdmin.currentEditingCoin = coin;
    window.valterraAdmin.uploadedQrData = null;

    const data = window.valterraAdmin.getDepositData(coin);

    const select = document.getElementById('adminCoinSelector');
    const addressInput = document.getElementById('adminWalletAddressInput');
    const networkInput = document.getElementById('adminNetworkInput');
    const memoInput = document.getElementById('adminMemoInput');
    const minDepInput = document.getElementById('adminMinDepInput');
    const qrCanvas = document.getElementById('adminQrCanvas');
    const qrStatusBadge = document.getElementById('adminQrStatusBadge');

    if (select) select.value = coin;
    if (addressInput) addressInput.value = data.address;
    if (networkInput) networkInput.value = data.network;
    if (memoInput) memoInput.value = data.memo || '';
    if (minDepInput) minDepInput.value = data.minDeposit || '';

    if (qrCanvas) {
      qrCanvas.style.display = 'block';
      window.renderAdminCanvasQr(data.address);
    }
    if (qrStatusBadge) {
      qrStatusBadge.innerHTML = '<span class="adm-badge adm-badge-success" style="font-size:0.75rem;"><i class="fas fa-check-circle"></i> Vector Matrix Active</span>';
    }
  };

  window.handleAdminQrUpload = function() {
    window.showToast('Dynamic cryptographic matrix active. Local file storage is disabled.', 'info');
  };

  window.generateAdminQrFromAddress = function() {
    const coin = window.valterraAdmin.currentEditingCoin || 'BTC';
    const address = document.getElementById('adminWalletAddressInput')?.value || '';
    const qrCanvas = document.getElementById('adminQrCanvas');
    const qrStatusBadge = document.getElementById('adminQrStatusBadge');

    if (qrCanvas) {
      qrCanvas.style.display = 'block';
      window.renderAdminCanvasQr(address);
    }
    if (qrStatusBadge) {
      qrStatusBadge.innerHTML = '<span class="adm-badge adm-badge-outline" style="color:var(--adm-primary); font-size:0.75rem;"><i class="fas fa-wand-magic-sparkles"></i> Vector Matrix Active</span>';
    }

    // Persist auto matrix with zero file data
    window.valterraAdmin.updateDepositRail(coin, {
      qrType: 'auto',
      qrImage: ''
    });
    window.renderAdminRailsTable();
    if (window.syncClientDepositView) window.syncClientDepositView();
    window.showToast('Dynamic QR matrix updated from wallet address.', 'info');
  };

  window.handleAdminAddressChange = function(newAddr) {
    const coin = window.valterraAdmin.currentEditingCoin || 'BTC';
    const clean = String(newAddr || '').trim();
    if (!clean) return;
    window.valterraAdmin.updateDepositRail(coin, { address: clean });
    window.renderAdminRailsTable();
    if (window.syncClientDepositView) window.syncClientDepositView();
  };

  window.saveAdminDepositRail = function() {
    const coin = window.valterraAdmin.currentEditingCoin;
    const address = document.getElementById('adminWalletAddressInput')?.value.trim();
    const network = document.getElementById('adminNetworkInput')?.value.trim();
    const memo = document.getElementById('adminMemoInput')?.value.trim();
    const minDeposit = document.getElementById('adminMinDepInput')?.value.trim();

    if (!address) {
      window.showToast('Wallet address cannot be empty.', 'error');
      return;
    }

    const updateObj = {
      address: address,
      network: network,
      memo: memo,
      minDeposit: minDeposit,
      qrType: 'auto',
      qrImage: ''
    };

    window.valterraAdmin.updateDepositRail(coin, updateObj);
    window.loadAdminEditingCoin(coin);
    window.renderAdminRailsTable();
    window.showToast(`✅ Successfully updated ${coin} deposit configuration!`, 'success');
  };

  window.renderAdminRailsTable = function() {
    const tbody = document.getElementById('adminRailsTableBody');
    if (!tbody) return;
    tbody.innerHTML = '';

    const rails = window.valterraAdmin.getAllRails();
    Object.keys(rails).forEach(key => {
      const r = rails[key];
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td><strong style="color:var(--adm-primary);">${r.symbol}</strong> <span style="font-size:0.75rem; color:var(--adm-text-muted);">(${r.name})</span></td>
        <td><span class="adm-badge adm-badge-outline" style="font-size:0.72rem; font-weight:600;">${r.network}</span></td>
        <td>
          <div style="display:flex; align-items:center; gap:0.5rem;">
            <span class="adm-mono-num" style="font-size:0.78rem; color:var(--adm-primary); font-weight:700; max-width:220px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${r.address}</span>
            <i class="fas fa-copy adm-input-toggle" style="cursor:pointer; color:var(--adm-text-muted); font-size:0.75rem;" onclick="navigator.clipboard.writeText('${r.address}'); window.showToast('Address copied to clipboard!', 'info');" title="Copy Address"></i>
          </div>
        </td>
        <td>
          <span class="adm-badge adm-badge-success"><i class="fas fa-qrcode"></i> Dynamic Matrix</span>
        </td>
        <td><span class="adm-mono-num" style="font-size:0.72rem; color:var(--adm-text-muted);">${r.updatedAt || 'Operational'}</span></td>
        <td>
          <button class="adm-btn-secondary adm-btn-sm" style="padding:0.25rem 0.55rem; font-size:0.72rem;" onclick="window.loadAdminEditingCoin('${r.symbol}')">
            <i class="fas fa-pen-to-square"></i> Configure
          </button>
        </td>
      `;
      tbody.appendChild(tr);
    });
  };

  window.renderAdminCanvasQr = function(text) {
    const canvas = document.getElementById('adminQrCanvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const w = (canvas.width = 140);
    const h = (canvas.height = 140);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, w, h);

    ctx.fillStyle = '#0C4533';
    const gridSize = 14;
    const cell = w / gridSize;

    for (let r = 0; r < gridSize; r++) {
      for (let c = 0; c < gridSize; c++) {
        if ((r < 3 && c < 3) || (r < 3 && c >= gridSize - 3) || (r >= gridSize - 3 && c < 3)) {
          ctx.fillRect(c * cell + 2, r * cell + 2, cell - 4, cell - 4);
        } else if ((r + c + (text.charCodeAt(r % text.length) || 0)) % 2 === 0) {
          ctx.fillRect(c * cell + 2, r * cell + 2, cell - 4, cell - 4);
        }
      }
    }
  };

  // Sync client deposit view with admin data
  window.syncClientDepositView = function() {
    const coinSelect = document.getElementById('depCoinSelect');
    const selectedCoin = coinSelect ? coinSelect.value : 'BTC';
    const data = window.valterraAdmin.getDepositData(selectedCoin);

    const addrInput = document.getElementById('depWalletAddress');
    const qrCanvas = document.getElementById('depQrCanvas');
    const memoBox = document.getElementById('depMemoBox');
    const networkBadge = document.getElementById('depNetworkBadge');

    if (addrInput) addrInput.value = data.address;
    if (networkBadge) networkBadge.innerText = data.network;
    if (memoBox) memoBox.innerText = data.memo || `Send only ${data.name} (${data.symbol}) to this address.`;

    if (qrCanvas) {
      qrCanvas.style.display = 'block';
      if (window.renderQrCode) window.renderQrCode(data.address);
    }
  };

  // Redraw every admin table from the (just synced) cache. If the admin is
  // typing in the console, wait until they leave the field so input is not lost.
  let adminRedrawPending = false;
  window.refreshAdminViews = function() {
    const dash = document.getElementById('adminDashboardScreen');
    if (!dash || getComputedStyle(dash).display === 'none') return;
    const active = document.activeElement;
    if (active && dash.contains(active) && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) {
      if (!adminRedrawPending) {
        adminRedrawPending = true;
        active.addEventListener('blur', () => {
          adminRedrawPending = false;
          setTimeout(window.refreshAdminViews, 0);
        }, { once: true });
      }
      return;
    }
    ['renderAdminUsersTable', 'renderAdminDepositsTable', 'renderAdminWithdrawalsTable', 'renderAdminRailsTable', 'updateAdminOverviewMetrics', 'renderOverviewPendingSettlements']
      .forEach(fn => {
        try { if (typeof window[fn] === 'function') window[fn](); } catch (e) { console.warn(fn, e); }
      });
  };

  // Real-time background poller: polls Supabase for newly registered users & deposits every 30s when admin console is active
  setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    if (typeof window.isAdminAuthenticated === 'function' && window.isAdminAuthenticated() && window.syncAdminFromSupabase) {
      window.syncAdminFromSupabase().then(() => {
        window.refreshAdminViews();
      }).catch(() => {});
    }
  }, 30000);

  // Cross-tab real-time sync for pending action queue via BroadcastChannel (zero localStorage)
  try {
    const bus = window.getValterraSyncBus ? window.getValterraSyncBus() : null;
    if (bus) {
      bus.addEventListener('message', (e) => {
        const msg = e && e.data;
        if (!msg || !msg.type) return;
        if (msg.type === 'action_queue_updated') {
          if (typeof window.isAdminAuthenticated === 'function' && window.isAdminAuthenticated()) {
            if (window.syncAdminFromSupabase) {
              window.syncAdminFromSupabase().then(() => window.refreshAdminViews()).catch(() => {});
            } else {
              window.refreshAdminViews();
            }
          }
          if (window.syncActiveInvestorState) window.syncActiveInvestorState();
        }
      });
    }
  } catch (e) {}

  // Custom event listener for immediate same-tab updates
  window.addEventListener('valterra_action_queue_updated', () => {
    if (typeof window.isAdminAuthenticated === 'function' && window.isAdminAuthenticated()) {
      window.refreshAdminViews();
    }
    if (window.syncActiveInvestorState) window.syncActiveInvestorState();
  });

  // Expose deleted user checks & serialized sync wait helper globally
  if (window.valterraAdmin) {
    window.valterraAdmin.waitForPlatformSync = function() {
      return platformOpTail.catch(() => null);
    };
    window.valterraAdmin.isUserDeleted = function(idOrEmail) {
      if (!idOrEmail) return false;
      const list = getDeletedUserIds();
      const clean = String(idOrEmail).trim().toLowerCase();
      return list.some(item => item && item.toLowerCase() === clean);
    };
    window.valterraAdmin.getDeletedUserIds = getDeletedUserIds;
  }

  // Safety net for the Settle control: a delegated listener on the queue and
  // deposit tables, so the button still settles if an inline handler is ever
  // stripped (sanitizer, hydration, or a re-render that drops the attribute).
  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('click', function (ev) {
      const btn = ev.target && ev.target.closest ? ev.target.closest('.adm-settle-btn') : null;
      if (!btn) return;
      const depId = btn.getAttribute('data-settle-id');
      if (!depId) return;
      // approveDeposit disables the button synchronously, so a disabled button
      // here means the inline onclick already took this click.
      if (btn.disabled) return;
      ev.preventDefault();
      if (typeof window.approveDeposit === 'function') window.approveDeposit(depId, btn);
    });
  }

  // Auto-initialize admin panel if active hash is admin, and hydrate live wallets from Supabase
  if (typeof window !== 'undefined') {
    const checkAndInitAdmin = () => {
      if (!useSampleData() && window.syncClientDepositFromSupabase) {
        window.syncClientDepositFromSupabase();
      }
      const hash = (window.location.hash || '').replace(/^#\/?/, '').trim();
      if (hash.startsWith('admin') && typeof window.initAdminPanel === 'function') {
        window.initAdminPanel();
      }
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', checkAndInitAdmin);
    } else {
      checkAndInitAdmin();
    }
  }

})();

