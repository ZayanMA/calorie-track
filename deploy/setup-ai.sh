#!/usr/bin/env bash
# Sets up the "Ask AI" macro lookup on the Pi: installs the Claude Code CLI if
# missing, makes sure it is logged in, and runs a real lookup the same way the
# server does. Run it as the user the service runs as (not with sudo):
#   bash ~/calorie-track/deploy/setup-ai.sh
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SERVICE_USER="$(sed -n 's/^User=//p' "$APP_DIR/deploy/calorie-track.service")"

if [ "$(id -u)" = 0 ]; then
  echo "Don't run this as root. Run it as '$SERVICE_USER', the user the service runs as." >&2
  exit 1
fi
if [ -n "$SERVICE_USER" ] && [ "$(id -un)" != "$SERVICE_USER" ]; then
  echo "Warning: the service runs as '$SERVICE_USER' but you are '$(id -un)'." >&2
  echo "The login must belong to '$SERVICE_USER'." >&2
fi

export PATH="$HOME/.local/bin:$PATH"

# 1. Install
if ! command -v claude >/dev/null 2>&1; then
  echo "==> Installing Claude Code CLI"
  curl -fsSL https://claude.ai/install.sh | bash
fi
echo "==> $(claude --version) at $(command -v claude)"

# 2. Log in (with your Claude Pro/Max subscription)
logged_in() { claude auth status 2>/dev/null | grep -q '"loggedIn": *true'; }
if [ -n "${CLAUDE_CODE_OAUTH_TOKEN:-}" ] || logged_in; then
  echo "==> Logged in"
else
  echo "==> Not logged in. Opening sign-in: open the link it prints on any device,"
  echo "    sign in with your Claude account, and paste the code back here."
  claude auth login
  logged_in || { echo "Still not logged in." >&2; exit 1; }
fi

# 3. Real lookup, exactly as the server does it
echo "==> Test lookup"
cd "$APP_DIR"
node ai.js "2 eggs"

echo
echo "All good. Restart the app so it picks this up:"
echo "  sudo systemctl restart calorie-track"
