#!/bin/sh
set -eu
fleet_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec python3 "$fleet_dir/test_fleet.py" "$@" \
  --host "${DSH_TEST_HOST:-ws00-access@115.190.254.114}" \
  --ssh-port "${DSH_TEST_SSH_PORT:-10022}" \
  --ssh-key "${DSH_TEST_SSH_KEY:-$HOME/.config/hqzyai/ws00-access/id_ed25519}" \
  --ssh-host-key-alias "${DSH_TEST_HOST_KEY_ALIAS:-192.168.2.10}"
