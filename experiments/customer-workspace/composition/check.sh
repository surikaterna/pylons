#!/bin/bash
set -euo pipefail
umask 077
[[ $# == 1 && $1 =~ ^(types|runtime|ui|browser|artifacts|federated|benchmark|all)$ ]] || { echo "usage: bash $0 types|runtime|ui|browser|artifacts|federated|benchmark|all" >&2; exit 2; }
gate=$1
if [[ $gate == benchmark || $gate == all ]]; then set -- federated; fi
cd "$(dirname "$0")/../../.."
probe=experiments/customer-workspace
scope=$probe/composition
# Reuse the read-only M2 provisioner's guarded scratch layout.
scratch=$(mktemp -d /var/tmp/customer-author.XXXXXXXX)
trap 'rm -rf -- "$scratch"' EXIT
bun=$HOME/.local/share/mise/installs/bun/1.4.2/bin/bun
cache=${BUN_INSTALL_CACHE_DIR:-$HOME/.bun/install/cache}
export HOME=$scratch TMPDIR=$scratch TMP=$scratch TEMP=$scratch BUN_TMPDIR=$scratch
export BUN_INSTALL_CACHE_DIR=$scratch/cache BUN_RUNTIME_TRANSPILER_CACHE_PATH=$scratch/transpiler
mkdir -p "$scratch/$scope" "$scratch/$probe/authoring" "$scratch/node_modules"
for file in tsconfig.json biome.json "$probe/biome.json" "$probe"/authoring/{tsconfig.json,definitions.ts} "$scope"/*.{ts,json}; do
  [[ -f $file && ! -L $file ]] || { echo "$file: expected regular source" >&2; exit 1; }
  cp "$file" "$scratch/$file"
done
awk '/[[:blank:]]$/ { print FILENAME ":" FNR ": trailing whitespace"; bad=1 } END { exit bad }' "$scope"/*.{ts,json,md,sh} "$scope"/runtime/*.{ts,json}
if [[ $1 == runtime || $1 == browser || $1 == artifacts || $1 == federated ]]; then
  mkdir -p "$scratch/node_modules/@types" "$scratch/packages/"{contracts,core} "$scratch/$scope/runtime"
  cp -R "$cache/@types/node@26.6.3@@@1" "$scratch/node_modules/@types/node"
  cp -R "$cache/undici-types@8.9.0@@@1" "$scratch/node_modules/undici-types"
  for package in contracts core; do cp -R "packages/$package/src" "$scratch/packages/$package/"; done
  for file in "$scope"/runtime/*.{ts,json}; do
    [[ -f $file && ! -L $file ]] || exit 1
    cp "$file" "$scratch/$file"
  done
  if [[ $1 == runtime ]]; then
    mkdir "$scratch/$scope/ui"
    for file in "$scope"/ui/{session,vanilla}.ts; do
      [[ -f $file && ! -L $file ]] || exit 1
      cp "$file" "$scratch/$file"
    done
  fi
  mv "$scratch/tsconfig.json" "$scratch/base.json"
  echo '{"extends":"./base.json","compilerOptions":{"paths":{"@pylons/contracts":["./packages/contracts/src/index.ts"]}}}' > "$scratch/tsconfig.json"
fi
if [[ $1 == artifacts || $1 == federated ]]; then
  mkdir -p "$scratch/$scope/"{artifacts,ui} "$scratch/$probe/authoring/"{runtime,artifacts} "$scratch/packages/loader-mf"
  cp -R packages/loader-mf/src "$scratch/packages/loader-mf/"
  cp examples/host-plugin-quickstart/tools/build-artifact.ts bun.lock "$scratch/"
  for file in "$probe"/authoring/{runtime/guards,artifacts/provision}.ts "$scope"/ui/editor.ts "$scope"/artifacts/*.{ts,json}; do
    [[ -f $file && ! -L $file ]] || exit 1
    cp "$file" "$scratch/$file"
  done
  awk '/[[:blank:]]$/ { print FILENAME ":" FNR ": trailing whitespace"; bad=1 } END { exit bad }' "$scope"/artifacts/*.{ts,json}
fi
cp -R "$cache/typescript@5.9.3@@@1" "$scratch/node_modules/typescript"
cp "$cache/@biomejs/cli-linux-x64@2.4.13@@@1/biome" "$scratch/biome"
if [[ $1 == ui || $1 == browser || $1 == federated ]]; then
  mkdir -p "$scratch/$scope/ui"
  for file in "$scope"/ui/*.{ts,tsx,json}; do
    [[ -f $file && ! -L $file ]] || exit 1
    cp "$file" "$scratch/$file"
  done
  awk '/[[:blank:]]$/ { print FILENAME ":" FNR ": trailing whitespace"; bad=1 } END { exit bad }' "$scope"/ui/*
  source "$scope/ui/pins.sh"
fi
if [[ $1 == browser || $1 == federated ]]; then
  mkdir "$scratch/$scope/browser"
  for file in "$scope"/browser/*.{ts,tsx,json}; do
    [[ -f $file && ! -L $file ]] || exit 1
    cp "$file" "$scratch/$file"
  done
  awk '/[[:blank:]]$/ { print FILENAME ":" FNR ": trailing whitespace"; bad=1 } END { exit bad }' "$scope"/browser/*
  if [[ $1 == federated ]]; then
    mkdir "$scratch/$scope/federated"
    for file in "$scope"/federated/*.{ts,json}; do
      [[ -f $file && ! -L $file ]] || exit 1
      cp "$file" "$scratch/$file"
    done
    awk '/[[:blank:]]$/ { print FILENAME ":" FNR ": trailing whitespace"; bad=1 } END { exit bad }' "$scope"/federated/*
    cp tests/feasibility/vendor-context.d.ts "$scratch/$scope/federated/"
  else
    cp -R "$cache/playwright-core@1.63.0@@@1" "$scratch/node_modules/playwright-core"
  fi
  export XDG_CONFIG_HOME=$scratch/config XDG_CACHE_HOME=$scratch/cache XDG_RUNTIME_DIR=$scratch
fi
cd "$scratch"
tsc() { "$bun" --no-install node_modules/typescript/bin/tsc "$@"; }
[[ $("$bun" --version) == 1.4.2 ]]
[[ $(tsc --version) == "Version 5.9.3" ]]
[[ $(./biome --version) == "Version: 2.4.13" ]]
./biome check --config-path "$probe/biome.json" "$scope"/*.ts
tsc -p "$scope"
timeout 20s "$bun" --no-install "$scope/verify.ts"
echo "Composition types and guards passed (Bun 1.4.2, TypeScript 5.9.3, Biome 2.4.13)"
if [[ $1 == artifacts || $1 == federated ]]; then
  ./biome check --config-path "$probe/biome.json" "$scope"/artifacts/*.ts "$scope/ui/editor.ts"
  timeout 30s "$bun" --no-install "$probe/authoring/artifacts/provision.ts" "$cache" "${1/federated/browser}"
  tsc -p "$scope/artifacts"
  (cd "$scope" && timeout 60s "$bun" --no-install artifacts/build.ts)
fi
if [[ $1 == federated ]]; then
  ./biome check --config-path "$scope/ui/biome.json" "$scope"/federated/*.ts "$scope/browser/consumers.tsx"
  tsc -p "$scope/federated"
  if [[ $gate == benchmark || $gate == all ]]; then
    [[ $(gzip --version) == "gzip 1.15"* && $(brotli --version) == "brotli 1.2.0" ]]
    (cd "$scope" && timeout 90s "$bun" --no-install federated/benchmark.ts)
  fi
  if [[ $gate != benchmark ]]; then
    (cd "$scope" && timeout 60s "$bun" --no-install federated/verify.ts)
  fi
fi
if [[ $1 == ui || $1 == browser || $gate == all ]]; then
  ./biome check --config-path "$scope/ui/biome.json" "$scope"/ui/*.{ts,tsx}
  tsc -p "$scope/ui"
  timeout 20s "$bun" --no-install "$scope/ui/verify.tsx"
fi
if [[ $1 == runtime || $1 == browser || $gate == all ]]; then
  ./biome check --config-path "$probe/biome.json" "$scope"/runtime/*.ts
  tsc -p "$scope/runtime"
  timeout 20s "$bun" --no-install "$scope/runtime/verify.ts"
  # The editor and formatter fixtures claim different definitions under the same local version.
  timeout 20s "$bun" --no-install "$scope/runtime/reentrant.ts"
fi
if [[ $1 == browser || $gate == all ]]; then
  ./biome check --config-path "$scope/ui/biome.json" "$scope"/browser/*.{ts,tsx}
  tsc -p "$scope/browser"
  "$bun" --no-install build "$scope/browser/client.tsx" --target=browser --outfile=client.js
  timeout 60s "$bun" --no-install "$scope/browser/verify.ts"
fi
