#!/bin/bash
# Puts the shop online at https://3dshop.resalehavoc.com through a Cloudflare
# Tunnel: no open ports on your router, and Cloudflare provides the HTTPS
# certificate. Runs in the background and starts again when you log in.
#
# Needs: the resalehavoc.com domain added to a (free) Cloudflare account.
# Usage: npm run setup-tunnel
#   Other name:  SHOP_HOSTNAME=shop.example.com npm run setup-tunnel
#   Remove:      npm run remove-tunnel
set -euo pipefail

if [ "$(uname)" != "Darwin" ]; then
  echo "This script is for macOS." >&2
  exit 1
fi

HOSTNAME_PUBLIC="${SHOP_HOSTNAME:-3dshop.resalehavoc.com}"
TUNNEL="${TUNNEL_NAME:-3dshop}"
PORT="${PORT:-3000}"
CF_DIR="$HOME/.cloudflared"
CONFIG="$CF_DIR/$TUNNEL.yml"
LABEL="com.resalehavoc.3dshop-tunnel"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DIR="$(cd "$(dirname "$0")/.." && pwd)"
LOGDIR="$DIR/data/logs"

# 1. cloudflared
if ! command -v cloudflared >/dev/null 2>&1; then
  if ! command -v brew >/dev/null 2>&1; then
    echo "Homebrew is needed to install cloudflared. Install it from https://brew.sh, then run this again." >&2
    exit 1
  fi
  echo "Installing cloudflared…"
  brew install cloudflared
fi
CLOUDFLARED="$(command -v cloudflared)"

# 2. Log in to Cloudflare (opens your browser once; pick resalehavoc.com).
if [ ! -f "$CF_DIR/cert.pem" ]; then
  echo ""
  echo "A browser window will open. Log in to Cloudflare and choose resalehavoc.com."
  "$CLOUDFLARED" tunnel login
fi

# 3. The tunnel itself (made once, reused after that).
tunnel_id() {
  "$CLOUDFLARED" tunnel list --output json 2>/dev/null | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const t=(JSON.parse(s||'[]')||[]).find(x=>x.name===process.argv[1]);console.log(t?t.id:'')})" "$TUNNEL"
}
TUNNEL_ID="$(tunnel_id)"
if [ -z "$TUNNEL_ID" ]; then
  echo "Creating the tunnel \"$TUNNEL\"…"
  "$CLOUDFLARED" tunnel create "$TUNNEL"
  TUNNEL_ID="$(tunnel_id)"
fi
CREDS="$CF_DIR/$TUNNEL_ID.json"
if [ ! -f "$CREDS" ]; then
  echo "The tunnel \"$TUNNEL\" exists but its key file ($CREDS) is not on this Mac." >&2
  echo "Delete it in the Cloudflare dashboard (Zero Trust > Networks > Tunnels), or run: cloudflared tunnel delete $TUNNEL, then run this again." >&2
  exit 1
fi

# 4. Its own config file, so any other tunnels on this Mac are left alone.
cat > "$CONFIG" <<YAML
tunnel: $TUNNEL_ID
credentials-file: $CREDS
ingress:
  - hostname: $HOSTNAME_PUBLIC
    service: http://localhost:$PORT
  - service: http_status:404
YAML

# 5. Point the address at the tunnel.
echo "Pointing $HOSTNAME_PUBLIC at the tunnel…"
if ! "$CLOUDFLARED" tunnel route dns --overwrite-dns "$TUNNEL" "$HOSTNAME_PUBLIC"; then
  echo "Could not set the DNS record. In the Cloudflare dashboard, check that resalehavoc.com is on this account," >&2
  echo "then add a CNAME record: ${HOSTNAME_PUBLIC%%.*} -> $TUNNEL_ID.cfargotunnel.com (proxied)." >&2
  exit 1
fi

# 6. Run it in the background, at login, restarting if it stops.
mkdir -p "$LOGDIR" "$HOME/Library/LaunchAgents"
cat > "$PLIST" <<PLISTXML
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$CLOUDFLARED</string>
    <string>tunnel</string>
    <string>--no-autoupdate</string>
    <string>--config</string>
    <string>$CONFIG</string>
    <string>run</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$LOGDIR/tunnel.log</string>
  <key>StandardErrorPath</key><string>$LOGDIR/tunnel.log</string>
</dict>
</plist>
PLISTXML
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"

echo ""
echo "Done. In a minute or two the shop is online at: https://$HOSTNAME_PUBLIC"
echo "Make sure the site itself is running (npm run install-service), and that"
echo "Settings > General > Public URL in the admin is https://$HOSTNAME_PUBLIC"
echo "Tunnel log: $LOGDIR/tunnel.log"
