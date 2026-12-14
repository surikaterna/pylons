#!/bin/sh
set -eu
umask 077
export PATH=/usr/bin:/bin

check() {
  label=$1
  shift
  printf '\n==> %s\n' "$label"
  if "$@"; then
    printf 'PASS: %s\n' "$label"
  else
    rc=$?
    printf 'FAIL (%s): %s\n' "$rc" "$label" >&2
    failed=1
    return "$rc"
  fi
}

offline_lock() {
  isolated 120s offline "$scratch/$1/offline" "$scratch/$1/lock.sha256"
}

if [ "$#" -ne 1 ] || [ "$(git rev-parse --verify HEAD)" != "$1" ] ||
  [ "$(pwd -P)" != "$(git rev-parse --show-toplevel)" ]; then
  echo 'Run from the checkout root with the exact event PR head SHA checked out.' >&2
  exit 1
fi
if [ "$(uname -s):$(uname -m)" != Linux:x86_64 ] || [ "$(id -u)" -eq 0 ]; then
  echo 'Need a Linux x64 host and a normal, non-root runner user.' >&2
  exit 1
fi
printf 'Probe checkout: %s\nRunner image: %s %s\n' "$1" "${ImageOS:-local}" "${ImageVersion:-unknown}"
uname -sr

scripts=$PWD/scripts/ci
. "$scripts/rc-host-common.sh"
scratch=$(mktemp -d /var/tmp/pylons-host-probe.XXXXXXXX)
trap 'rm -rf -- "$scratch"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
tools=$scratch/tools
cache=$scratch/registry
mkdir -p "$tools/bin" "$cache" "$scratch/tmp" "$scratch/iso-home" "$scratch/provision-home"
failed=0
outer=no chromium=no bun=no node=no selected=no historical=no selected_offline=no loader_metadata=no

if check 'Safe scratch mountpoint' setup_scratch; then
  if check 'Outer qualification namespace, scratch bind and isolated loopback' isolated 120s baseline; then
    outer=yes
    check 'Nested packed consumer network namespace' isolated 120s nested-network || namespace_diagnostics
    check 'Nested launcher PID and proc namespace' isolated 120s nested-pid || namespace_diagnostics
  else
    namespace_diagnostics
  fi
fi
check 'Native /usr/bin/chromium' chromium_path && chromium=yes

for tool in bun node gzip brotli; do
  if check "Verify and provision $tool from its pinned upstream archive" provision_tool "$tool"; then
    if [ "$tool" = bun ]; then bun=yes; fi
    if [ "$tool" = node ]; then node=yes; fi
  fi
done
export PATH="$tools/bin:$PATH"
check 'gzip 1.15 on PATH and compression round trip' check_compressor gzip 1.15 || :
check 'Brotli 1.2.0 on PATH and compression round trip' check_compressor brotli 1.2.0 || :

if [ "$bun" = yes ] && check 'Pinned Bun on PATH' tool_on_path bun; then
  check 'Warm exact selected lock (online, no scripts)' warm_lock "$1" selected && selected=yes
  check 'Warm exact historical lock (online, no scripts)' \
    warm_lock "$size_base" historical && historical=yes
  if [ "$selected" = yes ]; then
    check 'Persist exact loader manifests with serial installs (online, no scripts)' warm_loader_manifests && loader_metadata=yes
  fi
fi
if [ "$node" = yes ] && check 'Pinned Node on PATH' tool_on_path node && [ "$outer" = yes ]; then
  check 'Pinned Node inspector on isolated loopback' isolated 120s inspector || :
fi
if [ "$outer" = yes ]; then
  if [ "$loader_metadata" = yes ]; then
    check 'Lockless loader install offline from a private cache copy' preflight_loader_cache || :
  fi
  if [ "$selected" = yes ]; then
    check 'Selected lock fresh offline install, lock hash and compiler pins' offline_lock selected && selected_offline=yes
  fi
  if [ "$historical" = yes ]; then
    check 'Historical lock fresh offline install, lock hash and compiler pins' offline_lock historical || :
  fi
fi
if [ "$selected_offline" = yes ] && [ "$chromium" = yes ]; then
  check 'Pinned Playwright loading a real Chromium loopback page' isolated 120s probe-browser "$scratch/selected/offline" || :
else
  echo 'SKIPPED browser: requires native Chromium and successful selected offline install in the exact namespace.'
fi
if [ "$outer" != yes ]; then
  echo 'SKIPPED nested, offline and inspector execution: the exact outer namespace did not pass.'
fi
if [ "$failed" -ne 0 ]; then
  echo 'Host prerequisites failed; no RC qualification was attempted.' >&2
  exit 1
fi
echo 'Host prerequisites passed; no RC qualification was attempted.'
