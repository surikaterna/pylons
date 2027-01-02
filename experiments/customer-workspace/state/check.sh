#!/bin/bash
set -euo pipefail
umask 077
[[ $# == 1 && $1 =~ ^(feed|session|browser|benchmark|all)$ ]] || { echo "usage: bash $0 feed|session|browser|benchmark|all" >&2; exit 2; }
cd "$(dirname "$0")/../../.."
probe=experiments/customer-workspace
scope=$probe/state
scratch=$(mktemp -d /var/tmp/customer-state.XXXXXXXX)
trap 'rm -rf -- "$scratch"' EXIT
bun=$HOME/.local/share/mise/installs/bun/1.4.2/bin/bun
cache=${BUN_INSTALL_CACHE_DIR:-$HOME/.bun/install/cache}
[[ $cache == /* ]]
unset NODE_OPTIONS BUN_OPTIONS NODE_PATH BUN_ENV BASH_ENV
export PATH=/usr/bin:/bin LC_ALL=C HOME=$scratch TMPDIR=$scratch TMP=$scratch TEMP=$scratch BUN_TMPDIR=$scratch
export BUN_INSTALL_CACHE_DIR=$scratch/cache BUN_RUNTIME_TRANSPILER_CACHE_PATH=$scratch/transpiler
export XDG_CONFIG_HOME=$scratch/config XDG_CACHE_HOME=$scratch/cache XDG_RUNTIME_DIR=$scratch
files=(tsconfig.json biome.json "$probe"/{tsconfig,biome}.json "$scope"/*.{ts,json,md,sh})
if [[ $1 != feed && $1 != session ]]; then
  source "$probe/composition/ui/pins.sh"
  files+=("$scope"/browser/* "$probe"/composition/ui/biome.json packages/{contracts,core}/src/*.ts
    "$probe"/refresh/{router,candidate}.ts
    "$probe"/authoring/{plugin,ghost,contracts,definitions,historyRecords,records,rename,warmup,extract/{index,reader,source},runtime/{adapter,guards,operator}}.ts)
fi
for file in "${files[@]}"; do
  [[ -f $file && ! -L $file ]]
  cp --parents "$file" "$scratch/"
done
cd "$scratch"
find "$scope" -type f -exec awk '/[[:blank:]]$/ { print FILENAME ":" FNR ": trailing whitespace"; bad=1 } END { exit bad }' {} +
mkdir -p node_modules/@biomejs
cp -R "$cache/typescript@5.9.3@@@1" node_modules/typescript
cp -R "$cache/@biomejs/cli-linux-x64@2.4.13@@@1" node_modules/@biomejs/cli-linux-x64
run() { timeout -k 5s 20s "$bun" --no-install --no-env-file "$@"; }
biome=node_modules/@biomejs/cli-linux-x64/biome
[[ $("$bun" --version) == 1.4.2 ]]
[[ $("$biome" --version) == "Version: 2.4.13" ]]
[[ $(run node_modules/typescript/bin/tsc --version) == "Version 5.9.3" ]]
"$biome" check --config-path "$probe/biome.json" "$scope"/*.ts
run node_modules/typescript/bin/tsc -p "$scope"
run "$scope/verify.ts"
echo "Customer selection feed passed"
if [[ $1 != feed ]]; then
  run "$scope/verify-session.ts"
  echo "Customer selection session passed"
fi
[[ $1 != feed && $1 != session ]] || exit 0
for pin in @types/node@26.6.3 undici-types@8.9.0 playwright-core@1.63.0; do
  cp -RP "$cache/$pin@@@1" "node_modules/${pin%@*}"
done
mv tsconfig.json base.json
echo '{"extends":"./base.json","compilerOptions":{"paths":{"@pylons/contracts":["./packages/contracts/src/index.ts"]}}}' > tsconfig.json
(cd "$probe/authoring" && run -e '
  import { extract } from "./extract/index.ts";
  const digest = new Bun.CryptoHasher("sha256").update(await Bun.file("records.ts").bytes()).digest("hex");
  await Bun.write("runtime/generated.ts", `import type { PluginDefinition } from "@pylons/contracts";
    export const definition: PluginDefinition = ${JSON.stringify(extract().definition)};
    export const digest = "${digest}";`);
')
"$biome" check --config-path "$probe/composition/ui/biome.json" "$scope"/browser/*.{ts,tsx}
run node_modules/typescript/bin/tsc -p "$scope/browser"
if [[ $1 != benchmark ]]; then
  run build "$scope/browser/client.tsx" --target=browser --outfile=client.js
  run "$scope/browser/verify.ts"
fi
[[ $1 != browser ]] || exit 0
export NODE_ENV=production
echo "export { startChooser } from './$scope/selection.ts';" > feed.ts
echo "export { CustomerSession } from './$scope/session.ts';" > retained.ts
cat > host.ts <<'EOF'
export { useSyncExternalStore, useEffect, useState } from "react";
export { jsx, jsxs } from "react/jsx-runtime";
export { createRoot } from "react-dom/client";
EOF
cat host.ts retained.ts > existing.ts
cp existing.ts projected.ts
echo "export * from './$scope/browser/views.tsx';" >> projected.ts
gzip --version | head -1
brotli --version
for entry in feed retained host existing projected; do
  for pass in 1 2; do
    run build "$entry.ts" --target=browser --production --outfile=out.js --metafile=meta.json
    run "$scope/browser/size.ts" "$entry" > receipt
    if [[ $pass == 1 ]]; then
      cp receipt first
      cp out.js first.js
    else
      cmp first.js out.js
      cmp first receipt
      cat receipt
    fi
  done
done
run build "$scope/browser/timing.ts" --target=browser --production --outfile=timing.js
run "$scope/browser/measure.ts"
