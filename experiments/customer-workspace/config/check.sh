#!/bin/bash
set -euo pipefail
umask 077
[[ $# == 1 && $1 =~ ^(policy|runtime|lifecycle|benchmark|all)$ ]] || { echo "usage: bash $0 policy|runtime|lifecycle|benchmark|all" >&2; exit 2; }
cd "$(dirname "$0")/../../.."
probe=experiments/customer-workspace
scope=$probe/config
scratch=$(mktemp -d /var/tmp/customer-config.XXXXXXXX)
trap 'rm -rf -- "$scratch"' EXIT
bun=$HOME/.local/share/mise/installs/bun/1.4.2/bin/bun
cache=${BUN_INSTALL_CACHE_DIR:-$HOME/.bun/install/cache}
[[ $cache == /* ]]
unset NODE_OPTIONS BUN_OPTIONS NODE_PATH BUN_ENV BASH_ENV
export PATH=/usr/bin:/bin LC_ALL=C HOME=$scratch TMPDIR=$scratch TMP=$scratch TEMP=$scratch BUN_TMPDIR=$scratch
export BUN_INSTALL_CACHE_DIR=$scratch/cache BUN_RUNTIME_TRANSPILER_CACHE_PATH=$scratch/transpiler
export XDG_CONFIG_HOME=$scratch/config XDG_CACHE_HOME=$scratch/cache XDG_RUNTIME_DIR=$scratch
files=(tsconfig.json biome.json "$probe"/{tsconfig,biome}.json "$scope"/*.{ts,json,md,sh} packages/{contracts,core}/src/*.ts
  "$probe"/authoring/runtime/{adapter,guards,host}.ts
  "$probe"/authoring/{plugin,ghost,contracts,definitions,historyRecords,records,rename,warmup,extract/{index,reader,source}}.ts)
for file in "${files[@]}"; do
  [[ -f $file && ! -L $file ]]
  cp --parents "$file" "$scratch/"
done
cd "$scratch"
mv tsconfig.json base.json
echo '{"extends":"./base.json","compilerOptions":{"paths":{"@pylons/contracts":["./packages/contracts/src/index.ts"]}}}' > tsconfig.json
find "$scope" -type f -exec awk '/[[:blank:]]$/ { print FILENAME ":" FNR ": trailing whitespace"; bad=1 } END { exit bad }' {} +
mkdir -p node_modules/{@biomejs,@types}
for pin in typescript@5.9.3 @biomejs/cli-linux-x64@2.4.13 @types/node@26.6.3 undici-types@8.9.0 @types/bun@1.4.0 bun-types@1.4.0; do
  cp -RP "$cache/$pin@@@1" "node_modules/${pin%@*}"
done
run() { timeout -k 5s 20s "$bun" --no-install --no-env-file "$@"; }
biome=node_modules/@biomejs/cli-linux-x64/biome
[[ $("$bun" --version) == 1.4.2 ]]
[[ $("$biome" --version) == "Version: 2.4.13" ]]
[[ $(run node_modules/typescript/bin/tsc --version) == "Version 5.9.3" ]]
"$biome" check --config-path "$probe/biome.json" "$scope"/*.ts
run node_modules/typescript/bin/tsc -p "$scope"
(cd "$probe/authoring" && run ../config/verify.ts)
echo "Customer configuration policy passed"
if [[ $1 != policy && $1 != benchmark ]]; then
  (cd "$probe/authoring" && run ../config/verify-runtime.ts)
  echo "Customer configuration runtime passed"
fi
if [[ $1 == lifecycle || $1 == all ]]; then
  (cd "$probe/authoring" && run ../config/verify-lifecycle.ts)
  echo "Customer configuration lifecycle passed"
fi
if [[ $1 == benchmark || $1 == all ]]; then
  unset GZIP BROTLI
  [[ $(gzip --version) == "gzip 1.15"* && $(brotli --version) == "brotli 1.2.0" ]]
  run "$scope/benchmark.ts"
  echo "Customer configuration benchmark passed"
fi
