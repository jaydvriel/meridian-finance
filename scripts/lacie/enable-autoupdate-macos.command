#!/usr/bin/env bash
set -euo pipefail

# Meridian Finance — 1-Time macOS Auto-Updater Installer
# Double-click (or drag into Terminal) once to configure a read-only GitHub token,
# install ~/Library/LaunchAgents/com.meridian.finance.autoupdate.plist (15-min poll),
# and apply updates automatically forever. Pass --disable to turn it off.

xml_escape() {
  printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' -e 's/"/\&quot;/g' -e "s/'/\&apos;/g"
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

update_env_vars() {
  local node_bin="$1"
  local env_file="$2"
  shift 2
  "$node_bin" - "$env_file" "$@" <<'NODE_EOF'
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
try {
  fs.chmodSync(envPath, 0o600);
} catch {
  // Ignore chmod errors
}
NODE_EOF
}

test_github_access() {
  local repo="$1"
  local branch="$2"
  local token="$3"
  local url="https://api.github.com/repos/${repo}/commits/${branch}"
  local out=""
  if [[ -n "$token" ]]; then
    out="$(curl -sfL --max-time 15 \
      -H "Accept: application/vnd.github.sha" \
      -H "User-Agent: meridian-autoupdate/1.0" \
      -H "Authorization: Bearer ${token}" \
      "$url" 2>/dev/null || true)"
  else
    out="$(curl -sfL --max-time 15 \
      -H "Accept: application/vnd.github.sha" \
      -H "User-Agent: meridian-autoupdate/1.0" \
      "$url" 2>/dev/null || true)"
  fi
  out="$(printf '%s' "$out" | tr -d '\r\n[:space:]')"
  [[ "$out" =~ ^[0-9a-fA-F]{40}$ ]]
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

  local script_dir repo_root env_file auto_plist auto_log auto_script
  script_dir="$(cd "$(dirname "$0")" && pwd)"
  repo_root="$(cd "$script_dir/../.." && pwd)"
  env_file="$repo_root/.env"
  auto_script="$repo_root/scripts/lacie/auto-update-macos.sh"
  auto_plist="$HOME/Library/LaunchAgents/com.meridian.finance.autoupdate.plist"
  auto_log="$HOME/Library/Logs/meridian-autoupdate.log"

  local node_bin
  node_bin="$(command -v node || true)"

  if [[ "${1:-}" == "--disable" || "${1:-}" == "-d" || "${1:-}" == "disable" ]]; then
    local uid_val
    uid_val="$(id -u)"
    launchctl bootout "gui/$uid_val/com.meridian.finance.autoupdate" >/dev/null 2>&1 || \
      launchctl bootout "gui/$uid_val" "$auto_plist" >/dev/null 2>&1 || \
      launchctl unload "$auto_plist" >/dev/null 2>&1 || true
    rm -f "$auto_plist"
    if [[ -n "$node_bin" && -f "$env_file" ]]; then
      update_env_vars "$node_bin" "$env_file" "MERIDIAN_AUTO_UPDATE_ENABLED=0"
    fi
    echo "Meridian background auto-updater disabled and removed cleanly."
    exit 0
  fi

  echo "================================================================"
  echo "  Meridian Finance — Background Auto-Updater Setup (macOS)"
  echo "================================================================"
  echo "App Folder: $repo_root"
  echo ""

  if [[ -z "$node_bin" ]]; then
    echo "ERROR: Node.js 22+ is required. Install from https://nodejs.org/dist/latest-v22.x/"
    exit 1
  fi
  for tool in curl tar rsync; do
    if ! command -v "$tool" >/dev/null 2>&1; then
      echo "ERROR: Required tool '$tool' was not found."
      exit 1
    fi
  done

  if [[ ! -f "$env_file" ]]; then
    if [[ -f "$repo_root/.env.example" ]]; then
      cp "$repo_root/.env.example" "$env_file"
    else
      touch "$env_file"
    fi
  fi

  local github_repo github_branch existing_token final_token=""
  github_repo="$(read_env_val "$env_file" "MERIDIAN_GITHUB_REPO" "jaydvriel/meridian-finance")"
  github_branch="$(read_env_val "$env_file" "MERIDIAN_GITHUB_BRANCH" "main")"
  existing_token="$(read_env_val "$env_file" "MERIDIAN_GITHUB_TOKEN" "")"

  if [[ -n "$existing_token" ]] && test_github_access "$github_repo" "$github_branch" "$existing_token"; then
    echo "Existing GitHub token in .env works for ${github_repo}@${github_branch}."
    local replace_choice=""
    read -r -p "Press [Enter] to keep it, or type 'r' + Enter to replace it: " replace_choice || true
    case "$replace_choice" in
      r|R)
        final_token=""
        ;;
      *)
        final_token="$existing_token"
        ;;
    esac
  elif test_github_access "$github_repo" "$github_branch" ""; then
    echo "Repository ${github_repo} is reachable without a token."
  fi

  if [[ -z "$final_token" ]] && ! test_github_access "$github_repo" "$github_branch" ""; then
    echo "Your repository (${github_repo}) is private, so Jays-Mac needs a 1-time"
    echo "read-only GitHub token to download updates automatically:"
    echo ""
    echo "  1. Open: https://github.com/settings/personal-access-tokens/new"
    echo "  2. Name: 'Meridian Mac Auto-Update' (Expiration: 1 year or No expiration)"
    echo "  3. Repository access -> Only select repositories -> choose '${github_repo##*/}'"
    echo "  4. Permissions -> Repository permissions -> Contents: Read-only"
    echo "  5. Click 'Generate token' and copy the token (starts with github_pat_...)"
    echo ""

    local attempt=1
    while [[ "$attempt" -le 3 ]]; do
      local candidate_token=""
      read -r -s -p "Paste your GitHub token (hidden as you type) and press Enter: " candidate_token || true
      echo ""
      candidate_token="$(printf '%s' "$candidate_token" | tr -d '\r\n[:space:]')"
      if [[ -z "$candidate_token" ]]; then
        echo "Token was empty. Try again (${attempt}/3)."
        attempt=$((attempt + 1))
        continue
      fi
      echo "Verifying token against GitHub..."
      if test_github_access "$github_repo" "$github_branch" "$candidate_token"; then
        final_token="$candidate_token"
        echo "Token verified! (Read access confirmed for ${github_repo}@${github_branch})"
        break
      else
        echo "GitHub rejected that token or lacked 'Contents: Read-only' access on ${github_repo} (${attempt}/3)."
        attempt=$((attempt + 1))
      fi
    done

    if [[ -z "$final_token" ]]; then
      echo "ERROR: Could not verify a working GitHub token. No LaunchAgent was installed."
      exit 1
    fi
  fi

  if [[ -n "$final_token" ]]; then
    update_env_vars "$node_bin" "$env_file" \
      "MERIDIAN_GITHUB_REPO=$github_repo" \
      "MERIDIAN_GITHUB_BRANCH=$github_branch" \
      "MERIDIAN_GITHUB_TOKEN=$final_token" \
      "MERIDIAN_AUTO_UPDATE_ENABLED=1"
  else
    update_env_vars "$node_bin" "$env_file" \
      "MERIDIAN_GITHUB_REPO=$github_repo" \
      "MERIDIAN_GITHUB_BRANCH=$github_branch" \
      "MERIDIAN_AUTO_UPDATE_ENABLED=1"
  fi
  chmod 600 "$env_file" 2>/dev/null || true
  chmod +x "$auto_script" "$repo_root"/scripts/lacie/*.command "$repo_root"/scripts/lacie/*.sh 2>/dev/null || true

  mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
  local script_xml repo_xml log_xml
  script_xml="$(xml_escape "$auto_script")"
  repo_xml="$(xml_escape "$repo_root")"
  log_xml="$(xml_escape "$auto_log")"

  cat > "$auto_plist" <<PLIST_EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.meridian.finance.autoupdate</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>${script_xml}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${repo_xml}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>StartInterval</key>
  <integer>900</integer>
  <key>StandardOutPath</key>
  <string>${log_xml}</string>
  <key>StandardErrorPath</key>
  <string>${log_xml}</string>
</dict>
</plist>
PLIST_EOF

  local uid_val
  uid_val="$(id -u)"
  launchctl bootout "gui/$uid_val/com.meridian.finance.autoupdate" >/dev/null 2>&1 || \
    launchctl bootout "gui/$uid_val" "$auto_plist" >/dev/null 2>&1 || \
    launchctl unload "$auto_plist" >/dev/null 2>&1 || true
  sleep 1
  if ! launchctl bootstrap "gui/$uid_val" "$auto_plist" >/dev/null 2>&1; then
    launchctl load -w "$auto_plist"
  fi

  echo ""
  echo "Running first update check right now..."
  /bin/bash "$auto_script"

  echo ""
  echo "================================================================"
  echo "  Meridian Auto-Updater Enabled!"
  echo "================================================================"
  echo "Schedule:   Checks GitHub every 15 minutes automatically"
  echo "LaunchAgent: $auto_plist"
  echo "Log file:   $auto_log"
  echo ""
  echo "From now on, whenever new fixes or features are pushed to GitHub,"
  echo "Jays-Mac backs up your data, installs the update, and restarts"
  echo "Meridian automatically — just refresh your browser!"
  echo ""
  echo "To turn it off anytime: bash \"$0\" --disable"
  echo "================================================================"
}

main "$@"
exit $?
