#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
base=819cdb0bc6b474eaabc9df4e19a1872e3e9c4240
peer=4a4dd43a39a8038033b62577bcfae70b624374da
source_repo=/home/sprawl/projects/scomp
probe=experiments/customer-workspace
scratch=$(mktemp -d /var/tmp/customer.XXXXXXXX)
trap 'rm -rf -- "$scratch"' EXIT
cache=${BUN_INSTALL_CACHE_DIR:-$HOME/.bun/install/cache}
runner=$HOME/.local/share/mise/installs/bun
old=$runner/1.3.11/bin/bun
bun=$runner/1.4.2/bin/bun
node=$HOME/.local/share/mise/installs/node/26.13.0/bin/node
export TMPDIR=$scratch BUN_TMPDIR=$scratch HOME=$scratch BUN_INSTALL_CACHE_DIR=$scratch/cache
export BUN_RUNTIME_TRANSPILER_CACHE_PATH=$scratch/transpiler
test "$("$old" --version)" = 1.3.11
test "$("$bun" --version)" = 1.4.2
test "$("$node" --version)" = v26.13.0

mkdir "$scratch"/{peer,host}
git archive "$base" package.json tsconfig.json biome.json packages/{contracts,core} | tar -xC "$scratch/host"
git -C "$source_repo" archive "$peer" tsconfig.base.json packages/{types,core,client} | tar -xC "$scratch/peer"
mkdir -p "$scratch/host/$probe"
cp "$probe"/*.{ts,json} "$scratch/host/$probe/"

# Copy just the pinned compiler closures; never install or link into a checkout.
dep() {
  mkdir -p "node_modules/$(dirname "$1")"
  cp -R "$cache/$1@$2@@@1" "node_modules/$1"
}
cd "$scratch/peer"
dep typescript 6.0.2
dep @types/node 25.5.0
dep undici-types 7.18.2
mkdir -p node_modules/@scompr ../host/node_modules/@scompr
for pkg in types core client; do
  ln -s "../../packages/$pkg" "node_modules/@scompr/$pkg"
done
"$old" --no-install node_modules/typescript/bin/tsc -b packages/client
for pkg in types core client; do
  # Keep the compiler's ESM module graph and expose its entry at the manifest's import path.
  cp "packages/$pkg/dist/index.js" "packages/$pkg/dist/index.mjs"
  mkdir "../host/node_modules/@scompr/$pkg"
  cp -R "packages/$pkg"/{package.json,dist} "../host/node_modules/@scompr/$pkg/"
done

cd "$scratch/host"
dep typescript 5.9.3
dep @types/bun 1.4.0
dep bun-types 1.4.0
dep @types/node 26.6.3
dep undici-types 8.9.0
dep @biomejs/cli-linux-x64 2.4.13
tsc() { "$bun" --no-install node_modules/typescript/bin/tsc "$@"; }
biome=node_modules/@biomejs/cli-linux-x64/biome
tsc --version
"$biome" --version
mkdir node_modules/@pylons
for pkg in contracts core; do
  ln -s "../../packages/$pkg" "node_modules/@pylons/$pkg"
  tsc -p "packages/$pkg/tsconfig.build.json"
done
"$biome" check --config-path "$probe/biome.json" "$probe"/*.ts
tsc -p "$probe"
timeout 20s "$bun" --no-install "$probe/verify.ts"
timeout 45s "$bun" --no-install "$probe/verify-save.ts"
timeout 20s "$bun" --no-install "$probe/verify-caller.ts"
timeout 20s "$bun" --no-install "$probe/verify-feed.ts"
timeout 20s "$bun" --no-install "$probe/verify-signal.ts"
if [[ ${1:-} == benchmark ]]; then
  [[ $(gzip --version) == "gzip 1.15"* ]]
  [[ $(brotli --version) == "brotli 1.2.0" ]]
  "$bun" --no-install "$probe/measure-size.ts"
  # Run the exact measured bytes behind the typechecked imports, only in scratch.
  for entry in direct candidate; do
    mv "$probe/$entry.mjs" "$probe/$entry.ts"
  done
  "$node" "$probe/measure-calls.ts"
fi
# Resolve extensionless peer imports only for the scratch Node client.
"$bun" --no-install build "$probe/client.ts" --target=node --outfile="$scratch/client.mjs"
mv "$scratch/client.mjs" "$probe/client.ts"
timeout -k 2s 25s "$node" "$probe/verify-watch.ts"
timeout -k 2s 35s "$node" --enable-source-maps "$probe/verify-debug.ts"
if [[ ${1:-} == benchmark ]]; then
  "$node" "$probe/measure-watch.ts"
fi
