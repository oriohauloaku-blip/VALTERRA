# VALTERRA on Railway (moving off Opus)

Railway runs the standard Node/Next.js server (`next start`), so Postgres TCP,
bcrypt, and outbound SMTP sockets all work — unlike Cloudflare Pages Functions,
which restrict those. Mail still goes out via Hostinger SMTP; only the app
host changes. Neon Postgres stays the database.

## 1. Create the service

1. Sign up / log in: https://railway.app
2. **New Project → Deploy from GitHub repo → `VALTERRA`** (select branch `main`).
3. Railway detects Next.js automatically.
   - Build command: `npm run build`
   - Start command: `npm start`
   - Root directory: repo root (leave blank)

No `railway.json` needed — defaults above are correct for this repo.
If you prefer config-as-code, create one with:

```json
{
  "build": { "builder": "NIXPACKS" },
  "deploy": {
    "startCommand": "npm start",
    "healthcheckPath": "/api/auth/me",
    "restartPolicyType": "ON_FAILURE"
  }
}
```

## 2. Environment variables (service → Variables)

Copy values from your local `.env` (never commit them). Add **all** of these —
Railway does not read the repo `.env` file:

| Variable | Value |
|---|---|
| `DATABASE_URL` | Neon pooled connection string (from local `.env`) |
| `DATABASE_URL_UNPOOLED` | Neon unpooled string (from local `.env`) |
| `NEON_AUTH_BASE_URL` | from local `.env` |
| `NEON_AUTH_JWKS_URL` | from local `.env` |
| `NEON_AUTH_COOKIE_SECRET` | from local `.env` |
| `APP_URL` | `https://valterracapitals.com` |
| `NODE_ENV` | `production` |
| `SMTP_HOST` | `smtp.hostinger.com` |
| `SMTP_PORT` | `465` |
| `SMTP_SECURE` | `true` |
| `SMTP_USER` | `info@valterracapitals.com` |
| `SMTP_PASS` | Hostinger mailbox password (from local `.env`) |
| `SMTP_FROM` | `Valterra Capital <info@valterracapitals.com>` |
| `NEXT_PUBLIC_RECAPTCHA_SITE_KEY` | from local `.env` |
| `VITE_RECAPTCHA_SITE_KEY` | from local `.env` |
| `RECAPTCHA_SECRET_KEY` | from local `.env` |

Tip: Railway → Variables → "Reference variables" is not needed; paste values
directly. Variable changes require a redeploy to take effect.

## 3. Deploy

1. Service → Deployments → **Deploy** (or push to `main` — Railway auto-deploys).
2. Wait for the build to go green. First boot runs migrations/checks against Neon.
3. Open the generated `*.up.railway.app` URL and sanity-check:
   - Home page loads, login works.
   - `GET /api/admin/email-diagnostics` (as admin) shows
     `configured: true, missing: []`.
   - Register a throwaway user and confirm the verification email arrives.

## 4. Point the domain at Railway

Do this only **after** step 3 passes — keep Opus live as fallback until then.

1. Railway → your service → **Settings → Networking → Custom Domain** →
   add `valterracapitals.com` (and `www.valterracapitals.com`). Railway gives
   you a CNAME target (e.g. `xxxx.up.railway.app`).
2. At the domain registrar / current DNS host, replace the Opus records:
   - `A` `@` → remove the Opus A record(s); add the Railway target.
   - `CNAME` `www` → Railway target.
   - If Railway instead asks for an A record IP, use exactly what it shows.
3. **Do not touch** MX / SPF / TXT mail records — Hostinger mail
   (`mx1.hostinger.com`, `mx2.hostinger.com`, SPF include) stays as-is.
   DKIM is still missing in hPanel; add it there for delivery quality.
4. Wait for DNS propagation (minutes to a few hours), then confirm
   `https://valterracapitals.com` serves the Railway deployment
   (check the deployment URL in Railway matches, or curl a known API route).

## 5. After cutover

- [ ] New-user verification email arrives from the live Railway URL.
- [ ] Admin settle test: approve a small deposit, balance credits once,
      repeat settle returns `already_settled`.
- [ ] Withdraw an amount, confirm single debit.
- [ ] Only then decommission the Opus project (keep it until mail is proven).

## Local checks before migrating

```bash
npm test            # 98/98 expected
npm run build       # must pass
npm run check:env   # validates .env shape
npm run check:email # verifies SMTP auth + sends checks diagnostics
```
