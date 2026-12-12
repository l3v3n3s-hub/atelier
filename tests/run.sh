#!/data/data/com.termux/files/usr/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
export NODE_PATH="${NODE_PATH:-$HOME/usr/tmp/apptest/node_modules}"
node tests/test-core.js
node tests/test-ui.js
echo "atelier : tous les tests passent"
