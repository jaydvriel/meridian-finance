#!/usr/bin/env bash
set -euo pipefail

# Meridian Finance — Safe Stop & Eject LaCie Drive (macOS)
# Double-click before unplugging your LaCie drive so Meridian writes a final
# atomic backup, flushes SQLite WAL on SIGTERM, and cleanly ejects the volume.

export PATH="/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/local/sbin:$PATH"

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
ENV_FILE="$REPO_ROOT/.env"
PLIST_PATH="$HOME/Library/LaunchAgents/com.meridian.finance.plist"

to_lower() {
  printf '%s' "$1" | tr '[:upper:]' '[:lower:]'
}

read_env_val() {
  local key="$1"
  local default_val="$2"
  if [[ ! -f "$ENV_FILE" ]]; then
    printf '%s' "$default_val"
    return
  fi
  local line
  line="$(grep -E "^[[:space:]]*${key}[[:space:]]*=" "$ENV_FILE" | tail -n 1 || true)"
  if [[ -z "$line" ]]; then
    printf '%s' "$default_val"
    return
  fi
  local val="${line#*=}"
  val="$(printf '%s' "$val" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
  val="${val#\"}"
  val="${val%\"}"
  val="${val#\'}"
  val="${val%\'}"
  if [[ -n "$val" ]]; then
    printf '%s' "$val"
  else
    printf '%s' "$default_val"
  fi
}

PORT_VAL="$(read_env_val "PORT" "3001")"
BACKUP_DIR="$(read_env_val "MERIDIAN_BACKUP_DIR" "")"
DB_PATH="$(read_env_val "MERIDIAN_DB_PATH" "")"

echo "================================================================"
echo "  Meridian Finance — Safe Stop & LaCie Eject (macOS)"
echo "================================================================"

# 1. Best-effort final atomic snapshot to the LaCie drive before stopping
echo "[1/4] Triggering final drive backup (best effort)..."
if curl -sf --max-time 20 -X POST "http://127.0.0.1:${PORT_VAL}/api/system/backup/drive-now" >/dev/null 2>&1; then
  echo "      Final backup snapshot completed."
else
  echo "      Backup endpoint did not respond (server stopped or locked); proceeding to safe stop."
fi

# 2. Unload LaunchAgent so SIGTERM flushes SQLite WAL cleanly
echo "[2/4] Stopping Meridian LaunchAgent..."
USER_UID="$(id -u)"
if [[ -f "$PLIST_PATH" ]]; then
  launchctl bootout "gui/$USER_UID/com.meridian.finance" >/dev/null 2>&1 || \
    launchctl bootout "gui/$USER_UID" "$PLIST_PATH" >/dev/null 2>&1 || \
    launchctl unload "$PLIST_PATH" >/dev/null 2>&1 || true
else
  echo "      LaunchAgent plist not found at $PLIST_PATH (checking port directly)."
fi

# 3. Wait up to 10s for port 3001 and server process to exit cleanly
echo "[3/4] Waiting for port ${PORT_VAL} and SQLite WAL flush..."
CLOSED=0
for _ in 1 2 3 4 5 6 7 8 9 10; do
  PORT_OPEN=0
  if command -v lsof >/dev/null 2>&1; then
    if lsof -nP -iTCP:"$PORT_VAL" -sTCP:LISTEN -t >/dev/null 2>&1; then
      PORT_OPEN=1
    fi
  elif curl -sf --max-time 1 "http://127.0.0.1:${PORT_VAL}/api/health" >/dev/null 2>&1; then
    PORT_OPEN=1
  fi

  PROC_RUNNING=0
  if pgrep -f "$REPO_ROOT/dist/server/index.mjs" >/dev/null 2>&1; then
    PROC_RUNNING=1
  fi

  if [[ "$PORT_OPEN" -eq 0 && "$PROC_RUNNING" -eq 0 ]]; then
    CLOSED=1
    break
  fi
  sleep 1
done

if [[ "$CLOSED" -eq 1 ]]; then
  echo "      Meridian server stopped cleanly and closed all database handles."
else
  echo "      WARNING: Port ${PORT_VAL} or Meridian server process is still active after 10s."
  echo "      Check 'lsof -i :${PORT_VAL}' before disconnecting if the disk refuses to eject."
fi

sync || true

# 4. Find the LaCie volume in /Volumes/* (or prompt) and eject
echo "[4/4] Locating LaCie volume to eject..."
DRIVE=""

# Prefer volume configured in MERIDIAN_BACKUP_DIR or MERIDIAN_DB_PATH if mounted
for configured_path in "$BACKUP_DIR" "$DB_PATH"; do
  if [[ "$configured_path" == /Volumes/* ]]; then
    vol_part="${configured_path#/Volumes/}"
    vol_name="${vol_part%%/*}"
    if [[ -n "$vol_name" && -d "/Volumes/$vol_name" ]]; then
      DRIVE="/Volumes/$vol_name"
      break
    fi
  fi
done

if [[ -z "$DRIVE" ]]; then
  shopt -s nullglob
  LACIE_DRIVES=()
  OTHER_DRIVES=()
  for vol in /Volumes/*; do
    [[ -d "$vol" ]] || continue
    if [[ -L "$vol" && "$(readlink "$vol" 2>/dev/null || true)" == "/" ]]; then
      continue
    fi
    PHYS_PATH="$(cd "$vol" 2>/dev/null && pwd -P || true)"
    [[ "$PHYS_PATH" == "/" ]] && continue

    VOL_NAME="$(basename "$vol")"
    case "$VOL_NAME" in
      "Macintosh HD"|"Macintosh HD - Data"|"Recovery"|"Preboot"|"VM"|"Data"|"Update"|"xART"|"iSCPreboot"|"Hardware"|com.apple.TimeMachine*|.timemachine*)
        continue
        ;;
    esac
    if [[ "$(to_lower "$VOL_NAME")" == *lacie* ]]; then
      LACIE_DRIVES+=("$vol")
    else
      OTHER_DRIVES+=("$vol")
    fi
  done
  shopt -u nullglob

  if [[ ${#LACIE_DRIVES[@]} -eq 1 ]]; then
    DRIVE="${LACIE_DRIVES[0]}"
  else
    CANDIDATES=()
    if [[ ${#LACIE_DRIVES[@]} -gt 0 ]]; then
      for d in "${LACIE_DRIVES[@]}"; do CANDIDATES+=("$d"); done
    fi
    if [[ ${#OTHER_DRIVES[@]} -gt 0 ]]; then
      for d in "${OTHER_DRIVES[@]}"; do CANDIDATES+=("$d"); done
    fi

    if [[ ${#CANDIDATES[@]} -eq 0 ]]; then
      echo "No external drive currently mounted in /Volumes. Meridian is stopped."
      exit 0
    elif [[ ${#CANDIDATES[@]} -eq 1 ]]; then
      DRIVE="${CANDIDATES[0]}"
    else
      echo "Multiple mounted volumes found:"
      idx=1
      for d in "${CANDIDATES[@]}"; do
        echo "  $idx) $d"
        idx=$((idx + 1))
      done
      echo "  0) Skip eject (leave drives mounted)"
      while true; do
        read -r -p "Select volume to eject [1]: " choice
        choice="${choice:-1}"
        if [[ "$choice" == "0" ]]; then
          echo "Skipped diskutil eject. Meridian server is safely stopped."
          exit 0
        fi
        if [[ "$choice" =~ ^[0-9]+$ ]] && [[ "$choice" -ge 1 ]] && [[ "$choice" -le ${#CANDIDATES[@]} ]]; then
          DRIVE="${CANDIDATES[$((choice - 1))]}"
          break
        fi
        echo "Please enter 0..${#CANDIDATES[@]}."
      done
    fi
  fi
fi

echo "      Ejecting '$DRIVE'..."
diskutil eject "$DRIVE"

echo ""
echo "================================================================"
echo "  Ejected '$DRIVE' safely!"
echo "  You can now unplug your LaCie drive."
echo ""
echo "  When you plug the drive back in later, restart Meridian with:"
echo "    launchctl bootstrap gui/$(id -u) \"$PLIST_PATH\""
echo "  (Or reboot/log back in — LaunchAgent starts automatically.)"
echo "================================================================"
