#!/bin/sh
set -eu
umask 022
export PATH=/usr/bin:/bin GIT_OPTIONAL_LOCKS=0

warm_loader_manifests() (
  # The standalone loader consumers resolve without a lockfile. A frozen
  # workspace install warms tarballs but does not cache these registry manifests.
  mkdir "$scratch/loader-metadata"
  cd "$scratch/loader-metadata"
  cat > package.json <<'MANIFEST'
{
  "private": true,
  "dependencies": {
    "@module-federation/runtime": "2.9.0",
    "@module-federation/sdk": "2.9.0"
  }
}
MANIFEST
  printf 'Warming registry metadata for the exact Module Federation 2.9.0 loader dependencies\n'
  env -i PATH="$PATH" HOME="$scratch/provision-home" TMPDIR="$scratch/tmp" BUN_INSTALL_CACHE_DIR="$cache" \
    timeout --kill-after=10s 120s bun install --lockfile-only --ignore-scripts --registry=https://registry.npmjs.org
)

qualify() {
  # Standalone verify:packages needs to write local tarball entries; keep this
  # cache independently writable and leave the size registry seed untouched.
  mkdir "$scratch/verifier-cache" "$scratch/qualify-home" "$scratch/qualify-tmp"
  cp -a --reflink=auto "$cache/." "$scratch/verifier-cache/"
  env -i PATH="$PATH" HOME="$scratch/qualify-home" XDG_CACHE_HOME="$scratch/qualify-home/cache" \
    XDG_CONFIG_HOME="$scratch/qualify-home/config" TMPDIR="$scratch/qualify-tmp" \
    BUN_RUNTIME_TRANSPILER_CACHE_PATH="$scratch/qualify-tmp/transpiler" \
    BUN_INSTALL_CACHE_DIR="$scratch/verifier-cache" PYLONS_INSPECTOR_NODE="$tools/bin/node" \
    sh scripts/qualify-local.sh "$candidate"
}

size_gate() (
  scratch=$scratch/size
  mkdir -p "$scratch/iso-home" "$scratch/tmp"
  isolated 15m size "$size_base" "$candidate" --candidate-version "$candidate_version" "$@"
)

exact_gate() (
  seed=$cache
  scratch=$scratch/exact
  cache=$scratch/verifier-cache
  mkdir -p "$scratch/iso-home" "$scratch/tmp" "$cache"
  cp -a --reflink=auto "$seed/." "$cache/"
  isolated 10m exact-release "$release" "$manifest_digest" "$candidate" "$size_base"
)

scripts=$PWD/scripts/ci
. "$scripts/rc-release-source.sh"
. "$scripts/rc-host-common.sh"
test "$#" -eq 6 || reject_source 'expected event, target ref, event SHA, approved SHA, approved versions and fresh absolute retention path'
check_event_source "$1" "$2" "$3" "$4"
candidate=$3
release=$6
if [ "$(uname -s):$(uname -m)" != Linux:x86_64 ] || [ "$(id -u)" -eq 0 ]; then
  echo 'Need a Linux x64 host and a normal, non-root runner user.' >&2
  exit 1
fi

printf 'Qualifying %s source %s on runner %s %s\n' "$1" "$candidate" "${ImageOS:-local}" "${ImageVersion:-unknown}"
scratch=$(mktemp -d /var/tmp/pylons-rc-release.XXXXXXXX)
trap 'rm -rf -- "$scratch"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
tools=$scratch/tools
cache=$scratch/registry
mkdir -p "$tools/bin" "$cache" "$scratch/tmp" "$scratch/iso-home" "$scratch/provision-home"
setup_scratch
if ! isolated 120s baseline; then
  namespace_diagnostics
  exit 1
fi

provision_tool bun
export PATH="$tools/bin:$PATH"
tool_on_path bun
candidate_version=$(env -i PATH="$PATH" HOME="$scratch/provision-home" TMPDIR="$scratch/tmp" \
  BUN_RUNTIME_TRANSPILER_CACHE_PATH="$scratch/tmp/transpiler" bun scripts/ci/rc-release-approval.ts "$5")

chromium_path
for tool in node gzip brotli; do provision_tool "$tool"; done
tool_on_path node
check_compressor gzip 1.15
check_compressor brotli 1.2.0
warm_lock "$candidate" selected
warm_lock "$size_base" historical
warm_loader_manifests
isolated 120s offline "$PWD" "$scratch/selected/lock.sha256"
isolated 120s offline "$scratch/historical/offline" "$scratch/historical/lock.sha256"
isolated 120s inspector
isolated 120s browser "$PWD"

check_clean_checkout "$candidate"
qualify
check_clean_checkout "$candidate"
size_gate --retain-artifacts "$release"
# Keep the retention-time identity in the parent shell, never in the release directory.
manifest_digest=$(sha256sum < "$release/release-manifest.json")
manifest_digest=${manifest_digest%% *}
printf 'Retention-time manifest SHA-256: %s\n' "$manifest_digest"
exact_gate
check_clean_checkout "$candidate"
bun scripts/ci/rc-release-artifacts.ts "$release" "$manifest_digest" "$candidate" "$size_base"
if [ "$1" = workflow_dispatch ] && [ -n "${GITHUB_OUTPUT:-}" ]; then
  require_upload_source "$1" "$2" "$3" "$4"
  printf 'release=%s\nmanifest_sha256=%s\n' "$release" "$manifest_digest" >> "$GITHUB_OUTPUT"
fi
