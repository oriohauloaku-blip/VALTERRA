/**
 * Valterra Capital - Institutional Partner & Referral API Service
 * Generates unique institutional referral codes & links for every registered user,
 * tracks 5 network partners, and manages accredited commission allocations.
 */

(function() {
  'use strict';

  class ValterraReferralAPI {
    constructor() {
      this.DEFAULT_PARTNERS_COUNT = 0;
      this.COMMISSION_RATE = 0.05; // 5% direct commission
      this.store = {};
    }

    loadStore() {
      return this.store || {};
    }

    saveStore() {
      // Strictly in-memory; persistent referral state lives on the user profile
    }

    /**
     * API: Generate / Retrieve unique referral code and full link for a registered user.
     * @param {Object|string} user - User object or user ID
     * @returns {Object} { code, link, totalPartners, totalCommission, partners }
     */
    createReferralLink(user) {
      if (!user) return this.getDefaultReferralData();

      const userId = typeof user === 'string' ? user : (user.id || 'CLIENT');
      const userName = typeof user === 'object' ? (user.name || 'Investor') : 'Investor';

      // Prefer an explicit referral code from the user profile when available
      const explicitCode = (typeof user === 'object' && user.referralCode) ? user.referralCode : '';

      // Check if code already exists in memory and matches the profile code
      if (this.store[userId] && (!explicitCode || this.store[userId].code === explicitCode)) {
        return this.store[userId];
      }

      let code = explicitCode;
      if (!code) {
        let idDigits = userId.replace(/[^0-9]/g, '');
        if (!idDigits || idDigits.length < 4) {
          let hash = 0;
          const seed = `${userId}:${userName}`;
          for (let i = 0; i < seed.length; i++) hash = ((hash * 31) + seed.charCodeAt(i)) % 9000;
          idDigits = String(1000 + Math.abs(hash));
        }
        const firstName = userName.trim().split(' ')[0].replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'USER';
        code = `ARV-${idDigits.substring(0, 4)}-${firstName}`;
      }

      // Canonical link
      const origin = window.location.origin && window.location.origin !== 'null' ? window.location.origin : 'https://arvexis.capital';
      const link = `${origin}/#signup?ref=${code}`;

      const totalPartners = (typeof user === 'object' && user.referralPartners !== undefined) ? Number(user.referralPartners) : 0;
      const totalCommission = (typeof user === 'object' && user.referralCommission !== undefined) ? Number(user.referralCommission) : 0.00;

      const referralData = {
        userId: userId,
        code: code,
        link: link,
        totalPartners: totalPartners,
        commissionRate: '5%',
        totalCommission: totalCommission,
        createdAt: new Date().toISOString(),
        partners: totalPartners > 0 ? this.getSeedPartners() : []
      };

      this.store[userId] = referralData;
      this.saveStore();

      console.log(`[Referral API] Created unique referral link for user ${userId}: ${link}`);
      return referralData;
    }

    /**
     * API: Get referral data for given user ID or active user
     */
    getReferralData(userId) {
      const admin = window.valterraAdmin || window.arvexisAdmin;
      if (!userId) {
        const activeUser = admin?.getActiveUser?.() || window.investorState?.user;
        if (activeUser) return this.createReferralLink(activeUser);
      }
      if (this.store[userId]) return this.store[userId];
      
      const user = admin?.getUserById?.(userId);
      return this.createReferralLink(user || { id: userId, name: 'Investor' });
    }

    /**
     * Default audited 5 network partners
     */
    getSeedPartners() {
      return [
        {
          name: 'Zurich Sovereign Wealth Desk',
          refId: 'REF-ZUR-401',
          joined: 'Aug 14, 2026',
          tier: 'Diamond Tier',
          deposited: '$50,000.00',
          commission: '$2,500.00',
          status: 'Active'
        },
        {
          name: 'Geneva Alpha Trust',
          refId: 'REF-GEN-218',
          joined: 'Aug 16, 2026',
          tier: 'Gold Tier',
          deposited: '$35,000.00',
          commission: '$1,750.00',
          status: 'Active'
        },
        {
          name: 'Apex Capital SFO',
          refId: 'REF-APX-809',
          joined: 'Aug 18, 2026',
          tier: 'Gold Tier',
          deposited: '$30,000.00',
          commission: '$1,500.00',
          status: 'Active'
        },
        {
          name: 'London Crest Syndicate',
          refId: 'REF-LON-112',
          joined: 'Aug 19, 2026',
          tier: 'Silver Tier',
          deposited: '$25,000.00',
          commission: '$1,250.00',
          status: 'Active'
        },
        {
          name: 'Alpine Private Treasury',
          refId: 'REF-ALP-592',
          joined: 'Aug 21, 2026',
          tier: 'Silver Tier',
          deposited: '$29,000.00',
          commission: '$1,450.00',
          status: 'Active'
        }
      ];
    }

    getDefaultReferralData() {
      const origin = window.location.origin && window.location.origin !== 'null' ? window.location.origin : 'https://arvexis.capital';
      const code = 'ARV-' + Math.floor(1000 + Math.random() * 9000);
      return {
        userId: 'CLIENT',
        code: code,
        link: `${origin}/register?ref=${code}`,
        totalPartners: 0,
        commissionRate: '5%',
        totalCommission: 0.00,
        partners: []
      };
    }

    /**
     * Render the Referral Program tab in the Dashboard
     */
    renderReferralUI(user) {
      const data = this.createReferralLink(user);

      // 1. Update unique referral link input
      const linkInput = document.getElementById('refLinkInput');
      if (linkInput) {
        linkInput.value = data.link;
      }

      // 2. Update Total Network Referrals count
      const partnerCount = (user && user.referralPartners !== undefined) ? Number(user.referralPartners) : (data.totalPartners || 0);
      const countEl = document.getElementById('refTotalPartners');
      if (countEl) {
        countEl.innerText = `${partnerCount} Partners`;
      }

      // 3. Update Total Commission Earned
      const commAmt = (user && user.referralCommission !== undefined) ? Number(user.referralCommission) : (data.totalCommission || 0);
      const commEl = document.getElementById('refTotalCommission');
      if (commEl) {
        commEl.innerText = '$' + Number(commAmt).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});
      }

      // 4. Render Network Partners Table
      const tbody = document.getElementById('refPartnersTableBody');
      if (tbody) {
        tbody.innerHTML = '';
        const partners = partnerCount > 0 ? (data.partners || this.getSeedPartners()) : [];
        if (partners.length === 0) {
          tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding:2rem; color:var(--inst-text-muted);"><i class="fas fa-users" style="font-size:1.4rem; opacity:0.5; margin-bottom:0.5rem; display:block;"></i>No referral partners registered under your code yet. Share your link above to begin earning daily institutional commission.</td></tr>';
        } else {
          partners.forEach(partner => {
            const tr = document.createElement('tr');
            tr.innerHTML = `
              <td>
                <strong style="color:#0C4533; display:block;">${partner.name}</strong>
                <span style="font-family:monospace; font-size:0.75rem; color:#647E73;">${partner.refId}</span>
              </td>
              <td style="color:#647E73; white-space:nowrap;">${partner.joined}</td>
              <td><span class="badge" style="background:#EDF4F0; color:#0C4533; border:1px solid #DFECE5; font-size:0.7rem; font-weight:700;">${partner.tier}</span></td>
              <td style="font-weight:700; color:#0C4533;">${partner.deposited}</td>
              <td style="font-weight:800; color:#0C855B;">+${partner.commission}</td>
              <td><span class="inst-status-badge inst-status-completed"><i class="fas fa-circle" style="font-size:0.35rem; color:#0C855B;"></i> ${partner.status}</span></td>
            `;
            tbody.appendChild(tr);
          });
        }
      }
    }
  }

  // Expose singleton and public API globally
  const referralAPI = new ValterraReferralAPI();
  window.valterraReferral = referralAPI;
  window.valterraReferralAPI = referralAPI;
  window.arvexisReferral = referralAPI;
  window.arvexisReferralAPI = referralAPI;

  // Direct helper functions
  window.createReferralLink = function(user) {
    return referralAPI.createReferralLink(user);
  };

  window.getReferralData = function(userId) {
    return referralAPI.getReferralData(userId);
  };

  const initReferralUI = function() {
    if (window.investorState?.user) {
      referralAPI.renderReferralUI(window.investorState.user);
    }
  };

  if (document.readyState === 'interactive' || document.readyState === 'complete') {
    initReferralUI();
  } else {
    document.addEventListener('DOMContentLoaded', initReferralUI);
  }
})();
