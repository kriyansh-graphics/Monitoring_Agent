#!/data/data/com.termux/files/usr/bin/bash
# ==========================================================
# HOMEGUARD ANDROID INSTALLER (single file)
#
# Install:
#   curl -fsSL https://raw.githubusercontent.com/kriyansh-graphics/Monitoring_Agent/master/install-android.sh | bash
# With a pairing code:
#   ... | bash -s -- --code ABCD-1234
#
# What it does:
#   1. Brings all Termux packages to one consistent set (Termux does
#      not support partial upgrades), verifies the tools by running
#      them, and on failure retries / switches mirror / reinstalls.
#   2. Downloads the app (git first, GitHub archive as fallback).
#   3. Installs the 'homeguard' command and the reboot (boot) script.
# Option --app-only skips step 1 (used by 'homeguard update').
# Everything is logged to ~/.homeguard/install.log
# ==========================================================
set -uo pipefail

RAW_BASE="https://raw.githubusercontent.com/kriyansh-graphics/Monitoring_Agent/master"
REPO_URL="https://github.com/kriyansh-graphics/Monitoring_Agent.git"
REPO_NAME="Monitoring_Agent"
BRANCH="master"
TARBALL_URL="https://codeload.github.com/kriyansh-graphics/$REPO_NAME/tar.gz/refs/heads/$BRANCH"

APP_DIR="$HOME/homeguard-monitoring-agent"
TMP_DIR="$HOME/.homeguard-new"
DATA_DIR="$HOME/.homeguard"
SETUP_DIR="$DATA_DIR/setup"
LOG_FILE="$DATA_DIR/install.log"
PROCESS_PATTERN='[n]ode .*dist/homeguard-agent\.js'

die() {
    echo
    echo "ERROR: $*"
    echo "Log file: $LOG_FILE"
    echo "To retry the full fix later, run the install command again."
    exit 1
}

retry() { # retry <count> <command...>
    local n="$1" i
    shift
    for ((i = 1; i <= n; i++)); do
        "$@" && return 0
        echo "  attempt $i/$n failed"
        [ "$i" -lt "$n" ] && sleep $((i * 3))
    done
    return 1
}

# ----------------------------------------------------------
# Part 1: make Termux consistent and verified
# ----------------------------------------------------------
APT_OPTS=(-y -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold)
CORE_PACKAGES=(curl git nodejs-lts tmux procps)

sync_system() {
    apt-get update && apt-get "${APT_OPTS[@]}" full-upgrade
}

install_core() {
    apt-get "${APT_OPTS[@]}" install "${CORE_PACKAGES[@]}"
}

# Runs each tool; a broken library link ("CANNOT LINK") makes it fail.
toolchain_ok() {
    local bad=0 c
    for c in "curl --version" "git --version" "node -v" "npm -v" "tmux -V" "pgrep --version"; do
        if ! $c >/dev/null 2>&1; then
            echo "  [FAIL] ${c%% *}"
            bad=1
        fi
    done
    return $bad
}

use_mirror() {
    local sources="$PREFIX/etc/apt/sources.list"
    [ -z "$1" ] && return 0
    [ -f "$sources.homeguard-orig" ] || cp "$sources" "$sources.homeguard-orig" 2>/dev/null || true
    printf 'deb %s stable main\n' "$1" > "$sources"
}

prepare_termux() {
    local sources="$PREFIX/etc/apt/sources.list" mirror
    # "" = keep the current mirror; then known official Termux mirrors.
    local mirrors=(
        ""
        "https://packages-cf.termux.dev/apt/termux-main"
        "https://packages.termux.dev/apt/termux-main"
        "https://grimler.se/termux/termux-main"
    )

    for mirror in "${mirrors[@]}"; do
        echo
        echo ">>> Using: ${mirror:-current mirror}"
        use_mirror "$mirror"

        if retry 2 sync_system && retry 2 install_core; then
            toolchain_ok && return 0
            echo "Tools are inconsistent. Reinstalling core libraries..."
            apt-get "${APT_OPTS[@]}" install --reinstall openssl libcurl "${CORE_PACKAGES[@]}"
            toolchain_ok && return 0
        fi
        echo "This mirror did not work. Trying the next one..."
    done

    [ -f "$sources.homeguard-orig" ] && cp "$sources.homeguard-orig" "$sources"
    return 1
}

# ----------------------------------------------------------
# Part 2: download the app (git first, archive as fallback)
# ----------------------------------------------------------
fetch_with_git() {
    rm -rf "$TMP_DIR"
    git clone --depth 1 --filter=blob:none --sparse \
        --branch "$BRANCH" --single-branch "$REPO_URL" "$TMP_DIR" &&
    git -C "$TMP_DIR" sparse-checkout set --no-cone \
        /dist /package.json /package-lock.json /.env
}

fetch_with_tarball() {
    local top="$REPO_NAME-$BRANCH"
    rm -rf "$TMP_DIR"
    mkdir -p "$TMP_DIR"
    curl -fsSL --retry 3 --retry-delay 2 --connect-timeout 15 "$TARBALL_URL" |
        tar -xz -C "$TMP_DIR" --strip-components=1 --wildcards \
            "$top/dist/*" "$top/package.json" "$top/package-lock.json" "$top/.env"
}

install_app() {
    local attempt f

    trap 'rm -rf "$TMP_DIR"' EXIT

    echo
    echo "[2/3] Checking environment..."

    if pgrep -f "$PROCESS_PATTERN" >/dev/null 2>&1; then
        die "HomeGuard is running. Run 'homeguard stop' first, then try again."
    fi

    command -v node >/dev/null 2>&1 || die "Node.js is missing. Run the full install command again."

    local node_version node_major node_minor
    node_version="$(node -p 'process.versions.node' 2>/dev/null)" ||
        die "Node.js does not run. Run the full install command again."
    node_major="${node_version%%.*}"
    node_minor="$(echo "$node_version" | cut -d. -f2)"
    echo "Node.js: $node_version"

    if (( node_major < 20 || (node_major == 20 && node_minor < 6) )); then
        die "Node.js 20.6 or later is required (this phone has $node_version)."
    fi

    echo
    echo "[3/3] Downloading and installing HomeGuard..."

    local fetched=0
    for attempt in 1 2; do
        if fetch_with_git; then fetched=1; break; fi
        echo "git download failed (attempt $attempt). Trying the GitHub archive instead..."
        if fetch_with_tarball; then fetched=1; break; fi
        echo "Archive download failed (attempt $attempt). Retrying..."
        sleep 5
    done
    [ "$fetched" -eq 1 ] || die "Could not download HomeGuard. Check the internet connection."

    for f in dist/homeguard-agent.js dist/tp_link_router.cjs package.json package-lock.json .env; do
        [ -f "$TMP_DIR/$f" ] || die "$f is missing from the download."
    done

    grep -Eq '^AGENT_API_URL=.+$' "$TMP_DIR/.env" || die "AGENT_API_URL is missing from .env."
    chmod 600 "$TMP_DIR/.env"

    local npm_ok=0
    for attempt in 1 2 3; do
        if (cd "$TMP_DIR" && npm ci --omit=dev); then
            npm_ok=1
            break
        fi
        echo "npm install failed (attempt $attempt/3). Retrying..."
        npm cache verify >/dev/null 2>&1 || true
        sleep $((attempt * 5))
    done
    [ "$npm_ok" -eq 1 ] || die "Could not install dependencies."

    # Swap in the new version (the old one was kept until now).
    rm -rf "$APP_DIR"
    mv "$TMP_DIR" "$APP_DIR" || die "Could not activate the new version."

    if [ -f "$DATA_DIR/agent-identity.json" ]; then
        echo "Existing agent identity preserved."
    else
        echo "No previous agent identity found. Pairing may be required."
    fi

    if [ -n "$PAIR_CODE" ]; then
        ( umask 077; printf '%s' "$PAIR_CODE" > "$DATA_DIR/pairing-code" )
        echo "Pairing code saved for first start."
    fi

    install_command
    install_boot_script

    echo
    echo "=========================================================="
    echo " INSTALLATION COMPLETED SUCCESSFULLY"
    echo "=========================================================="
    echo
    [ -f "$DATA_DIR/pairing-code" ] && { echo "Pairing code received for first start."; echo; }
    echo "Start the agent:   homeguard start"
    echo "Detach (keep it running): Ctrl+B, then D"
    echo "Other commands:    homeguard help"
    echo
    echo "Restart after phone reboot: installed (homeguard autostart off to disable)."
    echo "  Needs the Termux:Boot app (open it once). The phone must be unlocked"
    echo "  once after each reboot unless it has no screen lock."
    echo
    echo "IMPORTANT for reliability:"
    echo "  Android Settings > Apps > Termux > Battery > Unrestricted"
    echo "  Do not swipe away the Termux notification."
    echo
}

# ----------------------------------------------------------
# The 'homeguard' command. Written to a new file, then moved into
# place, because this installer may be started from the command itself.
# ----------------------------------------------------------
install_command() {
    local cmd="$PREFIX/bin/homeguard"
    mkdir -p "$PREFIX/bin"

    cat > "$cmd.new" <<'LAUNCHER'
#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail

RAW_BASE="__RAW_BASE__"
APP_DIR="$HOME/homeguard-monitoring-agent"
DATA_DIR="$HOME/.homeguard"
LOG_FILE="$DATA_DIR/agent.log"
SESSION="homeguard"
PROCESS_PATTERN='[n]ode .*dist/homeguard-agent\.js'

is_running() { pgrep -f "$PROCESS_PATTERN" >/dev/null 2>&1; }
has_session() { tmux has-session -t "$SESSION" 2>/dev/null; }

rotate_log() {
    mkdir -p "$DATA_DIR"
    if [ -f "$LOG_FILE" ] && [ "$(wc -c < "$LOG_FILE")" -gt 5242880 ]; then
        mv -f "$LOG_FILE" "$LOG_FILE.1"
    fi
}

# Download the installer from the repo and run it (extra arguments are passed on).
fetch_and_run() {
    local tmp rc=0
    tmp="$(mktemp)"
    if ! curl -fsSL --retry 3 --retry-delay 2 "$RAW_BASE/install-android.sh" -o "$tmp" || [ ! -s "$tmp" ]; then
        rm -f "$tmp"
        echo "Could not download the installer. Check the internet connection."
        return 1
    fi
    bash "$tmp" "$@" || rc=$?
    rm -f "$tmp"
    return "$rc"
}

case "${1:-start}" in

    start)
        [ -f "$APP_DIR/dist/homeguard-agent.js" ] || { echo "ERROR: HomeGuard is not installed."; exit 1; }
        [ -f "$APP_DIR/.env" ] || { echo "ERROR: .env is missing."; exit 1; }

        if is_running; then
            echo "HomeGuard is already running. Use: homeguard attach"
            exit 0
        fi

        # A pairing code that was never used should not stay on disk.
        find "$DATA_DIR/pairing-code" -mmin +30 -delete 2>/dev/null || true

        command -v termux-wake-lock >/dev/null 2>&1 && termux-wake-lock || true

        rotate_log
        has_session && tmux kill-session -t "$SESSION" || true

        tmux new-session -d -s "$SESSION" -c "$APP_DIR" \
            "node --env-file='$APP_DIR/.env' '$APP_DIR/dist/homeguard-agent.js'; echo; echo 'Agent exited. Press Enter to close.'; read"
        tmux pipe-pane -t "$SESSION" -o "cat >> '$LOG_FILE'"

        echo "Starting HomeGuard. Answer the agent's questions when asked."
        echo "Then detach with: Ctrl+B, then D  (agent keeps running)"
        sleep 1
        exec tmux attach -t "$SESSION"
        ;;

    attach)
        has_session || { echo "HomeGuard session not found. Run: homeguard start"; exit 1; }
        exec tmux attach -t "$SESSION"
        ;;

    stop)
        # Kill the session first, then any leftover agent process.
        has_session && tmux kill-session -t "$SESSION" || true
        if is_running; then
            pkill -TERM -f "$PROCESS_PATTERN" || true
            sleep 1
        fi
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
        is_running && { echo "Stop HomeGuard before updating (homeguard stop)."; exit 1; }
        fetch_and_run --app-only
        ;;

    repair)
        is_running && { echo "Stop HomeGuard before repairing (homeguard stop)."; exit 1; }
        echo "Repairing Termux packages and reinstalling HomeGuard..."
        fetch_and_run || {
            echo "If curl itself is broken, run:"
            echo "  apt-get update && apt-get -y full-upgrade"
            echo "then run: homeguard repair"
            exit 1
        }
        ;;

    autostart)
        BOOT_FILE="$HOME/.termux/boot/homeguard"
        BOOT_SAVED="$DATA_DIR/setup/homeguard-boot.sh"
        case "${2:-status}" in
            on)
                [ -f "$BOOT_SAVED" ] || { echo "Boot script not found. Run: homeguard update"; exit 1; }
                mkdir -p "$HOME/.termux/boot"
                cp -f "$BOOT_SAVED" "$BOOT_FILE.new"
                chmod 700 "$BOOT_FILE.new"
                mv -f "$BOOT_FILE.new" "$BOOT_FILE"
                rm -f "$DATA_DIR/autostart-disabled"
                echo "Autostart enabled."
                echo "Needs the Termux:Boot app (opened once) and Termux battery set to Unrestricted."
                ;;
            off)
                rm -f "$BOOT_FILE"
                mkdir -p "$DATA_DIR"
                touch "$DATA_DIR/autostart-disabled"
                echo "Autostart disabled."
                ;;
            status)
                if [ -f "$BOOT_FILE" ]; then echo "Autostart: enabled"; else echo "Autostart: disabled"; fi
                ;;
            *)
                echo "Usage: homeguard autostart on|off|status"
                exit 1
                ;;
        esac
        ;;

    uninstall)
        is_running && { echo "Stop HomeGuard first: homeguard stop"; exit 1; }
        rm -rf "$APP_DIR"
        rm -f "$DATA_DIR/pairing-code" "$HOME/.termux/boot/homeguard"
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
  homeguard start       Start the agent in a tmux session
  homeguard attach      Re-open the running agent session
  homeguard stop        Stop the agent
  homeguard status      Show whether the agent is running
  homeguard logs        Follow the agent log
  homeguard update      Update to the latest version
  homeguard repair      Fix Termux packages and reinstall HomeGuard
  homeguard autostart   on | off | status  (start the agent after phone reboot)
  homeguard uninstall   Remove the app (add --purge to remove identity/logs)
HELP
        ;;

    *)
        echo "Unknown command: $1 (run: homeguard help)"
        exit 1
        ;;
esac
LAUNCHER

    sed -i "s|__RAW_BASE__|$RAW_BASE|" "$cmd.new"
    chmod 700 "$cmd.new"
    mv -f "$cmd.new" "$cmd"
}

# ----------------------------------------------------------
# Boot script: written to ~/.homeguard/setup/, then copied into
# Termux:Boot's folder (skipped if the user ran 'autostart off').
# Nothing is downloaded at boot.
# ----------------------------------------------------------
install_boot_script() {
    local saved="$SETUP_DIR/homeguard-boot.sh"
    local boot_file="$HOME/.termux/boot/homeguard"

    mkdir -p "$SETUP_DIR"

    cat > "$saved.new" <<'BOOT'
#!/data/data/com.termux/files/usr/bin/bash
# HomeGuard boot script (run by Termux:Boot after the phone boots).
# Manage with: homeguard autostart on | off | status
export PATH="/data/data/com.termux/files/usr/bin:$PATH"

APP="$HOME/homeguard-monitoring-agent"
DATA="$HOME/.homeguard"
LOG="$DATA/agent.log"

mkdir -p "$DATA"

# Keep the CPU awake so Android does not stop the agent.
termux-wake-lock

# Give Wi-Fi time to connect after boot.
sleep 20

# Nothing to start if HomeGuard is not installed.
[ -f "$APP/dist/homeguard-agent.js" ] || exit 0

# Do not start a second copy.
pgrep -f '[n]ode .*dist/homeguard-agent\.js' >/dev/null 2>&1 && exit 0
tmux has-session -t homeguard 2>/dev/null && exit 0

tmux new-session -d -s homeguard -c "$APP" \
    "node --env-file='$APP/.env' '$APP/dist/homeguard-agent.js'; echo; echo 'Agent exited. Press Enter to close.'; read"
tmux pipe-pane -t homeguard -o "cat >> '$LOG'"
BOOT

    mv -f "$saved.new" "$saved"
    chmod 700 "$saved"

    if [ -f "$DATA_DIR/autostart-disabled" ]; then
        echo "Autostart is disabled (homeguard autostart on to enable)."
    else
        mkdir -p "$HOME/.termux/boot"
        cp -f "$saved" "$boot_file.new"
        chmod 700 "$boot_file.new"
        mv -f "$boot_file.new" "$boot_file"
        echo "Autostart script installed for Termux:Boot."
    fi
}

# ----------------------------------------------------------
# Main (everything above is only definitions, so the whole
# script is read before anything runs, even via curl | bash)
# ----------------------------------------------------------
main() {
    PAIR_CODE="${HOMEGUARD_PAIR_CODE:-}"
    local app_only=0

    while [ $# -gt 0 ]; do
        case "$1" in
            --code)     PAIR_CODE="${2:-}"; shift 2 || shift ;;
            --code=*)   PAIR_CODE="${1#--code=}"; shift ;;
            --app-only) app_only=1; shift ;;
            *)          shift ;;
        esac
    done

    if [ -z "${PREFIX:-}" ] || [ ! -x "$PREFIX/bin/pkg" ]; then
        echo "ERROR: Run this installer inside Termux."
        echo "Install Termux from F-Droid or GitHub (not the Play Store)."
        exit 1
    fi

    if [ -n "$PAIR_CODE" ] && ! [[ "$PAIR_CODE" =~ ^[A-Za-z0-9-]{6,64}$ ]]; then
        echo "ERROR: The pairing code has an invalid format."
        exit 1
    fi

    mkdir -p "$SETUP_DIR"
    chmod 700 "$DATA_DIR" "$SETUP_DIR"
    exec > >(tee -a "$LOG_FILE") 2>&1
    export DEBIAN_FRONTEND=noninteractive

    echo
    echo "=========================================================="
    echo " HOMEGUARD ANDROID INSTALLER"
    echo "=========================================================="
    echo "Log file: $LOG_FILE"

    if [ "$app_only" -ne 1 ]; then
        echo
        echo "[1/3] Bringing Termux packages to one consistent set..."
        echo "(the first run can take several minutes)"
        if ! prepare_termux; then
            echo
            echo "=========================================================="
            echo " COULD NOT PREPARE TERMUX AUTOMATICALLY"
            echo "=========================================================="
            echo "Check the internet connection and that Termux came from"
            echo "F-Droid or GitHub, then run the install command again."
            echo "If it still fails, send this file to support: $LOG_FILE"
            exit 1
        fi
    fi

    install_app
}

main "$@"
