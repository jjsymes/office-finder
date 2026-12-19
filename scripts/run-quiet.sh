#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -lt 3 ]; then
  printf 'Usage: %s <log-name> <label> <command...>\n' "$0" >&2
  exit 2
fi

log_name="$1"
label="$2"
shift 2

log_dir=".build/logs"
log_file="${log_dir}/${log_name}.log"
mkdir -p "$log_dir"

set +e
"$@" >"$log_file" 2>&1
status=$?
set -e

if [ "$status" -eq 0 ]; then
  printf 'OK: %s\n' "$label"
  exit 0
fi

printf 'FAIL: %s (exit %d). Full log: %s\n' "$label" "$status" "$log_file" >&2
cat "$log_file" >&2
exit "$status"
