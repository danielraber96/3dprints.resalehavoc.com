#!/bin/bash
# Takes the shop offline from the internet (the tunnel stops). The site keeps
# running on your network. The tunnel and DNS record stay in Cloudflare, so
# npm run setup-tunnel brings it back.
set -euo pipefail
LABEL="com.resalehavoc.3dshop-tunnel"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
rm -f "$PLIST"
echo "The tunnel is stopped and will not start at login."
