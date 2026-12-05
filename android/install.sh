
#!/data/data/com.termux/files/usr/bin/bash

set -Eeuo pipefail

# ==========================================================
# HOMEGUARD MONITORING AGENT - ANDROID TERMUX INSTALLER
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
echo " $APP_NAME"
echo " Android / Termux Installer"
echo "=========================================================="
echo

# ----------------------------------------------------------
# 1. Verify Termux environment
# ----------------------------------------------------------

if [ -z "${PREFIX:-}" ] || [ ! -x "$PREFIX/bin/pkg" ]; then
    echo "ERROR: This installer must run inside Termux."
    exit 1
fi

# ----------------------------------------------------------
# 2. Check package manager
# ----------------------------------------------------------

echo "[1/7] Checking Termux package manager..."

PKG="$PREFIX/bin/pkg"

if ! "$PKG" --version >/dev/null 2>&1; then
    echo "ERROR: Termux package manager is not working."
    exit 1
fi

# ----------------------------------------------------------
# 3. Check dependencies and install only missing packages
# ----------------------------------------------------------

echo
echo "[2/7] Checking required dependencies..."

MISSING_PACKAGES=()

check_package() {
    local command_name="$1"
    local package_name="$2"

    if command -v "$command_name" >/dev/null 2>&1; then
        echo "  [OK] $command_name already installed"
    else
        echo "  [MISSING] $command_name"
        MISSING_PACKAGES+=("$package_name")
    fi
}

check_package git git
check_package node nodejs-lts
check_package npm nodejs-lts
check_package pgrep procps

# Curl is optional. The installer uses Git for repository downloads.
if command -v curl >/dev/null 2>&1; then
    if curl --version >/dev/null 2>&1; then
        echo "  [OK] curl is installed and working"
    else
        echo "  [WARNING] curl exists but is not working."
        echo "  It will not be used by this installer."
    fi
else
    echo "  [INFO] curl is not installed (optional)"
fi

if [ "${#MISSING_PACKAGES[@]}" -gt 0 ]; then

    echo
    echo "Installing missing packages:"
    printf '  %s\n' "${MISSING_PACKAGES[@]}"

    echo
    echo "Updating Termux package lists..."
    apt update

    echo
    echo "Installing missing dependencies..."
    "$PKG" install -y "${MISSING_PACKAGES[@]}"

else
    echo "All required dependencies are already installed."
fi

# ----------------------------------------------------------
# 4. Verify Node.js version
# ----------------------------------------------------------

echo
echo "[3/7] Checking Node.js version..."

if ! command -v node >/dev/null 2>&1; then
    echo "ERROR: Node.js installation failed."
    exit 1
fi

NODE_VERSION="$(node -p 'process.versions.node')"

echo "Detected Node.js: $NODE_VERSION"

NODE_MAJOR="$(echo "$NODE_VERSION" | cut -d. -f1)"
NODE_MINOR="$(echo "$NODE_VERSION" | cut -d. -f2)"

if (( NODE_MAJOR < 20 || (NODE_MAJOR == 20 && NODE_MINOR < 6) )); then
    echo "ERROR: HomeGuard requires Node.js 20.6 or later."
    echo "Please update Node.js in Termux."
    exit 1
fi

if ! command -v npm >/dev/null 2>&1; then
    echo "ERROR: npm is not available."
    exit 1
fi

# ----------------------------------------------------------
# 5. Clone or update HomeGuard repository
# ----------------------------------------------------------

echo
echo "[4/7] Preparing HomeGuard application..."

if [ -d "$APP_DIR/.git" ]; then

    echo "Existing HomeGuard installation found."

    cd "$APP_DIR"

    if pgrep -af "node.*src/index.js" | grep -v "$$" >/dev/null 2>&1; then
        echo "ERROR: HomeGuard appears to be running."
        echo "Stop the agent before updating."
        exit 1
    fi

    git fetch origin "$BRANCH"

    git pull --ff-only origin "$BRANCH"

else

    if [ -e "$APP_DIR" ]; then
        echo "ERROR: $APP_DIR exists but is not a Git repository."
        echo "Please inspect this directory before proceeding."
        exit 1
    fi

    git clone --branch "$BRANCH" --single-branch "$REPO_URL" "$APP_DIR"

    cd "$APP_DIR"
fi

# ----------------------------------------------------------
# 6. Install Node.js dependencies
# ----------------------------------------------------------

echo
echo "[5/7] Checking application dependencies..."

if [ ! -f package.json ] || [ ! -f package-lock.json ]; then
    echo "ERROR: package.json or package-lock.json is missing."
    exit 1
fi

npm ci --omit=dev

# ----------------------------------------------------------
# 7. Configure environment
# ----------------------------------------------------------

echo
echo "[6/7] Configuring HomeGuard..."

if [ ! -f "$APP_DIR/.env" ]; then

    cat > "$APP_DIR/.env" <<EOF
AGENT_API_URL=$API_URL
SCAN_INTERVAL_MS=60000
HEARTBEAT_INTERVAL_MS=120000
CONFIG_REFRESH_INTERVAL_MS=300000
LOG_LEVEL=INFO
EOF

    chmod 600 "$APP_DIR/.env"

    echo "Created HomeGuard environment configuration."

else
    echo "Existing .env found. Preserving existing configuration."
fi

mkdir -p "$HOME/.homeguard"
chmod 700 "$HOME/.homeguard"

# ----------------------------------------------------------
# 8. Create HomeGuard command
# ----------------------------------------------------------

echo
echo "[7/7] Creating HomeGuard command..."

mkdir -p "$BIN_DIR"

cat > "$COMMAND_FILE" <<'EOF'
#!/data/data/com.termux/files/usr/bin/bash

set -Eeuo pipefail

APP_DIR="$HOME/homeguard-monitoring-agent"
PID_FILE="$HOME/.homeguard/agent.pid"

is_running() {
    if [ -f "$PID_FILE" ]; then
        local pid
        pid="$(cat "$PID_FILE")"

        if [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null; then
            return 0
        fi
    fi

    return 1
}

case "${1:-start}" in

    start)
        if is_running; then
            echo "HomeGuard is already running (PID $(cat "$PID_FILE"))."
            exit 0
        fi

        cd "$APP_DIR"

        echo "Starting HomeGuard Monitoring Agent..."
        echo "Router password will be requested when required."
        echo

        node --env-file=.env src/index.js &
        PID=$!

        echo "$PID" > "$PID_FILE"
        chmod 600 "$PID_FILE"

        wait "$PID"
        RESULT=$?

        rm -f "$PID_FILE"
        exit "$RESULT"
        ;;

    update)
        if is_running; then
            echo "Stop HomeGuard before updating."
            exit 1
        fi

        cd "$APP_DIR"

        git fetch origin master
        git pull --ff-only origin master
        npm ci --omit=dev

        echo "HomeGuard updated successfully."
        ;;

    status)
        if is_running; then
            echo "HomeGuard is running."
            echo "PID: $(cat "$PID_FILE")"
        else
            rm -f "$PID_FILE"
            echo "HomeGuard is not running."
        fi
        ;;

    stop)
        if is_running; then
            kill "$(cat "$PID_FILE")"
            echo "Stop signal sent to HomeGuard."
        else
            echo "HomeGuard is not running."
        fi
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
echo "Run the following command to start:"
echo
echo "    homeguard start"
echo
echo "Other commands:"
echo "    homeguard status"
echo "    homeguard stop"
echo "    homeguard update"
echo
echo "NOTE: Router administrator password is requested at runtime."
echo "It is not saved by this installer."
echo
