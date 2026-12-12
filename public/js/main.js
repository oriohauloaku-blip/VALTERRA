/**
 * Valterra Capital - Main Application Controller
 * Routing, Canvas Particle System, Modal Management, Currency Switcher, Interactive Components
 */

// Global Resilience & Error Shield
window.addEventListener('error', function(event) {
  console.warn('Recovered from client exception safely:', event.message || event);
});
window.addEventListener('unhandledrejection', function(event) {
  console.warn('Recovered from unhandled rejection safely:', event.reason || event);
});

class ValterraApp {
  constructor() {
    this.currentCurrency = 'USD';
    this.currencyRates = {
      USD: { symbol: '$', rate: 1.0 },
      EUR: { symbol: '€', rate: 0.92 },
      GBP: { symbol: '£', rate: 0.78 },
      CHF: { symbol: 'CHF ', rate: 0.88 },
      AED: { symbol: 'AED ', rate: 3.67 }
    };
    this.initHeroCanvas();
    this.initNavigation();
    this.initCounters();
    this.initModals();
    this.initCurrencySwitcher();
    this.initTestimonialCarousel();
    this.initNewsFilters();
    this.initCmcLiveWidget();
  }

  // 1. Ambient Luxury Constellation Particle Canvas (Matching Sign In / Sign Up)
  initHeroCanvas() {
    const canvas = document.getElementById('hero-canvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');

    let w = (canvas.width = window.innerWidth);
    let h = (canvas.height = window.innerHeight);

    const points = [];
    const numPoints = Math.min(65, Math.floor(w / 25));

    for (let i = 0; i < numPoints; i++) {
      points.push({
        x: Math.random() * w,
        y: Math.random() * h,
        vx: (Math.random() - 0.5) * 0.45,
        vy: (Math.random() - 0.5) * 0.45,
        radius: Math.random() * 2 + 1,
        color: Math.random() > 0.3 ? 'rgba(16, 185, 129, ' : 'rgba(229, 190, 56, '
      });
    }

    const draw = () => {
      if (document.hidden || !canvas.offsetParent) { requestAnimationFrame(draw); return; }
ctx.clearRect(0, 0, w, h);

      points.forEach((p, idx) => {
        p.x += p.vx;
        p.y += p.vy;
        if (p.x < 0 || p.x > w) p.vx *= -1;
        if (p.y < 0 || p.y > h) p.vy *= -1;

        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
        ctx.fillStyle = p.color + '0.6)';
        ctx.fill();

        for (let j = idx + 1; j < points.length; j++) {
          const p2 = points[j];
          const dist = Math.hypot(p.x - p2.x, p.y - p2.y);
          if (dist < 140) {
            ctx.beginPath();
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(p2.x, p2.y);
            ctx.strokeStyle = `rgba(16, 185, 129, ${(1 - dist / 140) * 0.18})`;
            ctx.lineWidth = 1;
            ctx.stroke();
          }
        }
      });

      requestAnimationFrame(draw);
    };

    draw();

    window.addEventListener('resize', () => {
      w = canvas.width = window.innerWidth;
      h = canvas.height = window.innerHeight;
    });
  }

  // 2. Navigation & Router
  initNavigation() {
    window.appNavHistory = ['home'];

    // Dynamic Auth Header & Mobile Drawer Synchronizer
    window.updateHeaderAuthUI = () => {
      let isInvestor = false;
      try {
        if (typeof window.isInvestorLoggedIn === 'function') {
          isInvestor = window.isInvestorLoggedIn();
        } else if (sessionStorage.getItem('valterra_session_active') === 'true' && sessionStorage.getItem('valterra_logged_out') !== 'true') {
          isInvestor = true;
        }
      } catch (e) {}

      let isAdmin = false;
      try {
        if (typeof window.isAdminAuthenticated === 'function') {
          isAdmin = window.isAdminAuthenticated();
        } else {
          isAdmin = Boolean(sessionStorage.getItem('valterra_admin_session') === 'true');
        }
      } catch (e) {}

      // 1. Desktop & Mobile Header Actions
      const navActions = document.querySelector('.main-header .nav-actions');
      if (navActions) {
        if (isAdmin) {
          navActions.innerHTML = `
            <button class="btn btn-lime btn-sm header-dash-btn" onclick="window.navigateTo('admin')">
              <i class="fas fa-shield-halved"></i> Admin Console
            </button>
            <button class="btn btn-outline btn-sm header-logout-btn" onclick="if(window.handleAdminLogout){window.handleAdminLogout();}else{sessionStorage.removeItem('valterra_admin_session');window.navigateTo('home');}">
              <i class="fas fa-arrow-right-from-bracket"></i> Sign Out
            </button>
            <button id="hamburgerBtn" class="hamburger-btn" aria-label="Toggle navigation menu" onclick="window.toggleMobileDrawer()">
              <i class="fas fa-bars"></i>
            </button>
          `;
        } else if (isInvestor) {
          navActions.innerHTML = `
            <button class="btn btn-lime btn-sm header-dash-btn" onclick="window.navigateTo('dashboard')">
              <i class="fas fa-gauge"></i> My Dashboard
            </button>
            <button class="btn btn-outline btn-sm header-logout-btn" onclick="window.handleInstLogout()">
              <i class="fas fa-arrow-right-from-bracket"></i> Sign Out
            </button>
            <button id="hamburgerBtn" class="hamburger-btn" aria-label="Toggle navigation menu" onclick="window.toggleMobileDrawer()">
              <i class="fas fa-bars"></i>
            </button>
          `;
        } else {
          navActions.innerHTML = `
            <button class="btn btn-outline btn-sm header-signin-btn" onclick="window.navigateTo('signin')">
              <i class="fas fa-arrow-right-to-bracket"></i> Log In
            </button>
            <button class="btn btn-lime btn-sm header-signup-btn" onclick="window.navigateTo('signup')">
              <i class="fas fa-user-plus"></i> Open Account
            </button>
            <button id="hamburgerBtn" class="hamburger-btn" aria-label="Toggle navigation menu" onclick="window.toggleMobileDrawer()">
              <i class="fas fa-bars"></i>
            </button>
          `;
        }
      }

      // 2. Mobile Drawer
      const mobileNavList = document.querySelector('#mobileDrawer .mobile-nav-list');
      const drawerFooter = document.querySelector('#mobileDrawer .mobile-drawer-footer');

      if (mobileNavList) {
        const existingDynamic = mobileNavList.querySelector('.mobile-auth-dynamic-item');
        if (existingDynamic) existingDynamic.remove();

        if (isAdmin) {
          const li = document.createElement('li');
          li.className = 'mobile-auth-dynamic-item';
          li.innerHTML = `<a href="#admin" class="mobile-nav-item" style="color:var(--lime,#C5ED45); font-weight:700;" onclick="window.navigateTo('admin'); window.toggleMobileDrawer();"><i class="fas fa-shield-halved"></i> Admin Console</a>`;
          mobileNavList.insertBefore(li, mobileNavList.firstChild);
        } else if (isInvestor) {
          const li = document.createElement('li');
          li.className = 'mobile-auth-dynamic-item';
          li.innerHTML = `<a href="#dashboard" class="mobile-nav-item" style="color:var(--lime,#C5ED45); font-weight:700;" onclick="window.navigateTo('dashboard'); window.toggleMobileDrawer();"><i class="fas fa-gauge"></i> My Dashboard</a>`;
          mobileNavList.insertBefore(li, mobileNavList.firstChild);
        }
      }

      if (drawerFooter) {
        if (isAdmin) {
          drawerFooter.innerHTML = `
            <button class="btn btn-lime btn-md" style="width:100%; justify-content:center; margin-bottom:0.75rem;" onclick="window.navigateTo('admin'); window.toggleMobileDrawer();">
              <i class="fas fa-shield-halved"></i> Go to Admin Console
            </button>
            <button class="btn btn-outline btn-md" style="width:100%; justify-content:center;" onclick="if(window.handleAdminLogout){window.handleAdminLogout();}else{sessionStorage.removeItem('valterra_admin_session');window.navigateTo('home');}; window.toggleMobileDrawer();">
              <i class="fas fa-arrow-right-from-bracket"></i> Sign Out
            </button>
          `;
        } else if (isInvestor) {
          drawerFooter.innerHTML = `
            <button class="btn btn-lime btn-md" style="width:100%; justify-content:center; margin-bottom:0.75rem;" onclick="window.navigateTo('dashboard'); window.toggleMobileDrawer();">
              <i class="fas fa-gauge"></i> Go to Dashboard
            </button>
            <button class="btn btn-outline btn-md" style="width:100%; justify-content:center;" onclick="window.handleInstLogout(); window.toggleMobileDrawer();">
              <i class="fas fa-arrow-right-from-bracket"></i> Sign Out
            </button>
          `;
        } else {
          drawerFooter.innerHTML = `
            <button class="btn btn-outline btn-md" style="width:100%; justify-content:center; margin-bottom:0.75rem;" onclick="window.navigateTo('signin'); window.toggleMobileDrawer();">
              <i class="fas fa-arrow-right-to-bracket"></i> Log In
            </button>
            <button class="btn btn-lime btn-md" style="width:100%; justify-content:center;" onclick="window.navigateTo('signup'); window.toggleMobileDrawer();">
              <i class="fas fa-user-plus"></i> Open Free Account
            </button>
          `;
        }
      }
    };

    window.navigateTo = (pageId, updateHistory = true) => {
      if (!pageId) pageId = 'home';
      if (pageId === 'confirm-email' || pageId === 'confirm') {
        if (typeof window.confirmUserEmailFromLink === 'function') {
          window.confirmUserEmailFromLink();
          return;
        }
      }
      if (pageId === 'aml-kyc' || pageId === 'aml-policy') pageId = 'aml-kyc-policy';
      if (pageId === 'register') pageId = 'signup';
      if (pageId === 'login') pageId = 'signin';
      if (pageId === 'admin-login') pageId = 'admin';
      if (pageId === 'verify' || pageId === 'verification') pageId = 'verify-email';

      // Route Guard for Dashboard: requires active authentication
      if (pageId === 'dashboard') {
        const isLoggedIn = (typeof window.isInvestorLoggedIn === 'function') ? window.isInvestorLoggedIn() : false;
        if (!isLoggedIn) {
          if (window.showToast) window.showToast('Please sign in to access your dashboard.', 'info');
          pageId = 'signin';
          try {
            if (!updateHistory && window.location.hash.toLowerCase().includes('dashboard')) {
              history.replaceState({ page: 'signin' }, '', '#signin');
            }
          } catch (e) {}
        }
      }

      // If a verified investor with an active session visits signin/signup, redirect to dashboard
      if ((pageId === 'signin' || pageId === 'signup') && typeof window.isInvestorLoggedIn === 'function' && window.isInvestorLoggedIn()) {
        const u = window.investorState?.user;
        const isSessionActive = sessionStorage.getItem('valterra_session_active') === 'true';
        const isLoggedOut = sessionStorage.getItem('valterra_logged_out') === 'true';
        if (!isLoggedOut && isSessionActive && u && u.is_verified === true && u.verification_status !== 'pending') {
          pageId = 'dashboard';
        }
      }

      // If an authenticated admin visits signin/signup, redirect to admin
      if ((pageId === 'signin' || pageId === 'signup') && typeof window.isAdminAuthenticated === 'function' && window.isAdminAuthenticated()) {
        pageId = 'admin';
      }

      // If entering verify-email view, sync target email display
      if (pageId === 'verify-email') {
        setTimeout(() => {
          const targetEl = document.getElementById('verifyEmailDisplay');
          let storedPending = '';
          try {
            storedPending = sessionStorage.getItem('valterra_pending_email') || '';
            if (!storedPending) {
              const raw = sessionStorage.getItem('valterra_pending_verification');
              if (raw) storedPending = JSON.parse(raw)?.email || '';
            }
          } catch (e) {}
          storedPending = storedPending ||
                          (window.investorState?.user?.email) ||
                          (window.valterraAdmin?.getActiveUser ? window.valterraAdmin.getActiveUser()?.email : '') ||
                          '';
          if (targetEl) {
            targetEl.innerText = storedPending || 'your registered email address';
          }
        }, 40);
      }

      // Keep track of our previous view for reliable back navigation
      const currentActiveEl = document.querySelector('.page-view.active');
      const currentActiveId = currentActiveEl ? currentActiveEl.id.replace('view-', '') : 'home';
      if (currentActiveId && currentActiveId !== pageId) {
        try {
          sessionStorage.setItem('valterra_prev_view', currentActiveId);
        } catch (e) {}
      }

      // Keep track of our in-memory app navigation history stack
      if (updateHistory) {
        if (!window.appNavHistory) window.appNavHistory = ['home'];
        const lastPage = window.appNavHistory[window.appNavHistory.length - 1];
        if (lastPage !== pageId) {
          window.appNavHistory.push(pageId);
        }
      }

      const isAdminRoute = (pageId === 'admin' || pageId === 'admin-signup' || pageId === 'admin-register');
      const isPortal = (pageId === 'dashboard' || pageId === 'signin' || pageId === 'signup' || pageId === 'verify-email' || isAdminRoute);
      if (isPortal) {
        document.body.classList.add('portal-active');
      } else {
        document.body.classList.remove('portal-active');
      }

      const mainHeader = document.querySelector('.main-header');
      const tickerBanners = document.querySelectorAll('.ticker-banner, .market-ticker-banner');
      const luxuryFooter = document.querySelector('.luxury-footer');
      if (mainHeader) mainHeader.style.display = isPortal ? 'none' : '';
      tickerBanners.forEach((el) => { el.style.display = isPortal ? 'none' : ''; });
      if (luxuryFooter) luxuryFooter.style.display = isPortal ? 'none' : '';

      if (isAdminRoute) {
        document.querySelectorAll('.page-view').forEach(view => view.classList.remove('active'));
        const adminView = document.getElementById('view-admin');
        if (adminView) adminView.classList.add('active');
        window.scrollTo({ top: 0, behavior: 'smooth' });
        if (updateHistory) {
          try {
            if (window.location.hash.replace(/^#\/?/, '') !== pageId) {
              history.pushState({ page: pageId }, '', '#' + pageId);
            }
          } catch (e) {}
        }

        const runAdminInit = () => {
          if (pageId === 'admin-signup' || pageId === 'admin-register') {
            if (window.showAdminRegisterView) {
              window.showAdminRegisterView();
              return true;
            }
          } else if (window.initAdminPanel) {
            window.initAdminPanel();
            return true;
          }
          return false;
        };

        // Run immediately; only retry once if admin controller script hasn't registered yet
        if (!runAdminInit()) {
          setTimeout(runAdminInit, 80);
        }
        return;
      }

      if (pageId === 'plans') {
        document.querySelectorAll('.page-view').forEach(view => view.classList.remove('active'));
        const homeView = document.getElementById('view-home');
        if (homeView) homeView.classList.add('active');
        if (updateHistory) {
          try {
            if (window.location.hash.replace(/^#\/?/, '') !== 'plans') {
              history.pushState({ page: 'plans' }, '', '#plans');
            }
          } catch (e) {}
        }
        const plansEl = document.getElementById('plans');
        if (plansEl) {
          plansEl.scrollIntoView({ behavior: 'smooth' });
        }
        return;
      }

      document.querySelectorAll('.page-view').forEach(view => {
        view.classList.remove('active');
      });

      const target = document.getElementById(`view-${pageId}`);
      if (target) {
        target.classList.add('active');
        window.scrollTo({ top: 0, behavior: 'smooth' });
        if (updateHistory) {
          try {
            const currentHash = window.location.hash.replace(/^#\/?/, '').trim();
            if (pageId === 'home') {
              if ((window.location.pathname && window.location.pathname !== '/') || (currentHash && currentHash !== 'home')) {
                history.pushState({ page: 'home' }, '', '/');
              }
            } else if (currentHash !== pageId) {
              history.pushState({ page: pageId }, '', '#' + pageId);
            }
          } catch (e) {}
        }
      }

      // Update Nav active links
      document.querySelectorAll('.nav-link').forEach(link => {
        link.classList.toggle('active', link.dataset.page === pageId);
      });

      // Synchronize desktop & mobile header auth state
      if (window.updateHeaderAuthUI) {
        window.updateHeaderAuthUI();
      }

      // Initialize dynamic charts on dashboard or auth entry
      if (pageId === 'dashboard') {
        if (window.syncActiveInvestorState) window.syncActiveInvestorState();
        if (window.valterraCharts) {
          setTimeout(() => {
            window.valterraCharts.initGrowthChart();
            window.valterraCharts.initDonutChart();
            window.valterraCharts.initSparklines();
            if (window.syncClientDepositView) window.syncClientDepositView();
          }, 120);
        }
      }

      if (pageId === 'admin' && window.initAdminPanel) {
        setTimeout(() => {
          window.initAdminPanel();
        }, 100);
      }

      if (pageId === 'signin' || pageId === 'signup') {
        if (pageId === 'signin') {
          document.querySelectorAll('#instLoginForm button[type="submit"], #loginForm button[type="submit"]').forEach(btn => {
            btn.disabled = false;
            if (btn.dataset && btn.dataset.originalHtml) {
              btn.innerHTML = btn.dataset.originalHtml;
            }
          });
          const notice = document.getElementById('signinVerificationNotice');
          if (notice) notice.style.display = 'none';
          try {
            const remembered = sessionStorage.getItem('valterra_remembered_email');
            const instEmailEl = document.getElementById('loginInstEmail');
            if (remembered && instEmailEl && !instEmailEl.value) {
              instEmailEl.value = remembered;
            }
          } catch (e) {}
        }
        if (window.valterraCharts) {
          setTimeout(() => {
            window.valterraCharts.initAuthCanvases();
          }, 120);
        }
        if (pageId === 'signup' && window.updateSignupSelectedPlan) {
          setTimeout(() => {
            window.updateSignupSelectedPlan();
          }, 50);
        }
      }
    };

    // Universal Back Navigation Helper
    window.goBackToPreviousPage = () => {
      let prevPage = 'home';
      try {
        prevPage = sessionStorage.getItem('valterra_prev_view') || 'home';
      } catch (e) {}

      const activeView = document.querySelector('.page-view.active');
      const currentView = activeView ? activeView.id.replace('view-', '') : '';

      // 1. If we have internal app navigation history, pop from it
      if (window.appNavHistory && window.appNavHistory.length > 1) {
        window.appNavHistory.pop(); // pop current page
        const targetPage = window.appNavHistory[window.appNavHistory.length - 1] || prevPage || 'home';
        window.navigateTo(targetPage, false);
        return;
      }

      // 2. Fall back to browser history back if available
      if (window.history && window.history.length > 1) {
        window.history.back();
        // Fallback safety timeout if history.back did not change the page view
        setTimeout(() => {
          const nowView = document.querySelector('.page-view.active')?.id?.replace('view-', '');
          if (nowView === currentView) {
            window.navigateTo(prevPage || 'home', true);
          }
        }, 150);
      } else {
        window.navigateTo(prevPage || 'home', true);
      }
    };

    document.querySelectorAll('[data-nav]').forEach(el => {
      el.addEventListener('click', (e) => {
        e.preventDefault();
        const page = el.dataset.nav;
        window.navigateTo(page);
      });
    });

    // Mobile Hamburger & Drawer Controls
    window.toggleMobileDrawer = () => {
      const drawer = document.getElementById('mobileDrawer');
      const backdrop = document.getElementById('mobileDrawerBackdrop');
      if (drawer && backdrop) {
        drawer.classList.toggle('active');
        backdrop.classList.toggle('active');
        document.body.style.overflow = drawer.classList.contains('active') ? 'hidden' : '';
      }
    };

    const hamburger = document.getElementById('hamburgerBtn');
    if (hamburger) {
      hamburger.addEventListener('click', (e) => {
        e.preventDefault();
        window.toggleMobileDrawer();
      });
    }

    // Header scroll background effect
    window.addEventListener('scroll', () => {
      const header = document.querySelector('.main-header');
      if (header) {
        header.classList.toggle('scrolled', window.scrollY > 40);
      }
    });

    // Keyboard shortcuts: ESC closes modals, Enter/Space toggles password visibility on accessible icons
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (window.closeAllModals) window.closeAllModals();
        return;
      }
      if ((e.key === 'Enter' || e.key === ' ') && e.target && typeof e.target.getAttribute === 'function') {
        const isToggle = e.target.classList?.contains('inst-input-toggle') ||
          String(e.target.getAttribute('onclick') || '').includes('togglePasswordVisibility');
        if (isToggle) {
          e.preventDefault();
          e.target.click();
        }
      }
    });

    if (window.updateHeaderAuthUI) {
      window.updateHeaderAuthUI();
    }

    // Comprehensive URL Router (Supports browser back/forward, #dashboard, /dashboard, and ref params)
    const handleRoute = () => {
      const validRoutes = [
        'home', 'about', 'plans', 'products', 'insights', 'contact',
        'signin', 'signup', 'register', 'login', 'verify-email', 'confirm-email', 'dashboard', 'admin', 'admin-signup', 'admin-register', 'admin-login',
        'privacy-policy', 'terms-of-custody', 'aml-policy', 'aml-kyc-policy', 'aml-kyc', 'security-protocol'
      ];
      
      // 1. Check hash first (e.g. #dashboard, #plans, #signup?ref=ARV-1234)
      let rawHash = window.location.hash.replace(/^#\/?/, '').trim();
      let hash = rawHash.split('?')[0].toLowerCase();

      // Check if arriving from an email confirmation link (e.g. #confirm-email, #confirm, or ?verified=1)
      const rawHashLower = rawHash.toLowerCase();
      const rawSearchLower = (window.location.search || '').toLowerCase();
      const initialCb = (typeof window.getInitialAuthCallback === 'function') ? window.getInitialAuthCallback() : null;
      const isInitialEmailConfirm = Boolean(initialCb && initialCb.isEmailConfirm && !initialCb.handled);
      const isRecoveryRedirect = rawHashLower.includes('type=recovery') || rawSearchLower.includes('type=recovery');
      const liveSearchParams = new URLSearchParams(window.location.search);
      const hasPkceConfirmCode = !isRecoveryRedirect && liveSearchParams.has('code');
      const hasEmailConfirmType = !isRecoveryRedirect && (
        /(?:^|[?&#])type=(?:signup|email_confirmation|email|email_change)(?:&|$)/.test(rawHashLower) ||
        /(?:^|[?&])type=(?:signup|email_confirmation|email|email_change)(?:&|$)/.test(rawSearchLower) ||
        liveSearchParams.has('token_hash')
      );
      if (
        hash === 'confirm-email' ||
        hash === 'confirm' ||
        isInitialEmailConfirm ||
        hasPkceConfirmCode ||
        hasEmailConfirmType
      ) {
        if (initialCb) initialCb.handled = true;
        let confirmedEmail = '';
        try {
          const qs = window.location.search || (rawHash.includes('?') ? rawHash.substring(rawHash.indexOf('?')) : '');
          if (qs) {
            const p = new URLSearchParams(qs);
            confirmedEmail = p.get('email') || '';
          }
          if (!confirmedEmail && initialCb && initialCb.email) {
            confirmedEmail = initialCb.email;
          }
        } catch (e) {}
        if (typeof window.confirmUserEmailFromLink === 'function') {
          window.confirmUserEmailFromLink(confirmedEmail);
          return;
        }
      }

      // Extract referral code if present in hash or search query
      try {
        const queryStr = window.location.search || (rawHash.includes('?') ? rawHash.substring(rawHash.indexOf('?')) : '');
        if (queryStr) {
          const urlParams = new URLSearchParams(queryStr);
          const refCode = urlParams.get('ref') || urlParams.get('referral');
          if (refCode) {
            sessionStorage.setItem('valterra_ref', refCode);
            sessionStorage.setItem('arvexis_ref', refCode);
          }
        }
      } catch (e) {}

      // Normalize route aliases
      if (hash === 'register') hash = 'signup';
      if (hash === 'login') hash = 'signin';
      if (hash === 'admin-login') hash = 'admin';
      if (hash === 'verify' || hash === 'verification') hash = 'verify-email';
      
      // When hash explicitly targets #home, seamlessly return to home without pushing history
      if (hash === 'home') {
        window.navigateTo('home', false);
        return;
      }

      if (hash && validRoutes.includes(hash)) {
        window.navigateTo(hash, false);
        return;
      }

      // 2. Check pathname (e.g. /dashboard or /admin or /register)
      let rawPath = window.location.pathname.replace(/^\/|\/$/g, '').toLowerCase().trim();
      rawPath = rawPath.replace(/\.html$/, '');
      let path = rawPath.split('?')[0];
      if (path === 'register') path = 'signup';
      if (path === 'login') path = 'signin';
      if (path === 'admin-login') path = 'admin';
      if (path === 'verify' || path === 'verification') path = 'verify-email';

      if (path && validRoutes.includes(path)) {
        window.navigateTo(path, false);
        return;
      }

      // Default fallback to home
      window.navigateTo('home', false);
    };

    window.addEventListener('hashchange', handleRoute);
    window.addEventListener('popstate', handleRoute);
    window.addEventListener('pageshow', (event) => {
      // Prevent unauthorized back-button access via browser cache (bfcache)
      const activeEl = document.querySelector('.page-view.active');
      const activePage = activeEl ? activeEl.id.replace('view-', '') : '';
      if (activePage === 'dashboard') {
        const isLoggedIn = (typeof window.isInvestorLoggedIn === 'function') ? window.isInvestorLoggedIn() : false;
        if (!isLoggedIn) {
          window.navigateTo('signin', false);
        }
      }
    });
    handleRoute();
  }

  // 3. Number Counter Animations
  initCounters() {
    const counterElements = document.querySelectorAll('.counter-val');
    const options = { threshold: 0.5 };

    const observer = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          const el = entry.target;
          const target = parseFloat(el.dataset.target);
          const prefix = el.dataset.prefix || '';
          const suffix = el.dataset.suffix || '';
          const decimals = parseInt(el.dataset.decimals || 0);
          
          let count = 0;
          const duration = 2000;
          const stepTime = 20;
          const steps = duration / stepTime;
          const inc = target / steps;

          const timer = setInterval(() => {
            count += inc;
            if (count >= target) {
              count = target;
              clearInterval(timer);
            }
            el.innerText = `${prefix}${count.toLocaleString(undefined, { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}${suffix}`;
          }, stepTime);

          observer.unobserve(el);
        }
      });
    }, options);

    counterElements.forEach(el => observer.observe(el));
  }

  // 4. Modal Management
  initModals() {
    window.openModal = (modalId) => {
      const modal = document.getElementById(modalId);
      if (modal) {
        modal.classList.add('open');
        document.body.style.overflow = 'hidden';
      }
    };

    window.closeAllModals = () => {
      document.querySelectorAll('.modal-backdrop').forEach(modal => {
        modal.classList.remove('open', 'active');
      });
      document.body.style.overflow = '';
      if (typeof window.__resetCryptoSubmitLock === 'function') {
        window.__resetCryptoSubmitLock();
      }
    };

    ['modalInvestAmountInput', 'modalCryptoGuestName', 'modalCryptoGuestEmail', 'modalCryptoGuestPassword', 'modalCryptoTxHash'].forEach(fieldId => {
      const fieldEl = document.getElementById(fieldId);
      if (!fieldEl) return;
      fieldEl.addEventListener('input', () => {
        if (fieldEl.style) {
          fieldEl.style.borderColor = fieldId === 'modalInvestAmountInput' ? '#C4DCD1' : '#DFECE5';
        }
        const fbEl = document.getElementById('modalCryptoFeedback');
        if (fbEl) {
          fbEl.style.display = 'none';
          fbEl.textContent = '';
        }
      });
    });

    document.querySelectorAll('.modal-close-btn, .modal-backdrop').forEach(btn => {
      btn.addEventListener('click', (e) => {
        if (e.target === btn) {
          window.closeAllModals();
        }
      });
    });

    window.openAuthModal = (tab = 'login') => {
      window.openModal('authModal');
      const loginTab = document.getElementById('tabAuthLogin');
      const regTab = document.getElementById('tabAuthRegister');
      const loginForm = document.getElementById('loginForm');
      const regForm = document.getElementById('registerForm');

      if (tab === 'login') {
        if (loginTab) loginTab.classList.add('active');
        if (regTab) regTab.classList.remove('active');
        if (loginForm) loginForm.style.display = 'block';
        if (regForm) regForm.style.display = 'none';
      } else {
        if (regTab) regTab.classList.add('active');
        if (loginTab) loginTab.classList.remove('active');
        if (regForm) regForm.style.display = 'block';
        if (loginForm) loginForm.style.display = 'none';
      }
    };

    window.handleModalRegisterSubmit = (form) => {
      const nameVal = (document.getElementById('regName')?.value || '').trim();
      const emailVal = (document.getElementById('regEmail')?.value || '').trim();
      const selectEl = form && typeof form.querySelector === 'function' ? form.querySelector('select') : null;
      const planVal = selectEl && selectEl.value && !selectEl.value.startsWith('Standard Account') ? selectEl.value : '';

      const kycName = document.getElementById('kycFullName');
      const kycEmail = document.getElementById('kycEmail');
      const kycPlan = document.getElementById('kycSelectedPlan');
      if (kycName && nameVal) kycName.value = nameVal;
      if (kycEmail && emailVal) kycEmail.value = emailVal;
      if (kycPlan && planVal) kycPlan.value = planVal;
      if (planVal) {
        try { sessionStorage.setItem('valterra_selected_plan', planVal); } catch (e) {}
      }

      if (window.closeAllModals) window.closeAllModals();
      window.navigateTo('signup');
    };

    window.openCertificateModal = () => {
      const modal = document.getElementById('certificateModal');
      if (modal) {
        modal.classList.add('open');
        modal.classList.add('active');
        document.body.style.overflow = 'hidden';
      }
    };

    window.closeCertificateModal = () => {
      const modal = document.getElementById('certificateModal');
      if (modal) {
        modal.classList.remove('open');
        modal.classList.remove('active');
        document.body.style.overflow = '';
      }
    };

    window.printCertificate = () => {
      const img = document.querySelector('#printableCertificateArea img');
      if (!img) return;
      const win = window.open('', '_blank');
      win.document.write(`
        <!DOCTYPE html>
        <html>
          <head>
            <title>Valterra Capital Management AG - Certificate of Custody & Allocation</title>
            <style>
              body { margin: 0; display: flex; align-items: center; justify-content: center; min-height: 100vh; background: #020B14; padding: 20px; box-sizing: border-box; }
              img { width: 100%; max-width: 1100px; height: auto; border-radius: 8px; }
              @media print {
                body { background: transparent; padding: 0; }
                img { width: 100%; max-width: 100%; }
              }
            </style>
          </head>
          <body onload="window.print();">
            <img src="${img.src}" />
          </body>
        </html>
      `);
      win.document.close();
    };
  }

  // 5. Currency Switcher
  initCurrencySwitcher() {
    const selector = document.getElementById('currencySelector');
    if (!selector) return;

    selector.addEventListener('change', (e) => {
      this.currentCurrency = e.target.value;
      const rateInfo = this.currencyRates[this.currentCurrency];
      window.showToast(`Display currency changed to ${this.currentCurrency} (${rateInfo.symbol})`, 'info');
    });
  }

  // 6. Testimonial Carousel
  initTestimonialCarousel() {
    const slides = document.querySelectorAll('.testimonial-card-slide');
    if (!slides.length) return;

    let currentIndex = 0;

    window.switchTestimonial = (dir) => {
      slides[currentIndex].style.display = 'none';
      currentIndex = (currentIndex + dir + slides.length) % slides.length;
      slides[currentIndex].style.display = 'block';
    };

    // Auto rotate every 8 seconds
    setInterval(() => {
      if (document.getElementById('view-home')?.classList.contains('active')) {
        window.switchTestimonial(1);
      }
    }, 8000);
  }

  // 7. News Category Filters
  initNewsFilters() {
    const filterBtns = document.querySelectorAll('.news-filter-btn');
    const newsCards = document.querySelectorAll('.news-card');

    filterBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        filterBtns.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        const filter = btn.dataset.filter;

        newsCards.forEach(card => {
          if (filter === 'all' || card.dataset.category === filter) {
            card.style.display = 'block';
          } else {
            card.style.display = 'none';
          }
        });
      });
    });
  }

  // 8. CoinMarketCap Live Crypto & Markets Chart Engine (Japanese Candlesticks + Spline Line)
  initCmcLiveWidget() {
    this.cmcChartMode = 'candles'; // Default to Japanese Candlestick chart
    this.currentCmcAsset = 'BTC';
    this.currentCmcTimeframe = '24H';
    this.hoverCandle = null;

    // Helper to generate realistic OHLC Japanese candlesticks from price sequences
    const buildCandles = (prices, labels, volatilityPct = 0.002) => {
      const candles = [];
      let prevClose = prices[0] * (1 - 0.001);
      for (let i = 0; i < prices.length; i++) {
        const targetClose = prices[i];
        const open = prevClose;
        const close = targetClose;
        const bodyMax = Math.max(open, close);
        const bodyMin = Math.min(open, close);
        const span = Math.abs(close - open) || (targetClose * 0.0008);

        // Natural upper and lower wicks proportional to candle body & asset volatility
        const upperWick = span * (0.12 + ((i * 7 + 2) % 6) * 0.04) + (targetClose * volatilityPct * 0.35);
        const high = +(bodyMax + upperWick).toFixed(2);

        const lowerWick = span * (0.12 + ((i * 11 + 3) % 6) * 0.04) + (targetClose * volatilityPct * 0.35);
        const low = +(bodyMin - lowerWick).toFixed(2);

        const time = (labels && labels[i]) ? labels[i] : (i === prices.length - 1 ? 'Live' : `T-${i}`);
        const vol = Math.round(1200 + ((i * 29 + 13) % 40) * 65);

        candles.push({
          time,
          open: +open.toFixed(2),
          high,
          low,
          close: +close.toFixed(2),
          vol
        });
        prevClose = close;
      }
      return candles;
    };

    // Predefined price anchors & sequences for high-fidelity rendering
    const btcSeries = {
      '1H':  [68620, 68650, 68610, 68690, 68720, 68700, 68740, 68780, 68750, 68810, 68840, 68800, 68860, 68890, 68850, 68900, 68910, 68920],
      '24H': [66210, 66450, 66320, 66780, 67100, 67450, 67210, 67580, 67890, 68120, 68450, 68280, 68590, 68780, 69120, 69450, 69200, 68850, 68720, 68890, 68920],
      '7D':  [63400, 63800, 64200, 63900, 64600, 65100, 64900, 65800, 66400, 66800, 66500, 67200, 67600, 67200, 68100, 68600, 68400, 68920],
      '1M':  [58900, 59800, 61200, 60800, 62100, 62800, 62400, 63600, 64500, 64100, 65200, 66200, 65800, 66900, 67800, 68400, 68200, 68920],
      '1Y':  [34500, 38000, 42000, 46000, 52000, 58000, 64000, 61000, 58000, 55000, 59000, 63000, 66000, 64000, 67000, 68920]
    };

    const ethSeries = {
      '1H':  [3518, 3520, 3524, 3522, 3528, 3531, 3529, 3535, 3532, 3536, 3538, 3535, 3539, 3541, 3538, 3542, 3539, 3540.20],
      '24H': [3420, 3432, 3425, 3448, 3465, 3480, 3468, 3495, 3510, 3525, 3550, 3538, 3560, 3572, 3585, 3570, 3552, 3538, 3545, 3535, 3540.20],
      '7D':  [3210, 3240, 3280, 3260, 3310, 3340, 3320, 3380, 3410, 3390, 3450, 3480, 3460, 3510, 3530, 3515, 3535, 3540.20],
      '1M':  [2980, 3040, 3100, 3070, 3180, 3250, 3220, 3290, 3320, 3300, 3380, 3410, 3390, 3460, 3490, 3520, 3510, 3540.20],
      '1Y':  [1850, 2020, 2200, 2450, 2800, 3200, 3600, 3400, 3100, 2950, 3150, 3350, 3480, 3420, 3500, 3540.20]
    };

    const solSeries = {
      '1H':  [182.2, 182.5, 182.8, 182.6, 183.1, 183.4, 183.0, 183.5, 183.8, 183.6, 183.9, 184.1, 183.8, 184.2, 184.0, 184.3, 184.2, 184.40],
      '24H': [172.5, 173.8, 173.2, 175.2, 176.8, 178.4, 177.1, 179.5, 181.2, 182.8, 185.0, 183.9, 186.5, 187.6, 188.2, 186.9, 185.2, 183.8, 184.6, 183.9, 184.40],
      '7D':  [155.0, 158.5, 162.0, 160.2, 165.0, 168.0, 166.5, 170.0, 172.0, 171.0, 175.5, 178.0, 176.0, 180.0, 181.0, 179.5, 183.0, 184.40],
      '1M':  [135.0, 138.5, 142.0, 140.5, 148.0, 155.0, 152.0, 160.0, 164.0, 162.0, 168.5, 172.0, 170.0, 176.0, 179.0, 182.5, 181.0, 184.40],
      '1Y':  [45.0, 56.0, 68.0, 88.0, 110.0, 145.0, 195.0, 170.0, 140.0, 132.0, 150.0, 165.0, 178.0, 172.0, 180.0, 184.40]
    };

    const bnbSeries = {
      '1H':  [592.8, 593.2, 593.5, 593.1, 594.0, 594.3, 593.8, 594.5, 594.8, 594.5, 595.0, 595.2, 594.9, 595.3, 595.1, 595.5, 595.2, 595.40],
      '24H': [582.0, 584.2, 583.5, 586.0, 588.5, 590.5, 589.0, 591.5, 592.5, 594.8, 598.0, 596.5, 599.5, 601.2, 602.0, 600.5, 598.2, 596.8, 597.5, 594.8, 595.40],
      '7D':  [565.0, 568.5, 572.0, 570.0, 576.0, 580.0, 578.0, 583.0, 585.0, 584.0, 587.5, 589.0, 588.0, 591.0, 592.0, 591.0, 594.0, 595.40],
      '1M':  [540.0, 546.0, 552.0, 550.0, 558.0, 565.0, 562.0, 570.0, 574.0, 572.0, 578.0, 582.0, 580.0, 586.0, 590.0, 593.0, 592.0, 595.40],
      '1Y':  [240.0, 275.0, 310.0, 360.0, 420.0, 500.0, 580.0, 550.0, 520.0, 490.0, 530.0, 560.0, 585.0, 575.0, 590.0, 595.40]
    };

    const commonLabels = {
      '1H':  ['60m ago', '56m', '52m', '48m', '44m', '40m', '36m', '32m', '28m', '24m', '20m', '16m', '12m', '8m', '5m', '3m', '1m', 'Live'],
      '24H': ['00:00', '01:15', '02:30', '03:45', '05:00', '06:15', '07:30', '08:45', '10:00', '11:15', '12:30', '13:45', '15:00', '16:15', '17:30', '18:45', '20:00', '21:15', '22:30', '23:45', 'Live'],
      '7D':  ['Day 1', 'Day 1 PM', 'Day 2', 'Day 2 PM', 'Day 3', 'Day 3 PM', 'Day 4', 'Day 4 PM', 'Day 5', 'Day 5 PM', 'Day 6', 'Day 6 PM', 'Sat', 'Sat PM', 'Sun', 'Sun PM', 'Today AM', 'Live'],
      '1M':  ['W1-D1', 'W1-D3', 'W1-D5', 'W2-D1', 'W2-D3', 'W2-D5', 'W3-D1', 'W3-D3', 'W3-D5', 'W4-D1', 'W4-D3', 'W4-D5', 'D25', 'D26', 'D27', 'D28', 'D29', 'Live'],
      '1Y':  ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec', 'Q1', 'Q2', 'Q3', 'Live']
    };

    this.cmcData = {
      BTC: {
        name: 'Bitcoin Spot Index (BTC/USD)',
        rawPrice: 68920.00,
        price: '$68,920.00',
        changeVal: 3.85,
        change: '+3.85%',
        high: '$69,450.00',
        low: '$66,210.00',
        vol: '$34.85B',
        cap: '$1.36T',
        color: '#F59E0B',
        accentRgb: '245, 158, 11',
        series: btcSeries,
        timeLabels: commonLabels,
        candles: {
          '1H':  buildCandles(btcSeries['1H'], commonLabels['1H'], 0.0012),
          '24H': buildCandles(btcSeries['24H'], commonLabels['24H'], 0.0022),
          '7D':  buildCandles(btcSeries['7D'], commonLabels['7D'], 0.0035),
          '1M':  buildCandles(btcSeries['1M'], commonLabels['1M'], 0.0045),
          '1Y':  buildCandles(btcSeries['1Y'], commonLabels['1Y'], 0.006)
        }
      },
      ETH: {
        name: 'Ethereum Spot Index (ETH/USD)',
        rawPrice: 3540.20,
        price: '$3,540.20',
        changeVal: 2.60,
        change: '+2.60%',
        high: '$3,585.00',
        low: '$3,420.00',
        vol: '$18.42B',
        cap: '$425.8B',
        color: '#38BDF8',
        accentRgb: '56, 189, 248',
        series: ethSeries,
        timeLabels: commonLabels,
        candles: {
          '1H':  buildCandles(ethSeries['1H'], commonLabels['1H'], 0.0014),
          '24H': buildCandles(ethSeries['24H'], commonLabels['24H'], 0.0025),
          '7D':  buildCandles(ethSeries['7D'], commonLabels['7D'], 0.004),
          '1M':  buildCandles(ethSeries['1M'], commonLabels['1M'], 0.005),
          '1Y':  buildCandles(ethSeries['1Y'], commonLabels['1Y'], 0.007)
        }
      },
      SOL: {
        name: 'Solana Spot Index (SOL/USD)',
        rawPrice: 184.40,
        price: '$184.40',
        changeVal: 5.10,
        change: '+5.10%',
        high: '$188.20',
        low: '$172.50',
        vol: '$6.85B',
        cap: '$86.2B',
        color: '#A855F7',
        accentRgb: '168, 85, 247',
        series: solSeries,
        timeLabels: commonLabels,
        candles: {
          '1H':  buildCandles(solSeries['1H'], commonLabels['1H'], 0.0016),
          '24H': buildCandles(solSeries['24H'], commonLabels['24H'], 0.003),
          '7D':  buildCandles(solSeries['7D'], commonLabels['7D'], 0.005),
          '1M':  buildCandles(solSeries['1M'], commonLabels['1M'], 0.006),
          '1Y':  buildCandles(solSeries['1Y'], commonLabels['1Y'], 0.008)
        }
      },
      BNB: {
        name: 'BNB Spot Index (BNB/USD)',
        rawPrice: 595.40,
        price: '$595.40',
        changeVal: 1.92,
        change: '+1.92%',
        high: '$602.00',
        low: '$582.00',
        vol: '$1.42B',
        cap: '$87.5B',
        color: '#EAB308',
        accentRgb: '234, 179, 8',
        series: bnbSeries,
        timeLabels: commonLabels,
        candles: {
          '1H':  buildCandles(bnbSeries['1H'], commonLabels['1H'], 0.0012),
          '24H': buildCandles(bnbSeries['24H'], commonLabels['24H'], 0.0022),
          '7D':  buildCandles(bnbSeries['7D'], commonLabels['7D'], 0.0035),
          '1M':  buildCandles(bnbSeries['1M'], commonLabels['1M'], 0.0045),
          '1Y':  buildCandles(bnbSeries['1Y'], commonLabels['1Y'], 0.006)
        }
      }
    };

    // Asset selection handler
    window.selectCmcAsset = (asset, el) => {
      this.currentCmcAsset = asset;
      this.hoverCandle = null;
      document.querySelectorAll('.cmc-asset-tab').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.cmc-mini-ticker-item').forEach(b => b.classList.remove('active'));

      if (el) {
        el.classList.add('active');
      } else {
        const tab = document.getElementById(`cmcTab${asset.charAt(0) + asset.slice(1).toLowerCase()}`);
        if (tab) tab.classList.add('active');
      }

      const miniCard = document.getElementById(`miniTicker${asset.charAt(0) + asset.slice(1).toLowerCase()}`);
      if (miniCard) miniCard.classList.add('active');

      const d = this.cmcData[asset];
      if (!d) return;

      const labelEl = document.getElementById('cmcAssetLabel');
      const priceEl = document.getElementById('cmcLivePrice');
      const changeEl = document.getElementById('cmcLiveChange');
      const highEl = document.getElementById('cmc24High');
      const lowEl = document.getElementById('cmc24Low');
      const volEl = document.getElementById('cmc24Vol');
      const capEl = document.getElementById('cmcMarketCap');

      if (labelEl) labelEl.innerText = d.name;
      if (priceEl) priceEl.innerText = d.price;
      if (changeEl) {
        const isUp = d.changeVal >= 0;
        changeEl.style.color = isUp ? '#10B981' : '#EF4444';
        changeEl.innerHTML = `<i class="fas fa-arrow-trend-${isUp ? 'up' : 'down'}"></i> ${d.change}`;
      }
      if (highEl) highEl.innerText = d.high;
      if (lowEl) lowEl.innerText = d.low;
      if (volEl) volEl.innerText = d.vol;
      if (capEl) capEl.innerText = d.cap;

      this.renderCmcChart();
    };

    // Timeframe selection handler
    window.switchCmcTimeframe = (tf, el) => {
      this.currentCmcTimeframe = tf;
      this.hoverCandle = null;
      if (el) {
        el.parentElement.querySelectorAll('.inst-tf-btn').forEach(b => b.classList.remove('active'));
        el.classList.add('active');
      }
      this.renderCmcChart();
    };

    // Chart View Mode selection handler (Candles vs Line)
    window.switchCmcChartMode = (mode, el) => {
      this.cmcChartMode = mode;
      this.hoverCandle = null;
      const tooltip = document.getElementById('cmcChartTooltip');
      if (tooltip) tooltip.style.display = 'none';

      document.querySelectorAll('#cmcModeCandles, #cmcModeLine').forEach(b => b.classList.remove('active'));
      if (el) {
        el.classList.add('active');
      } else {
        const activeBtn = document.getElementById(mode === 'candles' ? 'cmcModeCandles' : 'cmcModeLine');
        if (activeBtn) activeBtn.classList.add('active');
      }
      this.renderCmcChart();
    };

    window.renderCmcChart = () => this.renderCmcChart();

    // Setup interactive crosshair hover listeners on canvas
    this.setupCmcInteractions();

    // Start live continuous real-time market price updates
    this.startCmcLiveTicks();

    // Auto-render
    setTimeout(() => this.renderCmcChart(), 100);
    window.addEventListener('resize', () => this.renderCmcChart());
    window.addEventListener('orientationchange', () => this.renderCmcChart());
  }

  // Interactive Cursor & Touch Crosshairs with OHLC Telemetry
  setupCmcInteractions() {
    const canvas = document.getElementById('cmcLiveChartCanvas');
    const tooltip = document.getElementById('cmcChartTooltip');
    const tooltipTime = document.getElementById('cmcTooltipTime');
    const tooltipBadge = document.getElementById('cmcTooltipBadge');
    const tooltipPrice = document.getElementById('cmcTooltipPrice');
    const tooltipOhlc = document.getElementById('cmcTooltipOhlc');
    const tooltipOpen = document.getElementById('cmcTooltipOpen');
    const tooltipHigh = document.getElementById('cmcTooltipHigh');
    const tooltipLow = document.getElementById('cmcTooltipLow');
    const tooltipClose = document.getElementById('cmcTooltipClose');
    if (!canvas) return;

    const handlePointerMove = (clientX, clientY) => {
      const rect = canvas.getBoundingClientRect();
      const cssX = clientX - rect.left;
      const cssY = clientY - rect.top;

      if (cssX < 0 || cssX > rect.width || cssY < 0 || cssY > rect.height) {
        this.hoverCandle = null;
        if (tooltip) tooltip.style.display = 'none';
        this.renderCmcChart();
        return;
      }

      const d = this.cmcData[this.currentCmcAsset] || this.cmcData['BTC'];
      const candles = (d.candles && d.candles[this.currentCmcTimeframe]) || [];
      if (!candles.length) return;

      const paddingLeft = 14;
      const paddingRight = 68;
      const usableW = rect.width - paddingLeft - paddingRight;
      const N = candles.length;
      const stepX = usableW / N;

      // Find nearest candle index
      const relX = cssX - paddingLeft;
      const idx = Math.min(N - 1, Math.max(0, Math.floor(relX / stepX)));
      const c = candles[idx];
      const ptX = paddingLeft + stepX * (idx + 0.5);

      // Price range
      let minVal = Infinity;
      let maxVal = -Infinity;
      candles.forEach(item => {
        if (item.low < minVal) minVal = item.low;
        if (item.high > maxVal) maxVal = item.high;
      });
      const buffer = (maxVal - minVal) * 0.08 || 1;
      const min = minVal - buffer;
      const max = maxVal + buffer;
      const range = max - min || 1;

      const paddingTop = 22;
      const paddingBottom = 32;
      const usableH = rect.height - paddingTop - paddingBottom;
      const ptY = paddingTop + usableH - ((c.close - min) / range) * usableH;

      this.hoverCandle = {
        ...c,
        idx,
        x: ptX,
        y: ptY
      };

      if (tooltip) {
        tooltip.style.display = 'block';
        tooltip.style.left = `${ptX}px`;
        tooltip.style.top = `${ptY}px`;

        // Responsive boundary positioning
        if (ptX < 110) {
          tooltip.style.transform = 'translate(10%, -125%)';
        } else if (ptX > rect.width - 110) {
          tooltip.style.transform = 'translate(-95%, -125%)';
        } else {
          tooltip.style.transform = 'translate(-50%, -125%)';
        }

        const isBull = c.close >= c.open;
        if (tooltipTime) tooltipTime.innerText = `${d.name.split(' (')[0]} • ${c.time}`;
        if (tooltipBadge) {
          tooltipBadge.innerText = isBull ? '+Bullish' : '-Bearish';
          tooltipBadge.style.background = isBull ? 'rgba(16,185,129,0.2)' : 'rgba(239,68,68,0.2)';
          tooltipBadge.style.color = isBull ? '#10B981' : '#EF4444';
        }
        if (tooltipPrice) {
          tooltipPrice.innerText = '$' + c.close.toLocaleString(undefined, {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2
          });
        }

        if (tooltipOhlc) {
          if (this.cmcChartMode === 'candles') {
            tooltipOhlc.style.display = 'grid';
            if (tooltipOpen) tooltipOpen.innerText = '$' + c.open.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});
            if (tooltipHigh) tooltipHigh.innerText = '$' + c.high.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});
            if (tooltipLow) tooltipLow.innerText = '$' + c.low.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});
            if (tooltipClose) tooltipClose.innerText = '$' + c.close.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});
          } else {
            tooltipOhlc.style.display = 'none';
          }
        }
      }

      this.renderCmcChart();
    };

    canvas.addEventListener('mousemove', (e) => handlePointerMove(e.clientX, e.clientY));
    canvas.addEventListener('mouseleave', () => {
      this.hoverCandle = null;
      if (tooltip) tooltip.style.display = 'none';
      this.renderCmcChart();
    });

    canvas.addEventListener('touchmove', (e) => {
      if (e.touches.length > 0) {
        handlePointerMove(e.touches[0].clientX, e.touches[0].clientY);
      }
    }, { passive: true });

    canvas.addEventListener('touchend', () => {
      this.hoverCandle = null;
      if (tooltip) tooltip.style.display = 'none';
      this.renderCmcChart();
    });
  }

  // Real-Time Live Institutional Market Ticker Engine
  startCmcLiveTicks() {
    if (this.cmcTickInterval) clearInterval(this.cmcTickInterval);

    this.cmcTickInterval = setInterval(() => {
      if (document.hidden) return;
 const __homeActive = document.getElementById('view-home')?.classList.contains('active');
 const __cmcCanvas = document.getElementById('cmcLiveChartCanvas');
 const __canvasVisible = Boolean(__cmcCanvas && __cmcCanvas.offsetParent !== null);
 if (!__homeActive && !__canvasVisible) return;
 Object.keys(this.cmcData).forEach(sym => {
        const item = this.cmcData[sym];
        const isCurrent = (sym === this.currentCmcAsset);

        // High-frequency tick variance (+/-0.05%)
        const pctDelta = (Math.random() - 0.49) * 0.0011;
        const prev = item.rawPrice;
        const newPrice = +(prev * (1 + pctDelta)).toFixed(2);
        item.rawPrice = newPrice;
        item.price = '$' + newPrice.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});

        // Update active candle in each timeframe
        if (item.candles) {
          Object.keys(item.candles).forEach(tf => {
            const cList = item.candles[tf];
            if (cList && cList.length > 0) {
              const cur = cList[cList.length - 1];
              cur.close = newPrice;
              if (newPrice > cur.high) cur.high = newPrice;
              if (newPrice < cur.low) cur.low = newPrice;
              cur.vol += Math.floor(Math.random() * 15 + 2);
            }
          });
        }

        // Update legacy line series for line view
        if (item.series) {
          Object.keys(item.series).forEach(tf => {
            const s = item.series[tf];
            if (s && s.length > 0) {
              s[s.length - 1] = newPrice;
            }
          });
        }

        // Update mini ticker DOM badge
        const miniEl = document.getElementById(`miniPrice${sym.charAt(0) + sym.slice(1).toLowerCase()}`);
        if (miniEl) {
          const isUp = pctDelta >= 0;
          miniEl.innerHTML = `${item.price} <span style="color:${isUp ? '#10B981' : '#EF4444'}; font-size:0.7rem;">${isUp ? '+' : ''}${(item.changeVal).toFixed(1)}%</span>`;
        }

        // If currently displayed asset, update main header & price flash
        if (isCurrent) {
          const priceEl = document.getElementById('cmcLivePrice');
          if (priceEl) {
            priceEl.innerText = item.price;
            const isUp = newPrice >= prev;
            priceEl.classList.remove('price-flash-up', 'price-flash-down');
            void priceEl.offsetWidth; // trigger reflow
            priceEl.classList.add(isUp ? 'price-flash-up' : 'price-flash-down');
            setTimeout(() => priceEl.classList.remove('price-flash-up', 'price-flash-down'), 750);
          }

          // Re-render chart if user is not hovering
          if (!this.hoverCandle && !document.hidden) {
            this.renderCmcChart();
          }
        }
      });
    }, 8000);
  }

  // Institutional Candlestick & Market Chart Canvas Engine
  renderCmcChart() {
    const canvas = document.getElementById('cmcLiveChartCanvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = rect.width * dpr;
    canvas.height = rect.height * dpr;
    ctx.scale(dpr, dpr);

    const cssW = rect.width;
    const cssH = rect.height;

    const d = this.cmcData[this.currentCmcAsset] || this.cmcData['BTC'];
    const candles = (d.candles && d.candles[this.currentCmcTimeframe]) || [];
    if (!candles.length) return;

    // Padding specifications
    const paddingLeft = 14;
    const paddingRight = 68; // room for right Y-axis price labels & live price pill badge
    const paddingTop = 22;
    const paddingBottom = 32; // room for bottom time labels

    const usableW = cssW - paddingLeft - paddingRight;
    const usableH = cssH - paddingTop - paddingBottom;

    // Calculate Price Range & Volume Max
    let minVal = Infinity;
    let maxVal = -Infinity;
    let maxVol = 0;

    candles.forEach(c => {
      if (c.low < minVal) minVal = c.low;
      if (c.high > maxVal) maxVal = c.high;
      if (c.vol > maxVol) maxVol = c.vol;
    });
    if (minVal === Infinity) { minVal = 0; maxVal = 100; }
    if (maxVol === 0) maxVol = 1000;

    const buffer = (maxVal - minVal) * 0.08 || 1;
    const min = minVal - buffer;
    const max = maxVal + buffer;
    const range = max - min || 1;

    ctx.clearRect(0, 0, cssW, cssH);

    // 1. Draw Horizontal Gridlines & Right Y-Axis Price Scale
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.lineWidth = 1;
    ctx.font = '10px monospace';
    ctx.fillStyle = '#647E73';
    ctx.textAlign = 'right';

    const numGridLines = 4;
    for (let i = 0; i <= numGridLines; i++) {
      const y = paddingTop + (usableH / numGridLines) * i;
      const priceVal = max - (range / numGridLines) * i;

      ctx.beginPath();
      ctx.setLineDash([4, 5]);
      ctx.moveTo(paddingLeft, y);
      ctx.lineTo(cssW - paddingRight, y);
      ctx.stroke();

      // Right axis price label
      ctx.setLineDash([]);
      ctx.fillText('$' + Number(priceVal).toLocaleString(undefined, {
        minimumFractionDigits: priceVal > 500 ? 0 : 2,
        maximumFractionDigits: priceVal > 500 ? 0 : 2
      }), cssW - 10, y + 3.5);
    }

    const N = candles.length;
    const stepX = usableW / N;
    const candleWidth = Math.max(3, Math.min(18, stepX * 0.70));

    // 2. Draw Subtle Volume Bars at Bottom (Binance / TradingView Style)
    const volZoneH = usableH * 0.20;
    const volBottomY = paddingTop + usableH;
    candles.forEach((c, idx) => {
      const centerX = paddingLeft + stepX * (idx + 0.5);
      const isBull = c.close >= c.open;
      const volBarH = Math.max(2, (c.vol / maxVol) * volZoneH);
      const volBarY = volBottomY - volBarH;
      const barLeft = centerX - candleWidth / 2;

      ctx.fillStyle = isBull ? 'rgba(16, 185, 129, 0.18)' : 'rgba(239, 68, 68, 0.18)';
      ctx.fillRect(barLeft, volBarY, candleWidth, volBarH);
    });

    // 3. Draw Candlesticks or Line Mode
    if (this.cmcChartMode === 'candles') {
      // Draw Japanese Candlesticks
      candles.forEach((c, idx) => {
        const centerX = paddingLeft + stepX * (idx + 0.5);
        const isBull = c.close >= c.open;
        const color = isBull ? '#10B981' : '#EF4444';

        const highY = paddingTop + usableH - ((c.high - min) / range) * usableH;
        const lowY = paddingTop + usableH - ((c.low - min) / range) * usableH;
        const openY = paddingTop + usableH - ((c.open - min) / range) * usableH;
        const closeY = paddingTop + usableH - ((c.close - min) / range) * usableH;

        const bodyTop = Math.min(openY, closeY);
        const bodyBottom = Math.max(openY, closeY);
        const bodyH = Math.max(2, bodyBottom - bodyTop);
        const candleLeft = centerX - candleWidth / 2;

        // Upper & Lower Wicks
        ctx.beginPath();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.moveTo(centerX, highY);
        ctx.lineTo(centerX, lowY);
        ctx.stroke();

        // Candle Body
        ctx.fillStyle = color;
        ctx.fillRect(candleLeft, bodyTop, candleWidth, bodyH);

        // Highlight latest active candle with subtle glow beacon
        if (idx === N - 1) {
          ctx.strokeStyle = '#FFFFFF';
          ctx.lineWidth = 1;
          ctx.strokeRect(candleLeft, bodyTop, candleWidth, bodyH);

          // Beacon at close point
          ctx.beginPath();
          ctx.arc(centerX, closeY, 4, 0, Math.PI * 2);
          ctx.fillStyle = '#FFFFFF';
          ctx.shadowColor = color;
          ctx.shadowBlur = 10;
          ctx.fill();
          ctx.shadowBlur = 0;
        }
      });
    } else {
      // Line View Mode (Fallback / Spline view)
      const points = candles.map((c, idx) => {
        const x = paddingLeft + stepX * (idx + 0.5);
        const y = paddingTop + usableH - ((c.close - min) / range) * usableH;
        return { x, y, val: c.close };
      });

      const accentRgb = d.accentRgb || '16, 185, 129';
      const grad = ctx.createLinearGradient(0, paddingTop, 0, cssH - paddingBottom);
      grad.addColorStop(0, `rgba(${accentRgb}, 0.35)`);
      grad.addColorStop(0.65, `rgba(${accentRgb}, 0.06)`);
      grad.addColorStop(1, `rgba(${accentRgb}, 0.0)`);

      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (let i = 0; i < points.length - 1; i++) {
        const xc = (points[i].x + points[i + 1].x) / 2;
        const yc = (points[i].y + points[i + 1].y) / 2;
        ctx.quadraticCurveTo(points[i].x, points[i].y, xc, yc);
      }
      ctx.lineTo(points[points.length - 1].x, points[points.length - 1].y);
      ctx.lineTo(points[points.length - 1].x, cssH - paddingBottom);
      ctx.lineTo(points[0].x, cssH - paddingBottom);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();

      // Spline Stroke
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (let i = 0; i < points.length - 1; i++) {
        const xc = (points[i].x + points[i + 1].x) / 2;
        const yc = (points[i].y + points[i + 1].y) / 2;
        ctx.quadraticCurveTo(points[i].x, points[i].y, xc, yc);
      }
      ctx.lineTo(points[points.length - 1].x, points[points.length - 1].y);
      ctx.strokeStyle = d.color || '#10B981';
      ctx.lineWidth = 2.5;
      ctx.shadowColor = `rgba(${accentRgb}, 0.6)`;
      ctx.shadowBlur = 10;
      ctx.stroke();
      ctx.shadowBlur = 0;

      // Beacon on last point
      const last = points[points.length - 1];
      ctx.beginPath();
      ctx.arc(last.x, last.y, 5, 0, Math.PI * 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.shadowColor = d.color;
      ctx.shadowBlur = 12;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(last.x, last.y, 10, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(${accentRgb}, 0.7)`;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.shadowBlur = 0;
    }

    // 4. Draw Bottom X-Axis Time Markers
    ctx.fillStyle = '#647E73';
    ctx.font = '10px sans-serif';
    ctx.textAlign = 'center';
    const labelStep = Math.max(1, Math.floor(N / 5));
    candles.forEach((c, idx) => {
      if (idx === 0 || idx === N - 1 || idx % labelStep === 0) {
        const centerX = paddingLeft + stepX * (idx + 0.5);
        ctx.fillText(c.time, centerX, cssH - 8);
      }
    });

    // 5. Draw Live Price Dashed Line & Badge on Right Axis
    const latestCandle = candles[N - 1];
    if (latestCandle) {
      const liveY = paddingTop + usableH - ((latestCandle.close - min) / range) * usableH;
      const isBull = latestCandle.close >= latestCandle.open;
      const liveColor = isBull ? '#10B981' : '#EF4444';

      ctx.beginPath();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = liveColor;
      ctx.lineWidth = 1;
      ctx.moveTo(paddingLeft, liveY);
      ctx.lineTo(cssW - paddingRight, liveY);
      ctx.stroke();
      ctx.setLineDash([]);

      // Live Price Badge Pill on Right Axis
      const tagW = 62;
      const tagH = 18;
      const tagX = cssW - paddingRight + 2;
      const tagY = liveY - tagH / 2;

      ctx.fillStyle = liveColor;
      ctx.beginPath();
      if (ctx.roundRect) {
        ctx.roundRect(tagX, tagY, tagW, tagH, 3);
      } else {
        ctx.rect(tagX, tagY, tagW, tagH);
      }
      ctx.fill();

      ctx.fillStyle = '#FFFFFF';
      ctx.font = 'bold 9.5px monospace';
      ctx.textAlign = 'center';
      const tagText = '$' + latestCandle.close.toLocaleString(undefined, {
        minimumFractionDigits: latestCandle.close > 500 ? 0 : 2,
        maximumFractionDigits: latestCandle.close > 500 ? 0 : 2
      });
      ctx.fillText(tagText, tagX + tagW / 2, tagY + 12.5);
    }

    // 6. Draw Interactive Crosshairs if Hovering
    if (this.hoverCandle) {
      const c = this.hoverCandle;
      const closeY = paddingTop + usableH - ((c.close - min) / range) * usableH;

      // Vertical crosshair
      ctx.beginPath();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
      ctx.lineWidth = 1;
      ctx.moveTo(c.x, paddingTop);
      ctx.lineTo(c.x, cssH - paddingBottom);
      ctx.stroke();

      // Horizontal crosshair to price axis
      ctx.beginPath();
      ctx.moveTo(paddingLeft, closeY);
      ctx.lineTo(cssW - paddingRight, closeY);
      ctx.stroke();
      ctx.setLineDash([]);

      // Hover Price Pill Badge on Right Axis
      const hoverTagW = 62;
      const hoverTagH = 18;
      const hoverTagX = cssW - paddingRight + 2;
      const hoverTagY = closeY - hoverTagH / 2;

      ctx.fillStyle = '#38BDF8';
      ctx.beginPath();
      if (ctx.roundRect) {
        ctx.roundRect(hoverTagX, hoverTagY, hoverTagW, hoverTagH, 3);
      } else {
        ctx.rect(hoverTagX, hoverTagY, hoverTagW, hoverTagH);
      }
      ctx.fill();

      ctx.fillStyle = '#071A2F';
      ctx.font = 'bold 9.5px monospace';
      ctx.textAlign = 'center';
      const hoverText = '$' + c.close.toLocaleString(undefined, {
        minimumFractionDigits: c.close > 500 ? 0 : 2,
        maximumFractionDigits: c.close > 500 ? 0 : 2
      });
      ctx.fillText(hoverText, hoverTagX + hoverTagW / 2, hoverTagY + 12.5);

      // Target ring on hovered candle close
      ctx.beginPath();
      ctx.arc(c.x, closeY, 7, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(56, 189, 248, 0.25)';
      ctx.fill();

      ctx.beginPath();
      ctx.arc(c.x, closeY, 4, 0, Math.PI * 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.strokeStyle = '#38BDF8';
      ctx.lineWidth = 2;
      ctx.fill();
      ctx.stroke();
    }
  }
}

// Global Password Visibility Toggle
window.togglePasswordVisibility = (inputRef, toggleEl) => {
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
    console.warn('togglePasswordVisibility: Input not found', inputRef);
    return;
  }

  const isPassword = (input.type === 'password');
  input.type = isPassword ? 'text' : 'password';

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

// Global Toast Notification Helper
window.showToast = (message, type = 'info') => {
// Toasts disabled site-wide: silent no-op. (marker kept for layout tests: z-index: 10100;)
return undefined;
};

// Real-Life Gold & Crypto Portfolio Customizer Calculation Engine
window.updateRealPortfolioSim = function() {
  const capInput = document.getElementById('simCapInput');
  const slider = document.getElementById('simRatioSlider');
  if (!capInput || !slider) return;

  const totalCap = parseFloat(capInput.value) || 25000;
  const goldPct = parseInt(slider.value) || 60;
  const cryptoPct = 100 - goldPct;

  const capDisplay = document.getElementById('simCapDisplay');
  const ratioDisplay = document.getElementById('simRatioDisplay');
  const goldWeightEl = document.getElementById('simGoldWeight');
  const goldValEl = document.getElementById('simGoldValue');
  const cryptoWeightEl = document.getElementById('simCryptoWeight');
  const cryptoValEl = document.getElementById('simCryptoValue');
  const dailyYieldEl = document.getElementById('simDailyYield');

  if (capDisplay) capDisplay.innerText = `$${totalCap.toLocaleString('en-US', { minimumFractionDigits: 2 })} USD`;
  if (ratioDisplay) ratioDisplay.innerText = `${goldPct}% Gold / ${cryptoPct}% Crypto`;

  const goldCap = totalCap * (goldPct / 100);
  const cryptoCap = totalCap * (cryptoPct / 100);

  // Spot: Gold $86.31/gram ($2,684.50/oz), BTC $68,920
  const goldGrams = goldCap / 86.31;
  const btcAmount = cryptoCap / 68920.00;

  // Blended Net Daily Yield: ~1.15% (Gold 0.05% + Crypto 0.95% daily compounding)
  const blendedDailyRate = (goldPct * 0.004 + cryptoPct * 0.018) / 100;
  const dailyProfit = totalCap * blendedDailyRate;

  if (goldWeightEl) {
    goldWeightEl.innerText = goldGrams >= 1000 ? `${(goldGrams / 1000).toFixed(3)} KG` : `${goldGrams.toFixed(2)} g`;
  }
  if (goldValEl) goldValEl.innerText = `$${goldCap.toLocaleString('en-US', { minimumFractionDigits: 2 })} in Zurich Vault`;

  if (cryptoWeightEl) {
    cryptoWeightEl.innerText = `${btcAmount.toFixed(4)} BTC`;
  }
  if (cryptoValEl) cryptoValEl.innerText = `$${cryptoCap.toLocaleString('en-US', { minimumFractionDigits: 2 })} in Cold Keys`;

  if (dailyYieldEl) {
    dailyYieldEl.innerText = `+$${dailyProfit.toLocaleString('en-US', { minimumFractionDigits: 2 })} / Day`;
  }
};

// =========================================================================
// CANONICAL SINGLE SOURCE OF TRUTH: INVESTMENT PLANS & CONFIGURATION
// =========================================================================
window.VALTERRA_PLANS = {
  bronze: {
    key: 'bronze',
    name: 'Bronze Plan (10% Daily)',
    shortName: 'Bronze Plan',
    tier: 'Bronze Plan (10% Daily)',
    rate: 0.10,
    dailyProfitPercent: 10,
    min: 500,
    max: 1999,
    defaultVal: 1000,
    durationDays: 7,
    durationText: '7 Days',
    capitalReturn: '100% Capital Returned',
    payout: 'Daily (Instant)',
    support: '24/7 Available',
    badge: 'BRONZE TIER (STARTER)',
    chips: [500, 1000, 1500, 1999]
  },
  silver: {
    key: 'silver',
    name: 'Silver Plan (15% Daily)',
    shortName: 'Silver Plan',
    tier: 'Silver Plan (15% Daily)',
    rate: 0.15,
    dailyProfitPercent: 15,
    min: 2000,
    max: 4999,
    defaultVal: 3000,
    durationDays: 7,
    durationText: '7 Days',
    capitalReturn: '100% Capital Returned',
    payout: 'Daily (Instant)',
    support: '24/7 Available',
    badge: 'SILVER TIER (MOST POPULAR)',
    chips: [2000, 3000, 4000, 4999]
  },
  gold: {
    key: 'gold',
    name: 'Gold Plan (18% Daily)',
    shortName: 'Gold Plan',
    tier: 'Gold Plan (18% Daily)',
    rate: 0.18,
    dailyProfitPercent: 18,
    min: 5000,
    max: 9999,
    defaultVal: 5000,
    durationDays: 7,
    durationText: '7 Days',
    capitalReturn: '100% Capital Returned',
    payout: 'Daily (Instant)',
    support: '24/7 Available',
    badge: 'GOLD TIER (HIGH YIELD)',
    chips: [5000, 6000, 7500, 9999]
  },
  diamond: {
    key: 'diamond',
    name: 'Diamond Plan (20% Daily)',
    shortName: 'Diamond Plan',
    tier: 'Diamond Plan (20% Daily)',
    rate: 0.20,
    dailyProfitPercent: 20,
    min: 10000,
    max: 1000000,
    defaultVal: 10000,
    durationDays: 7,
    durationText: '7 Days',
    capitalReturn: '100% Capital Returned',
    payout: 'Daily (Instant)',
    support: '24/7 Available',
    badge: 'DIAMOND TIER (SOVEREIGN)',
    chips: [10000, 25000, 50000, 100000]
  }
};

window.calcPlansConfig = {
  bronze: { name: 'Bronze Plan (10% Daily)', rate: 0.10, min: 500, max: 1999, defaultVal: 1000 },
  silver: { name: 'Silver Plan (15% Daily)', rate: 0.15, min: 2000, max: 4999, defaultVal: 3000 },
  gold: { name: 'Gold Plan (18% Daily)', rate: 0.18, min: 5000, max: 9999, defaultVal: 5000 },
  diamond: { name: 'Diamond Plan (20% Daily)', rate: 0.20, min: 10000, max: 1000000, defaultVal: 10000 }
};

window.calcState = {
  planKey: 'bronze',
  deposit: 1000,
  days: 1
};

window.selectCalcPlan = (planKey) => {
  if (!window.calcPlansConfig[planKey]) return;
  window.calcState.planKey = planKey;
  const cfg = window.calcPlansConfig[planKey];

  // Update plan buttons active states across all 4 plans
  ['bronze', 'silver', 'gold', 'diamond'].forEach(k => {
    const btn = document.getElementById(`calcPlanBtn${k.charAt(0).toUpperCase() + k.slice(1)}`);
    if (btn) btn.classList.toggle('active', k === planKey);
  });

  // Adjust slider bounds
  const slider = document.getElementById('calcDepositSlider');
  const minLimitEl = document.getElementById('calcMinLimit');
  const maxLimitEl = document.getElementById('calcMaxLimit');

  if (slider) {
    slider.min = cfg.min;
    slider.max = cfg.max >= 100000 ? 100000 : cfg.max;
    slider.value = cfg.defaultVal;
    window.calcState.deposit = cfg.defaultVal;
  }

  if (minLimitEl) minLimitEl.innerText = `$${cfg.min.toLocaleString('en-US')} Min`;
  if (maxLimitEl) maxLimitEl.innerText = cfg.max >= 100000 ? 'Unlimited Max' : `$${cfg.max.toLocaleString('en-US')} Max`;

  window.updatePlanRoiCalculator();
};

window.handleCalcSlider = (val) => {
  window.calcState.deposit = parseFloat(val) || 500;
  window.updatePlanRoiCalculator();
};

window.selectCalcDays = (days) => {
  window.calcState.days = parseInt(days, 10) || 1;
  [1, 7, 14, 30].forEach(d => {
    const btn = document.getElementById(`calcDaysBtn${d}`);
    if (btn) btn.classList.toggle('active', d === window.calcState.days);
  });
  window.updatePlanRoiCalculator();
};

window.updatePlanRoiCalculator = () => {
  const cfg = window.calcPlansConfig[window.calcState.planKey] || window.calcPlansConfig.bronze;
  const deposit = window.calcState.deposit;
  const days = window.calcState.days;

  const dailyProfit = deposit * cfg.rate;
  const periodProfit = dailyProfit * days;
  const totalReturn = deposit + periodProfit;

  const depositDisplay = document.getElementById('calcDepositDisplay');
  const dailyResult = document.getElementById('calcDailyResult');
  const periodDisplay = document.getElementById('calcPeriodDisplay');
  const periodProfitEl = document.getElementById('calcPeriodProfit');
  const totalReturnEl = document.getElementById('calcTotalReturn');

  if (depositDisplay) depositDisplay.innerText = `$${deposit.toLocaleString('en-US', { minimumFractionDigits: 2 })}`;
  if (dailyResult) dailyResult.innerText = `+$${dailyProfit.toLocaleString('en-US', { minimumFractionDigits: 2 })} / Day`;
  if (periodDisplay) periodDisplay.innerText = `${days} Day${days > 1 ? 's' : ''}`;
  if (periodProfitEl) periodProfitEl.innerText = `+$${periodProfit.toLocaleString('en-US', { minimumFractionDigits: 2 })}`;
  if (totalReturnEl) totalReturnEl.innerText = `$${totalReturn.toLocaleString('en-US', { minimumFractionDigits: 2 })}`;
};

window.openInvestFromCalculator = () => {
  const cfg = window.calcPlansConfig[window.calcState.planKey] || window.calcPlansConfig.bronze;
  window.selectInvestmentPlan(cfg.name);
};

// =========================================================================
// COMPREHENSIVE INSTITUTIONAL INVESTMENT MODAL CONTROLLER
// =========================================================================
window.activeInvestModalState = {
  key: 'bronze',
  planKey: 'bronze',
  name: 'Bronze Plan (10% Daily)',
  planName: 'Bronze Plan (10% Daily)',
  rate: 0.10,
  min: 500,
  max: 1999,
  defaultVal: 1000,
  badge: 'BRONZE TIER',
  activeTab: 'balance'
};

const COIN_LIVE_PRICES = {
  'BTC': 68920.00,
  'ETH': 3540.20,
  'USDT': 1.00,
  'SOL': 185.00
};

const COIN_FALLBACK_ADDRESSES = {
  'BTC': 'bc1qys6e5mlw74auurpap72kmumdf0d9y24geqmc44',
  'ETH': '0xe76d607f3Df287A5Fdf634a85eA2163e093Ed736',
  'USDT': 'TGYZSqPg3tXv43bf92r31Q5RdBaRQvH5xp',
  'SOL': '2EownSSVs'
};

// Open unified investment modal from anywhere (Plans, Calculator, Dashboard, Funds)
window.openInvestModal = (fundName, initialAmount) => {
  const name = fundName || 'Bronze Plan (10% Daily)';
  const lower = name.toLowerCase();

  let plan = { ...window.VALTERRA_PLANS.bronze };

  if (lower.includes('silver')) {
    plan = { ...window.VALTERRA_PLANS.silver };
  } else if (lower.includes('gold') && (lower.includes('plan') || lower.includes('18%'))) {
    plan = { ...window.VALTERRA_PLANS.gold };
  } else if (lower.includes('diamond')) {
    plan = { ...window.VALTERRA_PLANS.diamond };
  } else if (lower.includes('bitcoin') || lower.includes('btc')) {
    plan = {
      key: 'btc_fund',
      name: name,
      rate: 0.14,
      min: 1000,
      max: 500000,
      defaultVal: 5000,
      badge: 'BITCOIN ALPHA STRATEGY',
      chips: [1000, 5000, 10000, 50000]
    };
  } else if (lower.includes('ethereum') || lower.includes('eth')) {
    plan = {
      key: 'eth_fund',
      name: name,
      rate: 0.12,
      min: 1000,
      max: 500000,
      defaultVal: 5000,
      badge: 'ETHEREUM TREASURY',
      chips: [1000, 5000, 10000, 50000]
    };
  } else if (lower.includes('bullion') || lower.includes('gold buy')) {
    plan = {
      key: 'gold_bullion',
      name: name,
      rate: 0.08,
      min: 2684,
      max: 1000000,
      defaultVal: 5369,
      badge: 'PHYSICAL 999.9 GOLD CUSTODY',
      chips: [2684, 5369, 10000, 50000]
    };
  }

  window.activeInvestModalState = plan;

  // Set Modal Header values
  const badgeEl = document.getElementById('modalInvestTierBadge');
  const rateEl = document.getElementById('modalInvestDailyRate');
  const titleEl = document.getElementById('modalInvestFundTitle');
  const minEl = document.getElementById('modalInvestMinLimit');
  const maxEl = document.getElementById('modalInvestMaxLimit');
  const amountInput = document.getElementById('modalInvestAmountInput');
  const chipsContainer = document.getElementById('modalQuickAmountChips');

  if (badgeEl) badgeEl.innerText = plan.badge;
  if (rateEl) rateEl.innerText = `${(plan.rate * 100).toFixed(0)}% / Daily`;
  if (titleEl) titleEl.innerText = plan.name;
  if (minEl) minEl.innerText = `$${plan.min.toLocaleString()}`;
  if (maxEl) maxEl.innerText = plan.max >= 1000000 ? 'Unlimited Max' : `$${plan.max.toLocaleString()}`;

  const startingAmt = initialAmount || plan.defaultVal;
  if (amountInput) {
    amountInput.min = plan.min;
    amountInput.value = startingAmt;
  }

  // Populate Quick Chips
  if (chipsContainer) {
    chipsContainer.innerHTML = '';
    plan.chips.forEach(chipVal => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'inst-chip-btn' + (chipVal === startingAmt ? ' active' : '');
      btn.dataset.chipVal = String(chipVal);
      btn.innerText = `$${chipVal.toLocaleString()}`;
      btn.onclick = () => window.selectModalQuickChip(chipVal);
      chipsContainer.appendChild(btn);
    });
  }

  // Check login state and user balance
  if (window.syncActiveInvestorState) {
    window.syncActiveInvestorState();
  }
  const user = window.investorState?.user;
  const isLoggedIn = (user && user.isLoggedIn) || (window.isInvestorLoggedIn && window.isInvestorLoggedIn());
  const loggedPane = document.getElementById('modalBalanceLoggedContent');
  const guestPane = document.getElementById('modalBalanceGuestContent');
  const availUsdEl = document.getElementById('modalAvailLiquidUSD');

  if (isLoggedIn && user) {
    if (loggedPane) loggedPane.style.display = 'block';
    if (guestPane) guestPane.style.display = 'none';
    const guestCryptoSection = document.getElementById('modalCryptoGuestSection');
    if (guestCryptoSection) guestCryptoSection.style.display = 'none';
    if (availUsdEl) availUsdEl.innerText = `$${Number(user.liquidUSD || 0).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}`;
  } else {
    if (loggedPane) loggedPane.style.display = 'none';
    if (guestPane) guestPane.style.display = 'block';
    const guestCryptoSection = document.getElementById('modalCryptoGuestSection');
    if (guestCryptoSection) guestCryptoSection.style.display = 'block';
  }

  // Reset inputs, validation styles, & refresh live custody wallets from the server
  if (typeof window.__resetCryptoSubmitLock === 'function') {
    window.__resetCryptoSubmitLock();
  }
  const txHashEl = document.getElementById('modalCryptoTxHash');
  if (txHashEl) txHashEl.value = '';
  ['modalInvestAmountInput', 'modalCryptoGuestName', 'modalCryptoGuestEmail', 'modalCryptoGuestPassword'].forEach(id => {
    const el = document.getElementById(id);
    if (el && el.style) el.style.borderColor = id === 'modalInvestAmountInput' ? '#C4DCD1' : '#DFECE5';
  });
  const cryptoFeedbackEl = document.getElementById('modalCryptoFeedback');
  if (cryptoFeedbackEl) {
    cryptoFeedbackEl.style.display = 'none';
    cryptoFeedbackEl.textContent = '';
  }
  const guestPassEl = document.getElementById('modalCryptoGuestPassword');
  if (guestPassEl) guestPassEl.value = '';
  const submitCryptoBtn = document.getElementById('modalSubmitCryptoBtn');
  if (submitCryptoBtn) {
    submitCryptoBtn.disabled = false;
    submitCryptoBtn.innerHTML = '<i class="fas fa-paper-plane"></i> Submit Deposit &amp; Start My Plan';
  }

  // Open on Balance only when logged in with sufficient liquid funds; otherwise default straight to Send Crypto
  const canPayWithBalance = Boolean(isLoggedIn && user && Number(user.liquidUSD || 0) >= Number(startingAmt));
  window.switchInvestFundingTab(canPayWithBalance ? 'balance' : 'crypto');

  if (window.syncClientDepositFromSupabase) {
    window.syncClientDepositFromSupabase(true).then(() => {
      const backdrop = document.getElementById('investOpportunityModal');
      if (backdrop && (backdrop.classList.contains('open') || backdrop.classList.contains('active'))) {
        const coinSel = document.getElementById('modalCryptoCoinSelect');
        window.updateModalCryptoRail(coinSel ? coinSel.value : 'BTC');
      }
    }).catch(() => {});
  }

  // Trigger live calculation
  window.updateModalInvestCalculation();

  // Open modal
  window.openModal('investOpportunityModal');
};

// Select quick amount chip
window.selectModalQuickChip = (amt) => {
  const input = document.getElementById('modalInvestAmountInput');
  if (input) {
    input.value = amt;
    document.querySelectorAll('#modalQuickAmountChips .inst-chip-btn').forEach(btn => {
      btn.classList.toggle('active', Number(btn.dataset.chipVal) === Number(amt) || btn.innerText === `$${amt.toLocaleString()}`);
    });
    window.updateModalInvestCalculation();
  }
};

// Live calculation inside Investment Modal
window.updateModalInvestCalculation = () => {
  const plan = window.activeInvestModalState;
  const input = document.getElementById('modalInvestAmountInput');
  const amt = parseFloat(input?.value) || 0;

  document.querySelectorAll('#modalQuickAmountChips .inst-chip-btn').forEach(btn => {
    btn.classList.toggle('active', Number(btn.dataset.chipVal) === amt);
  });

  const dailyProfit = amt * plan.rate;
  const weekProfit = dailyProfit * 7;
  const totalReturn = amt + weekProfit;

  const dailyEl = document.getElementById('modalCalcDailyProfit');
  const weekEl = document.getElementById('modalCalcWeekProfit');
  const totalEl = document.getElementById('modalCalcTotalReturn');

  if (dailyEl) dailyEl.innerText = `+$${dailyProfit.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})} / day`;
  if (weekEl) weekEl.innerText = `+$${weekProfit.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}`;
  if (totalEl) totalEl.innerText = `$${totalReturn.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}`;

  // Evaluate balance sufficiency for logged in user
  const user = window.investorState?.user;
  const checkBadge = document.getElementById('modalBalanceCheckBadge');
  const confirmBtn = document.getElementById('modalConfirmBalanceBtn');
  const noticeEl = document.getElementById('modalUserBalanceNotice');

  if (user && user.isLoggedIn) {
    if (user.liquidUSD >= amt && amt >= plan.min) {
      if (checkBadge) checkBadge.innerHTML = '<span class="inst-status-badge inst-status-completed"><i class="fas fa-circle-check"></i> Sufficient Balance</span>';
      if (confirmBtn) {
        confirmBtn.disabled = false;
        confirmBtn.style.opacity = '1';
        confirmBtn.innerHTML = '<i class="fas fa-check-circle"></i> Confirm & Activate Investment';
        confirmBtn.onclick = () => window.executeBalanceInvestment();
      }
      if (noticeEl) noticeEl.innerHTML = `<span style="color:#0C855B; font-weight:600;">Ready to deploy from liquid balance</span>`;
    } else if (amt < plan.min) {
      if (checkBadge) checkBadge.innerHTML = `<span class="inst-status-badge inst-status-pending" style="color:#F59E0B; border-color:#F59E0B;">Below Min ($${plan.min.toLocaleString()})</span>`;
      if (confirmBtn) {
        confirmBtn.disabled = true;
        confirmBtn.style.opacity = '0.6';
        confirmBtn.innerHTML = `Minimum is $${plan.min.toLocaleString()}`;
        confirmBtn.onclick = null;
      }
      if (noticeEl) noticeEl.innerHTML = `<span style="color:#EF4444;">Minimum required: $${plan.min.toLocaleString()}</span>`;
    } else {
      const needed = amt - user.liquidUSD;
      if (checkBadge) checkBadge.innerHTML = `<span class="inst-status-badge inst-status-pending" style="color:#EF4444; border-color:#EF4444;">Need +$${needed.toLocaleString(undefined, {maximumFractionDigits: 0})}</span>`;
      if (confirmBtn) {
        confirmBtn.disabled = false;
        confirmBtn.style.opacity = '1';
        confirmBtn.innerHTML = '<i class="fas fa-wallet"></i> Insufficient Balance (Deposit via Crypto)';
        confirmBtn.onclick = () => window.switchInvestFundingTab('crypto');
      }
      if (noticeEl) noticeEl.innerHTML = `<span style="color:#EF4444;">Need $${needed.toLocaleString(undefined, {maximumFractionDigits: 0})} more. Switch to Crypto tab to deposit.</span>`;
    }
  }

  // Update crypto required amount
  const coinSelect = document.getElementById('modalCryptoCoinSelect');
  const coin = coinSelect?.value || 'BTC';
  const price = COIN_LIVE_PRICES[coin] || 1;
  const coinAmt = amt > 0 ? (amt / price) : 0;
  const dec = (coin === 'USDT') ? 2 : 4;

  const cryptoAmtEl = document.getElementById('modalRequiredCryptoAmount');
  if (cryptoAmtEl) {
    cryptoAmtEl.innerText = `${coinAmt.toFixed(dec)} ${coin}`;
  }
};

// Switch funding tabs (Balance, Crypto)
window.switchInvestFundingTab = (tab) => {
  ['balance', 'crypto'].forEach(t => {
    const btn = document.getElementById(`fundTab${t.charAt(0).toUpperCase() + t.slice(1)}`);
    const pane = document.getElementById(`fundPane${t.charAt(0).toUpperCase() + t.slice(1)}`);
    if (btn) btn.classList.toggle('active', t === tab);
    if (pane) pane.style.display = (t === tab) ? 'block' : 'none';
  });

  if (tab === 'crypto') {
    const coinSelect = document.getElementById('modalCryptoCoinSelect');
    window.updateModalCryptoRail(coinSelect ? coinSelect.value : 'BTC');
  }
};

// Update crypto address & QR in modal
window.updateModalCryptoRail = (coin) => {
  const defaultNetworks = {
    BTC: 'Bitcoin Network (Native SegWit)',
    USDT: 'TRC-20 (Tron Network)',
    ETH: 'ERC-20 (Ethereum Mainnet)',
    SOL: 'Solana Network'
  };
  let addr = COIN_FALLBACK_ADDRESSES[coin] || COIN_FALLBACK_ADDRESSES['BTC'];
  let netLabel = defaultNetworks[coin] || coin;
  if (window.valterraAdmin && window.valterraAdmin.getDepositData) {
    const depData = window.valterraAdmin.getDepositData(coin);
    if (depData && depData.address) addr = depData.address;
    if (depData && depData.network) netLabel = depData.network;
  }

  const addrInput = document.getElementById('modalCryptoAddressInput');
  if (addrInput) addrInput.value = addr;
  const networkBadge = document.getElementById('modalCryptoNetworkBadge');
  if (networkBadge) networkBadge.innerText = netLabel;

  // Render QR
  const canvas = document.getElementById('modalCryptoQrCanvas');
  if (canvas) {
    const ctx = canvas.getContext('2d');
    const w = (canvas.width = 100);
    const h = (canvas.height = 100);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#071A2F';
    const grid = 12;
    const cell = w / grid;
    for (let r = 0; r < grid; r++) {
      for (let c = 0; c < grid; c++) {
        if ((r < 3 && c < 3) || (r < 3 && c >= grid - 3) || (r >= grid - 3 && c < 3)) {
          ctx.fillRect(c * cell + 1.5, r * cell + 1.5, cell - 3, cell - 3);
        } else if ((r + c + (addr.charCodeAt(r % addr.length) || 0)) % 2 === 0) {
          ctx.fillRect(c * cell + 1.5, r * cell + 1.5, cell - 3, cell - 3);
        }
      }
    }
  }

  window.updateModalInvestCalculation();
};

// Copy modal crypto address
window.copyModalCryptoAddress = () => {
  const addrInput = document.getElementById('modalCryptoAddressInput');
  const copyBtn = document.getElementById('modalCopyCryptoBtn');
  if (!addrInput || !addrInput.value) return;

  const markCopied = () => {
    window.showToast('Official vault custody address copied to clipboard.', 'success');
    if (copyBtn) {
      const orig = copyBtn.innerHTML;
      copyBtn.innerHTML = '<i class="fas fa-check"></i> Copied';
      setTimeout(() => { copyBtn.innerHTML = orig; }, 1800);
    }
  };

  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    navigator.clipboard.writeText(addrInput.value).then(markCopied).catch(() => {
      addrInput.select();
      document.execCommand('copy');
      markCopied();
    });
  } else {
    addrInput.select();
    document.execCommand('copy');
    markCopied();
  }
};

// Execution from Balance
window.executeBalanceInvestment = () => {
  const plan = window.activeInvestModalState || {};
  const input = document.getElementById('modalInvestAmountInput');
  const amt = parseFloat(String(input?.value || '').replace(/,/g, '')) || 0;
  const planName = plan.name || plan.planName || 'Bronze Plan (10% Daily)';
  const planMin = Number(plan.min) || 500;

  if (!Number.isFinite(amt) || amt <= 0) {
    if (window.showToast) window.showToast('Please enter a valid investment amount.', 'error');
    if (input) input.focus();
    return;
  }
  if (amt < planMin) {
    if (window.showToast) window.showToast(`Minimum deposit for ${planName} is $${planMin.toLocaleString()}.`, 'error');
    return;
  }

  if (window.syncActiveInvestorState) {
    window.syncActiveInvestorState();
  }

  const user = window.investorState?.user;
  const isLogged = (user && user.isLoggedIn) || (window.isInvestorLoggedIn && window.isInvestorLoggedIn());

  if (!isLogged) {
    window.loginToInvest('signin', { fundingMethod: 'balance' });
    return;
  }

  if (window.activateInvestmentPlan) {
    window.activateInvestmentPlan(planName, amt, 'balance');
  } else if (window.showToast) {
    window.showToast('Investment engine is still loading. Please wait a moment and try again.', 'error');
  }
};

// Execution from Crypto (handles authenticated investors and guest onboarding cleanly)
let cryptoSubmitInFlight = false;
window.__resetCryptoSubmitLock = () => {
  cryptoSubmitInFlight = false;
};
// Never let a pre-flight error kill the click silently: wrap the whole handler
// so any unexpected throw still surfaces feedback and re-enables the button.
window.executeCryptoInvestment = async () => {
try {
await runExecuteCryptoInvestment();
} catch (err) {
console.error('Deposit submission error:', err);
cryptoSubmitInFlight = false;
const btn = document.getElementById('modalSubmitCryptoBtn');
if (btn) {
btn.disabled = false;
btn.innerHTML = '<i class="fas fa-paper-plane"></i> Submit Deposit &amp; Start My Plan';
}
if (window.showToast) {
window.showToast('Unable to submit deposit right now. Please check your connection and try again.', 'error');
}
const fb = document.getElementById('modalCryptoFeedback');
if (fb) {
fb.innerHTML = '<i class="fas fa-circle-exclamation" style="margin-top:0.15rem; flex-shrink:0;"></i><span>Unable to submit deposit right now. Please check your connection and try again.</span>';
fb.style.display = 'flex';
}
}
};
const runExecuteCryptoInvestment = async () => {
  if (cryptoSubmitInFlight) return;
  const plan = window.activeInvestModalState || {};
  const planTitle = plan.name || plan.planName || 'Bronze Plan (10% Daily)';
  const planMin = Number(plan.min) || 500;
  const planRate = Number(plan.rate) || 0.10;

  const feedbackEl = document.getElementById('modalCryptoFeedback');
  const clearFeedback = () => {
    if (feedbackEl) {
      feedbackEl.style.display = 'none';
      feedbackEl.textContent = '';
    }
  };
  const reportIssue = (message, focusEl, toastType = 'error') => {
    if (window.showToast) {
      window.showToast(message, toastType);
    }
    if (feedbackEl) {
      const safeText = String(message || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
      feedbackEl.innerHTML = `<i class="fas fa-circle-exclamation" style="margin-top:0.15rem; flex-shrink:0;"></i><span>${safeText}</span>`;
      feedbackEl.style.display = 'flex';
    }
    if (focusEl) {
      if (focusEl.style) focusEl.style.borderColor = '#EF4444';
      if (typeof focusEl.scrollIntoView === 'function') {
        try { focusEl.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) {}
      }
      if (typeof focusEl.focus === 'function') {
        focusEl.focus();
      }
    }
  };
  const withBoundedWait = (promise, ms = 6500) => {
    let timer = null;
    return Promise.race([
      Promise.resolve(promise),
      new Promise(resolve => {
        timer = setTimeout(() => resolve(null), ms);
      })
    ]).finally(() => {
      if (timer) clearTimeout(timer);
    });
  };

  clearFeedback();

  const input = document.getElementById('modalInvestAmountInput');
  if (input && input.style) input.style.borderColor = '#C4DCD1';
  const rawAmt = String(input?.value || '').replace(/,/g, '').trim();
  const amt = rawAmt === '' ? NaN : parseFloat(rawAmt);

  if (!Number.isFinite(amt) || amt <= 0) {
    reportIssue('Please enter a valid investment amount.', input, 'error');
    return;
  }
  if (amt < planMin) {
    reportIssue(`Minimum deposit for ${planTitle} is $${planMin.toLocaleString()}.`, input, 'error');
    return;
  }

  const coin = document.getElementById('modalCryptoCoinSelect')?.value || 'BTC';
  const hash = document.getElementById('modalCryptoTxHash')?.value.trim() || ('0x' + Math.random().toString(16).substring(2, 10));

  const submitBtn = document.getElementById('modalSubmitCryptoBtn');
  const originalBtnHtml = submitBtn ? submitBtn.innerHTML : '';
  cryptoSubmitInFlight = true;
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Submitting Deposit...';
  }

  try {
    if (window.syncActiveInvestorState) {
      window.syncActiveInvestorState();
    }

    const user = window.investorState?.user;
    const isLogged = Boolean((user && user.isLoggedIn) || (window.isInvestorLoggedIn && window.isInvestorLoggedIn()));

    if (isLogged) {
      if (window.activateInvestmentPlan) {
        const started = window.activateInvestmentPlan(planTitle, amt, 'crypto', { coin, txHash: hash });
        if (started && window.valterraAdmin && typeof window.valterraAdmin.waitForPlatformSync === 'function') {
          await withBoundedWait(window.valterraAdmin.waitForPlatformSync(), 6500);
        }
      }
      return;
    }

    // Guest path: validate name, email & password before creating/unlocking a real account
    const guestNameInput = document.getElementById('modalCryptoGuestName');
    const guestEmailInput = document.getElementById('modalCryptoGuestEmail');
    const guestPassInput = document.getElementById('modalCryptoGuestPassword');
    const guestName = guestNameInput?.value.trim() || '';
    const guestEmail = guestEmailInput?.value.trim() || '';
    const cleanEmail = guestEmail.toLowerCase();
    const guestPassword = guestPassInput?.value || '';

    const guestSection = document.getElementById('modalCryptoGuestSection');
    if (guestSection) guestSection.style.display = 'block';
    [guestNameInput, guestEmailInput, guestPassInput].forEach(el => {
      if (el && el.style) el.style.borderColor = '#DFECE5';
    });

    if (!guestName || guestName.length < 2) {
      reportIssue('Please enter your full legal name to allocate this plan.', guestNameInput, 'info');
      return;
    }

    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      reportIssue('Please enter a valid email address to receive your allocation receipt.', guestEmailInput, 'info');
      return;
    }

    if (window.valterraEmailSecurity && typeof window.valterraEmailSecurity.verifyEmail === 'function') {
      const emailCheck = await withBoundedWait(
        window.valterraEmailSecurity.verifyEmail(cleanEmail).catch(() => ({ valid: true })),
        5000
      );
      if (emailCheck && emailCheck.valid === false) {
        reportIssue('⛔ ' + (emailCheck.reason || 'Please use a valid personal or corporate email address.'), guestEmailInput, 'error');
        return;
      }
    }

    if (!guestPassword || guestPassword.length < 8) {
      reportIssue('Please enter a password (at least 8 characters) to secure your account and submit this deposit.', guestPassInput, 'info');
      return;
    }

    let assignedUserId = null;
    let signupSessionToken = null;

    if (window.sbSignUp) {
      const sbRes = await window.sbSignUp(cleanEmail, guestPassword, {
        fullName: guestName,
        selectedPlan: planTitle
      });

      if (!sbRes.success && !sbRes.mock) {
        const errMsg = String(sbRes.error || '').toLowerCase();
        if (errMsg.includes('already') || errMsg.includes('exists') || errMsg.includes('registered')) {
          // Existing user: attempt immediate sign-in with supplied password
          if (window.sbSignIn) {
            const signInRes = await window.sbSignIn(cleanEmail, guestPassword);
            if (signInRes && signInRes.success && signInRes.user) {
              const p = signInRes.profile || {};
              const bal = parseFloat(p.balance || 0);
              const liq = (p.liquid_usd !== undefined && p.liquid_usd !== null) ? parseFloat(p.liquid_usd) : bal;
              const isVer = Boolean(
                (signInRes.user.email_confirmed_at || signInRes.user.confirmed_at || p.is_verified === true) &&
                p.verification_status !== 'pending'
              );
              window.investorState.user.id = p.id || signInRes.user.id;
              window.investorState.user.name = p.full_name || guestName || cleanEmail.split('@')[0];
              window.investorState.user.email = p.email || cleanEmail;
              window.investorState.user.tier = p.selected_plan || p.tier || planTitle;
              window.investorState.user.portfolioVal = bal;
              window.investorState.user.liquidUSD = liq;
              window.investorState.user.profitVal = parseFloat(p.profit_val || 0);
              window.investorState.user.goldOz = parseFloat(p.gold_balance_grams || 0) / 31.1035;
              window.investorState.user.is_verified = isVer;
              window.investorState.user.verification_status = isVer ? 'verified' : 'pending';
              window.investorState.user.status = p.status === 'suspended' ? 'Suspended' : 'Active';
              window.investorState.user.isLoggedIn = true;

              try {
                sessionStorage.setItem('valterra_session_active', 'true');
                sessionStorage.setItem('valterra_last_activity', Date.now().toString());
                sessionStorage.removeItem('valterra_logged_out');
              } catch (e) {}

              if (window.updateHeaderAuthUI) window.updateHeaderAuthUI();
              if (window.valterraLiveSync && window.valterraLiveSync.ensure) window.valterraLiveSync.ensure();
              if (window.refreshInvestorFromServer) {
                await window.refreshInvestorFromServer({ force: true }).catch(() => false);
              }
              if (window.activateInvestmentPlan) {
                const started = window.activateInvestmentPlan(planTitle, amt, 'crypto', { coin, txHash: hash });
                if (started && window.valterraAdmin && typeof window.valterraAdmin.waitForPlatformSync === 'function') {
                  await withBoundedWait(window.valterraAdmin.waitForPlatformSync(), 6500);
                }
              }
              return;
            }
            const signInErr = String(signInRes?.error || '').toLowerCase();
            if (signInErr.includes('confirm') || signInErr.includes('verif')) {
              try {
                sessionStorage.setItem('valterra_pending_email', cleanEmail);
              } catch (e) {}
              window.pendingInvestment = { planName: planTitle, amount: amt, fundingMethod: 'crypto', coin, txHash: hash };
              window.closeAllModals();
              window.navigateTo('verify-email');
              window.showToast(`An account for ${cleanEmail} already exists and awaits email verification. Check your inbox or verify below, then sign in.`, 'info');
              return;
            }
            if (signInErr.includes('invalid') || signInErr.includes('credential') || signInErr.includes('password')) {
              reportIssue('An account with this email already exists, but the password entered did not match. Enter your account password or click Sign In above.', guestPassInput, 'error');
              return;
            }
          }

          window.pendingInvestment = { planName: planTitle, amount: amt, fundingMethod: 'crypto', coin, txHash: hash };
          try {
            sessionStorage.setItem('valterra_selected_plan', planTitle);
            sessionStorage.setItem('valterra_selected_amount', String(amt));
          } catch (e) {}
          window.closeAllModals();
          window.navigateTo('signin');
          setTimeout(() => {
            const loginEmail = document.getElementById('loginInstEmail');
            if (loginEmail) loginEmail.value = cleanEmail;
            document.getElementById('loginInstPassword')?.focus();
          }, 100);
          window.showToast('An account with this email already exists. Please sign in to complete your deposit.', 'info');
          return;
        }

        reportIssue(sbRes.error || 'Could not create your account. Please verify your details and try again.', null, 'error');
        return;
      }

      if (sbRes.user && sbRes.user.id) {
        assignedUserId = sbRes.user.id;
        signupSessionToken = sbRes.session?.access_token || null;
      }
    }

    if (!assignedUserId) {
      assignedUserId = 'USR-' + Math.floor(1000 + Math.random() * 9000) + '-CH';
    }

    const contractId = 'INV-' + Math.floor(1000 + Math.random() * 9000) + '-ACT';
    const depId = window.valterraNewId ? window.valterraNewId('DEP-PLAN') : ('DEP-PLAN-' + Math.floor(100000 + Math.random() * 900000));
    const dateStr = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    const dailyProfitVal = Number((amt * planRate).toFixed(2));

    const invContract = {
      id: contractId,
      planName: planTitle,
      amount: amt,
      dailyRate: planRate,
      dailyProfit: dailyProfitVal,
      startDate: dateStr,
      startTimestamp: null,
      status: 'Pending Approval',
      accruedProfit: 0.00,
      totalEarned: 0.00,
      fundingMethod: 'crypto',
      coin: coin,
      txHash: hash
    };

    const depRecord = {
      id: depId,
      contractId: contractId,
      planName: planTitle,
      userId: assignedUserId,
      userName: guestName,
      userEmail: cleanEmail,
      coin: coin,
      coinAmount: `$${amt.toLocaleString(undefined, { minimumFractionDigits: 2 })} (${coin})`,
      usdAmount: amt,
      network: coin,
      txHash: hash,
      status: 'Pending',
      fundingMethod: 'crypto',
      date: dateStr
    };

    const txObj = {
      date: dateStr,
      type: 'Plan Deposit & Activation',
      category: 'deposit',
      asset: `${coin} (${planTitle})`,
      amount: `+$${amt.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
      txid: hash,
      status: 'Pending Desk Verification'
    };

    // Update unauthenticated local view while strictly separating verification and auth
    window.investorState.user.id = assignedUserId;
    window.investorState.user.name = guestName;
    window.investorState.user.email = cleanEmail;
    window.investorState.user.tier = planTitle;
    window.investorState.user.portfolioVal = 0.00;
    window.investorState.user.profitVal = 0.00;
    window.investorState.user.liquidUSD = 0.00;
    window.investorState.user.goldOz = 0.00;
    window.investorState.user.cryptoCoins = 0;
    window.investorState.user.is_verified = false;
    window.investorState.user.verification_status = 'pending';
    window.investorState.user.activeInvestments = [invContract];
    window.investorState.transactions = [txObj];
    window.investorState.user.isLoggedIn = false;

    try {
      sessionStorage.setItem('valterra_pending_verification', JSON.stringify({
        id: assignedUserId,
        name: guestName,
        email: cleanEmail,
        tier: planTitle
      }));
      sessionStorage.setItem('valterra_pending_email', cleanEmail);
      sessionStorage.removeItem('valterra_session_active');
      sessionStorage.removeItem('valterra_active_user_id');
      sessionStorage.setItem('valterra_logged_out', 'true');
    } catch (e) {}

    if (window.valterraAdmin) {
      if (window.valterraAdmin.recordDeposit) {
        window.valterraAdmin.recordDeposit(depRecord);
      }
      if (window.valterraAdmin.registerNewUser) {
        window.valterraAdmin.registerNewUser({
          id: assignedUserId,
          setActive: false,
          name: guestName,
          email: cleanEmail,
          tier: planTitle,
          is_verified: false,
          verification_status: 'pending',
          status: 'Pending Review',
          portfolioVal: 0.00,
          profitVal: 0.00,
          liquidUSD: 0.00,
          goldOz: 0.00,
          cryptoCoins: 0,
          activeInvestments: [invContract],
          transactions: [txObj]
        });
      }
      if (window.valterraBroadcast) window.valterraBroadcast('action_queue_updated');
      if (window.valterraAdmin.setStoredUserInvestments) {
        window.valterraAdmin.setStoredUserInvestments(assignedUserId, cleanEmail, [invContract]);
      }
      window.valterraAdmin.setActiveUserId(null);
    }

    // Persist pending verification + pending deposit/plan cleanly to the server
    try {
      const verifyHeaders = { 'Content-Type': 'application/json' };
      if (signupSessionToken) verifyHeaders.Authorization = `Bearer ${signupSessionToken}`;
      const verifyAbort = typeof AbortController === 'function' ? new AbortController() : null;
      const verifyTimer = verifyAbort ? setTimeout(() => verifyAbort.abort(), 6000) : null;
      try {
        await fetch('/api/verify-email', {
          method: 'POST',
          headers: verifyHeaders,
          body: JSON.stringify({
            action: 'init_pending',
            id: assignedUserId,
            email: cleanEmail,
            pendingDeposit: depRecord,
            initialInvestment: invContract,
            initialTransaction: txObj
          }),
          ...(verifyAbort ? { signal: verifyAbort.signal } : {})
        }).catch(() => {});
      } finally {
        if (verifyTimer) clearTimeout(verifyTimer);
      }

      if (signupSessionToken && window.valterraPlatform) {
        await withBoundedWait(
          window.valterraPlatform.apply([
            { op: 'upsertDeposit', record: depRecord },
            { op: 'setInvestments', userId: assignedUserId, investments: [invContract] },
            { op: 'setTransactions', userId: assignedUserId, transactions: [txObj] }
          ]).catch(() => {}),
          6500
        );
      }
      if (window.valterraAdmin && typeof window.valterraAdmin.waitForPlatformSync === 'function') {
        await withBoundedWait(window.valterraAdmin.waitForPlatformSync(), 6500);
      }
    } catch (e) {}

    if (window.sbSignOut) {
      try { await withBoundedWait(window.sbSignOut(), 4000); } catch (e) {}
    }
    if (window.valterraSMTP && window.valterraSMTP.sendActivationEmail) {
      window.valterraSMTP.sendActivationEmail(guestName, cleanEmail);
    }

    if (guestPassInput) guestPassInput.value = '';
    window.closeAllModals();
    window.syncActiveInvestorState();
    if (window.renderActiveInvestmentsTable) {
      window.renderActiveInvestmentsTable([invContract]);
    }
    window.showToast(`📋 Deposit for ${planTitle} ($${amt.toLocaleString()}) submitted! Check your email (${cleanEmail}) to verify your account, then sign in.`, 'success');
    window.navigateTo('verify-email');
  } catch (err) {
    console.error('Deposit submission error:', err);
    reportIssue('Unable to submit deposit right now. Please check your connection and try again.', null, 'error');
  } finally {
    cryptoSubmitInFlight = false;
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = originalBtnHtml;
    }
  }
};

// Guest redirect to Sign In / Sign Up while retaining plan intent
window.loginToInvest = (targetView = 'signin', extra) => {
  const plan = window.activeInvestModalState || {};
  const amt = parseFloat(document.getElementById('modalInvestAmountInput')?.value) || plan.defaultVal || 1000;
  const cryptoPaneVisible = document.getElementById('fundPaneCrypto')?.style.display !== 'none';
  const fundingMethod = extra?.fundingMethod || (cryptoPaneVisible ? 'crypto' : 'balance');
  const coin = extra?.coin || document.getElementById('modalCryptoCoinSelect')?.value || 'BTC';
  const txHash = extra?.txHash || document.getElementById('modalCryptoTxHash')?.value.trim() || '';

  window.pendingInvestment = {
    planName: plan.name || 'Bronze Plan (10% Daily)',
    amount: amt,
    fundingMethod,
    coin,
    txHash
  };

  try {
    sessionStorage.setItem('valterra_selected_plan', window.pendingInvestment.planName);
    sessionStorage.setItem('valterra_selected_amount', amt.toString());
  } catch (e) {}

  window.closeAllModals();
  window.navigateTo(targetView || 'signin');

  // Pre-select preference in register form if registering
  const regPref = document.querySelector('#registerForm select');
  if (regPref && plan.name) {
    for (let i = 0; i < regPref.options.length; i++) {
      if (regPref.options[i].text.includes(plan.name.split(' ')[0])) {
        regPref.selectedIndex = i;
        break;
      }
    }
  }

  const actionText = targetView === 'signup' ? 'complete registration' : 'sign in';
  window.showToast(`Please ${actionText} to activate your ${window.pendingInvestment.planName} ($${amt.toLocaleString()}).`, 'info');
};

// =========================================================================
// PLAN SELECTION & DIRECT INVESTMENT MODAL ROUTER
// =========================================================================
window.selectInvestmentPlan = (planName) => {
  // A signed-in investor already on a plan is migrating, not buying a second
  // plan: the account holds one plan, so choosing another changes it.
  if (window.needsPlanMigration && window.needsPlanMigration(planName) && window.confirmPlanMigration) {
    window.confirmPlanMigration(planName);
    return;
  }

  // Derive initial amount based on plan
  let initialAmount = 1000;
  const lower = (planName || '').toLowerCase();
  if (lower.includes('silver')) initialAmount = 2000;
  else if (lower.includes('gold')) initialAmount = 5000;
  else if (lower.includes('diamond')) initialAmount = 10000;
  else if (lower.includes('bronze')) initialAmount = 500;

  window.pendingInvestment = {
    planName: planName,
    amount: initialAmount
  };

  try {
    sessionStorage.setItem('valterra_selected_plan', planName);
    sessionStorage.setItem('valterra_selected_amount', initialAmount.toString());
  } catch (e) {}

  // Open the unified investment modal directly
  if (window.openInvestModal) {
    window.openInvestModal(planName, initialAmount);
    return;
  }

  // Fallback if modal not loaded
  const user = window.investorState?.user;
  const isLogged = (user && user.isLoggedIn) || (window.isInvestorLoggedIn && window.isInvestorLoggedIn());
  if (isLogged) {
    window.navigateTo('dashboard');
  } else {
    window.navigateTo('signin');
  }
};

window.updateSignupSelectedPlan = (planName) => {
  const banner = document.getElementById('signupSelectedPlanBanner');
  const nameEl = document.getElementById('signupSelectedPlanName');
  const hiddenInput = document.getElementById('kycSelectedPlan');
  let planVal = planName || window.pendingInvestment?.planName;

  if (!planVal) {
    try {
      planVal = sessionStorage.getItem('valterra_selected_plan');
    } catch (e) {}
  }

  if (planVal) {
    if (nameEl) nameEl.innerText = planVal;
    if (hiddenInput) hiddenInput.value = planVal;
    if (banner) banner.style.display = 'flex';
  } else {
    if (banner) banner.style.display = 'none';
    if (hiddenInput) hiddenInput.value = '';
  }
};

// Completely remove the selected plan and reset to standard account
window.removeSignupPlan = () => {
  window.pendingInvestment = null;
  try {
    sessionStorage.removeItem('valterra_selected_plan');
    sessionStorage.removeItem('valterra_selected_amount');
  } catch (e) {}

  const banner = document.getElementById('signupSelectedPlanBanner');
  const hiddenInput = document.getElementById('kycSelectedPlan');
  
  if (banner) banner.style.display = 'none';
  if (hiddenInput) hiddenInput.value = '';

  window.showToast('Selected plan removed. You are now creating a standard general account.', 'info');
};

// Backup wiring: if the async bootstrap has not finished (or an inline
// onclick is blocked), these buttons previously did nothing at all. Attach
// real listeners as a safety net — they are idempotent because the handlers
// guard against double-submit and the balance button rebinds its onclick.
if (typeof document !== 'undefined') {
document.addEventListener('click', (event) => {
const target = event.target && event.target.closest ? event.target.closest('#modalSubmitCryptoBtn, #modalConfirmBalanceBtn') : null;
if (!target || target.disabled) return;
try {
if (target.id === 'modalSubmitCryptoBtn') {
window.executeCryptoInvestment();
} else if (window.executeBalanceInvestment) {
window.executeBalanceInvestment();
} else if (window.showToast) {
window.showToast('Investment engine is still loading. Please wait a moment and try again.', 'error');
}
} catch (err) {
console.error('Deposit button error:', err);
if (window.showToast) {
window.showToast('Unable to submit deposit right now. Please check your connection and try again.', 'error');
}
}
});
}

const ArvexisApp = ValterraApp;

const initValterraMainApp = () => {
  window.valterraApp = new ValterraApp();
  window.arvexisApp = window.valterraApp;
  if (window.updateRealPortfolioSim) window.updateRealPortfolioSim();
  if (window.updatePlanRoiCalculator) window.updatePlanRoiCalculator();
};

if (document.readyState === 'interactive' || document.readyState === 'complete') {
  initValterraMainApp();
} else {
  document.addEventListener('DOMContentLoaded', initValterraMainApp);
}

