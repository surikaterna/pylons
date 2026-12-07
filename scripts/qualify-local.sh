#!/bin/sh
set -eu
export GIT_OPTIONAL_LOCKS=0

require() {
  if ! "$@"; then
    printf 'Qualification preflight failed: %s\n' "$*" >&2
    exit 1
  fi
}

require test "$#" -eq 1
require test "$(pwd -P)" = "$(git rev-parse --show-toplevel)"
require test "$(git rev-parse --verify HEAD)" = "$1"
status=$(git status --porcelain --untracked-files=all)
if [ -n "$status" ]; then
  printf 'Qualification requires a clean checkout:\n%s\n' "$status" >&2
  exit 1
fi

require test "$(bun --version)" = 1.4.2
require test "$(bun node_modules/typescript/bin/tsc --version)" = 'Version 5.9.3'
require test "$(node_modules/.bin/biome --version)" = 'Version: 2.4.13'
: "${PYLONS_INSPECTOR_NODE:?set the absolute path to installed Node 26.13.0}"
require test "${PYLONS_INSPECTOR_NODE#/}" != "$PYLONS_INSPECTOR_NODE"
require test "$("$PYLONS_INSPECTOR_NODE" --version)" = v26.13.0
require test -f /usr/bin/chromium
require test -x /usr/bin/chromium
require test -d /tmp/opencode
require test ! -L /tmp/opencode

scratch=$(mktemp -d /var/tmp/pylons-qualify.XXXXXXXX)
trap 'rm -rf -- "$scratch"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
printf 'Qualifying exact checkout %s\n' "$1"
# Compiled browser gates require the system binary; use it in the dev gates too.
unset PYLONS_CHROMIUM
# The loopback-only network prevents downloads and contact with live local demos.
# The private mount also redirects gates that hard-code /tmp/opencode.
timeout --kill-after=10s 15m unshare -Urmn --pid --fork --kill-child --mount-proc \
  sh -se -- "$scratch" <<'GATES'
mount --bind "$1" /tmp/opencode
export TMPDIR="$1" TMP="$1" TEMP="$1"
ip link set lo up

gate() {
  printf '\n==> %s\n' "$*"
  "$@"
}

gate bun run lint
gate bun run typecheck
gate bun run build
gate bun run test
gate bun run verify:packages

exp=experiments/startup-counter-hotswap
gate node_modules/.bin/biome check --config-path "$exp/biome.json" "$exp"
gate bun node_modules/typescript/bin/tsc --project "$exp/tsconfig.json"
gate bun "$exp/verify.ts"
gate bun "$exp/verify-safety.ts"
gate bun tests/quickstart/dev-human.ts

# Includes devhost units, managed demo smoke, dev-browser, packed lifetime and fixed pin.
gate bun run test:e2e
gate git diff --check
GATES
printf 'Local qualification passed (strict revision size gate not run).\n'
