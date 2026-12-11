#!/usr/bin/env bash
set -euo pipefail

# Meridian Finance — LaCie External Drive Turnkey Installer (Linux)
# Scans /media/*/*, /run/media/*/*, and /mnt/* for a mounted LaCie (or external)
# drive, configures Native vs Safe Hybrid mode, builds Meridian, installs a
# systemd user service, and optionally configures Tailscale Serve.

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$REPO_ROOT"

to_lower() {
  printf '%s' "$1" | tr '[:upper:]' '[:lower:]'
}

echo "================================================================"
echo "  Meridian Finance — Linux + LaCie External Drive Setup"
echo "================================================================"
echo "Repository: $REPO_ROOT"
echo ""

# 1. Verify Node.js >= 22
NODE_BIN="$(command -v node || true)"
if [[ -z "$NODE_BIN" ]]; then
  echo "ERROR: Node.js 22 or newer is required, but 'node' was not found."
  echo "Install Node.js 22+ from: https://nodejs.org"
  exit 1
fi

NODE_VERSION="$("$NODE_BIN" -v 2>/dev/null || echo "unknown")"
NODE_MAJOR="$("$NODE_BIN" -p "Number(process.versions.node.split('.')[0])" 2>/dev/null || echo "0")"
if [[ "$NODE_MAJOR" -lt 22 ]]; then
  echo "ERROR: Meridian requires Node.js >= 22 (for built-in node:sqlite)."
  echo "Found $NODE_VERSION at $NODE_BIN."
  echo "Upgrade Node.js from: https://nodejs.org"
  exit 1
fi

NPM_BIN="$(dirname "$NODE_BIN")/npm"
if [[ ! -x "$NPM_BIN" ]]; then
  NPM_BIN="$(command -v npm || true)"
fi
if [[ -z "$NPM_BIN" ]]; then
  echo "ERROR: 'npm' was not found alongside Node.js ($NODE_BIN)."
  exit 1
fi

echo "[1/6] Node.js check passed: $NODE_VERSION ($NODE_BIN)"

# 2. Scan /media/*/*, /run/media/*/*, /mnt/* for mounted drives
shopt -s nullglob
LACIE_DRIVES=()
OTHER_DRIVES=()
SEEN_PATHS="|"

for candidate in /media/*/* /run/media/*/* /mnt/*; do
  [[ -d "$candidate" ]] || continue

  PHYS_PATH="$(cd "$candidate" 2>/dev/null && pwd -P || true)"
  [[ -n "$PHYS_PATH" ]] || continue
  [[ "$PHYS_PATH" == "/" ]] && continue

  # Deduplicate symlinks/bind mounts pointing to same real path
  case "$SEEN_PATHS" in
    *"|${PHYS_PATH}|"*) continue ;;
  esac

  # Ensure this directory is actually a mount point (not an empty local dir on /)
  IS_MOUNTED=0
  if command -v findmnt >/dev/null 2>&1; then
    MNT_TARGET="$(findmnt -no TARGET --target "$PHYS_PATH" 2>/dev/null || true)"
    if [[ "$MNT_TARGET" == "$PHYS_PATH" ]]; then
      IS_MOUNTED=1
    fi
  elif command -v mountpoint >/dev/null 2>&1; then
    if mountpoint -q "$PHYS_PATH"; then
      IS_MOUNTED=1
    fi
  fi
  [[ "$IS_MOUNTED" -eq 1 ]] || continue

  SEEN_PATHS="${SEEN_PATHS}${PHYS_PATH}|"
  DIR_NAME="$(basename "$PHYS_PATH")"
  FS_LABEL="$(findmnt -no LABEL --target "$PHYS_PATH" 2>/dev/null || true)"
  COMBINED_LOWER="$(to_lower "${DIR_NAME} ${FS_LABEL}")"

  if [[ "$COMBINED_LOWER" == *lacie* ]]; then
    LACIE_DRIVES+=("$PHYS_PATH")
  else
    OTHER_DRIVES+=("$PHYS_PATH")
  fi
done
shopt -u nullglob

CANDIDATES=()
if [[ ${#LACIE_DRIVES[@]} -gt 0 ]]; then
  for d in "${LACIE_DRIVES[@]}"; do CANDIDATES+=("$d"); done
fi
if [[ ${#OTHER_DRIVES[@]} -gt 0 ]]; then
  for d in "${OTHER_DRIVES[@]}"; do CANDIDATES+=("$d"); done
fi

if [[ ${#CANDIDATES[@]} -eq 0 ]]; then
  echo ""
  echo "ERROR: No mounted external drive found under /media/*/*, /run/media/*/*, or /mnt/*."
  echo "Plug in and mount your LaCie drive (for example via your desktop file manager or 'udisksctl mount'), then re-run."
  exit 1
fi

DRIVE=""
if [[ ${#LACIE_DRIVES[@]} -eq 1 ]]; then
  DRIVE="${LACIE_DRIVES[0]}"
  echo "[2/6] Detected LaCie mount: $DRIVE"
elif [[ ${#CANDIDATES[@]} -eq 1 ]]; then
  DRIVE="${CANDIDATES[0]}"
  echo "[2/6] Detected external mount: $DRIVE"
else
  echo ""
  echo "[2/6] Multiple mounted drives found:"
  idx=1
  for d in "${CANDIDATES[@]}"; do
    d_name="$(basename "$d")"
    d_fs="$(findmnt -no FSTYPE --target "$d" 2>/dev/null || echo "unknown")"
    d_lbl="$(findmnt -no LABEL --target "$d" 2>/dev/null || true)"
    tag=""
    if [[ "$(to_lower "${d_name} ${d_lbl}")" == *lacie* ]]; then
      tag=" [LaCie]"
    fi
    echo "  $idx) $d ($d_fs)${d_lbl:+ label=\"$d_lbl\"}$tag"
    idx=$((idx + 1))
  done
  while true; do
    read -r -p "Select drive number [1]: " choice
    choice="${choice:-1}"
    if [[ "$choice" =~ ^[0-9]+$ ]] && [[ "$choice" -ge 1 ]] && [[ "$choice" -le ${#CANDIDATES[@]} ]]; then
      DRIVE="${CANDIDATES[$((choice - 1))]}"
      break
    fi
    echo "Please enter a number between 1 and ${#CANDIDATES[@]}."
  done
  echo "Selected drive: $DRIVE"
fi

# Verify write permissions on selected mount
TEST_WRITE="$DRIVE/.meridian-write-test.$$"
if ! touch "$TEST_WRITE" 2>/dev/null; then
  echo ""
  echo "ERROR: Selected mount '$DRIVE' is not writable by user '$(id -un)'."
  echo "Check mount permissions or remount read-write, then re-run."
  exit 1
fi
rm -f "$TEST_WRITE"

# 3. Inspect filesystem via findmnt -no FSTYPE
FSTYPE="$(findmnt -no FSTYPE --target "$DRIVE" 2>/dev/null || echo "unknown")"
FSTYPE_EFFECTIVE="$(to_lower "$FSTYPE")"

if [[ "$FSTYPE_EFFECTIVE" == "fuseblk" ]] || [[ "$FSTYPE_EFFECTIVE" == "fuse" ]]; then
  SRC_DEV="$(findmnt -no SOURCE --target "$DRIVE" 2>/dev/null || true)"
  if [[ -n "$SRC_DEV" ]] && command -v lsblk >/dev/null 2>&1; then
    BLK_FS="$(lsblk -no FSTYPE "$SRC_DEV" 2>/dev/null | head -n 1 || true)"
    if [[ -n "$BLK_FS" ]]; then
      FSTYPE_EFFECTIVE="$(to_lower "$BLK_FS")"
    fi
  fi
fi

STORAGE_MODE=""
case "$FSTYPE_EFFECTIVE" in
  ext4|ext3|xfs|btrfs|ntfs|ntfs3)
    STORAGE_MODE="Native Mode ($FSTYPE_EFFECTIVE)"
    MERIDIAN_DB_PATH="$DRIVE/MeridianData/meridian.sqlite"
    MERIDIAN_KEY_PATH="$DRIVE/MeridianData/.meridian-key"
    MERIDIAN_BACKUP_DIR="$DRIVE/MeridianBackups"
    mkdir -p "$DRIVE/MeridianData" "$DRIVE/MeridianBackups"
    echo "[3/6] Filesystem '$FSTYPE_EFFECTIVE' supports POSIX locking -> Native Mode"
    echo "      Live SQLite DB + vault key + daily backups will reside on '$DRIVE'."
    ;;
  exfat|vfat|msdos|fat32)
    STORAGE_MODE="Safe Hybrid Mode ($FSTYPE_EFFECTIVE)"
    DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}/meridian"
    MERIDIAN_DB_PATH="$DATA_HOME/meridian.sqlite"
    MERIDIAN_KEY_PATH="$DATA_HOME/.meridian-key"
    MERIDIAN_BACKUP_DIR="$DRIVE/MeridianBackups"
    mkdir -p "$DATA_HOME" "$DRIVE/MeridianBackups"
    echo "[3/6] Filesystem '$FSTYPE_EFFECTIVE' detected -> Safe Hybrid Mode (automatic)"
    echo "      Why: Live SQLite WAL requires POSIX locking & atomic durability that exFAT/vfat"
    echo "      cannot guarantee, risking database corruption if unplugged while running."
    echo "      Solution: Live WAL database runs safely at '$DATA_HOME', while daily atomic"
    echo "      SQLite snapshots + vault key backup copy straight to '$MERIDIAN_BACKUP_DIR'."
    ;;
  *)
    STORAGE_MODE="Safe Hybrid Mode ($FSTYPE_EFFECTIVE)"
    DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}/meridian"
    MERIDIAN_DB_PATH="$DATA_HOME/meridian.sqlite"
    MERIDIAN_KEY_PATH="$DATA_HOME/.meridian-key"
    MERIDIAN_BACKUP_DIR="$DRIVE/MeridianBackups"
    mkdir -p "$DATA_HOME" "$DRIVE/MeridianBackups"
    echo "[3/6] Filesystem '$FSTYPE_EFFECTIVE' detected -> Safe Hybrid Mode"
    echo "      Live WAL DB runs in '$DATA_HOME'; snapshots copy to '$MERIDIAN_BACKUP_DIR'."
    ;;
esac

# 4. Update or create .env cleanly (preserving existing user secrets)
ENV_FILE="$REPO_ROOT/.env"
if [[ ! -f "$ENV_FILE" ]]; then
  if [[ -f "$REPO_ROOT/.env.example" ]]; then
    cp "$REPO_ROOT/.env.example" "$ENV_FILE"
  else
    touch "$ENV_FILE"
  fi
fi

"$NODE_BIN" - "$ENV_FILE" \
  "MERIDIAN_HOST=0.0.0.0" \
  "MERIDIAN_DB_PATH=$MERIDIAN_DB_PATH" \
  "MERIDIAN_KEY_PATH=$MERIDIAN_KEY_PATH" \
  "MERIDIAN_BACKUP_DIR=$MERIDIAN_BACKUP_DIR" \
  "MERIDIAN_BACKUP_KEEP=14" <<'NODE_EOF'
const fs = require('node:fs');

const envPath = process.argv[2];
const pairs = process.argv.slice(3);
const updates = new Map();
for (const item of pairs) {
  const eq = item.indexOf('=');
  if (eq > 0) {
    updates.set(item.slice(0, eq), item.slice(eq + 1));
  }
}

const formatEnvValue = (val) => {
  if (/[\s#'"`]/.test(val)) {
    return `"${val.replace(/"/g, '\\"')}"`;
  }
  return val;
};

const existing = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
const lines = existing === '' ? [] : existing.split(/\r?\n/);
if (lines.length > 0 && lines[lines.length - 1] === '') {
  lines.pop();
}

const seen = new Set();
const out = lines.map((line) => {
  const match = line.match(/^(\s*)(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/);
  if (match && updates.has(match[2])) {
    const key = match[2];
    seen.add(key);
    return `${match[1]}${key}=${formatEnvValue(updates.get(key))}`;
  }
  return line;
});

for (const [key, val] of updates.entries()) {
  if (!seen.has(key)) {
    out.push(`${key}=${formatEnvValue(val)}`);
  }
}

fs.writeFileSync(envPath, `${out.join('\n')}\n`, 'utf8');
NODE_EOF

PORT_VAL="$("$NODE_BIN" -e '
const fs = require("node:fs");
const text = fs.readFileSync(process.argv[1], "utf8");
let port = "3001";
for (const raw of text.split(/\r?\n/)) {
  const m = raw.match(/^\s*PORT\s*=\s*(.+?)\s*$/);
  if (m) {
    const v = m[1].replace(/^["'\'']|["'\'']$/g, "").trim();
    if (/^\d+$/.test(v)) port = v;
  }
}
process.stdout.write(port);
' "$ENV_FILE")"

echo "[4/6] Updated .env (preserved existing Plaid/SnapTrade/auth/vault keys)"

# 5. Install dependencies & build
echo "[5/6] Running npm install && npm run build..."
"$NPM_BIN" install
"$NPM_BIN" run build

# 6. Install & enable systemd user service
SYSTEMD_DIR="$HOME/.config/systemd/user"
SERVICE_PATH="$SYSTEMD_DIR/meridian-finance.service"
mkdir -p "$SYSTEMD_DIR"

cat > "$SERVICE_PATH" <<UNIT_EOF
[Unit]
Description=Meridian Personal Finance & Portfolio Server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${REPO_ROOT}
ExecStart=${NODE_BIN} --env-file-if-exists=.env ${REPO_ROOT}/dist/server/index.mjs
Restart=on-failure
RestartSec=5
KillSignal=SIGTERM
TimeoutStopSec=15

[Install]
WantedBy=default.target
UNIT_EOF

SYSTEMD_MSG=""
if command -v systemctl >/dev/null 2>&1; then
  if systemctl --user daemon-reload >/dev/null 2>&1 && systemctl --user enable --now meridian-finance.service >/dev/null 2>&1; then
    systemctl --user restart meridian-finance.service >/dev/null 2>&1 || true
    SYSTEMD_MSG="Enabled and started systemd user service: meridian-finance.service"
  else
    SYSTEMD_MSG="Wrote $SERVICE_PATH, but systemd --user bus is inactive in this shell.
  Start manually with:
    systemctl --user daemon-reload && systemctl --user enable --now meridian-finance.service
  Or run directly:
    npm start"
  fi
else
  SYSTEMD_MSG="Wrote $SERVICE_PATH ('systemctl' not detected in this environment)."
fi

echo "[6/6] $SYSTEMD_MSG"
echo "      Tip: Run 'sudo loginctl enable-linger $(id -un)' so Meridian auto-starts at boot even before desktop login."

# Configure Tailscale Serve if installed
TAILSCALE_BIN="$(command -v tailscale || true)"
TAILSCALE_URL=""
TAILSCALE_MSG=""
if [[ -n "$TAILSCALE_BIN" ]]; then
  if "$TAILSCALE_BIN" serve --bg "$PORT_VAL" >/dev/null 2>&1; then
    TS_DNS="$("$TAILSCALE_BIN" status --json 2>/dev/null | "$NODE_BIN" -e '
      let s = "";
      process.stdin.on("data", (d) => { s += d; });
      process.stdin.on("end", () => {
        try {
          const j = JSON.parse(s);
          const dns = j && j.Self && typeof j.Self.DNSName === "string" ? j.Self.DNSName.replace(/\.$/, "") : "";
          process.stdout.write(dns);
        } catch {}
      });
    ' || true)"
    if [[ -n "$TS_DNS" ]]; then
      TAILSCALE_URL="https://${TS_DNS}"
    else
      TAILSCALE_MSG="Tailscale Serve enabled on port ${PORT_VAL}. Run 'tailscale serve status' to view your https://...ts.net URL."
    fi
  else
    TAILSCALE_MSG="Tailscale CLI found, but 'tailscale serve --bg ${PORT_VAL}' did not succeed (ensure tailscaled is running & authenticated)."
  fi
else
  TAILSCALE_MSG="Tailscale CLI not found. To access privately from your phone ($0/mo):
  1. Install Tailscale: https://tailscale.com/download/linux
  2. Run: sudo tailscale up && tailscale serve --bg ${PORT_VAL}"
fi

echo ""
echo "================================================================"
echo "  Meridian Setup Complete!"
echo "================================================================"
echo "Storage Mode:   $STORAGE_MODE"
echo "Database Path:  $MERIDIAN_DB_PATH"
echo "Vault Key Path: $MERIDIAN_KEY_PATH"
echo "LaCie Backups:  $MERIDIAN_BACKUP_DIR (keep 14 daily snapshots)"
echo "Systemd Unit:   $SERVICE_PATH"
echo ""
echo "Local URL:      http://localhost:${PORT_VAL}"
if [[ -n "$TAILSCALE_URL" ]]; then
  echo "Tailscale URL:  $TAILSCALE_URL  (private HTTPS for iPhone/Android PWA)"
else
  echo "$TAILSCALE_MSG"
fi
echo ""
echo "Safe Unmount / Eject:"
echo "  1. curl -sf -X POST http://127.0.0.1:${PORT_VAL}/api/system/backup/drive-now || true"
echo "  2. systemctl --user stop meridian-finance.service"
echo "  3. sync && umount \"$DRIVE\""
echo "================================================================"
