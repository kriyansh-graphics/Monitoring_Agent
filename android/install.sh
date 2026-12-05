#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail

REPO_URL="https://github.com/kriyansh-graphics/Monitoring_Agent.git"
BRANCH="master"
APP_DIR="${HOME}/homeguard-monitoring-agent"
API_URL="https://hdrxqsbkjfnoruwevwkk.supabase.co/functions/v1/monitoring-agent"

log() { printf '\n[HomeGuard Installer] %s\n' "$*"; }
fail() { printf '\n[HomeGuard Installer] ERROR: %s\n' "$*" >&2; exit 1; }

if [ -z "${PREFIX:-}" ] || [ ! -x "${PREFIX}/bin/pkg" ]; then
  fail "This installer must be run inside the Termux app."
fi

log "Updating Termux packages..."
pkg update -y
pkg upgrade -y

log "Installing Node.js LTS, Git and required utilities..."
pkg install -y nodejs-lts git curl procps

command -v node >/dev/null 2>&1 || fail "Node.js installation did not complete."
command -v npm  >/dev/null 2>&1 || fail "npm was not found after Node.js installation."

NODE_VERSION="$(node -p 'process.versions.node')"
if ! node -e '
const [major, minor] = process.versions.node.split(".").map(Number);
process.exit((major > 20 || (major === 20 && minor >= 6)) ? 0 : 1);
'; then
  fail "Node.js ${NODE_VERSION} is too old. HomeGuard requires Node.js 20.6 or newer."
fi

log "Node.js ${NODE_VERSION} and npm $(npm --version) are available."

if [ -d "${APP_DIR}/.git" ]; then
  log "Existing HomeGuard installation found. Updating it..."
  git -C "${APP_DIR}" fetch origin "${BRANCH}"
  git -C "${APP_DIR}" checkout "${BRANCH}"
  git -C "${APP_DIR}" pull --ff-only origin "${BRANCH}"
elif [ -e "${APP_DIR}" ]; then
  fail "${APP_DIR} exists but is not a Git checkout. Please rename it before installing."
else
  log "Downloading HomeGuard Monitoring Agent from GitHub (${BRANCH})..."
  git clone --depth 1 --branch "${BRANCH}" "${REPO_URL}" "${APP_DIR}"
fi

[ -f "${APP_DIR}/package.json" ] || fail "The downloaded repository does not contain package.json."
[ -f "${APP_DIR}/src/index.js" ] || fail "The downloaded repository does not contain src/index.js."

log "Installing production dependencies..."
cd "${APP_DIR}"
npm ci --omit=dev

if [ ! -f "${APP_DIR}/.env" ]; then
  log "Creating local runtime configuration..."
  umask 077
  cat > "${APP_DIR}/.env" <<EOF
AGENT_API_URL=${API_URL}
SCAN_INTERVAL_MS=60000
HEARTBEAT_INTERVAL_MS=120000
CONFIG_REFRESH_INTERVAL_MS=300000
LOG_LEVEL=INFO
EOF
  chmod 600 "${APP_DIR}/.env"
else
  log "Existing .env found; leaving it unchanged."
fi

mkdir -p "${HOME}/.homeguard"
chmod 700 "${HOME}/.homeguard"

# Install a simple command wrapper into Termux's executable path.
cat > "${PREFIX}/bin/homeguard" <<'WRAPPER'
#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail
APP_DIR="${HOME}/homeguard-monitoring-agent"

usage() {
  cat <<'HELP'
HomeGuard Monitoring Agent

Commands:
  homeguard start    Start the agent in this terminal
  homeguard update   Update the agent from the master branch
  homeguard status   Check whether the agent process is running
  homeguard help     Show this help

While the agent is running, keep Termux available in the background.
Press Ctrl+C in the agent terminal to stop it cleanly.
HELP
}

case "${1:-help}" in
  start)
    [ -d "${APP_DIR}" ] || { echo "HomeGuard is not installed. Run the installer first."; exit 1; }
    if pgrep -af "node.*src/index.js" >/dev/null 2>&1; then
      echo "A HomeGuard Node.js process appears to be running already."
      pgrep -af "node.*src/index.js" || true
      exit 0
    fi
    cd "${APP_DIR}"
    echo "Starting HomeGuard. Enter the Agent Code if pairing is required, then the router password."
    exec node --env-file=.env src/index.js
    ;;
  update)
    [ -d "${APP_DIR}/.git" ] || { echo "HomeGuard is not installed."; exit 1; }
    if pgrep -af "node.*src/index.js" >/dev/null 2>&1; then
      echo "Stop the running agent with Ctrl+C before updating."
      exit 1
    fi
    git -C "${APP_DIR}" pull --ff-only origin master
    (cd "${APP_DIR}" && npm ci --omit=dev)
    echo "HomeGuard update completed."
    ;;
  status)
    if pgrep -af "node.*src/index.js" >/dev/null 2>&1; then
      echo "HomeGuard process found:"
      pgrep -af "node.*src/index.js" || true
    else
      echo "HomeGuard is not currently running."
    fi
    ;;
  help|-h|--help)
    usage
    ;;
  *)
    usage
    exit 2
    ;;
esac
WRAPPER
chmod 755 "${PREFIX}/bin/homeguard"

# Termux:Boot reminder only. It deliberately does NOT start the agent,
# because the current security design requires an interactive router-password prompt.
mkdir -p "${HOME}/.termux/boot"
cat > "${HOME}/.termux/boot/90-homeguard-reminder" <<'BOOT'
#!/data/data/com.termux/files/usr/bin/bash
mkdir -p "${HOME}/.homeguard"
date '+HomeGuard needs manual start and router authentication after reboot: %Y-%m-%d %H:%M:%S %Z' \
  > "${HOME}/.homeguard/boot-action-required.txt"
if command -v termux-notification >/dev/null 2>&1; then
  termux-notification \
    --title "HomeGuard needs attention" \
    --content "Open Termux and run: homeguard start" \
    --id 4732
fi
BOOT
chmod 700 "${HOME}/.termux/boot/90-homeguard-reminder"

log "Installation completed."
cat <<'DONE'

Next steps:
  1. If this is the first installation, open Termux and run:
       homeguard start
  2. Enter the HomeGuard Agent Code if requested.
  3. Enter the router administrator password when requested.
  4. Keep Termux allowed to run in the background in Redmi battery settings.

Useful commands:
  homeguard start
  homeguard status
  homeguard update

Important:
  - The router password is not saved by this installer.
  - After a phone reboot, run 'homeguard start' and authenticate again.
  - The Termux:Boot script only creates a reminder; it does not bypass
    the interactive password requirement.
DONE
