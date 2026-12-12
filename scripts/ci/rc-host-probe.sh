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

setup_scratch() {
  parent=/tmp/opencode
  if [ ! -e "$parent" ] && [ ! -L "$parent" ]; then
    mkdir -m 700 -- "$parent" || return
  fi
  if [ -z "$(find -P "$parent" -maxdepth 0 -type d -uid "$(id -u)" ! -perm /022 -print)" ] ||
    [ ! -w "$parent" ] || [ ! -x "$parent" ]; then
    echo "Need a real /tmp/opencode owned by this user, writable/searchable, and not group/other writable." >&2
    return 1
  fi
}

chromium_path() {
  binary=/usr/bin/chromium
  if [ -f "$binary" ] && [ -x "$binary" ]; then
    resolved=$(realpath -- "$binary") || return
    printf '%s -> %s\n' "$binary" "$resolved"
    case "$resolved" in
      /snap/*|/usr/bin/snap) ;;
      *)
        version=$(timeout --kill-after=2s 10s "$binary" --version) || version=
        printf '%s\n' "$version"
        case "$version" in 'Chromium '*) return 0 ;; esac
        ;;
    esac
  fi
  echo "Need a hosted image with working native Chromium at /usr/bin/chromium; no Snap/Chrome substitution." >&2
  return 1
}

isolated() {
  env -i PATH="$PATH" HOME="$scratch/iso-home" XDG_CACHE_HOME="$scratch/iso-home/cache" \
    XDG_CONFIG_HOME="$scratch/iso-home/config" TMPDIR="$scratch/tmp" TMP="$scratch/tmp" TEMP="$scratch/tmp" \
    BUN_TMPDIR="$scratch/tmp" BUN_RUNTIME_TRANSPILER_CACHE_PATH="$scratch/tmp/transpiler" \
    BUN_INSTALL_CACHE_DIR="$cache" PYLONS_INSPECTOR_NODE="$tools/bin/node" \
    timeout --kill-after=10s 120s unshare -Urmn --pid --fork --kill-child --mount-proc \
    sh "$scripts/rc-host-isolate.sh" "$scratch" "$@"
}

namespace_diagnostics() {
  echo "Need a hosted image supporting the exact unprivileged user/mount/PID/network namespace and bind operations." >&2
  echo "If the host denies them, use an approved compatible hosted image; do not change LSM/sysctl settings." >&2
  for setting in /proc/sys/kernel/unprivileged_userns_clone /proc/sys/kernel/apparmor_restrict_unprivileged_userns \
    /proc/sys/user/max_user_namespaces /proc/self/attr/current; do
    if value=$(cat "$setting" 2>/dev/null); then
      printf '%s: %s\n' "$setting" "$value"
    fi
  done
  grep -E '^(NoNewPrivs|Seccomp):' /proc/self/status || :
}

warm_lock() (
  revision=$1
  label_dir=$scratch/$2
  git cat-file -e "$revision^{commit}" || {
    printf 'Missing historical/selected commit %s; fetch PR head history and develop.\n' "$revision" >&2
    return 1
  }
  mkdir -p "$label_dir/online" "$label_dir/offline" "$label_dir/home" || return
  git archive --output="$label_dir/source.tar" "$revision" || return
  tar -xf "$label_dir/source.tar" -C "$label_dir/online" || return
  tar -xf "$label_dir/source.tar" -C "$label_dir/offline" || return
  cd "$label_dir/online" || return
  printf 'Lock source commit: %s\n' "$revision"
  sha256sum bun.lock > "$label_dir/lock.sha256" || return
  cat "$label_dir/lock.sha256" || return
  env -i PATH="$PATH" HOME="$label_dir/home" XDG_CACHE_HOME="$label_dir/home/cache" \
    BUN_INSTALL_CACHE_DIR="$cache" TMPDIR="$scratch/tmp" \
    timeout --kill-after=10s 120s sh -ec '
      test "$(bun pm cache)" = "$BUN_INSTALL_CACHE_DIR"
      test ! -e node_modules
      bun install --frozen-lockfile --ignore-scripts --backend=copy
    ' || return
  sha256sum --check "$label_dir/lock.sha256"
)

offline_lock() {
  isolated offline "$scratch/$1/offline" "$scratch/$1/lock.sha256"
}

tool_on_path() {
  actual=$(command -v "$1") || return
  printf '%s resolves to %s\n' "$1" "$actual"
  test "$actual" = "$tools/bin/$1"
}

check_compressor() {
  tool_on_path "$1" || return
  version=$("$1" --version) || return
  first_line=$(printf '%s\n' "$version" | head -n 1)
  printf '%s\n' "$first_line"
  test "$first_line" = "$1 $2" || return
  printf '%s' 'pylons-host-probe' | "$1" -c > "$scratch/compressed.$1" || return
  output=$("$1" -d -c < "$scratch/compressed.$1") || return
  test "$output" = pylons-host-probe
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
scratch=$(mktemp -d /var/tmp/pylons-host-probe.XXXXXXXX)
trap 'rm -rf -- "$scratch"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
tools=$scratch/tools
cache=$scratch/registry
mkdir -p "$tools/bin" "$cache" "$scratch/tmp" "$scratch/iso-home" "$scratch/provision-home"
failed=0
outer=no chromium=no bun=no node=no selected=no historical=no selected_offline=no

if check 'Safe scratch mountpoint' setup_scratch; then
  if check 'Outer qualification namespace, scratch bind and isolated loopback' isolated baseline; then
    outer=yes
    check 'Nested packed consumer network namespace' isolated nested-network || namespace_diagnostics
    check 'Nested launcher PID and proc namespace' isolated nested-pid || namespace_diagnostics
  else
    namespace_diagnostics
  fi
fi
check 'Native /usr/bin/chromium' chromium_path && chromium=yes

for tool in bun node gzip brotli; do
  if check "Verify and provision $tool from its pinned upstream archive" \
    env -i PATH=/usr/bin:/bin HOME="$scratch/provision-home" TMPDIR="$scratch/tmp" \
    timeout --kill-after=10s 300s sh "$scripts/rc-host-tools.sh" "$tools" "$tool"; then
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
    warm_lock 67c049155399370af1012ecbb38b2c57e80ccc30 historical && historical=yes
fi
if [ "$node" = yes ] && check 'Pinned Node on PATH' tool_on_path node && [ "$outer" = yes ]; then
  check 'Pinned Node inspector on isolated loopback' isolated inspector || :
fi
if [ "$outer" = yes ]; then
  if [ "$selected" = yes ]; then
    check 'Selected lock fresh offline install, lock hash and compiler pins' offline_lock selected && selected_offline=yes
  fi
  if [ "$historical" = yes ]; then
    check 'Historical lock fresh offline install, lock hash and compiler pins' offline_lock historical || :
  fi
fi
if [ "$selected_offline" = yes ] && [ "$chromium" = yes ]; then
  check 'Pinned Playwright loading a real Chromium loopback page' isolated browser "$scratch/selected/offline" || :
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
