<br>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-white.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/logo.svg">
    <img alt="Valterra Capital" src="assets/logo.svg" width="400">
  </picture>
</p>

<p align="center">
  <strong>Institutional Physical Gold & Digital Asset Wealth Management</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Platform-Web-0C4533?style=flat-square" alt="Platform" />
  &nbsp;
  <img src="https://img.shields.io/badge/Custody-100%25%20Allocated%20LBMA-D4AF37?style=flat-square" alt="Custody" />
  &nbsp;
  <img src="https://img.shields.io/badge/Status-Production%20Ready-10B981?style=flat-square" alt="Status" />
  &nbsp;
  <img src="https://img.shields.io/badge/Build-Next.js%2016-000000?style=flat-square&logo=nextdotjs&logoColor=white" alt="Build" />
</p>

<br>

---

<br>

## Overview

**Valterra Capital** is an institutional wealth management web platform uniting **100% allocated LBMA physical gold bullion vaults** with **air-gapped cryptocurrency treasury custody**.

Built for sovereign family offices and accredited investors, the platform provides automated daily compounding yields, real-time portfolio management, and direct bailment ownership.

<br>

---

<br>

## Key Features

* **Physical Gold Bullion**: 100% segregated, unencumbered Swiss vaulting (Valcambi, PAMP, Argor-Heraeus) with doorstep insured delivery options.
* **Institutional Crypto Custody**: Air-gapped cold-storage Bitcoin and Ethereum treasury allocations with multi-signature security.
* **Daily Compounding Yields**: Tiered daily investment plans (Bronze, Silver, Gold, and Diamond) with instant automated payouts.
* **Investor Vault Dashboard**: Real-time portfolio valuation, interactive 60fps performance charts, and multi-asset deposit rails (BTC, ETH, USDT).
* **Super Admin Console**: Centralized ledger to manage user accounts, deposit addresses, KYC verification, and transaction approvals.

<br>

---

<br>

## Investment Plans

| Tier | Daily Return | Capital Range | Payout |
| :--- | :---: | :---: | :--- |
| **Bronze** | **10% Daily** | $500 – $1,999 | Automated Daily |
| **Silver** | **15% Daily** | $2,000 – $4,999 | Automated Daily |
| **Gold** | **18% Daily** | $5,000 – $9,999 | Automated Daily |
| **Diamond** | **20% Daily** | $10,000+ Unlimited | Automated Daily |

<br>

---

<br>

## Quick Start

### 1. Clone & Install

```bash
git clone https://github.com/oriohauloaku-blip/VALTERRA.git
cd VALTERRA
npm install
```

<br>

### 2. Configure the environment

```bash
cp .env.example .env
```

Fill in `.env`:

| Variable | Purpose |
| :--- | :--- |
| `DATABASE_URL` | PostgreSQL connection string. On Neon use the **pooled** (`-pooler`) host. |
| `APP_URL` | Public origin, used to build verification and reset links. |
| `SMTP_*` | Outbound email. Leave `SMTP_HOST` empty in development and links are logged to the console. |
| `NEXT_PUBLIC_RECAPTCHA_SITE_KEY` / `RECAPTCHA_SECRET_KEY` | Google reCAPTCHA v3. |


<br>

### 3. Create the schema and an administrator

```bash
npm run db:migrate
ADMIN_EMAIL=you@example.com ADMIN_PASSWORD='at-least-8-chars' npm run db:seed-admin
npm run check:env
```

<br>

### 4. Run the development server

```bash
npm run dev
```

> Opens the local development preview at `http://localhost:3000`.

<br>

### 5. Build for production

```bash
npm run build
npm start
```

<br>

---

<br>

## Architecture

| Layer | Choice |
| :--- | :--- |
| Framework | Next.js 16 App Router (`app/[[...slug]]/page.js` renders the shell) |
| Database | PostgreSQL 14+ (Neon / serverless), accessed with `pg` |
| Auth | Email + password (bcrypt) with opaque server-side sessions (httpOnly cookie / bearer token) |
| Sessions | Random token, SHA-256 hashed at rest, delivered as an httpOnly cookie and as a bearer token |
| Email | Nodemailer over SMTP; links are logged to the console when SMTP is unset |
| Access control | Enforced in the server handlers (`server/core.js`), not in the database |

### Layout

```
app/api/            Next.js route handlers (auth, profile, wallets, transactions, admin)
server/             Shared handlers: core, admin-users, wallet, verify-email, store, state
lib/                db, auth, email, env, http, user
db/schema.sql       Idempotent PostgreSQL schema
scripts/            migrate, seed-admin, check-env
public/js/          Browser runtime (backend-client.js is the API layer)
tests/              node:test suites with an in-memory fake db
```

### Authentication flows

* **Email + password** — `POST /api/auth/register` creates the account and emails a verification link; `POST /api/auth/login` issues a session once the address is verified.
* **Password reset** — `POST /api/auth/forgot-password` emails a single-use token; `POST /api/auth/reset-password` consumes it.

<br>

---

<br>

## Demo Credentials

There are no seeded demo accounts. Create the administrator with `npm run db:seed-admin`, then register investors through the sign-up form.

<br>

---

<br>

## License

© 2026 Valterra Capital Management AG. All rights reserved.  
*"Investing in What Matters"* is a registered trademark of Valterra Capital.

# VALTERRA
