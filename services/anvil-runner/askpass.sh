#!/bin/sh
# GIT_ASKPASS helper: only answers for github.com; token comes from the env of the single git subprocess.
case "$1" in
  Username*github.com*) echo "x-access-token" ;;
  Password*github.com*) echo "${ANVIL_GIT_TOKEN:-}" ;;
  *) exit 1 ;;
esac
