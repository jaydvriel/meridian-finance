# Meridian — LaCie External Drive Setup Guide

Run Meridian privately on your own computer with **automatic daily SQLite + vault key backups to your LaCie external drive**, **auto-boot at login**, **$0/month Tailscale HTTPS phone access**, and **one-click Safe Eject**.

---

## How Automatic Filesystem Detection Works

You do **not** need to reformat a brand-new LaCie drive to use Meridian safely. Each platform installer automatically detects your LaCie drive's filesystem and selects the safest storage architecture:

| Platform | Filesystem on LaCie | Mode Chosen | Where Live DB & Key Run | Where Backups Go |
| --- | --- | --- | --- | --- |
| **macOS** | `APFS` or `HFS+` (`Mac OS Extended`) | **Native Mode** | `<LaCie>/MeridianData/` | `<LaCie>/MeridianBackups/` |
| **macOS** | `ExFAT` or `FAT32` (`MS-DOS`) | **Safe Hybrid Mode** | `~/Library/Application Support/Meridian/` | `<LaCie>/MeridianBackups/` |
| **Windows** | `NTFS` | **Native Mode** | `<Drive>:\MeridianData\` | `<Drive>:\MeridianBackups\` |
| **Windows** | `exFAT` or `FAT32` | **Safe Hybrid Mode** | `%LOCALAPPDATA%\Meridian\` | `<Drive>:\MeridianBackups\` |
| **Linux** | `ext4` / `xfs` / `btrfs` / `ntfs` | **Native Mode** | `<Mount>/MeridianData/` | `<Mount>/MeridianBackups/` |
| **Linux** | `exfat` / `vfat` | **Safe Hybrid Mode** | `~/.local/share/meridian/` | `<Mount>/MeridianBackups/` |

> **Why Safe Hybrid Mode for exFAT / FAT32?**
> SQLite in `WAL` (Write-Ahead Logging) mode relies on POSIX/byte-range file locking and crash-safe journaling that `exFAT` and `FAT32` cannot guarantee. Putting a live `WAL` database on an exFAT USB drive risks database corruption if your computer sleeps or the cable is bumped. In **Safe Hybrid Mode**, the live database runs on your computer's internal drive while Meridian automatically writes daily atomic SQLite snapshots (`VACUUM INTO` → `meridian-backup-YYYY-MM-DD-HHmmss.sqlite`) and your vault key backup (`meridian-key.backup`) straight to your LaCie drive (retaining the newest **14** backups by default via `MERIDIAN_BACKUP_KEEP=14`).

*(Optional: If you want 100% Native Mode on a Mac-only drive, you can format the LaCie drive as `APFS` in Disk Utility — or `NTFS` on Windows — before running the installer.)*

---

## Step 1: Plug In Your LaCie Drive & Run the Installer

Ensure **Node.js 22+** is installed ([nodejs.org](https://nodejs.org)), plug in your LaCie drive, and run the installer for your OS:

### macOS
1. Open the repository folder in Finder.
2. Double-click **`scripts/lacie/setup-macos.command`** (if Gatekeeper prompts on first launch, right-click → **Open**).
3. If multiple external volumes are mounted, pick your LaCie drive (drives matching `LaCie` are prioritized automatically).
4. The script installs dependencies, builds Meridian, updates `.env` (preserving any existing Plaid/SnapTrade/auth secrets), loads `~/Library/LaunchAgents/com.meridian.finance.plist` so Meridian auto-starts on login, and configures Tailscale Serve if installed.

### Windows
1. Open the repository folder in File Explorer.
2. Double-click **`scripts/lacie/setup-windows.bat`** (which runs `setup-windows.ps1`).
3. If multiple external drives are attached, choose your LaCie drive letter.
4. The script installs dependencies, builds Meridian, updates `.env` (preserving existing keys), registers and starts the **`MeridianFinanceServer`** Windows Scheduled Task (running silently in the background at logon/startup), and configures Tailscale Serve if installed.

### Linux
1. Mount your LaCie drive (for example under `/media/$USER/LaCie`, `/run/media/$USER/LaCie`, or `/mnt/lacie`).
2. Run:
   ```bash
   ./scripts/lacie/setup-linux.sh
   ```
3. The script installs dependencies, builds Meridian, updates `.env`, enables `~/.config/systemd/user/meridian-finance.service`, and prints the `sudo loginctl enable-linger "$USER"` command so Meridian starts on boot even before desktop login.

---

## Step 2: Private Phone Access via Tailscale ($0/mo)

Access Meridian on your iPhone or Android phone over an encrypted WireGuard tunnel with **no open router ports and no cloud hosting fees**:

1. **Install Tailscale on your computer and phone** from [tailscale.com](https://tailscale.com/download) and sign into the same Tailscale account on both devices.
2. If Tailscale wasn't already installed when you ran Step 1, enable private HTTPS once on your computer:
   ```bash
   tailscale serve --bg 3001
   ```
   Check your private URL anytime with `tailscale serve status` — it looks like:
   ```text
   https://<your-computer-name>.<your-tailnet>.ts.net
   ```
3. **Install Meridian on your phone's Home Screen (PWA):**
   - **iPhone / iPad (Safari):** Open your `https://...ts.net` URL → tap **Share** → **Add to Home Screen**.
   - **Android (Chrome):** Open your `https://...ts.net` URL → tap **Settings & Backup → Install App** (or Chrome's **⋮** menu → **Install app**).
4. *(Optional)* Enable a local PIN in **Settings & Backup → Local Security (PIN Lock)**, or set `MERIDIAN_AUTH_MODE=cloud` in `.env` for a mandatory 10+ character password.

---

## Step 3: Safe Eject Before Unplugging Your LaCie Drive

Always stop Meridian cleanly before unplugging your LaCie drive (especially in **Native Mode**, where the live SQLite database sits directly on the drive, and also in **Safe Hybrid Mode** so a final backup finishes cleanly):

### macOS
Double-click **`scripts/lacie/safe-eject-macos.command`**:
- Triggers a final drive snapshot (`POST /api/system/backup/drive-now`).
- Unloads `com.meridian.finance` so `SIGTERM` checkpoints and truncates the SQLite WAL file.
- Waits for port `3001` to close and runs `diskutil eject` on your LaCie drive.

### Windows
Double-click **`scripts/lacie/safe-stop-windows.bat`**:
- Triggers a final drive snapshot (`POST /api/system/backup/drive-now`).
- Stops the `MeridianFinanceServer` scheduled task and Node process cleanly, then flushes the drive write cache.
- Click the **Safely Remove Hardware and Eject Media** icon in your Windows system tray to eject the drive.

### Linux
Run before unmounting:
```bash
curl -sf -X POST http://127.0.0.1:3001/api/system/backup/drive-now || true
systemctl --user stop meridian-finance.service
sync && udisksctl unmount -b /dev/<your-lacie-partition>
```

---

## Checking Status & Restoring from a LaCie Backup

- **In-app Drive Backup Status & Manual Trigger:** Open **Settings & Backup → Backups & Portability → External Drive Auto-Backup (LaCie)** to verify whether the drive is connected, check the last snapshot timestamp, or click **Backup to Drive Now**.
- **What gets saved to `MeridianBackups`:**
  - `meridian-backup-YYYY-MM-DD-HHmmss.sqlite` — standalone atomic SQLite snapshot (`VACUUM INTO`, no `-wal`/`-shm` companion files needed).
  - `meridian-key.backup` — copy of your AES-256-GCM `.meridian-key` vault key so encrypted Plaid/SnapTrade tokens remain decryptable on a replacement computer.
- **Restoring onto a new computer:**
  1. Clone/copy Meridian, install Node.js 22+, and copy your chosen `meridian-backup-*.sqlite` to `MERIDIAN_DB_PATH` (as `meridian.sqlite`) and `meridian-key.backup` to `MERIDIAN_KEY_PATH` (as `.meridian-key`, `chmod 600` on macOS/Linux).
  2. Re-run the Step 1 setup script (or `npm install && npm run build && npm start`).

---

## Updating Meridian

### macOS (1-Click Updater)
Double-click **`scripts/lacie/update-macos.command`** (you can make a Desktop shortcut via **Right-click → Make Alias**):
- Triggers a pre-update LaCie backup snapshot (`drive-now`).
- Pulls updates via `git` (if cloned), downloads via `MERIDIAN_GITHUB_TOKEN` (if configured), or opens GitHub's latest ZIP download in your browser and safely syncs files into your folder.
- Preserves `.env`, `node_modules`, `data/`, your live SQLite database, vault key, `.meridian-last-commit`, and LaCie backups untouched.
- Runs `npm install && npm run build`, restarts `com.meridian.finance`, and verifies `/api/health`.

### macOS Automatic Background Updates (Zero Terminal)
Run **`scripts/lacie/enable-autoupdate-macos.command`** once in Terminal (`bash ` + drag into Terminal):
- Saves a read-only GitHub Fine-Grained token (`Contents: Read-only` on `meridian-finance`) in `.env` (`chmod 600`).
- Installs `~/Library/LaunchAgents/com.meridian.finance.autoupdate.plist` to poll GitHub every **15 minutes** automatically.
- Whenever new commits land on `main`, **`auto-update-macos.sh`** backs up to your LaCie drive, syncs updated code cleanly, rebuilds, and restarts Meridian. Logs are stored in `~/Library/Logs/meridian-autoupdate.log`.
- Turn it off anytime with:
  ```bash
  bash scripts/lacie/enable-autoupdate-macos.command --disable
  ```

### Built-In Daily Bank & Brokerage Auto-Sync
Meridian automatically runs a background sync cycle every **24 hours** (configurable to `6h`, `12h`, or `24h` in **Accounts & Sync → Connected Institutions**) for all connected **Plaid** and **SnapTrade** accounts in live workspaces, refreshing Bank of Canada FX rates and ETF/stock quotes automatically. Connections marked `needs_reauth` are skipped until you complete a 2FA refresh.

