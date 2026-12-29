#!/bin/bash
set -euo pipefail
umask 077
[[ $# == 1 && $1 =~ ^(types|extract|runtime|artifacts|browser|benchmark|all)$ ]] || { echo "usage: bash $0 types|extract|runtime|artifacts|browser|benchmark|all" >&2; exit 2; }
mode=$1
if [[ $1 == benchmark || $1 == all ]]; then
  mode=browser
  [[ $(gzip --version) == "gzip 1.15"* ]]
  [[ $(brotli --version) == "brotli 1.2.0" ]]
fi
cd "$(dirname "$0")/../../.."
probe=experiments/customer-workspace
author=$probe/authoring
scratch=$(mktemp -d /var/tmp/customer-author.XXXXXXXX)
trap 'rm -rf -- "$scratch"' EXIT
bun=$HOME/.local/share/mise/installs/bun/1.4.2/bin/bun
cache=${BUN_INSTALL_CACHE_DIR:-$HOME/.bun/install/cache}
export HOME=$scratch TMPDIR=$scratch TMP=$scratch TEMP=$scratch BUN_TMPDIR=$scratch
export BUN_INSTALL_CACHE_DIR=$scratch/cache BUN_RUNTIME_TRANSPILER_CACHE_PATH=$scratch/transpiler
mkdir -p "$scratch/$author" "$scratch/node_modules"
cp tsconfig.json biome.json "$scratch/"
cp "$probe/biome.json" "$scratch/$probe/"
for file in "$author"/*.{ts,json}; do
  [[ -f $file && ! -L $file ]] || { echo "$file:1:1: use a regular local source" >&2; exit 1; }
  cp "$file" "$scratch/$author/"
done
awk '/[[:blank:]]$/ { print FILENAME ":" FNR ": trailing whitespace"; bad=1 } END { exit bad }' "$author"/*.{ts,json,md,sh} "$author"/{extract,runtime,artifacts,browser}/*.{ts,json}
cp -R "$cache/typescript@5.9.3@@@1" "$scratch/node_modules/typescript"
if [[ $1 != types ]]; then
  mkdir -p "$scratch/node_modules/@types" "$scratch/packages/contracts"
  cp -R "$cache/@types/node@26.6.3@@@1" "$scratch/node_modules/@types/node"
  cp -R "$cache/undici-types@8.9.0@@@1" "$scratch/node_modules/undici-types"
  cp -R packages/contracts/src "$scratch/packages/contracts/"
  cp -R "$author/extract" "$scratch/$author/"
fi
if [[ $mode == runtime || $mode == artifacts || $mode == browser ]]; then
  mkdir "$scratch/packages/core"
  cp -R packages/core/src "$scratch/packages/core/"
  cp -R "$author/runtime" "$scratch/$author/"
  mv "$scratch/tsconfig.json" "$scratch/base.json"
  echo '{"extends":"./base.json","compilerOptions":{"paths":{"@pylons/contracts":["./packages/contracts/src/index.ts"]}}}' > "$scratch/tsconfig.json"
fi
if [[ $mode == artifacts || $mode == browser ]]; then
  mkdir -p "$scratch/packages/loader-mf"
  cp -R packages/loader-mf/src "$scratch/packages/loader-mf/"
  cp examples/host-plugin-quickstart/tools/build-artifact.ts bun.lock "$scratch/"
  cp -R "$author/artifacts" "$scratch/$author/"
fi
if [[ $mode == browser ]]; then
  cp -R "$author/browser" "$scratch/$author/"
  cp tests/feasibility/vendor-context.d.ts "$scratch/$author/browser/"
  export XDG_CONFIG_HOME=$scratch/config XDG_CACHE_HOME=$scratch/cache XDG_RUNTIME_DIR=$scratch
fi
cp "$cache/@biomejs/cli-linux-x64@2.4.13@@@1/biome" "$scratch/biome"
cd "$scratch"
tsc() { "$bun" --no-install node_modules/typescript/bin/tsc "$@"; }
[[ $("$bun" --version) == 1.4.2 ]]
[[ $(tsc --version) == "Version 5.9.3" ]]
[[ $(./biome --version) == "Version: 2.4.13" ]]
./biome check --config-path "$probe/biome.json" "$author"/*.ts
tsc -p "$author"
echo "Authoring types passed (Bun 1.4.2, TypeScript 5.9.3, Biome 2.4.13)"
if [[ $1 != types ]]; then
  ./biome check --config-path "$probe/biome.json" "$author"/extract/*.ts
  tsc -p "$author/extract"
  (cd "$author" && timeout 60s "$bun" --no-install extract/verify.ts)
fi
if [[ $mode == artifacts || $mode == browser ]]; then
  ./biome check --config-path "$probe/biome.json" "$author"/artifacts/*.ts
  timeout 30s "$bun" --no-install "$author/artifacts/provision.ts" "$cache" "$mode"
  tsc -p "$author/artifacts"
  (cd "$author" && timeout 60s "$bun" --no-install artifacts/build.ts)
  tsc -p "$author/artifacts"
fi
if [[ $mode == browser ]]; then
  ./biome check --config-path "$probe/biome.json" "$author"/browser/*.ts
  tsc -p "$author/browser"
  if [[ $1 == benchmark || $1 == all ]]; then
    (cd "$author" && timeout 90s "$bun" --no-install browser/benchmark.ts)
  fi
  if [[ $1 != benchmark ]]; then
    (cd "$author" && timeout 60s "$bun" --no-install browser/verify.ts)
  fi
fi
# Local evaluation counters mutate the disposable handlers; keep this proof last.
if [[ $1 == runtime || $1 == all ]]; then
  ./biome check --config-path "$probe/biome.json" "$author"/runtime/*.ts
  (cd "$author" && timeout 30s "$bun" --no-install extract/generate.ts)
  tsc -p "$author/runtime"
  timeout 20s "$bun" --no-install "$author/runtime/verify.ts"
fi
