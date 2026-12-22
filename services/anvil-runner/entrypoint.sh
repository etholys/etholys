#!/bin/sh
# Starts as root only to hand secrets to the runner via files, then drops to uid runner.
# Secrets are removed from the environment so agent commands cannot read them.
set -eu

mkdir -p /run/anvil-secrets /data/repos /data/ws /data/cache /data/home
printf '%s' "${ANVIL_RUNNER_SECRET:-}" > /run/anvil-secrets/runner_secret
printf '%s' "${ANVIL_GITHUB_TOKEN:-}" > /run/anvil-secrets/github_token
chown -R runner:runner /run/anvil-secrets
chmod 700 /run/anvil-secrets
chmod 400 /run/anvil-secrets/*
chown runner:runner /data /data/repos /data/ws /data/cache /data/home

exec setpriv --reuid=runner --regid=runner --init-groups \
  env -u ANVIL_RUNNER_SECRET -u ANVIL_GITHUB_TOKEN node /app/server.mjs
