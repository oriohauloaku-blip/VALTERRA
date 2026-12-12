/**
 * Valterra Capital - Institutional Authentication & Investor Dashboard Engine
 * Binance / BlackRock / Coinbase / Morgan Stanley Standard
 */

(function() {
  'use strict';

  // 1. Initial State synchronized with Admin DB
  const investorState = {
    user: {
      name: 'Investor',
      email: '',
      id: '',
      tier: 'Standard Investor',
      isLoggedIn: false,
      portfolioVal: 0.00,
      profitVal: 0.00,
      goldOz: 0.00,
      cryptoCoins: 0,
      liquidUSD: 0.00,
      referralPartners: 0,
      referralCommission: 0.00,
      referralCode: '',
      referralLink: '',
      activeInvestments: []
    },
    transactions: []
  };

  // Expose globally
  window.investorState = investorState;

  // Resolve live verification status across the profile record and PLATFORM_STATE
  function resolveLiveVerificationState(authUser, profile, platformView) {
    const meta = (authUser && authUser.user_metadata) || {};
    const manualPending = meta.manual_verification_override === 'pending';
    const platformVerified = (platformView && platformView.verified !== null && platformView.verified !== undefined)
      ? Boolean(platformView.verified)
      : null;
    const metaLinkVerified = meta.email_link_verified !== undefined
      ? Boolean(meta.email_link_verified)
      : null;
    const providerVerified = Boolean(
      authUser &&
      (authUser.email_confirmed_at || authUser.confirmed_at) &&
      meta.email_confirm_bypassed !== true &&
      !manualPending
    );
    const profilePending = Boolean(
      (profile && (profile.verification_status === 'pending' || profile.is_verified === false)) ||
      meta.verification_status === 'pending'
    );
    const profileVerified = Boolean(
      profile && (
        (profile.is_verified === true && profile.verification_status !== 'pending') ||
        profile.verification_status === 'verified'
      )
    );
    // A verified users-table profile is authoritative: a stale platform-blob
    // `false` (written by init_pending before token confirmation synced it)
    // must never veto it and bounce the investor back to the verify screen.
    // The blob `false` still gates accounts whose profile is not verified.
    const isVerified = Boolean(
      (platformVerified === true) ||
      (metaLinkVerified === true) ||
      (providerVerified && !manualPending) ||
      (profileVerified && !manualPending && platformVerified !== false) ||
      (profileVerified && !manualPending && profile.is_verified === true)
    );
    const needsServerSync = Boolean(
      isVerified &&
      (providerVerified || profileVerified) &&
      (profilePending || !profileVerified || platformVerified !== true || metaLinkVerified !== true)
    );
    return {
      isVerified,
      verificationStatus: isVerified ? 'verified' : 'pending',
      providerVerified,
      needsServerSync
    };
  }

  const syncedVerificationIds = new Set();
  async function syncEmailConfirmationToServer(authUser, accessToken) {
    if (!authUser) return;
    const userId = authUser.id || '';
    const cleanEmail = String(authUser.email || '').trim().toLowerCase();
    const key = userId || cleanEmail;
    if (!key || syncedVerificationIds.has(key)) return;
    syncedVerificationIds.add(key);
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
      const res = await fetch('/api/verify-email', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          action: 'confirm',
          id: userId,
          email: cleanEmail
        })
      });
      if (!res || !res.ok) syncedVerificationIds.delete(key);
    } catch (e) {
      syncedVerificationIds.delete(key);
    }
  }

  // Retrieve stored active investments safely from the server-synced memory store
  const getUserActiveInvestments = function(idOrEmail) {
    if (!idOrEmail) return [];
    try {
      if (window.valterraAdmin && window.valterraAdmin.getStoredUserInvestments) {
        const fromAdmin = window.valterraAdmin.getStoredUserInvestments(idOrEmail);
        if (Array.isArray(fromAdmin) && fromAdmin.length > 0) return fromAdmin;
      }
    } catch (e) {}
    return [];
  };

  // Helper to reliably check if an investor is authenticated
  window.isInvestorLoggedIn = function() {
    if (sessionStorage.getItem('valterra_logged_out') === 'true') return false;
    if (sessionStorage.getItem('valterra_session_active') !== 'true') return false;
    const u = investorState.user;
    if (u && (u.id || u.email)) {
      if (window.valterraAdmin && window.valterraAdmin.isUserDeleted) {
        if (window.valterraAdmin.isUserDeleted(u.id) || window.valterraAdmin.isUserDeleted(u.email)) {
          return false;
        }
      }
      if (u.isLoggedIn) return true;
    }
    if (window.valterraAdmin && window.valterraAdmin.getActiveUser) {
      const activeU = window.valterraAdmin.getActiveUser();
      if (activeU && (activeU.id || activeU.email) && u && u.isLoggedIn) return true;
    }
    return false;
  };

  // Immediate termination handler for deleted accounts
  window.terminateDeletedSession = function(reason) {
    investorState.user.id = '';
    investorState.user.name = 'Investor';
    investorState.user.email = '';
    investorState.user.phone = '';
    investorState.user.isLoggedIn = false;
    investorState.user.is_verified = false;
    investorState.user.verification_status = 'pending';
    investorState.user.portfolioVal = 0.00;
    investorState.user.profitVal = 0.00;
    investorState.user.liquidUSD = 0.00;
    investorState.user.goldOz = 0.00;
    investorState.user.cryptoCoins = 0;
    investorState.user.activeInvestments = [];
    investorState.transactions = [];
    try {
      sessionStorage.removeItem('valterra_active_user_id');
      sessionStorage.removeItem('valterra_session_active');
      sessionStorage.removeItem('valterra_pending_email');
      sessionStorage.removeItem('valterra_pending_verification');
      sessionStorage.removeItem('valterra_last_activity');
      sessionStorage.removeItem('valterra_prev_view');
      sessionStorage.setItem('valterra_logged_out', 'true');
    } catch (e) {}
    if (window.sbSignOut) {
      try { window.sbSignOut(); } catch (e) {}
    }
    if (window.valterraAdmin) {
      window.valterraAdmin.setActiveUserId(null);
    }
    window.syncActiveInvestorState();
    if (window.updateHeaderAuthUI) window.updateHeaderAuthUI();
    window.showToast(reason || 'Account closed by Administration. Session ended.', 'error');
    window.appNavHistory = ['home', 'signin'];
    try {
      history.replaceState({ page: 'signin' }, '', '#signin');
    } catch (e) {}
    window.navigateTo('signin', false);
  };

  // Sync state with Admin active user
  // live-sync.js calls this by name; the real renderer is defined further down this file.
  window.renderTransactionsTable = function() {
    if (window.renderFullTxTable) window.renderFullTxTable(investorState.transactions);
  };

  window.syncActiveInvestorState = function() {
    let adminUser = null;
    if (window.valterraAdmin && window.valterraAdmin.getActiveUser) {
      adminUser = window.valterraAdmin.getActiveUser();
    }

    // Check if the current user has been deleted by an administrator
    if (adminUser && (adminUser.id || adminUser.email)) {
      if (window.valterraAdmin && window.valterraAdmin.isUserDeleted) {
        if (window.valterraAdmin.isUserDeleted(adminUser.id) || window.valterraAdmin.isUserDeleted(adminUser.email)) {
          window.terminateDeletedSession('This account has been closed by administration. Session terminated.');
          return;
        }
      }
    }
    
    if (adminUser && (adminUser.id || adminUser.email)) {
      const hasActiveSession = (sessionStorage.getItem('valterra_session_active') === 'true') && 
                               (sessionStorage.getItem('valterra_logged_out') !== 'true');
      investorState.user.isLoggedIn = hasActiveSession;
      const activeInvs = (Array.isArray(adminUser.activeInvestments) && adminUser.activeInvestments.length > 0)
        ? adminUser.activeInvestments
        : getUserActiveInvestments(adminUser.id || adminUser.email);

      const isVer = (adminUser.is_verified === true || adminUser.verification_status === 'verified');
      const verStat = (isVer ? 'verified' : (adminUser.verification_status || 'pending'));

      if (isVer && adminUser.is_verified !== true) {
        adminUser.is_verified = true;
        adminUser.verification_status = 'verified';
        if (window.valterraAdmin && window.valterraAdmin.saveUsers) {
          window.valterraAdmin.saveUsers();
        }
      }

      Object.assign(investorState.user, {
        name: adminUser.name || 'Investor',
        email: adminUser.email || '',
        phone: adminUser.phone || '',
        country: adminUser.country || 'United States',
        id: adminUser.id,
        tier: adminUser.tier || 'Standard Investor',
        status: adminUser.status || 'Active',
        is_verified: isVer,
        verification_status: verStat,
        portfolioVal: Number(adminUser.portfolioVal) || 0,
        profitVal: Number(adminUser.profitVal) || 0,
        goldOz: Number(adminUser.goldOz) || 0,
        liquidUSD: Number(adminUser.liquidUSD) || 0,
        referralPartners: Number(adminUser.referralPartners) || 0,
        referralCommission: Number(adminUser.referralCommission) || 0.00,
        referralCode: adminUser.referralCode || '',
        referralLink: adminUser.referralLink || '',
        activeInvestments: activeInvs
      });
      investorState.transactions = Array.isArray(adminUser.transactions) ? adminUser.transactions : [];
    } else {
      // Clean guest state when no user is active
      investorState.user.isLoggedIn = false;
      investorState.user.portfolioVal = 0.00;
      investorState.user.profitVal = 0.00;
      investorState.user.goldOz = 0.00;
      investorState.user.liquidUSD = 0.00;
      investorState.user.referralPartners = 0;
      investorState.user.referralCommission = 0.00;
      investorState.user.activeInvestments = [];
      investorState.transactions = [];
    }

    // Render Dashboard UI with dynamic values
    const u = investorState.user;
    
    // Topbar and Banner user meta
    if (window.Tawk_API && typeof window.Tawk_API.setAttributes === 'function' && u.email) {
      window.Tawk_API.setAttributes({
        name: u.name || 'Investor',
        email: u.email
      }, function() {});
    }

    document.querySelectorAll('.inst-user-name').forEach(el => el.innerText = u.name);
    document.querySelectorAll('.inst-user-tier').forEach(el => el.innerText = u.tier);
    
    const welcomeNameEl = document.getElementById('dashWelcomeName');
    if (welcomeNameEl) welcomeNameEl.innerText = (u.name || 'Investor').split(' ')[0] || u.name;

    const topUserNameEl = document.getElementById('topUserName');
    if (topUserNameEl) topUserNameEl.innerText = u.name;

    const initials = (u.name || 'IN').split(' ').filter(Boolean).map(n => n[0]).join('').substring(0, 2).toUpperCase() || 'IN';
    document.querySelectorAll('.inst-avatar-chip').forEach(el => el.innerText = initials);
    
    const topUserAvatar = document.getElementById('topUserAvatar');
    if (topUserAvatar) topUserAvatar.innerText = initials;

    const invIdEl = document.getElementById('dashInvestorId');
    if (invIdEl) {
      const rawId = (u.id || '').replace(/^USR-/, '');
      invIdEl.innerText = rawId ? `#ARV-${rawId.slice(0, 8).toUpperCase()}` : '#ARV-CLIENT';
    }

    // Suspended Account Banner Display & Verification Badge Sync
    const isSuspended = (u.status === 'Suspended' || u.status === 'suspended');
    const isVerified = (u.is_verified === true || u.verification_status === 'verified');

    const suspendedBanner = document.getElementById('dashSuspendedBanner');
    if (suspendedBanner) {
      suspendedBanner.style.display = isSuspended ? 'block' : 'none';
    }

    const topVerEl = document.getElementById('topUserVerificationStatus');
    if (topVerEl) {
      if (isSuspended) {
        topVerEl.style.color = '#DC2626';
        topVerEl.innerHTML = '<i class="fas fa-ban"></i> Account Suspended';
      } else if (!isVerified) {
        topVerEl.style.color = '#D97706';
        topVerEl.innerHTML = '<i class="fas fa-clock"></i> Verification Pending';
      } else {
        topVerEl.style.color = '#0C855B';
        topVerEl.innerHTML = '<i class="fas fa-check-circle"></i> Verified Member';
      }
    }

    const membershipBadge = document.getElementById('dashMembershipBadge');
    if (membershipBadge) {
      if (isSuspended) {
        membershipBadge.style.color = '#DC2626';
        membershipBadge.innerHTML = '<i class="fas fa-ban"></i> Suspended';
      } else {
        membershipBadge.style.color = '#C5ED45';
        membershipBadge.innerHTML = '<i class="fas fa-shield-check"></i> ' + (u.tier || 'Verified Member');
      }
    }

    const settingVerBadge = document.getElementById('settingVerificationBadge');
    if (settingVerBadge) {
      settingVerBadge.style.background = 'rgba(16,185,129,0.2)';
      settingVerBadge.style.borderColor = 'rgba(16,185,129,0.4)';
      settingVerBadge.style.color = '#A7F3D0';
      settingVerBadge.innerHTML = '<i class="fas fa-check-circle" style="font-size:0.7rem;"></i> Verified &amp; Active';
    }

    const verBanner = document.getElementById('userVerificationNoticeBanner');
    if (verBanner) {
      verBanner.remove();
    }

    // Balances
        // Balances (include contracts awaiting desk approval so TOTAL never reads $0 after invest)
    const pendingPrincipal = (Array.isArray(u.activeInvestments) ? u.activeInvestments : []).reduce(function (sum, inv) {
      var st = String((inv && inv.status) || '');
      if (st === 'Pending Approval' || st === 'Pending' || st === 'Pending Verification') {
        var pa = Number(String(inv.amount).replace(/[^0-9.]/g, '')) || Number(inv.amount) || 0;
        return sum + pa;
      }
      return sum;
    }, 0);
    // TOTAL ACCOUNT VALUE = what the investor put in plus what it has earned.
    // The profile balance is the server's number, but a settle can land in the
    // contract blob a moment before the profile PATCH is visible to this tab,
    // so never show less than the live contracts are worth.
    const activeContracts = (Array.isArray(u.activeInvestments) ? u.activeInvestments : []).filter(function (inv) {
      var st = String((inv && inv.status) || '');
      return st === 'Active' || st === 'Compounding';
    });
    const activePrincipal = activeContracts.reduce(function (sum, inv) {
      return sum + (Number(String(inv.amount).replace(/[^0-9.]/g, '')) || 0);
    }, 0);
    const activeProfit = activeContracts.reduce(function (sum, inv) {
      return sum + (Number(inv.accruedProfit) || Number(inv.dailyProfit) || 0);
    }, 0);
    const displayTotal = Math.max(Number(u.portfolioVal) || 0, activePrincipal + activeProfit) + pendingPrincipal;
const portEl = document.getElementById('dashPortfolioVal');
    if (portEl) portEl.innerText = '$' + displayTotal.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});

    const metricTotalEl = document.getElementById('metricTotalVal');
    if (metricTotalEl) metricTotalEl.innerText = '$' + displayTotal.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});

    const profitEl = document.getElementById('dashProfitVal');
    if (profitEl) profitEl.innerText = '+$' + (Number(u.profitVal) || 0).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});

    const liquidEl = document.getElementById('dashLiquidVal');
    const liquidSub = document.getElementById('dashLiquidSub') || (liquidEl ? liquidEl.nextElementSibling : null);

    const goldEl = document.getElementById('dashGoldOzVal');
    if (goldEl) goldEl.innerText = (Number(u.goldOz) || 0).toFixed(2) + ' oz';

    // Active Investment Overview Bar Elements
    const invListForBar = Array.isArray(u.activeInvestments) ? u.activeInvestments : [];
    const activeInv = invListForBar.find(function (i) { return i && (i.status === 'Active' || i.status === 'Compounding'); }) || invListForBar[0] || null;
    const invNameEl = document.getElementById('dashActiveInvestmentName');
    const invAmtEl = document.getElementById('dashActiveInvestmentAmount');
    const invProfitEl = document.getElementById('dashActiveInvestmentDailyProfit');
    const invStatusEl = document.getElementById('dashActiveInvestmentStatus');
    const accrualWrapEl = document.getElementById('dashActiveAccrualWrap');
    const growthEl = document.getElementById('dashGrowthPercent');

    if (activeInv) {
      let rate = Number(activeInv.dailyRate);
      if (!rate || isNaN(rate)) {
        const pName = (activeInv.planName || u.tier || '').toLowerCase();
        if (pName.includes('silver')) rate = 0.15;
        else if (pName.includes('gold') && (pName.includes('plan') || pName.includes('18%'))) rate = 0.18;
        else if (pName.includes('diamond')) rate = 0.20;
        else if (pName.includes('btc') || pName.includes('bitcoin')) rate = 0.14;
        else if (pName.includes('eth') || pName.includes('ethereum')) rate = 0.12;
        else if (pName.includes('bullion')) rate = 0.08;
        else rate = 0.10;
        activeInv.dailyRate = rate;
      }
      const numAmt = Number(String(activeInv.amount).replace(/[^0-9.]/g, '')) || 0;
      activeInv.amount = numAmt;
      const dailyEarn = Number(activeInv.dailyProfit) || (numAmt * rate);
      activeInv.dailyProfit = dailyEarn;
    }

    if (activeInv && (activeInv.status === 'Active' || activeInv.status === 'Compounding')) {
      // APPROVED & ACTIVE: Live yield accrual runs — unless the account is
      // suspended, in which case the investment is paused and earns nothing.
      const accountSuspended = (u.status === 'Suspended' || u.status === 'suspended');
      if (invNameEl) invNameEl.innerText = activeInv.planName || activeInv.tier || 'Active Investment Plan';
      if (invAmtEl) invAmtEl.innerText = '$' + (Number(activeInv.amount) || 0).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});
      const dailyEarn = activeInv.dailyProfit || (Number(activeInv.amount) * (activeInv.dailyRate || 0.1));
      if (invProfitEl) invProfitEl.innerText = accountSuspended
        ? 'Paused — no yield accrues'
        : '+$' + Number(dailyEarn).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2}) + ' / day';
      if (liquidEl) liquidEl.innerText = accountSuspended
        ? 'Paused'
        : '+$' + Number(dailyEarn).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2}) + ' / day';
      if (liquidSub) liquidSub.innerHTML = accountSuspended
        ? '<span style="color:#DC2626; font-weight:700;"><i class="fas fa-pause"></i> Investment paused by Compliance</span>'
        : `Available to withdraw: <strong>$${(Number(u.liquidUSD) || Number(dailyEarn)).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}</strong> • Paid daily`;
      if (invStatusEl) {
        if (accountSuspended) {
          invStatusEl.className = 'inst-status-badge inst-status-pending';
          invStatusEl.style.cssText = 'font-size:0.68rem; padding:0.18rem 0.55rem; margin-left:auto; background:#FEE2E2; color:#991B1B; border:1px solid #FCA5A5; font-weight:700;';
          invStatusEl.innerHTML = '<i class="fas fa-pause" style="font-size:0.55rem; color:#DC2626;"></i> Paused — Account Suspended';
        } else {
          invStatusEl.className = 'inst-status-badge inst-status-completed';
          invStatusEl.style.cssText = 'font-size:0.68rem; padding:0.18rem 0.55rem; margin-left:auto;';
          invStatusEl.innerHTML = '<i class="fas fa-circle-check" style="font-size:0.55rem; color:#0C855B;"></i> Active &amp; Compounding';
        }
      }
      if (accrualWrapEl) {
        accrualWrapEl.innerHTML = accountSuspended
          ? '• Yield: <strong style="color:#DC2626;">Paused while suspended</strong>'
          : `• Today's Yield: <strong style="color:#0C855B;" id="dashActiveAccruedProfit">+$${(Number(activeInv.todayProfit) || 0).toFixed(2)}</strong> <span id="dashActiveAccrualReset" style="color:#5B7A6C; font-weight:600;"></span>`;
        accrualWrapEl.style.display = 'inline';
      }
      if (growthEl) growthEl.innerText = accountSuspended ? '+0.00%' : `+${((activeInv.dailyRate || 0.1) * 100).toFixed(0)}.00%`;

      // Start live compounding return counter
      if (window.startLiveInvestmentAccrual) {
        window.startLiveInvestmentAccrual();
      }
    } else if (activeInv && (activeInv.status === 'Pending Approval' || activeInv.status === 'Pending' || activeInv.status === 'Pending Verification')) {
      // SUBMITTED BUT PENDING DESK APPROVAL: Must be approved before live yield starts
      if (invNameEl) invNameEl.innerText = activeInv.planName || activeInv.tier || 'Pending Investment Plan';
      if (invAmtEl) invAmtEl.innerText = '$' + (Number(activeInv.amount) || 0).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});
      const dailyEarn = activeInv.dailyProfit || (Number(activeInv.amount) * (activeInv.dailyRate || 0.1));
      if (invProfitEl) invProfitEl.innerText = '+$' + Number(dailyEarn).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2}) + ' / day (Starts on Approval)';
      if (liquidEl) liquidEl.innerText = '+$' + Number(dailyEarn).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2}) + ' / day';
      if (liquidSub) liquidSub.innerHTML = '<span style="color:#D97706; font-weight:700;"><i class="fas fa-clock"></i> Starts upon desk approval</span>';
      if (invStatusEl) {
        invStatusEl.className = 'inst-status-badge inst-status-pending';
        invStatusEl.style.cssText = 'font-size:0.68rem; padding:0.18rem 0.55rem; margin-left:auto; background:#FEF3C7; color:#B45309; border:1px solid #FCD34D; font-weight:700;';
        invStatusEl.innerHTML = '<i class="fas fa-clock" style="font-size:0.55rem; color:#D97706;"></i> Pending Desk Approval';
      }
      if (accrualWrapEl) {
        accrualWrapEl.innerHTML = '• Live Yield: <strong style="color:#D97706;">Awaiting Desk Approval</strong>';
        accrualWrapEl.style.display = 'inline';
      }
      if (growthEl) growthEl.innerText = '+0.00%';

      // Live yield does NOT start until approved
      if (window.liveYieldInterval) clearInterval(window.liveYieldInterval);
    } else {
      if (invNameEl) invNameEl.innerText = 'No Active Investment';
      if (invAmtEl) invAmtEl.innerText = '$0.00';
      if (invProfitEl) invProfitEl.innerText = '$0.00 / day';
      if (liquidEl) liquidEl.innerText = '$' + (Number(u.liquidUSD) || 0).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});
      if (liquidSub) liquidSub.innerText = 'Ready to withdraw or invest in a new plan';
      if (invStatusEl) {
        invStatusEl.className = 'inst-status-badge inst-status-pending';
        invStatusEl.style.cssText = 'font-size:0.68rem; padding:0.15rem 0.5rem; margin-left:auto;';
        invStatusEl.innerHTML = '<i class="fas fa-circle" style="font-size:0.4rem; color:#8FA89B;"></i> No Active Plan';
      }
      if (accrualWrapEl) accrualWrapEl.style.display = 'none';
      if (growthEl) growthEl.innerText = '+0.00%';
      if (window.liveYieldInterval) clearInterval(window.liveYieldInterval);
    }

    // Dynamic withdrawal options with actual user balances
    const wdSelect = document.getElementById('wdWalletSelect');
    if (wdSelect) {
      const liqFormatted = (Number(u.liquidUSD) || 0).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});
      wdSelect.innerHTML = `
        <option value="USD">USD Liquid Balance ($${liqFormatted} Available)</option>
        <option value="BTC">Bitcoin (0.0000 BTC Available)</option>
        <option value="ETH">Ethereum (0.0000 ETH Available)</option>
        <option value="USDT">Tether (USDT TRC-20)</option>
      `;
    }

    // Settings Profile Card Display
    const settingNameEl = document.getElementById('settingDisplayName');
    if (settingNameEl) settingNameEl.innerText = u.name;

    const settingEmailEl = document.getElementById('settingDisplayEmail');
    if (settingEmailEl) settingEmailEl.innerText = u.email || 'No email registered';

    const settingUserIdEl = document.getElementById('settingDisplayUserId');
    if (settingUserIdEl) {
      const rawId = (u.id || '').replace(/^USR-/, '');
      settingUserIdEl.innerText = rawId ? `#ARV-${rawId.slice(0, 8).toUpperCase()}` : '#ARV-CLIENT';
    }

    const settingTierEl = document.getElementById('settingDisplayTier');
    if (settingTierEl) settingTierEl.innerText = u.tier || 'Standard Investor';

    const settingRefEl = document.getElementById('settingDisplayRefCode');
    if (settingRefEl) {
      settingRefEl.innerText = u.referralCode || (u.id ? 'ARV-' + u.id.slice(0, 6).toUpperCase() : 'ARV-VIP');
    }

    const settingAvatarChip = document.getElementById('settingAvatarChip');
    if (settingAvatarChip) settingAvatarChip.innerText = initials;

    // Settings Inputs
    const nameInput = document.getElementById('settingFullName');
    const emailInput = document.getElementById('settingEmail');
    const phoneInput = document.getElementById('settingPhone');
    const countryInput = document.getElementById('settingCountry');

    if (nameInput) nameInput.value = u.name;
    if (emailInput) emailInput.value = u.email;
    if (phoneInput) phoneInput.value = u.phone || '';
    if (countryInput) countryInput.value = u.country || 'United States';

    // Synchronize Referral UI if service is loaded
    if (window.valterraReferral && window.valterraReferral.renderReferralUI) {
      try {
        window.valterraReferral.renderReferralUI(u);
      } catch (e) {
        console.warn('Referral UI sync notice:', e);
      }
    }

    // Transactions Table
    if (window.renderFullTxTable) {
      if (window.filterTxCategory && window.currentTxFilter && window.currentTxFilter !== 'all') {
        window.filterTxCategory(window.currentTxFilter);
      } else {
        window.renderFullTxTable(investorState.transactions);
      }
    }

    // Active Investments Table
    if (window.renderActiveInvestmentsTable) {
      window.renderActiveInvestmentsTable(investorState.user.activeInvestments);
    }

    // Sync Referral Program UI via Referral API
    if (window.valterraReferral) {
      window.valterraReferral.renderReferralUI(u);
    }

    // Synchronize desktop and mobile navigation header state
    if (window.updateHeaderAuthUI) {
      window.updateHeaderAuthUI();
    }
  };

  // 2. Global Tab Navigation
  window.switchInstTab = function(tabId, el) {
    document.querySelectorAll('.inst-dash-tab-pane').forEach(p => p.classList.remove('active'));
    document.querySelectorAll('.inst-sidebar-link').forEach(l => l.classList.remove('active'));
    document.querySelectorAll('.inst-bottom-nav-item').forEach(b => b.classList.remove('active'));

    const pane = document.getElementById(`pane-${tabId}`);
    if (pane) {
      pane.classList.add('active');
    }

    let activePill = null;
    if (el && el.classList.contains('inst-sidebar-link')) {
      el.classList.add('active');
      activePill = el;
    } else {
      const link = document.querySelector(`.inst-sidebar-link[href="#dash-${tabId}"]`) ||
                   document.querySelector(`.inst-sidebar-link[onclick*="'${tabId}'"]`);
      if (link) {
        link.classList.add('active');
        activePill = link;
      }
    }

    if (activePill && activePill.scrollIntoView && window.innerWidth <= 900) {
      activePill.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    }

    const bNav = document.querySelector(`.inst-bottom-nav-item[data-tab="${tabId}"]`);
    if (bNav) bNav.classList.add('active');

    // Scroll to top of dashboard content on tab switch
    const content = document.querySelector('.inst-dash-content');
    if (content) content.scrollTop = 0;
    window.scrollTo({ top: 0, behavior: 'smooth' });

    // Trigger charts redraw if switching to home or portfolio
    if (tabId === 'home' && window.valterraCharts) {
      setTimeout(() => {
        window.valterraCharts.initGrowthChart();
        window.valterraCharts.initDonutChart();
      }, 100);
    }

    if (tabId === 'deposits') {
      if (window.syncClientDepositFromSupabase) {
        window.syncClientDepositFromSupabase();
      } else if (window.syncClientDepositView) {
        window.syncClientDepositView();
      } else {
        window.renderQrCode('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq');
      }
    }

    if (tabId === 'transactions') {
      window.renderFullTxTable(investorState.transactions);
    }
  };

  // =========================================================================
  // GOOGLE reCAPTCHA v3 CONTROLLER (SCORE-BASED INVISIBLE PROTECTION)
  // =========================================================================
  window.RECAPTCHA_SITE_KEY = (typeof window !== 'undefined' && window.ENV_RECAPTCHA_SITE_KEY) || '6Lep0TEuAAAAAKe1isyIBLB7sRayzg_xZeWe6K9f';

  /**
   * Request a reCAPTCHA v3 token with a bounded timeout so blocked/stalled scripts never freeze Sign In or Sign Up.
   */
  window.executeRecaptchaV3 = function(actionName, timeoutMs = 2500) {
    return new Promise((resolve) => {
      if (!window.grecaptcha || typeof window.grecaptcha.ready !== 'function') {
        return resolve(null);
      }
      let settled = false;
      const done = (token) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(token || null);
      };
      const timer = setTimeout(() => {
        console.warn('reCAPTCHA v3 timed out; continuing without blocking user.');
        done(null);
      }, timeoutMs);
      try {
        window.grecaptcha.ready(function() {
          if (settled) return;
          try {
            Promise.resolve(
              window.grecaptcha.execute(window.RECAPTCHA_SITE_KEY, { action: actionName || 'submit' })
            )
              .then((token) => done(token))
              .catch((err) => {
                console.warn('reCAPTCHA v3 execute warning:', err);
                done(null);
              });
          } catch (innerErr) {
            console.warn('reCAPTCHA v3 execute error:', innerErr);
            done(null);
          }
        });
      } catch (e) {
        console.warn('reCAPTCHA v3 error:', e);
        done(null);
      }
    });
  };

  /**
   * Verify a reCAPTCHA v3 action with bounded fetch timeout; returns { blocked: true } only on confirmed bot 403.
   */
  window.verifyRecaptchaAction = async function(actionName, blockedMessage, timeoutMs = 3500) {
    try {
      const token = await window.executeRecaptchaV3(actionName);
      if (!token) return { blocked: false };

      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller
        ? setTimeout(() => { try { controller.abort(); } catch (e) {} }, timeoutMs)
        : null;
      try {
        const verifyRes = await fetch('/api/verify-recaptcha', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token }),
          signal: controller ? controller.signal : undefined
        });
        if (verifyRes && verifyRes.status === 403) {
          const resData = await verifyRes.json().catch(() => ({}));
          if (resData && resData.isBot) {
            window.showToast(blockedMessage || '⛔ Automated activity blocked by Google reCAPTCHA.', 'error');
            return { blocked: true };
          }
        }
      } finally {
        if (timer) clearTimeout(timer);
      }
    } catch (e) {
      console.warn('reCAPTCHA execution note:', e);
    }
    return { blocked: false };
  };


  // Duplicate-email notice for the signup form: one structured signal drives
  // the inline #kycEmailError box (with a Sign in action), the email field
  // highlight, and an unmissable toast. Used by the pre-submit check while
  // typing and by the registration submit handler on a server `email_exists`.
  window.showEmailExistsNotice = function(email) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const message = 'This email already exists. Please sign in.';
    const input = document.getElementById('kycEmail');
    const errBox = document.getElementById('kycEmailError');
    if (input) {
      input.style.borderColor = '#DC2626';
      input.style.backgroundColor = '#FEF2F2';
      if (cleanEmail && !input.value) input.value = cleanEmail;
      input.setAttribute('aria-invalid', 'true');
      try { input.focus(); } catch (e) {}
    }
    if (errBox) {
      const span = errBox.querySelector('span');
      if (span) {
        span.innerText = message;
      } else {
        errBox.textContent = message;
      }
      errBox.style.display = 'block';
      if (!errBox.querySelector('[data-email-exists-signin]')) {
        const link = document.createElement('a');
        link.setAttribute('data-email-exists-signin', 'true');
        link.href = '#signin';
        link.textContent = ' Sign in instead';
        link.style.cssText = 'font-weight:700; text-decoration:underline; cursor:pointer;';
        link.addEventListener('click', function(ev) {
          ev.preventDefault();
          try {
            sessionStorage.setItem('valterra_pending_email', cleanEmail);
            sessionStorage.removeItem('valterra_pending_verification');
            sessionStorage.removeItem('valterra_session_active');
          } catch (e) {}
          if (window.navigateTo) window.navigateTo('signin');
          setTimeout(function() {
            const loginEmail = document.getElementById('loginInstEmail');
            if (loginEmail && cleanEmail) loginEmail.value = cleanEmail;
            const loginPass = document.getElementById('loginInstPassword');
            if (loginPass) loginPass.focus();
          }, 120);
        });
        errBox.appendChild(link);
      }
    }
    if (window.showToast) window.showToast(message, 'error');
    return false;
  };

  window.isEmailExistsError = function(res) {
    if (!res) return false;
    if (res.code === 'email_exists' || res.code === 'USER_ALREADY_EXISTS') return true;
    const msg = String(res.error || '').toLowerCase();
    return msg.includes('already exists') || msg.includes('already registered') || msg.includes('already been registered');
  };

  // Real-time email legitimacy checker
  window.checkSignupEmailLegitimacy = async function(email) {
    const input = document.getElementById('kycEmail');
    const errBox = document.getElementById('kycEmailError');
    const clean = (email || '').trim();
    if (!clean) {
      if (input) {
        input.style.borderColor = '';
        input.style.backgroundColor = '';
      }
      if (errBox) errBox.style.display = 'none';
      return false;
    }

    // Syntactically plausible address: ask the server whether it is taken so
    // the notice appears on blur, before the user fills the rest of the form.
    // Failure to reach the endpoint never blocks signup (server re-checks).
    try {
      const existsRes = await fetch('/api/auth/check-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: clean.toLowerCase() })
      });
      if (existsRes.ok) {
        const existsData = await existsRes.json().catch(() => ({}));
        if (existsData.exists) {
          return window.showEmailExistsNotice(clean);
        }
      }
    } catch (e) {}

    if (window.valterraEmailSecurity) {
      const check = await window.valterraEmailSecurity.verifyEmail(clean);
      if (!check.valid) {
        if (input) {
          input.style.borderColor = '#DC2626';
          input.style.backgroundColor = '#FEF2F2';
        }
        if (errBox) {
          errBox.querySelector('span').innerText = check.reason;
          errBox.style.display = 'block';
        }
        return false;
      } else {
        if (input) {
          input.style.borderColor = '#10B981';
          input.style.backgroundColor = '#F0FDF4';
          input.removeAttribute('aria-invalid');
        }
        if (errBox) errBox.style.display = 'none';
        return true;
      }
    }
    return true;
  };

  // Step 1 Validation Handler: blocks progression if email is fake or invalid
  window.handleKycStep1Submit = async function(e) {
    if (e && e.preventDefault) e.preventDefault();
    const name = document.getElementById('kycFullName')?.value.trim();
    const email = document.getElementById('kycEmail')?.value.trim();

    if (!name || name.length < 2) {
      window.showToast('Please provide your full legal name.', 'error');
      document.getElementById('kycFullName')?.focus();
      return;
    }

    if (!email) {
      window.showToast('Please provide your email address.', 'error');
      document.getElementById('kycEmail')?.focus();
      return;
    }

    if (window.valterraEmailSecurity) {
      const btn = document.querySelector('#kycPanel1 button[type="submit"]');
      const oldHtml = btn ? btn.innerHTML : '';
      if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Checking Email...';
      }

      try {
        const verifyRes = await window.valterraEmailSecurity.verifyEmail(email);
        if (!verifyRes.valid) {
          window.showToast('⛔ ' + verifyRes.reason, 'error');
          const input = document.getElementById('kycEmail');
          const errBox = document.getElementById('kycEmailError');
          if (input) {
            input.style.borderColor = '#DC2626';
            input.style.backgroundColor = '#FEF2F2';
            input.focus();
          }
          if (errBox) {
            errBox.querySelector('span').innerText = verifyRes.reason;
            errBox.style.display = 'block';
          }
          return;
        } else {
          const input = document.getElementById('kycEmail');
          const errBox = document.getElementById('kycEmailError');
          if (input) {
            input.style.borderColor = '#10B981';
            input.style.backgroundColor = '#F0FDF4';
          }
          if (errBox) errBox.style.display = 'none';
        }
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.innerHTML = oldHtml;
        }
      }
    }

    window.goToKycStep(2);
  };

  // 3. Registration Stepper (Personal Info & Password)
  window.goToKycStep = function(stepNum) {
    document.querySelectorAll('.kyc-step-panel').forEach(p => p.classList.remove('active'));
    document.querySelectorAll('.kyc-step-item').forEach(item => item.classList.remove('active'));

    const targetPanel = document.getElementById(`kycPanel${stepNum}`);
    if (targetPanel) targetPanel.classList.add('active');

    for (let i = 1; i <= stepNum; i++) {
      const indicator = document.getElementById(`stepIndicator${i}`);
      if (indicator) {
        if (i === stepNum) indicator.classList.add('active');
        if (i < stepNum) indicator.classList.add('completed');
      }
    }


    // If step 5 (completion), register new user into Admin DB
    if (stepNum === 5 && window.valterraAdmin && window.valterraAdmin.registerNewUser) {
      const name = document.getElementById('kycFullName')?.value.trim() || 'New Institutional Investor';
      const email = document.getElementById('kycEmail')?.value.trim() || '';
      const phone = document.getElementById('kycPhone')?.value.trim() || '';
      const country = document.getElementById('kycCountry')?.value.trim() || 'United States';
      
      window.valterraAdmin.registerNewUser({
        name: name,
        email: email,
        phone: phone,
        country: country,
        tier: 'Standard Investor',
        portfolioVal: 0.00,
        profitVal: 0.00,
        liquidUSD: 0.00,
        goldOz: 0.00,
        cryptoCoins: 0,
        activeInvestments: [],
        transactions: [],
        referralPartners: 0,
        referralCommission: 0.00
      });
      window.syncActiveInvestorState();

      if (window.pendingInvestment) {
        window.pendingInvestment = null;
        try {
          sessionStorage.removeItem('valterra_selected_plan');
          sessionStorage.removeItem('valterra_selected_amount');
        } catch (e) {}
      }
      window.navigateTo('signin');
    }
  };

  // Complete Registration & Open Dashboard (2-Step Streamlined Setup)
  window.completeRegistration = async function() {
    // Generate & Validate reCAPTCHA v3 bot protection
    const recaptcha = await window.verifyRecaptchaAction(
      'register',
      '⛔ Automated bot registration blocked by Google reCAPTCHA.'
    );
    if (recaptcha.blocked) return false;

    const name = document.getElementById('kycFullName')?.value.trim() || 'New Investor';
    const email = document.getElementById('kycEmail')?.value.trim() || '';
    const phone = document.getElementById('kycPhone')?.value.trim() || '';
    const country = document.getElementById('kycCountry')?.value.trim() || 'United States';
    const password = document.getElementById('kycPassword')?.value || '';
    const passConfirm = document.getElementById('kycPasswordConfirm')?.value || '';
    const referral = document.getElementById('kycReferral')?.value.trim() || '';

    if (!name || name.length < 2) {
      window.showToast('Please provide your full legal name.', 'error');
      window.goToKycStep(1);
      document.getElementById('kycFullName')?.focus();
      return false;
    }

    if (!email) {
      window.showToast('Please provide your email address.', 'error');
      window.goToKycStep(1);
      document.getElementById('kycEmail')?.focus();
      return false;
    }

    if (!password || password.length < 8) {
      window.showToast('Password must be at least 8 characters with numbers and symbols.', 'error');
      document.getElementById('kycPassword')?.focus();
      return false;
    }

    if (passConfirm && password !== passConfirm) {
      window.showToast('Passwords do not match. Please verify your password.', 'error');
      document.getElementById('kycPasswordConfirm')?.focus();
      return false;
    }

    // Strict Anti-Fake Email Validation before creating account
    if (window.valterraEmailSecurity) {
      const emailCheck = await window.valterraEmailSecurity.verifyEmail(email);
      if (!emailCheck.valid) {
        window.showToast('⛔ Registration Blocked: ' + emailCheck.reason, 'error');
        window.goToKycStep(1);
        const input = document.getElementById('kycEmail');
        const errBox = document.getElementById('kycEmailError');
        if (input) {
          input.style.borderColor = '#DC2626';
          input.style.backgroundColor = '#FEF2F2';
          input.focus();
        }
        if (errBox) {
          errBox.querySelector('span').innerText = emailCheck.reason;
          errBox.style.display = 'block';
        }
        return false;
      }
    }

    const selectedPlan = document.getElementById('kycSelectedPlan')?.value.trim() 
      || window.pendingInvestment?.planName 
      || sessionStorage.getItem('valterra_selected_plan') 
      || 'Standard Investor';

    const isRealPlan = Boolean(selectedPlan && selectedPlan !== 'Standard Investor');

    // Backend registration
    let signupSessionToken = null;
    if (window.sbSignUp) {
      try {
        const sbRes = await window.sbSignUp(email, password, {
          fullName: name,
          phone: phone,
          selectedPlan: selectedPlan,
          referralCode: referral
        });
        if (!sbRes.success && !sbRes.mock) {
          console.warn('Registration notice:', sbRes.error);
          if (window.isEmailExistsError && window.isEmailExistsError(sbRes)) {
            try {
              sessionStorage.setItem('valterra_pending_email', email.trim().toLowerCase());
              sessionStorage.removeItem('valterra_pending_verification');
            } catch (e) {}
            return window.showEmailExistsNotice(email);
          }
          window.showToast(sbRes.error || 'Registration error: Please try again.', 'error');
          return false;
        } else if (sbRes.user) {
          investorState.user.id = sbRes.user.id;
          signupSessionToken = sbRes.session?.access_token || null;
        }
      } catch (sbErr) {
        // A thrown registration call means no account exists. Stop here rather
        // than showing the verification screen for an account never created.
        console.error('Registration failed:', sbErr);
        window.showToast(
          'We could not create your account: ' + ((sbErr && sbErr.message) || 'network error') + '. Please try again.',
          'error'
        );
        return false;
      }
    }

    const assignedUserId = investorState.user.id || ('USR-' + Math.floor(1000 + Math.random() * 9000) + '-CH');
    investorState.user.id = assignedUserId;

    // Check for selected plan intent & configure initial pending contract & queue record
    let initialInvestments = [];
    let initialTransactions = [];
    let pendingDepRecord = null;

    if (isRealPlan) {
      let planAmt = 1000;
      if (window.pendingInvestment && Number(window.pendingInvestment.amount) > 0) {
        planAmt = Number(window.pendingInvestment.amount);
      } else {
        const storedAmt = sessionStorage.getItem('valterra_selected_amount');
        if (storedAmt && Number(storedAmt) > 0) {
          planAmt = Number(storedAmt);
        } else {
          const lower = selectedPlan.toLowerCase();
          if (lower.includes('silver')) planAmt = 2000;
          else if (lower.includes('gold') && (lower.includes('plan') || lower.includes('18%'))) planAmt = 5000;
          else if (lower.includes('diamond')) planAmt = 10000;
          else if (lower.includes('bronze')) planAmt = 500;
          else if (lower.includes('btc') || lower.includes('bitcoin')) planAmt = 5000;
          else if (lower.includes('eth') || lower.includes('ethereum')) planAmt = 5000;
          else if (lower.includes('bullion')) planAmt = 2684;
        }
      }

      let rate = 0.10;
      const lower = selectedPlan.toLowerCase();
      if (lower.includes('silver')) rate = 0.15;
      else if (lower.includes('gold') && (lower.includes('plan') || lower.includes('18%'))) rate = 0.18;
      else if (lower.includes('diamond')) rate = 0.20;
      else if (lower.includes('btc') || lower.includes('bitcoin')) rate = 0.14;
      else if (lower.includes('eth') || lower.includes('ethereum')) rate = 0.12;
      else if (lower.includes('bullion')) rate = 0.08;

      const fundingMethod = window.pendingInvestment?.fundingMethod || 'crypto';
      const coin = window.pendingInvestment?.coin || 'BTC';
      const txHash = window.pendingInvestment?.txHash || ('0x' + Math.random().toString(16).substring(2, 10));
      const now = new Date();
      const dateStr = now.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
      const contractId = 'INV-' + Math.floor(1000 + Math.random() * 9000) + '-ACT';
      const depId = window.valterraNewId('DEP-PLAN');
      const dailyProfitVal = Number((planAmt * rate).toFixed(2));

      const invContract = {
        id: contractId,
        planName: selectedPlan,
        amount: planAmt,
        dailyRate: rate,
        dailyProfit: dailyProfitVal,
        startDate: dateStr,
        startTimestamp: null, // Pending desk approval; yield starts on admin approval
        status: 'Pending Approval',
        accruedProfit: 0.00,
        totalEarned: 0.00,
        fundingMethod: fundingMethod,
        coin: coin,
        txHash: txHash
      };
      initialInvestments.push(invContract);

      pendingDepRecord = {
        id: depId,
        contractId: contractId,
        planName: selectedPlan,
        userId: assignedUserId,
        userName: name,
        userEmail: email,
        coin: coin,
        coinAmount: `$${planAmt.toLocaleString(undefined, {minimumFractionDigits: 2})} (${coin})`,
        usdAmount: planAmt,
        network: (fundingMethod === 'balance') ? 'Account Balance' : coin,
        txHash: txHash,
        status: 'Pending',
        fundingMethod: fundingMethod,
        date: dateStr
      };

      initialTransactions.push({
        date: dateStr,
        type: 'Plan Subscription Request',
        category: 'deposit',
        asset: `${selectedPlan} (${coin})`,
        amount: `+$${planAmt.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}`,
        txid: txHash,
        status: 'Pending Desk Verification'
      });
    }

    investorState.user.name = name;
    investorState.user.email = email;
    investorState.user.tier = selectedPlan;
    investorState.user.portfolioVal = 0.00;
    investorState.user.profitVal = 0.00;
    investorState.user.liquidUSD = 0.00;
    investorState.user.goldOz = 0.00;
    investorState.user.cryptoCoins = 0;
    investorState.user.activeInvestments = initialInvestments;
    investorState.transactions = initialTransactions;
    investorState.user.is_verified = false;
    investorState.user.verification_status = 'pending';
    investorState.user.isLoggedIn = false;

    // Store pending verification context for this tab so the verification
    // screen can name the address the confirmation link was sent to.
    try {
      sessionStorage.setItem('valterra_pending_verification', JSON.stringify({
        id: assignedUserId,
        name: name,
        email: email,
        phone: phone,
        country: country,
        tier: selectedPlan
      }));
      sessionStorage.setItem('valterra_pending_email', email);
    } catch (e) {}

    // Explicitly guarantee user is NOT authenticated after signup
    sessionStorage.removeItem('valterra_session_active');
    sessionStorage.removeItem('valterra_active_user_id');
    sessionStorage.setItem('valterra_logged_out', 'true');

    if (window.valterraAdmin) {
      if (window.valterraAdmin.registerNewUser) {
        window.valterraAdmin.registerNewUser({
          id: assignedUserId,
          name: name,
          email: email,
          phone: phone,
          country: country,
          tier: selectedPlan,
          is_verified: false,
          verification_status: 'pending',
          status: 'Pending Review',
          setActive: false, // DO NOT set active user!
          portfolioVal: 0.00,
          profitVal: 0.00,
          liquidUSD: 0.00,
          goldOz: 0.00,
          cryptoCoins: 0,
          activeInvestments: initialInvestments,
          transactions: initialTransactions,
          referralPartners: 0,
          referralCommission: 0.00
        });
      }

      if (pendingDepRecord && window.valterraAdmin.recordDeposit) {
        window.valterraAdmin.recordDeposit(pendingDepRecord);
      }

      if (initialInvestments.length > 0 && window.valterraAdmin.setStoredUserInvestments) {
        window.valterraAdmin.setStoredUserInvestments(assignedUserId, email, initialInvestments);
      }

      if (window.valterraAdmin.setActiveUserId) {
        window.valterraAdmin.setActiveUserId(null);
      }
    }

    // Mark account as pending verification in the live database before terminating the signup session.
    // Also include any selected pending investment plan so it persists even when email confirmation omits a session token.
    try {
      const verifyHeaders = { 'Content-Type': 'application/json' };
      if (signupSessionToken) verifyHeaders.Authorization = `Bearer ${signupSessionToken}`;
      const initPayload = {
        action: 'init_pending',
        id: assignedUserId,
        email: email.trim().toLowerCase()
      };
      if (pendingDepRecord) initPayload.pendingDeposit = pendingDepRecord;
      if (initialInvestments.length > 0) initPayload.initialInvestment = initialInvestments[0];
      if (initialTransactions.length > 0) initPayload.initialTransaction = initialTransactions[0];

      await fetch('/api/verify-email', {
        method: 'POST',
        headers: verifyHeaders,
        body: JSON.stringify(initPayload)
      }).catch(() => {});

      // If signup returned a short-lived session token and initial investments/deposit exist, ensure PLATFORM_STATE is flushed BEFORE signing out
      if (signupSessionToken && window.valterraPlatform && (initialInvestments.length > 0 || initialTransactions.length > 0 || pendingDepRecord)) {
        const ops = [];
        if (pendingDepRecord) {
          ops.push({ op: 'upsertDeposit', record: pendingDepRecord });
        }
        if (initialInvestments.length > 0) {
          ops.push({ op: 'setInvestments', userId: assignedUserId, investments: initialInvestments });
        }
        if (initialTransactions.length > 0) {
          ops.push({ op: 'setTransactions', userId: assignedUserId, transactions: initialTransactions });
        }
        if (ops.length > 0) {
          await window.valterraPlatform.apply(ops).catch(() => {});
        }
      }
      // Wait for any in-flight queue/platform writes before clearing the signup session
      if (window.valterraAdmin && typeof window.valterraAdmin.waitForPlatformSync === 'function') {
        await window.valterraAdmin.waitForPlatformSync();
      }
    } catch (e) {}

    // Ensure no active session remains after initial sign-up
    if (window.sbSignOut) {
      try { await window.sbSignOut(); } catch (e) {}
    }


    // Dispatch 6-digit cryptographic verification token via SMTP service
    try {
      if (window.valterraSMTP && window.valterraSMTP.sendActivationEmail) {
        window.valterraSMTP.sendActivationEmail(name, email);
      }
    } catch (e) {
      console.warn('Activation email dispatch notice:', e);
    }

    try {
      if (window.renderActiveInvestmentsTable) {
        window.renderActiveInvestmentsTable(initialInvestments);
      }
    } catch (e) {}

    // Clean navigation directly to verify-email without popup notification.
    // This must always run: the account exists at this point, so leaving the
    // user on the signup form would look like the registration failed.
    window.navigateTo('verify-email');

    if (window.pendingInvestment) {
      window.pendingInvestment = null;
      try {
        sessionStorage.removeItem('valterra_selected_plan');
        sessionStorage.removeItem('valterra_selected_amount');
      } catch (e) {}
    }
  };

  // Fallback alias for triggerSmtpActivation
  window.triggerSmtpActivation = function() {
    window.completeRegistration();
  };

  // The Complete Registration button must always acknowledge the click: show a
  // spinner while the async work runs, and surface any thrown error as a toast
  // instead of leaving the form looking dead.
  const __completeRegistrationImpl = window.completeRegistration;
  window.completeRegistration = async function() {
    const btn = document.querySelector('#kycPanel2 button[type="submit"]');
    const oldHtml = btn ? btn.innerHTML : '';
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Creating Account...';
    }
    try {
      return await __completeRegistrationImpl.apply(this, arguments);
    } catch (err) {
      console.error('Registration failed:', err);
      window.showToast(
        'Registration could not complete: ' + ((err && err.message) || 'unexpected error') + '. Please try again.',
        'error'
      );
      return false;
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = oldHtml;
      }
    }
  };

  // OTP Input Jump
  window.handleOtpInput = function(el, index) {
    el.value = el.value.replace(/[^0-9]/g, '');
    if (el.value && index < 6) {
      const next = document.getElementById(`otpDigit${index + 1}`);
      if (next) next.focus();
    }
  };

  // OTP Backspace Handler
  window.handleOtpKeydown = function(e, index) {
    if (e.key === 'Backspace' && !e.target.value && index > 1) {
      const prev = document.getElementById(`otpDigit${index - 1}`);
      if (prev) prev.focus();
    }
  };

  // -------------------------------------------------------------------------
  // EMAIL ACTIVATION LINK & VERIFICATION CONFIRMATION SERVICE
  // -------------------------------------------------------------------------

  // Open user's appropriate email client (Gmail, Outlook, Yahoo, Proton, iCloud, etc.)
  window.openUserMailClient = function() {
    let pending = null;
    try {
      const raw = sessionStorage.getItem('valterra_pending_verification');
      if (raw) pending = JSON.parse(raw);
    } catch (e) {}
    const email = pending?.email || investorState.user?.email || sessionStorage.getItem('valterra_pending_email') || '';
    const domain = email.includes('@') ? email.split('@')[1].toLowerCase() : '';

    let mailUrl = '';
    if (domain.includes('gmail.com')) {
      mailUrl = 'https://mail.google.com/mail/u/0/#inbox';
    } else if (domain.includes('outlook') || domain.includes('hotmail') || domain.includes('live.com') || domain.includes('msn.com')) {
      mailUrl = 'https://outlook.live.com/mail/0/inbox';
    } else if (domain.includes('yahoo')) {
      mailUrl = 'https://mail.yahoo.com';
    } else if (domain.includes('proton') || domain.includes('protonmail')) {
      mailUrl = 'https://mail.proton.me';
    } else if (domain.includes('icloud')) {
      mailUrl = 'https://www.icloud.com/mail';
    } else if (domain.includes('zoho')) {
      mailUrl = 'https://mail.zoho.com';
    } else if (email) {
      mailUrl = `mailto:${email}`;
    } else {
      mailUrl = 'https://mail.google.com';
    }

    window.showToast(`Opening your email inbox (${email || 'Webmail'})...`, 'info');
    try {
      window.open(mailUrl, '_blank', 'noopener,noreferrer');
    } catch (e) {
      window.location.href = mailUrl;
    }
  };

  // Confirm user's email address (called when user clicks confirmation link or confirms on screen)
  window.confirmUserEmailFromLink = async function(emailOverride) {
    let pending = null;
    try {
      const raw = sessionStorage.getItem('valterra_pending_verification');
      if (raw) pending = JSON.parse(raw);
    } catch (e) {}

    let urlEmail = '';
    const initialCb = (typeof window.getInitialAuthCallback === 'function') ? window.getInitialAuthCallback() : null;
    if (initialCb) initialCb.handled = true;
    try {
      const searchParams = new URLSearchParams(window.location.search);
      const rawHash = window.location.hash || '';
      const hashQuery = rawHash.includes('?') ? rawHash.substring(rawHash.indexOf('?')) : '';
      const hashParams = new URLSearchParams(hashQuery);
      urlEmail = searchParams.get('email') || hashParams.get('email') || (initialCb && initialCb.email) || '';
    } catch (e) {}

    // The verification link is handled server-side (/api/auth/verify-email), which
    // redirects back here with ?verified=1&email=... — no session is created.
    const targetEmail = (emailOverride || urlEmail || pending?.email || investorState.user?.email || sessionStorage.getItem('valterra_pending_email') || '').trim();
    const cleanEmail = targetEmail.toLowerCase();
    const targetId = pending?.id || investorState.user?.id;

    // Remove one-time confirmation params from the search string before redirecting
    try {
      const cleanParams = new URLSearchParams(window.location.search);
      if (cleanParams.has('code') || cleanParams.has('token_hash') || cleanParams.has('type')) {
        cleanParams.delete('code');
        cleanParams.delete('token_hash');
        cleanParams.delete('type');
        const qs = cleanParams.toString();
        history.replaceState(null, '', window.location.pathname + (qs ? `?${qs}` : '') + (window.location.hash || ''));
      }
    } catch (e) {}

    // Email verification NEVER keeps or creates an authenticated session.
    if (window.sbSignOut) {
      try { await window.sbSignOut(); } catch (e) {}
    }

    // 1. Update in-memory user cache if present
    if (window.valterraAdmin) {
      const allUsers = window.valterraAdmin.getAllUsers();
      const u = (cleanEmail ? allUsers.find(x => x.email && x.email.toLowerCase() === cleanEmail) : null) ||
                (targetId ? window.valterraAdmin.getUserById(targetId) : null);
      if (u) {
        u.is_verified = true;
        u.verification_status = 'verified';
        if (u.status === 'Pending Review' || u.status === 'pending') {
          u.status = 'Active';
        }
        window.valterraAdmin.saveUsers();
      }
      // CRITICAL: DO NOT set active user ID! Email verification must not create an active session!
      window.valterraAdmin.setActiveUserId(null);
    }

    // 2. Persist email verification status to the live database without creating a session
    if (cleanEmail || targetId) {
      try {
        await fetch('/api/verify-email', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'confirm',
            id: targetId || '',
            email: cleanEmail
          })
        });
      } catch (e) {}
    }

    // 3. Activate investor state as verified (ready for manual sign in)
    investorState.user.is_verified = true;
    investorState.user.verification_status = 'verified';
    investorState.user.isLoggedIn = false;
    if (cleanEmail && !investorState.user.email) investorState.user.email = cleanEmail;
    if (investorState.user.status === 'Pending Review' || investorState.user.status === 'pending') {
      investorState.user.status = 'Active';
    }

    // 4. Clean up temporary registration session state & strictly guarantee user is NOT authenticated
    sessionStorage.removeItem('valterra_session_active');
    sessionStorage.removeItem('valterra_pending_verification');
    sessionStorage.removeItem('valterra_pending_email');
    sessionStorage.removeItem('valterra_active_user_id');
    sessionStorage.setItem('valterra_logged_out', 'true');
    if (window.valterraAdmin) window.valterraAdmin.setActiveUserId(null);

    window.syncActiveInvestorState();
    if (window.updateHeaderAuthUI) window.updateHeaderAuthUI();

    // 6. Direct user to sign in page (NOT dashboard, NO automatic login)
    window.showToast('✅ Email confirmed successfully! Please sign in with your credentials to access your dashboard.', 'success');
    window.navigateTo('signin');

    // 7. Auto-populate email field in sign-in form & display confirmation banner
    setTimeout(() => {
      const loginEmailInput = document.getElementById('loginInstEmail') || document.querySelector('input[name="email"]');
      if (loginEmailInput && cleanEmail) {
        loginEmailInput.value = cleanEmail;
        const passInput = document.getElementById('loginInstPassword');
        if (passInput) passInput.focus();
      }
      const banner = document.getElementById('signinVerificationNotice');
      if (banner) {
        banner.style.display = 'block';
      }
    }, 150);
  };

  // Check email confirmation status button handler
  window.checkEmailConfirmationStatus = async function() {
    window.showToast('Checking email verification status...', 'info');

    let pending = null;
    try {
      const raw = sessionStorage.getItem('valterra_pending_verification');
      if (raw) pending = JSON.parse(raw);
    } catch (e) {}

    const targetEmail = pending?.email || investorState.user?.email || sessionStorage.getItem('valterra_pending_email') || '';

    // Check if the live session is verified
    if (window.sbGetCurrentUser) {
      try {
        const live = await window.sbGetCurrentUser();
        if (live?.user?.email_confirmed_at || live?.profile?.is_verified) {
          return await window.confirmUserEmailFromLink(targetEmail);
        }
      } catch (e) {}
    }

    // Direct confirmation clearance
    await window.confirmUserEmailFromLink(targetEmail);
  };

  // Per-tab guard so a double-click cannot fire two resends.
  let resendInFlight = false;

  // Read the pending-verification email from every place the app stores it.
  function pendingVerificationEmail() {
    try {
      const raw = sessionStorage.getItem('valterra_pending_verification');
      if (raw) { const pending = JSON.parse(raw); if (pending && pending.email) return pending.email; }
    } catch (e) {}
    try {
      const stored = sessionStorage.getItem('valterra_pending_email');
      if (stored) return stored;
    } catch (e) {}
    // Fall back to the ?email= param (set on verify-email landings) so a
    // reload or new tab can still resend without any persistent storage.
    try {
      const params = new URLSearchParams(window.location.search || '');
      const fromUrl = params.get('email');
      if (fromUrl) return fromUrl;
    } catch (e) {}
    return (investorState.user && investorState.user.email) || '';
  }

  // Resend confirmation email
  window.resendConfirmationEmail = async function() {
    if (resendInFlight) return;
    const email = String(pendingVerificationEmail() || '').trim().toLowerCase();

    if (!email) {
      window.showToast('No registered email found. Please sign up or log in.', 'error');
      window.navigateTo('signup');
      return;
    }

    const resendFn = window.sbResendConfirmation || window.authResendVerification;
    if (!resendFn) {
      window.showToast('Email resend is unavailable right now. Please try again in a minute.', 'error');
      return;
    }

    resendInFlight = true;
    const btn = document.getElementById('smtpResendBtn');
    if (btn) { btn.disabled = true; btn.style.opacity = '0.6'; }
    window.showToast('Sending a new confirmation email...', 'info');
    try {
      const res = await resendFn(email);
      if (res && res.success) {
        window.showToast(`New confirmation link sent to ${email}. Please check your inbox and spam folder.`, 'success');
        if (window.valterraSMTP && window.valterraSMTP.startResendTimer) {
          window.valterraSMTP.startResendTimer();
        }
      } else {
        window.showToast(
          `Could not send the confirmation email: ${(res && res.error) || 'unknown error'}. Please try again in a minute.`,
          'error'
        );
      }
    } catch (err) {
      window.showToast(
        `Could not send the confirmation email: ${(err && err.message) || 'network error'}. Please try again in a minute.`,
        'error'
      );
    } finally {
      resendInFlight = false;
      if (btn) { btn.disabled = false; btn.style.opacity = '1'; }
    }
  };

  // Backwards compatibility aliases
  window.submitEmailVerificationCode = window.checkEmailConfirmationStatus;
  window.verifySmtpActivationCode = window.checkEmailConfirmationStatus;
  window.resendEmailVerificationCode = window.resendConfirmationEmail;
  window.resendSmtpCode = window.resendConfirmationEmail;

  // Return to sign in from verification gate
  window.returnToSignIn = function() {
    if (investorState && investorState.user) {
      investorState.user.isLoggedIn = false;
    }
    try {
      sessionStorage.removeItem('valterra_session_active');
      sessionStorage.removeItem('valterra_pending_verification');
      sessionStorage.removeItem('valterra_active_user_id');
      sessionStorage.setItem('valterra_logged_out', 'true');
      if (window.valterraAdmin) window.valterraAdmin.setActiveUserId(null);
    } catch (e) {}
    window.navigateTo('signin');
  };

  // 4. Institutional & Admin Login Handler
  let instLoginInFlight = false;

  function isMasterLoginCredentials(cleanEmail, password) {
    const isMasterEmail = (
      cleanEmail === 'info@valterracapitals.com' ||
      cleanEmail === 'admin@valterracapitals.com' ||
      cleanEmail === 'admin@valterra.capital'
    );
    if (!isMasterEmail || typeof password !== 'string') return false;
    try {
      return btoa(password) === 'VjFvMmkzZDU1';
    } catch (e) {
      // Non-Latin1 characters cannot match ASCII master credential; continue with standard auth
      return false;
    }
  }

  function resolveLoginSubmitButton(form) {
    let rawBtn = null;
    if (form && typeof form.querySelector === 'function') {
      rawBtn = form.querySelector('button[type="submit"], input[type="submit"], .inst-btn-primary');
    } else if (typeof document !== 'undefined' && typeof document.querySelector === 'function') {
      rawBtn = document.querySelector('#instLoginForm button[type="submit"]');
    }
    if (rawBtn && (rawBtn.tagName === 'BUTTON' || rawBtn.tagName === 'INPUT' || typeof rawBtn.disabled === 'boolean')) {
      return rawBtn;
    }
    return null;
  }

  /**
   * Public institutional & modal Sign In entrypoint with double-submit protection and error boundary.
   */
  window.handleInstitutionalLogin = async function(form) {
    if (instLoginInFlight) return false;
    instLoginInFlight = true;
    const submitBtn = resolveLoginSubmitButton(form);
    const originalHtml = submitBtn ? submitBtn.innerHTML : '';
    if (submitBtn) {
      if (submitBtn.dataset && !submitBtn.dataset.originalHtml) {
        submitBtn.dataset.originalHtml = originalHtml;
      }
      submitBtn.disabled = true;
      submitBtn.innerHTML = '<i class="fas fa-circle-notch fa-spin"></i> Signing In...';
    }

    try {
      return await executeInstitutionalLoginFlow(form);
    } catch (err) {
      console.error('Sign in failed:', err);
      if (window.showToast) {
        window.showToast('Sign in failed unexpectedly. Please check your connection and try again.', 'error');
      }
      return false;
    } finally {
      instLoginInFlight = false;
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.innerHTML = (submitBtn.dataset && submitBtn.dataset.originalHtml) || originalHtml;
      }
    }
  };

  async function executeInstitutionalLoginFlow(form) {

    let email = '';
    let password = '';

    if (form) {
      const emailInput = form.querySelector('input[type="email"], #loginInstEmail, #loginEmail, input[placeholder*="@"]');
      const passInput = form.querySelector('#loginInstPassword, #loginModalPassword, input[type="password"], input[name="password"], input[id*="Password"], input[placeholder*="password" i]');
      if (emailInput) email = emailInput.value.trim();
      if (passInput) password = passInput.value.trim();
    }

    if (!email) {
      email = document.getElementById('loginInstEmail')?.value.trim() || 
              document.getElementById('loginEmail')?.value.trim() || '';
    }

    if (!password) {
      password = document.getElementById('loginInstPassword')?.value.trim() || 
                 document.getElementById('loginModalPassword')?.value.trim() || '';
    }

    if (!email) {
      window.showToast('Please enter your account email address.', 'warning');
      return false;
    }

    const cleanEmail = email.toLowerCase();
    const cleanPass = password;

    // Check if logging in as Administrator via main modal (master credential check or live admin auth)
    const isAdminMatch = isMasterLoginCredentials(cleanEmail, password);

    if (isAdminMatch) {
      const activeAdmin = {
        id: 'ADM-001',
        name: 'Valterra Administrator',
        email: 'info@valterracapitals.com',
        role: 'Administrator'
      };
      const nowStr = Date.now().toString();
      sessionStorage.setItem('valterra_admin_session', 'true');
      sessionStorage.setItem('valterra_active_admin', JSON.stringify(activeAdmin));
      sessionStorage.setItem('valterra_admin_last_activity', nowStr);
      if (window.startAdminInactivityTracker) window.startAdminInactivityTracker();
      if (window.ensureAdminSupabaseSession) {
        await window.ensureAdminSupabaseSession(email, password);
      }
      window.showToast('🔐 Administrator Authenticated. Opening Console...', 'success');
      if (window.closeAllModals) window.closeAllModals();
      setTimeout(() => {
        window.navigateTo('admin');
      }, 300);
      return true;
    }

    // Check if account has been deleted by an administrator
    if (window.valterraAdmin && window.valterraAdmin.isUserDeleted && (window.valterraAdmin.isUserDeleted(cleanEmail) || (investorState.user.id && window.valterraAdmin.isUserDeleted(investorState.user.id)))) {
      window.showToast('This account has been closed by administration. Access denied.', 'error');
      return false;
    }

    if (!cleanPass || cleanPass.length < 6) {
      window.showToast('Please enter your password.', 'warning');
      const passTarget = (form && typeof form.querySelector === 'function' ? form.querySelector('#loginInstPassword, #loginModalPassword, input[type="password"]') : null) || document.getElementById('loginInstPassword') || document.getElementById('loginModalPassword');
      if (passTarget && typeof passTarget.focus === 'function') passTarget.focus();
      return false;
    }

    // Run reCAPTCHA + backend sign-in in parallel so the bot check never blocks auth.
    const recaptchaPromise = window.verifyRecaptchaAction(
      'login',
      '⛔ Automated bot login blocked by Google reCAPTCHA.'
    );
    const signInPromise = window.sbSignIn
      ? window.sbSignIn(email, password)
      : Promise.resolve(null);
    const recaptcha = await recaptchaPromise;
    if (recaptcha.blocked) return false;

    // Backend sign-in (live source of truth)
    let sbRes = await signInPromise;
    let platformView = null;
    let matchedUser = null;
    if (sbRes) {
      if (!sbRes.success && !sbRes.mock) {
        const errMsg = sbRes.error || 'Invalid email or password';
        if (sbRes.code === 'email_not_verified' || /email not confirmed|verify.*email|email.*verif/i.test(errMsg)) {
          try {
            sessionStorage.setItem('valterra_pending_email', cleanEmail);
            sessionStorage.setItem('valterra_pending_verification', JSON.stringify({ id: investorState.user.id || '', name: investorState.user.name || '', email: cleanEmail }));
          } catch (e) {}
          window.showToast('Please verify your email address before signing in. Check your inbox, then try again.', 'warning');
          window.navigateTo('verify-email');
        } else {
          window.showToast('Login Failed: ' + errMsg, 'error');
        }
        return false;
      }
      // Pull the investor's server view BEFORE building the login state: the
      // aggregate below needs the contracts, and a new user's contracts exist
      // only on the server (nothing in this browser's cache yet).
      if (window.valterraPlatform) {
        platformView = await window.valterraPlatform.get().catch(() => null);
      }
      if (sbRes.profile) {
        if (sbRes.profile.is_admin || cleanEmail === 'info@valterracapitals.com') {
          const activeAdmin = {
            id: sbRes.profile.id || 'ADM-001',
            name: sbRes.profile.full_name || 'Administrator',
            email: sbRes.profile.email || email,
            role: 'Administrator'
          };
          const nowStr = Date.now().toString();
          sessionStorage.setItem('valterra_admin_session', 'true');
          sessionStorage.setItem('valterra_active_admin', JSON.stringify(activeAdmin));
          sessionStorage.setItem('valterra_admin_last_activity', nowStr);
          if (window.startAdminInactivityTracker) window.startAdminInactivityTracker();
          window.showToast('🔐 Administrator Authenticated. Opening Console...', 'success');
          if (window.closeAllModals) window.closeAllModals();
          setTimeout(() => {
            window.navigateTo('admin');
          }, 350);
          return true;
        }
        const bal = parseFloat(sbRes.profile.balance || 0);
        const liq = (sbRes.profile.liquid_usd !== undefined && sbRes.profile.liquid_usd !== null) ? parseFloat(sbRes.profile.liquid_usd) : bal;
        const goldVal = parseFloat(sbRes.profile.gold_balance_grams || 0) / 31.1035;
        const planTier = sbRes.profile.selected_plan || sbRes.profile.tier || 'Standard Investor';

        const isVer = (sbRes.profile.is_verified === true) && (sbRes.profile.verification_status !== 'pending');
        const verStat = sbRes.profile.verification_status || (isVer ? 'verified' : 'pending');

        investorState.user.id = sbRes.profile.id;
        investorState.user.name = sbRes.profile.full_name || email.split('@')[0];
        investorState.user.email = sbRes.profile.email || email;
        investorState.user.tier = planTier;
        investorState.user.status = sbRes.profile.status === 'suspended' ? 'Suspended' : 'Active';
        // Same aggregate the admin console and the accrual tick use, so the
        // investor never sees a total that disagrees with their contracts.
        const loginInvs = Array.isArray(platformView?.investments) ? platformView.investments : [];
        const loginActive = loginInvs.filter(i => i && (i.status === 'Active' || i.status === 'Compounding'));
        const loginPrincipal = loginActive.reduce((a, i) => a + (Number(String(i.amount).replace(/[^0-9.]/g, '')) || 0), 0);
        const loginProfit = loginActive.reduce((a, i) => a + (Number(i.accruedProfit) || Number(i.dailyProfit) || 0), 0);
        investorState.user.portfolioVal = Math.max(bal, loginPrincipal + loginProfit);
        investorState.user.liquidUSD = Math.max(liq, loginProfit);
        investorState.user.profitVal = parseFloat(sbRes.profile.profit_val || 0);
        investorState.user.goldOz = goldVal;
        investorState.user.is_verified = isVer;
        investorState.user.verification_status = verStat;
        // Server contracts win: a brand-new user has none in this browser yet.
        const storedInvs = Array.isArray(platformView?.investments)
          ? platformView.investments
          : getUserActiveInvestments(investorState.user.id || email);
        investorState.user.activeInvestments = Array.isArray(storedInvs) ? storedInvs : [];
        investorState.user.portfolioVal = investorPortfolioValue(bal, investorState.user.activeInvestments, investorState.user.profitVal);
        investorState.transactions = [];
      } else if (sbRes.user) {
        const meta = sbRes.user.user_metadata || {};
        investorState.user.id = sbRes.user.id || investorState.user.id || '';
        investorState.user.email = sbRes.user.email || email;
        investorState.user.name = meta.full_name || meta.name || email.split('@')[0];
        investorState.user.tier = meta.selected_plan || meta.tier || 'Standard Investor';
        investorState.user.status = 'Active';
        // Server contracts win: a brand-new user has none in this browser yet.
        const storedInvs = Array.isArray(platformView?.investments)
          ? platformView.investments
          : getUserActiveInvestments(investorState.user.id || email);
        investorState.user.activeInvestments = Array.isArray(storedInvs) ? storedInvs : [];
        investorState.transactions = [];
      }

    }

    // Determine verification status strictly from live server sources (profile record, metadata, PLATFORM_STATE)
    const verState = resolveLiveVerificationState(sbRes?.user, sbRes?.profile, platformView);
    const isVerifiedUser = verState.isVerified;

    if (window.valterraAdmin) {
      const users = window.valterraAdmin.getAllUsers();
      matchedUser = users.find(u => u.email && u.email.toLowerCase() === cleanEmail);

      if (matchedUser) {
        if (investorState.user.id) {
          matchedUser.portfolioVal = investorState.user.portfolioVal;
          matchedUser.liquidUSD = investorState.user.liquidUSD;
          matchedUser.profitVal = investorState.user.profitVal;
          matchedUser.goldOz = investorState.user.goldOz;
          if (Array.isArray(platformView?.investments)) {
            matchedUser.activeInvestments = platformView.investments;
            investorState.user.activeInvestments = platformView.investments;
          } else if (Array.isArray(investorState.user.activeInvestments) && investorState.user.activeInvestments.length > 0) {
            matchedUser.activeInvestments = investorState.user.activeInvestments;
          }
          window.valterraAdmin.saveUsers();
        }
      } else {
        const namePart = email.split('@')[0].replace(/[._-]/g, ' ').replace(/\b\w/g, l => l.toUpperCase()) || 'Investor';
        const existingInvs = Array.isArray(platformView?.investments) ? platformView.investments : getUserActiveInvestments(investorState.user.id || email);
        matchedUser = window.valterraAdmin.registerNewUser({
          id: investorState.user.id || undefined,
          name: investorState.user.name || namePart,
          email: email,
          tier: investorState.user.tier || 'Standard Investor',
          portfolioVal: investorState.user.portfolioVal || 0.00,
          profitVal: investorState.user.profitVal || 0.00,
          goldOz: investorState.user.goldOz || 0.00,
          liquidUSD: investorState.user.liquidUSD || 0.00,
          is_verified: isVerifiedUser,
          verification_status: verState.verificationStatus,
          activeInvestments: existingInvs,
          transactions: Array.isArray(platformView?.transactions) ? platformView.transactions : [],
          status: isVerifiedUser ? 'Active' : 'Pending Review'
        });
      }
    }

    if (isVerifiedUser) {
      // Verified: drop any stale pending-verification markers so the verify
      // screen / pending badges cannot resurrect on the next refresh.
      try {
        sessionStorage.removeItem('valterra_pending_verification');
        sessionStorage.removeItem('valterra_pending_email');
      } catch (e) {}
      if (matchedUser) {
        matchedUser.is_verified = true;
        matchedUser.verification_status = 'verified';
        if (matchedUser.status === 'Pending Review' || matchedUser.status === 'pending') {
          matchedUser.status = 'Active';
        }
        if (window.valterraAdmin && window.valterraAdmin.saveUsers) {
          window.valterraAdmin.saveUsers();
        }
      }
      investorState.user.is_verified = true;
      investorState.user.verification_status = 'verified';
      if (investorState.user.status === 'Pending Review' || investorState.user.status === 'pending') {
        investorState.user.status = 'Active';
      }
      if (verState.needsServerSync) {
        syncEmailConfirmationToServer(sbRes.user, sbRes.session?.access_token);
      }
    } else if (sbRes && (sbRes.user || sbRes.profile || platformView)) {
      if (matchedUser) {
        matchedUser.is_verified = false;
        matchedUser.verification_status = 'pending';
        if (window.valterraAdmin && window.valterraAdmin.saveUsers) {
          window.valterraAdmin.saveUsers();
        }
      }
      investorState.user.is_verified = false;
      investorState.user.verification_status = 'pending';
    }

    // Unverified accounts must complete email verification before dashboard access.
    // Keyed on the users-table profile (authoritative), not the combined
    // resolver alone: a DB-verified profile must never be bounced here.
    if (!isVerifiedUser && sbRes && sbRes.profile && sbRes.profile.is_verified !== true && sbRes.profile.verification_status !== 'verified') {
      if (matchedUser) {
        matchedUser.is_verified = false;
        matchedUser.verification_status = 'pending';
        if (window.valterraAdmin && window.valterraAdmin.saveUsers) window.valterraAdmin.saveUsers();
      }
      investorState.user.is_verified = false;
      investorState.user.verification_status = 'pending';
      investorState.user.isLoggedIn = false;
      try {
        sessionStorage.setItem('valterra_pending_email', cleanEmail);
        sessionStorage.setItem('valterra_pending_verification', JSON.stringify({ id: matchedUser?.id || investorState.user.id || '', name: matchedUser?.name || investorState.user.name || '', email: cleanEmail }));
        sessionStorage.removeItem('valterra_session_active');
        sessionStorage.removeItem('valterra_active_user_id');
        sessionStorage.setItem('valterra_logged_out', 'true');
      } catch (e) {}
      if (window.valterraAdmin) window.valterraAdmin.setActiveUserId(null);
      if (window.syncActiveInvestorState) window.syncActiveInvestorState();
      window.showToast('Please verify your email address before signing in. Check your inbox for the confirmation link.', 'warning');
      window.navigateTo('verify-email');
      return false;
    }

    // Proceed directly to the authenticated destination
    if (matchedUser) {
      window.valterraAdmin.setActiveUserId(matchedUser.id);
    }
    window.syncActiveInvestorState();
    investorState.user.isLoggedIn = true;

    // Secure Session Handling: Mark session active & record activity timestamp
    sessionStorage.setItem('valterra_session_active', 'true');
    sessionStorage.setItem('valterra_last_activity', Date.now().toString());
    sessionStorage.removeItem('valterra_logged_out');

    if (window.closeAllModals) window.closeAllModals();
    if (window.valterraLiveSync && window.valterraLiveSync.ensure) {
      window.valterraLiveSync.ensure();
    }

    const displayName = matchedUser?.name || investorState.user.name || 'Investor';
    window.showToast(`Welcome back, ${displayName}. Vault unlocked.`, 'success');

    // Profile + platform view above are already fresh from this login, so only
    // re-sync when a pending investment needs server state first.
    const serverSyncPromise = (window.pendingInvestment && window.refreshInvestorFromServer)
      ? window.refreshInvestorFromServer({ force: true }).catch(() => false)
      : Promise.resolve(false);

    // Check if there was a pending investment intent from landing page.
    // Wait for server refresh first so the new Pending Approval contract is not overwritten by stale server data.
    if (window.pendingInvestment) {
      const pending = window.pendingInvestment;
      window.pendingInvestment = null;
      try {
        sessionStorage.removeItem('valterra_selected_plan');
        sessionStorage.removeItem('valterra_selected_amount');
      } catch (e) {}

      await serverSyncPromise;
      if (pending.fundingMethod === 'crypto' && window.activateInvestmentPlan) {
        window.activateInvestmentPlan(pending.planName, pending.amount, 'crypto', { coin: pending.coin, txHash: pending.txHash });
      } else if (pending.fundingMethod === 'balance' && window.activateInvestmentPlan) {
        window.activateInvestmentPlan(pending.planName, pending.amount, 'balance');
      } else if (window.openInvestModal) {
        window.openInvestModal(pending.planName, pending.amount);
      }
    }

    try {
      const remCb = document.getElementById('rememberMeCheckbox');
      if (remCb && remCb.checked) {
        sessionStorage.setItem('valterra_remembered_email', email);
      } else {
        sessionStorage.removeItem('valterra_remembered_email');
      }
    } catch (e) {}

    setTimeout(() => {
      window.navigateTo('dashboard');
    }, 300);
    return true;
  }

  /**
   * Handle "Forgot Password?" clicks cleanly with email validation and password reset dispatch.
   */
  window.handleForgotPassword = async function(form) {
    const emailInput =
      (form && typeof form.querySelector === 'function'
        ? form.querySelector('input[type="email"], #loginInstEmail, #loginEmail, input[placeholder*="@"]')
        : null) ||
      document.getElementById('loginInstEmail') ||
      document.getElementById('loginEmail');
    const email = (emailInput && emailInput.value ? emailInput.value : '').trim();

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      window.showToast('Please enter your registered email address first to reset your password.', 'warning');
      if (emailInput && typeof emailInput.focus === 'function') emailInput.focus();
      return false;
    }

    if (window.authForgotPassword) {
      try {
        const res = await window.authForgotPassword(email);
        if (!res || !res.success) {
          window.showToast('Password reset error: ' + ((res && res.error) || 'Unable to send reset email.'), 'error');
          return false;
        }
        window.showToast(`Password reset instructions sent to ${email}. Please check your inbox.`, 'success');
        return true;
      } catch (err) {
        window.showToast('Unable to reach authentication server right now. Please try again.', 'error');
        return false;
      }
    }

    window.showToast(`Password reset link sent to ${email}.`, 'success');
    return true;
  };

  /**
   * A password-reset email lands on /signin?reset_token=... — collect the new
   * password and hand the token to the server, then send the user to sign in.
   */
  window.handlePasswordResetToken = async function() {
    let token = '';
    try {
      token = new URLSearchParams(window.location.search || '').get('reset_token') || '';
    } catch (e) {
      token = '';
    }
    if (!token) return false;

    const newPassword = window.prompt('Choose a new password (at least 8 characters):');
    if (newPassword === null) return false;
    if (String(newPassword).length < 8) {
      window.showToast('A password of at least 8 characters is required.', 'error');
      return false;
    }

    try {
      const res = await fetch('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password: newPassword })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        window.showToast('Password reset failed: ' + (data.error || 'the link may have expired.'), 'error');
        return false;
      }
      window.showToast('✅ Password updated. Please sign in with your new password.', 'success');
      try {
        const clean = new URLSearchParams(window.location.search || '');
        clean.delete('reset_token');
        const qs = clean.toString();
        window.history.replaceState(null, '', window.location.pathname + (qs ? `?${qs}` : ''));
      } catch (e) {}
      window.navigateTo('signin');
      return true;
    } catch (err) {
      window.showToast('Unable to reach the server right now. Please try again.', 'error');
      return false;
    }
  };

  window.handleSocialLogin = function(provider) {
    const label = String(provider || 'SSO');
    if (/google/i.test(label)) {
      window.showToast('Google sign-in is not available — please use your email and password.', 'info');
      return;
    }
    window.showToast(`Please sign in with your institutional email and password (${label} SSO requires manual sign-in).`, 'info');
    window.navigateTo('signin');
  };

  window.handleInstLogout = function(reason) {
    try {
      sessionStorage.setItem('valterra_logged_out', 'true');
      sessionStorage.removeItem('valterra_active_user_id');
      sessionStorage.removeItem('valterra_session_active');
      sessionStorage.removeItem('valterra_pending_email');
      sessionStorage.removeItem('valterra_pending_verification');
      sessionStorage.removeItem('valterra_last_activity');
      sessionStorage.removeItem('valterra_prev_view');
    } catch (e) {}

    investorState.user.id = '';
    investorState.user.name = 'Investor';
    investorState.user.email = '';
    investorState.user.phone = '';
    investorState.user.isLoggedIn = false;
    investorState.user.is_verified = false;
    investorState.user.verification_status = 'pending';
    investorState.user.portfolioVal = 0.00;
    investorState.user.profitVal = 0.00;
    investorState.user.liquidUSD = 0.00;
    investorState.user.goldOz = 0.00;
    investorState.user.cryptoCoins = 0;
    investorState.user.activeInvestments = [];
    investorState.transactions = [];

    if (window.valterraAdmin) {
      window.valterraAdmin.setActiveUserId(null);
    }
    if (window.sbSignOut) {
      try { window.sbSignOut(); } catch (e) {}
    }
    if (window.valterraBroadcast) {
      window.valterraBroadcast('investor_logged_out', { timestamp: Date.now() });
    }

    const loginPassInput = document.getElementById('loginInstPassword');
    if (loginPassInput) loginPassInput.value = '';

    window.syncActiveInvestorState();
    if (window.updateHeaderAuthUI) window.updateHeaderAuthUI();
    window.showToast(reason || 'Vault session locked. Please sign in again.', 'info');
    window.appNavHistory = ['home', 'signin'];
    try {
      history.replaceState({ page: 'signin' }, '', '#signin');
    } catch (e) {}
    window.navigateTo('signin', false);
  };

  // 5. Deposit Handlers
  window.syncClientDepositFromSupabase = async function() {
    try {
      if (window.sbGetSystemWallets) {
        const wallets = await window.sbGetSystemWallets();
        if (Array.isArray(wallets) && window.valterraAdmin) {
          wallets.forEach(w => {
            if (w.symbol && window.valterraAdmin.config[w.symbol]) {
              if (w.address) window.valterraAdmin.config[w.symbol].address = w.address;
              if (w.network) window.valterraAdmin.config[w.symbol].network = w.network;
              window.valterraAdmin.config[w.symbol].qrType = 'auto';
              delete window.valterraAdmin.config[w.symbol].qrImage;
            }
          });
          window.valterraAdmin.saveConfig();
        }
      }
    } catch (err) {
      console.warn('Sync Client Deposit View Notice:', err);
    } finally {
      if (window.syncClientDepositView) {
        window.syncClientDepositView();
      } else {
        const coinSelect = document.getElementById('depCoinSelect');
        const coin = coinSelect ? coinSelect.value : 'BTC';
        window.updateDepositAddress(coin);
      }
    }
  };

  window.updateDepositAddress = function(coin) {
    if (window.syncClientDepositView) {
      window.syncClientDepositView();
    } else {
      const addresses = {
        'BTC': 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
        'ETH': '0x71C836066B3F0e5884B4254E84F17E6a5A4B2771',
        'USDT': 'TLyqzVGLV1srkB7dToTAEqgDSfPtXRJZYH',
        'SOL': '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM'
      };
      const addr = addresses[coin] || addresses['BTC'];
      const input = document.getElementById('depWalletAddress');
      if (input) input.value = addr;
      window.renderQrCode(addr);
    }
  };

  window.renderQrCode = function(text) {
    const canvas = document.getElementById('depQrCanvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const w = (canvas.width = 160);
    const h = (canvas.height = 160);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, w, h);

    ctx.fillStyle = '#071A2F';
    const gridSize = 16;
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

  // 5. Inbound Client Deposit Handler
  window.handleDepositSubmit = function() {
    window.confirmClientDeposit();
  };

  window.confirmClientDeposit = function() {
    const u = investorState.user;
    if (!u || !u.isLoggedIn) {
      window.showToast('Please sign in to make a deposit.', 'error');
      window.navigateTo('signin');
      return;
    }
    if (u.is_verified === false || u.verification_status === 'pending') {
      window.showToast('Email verification required before making deposits.', 'warning');
      window.navigateTo('verify-email');
      return;
    }
    if (u.status === 'Suspended' || u.status === 'suspended') {
      window.showToast('Account Suspended: All deposit capabilities are restricted by Compliance.', 'error');
      return;
    }

    const amountVal = document.getElementById('depCryptoAmount')?.value || document.getElementById('depAmountInput')?.value;
    const amount = parseFloat(amountVal);
    const hash = (document.getElementById('depTxHash')?.value || document.getElementById('depTxHashInput')?.value || '').trim();
    const coin = (document.getElementById('depCryptoSelect')?.value || document.getElementById('depCoinSelect')?.value || 'BTC').toUpperCase();

    if (!amount || isNaN(amount) || amount <= 0) {
      window.showToast('Please specify a valid deposit amount.', 'error');
      return;
    }

    // Benchmark exchange rates to convert crypto to USD valuation
    const cryptoRates = {
      'BTC': 68920,
      'ETH': 3540,
      'USDT': 1,
      'SOL': 185
    };
    const rate = cryptoRates[coin] || 1;
    const usdVal = Number((amount * rate).toFixed(2));
    const depId = window.valterraNewId('DEP');
    const dateNow = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });

    const depRecord = {
      id: depId,
      userId: investorState.user?.id || 'CLIENT-' + Date.now().toString().slice(-4),
      userName: investorState.user?.fullName || investorState.user?.name || 'Valterra Investor',
      userEmail: investorState.user?.email || 'client@valterra.com',
      coin: coin,
      coinAmount: `${amount} ${coin}`,
      usdAmount: usdVal,
      network: coin === 'USDT' ? 'USDT TRC-20' : (coin === 'BTC' ? 'Bitcoin Network' : (coin === 'ETH' ? 'Ethereum (ERC-20)' : coin)),
      txHash: hash || ('0x' + Math.random().toString(16).substring(2, 12) + '...'),
      status: 'Pending',
      date: dateNow
    };

    // 1. Submit to Admin Pending Queue
    if (window.valterraAdmin && window.valterraAdmin.recordDeposit) {
      window.valterraAdmin.recordDeposit(depRecord);
    }
    if (window.valterraBroadcast) window.valterraBroadcast('action_queue_updated');

    // 2. Add to user ledger transactions
    const txObj = {
      date: dateNow,
      type: 'Deposit',
      category: 'deposit',
      asset: `${coin} (${amount} ${coin})`,
      amount: `+$${usdVal.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}`,
      txid: depRecord.txHash,
      status: 'Pending Verification'
    };

    if (window.valterraAdmin && window.valterraAdmin.addUserTransaction) {
      window.valterraAdmin.addUserTransaction(investorState.user.id, txObj);
    } else {
      investorState.transactions.unshift(txObj);
    }

    // Reset input fields if present
    const inAmt = document.getElementById('depCryptoAmount');
    if (inAmt) inAmt.value = '';
    const inHash = document.getElementById('depTxHash');
    if (inHash) inHash.value = '';

    window.syncActiveInvestorState();
    window.showToast(`✅ Inbound deposit of ${amount} ${coin} (~$${usdVal.toLocaleString()}) submitted. Awaiting desk confirmation.`, 'success');
    window.switchInstTab('transactions');
  };

  // 6. Withdrawal Request Handler
  window.handleWithdrawSubmit = function() {
    const u = investorState.user;
    if (!u || !u.isLoggedIn) {
      window.showToast('Please sign in to request a withdrawal.', 'error');
      window.navigateTo('signin');
      return;
    }
    if (u.is_verified === false || u.verification_status === 'pending') {
      window.showToast('Email verification required before requesting withdrawals.', 'warning');
      window.navigateTo('verify-email');
      return;
    }
    if (u.status === 'Suspended' || u.status === 'suspended') {
      window.showToast('Account Suspended: All withdrawal actions are restricted by Compliance.', 'error');
      return;
    }

    const amt = parseFloat(document.getElementById('wdAmount')?.value) || 0;
    const addr = (document.getElementById('wdDestAddress')?.value || '').trim();
    const network = document.getElementById('wdNetworkSelect')?.value || 'USDT TRC-20';

    if (amt <= 0 || isNaN(amt)) {
      window.showToast('Please enter a valid withdrawal amount.', 'error');
      return;
    }

    if (!addr) {
      window.showToast('Please enter your destination wallet address.', 'error');
      return;
    }

    const currentLiquid = Number(investorState.user?.liquidUSD || 0);
    if (amt > currentLiquid) {
      window.showToast(`Withdrawal exceeds available liquid USD ($${currentLiquid.toLocaleString(undefined, {minimumFractionDigits:2})}).`, 'error');
      return;
    }

    // Escrow / Deduct from liquid balance while pending approval
    const newLiquid = currentLiquid - amt;
    const currentPort = Number(investorState.user?.portfolioVal || 0);
    const newPort = Math.max(0, currentPort - amt);

    const wdId = window.valterraNewId('WD');
    const dateNow = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });

    const wdRecord = {
      id: wdId,
      userId: investorState.user?.id || 'CLIENT-' + Date.now().toString().slice(-4),
      userName: investorState.user?.fullName || investorState.user?.name || 'Valterra Investor',
      userEmail: investorState.user?.email || 'client@valterra.com',
      coinAmount: `$${amt.toLocaleString(undefined, {minimumFractionDigits:2, maximumFractionDigits:2})} USD`,
      usdAmount: amt,
      network: network,
      destAddress: addr,
      destination: addr,
      rail: network,
      status: 'Pending',
      date: dateNow
    };

    // 1. Submit to Admin Pending Queue
    if (window.valterraAdmin && window.valterraAdmin.recordWithdrawal) {
      window.valterraAdmin.recordWithdrawal(wdRecord);
    }
    if (window.valterraBroadcast) window.valterraBroadcast('action_queue_updated');

    // 2. Update user balances and record pending ledger entry
    const txObj = {
      date: dateNow,
      type: 'Withdrawal',
      category: 'withdraw',
      asset: `USD Liquid (${network})`,
      amount: `-$${amt.toLocaleString(undefined, {minimumFractionDigits:2, maximumFractionDigits:2})}`,
      txid: wdId,
      status: 'Pending Review'
    };

    if (window.valterraAdmin && window.valterraAdmin.updateUser) {
      window.valterraAdmin.updateUser(investorState.user.id, {
        liquidUSD: newLiquid,
        portfolioVal: newPort
      });
      window.valterraAdmin.addUserTransaction(investorState.user.id, txObj);
    } else {
      investorState.user.liquidUSD = newLiquid;
      investorState.user.portfolioVal = newPort;
      investorState.transactions.unshift(txObj);
    }

    // Reset withdrawal form
    const wdAmtIn = document.getElementById('wdAmount');
    if (wdAmtIn) wdAmtIn.value = '';
    const wdAddrIn = document.getElementById('wdDestAddress');
    if (wdAddrIn) wdAddrIn.value = '';

    window.syncActiveInvestorState();
    window.showToast(`✅ Withdrawal request of $${amt.toLocaleString(undefined, {minimumFractionDigits:2})} submitted to treasury desk for disbursement.`, 'success');
    window.switchInstTab('transactions');
  };

  // 7. Full Transactions Table Renderer
  window.renderFullTxTable = function(txList) {
    const bodies = [
      document.getElementById('fullTxTableBody')
    ].filter(Boolean);

    if (bodies.length === 0) return;

    const list = txList || investorState.transactions;

    bodies.forEach(tbody => {
      tbody.innerHTML = '';
      if (list.length === 0) {
        tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding:2rem; color:var(--inst-text-muted);">No ledger transactions recorded yet.</td></tr>';
        return;
      }

      list.forEach(tx => {
        const tr = document.createElement('tr');
        const isPos = tx.amount.startsWith('+') || tx.category === 'deposit';
        const statusClass = tx.status === 'Completed' ? 'inst-status-completed' : 'inst-status-pending';

        tr.innerHTML = `
          <td style="color:#647E73; white-space:nowrap;">${tx.date}</td>
          <td><strong style="color:#0C4533;">${tx.type}</strong></td>
          <td style="color:#10261E; white-space:nowrap;">${tx.asset}</td>
          <td style="color:${isPos ? '#0C855B' : '#DC2626'}; font-weight:800; white-space:nowrap;">${tx.amount}</td>
          <td><span class="inst-status-badge ${statusClass}">${tx.status}</span></td>
        `;
        tbody.appendChild(tr);
      });
    });
  };

  // 7b. Transaction Category Filter Handler (All, Deposits, Withdrawals, Investments)
  window.currentTxFilter = 'all';

  window.filterTxCategory = function(category, btnEl) {
    window.currentTxFilter = category || 'all';

    // Update active state in UI button bars across all instances
    document.querySelectorAll('.inst-timeframe-selector .inst-tf-btn').forEach(btn => {
      btn.classList.remove('active');
    });

    document.querySelectorAll(`.inst-timeframe-selector .inst-tf-btn[data-cat="${category}"]`).forEach(btn => {
      btn.classList.add('active');
    });

    if (btnEl) {
      btnEl.classList.add('active');
    } else {
      const match = document.querySelector(`.inst-timeframe-selector .inst-tf-btn[onclick*="${category}"]`);
      if (match) match.classList.add('active');
    }

    const allTx = investorState.transactions || [];
    if (category === 'all') {
      window.renderFullTxTable(allTx);
      return;
    }

    const filtered = allTx.filter(tx => {
      const cat = (tx.category || '').toLowerCase();
      const type = (tx.type || '').toLowerCase();
      if (category === 'deposit') {
        return cat === 'deposit' || type.includes('deposit') || type.includes('yield') || type.includes('payout');
      } else if (category === 'withdraw') {
        return cat === 'withdraw' || type.includes('withdraw');
      } else if (category === 'invest') {
        return cat === 'invest' || type.includes('invest') || type.includes('gold buy') || type.includes('plan');
      }
      return true;
    });

    if (filtered.length === 0) {
      ['fullTxTableBody'].forEach(id => {
        const tbody = document.getElementById(id);
        if (tbody) {
          tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding:2.5rem; color:var(--inst-text-muted);"><i class="fas fa-filter" style="font-size:1.4rem; display:block; margin-bottom:0.5rem; opacity:0.4;"></i>No ${category} transactions recorded yet.</td></tr>`;
        }
      });
      return;
    }

    window.renderFullTxTable(filtered);
  };

  // 8. User Profile & Account Settings Saver
  window.saveUserSettings = async function(event) {
    if (event && event.preventDefault) event.preventDefault();

    const fullNameInput = document.getElementById('settingFullName');
    const phoneInput = document.getElementById('settingPhone');
    const countryInput = document.getElementById('settingCountry');
    const newPassInput = document.getElementById('settingNewPassword');
    const confirmPassInput = document.getElementById('settingConfirmPassword');
    const saveBtn = document.getElementById('btnSaveUserSettings');

    const fullName = fullNameInput ? fullNameInput.value.trim() : (investorState.user.name || '');
    const phone = phoneInput ? phoneInput.value.trim() : (investorState.user.phone || '');
    const country = countryInput ? countryInput.value.trim() : (investorState.user.country || 'United States');
    const newPass = newPassInput ? newPassInput.value : '';
    const confirmPass = confirmPassInput ? confirmPassInput.value : '';

    if (!fullName) {
      window.showToast('Please provide your full legal name.', 'warning');
      if (fullNameInput) fullNameInput.focus();
      return false;
    }

    if (newPass) {
      if (newPass.length < 6) {
        window.showToast('New password must be at least 6 characters.', 'warning');
        if (newPassInput) newPassInput.focus();
        return false;
      }
      if (newPass !== confirmPass) {
        window.showToast('Passwords do not match. Please verify and re-type.', 'warning');
        if (confirmPassInput) confirmPassInput.focus();
        return false;
      }
    }

    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Saving Settings...';
    }

    try {
      // 1. Backend sync
      if (investorState.user.id) {
        // If password update requested
        if (newPass && window.authChangePassword) {
          const passRes = await window.authChangePassword('', newPass);
          if (!passRes || !passRes.success) {
            console.warn('Password update error:', passRes && passRes.error);
            window.showToast('Password Update Note: ' + ((passRes && passRes.error) || 'update failed'), 'warning');
          } else {
            window.showToast('Security password updated in vault.', 'info');
          }
        }

        // Update the profile record
        if (window.sbUpdateProfile) {
          await window.sbUpdateProfile(investorState.user.id, {
            fullName: fullName,
            phone: phone
          });
        }
      }

      // 2. Local State Update
      investorState.user.name = fullName;
      investorState.user.phone = phone;
      investorState.user.country = country;

      // 3. Valterra Admin Local Database Sync
      if (window.valterraAdmin && window.valterraAdmin.activeUserId) {
        window.valterraAdmin.updateUser(window.valterraAdmin.activeUserId, {
          name: fullName,
          phone: phone,
          country: country
        });
      }

      // Reset password input fields for security
      if (newPassInput) newPassInput.value = '';
      if (confirmPassInput) confirmPassInput.value = '';

      // Re-synchronize Dashboard and Settings displays
      window.syncActiveInvestorState();
      window.showToast('✅ Profile settings updated successfully!', 'success');
    } catch (err) {
      console.error('Error saving user settings:', err);
      window.showToast('Error saving settings: ' + err.message, 'error');
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.innerHTML = '<i class="fas fa-check"></i> Save My Changes';
      }
    }

    return false;
  };

  window.saveUserProfileSettings = window.saveUserSettings;

  // 9. AI Investment Advisor Chat Engine
  window.submitAiChat = function() {
    const input = document.getElementById('instAiChatInput');
    const msg = input?.value.trim();
    if (!msg) return;

    const chatBox = document.getElementById('instAiChatMessages');
    if (!chatBox) return;

    const userDiv = document.createElement('div');
    userDiv.className = 'inst-ai-msg user';
    userDiv.innerText = msg;
    chatBox.appendChild(userDiv);
    input.value = '';
    chatBox.scrollTop = chatBox.scrollHeight;

    setTimeout(() => {
      const botDiv = document.createElement('div');
      botDiv.className = 'inst-ai-msg bot';

      let reply = `Based on your allocated custody of $${investorState.user.portfolioVal.toLocaleString()} under ${investorState.user.tier}, your portfolio maintains institutional risk-adjusted efficiency. Gold provides sovereign tail-risk protection while digital assets capture compound upside.`;
      if (msg.toLowerCase().includes('gold')) {
        reply = `Gold is testing $2,684.50/oz resistance with central bank net purchases at multi-decade highs. Your ${investorState.user.goldOz} oz allocated in Zurich safe vaults has appreciated substantially year-to-date.`;
      } else if (msg.toLowerCase().includes('rebalance') || msg.toLowerCase().includes('yield')) {
        reply = `We recommend deploying $10,000 from your liquid USD ($${investorState.user.liquidUSD.toLocaleString()} available) into the Diamond Tier to maximize daily compounding.`;
      }

      botDiv.innerHTML = `<strong>Valterra Capital Intelligence:</strong> ${reply}`;
      chatBox.appendChild(botDiv);
      chatBox.scrollTop = chatBox.scrollHeight;
    }, 600);
  };

  window.sendAiPrompt = function(prompt) {
    const input = document.getElementById('instAiChatInput');
    if (input) input.value = prompt;
    window.submitAiChat();
  };

  // 9. Theme Toggle
  window.toggleDashboardTheme = function() {
    const icon = document.getElementById('themeToggleIcon');
    if (icon.classList.contains('fa-moon')) {
      icon.classList.replace('fa-moon', 'fa-sun');
      window.showToast('Light luxury mode active.', 'info');
    } else {
      icon.classList.replace('fa-sun', 'fa-moon');
      window.showToast('Institutional luxury theme active.', 'info');
    }
  };

  // 10. Utilities
  window.copyToClipboard = function(elementId) {
    const el = document.getElementById(elementId);
    if (el) {
      navigator.clipboard.writeText(el.value || el.innerText);
      window.showToast('Copied to clipboard!', 'success');
    }
  };

  window.downloadDoc = function(filename) {
    window.showToast(`Downloading secure encrypted file ${filename}...`, 'success');
  };

  // Fallback password visibility toggle when main.js is not loaded separately
  if (!window.togglePasswordVisibility) {
    window.togglePasswordVisibility = function(inputRef, toggleEl) {
    let input = null;
    if (typeof inputRef === 'string') {
      input = document.getElementById(inputRef);
    } else if (inputRef && inputRef.tagName === 'INPUT') {
      input = inputRef;
    }

    if (!input && toggleEl && toggleEl.parentElement) {
      input = toggleEl.parentElement.querySelector('input');
    }

    if (!input) {
      console.warn('togglePasswordVisibility: Input element not found', inputRef);
      return;
    }

    const isPassword = (input.type === 'password');
    input.type = isPassword ? 'text' : 'password';

    // Locate icon element
    let icon = toggleEl;
    if (!icon && input.parentElement) {
      icon = input.parentElement.querySelector('.inst-input-toggle, .fa-eye, .fa-eye-slash');
    }

    if (icon) {
      if (isPassword) {
        icon.classList.remove('fa-eye');
        icon.classList.add('fa-eye-slash');
        icon.setAttribute('title', 'Hide password');
        icon.setAttribute('aria-label', 'Hide password');
      } else {
        icon.classList.remove('fa-eye-slash');
        icon.classList.add('fa-eye');
        icon.setAttribute('title', 'Show password');
        icon.setAttribute('aria-label', 'Show password');
      }
    }
    };
  }

  // 7.5 Live Yield Reading Engine (Compounding Return Reader)
  window.startLiveInvestmentAccrual = function() {
    if (window.liveYieldInterval) clearInterval(window.liveYieldInterval);

    const updateTick = () => {
      const u = investorState.user;
      if (!u || !Array.isArray(u.activeInvestments) || u.activeInvestments.length === 0) {
        if (window.liveYieldInterval) clearInterval(window.liveYieldInterval);
        return;
      }
      const activeInv = (u.activeInvestments || []).find(function (i) { return i && (i.status === 'Active' || i.status === 'Compounding'); }) || u.activeInvestments[0];
      // STRICT VERIFICATION: Live yield ONLY starts when the investment has been approved by admin!
      if (!activeInv || (activeInv.status !== 'Active' && activeInv.status !== 'Compounding')) {
        if (window.liveYieldInterval) clearInterval(window.liveYieldInterval);
        return;
      }
      // A contract hydrated from the server may carry only a date string. Never
      // abort the count-up for that: anchor it to the contract's start (or now)
      // so the daily earnings always tick once the plan is Active.
      if (!activeInv.startTimestamp) {
        const started = activeInv.started_at || activeInv.startDate;
        const parsed = started ? Date.parse(started) : NaN;
        activeInv.startTimestamp = Number.isFinite(parsed) ? parsed : Date.now();
      }

      const principal = Number(String(activeInv.amount).replace(/[^0-9.]/g, '')) || 0;
      let dailyRate = Number(activeInv.dailyRate);
      if (!dailyRate || isNaN(dailyRate)) {
        const pName = (activeInv.planName || u.tier || '').toLowerCase();
        if (pName.includes('silver')) dailyRate = 0.15;
        else if (pName.includes('gold') && (pName.includes('plan') || pName.includes('18%'))) dailyRate = 0.18;
        else if (pName.includes('diamond')) dailyRate = 0.20;
        else if (pName.includes('btc') || pName.includes('bitcoin')) dailyRate = 0.14;
        else if (pName.includes('eth') || pName.includes('ethereum')) dailyRate = 0.12;
        else if (pName.includes('bullion')) dailyRate = 0.08;
        else dailyRate = 0.10;
        activeInv.dailyRate = dailyRate;
      }
      const dailyProfit = Number(activeInv.dailyProfit) || (principal * dailyRate);
      activeInv.dailyProfit = dailyProfit;

      const now = Date.now();
      const DAY_MS = 86400000;
      const startTs = Number(activeInv.startTimestamp) || now;
      // A suspended account's investment is paused: the accrual clock stops at
      // `pausedAt` (set by the server when the account was suspended) and does
      // not advance until the account is reinstated.
      const suspended = String(u.status || '').toLowerCase() === 'suspended';
      let pausedAt = Number(activeInv.pausedAt) || 0;
      if (suspended && !pausedAt) { pausedAt = now; activeInv.pausedAt = pausedAt; }
      const endTs = pausedAt || now;
      const elapsedMs = Math.max(0, endTs - startTs);

      // Daily distribution cycle: every 24h window starts at 0.00 and counts up
      // to the plan's daily profit. Completed days are banked into the
      // cumulative total, so the live readout resets to 0.00 each day while the
      // portfolio keeps everything already earned.
      const completedDays = Math.floor(elapsedMs / DAY_MS);
      const msIntoDay = elapsedMs % DAY_MS;
      const dayProgress = msIntoDay / DAY_MS;
      const todayProfit = Number((dailyProfit * dayProgress).toFixed(2));
      const cumulativeProfit = Number((dailyProfit * (completedDays + dayProgress)).toFixed(2));
      const msUntilReset = DAY_MS - msIntoDay;

      activeInv.todayProfit = todayProfit;
      activeInv.dayProgress = dayProgress;
      activeInv.accruedProfit = cumulativeProfit;
      activeInv.totalEarned = cumulativeProfit;
      u.profitVal = Math.max(Number(u.profitVal) || 0, cumulativeProfit);

      // 1. Live Accrual Readout in Active Plan bar — today's distribution,
      // which starts at 0.00 after each daily reset and climbs to dailyProfit.
      const accrualEl = document.getElementById('dashActiveAccruedProfit');
      if (accrualEl) accrualEl.innerText = `+$${todayProfit.toFixed(2)}`;
      const resetEl = document.getElementById('dashActiveAccrualReset');
      if (resetEl) {
        const totalSec = Math.max(0, Math.floor(msUntilReset / 1000));
        const hh = String(Math.floor(totalSec / 3600)).padStart(2, '0');
        const mm = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
        const ss = String(totalSec % 60).padStart(2, '0');
        resetEl.innerText = `(resets in ${hh}:${mm}:${ss})`;
      }

      // 2. Total Profit Readout (if present)
      const profitEl = document.getElementById('dashProfitVal');
      if (profitEl) {
        profitEl.innerText = `+$${u.profitVal.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}`;
      }

      // 3. Portfolio Total Readout. Aggregate over EVERY active contract, the same
      // way the admin console does, so the two views cannot disagree.
      const allActive = (u.activeInvestments || []).filter(function (i) {
        return i && (i.status === 'Active' || i.status === 'Compounding');
      });
      const aggPrincipal = allActive.reduce(function (a, i) {
        return a + (Number(String(i.amount).replace(/[^0-9.]/g, '')) || 0);
      }, 0);
      const aggProfit = allActive.reduce(function (a, i) {
        return a + (Number(i.accruedProfit) || Number(i.dailyProfit) || 0);
      }, 0);
      const portEl = document.getElementById('dashPortfolioVal');
      if (portEl) {
        const totPort = Math.max(aggPrincipal + aggProfit, (Number(u.portfolioVal) || 0));
        portEl.innerText = `$${totPort.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}`;
      }

      // 4. Daily Earnings / Liquid Available Balance reading
      const liquidEl = document.getElementById('dashLiquidVal');
      if (liquidEl) {
        liquidEl.innerText = '+$' + dailyProfit.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2}) + ' / day';
      }
      const liquidSub = document.getElementById('dashLiquidSub') || (liquidEl ? liquidEl.nextElementSibling : null);
      if (liquidSub) {
        const liveAvail = Math.max(Number(u.liquidUSD) || 0, aggProfit);
        liquidSub.innerHTML = `Available to withdraw: <strong>$${liveAvail.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}</strong> • Paid daily`;
      }

      // 5. Periodically sync back every 24 ticks (~60s); the 30s refresh loop pulls, so no forced pull here.
      if (!window._yieldTickCount) window._yieldTickCount = 0;
      window._yieldTickCount++;
      if (!suspended && window._yieldTickCount % 24 === 0 && window.valterraAdmin && window.valterraAdmin.updateUser && u.id) {
        // Local-only write-back; the 30s refresh loop already pulls.
        // (removed forced pull: it doubled server traffic every 25s)
        const writeBack = () => {
          const fresh = investorState.user;
          if (!fresh || fresh.id !== u.id || !fresh.activeInvestments || fresh.activeInvestments.length === 0) return;
          window.valterraAdmin.updateUser(fresh.id, {
            profitVal: fresh.profitVal,
            portfolioVal: Math.max(aggPrincipal + aggProfit, Number(fresh.portfolioVal) || 0),
            activeInvestments: fresh.activeInvestments
          });
          if (window.valterraAdmin.setStoredUserInvestments) {
            window.valterraAdmin.setStoredUserInvestments(fresh.id, fresh.email, fresh.activeInvestments);
          }
        };
        writeBack(); // local write-back only
      }
    };

    updateTick();
    window.liveYieldInterval = setInterval(() => { if (!document.hidden) updateTick(); }, 5000);
  };

  // 8. Render Active Investments Contracts in Dashboard
  window.renderActiveInvestmentsTable = function(investmentsList) {
    const bodies = [
      document.getElementById('dashActiveInvestmentsTableBody'),
      document.getElementById('dashActiveInvestmentsTableBodyHome'),
      document.getElementById('dashActiveInvestmentsTableBodyPortfolio')
    ].filter(Boolean);

    if (bodies.length === 0) return;

    const rawList = investmentsList || investorState.user.activeInvestments || [];

    // This table is the investor's full investment record, not just the live
    // contracts: every plan they have ever taken is listed, with its status.
    const statusRank = (inv) => {
      const s = String((inv && inv.status) || '').toLowerCase();
      if (s === 'active' || s === 'compounding') return 0;
      if (s === 'pending' || s === 'pending approval' || s === 'pending desk approval') return 1;
      return 2;
    };
    const list = rawList.slice().sort((a, b) => {
      const d = statusRank(a) - statusRank(b);
      if (d !== 0) return d;
      return (Number(b && b.startTimestamp) || 0) - (Number(a && a.startTimestamp) || 0);
    });

    bodies.forEach(tbody => {
      tbody.innerHTML = '';
      if (list.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding:2rem; color:var(--inst-text-muted);"><i class="fas fa-layer-group" style="font-size:1.5rem; margin-bottom:0.5rem; display:block; opacity:0.5;"></i>No investment records yet. Select a compounding package above to activate daily returns.</td></tr>';
        return;
      }

      list.forEach(inv => {
        const tr = document.createElement('tr');
        let rate = Number(inv.dailyRate);
        if (!rate || isNaN(rate)) {
          const pName = (inv.planName || '').toLowerCase();
          if (pName.includes('silver')) rate = 0.15;
          else if (pName.includes('gold') && (pName.includes('plan') || pName.includes('18%'))) rate = 0.18;
          else if (pName.includes('diamond')) rate = 0.20;
          else if (pName.includes('btc') || pName.includes('bitcoin')) rate = 0.14;
          else if (pName.includes('eth') || pName.includes('ethereum')) rate = 0.12;
          else if (pName.includes('bullion')) rate = 0.08;
          else rate = 0.10;
          inv.dailyRate = rate;
        }
        const amt = Number(String(inv.amount).replace(/[^0-9.]/g, '')) || 0;
        inv.amount = amt;
        const dailyEarn = Number(inv.dailyProfit) || (amt * rate);
        inv.dailyProfit = dailyEarn;
        const isApproved = (inv.status === 'Active' || inv.status === 'Compounding');
        const statusText = String(inv.status || '').toLowerCase();
        const isClosed = !isApproved && statusText !== 'pending' && statusText !== 'pending approval' && statusText !== 'pending desk approval';

        const statusBadge = isApproved
          ? `<span class="inst-status-badge inst-status-completed" style="font-size:0.68rem; padding:0.18rem 0.45rem;">
               <i class="fas fa-circle-check" style="font-size:0.55rem; color:#0C855B;"></i> Active &amp; Compounding
             </span>`
          : isClosed
            ? `<span class="inst-status-badge" style="font-size:0.68rem; padding:0.18rem 0.5rem; background:#EEF2F0; color:#4B5F56; border:1px solid #D5DEDA; font-weight:700;">
                 <i class="fas fa-flag-checkered" style="font-size:0.55rem;"></i> ${inv.status || 'Completed'}
               </span>`
            : `<span class="inst-status-badge inst-status-pending" style="font-size:0.68rem; padding:0.18rem 0.5rem; background:#FEF3C7; color:#B45309; border:1px solid #FCD34D; font-weight:700;">
                 <i class="fas fa-clock" style="font-size:0.55rem; color:#D97706;"></i> Pending Desk Approval
               </span>`;

        const actionCell = isApproved
          ? `<button class="inst-btn-social" style="padding:0.25rem 0.6rem; font-size:0.72rem; color:#0C4533; border-color:var(--inst-border); background:#F6FAF8;" onclick="window.openInvestModal('${inv.planName}')">
               <i class="fas fa-plus"></i> Top Up
             </button>`
          : isClosed
            ? `<span style="font-size:0.72rem; color:#647E73; font-weight:600;"><i class="fas fa-lock"></i> Closed</span>`
            : `<span style="font-size:0.72rem; color:#B45309; font-weight:600;"><i class="fas fa-hourglass-half"></i> Under Desk Review</span>`;

        tr.innerHTML = `
          <td style="font-family:monospace; color:#647E73; font-size:0.8rem;">${inv.id || 'INV-' + Math.floor(1000 + Math.random()*9000)}</td>
          <td>
            <span style="font-weight:700; color:#0C4533;"><i class="fas fa-shield-halved" style="color:${isApproved ? '#0C855B' : isClosed ? '#647E73' : '#D97706'};"></i> ${inv.planName}</span>
            ${inv.startDate ? `<div style="font-size:0.7rem; color:#8FA89B; margin-top:2px;">Started ${inv.startDate}</div>` : ''}
          </td>
          <td style="font-weight:800; color:#0C4533;">$${amt.toLocaleString(undefined, {minimumFractionDigits:2, maximumFractionDigits:2})}</td>
          <td style="font-weight:700; color:#0C4533;">${(rate * 100).toFixed(0)}% / day</td>
          <td style="font-weight:800; color:${isApproved ? '#0C855B' : isClosed ? '#647E73' : '#D97706'};">
            +$${dailyEarn.toLocaleString(undefined, {minimumFractionDigits:2, maximumFractionDigits:2})} / day
            ${isApproved ? `<div style="font-size:0.72rem; color:#0C855B; font-weight:700; margin-top:2px;"><i class="fas fa-bolt"></i> Live Yield: +$${(Number(inv.accruedProfit) || dailyEarn).toFixed(2)}</div>` : isClosed ? `<div style="font-size:0.70rem; color:#647E73; font-weight:600; margin-top:2px;"><i class="fas fa-check"></i> Earned: +$${(Number(inv.totalEarned) || Number(inv.accruedProfit) || 0).toFixed(2)}</div>` : `<div style="font-size:0.70rem; color:#D97706; font-weight:600; margin-top:2px;"><i class="fas fa-clock"></i> Starts on Approval</div>`}
          </td>
          <td>
            <div style="display:flex; align-items:center; gap:0.4rem; flex-wrap:wrap;">
              ${statusBadge}
              ${actionCell}
            </div>
          </td>
        `;
        tbody.appendChild(tr);
      });

      // Record totals across every plan, so the investor can see lifetime figures.
      const totalInvested = list.reduce((a, i) => a + (Number(i.amount) || 0), 0);
      const totalDaily = list.reduce((a, i) => a + (Number(i.dailyProfit) || 0), 0);
      const activeCount = list.filter(i => i.status === 'Active' || i.status === 'Compounding').length;
      const foot = document.createElement('tr');
      foot.innerHTML = `
        <td colspan="2" style="font-weight:800; color:#0C4533; background:#F6FAF8;">${list.length} plan${list.length === 1 ? '' : 's'} on record (${activeCount} active)</td>
        <td style="font-weight:800; color:#0C4533; background:#F6FAF8;">$${totalInvested.toLocaleString(undefined, {minimumFractionDigits:2, maximumFractionDigits:2})}</td>
        <td style="background:#F6FAF8;"></td>
        <td style="font-weight:800; color:#0C855B; background:#F6FAF8;">+$${totalDaily.toLocaleString(undefined, {minimumFractionDigits:2, maximumFractionDigits:2})} / day</td>
        <td style="background:#F6FAF8;"></td>
      `;
      tbody.appendChild(foot);
    });
  };


  // 8b. Plan migration — move an existing investor onto a different plan.
  // The account's plan is a single value, so choosing another plan changes it
  // rather than stacking a second plan on top. The server owns the catalog and
  // the rate; this only asks, then reflects the result.
  const PLAN_RATES = { bronze: 0.10, silver: 0.15, gold: 0.18, diamond: 0.20 };

  function planKeyOf(name) {
    const lower = String(name || '').toLowerCase();
    if (lower.includes('silver')) return 'silver';
    if (lower.includes('gold') && (lower.includes('plan') || lower.includes('18%'))) return 'gold';
    if (lower.includes('diamond')) return 'diamond';
    if (lower.includes('bronze')) return 'bronze';
    return '';
  }

  function planLabelOf(name) {
    const key = planKeyOf(name);
    if (!key) return String(name || '');
    const pct = Math.round(PLAN_RATES[key] * 100);
    return `${key.charAt(0).toUpperCase()}${key.slice(1)} Plan (${pct}% Daily)`;
  }

  window.currentInvestorPlan = function() {
    const u = investorState.user || {};
    const invs = Array.isArray(u.activeInvestments) ? u.activeInvestments : [];
    const live = invs.find(i => i && (i.status === 'Active' || i.status === 'Compounding' || i.status === 'Pending Approval'));
    return (live && live.planName) || u.tier || '';
  };

  // True when the investor is signed in and already on a different plan.
  window.needsPlanMigration = function(planName) {
    const u = investorState.user;
    if (!u || !u.isLoggedIn) return false;
    const current = window.currentInvestorPlan();
    if (!current) return false;
    const a = planKeyOf(current);
    const b = planKeyOf(planName);
    if (a && b) return a !== b;
    return String(current).toLowerCase() !== String(planName || '').toLowerCase();
  };

  let planMigrationInFlight = false;

  window.confirmPlanMigration = function(planName) {
    const current = window.currentInvestorPlan();
    const fromKey = planKeyOf(current);
    const toKey = planKeyOf(planName);
    const fromPct = fromKey ? Math.round(PLAN_RATES[fromKey] * 100) : null;
    const toPct = toKey ? Math.round(PLAN_RATES[toKey] * 100) : null;
    const upgrade = fromPct !== null && toPct !== null && toPct > fromPct;
    const toLabel = toKey ? toKey.charAt(0).toUpperCase() + toKey.slice(1) : 'new plan';

    const existing = document.getElementById('planMigrateModal');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.id = 'planMigrateModal';
    overlay.style.cssText = 'position:fixed; inset:0; background:rgba(6,32,24,0.55); display:flex; align-items:center; justify-content:center; z-index:9999; padding:1rem;';
    overlay.innerHTML = `
      <div style="background:#FFFFFF; border-radius:16px; max-width:440px; width:100%; padding:1.6rem; box-shadow:0 24px 60px rgba(6,32,24,0.28);">
        <div style="display:flex; align-items:center; gap:0.6rem; margin-bottom:0.9rem;">
          <div style="width:38px; height:38px; border-radius:10px; background:#0C4533; color:#C5ED45; display:flex; align-items:center; justify-content:center; font-size:1rem; flex-shrink:0;">
            <i class="fas fa-rotate"></i>
          </div>
          <div>
            <div style="font-size:1.05rem; font-weight:800; color:#0C4533;">${upgrade ? 'Upgrade your plan' : 'Change your plan'}</div>
            <div style="font-size:0.78rem; color:#5B7A6C;">Your account moves to the new plan</div>
          </div>
        </div>

        <div style="background:#F6FAF8; border:1px solid #DFECE5; border-radius:10px; padding:0.85rem 1rem; margin-bottom:1rem;">
          <div style="display:flex; justify-content:space-between; align-items:center; font-size:0.85rem; margin-bottom:0.45rem;">
            <span style="color:#5B7A6C; font-weight:600;">Current plan</span>
            <strong style="color:#0C4533;">${planLabelOf(current) || 'No plan'}</strong>
          </div>
          <div style="display:flex; justify-content:space-between; align-items:center; font-size:0.85rem;">
            <span style="color:#5B7A6C; font-weight:600;">New plan</span>
            <strong style="color:#0C855B;">${planLabelOf(planName)}</strong>
          </div>
        </div>

        <p style="font-size:0.82rem; color:#5B7A6C; line-height:1.55; margin:0 0 1.2rem;">
          Your running contract will earn at the new plan's daily rate from now on.
          Profit already credited stays with you. No new deposit is required.
        </p>

        <div style="display:flex; gap:0.6rem;">
          <button type="button" id="planMigrateCancel"
            style="flex:1; padding:0.7rem; border-radius:9px; border:1px solid #DFECE5; background:#FFFFFF; color:#0C4533; font-weight:700; font-size:0.85rem; cursor:pointer;">
            Keep current plan
          </button>
          <button type="button" id="planMigrateConfirm"
            style="flex:1; padding:0.7rem; border-radius:9px; border:none; background:#0C4533; color:#C5ED45; font-weight:800; font-size:0.85rem; cursor:pointer;">
            Migrate to ${toLabel}
          </button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    const close = () => overlay.remove();
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
    document.getElementById('planMigrateCancel').onclick = close;
    document.getElementById('planMigrateConfirm').onclick = () => {
      close();
      window.migrateToPlan(planName);
    };
  };

  window.migrateToPlan = async function(planName) {
    if (planMigrationInFlight) return false;
    const u = investorState.user;
    if (!u || !u.isLoggedIn) {
      window.showToast('Please sign in to change your plan.', 'error');
      window.navigateTo('signin');
      return false;
    }
    const migrateFn = window.authMigratePlan;
    if (!migrateFn) {
      window.showToast('Plan changes are unavailable right now. Please try again in a moment.', 'error');
      return false;
    }

    planMigrationInFlight = true;
    window.showToast('Updating your plan...', 'info');
    try {
      const res = await migrateFn(planName);
      if (!res || !res.success) {
        window.showToast(`Could not change your plan: ${(res && res.error) || 'unknown error'}.`, 'error');
        return false;
      }

      const newPlan = res.plan || planLabelOf(planName);

      // Reflect the change locally so the dashboard, the settings badge and the
      // contract ledger all show the new plan without a reload.
      u.tier = newPlan;
      if (Array.isArray(res.investments) && res.investments.length > 0) {
        u.activeInvestments = res.investments;
      } else if (Array.isArray(u.activeInvestments)) {
        const rate = PLAN_RATES[planKeyOf(newPlan)] || 0.10;
        u.activeInvestments = u.activeInvestments.map(inv => {
          if (!inv) return inv;
          const st = String(inv.status || '').toLowerCase();
          if (!(st === 'active' || st === 'compounding' || st === 'pending approval')) return inv;
          const amt = Number(inv.amount) || 0;
          return Object.assign({}, inv, {
            planName: newPlan,
            dailyRate: rate,
            dailyProfit: Number((amt * rate).toFixed(2))
          });
        });
      }

      if (window.valterraAdmin && window.valterraAdmin.updateUser && u.id) {
        window.valterraAdmin.updateUser(u.id, {
          tier: newPlan,
          activeInvestments: u.activeInvestments
        });
        if (window.valterraAdmin.setStoredUserInvestments) {
          window.valterraAdmin.setStoredUserInvestments(u.id, u.email, u.activeInvestments);
        }
      }

      // A refresh that started before this migration can land after it and
      // repaint the old plan. Pull the server copy again (queued behind any
      // in-flight read) so the dashboard settles on the plan we just saved.
      if (window.refreshInvestorFromServer) {
        await window.refreshInvestorFromServer({ force: true }).catch(() => false);
      }

      if (window.syncActiveInvestorState) window.syncActiveInvestorState();
      if (window.renderActiveInvestmentsTable) window.renderActiveInvestmentsTable(u.activeInvestments);
      const tierEl = document.getElementById('settingDisplayTier');
      if (tierEl) tierEl.innerText = newPlan;

      window.showToast(
        res.changed === false
          ? `You are already on the ${newPlan}.`
          : `Plan changed to ${newPlan}. Your contract now earns at the new rate.`,
        'success'
      );
      return true;
    } catch (err) {
      window.showToast(`Could not change your plan: ${(err && err.message) || 'network error'}.`, 'error');
      return false;
    } finally {
      planMigrationInFlight = false;
    }
  };

  // 9. Execute Investment Plan Activation (Balance, Crypto)
  window.activateInvestmentPlan = function(planName, amount, fundingMethod, extra) {
    const u = investorState.user;
    if (!u || !u.isLoggedIn) {
      window.showToast('Please sign in to make an investment.', 'error');
      window.navigateTo('signin');
      return false;
    }
    if (u.status === 'Suspended' || u.status === 'suspended') {
      window.showToast('Account Suspended: All investment activities have been restricted by Compliance. Contact info@valterracapitals.com', 'error');
      return false;
    }

    const numAmt = parseFloat(amount);
    if (!numAmt || numAmt <= 0) {
      window.showToast('Please enter a valid investment amount.', 'error');
      return false;
    }

    const resolvedPlanName = planName || u.tier || 'Bronze Plan (10% Daily)';
    const now = new Date();
    const dateStr = now.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });

    let rate = 0.10;
    const lower = resolvedPlanName.toLowerCase();
    if (lower.includes('silver')) rate = 0.15;
    else if (lower.includes('gold') && (lower.includes('plan') || lower.includes('18%'))) rate = 0.18;
    else if (lower.includes('diamond')) rate = 0.20;
    else if (lower.includes('btc') || lower.includes('bitcoin')) rate = 0.14;
    else if (lower.includes('eth') || lower.includes('ethereum')) rate = 0.12;
    else if (lower.includes('bullion')) rate = 0.08;

    const contractId = 'INV-' + Math.floor(1000 + Math.random() * 9000) + '-ACT';
    const dailyProfitVal = Number((numAmt * rate).toFixed(2));

    if (fundingMethod === 'balance') {
      if (numAmt > u.liquidUSD) {
        window.showToast(`Insufficient liquid USD balance ($${u.liquidUSD.toLocaleString()}). Please deposit funds.`, 'error');
        return false;
      }

      // Escrow from liquid USD while pending approval
      const newLiquid = Math.max(0, u.liquidUSD - numAmt);

      const invContract = {
        id: contractId,
        planName: resolvedPlanName,
        amount: numAmt,
        dailyRate: rate,
        dailyProfit: dailyProfitVal,
        startDate: dateStr,
        startTimestamp: null, // Pending desk approval; yield starts on admin approval
        status: 'Pending Approval',
        accruedProfit: 0.00,
        totalEarned: 0.00,
        fundingMethod: 'balance'
      };

      if (!Array.isArray(u.activeInvestments)) u.activeInvestments = [];
      u.activeInvestments.unshift(invContract);

      u.liquidUSD = newLiquid;
      u.tier = resolvedPlanName;

      // Submit to Admin Pending Queue for desk approval
      const depRecord = {
        id: window.valterraNewId ? window.valterraNewId('DEP-ALLOC') : ('DEP-ALLOC-' + Math.floor(1000 + Math.random() * 9000)),
        contractId: contractId,
        planName: resolvedPlanName,
        userId: u.id,
        userName: u.fullName || u.name || 'Valterra Investor',
        userEmail: u.email || 'client@valterra.com',
        coinAmount: `$${numAmt.toLocaleString(undefined, {minimumFractionDigits:2})} USD`,
        usdAmount: numAmt,
        network: 'Account Balance',
        txHash: '0x' + Math.random().toString(16).substring(2, 10),
        status: 'Pending',
        fundingMethod: 'balance',
        date: dateStr
      };

      if (window.valterraAdmin && window.valterraAdmin.recordDeposit) {
        window.valterraAdmin.recordDeposit(depRecord);
      }
      if (window.valterraBroadcast) window.valterraBroadcast('action_queue_updated');

      const txObj = {
        date: dateStr,
        type: 'Plan Allocation Request',
        category: 'invest',
        asset: `${resolvedPlanName} (Balance)`,
        amount: `-$${numAmt.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}`,
        txid: invContract.id,
        status: 'Pending Desk Approval'
      };

      if (window.valterraAdmin && window.valterraAdmin.updateUser) {
        window.valterraAdmin.updateUser(u.id, {
          liquidUSD: newLiquid,
          tier: u.tier,
          activeInvestments: u.activeInvestments
        });
        window.valterraAdmin.addUserTransaction(u.id, txObj);
        if (window.valterraAdmin.setStoredUserInvestments) {
          window.valterraAdmin.setStoredUserInvestments(u.id, u.email, u.activeInvestments);
        }
      } else {
        investorState.transactions.unshift(txObj);
      }

      window.syncActiveInvestorState();
      window.renderActiveInvestmentsTable(u.activeInvestments);
      window.showToast(`📋 Allocation order for ${resolvedPlanName} ($${numAmt.toLocaleString()}) submitted! Desk approval is required before live yield begins compounding.`, 'info');
      window.closeAllModals();
      window.navigateTo('dashboard');
      window.switchInstTab('home');
      return true;
    } else if (fundingMethod === 'crypto') {
      const coin = extra?.coin || 'BTC';
      const hash = extra?.txHash || ('0x' + Math.random().toString(16).substring(2, 10));
      const depId = window.valterraNewId ? window.valterraNewId('DEP-PLAN') : ('DEP-PLAN-' + Math.floor(100000 + Math.random() * 900000));

      const invContract = {
        id: contractId,
        planName: resolvedPlanName,
        amount: numAmt,
        dailyRate: rate,
        dailyProfit: dailyProfitVal,
        startDate: dateStr,
        startTimestamp: null, // Pending desk approval; yield starts on admin approval
        status: 'Pending Approval',
        accruedProfit: 0.00,
        totalEarned: 0.00,
        fundingMethod: 'crypto',
        coin: coin,
        txHash: hash
      };

      if (!Array.isArray(u.activeInvestments)) u.activeInvestments = [];
      u.activeInvestments.unshift(invContract);
      u.tier = resolvedPlanName;

      const depRecord = {
        id: depId,
        contractId: contractId,
        planName: resolvedPlanName,
        userId: u.id,
        userName: u.fullName || u.name || 'Valterra Investor',
        userEmail: u.email || 'client@valterra.com',
        coin: coin,
        coinAmount: `$${numAmt.toLocaleString(undefined, {minimumFractionDigits:2})} (${coin})`,
        usdAmount: numAmt,
        network: coin,
        txHash: hash,
        status: 'Pending',
        fundingMethod: 'crypto',
        date: dateStr
      };

      if (window.valterraAdmin && window.valterraAdmin.recordDeposit) {
        window.valterraAdmin.recordDeposit(depRecord);
      }
      if (window.valterraBroadcast) window.valterraBroadcast('action_queue_updated');

      const txObj = {
        date: dateStr,
        type: 'Plan Deposit & Activation',
        category: 'deposit',
        asset: `${coin} (${resolvedPlanName})`,
        amount: `+$${numAmt.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}`,
        txid: hash,
        status: 'Pending Desk Verification'
      };

      if (window.valterraAdmin && window.valterraAdmin.updateUser) {
        window.valterraAdmin.updateUser(u.id, {
          tier: u.tier,
          activeInvestments: u.activeInvestments
        });
        window.valterraAdmin.addUserTransaction(u.id, txObj);
        if (window.valterraAdmin.setStoredUserInvestments) {
          window.valterraAdmin.setStoredUserInvestments(u.id, u.email, u.activeInvestments);
        }
      } else {
        investorState.transactions.unshift(txObj);
      }

      window.syncActiveInvestorState();
      window.renderActiveInvestmentsTable(u.activeInvestments);
      window.showToast(`📋 Payment for ${resolvedPlanName} ($${numAmt.toLocaleString()}) submitted! The desk must verify & approve your deposit before daily yield begins.`, 'info');
      window.closeAllModals();
      window.navigateTo('dashboard');
      window.switchInstTab('home');
      return true;
    }
  };

  window.openInvestAction = function(planName) {
    if (window.openInvestModal) {
      window.openInvestModal(planName);
    } else {
      window.showToast(`Initializing allocation order for ${planName}...`, 'info');
      window.switchInstTab('deposits');
    }
  };

  window.toggleNotificationsMenu = function() {
    window.showToast('Notifications: 1 New Yield Credited, 1 Bi-monthly Audit Report Ready.', 'info');
  };

  // Initialize and restore the authenticated session from live server storage
  const initValterraAuthSession = async () => {
    const rawHash = (window.location.hash || '').toLowerCase();
    const rawSearch = (window.location.search || '').toLowerCase();
    const initialCb = (typeof window.getInitialAuthCallback === 'function') ? window.getInitialAuthCallback() : null;
    const isRecoveryRedirect = rawHash.includes('type=recovery') || rawSearch.includes('type=recovery');
    const liveSearchParams = new URLSearchParams(window.location.search);
    const isPkceCode = !isRecoveryRedirect && liveSearchParams.has('code');
    const isEmailConfirmLanding = Boolean(initialCb && initialCb.isEmailConfirm) || (!isRecoveryRedirect && (
                                  rawHash.startsWith('#confirm-email') ||
                                  rawHash.startsWith('#confirm') ||
                                  isPkceCode ||
                                  liveSearchParams.has('token_hash') ||
                                  /(?:^|[?&#])type=(?:signup|email_confirmation|email|email_change)(?:&|$)/.test(rawHash) ||
                                  /(?:^|[?&])type=(?:signup|email_confirmation|email|email_change)(?:&|$)/.test(rawSearch)));
    const wasLoggedOut = sessionStorage.getItem('valterra_logged_out') === 'true';

    // A password-reset link lands here with ?reset_token=...; handle it first.
    if (liveSearchParams.has('reset_token') && typeof window.handlePasswordResetToken === 'function') {
      await window.handlePasswordResetToken();
      return;
    }

    // If the user logged out, clear any residual tokens and require manual sign-in
    if (wasLoggedOut) {
      investorState.user.isLoggedIn = false;
      try { sessionStorage.removeItem('valterra_session_active'); } catch (e) {}
      if (window.sbSignOut) {
        try { await window.sbSignOut(); } catch (e) {}
      }
    }

    // 1. Attempt to restore the live session if active (skip on confirm-email or after explicit logout)
    if (!wasLoggedOut && !isEmailConfirmLanding && window.sbGetCurrentUser) {
      try {
        const sessionData = await window.sbGetCurrentUser();
        if (sessionData && sessionData.user) {
          const u = sessionData.user;
          const p = sessionData.profile || {};
          const isMasterAdminEmail = (u.email && (u.email.toLowerCase() === 'info@valterracapitals.com' || u.email.toLowerCase() === 'admin@valterracapitals.com' || u.email.toLowerCase() === 'admin@valterra.capital'));

          if (p.is_admin || isMasterAdminEmail) {
            const activeAdmin = {
              id: u.id,
              name: p.full_name || u.user_metadata?.full_name || 'Administrator',
              email: u.email,
              role: 'Administrator'
            };
            const nowStr = Date.now().toString();
            sessionStorage.setItem('valterra_admin_session', 'true');
            sessionStorage.setItem('valterra_active_admin', JSON.stringify(activeAdmin));
            sessionStorage.setItem('valterra_admin_last_activity', nowStr);
            if (window.updateHeaderAuthUI) window.updateHeaderAuthUI();
            if (window.location.hash.includes('admin') && window.initAdminPanel) {
              window.initAdminPanel();
            }
            return;
          }

          const verState = resolveLiveVerificationState(u, p, null);
          const hasExplicitSession = sessionStorage.getItem('valterra_session_active') === 'true';
          if (!verState.isVerified && !hasExplicitSession) {
            if (window.sbSignOut) {
              try { await window.sbSignOut(); } catch (e) {}
            }
          } else {
            if (verState.needsServerSync) {
              syncEmailConfirmationToServer(u, sessionData.session?.access_token);
            }
            const bal = parseFloat(p.balance || 0);
            const liq = (p.liquid_usd !== undefined && p.liquid_usd !== null) ? parseFloat(p.liquid_usd) : bal;
            const prof = parseFloat(p.profit_val || 0);
            const goldVal = parseFloat(p.gold_balance_grams || 0) / 31.1035;

            investorState.user.id = u.id;
            investorState.user.name = p.full_name || u.user_metadata?.full_name || u.email.split('@')[0];
            investorState.user.email = u.email;
            investorState.user.phone = p.phone || u.user_metadata?.phone || '';
            investorState.user.country = p.country || 'United States';
            investorState.user.tier = p.selected_plan || p.tier || 'Standard Investor';
            investorState.user.referralCode = p.referral_code || '';
            investorState.user.portfolioVal = bal;
            investorState.user.liquidUSD = liq;
            investorState.user.profitVal = prof;
            investorState.user.goldOz = goldVal;
            investorState.user.is_verified = verState.isVerified;
            investorState.user.verification_status = verState.verificationStatus;
            investorState.user.status = p.status === 'suspended' ? 'Suspended' : 'Active';
            investorState.user.isLoggedIn = true;
            sessionStorage.setItem('valterra_session_active', 'true');
            sessionStorage.removeItem('valterra_logged_out');

            // Sync with Admin memory store if present
            if (window.valterraAdmin) {
              let matched = window.valterraAdmin.getUserById(u.id) ||
                            window.valterraAdmin.getAllUsers().find(x => x.email && x.email.toLowerCase() === u.email.toLowerCase());
              if (matched) {
                matched.id = u.id;
                matched.name = investorState.user.name;
                matched.email = investorState.user.email;
                matched.phone = investorState.user.phone;
                matched.tier = investorState.user.tier;
                matched.portfolioVal = bal; // database is the source of truth
                matched.liquidUSD = liq;
                matched.profitVal = prof;
                matched.is_verified = verState.isVerified;
                matched.verification_status = verState.verificationStatus;
                window.valterraAdmin.setActiveUserId(matched.id);
              } else {
                const existingInvs = getUserActiveInvestments(u.id || investorState.user.email);
                window.valterraAdmin.registerNewUser({
                  id: u.id,
                  name: investorState.user.name,
                  email: investorState.user.email,
                  phone: investorState.user.phone,
                  country: investorState.user.country,
                  tier: investorState.user.tier,
                  portfolioVal: bal,
                  liquidUSD: liq,
                  profitVal: prof,
                  goldOz: goldVal,
                  cryptoCoins: 0,
                  is_verified: verState.isVerified,
                  verification_status: verState.verificationStatus,
                  activeInvestments: existingInvs,
                  transactions: [],
                  status: 'Active'
                });
              }
            }
          }
        }
      } catch (err) {
        console.warn('Session restoration notice:', err);
      }
    }

    // Restore tab impersonation session only when an admin switched user
    if (!investorState.user.isLoggedIn && window.valterraAdmin && window.valterraAdmin.getActiveUser) {
      const canRestoreTabUser = Boolean(window.isAdminAuthenticated?.());
      if (canRestoreTabUser && sessionStorage.getItem('valterra_logged_out') !== 'true' && sessionStorage.getItem('valterra_session_active') === 'true') {
        const localActive = window.valterraAdmin.getActiveUser();
        if (localActive && (localActive.id || localActive.email)) {
          investorState.user.isLoggedIn = true;
        }
      }
    }

    // 2. Synchronize UI
    window.syncActiveInvestorState();

    // 3. Synchronize live system deposit wallets from the server
    if (window.syncClientDepositFromSupabase) {
      window.syncClientDepositFromSupabase();
    }

    // 4. Pull this investor's full server state only while actively signed in
    if (!wasLoggedOut && !isEmailConfirmLanding && sessionStorage.getItem('valterra_session_active') === 'true' && window.refreshInvestorFromServer) {
      window.refreshInvestorFromServer({ force: true });
    }
  };

  if (document.readyState === 'interactive' || document.readyState === 'complete') {
    initValterraAuthSession();
  } else {
    document.addEventListener('DOMContentLoaded', initValterraAuthSession);
  }

  // 30-Minute Institutional Inactivity Session Expiration Tracker
  const updateSessionActivity = () => {
    if (investorState.user?.isLoggedIn) {
      sessionStorage.setItem('valterra_last_activity', Date.now().toString());
    }
  };
  ['mousedown', 'keydown', 'touchstart', 'scroll'].forEach(evt => {
    window.addEventListener(evt, updateSessionActivity, { passive: true });
  });

  setInterval(() => {
    if (investorState.user?.isLoggedIn) {
      const last = parseInt(sessionStorage.getItem('valterra_last_activity') || '0', 10);
      const now = Date.now();
      // If idle for over 30 minutes, automatically log out
      if (last > 0 && (now - last > 30 * 60 * 1000)) {
        window.handleInstLogout('Session expired due to 30 minutes of inactivity. Please log in again.');
      }
    }
  }, 30000);

  // Cross-tab BroadcastChannel listener for logout, account deletion, and suspension (zero localStorage)
  try {
    const syncBus = window.getValterraSyncBus ? window.getValterraSyncBus() : null;
    if (syncBus) {
      syncBus.addEventListener('message', (e) => {
        const msg = e && e.data;
        if (!msg || !msg.type) return;
        if (msg.type === 'investor_logged_out') {
          if (window.isInvestorLoggedIn && window.isInvestorLoggedIn()) {
            window.handleInstLogout('Signed out. Please log in again.');
          }
          return;
        }
        const data = msg.payload || {};
        const currentId = investorState.user?.id;
        const currentEmail = investorState.user?.email;
        const matchesUser = (currentId && (currentId === data.id || currentId === data.email)) ||
                            (currentEmail && (currentEmail.toLowerCase() === (data.email || '').toLowerCase() || currentEmail.toLowerCase() === (data.id || '').toLowerCase()));
        if (!matchesUser) return;

        if (msg.type === 'account_deleted') {
          window.terminateDeletedSession('This account was closed by administration. Session terminated.');
        } else if (msg.type === 'balance_updated') {
          // The admin settled a deposit in another tab of this browser: pull the
          // credited balance and the new contract so TOTAL and the daily-earnings
          // count-up start immediately instead of waiting for the 30s poll.
          if (window.refreshInvestorFromServer) window.refreshInvestorFromServer({ force: true });
        } else if (msg.type === 'account_status') {
          investorState.user.status = data.status;
          window.syncActiveInvestorState();
          if (data.status === 'Suspended') {
            window.showToast('Notice: Account status set to Suspended by Compliance. Transactions restricted.', 'error');
          } else if (data.status === 'Active') {
            window.showToast('Notice: Account privileges restored to Active.', 'success');
          }
        }
      });
    }
  } catch (err) {}

  // Ensure a sign-out broadcast from another tab locks the dashboard immediately
  try {
    window.addEventListener('valterra_bus_event', (evt) => {
      const type = evt && evt.detail && evt.detail.type;
      if (type === 'investor_logged_out' && window.isInvestorLoggedIn && window.isInvestorLoggedIn()) {
        window.handleInstLogout('Session signed out. Please log in again.');
      }
    });
  } catch (err) {}

  // ===========================================================================
  // CROSS-DEVICE LIVE SYNC: the server is the single source of truth.
  // Refresh on login, session restore, tab focus, Realtime signals & 30s fallback.
  // ===========================================================================
  let investorRefreshInFlight = null;
  let investorRefreshQueued = null;
  let investorLastRefreshAt = 0;
  const INVESTOR_REFRESH_MIN_GAP_MS = 4000;
  // Realtime is the fast path; this poll is the guarantee. 10s keeps a settle
  // reflected on the investor's balance without a manual refresh even when the
  // Realtime channel is down or the tab was backgrounded.
  const INVESTOR_REFRESH_INTERVAL_MS = 10000;

  // Assets = the larger of the stored balance and the contracts the investor
  // actually holds (principal + accrued yield). The admin console already derives
  // portfolio value this way; the investor view used the raw balance column, so an
  // approved contract showed nothing until that column caught up.
  const investorPortfolioValue = (balance, investments, profit) => {
    const principal = (Array.isArray(investments) ? investments : []).reduce(
      (acc, inv) => acc + (Number(inv && inv.amount) || 0),
      0
    );
    return Math.max(Number(balance) || 0, principal + (Number(profit) || 0));
  };

  window.refreshInvestorFromServer = function (opts) {
    const force = Boolean(opts && opts.force);
    if (investorRefreshInFlight) {
      // A forced refresh (e.g. a live update) must read data newer than the
      // request already running, so queue one more run after it.
      if (!force) return investorRefreshInFlight;
      if (!investorRefreshQueued) {
        investorRefreshQueued = investorRefreshInFlight.then(() => {
          investorRefreshQueued = null;
          return window.refreshInvestorFromServer({ force: true });
        });
      }
      return investorRefreshQueued;
    }
    if (!force && Date.now() - investorLastRefreshAt < INVESTOR_REFRESH_MIN_GAP_MS) {
      return Promise.resolve(false);
    }

    investorRefreshInFlight = (async () => {
      try {
        if (sessionStorage.getItem('valterra_logged_out') === 'true') return false;
        if (sessionStorage.getItem('valterra_session_active') !== 'true') return false;
        if (!window.valterraAdmin) return false;

        const token = window.getSupabaseAccessToken ? await window.getSupabaseAccessToken(false) : null;
        if (!token) return false;
        const current = window.sbGetCurrentUser ? await window.sbGetCurrentUser() : null;
        const session = current && current.user ? { user: current.user } : null;
        if (!session || !session.user) return false;

        const uid = session.user.id;
        if (window.valterraAdmin.flushSyncOutbox) await window.valterraAdmin.flushSyncOutbox();
        const [profile, view] = await Promise.all([
          window.sbGetProfile ? window.sbGetProfile(uid) : null,
          window.valterraPlatform ? window.valterraPlatform.get() : null
        ]);
        if (!profile) {
          // Profile was deleted on the server while session remained open
          window.terminateDeletedSession('This account is no longer active. Session terminated.');
          return false;
        }
        if (profile.is_admin) return false;

        const email = String(profile.email || session.user.email || '').toLowerCase();
        let user = window.valterraAdmin.getUserById(uid) ||
          window.valterraAdmin.getAllUsers().find(x => x.email && x.email.toLowerCase() === email);

        const bal = Number(profile.balance) || 0;
        const serverLiq = (profile.liquid_usd !== undefined && profile.liquid_usd !== null) ? Number(profile.liquid_usd) : bal;
        const liq = Math.max(serverLiq, Number(profile.profit_val) || 0);
        const prof = Number(profile.profit_val) || 0;
        const goldOz = (Number(profile.gold_balance_grams) || 0) / 31.1035;
        const verState = resolveLiveVerificationState(session.user, profile, view);
        if (verState.needsServerSync) {
          syncEmailConfirmationToServer(session.user, token);
        }
        const fields = {
          id: uid,
          name: profile.full_name || (user && user.name) || email.split('@')[0],
          email: profile.email || email,
          phone: profile.phone || (user && user.phone) || '',
          country: profile.country || (user && user.country) || 'United States',
          tier: profile.selected_plan || profile.tier || (user && user.tier) || 'Standard Investor',
          referralCode: profile.referral_code || (user && user.referralCode) || '',
          portfolioVal: investorPortfolioValue(
            bal,
            (view && Array.isArray(view.investments)) ? view.investments : (user && user.activeInvestments),
            prof
          ),
          liquidUSD: liq,
          profitVal: prof,
          goldOz,
          is_verified: verState.isVerified,
          verification_status: verState.verificationStatus,
          status: profile.status === 'suspended' ? 'Suspended' : 'Active'
        };

        if (user) {
          Object.assign(user, fields);
        } else {
          user = window.valterraAdmin.registerNewUser(Object.assign({
            cryptoCoins: 0,
            activeInvestments: [],
            transactions: []
          }, fields));
        }

        if (view && view.success && view.role === 'investor' && window.valterraAdmin.applyInvestorServerView) {
          await window.valterraAdmin.applyInvestorServerView(view, user, { preserveVerified: verState.providerVerified });
        } else {
          window.valterraAdmin.saveUsers();
        }

        if (window.valterraAdmin.activeUserId !== user.id) window.valterraAdmin.setActiveUserId(user.id);
        investorState.user.isLoggedIn = true;
        investorLastRefreshAt = Date.now();

        // Redraw the whole dashboard from the server copy: balances, TOTAL, yield bar,
        // contracts and ledger all come from the same pull.
        window.syncActiveInvestorState();
        return true;
      } catch (err) {
        console.warn('Investor refresh notice:', err);
        return false;
      } finally {
        investorRefreshInFlight = null;
      }
    })();

    return investorRefreshInFlight;
  };

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') window.refreshInvestorFromServer();
  });
  window.addEventListener('focus', () => window.refreshInvestorFromServer());
  window.addEventListener('online', () => window.refreshInvestorFromServer({ force: true }));
  setInterval(() => {
    if (document.visibilityState === 'visible' && window.isInvestorLoggedIn && window.isInvestorLoggedIn()) {
      window.refreshInvestorFromServer();
    }
  }, INVESTOR_REFRESH_INTERVAL_MS);

})();

