#!/bin/sh
# ANVIL live preview: hand the preview secret to the server via a file, then drop to uid runner.
# The GitHub token and runner secret are never given to this container's processes.
set -eu

mkdir -p /run/anvil-secrets /data/home-preview
printf '%s' "${ANVIL_PREVIEW_SECRET:-}" > /run/anvil-secrets/preview_secret
chown -R runner:runner /run/anvil-secrets /data/home-preview
chmod 700 /run/anvil-secrets
chmod 400 /run/anvil-secrets/preview_secret

exec setpriv --reuid=runner --regid=runner --init-groups \
  env -u ANVIL_PREVIEW_SECRET -u ANVIL_RUNNER_SECRET -u ANVIL_GITHUB_TOKEN node /app/preview.mjs
