# Meridian — Personal Finance & Portfolio Tracker

Meridian is a private, local-first Canadian personal finance, budgeting, and portfolio tracking application built with React, Express, TypeScript, and Node's built-in SQLite (`node:sqlite`).

You can run Meridian in two ways:
- **\$0/month Private Local + Tailscale Mode** (`MERIDIAN_AUTH_MODE=local`): Runs on your own computer with optional local PIN lock, reachable privately from your phone anywhere via Tailscale WireGuard HTTPS.
- **24/7 Cloud Deployment (~\$3–\$7/month)** (`MERIDIAN_AUTH_MODE=cloud`): Runs on Fly.io, Railway, or Docker with mandatory strong password authentication (minimum 10 characters), brute-force rate limiting, `HttpOnly` + `Secure` cookies, and HTTPS security headers.

---

## 1. Local Desktop Quickstart

Requires **Node.js 22+** (`node:sqlite` is built in).

```bash
npm install
cp .env.example .env
```

### Development mode (hot reload)
```bash
npm run dev
```
- UI: `http://localhost:5173`
- API: `http://127.0.0.1:3001`

### Production single-process mode
```bash
npm run build
npm start
```
Open `http://127.0.0.1:3001`.

Meridian starts in **Demo Mode** (seeded sample NBC & NBDB data). Switch to **My Real Data** (`live` workspace) from the sidebar/header at any time—the two workspaces are completely isolated.

---

## 2. \$0/month Private Tailscale Hosting + Phone Access

Access Meridian from your phone over an encrypted WireGuard tunnel without opening router ports or paying for cloud hosting:

1. **Build & launch Meridian on your computer listening on all interfaces:**
   ```bash
   npm run build
   npm run start:lan
   ```
   *(Or `npm run dev:lan` during development.)*
   Meridian logs your local URL plus detected **LAN** and **Tailscale (`100.x.y.z`)** IPv4 addresses and active `authMode`.

2. **Install Tailscale on your computer and phone:**
   - Sign into the same Tailscale account on both devices.
   - *(Recommended for iOS/Android PWA install & `Secure` cookies)* Enable HTTPS on your computer's Tailnet URL with Tailscale Serve:
     ```bash
     tailscale serve --bg 3001
     ```
     Tailscale gives you a private `https://<machine-name>.<tailnet>.ts.net` URL that only your devices can open.

3. **Optional PIN or Cloud Password:**
   - In **Settings & Backup → Local Security (PIN Lock)**, you can enable a local PIN, or set `MERIDIAN_AUTH_MODE=cloud` in `.env` to require a 10+ character password.

4. **Turnkey LaCie External Drive Setup + Auto-Boot + Daily Snapshots:**
   - Want Meridian to auto-start on boot and back up daily to a **LaCie external drive** (with automatic APFS/NTFS Native Mode vs. exFAT Safe Hybrid Mode and one-click Safe Eject)? Follow the **[LaCie External Drive Setup Guide](scripts/lacie/LACIE_SETUP.md)** (`scripts/lacie/setup-macos.command`, `setup-windows.bat`, or `setup-linux.sh`).

---

## 3. 24/7 Cloud Deployment (~\$3–\$7/month)

Cloud mode (`MERIDIAN_AUTH_MODE=cloud`, default inside the Docker image) enforces:
- **Mandatory password lock**: All `/api/*` data endpoints return `401 PIN_LOCKED` until authenticated.
- **First-visit bootstrap**: If no password or `MERIDIAN_PASSWORD` env var is configured yet, Meridian locks the app on first visit and prompts you to create a **10+ character password** before any data is accessible.
- **Brute-force protection**: 5 failed sign-in attempts per IP trigger a 15-minute lockout (`429 RATE_LIMITED` + `Retry-After`).
- **HTTPS & Cookie hardening**: `trust proxy`, `Secure` + `HttpOnly` + `SameSite=Lax` session cookies, `Strict-Transport-Security`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, and `Cache-Control: no-store` on `/api/*`.

### Option A: Fly.io (`fly.toml` included)

1. Install `flyctl` and sign in (`fly auth login`).
2. Launch/register the app (keep `fly.toml` settings, region `yyz` Toronto):
   ```bash
   fly launch --no-deploy --copy-config
   ```
3. Create a persistent 1 GB volume for your SQLite database and AES-256-GCM vault key:
   ```bash
   fly volumes create meridian_data --region yyz --size 1
   ```
4. Set a persistent vault encryption key (and optionally an env-managed password):
   ```bash
   fly secrets set MERIDIAN_VAULT_KEY="$(openssl rand -hex 32)"
   # Optional: manage login password via secret instead of in-app bootstrap:
   # fly secrets set MERIDIAN_PASSWORD="your-strong-passphrase-here"
   ```
5. Deploy:
   ```bash
   fly deploy
   ```
   Open `https://<your-app>.fly.dev` and create your initial cloud password (unless `MERIDIAN_PASSWORD` was set).

### Option B: Railway (`railway.json` included)

1. Create a new Railway project from your repository (`railway.json` configures the `Dockerfile` build and `/api/health` healthcheck).
2. Add a **Persistent Volume** mounted at `/data`.
3. In Railway **Variables**, set:
   - `MERIDIAN_VAULT_KEY` = random 64-char hex string (`openssl rand -hex 32`)
   - `MERIDIAN_AUTH_MODE` = `cloud`
   - `MERIDIAN_DB_PATH` = `/data/meridian.sqlite`
   - `MERIDIAN_KEY_PATH` = `/data/.meridian-key`
   - `MERIDIAN_TRUST_PROXY` = `true`
   - *(Optional)* `MERIDIAN_PASSWORD` = strong 10+ char password
4. Generate a public HTTPS domain in Railway Networking settings and open it.

### Option C: Self-Hosted Docker Compose (`docker-compose.yml` included)

```bash
cp .env.example .env
# Edit .env: set MERIDIAN_AUTH_MODE=cloud and a strong MERIDIAN_VAULT_KEY
docker compose up -d --build
```
Data persists in the `meridian_data` Docker volume mounted at `/data`. Put Caddy, Traefik, Nginx, or Cloudflare Tunnel in front of port `3001` for HTTPS.

---

## 4. Install as a Phone App (PWA)

### iPhone / iPad (Safari)
1. Open your Meridian **HTTPS** URL (Tailscale Serve `https://...ts.net` or Fly.io / Railway URL) in **Safari**.
2. Tap the **Share** icon (square with upward arrow).
3. Tap **Add to Home Screen**, confirm the name **Meridian**, and tap **Add**.

### Android (Chrome)
1. Open your Meridian **HTTPS** URL in **Chrome**.
2. Tap the **Install App** button in Meridian's **Settings & Backup → Phone App & Remote Access**, or tap Chrome's **⋮** menu → **Install app** / **Add to Home screen**.
3. Confirm **Install** to launch Meridian full-screen from your home screen.

---

## 5. Connecting Banks, Brokerages & Imports

Go to **Accounts & Sync → Live Sync / Statement Importer**:

- **CSV / OFX Statement Import (No API Keys Required):**
  - Supports **National Bank of Canada (NBC)** CSV & OFX (`nbc_csv`, `nbc_ofx`), **National Bank Direct Brokerage (NBDB)** CSV (`nbdb_csv`), and generic CSV (`generic_csv`).
  - Previews rows, applies categorization rules, and detects duplicates before committing.
- **Plaid (Canadian & US Banking / Credit Cards):**
  - Enter your Plaid `client_id`, `secret`, and environment (`sandbox`, `development`, or `production`) in **Accounts & Sync → Live Sync** (or set `PLAID_ENV` in `.env`).
  - Credentials and access tokens are encrypted at rest with **AES-256-GCM** using your vault key (`MERIDIAN_VAULT_KEY` or `.meridian-key`).
- **SnapTrade (Brokerages like Wealthsimple, Questrade, NBDB, IBKR):**
  - Enter your SnapTrade `clientId` and `consumerKey` in **Accounts & Sync → Live Sync** to launch the SnapTrade brokerage connection portal and sync holdings/activities.

---

## 6. Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3001` | HTTP listen port |
| `MERIDIAN_HOST` | `127.0.0.1` | Bind address (`0.0.0.0` in Docker / `start:lan`) |
| `MERIDIAN_AUTH_MODE` | `local` | `local` (optional PIN) or `cloud` (mandatory 10+ char password) |
| `MERIDIAN_PASSWORD` | *(unset)* | Optional env-managed password; automatically enables `cloud` mode |
| `MERIDIAN_PASSWORD_HASH` | *(unset)* | Optional pre-hashed scrypt password string; automatically enables `cloud` mode |
| `MERIDIAN_ALLOWED_ORIGINS` | *(unset)* | Optional comma-separated CORS allowlist for cross-origin access |
| `MERIDIAN_TRUST_PROXY` | `false` | Set `true` behind reverse proxies (auto-enabled in `cloud` / `production`) |
| `MERIDIAN_DB_PATH` | `./data/meridian.sqlite` | SQLite database file path (`/data/meridian.sqlite` in Docker) |
| `MERIDIAN_KEY_PATH` | `./data/.meridian-key` | Vault key file path (`/data/.meridian-key` in Docker) |
| `MERIDIAN_VAULT_KEY` | *(unset)* | Optional 64-hex / 32-byte base64 / passphrase master vault key |
| `MERIDIAN_BACKUP_DIR` | *(unset)* | Optional external drive (LaCie) directory for daily atomic SQLite snapshots & key backup |
| `MERIDIAN_BACKUP_KEEP` | `14` | Number of daily external-drive SQLite snapshots to keep (`1`–`90`) |
| `PLAID_ENV` | `sandbox` | Default Plaid environment (`sandbox`, `development`, `production`) |

---

## 7. Backups & Verification

- **Backups:** Download a full JSON backup or raw SQLite snapshot anytime from **Settings → Data & Backups**.
- **Tests & Typecheck:**
  ```bash
  npm run typecheck
  npm test
  ```
