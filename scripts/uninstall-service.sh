#!/bin/bash
# Stops and removes the background service installed by install-service.sh.
LABEL="com.resalehavoc.3dprints"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null && echo "Service stopped." || echo "The service was not running."
rm -f "$HOME/Library/LaunchAgents/$LABEL.plist"
echo "Service removed. Start the site by hand with: npm start"
