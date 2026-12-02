import { getPublicEnv } from '../lib/env.js';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Valterra Capital | Safe Investments in Real Gold & Digital Currency',
  description:
    'Valterra Capital helps everyday savers and families protect and grow their money with real physical gold held in secure Swiss vaults and simple, high-earning digital currency plans.',
  keywords: [
    'Gold Investment',
    'Bitcoin Investment',
    'Physical Gold Vaults',
    'Easy Daily Profits',
    'Retirement Savings',
    'Insured Gold Storage'
  ],
  icons: {
    icon: '/assets/logo-icon.svg'
  }
};

export const viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
  userScalable: true
};

export default function RootLayout({ children }) {
  const pub = getPublicEnv(process.env);
  const bootstrapHeadScript = `
    window.ENV_SUPABASE_URL = ${JSON.stringify(pub.supabaseUrl)};
    window.ENV_SUPABASE_ANON_KEY = ${JSON.stringify(pub.supabasePublishableKey)};
    window.NEXT_PUBLIC_SUPABASE_URL = ${JSON.stringify(pub.supabaseUrl)};
    window.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = ${JSON.stringify(pub.supabasePublishableKey)};
    window.ENV_RECAPTCHA_SITE_KEY = ${JSON.stringify(pub.recaptchaSiteKey)};
    try {
      if (sessionStorage.getItem('valterra_admin_session') === 'true') {
        var st = document.createElement('style');
        st.id = 'admin-auth-fast-persist';
        st.textContent = '#adminAuthScreen{display:none !important;}#adminDashboardScreen{display:grid !important;}';
        document.head.appendChild(st);
      }
    } catch (e) {}
  `;

  return (
    <html lang="en">
      <head>
        <link
          rel="stylesheet"
          href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/css/all.min.css"
        />
        <link rel="stylesheet" href="/css/tokens.css?v=20261202-1" />
        <link rel="stylesheet" href="/css/styles.css?v=20261202-1" />
        <link rel="stylesheet" href="/css/dashboard.css?v=20261202-1" />
        <link rel="stylesheet" href="/css/dashboard-luxury.css?v=20261202-1" />
        <link rel="stylesheet" href="/css/admin-console.css?v=20261202-1" />
        <script dangerouslySetInnerHTML={{ __html: bootstrapHeadScript }} />
        <script
          src={`https://www.google.com/recaptcha/api.js?render=${encodeURIComponent(pub.recaptchaSiteKey)}`}
          async
          defer
        />
      </head>
      <body suppressHydrationWarning>{children}</body>
    </html>
  );
}
