
#!/data/data/com.termux/files/usr/bin/bash

set -Eeuo pipefail

# ==========================================================
# HOMEGUARD - ANDROID PRODUCTION INSTALLER
# ==========================================================

APP_NAME="HomeGuard Monitoring Agent"
REPO_URL="https://github.com/kriyansh-graphics/Monitoring_Agent.git"
BRANCH="master"

APP_DIR="$HOME/homeguard-monitoring-agent"
BIN_DIR="$PREFIX/bin"
COMMAND_FILE="$BIN_DIR/homeguard"

API_URL="https://hdrxqsbkjfnoruwevwkk.supabase.co/functions/v1/monitoring-agent"

echo
echo "=========================================================="
echo " HOMEGUARD ANDROID INSTALLER"
echo "=========================================================="
echo

# ----------------------------------------------------------
# 1. Verify Termux
# ----------------------------------------------------------

if [ -z "${PREFIX:-}" ] || [ ! -x "$PREFIX/bin/pkg" ]; then
    echo "ERROR: Run this installer inside Termux."
    exit 1
fi

# ----------------------------------------------------------
# 2. Check required commands
# ----------------------------------------------------------

MISSING_PACKAGES=()

check_command() {
    local command_name="$1"
    local package_name="$2"

    if command -v "$command_name" >/dev/null 2>&1; then
        echo "[OK] $command_name"
    else
        echo "[MISSING] $command_name"
        MISSING_PACKAGES+=("$package_name")
    fi
}

echo "[1/6] Checking dependencies..."

check_command git git
check_command node nodejs-lts
check_command npm nodejs-lts
check_command pgrep procps
check_command pkill procps

# curl is deliberately optional.
if command -v curl >/dev/null 2>&1 && curl --version >/dev/null 2>&1; then
    echo "[OK] curl (optional)"
else
    echo "[INFO] curl not required by this installer."
fi

if [ "${#MISSING_PACKAGES[@]}" -gt 0 ]; then
    echo
    echo "Installing missing packages..."

    apt update
    "$PREFIX/bin/pkg" install -y "${MISSING_PACKAGES[@]}"
fi

# ----------------------------------------------------------
# 3. Verify Node.js
# ----------------------------------------------------------

echo
echo "[2/6] Checking Node.js..."

NODE_VERSION="$(node -p 'process.versions.node')"
NODE_MAJOR="$(echo "$NODE_VERSION" | cut -d. -f1)"
NODE_MINOR="$(echo "$NODE_VERSION" | cut -d. -f2)"

echo "Node.js: $NODE_VERSION"

if (( NODE_MAJOR < 20 || (NODE_MAJOR == 20 && NODE_MINOR < 6) )); then
    echo "ERROR: Node.js 20.6 or later is required."
    exit 1
fi

# ----------------------------------------------------------
# 4. Clone or update minimal production files
# ----------------------------------------------------------

echo
echo "[3/6] Downloading HomeGuard production package..."

if [ -d "$APP_DIR/.git" ]; then
    echo "Existing installation found."

    if pgrep -f '[n]ode --env-file=.env dist/homeguard-agent.js' >/dev/null 2>&1; then
        echo "ERROR: HomeGuard is running. Stop it before updating."
        exit 1
    fi

    cd "$APP_DIR"

    git sparse-checkout init --cone

    git sparse-checkout set dist package.json package-lock.json .env

    git fetch --depth=1 origin "$BRANCH"

    git reset --hard "origin/$BRANCH"

else
    if [ -e "$APP_DIR" ]; then
        echo "ERROR: $APP_DIR exists but is not a Git repository."
        echo "Inspect the directory before proceeding."
        exit 1
    fi

    git clone \
        --depth 1 \
        --filter=blob:none \
        --sparse \
        --branch "$BRANCH" \
        --single-branch \
        "$REPO_URL" "$APP_DIR"

    cd "$APP_DIR"

    git sparse-checkout set dist package.json package-lock.json
fi

# ----------------------------------------------------------
# 5. Verify production package and install dependencies
# ----------------------------------------------------------

echo
echo "[4/6] Verifying production package..."

if [ ! -f "$APP_DIR/dist/homeguard-agent.js" ]; then
    echo "ERROR: Production bundle is missing."
    echo "Build and commit dist/ on the development machine first."
    exit 1
fi

if [ ! -f "$APP_DIR/dist/tp_link_router.cjs" ]; then
    echo "ERROR: TP-Link adapter is missing from production bundle."
    exit 1
fi

if [ ! -f "$APP_DIR/package.json" ] || [ ! -f "$APP_DIR/package-lock.json" ]; then
    echo "ERROR: Package files are missing."
    exit 1
fi

echo
echo "Installing production dependencies..."

cd "$APP_DIR"
npm ci --omit=dev

# ----------------------------------------------------------
# 6. Configure environment
# ----------------------------------------------------------

echo
echo "[5/6] Configuring HomeGuard..."

mkdir -p "$HOME/.homeguard"
chmod 700 "$HOME/.homeguard"

if [ ! -f "$APP_DIR/.env" ]; then
    cat > "$APP_DIR/.env" <<EOF
AGENT_API_URL=$API_URL
SCAN_INTERVAL_MS=60000
HEARTBEAT_INTERVAL_MS=120000
CONFIG_REFRESH_INTERVAL_MS=300000
LOG_LEVEL=INFO
VIRTUAL_ROUTER_STATE=./dist/simulator/virtual-router-state.json
EOF

    chmod 600 "$APP_DIR/.env"
    echo "Created .env."
else
    echo "Existing .env preserved."
fi

# ----------------------------------------------------------
# 7. Create HomeGuard command
# ----------------------------------------------------------

echo
echo "[6/6] Creating HomeGuard command..."

mkdir -p "$BIN_DIR"

cat > "$COMMAND_FILE" <<'EOF'
#!/data/data/com.termux/files/usr/bin/bash

set -Eeuo pipefail

APP_DIR="$HOME/homeguard-monitoring-agent"
PROCESS_PATTERN='[n]ode --env-file=.env dist/homeguard-agent.js'

is_running() {
    pgrep -f "$PROCESS_PATTERN" >/dev/null 2>&1
}

case "${1:-start}" in

    start)
        if is_running; then
            echo "HomeGuard is already running."
            exit 0
        fi

        cd "$APP_DIR"

        echo "Starting HomeGuard Monitoring Agent..."
        echo "Router password will be requested at runtime."
        echo

        exec node --env-file=.env dist/homeguard-agent.js
        ;;

    stop)
        if is_running; then
            pkill -TERM -f "$PROCESS_PATTERN" || true
            echo "Stop signal sent."
        else
            echo "HomeGuard is not running."
        fi
        ;;

    status)
        if is_running; then
            echo "HomeGuard is running."
        else
            echo "HomeGuard is not running."
        fi
        ;;

    update)
        if is_running; then
            echo "Stop HomeGuard before updating."
            exit 1
        fi

        cd "$APP_DIR"

        git fetch --depth=1 origin master
        git reset --hard origin/master

        npm ci --omit=dev

        echo "HomeGuard updated successfully."
        ;;

    help)
        echo "HomeGuard commands:"
        echo "  homeguard start"
        echo "  homeguard stop"
        echo "  homeguard status"
        echo "  homeguard update"
        echo "  homeguard help"
        ;;

    *)
        echo "Unknown command: $1"
        echo "Run: homeguard help"
        exit 1
        ;;
esac
EOF

chmod 700 "$COMMAND_FILE"

echo
echo "=========================================================="
echo " INSTALLATION COMPLETED"
echo "=========================================================="
echo
echo "Application: $APP_DIR"
echo "Command:     homeguard"
echo
echo "Commands:"
echo "  homeguard start"
echo "  homeguard status"
echo "  homeguard stop"
echo "  homeguard update"
echo
echo "The original monitoring source is not downloaded."
echo "Router password remains runtime-only."
echo
