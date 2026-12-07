
#!/data/data/com.termux/files/usr/bin/bash

set -Eeuo pipefail

# ==========================================================
# HOMEGUARD - ANDROID PRODUCTION INSTALLER
# Clean reinstall; preserve local agent identity
# ==========================================================

APP_NAME="HomeGuard Monitoring Agent"
REPO_URL="https://github.com/kriyansh-graphics/Monitoring_Agent.git"
BRANCH="master"

APP_DIR="$HOME/homeguard-monitoring-agent"

PROCESS_PATTERN='[n]ode .*dist/homeguard-agent\.js'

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

BIN_DIR="$PREFIX/bin"
COMMAND_FILE="$BIN_DIR/homeguard"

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

echo "[1/7] Checking dependencies..."

check_command git git
check_command node nodejs-lts
check_command npm nodejs-lts
check_command pgrep procps
check_command pkill procps

# curl is optional; Git performs the download.
if command -v curl >/dev/null 2>&1 && curl --version >/dev/null 2>&1; then
    echo "[OK] curl (optional)"
else
    echo "[INFO] curl is not required."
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
echo "[2/7] Checking Node.js..."

NODE_VERSION="$(node -p 'process.versions.node')"
NODE_MAJOR="$(echo "$NODE_VERSION" | cut -d. -f1)"
NODE_MINOR="$(echo "$NODE_VERSION" | cut -d. -f2)"

echo "Node.js: $NODE_VERSION"

if (( NODE_MAJOR < 20 || (NODE_MAJOR == 20 && NODE_MINOR < 6) )); then
    echo "ERROR: Node.js 20.6 or later is required."
    exit 1
fi

# ----------------------------------------------------------
# 4. Check running agent before clean reinstall
# ----------------------------------------------------------

echo
echo "[3/7] Checking existing HomeGuard installation..."

if pgrep -f "$PROCESS_PATTERN" >/dev/null 2>&1; then
    echo
    echo "ERROR: HomeGuard is currently running."
    echo
    echo "Please stop it first using:"
    echo "  homeguard stop"
    echo
    echo "Then run this installer again."
    exit 1
fi

# ----------------------------------------------------------
# 5. Clean previous installation
# ----------------------------------------------------------

echo
echo "[4/7] Removing previous application installation..."

if [ -d "$APP_DIR" ]; then
    rm -rf "$APP_DIR"
    echo "Previous application directory removed."
else
    echo "No previous application directory found."
fi

if [ -f "$COMMAND_FILE" ]; then
    rm -f "$COMMAND_FILE"
    echo "Previous HomeGuard launcher removed."
fi

# Preserve local identity.
IDENTITY_FILE="$HOME/.homeguard/agent-identity.json"

if [ -f "$IDENTITY_FILE" ]; then
    echo "Existing agent identity preserved."
else
    echo "No previous agent identity found. Pairing may be required."
fi

# ----------------------------------------------------------
# 6. Download production package from GitHub
# ----------------------------------------------------------

echo
echo "[5/7] Downloading latest HomeGuard production package..."

git clone \
    --depth 1 \
    --filter=blob:none \
    --sparse \
    --branch "$BRANCH" \
    --single-branch \
    "$REPO_URL" "$APP_DIR"

cd "$APP_DIR"

git sparse-checkout set \
    dist \
    package.json \
    package-lock.json \
    .env

# ----------------------------------------------------------
# 7. Verify package and install dependencies
# ----------------------------------------------------------

echo
echo "[6/7] Verifying production package..."

if [ ! -f "$APP_DIR/dist/homeguard-agent.js" ]; then
    echo "ERROR: Production bundle is missing."
    exit 1
fi

if [ ! -f "$APP_DIR/dist/tp_link_router.cjs" ]; then
    echo "ERROR: TP-Link adapter is missing."
    exit 1
fi

if [ ! -f "$APP_DIR/package.json" ] || [ ! -f "$APP_DIR/package-lock.json" ]; then
    echo "ERROR: Package files are missing."
    exit 1
fi

if [ ! -f "$APP_DIR/.env" ]; then
    echo "ERROR: .env was not downloaded from GitHub."
    exit 1
fi

if ! grep -Eq '^AGENT_API_URL=.+$' "$APP_DIR/.env"; then
    echo "ERROR: AGENT_API_URL is missing from .env."
    exit 1
fi

chmod 600 "$APP_DIR/.env"

echo "Production bundle: Available"
echo "TP-Link adapter: Available"
echo "GitHub .env: Available"

echo
echo "Installing production dependencies..."

npm ci --omit=dev

# ----------------------------------------------------------
# 8. Preserve local identity directory
# ----------------------------------------------------------

mkdir -p "$HOME/.homeguard"
chmod 700 "$HOME/.homeguard"

# ----------------------------------------------------------
# 9. Create HomeGuard command
# ----------------------------------------------------------

echo
echo "[7/7] Creating HomeGuard command..."

mkdir -p "$BIN_DIR"

cat > "$COMMAND_FILE" <<'EOF'
#!/data/data/com.termux/files/usr/bin/bash

set -Eeuo pipefail

APP_DIR="$HOME/homeguard-monitoring-agent"
PROCESS_PATTERN='[n]ode .*dist/homeguard-agent\.js'

is_running() {
    pgrep -f "$PROCESS_PATTERN" >/dev/null 2>&1
}

case "${1:-start}" in

    start)
        if [ ! -f "$APP_DIR/dist/homeguard-agent.js" ]; then
            echo "ERROR: HomeGuard application is not installed."
            exit 1
        fi

        if [ ! -f "$APP_DIR/.env" ]; then
            echo "ERROR: .env is missing."
            exit 1
        fi

        if is_running; then
            echo "HomeGuard is already running."
            exit 0
        fi

        cd "$APP_DIR"

        echo "Starting HomeGuard Monitoring Agent..."
        echo "Router password will be requested at runtime."
        echo

        exec node --env-file="$APP_DIR/.env" \
            "$APP_DIR/dist/homeguard-agent.js"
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

        if [ ! -d "$APP_DIR/.git" ]; then
            echo "ERROR: HomeGuard installation not found."
            exit 1
        fi

        cd "$APP_DIR"

        git sparse-checkout set \
            dist \
            package.json \
            package-lock.json \
            .env

        git fetch --depth=1 origin master
        git reset --hard origin/master

        if [ ! -f "$APP_DIR/.env" ] ||
           [ ! -f "$APP_DIR/dist/homeguard-agent.js" ]; then
            echo "ERROR: Updated package is incomplete."
            exit 1
        fi

        chmod 600 "$APP_DIR/.env"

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
echo " INSTALLATION COMPLETED SUCCESSFULLY"
echo "=========================================================="
echo
echo "Application: $APP_DIR"
echo "Configuration: $APP_DIR/.env"
echo "Identity: $HOME/.homeguard/agent-identity.json"
echo "Command: homeguard"
echo
echo "Commands:"
echo "  homeguard start"
echo "  homeguard status"
echo "  homeguard stop"
echo "  homeguard update"
echo
echo "Production bundle is used."
echo "Original src/ directory is not downloaded."
echo "Local agent identity is preserved."
echo "Router password remains runtime-only."
echo
