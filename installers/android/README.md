# HomeGuard Android / Termux deployment

Target: Termux on Android 9 or later, initially tested on a Redmi device.

## Prerequisites

1. Install Termux from F-Droid: https://f-droid.org/packages/com.termux/
2. Optionally install Termux:Boot from the same source:
   https://f-droid.org/packages/com.termux.boot/
3. Open Termux at least once.

Do not mix Termux and add-on APKs from different distribution sources because their signatures may differ.

## One-command installation

After `android/install.sh` has been committed to the repository's `master` branch, run this inside Termux:

```bash
pkg install -y curl && curl -fsSL https://raw.githubusercontent.com/kriyansh-graphics/Monitoring_Agent/master/android/install.sh | bash
```

The installer:
- updates Termux packages;
- installs Node.js LTS, Git, curl and procps;
- checks Node.js >= 20.6 (required for `--env-file`);
- clones or updates the `master` branch;
- installs production dependencies only;
- creates `.env` with the existing Edge Function URL and monitoring intervals;
- installs the `homeguard` command;
- installs a Termux:Boot reminder script.

## Start

```bash
homeguard start
```

The agent runs in the foreground so its existing interactive prompts work. Enter the Agent Code if pairing is required, followed by the router administrator password.

Press Ctrl+C in that terminal to stop the agent cleanly.

## Other commands

```bash
homeguard status
homeguard update
homeguard help
```

## Password and reboot behaviour

The current agent intentionally asks for the router password at each start and does not persist it. Therefore, the Termux:Boot script does NOT automatically start monitoring after a reboot. It records a reminder and, if Termux:API is installed, displays a notification asking the parent to open Termux and run `homeguard start`.

This is intentional: unattended restart after reboot requires an explicit design change to secure credential storage (for example, Android Keystore-backed storage in a native app). The installer does not silently change that policy.

## Redmi settings

On the phone, where available:
- allow Termux background activity;
- set Termux battery usage to No restrictions;
- enable Termux and Termux:Boot under Autostart;
- lock Termux in Recents if MIUI/HyperOS provides that option;
- keep the phone connected to power and home Wi-Fi.

Menu names vary by Redmi model and MIUI version.

## Security

- Router password is never written to `.env`.
- Agent pairing credential remains in the existing `~/.homeguard/agent-identity.json`.
- Supabase service-role credentials are not placed on the phone.
- `.env` is created with restrictive file permissions.
- Only production npm dependencies are installed.
