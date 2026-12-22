#!/bin/bash
set -euo pipefail
umask 077
[[ $# == 1 && $1 =~ ^(tools|dev|smoke|customer|service|debug|recovery|reload|benchmark|all)$ ]] || { echo "usage: bash $0 tools|dev|smoke|customer|service|debug|recovery|reload|benchmark|all" >&2; exit 2; }
cd "$(dirname "$0")/../../.."
probe=experiments/customer-workspace
scope=$probe/refresh
scratch=$(mktemp -d /var/tmp/customer-refresh.XXXXXXXX)
trap 'rm -rf -- "$scratch"' EXIT
bun=$HOME/.local/share/mise/installs/bun/1.4.2/bin/bun
cache=${BUN_INSTALL_CACHE_DIR:-$HOME/.bun/install/cache}
archives=${PYLONS_REFRESH_TARBALLS:?set the private absolute tarball directory}
[[ $cache == /* && $archives == /var/tmp/* && -d $archives && ! -L $archives ]]
if [[ $1 == all ]]; then
  bash "$probe/composition/check.sh" benchmark > "$scratch/production.log"
fi
export HOME=$scratch TMPDIR=$scratch TMP=$scratch TEMP=$scratch BUN_TMPDIR=$scratch
export BUN_INSTALL_CACHE_DIR=$scratch/cache BUN_RUNTIME_TRANSPILER_CACHE_PATH=$scratch/transpiler
unset NODE_OPTIONS BUN_OPTIONS NODE_PATH BUN_ENV TAR_OPTIONS ESBUILD_BINARY_PATH BABEL_ENV BASH_ENV
export PATH=/usr/bin:/bin NODE_ENV=development LC_ALL=C
export XDG_CONFIG_HOME=$scratch/config XDG_CACHE_HOME=$scratch/cache XDG_RUNTIME_DIR=$scratch
unset "${!VITE_@}"
[[ $("$bun" --version) == 1.4.2 ]]
mkdir -p "$scratch/$scope"
for file in tsconfig.json bun.lock biome.json "$probe/biome.json" "$scope"/* \
  packages/{core,contracts}/src/*.ts \
  "$probe"/authoring/{plugin,ghost,contracts,definitions,historyRecords,records,rename,warmup,extract/{index,reader,source},runtime/{adapter,guards,host,operator}}.ts \
  "$probe"/composition/{ghost,implementation,order-editor,runtime/{channel,fixture,resolver},ui/{editor,session,vanilla}}.ts "$probe/composition/ui/host.tsx"; do
  [[ -f $file && ! -L $file ]] || exit 1
  cp --parents "$file" "$scratch/"
done
awk '/[[:blank:]]$/ { print FILENAME ":" FNR ": trailing whitespace"; bad=1 } END { exit bad }' "$scope"/*
source "$probe/composition/ui/pins.sh"
cd "$scratch"
run() { timeout -k 5s 45s "$bun" --no-install --no-env-file "$@"; }
run "$scope/provision.ts" "$cache" "$archives"
biome=node_modules/@biomejs/cli-linux-x64/biome
[[ $("$biome" --version) == "Version: 2.4.13" ]]
[[ $(run node_modules/typescript/bin/tsc --version) == "Version 5.9.3" ]]
"$biome" check --config-path "$scope/biome.json" "$scope"/*.ts{,x}
(cd "$probe/authoring" && run ../refresh/extract.ts)
run node_modules/typescript/bin/tsc -p "$scope"
run "$scope/transform.ts"
[[ $1 != tools ]] || exit 0
if [[ $1 == all ]]; then
  run "$scope/production.ts"
  set -- smoke customer service debug recovery reload benchmark
fi
cp "$probe/authoring/records.ts" original.ts
for mode in "$@"; do
  rm -rf fixture edit
  mkdir fixture
  cp "$scope/index.html" fixture/
  if [[ $mode == smoke ]]; then
    cp "$scope"/{main,Counter}.tsx fixture/
  else
    mkdir edit
    cp original.ts "$probe/authoring/records.ts"
    cp original.ts edit/records.ts
    run "$scope/bundle.ts"
    cp "$scope/Customer.tsx" fixture/
    cp "$scope/bootstrap.tsx" fixture/main.tsx
  fi
  if [[ $mode != dev ]]; then
    run "$scope/live.ts" "$mode"
    continue
  fi
  "$bun" --no-install --no-env-file "$scope/live.ts" dev &
  pid=$!
  trap 'trap "" INT TERM HUP; kill -TERM "$pid" 2>/dev/null || true; wait "$pid"; exit 0' INT TERM HUP
  wait "$pid"
done
