
#!/data/data/com.termux/files/usr/bin/bash

set -Eeuo pipefail

REPO="https://github.com/kriyansh-graphics/Monitoring_Agent.git"
BRANCH="master"
APP_DIR="$HOME/homeguard-monitoring-agent"
BIN_DIR="$PREFIX/bin"
ENV_FILE="$APP_DIR/.env"

API_URL="https://hdrxqsbkjfnoruwevwkk.supabase.co/functions/v1/monitoring-agent"

echo "=================================================="
echo " HOMEGUARD MONITORING AGENT - ANDROID INSTALLER"
echo "=================================================="

if [[ -z "${PREFIX:-}" || ! -x "$PREFIX/bin/pkg" ]]; then
    echo "ERROR: This installer must run inside Termux."
    exit 1
fi

echo
echo "[1/6] Updating Termux packages..."
pkg update -y
pkg upgrade -y

echo
echo "[2/6] Installing required packages..."
pkg install -y nodejs-lts git curl procps

NODE_VERSION="$(node -p 'process.versions.node')"
echo "Node.js version: $NODE_VERSION"

NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])')"
NODE_MINOR="$(node -p 'Number(process.versions.node.split(".")[1])')"

if (( NODE_MAJOR < 20 || (NODE_MAJOR == 20 && NODE_MINOR < 6) )); then
    echo "ERROR: Node.js 20.6 or newer is required."
    exit 1
fi

echo
echo "[3/6] Downloading HomeGuard source..."

if [[ -d "$APP_DIR/.git" ]]; then
    cd "$APP_DIR"
    git fetch origin
    git checkout "$BRANCH"
    git pull --ff-only origin "$BRANCH"
else
    if [[ -e "$APP_DIR" ]]; then
        echo "ERROR: $APP_DIR exists but is not a Git repository."
        echo "Please rename or back up that directory first."
        exit 1
    fi

    git clone --branch "$BRANCH" --single-branch "$REPO" "$APP_DIR"
fi

cd "$APP_DIR"

echo
echo "[4/6] Installing production dependencies..."
npm ci --omit=dev

echo
echo "[5/6] Configuring environment..."

if [[ ! -f "$ENV_FILE" ]]; then
    cat > "$ENV_FILE" <<EOF
AGENT_API_URL=$API_URL
SCAN_INTERVAL_MS=60000
HEARTBEAT_INTERVAL_MS=120000
CONFIG_REFRESH_INTERVAL_MS=300000
LOG_LEVEL=INFO
EOF
    chmod 600 "$ENV_FILE"
    echo "Created .env"
else
    echo "Existing .env preserved."
fi

mkdir -p "$HOME/.homeguard"
chmod 700 "$HOME/.homeguard"

echo
echo "[6/6] Installing homeguard command..."

cat > "$BIN_DIR/homeguard" <<'EOF'
#!/data/data/com.termux/files/usr/bin/bash

APP_DIR="$HOME/homeguard-monitoring-agent"

case "${1:-start}" in
    start)
        cd "$APP_DIR" || exit 1

        if pgrep -f '[n]ode --env-file=.env src/index.js' >/dev/null; then
            echo "HomeGuard appears to be running already."
            exit 0
        fi

        echo "Starting HomeGuard..."
        echo "Keep this Termux session open."
        exec node --env-file=.env src/index.js
        ;;

    update)
        if pgrep -f '[n]ode --env-file=.env src/index.js' >/dev/null; then
            echo "Stop the running agent with Ctrl+C before updating."
            exit 1
        fi

        cd "$APP_DIR" || exit 1
        git pull --ff-only origin master
        npm ci --omit=dev
        echo "Update completed."
        ;;

    status)
        if pgrep -f '[n]ode --env-file=.env src/index.js' >/dev/null; then
            echo "HomeGuard is running."
        else
            echo "HomeGuard is not running."
        fi
        ;;

    help|--help|-h)
        echo "HomeGuard commands:"
        echo "  homeguard start"
        echo "  homeguard update"
        echo "  homeguard status"
        echo "  homeguard help"
        ;;

    *)
        echo "Unknown command. Use: homeguard help"
        exit 1
        ;;
esac
EOF

chmod 700 "$BIN_DIR/homeguard"

echo
echo "=================================================="
echo " INSTALLATION COMPLETED"
echo "=================================================="
echo
echo "Run the agent using:"
echo
echo "    homeguard start"
echo
echo "Other commands:"
echo "    homeguard status"
echo "    homeguard update"
echo
echo "IMPORTANT:"
echo "- Keep Termux open while the agent is running."
echo "- Enter the router password when prompted."
echo "- The router password is not saved."
echo "- Do not clear Termux app data."
echo
