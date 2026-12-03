'use client';

import { useEffect } from 'react';
import { createClient } from '@supabase/supabase-js';
import { CLIENT_SCRIPTS } from '../lib/client-scripts.js';

function registerGlobalUiHelpers() {
  if (typeof window === 'undefined') return;

  window.switchAboutTab = function (btn, tabId) {
    document.querySelectorAll('.about-tab-content').forEach((el) => el.classList.remove('active'));
    document.querySelectorAll('.about-pill-tabs .pill-tab-btn').forEach((el) => el.classList.remove('active'));
    const target = document.getElementById(tabId);
    if (target) target.classList.add('active');
    if (btn && btn.classList) btn.classList.add('active');
  };

  window.openWhatsAppChat = function () {
    if (window.Tawk_API && typeof window.Tawk_API.maximize === 'function') {
      window.Tawk_API.maximize();
    } else if (window.navigateTo) {
      window.navigateTo('contact');
    } else {
      window.location.hash = '#contact';
    }
  };

  window.openLiveChat = function () {
    if (window.Tawk_API && typeof window.Tawk_API.maximize === 'function') {
      window.Tawk_API.maximize();
    } else if (window.Tawk_API && typeof window.Tawk_API.toggle === 'function') {
      window.Tawk_API.toggle();
    } else {
      if (window.showToast) {
        window.showToast('Connecting to 24/7 Live Advisor Desk...', 'info');
      }
      injectTawkWidget();
      let checks = 0;
      const chatInterval = setInterval(function () {
        checks += 1;
        if (window.Tawk_API && typeof window.Tawk_API.maximize === 'function') {
          clearInterval(chatInterval);
          window.Tawk_API.maximize();
        } else if (checks > 15) {
          clearInterval(chatInterval);
        }
      }, 300);
    }
  };

  window.handleFooterSubscribe = function () {
    const input = document.getElementById('footerSubscribeEmail');
    if (!input || !input.value.trim() || !input.value.includes('@')) {
      if (window.showToast) {
        window.showToast('Please enter a valid institutional email address.', 'error');
      }
      return;
    }
    const email = input.value.trim();
    input.value = '';
    if (window.showToast) {
      window.showToast(`Subscription confirmed for ${email}. You will receive our Quarterly Sovereign Dispatch.`, 'success');
    }
  };
}

/**
 * Append all runtime scripts in one batch with async=false so browsers download in parallel
 * while preserving strict execution order without a 10-step network waterfall.
 */
function loadScriptsOrderedParallel(sources) {
  const pending = [];
  for (const src of sources) {
    if (document.querySelector(`script[data-valterra-src="${src}"]`)) continue;
    pending.push(
      new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = src;
        script.async = false;
        script.dataset.valterraSrc = src;
        script.onload = () => resolve();
        script.onerror = (err) => reject(err);
        document.body.appendChild(script);
      })
    );
  }
  return Promise.all(pending);
}

function injectTawkWidget() {
  if (typeof window === 'undefined' || document.querySelector('script[data-valterra-tawk="true"]')) {
    return;
  }
  window.Tawk_API = window.Tawk_API || {};
  window.Tawk_LoadStart = new Date();
  const s1 = document.createElement('script');
  s1.async = true;
  s1.src = 'https://embed.tawk.to/6afde1638bab9d3c9ded0c4d/1k7nrgrid';
  s1.charset = 'UTF-8';
  s1.setAttribute('crossorigin', '*');
  s1.dataset.valterraTawk = 'true';
  document.body.appendChild(s1);
}

/**
 * Exposes Supabase SDK + loads runtime scripts without blocking initial SSR paint.
 */
export default function ValterraBootstrap() {
  useEffect(() => {
    if (typeof window === 'undefined') return;

    if (!window.supabase && typeof createClient === 'function') {
      window.supabase = { createClient };
    }

    registerGlobalUiHelpers();

    if (!window.__VALTERRA_BOOT_PROMISE__) {
      window.__VALTERRA_BOOT_PROMISE__ = loadScriptsOrderedParallel(CLIENT_SCRIPTS)
        .then(() => {
          const scheduleIdle = window.requestIdleCallback || ((cb) => setTimeout(cb, 2500));
          scheduleIdle(() => injectTawkWidget(), { timeout: 4000 });
        })
        .catch((err) => {
          console.error('Valterra client bootstrap error:', err);
        });
    }
  }, []);

  return null;
}
