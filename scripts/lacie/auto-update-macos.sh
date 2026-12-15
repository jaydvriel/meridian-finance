#!/usr/bin/env bash
set -euo pipefail

# Meridian Finance — macOS Background Auto-Updater
# Checks GitHub (default: jaydvriel/meridian-finance main) for new commits.
# When a new commit appears:
#   1. Saves a pre-update LaCie SQLite backup (best effort)
#   2. Pulls or downloads updates safely (preserving .env, DB, vault key, backups)
#   3. Reinstalls deps only when package manifests changed & runs npm run build
#   4. Restarts com.meridian.finance LaunchAgent & verifies /api/health

LOCK_DIR="/tmp/meridian-auto-update.lock"
LOCK_ACQUIRED=0
TMP_DIR=""

cleanup_all() {
  if [[ -n "$TMP_DIR" && -d "$TMP_DIR" ]]; then
    rm -rf "$TMP_DIR"
  fi
  if [[ "$LOCK_ACQUIRED" -eq 1 && -d "$LOCK_DIR" ]]; then
    rm -rf "$LOCK_DIR"
  fi
}
trap cleanup_all EXIT

log_line() {
  printf '[%s] [meridian-autoupdate] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1"
}

acquire_lock() {
  if mkdir "$LOCK_DIR" 2>/dev/null; then
    printf '%s\n' "$$" > "$LOCK_DIR/pid" 2>/dev/null || true
    LOCK_ACQUIRED=1
    return 0
  fi

  local existing_pid=""
  if [[ -f "$LOCK_DIR/pid" ]]; then
    existing_pid="$(cat "$LOCK_DIR/pid" 2>/dev/null | tr -d '\r\n ' || true)"
  fi

  if [[ -n "$existing_pid" ]] && kill -0 "$existing_pid" 2>/dev/null; then
    log_line "Another update check is already running (pid=$existing_pid); skipping."
    return 1
  fi

  # Remove stale lock left by an interrupted process or older than 30 min
  if [[ -n "$(find "$LOCK_DIR" -maxdepth 0 -mmin +30 2>/dev/null || true)" || -n "$existing_pid" || ! -f "$LOCK_DIR/pid" ]]; then
    rm -rf "$LOCK_DIR" 2>/dev/null || true
    if mkdir "$LOCK_DIR" 2>/dev/null; then
      printf '%s\n' "$$" > "$LOCK_DIR/pid" 2>/dev/null || true
      LOCK_ACQUIRED=1
      return 0
    fi
  fi

  log_line "Update lock held by another process; skipping."
  return 1
}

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

compute_deps_hash() {
  local dir="$1"
  local files=""
  [[ -f "$dir/package.json" ]] && files="$files \"$dir/package.json\""
  [[ -f "$dir/package-lock.json" ]] && files="$files \"$dir/package-lock.json\""
  if [[ -z "$files" ]]; then
    printf ''
    return
  fi
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$dir/package.json" "$dir/package-lock.json" 2>/dev/null | tr '\n' '|' || true
  elif command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$dir/package.json" "$dir/package-lock.json" 2>/dev/null | tr '\n' '|' || true
  else
    cksum "$dir/package.json" "$dir/package-lock.json" 2>/dev/null | tr '\n' '|' || true
  fi
}

fetch_remote_sha_api() {
  local repo="$1"
  local branch="$2"
  local token="$3"
  local url="https://api.github.com/repos/${repo}/commits/${branch}"
  local out=""

  if [[ -n "$token" ]]; then
    out="$(curl -sfL --max-time 20 \
      -H "Accept: application/vnd.github.sha" \
      -H "User-Agent: meridian-autoupdate/1.0" \
      -H "Authorization: Bearer ${token}" \
      "$url" 2>/dev/null || true)"
    out="$(printf '%s' "$out" | tr -d '\r\n[:space:]')"
    if [[ ! "$out" =~ ^[0-9a-fA-F]{40}$ ]]; then
      out="$(curl -sfL --max-time 20 \
        -H "Accept: application/vnd.github.sha" \
        -H "User-Agent: meridian-autoupdate/1.0" \
        "$url" 2>/dev/null || true)"
    fi
  else
    out="$(curl -sfL --max-time 20 \
      -H "Accept: application/vnd.github.sha" \
      -H "User-Agent: meridian-autoupdate/1.0" \
      "$url" 2>/dev/null || true)"
  fi

  out="$(printf '%s' "$out" | tr -d '\r\n[:space:]')"
  if [[ "$out" =~ ^[0-9a-fA-F]{40}$ ]]; then
    printf '%s' "$(printf '%s' "$out" | tr '[:upper:]' '[:lower:]')"
    return 0
  fi
  return 1
}

main() {
  local force_run=0
  local check_only=0
  local arg
  for arg in "$@"; do
    case "$arg" in
      --force|-f)
        force_run=1
        ;;
      --check-only|-c)
        check_only=1
        ;;
    esac
  done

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

  local script_dir repo_root env_file plist_path
  script_dir="$(cd "$(dirname "$0")" && pwd)"
  repo_root="$(cd "$script_dir/../.." && pwd)"
  env_file="$repo_root/.env"
  plist_path="$HOME/Library/LaunchAgents/com.meridian.finance.plist"

  local enabled_val github_repo github_branch github_token port_val
  enabled_val="$(read_env_val "$env_file" "MERIDIAN_AUTO_UPDATE_ENABLED" "1" | tr '[:upper:]' '[:lower:]')"
  if [[ "$force_run" -eq 0 && "$check_only" -eq 0 ]]; then
    if [[ "$enabled_val" == "0" || "$enabled_val" == "false" || "$enabled_val" == "off" ]]; then
      exit 0
    fi
  fi

  if [[ "$check_only" -eq 0 ]]; then
    acquire_lock || exit 0
  fi

  github_repo="$(read_env_val "$env_file" "MERIDIAN_GITHUB_REPO" "jaydvriel/meridian-finance")"
  github_branch="$(read_env_val "$env_file" "MERIDIAN_GITHUB_BRANCH" "main")"
  github_token="$(read_env_val "$env_file" "MERIDIAN_GITHUB_TOKEN" "")"
  port_val="$(read_env_val "$env_file" "PORT" "3001")"

  local node_bin npm_bin
  node_bin="$(command -v node || true)"
  npm_bin="$(command -v npm || true)"
  if [[ -z "$node_bin" || -z "$npm_bin" ]]; then
    log_line "ERROR: Node.js/npm not found on PATH."
    exit 1
  fi

  local use_git=0
  if [[ -d "$repo_root/.git" ]] && command -v git >/dev/null 2>&1; then
    if [[ -z "$(git -C "$repo_root" status --porcelain 2>/dev/null || true)" ]]; then
      use_git=1
    fi
  fi

  local local_sha="" remote_sha=""
  if [[ "$use_git" -eq 1 ]]; then
    local_sha="$(git -C "$repo_root" rev-parse HEAD 2>/dev/null | tr -d '\r\n ' || true)"
    remote_sha="$(git -C "$repo_root" ls-remote origin "refs/heads/${github_branch}" 2>/dev/null | awk '{print $1}' | head -n 1 || true)"
    if [[ -z "$remote_sha" ]]; then
      remote_sha="$(fetch_remote_sha_api "$github_repo" "$github_branch" "$github_token" || true)"
    fi
  else
    if [[ -f "$repo_root/.meridian-last-commit" ]]; then
      local_sha="$(head -n 1 "$repo_root/.meridian-last-commit" 2>/dev/null | tr -d '\r\n ' | tr '[:upper:]' '[:lower:]' || true)"
    fi
    remote_sha="$(fetch_remote_sha_api "$github_repo" "$github_branch" "$github_token" || true)"
  fi

  if [[ -z "$remote_sha" ]]; then
    log_line "Unable to reach GitHub commit check (${github_repo}@${github_branch}); verify network or MERIDIAN_GITHUB_TOKEN."
    exit 1
  fi

  if [[ "$check_only" -eq 1 ]]; then
    if [[ -n "$local_sha" && "$local_sha" == "$remote_sha" ]]; then
      log_line "Up to date at ${remote_sha}."
    else
      log_line "Update available: ${local_sha:-none} -> ${remote_sha}."
    fi
    exit 0
  fi

  if [[ "$force_run" -eq 0 && -n "$local_sha" && "$local_sha" == "$remote_sha" ]]; then
    exit 0
  fi

  log_line "New Meridian commit detected (${local_sha:0:7} -> ${remote_sha:0:7}); starting update..."

  # 1. Best-effort pre-update LaCie snapshot
  if curl -sf --max-time 20 -X POST "http://127.0.0.1:${port_val}/api/system/backup/drive-now" >/dev/null 2>&1; then
    log_line "Saved pre-update LaCie snapshot."
  fi

  local before_deps_hash after_deps_hash
  before_deps_hash="$(compute_deps_hash "$repo_root")"

  # 2. Fetch and apply code update
  if [[ "$use_git" -eq 1 ]]; then
    if ! git -C "$repo_root" pull --ff-only origin "$github_branch"; then
      log_line "ERROR: git pull --ff-only failed."
      exit 1
    fi
  else
    if ! command -v tar >/dev/null 2>&1 || ! command -v rsync >/dev/null 2>&1; then
      log_line "ERROR: 'tar' and 'rsync' are required for tarball auto-updates."
      exit 1
    fi
    TMP_DIR="$(mktemp -d)"
    local tarball_path="$TMP_DIR/release.tar.gz"
    local extract_dir="$TMP_DIR/extracted"
    local tarball_url="https://api.github.com/repos/${github_repo}/tarball/${github_branch}"
    mkdir -p "$extract_dir"

    if [[ -n "$github_token" ]]; then
      if ! curl -sfL --max-time 90 \
        -H "Accept: application/vnd.github+json" \
        -H "User-Agent: meridian-autoupdate/1.0" \
        -H "Authorization: Bearer ${github_token}" \
        "$tarball_url" -o "$tarball_path"; then
        log_line "ERROR: Failed to download update tarball from GitHub."
        exit 1
      fi
    else
      if ! curl -sfL --max-time 90 \
        -H "Accept: application/vnd.github+json" \
        -H "User-Agent: meridian-autoupdate/1.0" \
        "$tarball_url" -o "$tarball_path"; then
        log_line "ERROR: Failed to download update tarball from GitHub."
        exit 1
      fi
    fi

    tar -xzf "$tarball_path" -C "$extract_dir"
    local src_dir=""
    local candidate
    for candidate in "$extract_dir"/*; do
      if [[ -d "$candidate" && -f "$candidate/package.json" ]]; then
        src_dir="$candidate"
        break
      fi
    done

    if [[ -z "$src_dir" || ! -d "$src_dir/server" || ! -d "$src_dir/client" ]]; then
      log_line "ERROR: Downloaded archive does not contain valid Meridian source folders."
      exit 1
    fi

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

  # 3. Reinstall dependencies if manifests changed or node_modules missing, then rebuild
  cd "$repo_root"
  after_deps_hash="$(compute_deps_hash "$repo_root")"
  if [[ ! -d "$repo_root/node_modules" || "$before_deps_hash" != "$after_deps_hash" || "$force_run" -eq 1 ]]; then
    log_line "Installing dependencies (package manifests changed)..."
    "$npm_bin" install --no-audit --no-fund
  fi

  log_line "Building Meridian..."
  "$npm_bin" run build

  # Record commit SHA only after build completes cleanly
  printf '%s\n' "$remote_sha" > "$repo_root/.meridian-last-commit"

  # 4. Restart Meridian server LaunchAgent
  local user_uid
  user_uid="$(id -u)"
  if [[ -f "$plist_path" ]]; then
    if ! launchctl kickstart -k "gui/$user_uid/com.meridian.finance" >/dev/null 2>&1; then
      launchctl bootout "gui/$user_uid/com.meridian.finance" >/dev/null 2>&1 || \
        launchctl bootout "gui/$user_uid" "$plist_path" >/dev/null 2>&1 || \
        launchctl unload "$plist_path" >/dev/null 2>&1 || true
      sleep 1
      if ! launchctl bootstrap "gui/$user_uid" "$plist_path" >/dev/null 2>&1; then
        launchctl load -w "$plist_path" >/dev/null 2>&1 || true
      fi
      launchctl kickstart -k "gui/$user_uid/com.meridian.finance" >/dev/null 2>&1 || true
    fi
  fi

  # 5. Verify health endpoint
  local healthy=0
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    if curl -sf --max-time 2 "http://127.0.0.1:${port_val}/api/health" >/dev/null 2>&1; then
      healthy=1
      break
    fi
    sleep 1
  done

  if [[ "$healthy" -eq 1 ]]; then
    log_line "Updated cleanly to ${remote_sha:0:7} and verified http://127.0.0.1:${port_val}/api/health."
  else
    log_line "Updated & built ${remote_sha:0:7}; LaunchAgent restart triggered."
  fi
}

main "$@"
exit $?
