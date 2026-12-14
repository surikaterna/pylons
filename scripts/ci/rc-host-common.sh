#!/bin/sh

size_base=67c049155399370af1012ecbb38b2c57e80ccc30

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
  limit=$1
  shift
  env -i PATH="$PATH" HOME="$scratch/iso-home" XDG_CACHE_HOME="$scratch/iso-home/cache" \
    XDG_CONFIG_HOME="$scratch/iso-home/config" TMPDIR="$scratch/tmp" TMP="$scratch/tmp" TEMP="$scratch/tmp" \
    BUN_TMPDIR="$scratch/tmp" BUN_RUNTIME_TRANSPILER_CACHE_PATH="$scratch/tmp/transpiler" \
    BUN_INSTALL_CACHE_DIR="$cache" PYLONS_INSPECTOR_NODE="$tools/bin/node" GIT_OPTIONAL_LOCKS=0 \
    timeout --kill-after=10s "$limit" unshare -Urmn --pid --fork --kill-child --mount-proc \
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

warm_loader_manifests() (
  # A frozen install seeds tarballs, not all manifests needed for lockless resolution.
  # Request the exact full closure directly so none of its metadata is inferred from tarballs.
  mkdir "$scratch/loader-metadata" "$scratch/loader-online-home" || return
  cd "$scratch/loader-metadata" || return
  cat > package.json <<'MANIFEST' || return
{
  "private": true,
  "dependencies": {
    "@module-federation/error-codes": "2.9.0",
    "@module-federation/runtime": "2.9.0",
    "@module-federation/runtime-core": "2.9.0",
    "@module-federation/sdk": "2.9.0"
  }
}
MANIFEST
  printf 'Warming registry metadata for the exact Module Federation 2.9.0 loader closure\n'
  env -i PATH="$PATH" HOME="$scratch/loader-online-home" XDG_CACHE_HOME="$scratch/loader-online-home/cache" \
    XDG_CONFIG_HOME="$scratch/loader-online-home/config" TMPDIR="$scratch/tmp" BUN_INSTALL_CACHE_DIR="$cache" \
    timeout --kill-after=10s 120s bun install --lockfile-only --ignore-scripts --registry=https://registry.npmjs.org
)

preflight_loader_cache() (
  seed=$cache
  scratch=$scratch/loader-preflight
  cache=$scratch/verifier-cache
  mkdir "$scratch" "$scratch/iso-home" "$scratch/tmp" "$scratch/consumer" "$cache" || return
  cp -a --reflink=auto "$seed/." "$cache/" || return
  isolated 120s offline-loader
)

provision_tool() {
  env -i PATH=/usr/bin:/bin HOME="$scratch/provision-home" TMPDIR="$scratch/tmp" \
    timeout --kill-after=10s 300s sh "$scripts/rc-host-tools.sh" "$tools" "$1"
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
