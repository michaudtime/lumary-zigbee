#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HA_HOST="${HA_HOST:-michaudtime@192.168.1.101}"
HA_KEY="${HA_KEY:-$HOME/.ssh/id_ha_config}"
REMOTE_DIR="/addons/lumary_designer"

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

cp "$REPO_ROOT/ha-addon/config.yaml" "$STAGE/"
cp "$REPO_ROOT/ha-addon/build.yaml" "$STAGE/"
cp "$REPO_ROOT/ha-addon/Dockerfile" "$STAGE/"
cp "$REPO_ROOT/ha-addon/run.sh" "$STAGE/"
cp "$REPO_ROOT/scripts/lumary-designer.py" "$STAGE/"
mkdir -p "$STAGE/designer"
cp "$REPO_ROOT/tools/designer/index.html" \
   "$REPO_ROOT/tools/designer/recipe.mjs" \
   "$REPO_ROOT/tools/designer/presets.mjs" \
   "$REPO_ROOT/tools/designer/gamma.mjs" \
   "$STAGE/designer/"
chmod 755 "$STAGE" "$STAGE/run.sh"

tar -C "$STAGE" -czf - . | ssh -i "$HA_KEY" -o BatchMode=yes "$HA_HOST" \
  "sudo rm -rf '$REMOTE_DIR' && sudo mkdir -p '$REMOTE_DIR' && sudo tar --no-same-owner -C '$REMOTE_DIR' -xzf -"

echo "Deployed Lumary Ring Designer HA App to $HA_HOST:$REMOTE_DIR"
