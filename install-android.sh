#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail

# ==========================================================
# HOMEGUARD - ANDROID (TERMUX) INSTALLER
# - Atomic install: old version is kept until the new one is verified
# - Runs in a tmux session (manual router-password entry)
# - Local identity in ~/.homeguard is always preserved
# ==========================================================

REPO_URL="https://github.com/kriyansh-graphics/Monitoring_Agent.git"
BRANCH="master"

APP_DIR="$HOME/homeguard-monitoring-agent"
TMP_DIR="$HOME/.homeguard-new"
DATA_DIR="$HOME/.homeguard"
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
# 2. Refuse to run while the agent is running
# ----------------------------------------------------------
if command -v pgrep >/dev/null 2>&1 && pgrep -f "$PROCESS_PATTERN" >/dev/null 2>&1; then
    echo "ERROR: HomeGuard is currently running."
    echo "Run 'homeguard stop' first, then run this installer again."
    exit 1
fi

# ----------------------------------------------------------
# 3. Dependencies
# ----------------------------------------------------------
echo "[1/6] Checking dependencies..."

MISSING=()
need() { # command, package
    if command -v "$1" >/dev/null 2>&1; then
        echo "[OK] $1"
    else
        echo "[MISSING] $1"
        MISSING+=("$2")
    fi
}

need git git
need node nodejs-lts
need npm nodejs-lts
need tmux tmux
need pgrep procps
need pkill procps

if [ "${#MISSING[@]}" -gt 0 ]; then
    echo
    echo "Installing missing packages..."
    export DEBIAN_FRONTEND=noninteractive
    pkg update -y -o Dpkg::Options::="--force-confold"
    mapfile -t UNIQUE < <(printf '%s\n' "${MISSING[@]}" | sort -u)
    pkg install -y -o Dpkg::Options::="--force-confold" "${UNIQUE[@]}"
fi

# ----------------------------------------------------------
# 4. Node version
# ----------------------------------------------------------
echo
echo "[2/6] Checking Node.js..."

NODE_VERSION="$(node -p 'process.versions.node')"
NODE_MAJOR="${NODE_VERSION%%.*}"
NODE_MINOR="$(echo "$NODE_VERSION" | cut -d. -f2)"
echo "Node.js: $NODE_VERSION"

if (( NODE_MAJOR < 20 || (NODE_MAJOR == 20 && NODE_MINOR < 6) )); then
    echo "ERROR: Node.js 20.6 or later is required."
    exit 1
fi

# ----------------------------------------------------------
# 5. Download into a temp directory (old install untouched)
# ----------------------------------------------------------
echo
echo "[3/6] Downloading latest HomeGuard package..."

rm -rf "$TMP_DIR"
trap 'rm -rf "$TMP_DIR"' ERR

git clone \
    --depth 1 \
    --filter=blob:none \
    --sparse \
    --branch "$BRANCH" \
    --single-branch \
    "$REPO_URL" "$TMP_DIR"

git -C "$TMP_DIR" sparse-checkout set --no-cone \
    /dist /package.json /package-lock.json /.env

# ----------------------------------------------------------
# 6. Verify package
# ----------------------------------------------------------
echo
echo "[4/6] Verifying package..."

for f in dist/homeguard-agent.js dist/tp_link_router.cjs package.json package-lock.json .env; do
    if [ ! -f "$TMP_DIR/$f" ]; then
        echo "ERROR: $f is missing from the download."
        exit 1
    fi
done

if ! grep -Eq '^AGENT_API_URL=.+$' "$TMP_DIR/.env"; then
    echo "ERROR: AGENT_API_URL is missing from .env."
    exit 1
fi

chmod 600 "$TMP_DIR/.env"

echo "Installing production dependencies..."
(cd "$TMP_DIR" && npm ci --omit=dev)

# ----------------------------------------------------------
# 7. Swap in the new version
# ----------------------------------------------------------
echo
echo "[5/6] Activating new version..."

rm -rf "$APP_DIR"
mv "$TMP_DIR" "$APP_DIR"
trap - ERR

mkdir -p "$DATA_DIR"
chmod 700 "$DATA_DIR"

if [ -f "$DATA_DIR/agent-identity.json" ]; then
    echo "Existing agent identity preserved."
else
    echo "No previous agent identity found. Pairing may be required."
fi

# ----------------------------------------------------------
# 8. Create the homeguard command
# ----------------------------------------------------------
echo
echo "[6/6] Creating homeguard command..."

mkdir -p "$BIN_DIR"

cat > "$COMMAND_FILE" <<'EOF'
#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail

APP_DIR="$HOME/homeguard-monitoring-agent"
DATA_DIR="$HOME/.homeguard"
LOG_FILE="$DATA_DIR/agent.log"
SESSION="homeguard"
PROCESS_PATTERN='[n]ode .*dist/homeguard-agent\.js'
BRANCH="master"

is_running() { pgrep -f "$PROCESS_PATTERN" >/dev/null 2>&1; }
has_session() { tmux has-session -t "$SESSION" 2>/dev/null; }

rotate_log() {
    mkdir -p "$DATA_DIR"
    if [ -f "$LOG_FILE" ] && [ "$(wc -c < "$LOG_FILE")" -gt 5242880 ]; then
        mv -f "$LOG_FILE" "$LOG_FILE.1"
    fi
}

case "${1:-start}" in

    start)
        [ -f "$APP_DIR/dist/homeguard-agent.js" ] || { echo "ERROR: HomeGuard is not installed."; exit 1; }
        [ -f "$APP_DIR/.env" ] || { echo "ERROR: .env is missing."; exit 1; }

        if is_running; then
            echo "HomeGuard is already running. Use: homeguard attach"
            exit 0
        fi

        # Keep the CPU awake while the screen is off.
        command -v termux-wake-lock >/dev/null 2>&1 && termux-wake-lock || true

        rotate_log
        has_session && tmux kill-session -t "$SESSION"

        tmux new-session -d -s "$SESSION" -c "$APP_DIR" \
            "node --env-file='$APP_DIR/.env' '$APP_DIR/dist/homeguard-agent.js'; echo; echo 'Agent exited. Press Enter to close.'; read"
        tmux pipe-pane -t "$SESSION" -o "cat >> '$LOG_FILE'"

        echo "Starting HomeGuard. Enter the router password when asked."
        echo "Then detach with: Ctrl+B, then D  (agent keeps running)"
        sleep 1
        exec tmux attach -t "$SESSION"
        ;;

    attach)
        has_session || { echo "HomeGuard session not found. Run: homeguard start"; exit 1; }
        exec tmux attach -t "$SESSION"
        ;;

    stop)
        if is_running; then
            pkill -TERM -f "$PROCESS_PATTERN" || true
            sleep 1
        fi
        has_session && tmux kill-session -t "$SESSION" || true
        command -v termux-wake-unlock >/dev/null 2>&1 && termux-wake-unlock || true
        echo "HomeGuard stopped."
        ;;

    status)
        if is_running; then echo "HomeGuard is running."; else echo "HomeGuard is not running."; fi
        ;;

    logs)
        [ -f "$LOG_FILE" ] || { echo "No log yet."; exit 0; }
        exec tail -n 100 -f "$LOG_FILE"
        ;;

    update)
        is_running && { echo "Stop HomeGuard before updating."; exit 1; }
        [ -d "$APP_DIR/.git" ] || { echo "ERROR: HomeGuard installation not found."; exit 1; }
        cd "$APP_DIR"
        git sparse-checkout set --no-cone /dist /package.json /package-lock.json /.env
        git fetch --depth=1 origin "$BRANCH"
        git reset --hard "origin/$BRANCH"
        [ -f .env ] && [ -f dist/homeguard-agent.js ] || { echo "ERROR: Updated package is incomplete."; exit 1; }
        chmod 600 .env
        npm ci --omit=dev
        echo "HomeGuard updated successfully."
        ;;

    uninstall)
        is_running && { echo "Stop HomeGuard first: homeguard stop"; exit 1; }
        rm -rf "$APP_DIR"
        if [ "${2:-}" = "--purge" ]; then
            rm -rf "$DATA_DIR"
            echo "Application and local data (identity, logs) removed."
        else
            echo "Application removed. Identity and logs kept in $DATA_DIR"
            echo "(use 'homeguard uninstall --purge' to remove them too)"
        fi
        rm -f "$0"
        ;;

    help|-h|--help)
        cat <<HELP
HomeGuard commands:
  homeguard start       Start agent in a tmux session (asks for router password)
  homeguard attach      Re-open the running agent session
  homeguard stop        Stop the agent
  homeguard status      Show whether the agent is running
  homeguard logs        Follow the agent log
  homeguard update      Update to the latest version
  homeguard uninstall   Remove the app (add --purge to remove identity/logs)
HELP
        ;;

    *)
        echo "Unknown command: $1 (run: homeguard help)"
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
echo "Start the agent:   homeguard start"
echo "Detach (keep it running): Ctrl+B, then D"
echo "Other commands:    homeguard help"
echo
echo "IMPORTANT for reliability:"
echo "  Android Settings > Apps > Termux > Battery > Unrestricted"
echo "  Do not swipe away the Termux notification."
echo