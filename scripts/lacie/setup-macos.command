#!/usr/bin/env bash
set -euo pipefail

# Meridian Finance — LaCie External Drive Turnkey Installer (macOS)
# Double-click this file in Finder (or run from Terminal) to configure
# Native (APFS/HFS+) or Safe Hybrid (exFAT/FAT32) storage, auto-boot LaunchAgent,
# and optional Tailscale HTTPS phone access.

# Include common Homebrew / Node version manager paths when launched from Finder
export PATH="/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/local/sbin:$PATH"
if [[ -d "$HOME/.nvm/versions/node" ]]; then
  LATEST_NVM_NODE="$(ls -1d "$HOME/.nvm/versions/node"/v* 2>/dev/null | sort | tail -n 1 || true)"
  if [[ -n "$LATEST_NVM_NODE" && -d "$LATEST_NVM_NODE/bin" ]]; then
    export PATH="$LATEST_NVM_NODE/bin:$PATH"
  fi
fi
if [[ -d "$HOME/.volta/bin" ]]; then
  export PATH="$HOME/.volta/bin:$PATH"
fi
if [[ -d "$HOME/.fnm/aliases/default/bin" ]]; then
  export PATH="$HOME/.fnm/aliases/default/bin:$PATH"
fi

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$REPO_ROOT"

to_lower() {
  printf '%s' "$1" | tr '[:upper:]' '[:lower:]'
}

xml_escape() {
  printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'
}

echo "================================================================"
echo "  Meridian Finance — macOS + LaCie External Drive Setup"
echo "================================================================"
echo "Repository: $REPO_ROOT"
echo ""

# 1. Verify Node.js >= 22
NODE_BIN="$(command -v node || true)"
if [[ -z "$NODE_BIN" ]]; then
  echo "ERROR: Node.js 22 or newer is required, but 'node' was not found."
  echo "Download and install Node.js 22+ from: https://nodejs.org"
  echo "(Or with Homebrew: brew install node@22)"
  exit 1
fi

NODE_VERSION="$("$NODE_BIN" -v 2>/dev/null || echo "unknown")"
NODE_MAJOR="$("$NODE_BIN" -p "Number(process.versions.node.split('.')[0])" 2>/dev/null || echo "0")"
if [[ "$NODE_MAJOR" -lt 22 ]]; then
  echo "ERROR: Meridian requires Node.js >= 22 (for built-in node:sqlite)."
  echo "Found $NODE_VERSION at $NODE_BIN."
  echo "Please upgrade from: https://nodejs.org (or: brew install node@22)"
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

# 2. Scan /Volumes/* for mounted external drives
shopt -s nullglob
LACIE_DRIVES=()
OTHER_DRIVES=()

for vol in /Volumes/*; do
  [[ -d "$vol" ]] || continue

  # Skip symlinks resolving to / (such as /Volumes/Macintosh HD)
  if [[ -L "$vol" ]]; then
    LINK_TARGET="$(readlink "$vol" 2>/dev/null || true)"
    if [[ "$LINK_TARGET" == "/" ]]; then
      continue
    fi
  fi
  PHYS_PATH="$(cd "$vol" 2>/dev/null && pwd -P || true)"
  if [[ "$PHYS_PATH" == "/" ]]; then
    continue
  fi

  VOL_NAME="$(basename "$vol")"
  case "$VOL_NAME" in
    "Macintosh HD"|"Macintosh HD - Data"|"Recovery"|"Preboot"|"VM"|"Data"|"Update"|"xART"|"iSCPreboot"|"Hardware"|com.apple.TimeMachine*|.timemachine*)
      continue
      ;;
  esac

  VOL_LOWER="$(to_lower "$VOL_NAME")"
  if [[ "$VOL_LOWER" == *lacie* ]]; then
    LACIE_DRIVES+=("$vol")
  else
    OTHER_DRIVES+=("$vol")
  fi
done
shopt -u nullglob

CANDIDATES=()
if [[ ${#LACIE_DRIVES[@]} -gt 0 ]]; then
  for d in "${LACIE_DRIVES[@]}"; do
    CANDIDATES+=("$d")
  done
fi
if [[ ${#OTHER_DRIVES[@]} -gt 0 ]]; then
  for d in "${OTHER_DRIVES[@]}"; do
    CANDIDATES+=("$d")
  done
fi

if [[ ${#CANDIDATES[@]} -eq 0 ]]; then
  echo ""
  echo "ERROR: No external drive found in /Volumes."
  echo "Please plug in your LaCie drive, wait for it to appear in Finder, and run this installer again."
  exit 1
fi

DRIVE=""
if [[ ${#LACIE_DRIVES[@]} -eq 1 ]]; then
  DRIVE="${LACIE_DRIVES[0]}"
  echo "[2/6] Detected LaCie drive: $DRIVE"
elif [[ ${#CANDIDATES[@]} -eq 1 ]]; then
  DRIVE="${CANDIDATES[0]}"
  echo "[2/6] Detected external drive: $DRIVE"
else
  echo ""
  echo "[2/6] Multiple mounted volumes found:"
  idx=1
  for d in "${CANDIDATES[@]}"; do
    d_name="$(basename "$d")"
    d_lower="$(to_lower "$d_name")"
    tag=""
    if [[ "$d_lower" == *lacie* ]]; then
      tag=" [LaCie]"
    fi
    fs_hint="$(diskutil info "$d" 2>/dev/null | awk -F: '/File System Personality/ {gsub(/^[ \t]+/, "", $2); print $2; exit}' || true)"
    if [[ -n "$fs_hint" ]]; then
      echo "  $idx) $d ($fs_hint)$tag"
    else
      echo "  $idx) $d$tag"
    fi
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

# Verify drive is writable
TEST_WRITE="$DRIVE/.meridian-write-test.$$"
if ! touch "$TEST_WRITE" 2>/dev/null; then
  echo ""
  echo "ERROR: Selected drive '$DRIVE' is not writable."
  echo "If it is formatted as NTFS, macOS mounts NTFS read-only by default."
  echo "Format the drive as APFS (Mac-only) or ExFAT (Mac + Windows) in Disk Utility, then re-run."
  exit 1
fi
rm -f "$TEST_WRITE"

# 3. Inspect filesystem via diskutil info
DISK_INFO="$(diskutil info "$DRIVE" 2>/dev/null || true)"
FS_RAW="$(printf '%s\n' "$DISK_INFO" | awk -F: '/File System Personality|Type \(Bundle\)|Name \(User Visible\)/ {print $2}' | tr '\n' ' ')"
FS_LOWER="$(to_lower "$FS_RAW")"
FS_LABEL="$(printf '%s\n' "$DISK_INFO" | awk -F: '/File System Personality/ {gsub(/^[ \t]+/, "", $2); print $2; exit}')"
if [[ -z "$FS_LABEL" ]]; then
  FS_LABEL="$(printf '%s\n' "$DISK_INFO" | awk -F: '/Type \(Bundle\)/ {gsub(/^[ \t]+/, "", $2); print $2; exit}')"
fi
FS_LABEL="${FS_LABEL:-unknown}"

STORAGE_MODE=""
if [[ "$FS_LOWER" == *apfs* ]] || [[ "$FS_LOWER" == *hfs* ]] || [[ "$FS_LOWER" == *"mac os extended"* ]]; then
  STORAGE_MODE="Native Mode ($FS_LABEL)"
  MERIDIAN_DB_PATH="$DRIVE/MeridianData/meridian.sqlite"
  MERIDIAN_KEY_PATH="$DRIVE/MeridianData/.meridian-key"
  MERIDIAN_BACKUP_DIR="$DRIVE/MeridianBackups"
  mkdir -p "$DRIVE/MeridianData" "$DRIVE/MeridianBackups"
  echo "[3/6] Filesystem '$FS_LABEL' supports full POSIX file locking -> Native Mode"
  echo "      Live SQLite DB + vault key + daily backups will reside directly on '$DRIVE'."
elif [[ "$FS_LOWER" == *exfat* ]] || [[ "$FS_LOWER" == *fat32* ]] || [[ "$FS_LOWER" == *ms-dos* ]] || [[ "$FS_LOWER" == *msdos* ]]; then
  STORAGE_MODE="Safe Hybrid Mode ($FS_LABEL)"
  APP_SUPPORT_DIR="$HOME/Library/Application Support/Meridian"
  MERIDIAN_DB_PATH="$APP_SUPPORT_DIR/meridian.sqlite"
  MERIDIAN_KEY_PATH="$APP_SUPPORT_DIR/.meridian-key"
  MERIDIAN_BACKUP_DIR="$DRIVE/MeridianBackups"
  mkdir -p "$APP_SUPPORT_DIR" "$DRIVE/MeridianBackups"
  echo "[3/6] Filesystem '$FS_LABEL' detected -> Safe Hybrid Mode (automatic)"
  echo "      Why: SQLite WAL mode relies on POSIX file locks & atomic durability that exFAT/FAT32"
  echo "      cannot guarantee, risking database corruption if a drive sleeps or is unplugged."
  echo "      Solution: Live WAL database & vault key run safely on your Mac's APFS internal drive,"
  echo "      while daily atomic SQLite snapshots + key backup copy straight to '$MERIDIAN_BACKUP_DIR'."
else
  STORAGE_MODE="Safe Hybrid Mode ($FS_LABEL)"
  APP_SUPPORT_DIR="$HOME/Library/Application Support/Meridian"
  MERIDIAN_DB_PATH="$APP_SUPPORT_DIR/meridian.sqlite"
  MERIDIAN_KEY_PATH="$APP_SUPPORT_DIR/.meridian-key"
  MERIDIAN_BACKUP_DIR="$DRIVE/MeridianBackups"
  mkdir -p "$APP_SUPPORT_DIR" "$DRIVE/MeridianBackups"
  echo "[3/6] Filesystem '$FS_LABEL' detected -> Safe Hybrid Mode"
  echo "      Live WAL DB runs in '$APP_SUPPORT_DIR'; snapshots copy to '$MERIDIAN_BACKUP_DIR'."
fi

# 4. Update or create .env preserving existing secrets/credentials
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

# 5. Install dependencies & build production server + client
echo "[5/6] Running npm install && npm run build..."
"$NPM_BIN" install
"$NPM_BIN" run build

# 6. Write & load LaunchAgent for auto-boot
LAUNCH_AGENTS_DIR="$HOME/Library/LaunchAgents"
LOGS_DIR="$HOME/Library/Logs"
PLIST_PATH="$LAUNCH_AGENTS_DIR/com.meridian.finance.plist"
LOG_PATH="$LOGS_DIR/meridian-finance.log"
mkdir -p "$LAUNCH_AGENTS_DIR" "$LOGS_DIR"

NODE_XML="$(xml_escape "$NODE_BIN")"
REPO_XML="$(xml_escape "$REPO_ROOT")"
ENTRY_XML="$(xml_escape "$REPO_ROOT/dist/server/index.mjs")"
LOG_XML="$(xml_escape "$LOG_PATH")"

cat > "$PLIST_PATH" <<PLIST_EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.meridian.finance</string>
  <key>ProgramArguments</key>
  <array>
    <string>${NODE_XML}</string>
    <string>--env-file-if-exists=.env</string>
    <string>${ENTRY_XML}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${REPO_XML}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${LOG_XML}</string>
  <key>StandardErrorPath</key>
  <string>${LOG_XML}</string>
</dict>
</plist>
PLIST_EOF

USER_UID="$(id -u)"
launchctl bootout "gui/$USER_UID/com.meridian.finance" >/dev/null 2>&1 || \
  launchctl bootout "gui/$USER_UID" "$PLIST_PATH" >/dev/null 2>&1 || \
  launchctl unload "$PLIST_PATH" >/dev/null 2>&1 || true

sleep 1

if ! launchctl bootstrap "gui/$USER_UID" "$PLIST_PATH" >/dev/null 2>&1; then
  launchctl load -w "$PLIST_PATH"
fi
launchctl kickstart -k "gui/$USER_UID/com.meridian.finance" >/dev/null 2>&1 || true

echo "[6/6] Installed & started LaunchAgent: $PLIST_PATH"

# Wait briefly for HTTP healthcheck
for _ in 1 2 3 4 5; do
  if curl -sf --max-time 1 "http://127.0.0.1:${PORT_VAL}/api/health" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

# Configure Tailscale Serve if CLI is installed
TAILSCALE_BIN="$(command -v tailscale || true)"
if [[ -z "$TAILSCALE_BIN" && -x "/Applications/Tailscale.app/Contents/MacOS/Tailscale" ]]; then
  TAILSCALE_BIN="/Applications/Tailscale.app/Contents/MacOS/Tailscale"
fi

TAILSCALE_URL=""
TAILSCALE_MSG=""
if [[ -n "$TAILSCALE_BIN" ]]; then
  if "$TAILSCALE_BIN" status >/dev/null 2>&1; then
    ALREADY_SERVING=0
    if "$TAILSCALE_BIN" serve status 2>/dev/null | grep -Eq "(127\.0\.0\.1|localhost):${PORT_VAL}|:${PORT_VAL}"; then
      ALREADY_SERVING=1
    fi

    SERVE_OK=0
    if [[ "$ALREADY_SERVING" -eq 1 ]]; then
      SERVE_OK=1
    else
      echo "Configuring Tailscale Serve on port ${PORT_VAL} (if Tailscale prints an Enable link below, open it in your browser, or press Ctrl+C to skip)..."
      if "$TAILSCALE_BIN" serve --bg "$PORT_VAL"; then
        SERVE_OK=1
      fi
    fi

    if [[ "$SERVE_OK" -eq 1 ]]; then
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
      TAILSCALE_MSG="Tailscale CLI found, but 'tailscale serve --bg ${PORT_VAL}' did not succeed. Run: $TAILSCALE_BIN serve --bg ${PORT_VAL}"
    fi
  else
    TAILSCALE_MSG="Tailscale is installed, but not signed in/connected yet. Sign in from the menu bar, then run: $TAILSCALE_BIN serve --bg ${PORT_VAL}"
  fi
else
  TAILSCALE_MSG="Tailscale CLI not found. To access privately from your phone anywhere (\$0/mo):
  1. Install Tailscale from https://tailscale.com/download/mac and sign in.
  2. Run: tailscale serve --bg ${PORT_VAL}"
fi

echo ""
echo "================================================================"
echo "  Meridian Setup Complete!"
echo "================================================================"
echo "Storage Mode:   $STORAGE_MODE"
echo "Database Path:  $MERIDIAN_DB_PATH"
echo "Vault Key Path: $MERIDIAN_KEY_PATH"
echo "LaCie Backups:  $MERIDIAN_BACKUP_DIR (keep 14 daily snapshots)"
echo "LaunchAgent:    $PLIST_PATH"
echo "Server Log:     $LOG_PATH"
echo ""
echo "Local URL:      http://localhost:${PORT_VAL}"
if [[ -n "$TAILSCALE_URL" ]]; then
  echo "Tailscale URL:  $TAILSCALE_URL  (private HTTPS for iPhone/Android PWA)"
else
  echo "$TAILSCALE_MSG"
fi
echo ""
echo "Safe Eject Instructions:"
echo "  BEFORE unplugging your LaCie drive, double-click:"
echo "    $REPO_ROOT/scripts/lacie/safe-eject-macos.command"
echo "  (Triggers a final drive snapshot, flushes SQLite WAL cleanly, and ejects the volume.)"
echo "================================================================"
