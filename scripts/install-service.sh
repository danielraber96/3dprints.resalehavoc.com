#!/bin/bash
# Installs the site as a background service on macOS.
# It starts when you log in, restarts if it stops, and updates itself from GitHub.
# Usage: npm run install-service      Remove with: npm run uninstall-service
set -euo pipefail

if [ "$(uname)" != "Darwin" ]; then
  echo "This installer is for macOS. On other systems, run: npm run autoupdate" >&2
  exit 1
fi

DIR="$(cd "$(dirname "$0")/.." && pwd)"
NODE="$(command -v node)"
LABEL="com.resalehavoc.3dprints"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOGDIR="$DIR/data/logs"
PORT="${PORT:-3000}"

mkdir -p "$LOGDIR" "$HOME/Library/LaunchAgents"

# Stop a copy that is already running on the port (for example one started with npm start).
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t >/dev/null 2>&1; then
  if launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1; then
    : # it's this service; it is replaced below
  else
    echo "Something is already using port $PORT. Stop it first (Ctrl+C in the Terminal running npm start), then run this again." >&2
    exit 1
  fi
fi

cat > "$PLIST" <<PLISTEOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE</string>
    <string>$DIR/scripts/autoupdate.js</string>
  </array>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$(dirname "$NODE"):/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
    <key>PORT</key><string>$PORT</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$LOGDIR/site.log</string>
  <key>StandardErrorPath</key><string>$LOGDIR/site.log</string>
</dict>
</plist>
PLISTEOF

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"

sleep 3
if curl -fsS -o /dev/null "http://localhost:$PORT"; then
  echo ""
  echo "The site is running in the background at http://localhost:$PORT"
  echo "It checks GitHub for updates every 2 minutes and restarts itself after updating."
  echo "You can close this Terminal window."
  echo ""
  echo "Watch what it's doing:  tail -f \"$LOGDIR/site.log\""
  echo "Remove the service:     npm run uninstall-service"
else
  echo "The service was installed but the site isn't answering yet. Check the log:" >&2
  echo "  tail -n 50 \"$LOGDIR/site.log\"" >&2
  exit 1
fi
