#!/bin/bash
set -euo pipefail
umask 077
[[ $# == 1 && $1 =~ ^(inventory|enhanced|identity-build|identity|chunks-build|chunks|provider-build|provider|resources|parity|rollback|economics|browser-cost)$ ]] || { echo "usage: bash $0 inventory|enhanced|identity-build|identity|chunks-build|chunks|provider-build|provider|resources|parity|rollback|economics|browser-cost" >&2; exit 2; }
cd "$(dirname "$0")/../../.."
probe=experiments/customer-workspace
scope=$probe/federation
scratch=$(mktemp -d /var/tmp/customer-author.XXXXXXXX)
trap 'rm -rf -- "$scratch"' EXIT
bun=$HOME/.local/share/mise/installs/bun/1.4.2/bin/bun
cache=${BUN_INSTALL_CACHE_DIR:-$HOME/.bun/install/cache}
export HOME=$scratch TMPDIR=$scratch TMP=$scratch TEMP=$scratch BUN_TMPDIR=$scratch
export BUN_INSTALL_CACHE_DIR=$scratch/cache BUN_RUNTIME_TRANSPILER_CACHE_PATH=$scratch/transpiler
if [[ $1 == parity ]]; then
  archives=${PYLONS_REFRESH_TARBALLS:?set the private absolute tarball directory}
  [[ $cache == /* && $archives == /var/tmp/* && -d $archives && ! -L $archives ]]
  unset NODE_OPTIONS BUN_OPTIONS NODE_PATH BUN_ENV TAR_OPTIONS ESBUILD_BINARY_PATH BABEL_ENV BASH_ENV
  unset "${!VITE_@}"
  export PATH=/usr/bin:/bin LC_ALL=C XDG_RUNTIME_DIR=$scratch
fi
awk '/[[:blank:]]$/ { print FILENAME ":" FNR ": trailing whitespace"; bad=1 } END { exit bad }' "$scope"/*.{ts,json,md,sh} "$scope"/fixtures/*.{ts,tsx,css,b64} "$scope"/parity/*
mkdir -p "$scratch/$probe/authoring/runtime"
cp tsconfig.json biome.json bun.lock "$scratch/"
cp -R "$scope" "$scratch/$probe/"
cp "$probe/authoring/runtime/guards.ts" "$scratch/$probe/authoring/runtime/"
cp -R "$probe/authoring/artifacts" "$scratch/$probe/authoring/"
[[ $("$bun" --version) == 1.4.2 ]]
source "$probe/composition/ui/pins.sh"
if [[ $1 == parity ]]; then
  # Keep M4's verified dependency tree separate from the webpack lock mirror.
  (
    production=$scratch
    scratch=$(mktemp -d /var/tmp/customer-refresh.XXXXXXXX)
    trap 'rm -rf -- "$scratch"' EXIT
    export NODE_ENV=development XDG_CONFIG_HOME=$scratch/config XDG_CACHE_HOME=$scratch/cache
    cp tsconfig.json biome.json bun.lock "$scratch/"
    cp --parents "$probe"/refresh/{vendor.ts,isolation.ts,provision.ts,cache.pins,index.html} "$scratch/"
    mkdir "$scratch/$scope"
    cp -R "$production/$scope"/{fixtures,parity,interaction.ts,biome.json,tsconfig.json} "$scratch/$scope/"
    source "$probe/composition/ui/pins.sh"
    cd "$scratch"
    run() { timeout -k 5s 45s "$bun" --no-install --no-env-file "$@"; }
    run "$probe/refresh/provision.ts" "$cache" "$archives"
    node_modules/@biomejs/cli-linux-x64/biome check --error-on-warnings --config-path "$scope/biome.json" "$scope"/parity/*.ts{,x}
    run node_modules/typescript/bin/tsc -p "$scope/parity"
    sed 's|/main.tsx|/parity/main.tsx|' "$probe/refresh/index.html" > "$scope/index.html"
    run "$scope/parity/dev.ts"
  )
fi
cp -R "$cache/typescript@5.9.3@@@1" "$scratch/node_modules/typescript"
cp "$cache/@biomejs/cli-linux-x64@2.4.13@@@1/biome" "$scratch/biome"
cd "$scratch"
tsc() { "$bun" --no-install node_modules/typescript/bin/tsc "$@"; }
[[ $(tsc --version) == "Version 5.9.3" ]]
[[ $(./biome --version) == "Version: 2.4.13" ]]
mirror=$probe/authoring/artifacts/provision.ts
if [[ $1 == enhanced ]]; then
  # Extend only the scratch copy of the A1 lock walker.
  printf '\nprovision(cache, "@module-federation/enhanced", []);\n' >> "$mirror"
else
  rm "$scope/enhanced.ts"
fi
if [[ $1 == identity || $1 == chunks || $1 == provider || $1 == resources || $1 == parity || $1 == rollback || $1 == browser-cost ]]; then
  printf '\nprovision(cache, "playwright-core", []);\n' >> "$mirror"
  export XDG_CACHE_HOME=$scratch/cache-home XDG_CONFIG_HOME=$scratch/config
else
  rm "$scope/identity.ts" "$scope/chunks.ts" "$scope/provider.ts" "$scope/resources.ts" "$scope/interaction.ts" "$scope/rollback.ts" "$scope/browser-cost.ts"
fi
timeout 30s "$bun" --no-install "$mirror" "$cache"
if [[ $1 == enhanced ]]; then
  "$bun" --no-install -e 'if ((await Bun.file("node_modules/@module-federation/enhanced/package.json").json()).version !== "2.9.0") throw Error("Expected Enhanced 2.9.0")'
fi
./biome check --error-on-warnings --config-path "$scope/biome.json" "$scope"/*.ts "$scope"/fixtures/*.ts*
tsc -p "$scope"
cd "$scope"
if [[ $1 == parity ]]; then
  timeout 60s "$bun" --no-install chunks.ts parity
elif [[ $1 == browser-cost ]]; then
  export XDG_RUNTIME_DIR=$scratch
  timeout -k 5s 60s unshare -Urn --pid --fork --kill-child --mount-proc sh -ec '
    ip link set lo up
    test "$(ip -o link show | wc -l)" -eq 1
    exec "$1" --no-install --no-env-file browser-cost.ts
  ' sh "$bun"
else
  timeout 60s "$bun" --no-install "$1.ts"
fi
