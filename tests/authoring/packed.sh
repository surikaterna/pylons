#!/bin/sh
# Run from the checkout root. Only --install performs a disposable install.
set -eu
umask 077
test "$(bun --version)" = 1.4.2
mirror=
if [ "$#" -gt 0 ]; then
  test "$#" -eq 1 || exit 2
  case "$1" in
    --install) test -d "${PYLONS_AUTHORING_DEPS:?set absolute archive directory}"
      case "$PYLONS_AUTHORING_DEPS" in /*) ;; *) exit 2 ;; esac ;;
    --production|--debug|--replace|--client|--vocabularies) ;;
    *) exit 2 ;;
  esac
fi
cache=${BUN_INSTALL_CACHE_DIR:-"$HOME/.bun/install/cache"}
base=$(mktemp -d /var/tmp/pylons-authoring.XXXXXXXX)
trap 'rm -rf -- "$base"' EXIT
export HOME="$base" TMPDIR="$base" BUN_INSTALL_CACHE_DIR="$base/cache" BUN_RUNTIME_TRANSPILER_CACHE_PATH=0
export BUN_TMPDIR="$base" TMP="$base" TEMP="$base" XDG_CACHE_HOME="$base/cache" XDG_CONFIG_HOME="$base/config"
if [ "${1:-}" = --production ]; then
  mirror=$(mktemp -d /var/tmp/customer-author.XXXXXXXX)
  trap 'rm -rf -- "$base" "$mirror"' EXIT
  probe=experiments/customer-workspace/authoring
  mkdir "$mirror/node_modules"
  cp --parents "$probe/artifacts/provision.ts" "$probe/runtime/guards.ts" "$mirror"
  cp bun.lock examples/host-plugin-quickstart/tools/build-artifact.ts "$mirror"
  (cd "$mirror" && bun --no-install "$probe/artifacts/provision.ts" "$cache" artifacts)
fi
build="$base/build"
modules="$build/node_modules"
mkdir -p "$build/packages" "$build/scripts" "$build/tests" "$modules/@types" "$modules/@pylons" "$base/consumer" "$base/elsewhere"
cp package.json tsconfig.json biome.json "$build"
cp -a packages/authoring "$build/packages"
cp scripts/pack-authoring.ts "$build/scripts"
cp -R tests/authoring "$build/tests"
for name in contracts core; do
  src="packages/$name"
  mkdir -p "$build/$src"
  cp -R "$src/src" "$src/package.json" "$src"/tsconfig*.json "$src/LICENSE" "$build/$src"
done
cd "$build"

copy_pin() {
  cp -R "$cache/$1@$2@@@1" "$modules/$1"
  bun --no-install -e 'const p = require("./node_modules/"+process.argv[1]+"/package.json");
    if (p.name !== process.argv[1] || p.version !== process.argv[2]) throw Error("wrong cached pin")' "$1" "$2"
}
copy_pin typescript 5.9.3
copy_pin @types/bun 1.4.0
copy_pin bun-types 1.4.0
copy_pin @types/node 26.6.3
copy_pin undici-types 8.9.0
mkdir "$modules/@biomejs"
copy_pin @biomejs/cli-linux-x64 2.4.13
"$modules/@biomejs/cli-linux-x64/biome" check packages/authoring/src scripts/pack-authoring.ts tests/authoring

tsc() { bun --no-install "$modules/typescript/bin/tsc" "$@"; }
for name in contracts core; do
  tsc -p "packages/$name/tsconfig.build.json"
  dest="$modules/@pylons/$name"
  mkdir "$dest"
  cp -R "packages/$name/dist" "packages/$name/package.json" "packages/$name/LICENSE" "$dest"
  bun --no-install -e 'if (require("./node_modules/@pylons/"+process.argv[1]+"/package.json").version !== "0.1.0-rc.2") throw Error("wrong RC")' "$name"
done
tsc -p tsconfig.json
bun test --no-install tests/authoring
if [ "${1:-}" = --install ]; then
  mkdir "$base/home" "$base/tmp"
  env -i PATH="$(dirname "$(command -v bun)"):/usr/bin" HOME="$base/home" \
    TMPDIR="$base/tmp" BUN_TMPDIR="$base/tmp" BUN_INSTALL_CACHE_DIR="$base/install-cache" \
    BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 unshare -Urn sh -ec '
      ip link set lo up
      test "$(ip -o link show | wc -l)" -eq 1
      exec bun --no-install tests/authoring/packed.ts --install "$1"
    ' sh "$PYLONS_AUTHORING_DEPS"
  exit 0
fi
mkdir -p ../consumer/node_modules/@pylons
bun --no-install tests/authoring/packed.ts "${mirror:-}"
if [ "${1:-}" = --vocabularies ]; then
  cp tests/authoring/vocabular*.ts ../consumer/
  (cd ../consumer && bun --no-install vocabularies.ts)
fi
if [ "${1:-}" = --client ]; then
  repeat=../elsewhere/unrelated/repeat
  cp tests/authoring/client.ts ../consumer/
  (cd ../consumer && bun --no-install client.ts)
  for root in ../consumer "$repeat"; do
    cp tests/authoring/callers.ts tests/authoring/replace.ts "$root/"
  done
  (cd ../consumer && bun --no-install replace.ts guarded)
  (cd "$repeat" && bun --no-install replace.ts client)
  diff -r ../consumer/calls "$repeat/calls"
fi
if [ "${1:-}" = --replace ]; then
  cp tests/authoring/replace.ts ../consumer/
  cd ../consumer
  bun --no-install replace.ts
fi
if [ "${1:-}" = --debug ]; then
  cp tests/authoring/debug*.ts ../consumer/
  cd ../consumer
  bun --no-install debug.ts
fi
