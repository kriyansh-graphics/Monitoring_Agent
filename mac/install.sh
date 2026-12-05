
#!/bin/bash

set -Eeuo pipefail

REPO="https://github.com/kriyansh-graphics/Monitoring_Agent"
BRANCH="master"

APP_DIR="$HOME/.local/share/homeguard-monitoring-agent"
BIN_DIR="$HOME/.local/bin"
NODE_DIR="$HOME/.local/opt"

API_URL="https://hdrxqsbkjfnoruwevwkk.supabase.co/functions/v1/monitoring-agent"

echo "=================================================="
echo " HOMEGUARD MONITORING AGENT - macOS INSTALLER"
echo "=================================================="

if [[ "$(uname -s)" != "Darwin" ]]; then
    echo "ERROR: This installer is for macOS."
    exit 1
fi

mkdir -p "$BIN_DIR" "$NODE_DIR" "$HOME/.local/share"

# --------------------------------------------------
# 1. Detect architecture
# --------------------------------------------------

ARCH="$(uname -m)"

case "$ARCH" in
    arm64)
        NODE_ARCH="arm64"
        ;;
    x86_64)
        NODE_ARCH="x64"
        ;;
    *)
        echo "Unsupported Mac architecture: $ARCH"
        exit 1
        ;;
esac

echo "Mac architecture: $ARCH"

# --------------------------------------------------
# 2. Locate or install Node.js
# --------------------------------------------------

NODE_CMD=""

if command -v node >/dev/null 2>&1; then
    CURRENT_NODE="$(node -p 'process.versions.node')"
    CURRENT_MAJOR="${CURRENT_NODE%%.*}"

    CURRENT_MINOR="$(node -p 'Number(process.versions.node.split(".")[1])')"

    if (( CURRENT_MAJOR > 20 || (CURRENT_MAJOR == 20 && CURRENT_MINOR >= 6) )); then
        NODE_CMD="$(command -v node)"
    fi

fi

if [[ -z "$NODE_CMD" ]]; then

    echo
    echo "Installing Node.js 22..."

    VERSION="$(
        curl -fsSL https://nodejs.org/dist/index.tab |
        awk -F '\t' '$1 ~ /^v22\./ { print $1; exit }'
    )"

    if [[ -z "$VERSION" ]]; then
        echo "ERROR: Could not determine the latest Node.js 22 release."
        exit 1
    fi

    ARCHIVE="node-${VERSION}-darwin-${NODE_ARCH}.tar.gz"
    URL="https://nodejs.org/dist/${VERSION}/${ARCHIVE}"

    TMP_DIR="$(mktemp -d)"
    trap 'rm -rf "$TMP_DIR"' EXIT

    curl -fL "$URL" -o "$TMP_DIR/$ARCHIVE"

    tar -xzf "$TMP_DIR/$ARCHIVE" -C "$NODE_DIR"

    NODE_HOME="$NODE_DIR/node-${VERSION}-darwin-${NODE_ARCH}"
    NODE_CMD="$NODE_HOME/bin/node"

    if [[ ! -x "$NODE_CMD" ]]; then
        echo "ERROR: Node.js installation failed."
        exit 1
    fi

    echo "Installed Node.js $VERSION"
fi

NODE_HOME="$(dirname "$(dirname "$NODE_CMD")")"
NPM_CMD="$NODE_HOME/bin/npm"

if [[ ! -x "$NPM_CMD" ]]; then
    echo "ERROR: npm was not found alongside Node.js."
    exit 1
fi

NODE_VERSION="$("$NODE_CMD" -p 'process.versions.node')"
echo "Using Node.js $NODE_VERSION"

# --------------------------------------------------
# 3. Download source
# --------------------------------------------------

echo
echo "Downloading HomeGuard source..."

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

ZIP_URL="${REPO}/archive/refs/heads/${BRANCH}.zip"

curl -fL "$ZIP_URL" -o "$TMP_DIR/source.zip"

unzip -q "$TMP_DIR/source.zip" -d "$TMP_DIR"

SOURCE_DIR="$TMP_DIR/Monitoring_Agent-${BRANCH}"

if [[ ! -f "$SOURCE_DIR/package.json" ]]; then
    echo "ERROR: package.json not found in downloaded source."
    exit 1
fi

# --------------------------------------------------
# 4. Preserve existing .env
# --------------------------------------------------

if [[ -f "$APP_DIR/.env" ]]; then
    cp "$APP_DIR/.env" "$TMP_DIR/existing.env"
fi

# --------------------------------------------------
# 5. Replace application directory
# --------------------------------------------------

mkdir -p "$(dirname "$APP_DIR")"

BACKUP_DIR="${APP_DIR}.backup"

rm -rf "$BACKUP_DIR"

if [[ -d "$APP_DIR" ]]; then
    mv "$APP_DIR" "$BACKUP_DIR"
fi

if ! mv "$SOURCE_DIR" "$APP_DIR"; then
    if [[ -d "$BACKUP_DIR" ]]; then
        mv "$BACKUP_DIR" "$APP_DIR"
    fi
    echo "ERROR: Could not install application source."
    exit 1
fi

cd "$APP_DIR"

if [[ -f "$TMP_DIR/existing.env" ]]; then
    cp "$TMP_DIR/existing.env" "$APP_DIR/.env"
fi

# --------------------------------------------------
# 6. Create environment configuration
# --------------------------------------------------

if [[ ! -f "$APP_DIR/.env" ]]; then
    cat > "$APP_DIR/.env" <<EOF
AGENT_API_URL=$API_URL
SCAN_INTERVAL_MS=60000
HEARTBEAT_INTERVAL_MS=120000
CONFIG_REFRESH_INTERVAL_MS=300000
LOG_LEVEL=INFO
EOF
    chmod 600 "$APP_DIR/.env"
    echo "Created .env"
else
    echo "Existing .env preserved."
fi

# --------------------------------------------------
# 7. Install production dependencies
# --------------------------------------------------

echo
echo "Installing production dependencies..."

"$NPM_CMD" ci --omit=dev

# --------------------------------------------------
# 8. Create HomeGuard command
# --------------------------------------------------

mkdir -p "$BIN_DIR"

cat > "$BIN_DIR/homeguard" <<EOF
#!/bin/bash

APP_DIR="$APP_DIR"
NODE_CMD="$NODE_CMD"
NPM_CMD="$NPM_CMD"

case "\${1:-start}" in

    start)
        cd "\$APP_DIR" || exit 1

        if pgrep -f '[n]ode --env-file=.env src/index.js' >/dev/null; then
            echo "HomeGuard appears to be running already."
            exit 0
        fi

        echo "Starting HomeGuard..."
        echo "Keep this Terminal session open."
        exec "\$NODE_CMD" --env-file=.env src/index.js
        ;;

    update)
        if pgrep -f '[n]ode --env-file=.env src/index.js' >/dev/null; then
            echo "Stop the running agent with Ctrl+C before updating."
            exit 1
        fi

        INSTALLER_URL="$REPO/raw/refs/heads/$BRANCH/installer/macos/install.sh"

        curl -fsSL "\$INSTALLER_URL" -o /tmp/homeguard-install.sh
        /bin/bash /tmp/homeguard-install.sh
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

# --------------------------------------------------
# 9. PATH guidance
# --------------------------------------------------

SHELL_RC="$HOME/.zshrc"

if [[ -n "${BASH_VERSION:-}" ]]; then
    SHELL_RC="$HOME/.bash_profile"
fi

if ! grep -q 'HOMEGUARD_BIN_PATH' "$SHELL_RC" 2>/dev/null; then
    {
        echo
        echo '# HOMEGUARD_BIN_PATH'
        echo 'export PATH="$HOME/.local/bin:$PATH"'
    } >> "$SHELL_RC"
fi

# --------------------------------------------------
# Configure PATH for zsh and bash
# --------------------------------------------------

BIN_DIR="$HOME/.local/bin"
PATH_LINE='export PATH="$HOME/.local/bin:$PATH"'

add_path_to_profile() {
    local profile="$1"

    touch "$profile"

    if ! grep -Fq "$PATH_LINE" "$profile"; then
        echo "" >> "$profile"
        echo "# HomeGuard command-line tools" >> "$profile"
        echo "$PATH_LINE" >> "$profile"
        echo "Added ~/.local/bin to $profile"
    fi
}

add_path_to_profile "$HOME/.zshrc"
add_path_to_profile "$HOME/.bash_profile"

# Make the command available immediately in the current installer session
export PATH="$BIN_DIR:$PATH"

echo ""
echo "PATH configured successfully."
echo "HomeGuard command: $(command -v homeguard)"

echo
echo "=================================================="
echo " INSTALLATION COMPLETED"
echo "=================================================="
echo
echo "Application: $APP_DIR"
echo "Command:     $BIN_DIR/homeguard"
echo
echo "Open a new Terminal window, then run:"
echo
echo "    homeguard start"
echo
echo "Other commands:"
echo "    homeguard status"
echo "    homeguard update"
echo
echo "The router password will be requested at runtime."
echo "It is not saved by this installer."
echo
