#!/usr/bin/env bash
set -euo pipefail

# Meridian Finance — 1-Click Updater (macOS)
# Double-click this file in Finder (or run from Terminal) to back up your data,
# install the latest Meridian update while keeping .env, database, vault keys,
# and LaCie backups 100% untouched, rebuild, and restart the background server.

TMP_DIR=""
cleanup_tmp() {
  if [[ -n "$TMP_DIR" && -d "$TMP_DIR" ]]; then
    rm -rf "$TMP_DIR"
  fi
}
trap cleanup_tmp EXIT

read_env_val() {
  local env_file="$1"
  local key="$2"
  local default_val="$3"
  if [[ ! -f "$env_file" ]]; then
    printf '%s' "$default_val"
    return
  fi
  local line
  line="$(grep -E "^[[:space:]]*${key}[[:space:]]*=" "$env_file" | tail -n 1 || true)"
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

get_mtime_epoch() {
  local target="$1"
  stat -f '%m' "$target" 2>/dev/null || stat -c '%Y' "$target" 2>/dev/null || echo "0"
}

format_mtime() {
  local target="$1"
  local epoch="$2"
  stat -f '%Sm' -t '%Y-%m-%d %H:%M' "$target" 2>/dev/null || date -d "@$epoch" '+%Y-%m-%d %H:%M' 2>/dev/null || echo "unknown time"
}

find_latest_download() {
  local downloads_dir="$1"
  local repo_real="$2"
  local best_path=""
  local best_mtime="0"
  local item item_real base mtime

  [[ -d "$downloads_dir" ]] || return 0

  shopt -s nullglob
  for item in "$downloads_dir"/meridian-finance-main*; do
    [[ -e "$item" ]] || continue
    base="$(basename "$item")"
    case "$base" in
      *.crdownload|*.download|*.part|*.tmp)
        continue
        ;;
    esac

    if [[ -d "$item" ]]; then
      [[ -f "$item/package.json" ]] || continue
    elif [[ -f "$item" && "$item" == *.zip ]]; then
      :
    else
      continue
    fi

    item_real="$(cd "$(dirname "$item")" 2>/dev/null && pwd -P)/$(basename "$item")"
    if [[ "$item_real" == "$repo_real" ]]; then
      continue
    fi

    mtime="$(get_mtime_epoch "$item")"
    if [[ "$mtime" -ge "$best_mtime" ]]; then
      best_mtime="$mtime"
      best_path="$item"
    fi
  done
  shopt -u nullglob

  printf '%s' "$best_path"
}

main() {
  export PATH="/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/local/sbin:$PATH"
  if [[ -d "$HOME/.nvm/versions/node" ]]; then
    local latest_nvm
    latest_nvm="$(ls -1d "$HOME/.nvm/versions/node"/v* 2>/dev/null | sort | tail -n 1 || true)"
    if [[ -n "$latest_nvm" && -d "$latest_nvm/bin" ]]; then
      export PATH="$latest_nvm/bin:$PATH"
    fi
  fi
  if [[ -d "$HOME/.volta/bin" ]]; then
    export PATH="$HOME/.volta/bin:$PATH"
  fi
  if [[ -d "$HOME/.fnm/aliases/default/bin" ]]; then
    export PATH="$HOME/.fnm/aliases/default/bin:$PATH"
  fi

  local script_dir repo_root repo_real env_file plist_path port_val
  script_dir="$(cd "$(dirname "$0")" && pwd)"
  repo_root="$(cd "$script_dir/../.." && pwd)"
  repo_real="$(cd "$repo_root" && pwd -P)"
  env_file="$repo_root/.env"
  plist_path="$HOME/Library/LaunchAgents/com.meridian.finance.plist"
  port_val="$(read_env_val "$env_file" "PORT" "3001")"

  echo "================================================================"
  echo "  Meridian Finance — 1-Click Updater (macOS)"
  echo "================================================================"
  echo "App Folder: $repo_root"
  echo ""

  local node_bin node_version node_major npm_bin
  node_bin="$(command -v node || true)"
  if [[ -z "$node_bin" ]]; then
    echo "ERROR: Node.js 22 or newer was not found."
    echo "On macOS 12 (Monterey), install Node.js 22 (.pkg) from:"
    echo "  https://nodejs.org/dist/latest-v22.x/"
    exit 1
  fi

  node_version="$("$node_bin" -v 2>/dev/null || echo "unknown")"
  node_major="$("$node_bin" -p "Number(process.versions.node.split('.')[0])" 2>/dev/null || echo "0")"
  if [[ "$node_major" -lt 22 ]]; then
    echo "ERROR: Meridian requires Node.js >= 22 (found $node_version at $node_bin)."
    echo "On macOS 12 (Monterey), install Node.js 22 (.pkg) from:"
    echo "  https://nodejs.org/dist/latest-v22.x/"
    exit 1
  fi

  npm_bin="$(dirname "$node_bin")/npm"
  if [[ ! -x "$npm_bin" ]]; then
    npm_bin="$(command -v npm || true)"
  fi
  if [[ -z "$npm_bin" ]]; then
    echo "ERROR: 'npm' was not found alongside Node.js ($node_bin)."
    exit 1
  fi

  # [1/5] Pre-update LaCie backup (best effort)
  echo "[1/5] Triggering pre-update LaCie backup (best effort)..."
  if curl -sf --max-time 20 -X POST "http://127.0.0.1:${port_val}/api/system/backup/drive-now" >/dev/null 2>&1; then
    echo "      Saved a fresh backup snapshot before updating."
  else
    echo "      Server was not running or PIN-locked; continuing safely (existing backups untouched)."
  fi

  # [2/5] Get latest Meridian code (git clone, GitHub token tarball, or GitHub ZIP)
  echo "[2/5] Getting latest Meridian code..."
  local github_repo github_branch github_token zip_url downloads_dir candidate src_dir need_download answer pulled_sha=""
  github_repo="${MERIDIAN_GITHUB_REPO:-$(read_env_val "$env_file" "MERIDIAN_GITHUB_REPO" "jaydvriel/meridian-finance")}"
  github_branch="${MERIDIAN_GITHUB_BRANCH:-$(read_env_val "$env_file" "MERIDIAN_GITHUB_BRANCH" "main")}"
  github_token="$(read_env_val "$env_file" "MERIDIAN_GITHUB_TOKEN" "")"
  zip_url="https://github.com/${github_repo}/archive/refs/heads/${github_branch}.zip"
  downloads_dir="$HOME/Downloads"

  if [[ -d "$repo_root/.git" ]] && { xcode-select -p >/dev/null 2>&1 || git --version >/dev/null 2>&1; }; then
    echo "      Git repository detected — pulling latest changes from origin/${github_branch}..."
    git -C "$repo_root" pull --ff-only origin "$github_branch"
  else
    if ! command -v rsync >/dev/null 2>&1; then
      echo "ERROR: 'rsync' is required to sync downloaded updates safely."
      exit 1
    fi

    src_dir=""

    if [[ -n "$github_token" ]] && command -v tar >/dev/null 2>&1; then
      echo "      Downloading latest release directly from GitHub (${github_repo}@${github_branch})..."
      TMP_DIR="$(mktemp -d)"
      local tarball_url="https://api.github.com/repos/${github_repo}/tarball/${github_branch}"
      local tarball_path="$TMP_DIR/release.tar.gz"
      local extract_dir="$TMP_DIR/extracted"
      mkdir -p "$extract_dir"

      pulled_sha="$(curl -sfL --max-time 20 \
        -H "Accept: application/vnd.github.sha" \
        -H "User-Agent: meridian-updater/1.0" \
        -H "Authorization: Bearer ${github_token}" \
        "https://api.github.com/repos/${github_repo}/commits/${github_branch}" 2>/dev/null | tr -d '\r\n[:space:]' || true)"

      if curl -sfL --max-time 90 \
        -H "Accept: application/vnd.github+json" \
        -H "User-Agent: meridian-updater/1.0" \
        -H "Authorization: Bearer ${github_token}" \
        "$tarball_url" -o "$tarball_path"; then
        tar -xzf "$tarball_path" -C "$extract_dir"
        local sub
        for sub in "$extract_dir"/*; do
          if [[ -d "$sub" && -f "$sub/package.json" ]]; then
            src_dir="$sub"
            break
          fi
        done
      else
        echo "      Direct GitHub tarball download failed; falling back to ~/Downloads ZIP..."
        src_dir=""
      fi
    fi

    if [[ -z "$src_dir" ]]; then
      candidate="$(find_latest_download "$downloads_dir" "$repo_real")"
      need_download=0

      if [[ -n "$candidate" ]]; then
        local c_mtime c_when c_name
        c_mtime="$(get_mtime_epoch "$candidate")"
        c_when="$(format_mtime "$candidate" "$c_mtime")"
        c_name="$(basename "$candidate")"
        echo "      Found in ~/Downloads: $c_name (modified $c_when)"
        answer=""
        read -r -p "      Press [Enter] to install it, or type 'd' + Enter to download a fresh ZIP from GitHub first: " answer || true
        case "$answer" in
          d|D)
            need_download=1
            ;;
        esac
      else
        need_download=1
      fi

      if [[ "$need_download" -eq 1 ]]; then
        if command -v open >/dev/null 2>&1; then
          open "$zip_url" || true
        fi
        echo ""
        echo "      Your browser is downloading the latest Meridian ZIP to ~/Downloads."
        echo "      (URL: $zip_url)"
        read -r -p "      Wait 2-3 seconds for the download to finish, then press [Enter] here... " _ || true
        candidate="$(find_latest_download "$downloads_dir" "$repo_real")"
      fi

      if [[ -z "$candidate" ]]; then
        echo ""
        echo "ERROR: No 'meridian-finance-main' ZIP or folder found in $downloads_dir."
        echo "Download it manually from: $zip_url"
        echo "Then double-click update-macos.command again."
        exit 1
      fi

      if [[ -f "$candidate" && "$candidate" == *.zip ]]; then
        TMP_DIR="$(mktemp -d)"
        echo "      Extracting $(basename "$candidate")..."
        if command -v ditto >/dev/null 2>&1; then
          ditto -xk "$candidate" "$TMP_DIR"
        elif command -v unzip >/dev/null 2>&1; then
          unzip -q "$candidate" -d "$TMP_DIR"
        else
          echo "ERROR: Neither 'ditto' nor 'unzip' was found to extract $candidate."
          exit 1
        fi

        if [[ -f "$TMP_DIR/package.json" ]]; then
          src_dir="$TMP_DIR"
        else
          local sub
          for sub in "$TMP_DIR"/*; do
            if [[ -d "$sub" && -f "$sub/package.json" ]]; then
              src_dir="$sub"
              break
            fi
          done
        fi
      elif [[ -d "$candidate" ]]; then
        src_dir="$candidate"
      fi

      if [[ -z "$src_dir" || ! -f "$src_dir/package.json" || ! -d "$src_dir/server" || ! -d "$src_dir/client" ]]; then
        echo "ERROR: Extracted update folder does not look like a valid Meridian package ($candidate)."
        exit 1
      fi
    fi

    echo "      Syncing updated app files (preserving .env, node_modules, and data)..."
    rsync -a --checksum --delete \
      --exclude='/.env' \
      --exclude='/.git' \
      --exclude='/node_modules' \
      --exclude='/data' \
      --exclude='*.sqlite*' \
      --exclude='.meridian-key' \
      --exclude='/.meridian-last-commit' \
      "$src_dir/" "$repo_root/"
  fi

  chmod +x "$repo_root"/scripts/lacie/*.command "$repo_root"/scripts/lacie/*.sh 2>/dev/null || true

  if [[ "$pulled_sha" =~ ^[0-9a-fA-F]{40}$ ]]; then
    printf '%s\n' "$(printf '%s' "$pulled_sha" | tr '[:upper:]' '[:lower:]')" > "$repo_root/.meridian-last-commit"
  fi

  # [3/5] Install dependencies & build
  echo "[3/5] Installing dependencies & building Meridian ($node_version)..."
  cd "$repo_root"
  "$npm_bin" install
  "$npm_bin" run build

  # [4/5] Restart Meridian LaunchAgent
  echo "[4/5] Restarting Meridian background service..."
  local user_uid
  user_uid="$(id -u)"
  if [[ -f "$plist_path" ]]; then
    if ! launchctl kickstart -k "gui/$user_uid/com.meridian.finance" >/dev/null 2>&1; then
      launchctl bootout "gui/$user_uid/com.meridian.finance" >/dev/null 2>&1 || \
        launchctl bootout "gui/$user_uid" "$plist_path" >/dev/null 2>&1 || \
        launchctl unload "$plist_path" >/dev/null 2>&1 || true
      sleep 1
      if ! launchctl bootstrap "gui/$user_uid" "$plist_path" >/dev/null 2>&1; then
        launchctl load -w "$plist_path"
      fi
      launchctl kickstart -k "gui/$user_uid/com.meridian.finance" >/dev/null 2>&1 || true
    fi
  else
    echo "      NOTE: LaunchAgent not found at $plist_path."
    echo "      Run scripts/lacie/setup-macos.command once to enable auto-start on boot."
  fi

  # [5/5] Verify health & print URLs
  echo "[5/5] Verifying server health..."
  local healthy=0
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    if curl -sf --max-time 1 "http://127.0.0.1:${port_val}/api/health" >/dev/null 2>&1; then
      healthy=1
      break
    fi
    sleep 1
  done

  local tailscale_bin="" ts_serve_url="" ts_ip=""
  tailscale_bin="$(command -v tailscale || true)"
  if [[ -z "$tailscale_bin" && -x "/Applications/Tailscale.app/Contents/MacOS/Tailscale" ]]; then
    tailscale_bin="/Applications/Tailscale.app/Contents/MacOS/Tailscale"
  fi
  if [[ -n "$tailscale_bin" ]]; then
    ts_serve_url="$("$tailscale_bin" serve status 2>/dev/null | grep -Eo 'https://[^[:space:]]+\.ts\.net' | head -n 1 || true)"
    ts_ip="$("$tailscale_bin" ip -4 2>/dev/null | head -n 1 || true)"
  fi

  local db_path backup_dir
  db_path="$(read_env_val "$env_file" "MERIDIAN_DB_PATH" "$HOME/Library/Application Support/Meridian/meridian.sqlite")"
  backup_dir="$(read_env_val "$env_file" "MERIDIAN_BACKUP_DIR" "/Volumes/LaCie/MeridianBackups")"

  echo ""
  echo "================================================================"
  if [[ "$healthy" -eq 1 ]]; then
    echo "  Meridian Update Complete! (Server is LIVE)"
  else
    echo "  Meridian Files Built! (Check status in a moment)"
  fi
  echo "================================================================"
  echo "Database untouched: $db_path"
  echo "LaCie backups:      $backup_dir"
  echo ""
  echo "Local URL:          http://127.0.0.1:${port_val}"
  if [[ -n "$ts_serve_url" ]]; then
    echo "Tailscale HTTPS:    $ts_serve_url"
  elif [[ -n "$ts_ip" ]]; then
    echo "Tailscale IP:       http://${ts_ip}:${port_val}"
  fi
  echo ""
  echo "Tip: Refresh Meridian in your phone/desktop browser to load the update!"
  echo "================================================================"
}

main "$@"
exit $?
